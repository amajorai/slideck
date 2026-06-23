import { auth } from "@slideck/auth";
import { polarClient } from "@slideck/auth/lib/payments";
import { SharedTemplate } from "@slideck/db/models/template.model";
import { Hono } from "hono";

/**
 * Shared template marketplace (U11).
 *
 * - POST /                 publish a template (requires a better-auth session)
 * - GET  /                 list templates (public; metadata only, no payload)
 * - GET  /:id/download     download a template's deck ZIP (free: public;
 *                          paid: requires an active Polar entitlement)
 *
 * The payload is the canonical deck transfer ZIP, base64-encoded, so the
 * desktop importer (importDeckFromZipBytes) consumes it unchanged and the
 * deck manifest's own schemaVersion governs forwards/backwards compatibility.
 */

export const templatesRouter = new Hono();

const MAX_PAYLOAD_BYTES = 12 * 1024 * 1024; // keep under Mongo's 16MB doc cap
const MAX_NAME_LEN = 200;
const MAX_DESCRIPTION_LEN = 2000;

/** The fields we read off a lean SharedTemplate document. */
interface SharedTemplateDoc {
  _id: unknown;
  name: string;
  theme: string;
  isPaid?: boolean;
  benefitId?: string;
  payloadBase64: string;
}

interface PublishBody {
  name?: unknown;
  description?: unknown;
  theme?: unknown;
  slideCount?: unknown;
  coverDataUrl?: unknown;
  isPaid?: unknown;
  benefitId?: unknown;
  payloadBase64?: unknown;
}

function trimmedString(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    return null;
  }
  return trimmed;
}

/**
 * POST /
 * Publish a template. Authenticated via better-auth session; the publisher's
 * user id is taken from the session, never trusted from the body.
 */
templatesRouter.post("/", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: "Authentication required" }, 401);
  }

  let body: PublishBody;
  try {
    body = (await c.req.json()) as PublishBody;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }

  const name = trimmedString(body.name, MAX_NAME_LEN);
  if (!name) {
    return c.json({ error: "name is required" }, 400);
  }

  if (
    typeof body.payloadBase64 !== "string" ||
    body.payloadBase64.length === 0
  ) {
    return c.json({ error: "payloadBase64 is required" }, 400);
  }
  // base64 inflates ~4/3; reject oversized payloads before storing.
  if (body.payloadBase64.length > MAX_PAYLOAD_BYTES) {
    return c.json({ error: "Template payload is too large" }, 413);
  }

  const isPaid = body.isPaid === true;
  const benefitId =
    typeof body.benefitId === "string" && body.benefitId.trim().length > 0
      ? body.benefitId.trim()
      : undefined;
  if (isPaid && !benefitId) {
    return c.json({ error: "benefitId is required for paid templates" }, 400);
  }

  const description = trimmedString(body.description, MAX_DESCRIPTION_LEN);
  const theme = trimmedString(body.theme, MAX_NAME_LEN) ?? "default";
  const slideCount =
    typeof body.slideCount === "number" && Number.isFinite(body.slideCount)
      ? Math.max(0, Math.floor(body.slideCount))
      : 0;
  const coverDataUrl =
    typeof body.coverDataUrl === "string" &&
    body.coverDataUrl.startsWith("data:")
      ? body.coverDataUrl
      : undefined;

  const now = new Date();
  const created = await SharedTemplate.create({
    schemaVersion: 1,
    name,
    description,
    theme,
    slideCount,
    coverDataUrl,
    isPaid,
    benefitId,
    authorId: session.user.id,
    authorName: session.user.name,
    payloadBase64: body.payloadBase64,
    createdAt: now,
    updatedAt: now,
  });

  return c.json({ id: created.id }, 201);
});

/**
 * GET /
 * Public listing of templates, newest first. Returns metadata only; the deck
 * payload is never included here so listings stay light.
 */
templatesRouter.get("/", async (c) => {
  const docs = await SharedTemplate.find()
    .sort({ createdAt: -1 })
    .limit(200)
    .select("-payloadBase64")
    .lean();

  const templates = docs.map((d) => ({
    id: String(d._id),
    name: d.name,
    description: d.description ?? null,
    theme: d.theme,
    slideCount: d.slideCount,
    coverDataUrl: d.coverDataUrl ?? null,
    isPaid: Boolean(d.isPaid),
    authorName: d.authorName ?? null,
    createdAt:
      d.createdAt instanceof Date ? d.createdAt.toISOString() : d.createdAt,
  }));

  return c.json({ templates });
});

/**
 * Returns true when the session's Polar customer has an active (non-revoked)
 * grant for the given benefit. Uses the customer state keyed by the better-auth
 * user id (createCustomerOnSignUp sets the external id to the user id).
 */
async function hasActiveBenefit(
  externalId: string,
  benefitId: string
): Promise<boolean> {
  try {
    const state = await polarClient.customers.getStateExternal({
      externalId,
    });
    // grantedBenefits lists only currently-active grants; a revoked benefit is
    // simply absent, so matching the benefit id is sufficient.
    return state.grantedBenefits.some((grant) => grant.benefitId === benefitId);
  } catch {
    // Treat any lookup failure (e.g. unknown customer) as not entitled.
    return false;
  }
}

/**
 * GET /:id/download
 * Returns the deck ZIP payload. Free templates are public. Paid templates
 * require a session whose Polar customer holds the template's benefit.
 */
templatesRouter.get("/:id/download", async (c) => {
  const id = c.req.param("id");

  let doc: SharedTemplateDoc | null = null;
  try {
    doc = (await SharedTemplate.findById(
      id
    ).lean()) as SharedTemplateDoc | null;
  } catch {
    return c.json({ error: "Template not found" }, 404);
  }
  if (!doc) {
    return c.json({ error: "Template not found" }, 404);
  }

  if (doc.isPaid) {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) {
      return c.json({ error: "Authentication required" }, 401);
    }
    const benefitId = doc.benefitId;
    const entitled =
      typeof benefitId === "string" && benefitId.length > 0
        ? await hasActiveBenefit(session.user.id, benefitId)
        : false;
    if (!entitled) {
      return c.json(
        { error: "Purchase required to import this template" },
        403
      );
    }
  }

  return c.json({
    id: String(doc._id),
    name: doc.name,
    theme: doc.theme,
    payloadBase64: doc.payloadBase64,
  });
});
