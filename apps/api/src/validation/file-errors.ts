import type { FileErrorDetail, ImportFileError } from "@ledgerlens/contracts";

export const PROCESSING_FAILURES: Record<string, { code: string; message: string }> = {
  PDF_TEXT_UNREADABLE: { code: "PDF_TEXT_UNREADABLE", message: "Usable PDF text could not be extracted." },
  OWN_COMPANY_TAX_ID_NOT_FOUND: { code: "OWN_COMPANY_TAX_ID_NOT_FOUND", message: "The configured company tax identifier was not found in extracted text." },
  INVALID_PDF_CONTENT: { code: "INVALID_PDF_CONTENT", message: "The uploaded file does not have a valid PDF signature." },
  LLM_RESPONSE_TRUNCATED: { code: "LLM_RESPONSE_TRUNCATED", message: "The extraction response was incomplete." },
  LLM_VALIDATION_FAILED: { code: "INVOICE_VALIDATION_FAILED", message: "Required invoice fields could not be validated." },
  LLM_REQUEST_FAILED: { code: "LLM_UNAVAILABLE", message: "Invoice extraction is temporarily unavailable." },
  LLM_RESPONSE_INVALID: { code: "LLM_RESPONSE_INVALID", message: "The extraction response could not be read." },
  OPENROUTER_API_KEY_MISSING: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  OPENROUTER_MODEL_MISSING: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  OPENROUTER_PROVIDER_MISSING: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  COMPANY_CONFIGURATION_MISSING: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  OPENROUTER_MODEL_OR_PROVIDER_FORMAT_INVALID: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  OPENROUTER_MAX_COMPLETION_TOKENS_INVALID: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  OPENROUTER_REASONING_EFFORT_INVALID: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  COMPANY_CONFIGURATION_INVALID: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  PINNED_STRUCTURED_PROVIDER_UNAVAILABLE: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  PINNED_PROVIDER_CAPABILITIES_UNAVAILABLE: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  REASONING_EFFORT_UNSUPPORTED: { code: "PROCESSING_CONFIGURATION_MISSING", message: "Invoice processing is not configured." },
  PRICING_CHECK_FAILED: { code: "LLM_UNAVAILABLE", message: "Invoice extraction is temporarily unavailable." },
  LLM_NETWORK_ERROR: { code: "LLM_UNAVAILABLE", message: "Invoice extraction is temporarily unavailable." },
  PROVIDER_PREFLIGHT_FAILED: { code: "LLM_UNAVAILABLE", message: "Invoice extraction is temporarily unavailable." },
  ISSUER_TAX_ID_MISSING: { code: "ISSUER_TAX_ID_MISSING", message: "The issuer tax identifier is required." },
  ISSUER_TAX_ID_UNSUPPORTED: { code: "ISSUER_TAX_ID_UNSUPPORTED", message: "The issuer tax identifier is missing or unsupported." },
};

const fields = new Set(["invoice", "invoiceNumber", "issuerName", "issuerTaxId", "buyerName", "buyerTaxId", "issueDate",
  "performanceDate", "dueDate", "grossAmount", "currency", "direction", "partner"]);
