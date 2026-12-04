export const invoiceFields = [
  "invoiceNumber", "issuerName", "issuerTaxId", "buyerName", "buyerTaxId",
  "issueDate", "performanceDate", "dueDate", "grossAmount", "currency",
  "direction", "partner",
] as const;

export type InvoiceField = (typeof invoiceFields)[number];
