/**
 * Single source of truth for every persisted-data schema version in the app.
 * Both backup export and backup import read from this map, so they can't drift.
 * The CLAUDE.md contract requires every versioned surface to be enumerated here.
 */
export const DATA_SCHEMA_VERSIONS = {
  layers: 1,
  recovery: 1,
  revisions: 1,
  aiProjects: 1,
  decks: 2,
  // Crash-recovery snapshots for code decks at recovery/decks/{deckId}.json.
  deckRecovery: 1,
  // Named revision save points for code decks at
  // revisions/decks/{deckId}/{revId}.json.
  deckRevisions: 1,
  // Local deck templates at templates/{id}/template.json. The per-template
  // cover.webp is a REGENERABLE binary preview (like the slide thumbnails
  // below), so it carries no schemaVersion of its own.
  templates: 1,
  // Note: per-slide preview thumbnails live at
  // decks/{id}/thumbnails/{slideId}.webp. They are a REGENERABLE binary cache
  // derived from the already-versioned deck.json + slide source, so they carry
  // no schemaVersion of their own (a version stamp on an opaque binary cannot be
  // stamped or migrated). The decks/ directory below already enrolls them in
  // backups; a missing/stale webp falls back to a placeholder and is rebuilt
  // when the slide is next viewed in the editor.
} as const;

export type DataSchemaKey = keyof typeof DATA_SCHEMA_VERSIONS;

/**
 * Top-level appdata directories included in backup export and removed by wipe.
 * Add a new directory in ONE place, not two.
 */
export const APP_DATA_DIRS = [
  "thumbnails",
  "trash",
  "revisions",
  "recovery",
  "ai-projects",
  "decks",
  "templates",
] as const;

/**
 * Top-level appdata files that the export ZIPs and the wipe removes.
 * (Database WAL/SHM are skipped on import — Rust regenerates them — but are
 * included in the export for completeness.)
 */
export const APP_DATA_FILES = [
  "gallery.db",
  "embeddings.db",
  "embeddings.db-wal",
  "embeddings.db-shm",
  "settings.json",
  "license.json",
] as const;
