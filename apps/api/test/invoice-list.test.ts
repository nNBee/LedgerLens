import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import { createApp } from "../src/app.js";

const temporary: string[] = [];
const databases: DatabaseSync[] = [];
const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of databases.splice(0)) {
    try { db.close(); } catch { /* closed by a database-failure test */ }
  }
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function makeApp() {
  const dir = await mkdtemp(join(tmpdir(), "ledgerlens-invoice-list-"));
  temporary.push(dir);
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  const app = createApp(db, undefined, { stagingDir: dir });
  apps.push(app);
  await app.ready();
  return { app, db };
}

const ids = {
  invoiceOne: "00000000-0000-4000-8000-000000000001",
  invoiceTwo: "00000000-0000-4000-8000-000000000002",
  failedFile: "00000000-0000-4000-8000-000000000003",
  duplicateFile: "00000000-0000-4000-8000-000000000004",
  conflictFile: "00000000-0000-4000-8000-000000000005",
};
const importId = "00000000-0000-4000-8000-000000000010";
const recordedAt = "2026-11-24T10:00:00.000Z";

function invoicePayload(options: { invoiceNumber?: string; currency?: string; grossAmount?: string; grossHuf?: string; direction?: string; dueDate?: string } = {}) {
  const currency = options.currency ?? "HUF";
  return {
    fields: {
      invoiceNumber: options.invoiceNumber ?? "INV-0007", issuerName: "Issuer Ltd", issuerTaxId: "12345678-1-12",
      buyerName: "Buyer Ltd", buyerTaxId: "HU87654321", issueDate: "2026-01-10", performanceDate: "2026-01-10",
      dueDate: options.dueDate ?? "2026-02-10", grossAmount: options.grossAmount ?? "100.00", currency,
      direction: options.direction ?? "outgoing", partner: "Buyer Ltd",
    },
    rate: currency === "HUF" ? null : "375.50", unit: currency === "HUF" ? null : "1",
    effectiveRateDate: currency === "HUF" ? null : "2026-01-09", performanceDate: "2026-01-10", currency,
    grossHuf: options.grossHuf ?? (currency === "HUF" ? "100" : "37550"),
    reportingMonth: (options.dueDate ?? "2026-02-10").slice(0, 7),
    processing: { version: "synthetic-v1", model: "mock/model", provider: "mock" },
    evidence: [{ field: "grossAmount", kind: "value", page: 1, sourceId: "source-1", start: 0, end: 6, text: "100.00" }],
  };
}

function seedImportRows(db: DatabaseSync) {
  db.prepare("INSERT INTO imports(id,status,created_at,updated_at) VALUES(?,?,?,?)")
    .run(importId, "completed_with_errors", recordedAt, recordedAt);
}

