import Editor from "@monaco-editor/react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@repo/ui/alert-dialog";
import { Button } from "@repo/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@repo/ui/dialog";
import { Input } from "@repo/ui/input";
import {
  GripVertical,
  History,
  LayoutTemplate,
  Loader2,
  MessageSquarePlus,
  MousePointerClick,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { sileo } from "sileo";
import { PresentMode } from "@/components/deck/PresentMode";
import {
  type SelectedElementIdentity,
  SlideRuntime,
} from "@/components/slides/SlideRuntime";
import { getDb } from "@/lib/db";
import {
  type DeckSnapshot,
  deleteDeckRecovery,
  loadDeckRecovery,
  saveDeckRecovery,
} from "@/lib/deck/deck-recovery-storage";
import {
  createDeck,
  loadDeck,
  loadDeckCoverUrl,
  saveDeck,
  saveSlideThumbnail,
} from "@/lib/deck/deck-storage";
import { listDeckThemes } from "@/lib/deck/deck-theme";
import { pngDataUrlToWebpBytes } from "@/lib/deck/slide-thumbnail";
import { saveDeckAsTemplate } from "@/lib/deck/template-storage";
import type { Deck, Slide } from "@/lib/deck/types";
import { dataUrlToBytes } from "@/lib/fs-utils";
import { logger } from "@/lib/logger";
import { useDeckEditStore } from "@/stores/use-deck-edit-store";
import {
  type DeckRevisionMeta,
  useDeckRevisionStore,
} from "@/stores/use-deck-revision-store";

const SAVE_DEBOUNCE_MS = 600;

/**
 * Read the persisted `updatedAt` for a deck from its SQLite row. Used to decide
 * whether a crash-recovery snapshot is actually newer than the last clean save.
 */
async function loadDeckUpdatedAt(deckId: string): Promise<number> {
  try {
    const db = await getDb();
    const rows = await db.select<{ updatedAt: number }[]>(
      "SELECT updatedAt FROM decks WHERE id = $1",
      [deckId]
    );
    return rows[0]?.updatedAt ?? 0;
  } catch {
    return 0;
  }
}

/** Build the restorable slide list from a recovery/revision snapshot. */
function snapshotToSlides(snapshot: DeckSnapshot): Slide[] {
  return snapshot.slides.map((s) => ({
    id: s.id,
    title: s.title,
    source: s.source,
    notes: s.notes,
  }));
}

function makeStarterSlide(index: number): Slide {
  const heading = `Slide ${index + 1}`;
  const source = `export default function Slide() {
  return (
    <main
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        height: "100vh",
        fontFamily: "system-ui, sans-serif",
        background: "#0f172a",
        color: "#e2e8f0",
      }}
    >
      <h1 style={{ fontSize: "3rem", margin: 0 }}>${heading}</h1>
    </main>
  );
}
`;
  return { id: crypto.randomUUID(), title: heading, source };
}

/**
 * Load the deck for this id, lazily creating an empty deck the first time a
 * project tab is opened for an id that has no deck folder yet. The gallery
 * still creates thumbnail-style projects, so the deck must be materialised on
 * demand to make add/delete/reorder/persist work end to end.
 */
async function loadOrCreateDeck(deckId: string, name: string): Promise<Deck> {
  const existing = await loadDeck(deckId);
  if (existing) {
    return existing;
  }
  await createDeck(deckId, name);
  const created = await loadDeck(deckId);
  if (created) {
    return created;
  }
  return { id: deckId, title: name, theme: "default", slides: [] };
}

export interface DeckEditorProps {
  /** The deck id. A project tab's `thumbnailId` is used as the deck id. */
  deckId: string;
  /** Display name from the owning tab, used when lazily creating the deck. */
  name: string;
}

/**
 * The deck editor surface that replaces the Konva image editor in the
 * project/deck tab. Shows a reorderable slide list, a Monaco code pane bound to
 * the selected slide, and a live SlideRuntime preview of that slide.
 *
 * Edits persist to the deck's slides/*.tsx and reorders persist to deck.json
 * order via U1 deck storage. Code edits are debounced; structural changes (add,
 * delete, reorder) persist immediately; pending edits are flushed on unmount so
 * switching tabs never drops in-flight work.
 */
export function DeckEditor({ deckId, name }: DeckEditorProps) {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showRecoveryDialog, setShowRecoveryDialog] = useState(false);
  const [recoverySnapshot, setRecoverySnapshot] = useState<DeckSnapshot | null>(
    null
  );
  const [showRevisions, setShowRevisions] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [inspectMode, setInspectMode] = useState(false);
  const [pendingElement, setPendingElement] =
    useState<SelectedElementIdentity | null>(null);

  const revisions = useDeckRevisionStore((s) => s.revisions);
  const loadRevisions = useDeckRevisionStore((s) => s.loadRevisions);
  const createRevision = useDeckRevisionStore((s) => s.createRevision);
  const restoreRevision = useDeckRevisionStore((s) => s.restoreRevision);
  const deleteRevision = useDeckRevisionStore((s) => s.deleteRevision);

  // Mirrors the latest deck so the debounce timer and unmount flush always
  // persist current state without being captured stale in a closure.
  const deckRef = useRef<Deck | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragIndexRef = useRef<number | null>(null);

  // `name` is only consulted on the create-if-missing path. Holding it in a ref
  // keeps the load effect keyed on `deckId` alone, so renaming the project mid
  // edit cannot re-trigger a reload that would discard a pending in-memory edit.
  const nameRef = useRef(name);
  nameRef.current = name;

  // Mirror the selected slide id so the deck-edit binding (consumed by ACP tool
  // handlers) always sees the current selection without a stale closure.
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

  // Re-encode a captured PNG to webp and cache it. The slide id is the one the
  // sandbox tagged the capture with, NOT the currently-selected slide, so a late
  // capture that arrives after the user switched slides is still saved under the
  // slide it actually came from. Best effort: capture is unverifiable at build
  // time, so any failure is logged and the gallery falls back to a placeholder.
  const handleThumbnail = useCallback(
    async (pngDataUrl: string, slideId: string) => {
      if (!slideId) {
        return;
      }
      try {
        const bytes = await pngDataUrlToWebpBytes(pngDataUrl);
        await saveSlideThumbnail(deckId, slideId, bytes);
      } catch (error) {
        logger.error(
          { err: error, deckId, slideId },
          "[DeckEditor] Failed to cache slide thumbnail"
        );
      }
    },
    [deckId]
  );

  const persist = useCallback(async (next: Deck) => {
    try {
      await saveDeck(next);
      // A clean save supersedes any crash-recovery snapshot, so drop it. On a
      // clean exit no recovery file is left behind to prompt on next launch.
      await deleteDeckRecovery(next.id);
    } catch (error) {
      logger.error({ err: error, deckId: next.id }, "[DeckEditor] Save failed");
    }
  }, []);

  // Write a recovery snapshot shortly after each edit. This is debounced
  // independently of the main save so a crash in the save window (or before the
  // debounced saveDeck fires) still leaves restorable work on disk.
  const scheduleRecovery = useCallback(() => {
    if (recoveryTimerRef.current !== null) {
      clearTimeout(recoveryTimerRef.current);
    }
    recoveryTimerRef.current = setTimeout(() => {
      recoveryTimerRef.current = null;
      const current = deckRef.current;
      if (current) {
        void saveDeckRecovery(current.id, {
          title: current.title,
          theme: current.theme,
          slides: current.slides,
        });
      }
    }, SAVE_DEBOUNCE_MS);
  }, []);

  const flushPendingSave = useCallback(() => {
    if (saveTimerRef.current === null) {
      return;
    }
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    if (deckRef.current) {
      void persist(deckRef.current);
    }
  }, [persist]);

  const scheduleSave = useCallback(() => {
    scheduleRecovery();
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      if (deckRef.current) {
        void persist(deckRef.current);
      }
    }, SAVE_DEBOUNCE_MS);
  }, [persist, scheduleRecovery]);

  const applyDeck = useCallback((next: Deck) => {
    deckRef.current = next;
    setDeck(next);
  }, []);

  // Load (or lazily create) the deck for this id. Keyed remount via the tab id
  // in App.tsx means this runs once per deck instance.
  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    void loadRevisions(deckId);
    loadOrCreateDeck(deckId, nameRef.current)
      .then(async (loaded) => {
        if (cancelled) {
          return;
        }
        deckRef.current = loaded;
        setDeck(loaded);
        setSelectedId(loaded.slides[0]?.id ?? null);
        setIsLoading(false);
        // Offer crash recovery only when a snapshot is newer than the last
        // clean save (its absence after a clean save means nothing to restore).
        const recovery = await loadDeckRecovery(deckId);
        if (cancelled || !recovery) {
          return;
        }
        const updatedAt = await loadDeckUpdatedAt(deckId);
        if (!cancelled && recovery.savedAt > updatedAt) {
          setRecoverySnapshot(recovery.snapshot);
          setShowRecoveryDialog(true);
        }
      })
      .catch((error) => {
        logger.error({ err: error, deckId }, "[DeckEditor] Load failed");
        if (!cancelled) {
          setIsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [deckId, loadRevisions]);

  // Flush any pending debounced edit when the editor unmounts (tab switch).
  useEffect(
    () => () => {
      flushPendingSave();
      if (recoveryTimerRef.current !== null) {
        clearTimeout(recoveryTimerRef.current);
        recoveryTimerRef.current = null;
      }
    },
    [flushPendingSave]
  );

  const handleRecoverApply = useCallback(() => {
    if (recoverySnapshot && deckRef.current) {
      const next: Deck = {
        ...deckRef.current,
        title: recoverySnapshot.title,
        theme: recoverySnapshot.theme,
        slides: snapshotToSlides(recoverySnapshot),
      };
      applyDeck(next);
      setSelectedId(next.slides[0]?.id ?? null);
      void persist(next);
    }
    setShowRecoveryDialog(false);
    setRecoverySnapshot(null);
  }, [applyDeck, persist, recoverySnapshot]);

  const handleRecoverDiscard = useCallback(() => {
    void deleteDeckRecovery(deckId);
    setShowRecoveryDialog(false);
    setRecoverySnapshot(null);
  }, [deckId]);

  const handleSaveRevision = useCallback(
    (revisionName: string) => {
      const current = deckRef.current;
      if (!current) {
        return;
      }
      const trimmed = revisionName.trim();
      void createRevision(
        current.id,
        {
          title: current.title,
          theme: current.theme,
          slides: current.slides,
        },
        trimmed.length > 0 ? trimmed : undefined
      );
    },
    [createRevision]
  );

  const handleSaveAsTemplate = useCallback(async (templateName: string) => {
    const current = deckRef.current;
    if (!current) {
      return;
    }
    const trimmed = templateName.trim();
    const name = trimmed.length > 0 ? trimmed : current.title;
    try {
      // Reuse the deck's cached U9 cover (first slide thumbnail) for the
      // template preview. A missing cover is fine: the browse view falls
      // back to a placeholder.
      let coverBytes: Uint8Array | null = null;
      const coverUrl = await loadDeckCoverUrl(current.id).catch(() => null);
      if (coverUrl) {
        try {
          coverBytes = dataUrlToBytes(coverUrl);
        } catch {
          coverBytes = null;
        }
      }
      await saveDeckAsTemplate(
        { name, theme: current.theme, slides: current.slides },
        coverBytes
      );
      sileo.success({ title: `Saved "${name}" as a template` });
    } catch (error) {
      logger.error(
        { err: error, deckId: current.id },
        "[DeckEditor] Failed to save template"
      );
      sileo.error({ title: "Failed to save template" });
    }
  }, []);

  const handleRestoreRevision = useCallback(
    async (revisionId: string) => {
      const snapshot = await restoreRevision(revisionId, deckId);
      if (!(snapshot && deckRef.current)) {
        return;
      }
      const next: Deck = {
        ...deckRef.current,
        title: snapshot.title,
        theme: snapshot.theme,
        slides: snapshotToSlides(snapshot),
      };
      applyDeck(next);
      setSelectedId(next.slides[0]?.id ?? null);
      void persist(next);
    },
    [applyDeck, deckId, persist, restoreRevision]
  );

  const handleDeleteRevision = useCallback(
    (revisionId: string) => {
      void deleteRevision(revisionId, deckId);
    },
    [deckId, deleteRevision]
  );

  // Append a slide and return its id, or null when no deck is loaded yet.
  // Optional source/title let AI deck generation supply real slide content;
  // when omitted a starter slide is used (the manual "Add slide" button path).
  const appendSlide = useCallback(
    (opts?: { title?: string; source?: string }): string | null => {
      if (!deckRef.current) {
        return null;
      }
      const starter = makeStarterSlide(deckRef.current.slides.length);
      const slide: Slide = {
        id: starter.id,
        title: opts?.title ?? starter.title,
        source: opts?.source ?? starter.source,
      };
      const next: Deck = {
        ...deckRef.current,
        slides: [...deckRef.current.slides, slide],
      };
      applyDeck(next);
      setSelectedId(slide.id);
      void persist(next);
      return slide.id;
    },
    [applyDeck, persist]
  );

  const handleAddSlide = useCallback(() => {
    appendSlide();
  }, [appendSlide]);

  const handleDeleteSlide = useCallback(
    (slideId: string) => {
      if (!deckRef.current) {
        return;
      }
      const remaining = deckRef.current.slides.filter((s) => s.id !== slideId);
      const next: Deck = { ...deckRef.current, slides: remaining };
      applyDeck(next);
      setSelectedId((current) =>
        current === slideId ? (remaining[0]?.id ?? null) : current
      );
      void persist(next);
    },
    [applyDeck, persist]
  );

  const handleReorder = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (fromIndex === toIndex || !deckRef.current) {
        return;
      }
      const slides = [...deckRef.current.slides];
      const [moved] = slides.splice(fromIndex, 1);
      slides.splice(toIndex, 0, moved);
      const next: Deck = { ...deckRef.current, slides };
      applyDeck(next);
      void persist(next);
    },
    [applyDeck, persist]
  );

  const handleCodeChange = useCallback(
    (value: string | undefined) => {
      if (!(deckRef.current && selectedId)) {
        return;
      }
      const code = value ?? "";
      const slides = deckRef.current.slides.map((s) =>
        s.id === selectedId ? { ...s, source: code } : s
      );
      const next: Deck = { ...deckRef.current, slides };
      applyDeck(next);
      scheduleSave();
    },
    [applyDeck, scheduleSave, selectedId]
  );

  // Update a specific slide's source through the same in-memory path as a
  // manual edit. Used by the deck-edit binding so an ACP tool write refreshes
  // Monaco + the preview AND persists via the debounced save (a direct disk
  // write would be clobbered by the editor's pending save). Returns whether the
  // slide existed.
  const applySlideSource = useCallback(
    (slideId: string, source: string): boolean => {
      const current = deckRef.current;
      if (!current) {
        return false;
      }
      const exists = current.slides.some((s) => s.id === slideId);
      if (!exists) {
        return false;
      }
      const slides = current.slides.map((s) =>
        s.id === slideId ? { ...s, source } : s
      );
      const next: Deck = { ...current, slides };
      applyDeck(next);
      scheduleSave();
      return true;
    },
    [applyDeck, scheduleSave]
  );

  // Register this editor as the active deck-edit binding so the AI assistant's
  // slide tools (slideck_get/update_slide_source) act on the live in-memory
  // deck. Re-registers only when the deck id changes; the callbacks read refs so
  // they never go stale.
  useEffect(() => {
    const store = useDeckEditStore.getState();
    store.registerBinding({
      deckId,
      getSlides: () =>
        (deckRef.current?.slides ?? []).map((s) => ({
          id: s.id,
          title: s.title,
          source: s.source,
        })),
      getSelectedSlideId: () => selectedIdRef.current,
      updateSlideSource: (slideId, source) => applySlideSource(slideId, source),
      addSlide: (opts) => appendSlide(opts),
    });
    return () => {
      useDeckEditStore.getState().unregisterBinding(deckId);
    };
  }, [deckId, applySlideSource, appendSlide]);

  const handleElementSelect = useCallback(
    (element: SelectedElementIdentity) => {
      setPendingElement(element);
    },
    []
  );

  const handleSendElementToChat = useCallback(() => {
    if (!(pendingElement && selectedIdRef.current)) {
      return;
    }
    useDeckEditStore.getState().sendElementToChat({
      deckId,
      slideId: selectedIdRef.current,
      domPath: pendingElement.domPath,
      tagName: pendingElement.tagName,
      elementId: pendingElement.elementId,
      className: pendingElement.className,
      text: pendingElement.text,
      outerHtmlSnippet: pendingElement.outerHtmlSnippet,
    });
    setPendingElement(null);
  }, [deckId, pendingElement]);

  const handleNotesChange = useCallback(
    (value: string) => {
      if (!(deckRef.current && selectedId)) {
        return;
      }
      const slides = deckRef.current.slides.map((s) =>
        s.id === selectedId ? { ...s, notes: value } : s
      );
      const next: Deck = { ...deckRef.current, slides };
      applyDeck(next);
      scheduleSave();
    },
    [applyDeck, scheduleSave, selectedId]
  );

  const handleThemeChange = useCallback(
    (theme: string) => {
      if (!deckRef.current) {
        return;
      }
      const next: Deck = { ...deckRef.current, theme };
      applyDeck(next);
      void persist(next);
    },
    [applyDeck, persist]
  );

  if (isLoading || !deck) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-background">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const selectedSlide = deck.slides.find((s) => s.id === selectedId) ?? null;
  const presentStartIndex = Math.max(
    deck.slides.findIndex((s) => s.id === selectedId),
    0
  );

  return (
    <div className="flex h-full min-h-0 w-full">
      {presenting ? (
        <PresentMode
          initialIndex={presentStartIndex}
          onExit={() => setPresenting(false)}
          slides={deck.slides}
          themeId={deck.theme}
        />
      ) : null}
      <SlideList
        dragIndexRef={dragIndexRef}
        onAdd={handleAddSlide}
        onDelete={handleDeleteSlide}
        onReorder={handleReorder}
        onSelect={setSelectedId}
        selectedId={selectedId}
        slides={deck.slides}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <DeckThemeBar
          canPresent={deck.slides.length > 0}
          deckTitle={deck.title}
          onPresent={() => setPresenting(true)}
          onSaveAsTemplate={handleSaveAsTemplate}
          onSaveRevision={handleSaveRevision}
          onThemeChange={handleThemeChange}
          onToggleRevisions={() => setShowRevisions((v) => !v)}
          revisionsOpen={showRevisions}
          theme={deck.theme}
        />
        {selectedSlide ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex min-h-0 flex-1">
              <div className="min-w-0 flex-1 border-border border-r">
                <Editor
                  defaultLanguage="typescript"
                  language="typescript"
                  onChange={handleCodeChange}
                  options={{
                    minimap: { enabled: false },
                    fontSize: 13,
                    scrollBeyondLastLine: false,
                    automaticLayout: true,
                    tabSize: 2,
                  }}
                  path={`${deck.id}/${selectedSlide.id}.tsx`}
                  theme="vs-dark"
                  value={selectedSlide.source}
                />
              </div>
              <div className="flex min-w-0 flex-1 flex-col bg-background">
                <PreviewToolbar
                  inspectMode={inspectMode}
                  onSendToChat={handleSendElementToChat}
                  onToggleInspect={() => {
                    setInspectMode((v) => !v);
                    setPendingElement(null);
                  }}
                  pendingElement={pendingElement}
                />
                <div className="min-h-0 flex-1">
                  <SlideRuntime
                    captureThumbnail
                    code={selectedSlide.source}
                    inspect={inspectMode}
                    key={selectedSlide.id}
                    onElementSelect={handleElementSelect}
                    onThumbnail={handleThumbnail}
                    slideId={selectedSlide.id}
                    source="tsx"
                    themeId={deck.theme}
                  />
                </div>
              </div>
            </div>
            <SpeakerNotes
              notes={selectedSlide.notes ?? ""}
              onNotesChange={handleNotesChange}
            />
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
            <p className="text-sm">This deck has no slides yet.</p>
            <Button onClick={handleAddSlide} type="button" variant="outline">
              <Plus className="mr-1 size-4" />
              Add slide
            </Button>
          </div>
        )}
      </div>
      {showRevisions ? (
        <RevisionsPanel
          onDelete={handleDeleteRevision}
          onRestore={handleRestoreRevision}
          revisions={revisions}
        />
      ) : null}
      <AlertDialog
        onOpenChange={setShowRecoveryDialog}
        open={showRecoveryDialog}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Recover unsaved work?</AlertDialogTitle>
            <AlertDialogDescription>
              We found deck edits that were not saved before the app closed.
              Restore them, or discard to keep the last saved version.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={handleRecoverDiscard}>
              Discard
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleRecoverApply}>
              Recover
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

