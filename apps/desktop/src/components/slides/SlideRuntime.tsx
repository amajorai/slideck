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
}: SlideRuntimeProps) {
  const isHtml = source === "html";

  // The `files` object is the controlled source of truth. SandpackProvider
  // re-derives its state (and re-bundles, hot-reloading the preview) whenever
  // this object's reference changes, so we recompute it only when the source
  // actually changes rather than on every render.
  const files = useMemo(() => {
    const extraAssets = assets ?? {};
    return isHtml
      ? buildHtmlFiles(code, extraAssets)
      : buildTsxFiles(code, extraAssets);
  }, [code, isHtml, assets]);

  return (
    <div className={`relative h-full w-full ${className ?? ""}`}>
      <SandpackProvider
        customSetup={dependencies ? { dependencies } : undefined}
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
    </div>
  );
}
