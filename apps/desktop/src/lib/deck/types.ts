/**
 * Deck data model + persisted manifest types.
 *
 * A deck is a folder under the app data dir:
 *   decks/{id}/deck.json   — the versioned manifest (this file's types)
 *   decks/{id}/slides/*.tsx — one file per slide, each default-exporting a component
 *   decks/{id}/assets/      — deck-local assets
 *
 * The manifest holds only metadata + the ordered slide list. The TSX source for
 * each slide lives in its own file (slides/{slideId}.tsx), never inline in the
 * manifest. Array order in `slides` IS the presentation order.
 */

/**
 * Current manifest schema version.
 *
 * v1 -> v2: added optional per-slide `notes` (speaker notes). Absent notes mean
 * "no notes", so the addition is behavior-neutral for old manifests.
 *
 * Bump + add a migration on any change.
 */
export const DECK_SCHEMA_VERSION = 2;

/**
 * One slide's metadata as stored in the manifest. The actual component source
 * is kept in `slides/{id}.tsx`; this is only the ordering/labelling record.
 */
export interface SlideManifestEntry {
  /** Stable slide id; also the basename of its tsx file (slides/{id}.tsx). */
  id: string;
  /** Optional human-friendly title shown in the deck outline. */
  title?: string;
  /**
   * Optional speaker notes for this slide (added in schema v2). Not rendered in
   * the presented slide; absent means no notes.
   */
  notes?: string;
}

/**
 * The on-disk deck.json manifest. Persisted; must stay forwards/backwards
 * compatible per the data-versioning contract.
 */
export interface DeckManifest {
  schemaVersion: number;
  /** Display title of the deck. */
  title: string;
  /** Theme identifier applied to the deck (scalar; e.g. "default", "dark"). */
  theme: string;
  /** Ordered list of slides. Array order is the deck order. */
  slides: SlideManifestEntry[];
}

/**
 * A slide loaded into memory: its manifest entry plus the TSX source read from
 * slides/{id}.tsx.
 */
export interface Slide {
  id: string;
  title?: string;
  /** TSX source code that default-exports the slide component. */
  source: string;
  /** Optional speaker notes for this slide (schema v2). Absent means none. */
  notes?: string;
}

/**
 * A deck loaded into memory: manifest metadata plus fully materialised slides.
 */
export interface Deck {
  id: string;
  title: string;
  theme: string;
  slides: Slide[];
}

/** SQLite row mirror for the `decks` table (gallery list metadata). */
export interface DeckRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  theme: string | null;
  slideCount: number;
}
