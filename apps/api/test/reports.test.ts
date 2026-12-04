import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import { partnerReportSchema } from "@ledgerlens/contracts";
import { createApp } from "../src/app.js";

const own = { companyName: "Our Company", taxId: "12345678-1-12" };
const tempDirs: string[] = [];
const dbs: DatabaseSync[] = [];
const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) { try { db.close(); } catch { /* already closed */ } }
  await Promise.all(tempDirs.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function setup(withCompany = true) {
  const dir = await mkdtemp(join(tmpdir(), "ledgerlens-reports-")); tempDirs.push(dir);
  const db = new DatabaseSync(":memory:"); dbs.push(db);
  const app = createApp(db, undefined, { stagingDir: dir, ...(withCompany ? { company: own } : {}) });
  apps.push(app); await app.ready();
  db.prepare("INSERT INTO imports(id,status,created_at,updated_at) VALUES(?,?,?,?)")
    .run("00000000-0000-4000-8000-000000000100", "completed", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  return { app, db };
}

type InvoiceOptions = {
  id: string; at?: string; number?: string; issuerName?: string; issuerTaxId?: string; buyerName?: string; buyerTaxId?: string;
  direction?: "incoming" | "outgoing"; dueDate?: string; reportingMonth?: string; grossHuf?: string; grossAmount?: string; currency?: string;
};
function addInvoice(db: DatabaseSync, options: InvoiceOptions) {
  const at = options.at ?? "2026-01-01T00:00:00.000Z";
  const currency = options.currency ?? "HUF";
  const id = options.id;
  const payload = {
    fields: {
      invoiceNumber: options.number ?? `INV-${id.slice(-4)}`,
      issuerName: options.issuerName ?? "Our Company", issuerTaxId: options.issuerTaxId ?? own.taxId,
      buyerName: options.buyerName ?? "Partner", buyerTaxId: options.buyerTaxId ?? "87654321-1-23",
      issueDate: "2026-01-01", performanceDate: "2026-01-01", dueDate: options.dueDate ?? "2026-01-15",
      grossAmount: options.grossAmount ?? options.grossHuf ?? "1", currency,
      direction: options.direction ?? "outgoing", partner: "unused derived partner",
    },
    rate: currency === "HUF" ? null : "375.50", unit: currency === "HUF" ? null : "1",
    effectiveRateDate: currency === "HUF" ? null : "2026-01-01", grossHuf: options.grossHuf ?? "1",
    reportingMonth: options.reportingMonth ?? (options.dueDate ?? "2026-01-15").slice(0, 7),
    processing: { version: "test-v1", model: "mock", provider: "mock" },
    evidence: [{ field: "grossAmount", kind: "value", page: 1, sourceId: "source", start: 0, end: 1, text: "1" }],
  };
  const fileId = `10000000-0000-4000-8000-${id.slice(-12)}`;
  db.prepare("INSERT INTO invoices(id,payload,issuer_identity,normalized_invoice_number) VALUES(?,?,?,?)")
    .run(id, JSON.stringify(payload), "HU:VAT:12345678", payload.fields.invoiceNumber);
  db.prepare(`INSERT INTO import_files(id,import_id,ordinal,filename,status,sha256,invoice_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(fileId, "00000000-0000-4000-8000-000000000100", Number(id.slice(-2)), "synthetic.pdf", "imported", id.replaceAll("-", ""), id, at, at);
}

function addTerminalFile(db: DatabaseSync, status: "failed" | "duplicate" | "conflict", ordinal: number) {
  db.prepare(`INSERT INTO import_files(id,import_id,ordinal,filename,status,sha256,error_code,error_message,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(`20000000-0000-4000-8000-${String(ordinal).padStart(12, "0")}`,
    "00000000-0000-4000-8000-000000000100", ordinal, `${status}.pdf`, status, String(ordinal).padStart(64, "0"),
    status === "failed" ? "INVALID_PDF_CONTENT" : null, status === "failed" ? "Invalid PDF" : null,
    "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
}

test("empty reports have exact empty response objects", async () => {
  const { app } = await setup();
  assert.deepEqual((await app.inject("/api/reports/monthly")).json(), { months: [] });
  assert.deepEqual((await app.inject("/api/reports/partners")).json(), { partners: [] });
});

test("monthly totals use stored due-date months, zero-fill gaps, preserve signs and exact large integers", async () => {
  const { app, db } = await setup();
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000001", dueDate: "2025-12-28", reportingMonth: "2025-12", grossHuf: "9007199254740993" });
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000002", dueDate: "2026-02-02", reportingMonth: "2026-02", direction: "incoming", issuerName: "Partner", issuerTaxId: "87654321-1-23", buyerName: "Our Company", buyerTaxId: own.taxId, grossHuf: "-7" });
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000003", dueDate: "2026-02-20", reportingMonth: "2026-02", grossHuf: "7" });
  const result = await app.inject("/api/reports/monthly");
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.json(), { months: [
    { month: "2025-12", incomingHuf: "0", outgoingHuf: "9007199254740993" },
    { month: "2026-01", incomingHuf: "0", outgoingHuf: "0" },
    { month: "2026-02", incomingHuf: "-7", outgoingHuf: "7" },
  ] });
});

test("partners consolidate tax identities across names and forms, exclude our company, and choose earliest name", async () => {
  const { app, db } = await setup();
  const partnerId = "00000000-0000-4000-8000-000000000001";
  addInvoice(db, { id: partnerId, at: "2026-01-02T00:00:00.000Z", direction: "outgoing", buyerName: "Zulu Partner", buyerTaxId: "87654321-1-23", grossHuf: "40" });
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000002", at: "2026-01-03T00:00:00.000Z", direction: "incoming", issuerName: "Older? no", issuerTaxId: "HU87654321", buyerName: "Our Company", buyerTaxId: own.taxId, grossHuf: "-5" });
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000003", at: "2026-01-01T00:00:00.000Z", direction: "outgoing", buyerName: "Alpha Partner", buyerTaxId: "HU87654321", grossHuf: "3" });
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000004", direction: "outgoing", buyerName: "Beta Partner", buyerTaxId: "11223344-1-55", grossHuf: "2" });
  const response = await app.inject("/api/reports/partners");
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { partners: [
    { partnerId: "HU:VAT:87654321", displayName: "Alpha Partner", incomingHuf: "-5", outgoingHuf: "43" },
    { partnerId: "HU:VAT:11223344", displayName: "Beta Partner", incomingHuf: "0", outgoingHuf: "2" },
  ] });
  const partnerSchema = partnerReportSchema.properties.partners.items;
  assert.ok(partnerSchema.required.includes("displayName"));
  assert.equal(partnerSchema.additionalProperties, false);
  assert.ok(!("name" in partnerSchema.properties));
  assert.ok(!JSON.stringify(response.json()).includes("Our Company"));
});

test("earliest invoice UUID breaks display-name timestamp ties and partner sorting is stable", async () => {
  const { app, db } = await setup();
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000009", at: "2026-01-01T00:00:00.000Z", buyerName: "zulu", grossHuf: "1" });
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000008", at: "2026-01-01T00:00:00.000Z", buyerName: "Zulu earliest UUID", grossHuf: "1" });
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000010", at: "2026-01-01T00:00:00.000Z", buyerName: "ALPHA", buyerTaxId: "11223344-1-55", grossHuf: "1" });
  const result = (await app.inject("/api/reports/partners")).json();
  assert.deepEqual(result.partners.map((p: { displayName: string }) => p.displayName), ["ALPHA", "Zulu earliest UUID"]);
});

test("failed, duplicate, and conflict files never contribute to reports", async () => {
  const { app, db } = await setup();
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000001", grossHuf: "12" });
  addTerminalFile(db, "failed", 201); addTerminalFile(db, "duplicate", 202); addTerminalFile(db, "conflict", 203);
  const month = (await app.inject("/api/reports/monthly")).json();
  const partners = (await app.inject("/api/reports/partners")).json();
  assert.deepEqual(month.months[0], { month: "2026-01", incomingHuf: "0", outgoingHuf: "12" });
  assert.equal(partners.partners[0].outgoingHuf, "12");
});

test("invoice pages reconcile with monthly and partner totals by direction", async () => {
  const { app, db } = await setup();
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000001", grossHuf: "9007199254740993" });
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000002", direction: "incoming", issuerName: "Partner", issuerTaxId: "87654321-1-23", buyerName: "Our Company", buyerTaxId: own.taxId, grossHuf: "-17", dueDate: "2026-03-04" });
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000003", direction: "outgoing", buyerTaxId: "11223344-1-55", grossHuf: "12", dueDate: "2026-03-07" });
  addTerminalFile(db, "failed", 201); addTerminalFile(db, "duplicate", 202); addTerminalFile(db, "conflict", 203);
  let offset = 0; let invoiceRows: any[] = [];
  while (true) {
    const pageResponse = await app.inject({ method: "GET", url: `/api/invoices?limit=2&offset=${offset}` });
    assert.equal(pageResponse.statusCode, 200, `invoice list page ${offset} failed: ${pageResponse.body}`);
    const page = pageResponse.json();
    invoiceRows = [...invoiceRows, ...page.items.filter((item: { kind: string }) => item.kind === "invoice")];
    if (page.page.nextOffset === null) break;
    offset = page.page.nextOffset;
  }
  const directionTotals = { incoming: 0n, outgoing: 0n };
  for (const row of invoiceRows) {
    const direction = row.fields.direction as "incoming" | "outgoing";
    directionTotals[direction] += BigInt(row.conversion.grossHuf);
  }
  const month = (await app.inject("/api/reports/monthly")).json();
  const partner = (await app.inject("/api/reports/partners")).json();
  const monthlyTotals = month.months.reduce((acc: typeof directionTotals, row: any) => ({ incoming: acc.incoming + BigInt(row.incomingHuf), outgoing: acc.outgoing + BigInt(row.outgoingHuf) }), { incoming: 0n, outgoing: 0n });
  const partnerTotals = partner.partners.reduce((acc: typeof directionTotals, row: any) => ({ incoming: acc.incoming + BigInt(row.incomingHuf), outgoing: acc.outgoing + BigInt(row.outgoingHuf) }), { incoming: 0n, outgoing: 0n });
  assert.deepEqual(monthlyTotals, directionTotals);
  assert.deepEqual(partnerTotals, directionTotals);
});

test("invalid report data and database failures use the documented full-error responses", async () => {
  const { app, db } = await setup();
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000001", issuerTaxId: "" });
  for (const path of ["/api/reports/monthly", "/api/reports/partners"]) {
    const response = await app.inject(path);
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.json(), { error: { code: "REPORT_DATA_INVALID", message: "Stored invoice data is invalid" } });
  }
  db.close();
  for (const path of ["/api/reports/monthly", "/api/reports/partners"]) {
    const response = await app.inject(path);
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), { error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" } });
  }
});

test("partner report fails closed if own-company identity is not configured", async () => {
  const { app, db } = await setup(false);
  assert.deepEqual((await app.inject("/api/reports/partners")).json(), { partners: [] });
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000001" });
  const response = await app.inject("/api/reports/partners");
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), { error: { code: "REPORT_DATA_INVALID", message: "Stored invoice data is invalid" } });
});

test("partner report rejects invoices whose stored direction conflicts with own-company identity", async () => {
  const { app, db } = await setup();
  addInvoice(db, { id: "00000000-0000-4000-8000-000000000001", direction: "incoming" });
  const response = await app.inject("/api/reports/partners");
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), { error: { code: "REPORT_DATA_INVALID", message: "Stored invoice data is invalid" } });
});
