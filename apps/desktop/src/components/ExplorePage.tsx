import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@repo/ui/context-menu";
import { LayoutTemplate, Loader2, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { sileo } from "sileo";
import { EmptyState } from "@/components/gallery/EmptyState";
import { createDeck, saveDeck } from "@/lib/deck/deck-storage";
import {
  buildDeckFromTemplate,
  deleteTemplate,
  listTemplates,
  type TemplateListItem,
} from "@/lib/deck/template-storage";
import { logger } from "@/lib/logger";
import { click as playClick } from "@/lib/sounds";
import type { ThumbnailItem } from "@/stores/use-gallery-store";
import { useTabsStore } from "@/stores/use-tabs-store";

interface ExplorePageProps {
  onRemix: (thumbnailUrl: string, title: string) => void;
  onClose: () => void;
  onSettings: () => void;
}

/**
 * Local template library (U8). Lists templates saved from the deck editor with
 * a cover preview, and scaffolds a fresh working deck from a template before
 * opening it in a tab. Templates are stored as files under templates/{id}/ (see
 * lib/deck/template-storage.ts); this view re-reads them on each mount so newly
 * saved templates appear without a manual refresh.
 */
export function ExplorePage(_props: ExplorePageProps) {
  const [templates, setTemplates] = useState<TemplateListItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [scaffoldingId, setScaffoldingId] = useState<string | null>(null);
  const openTab = useTabsStore((s) => s.openTab);

  // Guards a stale async load from overwriting a newer one.
  const loadTokenRef = useRef(0);

  const loadList = useCallback(async () => {
    const token = loadTokenRef.current + 1;
    loadTokenRef.current = token;
    try {
      const items = await listTemplates();
      if (loadTokenRef.current === token) {
        setTemplates(items);
      }
    } catch (error) {
      logger.error({ err: error }, "[ExplorePage] Failed to load templates");
    } finally {
      if (loadTokenRef.current === token) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadList().catch((error) => {
      logger.error({ err: error }, "[ExplorePage] Template load rejected");
    });
  }, [loadList]);

  const handleNewFromTemplate = useCallback(
    async (template: TemplateListItem) => {
      if (scaffoldingId) {
        return;
      }
      playClick();
      setScaffoldingId(template.id);
      try {
        const newDeckId = crypto.randomUUID();
        const name = `${template.name} copy`;
        const deck = await buildDeckFromTemplate(template.id, newDeckId, name);
        if (!deck) {
          sileo.error({ title: "Template could not be loaded" });
          return;
        }
        // createDeck inserts the SQLite row + empty folder; saveDeck then writes
        // the manifest/slide files and syncs slideCount. Reusing both keeps the
        // row and manifest in lockstep instead of hand-writing files.
        await createDeck(newDeckId, name, deck.theme);
        await saveDeck(deck);
        const now = Date.now();
        const thumbnail: ThumbnailItem = {
          id: newDeckId,
          name,
          createdAt: now,
          updatedAt: now,
        };
        openTab(thumbnail);
        sileo.success({ title: `Created "${name}" from template` });
      } catch (error) {
        logger.error(
          { err: error, templateId: template.id },
          "[ExplorePage] Failed to scaffold deck from template"
        );
        sileo.error({ title: "Failed to create deck from template" });
      } finally {
        setScaffoldingId(null);
      }
    },
    [openTab, scaffoldingId]
  );

  const handleDeleteTemplate = useCallback(
    async (template: TemplateListItem) => {
      await deleteTemplate(template.id);
      setTemplates((current) => current.filter((t) => t.id !== template.id));
      sileo.info({ title: `Deleted template "${template.name}"` });
    },
    []
  );

  if (isLoading) {
    return (
      <div
        className="relative mx-1 mb-1 flex flex-1 flex-col items-center justify-center gap-4 overflow-hidden rounded-xl border-2 border-border bg-background"
        data-dialog-container="active"
      >
        <Loader2 className="size-10 animate-spin text-muted-foreground" />
        <p className="text-muted-foreground text-sm">Loading templates...</p>
      </div>
    );
  }

  return (
    <div
      className="relative mx-1 mb-1 flex flex-1 flex-col overflow-hidden rounded-xl border-2 border-border bg-background"
      data-dialog-container="active"
    >
      {templates.length === 0 ? (
        <EmptyState
          description='Save a deck as a template with "Save as template" in the deck editor, then create new decks from it here.'
          icon={<LayoutTemplate className="size-10" />}
          title="No templates yet"
        />
      ) : (
        <>
          <div className="flex items-center justify-between px-6 pt-5 pb-3">
            <h1 className="font-semibold text-lg">Templates</h1>
          </div>
          <div className="flex-1 overflow-y-auto px-6 pb-6">
            <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {templates.map((template) => (
                <li key={template.id}>
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <button
                        className="group flex w-full flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-colors hover:border-primary disabled:opacity-60"
                        disabled={scaffoldingId !== null}
                        onClick={() => handleNewFromTemplate(template)}
                        type="button"
                      >
                        <div className="flex aspect-video items-center justify-center overflow-hidden bg-muted">
                          {template.coverUrl ? (
                            // biome-ignore lint/performance/noImgElement: Desktop Vite app (not Next.js); the cover is a local webp data URL.
                            <img
                              alt={`Cover of ${template.name}`}
                              className="h-full w-full object-cover"
                              height={360}
                              src={template.coverUrl}
                              width={640}
                            />
                          ) : (
                            <LayoutTemplate className="size-10 text-muted-foreground opacity-40" />
                          )}
                        </div>
                        <div className="flex flex-col gap-0.5 p-3">
                          <span className="truncate font-medium text-sm">
                            {template.name}
                          </span>
                          <span className="flex items-center gap-1 text-muted-foreground text-xs">
                            {scaffoldingId === template.id ? (
                              <>
                                <Loader2 className="size-3 animate-spin" />
                                Creating deck...
                              </>
                            ) : (
                              <>
                                <Plus className="size-3" />
                                {template.slideCount === 1
                                  ? "1 slide"
                                  : `${template.slideCount} slides`}
                              </>
                            )}
                          </span>
                        </div>
                      </button>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuItem
                        onClick={() => handleNewFromTemplate(template)}
                      >
                        <Plus className="mr-2 size-4" />
                        New deck from template
                      </ContextMenuItem>
                      <ContextMenuItem
                        onClick={() => handleDeleteTemplate(template)}
                        variant="destructive"
                      >
                        Delete template
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
