import assert from "node:assert/strict";
import test from "node:test";
import { InvoiceValidationError, publicFileError, safeFieldDetails } from "../src/validation/file-errors.js";

test("public diagnostics expose every unique field/code pair, stripping all raw material", () => {
  const details = safeFieldDetails([
    { field: "dueDate", codes: ["VALUE_AMBIGUOUS", "SOURCE_NOT_FOUND"], quote: "private", stack: "secret" },
    { field: "invoiceNumber", codes: ["VALUE_MISMATCH", "VALUE_MISMATCH"] },
    { field: "dueDate", code: "SOURCE_NOT_FOUND" },
    { field: "private text", code: "SOURCE_NOT_FOUND" },
    { field: "invoice", code: "unsafe /path/private" },
    { field: "currency", codes: [] },
  ]);
  assert.deepEqual(details, [
    { field: "dueDate", code: "VALUE_AMBIGUOUS" }, { field: "dueDate", code: "SOURCE_NOT_FOUND" },
    { field: "invoiceNumber", code: "VALUE_MISMATCH" }, { field: "invoice", code: "VALIDATION_FAILED" },
    { field: "currency", code: "VALIDATION_FAILED" },
  ]);
  assert.deepEqual(new InvoiceValidationError(details).details, details);
  assert.equal(JSON.stringify(details).includes("private"), false);
});
test("legacy raw messages never enter public errors; unknown codes are safely projected", () => {
  assert.deepEqual(publicFileError("UNKNOWN_PRIVATE_CODE"), {
    code: "FILE_PROCESSING_FAILED", message: "This file could not be processed.",
  });
  assert.equal(publicFileError("PROCESSING_INTERRUPTED").details, undefined);
  assert.equal(publicFileError("INVOICE_VALIDATION_FAILED").code, "INVOICE_VALIDATION_FAILED");
  assert.equal(publicFileError("MNB_HTTP_ERROR_503").code, "MNB_HTTP_ERROR_503");
  assert.equal(publicFileError("MNB_SECRET_VALUE").code, "FILE_PROCESSING_FAILED");
  assert.equal(publicFileError("constructor").code, "FILE_PROCESSING_FAILED");
  assert.equal(publicFileError("__proto__").code, "FILE_PROCESSING_FAILED");
});
