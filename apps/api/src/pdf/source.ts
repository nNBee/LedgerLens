import { createHash } from "node:crypto";
import { getDocument, version } from "pdfjs-dist/legacy/build/pdf.mjs";

export type PdfSourceItem = Readonly<{
  sourceId: string;
  page: number;
  index: number;
  text: string;
  transform: readonly number[];
  x: number;
  y: number;
  width: number;
  height: number;
  direction: string;
  hasEOL: boolean;
}>;

export type PdfSourceSnapshot = Readonly<{
  snapshotId: string;
  pdfSha256: string;
  pdfjsVersion: string;
  formatVersion: 1;
  options: Readonly<{ stopAtErrors: true; includeMarkedContent: false }>;
  pageCount: number;
  items: readonly PdfSourceItem[];
}>;

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

export async function readPdfSnapshot(bytes: Uint8Array): Promise<PdfSourceSnapshot> {
  const data = Uint8Array.from(bytes);
  const pdfSha256 = sha256(data);
  const options = Object.freeze({ stopAtErrors: true, includeMarkedContent: false } as const);
  const task = getDocument({ data, stopAtErrors: options.stopAtErrors, verbosity: 0 });
  const items: Omit<PdfSourceItem, "sourceId">[] = [];
  try {
    const document = await task.promise;
    for (let page = 1; page <= document.numPages; page++) {
      const pdfPage = await document.getPage(page);
      const content = await pdfPage.getTextContent({ includeMarkedContent: options.includeMarkedContent });
      content.items.forEach((item, index) => {
        if (!("str" in item)) return;
        items.push({
          page, index, text: item.str, transform: Object.freeze([...item.transform]),
          x: item.transform[4], y: item.transform[5], width: item.width, height: item.height,
          direction: item.dir, hasEOL: item.hasEOL,
        });
      });
      pdfPage.cleanup();
    }
    const metadata = {
      pdfSha256, pdfjsVersion: version, formatVersion: 1 as const, options,
      pageCount: document.numPages,
    };
    const snapshotId = sha256(JSON.stringify({ ...metadata, items }));
    return Object.freeze({
      ...metadata, snapshotId,
      items: Object.freeze(items.map(item => Object.freeze({
        ...item, sourceId: snapshotId + "/p" + item.page + "/i" + item.index,
      }))),
    });
  } finally {
    await task.destroy();
  }
}
