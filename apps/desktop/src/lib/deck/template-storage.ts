import { appDataDir, join } from "@tauri-apps/api/path";
import {
  exists,
  readDir,
  readFile,
  remove,
  writeFile,
} from "@tauri-apps/plugin-fs";
import type { Deck, Slide } from "@/lib/deck/types";
import { bytesToDataUrl, ensureDir } from "@/lib/fs-utils";
import { logger } from "@/lib/logger";
import { migrate } from "@/lib/schema-migration";

/**
 * Local deck template library.
 *
 * A template is a reusable, frozen copy of a deck's slides + theme that "new
 * deck from template" scaffolds a fresh working deck from. Templates live under
 * a dedicated top-level appdata dir so they ride existing backups (enrolled in
 * APP_DATA_DIRS) without entangling the live decks/ tree:
 *
 *   templates/{id}/template.json  : versioned manifest (this file's type)
 *   templates/{id}/slides/*.tsx   : one file per slide (component source)
 *   templates/{id}/cover.webp     : optional preview cover (regenerable binary)
 *
 * The manifest is the single source of truth for slide ORDER and source; the
 * per-slide tsx files mirror the deck storage layout for parity, but the
 * template manifest also inlines the source so a template is self-contained and
 * cheap to scaffold from without a second read pass. Per the data-versioning
 * contract the manifest carries a numeric schemaVersion, is run through
 * migrate() on read, and is stamped with the current version on write. The
 * cover.webp is a REGENERABLE binary derived from the slide source, so (like the
 * per-slide deck thumbnails) it carries no schemaVersion of its own.
 */

export const TEMPLATE_SCHEMA_VERSION = 1;

const TEMPLATES_DIR = "templates";
const COVER_FILE = "cover.webp";
const COVER_MIME = "image/webp";

/** One slide frozen into a template. Mirrors the deck snapshot slide shape. */
export interface TemplateSlide {
  id: string;
  title?: string;
  source: string;
  notes?: string;
}

/**
 * The on-disk template.json manifest. Persisted; must stay forwards/backwards
 * compatible per the data-versioning contract: only add new optional fields.
 */
export interface TemplateManifest {
  schemaVersion: number;
  /** Stable template id (also the folder name under templates/). */
  id: string;
  /** Display name of the template. */
  name: string;
  /** Theme identifier copied from the source deck. */
  theme: string;
  /** When the template was created (ms epoch). */
  createdAt: number;
  /** Frozen, ordered slides. Array order is the deck order. */
  slides: TemplateSlide[];
}

/** A template list entry for the browse view, with its resolved cover. */
export interface TemplateListItem {
  id: string;
  name: string;
  theme: string;
  createdAt: number;
  slideCount: number;
  coverUrl: string | null;
}

// v0 (no schemaVersion field) -> v1: same shape, just stamp the version. Future
// changes add a migrateV1ToV2 here and bump TEMPLATE_SCHEMA_VERSION.
const stampV1 = (d: Record<string, unknown>) => ({ ...d, schemaVersion: 1 });

const templateMigrations = {
  0: stampV1,
} as const;

async function getTemplatesBaseDir(): Promise<string> {
  const appData = await appDataDir();
  return join(appData, TEMPLATES_DIR);
}

async function getTemplateDir(id: string): Promise<string> {
  const base = await getTemplatesBaseDir();
  return join(base, id);
}

async function getTemplateSlidesDir(id: string): Promise<string> {
  const dir = await getTemplateDir(id);
  return join(dir, "slides");
}

async function templateManifestPath(id: string): Promise<string> {
  const dir = await getTemplateDir(id);
  return join(dir, "template.json");
}

async function templateCoverPath(id: string): Promise<string> {
  const dir = await getTemplateDir(id);
  return join(dir, COVER_FILE);
}

function toTemplateSlides(slides: Slide[]): TemplateSlide[] {
  return slides.map((s) => ({
    id: s.id,
    title: s.title,
    source: s.source,
    notes: s.notes,
  }));
}

async function readTemplateManifest(
  id: string
): Promise<TemplateManifest | null> {
  const path = await templateManifestPath(id);
  if (!(await exists(path))) {
    return null;
  }
  const bytes = await readFile(path);
  const raw = JSON.parse(new TextDecoder().decode(bytes));
  return migrate<TemplateManifest>(
    raw,
    templateMigrations,
    TEMPLATE_SCHEMA_VERSION
  );
}

