import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createApp } from "../src/app.js";

test("health reports a query failure after the server has started", async () => {
  const database = new DatabaseSync(":memory:");
  const app = createApp(database);
  let databaseOpen = true;
  try {
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const healthy = await fetch(`${address}/api/health`);
    assert.equal(healthy.status, 200);
    assert.deepEqual(await healthy.json(), { status: "ok" });

    database.close();
    databaseOpen = false;
    const unhealthy = await fetch(`${address}/api/health`);
    assert.equal(unhealthy.status, 503);
    assert.deepEqual(await unhealthy.json(), {
      error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" },
    });
  } finally {
    await app.close();
    if (databaseOpen) database.close();
  }
});

test("an invalid database path stops the entry point before it listens", () => {
  const child = spawnSync(process.execPath, ["--import", "tsx", "src/server.ts"], {
    env: { ...process.env, COMPANY_NAME: "Example Company Kft.", COMPANY_TAX_ID: "12345678-1-12",
      DATABASE_PATH: tmpdir(), PORT: "0" },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /Could not open the SQLite database/);
});

test("missing and invalid company configuration stop startup before opening a port without echoing values", () => {
  for (const company of [
    { COMPANY_NAME: "", COMPANY_TAX_ID: "" },
    { COMPANY_NAME: "Example Company Kft.", COMPANY_TAX_ID: "not-a-valid-tax-id" },
  ]) {
    const child = spawnSync(process.execPath, ["--import", "tsx", "src/server.ts"], {
      env: { ...process.env, ...company, DATABASE_PATH: join(tmpdir(), "unused-ledgerlens-config.sqlite"), PORT: "0" },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 1);
    assert.equal(child.stdout, "");
    assert.match(child.stderr, /Company configuration is missing or invalid/u);
    if (company.COMPANY_TAX_ID) assert.ok(!child.stderr.includes(company.COMPANY_TAX_ID));
  }
});

test("a record survives closing and reopening the same SQLite file", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ledgerlens-sqlite-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, "test.sqlite");
  const original = new DatabaseSync(filename);
  try {
    original.exec("CREATE TABLE probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
    original.prepare("INSERT INTO probe VALUES (?, ?)").run(1, "synthetic record");
  } finally {
    original.close();
  }

  const reopened = new DatabaseSync(filename);
  try {
    const record = reopened.prepare("SELECT value FROM probe WHERE id = ?").get(1);
    assert.equal(record?.value, "synthetic record");
  } finally {
    reopened.close();
  }
});
