import type { PdfSourceItem, PdfSourceSnapshot } from "../pdf/source.js";
import { parseTaxIdentifier } from "./tax-identity.js";
import { reconstructSourceValue } from "./source-value.js";

const supportedGeometry = (item: PdfSourceItem) => item.direction === "ltr" && item.width > 0 && item.height > 0 &&
  item.transform[0] > 0 && item.transform[3] > 0 && item.transform[1] === 0 && item.transform[2] === 0;
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Presence only. This never establishes a party role or changes later validation. */
export function ownCompanyPresence(snapshot: PdfSourceSnapshot, taxId: string) {
  const expected = parseTaxIdentifier(taxId);
  if (!expected) throw new Error("COMPANY_CONFIGURATION_INVALID");
  if (snapshot.items.reduce((count, item) => count + (item.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0), 0) < 3)
    return { code: "PDF_TEXT_UNREADABLE" as const, sourceIds: [] as string[] };
  const eightDigits = "\\d(?:\\s*\\d){7}";
  const grammar = expected.country === "HU"
    ? `(?:H\\s*U\\s*${eightDigits}|${eightDigits}\\s*-\\s*\\d\\s*-\\s*\\d\\s*\\d)`
    : [...expected.printed].map(escape).join("\\s*");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}-])${grammar}(?![\\p{L}\\p{N}-])`, "giu");
  const matches = (text: string) => [...text.matchAll(pattern)].some(match => {
    // A whitespace-separated continuation of the same numerical token is not a boundary.
    if (/\d\s*$/u.test(text.slice(0, match.index)) || /^\s*[\d-]/u.test(text.slice(match.index! + match[0].length))) return false;
    return parseTaxIdentifier(match[0])?.entityKey === expected.entityKey;
  });
  // Build maximal close horizontal runs, so a longer adjoining number cannot be
  // bypassed by testing an otherwise-valid subset. Never cross a page or column.
  const lines: PdfSourceItem[][] = [];
  for (const item of [...snapshot.items].filter(item => item.text.trim())
    .sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x || a.index - b.index)) {
    const line = lines.at(-1);
    if (line && line[0].page === item.page && Math.abs(line[0].y - item.y) <= 1.5) line.push(item);
    else lines.push([item]);
  }
  const groups: PdfSourceItem[][] = [];
  for (const item of lines.flatMap(line => line.sort((a, b) => a.x - b.x || a.index - b.index))) {
    const group = groups.at(-1); const previous = group?.at(-1);
    const gap = previous ? item.x - previous.x - previous.width : Infinity;
    if (previous && supportedGeometry(previous) && supportedGeometry(item) && previous.page === item.page &&
        Math.abs(previous.y - item.y) <= 1.5 && !previous.hasEOL && gap >= -0.1 &&
        gap <= Math.min(previous.height, item.height) * 0.5) group!.push(item);
    else groups.push([item]);
  }
  for (const group of groups) {
    const refs = group.map(item => ({ sourceId: item.sourceId }));
    const joined = reconstructSourceValue(snapshot, refs, "issuerTaxId");
    if (joined.status === "PASS" && joined.texts.length > 0 && joined.texts.every(matches))
      return { code: null, sourceIds: group.map(item => item.sourceId) };
  }
  return { code: "OWN_COMPANY_TAX_ID_NOT_FOUND" as const, sourceIds: [] as string[] };
}