/**
 * Save a deck snapshot as a reusable local template. Writes the versioned
 * template.json manifest, one tsx file per slide, and (best effort) copies the
 * provided cover bytes to cover.webp for the browse preview. Returns the new
 * template id.
 *
 * `coverBytes` should be the source deck's cached cover (see U9 thumbnails); a
 * missing cover just falls back to a placeholder in the browse view.
 */
export async function saveDeckAsTemplate(
  source: { name: string; theme: string; slides: Slide[] },
  coverBytes: Uint8Array | null
): Promise<string> {
  const id = crypto.randomUUID();
  const dir = await getTemplateDir(id);
  await ensureDir(dir);
  const slidesDir = await getTemplateSlidesDir(id);
  await ensureDir(slidesDir);

  const slides = toTemplateSlides(source.slides);
  const manifest: TemplateManifest = {
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    id,
    name: source.name,
    theme: source.theme,
    createdAt: Date.now(),
    slides,
  };
  await writeFile(
    await templateManifestPath(id),
    new TextEncoder().encode(JSON.stringify(manifest))
  );

  for (const slide of slides) {
    await writeFile(
      await join(slidesDir, `${slide.id}.tsx`),
      new TextEncoder().encode(slide.source)
    );
  }

  if (coverBytes) {
    try {
      await writeFile(await templateCoverPath(id), coverBytes);
    } catch (error) {
      logger.error(
        { err: error, templateId: id },
        "[Templates] Failed to write cover"
      );
    }
  }

  return id;
}

/** Load a single template's cover.webp as a data URL, or null if absent. */
async function loadTemplateCoverUrl(id: string): Promise<string | null> {
  try {
    const path = await templateCoverPath(id);
    if (!(await exists(path))) {
      return null;
    }
    const bytes = await readFile(path);
    return bytesToDataUrl(bytes, COVER_MIME);
  } catch (error) {
    logger.error(
      { err: error, templateId: id },
      "[Templates] Failed to load cover"
    );
    return null;
  }
}

/**
 * List all local templates (newest first) with their resolved cover preview.
 * A template folder missing or with a corrupt manifest is skipped rather than
 * failing the whole list.
 */
export async function listTemplates(): Promise<TemplateListItem[]> {
  try {
    const base = await getTemplatesBaseDir();
    if (!(await exists(base))) {
      return [];
    }
    const entries = await readDir(base);
    const items: TemplateListItem[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory) {
        continue;
      }
      const manifest = await readTemplateManifest(entry.name).catch(() => null);
      if (!manifest) {
        continue;
      }
      const coverUrl = await loadTemplateCoverUrl(entry.name).catch(() => null);
      items.push({
        id: manifest.id,
        name: manifest.name,
        theme: manifest.theme,
        createdAt: manifest.createdAt,
        slideCount: manifest.slides.length,
        coverUrl,
      });
    }
    return items.sort((a, b) => b.createdAt - a.createdAt);
  } catch (error) {
    logger.error({ err: error }, "[Templates] Failed to list");
    return [];
  }
}

/**
 * Build a fresh Deck from a template, assigning new slide ids so the scaffolded
 * deck is fully independent of the template (and of any other deck made from
 * it). The caller is responsible for createDeck()/saveDeck() persistence. Returns
 * null if the template manifest is missing.
 */
export async function buildDeckFromTemplate(
  templateId: string,
  newDeckId: string,
  name: string
): Promise<Deck | null> {
  const manifest = await readTemplateManifest(templateId);
  if (!manifest) {
    return null;
  }
  const slides: Slide[] = manifest.slides.map((s) => ({
    id: crypto.randomUUID(),
    title: s.title,
    source: s.source,
    notes: s.notes,
  }));
  return {
    id: newDeckId,
    title: name,
    theme: manifest.theme,
    slides,
  };
}

/** Delete a template's folder (manifest, slide files, cover). */
export async function deleteTemplate(id: string): Promise<void> {
  try {
    const dir = await getTemplateDir(id);
    if (await exists(dir)) {
      await remove(dir, { recursive: true });
    }
  } catch (error) {
    logger.error(
      { err: error, templateId: id },
      "[Templates] Failed to delete"
    );
  }
}
