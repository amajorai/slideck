import { appDataDir, join } from "@tauri-apps/api/path";
import {
  exists,
  readDir,
  readTextFile,
  remove,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import { getDb } from "@/lib/db";
import {
  DECK_SCHEMA_VERSION,
  type Deck,
  type DeckManifest,
  type DeckRow,
  type Slide,
  type SlideRef,
} from "@/lib/deck/types";
import { ensureDir } from "@/lib/fs-utils";
import { logger } from "@/lib/logger";
import { migrate } from "@/lib/schema-migration";

const DECKS_DIR = "decks";
const MANIFEST_FILE = "deck.json";
const SLIDES_DIR = "slides";
const ASSETS_DIR = "assets";

/**
 * Migration pipeline for the deck manifest. v0 (no schemaVersion field) is
 * stamped to v1. Future bumps add `1: migrateV1ToV2`, etc.
 */
const deckMigrations = {
  0: (d: Record<string, unknown>) => ({ ...d, schemaVersion: 1 }),
} as const;

async function getDecksBaseDir(): Promise<string> {
  const appData = await appDataDir();
  return join(appData, DECKS_DIR);
}

async function getDeckDir(id: string): Promise<string> {
  const base = await getDecksBaseDir();
  return join(base, id);
}

function slideFileName(slideId: string): string {
  return `${slideId}.tsx`;
}

function generateId(): string {
  return crypto.randomUUID();
}

/**
 * Write the manifest + every slide's TSX source for a deck, ensuring the
 * folder layout (slides/, assets/) exists. Always stamps the current
 * schemaVersion.
 */
async function writeDeckFiles(deck: Deck): Promise<void> {
  const deckDir = await getDeckDir(deck.id);
  const slidesDir = await join(deckDir, SLIDES_DIR);
  const assetsDir = await join(deckDir, ASSETS_DIR);
  await ensureDir(deckDir);
  await ensureDir(slidesDir);
  await ensureDir(assetsDir);

  const slideRefs: SlideRef[] = deck.slides.map((slide) => ({
    id: slide.id,
    title: slide.title,
  }));

  const manifest: DeckManifest = {
    schemaVersion: DECK_SCHEMA_VERSION,
    title: deck.title,
    theme: deck.theme,
    slides: slideRefs,
  };

  const manifestPath = await join(deckDir, MANIFEST_FILE);
  await writeTextFile(manifestPath, JSON.stringify(manifest, null, 2));

  // Write current slide sources.
  const keepFiles = new Set<string>();
  for (const slide of deck.slides) {
    const fileName = slideFileName(slide.id);
    keepFiles.add(fileName);
    const slidePath = await join(slidesDir, fileName);
    await writeTextFile(slidePath, slide.source);
  }

  // Remove orphaned slide files for slides that were deleted from the deck.
  try {
    const entries = await readDir(slidesDir);
    for (const entry of entries) {
      if (
        entry.isFile &&
        entry.name.endsWith(".tsx") &&
        !keepFiles.has(entry.name)
      ) {
        await remove(await join(slidesDir, entry.name));
      }
    }
  } catch (error) {
    logger.error(
      { err: error, deckId: deck.id },
      "[DeckStorage] Failed to prune orphan slide files"
    );
  }
}

/** Insert or update the SQLite index row for a deck. */
async function upsertDeckRow(deck: Deck): Promise<void> {
  const database = await getDb();
  await database.execute(
    `INSERT INTO decks (id, name, createdAt, updatedAt, theme, slideCount)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       updatedAt = excluded.updatedAt,
       theme = excluded.theme,
       slideCount = excluded.slideCount`,
    [
      deck.id,
      deck.title,
      deck.createdAt,
      deck.updatedAt,
      deck.theme,
      deck.slides.length,
    ]
  );
}

/**
 * Create a new, empty deck: allocates an id, writes the folder + manifest, and
 * inserts the SQLite index row. Returns the created deck.
 */
export async function createDeck(input?: {
  title?: string;
  theme?: string;
  slides?: Slide[];
}): Promise<Deck> {
  const now = Date.now();
  const deck: Deck = {
    id: generateId(),
    title: input?.title ?? "Untitled Deck",
    theme: input?.theme ?? "",
    slides: input?.slides ?? [],
    createdAt: now,
    updatedAt: now,
  };

  await writeDeckFiles(deck);
  await upsertDeckRow(deck);
  return deck;
}

/**
 * Persist an existing deck: bumps updatedAt, rewrites the manifest + slide
 * sources, and updates the SQLite index row.
 */
export async function saveDeck(deck: Deck): Promise<Deck> {
  const updated: Deck = { ...deck, updatedAt: Date.now() };
  await writeDeckFiles(updated);
  await upsertDeckRow(updated);
  return updated;
}

/**
 * Load a deck from disk: reads + migrates the manifest, then reads each slide's
 * TSX source in manifest order. Returns null if the deck folder/manifest is
 * missing. createdAt/updatedAt come from the SQLite index row when available.
 */
export async function loadDeck(id: string): Promise<Deck | null> {
  try {
    const deckDir = await getDeckDir(id);
    const manifestPath = await join(deckDir, MANIFEST_FILE);
    if (!(await exists(manifestPath))) {
      return null;
    }

    const raw = JSON.parse(await readTextFile(manifestPath));
    const manifest = migrate<DeckManifest>(
      raw,
      deckMigrations,
      DECK_SCHEMA_VERSION
    );

    const slidesDir = await join(deckDir, SLIDES_DIR);
    const slides: Slide[] = [];
    for (const ref of manifest.slides) {
      const slidePath = await join(slidesDir, slideFileName(ref.id));
      const source = (await exists(slidePath))
        ? await readTextFile(slidePath)
        : "";
      slides.push({ id: ref.id, title: ref.title, source });
    }

    const row = await getDeckRow(id);
    const now = Date.now();
    return {
      id,
      title: manifest.title,
      theme: manifest.theme,
      slides,
      createdAt: row?.createdAt ?? now,
      updatedAt: row?.updatedAt ?? now,
    };
  } catch (error) {
    logger.error({ err: error, deckId: id }, "[DeckStorage] Failed to load");
    return null;
  }
}

/** Read a single deck's SQLite index row, or null if not present. */
async function getDeckRow(id: string): Promise<DeckRow | null> {
  const database = await getDb();
  const rows = await database.select<DeckRow[]>(
    "SELECT id, name, createdAt, updatedAt, theme, slideCount FROM decks WHERE id = $1",
    [id]
  );
  return rows[0] ?? null;
}

/**
 * List all decks from the SQLite index, newest-updated first. The index is a
 * fast mirror of the filesystem; use loadDeck() to read a deck's slides.
 */
export async function listDecks(): Promise<DeckRow[]> {
  const database = await getDb();
  return await database.select<DeckRow[]>(
    "SELECT id, name, createdAt, updatedAt, theme, slideCount FROM decks ORDER BY updatedAt DESC"
  );
}

/**
 * Delete a deck: removes both the SQLite index row and the on-disk folder
 * (recursively).
 */
export async function deleteDeck(id: string): Promise<void> {
  try {
    const database = await getDb();
    await database.execute("DELETE FROM decks WHERE id = $1", [id]);
  } catch (error) {
    logger.error(
      { err: error, deckId: id },
      "[DeckStorage] Failed to delete index row"
    );
  }

  try {
    const deckDir = await getDeckDir(id);
    if (await exists(deckDir)) {
      await remove(deckDir, { recursive: true });
    }
  } catch (error) {
    logger.error(
      { err: error, deckId: id },
      "[DeckStorage] Failed to delete deck folder"
    );
  }
}
