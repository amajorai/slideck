/**
 * Deck-level themes + the shared master/layout.
 *
 * A theme is a small named bundle of CSS custom properties. The deck's `theme`
 * string (already part of the manifest since v1) selects one. The theme and the
 * master layout are injected INTO the Sandpack iframe as source files — CSS
 * variables and wrapper markup cannot cross the iframe boundary from the host,
 * so a styled host div around the runtime would have no effect on slide content.
 *
 * Scope: tsx slides only. The deck authoring flow produces tsx; html slides
 * render through the static template and are left untouched.
 */

/** A theme: the CSS custom properties injected at the iframe `:root`. */
export interface DeckTheme {
  /** Stable id stored in the manifest's `theme` field. */
  id: string;
  /** Human-friendly label for the theme picker. */
  label: string;
  /** CSS custom properties, keyed by full var name (e.g. "--deck-bg"). */
  variables: Record<string, string>;
}

/**
 * Built-in themes. The keys match the manifest `theme` string. "default" must
 * exist because createDeck() stamps it and old manifests carry it.
 */
export const DECK_THEMES: Record<string, DeckTheme> = {
  default: {
    id: "default",
    label: "Default",
    variables: {
      "--deck-bg": "#0f172a",
      "--deck-fg": "#e2e8f0",
      "--deck-accent": "#38bdf8",
      "--deck-font": "system-ui, sans-serif",
    },
  },
  light: {
    id: "light",
    label: "Light",
    variables: {
      "--deck-bg": "#f8fafc",
      "--deck-fg": "#0f172a",
      "--deck-accent": "#2563eb",
      "--deck-font": "system-ui, sans-serif",
    },
  },
  midnight: {
    id: "midnight",
    label: "Midnight",
    variables: {
      "--deck-bg": "#020617",
      "--deck-fg": "#cbd5e1",
      "--deck-accent": "#a78bfa",
      "--deck-font": "system-ui, sans-serif",
    },
  },
  warm: {
    id: "warm",
    label: "Warm",
    variables: {
      "--deck-bg": "#1c1917",
      "--deck-fg": "#fafaf9",
      "--deck-accent": "#fb923c",
      "--deck-font": "Georgia, serif",
    },
  },
};

const FALLBACK_THEME_ID = "default";

/** Resolve a theme by id, falling back to the default for unknown ids. */
export function resolveDeckTheme(themeId: string | undefined): DeckTheme {
  if (themeId && themeId in DECK_THEMES) {
    return DECK_THEMES[themeId];
  }
  return DECK_THEMES[FALLBACK_THEME_ID];
}

/** All themes as an array for rendering a picker. */
export function listDeckThemes(): DeckTheme[] {
  return Object.values(DECK_THEMES);
}

/**
 * Build the `styles.css` injected into the iframe for a theme. Sets the theme
 * variables at `:root` and gives the master wrapper a consistent frame: the
 * slide fills the viewport, centers its content, and inherits the theme bg/fg/
 * font as defaults the slide can override.
 */
export function buildThemeCss(theme: DeckTheme): string {
  const vars = Object.entries(theme.variables)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");
  return `:root {
${vars}
}

html, body, #root {
  margin: 0;
  padding: 0;
  height: 100%;
}

.deck-master {
  box-sizing: border-box;
  width: 100%;
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--deck-bg);
  color: var(--deck-fg);
  font-family: var(--deck-font);
}

.deck-master__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
`;
}

/**
 * Source for the master/layout module injected into the iframe. It wraps every
 * slide's default export in a consistent themed frame (`.deck-master`) so the
 * deck-level theme and layout apply uniformly. Slides remain free to fully
 * style their own content; the wrapper only supplies themed defaults.
 */
export const MASTER_LAYOUT_SOURCE = `import type { ReactNode } from "react";

export default function DeckMaster({ children }: { children: ReactNode }) {
  return (
    <div className="deck-master">
      <div className="deck-master__body">{children}</div>
    </div>
  );
}
`;
