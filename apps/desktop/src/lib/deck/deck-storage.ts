import { appDataDir, join } from "@tauri-apps/api/path";
import {
  exists,
  readDir,
  readFile,
  remove,
  writeFile,
} from "@tauri-apps/plugin-fs";
import { getDb } from "@/lib/db";
import {
  deleteAllDeckRevisionData,
  deleteDeckRecovery,
} from "@/lib/deck/deck-recovery-storage";
import {
  DECK_SCHEMA_VERSION,
  type Deck,
  type DeckManifest,
  type DeckRecord,
  type Slide,
} from "@/lib/deck/types";
import { bytesToDataUrl, ensureDir } from "@/lib/fs-utils";
import { logger } from "@/lib/logger";
import { migrate } from "@/lib/schema-migration";

const DECKS_DIR = "decks";
const DEFAULT_THEME = "default";
const THUMBNAILS_DIR = "thumbnails";
const THUMBNAIL_MIME = "image/webp";

/**
 * v1 -> v2: per-slide speaker `notes` became part of the manifest. Old manifests
 * have no notes; absent notes mean "no notes", so the upgrade only stamps the
 * version and leaves slide entries untouched (notes stay undefined).
 */
function migrateV1ToV2(data: Record<string, unknown>): Record<string, unknown> {
  return { ...data, schemaVersion: 2 };
}

/**
 * Manifest migrations keyed by source version. migrate() runs these in sequence
 * on load and stamps a missing schemaVersion to current.
 *
 * Exported so the import/export path (deck-transfer.ts) shares ONE map with the
 * load path, per the data-versioning contract — read and write can't drift.
 */
export const manifestMigrations = {
  1: migrateV1ToV2,
} as const;

async function getDecksBaseDir(): Promise<string> {
  const appData = await appDataDir();
  return join(appData, DECKS_DIR);
}

async function getDeckDir(id: string): Promise<string> {
  const base = await getDecksBaseDir();
  return join(base, id);
}

async function getSlidesDir(id: string): Promise<string> {
  const deckDir = await getDeckDir(id);
  return join(deckDir, "slides");
}

async function getAssetsDir(id: string): Promise<string> {
  const deckDir = await getDeckDir(id);
  return join(deckDir, "assets");
}

async function manifestPath(id: string): Promise<string> {
  const deckDir = await getDeckDir(id);
  return join(deckDir, "deck.json");
}

async function writeManifest(
  id: string,
  manifest: DeckManifest
): Promise<void> {
  const path = await manifestPath(id);
  const stamped: DeckManifest = {
    ...manifest,
    schemaVersion: DECK_SCHEMA_VERSION,
  };
  await writeFile(path, new TextEncoder().encode(JSON.stringify(stamped)));
}

async function readManifest(id: string): Promise<DeckManifest | null> {
  const path = await manifestPath(id);
  if (!(await exists(path))) {
    return null;
  }
  const bytes = await readFile(path);
  const raw = JSON.parse(new TextDecoder().decode(bytes));
  return migrate<DeckManifest>(raw, manifestMigrations, DECK_SCHEMA_VERSION);
}

async function slidePath(deckId: string, slideId: string): Promise<string> {
  const slidesDir = await getSlidesDir(deckId);
  return join(slidesDir, `${slideId}.tsx`);
}

/**
 * Create a new empty deck: SQLite record + decks/{id}/ folder with deck.json,
 * an empty slides/ dir, and an empty assets/ dir.
 */
export async function createDeck(
  id: string,
  title: string,
  theme: string = DEFAULT_THEME
): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  await db.execute(
    "INSERT INTO decks (id, name, createdAt, updatedAt, theme, slideCount) VALUES (?, ?, ?, ?, ?, ?)",
    [id, title, now, now, theme, 0]
  );

  const deckDir = await getDeckDir(id);
  await ensureDir(deckDir);
  await ensureDir(await getSlidesDir(id));
  await ensureDir(await getAssetsDir(id));

  const manifest: DeckManifest = {
    schemaVersion: DECK_SCHEMA_VERSION,
    title,
    theme,
    slides: [],
  };
  await writeManifest(id, manifest);
}

/** List all decks from SQLite, most recently updated first. */
export async function listDecks(): Promise<DeckRecord[]> {
  const db = await getDb();
  return db.select<DeckRecord[]>("SELECT * FROM decks ORDER BY updatedAt DESC");
}

/**
 * Load a full deck (manifest + every slide's tsx source) from disk. Returns
 * null if the deck folder/manifest does not exist.
 */
export async function loadDeck(id: string): Promise<Deck | null> {
  try {
    const manifest = await readManifest(id);
    if (!manifest) {
      return null;
    }

    const slides: Slide[] = [];
    for (const entry of manifest.slides) {
      const path = await slidePath(id, entry.id);
      let source = "";
      if (await exists(path)) {
        const bytes = await readFile(path);
        source = new TextDecoder().decode(bytes);
      }
      slides.push({
        id: entry.id,
        title: entry.title,
        notes: entry.notes,
        source,
      });
    }

    return {
      id,
      title: manifest.title,
      theme: manifest.theme,
      slides,
    };
  } catch (error) {
    logger.error({ err: error, deckId: id }, "[DeckStorage] Failed to load");
    return null;
  }
}

