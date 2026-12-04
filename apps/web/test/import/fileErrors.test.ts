import assert from "node:assert/strict";
import test from "node:test";
import { fileErrorMessages, fieldErrorMessage } from "../../src/features/import/fileErrors.ts";

test("all distinct displayable field errors are English and never use raw error text", () => {
  assert.deepEqual(fileErrorMessages({ code: "INVOICE_VALIDATION_FAILED", message: "private /internal/path quote", details: [
    { field: "dueDate", code: "VALUE_AMBIGUOUS" }, { field: "invoiceNumber", code: "VALUE_MISMATCH" },
    { field: "buyerTaxId", code: "SOURCE_NOT_FOUND" }, { field: "buyerTaxId", code: "SOURCE_NOT_FOUND" },
  ] }), { summary: "The invoice data could not be validated reliably.", details: [
    "The due date is ambiguous.", "The invoice number does not match the cited PDF text.",
    "The buyer tax ID has an invalid or unverifiable PDF source reference.",
  ] });
});
test("legacy, unknown and infrastructure codes receive safe explanations without invented details", () => {
  for (const code of ["INVALID_PDF_CONTENT", "PDF_INVALID", "LLM_UNAVAILABLE", "LLM_RESPONSE_TRUNCATED", "MNB_TIMEOUT",
    "MNB_RATE_NOT_FOUND", "MNB_RATE_INVALID", "MNB_HTTP_ERROR_503", "PROCESSING_CONFIGURATION_MISSING", "PROCESSING_INTERRUPTED", "INVOICE_IDENTITY_CONFLICT", "UNKNOWN_FUTURE_CODE", "constructor", "__proto__"]) {
    const messages = fileErrorMessages({ code, message: "DO_NOT_DISPLAY raw model response secret" });
    assert.deepEqual(messages.details, []);
    assert.ok(messages.summary.length > 10);
    assert.ok(!messages.summary.includes("DO_NOT_DISPLAY"));
  }
  assert.equal(fileErrorMessages({ code: "UNKNOWN_FUTURE_CODE", message: "unsafe" }).summary,
    "The file could not be processed and was not included in reports.");
});
test("missing, uncertain, reference, conflicting and unknown diagnostics remain distinct", () => {
  const messages = ["VALUE_MISSING", "VALUE_AMBIGUOUS", "SOURCE_QUOTE_NOT_FOUND", "COMPETING_ROLE_VALUES", "FUTURE_RULE"]
    .map(code => fieldErrorMessage({ field: "grossAmount", code }));
  assert.equal(new Set(messages).size, 5);
  assert.ok(messages.every(message => !message.includes("missing from the PDF")));
});

test("actual amount-reference diagnostics remain distinct and redundant invoice summaries disappear", () => {
  const messages=fileErrorMessages({code:"INVOICE_VALIDATION_FAILED",message:"unused",details:[
    {field:"invoice",code:"INVOICE_REJECTED"},{field:"invoice",code:"VALIDATION_FAILED"},
    {field:"invoice",code:"STRUCTURED_RESPONSE_INVALID"},{field:"invoice",code:"FUTURE_RULE"},
    {field:"grossAmount",code:"INCOMPLETE_AMOUNT_REFERENCE"},{field:"grossAmount",code:"FOREIGN_AMOUNT_REFERENCE"},
    {field:"dueDate",code:"VALUE_AMBIGUOUS"},
  ]});
  assert.deepEqual(messages.details,["The amount reference omits part of a number group.",
    "The amount reference includes another amount or an unrelated number fragment.",
    "The due date is ambiguous."]);
  assert.equal(fileErrorMessages({code:"OWN_COMPANY_TAX_ID_NOT_FOUND",message:"unused"}).summary,
    "The configured company tax ID was not found in the extracted document text.");
});
