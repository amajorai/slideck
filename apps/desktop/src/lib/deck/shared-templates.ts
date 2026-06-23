/**
 * Shared template marketplace client (U11).
 *
 * Talks to the Slideck server's /api/templates endpoints to browse and
 * download templates published by other users. Downloaded payloads are the
 * canonical deck transfer ZIP (base64-encoded over the wire), so the existing
 * importer (importDeckFromZipBytes) consumes them unchanged and the deck
 * manifest's own schemaVersion governs forwards/backwards compatibility.
 *
 * The server base URL comes from VITE_SERVER_URL. It is OPTIONAL: when unset,
 * the marketplace simply reports as unavailable rather than breaking the app,
 * so existing local-template behavior is unaffected.
 */

/** Trailing-slash trimmer so we can safely concatenate path segments. */
const TRAILING_SLASH_RE = /\/+$/;

function getServerBaseUrl(): string | null {
  const raw = import.meta.env.VITE_SERVER_URL as string | undefined;
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim().replace(TRAILING_SLASH_RE, "");
  return trimmed.length > 0 ? trimmed : null;
}

/** Whether the shared template marketplace is configured for this build. */
export function isSharedTemplatesAvailable(): boolean {
  return getServerBaseUrl() !== null;
}

/** A shared template list entry as returned by GET /api/templates. */
export interface SharedTemplateListItem {
  id: string;
  name: string;
  description: string | null;
  theme: string;
  slideCount: number;
  coverDataUrl: string | null;
  isPaid: boolean;
  authorName: string | null;
  createdAt: string;
}

interface SharedTemplateListResponse {
  templates: SharedTemplateListItem[];
}

interface SharedTemplateDownloadResponse {
  id: string;
  name: string;
  theme: string;
  payloadBase64: string;
}

/** Error carrying the HTTP status so callers can branch on auth/payment gating. */
export class SharedTemplateError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "SharedTemplateError";
    this.status = status;
  }
}

async function readErrorMessage(
  response: Response,
  fallback: string
): Promise<string> {
  try {
    const data = (await response.json()) as { error?: unknown };
    if (typeof data.error === "string" && data.error.length > 0) {
      return data.error;
    }
  } catch {
    // Non-JSON body; fall through to the generic message.
  }
  return fallback;
}

/** List shared templates from the server (newest first). */
export async function listSharedTemplates(): Promise<SharedTemplateListItem[]> {
  const base = getServerBaseUrl();
  if (!base) {
    return [];
  }
  const response = await fetch(`${base}/api/templates`, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new SharedTemplateError(
      await readErrorMessage(response, "Failed to load shared templates"),
      response.status
    );
  }
  const data = (await response.json()) as SharedTemplateListResponse;
  return data.templates ?? [];
}

/** Decode a base64 string to raw bytes. */
function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Download a shared template's deck ZIP bytes. For paid templates the server
 * enforces an active Polar entitlement and returns 401/403 when not met; those
 * surface as a SharedTemplateError the caller can present to the user.
 */
export async function downloadSharedTemplate(
  id: string
): Promise<{ name: string; bytes: Uint8Array }> {
  const base = getServerBaseUrl();
  if (!base) {
    throw new SharedTemplateError("Shared templates are not available", 503);
  }
  const response = await fetch(
    `${base}/api/templates/${encodeURIComponent(id)}/download`,
    { headers: { Accept: "application/json" } }
  );
  if (!response.ok) {
    throw new SharedTemplateError(
      await readErrorMessage(response, "Failed to download template"),
      response.status
    );
  }
  const data = (await response.json()) as SharedTemplateDownloadResponse;
  return { name: data.name, bytes: base64ToBytes(data.payloadBase64) };
}
