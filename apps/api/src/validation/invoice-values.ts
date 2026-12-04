import { isScalarField, resolveScalarReferences, type ScalarResolution } from "./scalar-source-references.js";
import { checkAmountCompleteness, type CompleteAmount } from "./amount-completeness.js";
import { validateCandidateInput } from "./invoice-candidate.js";
import { invoiceFields, type InvoiceField } from "../invoices/fields.js";
import { extractEmbeddedSourceCandidates, normalizeCandidate, normalizeSource, sameCompanyIdentity,
  type DateResolution } from "./field-values.js";
import { documentDateEvidence } from "./document-date-format.js";
import { reconstructSourceValue } from "./source-value.js";
import type { PdfSourceSnapshot } from "../pdf/source.js";

export type FieldValueCheck = {
  source: "PASS" | "FAIL" | "NOT_CHECKED";
  candidateFormat: "PASS" | "FAIL" | "NOT_CHECKED";
  sourceValue: "PASS" | "FAIL" | "UNCERTAIN" | "NOT_CHECKED";
  value: "PASS" | "FAIL" | "UNCERTAIN" | "NOT_CHECKED";
  normalizedCandidate?: string;
  normalizedSource?: string;
  identityMatch?: boolean;
  sourceIds?: string[];
  completeAmount?: CompleteAmount;
  taxSourceAlternatives?: {value: string; sourceId: string; start: number; end: number}[];
  sourceRanges?: { sourceId: string; start: number; end: number }[];
  dateResolutions?: DateResolution[];
  referenceResolution?: ScalarResolution;
  issues: string[];
};

function repeatedCompleteOccurrence(snapshot: PdfSourceSnapshot, refs: { sourceId: string; start?: number; end?: number }[],
  field: Exclude<InvoiceField, "direction" | "partner">, dateEvidence: ReturnType<typeof documentDateEvidence>) {
  if (refs.length < 2 || new Set(refs.map(ref => ref.sourceId)).size !== refs.length) return false;
  const items = new Map(snapshot.items.map(item => [item.sourceId, item]));
  const rawTexts: string[] = [];
  for (const ref of refs) {
    const item = items.get(ref.sourceId);
    if (!item || (ref.start !== undefined && (ref.start !== 0 || ref.end !== item.text.length))) return false;
    rawTexts.push(item.text);
  }
  const normalized = rawTexts.map(text => normalizeSource(field, text, dateEvidence));
  return normalized.every(value => value.status === "PASS") &&
    new Set(normalized.map(value => value.status === "PASS" ? value.value : "")).size === 1;
}

