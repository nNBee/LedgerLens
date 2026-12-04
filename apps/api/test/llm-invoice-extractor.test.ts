import { sourceAliasContract, aliasSourcePayload } from "../src/validation/source-aliases.js";
import assert from "node:assert/strict";
import test from "node:test";
import { pdfWithText } from "./pdf-fixture.js";
import { readPdfSnapshot } from "../src/pdf/source.js";
import { extractInvoiceWithLlm } from "../src/llm/extractor.js";
import { parseInvoiceProposal, validateLlmProposal } from "../src/llm/extraction-contract.js";
import { LocalRunMeasurement } from "../src/measurement/run.js";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const company = { companyName: "Our Org", taxId: "HU12345678" };
const fixturePdf = pdfWithText([
  [50, 760, "Invoice Number:"], [160, 760, "INV-1"],
  [50, 720, "Supplier"], [50, 700, "Our Org"], [50, 680, "VAT Number:"], [140, 680, "HU12345678"],
  [300, 720, "Bill To"], [300, 700, "Other Org"], [300, 680, "VAT Number:"], [390, 680, "HU87654321"],
  [50, 640, "Invoice date:"], [150, 640, "2026-03-01"],
  [50, 620, "Date of supply:"], [150, 620, "2026-03-02"],
  [50, 600, "Due date:"], [150, 600, "2026-04-01"],
  [50, 560, "Total due:"], [150, 560, "100.00"], [240, 560, "EUR"],
].map(([x, y, value]) => `BT /F1 12 Tf ${x} ${y} Td (${value}) Tj ET`).join("\n"));

function quote(snapshot: Awaited<ReturnType<typeof readPdfSnapshot>>, text: string, occurrence = 0) {
  const item = snapshot.items.filter(source => source.text === text)[occurrence];
  assert.ok(item, `synthetic source item not found: ${text}`);
  return { sourceId: item.sourceId, quote: item.text };
}

function modelResponse(snapshot: Awaited<ReturnType<typeof readPdfSnapshot>>) {
  const field = (value: string, source: string, contexts: string[] = [], occurrence = 0, contextOccurrences: number[] = []) => ({
    value, valueRefs: [quote(snapshot, source, occurrence)],
    contextRefs: contexts.map((text, index) => quote(snapshot, text, contextOccurrences[index] ?? 0)),
  });
  return JSON.stringify(aliasSourcePayload({ fields: {
    invoiceNumber: field("INV-1", "INV-1", ["Invoice Number:"]),
    issuerName: field("Our Org", "Our Org", ["Supplier"]),
    issuerTaxId: field("HU12345678", "HU12345678", ["Supplier", "VAT Number:"]),
    buyerName: field("Other Org", "Other Org", ["Bill To"]),
    buyerTaxId: field("HU87654321", "HU87654321", ["Bill To", "VAT Number:"], 0, [0, 1]),
    issueDate: field("2026-03-01", "2026-03-01", ["Invoice date:"]),
    performanceDate: field("2026-03-02", "2026-03-02", ["Date of supply:"]),
    dueDate: field("2026-04-01", "2026-04-01", ["Due date:"]),
    grossAmount: field("100.00", "100.00", ["Total due:"]),
    currency: field("EUR", "EUR", ["Total due:"]),
  } }, sourceAliasContract(snapshot)));
}

