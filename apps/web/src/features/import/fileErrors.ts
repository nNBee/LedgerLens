import type { FileErrorDetail, ImportFileError } from "@ledgerlens/contracts";

const messages: Record<string, string> = {
  PDF_TEXT_UNREADABLE: "Could not extract usable text from the PDF. Make sure it contains readable text.",
  OWN_COMPANY_TAX_ID_NOT_FOUND: "The configured company tax ID was not found in the extracted document text.",
  INVALID_PDF_CONTENT: "This file is not a readable PDF. Check that the file is valid and complete.",
  PDF_INVALID: "The PDF could not be read.",
  INVOICE_VALIDATION_FAILED: "The invoice data could not be validated reliably.",
  ISSUER_TAX_ID_MISSING: "The issuer tax ID could not be extracted and verified.",
  ISSUER_TAX_ID_UNSUPPORTED: "The issuer tax ID uses an unsupported format.",
  LLM_RESPONSE_TRUNCATED: "The extraction service response was truncated, so the invoice could not be verified.",
  LLM_RESPONSE_INVALID: "The extraction service response could not be interpreted.",
  LLM_UNAVAILABLE: "The extraction service is unavailable. The file could not be processed.",
  PROCESSING_CONFIGURATION_MISSING: "A required processing setting is missing or invalid. Contact the administrator.",
  PROCESSING_INTERRUPTED: "Processing was interrupted when the application restarted.",
  INVOICE_IDENTITY_CONFLICT: "This invoice already exists with different business data. The existing record was kept.",
  MNB_RATE_NOT_FOUND: "No applicable exchange rate was found for the performance date or the preceding 14 days.",
  MNB_RATE_INVALID: "The latest applicable exchange rate is invalid or ambiguous.",
  MNB_TIMEOUT: "The exchange-rate service timed out.",
  MNB_NETWORK_ERROR: "The exchange-rate service is unavailable.",
  MNB_SOAP_FAULT: "The exchange-rate service returned an error.",
  MNB_INVALID_RESPONSE: "The exchange-rate service response could not be interpreted.",
  FILE_PROCESSING_FAILED: "The file could not be processed and was not included in reports.",
};

const subjects: Record<FileErrorDetail["field"], string> = {
  invoice: "The invoice", invoiceNumber: "The invoice number", issuerName: "The issuer name", issuerTaxId: "The issuer tax ID",
  buyerName: "The buyer name", buyerTaxId: "The buyer tax ID", issueDate: "The issue date",
  performanceDate: "The performance date", dueDate: "The due date", grossAmount: "The gross amount",
  currency: "The currency", direction: "The direction", partner: "The partner",
};
const category = (codes: string[]) => new Set(codes);
const missing = category(["FIELD_MISSING", "MISSING_VALUE", "VALUE_MISSING", "EMPTY_SOURCE", "LABEL_WITHOUT_SOURCE_VALUE"]);
const ambiguous = category(["VALUE_AMBIGUOUS", "SOURCE_VALUE_AMBIGUOUS", "MULTIPLE_SOURCE_VALUES", "MULTIPLE_SOURCE_OCCURRENCES",
  "MULTIPLE_INVOICE_NUMBER_CANDIDATES", "INVOICE_NUMBER_VALUE_NOT_UNAMBIGUOUS", "SCALAR_OCCURRENCE_BOUNDARY_AMBIGUOUS",
  "AMOUNT_BOUNDARY_AMBIGUOUS", "CONFLICTING_DOCUMENT_FORMAT"]);
const reference = category(["SOURCE_NOT_FOUND", "SOURCE_QUOTE_NOT_FOUND", "SOURCE_QUOTE_AMBIGUOUS", "INVALID_RANGE", "SNAPSHOT_MISMATCH",
  "COLUMN_OR_OVERLAP", "OVERLAPPING_RANGES", "SKIPPED_SOURCE_TEXT", "SCALAR_REFERENCE_INCOMPLETE", "AMOUNT_REFERENCE_INCOMPLETE",
  "AMOUNT_REFERENCE_FOREIGN", "LABEL_VALUE_REFERENCE_UNLINKED", "FOREIGN_VALUE_REFERENCE_LABEL"]);
const conflicting = category(["COMPETING_ROLE_VALUES", "COMPETING_ROLE_LABELS", "CONFLICTING_ROLE_LABEL", "CONFLICTING_COMPLETE_SOURCE_VALUES",
  "COMPANY_NAME_TAX_ID_CONTRADICTION", "TOTAL_CURRENCY_CONTRADICTION", "PARTY_ROLE_SOURCE_COLLISION", "DERIVED_DIRECTION_MISMATCH",
  "DERIVED_PARTNER_MISMATCH", "COMPANY_MUST_MATCH_EXACTLY_ONE_PARTY"]);

export function fieldErrorMessage(detail: FileErrorDetail): string {
  const subject = Object.hasOwn(subjects, detail.field) ? subjects[detail.field] : "The invoice";
  if (detail.code === "INCOMPLETE_AMOUNT_REFERENCE") return "The amount reference omits part of a number group.";
  if (detail.code === "FOREIGN_AMOUNT_REFERENCE") return "The amount reference includes another amount or an unrelated number fragment.";
  if (missing.has(detail.code)) return `${subject} value could not be extracted or verified.`;
  if (ambiguous.has(detail.code)) return `${subject} is ambiguous.`;
  if (reference.has(detail.code)) return `${subject} has an invalid or unverifiable PDF source reference.`;
  if (conflicting.has(detail.code)) return `${subject} conflicts with other data or source evidence.`;
  if (detail.code === "VALUE_MISMATCH") return `${subject} does not match the cited PDF text.`;
  if (detail.code === "INVOICE_NUMBER_CONTAINS_LABEL") return "The invoice number includes its field label; only the identifier is accepted.";
  if (detail.code === "INVALID_CANDIDATE_FORMAT") return `${subject} has an invalid extracted format.`;
  if (detail.code.startsWith("UNSUPPORTED_SOURCE_") || detail.code.startsWith("INVALID_SOURCE_")) return `${subject} uses a source format that could not be interpreted safely.`;
  if (detail.code === "ROLE_EVIDENCE_MISSING" || detail.code === "AMBIGUOUS_BILINGUAL_ROLE") return `${subject} field role could not be verified unambiguously.`;
  return detail.field === "invoice" ? "" : `${subject} could not be validated.`;
}

export function fileErrorMessages(error: ImportFileError): { summary: string; details: string[] } {
  return {
    summary: (Object.hasOwn(messages, error.code) ? messages[error.code] : undefined) ?? (/^MNB_HTTP_ERROR_[1-5]\d\d$/u.test(error.code)
      ? "The exchange-rate service returned an HTTP error." : messages.FILE_PROCESSING_FAILED),
    details: [...new Set((error.details ?? [])
      .filter(detail => !(detail.field === "invoice" && ["VALIDATION_FAILED", "INVOICE_REJECTED"].includes(detail.code)))
      .map(fieldErrorMessage).filter(Boolean))],
  };
}
