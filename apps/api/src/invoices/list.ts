import { publicFileError } from "../validation/file-errors.js";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import {
  healthUnavailableSchema, InvalidInvoiceListQueryError, InvoiceListDataInvalidError,
  invalidInvoiceListQuerySchema, invoiceListDataInvalidSchema, invoiceListResponseSchema,
  type InvoiceListResponse,
} from "@ledgerlens/contracts";
import { invoiceFields } from "./fields.js";
import { issuerIdentityKey, readFileErrorDetails } from "../imports/store.js";

const defaultLimit = 100;
const maxLimit = 100;
const invoiceListQuerySchema = {
  type: "object", additionalProperties: false,
  properties: {
    limit: { type: "integer", minimum: 1, maximum: maxLimit, default: defaultLimit },
    offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER, default: 0 },
  },
} as const;

export class InvalidStoredInvoiceError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)) &&
    new Date(`${value}T00:00:00.000Z`).toISOString().startsWith(`${value}T`);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function assertStoredInvoice(id: unknown, payloadText: unknown, recordedAt: unknown): Extract<InvoiceListResponse["items"][number], { kind: "invoice" }> {
  if (typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(id) ||
      typeof payloadText !== "string" || !isTimestamp(recordedAt)) throw new InvalidStoredInvoiceError();
  let payload: unknown;
  try { payload = JSON.parse(payloadText); } catch { throw new InvalidStoredInvoiceError(); }
  if (!isRecord(payload) || !isRecord(payload.fields)) throw new InvalidStoredInvoiceError();
  const fieldData = payload.fields;
  if (Object.keys(fieldData).length !== invoiceFields.length || !invoiceFields.every(field => typeof fieldData[field] === "string")) {
    throw new InvalidStoredInvoiceError();
  }
  try {
    issuerIdentityKey(fieldData.issuerTaxId as string);
    issuerIdentityKey(fieldData.buyerTaxId as string);
  } catch { throw new InvalidStoredInvoiceError(); }
  const fields = {
    invoiceNumber: fieldData.invoiceNumber as string, issuerName: fieldData.issuerName as string,
    issuerTaxId: fieldData.issuerTaxId as string, buyerName: fieldData.buyerName as string,
    buyerTaxId: fieldData.buyerTaxId as string, issueDate: fieldData.issueDate as string,
    performanceDate: fieldData.performanceDate as string, dueDate: fieldData.dueDate as string,
    grossAmount: fieldData.grossAmount as string, currency: fieldData.currency as string,
    direction: fieldData.direction as "incoming" | "outgoing", partner: fieldData.partner as string,
  };
  if (!fields.invoiceNumber || !fields.issuerName || !fields.buyerName || !fields.partner ||
      !isDate(fields.issueDate) || !isDate(fields.performanceDate) || !isDate(fields.dueDate) ||
      !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(fields.grossAmount as string) ||
      !/^[A-Z]{3}$/u.test(fields.currency as string) ||
      !["incoming", "outgoing"].includes(fields.direction as string)) throw new InvalidStoredInvoiceError();
  if (typeof payload.grossHuf !== "string" || !/^-?(?:0|[1-9]\d*)$/u.test(payload.grossHuf) ||
      typeof payload.reportingMonth !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/u.test(payload.reportingMonth) ||
      (payload.rate !== null && typeof payload.rate !== "string") ||
      (payload.unit !== null && typeof payload.unit !== "string") ||
      (payload.effectiveRateDate !== null && typeof payload.effectiveRateDate !== "string") ||
      payload.reportingMonth !== fields.dueDate.slice(0, 7)) {
    throw new InvalidStoredInvoiceError();
  }
  if (fields.currency === "HUF") {
    if (payload.rate !== null || payload.unit !== null || payload.effectiveRateDate !== null) throw new InvalidStoredInvoiceError();
  } else if (typeof payload.rate !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(payload.rate) ||
      typeof payload.unit !== "string" || !/^[1-9]\d*$/u.test(payload.unit) || !isDate(payload.effectiveRateDate)) {
    throw new InvalidStoredInvoiceError();
  }
  if (!isRecord(payload.processing) || typeof payload.processing.version !== "string" || !payload.processing.version ||
      typeof payload.processing.model !== "string" || !payload.processing.model ||
      typeof payload.processing.provider !== "string" || !payload.processing.provider ||
      !Array.isArray(payload.evidence) || !payload.evidence.every(item => isRecord(item) &&
        typeof item.field === "string" && invoiceFields.includes(item.field as typeof invoiceFields[number]) && ["value", "context"].includes(item.kind as string) &&
        Number.isSafeInteger(item.page) && Number(item.page) >= 1 && typeof item.sourceId === "string" && item.sourceId.length > 0 &&
        Number.isSafeInteger(item.start) && Number(item.start) >= 0 && Number.isSafeInteger(item.end) &&
        Number(item.end) > Number(item.start) && typeof item.text === "string" && item.text.length > 0 &&
        Number(item.end) - Number(item.start) === item.text.length)) {
    throw new InvalidStoredInvoiceError();
  }
  const processing = payload.processing as Record<string, string>;
  const evidence = payload.evidence as Record<string, unknown>[];

  return {
    kind: "invoice" as const,
    invoiceId: id,
    recordedAt,
    fields,
    conversion: {
      rate: payload.rate as string | null,
      unit: payload.unit as string | null,
      effectiveRateDate: payload.effectiveRateDate as string | null,
      grossHuf: payload.grossHuf,
      reportingMonth: payload.reportingMonth,
      status: fields.currency === "HUF" ? "not_applicable" as const : "converted" as const,
    },
    processing: { version: processing.version, model: processing.model, provider: processing.provider },
    evidence: evidence.map(item => ({
      field: item.field as typeof invoiceFields[number], kind: item.kind as "value" | "context", page: item.page as number, sourceId: item.sourceId as string,
      start: item.start as number, end: item.end as number, quote: item.text as string,
    })),
  };
}

