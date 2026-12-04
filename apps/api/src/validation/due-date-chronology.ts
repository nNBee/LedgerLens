import { documentDateEvidence } from "./document-date-format.js";
import { numericYearLast, normalizeSource, type NormalizedValue } from "./field-values.js";
import type { PdfSourceSnapshot, PdfSourceItem } from "../pdf/source.js";

const issueLabels = ["Invoice date", "Issue date", "Számla kelte", "Kiállítás dátuma", "Data fattura"];
const dueLabels = ["Due date", "Payment due", "Fizetési határidő", "Data scadenza"];
const key = (text: string) => text.normalize("NFC").toLowerCase().trim().replace(/[:.]+$/u, "").trim();

/** Conservative source-only label link: inline or nearest same-row/right or directly below. */
function roleDates(snapshot: PdfSourceSnapshot, labels: string[]) {
  const results: { text: string; sourceIds: string[] }[] = [];
  for (const label of snapshot.items) {
    const exact = labels.some(value => key(label.text) === key(value));
    const inline = labels.find(value => key(label.text).startsWith(key(value) + ":"));
    if (!exact && !inline) continue;
    if (inline) {
      results.push({ text: label.text.slice(label.text.indexOf(":") + 1).trim(), sourceIds: [label.sourceId] });
      continue;
    }
    const neighbors = snapshot.items.filter(item => item.page === label.page && item.sourceId !== label.sourceId && item.text.trim() &&
      (Math.abs(item.y-label.y) <= 2 && item.x >= label.x+label.width-2 && item.x-label.x-label.width <= 100 ||
       label.y-item.y > 2 && label.y-item.y <= 1.5*label.height && Math.abs(item.x-label.x) <= 5));
    const score = (item: PdfSourceItem) => Math.abs(item.y-label.y)*10 + Math.abs(item.x-label.x-label.width);
    neighbors.sort((a,b) => score(a)-score(b));
    if (!neighbors.length || neighbors[1] && score(neighbors[1]) === score(neighbors[0])) continue;
    results.push({ text: neighbors[0].text.trim(), sourceIds: [label.sourceId, neighbors[0].sourceId] });
  }
  return results;
}

export function resolveDueDateChronology(snapshot: PdfSourceSnapshot, text: string, dueSourceIds: readonly string[]): NormalizedValue {
  const evidence = documentDateEvidence(snapshot);
  const base = normalizeSource("dueDate", text, evidence);
  if (base.status !== "UNCERTAIN" || base.dateResolution?.rule !== "NO_DOCUMENT_FORMAT") return base;
  const possibilities = numericYearLast(text);
  if (!possibilities?.dmy || !possibilities.mdy) return base;
  const dueRoles = roleDates(snapshot, dueLabels).filter(role => role.sourceIds.some(id => dueSourceIds.includes(id)) && role.text === text.trim());
  if (dueRoles.length !== 1) return base;
  const issueRoles = roleDates(snapshot, issueLabels);
  const parsed = issueRoles.map(role => ({ role, parsed: normalizeSource("issueDate", role.text, evidence) }));
  if (!parsed.length || parsed.some(item => item.parsed.status !== "PASS")) return base;
  const issueValues = new Set(parsed.flatMap(item => item.parsed.status === "PASS" ? [item.parsed.value] : []));
  if (issueValues.size !== 1) return base;
  const issueDate = [...issueValues][0];
  const alternatives = [possibilities.dmy, possibilities.mdy];
  const valid = alternatives.filter(date => date >= issueDate);
  if (valid.length !== 1) return base;
  return { status: "PASS", value: valid[0], dateResolution: {
    format: possibilities.format, rule: "DUE_NOT_BEFORE_ISSUE_V1",
    sourceIds: [...new Set([...dueRoles[0].sourceIds, ...parsed.flatMap(item => item.role.sourceIds)])].sort(),
    issueDate, rejectedInterpretation: alternatives.find(date => date !== valid[0])!, businessInference: true,
  } };
}
