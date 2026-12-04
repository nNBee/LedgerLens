import type { FromSchema } from "json-schema-to-ts";

const uuidSchema = { type: "string", format: "uuid" } as const;
const timestampSchema = { type: "string", format: "date-time" } as const;
const nullableUuidSchema = { anyOf: [uuidSchema, { type: "null" }] } as const;
const nullableTextSchema = { anyOf: [{ type: "string" }, { type: "null" }] } as const;

export const importStatusSchema = {
  type: "string", enum: ["queued", "processing", "completed", "completed_with_errors"],
} as const;
export const importFileStatusSchema = {
  type: "string", enum: ["queued", "processing", "imported", "duplicate", "conflict", "failed"],
} as const;
export const fileErrorFieldSchema = { type: "string", enum: [
  "invoice", "invoiceNumber", "issuerName", "issuerTaxId", "buyerName", "buyerTaxId", "issueDate",
  "performanceDate", "dueDate", "grossAmount", "currency", "direction", "partner",
] } as const;
export const fileErrorDetailSchema = {
  type: "object", additionalProperties: false, required: ["field", "code"],
  properties: { field: fileErrorFieldSchema, code: { type: "string", pattern: "^[A-Z][A-Z0-9_]{0,79}$" } },
} as const;
export type FileErrorDetail = FromSchema<typeof fileErrorDetailSchema>;
export const importErrorSchema = {
  type: "object", additionalProperties: false, required: ["code", "message"],
  properties: { code: { type: "string", minLength: 1 }, message: { type: "string", minLength: 1 },
    details: { type: "array", uniqueItems: true, items: fileErrorDetailSchema } },
} as const;
export type ImportFileError = FromSchema<typeof importErrorSchema>;
const nullableImportErrorSchema = { anyOf: [importErrorSchema, { type: "null" }] } as const;
export const importFileSchema = {
  type: "object", additionalProperties: false,
  required: ["fileId", "filename", "status", "invoiceId", "duplicateOfInvoiceId", "duplicateReason", "error"],
  properties: {
    fileId: uuidSchema,
    filename: { type: "string", minLength: 1 },
    status: importFileStatusSchema,
    invoiceId: nullableUuidSchema,
    duplicateOfInvoiceId: nullableUuidSchema,
    duplicateReason: { anyOf: [{ type: "string", enum: ["content_hash", "invoice_identity"] }, { type: "null" }] },
    error: nullableImportErrorSchema,
  },
} as const;
export const importAcceptedSchema = {
  type: "object", additionalProperties: false,
  required: ["importId", "status", "createdAt", "files"],
  properties: {
    importId: uuidSchema,
    status: { const: "queued" },
    createdAt: timestampSchema,
    files: { type: "array", minItems: 1, maxItems: 100, items: importFileSchema },
  },
} as const;
export const importStatusResponseSchema = {
  type: "object", additionalProperties: false,
  required: ["importId", "status", "createdAt", "updatedAt", "files"],
  properties: {
    importId: uuidSchema,
    status: importStatusSchema,
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
    files: { type: "array", minItems: 1, maxItems: 100, items: importFileSchema },
  },
} as const;
export const importNotFoundSchema = {
  type: "object", additionalProperties: false, required: ["error"],
  properties: { error: { type: "object", additionalProperties: false, required: ["code", "message"],
    properties: { code: { const: "IMPORT_NOT_FOUND" }, message: { const: "Import not found" } } } },
} as const;
export const invalidImportRequestSchema = {
  type: "object", additionalProperties: false, required: ["error"],
  properties: { error: { type: "object", additionalProperties: false, required: ["code", "message"],
    properties: { code: { const: "INVALID_IMPORT_REQUEST" }, message: { const: "Invalid import request" } } } },
} as const;
export const importLimitExceededSchema = {
  type: "object", additionalProperties: false, required: ["error"],
  properties: { error: { type: "object", additionalProperties: false, required: ["code", "message"],
    properties: { code: { const: "IMPORT_LIMIT_EXCEEDED" }, message: { const: "Import limit exceeded" } } } },
} as const;
export const importStorageFailedSchema = {
  type: "object", additionalProperties: false, required: ["error"],
  properties: { error: { type: "object", additionalProperties: false, required: ["code", "message"],
    properties: { code: { const: "IMPORT_STORAGE_FAILED" }, message: { const: "Import storage failed" } } } },
} as const;
export const ImportNotFoundError = { error: { code: "IMPORT_NOT_FOUND", message: "Import not found" } } as const;
export const InvalidImportRequestError = { error: { code: "INVALID_IMPORT_REQUEST", message: "Invalid import request" } } as const;
export const ImportLimitExceededError = { error: { code: "IMPORT_LIMIT_EXCEEDED", message: "Import limit exceeded" } } as const;
export const ImportStorageFailedError = { error: { code: "IMPORT_STORAGE_FAILED", message: "Import storage failed" } } as const;

export type ImportFileStatus = FromSchema<typeof importFileStatusSchema>;
export type ImportStatus = FromSchema<typeof importStatusSchema>;
export type ImportFile = FromSchema<typeof importFileSchema>;
export type ImportAccepted = FromSchema<typeof importAcceptedSchema>;
export type ImportStatusResponse = FromSchema<typeof importStatusResponseSchema>;
