import { invoiceNumberPrefix } from "./invoice-number-labels.js";
import type { SourceRef } from "./invoice-candidate.js";
import type { PdfSourceItem, PdfSourceSnapshot } from "../pdf/source.js";
import { anchors, nearestLinks, parseAnchor } from "./field-labels.js";
import { extractEmbeddedSourceCandidates, normalizeSource, type NormalizedValue } from "./field-values.js";
import { documentDateEvidence } from "./document-date-format.js";
import { resolveDueDateChronology } from "./due-date-chronology.js";
import { reconstructSourceValue } from "./source-value.js";
import { referenceOrigin, type ReferenceOrigin } from "./source-reference-origin.js";

export type ScalarField = "invoiceNumber" | "issueDate" | "performanceDate" | "dueDate" | "currency";
export type ValueRange = { sourceId: string; start: number; end: number };
export type ReferenceInterpretation = {
  referenceKind: "valueRefs" | "contextRefs"; referenceIndex: number; sourceId: string; start: number; end: number; quote: string;
  origin?: ReferenceOrigin; sourceValue?: NormalizedValue; issue?: string;
  interpretation: "VALUE" | "LABEL_CONTEXT" | "FRAGMENT" | "REINFORCEMENT" | "UNRESOLVED" | "CONTEXT_HINT";
  valueRanges: ValueRange[]; contextRanges: ValueRange[]; supportSourceIds: string[];
  ruleId: string;
};
type BoundaryLink = {
  leftReferenceIndex: number; rightReferenceIndex: number;
  relation: "FRAGMENTS" | "INDEPENDENT" | "UNCERTAIN";
  ruleId: string; gap?: number; baselineDelta?: number; sourceIds: string[];
};
export type ScalarResolution = {
  status: "PASS" | "FAIL" | "UNCERTAIN"; value?: string; code?: string;
  sourceRanges: ValueRange[]; references: ReferenceInterpretation[];
  occurrenceBoundary?: { outcome: "FRAGMENTS" | "INDEPENDENT" | "UNCERTAIN"; ruleId: string; links: BoundaryLink[] };
  dateResolutions: NonNullable<Extract<NormalizedValue, { status: "PASS" }>["dateResolution"]>[];
};
export function isScalarField(field: string): field is ScalarField {
  return ["invoiceNumber", "issueDate", "performanceDate", "dueDate", "currency"].includes(field);
}

