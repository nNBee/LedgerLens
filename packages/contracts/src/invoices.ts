import type { FromSchema } from "json-schema-to-ts";
import { importErrorSchema } from "./imports.js";

const uuidSchema = { type: "string", format: "uuid" } as const;
const timestampSchema = { type: "string", format: "date-time" } as const;

const invoiceFieldsSchema = {
  type: "object", additionalProperties: false,
  required: ["invoiceNumber", "issuerName", "issuerTaxId", "buyerName", "buyerTaxId", "issueDate", "performanceDate",
    "dueDate", "grossAmount", "currency", "direction", "partner"],
  properties: {
    invoiceNumber: { type: "string", minLength: 1 }, issuerName: { type: "string", minLength: 1 },
    issuerTaxId: { type: "string", minLength: 1 }, buyerName: { type: "string", minLength: 1 },
    buyerTaxId: { type: "string", minLength: 1 }, issueDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
    performanceDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, dueDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
    grossAmount: { type: "string", pattern: "^-?(?:0|[1-9]\\d*)(?:\\.\\d+)?$" }, currency: { type: "string", pattern: "^[A-Z]{3}$" },
    direction: { type: "string", enum: ["incoming", "outgoing"] }, partner: { type: "string", minLength: 1 },
  },
} as const;
const nullableDecimalSchema = { anyOf: [{ type: "string", pattern: "^(?:0|[1-9]\\d*)(?:\\.\\d+)?$" }, { type: "null" }] } as const;
const nullableUnitSchema = { anyOf: [{ type: "string", pattern: "^[1-9]\\d*$" }, { type: "null" }] } as const;
const nullableDateSchema = { anyOf: [{ type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, { type: "null" }] } as const;
export const invoiceListEvidenceSchema = {
  type: "object", additionalProperties: false,
  required: ["field", "kind", "page", "sourceId", "start", "end", "quote"],
  properties: {
    field: { type: "string", enum: ["invoiceNumber", "issuerName", "issuerTaxId", "buyerName", "buyerTaxId", "issueDate",
      "performanceDate", "dueDate", "grossAmount", "currency", "direction", "partner"] }, kind: { type: "string", enum: ["value", "context"] },
    page: { type: "integer", minimum: 1 }, sourceId: { type: "string", minLength: 1 },
    start: { type: "integer", minimum: 0 }, end: { type: "integer", minimum: 1 }, quote: { type: "string", minLength: 1 },
  },
} as const;
const invoiceConversionSchema = {
  type: "object", additionalProperties: false,
  required: ["rate", "unit", "effectiveRateDate", "grossHuf", "reportingMonth", "status"],
  properties: {
    rate: nullableDecimalSchema, unit: nullableUnitSchema, effectiveRateDate: nullableDateSchema,
    grossHuf: { type: "string", pattern: "^-?(?:0|[1-9]\\d*)$" }, reportingMonth: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" },
    status: { type: "string", enum: ["converted", "not_applicable"] },
  },
} as const;
const invoiceProcessingSchema = {
  type: "object", additionalProperties: false, required: ["version", "model", "provider"],
  properties: { version: { type: "string", minLength: 1 }, model: { type: "string", minLength: 1 }, provider: { type: "string", minLength: 1 } },
} as const;
export const invoiceListInvoiceSchema = {
  type: "object", additionalProperties: false,
  required: ["kind", "invoiceId", "recordedAt", "fields", "conversion", "processing", "evidence"],
  properties: {
    kind: { const: "invoice" }, invoiceId: uuidSchema, recordedAt: timestampSchema,
    fields: invoiceFieldsSchema, conversion: invoiceConversionSchema, processing: invoiceProcessingSchema,
    evidence: { type: "array", items: invoiceListEvidenceSchema },
  },
} as const;
export const invoiceListFailedFileSchema = {
  type: "object", additionalProperties: false,
  required: ["kind", "fileId", "recordedAt", "filename", "status", "error"],
  properties: { kind: { const: "failed_file" }, fileId: uuidSchema, recordedAt: timestampSchema,
    filename: { type: "string", minLength: 1 }, status: { const: "failed" }, error: importErrorSchema },
} as const;
const invoiceListItemSchema = { oneOf: [invoiceListInvoiceSchema, invoiceListFailedFileSchema] } as const;
export const invoiceListResponseSchema = {
  type: "object", additionalProperties: false, required: ["items", "page"],
  properties: {
    items: { type: "array", items: invoiceListItemSchema },
    page: { type: "object", additionalProperties: false, required: ["limit", "offset", "total", "nextOffset"],
      properties: { limit: { type: "integer", minimum: 1, maximum: 100 }, offset: { type: "integer", minimum: 0, maximum: 9007199254740991 },
        total: { type: "integer", minimum: 0 }, nextOffset: { anyOf: [{ type: "integer", minimum: 0 }, { type: "null" }] } } },
  },
} as const;
export const invalidInvoiceListQuerySchema = {
  type: "object", additionalProperties: false, required: ["error"],
  properties: { error: { type: "object", additionalProperties: false, required: ["code", "message"],
    properties: { code: { const: "INVALID_QUERY" }, message: { const: "Invalid query parameters" } } } },
} as const;
export const invoiceListDataInvalidSchema = {
  type: "object", additionalProperties: false, required: ["error"],
  properties: { error: { type: "object", additionalProperties: false, required: ["code", "message"],
    properties: { code: { const: "REPORT_DATA_INVALID" }, message: { const: "Stored invoice data is invalid" } } } },
} as const;

export const InvalidInvoiceListQueryError = { error: { code: "INVALID_QUERY", message: "Invalid query parameters" } } as const;
export const InvoiceListDataInvalidError = { error: { code: "REPORT_DATA_INVALID", message: "Stored invoice data is invalid" } } as const;
export type InvoiceListResponse = FromSchema<typeof invoiceListResponseSchema>;
