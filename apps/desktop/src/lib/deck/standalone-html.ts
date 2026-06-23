import { transform } from "@babel/standalone";
import type { Deck } from "@/lib/deck/types";

/**
 * Builds a single self-contained HTML file that renders a deck's slides in any
 * browser with no network access, no Sandpack, and no editor.
 *
 * Each slide's TSX source is transpiled at EXPORT time with @babel/standalone
 * (classic JSX runtime, so JSX becomes `React.createElement(...)`). The compiled
 * slide modules are inlined into the file alongside a tiny hand-rolled runtime
 * that implements just enough of React's surface (createElement, Fragment,
 * function components, and the common hooks) to paint presentational slides.
 *
 * KNOWN LIMITATION: the inlined runtime is intentionally minimal. It supports
 * useState/useEffect/useRef/useMemo/useCallback via a per-root dispatcher with a
 * full re-render on state change, but it is not a full React. Anything it cannot
 * render throws a visible error inside the slide rather than rendering blank.
 */

const HTML_HEAD = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{{TITLE}}</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; height: 100%; background: #000; }
  .deck { height: 100%; }
  .slide {
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    scroll-snap-align: start;
    position: relative;
  }
  .deck-scroll {
    height: 100vh;
    overflow-y: auto;
    scroll-snap-type: y mandatory;
  }
  .slide-error {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: 2rem;
    font-family: ui-monospace, monospace;
    color: #fecaca;
    background: #450a0a;
    white-space: pre-wrap;
    text-align: center;
  }
