import { numericYearLast, type DateFormatEvidence } from "./field-values.js";
import type { PdfSourceSnapshot } from "../pdf/source.js";

export function documentDateEvidence(snapshot: PdfSourceSnapshot): DateFormatEvidence[] {
  const evidence: DateFormatEvidence[] = [];
  for (const item of snapshot.items) {
    // Boundaries exclude substrings of identifiers, numeric ranges and year-first dates.
    const tokens = item.text.matchAll(
      /(?<![\p{L}\p{N}./-])\d{1,2}\s*([./-])\s*\d{1,2}\s*\1\s*\d{4}\.?(?![\p{L}\p{N}./-])/gu,
    );
    for (const token of tokens) {
      const parsed = numericYearLast(token[0]);
      if (!parsed || Boolean(parsed.dmy) === Boolean(parsed.mdy)) continue;
      evidence.push({ format: parsed.format, order: parsed.dmy ? "DMY" : "MDY", sourceId: item.sourceId });
    }
  }
  return evidence;
}
