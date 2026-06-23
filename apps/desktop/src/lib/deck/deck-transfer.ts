import { appDataDir, basename, dirname, join } from "@tauri-apps/api/path";
import {
  type DirEntry,
  exists,
  readDir,
  readFile,
  writeFile,
} from "@tauri-apps/plugin-fs";
import JSZip from "jszip";
import {
  createDeck,
  loadDeck,
  manifestMigrations,
  saveDeck,
} from "@/lib/deck/deck-storage";
import { buildStandaloneHtml } from "@/lib/deck/standalone-html";
import {
  DECK_SCHEMA_VERSION,
  type Deck,
  type DeckManifest,
  type Slide,
  type SlideManifestEntry,
} from "@/lib/deck/types";
import { ensureDir } from "@/lib/fs-utils";
import { logger } from "@/lib/logger";
import { migrate } from "@/lib/schema-migration";

/**
 * Deck import/export.
 *
 * Canonical transfer layout (used by BOTH the ZIP export/import and the folder
 * import) so round-trips never drop data:
 *   deck.json          — the versioned manifest
 *   slides/{id}.tsx    — one file per slide
 *   assets/**          — deck-local assets (deck-storage does not touch these,
 *                        so import/export copy them directly)
 *
 * Import funnels through deck-storage (createDeck + saveDeck) so the SQLite row
 * and schemaVersion stamping happen for free. Assets are copied separately
 * because deck-storage neither reads nor writes the assets/ directory.
 */

const DECKS_DIR = "decks";
const MANIFEST_NAME = "deck.json";
const SLIDES_PREFIX = "slides/";
const ASSETS_PREFIX = "assets/";
const TSX_EXT = ".tsx";

/** Strips an extra wrapping top-level folder from a zipped deck directory. */
const WRAPPER_DIR_RE = /^[^/]+\/(?=(deck\.json|slides\/|assets\/))/;

/** Splits a relative path on either separator into segments. */
const PATH_SEP_RE = /[/\\]+/;
/** Matches a Windows drive-letter prefix (e.g. "C:"). */
const DRIVE_PREFIX_RE = /^[a-zA-Z]:/;

/**
 * Guard against Zip Slip / path traversal. Asset paths and slide ids come from
 * untrusted ZIP entries or arbitrary folders, so a crafted entry like
 * "../../evil" or "/etc/x" could otherwise escape the deck's assets directory
 * when joined. Returns a safe relative path (forward-slash separated) or null
 * if the path is absolute, drive-qualified, empty, or contains a ".." segment.
 */
function safeRelativePath(rawPath: string): string | null {
  if (!rawPath || DRIVE_PREFIX_RE.test(rawPath)) {
    return null;
  }
  const segments = rawPath.split(PATH_SEP_RE).filter((s) => s.length > 0);
  if (segments.length === 0) {
    return null;
  }
  for (const segment of segments) {
    if (segment === "..") {
      return null;
    }
  }
  // Leading separator (absolute) yields an empty first segment, already filtered
  // out above; rejoin with forward slashes for a normalized relative path.
  return segments.join("/");
}

/**
 * A slide id becomes the basename of slides/{id}.tsx, so it must be a single
 * safe path segment. Reject ids with separators, traversal, or drive prefixes
 * so a crafted entry cannot write a tsx file outside the deck's slides dir.
 */
function safeSlideId(rawId: string): string | null {
  if (!rawId || rawId === "." || rawId === "..") {
    return null;
  }
  if (PATH_SEP_RE.test(rawId) || DRIVE_PREFIX_RE.test(rawId)) {
    return null;
  }
  return rawId;
}

