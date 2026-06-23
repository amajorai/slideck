import { SlideRuntime } from "./SlideRuntime";

/**
 * Throwaway demo for the SlideRuntime primitive (U2). This is intentionally
 * NOT imported anywhere in the production app routes; it exists only as a
 * manual harness to render a slide in isolation. U3 wires the runtime into the
 * real deck flow.
 */
const DEMO_TSX_SLIDE = `export default function Slide() {
  return (
    <main
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        height: "100vh",
        fontFamily: "system-ui, sans-serif",
        background: "linear-gradient(135deg, #1e3a8a, #6d28d9)",
        color: "white",
      }}
    >
      <h1 style={{ fontSize: "3rem", margin: 0 }}>Hello, Slideck</h1>
      <p style={{ opacity: 0.85 }}>Rendered in a sandboxed iframe</p>
    </main>
  );
}
`;

const DEMO_HTML_SLIDE = `<!doctype html>
<html lang="en">
  <body style="margin:0;display:grid;place-items:center;height:100vh;font-family:system-ui;background:#0f172a;color:#e2e8f0">
    <h1>Plain HTML slide</h1>
  </body>
</html>
`;

export function SlideRuntimeTsxDemo() {
  return <SlideRuntime code={DEMO_TSX_SLIDE} source="tsx" />;
}

export function SlideRuntimeHtmlDemo() {
  return <SlideRuntime code={DEMO_HTML_SLIDE} source="html" />;
}
