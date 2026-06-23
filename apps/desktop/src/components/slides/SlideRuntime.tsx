import {
  SandpackPreview,
  SandpackProvider,
  useSandpack,
} from "@codesandbox/sandpack-react";
import { useEffect, useMemo, useState } from "react";
import {
  buildThemeCss,
  MASTER_LAYOUT_SOURCE,
  resolveDeckTheme,
} from "@/lib/deck/deck-theme";

/**
 * The Sandpack bundler is, by default, a remote iframe served from CodeSandbox
 * (`{version}-sandpack.codesandbox.io`). Truly offline bundling requires
 * self-hosting the `codesandbox-client` `www` build and serving it as a static
 * asset, which is out of scope for this unit (U2). To keep that option open
 * without blocking, `SlideRuntime` exposes a `bundlerURL` prop: callers (or a
 * later unit) can point it at a bundled/self-hosted bundler. When unset, the
 * provider uses Sandpack's well-tested default bundler.
 *
 * KNOWN LIMITATION: with the default bundler, the first bundle requires network
 * access to fetch the bundler shell and npm dependencies. Set `bundlerURL` to a
 * self-hosted instance to run fully offline.
 */
const TSX_ENTRY = "/App.tsx";
const HTML_ENTRY = "/index.html";
const CAPTURE_INDEX_ENTRY = "/index.tsx";
const STYLES_ENTRY = "/styles.css";
const MASTER_ENTRY = "/DeckMaster.tsx";

/**
 * Tag identifying our slide-thumbnail dataURL messages so they are never
 * confused with Sandpack's own bundler-protocol traffic on the same window.
 */
const THUMBNAIL_MESSAGE_TYPE = "slideck:slide-thumbnail";

/**
 * Tag identifying element-select messages posted from inside the preview iframe
 * when "inspect" mode is on and the user clicks an element.
 */
const ELEMENT_SELECT_MESSAGE_TYPE = "slideck:element-select";

/**
 * Version of html-to-image installed INSIDE the Sandpack sandbox. Fetched by
 * Sandpack's own bundler, so it does not touch this app's package.json/bun.lock.
 */
const HTML_TO_IMAGE_VERSION = "1.11.11";

interface EntryOptions {
  /** When true, append the html-to-image capture tail. */
  capture: boolean;
  /** The slide id embedded in the capture/select postMessage. */
  slideId: string;
  /**
   * When true, wrap the slide in the injected DeckMaster layout so the deck
   * theme + master frame apply. The themed `styles.css` is always imported by
   * this entry, so the `:root` CSS variables are available either way.
   */
  withMaster: boolean;
  /**
   * When true, append the element-select (inspect) tail: clicking an element
   * highlights it and posts its identity to the host. Off by default so normal
   * previews never intercept the slide's own click handlers.
   */
  inspect: boolean;
}

/**
 * Custom entry that replaces the react-ts template's /index.tsx. It mounts the
 * slide's default export — optionally wrapped in the themed DeckMaster layout —
 * exactly like the stock entry, then (when capture is enabled, after paint)
 * rasterises #root with html-to-image and postMessages the dataURL up to the
 * host (window.top), tagged so the host can pick it out. Capture runs inside the
 * sandbox because the preview iframe is cross-origin: the host cannot read the
 * iframe DOM directly.
 *
 * Used whenever capture OR a deck theme is active. Non-themed, non-capturing
 * callers (e.g. the demo) never get this entry, so their render stays identical
 * to the stock template.
 */
function buildEntrySource(options: EntryOptions): string {
  const masterImport = options.withMaster
    ? 'import DeckMaster from "./DeckMaster";\n'
    : "";
  const tree = options.withMaster
    ? "<DeckMaster><App /></DeckMaster>"
    : "<App />";
  const captureTail = options.capture ? buildCaptureTail(options.slideId) : "";
  const inspectTail = options.inspect ? buildInspectTail(options.slideId) : "";

  // html-to-image is imported DYNAMICALLY inside captureThumbnail (never at the
  // module top level) so that a failure to resolve/install it can never throw
  // before App mounts. The slide still renders; capture simply no-ops. The
  // postMessage is tagged with the originating slideId so the host can discard a
  // capture that arrives after the user switched slides.
  return `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import App from "./App";
${masterImport}
const container = document.getElementById("root");
const root = createRoot(container);
root.render(
  <StrictMode>
    ${tree}
  </StrictMode>
);
${captureTail}${inspectTail}`;
}