interface ParsedDeckFiles {
  manifest: DeckManifest | null;
  /** slideId -> tsx source */
  slides: Map<string, string>;
  /** relative asset path under assets/ -> bytes */
  assets: Map<string, Uint8Array>;
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function synthesizeManifest(
  title: string,
  slideIds: string[],
  existing: DeckManifest | null
): DeckManifest {
  if (existing) {
    return existing;
  }
  const slides: SlideManifestEntry[] = slideIds.map((id, index) => ({
    id,
    title: `Slide ${index + 1}`,
  }));
  return {
    schemaVersion: DECK_SCHEMA_VERSION,
    title,
    theme: "default",
    slides,
  };
}

/**
 * Turn parsed transfer files into an in-memory Deck for the given id. Manifest
 * order wins; any tsx file not referenced by the manifest is appended so a
 * folder of loose slides still imports fully.
 */
function buildDeckFromFiles(
  id: string,
  fallbackTitle: string,
  parsed: ParsedDeckFiles
): Deck {
  const slideIds = Array.from(parsed.slides.keys());
  const manifest = synthesizeManifest(fallbackTitle, slideIds, parsed.manifest);

  const ordered: Slide[] = [];
  const seen = new Set<string>();
  for (const entry of manifest.slides) {
    const source = parsed.slides.get(entry.id);
    if (source === undefined) {
      continue;
    }
    seen.add(entry.id);
    ordered.push({
      id: entry.id,
      title: entry.title,
      notes: entry.notes,
      source,
    });
  }
  // Append loose slides present on disk but missing from the manifest.
  for (const [slideId, source] of parsed.slides) {
    if (!seen.has(slideId)) {
      ordered.push({ id: slideId, source });
    }
  }

  return {
    id,
    title: manifest.title || fallbackTitle,
    theme: manifest.theme || "default",
    slides: ordered,
  };
}

async function getDeckAssetsDir(id: string): Promise<string> {
  const appData = await appDataDir();
  return join(appData, DECKS_DIR, id, "assets");
}

/**
 * Persist a freshly imported deck: create the SQLite row + folder, write slides
 * via deck-storage, then write assets directly (deck-storage skips assets).
 */
async function materializeDeck(
  deck: Deck,
  assets: Map<string, Uint8Array>
): Promise<void> {
  await createDeck(deck.id, deck.title, deck.theme);
  await saveDeck(deck);

  if (assets.size > 0) {
    const assetsDir = await getDeckAssetsDir(deck.id);
    await ensureDir(assetsDir);
    for (const [relPath, bytes] of assets) {
      const target = await join(assetsDir, relPath);
      // Asset paths may contain subdirectories; ensure the parent exists. Use
      // dirname rather than hand-splitting on "/" so nested assets survive on
      // Windows (where join normalizes separators to "\").
      await ensureDir(await dirname(target));
      await writeFile(target, bytes);
    }
  }
}

function parseManifestBytes(bytes: Uint8Array): DeckManifest | null {
  try {
    const raw = JSON.parse(decodeText(bytes));
    return migrate<DeckManifest>(raw, manifestMigrations, DECK_SCHEMA_VERSION);
  } catch (error) {
    logger.error({ err: error }, "[DeckTransfer] Bad manifest in import");
    return null;
  }
}

/**
 * Import a deck from raw ZIP bytes. Creates a new deck (new id supplied by the
 * caller, typically the gallery thumbnail id) and returns it loaded from disk.
 */
export async function importDeckFromZipBytes(
  id: string,
  fallbackTitle: string,
  zipBytes: Uint8Array
): Promise<Deck | null> {
  const zip = await JSZip.loadAsync(zipBytes);
  const parsed: ParsedDeckFiles = {
    manifest: null,
    slides: new Map(),
    assets: new Map(),
  };

  const fileEntries: { path: string; file: JSZip.JSZipObject }[] = [];
  zip.forEach((path, file) => {
    if (!file.dir) {
      fileEntries.push({ path, file });
    }
  });

  for (const { path, file } of fileEntries) {
    // Tolerate an extra top-level folder (e.g. when a deck dir was zipped whole)
    const normalized = path.replace(WRAPPER_DIR_RE, "");
    if (normalized === MANIFEST_NAME) {
      parsed.manifest = parseManifestBytes(await file.async("uint8array"));
    } else if (
      normalized.startsWith(SLIDES_PREFIX) &&
      normalized.endsWith(TSX_EXT)
    ) {
      const rawId = normalized.slice(
        SLIDES_PREFIX.length,
        normalized.length - TSX_EXT.length
      );
      const slideId = safeSlideId(rawId);
      if (slideId) {
        parsed.slides.set(slideId, decodeText(await file.async("uint8array")));
      }
    } else if (normalized.startsWith(ASSETS_PREFIX)) {
      const rel = safeRelativePath(normalized.slice(ASSETS_PREFIX.length));
      if (rel) {
        parsed.assets.set(rel, await file.async("uint8array"));
      }
    }
  }

  const deck = buildDeckFromFiles(id, fallbackTitle, parsed);
  await materializeDeck(deck, parsed.assets);
  return loadDeck(deck.id);
}

async function collectFolderFiles(
  baseDir: string,
  parsed: ParsedDeckFiles
): Promise<void> {
  const rootEntries = await readDir(baseDir);
  for (const entry of rootEntries) {
    await handleFolderEntry(baseDir, "", entry, parsed);
  }
}

async function handleFolderEntry(
  baseDir: string,
  relPrefix: string,
  entry: DirEntry,
  parsed: ParsedDeckFiles
): Promise<void> {
  const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
  const fullPath = await join(baseDir, rel);

  if (entry.isDirectory) {
    const children = await readDir(fullPath);
    for (const child of children) {
      await handleFolderEntry(baseDir, rel, child, parsed);
    }
    return;
  }

  if (rel === MANIFEST_NAME) {
    parsed.manifest = parseManifestBytes(await readFile(fullPath));
  } else if (rel.startsWith(SLIDES_PREFIX) && rel.endsWith(TSX_EXT)) {
    const slideId = safeSlideId(
      rel.slice(SLIDES_PREFIX.length, rel.length - TSX_EXT.length)
    );
    if (slideId) {
      parsed.slides.set(slideId, decodeText(await readFile(fullPath)));
    }
  } else if (rel.startsWith(ASSETS_PREFIX)) {
    const assetRel = safeRelativePath(rel.slice(ASSETS_PREFIX.length));
    if (assetRel) {
      parsed.assets.set(assetRel, await readFile(fullPath));
    }
  }
}

/**
 * Import a deck from an on-disk folder. The folder may contain deck.json +
 * slides/ + assets/, or just a flat set of *.tsx files (each becomes a slide).
 */
export async function importDeckFromFolder(
  id: string,
  fallbackTitle: string,
  folderPath: string
): Promise<Deck | null> {
  const parsed: ParsedDeckFiles = {
    manifest: null,
    slides: new Map(),
    assets: new Map(),
  };
  await collectFolderFiles(folderPath, parsed);

  // Fallback: a folder of loose *.tsx files at the root (no slides/ subdir).
  if (parsed.slides.size === 0) {
    const entries = await readDir(folderPath);
    for (const entry of entries) {
      if (entry.isFile && entry.name.endsWith(TSX_EXT)) {
        const full = await join(folderPath, entry.name);
        const slideId = safeSlideId(
          entry.name.slice(0, entry.name.length - TSX_EXT.length)
        );
        if (slideId) {
          parsed.slides.set(slideId, decodeText(await readFile(full)));
        }
      }
    }
  }

  const deck = buildDeckFromFiles(id, fallbackTitle, parsed);
  await materializeDeck(deck, parsed.assets);
  return loadDeck(deck.id);
}

/**
 * Read a deck's assets/ directory into a flat map of relative-path -> bytes so
 * the exporter can include them (deck-storage does not expose assets).
 */
async function readDeckAssets(id: string): Promise<Map<string, Uint8Array>> {
  const assets = new Map<string, Uint8Array>();
  const assetsDir = await getDeckAssetsDir(id);
  if (!(await exists(assetsDir))) {
    return assets;
  }

  async function walk(dir: string, prefix: string): Promise<void> {
    const entries = await readDir(dir);
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = await join(dir, entry.name);
      if (entry.isDirectory) {
        await walk(full, rel);
      } else if (entry.isFile) {
        assets.set(rel, await readFile(full));
      }
    }
  }

