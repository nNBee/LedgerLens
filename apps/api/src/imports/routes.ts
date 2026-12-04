import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import multipart from "@fastify/multipart";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import {
  importAcceptedSchema, importLimitExceededSchema, importNotFoundSchema, importStatusResponseSchema,
  importStorageFailedSchema, invalidImportRequestSchema, ImportLimitExceededError, ImportNotFoundError,
  ImportStorageFailedError, InvalidImportRequestError,
  type ImportAccepted, type ImportStatusResponse,
} from "@ledgerlens/contracts";
import {
  generatedStagingPath, ImportWorker, IMPORT_MAX_FILES, IMPORT_MAX_FILE_BYTES, IMPORT_MAX_REQUEST_BYTES,
  safeDisplayFilename, type ImportWorkerOptions,
} from "./worker.js";
import { ensureImportStore, getImport } from "./store.js";

class ImportLimitError extends Error {}
class InvalidImportError extends Error {}
class ImportStorageError extends Error {}

export type ImportRouteOptions = ImportWorkerOptions;

export function registerImportRoutes(app: FastifyInstance, db: DatabaseSync, options: ImportRouteOptions,
  closeDatabaseOnStop = false) {
  const stagingDir = resolve(options.stagingDir);
  ensureImportStore(db);
  const worker = new ImportWorker(db, { ...options, stagingDir });
  let databaseClosed = false;
  app.register(multipart, { limits: { fileSize: IMPORT_MAX_FILE_BYTES, files: IMPORT_MAX_FILES + 1, fields: 1,
    parts: IMPORT_MAX_FILES + 1, fieldNameSize: 100, fieldSize: 1 } });
  app.addHook("onReady", async () => { await mkdir(stagingDir, { recursive: true }); await worker.start(); });
  // Stop queue claims before Fastify drains open HTTP connections.
  app.addHook("preClose", async () => { await worker.stop(); });
  app.addHook("onClose", async () => {
    if (closeDatabaseOnStop && !databaseClosed) {
      databaseClosed = true;
      db.close();
    }
  });

  app.post<{ Reply: { 202: ImportAccepted; 400: typeof InvalidImportRequestError; 413: typeof ImportLimitExceededError;
    500: typeof ImportStorageFailedError } }>(
    "/api/imports",
    { bodyLimit: IMPORT_MAX_REQUEST_BYTES, schema: { response: {
      202: importAcceptedSchema, 400: invalidImportRequestSchema, 413: importLimitExceededSchema, 500: importStorageFailedSchema,
    } } },
    async (request, reply) => {
      const staged: { fileId: string; filename: string; path: string; sha256: string }[] = [];
      try {
        const rawLength = request.headers["content-length"];
        if (rawLength && Number(rawLength) > IMPORT_MAX_REQUEST_BYTES) throw new ImportLimitError();
        if (!request.isMultipart()) throw new InvalidImportError();
        let totalRequestBytes = 0;
        let requestLimitExceeded = false;
        const measureRequest = (chunk: Buffer) => {
          totalRequestBytes += chunk.byteLength;
          if (totalRequestBytes > IMPORT_MAX_REQUEST_BYTES) requestLimitExceeded = true;
        };
        request.raw.on("data", measureRequest);
        try { for await (const part of request.parts({ limits: { fileSize: IMPORT_MAX_FILE_BYTES, files: IMPORT_MAX_FILES + 1,
          fields: 1, parts: IMPORT_MAX_FILES + 1 } })) {
          if (part.type !== "file" || part.fieldname !== "files" || !part.filename ||
              (part.mimetype && part.mimetype !== "application/pdf" && part.mimetype !== "application/octet-stream")) {
            throw new InvalidImportError();
          }
          if (staged.length >= IMPORT_MAX_FILES) throw new ImportLimitError();
          const fileId = randomUUID();
          const path = generatedStagingPath(stagingDir, fileId);
          const hash = createHash("sha256");
          try {
            await pipeline(part.file, new Transform({ transform(chunk: Buffer, _encoding, callback) {
              if (requestLimitExceeded) { callback(new ImportLimitError()); return; }
              hash.update(chunk);
              callback(null, chunk);
            } }), createWriteStream(path, { flags: "wx" }));
          } catch (error) {
            await rm(path, { force: true });
            if (error instanceof Error && ["ENOSPC", "EACCES", "EROFS", "EIO"].includes((error as NodeJS.ErrnoException).code ?? "")) {
              throw new ImportStorageError();
            }
            if (error instanceof ImportLimitError || part.file.truncated || (error instanceof Error && /too large|files limit|parts limit/iu.test(error.message))) {
              throw new ImportLimitError();
            }
            throw new InvalidImportError();
          }
          if (part.file.truncated) throw new ImportLimitError();
          try {
            const handle = await open(path, "r+");
            try { await handle.sync(); } finally { await handle.close(); }
          } catch (error) {
            await rm(path, { force: true });
            throw new ImportStorageError();
          }
          staged.push({ fileId, filename: safeDisplayFilename(part.filename), path, sha256: hash.digest("hex") });
        } } finally { request.raw.removeListener("data", measureRequest); }
        if (requestLimitExceeded || totalRequestBytes > IMPORT_MAX_REQUEST_BYTES) throw new ImportLimitError();
        if (staged.length === 0) throw new InvalidImportError();
        let result;
        try { result = await worker.accept(staged); } catch { throw new ImportStorageError(); }
        return reply.code(202).send(result);
      } catch (error) {
        await Promise.all(staged.map(file => rm(file.path, { force: true })));
        if (error instanceof ImportStorageError) return reply.code(500).send(ImportStorageFailedError);
        const tooLarge = error instanceof ImportLimitError || (error instanceof Error &&
          ["FST_ERR_CTP_BODY_TOO_LARGE", "FST_REQ_FILE_TOO_LARGE", "FST_FILES_LIMIT", "FST_PARTS_LIMIT"].includes((error as NodeJS.ErrnoException).code ?? ""));
        if (tooLarge) return reply.code(413).send(ImportLimitExceededError);
        return reply.code(400).send(InvalidImportRequestError);
      }
    },
  );

  app.get<{ Params: { importId: string }; Reply: { 200: ImportStatusResponse; 404: typeof ImportNotFoundError } }>(
    "/api/imports/:importId",
    { schema: { response: { 200: importStatusResponseSchema, 404: importNotFoundSchema } } },
    async (request, reply) => {
      const record = getImport(db, request.params.importId);
      if (!record) return reply.code(404).send(ImportNotFoundError);
      return reply.code(200).send(record);
    },
  );
  return worker;
}