/**
 * The inspect tail: when "inspect" mode is on, hovering outlines elements and a
 * click highlights the target, computes a DOM path + a small identity snippet,
 * and postMessages it to the host (tagged with the slide id). The click is
 * intercepted in the capture phase so it never triggers the slide's own
 * handlers. The host (Tauri origin) cannot read this cross-origin iframe's DOM
 * directly, so the identity is gathered inside the sandbox and posted up.
 */
function buildInspectTail(slideId: string): string {
  return `
const SLIDECK_INSPECT_SLIDE_ID = ${JSON.stringify(slideId)};
const SLIDECK_SELECT_TYPE = ${JSON.stringify(ELEMENT_SELECT_MESSAGE_TYPE)};

function slideckDomPath(el) {
  const parts = [];
  let node = el;
  while (node && node.nodeType === 1 && node !== document.body) {
    let part = node.tagName.toLowerCase();
    if (node.id) {
      part += "#" + node.id;
      parts.unshift(part);
      break;
    }
    const parent = node.parentElement;
    if (parent) {
      const sameTag = Array.prototype.filter.call(
        parent.children,
        (c) => c.tagName === node.tagName
      );
      if (sameTag.length > 1) {
        const idx = sameTag.indexOf(node) + 1;
        part += ":nth-of-type(" + idx + ")";
      }
    }
    parts.unshift(part);
    node = node.parentElement;
  }
  return parts.join(" > ");
}

const SLIDECK_HOVER_OUTLINE = "2px solid rgba(59,130,246,0.9)";
let slideckLastHover = null;
let slideckLastOutline = "";

function slideckClearHover() {
  if (slideckLastHover) {
    slideckLastHover.style.outline = slideckLastOutline;
    slideckLastHover = null;
  }
}

document.addEventListener(
  "mouseover",
  (event) => {
    const target = event.target;
    if (!(target instanceof Element) || target === slideckLastHover) {
      return;
    }
    slideckClearHover();
    slideckLastHover = target;
    slideckLastOutline = target.style.outline;
    target.style.outline = SLIDECK_HOVER_OUTLINE;
  },
  true
);

document.addEventListener("mouseout", slideckClearHover, true);

document.addEventListener(
  "click",
  (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const text = (target.textContent || "").trim().slice(0, 200);
    const openingTag = (target.outerHTML || "").split(">")[0].slice(0, 200);
    try {
      window.top.postMessage(
        {
          type: SLIDECK_SELECT_TYPE,
          slideId: SLIDECK_INSPECT_SLIDE_ID,
          element: {
            domPath: slideckDomPath(target),
            tagName: target.tagName.toLowerCase(),
            elementId: target.id || undefined,
            className:
              typeof target.className === "string" && target.className
                ? target.className
                : undefined,
            text: text || undefined,
            outerHtmlSnippet: openingTag ? openingTag + ">" : undefined,
          },
        },
        "*"
      );
    } catch (_error) {
      // Posting to the host failed; selection simply does not register.
    }
  },
  true
);
`;
}

/**
 * The capture tail: rasterises #root and postMessages the dataURL to the host.
 * Split out so it is appended only when capture is enabled.
 */
