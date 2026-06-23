import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@repo/ui/context-menu";
import { Globe, LayoutTemplate, Loader2, Lock, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { sileo } from "sileo";
import { EmptyState } from "@/components/gallery/EmptyState";
import { createDeck, saveDeck } from "@/lib/deck/deck-storage";
import { importDeckFromZipBytes } from "@/lib/deck/deck-transfer";
import {
  downloadSharedTemplate,
  isSharedTemplatesAvailable,
  listSharedTemplates,
  SharedTemplateError,
  type SharedTemplateListItem,
} from "@/lib/deck/shared-templates";
import {
  buildDeckFromTemplate,
  deleteTemplate,
  listTemplates,
  type TemplateListItem,
} from "@/lib/deck/template-storage";
import { logger } from "@/lib/logger";
import { click as playClick } from "@/lib/sounds";
import {
  type ThumbnailItem,
  useGalleryStore,
} from "@/stores/use-gallery-store";
import { useTabsStore } from "@/stores/use-tabs-store";

type ExploreTab = "local" | "shared";

interface ExplorePageProps {
  onRemix: (thumbnailUrl: string, title: string) => void;
  onClose: () => void;
  onSettings: () => void;
}

// 1x1 transparent PNG used as the gallery preview for an imported shared
// template; the real content lives in the deck folder once imported.
const PLACEHOLDER_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAA1JREFUGFdj+P///38ACfsD/QVkeKcAAAAASUVORK5CYII=";

/**
 * Local template library (U8). Lists templates saved from the deck editor with
 * a cover preview, and scaffolds a fresh working deck from a template before
 * opening it in a tab. Templates are stored as files under templates/{id}/ (see
 * lib/deck/template-storage.ts); this view re-reads them on each mount so newly
 * saved templates appear without a manual refresh.
 */
export function ExplorePage(_props: ExplorePageProps) {
  const [activeTab, setActiveTab] = useState<ExploreTab>("local");
  const [templates, setTemplates] = useState<TemplateListItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [scaffoldingId, setScaffoldingId] = useState<string | null>(null);
  const [sharedTemplates, setSharedTemplates] = useState<
    SharedTemplateListItem[]
  >([]);
  const [isSharedLoading, setIsSharedLoading] = useState(false);
  const [sharedError, setSharedError] = useState<string | null>(null);
  const [importingId, setImportingId] = useState<string | null>(null);
  const sharedAvailable = isSharedTemplatesAvailable();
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

  // Guards a stale shared-list load from overwriting a newer one.
  const sharedLoadTokenRef = useRef(0);

  const loadSharedList = useCallback(async () => {
    if (!sharedAvailable) {
      return;
    }
    const token = sharedLoadTokenRef.current + 1;
    sharedLoadTokenRef.current = token;
    setIsSharedLoading(true);
    setSharedError(null);
    try {
      const items = await listSharedTemplates();
      if (sharedLoadTokenRef.current === token) {
        setSharedTemplates(items);
      }
    } catch (error) {
      logger.error(
        { err: error },
        "[ExplorePage] Failed to load shared templates"
      );
      if (sharedLoadTokenRef.current === token) {
        setSharedError(
          error instanceof Error
            ? error.message
            : "Failed to load shared templates"
        );
      }
    } finally {
      if (sharedLoadTokenRef.current === token) {
        setIsSharedLoading(false);
      }
    }
  }, [sharedAvailable]);

  useEffect(() => {
    if (activeTab !== "shared") {
      return;
    }
    loadSharedList().catch((error) => {
      logger.error(
        { err: error },
        "[ExplorePage] Shared template load rejected"
      );
    });
  }, [activeTab, loadSharedList]);

  const handleImportShared = useCallback(
    async (template: SharedTemplateListItem) => {
      if (importingId) {
        return;
      }
      playClick();
      setImportingId(template.id);
      try {
        const { name, bytes } = await downloadSharedTemplate(template.id);
        const title = name || template.name;
        // Reuse the U6 ZIP importer + gallery/tab registration so the SQLite
        // row, deck files, and schemaVersion stamping all happen for free.
        const { addThumbnail } = useGalleryStore.getState();
        const deckId = await addThumbnail(PLACEHOLDER_PNG, title);
        await importDeckFromZipBytes(deckId, title, bytes);
        const thumbnail = useGalleryStore
          .getState()
          .thumbnails.find((t) => t.id === deckId);
        if (thumbnail) {
          openTab(thumbnail);
        }
        sileo.success({ title: `Imported "${title}"` });
      } catch (error) {
        logger.error(
          { err: error, templateId: template.id },
          "[ExplorePage] Failed to import shared template"
        );
        const message =
          error instanceof SharedTemplateError
            ? error.message
            : "Failed to import template";
        sileo.error({ title: message });
      } finally {
        setImportingId(null);
      }
    },
    [importingId, openTab]
  );

  const renderLocal = () => {
    if (isLoading) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-4">
          <Loader2 className="size-10 animate-spin text-muted-foreground" />
          <p className="text-muted-foreground text-sm">Loading templates...</p>
        </div>
      );
    }
    if (templates.length === 0) {
      return (
        <EmptyState
          description='Save a deck as a template with "Save as template" in the deck editor, then create new decks from it here.'
          icon={<LayoutTemplate className="size-10" />}
          title="No templates yet"
        />
      );
    }
    return (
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
    );
  };

  const renderShared = () => {
    if (!sharedAvailable) {
      return (
        <EmptyState
          description="Connect a Slideck server (set VITE_SERVER_URL) to browse and import templates shared by the community."
          icon={<Globe className="size-10" />}
          title="Shared templates unavailable"
        />
      );
    }
    if (isSharedLoading) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-4">
          <Loader2 className="size-10 animate-spin text-muted-foreground" />
          <p className="text-muted-foreground text-sm">
            Loading shared templates...
          </p>
        </div>
      );
    }
    if (sharedError) {
      return (
        <EmptyState
          description={sharedError}
          icon={<Globe className="size-10" />}
          title="Could not load shared templates"
        />
      );
    }
    if (sharedTemplates.length === 0) {
      return (
        <EmptyState
          description="No templates have been shared yet. Check back later."
          icon={<Globe className="size-10" />}
          title="No shared templates"
        />
      );
    }
    return (
      <div className="flex-1 overflow-y-auto px-6 pb-6">
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {sharedTemplates.map((template) => (
            <li key={template.id}>
              <button
                className="group flex w-full flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-colors hover:border-primary disabled:opacity-60"
                disabled={importingId !== null}
                onClick={() => handleImportShared(template)}
                type="button"
              >
                <div className="relative flex aspect-video items-center justify-center overflow-hidden bg-muted">
                  {template.coverDataUrl ? (
                    // biome-ignore lint/performance/noImgElement: Desktop Vite app (not Next.js); the cover is a webp data URL.
                    <img
                      alt={`Cover of ${template.name}`}
                      className="h-full w-full object-cover"
                      height={360}
                      src={template.coverDataUrl}
                      width={640}
                    />
                  ) : (
                    <LayoutTemplate className="size-10 text-muted-foreground opacity-40" />
                  )}
                  {template.isPaid ? (
                    <span className="absolute top-2 right-2 flex items-center gap-1 rounded-full bg-background/90 px-2 py-0.5 font-medium text-[10px] text-foreground shadow-sm">
                      <Lock className="size-3" />
                      Paid
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-col gap-0.5 p-3">
                  <span className="truncate font-medium text-sm">
                    {template.name}
                  </span>
                  <span className="flex items-center gap-1 text-muted-foreground text-xs">
                    {importingId === template.id ? (
                      <>
                        <Loader2 className="size-3 animate-spin" />
                        Importing...
                      </>
                    ) : (
                      <>
                        <Plus className="size-3" />
                        {template.slideCount === 1
                          ? "1 slide"
                          : `${template.slideCount} slides`}
                        {template.authorName ? ` · ${template.authorName}` : ""}
                      </>
                    )}
                  </span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  const tabButtonClass = (tab: ExploreTab) =>
    `rounded-md px-3 py-1 font-medium text-sm transition-colors ${
      activeTab === tab
        ? "bg-background text-foreground shadow-sm"
        : "text-muted-foreground hover:text-foreground"
    }`;

  return (
    <div
      className="relative mx-1 mb-1 flex flex-1 flex-col overflow-hidden rounded-xl border-2 border-border bg-background"
      data-dialog-container="active"
    >
      <div className="flex items-center justify-between px-6 pt-5 pb-3">
        <h1 className="font-semibold text-lg">Templates</h1>
        <div className="flex items-center gap-1 rounded-lg bg-muted p-1">
          <button
            className={tabButtonClass("local")}
            onClick={() => setActiveTab("local")}
            type="button"
          >
            Local
          </button>
          <button
            className={tabButtonClass("shared")}
            onClick={() => setActiveTab("shared")}
            type="button"
          >
            Shared
          </button>
        </div>
      </div>
      {activeTab === "local" ? renderLocal() : renderShared()}
    </div>
  );
}