/** Input refs have already passed snapshot/range validation. No candidate value is accepted here. */
export function resolveScalarReferences(snapshot: PdfSourceSnapshot, refs: SourceRef[], field: ScalarField, contextRefs: SourceRef[] = []): ScalarResolution {
  const evidence = documentDateEvidence(snapshot);
  const parse = (text: string, ids: string[]): NormalizedValue => field === "dueDate"
    ? resolveDueDateChronology(snapshot, text, ids) : normalizeSource(field, text, evidence);
  const sources = new Map(snapshot.items.map(item => [item.sourceId, item]));
  const trace = refs.map((ref, index): ReferenceInterpretation => {
    const item = sources.get(ref.sourceId)!;
    const start = ref.start ?? 0, end = ref.end ?? item.text.length;
    return { referenceKind: "valueRefs", referenceIndex: index, sourceId: ref.sourceId, start, end, quote: item.text.slice(start, end),
      origin: referenceOrigin(ref), interpretation: "UNRESOLVED", valueRanges: [], contextRanges: [], supportSourceIds: [],
      ruleId: "SCALAR_REFERENCE_V1" };
  });
  const contextTrace = contextRefs.map((ref, index): ReferenceInterpretation => {
    const item = sources.get(ref.sourceId)!;
    const start = ref.start ?? 0, end = ref.end ?? item.text.length;
    return { referenceKind: "contextRefs", referenceIndex: index, sourceId: ref.sourceId, start, end,
      quote: item.text.slice(start, end), origin: referenceOrigin(ref), interpretation: "CONTEXT_HINT",
      valueRanges: [], contextRanges: [{ sourceId: ref.sourceId, start, end }], supportSourceIds: [],
      ruleId: "ROLE_VALIDATOR_CONTEXT_HINT_V1" };
  });
  const result: ScalarResolution = { status: "UNCERTAIN", sourceRanges: [], references: [...trace, ...contextTrace], dateResolutions: [] };
  const failure = (code: string, status: "FAIL" | "UNCERTAIN" = "UNCERTAIN") => {
    result.status = status; result.code = code; return result;
  };
  for (let i = 0; i < trace.length; i++) for (let j = i + 1; j < trace.length; j++) {
    const a = trace[i], b = trace[j];
    if (a.sourceId !== b.sourceId) continue;
    const [left, right] = a.start <= b.start ? [a, b] : [b, a];
    if (right.start < left.end) { left.issue = right.issue = "OVERLAPPING_RANGES"; return failure("OVERLAPPING_RANGES", "FAIL"); }
    if (sources.get(a.sourceId)!.text.slice(left.end, right.start).trim()) { left.issue = right.issue = "SKIPPED_SOURCE_TEXT"; return failure("SKIPPED_SOURCE_TEXT", "FAIL"); }
  }
  type Occurrence = { index: number; parsed: NormalizedValue; range: ValueRange; bounded: boolean };
  const occurrences: Occurrence[] = [], labels: { index: number; anchor: NonNullable<ReturnType<typeof parseAnchor>> }[] = [];
  for (const entry of trace) {
    const item = sources.get(entry.sourceId)!;
    const range = { sourceId: entry.sourceId, start: entry.start, end: entry.end };
    if (field === "invoiceNumber") {
      const embedded = extractEmbeddedSourceCandidates(field, entry.quote);
      const prefix = invoiceNumberPrefix.exec(entry.quote);
      const labelOnly = prefix && !entry.quote.slice(prefix[0].length).trim();
      if (embedded && !labelOnly) {
        if (embedded.status !== "PASS") { entry.issue = embedded.code; return failure(embedded.code, embedded.status); }
        const part = embedded.candidates[0];
        const valueRange = { sourceId: entry.sourceId, start: entry.start + part.start, end: entry.start + part.end };
        entry.valueRanges = [valueRange];
        entry.contextRanges = [{ sourceId: entry.sourceId, start: entry.start, end: valueRange.start }];
        entry.interpretation = "VALUE"; entry.ruleId = "BOUNDED_INLINE_LABEL_VALUE_V1";
        occurrences.push({ index: entry.referenceIndex, parsed: parse(embedded.value, [entry.sourceId]), range: valueRange, bounded: true });
        continue;
      }
    }
    const colon = entry.quote.indexOf(":");
    // Parse only the label portion: slashes in a date/identifier are not bilingual-label separators.
    const anchorText = colon >= 0 ? entry.quote.slice(0, colon + 1) : entry.quote;
    const labelItem = { ...item, text: anchorText };
    const numberPrefix = invoiceNumberPrefix.exec(anchorText);
    // Extending value-source grammar does not broaden the historical global role allowlist.
    const anchor = parseAnchor(labelItem) ?? (numberPrefix ? {
      item: labelItem, label: numberPrefix[0], labels: [numberPrefix[0]], fields: ["invoiceNumber" as const],
      kind: "field" as const, prefixEnd: numberPrefix[0].length,
    } : undefined);
    if (anchor) {
      if (anchor.kind === "ambiguous" || !anchor.fields.includes(field)) { entry.issue = "FOREIGN_VALUE_REFERENCE_LABEL"; return failure("FOREIGN_VALUE_REFERENCE_LABEL"); }
      const rest = entry.quote.slice(anchor.prefixEnd);
      if (/^[\s:]*$/u.test(rest)) {
        entry.contextRanges = [range];
        labels.push({ index: entry.referenceIndex, anchor: { ...anchor, item } });
        continue;
      }
      const leading = /^[\s:]*/u.exec(rest)![0].length;
      const start = entry.start + anchor.prefixEnd + leading;
      const end = entry.end - (rest.length - rest.trimEnd().length);
      const valueRange = { sourceId: entry.sourceId, start, end };
      const parsed = parse(item.text.slice(start, end), [entry.sourceId]);
      entry.valueRanges = [valueRange]; entry.contextRanges = [{ sourceId: entry.sourceId, start: entry.start, end: start }];
      entry.interpretation = "VALUE"; entry.ruleId = "BOUNDED_INLINE_LABEL_VALUE_V1";
      occurrences.push({ index: entry.referenceIndex, parsed, range: valueRange, bounded: true });
      continue;
    }
    let parsed = parse(entry.quote, [entry.sourceId]);
    let valueRange = range;
    if (field === "currency" && parsed.status !== "PASS") {
      // Only a complete amount followed by a currency, not arbitrary text surrounding three letters.
      const match = /^(.+?)([A-Z]{3})\s*$/u.exec(entry.quote);
      if (match && normalizeSource("grossAmount", match[1].trim()).status === "PASS") {
        const start = entry.start + match[1].length;
        valueRange = { sourceId: entry.sourceId, start, end: start + match[2].length };
        parsed = parse(match[2], [entry.sourceId]);
        entry.contextRanges = [{ sourceId: entry.sourceId, start: entry.start, end: start }];
        entry.ruleId = "AMOUNT_CURRENCY_BOUNDARY_V1";
      }
    }
    occurrences.push({ index: entry.referenceIndex, parsed, range: valueRange, bounded: false });
    entry.valueRanges = [valueRange];
  }
  for (const occurrence of occurrences) {
    const entry = trace[occurrence.index];
    entry.sourceValue = occurrence.parsed;
    if (occurrence.parsed.status === "PASS" && entry.interpretation === "UNRESOLVED") {
      entry.interpretation = "VALUE";
    }
  }
  result.dateResolutions = occurrences.flatMap(o => o.parsed.dateResolution ? [o.parsed.dateResolution] : []);
  if (!occurrences.length) return failure("LABEL_WITHOUT_SOURCE_VALUE");
  const valueRefs = occurrences.map(o => o.range);
  const allAnchors = anchors(snapshot);
  for (const label of labels) if (!allAnchors.some(anchor => anchor.item.sourceId === label.anchor.item.sourceId)) {
    allAnchors.push(label.anchor);
  }
  for (const label of labels) {
    const entry = trace[label.index];
    const related = valueRefs.filter(ref => {
      const target = sources.get(ref.sourceId)!;
      const a = label.anchor.item;
      const horizontal = [a, target].every(s => s.direction === "ltr" && s.transform[1] === 0 && s.transform[2] === 0 &&
        s.transform[0] > 0 && s.transform[3] > 0 && s.width > 0 && s.height > 0);
      if (!horizontal) return false;
      const links = nearestLinks(target, field, allAnchors, ref);
      if (links.length !== 1 || links[0].anchor.item.sourceId !== a.sourceId || !links[0].anchor.fields.includes(field)) return false;
      // No unrelated text may be skipped between a label and the value in a row.
      return !snapshot.items.some(s => s.sourceId !== a.sourceId && s.sourceId !== target.sourceId && s.text.trim() &&
        s.page === target.page && Math.abs(s.y - target.y) <= 3 && s.x >= a.x + a.width - 1 && s.x + s.width <= target.x + 1);
    });
    if (!related.length) { entry.issue = "LABEL_VALUE_REFERENCE_UNLINKED"; return failure("LABEL_VALUE_REFERENCE_UNLINKED"); }
    entry.interpretation = "LABEL_CONTEXT"; entry.ruleId = "NEAREST_FIELD_LABEL_CONTEXT_V1";
    entry.supportSourceIds = [...new Set(related.map(ref => ref.sourceId))];
  }
  const parsedValues = occurrences.map(o => o.parsed);
  const complete = parsedValues.every(p => p.status === "PASS");
  const values = new Set(parsedValues.flatMap(p => p.status === "PASS" ? [p.value] : []));
  const accept = (value: string, joined: boolean) => {
    result.status = "PASS"; result.value = value;
    result.sourceRanges = occurrences.map(o => o.range);
    if (joined) {
      // Role linkage needs the whole effective span of one split occurrence. Individual
      // original ranges remain intact in the per-reference trace.
      const merged = new Map<string, ValueRange>();
      for (const range of result.sourceRanges) {
        const prior = merged.get(range.sourceId);
        merged.set(range.sourceId, prior ? { sourceId: range.sourceId,
          start: Math.min(prior.start, range.start), end: Math.max(prior.end, range.end) } : { ...range });
      }
      result.sourceRanges = [...merged.values()];
    }
    result.dateResolutions = occurrences.flatMap(o => o.parsed.dateResolution ? [o.parsed.dateResolution] : []);
    for (const o of occurrences) {
      const entry = trace[o.index];
      entry.interpretation = joined ? "FRAGMENT" : occurrences.length > 1 ? "REINFORCEMENT" : "VALUE";
      entry.supportSourceIds = [...new Set(valueRefs.map(ref => ref.sourceId))];
      if (joined) entry.ruleId = "SUPPORTED_GEOMETRIC_FRAGMENTS_V1";
      else if (occurrences.length > 1) entry.ruleId = "INDEPENDENT_COMPLETE_OCCURRENCES_V2";
    }
    return result;
  };
  if (complete && values.size === 1 && occurrences.length > 1) {
    // Equality is checked only AFTER source boundaries have established whether these
    // are occurrences at all. In particular, adjacent "00" items are not two IDs.
    const ordered = [...occurrences].sort((a, b) => {
      const left = sources.get(a.range.sourceId)!, right = sources.get(b.range.sourceId)!;
      return left.page - right.page || (left.sourceId === right.sourceId ? a.range.start - b.range.start :
        Math.abs(left.y - right.y) > 3 ? right.y - left.y : left.x - right.x);
    });
    const links: BoundaryLink[] = [];
    const labelOwners = (o: Occurrence) => nearestLinks(sources.get(o.range.sourceId)!, field, allAnchors, o.range)
      .filter(link => link.anchor.kind !== "ambiguous" && link.anchor.fields.includes(field))
      .map(link => link.anchor.item.sourceId);
    const wholeValueBoundary = (o: Occurrence) => {
      const item = sources.get(o.range.sourceId)!;
      const token = /[\p{L}\p{N}\p{M}._/:-]/u;
      const endBoundary = o.range.end === item.text.length || !token.test(item.text[o.range.end]);
      return endBoundary && (o.bounded || trace[o.index].ruleId === "AMOUNT_CURRENCY_BOUNDARY_V1" ||
        o.range.start === 0 || !token.test(item.text[o.range.start - 1]) || labelOwners(o).length === 1);
    };
    for (let i = 1; i < ordered.length; i++) {
      const a = ordered[i - 1], b = ordered[i];
      const left = sources.get(a.range.sourceId)!, right = sources.get(b.range.sourceId)!;
      const link: BoundaryLink = { leftReferenceIndex: a.index, rightReferenceIndex: b.index,
        relation: "UNCERTAIN", ruleId: "SCALAR_BOUNDARY_NOT_PROVEN_V2", sourceIds: [left.sourceId, right.sourceId] };
      links.push(link);
      if (left.sourceId === right.sourceId) {
        if (a.range.end === b.range.start) {
          link.relation = "FRAGMENTS"; link.ruleId = "CONTIGUOUS_ORIGINAL_RANGES_V2";
        } else if (field !== "invoiceNumber" && wholeValueBoundary(a) && wholeValueBoundary(b)) {
          link.relation = "INDEPENDENT"; link.ruleId = "COMPLETE_TOKENS_WITH_TEXT_BOUNDARY_V2";
        }
        continue;
      }
      const supported = [left, right].every(item => item.direction === "ltr" && item.width > 0 && item.height > 0 &&
        item.transform[0] > 0 && item.transform[3] > 0 && item.transform[1] === 0 && item.transform[2] === 0);
      if (!supported) { link.ruleId = "UNSUPPORTED_BOUNDARY_GEOMETRY_V2"; continue; }
      const bounded = wholeValueBoundary(a) && wholeValueBoundary(b);
      if (left.page !== right.page || Math.abs(left.y - right.y) >= Math.max(left.height, right.height)) {
        if (bounded) { link.relation = "INDEPENDENT"; link.ruleId = "SEPARATE_COMPLETE_PAGE_OR_ROW_V2"; }
        continue;
      }
      const gap = right.x - (left.x + left.width), dy = Math.abs(left.y - right.y);
      link.gap = gap; link.baselineDelta = dy;
      if (dy > 3 || gap < -1) { link.ruleId = "OVERLAPPING_OR_UNCLEAR_BOUNDARY_V2"; continue; }
      const ownA = labelOwners(a), ownB = labelOwners(b);
      if (bounded && (a.bounded && b.bounded || ownA.length === 1 && ownB.length === 1 && ownA[0] !== ownB[0])) {
        link.relation = "INDEPENDENT"; link.ruleId = "SEPARATE_FIELD_LABEL_CONTEXTS_V2"; continue;
      }
      const selected = new Set(valueRefs.map(ref => ref.sourceId));
      const intervening = snapshot.items.some(item => !selected.has(item.sourceId) && item.text.trim() &&
        item.page === left.page && Math.abs(item.y - left.y) <= 3 &&
        item.x >= left.x + left.width - 1 && item.x + item.width <= right.x + 1);
      if (intervening) { link.ruleId = "INTERVENING_BOUNDARY_SOURCE_V2"; continue; }
      if (bounded && gap > Math.max(left.height, right.height)) {
        link.relation = "INDEPENDENT"; link.ruleId = "SPATIALLY_SEPARATED_COMPLETE_VALUES_V2"; continue;
      }
      const edgeWhitespace = /\s$/u.test(left.text) || /^\s/u.test(right.text);
      if (gap <= Math.min(left.height, right.height) * 0.15 && !edgeWhitespace && !left.hasEOL &&
          a.range.end === left.text.length && b.range.start === 0) {
        const proof = reconstructSourceValue(snapshot, [a.range, b.range], field);
        if (proof.status === "PASS") { link.relation = "FRAGMENTS"; link.ruleId = "ADJOINING_ORIGINAL_ITEMS_V2"; }
      } else if (bounded && edgeWhitespace && field !== "invoiceNumber") {
        link.relation = "INDEPENDENT"; link.ruleId = "COMPLETE_TOKENS_WITH_TEXT_BOUNDARY_V2";
      }
    }
    const kinds = new Set(links.map(link => link.relation));
    const outcome = kinds.size === 1 && !kinds.has("UNCERTAIN") ? links[0].relation : "UNCERTAIN";
    result.occurrenceBoundary = { outcome, ruleId: "SOURCE_OCCURRENCE_BOUNDARIES_V2", links };
    if (outcome === "INDEPENDENT") return accept([...values][0], false);
    if (outcome === "UNCERTAIN") {
      for (const o of occurrences) trace[o.index].issue = "SCALAR_OCCURRENCE_BOUNDARY_AMBIGUOUS";
      return failure("SCALAR_OCCURRENCE_BOUNDARY_AMBIGUOUS");
    }
    // Proven fragments continue through the existing geometric/syntax reconstruction.
  } else if (complete && values.size === 1) return accept([...values][0], false);
  // A bounded label/value pair or a date/currency that already parses fully is a complete
  // occurrence, never a fragment to concatenate with a different complete value.
  const mustBeComplete = occurrences.some(o => o.bounded) || field !== "invoiceNumber";
  if (complete && values.size > 1 && mustBeComplete) {
    for (const o of occurrences) trace[o.index].issue = "CONFLICTING_COMPLETE_SOURCE_VALUES";
    return failure("CONFLICTING_COMPLETE_SOURCE_VALUES");
  }
  if (occurrences.length === 1) {
    const parsed = parsedValues[0];
    return failure(parsed.status === "PASS" ? "VALUE_AMBIGUOUS" : parsed.code, parsed.status === "FAIL" ? "FAIL" : "UNCERTAIN");
  }
  if (complete && values.size > 1 && field === "invoiceNumber" &&
      new Set(valueRefs.map(ref => ref.sourceId)).size === valueRefs.length &&
      !trace.some(ref => /[-/:.]$/u.test(ref.quote) || /^[-/:.]/u.test(ref.quote))) {
    for (const o of occurrences) trace[o.index].issue = "CONFLICTING_COMPLETE_SOURCE_VALUES";
    return failure("CONFLICTING_COMPLETE_SOURCE_VALUES");
  }
  if (result.occurrenceBoundary?.outcome === "FRAGMENTS") {
    const spans = new Map<string, ValueRange>();
    for (const range of valueRefs) {
      const prior = spans.get(range.sourceId);
      spans.set(range.sourceId, prior ? { sourceId: range.sourceId,
        start: Math.min(prior.start, range.start), end: Math.max(prior.end, range.end) } : range);
    }
    const token = /[\p{L}\p{N}\p{M}._/:-]/u;
    for (const span of spans.values()) {
      const item = sources.get(span.sourceId)!;
      const owners = nearestLinks(item, field, allAnchors, span);
      const labeledStart = owners.length === 1 && owners[0].anchor.fields.includes(field);
      if (span.end < item.text.length && token.test(item.text[span.end]) ||
          span.start > 0 && token.test(item.text[span.start - 1]) && !labeledStart) {
        for (const o of occurrences) trace[o.index].issue = "SCALAR_REFERENCE_INCOMPLETE";
        return failure("SCALAR_REFERENCE_INCOMPLETE");
      }
    }
  }
  const joined = reconstructSourceValue(snapshot, valueRefs, field);
  if (joined.status !== "PASS") {
    for (const o of occurrences) trace[o.index].issue = joined.code;
    return failure(joined.code);
  }
  const variants = joined.texts.map(text => {
    // Fragment joins need a supported identifier-token grammar. A standalone identifier
    // retains the existing more permissive punctuation/whitespace behavior.
    if (field === "invoiceNumber" && !/^[\p{L}\p{N}][\p{L}\p{N}\p{M}._/:-]*$/u.test(text)) return undefined;
    return parse(text, joined.sourceIds);
  }).filter((p): p is NormalizedValue => p !== undefined);
  const joinedValues = new Set(variants.flatMap(p => p.status === "PASS" ? [p.value] : []));
  if (joinedValues.size !== 1 || variants.some(p => p.status === "UNCERTAIN")) return failure("VALUE_AMBIGUOUS");
  const parsed = variants.find(p => p.status === "PASS")!;
  for (const o of occurrences) o.parsed = parsed;
  return accept([...joinedValues][0], true);
}