function buildCaptureTail(slideId: string): string {
  return `
const SLIDE_ID = ${JSON.stringify(slideId)};

function captureThumbnail() {
  const target = document.getElementById("root");
  if (!target) {
    return;
  }
  import("html-to-image")
    .then(({ toPng }) => toPng(target, { cacheBust: true, pixelRatio: 1 }))
    .then((dataUrl) => {
      try {
        window.top.postMessage(
          { type: ${JSON.stringify(THUMBNAIL_MESSAGE_TYPE)}, slideId: SLIDE_ID, dataUrl },
          "*"
        );
      } catch (_error) {
        // Posting to the host failed; the host falls back to a placeholder.
      }
    })
    .catch(() => {
      // html-to-image failed to load OR rasterisation failed (e.g. a tainted
      // external image). Ignore — the slide already rendered and the host keeps
      // any previously cached thumbnail or shows a placeholder.
    });
}

// Wait two animation frames so fonts/layout settle before capturing.
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    setTimeout(captureThumbnail, 250);
  });
});
`;
}

export type SlideSource = "tsx" | "html";

export interface SlideRuntimeProps {
  /** The slide's source code: a TSX module that default-exports a component, or a full HTML document. */
  code: string;
  /** Which kind of source `code` is. Defaults to "tsx". */
  source?: SlideSource;
  /**
   * Optional extra files made available to the bundle, keyed by absolute path
   * (e.g. "/logo.svg" or "/styles.css"). Values are file contents.
   */
  assets?: Record<string, string>;
  /** Optional npm dependencies to install, keyed by package name to version. */
  dependencies?: Record<string, string>;
  /**
   * Override the Sandpack bundler URL. Point this at a self-hosted bundler to
   * run offline. Defaults to the public CodeSandbox bundler.
   */
  bundlerURL?: string;
  /** Optional className applied to the outer container. */
  className?: string;
  /**
   * Opt-in deck theme id (e.g. "default", "light"). When set on a tsx slide,
   * the runtime injects the theme's CSS variables and wraps the slide in the
   * shared DeckMaster layout, so the deck-level theme applies uniformly. Absent
   * (or for html slides) leaves the render unthemed and byte-identical to the
   * stock template, keeping the prop additive.
   */
  themeId?: string;
  /**
   * Opt-in: capture a preview thumbnail of the rendered slide. Only supported
   * for tsx sources (html slides render via the static template, which has no
   * module entry to inject the capture helper into). Default off so existing
   * callers are unaffected.
   */
  captureThumbnail?: boolean;
  /**
   * A stable id for the slide being rendered. When capture is enabled it is
   * embedded in the sandbox so each captured thumbnail is tagged with the slide
   * it came from, letting the caller persist it under the correct slide even if
   * a late capture arrives after the user switched slides.
   */
  slideId?: string;
  /**
   * Called with a PNG data URL and the originating slide id each time a
   * thumbnail is captured. The caller is responsible for re-encoding/persisting
   * it (e.g. as webp). Only fires when `captureThumbnail` is enabled.
   */
  onThumbnail?: (dataUrl: string, slideId: string) => void;
  /**
   * Opt-in: enable inspect mode. Clicking an element in the preview highlights
   * it and posts its identity to the host. Only supported for tsx sources (the
   * static html template has no module entry to inject the helper into). Default
   * off so normal previews never intercept the slide's own click handlers.
   * Toggling this re-bundles the preview because it changes the injected entry.
   */
  inspect?: boolean;
  /**
   * Called with the captured element identity and originating slide id each time
   * the user clicks an element while inspect mode is on.
   */
  onElementSelect?: (element: SelectedElementIdentity, slideId: string) => void;
}

interface ThumbnailMessage {
  type: typeof THUMBNAIL_MESSAGE_TYPE;
  slideId: string;
  dataUrl: string;
}

function isThumbnailMessage(data: unknown): data is ThumbnailMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { type?: unknown }).type === THUMBNAIL_MESSAGE_TYPE &&
    typeof (data as { slideId?: unknown }).slideId === "string" &&
    typeof (data as { dataUrl?: unknown }).dataUrl === "string"
  );
}

/**
 * Identity of an element clicked in the preview while inspect mode is on,
 * gathered inside the sandbox and posted up to the host. Best-effort DOM
 * descriptor: there is no runtime DOM->source map, so the caller/agent uses this
 * to locate the element in the slide source.
 */
