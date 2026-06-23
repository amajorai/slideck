import { acpPrompt } from "@/lib/acp-client";
import { createDeck, loadDeck } from "@/lib/deck/deck-storage";
import { logger } from "@/lib/logger";
import type { AcpAgent } from "@/stores/use-app-settings-store";
import { useDeckEditStore } from "@/stores/use-deck-edit-store";

/**
 * AI deck generation (U10).
 *
 * Reuses the existing ACP plumbing end to end: the agent drives the app through
 * the registered `slideck_*` tools (the global `useAcpToolRunner` listener
 * dispatches every tool call regardless of which UI triggered the turn). The
 * agent calls `slideck_add_slide` once per slide and may refine with
 * `slideck_update_slide_source`, so generated slides land in the open
 * DeckEditor's in-memory deck and persist through its normal save path. No new
 * persistent data surface is introduced: slides ride the existing, already
 * versioned deck-storage, so the data-versioning contract needs no schema bump.
 */

const BINDING_READY_TIMEOUT_MS = 5000;
const BINDING_POLL_INTERVAL_MS = 50;

const SLIDE_SHAPE_GUIDE =
  "Each slide is a standalone .tsx module that DEFAULT-EXPORTS a React function component taking no props. " +
  "Use inline style objects (no imports, no external CSS, no Tailwind). The root element must fill the viewport: " +
  'set width/minHeight to "100vw"/"100vh" (or 100%) and lay out content with flexbox. ' +
  "Keep each slide self-contained and visually distinct (title slide, content slides, closing slide). " +
  "Write the complete component source for every slide.";

function buildGenerationPrompt(deckTitle: string, outline: string): string {
  return [
    "You are generating a slide deck inside Slideck, an app for building HTML/React slide decks.",
    `A new, empty deck titled "${deckTitle}" is already open in the deck editor.`,
    "",
    "Your task: turn the user's prompt/outline below into a complete multi-slide deck.",
    "Add the slides IN ORDER by calling the slideck_add_slide tool once per slide, passing a short `title` and the complete TSX `source` for that slide.",
    "Aim for a coherent deck (roughly 5-10 slides unless the outline implies otherwise): an opening/title slide, content slides, and a closing slide.",
    "After adding all slides, briefly confirm what you created. Do not ask clarifying questions first; make reasonable assumptions and generate the deck.",
    "",
    `Slide format: ${SLIDE_SHAPE_GUIDE}`,
    "",
    "User prompt / outline:",
    outline,
  ].join("\n");
}

/**
 * Wait until a deck editor for `deckId` has registered its edit binding (i.e.
 * the editor mounted AND finished loading the deck into memory). The binding's
 * presence is what makes `slideck_add_slide` safe to call, so the generation
 * prompt must not fire before this resolves.
 */
async function waitForDeckBinding(deckId: string): Promise<boolean> {
  const deadline = Date.now() + BINDING_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (useDeckEditStore.getState().binding?.deckId === deckId) {
      return true;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, BINDING_POLL_INTERVAL_MS)
    );
  }
  return useDeckEditStore.getState().binding?.deckId === deckId;
}

export interface GenerateDeckResult {
  ok: boolean;
  /** Final assistant message, or an error description when `ok` is false. */
  message: string;
}

export interface GenerateDeckParams {
  deckId: string;
  deckTitle: string;
  outline: string;
  agent: AcpAgent;
  /** Open the freshly-created deck in a tab (mounts the DeckEditor). */
  openDeck: () => void;
}

/**
 * Create a new deck, open it in the editor, then drive the selected ACP agent
 * to populate it with generated slides. The caller supplies `openDeck` so this
 * stays decoupled from the tab store and React; it only orchestrates storage +
 * ACP. Returns the agent's final message (or an error).
 */
export async function generateDeckFromPrompt(
  params: GenerateDeckParams
): Promise<GenerateDeckResult> {
  const { deckId, deckTitle, outline, agent, openDeck } = params;
  const trimmedOutline = outline.trim();
  if (!trimmedOutline) {
    return {
      ok: false,
      message: "Enter a prompt or outline to generate from.",
    };
  }

  try {
    await createDeck(deckId, deckTitle);
  } catch (error) {
    logger.error(
      { err: error, deckId },
      "[DeckAiGenerate] Failed to create deck"
    );
    return { ok: false, message: "Failed to create the deck." };
  }

  // Mount the editor so its binding registers; the agent's slide tools act on
  // the live in-memory deck rather than writing to disk behind the editor.
  openDeck();

  const ready = await waitForDeckBinding(deckId);
  if (!ready) {
    return {
      ok: false,
      message:
        "The deck editor did not finish opening in time. The empty deck was created; open it and try generating again.",
    };
  }

  const prompt = buildGenerationPrompt(deckTitle, trimmedOutline);
  try {
    const response = await acpPrompt(agent, prompt);
    // Confirm at least one slide was added; the agent may have failed silently.
    const deck = await loadDeck(deckId);
    if (!deck || deck.slides.length === 0) {
      return {
        ok: false,
        message:
          "The assistant did not add any slides. Try a more specific outline or a different agent.",
      };
    }
    return {
      ok: true,
      message:
        response.trim() ||
        `Generated ${deck.slides.length} slide${
          deck.slides.length === 1 ? "" : "s"
        }.`,
    };
  } catch (error) {
    logger.error(
      { err: error, deckId },
      "[DeckAiGenerate] Generation prompt failed"
    );
    return {
      ok: false,
      message:
        error instanceof Error
          ? `Generation failed: ${error.message}`
          : "Generation failed. Please try again.",
    };
  }
}
