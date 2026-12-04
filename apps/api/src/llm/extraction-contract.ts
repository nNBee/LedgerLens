import { withReferenceOrigin } from "../validation/source-reference-origin.js";
import { sourceAliasContract, aliasSourcePayload, validateAliasContract, type SourceReferenceContract } from "../validation/source-aliases.js";
import { readablePdfRows, grossRoleContext } from "../pdf/rows.js";
import { completeAmountCandidates } from "../validation/amount-completeness.js";
import { invoiceFields, type InvoiceField } from "../invoices/fields.js";
import { validateCandidateInput, type InvoiceCandidate, type SourceRef } from "../validation/invoice-candidate.js";
import { validateInvoiceValues } from "../validation/invoice-values.js";
import { validateInvoiceRoles, type CompanyIdentity } from "../validation/invoice-roles.js";
import type { PdfSourceSnapshot } from "../pdf/source.js";
export const maxCompletionTokens = 8_192;

export const printedFields = invoiceFields.filter((field): field is Exclude<InvoiceField, "direction" | "partner"> =>
  field !== "direction" && field !== "partner");

const referenceSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    sourceId: { type: "string", pattern: "^p[1-9][0-9]*_i[0-9]+$", description: "Exact request-scoped source alias; never a snapshot-prefixed internal ID." },
    quote: { type: "string", minLength: 1 },
  },
  required: ["sourceId", "quote"],
} as const;

const fieldSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    value: { type: "string" },
    valueRefs: { type: "array", items: referenceSchema },
    contextRefs: { type: "array", items: referenceSchema },
  },
  required: ["value", "valueRefs", "contextRefs"],
} as const;

const fieldDescriptions: Record<typeof printedFields[number], string> = {
  invoiceNumber: "Only the invoice identifier, never its label (for example Invoice No., Fattura n., Rechnungsnummer). INVOICE_NUMBER_CONTAINS_LABEL requires a value-only correction; do not modify source quotes. The invoice number from one single occurrence. Cite only the source components of that occurrence; do not combine repeated occurrences.",
  issuerName: "Issuer name in NFC, trimmed, with single spaces between words.",
  issuerTaxId: "Issuer tax identifier in uppercase jurisdictional canonical form, without whitespace; preserve meaningful prefixes and domestic separators. Explicitly EIN-labeled US issuer identifiers use NN-NNNNNNN, for example 12-3456789, with original label evidence.",
  buyerName: "Buyer name in NFC, trimmed, with single spaces between words.",
  buyerTaxId: "Buyer tax identifier in uppercase jurisdictional canonical form, without whitespace; preserve meaningful prefixes and domestic separators.",
  issueDate: "Valid calendar date formatted exactly as YYYY-MM-DD, for example 2026-04-07.",
  performanceDate: "Valid calendar date formatted exactly as YYYY-MM-DD, for example 2026-04-07.",
  dueDate: "Valid calendar date formatted exactly as YYYY-MM-DD, for example 2026-04-07.",
  grossAmount: "Cite the payable-total summary label/context in contextRefs; never use a line-item amount. Exact signed decimal string using a dot, with no grouping or currency. Preserve a leading negative sign and return it as ASCII '-'; examples: 1250.50 and -375.50.",
  currency: "Three-letter uppercase currency code, for example EUR.",
};
const fieldProperties = Object.fromEntries(printedFields.map(field => [field,
  { ...fieldSchema, description: fieldDescriptions[field], properties: {
    ...fieldSchema.properties,
    ...(field === "grossAmount" ? { value: { type: "string", pattern: "^-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?$" } } : {}),
  } }]));
export const invoiceProposalSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    fields: {
      type: "object",
      additionalProperties: false,
      properties: fieldProperties,
      required: [...printedFields],
    },
  },
  required: ["fields"],
} as const;

export type ProviderPricing = {
  prompt: number;
  completion: number;
  provider: string;
  endpointTag: string;
  contextLength: number;
  maxPromptTokens?: number;
  maxEndpointCompletionTokens?: number;
  supportedParameters: string[];
};
export type LlmUsage = { promptTokens: number; completionTokens: number; reasoningTokens?: number; costUsd: number };
export type ChatMessage = { role: "system" | "user"; content: string };

export type LlmRuntimeSettings = {
  model: string;
  provider: string;
  maxCompletionTokens: number;
  reasoningEffort: "minimal" | "low" | "medium" | "high" | "xhigh";
};