export type StoredInvoiceListItem = Extract<InvoiceListResponse["items"][number], { kind: "invoice" }>;

export function readStoredInvoiceItems(db: DatabaseSync): StoredInvoiceListItem[] {
  const rows = db.prepare(`SELECT i.id,i.payload,MIN(f.updated_at) AS recordedAt FROM invoices i
    LEFT JOIN import_files f ON f.invoice_id=i.id AND f.status='imported' GROUP BY i.id`)
    .all() as { id: string; payload: string; recordedAt: string | null }[];
  return rows.map(row => assertStoredInvoice(row.id, row.payload, row.recordedAt));
}

export function registerInvoiceListRoute(app: FastifyInstance, db: DatabaseSync) {
  app.get<{ Querystring: { limit?: number; offset?: number }; Reply: {
    200: InvoiceListResponse; 400: typeof InvalidInvoiceListQueryError;
    500: typeof InvoiceListDataInvalidError; 503: { error: { code: "DATABASE_UNAVAILABLE"; message: "Database unavailable" } };
  } }>("/api/invoices", { schema: { querystring: invoiceListQuerySchema, response: {
    200: invoiceListResponseSchema, 400: invalidInvoiceListQuerySchema,
    500: invoiceListDataInvalidSchema, 503: healthUnavailableSchema,
  } } }, async (request, reply) => {
    const limit = request.query.limit ?? defaultLimit;
    const offset = request.query.offset ?? 0;
    let failedRows: { id: string; filename: string; recordedAt: string; errorCode: string; errorMessage: string; errorDetails: string | null }[];
    let items: StoredInvoiceListItem[];
    try {
      items = readStoredInvoiceItems(db);
      failedRows = db.prepare(`SELECT id,filename,updated_at AS recordedAt,error_code AS errorCode,error_message AS errorMessage,error_details_json AS errorDetails
        FROM import_files WHERE status='failed'`).all() as typeof failedRows;
    } catch (error) {
      if (error instanceof InvalidStoredInvoiceError) return reply.code(500).send(InvoiceListDataInvalidError);
      return reply.code(503).send({ error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" } });
    }

    try {
      const failures = failedRows.map(row => {
        if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/iu.test(row.id) || !row.filename || !isTimestamp(row.recordedAt) ||
            !row.errorCode || !row.errorMessage) throw new InvalidStoredInvoiceError();
        return { kind: "failed_file" as const, fileId: row.id, recordedAt: row.recordedAt, filename: row.filename,
          status: "failed" as const, error: publicFileError(row.errorCode, readFileErrorDetails(row.errorDetails)) };
      });
      const allItems = [...items, ...failures].sort((a, b) => {
        const byRecordedAt = Date.parse(b.recordedAt) - Date.parse(a.recordedAt);
        if (byRecordedAt) return byRecordedAt;
        const leftId = a.kind === "invoice" ? a.invoiceId : a.fileId;
        const rightId = b.kind === "invoice" ? b.invoiceId : b.fileId;
        return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
      });
      const pageItems = allItems.slice(offset, offset + limit);
      const nextOffset = offset + pageItems.length < allItems.length ? offset + pageItems.length : null;
      return reply.code(200).send({ items: pageItems, page: { limit, offset, total: allItems.length, nextOffset } });
    } catch (error) {
      if (error instanceof InvalidStoredInvoiceError) return reply.code(500).send(InvoiceListDataInvalidError);
      return reply.code(503).send({ error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" } });
    }
  });
}
