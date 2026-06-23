import { Button } from "@repo/ui/button";
import { FileStack, Loader2, Plus, Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { EmptyState } from "@/components/gallery/EmptyState";
import { listDecks, loadDeckCoverUrl } from "@/lib/deck/deck-storage";
import type { DeckRecord } from "@/lib/deck/types";
import { logger } from "@/lib/logger";
import { click as playClick } from "@/lib/sounds";
import type { ThumbnailItem } from "@/stores/use-gallery-store";
import { useTabsStore } from "@/stores/use-tabs-store";

interface MyDecksProps {
  /**
   * Whether this view is currently shown. The gallery stays mounted across
   * navigation, so the deck list is (re)loaded each time the view becomes
   * visible to pick up decks created/updated elsewhere.
   */
  visible: boolean;
  /** Open the New Project dialog (decks are materialised from new projects). */
  onNewProjectClick: () => void;
  /** Open the AI deck generation dialog (prompt/outline to a new deck). */
  onGenerateClick: () => void;
}

/**
 * Build the minimal ThumbnailItem the tab store needs from a deck row. Decks are
 * keyed by the same id the editor uses (deckId === tab.thumbnailId), so this
 * reuses the existing openTab flow without any new store API. Opening a deck
 * whose id has no gallery thumbnail still works because App.tsx renders the
 * DeckEditor from the tab's own name.
 */
function deckToThumbnail(deck: DeckRecord): ThumbnailItem {
  return {
    id: deck.id,
    name: deck.name,
    createdAt: deck.createdAt,
    updatedAt: deck.updatedAt,
  };
}

interface DeckCardModel extends DeckRecord {
  coverUrl: string | null;
}

export function MyDecks({
  visible,
  onNewProjectClick,
  onGenerateClick,
}: MyDecksProps) {
  const [decks, setDecks] = useState<DeckCardModel[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const openTab = useTabsStore((s) => s.openTab);

  // Guards against a stale async load overwriting a newer one when the view is
  // shown/hidden quickly.
  const loadTokenRef = useRef(0);

  const loadDecksList = useCallback(async () => {
    const token = loadTokenRef.current + 1;
    loadTokenRef.current = token;
    try {
      const records = await listDecks();
      // Resolve covers in parallel; a missing cover is just null (placeholder).
      const withCovers = await Promise.all(
        records.map(async (record) => {
          const coverUrl = await loadDeckCoverUrl(record.id).catch(() => null);
          return { ...record, coverUrl };
        })
      );
      if (loadTokenRef.current === token) {
        setDecks(withCovers);
      }
    } catch (error) {
      logger.error({ err: error }, "[MyDecks] Failed to load decks");
    } finally {
      if (loadTokenRef.current === token) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!visible) {
      return;
    }
    loadDecksList().catch((error) => {
      logger.error({ err: error }, "[MyDecks] Deck load rejected");
    });
  }, [visible, loadDecksList]);

  const handleOpenDeck = useCallback(
    (deck: DeckRecord) => {
      playClick();
      openTab(deckToThumbnail(deck));
    },
    [openTab]
  );

  if (isLoading) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4">
        <Loader2 className="size-10 animate-spin text-muted-foreground" />
        <p className="text-muted-foreground text-sm">Loading decks...</p>
      </div>
    );
  }

  if (decks.length === 0) {
    return (
      <div className="flex flex-1 flex-col overflow-hidden p-6">
        <EmptyState
          action={{
            label: "New deck",
            icon: <Plus className="size-4" />,
            onClick: onNewProjectClick,
          }}
          description="Create a deck to get started"
          icon={<FileStack className="size-10" />}
          title="No decks yet"
        />
        <div className="mt-4 flex justify-center">
          <Button onClick={onGenerateClick} type="button" variant="outline">
            <Sparkles className="mr-1 size-4" />
            Generate with AI
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex items-center justify-between px-6 pt-5 pb-3">
        <h1 className="font-semibold text-lg">My Decks</h1>
        <div className="flex items-center gap-2">
          <Button onClick={onGenerateClick} size="sm" variant="outline">
            <Sparkles className="mr-1 size-4" />
            Generate with AI
          </Button>
          <Button onClick={onNewProjectClick} size="sm" variant="outline">
            <Plus className="mr-1 size-4" />
            New deck
          </Button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-6 pb-6">
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {decks.map((deck) => (
            <li key={deck.id}>
              <button
                className="group flex w-full flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-colors hover:border-primary"
                onClick={() => handleOpenDeck(deck)}
                type="button"
              >
                <div className="flex aspect-video items-center justify-center overflow-hidden bg-muted">
                  {deck.coverUrl ? (
                    // biome-ignore lint/performance/noImgElement: This is a desktop Vite app, not Next.js; the cover is a local webp data URL.
                    <img
                      alt={`Cover of ${deck.name}`}
                      className="h-full w-full object-cover"
                      height={360}
                      src={deck.coverUrl}
                      width={640}
                    />
                  ) : (
                    <FileStack className="size-10 text-muted-foreground opacity-40" />
                  )}
                </div>
                <div className="flex flex-col gap-0.5 p-3">
                  <span className="truncate font-medium text-sm">
                    {deck.name}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {deck.slideCount === 1
                      ? "1 slide"
                      : `${deck.slideCount} slides`}
                  </span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
