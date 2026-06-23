import { create } from "zustand";
import { getDb } from "@/lib/db";
import {
  type DeckSnapshot,
  deleteAllDeckRevisionData,
  deleteDeckRevisionData,
  loadDeckRevisionData,
  saveDeckRevisionData,
} from "@/lib/deck/deck-recovery-storage";
import type { Slide } from "@/lib/deck/types";
import { logger } from "@/lib/logger";

export interface DeckRevisionMeta {
  id: string;
  deckId: string;
  createdAt: number;
  name: string;
}

const MAX_DECK_REVISIONS = 20;

interface DeckRevisionState {
  revisions: DeckRevisionMeta[];
  isLoading: boolean;
  loadRevisions: (deckId: string) => Promise<void>;
  createRevision: (
    deckId: string,
    snapshot: { title: string; theme: string; slides: Slide[] },
    name?: string
  ) => Promise<void>;
  restoreRevision: (
    revisionId: string,
    deckId: string
  ) => Promise<DeckSnapshot | null>;
  deleteRevision: (id: string, deckId: string) => Promise<void>;
  purgeDeckRevisions: (deckId: string) => Promise<void>;
}

export const useDeckRevisionStore = create<DeckRevisionState>()((set, get) => ({
  revisions: [],
  isLoading: false,

  loadRevisions: async (deckId) => {
    set({ isLoading: true });
    try {
      const db = await getDb();
      const results = await db.select<DeckRevisionMeta[]>(
        "SELECT id, deckId, createdAt, name FROM deck_revisions WHERE deckId = $1 ORDER BY createdAt DESC",
        [deckId]
      );
      set({ revisions: results, isLoading: false });
    } catch (error) {
      logger.error({ err: error, deckId }, "[DeckRevisions] Failed to load");
      set({ isLoading: false });
    }
  },

  createRevision: async (deckId, snapshot, name) => {
    const id = crypto.randomUUID();
    const now = Date.now();
    const revName = name ?? new Date(now).toLocaleString();
    try {
      await saveDeckRevisionData(deckId, id, snapshot);
      const db = await getDb();
      await db.execute(
        "INSERT INTO deck_revisions (id, deckId, createdAt, name) VALUES ($1, $2, $3, $4)",
        [id, deckId, now, revName]
      );
      // Prune oldest beyond MAX_DECK_REVISIONS.
      const all = await db.select<{ id: string }[]>(
        "SELECT id FROM deck_revisions WHERE deckId = $1 ORDER BY createdAt DESC",
        [deckId]
      );
      if (all.length > MAX_DECK_REVISIONS) {
        const toDelete = all.slice(MAX_DECK_REVISIONS);
        for (const rev of toDelete) {
          await deleteDeckRevisionData(deckId, rev.id);
          await db.execute("DELETE FROM deck_revisions WHERE id = $1", [
            rev.id,
          ]);
        }
      }
      await get().loadRevisions(deckId);
    } catch (error) {
      logger.error({ err: error, deckId }, "[DeckRevisions] Failed to create");
    }
  },

  restoreRevision: async (revisionId, deckId) => {
    try {
      return await loadDeckRevisionData(deckId, revisionId);
    } catch (error) {
      logger.error(
        { err: error, deckId, revisionId },
        "[DeckRevisions] Failed to restore"
      );
      return null;
    }
  },

  deleteRevision: async (id, deckId) => {
    try {
      await deleteDeckRevisionData(deckId, id);
      const db = await getDb();
      await db.execute("DELETE FROM deck_revisions WHERE id = $1", [id]);
      set((state) => ({
        revisions: state.revisions.filter((r) => r.id !== id),
      }));
    } catch (error) {
      logger.error({ err: error, deckId }, "[DeckRevisions] Failed to delete");
    }
  },

  purgeDeckRevisions: async (deckId) => {
    try {
      await deleteAllDeckRevisionData(deckId);
      const db = await getDb();
      await db.execute("DELETE FROM deck_revisions WHERE deckId = $1", [
        deckId,
      ]);
      set({ revisions: [] });
    } catch (error) {
      logger.error({ err: error, deckId }, "[DeckRevisions] Failed to purge");
    }
  },
}));
