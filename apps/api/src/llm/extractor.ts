import { ownCompanyPresence } from "../validation/own-company-presence.js";
import { InvoiceValidationError } from "../validation/file-errors.js";
import { sourceAliasContract } from "../validation/source-aliases.js";
import { createHash } from "node:crypto";
import { readPdfSnapshot, type PdfSourceSnapshot } from "../pdf/source.js";
import {
  createOpenRouterRequest, createInvoiceMessages, invoiceProposalSchema, parseInvoiceProposal, parseLlmRuntimeSettings, SourceQuoteResolutionError,
  readPinnedProviderPricing, validateLlmProposal, type LlmRuntimeSettings,
} from "./extraction-contract.js";
import type { CompanyIdentity } from "../validation/invoice-roles.js";
import type { ProcessedInvoice } from "../invoices/store.js";
import { nullableUsage, type LocalRunMeasurement, type MeasurementIdentity, type LlmUsageMeasurement } from "../measurement/run.js";

const EXTRACTION_VERSION = "llm-first-import-v2-alias";
const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";

type Dependencies = { fetcher?: typeof fetch; now?: () => number; measurement?: LocalRunMeasurement; identity?: MeasurementIdentity };
type CallRecord = LlmUsageMeasurement;
type AttemptEvidence = { outcome: string; errorCode?: string; statusCode?: number; finishReason?: string | null;
  responseBody: string | null; usage: LlmUsageMeasurement; elapsedMs: number };