interface RevisionsPanelProps {
  revisions: DeckRevisionMeta[];
  onRestore: (revisionId: string) => void;
  onDelete: (revisionId: string) => void;
}

/**
 * Right-hand panel listing this deck's named revision save points, newest first,
 * each with restore and delete actions.
 */
function RevisionsPanel({
  revisions,
  onRestore,
  onDelete,
}: RevisionsPanelProps) {
  return (
    <div className="flex w-64 shrink-0 flex-col border-border border-l bg-muted/30">
      <div className="flex items-center border-border border-b px-3 py-2">
        <span className="font-medium text-sm">Revisions</span>
      </div>
      {revisions.length === 0 ? (
        <p className="p-3 text-muted-foreground text-xs">
          No saved revisions yet. Use "Save revision" to create a restore point.
        </p>
      ) : (
        <ul className="flex-1 overflow-y-auto p-2">
          {revisions.map((rev) => (
            <li
              className="group mb-1 flex items-center gap-1 rounded-md border border-transparent px-2 py-2 hover:bg-background/60"
              key={rev.id}
            >
              <button
                className="min-w-0 flex-1 truncate text-left text-sm"
                onClick={() => onRestore(rev.id)}
                title="Restore this revision"
                type="button"
              >
                {rev.name}
              </button>
              <Button
                aria-label="Delete revision"
                className="opacity-0 group-hover:opacity-100"
                onClick={() => onDelete(rev.id)}
                size="icon"
                type="button"
                variant="ghost"
              >
                <Trash2 className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface SlideListProps {
  slides: Slide[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onDelete: (id: string) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  dragIndexRef: React.RefObject<number | null>;
}

function SlideList({
  slides,
  selectedId,
  onSelect,
  onAdd,
  onDelete,
  onReorder,
  dragIndexRef,
}: SlideListProps) {
  return (
    <div className="flex w-56 shrink-0 flex-col border-border border-r bg-muted/30">
      <div className="flex items-center justify-between border-border border-b px-3 py-2">
        <span className="font-medium text-sm">Slides</span>
        <Button
          aria-label="Add slide"
          onClick={onAdd}
          size="icon"
          type="button"
          variant="ghost"
        >
          <Plus className="size-4" />
        </Button>
      </div>
      <ul className="flex-1 overflow-y-auto p-2">
        {slides.map((slide, index) => (
          <li
            className={`group mb-1 flex items-center gap-1 rounded-md border px-2 py-2 ${
              slide.id === selectedId
                ? "border-primary bg-background"
                : "border-transparent hover:bg-background/60"
            }`}
            draggable
            key={slide.id}
            onDragEnd={() => {
              dragIndexRef.current = null;
            }}
            onDragOver={(e) => {
              e.preventDefault();
            }}
            onDragStart={() => {
              dragIndexRef.current = index;
            }}
            onDrop={(e) => {
              e.preventDefault();
              const from = dragIndexRef.current;
              if (from !== null) {
                onReorder(from, index);
              }
              dragIndexRef.current = null;
            }}
          >
            <GripVertical className="size-3.5 shrink-0 cursor-grab text-muted-foreground" />
            <button
              className="min-w-0 flex-1 truncate text-left text-sm"
              onClick={() => onSelect(slide.id)}
              type="button"
            >
              {slide.title ?? `Slide ${index + 1}`}
            </button>
            <Button
              aria-label="Delete slide"
              className="opacity-0 group-hover:opacity-100"
              onClick={() => onDelete(slide.id)}
              size="icon"
              type="button"
              variant="ghost"
            >
              <Trash2 className="size-3.5" />
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface DeckThemeBarProps {
  theme: string;
  deckTitle: string;
  onThemeChange: (theme: string) => void;
  onSaveRevision: (name: string) => void;
  onSaveAsTemplate: (name: string) => void;
  onToggleRevisions: () => void;
  revisionsOpen: boolean;
  onPresent: () => void;
  canPresent: boolean;
}

/**
 * Deck-level theme picker plus revision controls. Selecting a theme updates
 * `deck.theme`, which is persisted and threaded into every slide's SlideRuntime
 * preview so the chosen theme applies across the whole deck. The revision
 * controls let the user name and save a restore point and toggle the revisions
 * panel. An empty name falls back to a timestamp in the store. "Save as
 * template" freezes the current slides + theme into the local template library
 * (U8), defaulting the template name to the deck title.
 */
function DeckThemeBar({
  theme,
  deckTitle,
  onThemeChange,
  onSaveRevision,
  onSaveAsTemplate,
  onToggleRevisions,
  revisionsOpen,
  onPresent,
  canPresent,
}: DeckThemeBarProps) {
  const themes = listDeckThemes();
  const [revisionName, setRevisionName] = useState("");
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [templateName, setTemplateName] = useState("");

  const saveRevision = () => {
    onSaveRevision(revisionName);
    setRevisionName("");
  };

  const openTemplateDialog = () => {
    setTemplateName(deckTitle);
    setTemplateDialogOpen(true);
  };

  const confirmSaveTemplate = () => {
    onSaveAsTemplate(templateName);
    setTemplateDialogOpen(false);
  };

  return (
    <div className="flex items-center gap-2 border-border border-b bg-muted/30 px-3 py-2">
      <label className="text-muted-foreground text-xs" htmlFor="deck-theme">
        Theme
      </label>
      <select
        className="rounded-md border border-border bg-background px-2 py-1 text-sm"
        id="deck-theme"
        onChange={(e) => onThemeChange(e.target.value)}
        value={theme}
      >
        {themes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
      <div className="ml-auto flex items-center gap-1">
        <input
          aria-label="Revision name"
          className="w-40 rounded-md border border-border bg-background px-2 py-1 text-sm"
          onChange={(e) => setRevisionName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              saveRevision();
            }
          }}
          placeholder="Revision name"
          value={revisionName}
        />
        <Button
          onClick={saveRevision}
          size="sm"
          type="button"
          variant="outline"
        >
          Save revision
        </Button>
        <Button
          onClick={openTemplateDialog}
          size="sm"
          type="button"
          variant="outline"
        >
          <LayoutTemplate className="mr-1 size-4" />
          Save as template
        </Button>
        <Button
          aria-label="Toggle revisions panel"
          aria-pressed={revisionsOpen}
          onClick={onToggleRevisions}
          size="icon"
          type="button"
          variant={revisionsOpen ? "secondary" : "ghost"}
        >
          <History className="size-4" />
        </Button>
        <Button
          disabled={!canPresent}
          onClick={onPresent}
          size="sm"
          type="button"
        >
          <Play className="mr-1 size-4" />
          Present
        </Button>
      </div>
      <Dialog onOpenChange={setTemplateDialogOpen} open={templateDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save deck as template</DialogTitle>
          </DialogHeader>
          <Input
            aria-label="Template name"
            autoFocus
            onChange={(e) => setTemplateName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && templateName.trim()) {
                confirmSaveTemplate();
              }
            }}
            placeholder="Template name"
            value={templateName}
          />
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" />}>
              Cancel
            </DialogClose>
            <Button
              disabled={!templateName.trim()}
              onClick={confirmSaveTemplate}
              type="button"
            >
              Save template
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface PreviewToolbarProps {
  inspectMode: boolean;
  onToggleInspect: () => void;
  pendingElement: SelectedElementIdentity | null;
  onSendToChat: () => void;
}

/**
 * Toolbar above the live preview. The inspect toggle turns on element selection
 * in the SlideRuntime iframe; clicking an element captures it as
 * `pendingElement`, which can then be sent to the AI chat as context so the
 * assistant can act on it via the slide-source tools.
 */
function PreviewToolbar({
  inspectMode,
  onToggleInspect,
  pendingElement,
  onSendToChat,
}: PreviewToolbarProps) {
  return (
    <div className="flex items-center gap-2 border-border border-b bg-muted/30 px-3 py-2">
      <Button
        aria-label="Toggle element inspector"
        aria-pressed={inspectMode}
        onClick={onToggleInspect}
        size="sm"
        type="button"
        variant={inspectMode ? "secondary" : "ghost"}
      >
        <MousePointerClick className="mr-1 size-4" />
        {inspectMode ? "Inspecting" : "Inspect"}
      </Button>
      {pendingElement ? (
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="truncate font-mono text-muted-foreground text-xs"
            title={pendingElement.domPath}
          >
            {pendingElement.domPath}
          </span>
          <Button
            onClick={onSendToChat}
            size="sm"
            type="button"
            variant="outline"
          >
            <MessageSquarePlus className="mr-1 size-4" />
            Send to chat
          </Button>
        </div>
      ) : inspectMode ? (
        <span className="text-muted-foreground text-xs">
          Click an element in the preview to capture it.
        </span>
      ) : null}
    </div>
  );
}

interface SpeakerNotesProps {
  notes: string;
  onNotesChange: (notes: string) => void;
}

/**
 * Per-slide speaker notes editor for the selected slide. Notes are stored in the
 * deck manifest (schema v2) and are not rendered in the presented slide.
 */
function SpeakerNotes({ notes, onNotesChange }: SpeakerNotesProps) {
  return (
    <div className="flex h-32 shrink-0 flex-col border-border border-t bg-muted/20">
      <label
        className="px-3 pt-2 font-medium text-muted-foreground text-xs"
        htmlFor="speaker-notes"
      >
        Speaker notes
      </label>
      <textarea
        className="min-h-0 flex-1 resize-none bg-transparent px-3 py-2 text-sm outline-none"
        id="speaker-notes"
        onChange={(e) => onNotesChange(e.target.value)}
        placeholder="Notes for this slide (visible to the presenter only)..."
        value={notes}
      />
    </div>
  );
}
