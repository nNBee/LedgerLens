import assert from "node:assert/strict";
import { get as httpGet } from "node:http";
import { mkdtemp, rm, writeFile, access, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import type { ProcessedInvoice } from "../src/invoices/store.js";
import { createApp } from "../src/app.js";
import { createImport, getImport, normalizeInvoiceNumber, issuerIdentityKey, recoverImportQueue } from "../src/imports/store.js";
import type { ImportWorkerOptions } from "../src/imports/worker.js";
import { ImportWorker } from "../src/imports/worker.js";
import { prepareValidatedInvoice } from "../src/invoices/processing.js";
import { LocalRunMeasurement } from "../src/measurement/run.js";
import { readFile } from "node:fs/promises";

const temporary: string[] = [];
const databases: DatabaseSync[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) { try { db.close(); } catch { /* already closed by shutdown tests */ } }
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function directory() {
  const path = await mkdtemp(join(tmpdir(), "ledgerlens-imports-"));
  temporary.push(path);
  return path;
}

function openDatabase() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  return db;
}

function invoiceFields(overrides: Partial<ProcessedInvoice["fields"]> = {}): ProcessedInvoice["fields"] {
  return {
    invoiceNumber: "INV-0007", issuerName: "Issuer Ltd", issuerTaxId: "12345678-1-12",
    buyerName: "Buyer Ltd", buyerTaxId: "HU87654321", issueDate: "2026-01-10", performanceDate: "2026-01-10",
    dueDate: "2026-02-10", grossAmount: "100.00", currency: "HUF", direction: "outgoing", partner: "Buyer Ltd",
    ...overrides,
  };
}

function processed(fields: ProcessedInvoice["fields"]): ProcessedInvoice {
  return { fields, rate: null, unit: null, effectiveRateDate: null, performanceDate: fields.performanceDate,
    currency: fields.currency, grossHuf: "100", reportingMonth: fields.dueDate.slice(0, 7) };
}

type InjectFile = { bytes: Buffer; filename?: string; field?: string };
function multipart(files: InjectFile[], boundary = "t07-boundary") {
  const chunks: Buffer[] = [];
  for (const file of files) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field ?? "files"}"; filename="${file.filename ?? "invoice.pdf"}"\r\nContent-Type: application/pdf\r\n\r\n`));
    chunks.push(file.bytes, Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { boundary, payload: Buffer.concat(chunks) };
}
const pdf = (label: string) => Buffer.from(`%PDF-${label}`);

async function waitForTerminal(app: ReturnType<typeof createApp>, importId: string) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const response = await app.inject({ method: "GET", url: `/api/imports/${importId}` });
    assert.equal(response.statusCode, 200);
    const value = response.json() as { status: string };
    if (value.status === "completed" || value.status === "completed_with_errors") return response.json();
    await new Promise(resolveWait => setTimeout(resolveWait, 10));
  }
  throw new Error("Import did not reach a terminal state");
}