export interface SelectedElementIdentity {
  domPath: string;
  tagName: string;
  elementId?: string;
  className?: string;
  text?: string;
  outerHtmlSnippet?: string;
}

interface ElementSelectMessage {
  type: typeof ELEMENT_SELECT_MESSAGE_TYPE;
  slideId: string;
  element: SelectedElementIdentity;
}

function isElementSelectMessage(data: unknown): data is ElementSelectMessage {
  if (typeof data !== "object" || data === null) {
    return false;
  }
  const candidate = data as {
    type?: unknown;
    slideId?: unknown;
    element?: unknown;
  };
  return (
    candidate.type === ELEMENT_SELECT_MESSAGE_TYPE &&
    typeof candidate.slideId === "string" &&
    typeof candidate.element === "object" &&
    candidate.element !== null &&
    typeof (candidate.element as { domPath?: unknown }).domPath === "string"
  );
}

/**
 * Listens on the host window for tagged element-select messages posted from the
 * sandbox (inspect mode) and forwards them to `onElementSelect`. Lives in the
 * host (Tauri) origin, like the thumbnail listener.
 */
function SlideElementSelectListener({
  onElementSelect,
}: {
  onElementSelect: (element: SelectedElementIdentity, slideId: string) => void;
}) {
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (isElementSelectMessage(event.data)) {
        onElementSelect(event.data.element, event.data.slideId);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, [onElementSelect]);

  return null;
}

/**
 * Listens on the host window for tagged thumbnail dataURL messages posted from
 * inside the sandbox and forwards them to `onThumbnail`. Lives in the host
 * (Tauri) origin, not the cross-origin preview iframe.
 */
function SlideThumbnailListener({
  onThumbnail,
}: {
  onThumbnail: (dataUrl: string, slideId: string) => void;
}) {
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (isThumbnailMessage(event.data)) {
        onThumbnail(event.data.dataUrl, event.data.slideId);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, [onThumbnail]);

  return null;
}

interface SandpackErrorState {
  title?: string;
  message: string;
  line?: number;
  column?: number;
  path?: string;
}

/**
 * Listens to bundler messages and surfaces runtime/compile errors visibly so
 * they are never silently swallowed. Sandpack also renders its own overlay for
 * compile errors; this banner additionally catches runtime "show-error"
 * messages and keeps them visible until the next successful run.
 */
function SlideErrorBanner() {
  const { listen } = useSandpack();
  const [error, setError] = useState<SandpackErrorState | null>(null);

  useEffect(() => {
    const stopListening = listen((message) => {
      if (message.type === "action" && message.action === "show-error") {
        setError({
          title: message.title,
          message: message.message,
          line: message.line,
          column: message.column,
          path: message.path,
        });
        return;
      }

      // A successful (re)compile clears any previously shown error.
      if (message.type === "success" || message.type === "start") {
        setError(null);
      }
    });

    return () => {
      stopListening();
    };
  }, [listen]);

  if (!error) {
    return null;
  }

  const location =
    error.line === undefined
      ? error.path
      : `${error.path ?? ""}:${error.line}${
          error.column === undefined ? "" : `:${error.column}`
        }`;

  return (
    <div
      className="absolute inset-x-0 bottom-0 z-10 max-h-[50%] overflow-auto border-red-500/40 border-t bg-red-950/95 p-3 font-mono text-red-100 text-xs"
      role="alert"
    >
      <p className="font-semibold text-red-200">
        {error.title ?? "Slide error"}
      </p>
      <p className="mt-1 whitespace-pre-wrap">{error.message}</p>
      {location ? <p className="mt-1 text-red-300/80">{location}</p> : null}
    </div>
  );
}

function buildHtmlFiles(code: string, assets: Record<string, string>) {
  return {
    [HTML_ENTRY]: code,
    ...assets,
  };
}

function buildTsxFiles(code: string, assets: Record<string, string>) {
  return {
    [TSX_ENTRY]: code,
    ...assets,
  };
}

