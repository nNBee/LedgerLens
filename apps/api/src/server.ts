import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { readRuntimeCompanyIdentity } from "./config/runtime.js";
import { createLocalRunMeasurement } from "./measurement/run.js";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const defaultDatabasePath = resolve(repoRoot, ".data/ledgerlens.sqlite");

async function start() {
  let company: ReturnType<typeof readRuntimeCompanyIdentity>;
  try {
    company = readRuntimeCompanyIdentity();
  } catch {
    console.error("Company configuration is missing or invalid.");
    process.exitCode = 1;
    return;
  }

  const databasePath = process.env.DATABASE_PATH ?? defaultDatabasePath;
  let database: DatabaseSync;
  try {
    if (databasePath === defaultDatabasePath) {
      mkdirSync(dirname(databasePath), { recursive: true });
    }
    database = new DatabaseSync(databasePath);
  } catch {
    console.error("Could not open the SQLite database.");
    process.exitCode = 1;
    return;
  }

  const webRoot = process.argv.includes("--serve-web")
    ? resolve(repoRoot, "apps/web/dist")
    : undefined;
  const measurement = createLocalRunMeasurement();
  const app = createApp(database, webRoot, {
    company,
    stagingDir: process.env.IMPORT_STAGING_DIR ?? resolve(dirname(databasePath), "import-staging"),
    ...(measurement ? { measurement } : {}),
  }, { closeDatabaseOnStop: true });
  try {
    const address = await app.listen({
      host: process.env.HOST ?? "127.0.0.1",
      port: Number(process.env.PORT ?? "3000"),
    });
    console.log(address);
  } catch (error) {
    console.error("Server startup failed.", error);
    await app.close();
    process.exitCode = 1;
    return;
  }

  let shutdownPromise: Promise<void> | undefined;
  const shutdown = () => {
    // SIGINT and SIGTERM share one close operation and one database shutdown.
    if (!shutdownPromise) {
      shutdownPromise = app.close().catch(() => {
        console.error("Server shutdown failed.");
        process.exitCode = 1;
      });
    }
    return shutdownPromise;
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

await start();
