import {
  SandpackPreview,
  SandpackProvider,
  useSandpack,
} from "@codesandbox/sandpack-react";
import { useEffect, useMemo, useState } from "react";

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

/**
 * Tag identifying our slide-thumbnail dataURL messages so they are never
 * confused with Sandpack's own bundler-protocol traffic on the same window.
 */
const THUMBNAIL_MESSAGE_TYPE = "slideck:slide-thumbnail";

/**
 * Version of html-to-image installed INSIDE the Sandpack sandbox. Fetched by
 * Sandpack's own bundler, so it does not touch this app's package.json/bun.lock.
 */
const HTML_TO_IMAGE_VERSION = "1.11.11";

/**
 * Custom entry that replaces the react-ts template's /index.tsx. It mounts the
 * slide's default export exactly like the stock entry, then (after paint)
 * rasterises #root with html-to-image and postMessages the dataURL up to the
 * host (window.top), tagged so the host can pick it out. Capture runs inside the
 * sandbox because the preview iframe is cross-origin: the host cannot read the
 * iframe DOM directly.
 */
function buildCaptureIndexSource(slideId: string): string {
  // html-to-image is imported DYNAMICALLY inside captureThumbnail (never at the
  // module top level) so that a failure to resolve/install it can never throw
  // before App mounts. The slide still renders; capture simply no-ops. The
  // postMessage is tagged with the originating slideId so the host can discard a
  // capture that arrives after the user switched slides.
  return `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import App from "./App";

const SLIDE_ID = ${JSON.stringify(slideId)};

const container = document.getElementById("root");
const root = createRoot(container);
root.render(
  <StrictMode>
    <App />
  </StrictMode>
);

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
  captureThumbnail,
  slideId,
  onThumbnail,
}: SlideRuntimeProps) {
  const isHtml = source === "html";
  // Capture only works for tsx slides: it injects a custom module entry, which
  // the static (html) template does not have.
  const captureEnabled = Boolean(captureThumbnail) && !isHtml;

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
    // Override the template entry with a capture-aware one. The override is the
    // only difference from the stock entry, so non-capture renders are
    // unaffected.
    return captureEnabled
      ? {
          ...tsxFiles,
          [CAPTURE_INDEX_ENTRY]: buildCaptureIndexSource(slideId ?? ""),
        }
      : tsxFiles;
  }, [code, isHtml, assets, captureEnabled, slideId]);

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
    </div>
  );
}