/**
 * Renders a single slide's source (TSX component or HTML document) inside a
 * sandboxed iframe using the in-browser Sandpack bundler. Editing `code`
 * hot-reloads the preview because the source flows in through the controlled
 * `files` prop on every render. Compile and runtime errors are shown visibly
 * rather than swallowed.
 *
 * This is the reusable rendering primitive only; wiring it into the deck flow
 * happens in a later unit.
 */
export function SlideRuntime({
  code,
  source = "tsx",
  assets,
  dependencies,
  bundlerURL,
  className,
  themeId,
  captureThumbnail,
  slideId,
  onThumbnail,
  inspect,
  onElementSelect,
}: SlideRuntimeProps) {
  const isHtml = source === "html";
  // Capture only works for tsx slides: it injects a custom module entry, which
  // the static (html) template does not have.
  const captureEnabled = Boolean(captureThumbnail) && !isHtml;
  // Theming/master layout also only apply to tsx slides (same reason).
  const themeEnabled = themeId !== undefined && !isHtml;
  // Inspect mode also injects into the module entry, so it is tsx-only too.
  const inspectEnabled = Boolean(inspect) && !isHtml;

  // The `files` object is the controlled source of truth. SandpackProvider
  // re-derives its state (and re-bundles, hot-reloading the preview) whenever
  // this object's reference changes, so we recompute it only when the source
  // actually changes rather than on every render.
  const files = useMemo(() => {
    const extraAssets = assets ?? {};
    if (isHtml) {
      return buildHtmlFiles(code, extraAssets);
    }
    const tsxFiles = buildTsxFiles(code, extraAssets);
    // Without capture, theming, or inspect, the stock template entry is used
    // unchanged so existing callers render byte-identically.
    if (!(captureEnabled || themeEnabled || inspectEnabled)) {
      return tsxFiles;
    }
    // Override the template entry with our own. When theming, also inject the
    // themed styles.css and the DeckMaster layout so the deck theme + master
    // frame apply uniformly inside the iframe.
    const withEntry: Record<string, string> = {
      ...tsxFiles,
      [CAPTURE_INDEX_ENTRY]: buildEntrySource({
        capture: captureEnabled,
        slideId: slideId ?? "",
        withMaster: themeEnabled,
        inspect: inspectEnabled,
      }),
    };
    if (themeEnabled) {
      const theme = resolveDeckTheme(themeId);
      withEntry[STYLES_ENTRY] = buildThemeCss(theme);
      withEntry[MASTER_ENTRY] = MASTER_LAYOUT_SOURCE;
    }
    return withEntry;
  }, [
    code,
    isHtml,
    assets,
    captureEnabled,
    themeEnabled,
    inspectEnabled,
    themeId,
    slideId,
  ]);

  // Merge the in-sandbox html-to-image dependency only when capturing.
  const customSetup = useMemo(() => {
    const deps = { ...(dependencies ?? {}) };
    if (captureEnabled) {
      deps["html-to-image"] = HTML_TO_IMAGE_VERSION;
    }
    return Object.keys(deps).length > 0 ? { dependencies: deps } : undefined;
  }, [dependencies, captureEnabled]);

  return (
    <div className={`relative h-full w-full ${className ?? ""}`}>
      <SandpackProvider
        customSetup={customSetup}
        files={files}
        // Only override the bundler when a caller opts in (e.g. a self-hosted,
        // offline bundler). Otherwise Sandpack's default bundler is used.
        options={bundlerURL ? { bundlerURL } : undefined}
        template={isHtml ? "static" : "react-ts"}
      >
        <SandpackPreview
          showOpenInCodeSandbox={false}
          showRefreshButton={false}
          style={{ height: "100%", width: "100%" }}
        />
        <SlideErrorBanner />
      </SandpackProvider>
      {captureEnabled && onThumbnail ? (
        <SlideThumbnailListener onThumbnail={onThumbnail} />
      ) : null}
      {inspectEnabled && onElementSelect ? (
        <SlideElementSelectListener onElementSelect={onElementSelect} />
      ) : null}
    </div>
  );
}