  await walk(assetsDir, "");
  return assets;
}

/**
 * Export a deck to ZIP bytes using the canonical transfer layout. The output
 * round-trips through importDeckFromZipBytes.
 */
export async function exportDeckToZipBytes(
  deckId: string
): Promise<Uint8Array> {
  const deck = await loadDeck(deckId);
  if (!deck) {
    throw new Error(`Deck not found: ${deckId}`);
  }

  const zip = new JSZip();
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
  zip.file(MANIFEST_NAME, JSON.stringify(manifest, null, 2));

  for (const slide of deck.slides) {
    zip.file(`${SLIDES_PREFIX}${slide.id}${TSX_EXT}`, slide.source);
  }

  const assets = await readDeckAssets(deckId);
  for (const [rel, bytes] of assets) {
    zip.file(`${ASSETS_PREFIX}${rel}`, bytes);
  }

  return zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
}

/**
 * Export a deck to a single self-contained HTML document (string) that renders
 * the slides in any browser with no editor and no network access.
 */
export async function exportDeckToStandaloneHtml(
  deckId: string
): Promise<string> {
  const deck = await loadDeck(deckId);
  if (!deck) {
    throw new Error(`Deck not found: ${deckId}`);
  }
  return buildStandaloneHtml(deck);
}

/** Suggest a filesystem-safe basename for an exported deck file. */
export function suggestExportName(title: string): string {
  const trimmed = title.trim() || "deck";
  return trimmed.replace(/[^a-zA-Z0-9-_ ]/g, "").replace(/\s+/g, "-");
}

/** Convenience used by the folder importer to derive a title from a path. */
export async function deriveFolderTitle(folderPath: string): Promise<string> {
  try {
    const name = await basename(folderPath);
    return name || "Imported Deck";
  } catch {
    return "Imported Deck";
  }
}
