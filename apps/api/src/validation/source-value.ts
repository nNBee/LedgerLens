import type { SourceRef } from "./invoice-candidate.js";
import type { PdfSourceItem, PdfSourceSnapshot } from "../pdf/source.js";
import type { PrintedField } from "./field-values.js";

type Fragment = { source: PdfSourceItem; text: string; start: number; end: number };
export type ReconstructedValue =
  | { status: "PASS"; texts: string[]; sourceIds: string[] }
  | { status: "FAIL" | "UNCERTAIN"; code: string };

// Called only after runtime input/reference validation.
export function reconstructSourceValue(snapshot: PdfSourceSnapshot, refs: SourceRef[], field: PrintedField): ReconstructedValue {
  const sources = new Map(snapshot.items.map(item => [item.sourceId, item]));
  const bySource = new Map<string, Fragment[]>();
  for (const ref of refs) {
    const source = sources.get(ref.sourceId)!;
    const start = ref.start ?? 0;
    const end = ref.end ?? source.text.length;
    const group = bySource.get(source.sourceId) ?? [];
    group.push({ source, text: source.text.slice(start, end), start, end });
    bySource.set(source.sourceId, group);
  }
  const fragments: Fragment[] = [];
  for (const group of bySource.values()) {
    group.sort((a, b) => a.start - b.start);
    let text = group[0].text;
    for (let i = 1; i < group.length; i++) {
      const previous = group[i - 1];
      const current = group[i];
      if (current.start < previous.end) return { status: "FAIL", code: "OVERLAPPING_RANGES" };
      const gap = current.source.text.slice(previous.end, current.start);
      if (gap.trim()) return { status: "FAIL", code: "SKIPPED_SOURCE_TEXT" };
      text += gap + current.text;
    }
    fragments.push({ ...group[0], text, end: group.at(-1)!.end });
  }
  if (fragments.length === 1) {
    return { status: "PASS", texts: [fragments[0].text], sourceIds: [fragments[0].source.sourceId] };
  }
  const ambiguous = (code: string): ReconstructedValue => ({ status: "UNCERTAIN", code });
  if (new Set(fragments.map(f => f.source.page)).size !== 1) return ambiguous("CROSS_PAGE_FRAGMENTS");
  if (fragments.some(({ source: s }) => s.direction !== "ltr" ||
      s.transform[1] !== 0 || s.transform[2] !== 0 || s.transform[0] <= 0 || s.transform[3] <= 0 ||
      s.height <= 0 || s.width <= 0)) return ambiguous("UNSUPPORTED_FRAGMENT_GEOMETRY");

  const lines: Fragment[][] = [];
  for (const fragment of fragments.sort((a, b) => b.source.y - a.source.y)) {
    const line = lines.at(-1);
    if (line && Math.abs(line[0].source.y - fragment.source.y) <= 3) line.push(fragment);
    else lines.push([fragment]);
  }
  for (const line of lines) line.sort((a, b) => a.source.x - b.source.x);
  if (lines.length > 1 && field !== "issuerName" && field !== "buyerName") {
    return ambiguous("UNSUPPORTED_MULTILINE_VALUE");
  }
  const chosen = new Set(fragments.map(f => f.source.sourceId));
  let variants = [""];
  let previous: Fragment | undefined;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    if (lineIndex > 0) {
      const priorLine = lines[lineIndex - 1];
      const height = Math.max(...[...line, ...priorLine].map(f => f.source.height));
      if (Math.abs(line[0].source.x - priorLine[0].source.x) > 5 ||
          priorLine[0].source.y - line[0].source.y > height * 2) {
        return ambiguous("DISCONTINUOUS_NAME_BLOCK");
      }
      const left = line[0].source.x;
      const right = Math.max(...[...line, ...priorLine].map(f => f.source.x + f.source.width));
      if (snapshot.items.some(item => !chosen.has(item.sourceId) && item.text.trim() &&
          item.page === line[0].source.page && item.y < priorLine[0].source.y - 3 &&
          item.y > line[0].source.y + 3 && item.x < right && item.x + item.width > left)) {
        return ambiguous("INTERVENING_SOURCE");
      }
      variants = variants.map(value => value + " ");
      previous = undefined;
    }
    for (const fragment of line) {
      let joins = [""];
      if (previous) {
        const left = previous.source;
        const right = fragment.source;
        const gap = right.x - (left.x + left.width);
        if (gap < -1 || gap > Math.max(left.height, right.height)) return ambiguous("COLUMN_OR_OVERLAP");
        // Partial-item geometry does not locate its substring accurately enough for joins.
        if (previous.end !== left.text.length || fragment.start !== 0) return ambiguous("PARTIAL_ITEM_BOUNDARY");
        if (left.hasEOL) return ambiguous("CONFLICTING_LINE_BOUNDARY");
        if (snapshot.items.some(item => !chosen.has(item.sourceId) && item.text.trim() &&
            item.page === left.page && Math.abs(item.y - left.y) <= 3 &&
            item.x >= left.x + left.width - 1 && item.x + item.width <= right.x + 1)) {
          return ambiguous("INTERVENING_SOURCE");
        }
        joins = /\s$/u.test(previous.text) || /^\s/u.test(fragment.text) || gap > Math.min(left.height, right.height) * 0.15
          ? [" "] : ["", " "];
      }
      variants = [...new Set(variants.flatMap(value => joins.map(join => value + join + fragment.text)))];
      if (variants.length > 64) return ambiguous("TOO_MANY_FRAGMENT_INTERPRETATIONS");
      previous = fragment;
    }
  }
  return { status: "PASS", texts: variants, sourceIds: lines.flat().map(f => f.source.sourceId) };
}