// Only application-owned diagnostics may leave the processing boundary.
const diagnosticCodes = new Set([
  "AMBIGUOUS_BILINGUAL_ROLE",
  "CANDIDATE_INPUT_INVALID",
  "COLUMN_OR_OVERLAP",
  "COMPANY_MUST_MATCH_EXACTLY_ONE_PARTY",
  "COMPANY_NAME_TAX_ID_CONTRADICTION",
  "COMPETING_ROLE_LABELS",
  "COMPETING_ROLE_VALUES",
  "CONFLICTING_COMPLETE_SOURCE_VALUES",
  "CONFLICTING_DOCUMENT_FORMAT",
  "CONFLICTING_LINE_BOUNDARY",
  "CONFLICTING_ROLE_LABEL",
  "CONTEXT_HINT",
  "CROSS_PAGE_FRAGMENTS",
  "DERIVED_DIRECTION_MISMATCH",
  "DERIVED_FIELD_PENDING",
  "DERIVED_PARTNER_MISMATCH",
  "DISCONTINUOUS_NAME_BLOCK",
  "DOCUMENT_DMY",
  "DOCUMENT_MDY",
  "EIN_LABEL_REQUIRED",
  "EMPTY_SOURCE",
  "INCOMPLETE_AMOUNT_REFERENCE",
  "FOREIGN_AMOUNT_REFERENCE",
  "FIELD_MISSING",
  "FOREIGN_VALUE_REFERENCE_LABEL",
  "INTERVENING_SOURCE",
  "INVALID_CANDIDATE",
  "INVALID_CANDIDATE_FORMAT",
  "INVALID_DEPENDENCIES",
  "INVALID_RANGE",
  "INVALID_SOURCE_AMOUNT",
  "INVALID_SOURCE_DATE",
  "INVALID_SOURCE_TAX_ID",
  "INVOICE_NUMBER_CONTAINS_LABEL",
  "INVOICE_NUMBER_LABEL_NOT_AT_START",
  "INVOICE_NUMBER_SOURCE_INVALID",
  "INVOICE_NUMBER_VALUE_NOT_UNAMBIGUOUS",
  "INVOICE_REJECTED",
  "LABEL_CONTEXT",
  "LABEL_VALUE_REFERENCE_UNLINKED",
  "LABEL_WITHOUT_SOURCE_VALUE",
  "MULTIPLE_INVOICE_NUMBER_CANDIDATES",
  "MULTIPLE_SOURCE_OCCURRENCES",
  "MULTIPLE_SOURCE_VALUES",
  "NO_DOCUMENT_FORMAT",
  "OMITTED_AMOUNT_SIGN",
  "OVERLAPPING_RANGES",
  "PARTIAL_ITEM_BOUNDARY",
  "PARTNER_DEPENDENCY_NOT_ACCEPTED",
  "PARTY_ROLE_SOURCE_COLLISION",
  "ROLE_EVIDENCE_MISSING",
  "SCALAR_OCCURRENCE_BOUNDARY_AMBIGUOUS",
  "SCALAR_REFERENCE_INCOMPLETE",
  "SKIPPED_SOURCE_TEXT",
  "SNAPSHOT_MISMATCH",
  "SOURCE_NOT_FOUND",
  "SOURCE_QUOTE_AMBIGUOUS",
  "SOURCE_QUOTE_NOT_FOUND",
  "SOURCE_VALUE_AMBIGUOUS",
  "STRUCTURED_RESPONSE_INVALID",
  "TOO_MANY_FRAGMENT_INTERPRETATIONS",
  "TOTAL_CURRENCY_CONTRADICTION",
  "UNSUPPORTED_AMOUNT_SIGN_CONTEXT",
  "UNSUPPORTED_FRAGMENT_GEOMETRY",
  "UNSUPPORTED_MULTILINE_VALUE",
  "UNSUPPORTED_SOURCE_AMOUNT_SIGN",
  "UNSUPPORTED_SOURCE_CURRENCY",
  "UNSUPPORTED_SOURCE_DATE",
  "VALIDATION_FAILED",
  "VALUE_AMBIGUOUS",
  "VALUE_MISMATCH",
]);
export function safeFieldDetails(issues: readonly unknown[]): FileErrorDetail[] {
  const details: FileErrorDetail[] = [];
  for (const issue of issues) {
    if (!issue || typeof issue !== "object") continue;
    const value = issue as { field?: unknown; code?: unknown; codes?: unknown };
    if (typeof value.field !== "string" || !fields.has(value.field)) continue;
    const codes = Array.isArray(value.codes) && value.codes.length ? value.codes : [value.code];
    for (const raw of codes) {
      const code = typeof raw === "string" && diagnosticCodes.has(raw) ? raw : "VALIDATION_FAILED";
      if (!details.some(detail => detail.field === value.field && detail.code === code))
        details.push({ field: value.field as FileErrorDetail["field"], code });
    }
  }
  return details;
}
export class InvoiceValidationError extends Error {
  readonly details: FileErrorDetail[];
  constructor(issues: readonly unknown[], code = "LLM_VALIDATION_FAILED") {
    super(code); this.details = safeFieldDetails(issues);
  }
}
const mnbCodes = new Set(["MNB_RATE_NOT_FOUND", "MNB_RATE_INVALID", "MNB_TIMEOUT", "MNB_NETWORK_ERROR", "MNB_SOAP_FAULT", "MNB_INVALID_RESPONSE"]);
const extraMessages: Record<string, string> = {
  INVOICE_VALIDATION_FAILED: "Required invoice fields could not be validated.",
  INVOICE_IDENTITY_CONFLICT: "This invoice identity has different business data.",
  PROCESSING_INTERRUPTED: "Processing was interrupted by a restart",
  FILE_PROCESSING_FAILED: "This file could not be processed.",
  PDF_INVALID: "The PDF could not be read.",
};
export function publicFileError(code: string, details?: readonly unknown[]): ImportFileError {
  const known = Object.values(PROCESSING_FAILURES).find(value => value.code === code);
  const safeCode = known || Object.hasOwn(extraMessages, code) || (mnbCodes.has(code) || /^MNB_HTTP_ERROR_[1-5]\d\d$/u.test(code)) ? code : "FILE_PROCESSING_FAILED";
  const message = known?.message ?? (Object.hasOwn(extraMessages, safeCode) ? extraMessages[safeCode] : undefined) ?? "The exchange rate could not be resolved.";
  return { code: safeCode, message, ...(details === undefined ? {} : { details: safeFieldDetails(details) }) };
}