</style>
</head>
<body>
<div class="deck-scroll" id="deck-root"></div>
`;

/**
 * The minimal in-browser runtime. Kept as a single template string so it can be
 * inlined verbatim into the exported file. It exposes a global `React`-like
 * object so that Babel's classic transform output (`React.createElement` /
 * `React.Fragment`) resolves against it, plus a `__mountSlides` helper.
 */
const RUNTIME = `<script>
(function () {
  var FRAGMENT = { __fragment: true };

  function flattenChildren(children, out) {
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (child === null || child === undefined || child === false || child === true) {
        continue;
      }
      if (Array.isArray(child)) {
        flattenChildren(child, out);
      } else {
        out.push(child);
      }
    }
    return out;
  }

  function createElement(type, props) {
    var children = [];
    for (var i = 2; i < arguments.length; i++) {
      children.push(arguments[i]);
    }
    return { type: type, props: props || {}, children: children };
  }

  // Per-render hook dispatcher. Each component instance keeps an ordered list of
  // hook cells; a state change schedules a full re-render of the owning root.
  var currentInstance = null;

  function makeInstance(rerender) {
    return { hooks: [], index: 0, rerender: rerender, effects: [], cleanups: [] };
  }

  function useState(initial) {
    var inst = currentInstance;
    var i = inst.index++;
    if (inst.hooks[i] === undefined) {
      inst.hooks[i] = typeof initial === "function" ? initial() : initial;
    }
    var setState = function (next) {
      var prev = inst.hooks[i];
      inst.hooks[i] = typeof next === "function" ? next(prev) : next;
      inst.rerender();
    };
    return [inst.hooks[i], setState];
  }

  function useRef(initial) {
    var inst = currentInstance;
    var i = inst.index++;
    if (inst.hooks[i] === undefined) {
      inst.hooks[i] = { current: initial };
    }
    return inst.hooks[i];
  }

  function depsChanged(a, b) {
    if (!a || !b || a.length !== b.length) { return true; }
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) { return true; }
    }
    return false;
  }

  function useMemo(factory, deps) {
    var inst = currentInstance;
    var i = inst.index++;
    var cell = inst.hooks[i];
    if (cell === undefined || depsChanged(cell.deps, deps)) {
      inst.hooks[i] = { value: factory(), deps: deps };
    }
    return inst.hooks[i].value;
  }

  function useCallback(fn, deps) {
    return useMemo(function () { return fn; }, deps);
  }

  function useEffect(fn, deps) {
    var inst = currentInstance;
    var i = inst.index++;
    var cell = inst.hooks[i];
    if (cell === undefined || depsChanged(cell.deps, deps)) {
      inst.effects.push({ index: i, fn: fn });
      inst.hooks[i] = { deps: deps };
    }
  }

  function setStyle(node, style) {
    for (var key in style) {
      if (Object.prototype.hasOwnProperty.call(style, key)) {
        node.style[key] = style[key];
      }
    }
  }

  function applyProps(node, props) {
    for (var key in props) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) { continue; }
      if (key === "children") { continue; }
      var value = props[key];
      if (key === "style" && value && typeof value === "object") {
        setStyle(node, value);
      } else if (key === "className") {
        node.setAttribute("class", value);
      } else if (key === "htmlFor") {
        node.setAttribute("for", value);
      } else if (key.indexOf("on") === 0 && typeof value === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === "dangerouslySetInnerHTML" && value && value.__html != null) {
        node.innerHTML = value.__html;
      } else if (value === true) {
        node.setAttribute(key, "");
      } else if (value !== false && value !== null && value !== undefined) {
        node.setAttribute(key, String(value));
      }
    }
  }

  // Renders a vnode (or primitive) to real DOM. Function components are invoked
  // with a hook dispatcher bound to the owning root instance.
  function renderNode(vnode, inst) {
    if (vnode === null || vnode === undefined || vnode === false || vnode === true) {
      return null;
    }
    if (typeof vnode === "string" || typeof vnode === "number") {
      return document.createTextNode(String(vnode));
    }
    if (Array.isArray(vnode)) {
      var frag = document.createDocumentFragment();
      var flat = flattenChildren(vnode, []);
      for (var i = 0; i < flat.length; i++) {
        var rendered = renderNode(flat[i], inst);
        if (rendered) { frag.appendChild(rendered); }
      }
      return frag;
    }

    var type = vnode.type;
    if (type === FRAGMENT) {
      return renderNode(vnode.children, inst);
    }
    if (typeof type === "function") {
      var props = vnode.props || {};
      if (vnode.children && vnode.children.length) {
        props = Object.assign({}, props, { children: vnode.children });
      }
      var result = type(props);
      return renderNode(result, inst);
    }

    var el = document.createElement(type);
    applyProps(el, vnode.props || {});
    var kids = flattenChildren(vnode.children || [], []);
    for (var k = 0; k < kids.length; k++) {
      var childNode = renderNode(kids[k], inst);
      if (childNode) { el.appendChild(childNode); }
    }
    return el;
  }

  // Mounts one slide component into a container with its own root instance so
  // hooks and re-renders are isolated per slide.
  function mountSlide(container, Component) {
    var inst;
    function rerender() {
      inst.index = 0;
      inst.effects = [];
      var prev = currentInstance;
      currentInstance = inst;
      var tree;
      try {
        tree = Component({});
      } catch (err) {
        currentInstance = prev;
        container.innerHTML = "";
        var box = document.createElement("div");
        box.className = "slide-error";
        box.textContent = "Slide failed to render:\\n" + (err && err.message ? err.message : String(err));
        container.appendChild(box);
        return;
      }
      currentInstance = prev;
      container.innerHTML = "";
      var node = renderNode(tree, inst);
      if (node) { container.appendChild(node); }
      var effects = inst.effects;
      for (var i = 0; i < effects.length; i++) {
        var cleanup = effects[i].fn();
        if (typeof cleanup === "function") {
          inst.cleanups.push(cleanup);
        }
      }
    }
    inst = makeInstance(rerender);
    rerender();
  }

  var React = {
    createElement: createElement,
    Fragment: FRAGMENT,
    useState: useState,
    useRef: useRef,
    useMemo: useMemo,
    useCallback: useCallback,
    useEffect: useEffect,
  };
  // Expose on both window and globalThis so the compiled slide scripts (which
  // reference a bare \`React\`) resolve regardless of how the host scopes globals.
  window.React = React;
  if (typeof globalThis !== "undefined") {
    globalThis.React = React;
  }

  window.__mountSlides = function (slides) {
    var root = document.getElementById("deck-root");
    for (var i = 0; i < slides.length; i++) {
      var section = document.createElement("section");
      section.className = "slide";
      root.appendChild(section);
      try {
        mountSlide(section, slides[i]);
      } catch (err) {
        var box = document.createElement("div");
        box.className = "slide-error";
        box.textContent = "Slide failed to load:\\n" + (err && err.message ? err.message : String(err));
        section.appendChild(box);
      }
    }
  };
})();
</script>
`;

const CLOSE_SCRIPT_RE = /<\/script/gi;
const DEFAULT_EXPORT_FN_RE = /export\s+default\s+function\s+\w*/;
const DEFAULT_EXPORT_RE = /export\s+default\s+/;
const NON_ID_CHARS_RE = /[^a-zA-Z0-9_]/g;

/**
 * Transpile one slide's TSX to a script that assigns the slide's
 * default-exported component to `window.__slide_{id}`. Uses Babel's classic JSX
 * runtime so the output resolves against the inlined `window.React`.
 *
 * ESM `export default` is rewritten to a local `Slide` binding because the
 * inlined script runs as a plain (non-module) script with no module system to
 * resolve a default export against.
 */
function compileSlide(source: string, slideId: string): string {
  const normalized = source
    .replace(DEFAULT_EXPORT_FN_RE, "function Slide")
    .replace(DEFAULT_EXPORT_RE, "const Slide = ");

  const result = transform(
    `${normalized}\nwindow.__slide_${slideId} = typeof Slide === "undefined" ? undefined : Slide;`,
    {
      filename: `${slideId}.tsx`,
      presets: [
        [
          "typescript",
          { isTSX: true, allExtensions: true, onlyRemoveTypeImports: true },
        ],
        ["react", { runtime: "classic" }],
      ],
    }
  );
  return result.code ?? "";
}

function sanitizeId(id: string): string {
  return id.replace(NON_ID_CHARS_RE, "_");
}

const AMP_RE = /&/g;
const LT_RE = /</g;
const GT_RE = />/g;

/** Escape a string for safe inclusion inside an HTML text node / title. */
function escapeHtml(value: string): string {
  return value
    .replace(AMP_RE, "&amp;")
    .replace(LT_RE, "&lt;")
    .replace(GT_RE, "&gt;");
}

/**
 * Build the full standalone HTML document for a deck. The result is a single
 * string that can be written to a `.html` file and opened directly in a browser.
 */
export function buildStandaloneHtml(deck: Deck): string {
  const head = HTML_HEAD.replace("{{TITLE}}", escapeHtml(deck.title || "Deck"));

  // Each slide is emitted in its OWN <script> block. A parse-time failure (e.g.
  // a slide whose TSX has a surviving `import` statement, which Babel does not
  // transform and would throw at parse in a non-module script) then takes down
  // only that one block; the others still define their factory, and the missing
  // one renders the per-slide error box in __mountSlides.
  const slideScripts: string[] = [];
  const mountRefs: string[] = [];
  for (const slide of deck.slides) {
    const safeId = sanitizeId(slide.id);
    let body: string;
    try {
      body = compileSlide(slide.source, safeId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      body = `window.__slide_${safeId} = function () { return window.React.createElement("div", { className: "slide-error" }, ${JSON.stringify(
        `Slide failed to compile: ${message}`
      )}); };`;
    }
    // A slide whose source contains the literal "</script>" (e.g. inside a
    // string) would otherwise close the inlined block early. Neutralize it; the
    // JS string value is unchanged because "<\/script>" parses identically.
    const safeBody = body.replace(CLOSE_SCRIPT_RE, "<\\/script");
    slideScripts.push(`<script>\n${safeBody}\n</script>\n`);
    mountRefs.push(`window.__slide_${safeId}`);
  }

  const slidesScript = slideScripts.join("");
  const mountScript = `<script>\nwindow.__mountSlides([${mountRefs.join(", ")}]);\n</script>\n`;

  return `${head}${RUNTIME}${slidesScript}${mountScript}</body>\n</html>\n`;
}