/**
 * Persist a full deck: write deck.json (current schemaVersion), write each
 * slide's tsx source, remove orphaned slide files, and sync the SQLite record.
 */
export async function saveDeck(deck: Deck): Promise<void> {
  const deckDir = await getDeckDir(deck.id);
  await ensureDir(deckDir);
  const slidesDir = await getSlidesDir(deck.id);
  await ensureDir(slidesDir);
  await ensureDir(await getAssetsDir(deck.id));

  const manifest: DeckManifest = {
    schemaVersion: DECK_SCHEMA_VERSION,
    title: deck.title,
    theme: deck.theme,
    slides: deck.slides.map((s) => ({
      id: s.id,
      title: s.title,
      notes: s.notes,
    })),
  };
  await writeManifest(deck.id, manifest);

  const keepIds = new Set(deck.slides.map((s) => s.id));
  for (const slide of deck.slides) {
    const path = await slidePath(deck.id, slide.id);
    await writeFile(path, new TextEncoder().encode(slide.source));
  }

  // Remove tsx files for slides that are no longer part of the deck.
  if (await exists(slidesDir)) {
    const entries = await readDir(slidesDir);
    for (const entry of entries) {
      if (!(entry.isFile && entry.name.endsWith(".tsx"))) {
        continue;
      }
      const slideId = entry.name.slice(0, -".tsx".length);
      if (!keepIds.has(slideId)) {
        await remove(await join(slidesDir, entry.name));
      }
    }
  }

  const db = await getDb();
  await db.execute(
    "UPDATE decks SET name = ?, updatedAt = ?, theme = ?, slideCount = ? WHERE id = ?",
    [deck.title, Date.now(), deck.theme, deck.slides.length, deck.id]
  );
}

async function getThumbnailsDir(id: string): Promise<string> {
  const deckDir = await getDeckDir(id);
  return join(deckDir, THUMBNAILS_DIR);
}

async function slideThumbnailPath(
  deckId: string,
  slideId: string
): Promise<string> {
  const dir = await getThumbnailsDir(deckId);
  return join(dir, `${slideId}.webp`);
}

/**
 * Persist a captured per-slide preview thumbnail to
 * decks/{id}/thumbnails/{slideId}.webp.
 *
 * These webp files are a REGENERABLE binary cache derived from the already
 * versioned deck.json + slide source; per the data-versioning contract they
 * carry no schemaVersion of their own (a version stamp on an opaque binary is
 * meaningless and cannot be migrated). The decks/ directory is already enrolled
 * in APP_DATA_DIRS, so the cache rides along in backups; a missing/stale webp
 * simply falls back to a placeholder and is rebuilt when the slide is next
 * viewed in the editor.
 */
export async function saveSlideThumbnail(
  deckId: string,
  slideId: string,
  bytes: Uint8Array
): Promise<void> {
  await ensureDir(await getThumbnailsDir(deckId));
  await writeFile(await slideThumbnailPath(deckId, slideId), bytes);
}

/**
 * Load a single slide's cached preview thumbnail as a data URL, or null if no
 * thumbnail has been captured for it yet.
 */
export async function loadSlideThumbnailUrl(
  deckId: string,
  slideId: string
): Promise<string | null> {
  try {
    const path = await slideThumbnailPath(deckId, slideId);
    if (!(await exists(path))) {
      return null;
    }
    const bytes = await readFile(path);
    return bytesToDataUrl(bytes, THUMBNAIL_MIME);
  } catch (error) {
    logger.error(
      { err: error, deckId, slideId },
      "[DeckStorage] Failed to load slide thumbnail"
    );
    return null;
  }
}

/**
 * Resolve the cover thumbnail (first slide's cached webp) for a deck as a data
 * URL, or null if the deck has no slides or no cached cover yet. Reads only
 * deck.json (not every slide's source) so it is cheap to call per gallery card.
 */
export async function loadDeckCoverUrl(deckId: string): Promise<string | null> {
  try {
    const manifest = await readManifest(deckId);
    const firstSlideId = manifest?.slides[0]?.id;
    if (!firstSlideId) {
      return null;
    }
    return await loadSlideThumbnailUrl(deckId, firstSlideId);
  } catch (error) {
    logger.error(
      { err: error, deckId },
      "[DeckStorage] Failed to load deck cover"
    );
    return null;
  }
}

/**
 * Delete a deck's SQLite record and its decks/{id}/ folder, plus its
 * crash-recovery snapshot and named revision save points (data + rows) so no
 * orphaned recovery/revision state is left behind.
 */
export async function deleteDeck(id: string): Promise<void> {
  try {
    const db = await getDb();
    await db.execute("DELETE FROM decks WHERE id = ?", [id]);
    await db.execute("DELETE FROM deck_revisions WHERE deckId = ?", [id]);
    await deleteAllDeckRevisionData(id);
    await deleteDeckRecovery(id);
    const deckDir = await getDeckDir(id);
    if (await exists(deckDir)) {
      await remove(deckDir, { recursive: true });
    }
  } catch (error) {
    logger.error({ err: error, deckId: id }, "[DeckStorage] Failed to delete");
  }
}
