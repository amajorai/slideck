import { create } from "zustand";

/**
 * Identity of an element clicked in the live slide preview (the "inspect"
 * feature). The preview iframe is cross-origin, so the host cannot read its DOM
 * directly: the captured identity is posted up from inside the sandbox. There is
 * no runtime DOM->TSX source-line map (Sandpack provides none), so identity is a
 * best-effort DOM descriptor the AI agent can use to locate the element in the
 * slide source via `slideck_get_slide_source`.
 */
export interface SelectedElement {
  /** The deck this element belongs to. */
  deckId: string;
  /** The slide this element belongs to. */
  slideId: string;
  /** CSS-ish DOM path from the slide root, e.g. "main > h1:nth-of-type(1)". */
  domPath: string;
  /** Lowercased tag name, e.g. "h1". */
  tagName: string;
  /** Element id attribute, if any. */
  elementId?: string;
  /** Element class list joined by spaces, if any. */
  className?: string;
  /** Trimmed, length-capped visible text of the element, if any. */
  text?: string;
  /** Trimmed, length-capped opening-tag-only outerHTML for extra context. */
  outerHtmlSnippet?: string;
}

/**
 * The live binding to whichever DeckEditor is currently mounted. The editor owns
 * the deck in memory (React state + a ref), so ACP tool handlers MUST act
 * through this binding rather than touching disk directly: writing via
 * `updateSlideSource` updates Monaco + the SlideRuntime preview AND persists
 * through the editor's own debounced save, so an edit can never be clobbered by
 * a pending in-memory save. A direct disk write would be silently overwritten.
 */
export interface DeckEditBinding {
  deckId: string;
  /** Read every slide's id/title/source from the editor's in-memory deck. */
  getSlides: () => { id: string; title?: string; source: string }[];
  /** The currently selected slide id, or null when the deck has no slides. */
  getSelectedSlideId: () => string | null;
  /**
   * Replace one slide's source through the editor's in-memory state. Returns
   * true if the slide existed and was updated. Routes through the same path as
   * a manual code edit so both panes refresh and the change is persisted.
   */
  updateSlideSource: (slideId: string, source: string) => boolean;
  /**
   * Append a new slide to the deck through the editor's in-memory state and
   * return its id (or null if no deck is loaded yet). Routes through the same
   * path as the manual "Add slide" button so the slide list, preview, and
   * persistence all update. When `source` is omitted a starter slide is used.
   * Used by AI deck generation to build a deck slide by slide via ACP.
   */
  addSlide: (opts?: { title?: string; source?: string }) => string | null;
}

interface DeckEditState {
  /** The active editor binding, or null when no DeckEditor is mounted. */
  binding: DeckEditBinding | null;
  /** Element captured from the preview, awaiting "Send to chat". */
  selectedElement: SelectedElement | null;
  /**
   * Element context handed off to the chat composer. The ChatPanel consumes
   * this on its next send and clears it. Separate from `selectedElement` so the
   * inspect UI and the chat can hold context independently.
   */
  chatElementContext: SelectedElement | null;
  /**
   * One-shot request counter to open the chat panel. App.tsx owns the actual
   * `chatOpen` boolean (single source of truth); it watches this counter and
   * opens the panel when it increments, so the store never mirrors the boolean.
   */
  openChatRequest: number;

  registerBinding: (binding: DeckEditBinding) => void;
  unregisterBinding: (deckId: string) => void;
  setSelectedElement: (element: SelectedElement | null) => void;
  /** Hand the selected element to the chat and request the panel to open. */
  sendElementToChat: (element: SelectedElement) => void;
  clearChatElementContext: () => void;
}

export const useDeckEditStore = create<DeckEditState>()((set, get) => ({
  binding: null,
  selectedElement: null,
  chatElementContext: null,
  openChatRequest: 0,

  registerBinding: (binding) => {
    set({ binding });
  },

  unregisterBinding: (deckId) => {
    // Only clear if the unmounting editor still owns the binding, so a fast
    // tab switch (new editor registers before the old one tears down) doesn't
    // wipe the incoming editor's binding.
    if (get().binding?.deckId === deckId) {
      set({ binding: null, selectedElement: null });
    }
  },

  setSelectedElement: (element) => {
    set({ selectedElement: element });
  },

  sendElementToChat: (element) => {
    set((s) => ({
      chatElementContext: element,
      selectedElement: null,
      openChatRequest: s.openChatRequest + 1,
    }));
  },

  clearChatElementContext: () => {
    set({ chatElementContext: null });
  },
}));
