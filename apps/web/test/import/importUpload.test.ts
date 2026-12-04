import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_IMPORT_FILE_BYTES, MAX_IMPORT_FILES, MAX_IMPORT_REQUEST_BYTES, countImportResults,
  formatImportResultSummary, isImportId, uploadErrorMessage, validateImportFiles,
} from "../../src/features/import/importUpload";

const file = (size = 1, name = "invoice.pdf", type = "application/pdf") => ({ name, size, type });

test("import preflight enforces file count and per-file size, with inclusive limits", () => {
  assert.equal(validateImportFiles(Array.from({ length: MAX_IMPORT_FILES }, () => file())), null);
  assert.match(validateImportFiles(Array.from({ length: MAX_IMPORT_FILES + 1 }, () => file())) ?? "", /100/u);
  assert.equal(validateImportFiles([file(MAX_IMPORT_FILE_BYTES)]), null);
  assert.match(validateImportFiles([file(MAX_IMPORT_FILE_BYTES + 1)]) ?? "", /25 MiB/u);
  assert.match(validateImportFiles([file(1, "invoice.txt")]) ?? "", /PDF/u);
  assert.match(validateImportFiles([]) ?? "", /at least one/u);
});

test("request-size preflight checks the summed file bytes", () => {
  assert.equal(validateImportFiles(Array.from({ length: 20 }, () => file(MAX_IMPORT_FILE_BYTES))), null);
  assert.match(validateImportFiles([...Array.from({ length: 20 }, () => file(MAX_IMPORT_FILE_BYTES)), file(1)]) ?? "", /500 MiB/u);
  assert.equal(MAX_IMPORT_FILE_BYTES * 20, MAX_IMPORT_REQUEST_BYTES);
});

test("duplicate result summaries count outcomes independently and omit zero categories", () => {
  const singleDuplicate = countImportResults([{ status: "duplicate" }]);
  assert.deepEqual(singleDuplicate, { imported: 0, duplicate: 1, failed: 0, conflict: 0 });
  assert.equal(formatImportResultSummary(singleDuplicate), "1 file processed: 1 duplicate");

  const mixed = countImportResults([
    { status: "imported" }, { status: "imported" }, { status: "imported" },
    { status: "duplicate" }, { status: "failed" }, { status: "conflict" },
  ]);
  assert.deepEqual(mixed, { imported: 3, duplicate: 1, failed: 1, conflict: 1 });
  assert.equal(formatImportResultSummary(mixed), "6 files processed: 3 imported · 1 duplicate · 1 failed · 1 conflict");

  assert.equal(formatImportResultSummary({ imported: 2, duplicate: 0, failed: 0, conflict: 0 }),
    "2 files processed: 2 imported");
});

test("only UUID-shaped accepted import IDs are eligible for persistence", () => {
  assert.equal(isImportId("11111111-1111-4111-8111-111111111111"), true);
  assert.equal(isImportId("invoice-number"), false);
  assert.equal(isImportId(null), false);
});

test("package-level upload failures use safe English messages", () => {
  assert.match(uploadErrorMessage(400), /upload request is invalid/u);
  assert.match(uploadErrorMessage(413, "IMPORT_LIMIT_EXCEEDED"), /size limit/u);
  assert.match(uploadErrorMessage(500, "IMPORT_STORAGE_FAILED"), /save the upload/u);
  assert.match(uploadErrorMessage(0), /were not sent again/u);
});
