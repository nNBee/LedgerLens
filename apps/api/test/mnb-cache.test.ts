import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ensureRateCache, resolveMnbRate } from "../src/rates/cache.js";

const response = (days: string) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetExchangeRatesResponse xmlns="http://www.mnb.hu/webservices/"><GetExchangeRatesResult>&lt;MNBExchangeRates&gt;${days}&lt;/MNBExchangeRates&gt;</GetExchangeRatesResult></GetExchangeRatesResponse></soap:Body></soap:Envelope>`;
const day = (date: string, rate: string, unit = "1", currency = "EUR") => `&lt;Day date="${date}"&gt;&lt;Rate unit="${unit}" curr="${currency}"&gt;${rate}&lt;/Rate&gt;&lt;/Day&gt;`;
function mock(body: string, delay = 0) {
  let count = 0;
  const fetcher = async () => {
    count++;
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    return new Response(body, { status: 200 });
  };
  return { fetcher: fetcher as typeof fetch, count: () => count };
}
function tempDatabase(t: { after: (fn: () => void) => void }) {
  const directory = mkdtempSync(join(tmpdir(), "ledgerlens-mnb-cache-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "rates.sqlite");
}

test("selects the latest preceding quote across a weekend and synthetic holiday publication gap, then reuses it after reopen", async (t) => {
  const path = tempDatabase(t);
  const fixture = mock(response(day("2026-01-14", "400,00") + day("2026-01-16", "410,00", "100")));
  const firstDb = new DatabaseSync(path);
  ensureRateCache(firstDb);
  const first = await resolveMnbRate(firstDb, "EUR", "2026-01-20", {
    now: new Date("2026-01-21T10:00:00Z"), fetcher: fixture.fetcher,
  });
  firstDb.close();
  assert.equal(first.date, "2026-01-16");
  assert.equal(first.unit, "100");

  const reopenedDb = new DatabaseSync(path);
  const reopened = await resolveMnbRate(reopenedDb, "EUR", "2026-01-20", {
    now: new Date("2026-01-22T10:00:00Z"), fetcher: fixture.fetcher,
  });
  assert.equal(reopened.fetchId, first.fetchId);
  assert.equal(fixture.count(), 1);
  reopenedDb.close();
});

test("coalesces parallel requests and never caches a failed response", async () => {
  const db = new DatabaseSync(":memory:");
  const fixture = mock(response(day("2026-01-16", "410,00")), 30);
  const [first, second] = await Promise.all([
    resolveMnbRate(db, "EUR", "2026-01-19", { fetcher: fixture.fetcher }),
    resolveMnbRate(db, "EUR", "2026-01-19", { fetcher: fixture.fetcher }),
  ]);
  assert.equal(first.fetchId, second.fetchId);
  assert.equal(fixture.count(), 1);

  const fail = mock(response(day("2026-01-16", "0")));
  await assert.rejects(resolveMnbRate(db, "USD", "2026-01-19", { fetcher: fail.fetcher }), /MNB_RATE_NOT_FOUND/);
  await assert.rejects(resolveMnbRate(db, "USD", "2026-01-19", { fetcher: fail.fetcher }), /MNB_RATE_NOT_FOUND/);
  assert.equal(fail.count(), 2);
  db.close();
});

test("persists the 15-minute expiry across reopen and does not make future resolutions indefinite", async (t) => {
  const path = tempDatabase(t);
  const fixture = mock(response(day("2026-01-16", "410,00")));
  const now = new Date("2026-01-16T10:00:00Z");
  const db = new DatabaseSync(path);
  const first = await resolveMnbRate(db, "EUR", "2026-01-17", { now, fetcher: fixture.fetcher });
  db.close();
  assert.equal(first.expiresAt, new Date(now.getTime() + 900_000).toISOString());
  const reopened = new DatabaseSync(path);
  await resolveMnbRate(reopened, "EUR", "2026-01-17", {
    now: new Date(now.getTime() + 899_999), fetcher: fixture.fetcher,
  });
  assert.equal(fixture.count(), 1);
  await resolveMnbRate(reopened, "EUR", "2026-01-17", {
    now: new Date(now.getTime() + 900_001), fetcher: fixture.fetcher,
  });
  assert.equal(fixture.count(), 2);
  reopened.close();
});

test("uses Europe/Budapest dates and never turns an expired finite TTL into an indefinite cache hit", async () => {
  const db = new DatabaseSync(":memory:");
  const fixture = mock(response(day("2026-03-27", "410,00")));
  const soonPast = new Date("2026-03-27T22:59:59Z");
  await resolveMnbRate(db, "EUR", "2026-03-27", { now: soonPast, fetcher: fixture.fetcher });
  const pastAfterMidnight = await resolveMnbRate(db, "EUR", "2026-03-27", {
    now: new Date("2026-03-27T23:00:01Z"), fetcher: fixture.fetcher,
  });
  assert.ok(pastAfterMidnight.expiresAt);
  await resolveMnbRate(db, "EUR", "2026-03-27", {
    now: new Date("2026-03-28T12:00:01Z"), fetcher: fixture.fetcher,
  });
  assert.equal(fixture.count(), 2);
  const pastHit = await resolveMnbRate(db, "EUR", "2026-03-27", {
    now: new Date("2026-03-29T12:00:01Z"), fetcher: fixture.fetcher,
  });
  assert.equal(pastHit.expiresAt, null);
  assert.equal(fixture.count(), 2);
  db.close();
});
