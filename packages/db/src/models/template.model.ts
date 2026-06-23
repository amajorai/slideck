import mongoose from "mongoose";

const { Schema, model } = mongoose;

/**
 * Shared template (U11). A template published to the Slideck server so other
 * users can browse and import it. The payload is the canonical deck transfer
 * ZIP (see apps/desktop/src/lib/deck/deck-transfer.ts), base64-encoded, so
 * publish/download round-trips through the existing importDeckFromZipBytes
 * path and the manifest's own schemaVersion handles deck-shape migration.
 *
 * Per the data-versioning contract this document carries its own numeric
 * `schemaVersion`. Fields are only ever added (optional, behavior-neutral when
 * absent); never removed or renamed. A Mongo document is capped at 16MB which
 * is ample for a slide deck's source + small assets.
 */

export const SHARED_TEMPLATE_SCHEMA_VERSION = 1;

const sharedTemplateSchema = new Schema(
  {
    // Document schema version for forwards/backwards compatibility. Stamped on
    // write with SHARED_TEMPLATE_SCHEMA_VERSION; readers migrate on load.
    schemaVersion: { type: Number, required: true, default: 1 },
    // Display name shown in the Explore browse view.
    name: { type: String, required: true },
    // Optional human description of the template.
    description: { type: String },
    // Theme identifier copied from the source deck.
    theme: { type: String, required: true, default: "default" },
    // Number of slides, denormalized for the list view (avoids unzipping).
    slideCount: { type: Number, required: true, default: 0 },
    // Optional cover preview as a data URL (regenerable; carries no version).
    coverDataUrl: { type: String },
    // Whether importing requires an active paid Polar entitlement.
    isPaid: { type: Boolean, required: true, default: false },
    // Polar benefit id that gates a paid template. Only meaningful when isPaid.
    benefitId: { type: String },
    // better-auth user id of the publisher.
    authorId: { type: String, required: true },
    // Display name of the publisher, denormalized for the list view.
    authorName: { type: String },
    // The canonical deck transfer ZIP, base64-encoded. Returned only by the
    // download endpoint (never by the list endpoint) to keep listings light.
    payloadBase64: { type: String, required: true },
    createdAt: { type: Date, required: true, default: () => new Date() },
    updatedAt: { type: Date, required: true, default: () => new Date() },
  },
  { collection: "shared_template" }
);

export const SharedTemplate = model("SharedTemplate", sharedTemplateSchema);
