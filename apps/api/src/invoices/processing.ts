import type { DatabaseSync } from "node:sqlite";
import { convertToHuf } from "../rates/parser.js";
import { resolveMnbRate } from "../rates/cache.js";
import { saveInvoice, type ProcessedInvoice } from "./store.js";

export async function processValidatedInvoice(db: DatabaseSync, fields: ProcessedInvoice["fields"], options: {fetcher?: typeof fetch; now?: Date} = {}) {
 const invoice = await prepareValidatedInvoice(db, fields, options);
 return saveInvoice(db, invoice);
}

export async function prepareValidatedInvoice(db: DatabaseSync, fields: ProcessedInvoice["fields"],
  options: { fetcher?: typeof fetch; now?: Date; onMnbObservation?: (event: import("../rates/client.js").MnbObservation) => Promise<unknown> | unknown } = {}): Promise<ProcessedInvoice> {
  const quote = fields.currency === "HUF" ? null : await resolveMnbRate(db, fields.currency, fields.performanceDate, options);
  return {
    fields, rate: quote?.rate ?? null, unit: quote?.unit ?? null,
    effectiveRateDate: quote?.date ?? null, performanceDate: fields.performanceDate,
    currency: fields.currency, rateFetchId: quote?.fetchId ?? null,
    grossHuf: quote ? convertToHuf(fields.grossAmount, quote.rate, quote.unit) : convertToHuf(fields.grossAmount, "1", "1"),
    reportingMonth: fields.dueDate.slice(0, 7),
  };
}
