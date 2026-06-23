import {
  open as openDialog,
  save as saveDialog,
} from "@tauri-apps/plugin-dialog";
import { readFile, writeFile } from "@tauri-apps/plugin-fs";
import { sileo } from "sileo";
import {
  deriveFolderTitle,
  exportDeckToStandaloneHtml,
  exportDeckToZipBytes,
  importDeckFromFolder,
  importDeckFromZipBytes,
  suggestExportName,
} from "@/lib/deck/deck-transfer";
import { logger } from "@/lib/logger";
import { useGalleryStore } from "@/stores/use-gallery-store";
import { useTabsStore } from "@/stores/use-tabs-store";

/**
 * High-level, self-contained UI actions for deck import/export. These wrap the
 * file dialogs, filesystem I/O, and toasts so UI components can call a single
 * function without threading callbacks through the tree.
 */

// 1x1 transparent PNG used as the gallery preview for an imported deck (the
// gallery row needs an image; the real content lives in the deck folder).
const PLACEHOLDER_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAA1JREFUGFdj+P///38ACfsD/QVkeKcAAAAASUVORK5CYII=";

const ZIP_EXT_RE = /\.zip$/i;

/**
 * Create the gallery thumbnail row for an imported deck and open it in a tab.
 * The thumbnail id is reused as the deck id (DeckEditor keys on thumbnailId).
 */
async function registerAndOpenImportedDeck(
  title: string,
  importer: (id: string) => Promise<unknown>
): Promise<void> {
  const { addThumbnail } = useGalleryStore.getState();
  const id = await addThumbnail(PLACEHOLDER_PNG, title);
  await importer(id);
  const thumbnail = useGalleryStore
    .getState()
    .thumbnails.find((t) => t.id === id);
  if (thumbnail) {
    useTabsStore.getState().openTab(thumbnail);
  }
}

/** Prompt for a ZIP file and import it as a new deck. */
export async function importDeckZipViaDialog(): Promise<void> {
  const selection = await openDialog({
    multiple: false,
    directory: false,
    filters: [{ name: "Deck ZIP", extensions: ["zip"] }],
    title: "Import deck (.zip)",
  });
  if (selection === null) {
    return;
  }
  const zipPath = Array.isArray(selection) ? selection[0] : selection;
  await runImport(async () => {
    const bytes = await readFile(zipPath);
    const title = (await deriveFolderTitle(zipPath)).replace(ZIP_EXT_RE, "");
    await registerAndOpenImportedDeck(title, (id) =>
      importDeckFromZipBytes(id, title, bytes)
    );
  });
}

/** Import specifically from a folder (used by an explicit "Import folder" entry). */
export async function importDeckFolderViaDialog(): Promise<void> {
  const folder = await openDialog({
    multiple: false,
    directory: true,
    title: "Import deck folder",
  });
  if (folder === null || Array.isArray(folder)) {
    return;
  }
  await runImport(async () => {
    const title = await deriveFolderTitle(folder);
    await registerAndOpenImportedDeck(title, (id) =>
      importDeckFromFolder(id, title, folder)
    );
  });
}

async function runImport(work: () => Promise<void>): Promise<void> {
  const toastId = sileo.show({
    title: "Importing deck…",
    type: "loading",
    duration: null,
  }) as string;
  try {
    await work();
    sileo.success({ title: "Deck imported", id: toastId } as never);
  } catch (error) {
    logger.error({ err: error }, "[DeckTransfer] Import failed");
    sileo.error({
      title: error instanceof Error ? error.message : "Failed to import deck",
      id: toastId,
    } as never);
  }
}

/** Export a deck to a ZIP file chosen by the user. */
export async function exportDeckZipViaDialog(
  deckId: string,
  deckTitle: string
): Promise<void> {
  const savePath = await saveDialog({
    defaultPath: `${suggestExportName(deckTitle)}.zip`,
    filters: [{ name: "Deck ZIP", extensions: ["zip"] }],
  });
  if (!savePath) {
    return;
  }
  try {
    const bytes = await exportDeckToZipBytes(deckId);
    await writeFile(savePath, bytes);
    sileo.success({ title: "Deck exported to ZIP" });
  } catch (error) {
    logger.error({ err: error, deckId }, "[DeckTransfer] ZIP export failed");
    sileo.error({
      title: error instanceof Error ? error.message : "Failed to export deck",
    });
  }
}

/** Export a deck to a single self-contained HTML file chosen by the user. */
export async function exportDeckHtmlViaDialog(
  deckId: string,
  deckTitle: string
): Promise<void> {
  const savePath = await saveDialog({
    defaultPath: `${suggestExportName(deckTitle)}.html`,
    filters: [{ name: "HTML", extensions: ["html"] }],
  });
  if (!savePath) {
    return;
  }
  try {
    const html = await exportDeckToStandaloneHtml(deckId);
    await writeFile(savePath, new TextEncoder().encode(html));
    sileo.success({ title: "Deck exported to HTML" });
  } catch (error) {
    logger.error({ err: error, deckId }, "[DeckTransfer] HTML export failed");
    sileo.error({
      title: error instanceof Error ? error.message : "Failed to export deck",
    });
  }
}
