import type { ImportAccepted, ImportFile, ImportStatusResponse } from "@ledgerlens/contracts";

export const MAX_IMPORT_FILES = 100;
export const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_IMPORT_REQUEST_BYTES = 500 * 1024 * 1024;
export const ACTIVE_IMPORT_STORAGE_KEY = "ledgerlens.activeImportId";

export function validateImportFiles(files: readonly Pick<File, "name" | "size" | "type">[]): string | null {
  if (files.length === 0) return "Select at least one PDF file.";
  if (files.length > MAX_IMPORT_FILES) return "You can upload up to 100 PDFs at a time.";
  if (files.some(file => !file.name.toLowerCase().endsWith(".pdf") ||
    (file.type !== "application/pdf" && file.type !== "application/octet-stream" && file.type !== ""))) {
    return "Only PDF files can be uploaded.";
  }
  if (files.some(file => file.size > MAX_IMPORT_FILE_BYTES)) return "Each PDF must be 25 MiB or smaller.";
  if (files.reduce((total, file) => total + file.size, 0) > MAX_IMPORT_REQUEST_BYTES) {
    return "The files exceed the 500 MiB total limit. The server also checks the full request size.";
  }
  return null;
}

export function isImportId(value: string | null): value is string {
  return Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value));
}

export interface ImportResultCounts {
  imported: number;
  duplicate: number;
  failed: number;
  conflict: number;
}

export function countImportResults(files: readonly Pick<ImportFile, "status">[]): ImportResultCounts {
  return files.reduce<ImportResultCounts>((counts, file) => {
    if (file.status === "imported") counts.imported++;
    else if (file.status === "duplicate") counts.duplicate++;
    else if (file.status === "failed") counts.failed++;
    else if (file.status === "conflict") counts.conflict++;
    return counts;
  }, { imported: 0, duplicate: 0, failed: 0, conflict: 0 });
}

export function formatImportResultSummary(counts: ImportResultCounts): string {
  const parts: string[] = [];
  if (counts.imported > 0) parts.push(`${counts.imported.toLocaleString("en-GB")} imported`);
  if (counts.duplicate > 0) parts.push(`${counts.duplicate.toLocaleString("en-GB")} duplicate`);
  if (counts.failed > 0) parts.push(`${counts.failed.toLocaleString("en-GB")} failed`);
  if (counts.conflict > 0) parts.push(`${counts.conflict.toLocaleString("en-GB")} conflict`);
  const total = counts.imported + counts.duplicate + counts.failed + counts.conflict;
  return `${total.toLocaleString("en-GB")} ${total === 1 ? "file" : "files"} processed${parts.length ? `: ${parts.join(" · ")}` : ""}`;
}

export function uploadErrorMessage(status: number, code?: string): string {
  if (status === 400 || code === "INVALID_IMPORT_REQUEST") return "The upload request is invalid. Make sure you selected only PDF files.";
  if (status === 413 || code === "IMPORT_LIMIT_EXCEEDED") return "The upload exceeds the file count or size limit.";
  if (status === 500 || code === "IMPORT_STORAGE_FAILED") return "The server could not save the upload. Please try again later.";
  return "The upload result is unknown. The files were not sent again; check the import status before retrying.";
}

export function postImport(files: readonly File[], onProgress: (percent: number) => void): Promise<ImportAccepted> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/imports");
    request.responseType = "json";
    request.setRequestHeader("accept", "application/json");
    request.upload.addEventListener("progress", event => {
      if (event.lengthComputable) onProgress(Math.min(100, Math.floor(event.loaded / event.total * 100)));
    });
    request.addEventListener("error", () => reject(new Error(uploadErrorMessage(0))));
    request.addEventListener("timeout", () => reject(new Error(uploadErrorMessage(0))));
    request.addEventListener("abort", () => reject(new Error("Upload interrupted; the result is unknown.")));
    request.addEventListener("load", () => {
      if (request.status !== 202) {
        const body = request.response as { error?: { code?: string } } | null;
        reject(new Error(uploadErrorMessage(request.status, body?.error?.code)));
        return;
      }
      const body = request.response as ImportAccepted | null;
      if (!body || body.status !== "queued" || !isImportId(body.importId) || !Array.isArray(body.files) || body.files.length === 0) {
        reject(new Error(uploadErrorMessage(0)));
        return;
      }
      resolve(body);
    });
    const form = new FormData();
    for (const file of files) form.append("files", file, file.name);
    request.send(form);
  });
}

export function isTerminalImport(status: ImportStatusResponse["status"]): boolean {
  return status === "completed" || status === "completed_with_errors";
}
