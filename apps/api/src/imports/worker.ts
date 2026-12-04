import { InvoiceValidationError, PROCESSING_FAILURES } from "../validation/file-errors.js";
import { createHash } from "node:crypto";
import { readFile, mkdir, rm, readdir, open } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { CompanyIdentity } from "../validation/invoice-roles.js";
import { extractInvoiceWithLlm } from "../llm/extractor.js";
import { prepareValidatedInvoice } from "../invoices/processing.js";
import {
  activeFileHashOwner, claimQueuedFile, createImport, findInvoiceByIdentity, invoiceBusinessFieldsMatch, issuerIdentityKey,
  listInterruptedStagedPaths, lookupSuccessfulHash, normalizeInvoiceNumber, persistImportedFile, recoverImportQueue,
  listReferencedStagedPaths, reserveFileHash, releaseFileHash, updateTerminalFile,
  type AcceptedInvoice, type StagedImportFile,
} from "./store.js";
import type { ProcessedInvoice } from "../invoices/store.js";
import type { LocalRunMeasurement, MeasurementIdentity } from "../measurement/run.js";

export const IMPORT_MAX_FILES = 100;
export const IMPORT_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const IMPORT_MAX_REQUEST_BYTES = 500 * 1024 * 1024;

export type ImportWorkerOptions = {
  stagingDir: string;
  company?: CompanyIdentity;
  llmFetcher?: typeof fetch;
  mnbFetcher?: typeof fetch;
  extractor?: (bytes: Uint8Array, company: CompanyIdentity, identity?: MeasurementIdentity) => Promise<{
    fields: ProcessedInvoice["fields"]; evidence: unknown; processing: unknown;
  }>;
  prepare?: typeof prepareValidatedInvoice;
  measurement?: LocalRunMeasurement;
};

function errorInfo(error: unknown) {
  const raw = error instanceof Error ? error.message : "";
  if (Object.hasOwn(PROCESSING_FAILURES, raw)) return { ...PROCESSING_FAILURES[raw],
    ...(error instanceof InvoiceValidationError ? { details: error.details } : {}) };
  const mnb = /^((?:MNB_[A-Z0-9_]+)):/u.exec(raw)?.[1];
  if (mnb) return { code: mnb, message: "The exchange rate could not be resolved." };
  return { code: "FILE_PROCESSING_FAILED", message: "This file could not be processed." };
}

export class ImportWorker {
  private active = new Set<Promise<void>>();
  private started = false;
  private stopping = false;
  private stopPromise: Promise<void> | undefined;
  private readonly extractor: NonNullable<ImportWorkerOptions["extractor"]>;
  private readonly prepare: typeof prepareValidatedInvoice;

  constructor(private readonly db: DatabaseSync, private readonly options: ImportWorkerOptions) {
    this.extractor = options.extractor ?? ((bytes, company, identity) => extractInvoiceWithLlm(bytes, company, {
      fetcher: options.llmFetcher, measurement: options.measurement, identity,
    }));
    this.prepare = options.prepare ?? prepareValidatedInvoice;
  }

  async start() {
    if (this.started) return;
    this.started = true;
    await mkdir(this.options.stagingDir, { recursive: true });
    const interruptedPaths = listInterruptedStagedPaths(this.db);
    recoverImportQueue(this.db);
    await Promise.all(interruptedPaths.map(path => rm(path, { force: true })));
    const referenced = new Set(listReferencedStagedPaths(this.db).map(path => resolve(path)));
    const staged = await readdir(this.options.stagingDir, { withFileTypes: true });
    await Promise.all(staged.filter(entry => entry.isFile()).map(entry => {
      const path = resolve(this.options.stagingDir, entry.name);
      return referenced.has(path) ? Promise.resolve() : rm(path, { force: true });
    }));
    this.pump();
  }

  stop() {
    if (!this.stopPromise) {
      this.stopping = true;
      this.stopPromise = Promise.allSettled([...this.active]).then(() => undefined);
    }
    return this.stopPromise;
  }

  enqueue() { this.pump(); }

  async accept(files: StagedImportFile[]) {
    await mkdir(this.options.stagingDir, { recursive: true });
    const stagingDirectory = await open(this.options.stagingDir, "r");
    try { await stagingDirectory.sync(); } finally { await stagingDirectory.close(); }
    const accepted = createImport(this.db, files);
    await this.options.measurement?.beginImport(accepted.importId, accepted.files.map(file => file.fileId));
    this.enqueue();
    return accepted;
  }

  private pump() {
    if (this.stopping) return;
    while (this.active.size < 2) {
      const file = claimQueuedFile(this.db);
      if (!file) return;
      let task!: Promise<void>;
      task = this.process(file).finally(() => {
        this.active.delete(task);
        this.pump();
      });
      this.active.add(task);
    }
  }