class LlmAttemptError extends Error {
  constructor(message: string, readonly attemptEvidence: AttemptEvidence) { super(message); }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SAFE_PREFLIGHT_CODES = new Set([
  "PRICING_CHECK_FAILED", "PINNED_STRUCTURED_PROVIDER_UNAVAILABLE", "PINNED_PROVIDER_CAPABILITIES_UNAVAILABLE",
  "REASONING_EFFORT_UNSUPPORTED",
]);

async function requestCompletion(messages: ReturnType<typeof createInvoiceMessages>, settings: ReturnType<typeof parseLlmRuntimeSettings>,
  apiKey: string, fetcher: typeof fetch, calls: CallRecord[], dependencies: Dependencies, attempt: number) {
  const now = dependencies.now ?? Date.now;
  const preflightStarted = now();
  let pricing: Awaited<ReturnType<typeof readPinnedProviderPricing>>;
  try {
    pricing = await readPinnedProviderPricing(settings.model, settings.provider, apiKey, fetcher);
    await dependencies.measurement?.record({ type: "provider_preflight", ...dependencies.identity, attempt,
      model: settings.model, provider: settings.provider, outcome: "success",
      elapsedMs: Math.max(0, now() - preflightStarted), promptPricePerToken: pricing.prompt,
      completionPricePerToken: pricing.completion, contextLength: pricing.contextLength,
      supportedParameters: pricing.supportedParameters });
  } catch (error) {
    await dependencies.measurement?.record({ type: "provider_preflight", ...dependencies.identity, attempt,
      model: settings.model, provider: settings.provider, outcome: "error",
      errorCode: error instanceof Error && SAFE_PREFLIGHT_CODES.has(error.message) ? error.message : "PROVIDER_PREFLIGHT_FAILED",
      elapsedMs: Math.max(0, now() - preflightStarted) });
    throw new Error(error instanceof Error && SAFE_PREFLIGHT_CODES.has(error.message) ? error.message : "PROVIDER_PREFLIGHT_FAILED");
  }
  const request = createOpenRouterRequest(messages, settings.model, settings.provider, pricing,
    settings.maxCompletionTokens, settings.reasoningEffort);
  const generationStarted = now();
  let response: Response;
  try {
    response = await fetcher(OPENROUTER_CHAT_URL, {
      method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(request), signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    const elapsedMs = Math.max(0, now() - generationStarted);
    const attemptEvidence: AttemptEvidence = { outcome: "network_error", errorCode: "LLM_NETWORK_ERROR",
      responseBody: null, usage: nullableUsage(null), elapsedMs };
    await dependencies.measurement?.record({ type: "llm_generation", ...dependencies.identity, attempt,
      model: settings.model, provider: settings.provider, outcome: "error", errorCode: "LLM_NETWORK_ERROR",
      elapsedMs, usage: nullableUsage(null) });
    throw new LlmAttemptError("LLM_NETWORK_ERROR", attemptEvidence);
  }
  let responseBody: string;
  try { responseBody = await response.text(); }
  catch {
    const elapsedMs = Math.max(0, now() - generationStarted);
    const attemptEvidence: AttemptEvidence = { outcome: "response_read_error", errorCode: "LLM_RESPONSE_INVALID",
      statusCode: response.status, responseBody: null, usage: nullableUsage(null), elapsedMs };
    await dependencies.measurement?.record({ type: "llm_generation", ...dependencies.identity, attempt,
      model: settings.model, provider: settings.provider, outcome: "error", errorCode: "LLM_RESPONSE_INVALID",
      statusCode: response.status, elapsedMs, usage: nullableUsage(null) });
    throw new LlmAttemptError("LLM_RESPONSE_INVALID", attemptEvidence);
  }
  if (!response.ok) {
    const elapsedMs = Math.max(0, now() - generationStarted);
    const attemptEvidence: AttemptEvidence = { outcome: "provider_error", errorCode: "LLM_REQUEST_FAILED",
      statusCode: response.status, responseBody, usage: nullableUsage(null), elapsedMs };
    await dependencies.measurement?.record({ type: "llm_generation", ...dependencies.identity, attempt,
      model: settings.model, provider: settings.provider, outcome: "error", errorCode: "LLM_REQUEST_FAILED",
      statusCode: response.status, elapsedMs, usage: nullableUsage(null) });
    throw new LlmAttemptError("LLM_REQUEST_FAILED", attemptEvidence);
  }
  let payload: unknown;
  try { payload = JSON.parse(responseBody) as unknown; }
  catch {
    const elapsedMs = Math.max(0, now() - generationStarted);
    const attemptEvidence: AttemptEvidence = { outcome: "malformed_response", errorCode: "LLM_RESPONSE_INVALID",
      statusCode: response.status, responseBody, usage: nullableUsage(null), elapsedMs };
    await dependencies.measurement?.record({ type: "llm_generation", ...dependencies.identity, attempt,
      model: settings.model, provider: settings.provider, outcome: "error", errorCode: "LLM_RESPONSE_INVALID",
      statusCode: response.status, elapsedMs, usage: nullableUsage(null) });
    throw new LlmAttemptError("LLM_RESPONSE_INVALID", attemptEvidence);
  }
  const responseUsage = object(payload) ? nullableUsage(payload.usage) : nullableUsage(null);
  calls.push(responseUsage);
  if (!object(payload) || !Array.isArray(payload.choices) || !payload.choices.length || !object(payload.choices[0])) {
    const elapsedMs = Math.max(0, now() - generationStarted);
    const attemptEvidence: AttemptEvidence = { outcome: "malformed_response", errorCode: "LLM_RESPONSE_INVALID",
      statusCode: response.status, responseBody, usage: responseUsage, elapsedMs };
    await dependencies.measurement?.record({ type: "llm_generation", ...dependencies.identity, attempt,
      model: settings.model, provider: settings.provider, outcome: "error", errorCode: "LLM_RESPONSE_INVALID",
      statusCode: response.status, elapsedMs, usage: responseUsage });
    throw new LlmAttemptError("LLM_RESPONSE_INVALID", attemptEvidence);
  }
  const choice = payload.choices[0];
  const generationOutcome = choice.finish_reason === "length" ? "truncated" : "response_received";
  const generationErrorCode = choice.finish_reason === "length" ? "LLM_RESPONSE_TRUNCATED" : undefined;
  const elapsedMs = Math.max(0, now() - generationStarted);
  const attemptEvidence: AttemptEvidence = { outcome: generationOutcome, ...(generationErrorCode ? { errorCode: generationErrorCode } : {}),
    finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : null,
    statusCode: response.status, responseBody, usage: responseUsage, elapsedMs };
  await dependencies.measurement?.record({ type: "llm_generation", ...dependencies.identity, attempt,
    model: settings.model, provider: settings.provider, outcome: generationOutcome,
    ...(generationErrorCode ? { errorCode: generationErrorCode } : {}), finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : null,
    statusCode: response.status, elapsedMs, usage: responseUsage });
  if (choice.finish_reason === "length") throw new LlmAttemptError("LLM_RESPONSE_TRUNCATED", attemptEvidence);
  if (!object(choice.message) || typeof choice.message.content !== "string") {
    throw new LlmAttemptError("LLM_RESPONSE_INVALID", { ...attemptEvidence, outcome: "malformed_response", errorCode: "LLM_RESPONSE_INVALID" });
  }
  return { content: choice.message.content, attemptEvidence };
}

function validationIssue(check: ReturnType<typeof validateLlmProposal>) {
  return check.issues.length ? check.issues : [{ field: "invoice", code: "INVOICE_REJECTED" }];
}

const REPAIRABLE_PROPOSAL_ERRORS = new Set([
  "STRUCTURED_RESPONSE_INVALID", "SOURCE_NOT_FOUND", "SOURCE_QUOTE_NOT_FOUND", "SOURCE_QUOTE_AMBIGUOUS",
]);

function proposalIssue(error: unknown) {
  const code = error instanceof Error ? error.message : "STRUCTURED_RESPONSE_INVALID";
  if (!REPAIRABLE_PROPOSAL_ERRORS.has(code)) throw error;
  return [{ field: error instanceof SourceQuoteResolutionError ? error.field ?? "invoice" : "invoice", code,
    ...(error instanceof SourceQuoteResolutionError ? { referenceKind: error.referenceKind, invalidAlias: error.invalidAlias } : {}) }];
}

function referencesFor(snapshot: PdfSourceSnapshot, candidate: ReturnType<typeof parseInvoiceProposal>) {
  const byId = new Map(snapshot.items.map(item => [item.sourceId, item]));
  return Object.entries(candidate.fields).flatMap(([field, proposal]) => {
    if (!proposal || !("valueRefs" in proposal)) return [];
    return (["value", "context"] as const).flatMap(kind => {
      const refs = kind === "value" ? proposal.valueRefs : proposal.contextRefs;
      return refs.map(ref => {
        const source = byId.get(ref.sourceId);
        if (!source) throw new Error("SOURCE_NOT_FOUND");
        const start = ref.start ?? 0; const end = ref.end ?? source.text.length;
        return { field, kind, sourceId: source.sourceId, page: source.page, start, end, text: source.text.slice(start, end) };
      });
    });
  });
}

export async function extractInvoiceWithLlm(bytes: Uint8Array, company: CompanyIdentity, dependencies: Dependencies = {}) {
  const fetcher = dependencies.fetcher ?? fetch;
  const started = dependencies.now?.() ?? Date.now();
  let snapshot: PdfSourceSnapshot;
  try { snapshot = await readPdfSnapshot(bytes); }
  catch { throw new Error("INVALID_PDF_CONTENT"); }
  const presence = ownCompanyPresence(snapshot, company.taxId);
  if (presence.code) {
    await dependencies.measurement?.recordPdfPreflightEvidence(dependencies.identity ?? {}, snapshot, presence.code);
    throw new Error(presence.code);
  }
  const settings = parseLlmRuntimeSettings(process.env);
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENROUTER_API_KEY_MISSING");
  const sourceReferenceContract = sourceAliasContract(snapshot);
  const calls: CallRecord[] = [];
  let candidate: ReturnType<typeof parseInvoiceProposal> | undefined;
  let check: ReturnType<typeof validateLlmProposal> | undefined;
  let repairIssues: readonly unknown[] | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const messages = createInvoiceMessages(snapshot,
      repairIssues ? { ...(candidate ? { candidate } : {}), issues: repairIssues } : undefined);
    const promptFingerprint = createHash("sha256").update(JSON.stringify(messages)).digest("hex");
    const processorFingerprint = createHash("sha256").update(JSON.stringify({ version: EXTRACTION_VERSION, schema: invoiceProposalSchema })).digest("hex");
    const saveAttempt = async (attemptEvidence: AttemptEvidence, details: Record<string, unknown> = {}) => {
      await dependencies.measurement?.recordLlmAttemptEvidence(dependencies.identity ?? {}, attempt + 1, {
        outcome: attemptEvidence.outcome, errorCode: attemptEvidence.errorCode ?? null,
        statusCode: attemptEvidence.statusCode ?? null, finishReason: attemptEvidence.finishReason ?? null,
        elapsedMs: attemptEvidence.elapsedMs, usage: attemptEvidence.usage,
        responseBody: attemptEvidence.responseBody,
        modelSettings: { model: settings.model, provider: settings.provider,
          maxCompletionTokens: settings.maxCompletionTokens, reasoningEffort: settings.reasoningEffort,
          zdr: true, providerFallbacks: false },
        processorVersion: EXTRACTION_VERSION, processorFingerprint, promptFingerprint,
        companyIdentity: company, pdfSnapshot: snapshot, sourceReferenceContract, modelInput: messages, ...details,
      });
    };
    let completion: Awaited<ReturnType<typeof requestCompletion>>;
    try { completion = await requestCompletion(messages, settings, apiKey, fetcher, calls, dependencies, attempt + 1); }
    catch (error) {
      if (error instanceof LlmAttemptError) {
        await saveAttempt(error.attemptEvidence, { modelResponseContent: null, candidate: null,
          validation: { outcome: "not_evaluated", issues: [{ code: error.attemptEvidence.errorCode ?? error.message }] } });
        if (error.message === "LLM_RESPONSE_INVALID") {
          await dependencies.measurement?.record({ type: "llm_validation", ...dependencies.identity, attempt: attempt + 1,
            outcome: "rejected", issueCodes: ["STRUCTURED_RESPONSE_INVALID"] });
        }
      }
      throw error;
    }
    const content = completion.content;
    try { candidate = parseInvoiceProposal(snapshot, content, sourceReferenceContract); }
    catch (error) {
      try { repairIssues = proposalIssue(error); }
      catch { throw new InvoiceValidationError([{ field: "invoice", code: "STRUCTURED_RESPONSE_INVALID" }]); }
      await saveAttempt(completion.attemptEvidence, { modelResponseContent: content, candidate: null,
        validation: { outcome: "rejected", issues: repairIssues } });
      await dependencies.measurement?.record({ type: "llm_validation", ...dependencies.identity, attempt: attempt + 1,
        outcome: "rejected", issueCodes: repairIssues.map(issue => typeof issue === "object" && issue && "code" in issue ? String(issue.code) : "STRUCTURED_RESPONSE_INVALID") });
      candidate = undefined;
      check = undefined;
      continue;
    }
    check = validateLlmProposal(snapshot, candidate, company);
    await saveAttempt(completion.attemptEvidence, { modelResponseContent: content, candidate,
      validation: { outcome: check.issues.length || check.roles.invoice.status !== "ACCEPTED" ? "rejected" : "accepted",
        issues: check.issues, values: check.values, roles: check.roles } });
    if (!check.issues.length && check.roles.invoice.status === "ACCEPTED") {
      await dependencies.measurement?.record({ type: "llm_validation", ...dependencies.identity, attempt: attempt + 1,
        outcome: "accepted", issueCodes: [] });
      break;
    }
    repairIssues = validationIssue(check);
    await dependencies.measurement?.record({ type: "llm_validation", ...dependencies.identity, attempt: attempt + 1,
      outcome: "rejected", issueCodes: repairIssues.map(issue => typeof issue === "object" && issue && "code" in issue ? String(issue.code) : "INVOICE_REJECTED") });
  }
  if (candidate && !candidate.fields.issuerTaxId?.value.trim()) throw new InvoiceValidationError(repairIssues ?? [], "ISSUER_TAX_ID_MISSING");
  if (!candidate || !check || check.issues.length || check.roles.invoice.status !== "ACCEPTED") {
    throw new InvoiceValidationError(repairIssues ?? []);
  }
  const extracted: Record<string, string> = {};
  for (const [field, proposal] of Object.entries(candidate.fields)) {
    if (proposal && "value" in proposal && "valueRefs" in proposal) extracted[field] = proposal.value;
  }
  const derived = check.roles.derived;
  if (!derived.direction.value || !derived.partner.value) throw new InvoiceValidationError(repairIssues ?? []);
  const fields = { ...extracted, direction: derived.direction.value, partner: derived.partner.value } as ProcessedInvoice["fields"];
  const total = Object.fromEntries((Object.keys(calls[0] ?? {}) as (keyof LlmUsageMeasurement)[]).map(key => [key,
    calls.every(call => call[key] !== null) ? calls.reduce((sum, call) => sum + (call[key] ?? 0), 0) : null])) as LlmUsageMeasurement;
  const elapsedMs = Math.max(0, (dependencies.now?.() ?? Date.now()) - started);
  const evidence = referencesFor(snapshot, candidate);
  const processing = { version: EXTRACTION_VERSION, model: settings.model, provider: settings.provider,
    pdfjsVersion: snapshot.pdfjsVersion, snapshotId: snapshot.snapshotId, promptSha256: createHash("sha256")
      .update(createInvoiceMessages(snapshot)[0].content).digest("hex"), calls: calls.length, usage: total, elapsedMs,
    sourceReferenceContract,
    sourceReferenceResolution: Object.fromEntries(Object.entries(check.values.fields).flatMap(([field, value]) =>
      value.referenceResolution ? [[field, value.referenceResolution]] : [])) };
  return { fields, evidence, processing };
}

export const importExtractionVersion = EXTRACTION_VERSION;
