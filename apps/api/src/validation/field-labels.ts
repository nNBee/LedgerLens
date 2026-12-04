import { invoiceNumberRoleLabels } from "./invoice-number-labels.js";
import { invoiceFields, type InvoiceField } from "../invoices/fields.js";
import type { SourceRef } from "./invoice-candidate.js";
import type { PdfSourceItem, PdfSourceSnapshot } from "../pdf/source.js";

export const fieldLabels: Partial<Record<InvoiceField, readonly string[]>> = {
  invoiceNumber: invoiceNumberRoleLabels,
  issueDate: ["Invoice date", "Issue date", "Számla kelte", "Kiállítás dátuma"],
  performanceDate: ["Date of supply", "Performance date", "Teljesítés dátuma"],
  dueDate: ["Due date", "Payment due", "Fizetési határidő"],
  grossAmount: ["Total due", "Gross total", "Bruttó végösszeg", "Fizetendő összeg"],
  currency: ["Currency", "Devizanem"],
};
export const partyLabels = {
  issuer: ["Seller", "Supplier", "Issuer", "Szállító", "Eladó", "Kiállító"],
  buyer: ["Bill to", "Buyer", "Customer", "Vevő", "Számlázási cím"],
} as const;
export const taxLabels = ["VAT No.", "Adószám"] as const;
const allLabels = [...new Set([
  ...Object.values(fieldLabels).flat(), ...partyLabels.issuer, ...partyLabels.buyer, ...taxLabels,
])];
const norm = (text: string) => text.normalize("NFC").trim().replace(/[.:\s]+$/u, "").replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
type LabelKind = "field" | "party" | "tax" | "ambiguous";
export type LabelAnchor = { item: PdfSourceItem; label: string; labels: string[]; fields: InvoiceField[]; kind: LabelKind; prefixEnd: number };
export type LabelLink = { anchor: LabelAnchor; distance: number };
const dateFields = new Set<InvoiceField>(["issueDate", "performanceDate", "dueDate"]);
const unique = (items: readonly InvoiceField[]) => [...new Set(items)];
function fieldsForLabel(label: string): InvoiceField[] {
  const fields = invoiceFields.filter(field => fieldLabels[field]?.some(value => norm(value) === norm(label)));
  if (partyLabels.issuer.some(value => norm(value) === norm(label))) fields.push("issuerName", "issuerTaxId");
  if (partyLabels.buyer.some(value => norm(value) === norm(label))) fields.push("buyerName", "buyerTaxId");
  if (taxLabels.some(value => norm(value) === norm(label))) fields.push("issuerTaxId", "buyerTaxId");
  return unique(fields);
}
function kindForLabel(label: string): Exclude<LabelKind, "ambiguous"> {
  if (partyLabels.issuer.some(value => norm(value) === norm(label)) || partyLabels.buyer.some(value => norm(value) === norm(label))) return "party";
  if (taxLabels.some(value => norm(value) === norm(label))) return "tax";
  return "field";
}
function exactLabel(segment: string) {
  const value = segment.split(":", 1)[0].trim();
  return allLabels.find(label => norm(label) === norm(value));
}
function prefixEnd(text: string, label: string) {
  const words = norm(label).split(" ").map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const match = new RegExp("^\\s*" + words + "\\s*\\.?\\s*(?::|$)", "i").exec(text);
  return match?.[0].length;
}
export function parseAnchor(item: PdfSourceItem): LabelAnchor | undefined {
  const slash = [...item.text.matchAll(/\//g)];
  if (slash.length === 1) {
    const position = slash[0].index!;
    const firstText = item.text.slice(0, position);
    const secondText = item.text.slice(position + 1);
    const first = exactLabel(firstText);
    const second = exactLabel(secondText);
    if (!first || !second) return;
    const firstFields = fieldsForLabel(first);
    const secondFields = fieldsForLabel(second);
    const sameRole = firstFields.length === secondFields.length && firstFields.every(field => secondFields.includes(field));
    const secondEnd = secondText.indexOf(":");
    const end = position + 1 + (secondEnd < 0 ? secondText.trimEnd().length : secondEnd);
    return {
      item, label: first, labels: [first, second], fields: sameRole ? firstFields : unique([...firstFields, ...secondFields]),
      kind: sameRole ? kindForLabel(first) : "ambiguous", prefixEnd: end,
    };
  }
  if (slash.length > 1) return;
  const match = allLabels.map(label => ({ label, end: prefixEnd(item.text, label) }))
    .filter((entry): entry is { label: string; end: number } => entry.end !== undefined)
    .sort((left, right) => right.end - left.end)[0];
  if (!match) return;
  return { item, label: match.label, labels: [match.label], fields: fieldsForLabel(match.label),
    kind: kindForLabel(match.label), prefixEnd: match.end };
}
export function anchors(snapshot: PdfSourceSnapshot): LabelAnchor[] {
  return snapshot.items.flatMap(item => {
    const anchor = parseAnchor(item);
    return anchor ? [anchor] : [];
  });
}
function domains(field: InvoiceField): string[] {
  if (dateFields.has(field)) return ["date"];
  if (field === "issuerName" || field === "buyerName") return ["party"];
  if (field === "issuerTaxId" || field === "buyerTaxId") return ["party", "tax"];
  return ["field:" + field];
}
function anchorDomains(anchor: LabelAnchor): string[] {
  if (anchor.kind === "party") return ["party"];
  if (anchor.kind === "tax") return ["tax"];
  if (anchor.kind === "ambiguous") return unique(anchor.fields).flatMap(field => {
    if (dateFields.has(field)) return ["date"];
    if (field === "issuerName" || field === "buyerName" || field === "issuerTaxId" || field === "buyerTaxId") {
      return anchor.fields.some(value => value === "issuerName" || value === "buyerName" || value === "issuerTaxId" || value === "buyerTaxId") ? ["party", ...(anchor.fields.some(value => value === "issuerTaxId" || value === "buyerTaxId") ? ["tax"] : [])] : [];
    }
    return ["field:" + field];
  });
  return unique(anchor.fields).map(field => dateFields.has(field) ? "date" : "field:" + field);
}
export function geometryDistance(anchor: LabelAnchor, target: PdfSourceItem, field: InvoiceField, ref?: SourceRef): number | undefined {
  if (anchor.item.page !== target.page) return;
  if (anchor.item.sourceId === target.sourceId) {
    if (!ref || !("start" in ref) || typeof ref.start !== "number" || ref.start < anchor.prefixEnd) return;
    const between = anchor.item.text.slice(anchor.prefixEnd, ref.start);
    return /^[\s:;,./()\-–—]*$/u.test(between) ? between.length : undefined;
  }
  const dy = anchor.item.y - target.y;
  const gap = target.x - (anchor.item.x + anchor.item.width);
  if (Math.abs(dy) <= 3 && gap >= -2 && gap <= 80) return Math.max(0, gap) + Math.abs(dy);
  if (dy > 0 && dy <= 2 * Math.max(anchor.item.height, target.height) && Math.abs(anchor.item.x - target.x) <= 5) {
    return dy + Math.abs(anchor.item.x - target.x);
  }
  if (domains(field).includes("party") && anchorDomains(anchor).includes("party") &&
      dy > 0 && dy <= 100 && Math.abs(anchor.item.x - target.x) <= 70) {
    return dy + Math.abs(anchor.item.x - target.x) + 20;
  }
  return;
}
export function nearestLinks(target: PdfSourceItem, field: InvoiceField, labelAnchors: LabelAnchor[], ref?: SourceRef): LabelLink[] {
  const result: LabelLink[] = [];
  for (const domain of domains(field)) {
    const links = labelAnchors.filter(anchor => anchorDomains(anchor).includes(domain))
      .flatMap(anchor => {
        const distance = geometryDistance(anchor, target, field, ref);
        return distance === undefined ? [] : [{ anchor, distance }];
      });
    if (!links.length) continue;
    const minimum = Math.min(...links.map(link => link.distance));
    result.push(...links.filter(link => Math.abs(link.distance - minimum) < 0.01));
  }
  return result;
}
