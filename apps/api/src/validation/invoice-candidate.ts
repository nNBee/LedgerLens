import { invoiceFields, type InvoiceField } from "../invoices/fields.js";
import type { PdfSourceSnapshot } from "../pdf/source.js";

export type SourceRef = { sourceId: string } & (
  { start?: never; end?: never } | { start: number; end: number }
);
export type PrintedCandidate = { value: string; valueRefs: SourceRef[]; contextRefs: SourceRef[] };
export type DerivedCandidate = { value: string; derivedFrom: InvoiceField[] };
type DerivedField = "direction" | "partner";
export type InvoiceCandidate = {
  snapshotId: string;
  fields: Partial<Record<Exclude<InvoiceField, DerivedField>, PrintedCandidate>> &
    Partial<Record<DerivedField, DerivedCandidate>>;
};
export type InputIssue = {
  field?: InvoiceField;
  code: "INVALID_CANDIDATE" | "SNAPSHOT_MISMATCH" | "SOURCE_NOT_FOUND" |
    "INVALID_RANGE" | "INVALID_DEPENDENCIES";
};
export type CandidateInputResult =
  | { valid: true; candidate: InvoiceCandidate; issues: [] }
  | { valid: false; issues: InputIssue[] };

const dependencies = {
  direction: ["issuerTaxId", "buyerTaxId"],
  partner: ["issuerName", "buyerName", "issuerTaxId", "buyerTaxId", "direction"],
} as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]) {
  return Object.keys(value).every(key => allowed.includes(key));
}

function splitsSurrogate(text: string, offset: number) {
  const previous = text.charCodeAt(offset - 1);
  const next = text.charCodeAt(offset);
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

export function validateCandidateInput(snapshot: PdfSourceSnapshot, input: unknown): CandidateInputResult {
  const issues: InputIssue[] = [];
  if (!record(input) || !exactKeys(input, ["snapshotId", "fields"]) ||
      typeof input.snapshotId !== "string" || !record(input.fields) ||
      !exactKeys(input.fields, invoiceFields)) {
    return { valid: false, issues: [{ code: "INVALID_CANDIDATE" }] };
  }
  if (input.snapshotId !== snapshot.snapshotId) {
    return { valid: false, issues: [{ code: "SNAPSHOT_MISMATCH" }] };
  }
  const sources = new Map(snapshot.items.map(item => [item.sourceId, item]));
  function references(value: unknown, field: InvoiceField, required: boolean) {
    if (!Array.isArray(value) || (required && value.length === 0)) {
      issues.push({ field, code: "INVALID_CANDIDATE" });
      return;
    }
    for (const ref of value) {
      if (!record(ref) || !exactKeys(ref, ["sourceId", "start", "end"]) || typeof ref.sourceId !== "string") {
        issues.push({ field, code: "INVALID_CANDIDATE" });
        continue;
      }
      const source = sources.get(ref.sourceId);
      if (!source) {
        issues.push({ field, code: "SOURCE_NOT_FOUND" });
        continue;
      }
      const hasStart = Object.hasOwn(ref, "start");
      const hasEnd = Object.hasOwn(ref, "end");
      if (!hasStart && !hasEnd) continue;
      if (!hasStart || !hasEnd || typeof ref.start !== "number" || typeof ref.end !== "number" ||
          !Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end) ||
          ref.start < 0 || ref.end <= ref.start || ref.end > source.text.length ||
          splitsSurrogate(source.text, ref.start) || splitsSurrogate(source.text, ref.end)) {
        issues.push({ field, code: "INVALID_RANGE" });
      }
    }
  }
  for (const field of invoiceFields) {
    if (!Object.hasOwn(input.fields, field)) continue;
    const candidate = input.fields[field];
    if (!record(candidate) || typeof candidate.value !== "string" || !candidate.value.trim()) {
      issues.push({ field, code: "INVALID_CANDIDATE" });
      continue;
    }
    if (field === "direction" || field === "partner") {
      const required = dependencies[field];
      const derivedFrom = candidate.derivedFrom;
      if (!exactKeys(candidate, ["value", "derivedFrom"]) ||
          !Array.isArray(derivedFrom) || derivedFrom.length !== required.length ||
          new Set(derivedFrom).size !== required.length ||
          !required.every(key => derivedFrom.includes(key))) {
        issues.push({ field, code: "INVALID_DEPENDENCIES" });
      }
    } else {
      if (!exactKeys(candidate, ["value", "valueRefs", "contextRefs"])) {
        issues.push({ field, code: "INVALID_CANDIDATE" });
      }
      references(candidate.valueRefs, field, true);
      references(candidate.contextRefs, field, false);
    }
  }
  if (issues.length) return { valid: false, issues };
  return { valid: true, candidate: input as InvoiceCandidate, issues: [] };
}
