import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { InvoiceField } from "./fields.js";

export type ProcessedInvoice = {
  fields: Record<InvoiceField, string>;
  rate: string | null;
  unit: string | null;
  effectiveRateDate: string | null;
  performanceDate?: string;
  currency?: string;
  rateFetchId?: string | null;
  grossHuf: string;
  reportingMonth: string;
};

export function openTrialStore(path: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, payload TEXT NOT NULL) STRICT");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function saveInvoice(db: DatabaseSync, invoice: ProcessedInvoice) {
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT INTO invoices (id, payload) VALUES (?, ?)").run(id, JSON.stringify(invoice));
    db.exec("COMMIT");
    return id;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function readInvoice(path: string, id: string): ProcessedInvoice {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("SELECT payload FROM invoices WHERE id = ?").get(id);
    if (typeof row?.payload !== "string") throw new Error("Invoice record not found");
    return JSON.parse(row.payload) as ProcessedInvoice;
  } finally {
    db.close();
  }
}