function omittedAmountSignIssue(snapshot: PdfSourceSnapshot,
  refs: { sourceId: string; start?: number; end?: number }[]) {
  for (const ref of refs) {
    if (ref.start === undefined || ref.start === 0) continue;
    const item = snapshot.items.find(source => source.sourceId === ref.sourceId);
    if (!item) continue;
    let signIndex = ref.start - 1;
    while (signIndex >= 0 && /\s/u.test(item.text[signIndex])) signIndex--;
    const sign = item.text[signIndex];
    const preceding = item.text[ref.start - 1];
    if (preceding === "(" && item.text[ref.end ?? ref.start] === ")") {
      return "UNSUPPORTED_AMOUNT_SIGN_CONTEXT";
    }
    if (sign !== "-" && sign !== "−" && sign !== "–" && sign !== "—" && sign !== "+") continue;
    const beforeSign = item.text[signIndex - 1];
    // A dash attached to a word or number belongs to that neighboring text, not the amount.
    if (beforeSign && /[\p{L}\p{N}−–—-]/u.test(beforeSign)) continue;
    // Parenthesized and other dash forms are not supported amount notation.
    if ((beforeSign && /[([{]/u.test(beforeSign)) || (sign !== "-" && sign !== "−") ||
        signIndex !== ref.start - 1) return "UNSUPPORTED_AMOUNT_SIGN_CONTEXT";
    return "OMITTED_AMOUNT_SIGN";
  }
  return undefined;
}

export function validateInvoiceValues(snapshot: PdfSourceSnapshot, input: unknown) {
  const checked = validateCandidateInput(snapshot, input);
  const dateEvidence = checked.valid ? documentDateEvidence(snapshot) : [];
  const fields = {} as Record<InvoiceField, FieldValueCheck>;
  for (const field of invoiceFields) {
    const result: FieldValueCheck = { source: "NOT_CHECKED", candidateFormat: "NOT_CHECKED",
      sourceValue: "NOT_CHECKED", value: "NOT_CHECKED", issues: [] };
    fields[field] = result;
    if (!checked.valid) {
      const relevant = checked.issues.filter(issue => !issue.field || issue.field === field);
      // No value is evaluated from a structurally invalid candidate.
      result.source = relevant.length ? "FAIL" : "NOT_CHECKED";
      result.issues = relevant.map(issue => issue.code);
      continue;
    }
    const candidate = checked.candidate.fields[field];
    if (!candidate) {
      result.source = "FAIL";
      result.issues = ["FIELD_MISSING"];
      continue;
    }
    if (field === "direction" || field === "partner" || !("valueRefs" in candidate)) {
      result.issues = ["DERIVED_FIELD_PENDING"];
      continue;
    }
    result.source = "PASS";
    const canonical = normalizeCandidate(field, candidate.value);
    result.candidateFormat = canonical.status === "PASS" ? "PASS" : "FAIL";
    if (canonical.status === "PASS") result.normalizedCandidate = canonical.value;
    else result.issues.push(canonical.code);
    if (isScalarField(field)) {
      const resolution = resolveScalarReferences(snapshot, candidate.valueRefs, field, candidate.contextRefs);
      result.referenceResolution = resolution;
      result.sourceRanges = resolution.sourceRanges;
      result.sourceIds = [...new Set(resolution.sourceRanges.map(ref => ref.sourceId))];
      result.dateResolutions = resolution.dateResolutions;
      result.sourceValue = resolution.status;
      if (resolution.status === "PASS") {
        result.normalizedSource = resolution.value;
        result.value = canonical.status === "PASS" ? canonical.value === resolution.value ? "PASS" : "FAIL" : "NOT_CHECKED";
        if (result.value === "FAIL") result.issues.push("VALUE_MISMATCH");
      } else {
        result.value = canonical.status === "PASS" ? resolution.status : "NOT_CHECKED";
        result.issues.push(resolution.code!);
      }
      continue;
    }
    if (field === "issuerTaxId" && /^\d{2}-\d{7}$/.test(candidate.value)) {
      const evidence = candidate.valueRefs.map(ref => snapshot.items.find(i => i.sourceId === ref.sourceId)!);
      const labelled = evidence.every(item => snapshot.items.some(label => /\bEIN\b/i.test(label.text) && label.page === item.page &&
        (label.sourceId === item.sourceId || Math.abs(label.y-item.y)<=3 && label.x<=item.x && item.x-label.x-label.width<=80 ||
          label.y>=item.y && label.y-item.y<=2*item.height && Math.abs(label.x-item.x)<=5)));
      if (!labelled) {
        result.sourceValue="UNCERTAIN"; result.value="UNCERTAIN"; result.issues.push("EIN_LABEL_REQUIRED"); continue;
      }
    }
    if (field === "grossAmount") {
      const completeness = checkAmountCompleteness(snapshot, candidate.valueRefs);
      if (completeness) {
        result.completeAmount = completeness.group;
        result.sourceIds = completeness.group.refs.map(r => r.sourceId);
        result.sourceRanges = completeness.group.refs;
        if (completeness.status !== "PASS") {
          result.sourceValue = completeness.status;
          result.value = completeness.status;
          result.issues.push(completeness.code);
          continue;
        }
        const parsed = normalizeSource(field, completeness.group.texts[0]);
        if (parsed.status === "PASS") {
          result.normalizedSource = parsed.value;
          result.sourceValue = "PASS";
          result.value = canonical.status === "PASS" ? canonical.value === parsed.value ? "PASS" : "FAIL" : "NOT_CHECKED";
          if (result.value === "FAIL") result.issues.push("VALUE_MISMATCH");
          continue;
        }
      }
    }
    if (repeatedCompleteOccurrence(snapshot, candidate.valueRefs, field, dateEvidence)) {
      result.sourceIds = candidate.valueRefs.map(ref => ref.sourceId);
      result.sourceValue = "UNCERTAIN";
      result.value = canonical.status === "PASS" ? "UNCERTAIN" : "NOT_CHECKED";
      result.issues.push("MULTIPLE_SOURCE_OCCURRENCES");
      continue;
    }
    if (candidate.valueRefs.length === 1) {
      const ref = candidate.valueRefs[0];
      const item = snapshot.items.find(sourceItem => sourceItem.sourceId === ref.sourceId);
      const coversWholeItem = item && ((ref.start === undefined && ref.end === undefined) ||
        (ref.start === 0 && ref.end === item.text.length));
      if (item && coversWholeItem) {
        let extraction = extractEmbeddedSourceCandidates(field, item.text, dateEvidence);
        if (extraction && (field === "issuerTaxId" || field === "buyerTaxId") &&
            extraction.status === "UNCERTAIN" && extraction.code === "MULTIPLE_SOURCE_VALUES" && canonical.status === "PASS") {
          const values = extraction.candidates;
          if (values.every(v => v.status === "PASS" && v.value && sameCompanyIdentity(values[0].value!, v.value))) {
            const chosen = values.filter(v => v.value === canonical.value);
            result.taxSourceAlternatives = values.map(v => ({value:v.value!,sourceId:item.sourceId,start:v.start,end:v.end}));
            if (chosen.length === 1) extraction = {status:"PASS",value:chosen[0].value!,candidates:chosen};
          }
        }
        if (extraction) {
          result.sourceIds = [item.sourceId];
          result.sourceRanges = extraction.candidates.map(match => ({ sourceId: item.sourceId,
            start: match.start, end: match.end }));
          if (extraction.status !== "PASS") {
            result.sourceValue = extraction.status;
            result.value = canonical.status === "PASS" ? extraction.status : "NOT_CHECKED";
            result.issues.push(extraction.code);
            continue;
          }
          result.normalizedSource = extraction.value;
          result.sourceValue = "PASS";
          if (canonical.status === "PASS") {
            result.value = canonical.value === extraction.value ? "PASS" : "FAIL";
            if (result.value === "FAIL") result.issues.push("VALUE_MISMATCH");
            if (field === "issuerTaxId" || field === "buyerTaxId") {
              result.identityMatch = sameCompanyIdentity(canonical.value, extraction.value);
            }
          } else {
            result.value = "NOT_CHECKED";
          }
          result.issues = [...new Set(result.issues)];
          continue;
        }
      }
    }
    if (field === "grossAmount") {
      const signIssue = omittedAmountSignIssue(snapshot, candidate.valueRefs);
      if (signIssue) {
        result.sourceIds = candidate.valueRefs.map(ref => ref.sourceId);
        result.sourceValue = "UNCERTAIN";
        result.value = canonical.status === "PASS" ? "UNCERTAIN" : "NOT_CHECKED";
        result.issues.push(signIssue);
        continue;
      }
    }
    const reconstruction = reconstructSourceValue(snapshot, candidate.valueRefs, field);
    if (reconstruction.status !== "PASS") {
      result.sourceValue = reconstruction.status;
      result.value = canonical.status === "PASS" ? reconstruction.status : "NOT_CHECKED";
      result.issues.push(reconstruction.code);
      continue;
    }
    result.sourceIds = reconstruction.sourceIds;
    const parsed = reconstruction.texts.map(text => normalizeSource(field, text, dateEvidence));
    const resolutions = parsed.flatMap(value => value.dateResolution ? [value.dateResolution] : []);
    if (resolutions.length) result.dateResolutions = resolutions;
    const values = new Set(parsed.flatMap(value => value.status === "PASS" ? [value.value] : []));
    if (parsed.some(value => value.status === "UNCERTAIN") || values.size > 1) {
      result.sourceValue = "UNCERTAIN";
      result.value = canonical.status === "PASS" ? "UNCERTAIN" : "NOT_CHECKED";
      result.issues.push("VALUE_AMBIGUOUS");
    } else if (values.size === 0) {
      result.sourceValue = "FAIL";
      result.value = canonical.status === "PASS" ? "FAIL" : "NOT_CHECKED";
      result.issues.push(...parsed.flatMap(value => value.status === "FAIL" ? [value.code] : []));
    } else {
      result.normalizedSource = [...values][0];
      result.sourceValue = "PASS";
      if (canonical.status === "PASS") {
        result.value = canonical.value === result.normalizedSource ? "PASS" : "FAIL";
        if (result.value === "FAIL") result.issues.push("VALUE_MISMATCH");
        if (field === "issuerTaxId" || field === "buyerTaxId") {
          result.identityMatch = sameCompanyIdentity(canonical.value, result.normalizedSource);
        }
      } else {
        result.value = "NOT_CHECKED";
      }
    }
    result.issues = [...new Set(result.issues)];
  }
  return { inputValid: checked.valid, fields };
}
