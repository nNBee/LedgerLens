import { fieldLabels, partyLabels, taxLabels, parseAnchor, anchors, geometryDistance, nearestLinks, type LabelAnchor } from "./field-labels.js";
import { parseTaxIdentifier } from "./tax-identity.js";
import { invoiceFields, type InvoiceField } from "../invoices/fields.js";
import { normalizeCandidate, normalizeSource, sameCompanyIdentity } from "./field-values.js";
import { documentDateEvidence } from "./document-date-format.js";
import { validateCandidateInput, type InvoiceCandidate, type SourceRef } from "./invoice-candidate.js";
import { validateInvoiceValues, type FieldValueCheck } from "./invoice-values.js";
import type { PdfSourceItem, PdfSourceSnapshot } from "../pdf/source.js";

export type CheckStatus = "PASS" | "FAIL" | "UNCERTAIN" | "NOT_CHECKED";
export type CompanyIdentity = { companyName: string; taxId: string };
export type RoleFieldResult = {
  role: CheckStatus;
  consistency: CheckStatus;
  ruleIds: string[];
  sourceIds: string[];
  relatedFields: InvoiceField[];
  issues: string[];
};

const adjacentCurrencyCodes = new Set(["AUD", "CAD", "CHF", "CZK", "EUR", "GBP", "HUF", "JPY", "PLN", "RON", "USD"]);
function refIds(candidate: InvoiceCandidate, field: InvoiceField) {
  const value = candidate.fields[field];
  return value && "valueRefs" in value ? value.valueRefs.map(ref => ref.sourceId) : [];
}
function candidateValue(candidate: InvoiceCandidate, field: InvoiceField) {
  return candidate.fields[field]?.value;
}
function competingValues(field: InvoiceField, roleAnchors: LabelAnchor[], snapshot: PdfSourceSnapshot, labelAnchors: LabelAnchor[]) {
  if (field === "issuerName" || field === "buyerName" || field === "direction" || field === "partner") return [];
  const dateEvidence = documentDateEvidence(snapshot);
  const results = new Map<string, Set<string>>();
  const addValue = (text: string, sourceId: string, taxContext: boolean) => {
    const isTax = field === "issuerTaxId" || field === "buyerTaxId";
    if (isTax && !taxContext) return;
    const parsed = normalizeSource(field, text, dateEvidence);
    if (parsed.status !== "PASS") return;
    const identity = isTax ? parseTaxIdentifier(parsed.value)?.entityKey : parsed.value;
    if (!identity) return;
    const ids = results.get(identity) ?? new Set<string>();
    ids.add(sourceId);
    results.set(identity, ids);
  };
  for (const anchor of roleAnchors.filter(anchor => anchor.kind !== "ambiguous" && anchor.fields.includes(field))) {
    const inline = anchor.item.text.slice(anchor.prefixEnd).replace(/^[\s:;,]*/u, "")
      .split(/\s+[\p{L}][\p{L}\s.'’-]{0,24}:\s*/u, 1)[0];
    if (inline) addValue(inline, anchor.item.sourceId, anchor.kind === "tax" || /\b(?:VAT|EIN|tax)\b|adószám/iu.test(anchor.item.text));
    for (const item of snapshot.items) {
      if (item.sourceId === anchor.item.sourceId) continue;
      if (parseAnchor(item)) continue;
      if (geometryDistance(anchor, item, field) === undefined) continue;
      const closest = nearestLinks(item, field, labelAnchors);
      if (closest.some(link => link.anchor.item.sourceId === anchor.item.sourceId)) addValue(item.text, item.sourceId, anchor.kind === "tax");
    }
  }
  return [...results.entries()].filter(([, ids]) => ids.size > 0).map(([value, ids]) => ({ value, sourceIds: [...ids] }));
}
function statusForField(
  field: InvoiceField, candidate: InvoiceCandidate, valueCheck: FieldValueCheck, snapshot: PdfSourceSnapshot,
  labelAnchors: LabelAnchor[], sourceMap: Map<string, PdfSourceItem>, allowLlmRoleClaimsWithoutLabel: boolean,
): RoleFieldResult {
  const empty: RoleFieldResult = { role: "NOT_CHECKED", consistency: "NOT_CHECKED", ruleIds: [], sourceIds: [], relatedFields: [], issues: [] };
  if (field === "direction" || field === "partner" || valueCheck.source !== "PASS" || valueCheck.value !== "PASS") return empty;
  const targetIds = new Set(valueCheck.sourceIds ?? refIds(candidate, field));
  const targets = [...targetIds].map(id => sourceMap.get(id)).filter((x): x is PdfSourceItem => !!x);
  const refs = new Map(candidate.fields[field] && "valueRefs" in candidate.fields[field]
    ? candidate.fields[field].valueRefs.map(ref => [ref.sourceId, ref]) : []);
  for (const range of valueCheck.sourceRanges ?? []) {
    refs.set(range.sourceId, { sourceId: range.sourceId, start: range.start, end: range.end });
  }
  const related = labelAnchors.filter(anchor => targets.some(target =>
    nearestLinks(target, field, labelAnchors, refs.get(target.sourceId)).some(link => link.anchor.item.sourceId === anchor.item.sourceId)));
  const requiredParty = field === "issuerName" || field === "issuerTaxId" ? "issuer" :
    field === "buyerName" || field === "buyerTaxId" ? "buyer" : undefined;
  const wanted = related.filter(anchor => anchor.fields.includes(field));
  const conflicts = related.filter(anchor => !anchor.fields.includes(field));
  const ambiguous = related.some(anchor => anchor.kind === "ambiguous");
  const partyEvidence = requiredParty ? related.filter(anchor => anchor.kind === "party" &&
    (requiredParty === "issuer" ? anchor.fields.includes("issuerName") : anchor.fields.includes("buyerName"))) : [];
  const taxEvidence = field === "issuerTaxId" || field === "buyerTaxId"
    ? related.filter(anchor => anchor.kind === "tax" && anchor.fields.includes(field)) : [];
  let roleEvidenceCount = field === "issuerTaxId" || field === "buyerTaxId"
    ? partyEvidence.length === 1 && taxEvidence.length === 1 && !ambiguous ? 1 :
      partyEvidence.length > 1 || taxEvidence.length > 1 || ambiguous ? 2 : 0
    : ambiguous ? 2 : wanted.length;
  const competitionAnchors = [...wanted];
  if ((field === "issuerTaxId" || field === "buyerTaxId") && partyEvidence.length === 1) {
    for (const anchor of labelAnchors.filter(item => item.kind === "tax")) {
      const partyLinks = nearestLinks(anchor.item, field, labelAnchors.filter(item => item.kind === "party"));
      if (partyLinks.length === 1 && partyLinks[0].anchor.item.sourceId === partyEvidence[0].item.sourceId &&
          !competitionAnchors.includes(anchor)) competitionAnchors.push(anchor);
    }
  }
  const competing = competingValues(field, competitionAnchors, snapshot, labelAnchors);
  const hasCompetingValues = competing.length > 1;
  if (roleEvidenceCount > 1 && !ambiguous && !conflicts.length && !hasCompetingValues &&
      valueCheck.referenceResolution?.status === "PASS" &&
      valueCheck.referenceResolution.references.filter(ref => ref.referenceKind === "valueRefs" &&
        ref.interpretation === "REINFORCEMENT").length > 1) roleEvidenceCount = 1;

  const unlabeledLlmClaim = allowLlmRoleClaimsWithoutLabel && roleEvidenceCount === 0 &&
    conflicts.length === 0 && !ambiguous && !hasCompetingValues;
  const ids = [...new Set([
    ...targetIds, ...related.map(anchor => anchor.item.sourceId), ...competing.flatMap(entry => entry.sourceIds),
  ])].sort();
  const issue = ambiguous ? "AMBIGUOUS_BILINGUAL_ROLE" : conflicts.length && roleEvidenceCount === 0 ? "CONFLICTING_ROLE_LABEL" :
    hasCompetingValues ? "COMPETING_ROLE_VALUES" : conflicts.length || roleEvidenceCount > 1 ? "COMPETING_ROLE_LABELS" :
      roleEvidenceCount === 0 ? "ROLE_EVIDENCE_MISSING" : undefined;
  const role: CheckStatus = conflicts.length && roleEvidenceCount === 0 ? "FAIL" :
    roleEvidenceCount === 1 && conflicts.length === 0 || unlabeledLlmClaim ? "PASS" : "UNCERTAIN";
  return {
    role,
    consistency: hasCompetingValues ? "FAIL" : role === "PASS" ? "PASS" : role === "FAIL" ? "FAIL" : "NOT_CHECKED",
    ruleIds: ["ROLE_LABEL_ALLOWLIST_V1", "BILINGUAL_LABEL_PAIR_V1", "ROLE_GEOMETRY_NEAREST_V2", "CANDIDATE_CONTEXT_RECHECKED_V1",
      ...((field === "issuerTaxId" || field === "buyerTaxId") ? ["TAX_CONTEXT_AND_ENTITY_COMPETITION_V1"] : []),
      ...(unlabeledLlmClaim ? ["LLM_ROLE_CLAIM_WITH_SOURCE_VALUE_CHECKS_V1"] : []),
      ...(requiredParty ? ["PARTY_BLOCK_V1"] : [])],
    sourceIds: ids,
    relatedFields: [...new Set(related.flatMap(anchor => anchor.fields))],
    issues: issue ? [issue] : [],
  };
}

function invalidRoleResult(snapshot: PdfSourceSnapshot, input: unknown) {
  const fields = Object.fromEntries(invoiceFields.map(field => [field, {
    role: "NOT_CHECKED", consistency: "NOT_CHECKED", ruleIds: [], sourceIds: [], relatedFields: [],
    issues: ["CANDIDATE_INPUT_INVALID"],
  }])) as unknown as Record<InvoiceField, RoleFieldResult>;
  return { inputValid: false, fields, derived: {
    direction: { status: "NOT_CHECKED" as const, value: null, ruleIds: [], sourceIds: [], issues: ["CANDIDATE_INPUT_INVALID"] },
    partner: { status: "NOT_CHECKED" as const, value: null, ruleIds: [], sourceIds: [], issues: ["CANDIDATE_INPUT_INVALID"] },
  }, invoice: { status: "REJECTED" as const, reasons: ["CANDIDATE_INPUT_INVALID"] } };
}

export type RoleValidationOptions = { allowLlmRoleClaimsWithoutLabel?: boolean };

export function validateInvoiceRoles(
  snapshot: PdfSourceSnapshot, input: unknown, company: CompanyIdentity, options: RoleValidationOptions = {},
) {
  const checkedInput = validateCandidateInput(snapshot, input);
  if (!checkedInput.valid) return invalidRoleResult(snapshot, input);
  const candidate = checkedInput.candidate;
  const values = validateInvoiceValues(snapshot, input);
  const sourceMap = new Map(snapshot.items.map(item => [item.sourceId, item]));
  const labelAnchors = anchors(snapshot);
  const fields = {} as Record<InvoiceField, RoleFieldResult>;
  for (const field of invoiceFields) {
    fields[field] = statusForField(field, candidate, values.fields[field], snapshot, labelAnchors, sourceMap,
      options.allowLlmRoleClaimsWithoutLabel === true);
  }

  const consistencyIssues: string[] = [];
  for (const party of ["issuer", "buyer"] as const) {
    const nameField = party + "Name" as "issuerName" | "buyerName";
    const taxField = party + "TaxId" as "issuerTaxId" | "buyerTaxId";
    const taxValue = values.fields[taxField];
    const nameValue = candidateValue(candidate, nameField);
    const taxMatches = taxValue.value === "PASS" && !!taxValue.normalizedSource &&
      sameCompanyIdentity(taxValue.normalizedSource, company.taxId);
    if (taxMatches) {
      const expected = normalizeCandidate("issuerName", company.companyName);
      const actual = normalizeCandidate("issuerName", nameValue ?? "");
      if (expected.status !== "PASS" || actual.status !== "PASS" || expected.value !== actual.value) {
        fields[nameField].consistency = "FAIL";
        fields[nameField].ruleIds.push("COMPANY_NAME_TAX_ID_CONSISTENCY_V1");
        fields[nameField].sourceIds = [...new Set([...fields[nameField].sourceIds, ...(taxValue.sourceIds ?? [])])].sort();
        fields[nameField].relatedFields.push(taxField);
        fields[nameField].issues.push("COMPANY_NAME_TAX_ID_CONTRADICTION");
        consistencyIssues.push("COMPANY_NAME_TAX_ID_CONTRADICTION");
      }
    }
  }

  for (const [left, right] of [["issuerName", "buyerName"], ["issuerTaxId", "buyerTaxId"]] as const) {
    const shared = fields[left].sourceIds.filter(id => fields[right].sourceIds.includes(id));
    if (shared.length && fields[left].role === "PASS" && fields[right].role === "PASS") {
      for (const field of [left, right]) {
        fields[field].consistency = "FAIL";
        fields[field].ruleIds.push("PARTY_SOURCE_COLLISION_V1");
        fields[field].sourceIds = [...new Set([...fields[field].sourceIds, ...shared])].sort();
        fields[field].issues.push("PARTY_ROLE_SOURCE_COLLISION");
      }
      consistencyIssues.push("PARTY_ROLE_SOURCE_COLLISION");
    }
  }

  const grossValue = values.fields.grossAmount;
  const currencyValue = values.fields.currency;
  if (grossValue.value === "PASS" && currencyValue.value === "PASS" && currencyValue.normalizedSource) {
    const grossSources = (grossValue.sourceIds ?? []).map(id => sourceMap.get(id)).filter((item): item is PdfSourceItem => !!item);
    const codes = new Set<string>();
    const currencyEvidenceIds = new Set<string>();
    for (const item of grossSources) {
      for (const match of item.text.matchAll(/\b[A-Z]{3}\b/g)) if (adjacentCurrencyCodes.has(match[0])) {
        codes.add(match[0]); currencyEvidenceIds.add(item.sourceId);
      }
      for (const nearby of snapshot.items) {
        if (nearby.page !== item.page || Math.abs(nearby.y - item.y) > 3 || nearby.x < item.x + item.width - 2 ||
            nearby.x - (item.x + item.width) > 40) continue;
        for (const match of nearby.text.matchAll(/\b[A-Z]{3}\b/g)) if (adjacentCurrencyCodes.has(match[0])) {
          codes.add(match[0]); currencyEvidenceIds.add(nearby.sourceId);
        }
      }
    }
    if (codes.size > 1 || (codes.size === 1 && !codes.has(currencyValue.normalizedSource))) {
      fields.currency.consistency = "FAIL";
      fields.grossAmount.consistency = "FAIL";
      for (const field of ["currency", "grossAmount"] as const) {
        fields[field].ruleIds.push("TOTAL_CURRENCY_CONSISTENCY_V1");
        fields[field].sourceIds = [...new Set([...fields[field].sourceIds, ...currencyEvidenceIds])].sort();
        fields[field].relatedFields.push(field === "currency" ? "grossAmount" : "currency");
      }
      fields.currency.issues.push("TOTAL_CURRENCY_CONTRADICTION");
      fields.grossAmount.issues.push("TOTAL_CURRENCY_CONTRADICTION");
      consistencyIssues.push("TOTAL_CURRENCY_CONTRADICTION");
    }
  }

  const issuerTax = values.fields.issuerTaxId;
  const buyerTax = values.fields.buyerTaxId;
  const basePartyAccepted = ["issuerName", "issuerTaxId", "buyerName", "buyerTaxId"]
    .every(field => fields[field as InvoiceField].role === "PASS" && fields[field as InvoiceField].consistency === "PASS" &&
      values.fields[field as InvoiceField].source === "PASS" && values.fields[field as InvoiceField].value === "PASS");
  const issuerOwn = basePartyAccepted && issuerTax.normalizedSource
    ? sameCompanyIdentity(issuerTax.normalizedSource, company.taxId) : false;
  const buyerOwn = basePartyAccepted && buyerTax.normalizedSource
    ? sameCompanyIdentity(buyerTax.normalizedSource, company.taxId) : false;
  const oneOwn = issuerOwn !== buyerOwn;
  let direction: "incoming" | "outgoing" | null = null;
  let directionStatus: CheckStatus = "NOT_CHECKED";
  const derivationSources = [...new Set([
    ...fields.issuerTaxId.sourceIds, ...fields.buyerTaxId.sourceIds,
    ...fields.issuerName.sourceIds, ...fields.buyerName.sourceIds,
  ])].sort();
  if (!basePartyAccepted) {
    directionStatus = "NOT_CHECKED";
  } else if (!oneOwn) {
    directionStatus = "FAIL";
    fields.direction.issues.push("COMPANY_MUST_MATCH_EXACTLY_ONE_PARTY");
  } else {
    directionStatus = "PASS";
    direction = issuerOwn ? "outgoing" : "incoming";
  }
  fields.direction = {
    role: directionStatus, consistency: directionStatus, ruleIds: ["DIRECTION_EXACTLY_ONE_COMPANY_PARTY_V1"],
    sourceIds: derivationSources, relatedFields: ["issuerTaxId", "buyerTaxId"],
    issues: directionStatus === "FAIL" ? ["COMPANY_MUST_MATCH_EXACTLY_ONE_PARTY"] : [],
  };
  const suppliedDirection = candidateValue(candidate, "direction");
  if (direction && suppliedDirection && suppliedDirection !== direction) {
    fields.direction.consistency = "FAIL";
    fields.direction.ruleIds.push("DERIVED_VALUE_MATCH_V1");
    fields.direction.issues.push("DERIVED_DIRECTION_MISMATCH");
    consistencyIssues.push("DERIVED_DIRECTION_MISMATCH");
  }

  let partner: string | null = null;
  let partnerStatus: CheckStatus = directionStatus === "PASS" ? "NOT_CHECKED" : directionStatus;
  if (direction) {
    const partnerField = direction === "outgoing" ? "buyerName" : "issuerName";
    const partnerTax = direction === "outgoing" ? "buyerTaxId" : "issuerTaxId";
    if (fields[partnerField].role === "PASS" && fields[partnerTax].role === "PASS" &&
        values.fields[partnerField].value === "PASS" && values.fields[partnerTax].value === "PASS") {
      partner = candidateValue(candidate, partnerField) ?? null;
      partnerStatus = partner ? "PASS" : "FAIL";
    }
  }
  fields.partner = {
    role: partnerStatus, consistency: partnerStatus, ruleIds: ["PARTNER_OTHER_ACCEPTED_PARTY_V1"],
    sourceIds: derivationSources, relatedFields: ["issuerName", "issuerTaxId", "buyerName", "buyerTaxId", "direction"],
    issues: partnerStatus === "FAIL" ? ["PARTNER_DEPENDENCY_NOT_ACCEPTED"] : [],
  };
  const suppliedPartner = candidateValue(candidate, "partner");
  if (partner && suppliedPartner) {
    const canonicalExpected = normalizeCandidate("issuerName", partner);
    const canonicalSupplied = normalizeCandidate("issuerName", suppliedPartner);
    if (canonicalExpected.status !== "PASS" || canonicalSupplied.status !== "PASS" || canonicalExpected.value !== canonicalSupplied.value) {
      fields.partner.consistency = "FAIL";
      fields.partner.ruleIds.push("DERIVED_VALUE_MATCH_V1");
      fields.partner.issues.push("DERIVED_PARTNER_MISMATCH");
      consistencyIssues.push("DERIVED_PARTNER_MISMATCH");
    }
  }

  // Field labels and role evidence can reveal conflicts even where a candidate value matched.
  for (const field of invoiceFields.filter(field => field !== "direction" && field !== "partner")) {
    if (fields[field].role === "FAIL") consistencyIssues.push(...fields[field].issues);
  }
  const required = invoiceFields.every(field => {
    const fieldResult = fields[field];
    if (field === "direction" || field === "partner") {
      return fieldResult.role === "PASS" && fieldResult.consistency === "PASS";
    }
    return values.fields[field].source === "PASS" && values.fields[field].value === "PASS" &&
      fieldResult.role === "PASS" && fieldResult.consistency === "PASS";
  });
  const reasons = [...new Set([
    ...invoiceFields.flatMap(field => fields[field].issues.map(issue => field + ":" + issue)),
    ...invoiceFields.filter(field => field !== "direction" && field !== "partner")
      .flatMap(field => values.fields[field].issues.map(issue => field + ":VALUE:" + issue)),
    ...consistencyIssues,
  ])];
  return {
    inputValid: true,
    fields,
    derived: {
      direction: { status: directionStatus, value: direction, ruleIds: ["DIRECTION_EXACTLY_ONE_COMPANY_PARTY_V1"], sourceIds: derivationSources,
        issues: directionStatus === "FAIL" ? ["COMPANY_MUST_MATCH_EXACTLY_ONE_PARTY"] : [] },
      partner: { status: partnerStatus, value: partner, ruleIds: ["PARTNER_OTHER_ACCEPTED_PARTY_V1"], sourceIds: derivationSources,
        issues: partnerStatus === "FAIL" ? ["PARTNER_DEPENDENCY_NOT_ACCEPTED"] : [] },
    },
    invoice: { status: required ? "ACCEPTED" as const : "REJECTED" as const, reasons },
  };
}

export const roleLabelAllowlist = Object.freeze({ fieldLabels, partyLabels, taxLabels });