export function parseLlmRuntimeSettings(input: Record<string, string | undefined>): LlmRuntimeSettings {
  const model = input.OPENROUTER_MODEL?.trim();
  const provider = input.OPENROUTER_PROVIDER?.trim();
  const maxTokensRaw = input.OPENROUTER_MAX_COMPLETION_TOKENS?.trim();
  const reasoningEffortRaw = input.OPENROUTER_REASONING_EFFORT?.trim().toLowerCase();
  if (!model) throw new Error("OPENROUTER_MODEL_MISSING");
  if (!provider) throw new Error("OPENROUTER_PROVIDER_MISSING");
  if (!/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/iu.test(model) ||
      !/^[a-z0-9][a-z0-9-]*$/iu.test(provider)) throw new Error("OPENROUTER_MODEL_OR_PROVIDER_FORMAT_INVALID");
  if (!maxTokensRaw || !/^\d+$/u.test(maxTokensRaw)) throw new Error("OPENROUTER_MAX_COMPLETION_TOKENS_INVALID");
  const maxCompletionTokens = Number(maxTokensRaw);
  if (!Number.isSafeInteger(maxCompletionTokens) || maxCompletionTokens <= 0) {
    throw new Error("OPENROUTER_MAX_COMPLETION_TOKENS_INVALID");
  }
  if (!reasoningEffortRaw || !["minimal", "low", "medium", "high", "xhigh"].includes(reasoningEffortRaw)) {
    throw new Error("OPENROUTER_REASONING_EFFORT_INVALID");
  }
  return { model, provider, maxCompletionTokens,
    reasoningEffort: reasoningEffortRaw as LlmRuntimeSettings["reasoningEffort"] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function exactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
export class SourceQuoteResolutionError extends Error {
  constructor(readonly code: string, readonly field?: string, readonly referenceKind?: "valueRefs" | "contextRefs", readonly invalidAlias?: string) {
    super(code);
    this.name = "SourceQuoteResolutionError";
  }
}

function resolveQuotedReference(snapshot: PdfSourceSnapshot, field: string, value: unknown, contract: SourceReferenceContract, referenceKind: "valueRefs" | "contextRefs"): SourceRef {
  if (!isRecord(value) || !exactKeys(value, ["sourceId", "quote"]) || typeof value.sourceId !== "string" ||
      typeof value.quote !== "string" || !value.quote.length) {
    throw new SourceQuoteResolutionError("STRUCTURED_RESPONSE_INVALID", field);
  }
  const sourceId = contract.version === "source_alias_v1" ? (Object.hasOwn(contract.aliases, value.sourceId) ? contract.aliases[value.sourceId] : undefined) : value.sourceId;
  if (!sourceId) throw new SourceQuoteResolutionError("SOURCE_NOT_FOUND", field, referenceKind, value.sourceId);
  const item = snapshot.items.find(candidate => candidate.sourceId === sourceId);
  if (!item) throw new SourceQuoteResolutionError("SOURCE_NOT_FOUND", field);
  const quote = value.quote;
  const start = item.text.indexOf(quote);
  if (start < 0) throw new SourceQuoteResolutionError("SOURCE_QUOTE_NOT_FOUND", field);
  if (item.text.indexOf(quote, start + 1) >= 0) {
    throw new SourceQuoteResolutionError("SOURCE_QUOTE_AMBIGUOUS", field);
  }
  return withReferenceOrigin({ sourceId: item.sourceId, start, end: start + quote.length },
    { externalSourceId: value.sourceId, quote, contract: contract.version });
}

/** Default is the explicit historical contract for existing offline callers. Live callers must pass source_alias_v1. */
export function parseInvoiceProposal(snapshot: PdfSourceSnapshot, content: string, contract: SourceReferenceContract = { version: "legacy_internal_v1" }): InvoiceCandidate {
  validateAliasContract(snapshot, contract);
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { throw new Error("STRUCTURED_RESPONSE_INVALID"); }
  if (!isRecord(parsed) || !exactKeys(parsed, ["fields"]) || !isRecord(parsed.fields) ||
      !exactKeys(parsed.fields, printedFields)) throw new Error("STRUCTURED_RESPONSE_INVALID");
  const fields: Record<string, unknown> = {};
  for (const field of printedFields) {
    const proposal = parsed.fields[field];
    if (!isRecord(proposal) || !exactKeys(proposal, ["value", "valueRefs", "contextRefs"]) ||
        typeof proposal.value !== "string" || !Array.isArray(proposal.valueRefs) || !Array.isArray(proposal.contextRefs)) {
      throw new Error("STRUCTURED_RESPONSE_INVALID");
    }
    if (!proposal.value.trim()) {
      if (proposal.value.length !== 0 || proposal.valueRefs.length !== 0 || proposal.contextRefs.length !== 0) {
        throw new SourceQuoteResolutionError("STRUCTURED_RESPONSE_INVALID", field);
      }
      continue;
    }
    fields[field] = {
      value: proposal.value,
      valueRefs: proposal.valueRefs.map(ref => resolveQuotedReference(snapshot, field, ref, contract, "valueRefs")),
      contextRefs: proposal.contextRefs.map(ref => resolveQuotedReference(snapshot, field, ref, contract, "contextRefs")),
    };
  }
  const candidate = { snapshotId: snapshot.snapshotId, fields } as InvoiceCandidate;
  const checked = validateCandidateInput(snapshot, candidate);
  if (!checked.valid) {
    const issue = checked.issues[0];
    throw new SourceQuoteResolutionError(issue.code, issue.field);
  }
  return candidate;
}

function toQuotedCandidate(snapshot: PdfSourceSnapshot, candidate: InvoiceCandidate) {
  const fields: Record<string, unknown> = {};
  for (const [field, proposal] of Object.entries(candidate.fields)) {
    if (!proposal || !("valueRefs" in proposal)) continue;
    const quoteRef = (ref: SourceRef) => {
      const item = snapshot.items.find(source => source.sourceId === ref.sourceId);
      if (!item) throw new Error("SOURCE_NOT_FOUND");
      const start = ref.start ?? 0;
      const end = ref.end ?? item.text.length;
      return { sourceId: ref.sourceId, quote: item.text.slice(start, end) };
    };
    fields[field] = { value: proposal.value,
      valueRefs: proposal.valueRefs.map(quoteRef), contextRefs: proposal.contextRefs.map(quoteRef) };
  }
  return fields;
}

export function createInvoiceMessages(
  snapshot: PdfSourceSnapshot,
  repair?: { candidate?: InvoiceCandidate; issues: readonly unknown[] },
): ChatMessage[] {
  const system = [
    "Extract the required invoice fields and assign the two business parties as issuer and buyer.",
    "Return only the requested JSON Schema object. Do not infer direction or partner.",
    "Use only request-scoped sourceId aliases such as p1_i42. Never construct snapshot-prefixed IDs. Every non-empty field must cite sourceIds from this snapshot and an exact, verbatim, non-empty quote from that original text item. Do not return character offsets. Quotes may be the complete text item. If a value is split across items, cite each component separately in source reading order. Repeated exact quotes in one item are ambiguous; choose a more distinctive exact quote or a different item. Never trim, shorten, correct, or invent a quote. Put exact label/context quotations in contextRefs.",
    "Return dates only as valid YYYY-MM-DD (fictional example: 2026-04-07). Return gross amounts as exact signed decimal strings with a dot and no grouping or currency; preserve negative values using a leading ASCII '-' (fictional examples: 1250.50 and -375.50). Never remove or reinterpret a source sign. Return tax identifiers in uppercase jurisdictional canonical form without whitespace, preserving required separators (fictional examples: HU12345678 and 12345678-1-12).",
    "Return invoiceNumber as the identifier only. Never include its field label. A whole labeled source item may be quoted, but the candidate value must exclude the label without altering identifier characters. INVOICE_NUMBER_CONTAINS_LABEL means correct the candidate value, not the source quote.",
    "valueRefs are source-text components of one occurrence of the field value, not separate occurrences to concatenate. Cite one complete occurrence whenever possible. The application finds each exact quote in its cited item and rejects quotes that are absent or repeated; it then independently normalizes the original PDF source before comparing it with the candidate.",
    "Complete amount hints are optional aids assembled from PDF items. Cite ALL original number components of the full amount with sourceId and exact quote; never cite a hint as a source or omit grouping digits. Issuer EINs must preserve NN-NNNNNNN and have an explicit EIN label cited in contextRefs.",
    "For grossAmount cite the payable-total summary label or summary context in contextRefs. Do not use a line-item amount, unit price or subtotal as the final payable amount. Read reconstructed rows to find split date labels and values, but cite original elements only.",
    "Use the PDF text and positional context. A known label is helpful but is not required when the party or field role is otherwise supported by document context.",
    "For an unavailable or uncertain field, return an empty value and empty reference arrays.",
  ].join(" ");
  const amountHints = completeAmountCandidates(snapshot).filter(c => c.status === "PASS");
  const user = repair
    ? { snapshotId: snapshot.snapshotId, positionedText: snapshot.items, readableRows: readablePdfRows(snapshot), completeAmountHints: amountHints,
      previousProposal: repair.candidate ? toQuotedCandidate(snapshot, repair.candidate) : null,
      validationIssues: repair.issues,
      instruction: "Correct every listed issue together. For SOURCE_QUOTE_NOT_FOUND, quote an exact substring from the cited original item. For SOURCE_QUOTE_AMBIGUOUS, choose a longer distinctive exact substring or another item. Never truncate, rewrite, or replace a quote with offsets. Keep valueRefs within one occurrence, use contextRefs for labels, and do not alter other valid fields. Re-check all fields against the same source snapshot." }
    : { snapshotId: snapshot.snapshotId, positionedText: snapshot.items, readableRows: readablePdfRows(snapshot), completeAmountHints: amountHints };
  return [{ role: "system", content: system }, { role: "user", content: JSON.stringify(aliasSourcePayload(user, sourceAliasContract(snapshot))) }];
}

export function createOpenRouterRequest(messages: ChatMessage[], model: string, provider: string,
  capabilities: Pick<ProviderPricing, "supportedParameters">,
  outputTokenLimit = maxCompletionTokens,
  reasoningEffort: LlmRuntimeSettings["reasoningEffort"] = "low"): {
    model: string;
    messages: ChatMessage[];
    response_format: { type: string; json_schema: { name: string; strict: boolean; schema: typeof invoiceProposalSchema } };
    provider: { only: string[]; order: string[]; allow_fallbacks: boolean; require_parameters: boolean; zdr: boolean };
    usage: { include: boolean };
    [key: string]: unknown;
  } {
  const supported = new Set(capabilities.supportedParameters);
  const outputLimitParameter = supported.has("max_completion_tokens")
    ? "max_completion_tokens" : supported.has("max_tokens") ? "max_tokens" : undefined;
  if (!supported.has("response_format") || !supported.has("structured_outputs") || !outputLimitParameter) {
    throw new Error("PINNED_PROVIDER_CAPABILITIES_UNAVAILABLE");
  }
  if (!Number.isSafeInteger(outputTokenLimit) || outputTokenLimit <= 0) {
    throw new Error("OPENROUTER_MAX_COMPLETION_TOKENS_INVALID");
  }
  const reasoningParameters = supported.has("reasoning_effort")
    ? { reasoning_effort: reasoningEffort }
    : supported.has("reasoning") ? { reasoning: { effort: reasoningEffort } } : undefined;
  if (!reasoningParameters) throw new Error("REASONING_EFFORT_UNSUPPORTED");
  return {
    model,
    messages,
    response_format: {
      type: "json_schema",
      json_schema: { name: "invoice_extraction", strict: true, schema: invoiceProposalSchema },
    },
    [outputLimitParameter]: outputTokenLimit,
    ...reasoningParameters,
    ...(supported.has("temperature") ? { temperature: 0 } : {}),
    usage: { include: true },
    provider: {
      only: [provider], order: [provider], allow_fallbacks: false,
      require_parameters: true, zdr: true,
    },
  };
}

export async function readPinnedProviderPricing(model: string, provider: string, apiKey: string,
  fetcher: typeof fetch = fetch): Promise<ProviderPricing> {
  const response = await fetcher("https://openrouter.ai/api/v1/endpoints/zdr", {
    headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("PRICING_CHECK_FAILED");
  const body: unknown = await response.json();
  if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("PRICING_CHECK_FAILED");
  const matching = body.data.filter((endpoint: unknown) => isRecord(endpoint) &&
    endpoint.model_id === model && typeof endpoint.provider_name === "string" &&
    endpoint.tag === provider && endpoint.status === 0 &&
    Array.isArray(endpoint.supported_parameters) && endpoint.supported_parameters.includes("response_format") &&
    endpoint.supported_parameters.includes("structured_outputs") &&
    (endpoint.supported_parameters.includes("max_tokens") || endpoint.supported_parameters.includes("max_completion_tokens")) &&
    isRecord(endpoint.pricing));
  if (matching.length !== 1) throw new Error("PINNED_STRUCTURED_PROVIDER_UNAVAILABLE");
  const endpoint = matching[0] as Record<string, unknown>;
  const pricing = endpoint.pricing as Record<string, unknown>;
  const prompt = Number(pricing.prompt);
  const completion = Number(pricing.completion);
  const contextLength = Number(endpoint.context_length);
  const maxPromptTokens = endpoint.max_prompt_tokens == null ? undefined : Number(endpoint.max_prompt_tokens);
  const maxEndpointCompletionTokens = endpoint.max_completion_tokens == null
    ? undefined : Number(endpoint.max_completion_tokens);
  if (!Number.isFinite(prompt) || !Number.isFinite(completion) || prompt <= 0 || completion <= 0 ||
      !Number.isSafeInteger(contextLength) || contextLength <= 0 ||
      (maxPromptTokens !== undefined && (!Number.isSafeInteger(maxPromptTokens) || maxPromptTokens <= 0)) ||
      (maxEndpointCompletionTokens !== undefined &&
        (!Number.isSafeInteger(maxEndpointCompletionTokens) || maxEndpointCompletionTokens <= 0))) {
    throw new Error("PRICING_CHECK_FAILED");
  }
  return {
    prompt, completion, provider: String(endpoint.provider_name), endpointTag: provider, contextLength,
    ...(maxPromptTokens === undefined ? {} : { maxPromptTokens }),
    ...(maxEndpointCompletionTokens === undefined ? {} : { maxEndpointCompletionTokens }),
    supportedParameters: endpoint.supported_parameters as string[],
  };
}

export function validationIssues(values: { fields: Record<string, { source: string; candidateFormat: string;
  sourceValue: string; value: string; issues: string[]; referenceResolution?: unknown }> },
  roles: { fields: Record<string, { role: string; consistency: string; issues: string[] }>;
    invoice: { status: string; reasons: string[] } }) {
  const issues: { field: string; source: string; candidateFormat?: string; sourceValue?: string; value: string;
    role: string; consistency: string; codes: string[]; referenceProblems?: unknown }[] = [];
  for (const field of printedFields) {
    const value = values.fields[field];
    const role = roles.fields[field];
    if (value.source !== "PASS" || value.candidateFormat !== "PASS" || value.sourceValue !== "PASS" ||
        value.value !== "PASS" || role.role !== "PASS" || role.consistency !== "PASS") {
      issues.push({ field, source: value.source, candidateFormat: value.candidateFormat,
        sourceValue: value.sourceValue, value: value.value, role: role.role, consistency: role.consistency,
        codes: [...value.issues, ...role.issues],
        ...(value.referenceResolution ? { referenceProblems: value.referenceResolution } : {}) });
    }
  }
  for (const field of ["direction", "partner"] as const) {
    const role = roles.fields[field];
    if (role.role !== "PASS" || role.consistency !== "PASS") {
      issues.push({ field, source: "NOT_CHECKED", value: "NOT_CHECKED", role: role.role, consistency: role.consistency,
        codes: role.issues });
    }
  }
  if (roles.invoice.status !== "ACCEPTED" && issues.length === 0) {
    issues.push({ field: "invoice", source: "NOT_CHECKED", value: "NOT_CHECKED", role: "FAIL", consistency: "FAIL",
      codes: roles.invoice.reasons });
  }
  return issues;
}

export function validateLlmProposal(snapshot: PdfSourceSnapshot, input: unknown, company: CompanyIdentity) {
  const values = validateInvoiceValues(snapshot, input);
  const roles = validateInvoiceRoles(snapshot, input, company, { allowLlmRoleClaimsWithoutLabel: true });
  const checked=validateCandidateInput(snapshot,input);
  if(checked.valid && checked.candidate.fields.grossAmount){
    const amount=checked.candidate.fields.grossAmount;
    if("valueRefs" in amount){
      const context=grossRoleContext(snapshot,amount.valueRefs,amount.contextRefs);
      if(context.status!=="PASS"){
        roles.fields.grossAmount.role=context.status;
        roles.fields.grossAmount.issues.push(context.code);
        roles.fields.grossAmount.sourceIds.push(...context.sourceIds);
        roles.fields.grossAmount.ruleIds.push("PAYABLE_SUMMARY_CONTEXT");
        roles.invoice.status="REJECTED";roles.invoice.reasons.push("grossAmount:"+context.code);
      }
    }
  }
  return { values, roles, issues: validationIssues(values, roles) };
}
