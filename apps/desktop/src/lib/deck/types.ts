/**
 * Deck data model + versioned manifest types.
 *
 * A deck lives on disk as a folder under the app data dir:
 *
 *   decks/{id}/
 *     deck.json        -- the manifest (versioned, see DeckManifest)
 *     slides/{id}.tsx  -- one file per slide, each default-exports a component
 *     assets/          -- images / fonts / other static assets
 *
 * The manifest stores only metadata and an ordered list of slide references.
 * Slide *source code* is never inlined into deck.json; it lives in the
 * slides/*.tsx files. This keeps deck.json small and the TSX files editable as
 * real source.
 */

/** Current on-disk schema version for the deck manifest (deck.json). */
export const DECK_SCHEMA_VERSION = 1;

/**
 * A reference to a slide as stored in the manifest's ordered slide list.
 * This is the lightweight pointer: it carries ordering + metadata, but not the
 * slide's source code (which lives in slides/{id}.tsx).
 */
export interface SlideRef {
  /** Stable slide id; also the filename stem of slides/{id}.tsx. */
  id: string;
  /** Human-readable slide title shown in the deck outline. */
  title: string;
}

/**
 * The deck.json manifest. Versioned per the data-versioning contract: every
 * read runs migrate() and every write stamps the current schemaVersion.
 */
export interface DeckManifest {
  schemaVersion: number;
  /** Deck title (maps to the SQLite `name` column). */
  title: string;
  /** Theme name. Stored as a string so it round-trips cleanly to DB `theme`. */
  theme: string;
  /** Ordered list of slides; array order is the presentation order. */
  slides: SlideRef[];
}

/**
 * A fully-loaded slide: the manifest metadata plus its TSX source code read
 * from slides/{id}.tsx.
 */
export interface Slide {
  id: string;
  title: string;
  /** The TSX source; default-exports a slide component. */
  source: string;
}

/**
 * A fully-loaded deck: manifest metadata plus the ordered, source-carrying
 * slides. This is what load() returns and save() accepts.
 */
export interface Deck {
  id: string;
  title: string;
  theme: string;
  /** Ordered slides with source code. */
  slides: Slide[];
  createdAt: number;
  updatedAt: number;
}

/**
 * A row in the SQLite `decks` index table. The filesystem is the source of
 * truth; this table exists so later units can list/sort decks without reading
 * every folder.
 */
export interface DeckRow {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  theme: string;
  slideCount: number;
}
