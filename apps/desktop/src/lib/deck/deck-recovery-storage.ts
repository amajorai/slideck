import { appDataDir, join } from "@tauri-apps/api/path";
import { exists, readFile, remove, writeFile } from "@tauri-apps/plugin-fs";
import type { Slide } from "@/lib/deck/types";
import { ensureDir } from "@/lib/fs-utils";
import { logger } from "@/lib/logger";
import { migrate } from "@/lib/schema-migration";

/**
 * Crash-recovery + named revision save points for code decks.
 *
 * Mirrors lib/revision-storage.ts (which serves the image editor) but stores the
 * deck data model (slides + theme + title) instead of `Page[]`. The two surfaces
 * intentionally use SEPARATE files and SEPARATE schemaVersion keys
 * (deckRecovery / deckRevisions in data-versions.ts) so a deck payload is never
 * read back as image-editor pages.
 *
 * Files live under the existing recovery/ and revisions/ dirs as a `decks/`
 * subpath, so they ride the existing backup directories without changing
 * APP_DATA_DIRS. deckIds are UUIDs, so `decks/{deckId}` can never collide with
 * an image-editor project id.
 */

const RECOVERY_DIR = "recovery";
const REVISIONS_DIR = "revisions";
const DECKS_SUBDIR = "decks";
const DECK_RECOVERY_SCHEMA_VERSION = 1;
const DECK_REVISION_SCHEMA_VERSION = 1;

/** The slide fields persisted in a recovery/revision snapshot. */
export interface DeckSnapshotSlide {
  id: string;
  title?: string;
  source: string;
  notes?: string;
}

interface DeckRecoveryFileV1 {
  schemaVersion: 1;
  savedAt: number;
  title: string;
  theme: string;
  slides: DeckSnapshotSlide[];
}

interface DeckRevisionFileV1 {
  schemaVersion: 1;
  title: string;
  theme: string;
  slides: DeckSnapshotSlide[];
}

/** The restorable deck state carried by a recovery or revision snapshot. */
export interface DeckSnapshot {
  title: string;
  theme: string;
  slides: DeckSnapshotSlide[];
}

// v0 (no schemaVersion field) -> v1: same shape, just stamp the version.
const stampV1 = (d: Record<string, unknown>) => ({ ...d, schemaVersion: 1 });

const deckRecoveryMigrations = {
  0: stampV1,
} as const;

const deckRevisionMigrations = {
  0: stampV1,
} as const;

function toSnapshotSlides(slides: Slide[]): DeckSnapshotSlide[] {
  return slides.map((s) => ({
    id: s.id,
    title: s.title,
    source: s.source,
    notes: s.notes,
  }));
}

async function getDeckRecoveryDir(): Promise<string> {
  const appData = await appDataDir();
  return join(appData, RECOVERY_DIR, DECKS_SUBDIR);
}

async function getDeckRevisionsBaseDir(): Promise<string> {
  const appData = await appDataDir();
  return join(appData, REVISIONS_DIR, DECKS_SUBDIR);
}

async function deckRecoveryPath(deckId: string): Promise<string> {
  const dir = await getDeckRecoveryDir();
  return join(dir, `${deckId}.json`);
}

async function deckRevisionPath(
  deckId: string,
  revId: string
): Promise<string> {
  const base = await getDeckRevisionsBaseDir();
  return join(base, deckId, `${revId}.json`);
}

/** Write a crash-recovery snapshot for a deck (overwrites any previous one). */
export async function saveDeckRecovery(
  deckId: string,
  snapshot: { title: string; theme: string; slides: Slide[] }
): Promise<void> {
  try {
    const dir = await getDeckRecoveryDir();
    await ensureDir(dir);
    const data: DeckRecoveryFileV1 = {
      schemaVersion: DECK_RECOVERY_SCHEMA_VERSION,
      savedAt: Date.now(),
      title: snapshot.title,
      theme: snapshot.theme,
      slides: toSnapshotSlides(snapshot.slides),
    };
    await writeFile(
      await deckRecoveryPath(deckId),
      new TextEncoder().encode(JSON.stringify(data))
    );
  } catch (error) {
    logger.error({ err: error, deckId }, "[DeckRecovery] Failed to save");
  }
}