  private async process(file: { fileId: string; importId: string; filename: string; path: string; sha256: string }) {
    let hashReserved = false;
    const identity = { importId: file.importId, fileId: file.fileId };
    const terminal = async (status: string, extra: Record<string, unknown>, persist: () => void) => {
      persist();
      await this.options.measurement?.record({ type: "file_result", ...identity, status, ...extra });
      await this.options.measurement?.markComplete(file.importId);
    };
    try {
      while (!hashReserved) {
        const reservation = reserveFileHash(this.db, file.sha256, file.fileId);
        if (reservation.kind === "successful") {
          await terminal("duplicate", { reason: "content_hash" }, () => updateTerminalFile(this.db, file.fileId, file.importId,
            { status: "duplicate", invoiceId: reservation.invoiceId, reason: "content_hash" }));
          return;
        }
        if (reservation.kind === "acquired") {
          hashReserved = true;
          break;
        }
        await new Promise(resolveWait => setTimeout(resolveWait, 25));
        const successful = lookupSuccessfulHash(this.db, file.sha256);
        if (successful) {
          await terminal("duplicate", { reason: "content_hash" }, () => updateTerminalFile(this.db, file.fileId, file.importId,
            { status: "duplicate", invoiceId: successful, reason: "content_hash" }));
          return;
        }
        if (!activeFileHashOwner(this.db, file.sha256)) continue;
      }
      const bytes = await readFile(file.path);
      if (Buffer.from(bytes).subarray(0, 5).toString("ascii") !== "%PDF-") throw new Error("INVALID_PDF_CONTENT");
      if (!this.options.company) throw new Error("COMPANY_CONFIGURATION_MISSING");
      const extracted = await this.extractor(bytes, this.options.company, identity);
      const issuerIdentity = issuerIdentityKey(extracted.fields.issuerTaxId);
      const normalizedInvoiceNumber = normalizeInvoiceNumber(extracted.fields.invoiceNumber);
      const existing = findInvoiceByIdentity(this.db, issuerIdentity, normalizedInvoiceNumber);
      if (existing) {
        if (invoiceBusinessFieldsMatch(existing.payload, { ...existing.payload, fields: extracted.fields })) {
          await terminal("duplicate", { reason: "invoice_identity" }, () => updateTerminalFile(this.db, file.fileId, file.importId,
            { status: "duplicate", invoiceId: existing.id, reason: "invoice_identity" }, new Date(), file.sha256));
        } else {
          await terminal("conflict", { code: "INVOICE_IDENTITY_CONFLICT" }, () => updateTerminalFile(this.db, file.fileId, file.importId,
            { status: "conflict", code: "INVOICE_IDENTITY_CONFLICT", message: "This invoice identity has different business data." }));
        }
        return;
      }
      const invoice = await this.prepare(this.db, extracted.fields, {
        fetcher: this.options.mnbFetcher,
        onMnbObservation: this.options.measurement ? (observation) => this.options.measurement!.recordMnb(identity, observation) : undefined,
      });
      const accepted: AcceptedInvoice = {
        invoice, issuerIdentity, normalizedInvoiceNumber, evidence: extracted.evidence, processing: extracted.processing,
      };
      try {
        persistImportedFile(this.db, { fileId: file.fileId, importId: file.importId, hash: file.sha256, accepted });
        await this.options.measurement?.record({ type: "file_result", ...identity, status: "imported" });
        await this.options.measurement?.markComplete(file.importId);
      } catch (error) {
        const raced = findInvoiceByIdentity(this.db, issuerIdentity, normalizedInvoiceNumber);
        if (!raced) throw error;
        if (invoiceBusinessFieldsMatch(raced.payload, { ...raced.payload, fields: extracted.fields })) {
          await terminal("duplicate", { reason: "invoice_identity" }, () => updateTerminalFile(this.db, file.fileId, file.importId,
            { status: "duplicate", invoiceId: raced.id, reason: "invoice_identity" }, new Date(), file.sha256));
        } else {
          await terminal("conflict", { code: "INVOICE_IDENTITY_CONFLICT" }, () => updateTerminalFile(this.db, file.fileId, file.importId,
            { status: "conflict", code: "INVOICE_IDENTITY_CONFLICT", message: "This invoice identity has different business data." }));
        }
      }
    } catch (error) {
      const result = errorInfo(error);
      try { await terminal("failed", { errorCode: result.code }, () => updateTerminalFile(this.db, file.fileId, file.importId, { status: "failed", ...result })); } catch { /* keep worker alive */ }
    } finally {
      if (hashReserved) releaseFileHash(this.db, file.sha256, file.fileId);
      await rm(file.path, { force: true }).catch(() => undefined);
    }
  }
}

export function sha256File(bytes: Uint8Array) { return createHash("sha256").update(bytes).digest("hex"); }
export function generatedStagingPath(stagingDir: string, fileId: string) { return resolve(stagingDir, `${fileId}.pdf`); }
export function safeDisplayFilename(filename: string) {
  const leaf = basename(filename.replaceAll("\\", "/")).replace(/[\r\n\u0000-\u001f\u007f]/gu, "_").slice(0, 255);
  return leaf || "invoice.pdf";
}
export type ImportFields = ProcessedInvoice["fields"];