async function withTimeout<T>(value: Promise<T>, message: string, timeoutMs = 8_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([value, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

async function waitForCondition(condition: () => boolean, message: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise(resolveWait => setTimeout(resolveWait, 10));
  }
}

async function submit(app: ReturnType<typeof createApp>, files: InjectFile[], contentLength?: string) {
  const body = multipart(files);
  return app.inject({ method: "POST", url: "/api/imports", headers: {
    "content-type": `multipart/form-data; boundary=${body.boundary}`,
    ...(contentLength ? { "content-length": contentLength } : {}),
  }, payload: body.payload });
}

function makeApp(db: DatabaseSync, stagingDir: string, overrides: {
  extractor?: ImportWorkerOptions["extractor"]; prepare?: ImportWorkerOptions["prepare"];
  mnbFetcher?: ImportWorkerOptions["mnbFetcher"];
  measurement?: ImportWorkerOptions["measurement"];
} = {}) {
  let extractionCalls = 0;
  let conversionCalls = 0;
  const extractor: NonNullable<ImportWorkerOptions["extractor"]> = overrides.extractor ?? (async bytes => {
    extractionCalls++;
    const content = Buffer.from(bytes);
    if (content.includes(Buffer.from("BAD"))) throw new Error("LLM_VALIDATION_FAILED");
    const gross = content.includes(Buffer.from("DIFFERENT")) ? "101.00" : "100.00";
    return { fields: invoiceFields({ grossAmount: gross }), evidence: [{ page: 1, sourceId: "synthetic-source", text: "synthetic" }],
      processing: { model: "mock/model", provider: "mock", version: "test" } };
  });
  const prepare: NonNullable<ImportWorkerOptions["prepare"]> = overrides.prepare ?? (async (_db, fields) => {
    conversionCalls++;
    return processed(fields);
  });
  const app = createApp(db, undefined, {
    stagingDir, company: { companyName: "Our Company", taxId: "12345678-1-12" }, extractor, prepare,
    ...(overrides.mnbFetcher ? { mnbFetcher: overrides.mnbFetcher } : {}),
    ...(overrides.measurement ? { measurement: overrides.measurement } : {}),
  });
  return { app, getExtractionCalls: () => extractionCalls, getConversionCalls: () => conversionCalls };
}

test("import measurement records per-file terminal outcomes without names or changing processing", async () => {
  const db = openDatabase(); const dir = await directory();
  const measurementDirectory = join(dir, "measurement");
  const measurement = new LocalRunMeasurement(measurementDirectory, { runId: "synthetic-run" });
  const counters = makeApp(db, join(dir, "staging"), { measurement });
  const response = await submit(counters.app, [
    { bytes: pdf("measured-ok"), filename: "private-name-a.pdf" },
    { bytes: Buffer.from("not a pdf"), filename: "private-name-b.pdf" },
  ]);
  const result = await waitForTerminal(counters.app, response.json().importId);
  assert.deepEqual(result.files.map((file: { status: string }) => file.status).sort(), ["failed", "imported"]);
  // Durable terminal status precedes optional async log writes. Close drains the actual worker promises.
  await withTimeout(counters.app.close(), "Measurement worker did not drain");
  const events = (await readFile(join(measurementDirectory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(events.filter(event => event.type === "file_result").map(event => event.status).sort(), ["failed", "imported"]);
  assert.equal(events.some(event => event.type === "run_complete" && event.importId === response.json().importId), true);
  assert.equal(events.filter(event => event.type === "run_complete").length, 1);
  assert.equal(events.every(event => event.runId === measurement.runId), true);
  assert.equal((await import("../src/measurement/run.js")).measurementIsComplete(events), true);
  assert.equal(JSON.stringify(events).includes("private-name"), false);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM invoices").get()?.count, 1);
  await counters.app.close();
});

test("measurement write failure leaves a mixed import incomplete without changing its business outcomes", async () => {
  const db = openDatabase(); const dir = await directory();
  const measurementDirectory = join(dir, "measurement");
  const blockedDirectory = join(dir, "not-a-directory");
  await writeFile(blockedDirectory, "synthetic");
  const measurement = new LocalRunMeasurement(measurementDirectory, { runId: "synthetic-run", onFailure: () => undefined });
  const record = measurement.record.bind(measurement);
  let forcedWriteFailure = false;
  measurement.record = async event => {
    if (event.type === "file_result" && !forcedWriteFailure) {
      forcedWriteFailure = true;
      Reflect.set(measurement, "directory", blockedDirectory);
    }
    return record(event);
  };
  const counters = makeApp(db, join(dir, "staging"), { measurement });
  try {
    const response = await submit(counters.app, [{ bytes: pdf("measured-ok") }, { bytes: Buffer.from("not a pdf") }]);
    const result = await waitForTerminal(counters.app, response.json().importId);
    assert.deepEqual(result.files.map((file: { status: string }) => file.status).sort(), ["failed", "imported"]);
    await withTimeout(counters.app.close(), "Measurement worker did not drain");
    assert.equal(measurement.incomplete, true);
    const events = (await readFile(join(measurementDirectory, "events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(events.some(event => event.type === "run_complete"), false);
    assert.equal((await import("../src/measurement/run.js")).measurementIsComplete(events), false);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM invoices").get()?.count, 1);
  } finally { await counters.app.close(); }
});

test("import API accepts one request with 100 files and returns a durable status for each", async () => {
  const db = openDatabase(); const dir = await directory(); const { app } = makeApp(db, dir);
  const response = await submit(app, Array.from({ length: 100 }, (_, index) => ({ bytes: pdf("bulk"), filename: `f${index}.pdf` })));
  assert.equal(response.statusCode, 202);
  assert.equal(response.json().files.length, 100);
  assert.equal(response.json().status, "queued");
  const result = await waitForTerminal(app, response.json().importId);
  assert.equal(result.files.length, 100);
  assert.equal(result.files[0].filename, "f0.pdf");
  assert.equal(result.files[99].filename, "f99.pdf");
  assert.equal(result.files.filter((file: { status: string }) => file.status === "imported").length, 1);
  assert.equal(result.files.filter((file: { status: string }) => file.status === "duplicate").length, 99);
  await app.close();
});

test("parallel byte-identical files make one extraction and one conversion", async () => {
  const db = openDatabase(); const dir = await directory(); const counters = makeApp(db, dir);
  const response = await submit(counters.app, [{ bytes: pdf("same") }, { bytes: pdf("same") }]);
  assert.equal(response.statusCode, 202);
  const result = await waitForTerminal(counters.app, response.json().importId);
  assert.deepEqual(result.files.map((file: { status: string }) => file.status).sort(), ["duplicate", "imported"]);
  assert.equal(counters.getExtractionCalls(), 1);
  assert.equal(counters.getConversionCalls(), 1);
  await counters.app.close();
});

test("a successful file hash is reused on a later upload without extraction or MNB work", async () => {
  const db = openDatabase(); const dir = await directory(); const counters = makeApp(db, dir);
  const first = await submit(counters.app, [{ bytes: pdf("repeat") }]);
  await waitForTerminal(counters.app, first.json().importId);
  const second = await submit(counters.app, [{ bytes: pdf("repeat") }]);
  const result = await waitForTerminal(counters.app, second.json().importId);
  assert.equal(result.files[0].status, "duplicate");
  assert.equal(result.files[0].duplicateReason, "content_hash");
  assert.equal(counters.getExtractionCalls(), 1);
  assert.equal(counters.getConversionCalls(), 1);
  await counters.app.close();
});

test("a different PDF for an unchanged invoice is duplicate before conversion", async () => {
  const db = openDatabase(); const dir = await directory(); const counters = makeApp(db, dir);
  const first = await submit(counters.app, [{ bytes: pdf("first") }]);
  await waitForTerminal(counters.app, first.json().importId);
  const second = await submit(counters.app, [{ bytes: pdf("second") }]);
  const result = await waitForTerminal(counters.app, second.json().importId);
  assert.equal(result.files[0].status, "duplicate");
  assert.equal(result.files[0].duplicateReason, "invoice_identity");
  assert.equal(counters.getExtractionCalls(), 2);
  assert.equal(counters.getConversionCalls(), 1);
  const repeated = await submit(counters.app, [{ bytes: pdf("second") }]);
  const repeatedResult = await waitForTerminal(counters.app, repeated.json().importId);
  assert.equal(repeatedResult.files[0].status, "duplicate");
  assert.equal(repeatedResult.files[0].duplicateReason, "content_hash");
  assert.equal(counters.getExtractionCalls(), 2);
  assert.equal(counters.getConversionCalls(), 1);
  await counters.app.close();
});

test("same identity with changed business data conflicts and leaves the prior invoice unchanged", async () => {
  const db = openDatabase(); const dir = await directory(); const counters = makeApp(db, dir);
  const first = await submit(counters.app, [{ bytes: pdf("first") }]);
  await waitForTerminal(counters.app, first.json().importId);
  const before = db.prepare("SELECT id,payload FROM invoices").get();
  const second = await submit(counters.app, [{ bytes: pdf("DIFFERENT") }]);
  const result = await waitForTerminal(counters.app, second.json().importId);
  const after = db.prepare("SELECT id,payload FROM invoices").get();
  assert.equal(result.files[0].status, "conflict");
  assert.equal(result.files[0].error.code, "INVOICE_IDENTITY_CONFLICT");
  assert.deepEqual(after, before);
  assert.equal(counters.getConversionCalls(), 1);
  await counters.app.close();
});

test("different PDFs racing on one invoice identity produce one stored invoice", async () => {
  const db = openDatabase(); const dir = await directory();
  let conversions = 0; let release!: () => void;
  const bothPreparing = new Promise<void>(resolve => { release = resolve; });
  const prepare: NonNullable<ImportWorkerOptions["prepare"]> = async (_db, fields) => {
    conversions++;
    if (conversions === 2) release();
    await bothPreparing;
    return processed(fields);
  };
  const counters = makeApp(db, dir, { prepare });
  const response = await submit(counters.app, [{ bytes: pdf("race-1") }, { bytes: pdf("race-2") }]);
  const result = await waitForTerminal(counters.app, response.json().importId);
  assert.deepEqual(result.files.map((file: { status: string }) => file.status).sort(), ["duplicate", "imported"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM invoices").get()?.count, 1);
  await counters.app.close();
});

test("worker never processes more than two files concurrently", async () => {
  const db = openDatabase(); const dir = await directory();
  let active = 0; let maximum = 0;
  const extractor: NonNullable<ImportWorkerOptions["extractor"]> = async () => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolveWait => setTimeout(resolveWait, 25));
    active--;
    return { fields: invoiceFields(), evidence: [], processing: { version: "mock" } };
  };
  const counters = makeApp(db, dir, { extractor });
  const response = await submit(counters.app, Array.from({ length: 6 }, (_, index) => ({ bytes: pdf(`parallel-${index}`) })));
  const result = await waitForTerminal(counters.app, response.json().importId);
  assert.equal(result.files.length, 6);
  assert.ok(maximum <= 2);
  assert.equal(maximum, 2);
  await counters.app.close();
});

test("accepted LLM fields flow through the T06 conversion cache into the atomic imported result", async () => {
  const db = openDatabase(); const dir = await directory();
  let mnbCalls = 0;
  const inner = `<MNBExchangeRates><Day date="2026-01-30"><Rate curr="EUR" unit="100">375,50</Rate></Day></MNBExchangeRates>`
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const mnbFetcher: typeof fetch = async () => {
    mnbCalls++;
    return new Response(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><GetExchangeRatesResponse xmlns="http://www.mnb.hu/webservices/"><GetExchangeRatesResult>${inner}</GetExchangeRatesResult></GetExchangeRatesResponse></s:Body></s:Envelope>`);
  };
  const app = createApp(db, undefined, {
    stagingDir: dir, company: { companyName: "Our Company", taxId: "12345678-1-12" }, mnbFetcher,
    extractor: async () => ({ fields: invoiceFields({ currency: "EUR", performanceDate: "2026-01-30", dueDate: "2026-03-05" }),
      evidence: [{ field: "grossAmount", kind: "value", sourceId: "synthetic", page: 1, start: 0, end: 6, text: "100.00" }],
      processing: { model: "mock/model", provider: "mock", version: "test" } }),
    prepare: prepareValidatedInvoice,
  });
  const response = await submit(app, [{ bytes: pdf("convert") }]);
  const result = await waitForTerminal(app, response.json().importId);
  assert.equal(result.files[0].status, "imported");
  assert.equal(mnbCalls, 1);
  const stored = db.prepare("SELECT payload FROM invoices WHERE id=?").get(result.files[0].invoiceId)?.payload;
  assert.equal(typeof stored, "string");
  const payload = JSON.parse(stored as string);
  assert.equal(payload.grossHuf, "376");
  assert.equal(payload.reportingMonth, "2026-03");
  assert.equal(payload.evidence[0].sourceId, "synthetic");
  assert.equal(payload.processing.model, "mock/model");
  for (let attempt = 0; attempt < 50 && (await readdir(dir)).length; attempt++) {
    await new Promise(resolveWait => setTimeout(resolveWait, 10));
  }
  assert.deepEqual(await readdir(dir), []);
  await app.close();
});

test("one failed file does not cancel another and import state reports errors", async () => {
  const db = openDatabase(); const dir = await directory(); const counters = makeApp(db, dir);
  const response = await submit(counters.app, [{ bytes: pdf("BAD") }, { bytes: pdf("good") }]);
  const result = await waitForTerminal(counters.app, response.json().importId);
  assert.equal(result.status, "completed_with_errors");
  assert.deepEqual(result.files.map((file: { status: string }) => file.status).sort(), ["failed", "imported"]);
  assert.equal(result.files.find((file: { status: string }) => file.status === "failed").error.code, "INVOICE_VALIDATION_FAILED");
  await counters.app.close();
});

test("an MNB SOAP failure affects only its file and leaves the API healthy for another import", async () => {
  const db = openDatabase(); const dir = await directory();
  let mnbCalls = 0;
  const mnbFetcher: typeof fetch = async (_input, init) => {
    mnbCalls++;
    const body = String(init?.body ?? "");
    assert.match(body, /GetExchangeRates/u);
    if (body.includes("EUR")) {
      return new Response("<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><s:Fault/></s:Body></s:Envelope>");
    }
    const inner = "<MNBExchangeRates><Day date=\"2026-01-10\"><Rate curr=\"USD\" unit=\"1\">350,00</Rate></Day></MNBExchangeRates>"
      .replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return new Response(`<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><GetExchangeRatesResponse xmlns=\"http://www.mnb.hu/webservices/\"><GetExchangeRatesResult>${inner}</GetExchangeRatesResult></GetExchangeRatesResponse></s:Body></s:Envelope>`);
  };
  const extractor: NonNullable<ImportWorkerOptions["extractor"]> = async bytes => {
    const isEuro = Buffer.from(bytes).includes(Buffer.from("EUR"));
    const currency = isEuro ? "EUR" : "USD";
    return { fields: invoiceFields({ invoiceNumber: `INV-${currency}`, currency,
      performanceDate: "2026-01-10", dueDate: "2026-02-10" }), evidence: [], processing: { version: "mock" } };
  };
  const counters = makeApp(db, dir, { extractor, prepare: prepareValidatedInvoice, mnbFetcher });
  const before = await counters.app.inject({ method: "GET", url: "/api/health" });
  assert.equal(before.statusCode, 200);
  const response = await submit(counters.app, [{ bytes: pdf("EUR") }, { bytes: pdf("USD") }]);
  assert.equal(response.statusCode, 202);
  const result = await waitForTerminal(counters.app, response.json().importId);
  assert.deepEqual(result.files.map((file: { status: string }) => file.status).sort(), ["failed", "imported"]);
  assert.equal(mnbCalls, 2);
  const after = await counters.app.inject({ method: "GET", url: "/api/health" });
  assert.equal(after.statusCode, 200);
  assert.deepEqual(after.json(), { status: "ok" });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM invoices").get()?.count, 1);
  await counters.app.close();
});

test("shutdown stops queued claims before HTTP drain and closes SQLite after both have completed", { timeout: 30_000 }, async (t) => {
  const dir = await directory();
  const databaseDir = await directory();
  const databasePath = join(databaseDir, "shutdown.sqlite");
  const db = new DatabaseSync(databasePath);
  databases.push(db);
  let started = 0;
  let releaseWorkers!: () => void;
  let notifyTwoActive!: () => void;
  let releaseHttp!: () => void;
  let notifyHttpOpen!: () => void;
  const workersMayFinish = new Promise<void>(resolveWait => { releaseWorkers = resolveWait; });
  const twoWorkersActive = new Promise<void>(resolveWait => { notifyTwoActive = resolveWait; });
  const httpMayFinish = new Promise<void>(resolveWait => { releaseHttp = resolveWait; });
  const httpIsOpen = new Promise<void>(resolveWait => { notifyHttpOpen = resolveWait; });
  const app = createApp(db, undefined, {
    stagingDir: dir,
    company: { companyName: "Our Company", taxId: "12345678-1-12" },
    extractor: async () => {
      started++;
      if (started === 2) notifyTwoActive();
      await workersMayFinish;
      throw new Error("LLM_VALIDATION_FAILED");
    },
    prepare: prepareValidatedInvoice,
  }, { closeDatabaseOnStop: true });
  app.get("/__test/hold-shutdown", async (_request, reply) => {
    notifyHttpOpen();
    await httpMayFinish;
    return reply.send({ released: true });
  });

  let heldHttp: Promise<{ statusCode: number | undefined; body: string }> | undefined;
  let closing: Promise<void> | undefined;
  let closingAgain: Promise<void> | undefined;
  let phase = "listen";
  try {
    const address = await withTimeout(app.listen({ host: "127.0.0.1", port: 0 }), "Server did not listen");
    heldHttp = new Promise((resolveResponse, rejectResponse) => {
      const request = httpGet(`${address}/__test/hold-shutdown`, { agent: false }, response => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", chunk => { body += chunk; });
        response.on("end", () => resolveResponse({ statusCode: response.statusCode, body }));
      });
      request.on("error", rejectResponse);
    });
    await withTimeout(httpIsOpen, "The real HTTP request did not become active");

    phase = "accept files and start two workers";
    const response = await submit(app, Array.from({ length: 4 }, (_, index) => ({ bytes: pdf(`shutdown-${index}`) })));
    assert.equal(response.statusCode, 202);
    const importId = response.json().importId as string;
    await withTimeout(twoWorkersActive, "Two workers did not start");
    assert.equal(started, 2);

    let closeSettled = false;
    phase = "begin shutdown while request is open";
    closing = app.close().then(() => { closeSettled = true; });
    closingAgain = app.close();
    await new Promise<void>(resolveWait => setImmediate(resolveWait));
    releaseWorkers();

    phase = "wait for active workers while request stays open";
    await withTimeout(waitForCondition(() => {
      const statuses = getImport(db, importId)?.files.map(file => file.status) ?? [];
      return statuses.filter(status => status === "failed").length === 2;
    }, "Active workers did not finish while HTTP remained open"), "Active workers did not finish");
    assert.equal(started, 2, "No queued worker may start during shutdown");
    assert.deepEqual(getImport(db, importId)?.files.map(file => file.status).sort(),
      ["failed", "failed", "queued", "queued"]);
    assert.equal(closeSettled, false, "HTTP drain must still hold shutdown open");
    assert.equal(db.prepare("SELECT 1 AS open").get()?.open, 1, "SQLite must remain open while HTTP is draining");

    phase = "release HTTP request";
    releaseHttp();
    const responseAfterRelease = await withTimeout(heldHttp, "Held HTTP request did not finish");
    assert.equal(responseAfterRelease.statusCode, 200);
    assert.deepEqual(JSON.parse(responseAfterRelease.body), { released: true });
    phase = "finish server shutdown and reopen database";
    await withTimeout(Promise.all([closing, closingAgain]), "Repeated server shutdown did not finish");
    assert.equal(started, 2);
    assert.throws(() => db.prepare("SELECT 1"), /database is not open/iu);

    const reopened = new DatabaseSync(databasePath);
    try {
      assert.deepEqual(getImport(reopened, importId)?.files.map(file => file.status).sort(),
        ["failed", "failed", "queued", "queued"]);
    } finally { reopened.close(); }
  } catch (error) {
    t.diagnostic(`shutdown test phase: ${phase}`);
    throw error;
  } finally {
    releaseWorkers();
    releaseHttp();
    if (heldHttp) await withTimeout(heldHttp.catch(() => new Response()), "HTTP test cleanup timed out").catch(() => undefined);
    if (closing) {
      const bothClosing = closingAgain ? Promise.all([closing, closingAgain]).then(() => undefined) : closing;
      try { await withTimeout(bothClosing, "Shutdown test cleanup timed out", 2_000); }
      catch { app.server.closeAllConnections(); await withTimeout(bothClosing, "Forced shutdown cleanup timed out", 2_000).catch(() => undefined); }
    } else {
      const cleanup = app.close();
      try { await withTimeout(cleanup, "Server cleanup timed out", 2_000); }
      catch { app.server.closeAllConnections(); await withTimeout(cleanup, "Forced server cleanup timed out", 2_000).catch(() => undefined); }
    }
  }
});

test("an invalid PDF signature fails only that file after 202 and makes no extraction or conversion call", async () => {
  const db = openDatabase(); const dir = await directory(); const counters = makeApp(db, dir);
  const response = await submit(counters.app, [{ bytes: Buffer.from("not a PDF") }, { bytes: pdf("good") }]);
  assert.equal(response.statusCode, 202);
  const result = await waitForTerminal(counters.app, response.json().importId);
  assert.equal(result.status, "completed_with_errors");
  assert.deepEqual(result.files.map((file: { status: string }) => file.status).sort(), ["failed", "imported"]);
  const invalid = result.files.find((file: { status: string }) => file.status === "failed");
  assert.deepEqual(invalid.error, { code: "INVALID_PDF_CONTENT", message: "The uploaded file does not have a valid PDF signature." });
  assert.equal(counters.getExtractionCalls(), 1);
  assert.equal(counters.getConversionCalls(), 1);
  await counters.app.close();
});

test("malformed requests and each enforced upload limit use the documented errors", async () => {
  const db = openDatabase(); const dir = await directory(); const { app } = makeApp(db, dir);
  const malformed = await app.inject({ method: "POST", url: "/api/imports", payload: "{}" });
  assert.equal(malformed.statusCode, 400);
  assert.deepEqual(malformed.json(), { error: { code: "INVALID_IMPORT_REQUEST", message: "Invalid import request" } });
  const wrongField = await submit(app, [{ bytes: pdf("other"), field: "file" }]);
  assert.equal(wrongField.statusCode, 400);
  const noFiles = multipart([]);
  const empty = await app.inject({ method: "POST", url: "/api/imports", headers: {
    "content-type": `multipart/form-data; boundary=${noFiles.boundary}`,
  }, payload: noFiles.payload });
  assert.equal(empty.statusCode, 400);
  const tooMany = await submit(app, Array.from({ length: 101 }, () => ({ bytes: pdf("limit") })));
  assert.equal(tooMany.statusCode, 413);
  assert.deepEqual(tooMany.json(), { error: { code: "IMPORT_LIMIT_EXCEEDED", message: "Import limit exceeded" } });
  const tooLargeFile = await submit(app, [{ bytes: Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(25 * 1024 * 1024)]) }]);
  assert.equal(tooLargeFile.statusCode, 413);
  const tooLargeRequest = await submit(app, [{ bytes: pdf("small") }], String(500 * 1024 * 1024 + 1));
  assert.equal(tooLargeRequest.statusCode, 413);
  assert.deepEqual(tooLargeRequest.json(), { error: { code: "IMPORT_LIMIT_EXCEEDED", message: "Import limit exceeded" } });
  await app.close();
});

test("a failed SQLite acceptance transaction returns 500 without a partial import", async () => {
  const db = openDatabase(); const dir = await directory(); const { app } = makeApp(db, dir);
  db.exec("CREATE TRIGGER reject_import BEFORE INSERT ON imports BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
  const response = await submit(app, [{ bytes: pdf("storage-failure") }]);
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), { error: { code: "IMPORT_STORAGE_FAILED", message: "Import storage failed" } });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM imports").get()?.count, 0);
  assert.deepEqual(await readdir(dir), []);
  await app.close();
});

test("GET returns exact not-found contract and terminal import status survives queue recovery", async () => {
  const db = openDatabase(); const dir = await directory(); const { app } = makeApp(db, dir);
  const missing = await app.inject({ method: "GET", url: "/api/imports/00000000-0000-4000-8000-000000000000" });
  assert.equal(missing.statusCode, 404);
  assert.deepEqual(missing.json(), { error: { code: "IMPORT_NOT_FOUND", message: "Import not found" } });
  const accepted = await (await submit(app, [{ bytes: pdf("persist") }])).json();
  await waitForTerminal(app, accepted.importId);
  const before = getImport(db, accepted.importId);
  recoverImportQueue(db);
  const after = getImport(db, accepted.importId);
  assert.equal(after?.status, "completed");
  assert.equal(after?.files[0].status, "imported");
  assert.equal(before?.files[0].invoiceId, after?.files[0].invoiceId);
  await app.close();
});

test("restart marks interrupted work failed and resumes queued files", async () => {
  const db = openDatabase(); const dir = await directory(); const now = new Date("2026-11-24T10:00:00Z");
  const queuedPath = join(dir, "queued.pdf"); const interruptedPath = join(dir, "interrupted.pdf");
  await writeFile(queuedPath, pdf("queued")); await writeFile(interruptedPath, pdf("interrupted"));
  const accepted = createImport(db, [
    { filename: "queued.pdf", path: queuedPath, sha256: "a".repeat(64) },
    { filename: "interrupted.pdf", path: interruptedPath, sha256: "b".repeat(64) },
  ], now);
  const processingFileId = accepted.files[1].fileId;
  db.prepare("UPDATE import_files SET status='processing' WHERE id=?").run(processingFileId);
  const worker = new ImportWorker(db, {
    stagingDir: dir, company: { companyName: "Our Company", taxId: "12345678-1-12" },
    extractor: async () => ({ fields: invoiceFields(), evidence: [], processing: { version: "mock" } }),
    prepare: async (_database, fields) => processed(fields),
  });
  await worker.start();
  let status = getImport(db, accepted.importId)!;
  for (let attempt = 0; attempt < 300 && status.files.some(file => file.status === "queued" || file.status === "processing"); attempt++) {
    await new Promise(resolveWait => setTimeout(resolveWait, 10));
    status = getImport(db, accepted.importId)!;
  }
  assert.equal(status.status, "completed_with_errors");
  assert.equal(status.files.find(file => file.fileId === accepted.files[0].fileId)?.status, "imported");
  assert.deepEqual(status.files.find(file => file.fileId === processingFileId)?.error,
    { code: "PROCESSING_INTERRUPTED", message: "Processing was interrupted by a restart" });
  await assert.rejects(access(interruptedPath));
  await worker.stop();
});

test("issuer identity is jurisdiction-scoped and invoice number normalization is exact", () => {
  assert.equal(issuerIdentityKey("12345678-1-12"), issuerIdentityKey("HU12345678"));
  assert.notEqual(issuerIdentityKey("12345678-1-12"), issuerIdentityKey("US12345678"));
  assert.notEqual(issuerIdentityKey("12-3456789"), issuerIdentityKey("US12345678"));
  assert.throws(() => issuerIdentityKey(""), /ISSUER_TAX_ID_UNSUPPORTED/);
  assert.equal(normalizeInvoiceNumber("  e\u0301-0007  "), "é-0007");
  assert.notEqual(normalizeInvoiceNumber("inv-0007"), normalizeInvoiceNumber("INV-0007"));
  assert.notEqual(normalizeInvoiceNumber("INV 0007"), normalizeInvoiceNumber("INV0007"));
});

test("validation details survive persistence and both APIs; legacy errors expose no raw material", async () => {
  const { InvoiceValidationError } = await import("../src/validation/file-errors.js");
  const db = openDatabase(); const dir = await directory();
  const extractor: NonNullable<ImportWorkerOptions["extractor"]> = async () => { throw new InvoiceValidationError([
    { field: "dueDate", codes: ["VALUE_AMBIGUOUS", "SOURCE_NOT_FOUND"], quote: "private PDF text" },
    { field: "invoiceNumber", code: "VALUE_MISMATCH", stack: "/private/path" },
    { field: "grossAmount", codes: ["INCOMPLETE_AMOUNT_REFERENCE", "FOREIGN_AMOUNT_REFERENCE"] },
  ]); };
  const { app } = makeApp(db, dir, { extractor });
  try {
    const submitted = await submit(app, [{ bytes: pdf("validation-failure") }]);
    const result = await waitForTerminal(app, submitted.json().importId);
    const expected = [
      { field: "dueDate", code: "VALUE_AMBIGUOUS" }, { field: "dueDate", code: "SOURCE_NOT_FOUND" },
      { field: "invoiceNumber", code: "VALUE_MISMATCH" },
      { field: "grossAmount", code: "INCOMPLETE_AMOUNT_REFERENCE" }, { field: "grossAmount", code: "FOREIGN_AMOUNT_REFERENCE" },
    ];
    assert.deepEqual(result.files[0].error.details, expected);
    let list = (await app.inject({ url: "/api/invoices" })).json();
    assert.deepEqual(list.items[0].error, result.files[0].error);
    assert.equal(JSON.stringify(list).includes("private"), false);
    // Simulate a legacy record. Neither the message nor untrusted payload keys are public.
    db.prepare("UPDATE import_files SET error_details_json=NULL,error_code='INVOICE_VALIDATION_FAILED',error_message=?")
      .run("secret /internal/path raw model reply");
    const legacy = (await app.inject({ url: `/api/imports/${result.importId}` })).json();
    assert.equal(legacy.files[0].error.details, undefined);
    assert.equal(legacy.files[0].error.message, "Required invoice fields could not be validated.");
    list = (await app.inject({ url: "/api/invoices" })).json();
    assert.deepEqual(list.items[0].error, legacy.files[0].error);
    assert.equal(JSON.stringify(list).includes("secret"), false);
  } finally { await app.close(); }
});