/** Load a deck's crash-recovery snapshot, or null if none exists. */
export async function loadDeckRecovery(
  deckId: string
): Promise<{ savedAt: number; snapshot: DeckSnapshot } | null> {
  try {
    const path = await deckRecoveryPath(deckId);
    if (!(await exists(path))) {
      return null;
    }
    const bytes = await readFile(path);
    const raw = JSON.parse(new TextDecoder().decode(bytes));
    const data = migrate<DeckRecoveryFileV1>(
      raw,
      deckRecoveryMigrations,
      DECK_RECOVERY_SCHEMA_VERSION
    );
    return {
      savedAt: data.savedAt,
      snapshot: {
        title: data.title,
        theme: data.theme,
        slides: data.slides,
      },
    };
  } catch (error) {
    logger.error({ err: error, deckId }, "[DeckRecovery] Failed to load");
    return null;
  }
}

/** Delete a deck's crash-recovery snapshot (called after a successful save). */
export async function deleteDeckRecovery(deckId: string): Promise<void> {
  try {
    const path = await deckRecoveryPath(deckId);
    if (await exists(path)) {
      await remove(path);
    }
  } catch (error) {
    logger.error({ err: error, deckId }, "[DeckRecovery] Failed to delete");
  }
}

/** Persist the snapshot data for a named revision save point. */
export async function saveDeckRevisionData(
  deckId: string,
  revId: string,
  snapshot: { title: string; theme: string; slides: Slide[] }
): Promise<void> {
  const base = await getDeckRevisionsBaseDir();
  const deckDir = await join(base, deckId);
  await ensureDir(deckDir);
  const data: DeckRevisionFileV1 = {
    schemaVersion: DECK_REVISION_SCHEMA_VERSION,
    title: snapshot.title,
    theme: snapshot.theme,
    slides: toSnapshotSlides(snapshot.slides),
  };
  await writeFile(
    await deckRevisionPath(deckId, revId),
    new TextEncoder().encode(JSON.stringify(data))
  );
}

/** Load a named revision's snapshot, or null if its file is missing. */
export async function loadDeckRevisionData(
  deckId: string,
  revId: string
): Promise<DeckSnapshot | null> {
  try {
    const path = await deckRevisionPath(deckId, revId);
    if (!(await exists(path))) {
      return null;
    }
    const bytes = await readFile(path);
    const raw = JSON.parse(new TextDecoder().decode(bytes));
    const data = migrate<DeckRevisionFileV1>(
      raw,
      deckRevisionMigrations,
      DECK_REVISION_SCHEMA_VERSION
    );
    return { title: data.title, theme: data.theme, slides: data.slides };
  } catch (error) {
    logger.error(
      { err: error, deckId, revId },
      "[DeckRevisions] Failed to load revision data"
    );
    return null;
  }
}

/** Delete a single revision's snapshot file. */
export async function deleteDeckRevisionData(
  deckId: string,
  revId: string
): Promise<void> {
  try {
    const path = await deckRevisionPath(deckId, revId);
    if (await exists(path)) {
      await remove(path);
    }
  } catch (error) {
    logger.error(
      { err: error, deckId, revId },
      "[DeckRevisions] Failed to delete revision file"
    );
  }
}

/** Delete all revision snapshot files for a deck. */
export async function deleteAllDeckRevisionData(deckId: string): Promise<void> {
  try {
    const base = await getDeckRevisionsBaseDir();
    const deckDir = await join(base, deckId);
    if (await exists(deckDir)) {
      await remove(deckDir, { recursive: true });
    }
  } catch (error) {
    logger.error(
      { err: error, deckId },
      "[DeckRevisions] Failed to purge deck revisions"
    );
  }
}