function seedInvoice(db: DatabaseSync, id: string, payload: ReturnType<typeof invoicePayload>, at = recordedAt) {
  db.prepare("INSERT INTO invoices(id,payload,issuer_identity,normalized_invoice_number) VALUES(?,?,?,?)")
    .run(id, JSON.stringify(payload), "HU:VAT:12345678", payload.fields.invoiceNumber);
  const fileId = id.replace(/1$/u, "6");
  db.prepare(`INSERT INTO import_files(id,import_id,ordinal,filename,status,sha256,invoice_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(fileId, importId, Number(id.slice(-1)), "synthetic.pdf", "imported", id.replaceAll("-", ""), id, at, at);
}

function seedFile(db: DatabaseSync, id: string, status: "failed" | "duplicate" | "conflict") {
  const error = status === "failed" ? ["INVALID_PDF_CONTENT", "The uploaded file does not have a valid PDF signature."] : [null, null];
  db.prepare(`INSERT INTO import_files(id,import_id,ordinal,filename,status,sha256,duplicate_of_invoice_id,error_code,error_message,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, importId, Number(id.slice(-1)), `${status}.pdf`, status,
      id.replaceAll("-", ""), status === "duplicate" ? ids.invoiceOne : null, error[0], error[1], recordedAt, recordedAt);
}

test("empty invoice list returns an empty first page", async () => {
  const { app } = await makeApp();
  const response = await app.inject({ method: "GET", url: "/api/invoices" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { items: [], page: { limit: 100, offset: 0, total: 0, nextOffset: null } });
});

test("invoice and failed-file rows share pagination while duplicate and conflict files stay out", async () => {
  const { app, db } = await makeApp();
  seedImportRows(db);
  seedInvoice(db, ids.invoiceOne, invoicePayload({ invoiceNumber: "INV-0001", grossAmount: "-100.50", grossHuf: "-101" }));
  seedInvoice(db, ids.invoiceTwo, invoicePayload({ invoiceNumber: "INV-0002", currency: "EUR", grossAmount: "12.34", grossHuf: "4635", direction: "incoming" }));
  seedFile(db, ids.failedFile, "failed"); seedFile(db, ids.duplicateFile, "duplicate"); seedFile(db, ids.conflictFile, "conflict");

  const response = await app.inject({ method: "GET", url: "/api/invoices" });
  assert.equal(response.statusCode, 200);
  const result = response.json();
  assert.equal(result.page.total, 3);
  assert.deepEqual(result.items.map((item: { kind: string }) => item.kind), ["invoice", "invoice", "failed_file"]);
  const huf = result.items.find((item: { kind: string; invoiceId?: string }) => item.invoiceId === ids.invoiceOne);
  assert.equal(huf.fields.grossAmount, "-100.50");
  assert.equal(huf.conversion.grossHuf, "-101");
  assert.equal(huf.fields.direction, "outgoing");
  assert.equal(huf.conversion.rate, null); assert.equal(huf.conversion.unit, null);
  assert.equal(huf.conversion.effectiveRateDate, null); assert.equal(huf.conversion.status, "not_applicable");
  assert.deepEqual(huf.processing, { version: "synthetic-v1", model: "mock/model", provider: "mock" });
  assert.deepEqual(huf.evidence[0], { field: "grossAmount", kind: "value", page: 1, sourceId: "source-1", start: 0, end: 6, quote: "100.00" });
  const foreign = result.items.find((item: { invoiceId?: string }) => item.invoiceId === ids.invoiceTwo);
  assert.equal(foreign.fields.grossAmount, "12.34"); assert.equal(foreign.conversion.rate, "375.50");
  assert.equal(foreign.conversion.unit, "1"); assert.equal(foreign.conversion.grossHuf, "4635");
  const failed = result.items.find((item: { kind: string }) => item.kind === "failed_file");
  assert.equal(failed.error.code, "INVALID_PDF_CONTENT");
});

test("pagination validates bounds and orders equal timestamps by row ID", async () => {
  const { app, db } = await makeApp();
  seedImportRows(db);
  seedInvoice(db, ids.invoiceTwo, invoicePayload({ invoiceNumber: "INV-0002" }));
  seedInvoice(db, ids.invoiceOne, invoicePayload({ invoiceNumber: "INV-0001" }));
  seedFile(db, ids.failedFile, "failed");

  const first = await app.inject({ method: "GET", url: "/api/invoices?limit=2&offset=0" });
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json().items.map((item: { invoiceId?: string; fileId?: string }) => item.invoiceId ?? item.fileId),
    [ids.invoiceOne, ids.invoiceTwo]);
  assert.deepEqual(first.json().page, { limit: 2, offset: 0, total: 3, nextOffset: 2 });
  const last = await app.inject({ method: "GET", url: "/api/invoices?limit=2&offset=2" });
  assert.deepEqual(last.json().page, { limit: 2, offset: 2, total: 3, nextOffset: null });
  assert.equal(last.json().items.length, 1);
  const pastEnd = await app.inject({ method: "GET", url: "/api/invoices?limit=100&offset=3" });
  assert.deepEqual(pastEnd.json(), { items: [], page: { limit: 100, offset: 3, total: 3, nextOffset: null } });
  for (const query of ["limit=0", "limit=101", "limit=1.5", "limit=abc", "offset=-1", "offset=0.5",
    "offset=9007199254740992", "limit=1&limit=2"]) {
    const invalid = await app.inject({ method: "GET", url: `/api/invoices?${query}` });
    assert.equal(invalid.statusCode, 400, query);
    assert.deepEqual(invalid.json(), { error: { code: "INVALID_QUERY", message: "Invalid query parameters" } });
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/invoices?limit=1&offset=0" })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/invoices?limit=100&offset=0" })).statusCode, 200);
});

test("missing or invalid required tax identifiers fail the whole list without partial rows", async () => {
  const { app, db } = await makeApp();
  seedImportRows(db);
  const missingBuyer = invoicePayload();
  missingBuyer.fields.buyerTaxId = "";
  seedInvoice(db, ids.invoiceOne, missingBuyer);
  const response = await app.inject({ method: "GET", url: "/api/invoices" });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), { error: { code: "REPORT_DATA_INVALID", message: "Stored invoice data is invalid" } });
  const invalidIssuer = invoicePayload();
  invalidIssuer.fields.issuerTaxId = "HU123";
  db.prepare("UPDATE invoices SET payload=? WHERE id=?").run(JSON.stringify(invalidIssuer), ids.invoiceOne);
  const invalidResponse = await app.inject({ method: "GET", url: "/api/invoices" });
  assert.equal(invalidResponse.statusCode, 500);
  assert.deepEqual(invalidResponse.json(), { error: { code: "REPORT_DATA_INVALID", message: "Stored invoice data is invalid" } });
});

test("database read failures return the database-unavailable contract", async () => {
  const { app, db } = await makeApp();
  db.close();
  const response = await app.inject({ method: "GET", url: "/api/invoices" });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), { error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" } });
});
