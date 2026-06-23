/**
 * Helpers for turning a captured slide preview (a PNG data URL produced inside
 * the Sandpack sandbox) into a compact webp the deck storage layer caches at
 * decks/{id}/thumbnails/{slideId}.webp.
 *
 * Capture itself happens inside the cross-origin preview iframe (see
 * SlideRuntime); this module only runs host-side, re-encoding the received PNG
 * to webp. The webp cache is regenerable and derived from the already-versioned
 * deck.json + slide source, so it carries no schemaVersion of its own.
 */

/** Longest edge of a cached slide thumbnail, in pixels. Keeps webp files small. */
const MAX_THUMBNAIL_EDGE = 640;
const WEBP_QUALITY = 0.8;

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () =>
      reject(new Error("Failed to decode captured slide image"));
    image.src = dataUrl;
  });
}

function computeSize(width: number, height: number): [number, number] {
  const longest = Math.max(width, height);
  if (longest <= MAX_THUMBNAIL_EDGE || longest === 0) {
    return [Math.max(1, width), Math.max(1, height)];
  }
  const scale = MAX_THUMBNAIL_EDGE / longest;
  return [
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  ];
}

function canvasToWebpBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Failed to encode slide thumbnail as webp"));
          return;
        }
        blob
          .arrayBuffer()
          .then((buffer) => resolve(new Uint8Array(buffer)))
          .catch(reject);
      },
      "image/webp",
      WEBP_QUALITY
    );
  });
}

/**
 * Re-encode a PNG data URL (as captured from the slide sandbox) to downscaled
 * webp bytes ready to persist. Throws if decoding or encoding fails so callers
 * can swallow and fall back to a placeholder.
 */
export async function pngDataUrlToWebpBytes(
  pngDataUrl: string
): Promise<Uint8Array> {
  const image = await loadImage(pngDataUrl);
  const [width, height] = computeSize(image.naturalWidth, image.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Failed to get 2D context for slide thumbnail");
  }
  ctx.drawImage(image, 0, 0, width, height);
  return await canvasToWebpBytes(canvas);
}
