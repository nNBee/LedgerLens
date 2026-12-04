import { publicFileError } from "../validation/file-errors.js";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ImportFile, ImportStatusResponse, FileErrorDetail } from "@ledgerlens/contracts";
import type { ProcessedInvoice } from "../invoices/store.js";
import { taxEntityKey } from "../validation/tax-identity.js";

export type StagedImportFile = { filename: string; path: string; sha256: string };
export type FileOutcome = { status: "duplicate"; invoiceId: string; reason: "content_hash" | "invoice_identity" } |
  { status: "conflict"; code: "INVOICE_IDENTITY_CONFLICT"; message: string } |
  { status: "failed"; code: string; message: string; details?: FileErrorDetail[] };
export type AcceptedInvoice = {
  invoice: ProcessedInvoice;
  issuerIdentity: string;
  normalizedInvoiceNumber: string;
  evidence: unknown;
  processing: unknown;
};

export function ensureImportStore(db: DatabaseSync) {
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, payload TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS imports (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL CHECK(status IN ('queued','processing','completed','completed_with_errors')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS import_files (
      id TEXT PRIMARY KEY,
      import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,
      filename TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued','processing','imported','duplicate','conflict','failed')),
      staging_path TEXT,
      sha256 TEXT NOT NULL,
      invoice_id TEXT,
      duplicate_of_invoice_id TEXT,
      duplicate_reason TEXT CHECK(duplicate_reason IS NULL OR duplicate_reason IN ('content_hash','invoice_identity')),
      error_code TEXT,
      error_message TEXT,
      evidence_json TEXT,
      processing_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS import_files_queue_idx ON import_files(status, created_at);
    CREATE TABLE IF NOT EXISTS successful_file_hashes (
      sha256 TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL REFERENCES invoices(id),
      first_seen_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS active_file_hashes (
      sha256 TEXT PRIMARY KEY,
      file_id TEXT NOT NULL UNIQUE REFERENCES import_files(id) ON DELETE CASCADE
    ) STRICT;
  `);
  const fileColumns = db.prepare("PRAGMA table_info(import_files)").all() as { name: string }[];
  if (!fileColumns.some(column => column.name === "error_details_json"))
    db.exec("ALTER TABLE import_files ADD COLUMN error_details_json TEXT");
  const columns = db.prepare("PRAGMA table_info(invoices)").all() as { name: string }[];
  if (!columns.some(column => column.name === "issuer_identity")) {
    db.exec("ALTER TABLE invoices ADD COLUMN issuer_identity TEXT");
  }
  if (!columns.some(column => column.name === "normalized_invoice_number")) {
    db.exec("ALTER TABLE invoices ADD COLUMN normalized_invoice_number TEXT");
  }
  const legacy = db.prepare("SELECT id,payload FROM invoices WHERE issuer_identity IS NULL OR normalized_invoice_number IS NULL")
    .all() as { id: string; payload: string }[];
  const migrate = db.prepare("UPDATE invoices SET issuer_identity=?,normalized_invoice_number=? WHERE id=?");
  for (const row of legacy) {
    try {
      const payload = JSON.parse(row.payload) as ProcessedInvoice;
      const issuerIdentity = issuerIdentityKey(payload.fields.issuerTaxId);
      const invoiceNumber = normalizeInvoiceNumber(payload.fields.invoiceNumber);
      migrate.run(issuerIdentity, invoiceNumber, row.id);
    } catch { /* unidentifiable legacy rows remain outside the new uniqueness key */ }
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS invoices_identity_unique
    ON invoices(issuer_identity, normalized_invoice_number)
    WHERE issuer_identity IS NOT NULL AND normalized_invoice_number IS NOT NULL`);
}

function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try { const result = action(); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
}

export function createImport(db: DatabaseSync, files: StagedImportFile[], now = new Date()) {
  ensureImportStore(db);
  const importId = randomUUID();
  const createdAt = now.toISOString();
  const fileRows = files.map((file, ordinal) => ({ ...file, ordinal, fileId: randomUUID() }));
  transaction(db, () => {
    db.prepare("INSERT INTO imports(id,status,created_at,updated_at) VALUES(?,?,?,?)")
      .run(importId, "queued", createdAt, createdAt);
    const insert = db.prepare(`INSERT INTO import_files
      (id,import_id,ordinal,filename,status,staging_path,sha256,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    for (const file of fileRows) insert.run(file.fileId, importId, file.ordinal, file.filename, "queued", file.path, file.sha256, createdAt, createdAt);
  });
  return { importId, status: "queued" as const, createdAt, files: fileRows.map(({ fileId, filename }) => ({
    fileId, filename, status: "queued" as const, invoiceId: null, duplicateOfInvoiceId: null,
    duplicateReason: null, error: null,
  })) };
}

function refreshImportStatus(db: DatabaseSync, importId: string, now: string) {
  const states = db.prepare("SELECT status FROM import_files WHERE import_id = ?").all(importId) as { status: string }[];
  const terminal = states.every(file => ["imported", "duplicate", "conflict", "failed"].includes(file.status));
  const status = terminal
    ? states.some(file => file.status === "conflict" || file.status === "failed") ? "completed_with_errors" : "completed"
    : states.some(file => file.status === "processing") ? "processing" : "queued";
  db.prepare("UPDATE imports SET status=?,updated_at=? WHERE id=?").run(status, now, importId);
}

export function claimQueuedFile(db: DatabaseSync, now = new Date()) {
  ensureImportStore(db);
  return transaction(db, () => {
    const file = db.prepare(`SELECT id AS fileId, import_id AS importId, filename, staging_path AS path, sha256
      FROM import_files WHERE status='queued' ORDER BY created_at,id LIMIT 1`).get() as
      { fileId: string; importId: string; filename: string; path: string; sha256: string } | undefined;
    if (!file) return undefined;
    const timestamp = now.toISOString();
    db.prepare("UPDATE import_files SET status='processing',updated_at=? WHERE id=? AND status='queued'").run(timestamp, file.fileId);
    refreshImportStatus(db, file.importId, timestamp);
    return file;
  });
}

export function lookupSuccessfulHash(db: DatabaseSync, sha256: string) {
  ensureImportStore(db);
  const row = db.prepare("SELECT invoice_id AS invoiceId FROM successful_file_hashes WHERE sha256=?").get(sha256) as
    { invoiceId: string } | undefined;
  return row?.invoiceId;
}

export function reserveFileHash(db: DatabaseSync, sha256: string, fileId: string) {
  ensureImportStore(db);
  return transaction(db, () => {
    const successful = db.prepare("SELECT invoice_id AS invoiceId FROM successful_file_hashes WHERE sha256=?").get(sha256) as
      { invoiceId: string } | undefined;
    if (successful) return { kind: "successful" as const, invoiceId: successful.invoiceId };
    const active = db.prepare("SELECT file_id AS fileId FROM active_file_hashes WHERE sha256=?").get(sha256) as
      { fileId: string } | undefined;
    if (active) return { kind: "active" as const, fileId: active.fileId };
    db.prepare("INSERT INTO active_file_hashes(sha256,file_id) VALUES(?,?)").run(sha256, fileId);
    return { kind: "acquired" as const };
  });
}

export function activeFileHashOwner(db: DatabaseSync, sha256: string) {
  ensureImportStore(db);
  const row = db.prepare("SELECT file_id AS fileId FROM active_file_hashes WHERE sha256=?").get(sha256) as
    { fileId: string } | undefined;
  return row?.fileId;
}

export function releaseFileHash(db: DatabaseSync, sha256: string, fileId: string) {
  ensureImportStore(db);
  db.prepare("DELETE FROM active_file_hashes WHERE sha256=? AND file_id=?").run(sha256, fileId);
}

export type ExistingInvoice = { id: string; payload: ProcessedInvoice };
export function findInvoiceByIdentity(db: DatabaseSync, issuerIdentity: string, invoiceNumber: string): ExistingInvoice | undefined {
  ensureImportStore(db);
  const row = db.prepare(`SELECT id,payload FROM invoices WHERE issuer_identity=? AND normalized_invoice_number=?`)
    .get(issuerIdentity, invoiceNumber) as { id: string; payload: string } | undefined;
  return row ? { id: row.id, payload: JSON.parse(row.payload) as ProcessedInvoice } : undefined;
}

export function updateTerminalFile(db: DatabaseSync, fileId: string, importId: string, outcome: FileOutcome,
  now = new Date(), successfulHash?: string) {
  ensureImportStore(db);
  transaction(db, () => {
    const timestamp = now.toISOString();
    if (outcome.status === "duplicate") {
      db.prepare(`UPDATE import_files SET status='duplicate',staging_path=NULL,duplicate_of_invoice_id=?,duplicate_reason=?,updated_at=? WHERE id=?`)
        .run(outcome.invoiceId, outcome.reason, timestamp, fileId);
      if (outcome.reason === "invoice_identity" && successfulHash) {
        db.prepare("INSERT OR IGNORE INTO successful_file_hashes(sha256,invoice_id,first_seen_at) VALUES(?,?,?)")
          .run(successfulHash, outcome.invoiceId, timestamp);
      }
    } else {
      db.prepare(`UPDATE import_files SET status=?,staging_path=NULL,error_code=?,error_message=?,error_details_json=?,updated_at=? WHERE id=?`)
        .run(outcome.status, outcome.code, outcome.message,
          outcome.status === "failed" && outcome.details ? JSON.stringify(outcome.details) : null, timestamp, fileId);
    }
    refreshImportStatus(db, importId, timestamp);
  });
}

export function persistImportedFile(db: DatabaseSync, input: {
  fileId: string; importId: string; hash: string; accepted: AcceptedInvoice; now?: Date;
}) {
  ensureImportStore(db);
  const invoiceId = randomUUID();
  const timestamp = (input.now ?? new Date()).toISOString();
  transaction(db, () => {
    db.prepare(`INSERT INTO invoices(id,payload,issuer_identity,normalized_invoice_number) VALUES(?,?,?,?)`)
      .run(invoiceId, JSON.stringify({ ...input.accepted.invoice, evidence: input.accepted.evidence, processing: input.accepted.processing }),
        input.accepted.issuerIdentity, input.accepted.normalizedInvoiceNumber);
    db.prepare("INSERT INTO successful_file_hashes(sha256,invoice_id,first_seen_at) VALUES(?,?,?)")
      .run(input.hash, invoiceId, timestamp);
    db.prepare("DELETE FROM active_file_hashes WHERE sha256=? AND file_id=?").run(input.hash, input.fileId);
    db.prepare(`UPDATE import_files SET status='imported',staging_path=NULL,invoice_id=?,evidence_json=?,processing_json=?,updated_at=? WHERE id=?`)
      .run(invoiceId, JSON.stringify(input.accepted.evidence), JSON.stringify(input.accepted.processing), timestamp, input.fileId);
    refreshImportStatus(db, input.importId, timestamp);
  });
  return invoiceId;
}

export function recoverImportQueue(db: DatabaseSync, now = new Date()) {
  ensureImportStore(db);
  const timestamp = now.toISOString();
  transaction(db, () => {
    const interrupted = db.prepare("SELECT id,import_id AS importId FROM import_files WHERE status='processing'").all() as
      { id: string; importId: string }[];
    db.prepare(`UPDATE import_files SET status='failed',staging_path=NULL,error_code='PROCESSING_INTERRUPTED',
      error_message='Processing was interrupted by a restart',updated_at=? WHERE status='processing'`).run(timestamp);
    db.prepare("DELETE FROM active_file_hashes").run();
    const imports = new Set(interrupted.map(row => row.importId));
    for (const importId of imports) refreshImportStatus(db, importId, timestamp);
  });
}

export function getImport(db: DatabaseSync, importId: string): ImportStatusResponse | undefined {
  ensureImportStore(db);
  const record = db.prepare("SELECT id,status,created_at AS createdAt,updated_at AS updatedAt FROM imports WHERE id=?")
    .get(importId) as { id: string; status: ImportStatusResponse["status"]; createdAt: string; updatedAt: string } | undefined;
  if (!record) return;
  const rows = db.prepare(`SELECT id AS fileId,ordinal,filename,status,invoice_id AS invoiceId,
    duplicate_of_invoice_id AS duplicateOfInvoiceId,duplicate_reason AS duplicateReason,
    error_code AS errorCode,error_message AS errorMessage,error_details_json AS errorDetails FROM import_files WHERE import_id=? ORDER BY ordinal`).all(importId) as
    { fileId: string; ordinal: number; filename: string; status: ImportFile["status"]; invoiceId: string | null; duplicateOfInvoiceId: string | null;
      duplicateReason: ImportFile["duplicateReason"]; errorCode: string | null; errorMessage: string | null; errorDetails: string | null }[];
  return { importId: record.id, status: record.status, createdAt: record.createdAt, updatedAt: record.updatedAt,
    files: rows.map(row => ({ fileId: row.fileId, filename: row.filename, status: row.status,
      invoiceId: row.invoiceId, duplicateOfInvoiceId: row.duplicateOfInvoiceId, duplicateReason: row.duplicateReason,
      error: row.errorCode && row.errorMessage ? publicFileError(row.errorCode, readFileErrorDetails(row.errorDetails)) : null })) };
}

export function listStagedPaths(db: DatabaseSync) {
  ensureImportStore(db);
  return (db.prepare("SELECT staging_path AS path FROM import_files WHERE staging_path IS NOT NULL").all() as { path: string }[])
    .map(row => row.path);
}

export function listInterruptedStagedPaths(db: DatabaseSync) {
  ensureImportStore(db);
  return (db.prepare("SELECT staging_path AS path FROM import_files WHERE status='processing' AND staging_path IS NOT NULL")
    .all() as { path: string }[]).map(row => row.path);
}

export function listReferencedStagedPaths(db: DatabaseSync) {
  ensureImportStore(db);
  return (db.prepare("SELECT staging_path AS path FROM import_files WHERE staging_path IS NOT NULL")
    .all() as { path: string }[]).map(row => row.path);
}

export function invoiceBusinessFieldsMatch(first: ProcessedInvoice, second: ProcessedInvoice) {
  const normalizeName = (value: string) => value.normalize("NFC").trim().replace(/[\s\p{Z}]+/gu, " ").toLowerCase();
  const normalizeTaxIdentity = (value: string) => issuerIdentityKey(value);
  const normalizeAmount = (value: string) => {
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
    if (!match) return value;
    const integer = match[2].replace(/^0+(?=\d)/u, "");
    const fraction = (match[3] ?? "").replace(/0+$/u, "");
    const isZero = /^0+$/u.test(integer) && !fraction;
    return `${match[1] && !isZero ? "-" : ""}${integer}${fraction ? `.${fraction}` : ""}`;
  };
  const a = first.fields; const b = second.fields;
  return normalizeName(a.issuerName) === normalizeName(b.issuerName) &&
    normalizeName(a.buyerName) === normalizeName(b.buyerName) &&
    normalizeTaxIdentity(a.buyerTaxId) === normalizeTaxIdentity(b.buyerTaxId) &&
    a.issueDate === b.issueDate && a.performanceDate === b.performanceDate && a.dueDate === b.dueDate &&
    a.currency.toUpperCase() === b.currency.toUpperCase() && normalizeAmount(a.grossAmount) === normalizeAmount(b.grossAmount);
}

export function normalizeInvoiceNumber(value: string) { return value.normalize("NFC").trim(); }

export function issuerIdentityKey(value: string): string {
  return taxEntityKey(value);
}

export function readFileErrorDetails(json: string | null): readonly unknown[] | undefined {
  if (json === null) return undefined;
  try { const value: unknown = JSON.parse(json); return Array.isArray(value) ? value : []; }
  catch { return []; }
}
