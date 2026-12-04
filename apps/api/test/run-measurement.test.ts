import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalRunMeasurement, LocalRunMeasurement, measurementIsComplete, nullableUsage } from "../src/measurement/run.js";
import { fetchMnbRate } from "../src/rates/client.js";

const soap = (inner: string) => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><GetExchangeRatesResponse xmlns="http://www.mnb.hu/webservices/"><GetExchangeRatesResult>${inner.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</GetExchangeRatesResult></GetExchangeRatesResponse></s:Body></s:Envelope>`;

test("missing provider usage and cost stay unknown rather than becoming zero", () => {
  assert.deepEqual(nullableUsage(undefined), { promptTokens: null, completionTokens: null, reasoningTokens: null, costUsd: null });
  assert.deepEqual(nullableUsage({ prompt_tokens: 0, completion_tokens: 1, cost: 0 }),
    { promptTokens: 0, completionTokens: 1, reasoningTokens: null, costUsd: 0 });
});

test("documented measurement environment switch enables append-only run logging", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ledgerlens-measurement-env-"));
  try {
    assert.equal(createLocalRunMeasurement({}), undefined);
    const measurement = createLocalRunMeasurement({ LEDGERLENS_EVIDENCE_DIR: directory });
    assert.ok(measurement);
    assert.equal(await measurement.beginImport("synthetic-import", ["synthetic-file"]), true);
    assert.equal(await measurement.record({ type: "file_result", importId: "synthetic-import", fileId: "synthetic-file", status: "imported" }), true);
    assert.equal(await measurement.markComplete("synthetic-import"), true);
    const events = (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(measurementIsComplete(events), true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("completion marker is required and malformed or failed measurement cannot look complete", () => {
  assert.equal(measurementIsComplete([]), false);
  const started = { type: "run_started", runId: "run-1", importId: "import-1", expectedFileIds: ["file-1"], expectedFileCount: 1 };
  const result = { type: "file_result", runId: "run-1", importId: "import-1", fileId: "file-1", status: "imported" };
  const complete = { type: "run_complete", runId: "run-1", importId: "import-1", expectedFileIds: ["file-1"],
    expectedFileCount: 1, terminalFileCount: 1 };
  assert.equal(measurementIsComplete([result]), false);
  assert.equal(measurementIsComplete([{ ...complete, runId: "unrelated-run" }]), false);
  assert.equal(measurementIsComplete([started, result, complete]), true);
  assert.equal(measurementIsComplete([started, result, complete, { type: "llm_generation", runId: "other-run" }]), false);
  assert.equal(measurementIsComplete([started, result, { ...complete, importId: "other-import" }]), false);
  assert.equal(measurementIsComplete([{ ...started, expectedFileIds: [null] }, result, complete]), false);
  assert.equal(measurementIsComplete([started, result, { ...complete, expectedFileCount: 2, terminalFileCount: 2 }]), false);
  assert.equal(measurementIsComplete([started, result, complete, { ...complete }]), false);
  assert.equal(measurementIsComplete([started, result, complete, { type: "measurement_write_failure" }]), false);
  assert.equal(measurementIsComplete(["invalid"]), false);
});

test("MNB success and SOAP failure evidence are saved locally with safe event metadata", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ledgerlens-measurement-"));
  try {
    const measurement = new LocalRunMeasurement(directory, { runId: "synthetic-run" });
    const validInner = '<MNBExchangeRates><Day date="2026-01-16"><Rate curr="EUR" unit="1">400,00</Rate></Day></MNBExchangeRates>';
    const okFetcher: typeof fetch = async () => new Response(soap(validInner));
    await fetchMnbRate("EUR", "2026-01-16", okFetcher, event => measurement.recordMnb({ importId: "import-id", fileId: "file-id" }, event));
    const fault = '<s:Envelope><s:Body><s:Fault><faultstring>synthetic failure</faultstring></s:Fault></s:Body></s:Envelope>';
    const failedFetcher: typeof fetch = async () => new Response(fault, { status: 500 });
    await assert.rejects(fetchMnbRate("EUR", "2026-01-16", failedFetcher,
      event => measurement.recordMnb({ importId: "import-id", fileId: "failed-file-id" }, event)), /MNB_SOAP_FAULT/u);
    const events = (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(events.map(event => event.type), ["mnb_request", "mnb_request"]);
    assert.equal(events[0].outcome, "success");
    assert.equal(events[1].outcome, "error");
    const evidenceFiles = await readdir(join(directory, "mnb-responses"));
    assert.equal(evidenceFiles.length, 2);
    const evidenceBodies = await Promise.all(evidenceFiles.map(file => readFile(join(directory, "mnb-responses", file), "utf8")));
    assert.equal(evidenceBodies.some(body => body.includes("GetExchangeRatesResponse")), true);
    assert.equal(evidenceBodies.some(body => body.includes("synthetic failure")), true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("measurement write failures are visible, make completion impossible, and never throw", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ledgerlens-measurement-fail-"));
  const blockedPath = join(directory, "file-is-not-directory");
  await writeFile(blockedPath, "synthetic");
  let failures = 0;
  try {
    const measurement = new LocalRunMeasurement(blockedPath, { onFailure: () => { failures++; } });
    assert.equal(await measurement.beginImport("import-1", ["file-1"]), false);
    assert.equal(await measurement.record({ type: "llm_generation", outcome: "success" }), false);
    assert.equal(await measurement.markComplete("import-1"), false);
    assert.equal(measurement.incomplete, true);
    assert.equal(failures, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a short terminal-result set cannot produce a complete marker", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ledgerlens-measurement-short-"));
  let warnings = 0;
  try {
    const measurement = new LocalRunMeasurement(directory, { runId: "synthetic-run", onFailure: () => { warnings++; } });
    assert.equal(await measurement.beginImport("import-1", ["file-1", "file-2"]), true);
    await measurement.record({ type: "file_result", importId: "import-1", fileId: "file-1", status: "imported" });
    assert.equal(await measurement.markComplete("import-1"), false);
    assert.equal(measurement.incomplete, false);
    assert.equal(warnings, 0);
    const events = (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(events.some(event => event.type === "run_complete"), false);
    assert.equal(measurementIsComplete(events), false);
    await measurement.record({ type: "file_result", importId: "import-1", fileId: "file-2", status: "failed" });
    assert.equal(await measurement.markComplete("import-1"), true);
    assert.equal(await measurement.markComplete("import-1"), true);
    const completeEvents = (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(completeEvents.filter(event => event.type === "run_complete").length, 1);
    assert.equal(measurementIsComplete(completeEvents), true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("duplicate or foreign terminal outcomes invalidate the import-scoped measurement", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ledgerlens-measurement-identity-"));
  try {
    const measurement = new LocalRunMeasurement(directory, { onFailure: () => undefined });
    assert.equal(await measurement.beginImport("import-1", ["file-1"]), true);
    assert.equal(await measurement.record({ type: "file_result", importId: "import-1", fileId: "file-1", status: "imported" }), true);
    assert.equal(await measurement.record({ type: "llm_generation", importId: "import-1", fileId: "foreign-file", attempt: 1 }), false);
    assert.equal(await measurement.record({ type: "file_result", importId: "import-1", fileId: "file-1", status: "duplicate" }), false);
    assert.equal(await measurement.markComplete("import-1"), false);
    assert.equal(await measurement.markComplete("other-import"), false);
    const events = (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(events.filter(event => event.type === "run_complete").length, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
