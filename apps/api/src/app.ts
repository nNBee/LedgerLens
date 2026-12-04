import { DatabaseSync } from "node:sqlite";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { resolve } from "node:path";
import {
  healthOkSchema,
  healthUnavailableSchema,
  type HealthOk,
  type HealthUnavailable,
} from "@ledgerlens/contracts";
import { registerImportRoutes, type ImportRouteOptions } from "./imports/routes.js";
import { registerInvoiceListRoute } from "./invoices/list.js";
import { registerReportRoutes } from "./reports/routes.js";
import { ImportLimitExceededError, ImportStorageFailedError, InvalidImportRequestError, InvalidInvoiceListQueryError } from "@ledgerlens/contracts";

export function createApp(database: DatabaseSync, webRoot?: string, imports?: Partial<ImportRouteOptions>,
  lifecycle: { closeDatabaseOnStop?: boolean } = {}) {
  const app = Fastify({ bodyLimit: 500 * 1024 * 1024 });

  app.get<{ Reply: { 200: HealthOk; 503: HealthUnavailable } }>(
    "/api/health",
    { schema: { response: { 200: healthOkSchema, 503: healthUnavailableSchema } } },
    async (_request, reply) => {
      try {
        database.prepare("SELECT 1").get();
      } catch {
        return reply.code(503).send({
          error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" },
        });
      }
      return reply.code(200).send({ status: "ok" });
    },
  );

  registerImportRoutes(app, database, {
    stagingDir: imports?.stagingDir ?? resolve(".data/import-staging"),
    ...(imports?.company ? { company: imports.company } : {}),
    ...(imports?.llmFetcher ? { llmFetcher: imports.llmFetcher } : {}),
    ...(imports?.mnbFetcher ? { mnbFetcher: imports.mnbFetcher } : {}),
    ...(imports?.measurement ? { measurement: imports.measurement } : {}),
    ...(imports?.extractor ? { extractor: imports.extractor } : {}),
    ...(imports?.prepare ? { prepare: imports.prepare } : {}),
  }, lifecycle.closeDatabaseOnStop ?? false);
  registerInvoiceListRoute(app, database);
  registerReportRoutes(app, database, imports?.company);

  app.setErrorHandler((error, request, reply) => {
    const httpError = error as Error & { statusCode?: number; code?: string };
    if (request.method === "POST" && request.url === "/api/imports") {
      if (httpError.statusCode === 413 || httpError.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
        return reply.code(413).send(ImportLimitExceededError);
      }
      if (httpError.statusCode === 415) return reply.code(400).send(InvalidImportRequestError);
      return reply.code(500).send(ImportStorageFailedError);
    }
    if (request.method === "GET" && request.url.startsWith("/api/invoices") && httpError.statusCode === 400) {
      return reply.code(400).send(InvalidInvoiceListQueryError);
    }
    return reply.code(httpError.statusCode ?? 500).send({ error: { code: "REQUEST_FAILED", message: "Request failed" } });
  });

  if (webRoot) {
    app.register(fastifyStatic, { root: webRoot, wildcard: false });
  }

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({ error: { code: "NOT_FOUND", message: "Not found" } });
  });

  return app;
}