test("production import extractor accepts one mocked strict LLM response and preserves source evidence", async () => {
  const previous = Object.fromEntries(["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER",
    "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"].map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const snapshot = await readPdfSnapshot(fixturePdf);
  const content = modelResponse(snapshot);
  const requests: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input); requests.push(url);
    if (url.endsWith("/endpoints/zdr")) return Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure",
      tag: "azure", status: 0, supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] });
    const request = JSON.parse(String(init?.body));
    assert.equal(request.provider.zdr, true);
    assert.deepEqual(request.provider.only, ["azure"]);
    assert.equal(request.provider.allow_fallbacks, false);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }],
      usage: { prompt_tokens: 100, completion_tokens: 60, cost: 0.0001 } });
  };
  try {
    const result = await extractInvoiceWithLlm(fixturePdf, company, { fetcher });
    assert.equal(requests.filter(url => url.endsWith("/chat/completions")).length, 1);
    assert.equal(result.fields.direction, "outgoing");
    const processingCopy = JSON.parse(JSON.stringify(result.processing));
    const traced = processingCopy.sourceReferenceResolution.invoiceNumber.references;
    assert.equal(traced[0].origin.contract, "source_alias_v1");
    assert.equal(sourceAliasContract(snapshot).aliases[traced[0].origin.externalSourceId], traced[0].sourceId);
    assert.equal(traced[0].quote, "INV-1");
    assert.equal(traced[0].end - traced[0].start, traced[0].quote.length);
    assert.equal(processingCopy.sourceReferenceContract.version, "source_alias_v1");
    assert.equal(result.fields.partner, "Other Org");
    assert.equal(result.processing.calls, 1);
    assert.equal(result.processing.model, "openai/gpt-5-mini");
    assert.equal(result.evidence.some(item => item.text === "2026-03-02" && item.page === 1), true);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("instrumentation separates provider preflight, generation, and validation without changing the extraction result", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const directory = await mkdtemp(join(tmpdir(), "ledgerlens-llm-measurement-"));
  const blockedParent = await mkdtemp(join(tmpdir(), "ledgerlens-llm-measurement-blocked-"));
  const blockedPath = join(blockedParent, "not-a-directory");
  await writeFile(blockedPath, "synthetic");
  const snapshot = await readPdfSnapshot(fixturePdf);
  const content = modelResponse(snapshot);
  const fetcher: typeof fetch = async input => String(input).endsWith("/endpoints/zdr")
    ? Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure", tag: "azure", status: 0,
      supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] })
    : Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  try {
    const plain = await extractInvoiceWithLlm(fixturePdf, company, { fetcher });
    const measurement = new LocalRunMeasurement(directory, { runId: "synthetic-run" });
    const measured = await extractInvoiceWithLlm(fixturePdf, company, { fetcher, measurement,
      identity: { importId: "synthetic-import", fileId: "synthetic-file" } });
    let loggingWarnings = 0;
    const failedMeasurement = new LocalRunMeasurement(blockedPath, { onFailure: () => { loggingWarnings++; } });
    const measuredWithWriteFailure = await extractInvoiceWithLlm(fixturePdf, company, { fetcher, measurement: failedMeasurement });
    assert.deepEqual(measured.fields, plain.fields);
    assert.deepEqual(measuredWithWriteFailure.fields, plain.fields);
    assert.equal(failedMeasurement.incomplete, true);
    assert.equal(loggingWarnings, 1);
    assert.deepEqual(measured.evidence, plain.evidence);
    assert.deepEqual(measured.processing.usage, { promptTokens: null, completionTokens: null, reasoningTokens: null, costUsd: null });
    const events = (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(events.map(event => event.type), ["provider_preflight", "llm_generation", "llm_attempt_evidence", "llm_validation"]);
    assert.equal(events[0].outcome, "success");
    assert.equal(events[1].outcome, "response_received");
    assert.equal(events[1].usage.costUsd, null);
    assert.equal(events[3].outcome, "accepted");
    assert.equal(JSON.stringify(events).includes(content), false);
    const evidenceDirectory = join(directory, "llm-attempts");
    const [evidenceName] = await readdir(evidenceDirectory);
    const evidencePath = join(evidenceDirectory, evidenceName);
    const saved = JSON.parse(await readFile(evidencePath, "utf8"));
    assert.equal(saved.importId, "synthetic-import");
    assert.equal(saved.fileId, "synthetic-file");
    assert.equal(saved.attempt, 1);
    assert.equal(JSON.parse(saved.responseBody).choices[0].message.content, content);
    assert.equal(saved.modelInput[0].content.length > 0, true);
    assert.equal(saved.pdfSnapshot.snapshotId, snapshot.snapshotId);
    assert.equal(typeof saved.processorFingerprint, "string");
    assert.equal(typeof saved.promptFingerprint, "string");
    assert.equal("apiKey" in saved.modelSettings, false);
    assert.equal((await stat(evidencePath)).mode & 0o777, 0o600);
    const replayedCandidate = parseInvoiceProposal(saved.pdfSnapshot, saved.modelResponseContent, saved.sourceReferenceContract);
    const replayed = validateLlmProposal(saved.pdfSnapshot, replayedCandidate, saved.companyIdentity);
    assert.equal(replayed.roles.invoice.status, "ACCEPTED");
  } finally {
    await rm(directory, { recursive: true, force: true });
    await rm(blockedParent, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("a malformed source quote gets one concrete repair request and then accepts the corrected proposal", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const snapshot = await readPdfSnapshot(fixturePdf);
  const valid = modelResponse(snapshot);
  const invalidProposal = JSON.parse(valid);
  invalidProposal.fields.invoiceNumber.valueRefs[0].quote = "not present in source";
  const responses = [JSON.stringify(invalidProposal), valid];
  let chatCalls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/endpoints/zdr")) return Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure",
      tag: "azure", status: 0, supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] });
    const request = JSON.parse(String(init?.body));
    chatCalls++;
    if (chatCalls === 2) {
      const repair = JSON.parse(request.messages[1].content);
      assert.equal(repair.validationIssues[0].field, "invoiceNumber");
      assert.equal(repair.validationIssues[0].code, "SOURCE_QUOTE_NOT_FOUND");
      assert.equal(repair.previousProposal, null);
    }
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: responses.shift() } }],
      usage: { prompt_tokens: 100, completion_tokens: 60, cost: 0.0001 } });
  };
  try {
    const result = await extractInvoiceWithLlm(fixturePdf, company, { fetcher });
    assert.equal(result.fields.invoiceNumber, "INV-1");
    assert.equal(result.processing.calls, 2);
    assert.equal(chatCalls, 2);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("two malformed proposals stop after one repair and a following file can still be processed", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const snapshot = await readPdfSnapshot(fixturePdf);
  const valid = modelResponse(snapshot);
  const malformed = JSON.parse(valid);
  malformed.fields.invoiceNumber.valueRefs[0].quote = "still missing";
  const invalidContent = JSON.stringify(malformed);
  const responses = [invalidContent, invalidContent, valid];
  let chatCalls = 0;
  const fetcher: typeof fetch = async input => {
    const url = String(input);
    if (url.endsWith("/endpoints/zdr")) return Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure",
      tag: "azure", status: 0, supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] });
    chatCalls++;
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: responses.shift() } }],
      usage: { prompt_tokens: 100, completion_tokens: 60, cost: 0.0001 } });
  };
  try {
    const directory = await mkdtemp(join(tmpdir(), "ledgerlens-llm-rejected-"));
    const measurement = new LocalRunMeasurement(directory, { runId: "synthetic-run" });
    try {
      await assert.rejects(extractInvoiceWithLlm(fixturePdf, company, { fetcher, measurement,
        identity: { importId: "synthetic-import", fileId: "synthetic-file" } }), /LLM_VALIDATION_FAILED/u);
      const events = (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
      assert.equal(events.filter(event => event.type === "llm_generation").length, 2);
      assert.equal(events.filter(event => event.type === "llm_attempt_evidence").length, 2);
      assert.equal(events.filter(event => event.type === "llm_validation" && event.outcome === "rejected").length, 2);
      assert.equal(events.filter(event => event.type === "provider_preflight").length, 2);
      const artifacts = await Promise.all((await readdir(join(directory, "llm-attempts"))).map(name =>
        readFile(join(directory, "llm-attempts", name), "utf8").then(JSON.parse)));
      assert.deepEqual(artifacts.map(value => value.attempt).sort(), [1, 2]);
      assert.ok(artifacts.every(value => value.validation.outcome === "rejected" && value.responseBody.includes("still missing")));
    } finally { await rm(directory, { recursive: true, force: true }); }
    assert.equal(chatCalls, 2);
    const next = await extractInvoiceWithLlm(fixturePdf, company, { fetcher });
    assert.equal(next.fields.invoiceNumber, "INV-1");
    assert.equal(next.processing.calls, 1);
    assert.equal(chatCalls, 3);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("a truncated model response and its source package are retained locally without a repair call", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const directory = await mkdtemp(join(tmpdir(), "ledgerlens-llm-truncated-evidence-"));
  let chatCalls = 0;
  const rawResponse = JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "{\\\"fields\\\":" } }],
    usage: { prompt_tokens: 8, completion_tokens: 8192 } });
  const fetcher: typeof fetch = async input => String(input).endsWith("/endpoints/zdr")
    ? Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure", tag: "azure", status: 0,
      supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] })
    : (++chatCalls, new Response(rawResponse, { status: 200, headers: { "content-type": "application/json" } }));
  try {
    const measurement = new LocalRunMeasurement(directory, { runId: "synthetic-run" });
    await assert.rejects(extractInvoiceWithLlm(fixturePdf, company, { fetcher, measurement,
      identity: { importId: "synthetic-import", fileId: "synthetic-file" } }), /LLM_RESPONSE_TRUNCATED/u);
    assert.equal(chatCalls, 1);
    const [name] = await readdir(join(directory, "llm-attempts"));
    const saved = JSON.parse(await readFile(join(directory, "llm-attempts", name), "utf8"));
    assert.equal(saved.outcome, "truncated");
    assert.equal(saved.finishReason, "length");
    assert.equal(saved.responseBody, rawResponse);
    assert.equal(saved.candidate, null);
    assert.equal(saved.pdfSnapshot.snapshotId.length > 0, true);
    assert.equal(measurement.incomplete, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("a malformed provider response is retained as local evidence without storing request credentials", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const directory = await mkdtemp(join(tmpdir(), "ledgerlens-llm-malformed-evidence-"));
  const rawResponse = "{malformed provider JSON";
  let chatCalls = 0;
  const fetcher: typeof fetch = async input => String(input).endsWith("/endpoints/zdr")
    ? Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure", tag: "azure", status: 0,
      supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] })
    : (++chatCalls, new Response(rawResponse, { status: 200 }));
  try {
    const measurement = new LocalRunMeasurement(directory, { runId: "synthetic-run" });
    await assert.rejects(extractInvoiceWithLlm(fixturePdf, company, { fetcher, measurement,
      identity: { importId: "synthetic-import", fileId: "synthetic-file" } }), /LLM_RESPONSE_INVALID/u);
    assert.equal(chatCalls, 1);
    const [name] = await readdir(join(directory, "llm-attempts"));
    const saved = JSON.parse(await readFile(join(directory, "llm-attempts", name), "utf8"));
    assert.equal(saved.outcome, "malformed_response");
    assert.equal(saved.responseBody, rawResponse);
    assert.equal(saved.modelInput[0].content.length > 0, true);
    assert.equal(JSON.stringify(saved).includes("synthetic-test-key"), false);
    assert.equal(JSON.stringify(saved).includes("Authorization"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("a provider failure is not treated as a repairable proposal error", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  let chatCalls = 0;
  const fetcher: typeof fetch = async input => {
    if (String(input).endsWith("/endpoints/zdr")) return Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure",
      tag: "azure", status: 0, supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] });
    chatCalls++;
    return new Response("unavailable", { status: 503 });
  };
  try {
    const directory = await mkdtemp(join(tmpdir(), "ledgerlens-llm-provider-failure-"));
    const measurement = new LocalRunMeasurement(directory, { runId: "synthetic-run" });
    try {
      await assert.rejects(extractInvoiceWithLlm(fixturePdf, company, { fetcher, measurement }), /LLM_REQUEST_FAILED/u);
      const events = (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
      assert.deepEqual(events.map(event => event.type), ["provider_preflight", "llm_generation"]);
      assert.equal(events[0].outcome, "success");
      assert.equal(events[1].outcome, "error");
      assert.equal(events[1].usage.costUsd, null);
    } finally { await rm(directory, { recursive: true, force: true }); }
    assert.equal(chatCalls, 1);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("provider capability preflight failure is logged separately and starts no generation or repair", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const directory = await mkdtemp(join(tmpdir(), "ledgerlens-preflight-failure-"));
  let generations = 0;
  const fetcher: typeof fetch = async input => {
    if (String(input).endsWith("/endpoints/zdr")) return Response.json({ data: [] });
    generations++;
    return new Response("unexpected", { status: 500 });
  };
  try {
    const measurement = new LocalRunMeasurement(directory, { runId: "synthetic-run" });
    await assert.rejects(extractInvoiceWithLlm(fixturePdf, company, { fetcher, measurement }), /PINNED_STRUCTURED_PROVIDER_UNAVAILABLE/u);
    assert.equal(generations, 0);
    const events = (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(events.map(event => event.type), ["provider_preflight"]);
    assert.equal(events[0].outcome, "error");
    assert.equal(events[0].errorCode, "PINNED_STRUCTURED_PROVIDER_UNAVAILABLE");
  } finally {
    await rm(directory, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("unknown context alias gets exact field/reference feedback and one repair before acceptance", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const snapshot = await readPdfSnapshot(fixturePdf);
  const valid = modelResponse(snapshot);
  const invalidProposal = JSON.parse(valid);
  invalidProposal.fields.invoiceNumber.contextRefs[0].sourceId = "p1_i9999";
  const responses = [JSON.stringify(invalidProposal), valid];
  let chatCalls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/endpoints/zdr")) return Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure",
      tag: "azure", status: 0, supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] });
    const request = JSON.parse(String(init?.body));
    chatCalls++;
    if (chatCalls === 2) {
      const repair = JSON.parse(request.messages[1].content);
      assert.equal(repair.validationIssues[0].field, "invoiceNumber");
      assert.equal(repair.validationIssues[0].code, "SOURCE_NOT_FOUND");
      assert.equal(repair.validationIssues[0].referenceKind, "contextRefs");
      assert.equal(repair.validationIssues[0].invalidAlias, "p1_i9999");
      assert.equal(repair.previousProposal, null);
    }
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: responses.shift() } }],
      usage: { prompt_tokens: 100, completion_tokens: 60, cost: 0.0001 } });
  };
  try {
    const result = await extractInvoiceWithLlm(fixturePdf, company, { fetcher });
    assert.equal(result.fields.invoiceNumber, "INV-1");
    assert.equal(result.processing.calls, 2);
    assert.equal(chatCalls, 2);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("invoice-number label errors reach one corrective request without silently changing the value", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const snapshot = await readPdfSnapshot(fixturePdf);
  const valid = modelResponse(snapshot);
  const invalidProposal = JSON.parse(valid);
  invalidProposal.fields.invoiceNumber.value = "Invoice Number: INV-1";
  const responses = [JSON.stringify(invalidProposal), valid];
  let chatCalls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/endpoints/zdr")) return Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure",
      tag: "azure", status: 0, supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] });
    const request = JSON.parse(String(init?.body));
    chatCalls++;
    if (chatCalls === 2) {
      const repair = JSON.parse(request.messages[1].content);
      assert.equal(repair.validationIssues[0].field, "invoiceNumber");
      assert.ok(repair.validationIssues[0].codes.includes("INVOICE_NUMBER_CONTAINS_LABEL"));
      assert.equal(repair.previousProposal.invoiceNumber.value, "Invoice Number: INV-1");
    }
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: responses.shift() } }],
      usage: { prompt_tokens: 100, completion_tokens: 60, cost: 0.0001 } });
  };
  try {
    const result = await extractInvoiceWithLlm(fixturePdf, company, { fetcher });
    assert.equal(result.fields.invoiceNumber, "INV-1");
    assert.equal(result.processing.calls, 2);
    assert.equal(chatCalls, 2);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("two label-containing invoice-number proposals are rejected after two calls and a following file still succeeds", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const snapshot = await readPdfSnapshot(fixturePdf);
  const valid = modelResponse(snapshot);
  const malformed = JSON.parse(valid);
  malformed.fields.invoiceNumber.value = "Invoice Number: INV-1";
  const invalidContent = JSON.stringify(malformed);
  const responses = [invalidContent, invalidContent, valid];
  let chatCalls = 0;
  const fetcher: typeof fetch = async input => {
    const url = String(input);
    if (url.endsWith("/endpoints/zdr")) return Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure",
      tag: "azure", status: 0, supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] });
    chatCalls++;
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: responses.shift() } }],
      usage: { prompt_tokens: 100, completion_tokens: 60, cost: 0.0001 } });
  };
  try {
    const directory = await mkdtemp(join(tmpdir(), "ledgerlens-llm-rejected-"));
    const measurement = new LocalRunMeasurement(directory, { runId: "synthetic-run" });
    try {
      await assert.rejects(extractInvoiceWithLlm(fixturePdf, company, { fetcher, measurement,
        identity: { importId: "synthetic-import", fileId: "synthetic-file" } }), /LLM_VALIDATION_FAILED/u);
      const events = (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
      assert.equal(events.filter(event => event.type === "llm_generation").length, 2);
      assert.equal(events.filter(event => event.type === "llm_attempt_evidence").length, 2);
      assert.equal(events.filter(event => event.type === "llm_validation" && event.outcome === "rejected").length, 2);
      assert.equal(events.filter(event => event.type === "provider_preflight").length, 2);
      const artifacts = await Promise.all((await readdir(join(directory, "llm-attempts"))).map(name =>
        readFile(join(directory, "llm-attempts", name), "utf8").then(JSON.parse)));
      assert.deepEqual(artifacts.map(value => value.attempt).sort(), [1, 2]);
      assert.ok(artifacts.every(value => value.validation.outcome === "rejected" && value.responseBody.includes("Invoice Number: INV-1")));
    } finally { await rm(directory, { recursive: true, force: true }); }
    assert.equal(chatCalls, 2);
    const next = await extractInvoiceWithLlm(fixturePdf, company, { fetcher });
    assert.equal(next.fields.invoiceNumber, "INV-1");
    assert.equal(next.processing.calls, 1);
    assert.equal(chatCalls, 3);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("one repair receives all scalar reference problems with exact provenance; two invalid replies never cause a third call", async () => {
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const snapshot = await readPdfSnapshot(fixturePdf);
  const proposal = JSON.parse(modelResponse(snapshot));
  proposal.fields.issueDate.valueRefs.unshift(proposal.fields.dueDate.contextRefs[0]);
  proposal.fields.currency.valueRefs.push(proposal.fields.issuerName.valueRefs[0]);
  let calls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/endpoints/zdr")) return Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure",
      tag: "azure", status: 0, supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] });
    calls++;
    if (calls === 2) {
      const repair = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
      const issues = repair.validationIssues;
      const date = issues.find((issue: {field: string}) => issue.field === "issueDate");
      const currency = issues.find((issue: {field: string}) => issue.field === "currency");
      assert.ok(date.codes.includes("FOREIGN_VALUE_REFERENCE_LABEL"));
      assert.equal(date.referenceProblems.references[0].origin.externalSourceId, proposal.fields.issueDate.valueRefs[0].sourceId);
      assert.equal(date.referenceProblems.references[0].origin.quote, "Due date:");
      assert.equal(date.referenceProblems.references[0].issue, "FOREIGN_VALUE_REFERENCE_LABEL");
      assert.equal(date.referenceProblems.references[0].referenceKind, "valueRefs");
      assert.equal(currency.referenceProblems.references.filter((ref: {referenceKind: string})=>ref.referenceKind === "valueRefs").length, 2);
    }
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(proposal) } }] });
  };
  try {
    await assert.rejects(extractInvoiceWithLlm(fixturePdf, company, { fetcher }), /LLM_VALIDATION_FAILED/);
    assert.equal(calls, 2);
  } finally {
    for (const [key,value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test("final rejection exposes all final-attempt field issues only and keeps the two-call limit", async () => {
  const { InvoiceValidationError } = await import("../src/validation/file-errors.js");
  const keys = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_PROVIDER", "OPENROUTER_MAX_COMPLETION_TOKENS", "OPENROUTER_REASONING_EFFORT"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENROUTER_API_KEY: "synthetic-test-key", OPENROUTER_MODEL: "openai/gpt-5-mini",
    OPENROUTER_PROVIDER: "azure", OPENROUTER_MAX_COMPLETION_TOKENS: "8192", OPENROUTER_REASONING_EFFORT: "low" });
  const snapshot = await readPdfSnapshot(fixturePdf);
  const first = JSON.parse(modelResponse(snapshot)); first.fields.issuerName.value = "Wrong Org";
  const final = JSON.parse(modelResponse(snapshot));
  final.fields.invoiceNumber.value = "WRONG-1"; final.fields.dueDate.value = "2026-04-02";
  let calls = 0;
  const fetcher: typeof fetch = async input => {
    if (String(input).endsWith("/endpoints/zdr")) return Response.json({ data: [{ model_id: "openai/gpt-5-mini", provider_name: "Azure",
      tag: "azure", status: 0, supported_parameters: ["response_format", "structured_outputs", "max_completion_tokens", "reasoning_effort"],
      pricing: { prompt: "0.00000025", completion: "0.000002" }, context_length: 32768, max_completion_tokens: 8192 }] });
    calls++;
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(calls === 1 ? first : final) } }] });
  };
  try {
    await assert.rejects(extractInvoiceWithLlm(fixturePdf, company, { fetcher }), error => {
      assert.ok(error instanceof InvoiceValidationError);
      assert.ok(error.details.some(d => d.field === "invoiceNumber" && d.code === "VALUE_MISMATCH"));
      assert.ok(error.details.some(d => d.field === "dueDate" && d.code === "VALUE_MISMATCH"));
      assert.ok(!error.details.some(d => d.field === "issuerName"));
      assert.ok(error.details.every(d => Object.keys(d).length === 2));
      return true;
    });
    assert.equal(calls, 2);
  } finally { for (const [key,value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});

test("PDF preflight rejects missing own tax and unreadable text with zero external calls and preserves evidence", async () => {
  const { createHash } = await import("node:crypto");
  const dir=await mkdtemp(join(tmpdir(),"ledgerlens-preflight-"));
  let calls=0;
  const fetcher:typeof fetch=async()=>{calls++;throw new Error("Unexpected external call");};
  try {
    for(const [index,part,code] of [
      [0,"BT /F1 12 Tf 50 700 Td (Other company HU87654321) Tj ET","OWN_COMPANY_TAX_ID_NOT_FOUND"],
      [1,"","PDF_TEXT_UNREADABLE"],
    ] as const){
      const measurement=new LocalRunMeasurement(join(dir,String(index)),{runId:`run-${index}`});
      await assert.rejects(extractInvoiceWithLlm(pdfWithText(part),company,{fetcher,measurement,
        identity:{importId:"synthetic-import",fileId:"synthetic-file"}}),new RegExp(code));
      const events=(await readFile(join(dir,String(index),"events.jsonl"),"utf8")).trim().split("\n").map(line=>JSON.parse(line));
      assert.equal(events.length,1);assert.equal(events[0].type,"pdf_preflight_evidence");
      const evidence=await readFile(join(dir,String(index),events[0].file));
      assert.equal(createHash("sha256").update(evidence).digest("hex"),events[0].sha256);
      assert.ok(JSON.parse(evidence.toString()).pdfSnapshot);
      assert.equal((await stat(join(dir,String(index),events[0].file))).mode & 0o777,0o600);
    }
    assert.equal(calls,0);
    const blocked=join(dir,"blocked");await writeFile(blocked,"synthetic");
    const measurement=new LocalRunMeasurement(blocked,{onFailure:()=>undefined});
    await assert.rejects(extractInvoiceWithLlm(pdfWithText(""),company,{fetcher,measurement,
      identity:{importId:"synthetic-import",fileId:"synthetic-file"}}),/PDF_TEXT_UNREADABLE/);
    assert.equal(measurement.incomplete,true);assert.equal(calls,0);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("normal mixed import isolates PDF preflight failures and preserves early hash duplicates", async () => {
  const { DatabaseSync }=await import("node:sqlite");
  const { createApp }=await import("../src/app.js");
  const keys=["OPENROUTER_API_KEY","OPENROUTER_MODEL","OPENROUTER_PROVIDER","OPENROUTER_MAX_COMPLETION_TOKENS","OPENROUTER_REASONING_EFFORT"];
  const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  Object.assign(process.env,{OPENROUTER_API_KEY:"synthetic-key",OPENROUTER_MODEL:"openai/gpt-5-mini",OPENROUTER_PROVIDER:"azure",OPENROUTER_MAX_COMPLETION_TOKENS:"8192",OPENROUTER_REASONING_EFFORT:"low"});
  const dir=await mkdtemp(join(tmpdir(),"ledgerlens-preflight-mixed-"));const db=new DatabaseSync(":memory:");
  const snapshot=await readPdfSnapshot(fixturePdf);let metadata=0,generations=0,mnb=0;
  const llmFetcher:typeof fetch=async input=>{
    if(String(input).endsWith("/endpoints/zdr")){metadata++;return Response.json({data:[{model_id:"openai/gpt-5-mini",provider_name:"Azure",tag:"azure",status:0,
      supported_parameters:["response_format","structured_outputs","max_completion_tokens","reasoning_effort"],pricing:{prompt:"0.00000025",completion:"0.000002"},context_length:32768,max_completion_tokens:8192}]});}
    generations++;return Response.json({choices:[{finish_reason:"stop",message:{content:modelResponse(snapshot)}}]});
  };
  const mnbFetcher:typeof fetch=async()=>{
    mnb++;const inner='<MNBExchangeRates><Day date="2026-03-02"><Rate curr="EUR" unit="1">375,50</Rate></Day></MNBExchangeRates>'.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
    return new Response(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><GetExchangeRatesResponse><GetExchangeRatesResult>${inner}</GetExchangeRatesResult></GetExchangeRatesResponse></s:Body></s:Envelope>`);
  };
  const app=createApp(db,undefined,{stagingDir:dir,company,llmFetcher,mnbFetcher});
  const submit=async(bytes:Buffer[])=>{
    const boundary="synthetic-preflight";const chunks:Buffer[]=[];
    for(const [i,data] of bytes.entries())chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="synthetic-${i}.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),data,Buffer.from("\r\n"));
    chunks.push(Buffer.from(`--${boundary}--\r\n`));
    return app.inject({method:"POST",url:"/api/imports",headers:{"content-type":`multipart/form-data; boundary=${boundary}`},payload:Buffer.concat(chunks)});
  };
  const terminal=async(id:string)=>{
    const deadline=Date.now()+5000;
    while(Date.now()<deadline){const value=(await app.inject({url:`/api/imports/${id}`})).json();
      if(value.status==="completed"||value.status==="completed_with_errors")return value;
      await new Promise(resolve=>setTimeout(resolve,5));}
    throw new Error("Import timeout");
  };
  try{
    const missing=pdfWithText("BT /F1 12 Tf 50 700 Td (Unrelated company HU87654321) Tj ET");
    let response=await submit([missing,pdfWithText("")]);assert.equal(response.statusCode,202);
    let result=await terminal(response.json().importId);
    assert.deepEqual(result.files.map((f:{error:{code:string}})=>f.error.code),["OWN_COMPANY_TAX_ID_NOT_FOUND","PDF_TEXT_UNREADABLE"]);
    assert.deepEqual([metadata,generations,mnb],[0,0,0]);
    response=await submit([missing,fixturePdf]);result=await terminal(response.json().importId);
    assert.deepEqual(result.files.map((f:{status:string})=>f.status),["failed","imported"]);
    assert.deepEqual([metadata,generations,mnb],[1,1,1]);
    response=await submit([fixturePdf]);result=await terminal(response.json().importId);
    assert.equal(result.files[0].status,"duplicate");assert.deepEqual([metadata,generations,mnb],[1,1,1]);
  }finally{await app.close();db.close();await rm(dir,{recursive:true,force:true});
    for(const[key,value]of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
