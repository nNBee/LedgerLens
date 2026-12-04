import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { processValidatedInvoice } from "../src/invoices/processing.js";
import { openTrialStore, readInvoice } from "../src/invoices/store.js";

const fields = (currency = "EUR") => ({
  invoiceNumber: "SYN-001", issuerName: "Issuer", issuerTaxId: "HU12345678",
  buyerName: "Buyer", buyerTaxId: "HU87654321", issueDate: "2026-01-20",
  performanceDate: "2026-01-30", dueDate: "2026-03-05", grossAmount: "-100.00",
  currency, direction: "outgoing", partner: "Buyer",
});
const day = (date: string, rate: string, unit = "100") => `<Day date="${date}"><Rate curr="EUR" unit="${unit}">${rate}</Rate></Day>`;
const soap = (...days: string[]) => {
  const inner = `<MNBExchangeRates>${days.join("")}</MNBExchangeRates>`
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetExchangeRatesResponse xmlns="http://www.mnb.hu/webservices/"><GetExchangeRatesResult>${inner}</GetExchangeRatesResult></GetExchangeRatesResponse></soap:Body></soap:Envelope>`;
};
function trialPath(t: { after: (fn: () => void) => void }) {
  const directory = mkdtempSync(join(tmpdir(), "ledgerlens-validated-invoice-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "trial.sqlite");
}
function invoiceCount(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare("SELECT COUNT(*) AS count FROM invoices").get()?.count; }
  finally { db.close(); }
}

test("validated invoice processing persists exact signed conversion metadata and due-date month", async (t) => {
  const path = trialPath(t);
  const db = openTrialStore(path);
  let id: string;
  try {
    id = await processValidatedInvoice(db, fields(), {
      now: new Date("2026-02-01T10:00:00Z"),
      fetcher: (async () => new Response(soap(day("2026-01-28", "374.00"), day("2026-01-30", "375.50")))) as typeof fetch,
    });
  } finally { db.close(); }
  const record = readInvoice(path, id);
  assert.equal(record.rate, "375.50");
  assert.equal(record.unit, "100");
  assert.equal(record.effectiveRateDate, "2026-01-30");
  assert.equal(record.grossHuf, "-376");
  assert.equal(record.reportingMonth, "2026-03");
  assert.equal(record.performanceDate, "2026-01-30");
});

test("HUF skips the network and stores null applied quote metadata", async (t) => {
  const path = trialPath(t);
  const db = openTrialStore(path);
  let calls = 0;
  let id: string;
  try {
    id = await processValidatedInvoice(db, { ...fields("HUF"), grossAmount: "-375.50" }, {
      fetcher: (async () => { calls++; throw new Error("network must be skipped"); }) as typeof fetch,
    });
  } finally { db.close(); }
  const record = readInvoice(path, id);
  assert.equal(calls, 0);
  assert.equal(record.rate, null);
  assert.equal(record.unit, null);
  assert.equal(record.effectiveRateDate, null);
  assert.equal(record.grossHuf, "-376");
  assert.equal(record.reportingMonth, "2026-03");
});

test("an MNB failure does not create a validated invoice record", async (t) => {
  const path = trialPath(t);
  const db = openTrialStore(path);
  try {
    await assert.rejects(processValidatedInvoice(db, fields(), {
      fetcher: (async () => new Response(soap(
        day("2026-01-29", "370.00"), day("2026-01-30", "375.50", "0"),
      ))) as typeof fetch,
    }), /MNB_RATE_INVALID/);
  } finally { db.close(); }
  assert.equal(invoiceCount(path), 0);
});

test("changing performance date may change the quote while the due-date reporting month stays fixed", async (t) => {
  const path = trialPath(t);
  const db = openTrialStore(path);
  const fixture = soap(day("2026-01-30", "375.50"), day("2026-02-02", "390.00"));
  const fetcher = (async () => new Response(fixture)) as typeof fetch;
  let firstId: string;
  let secondId: string;
  try {
    firstId = await processValidatedInvoice(db, fields(), { now: new Date("2026-03-01T10:00:00Z"), fetcher });
    secondId = await processValidatedInvoice(db, { ...fields(), performanceDate: "2026-02-03" }, {
      now: new Date("2026-03-01T10:00:00Z"), fetcher,
    });
  } finally { db.close(); }
  const first = readInvoice(path, firstId);
  const second = readInvoice(path, secondId);
  assert.equal(first.effectiveRateDate, "2026-01-30");
  assert.equal(second.effectiveRateDate, "2026-02-02");
  assert.equal(first.reportingMonth, "2026-03");
  assert.equal(second.reportingMonth, "2026-03");
});
