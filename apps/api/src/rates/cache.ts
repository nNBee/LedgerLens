import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { fetchMnbRate, type MnbObservation } from "./client.js";

export function ensureRateCache(db: DatabaseSync) {
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS mnb_fetches (
      id TEXT PRIMARY KEY,
      requested_at TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      currency TEXT NOT NULL,
      response TEXT NOT NULL,
      response_sha256 TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mnb_rates (
      currency TEXT NOT NULL,
      rate_date TEXT NOT NULL,
      rate TEXT NOT NULL,
      unit TEXT NOT NULL,
      fetch_id TEXT NOT NULL REFERENCES mnb_fetches(id),
      PRIMARY KEY(currency, rate_date, fetch_id)
    );
    CREATE TABLE IF NOT EXISTS mnb_resolutions (
      currency TEXT NOT NULL,
      performance_date TEXT NOT NULL,
      rate_date TEXT NOT NULL,
      fetch_id TEXT NOT NULL REFERENCES mnb_fetches(id),
      expires_at TEXT,
      PRIMARY KEY(currency, performance_date)
    );
  `);
}

type RateResolution = {
  date: string;
  rate: string;
  unit: string;
  startDate: string;
  endDate: string;
  response: string;
  fetchId: string;
  expiresAt: string | null;
};

const inflight = new Map<string, Promise<RateResolution>>();
const databaseIds = new WeakMap<object, number>();
let nextDatabaseId = 1;

function databaseId(db: DatabaseSync) {
  let id = databaseIds.get(db);
  if (!id) {
    id = nextDatabaseId++;
    databaseIds.set(db, id);
  }
  return id;
}

function budapestDate(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Budapest",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export async function resolveMnbRate(
  db: DatabaseSync,
  currency: string,
  performanceDate: string,
  options: { now?: Date; fetcher?: typeof fetch; onMnbObservation?: (event: MnbObservation) => Promise<unknown> | unknown } = {},
): Promise<RateResolution> {
  ensureRateCache(db);
  const now = options.now ?? new Date();
  const today = budapestDate(now);
  const key = `${databaseId(db)}|${currency}|${performanceDate}`;
  const cached = db.prepare(`
    SELECT r.rate_date AS date, r.rate, r.unit, r.fetch_id AS fetchId, x.expires_at AS expiresAt
    FROM mnb_resolutions AS x
    JOIN mnb_rates AS r ON r.currency = x.currency AND r.rate_date = x.rate_date AND r.fetch_id = x.fetch_id
    WHERE x.currency = ? AND x.performance_date = ?
  `).get(currency, performanceDate) as Omit<RateResolution, "startDate" | "endDate" | "response"> | undefined;

  if (cached && ((cached.expiresAt === null && performanceDate < today) ||
    (cached.expiresAt !== null && Date.parse(cached.expiresAt) > now.getTime()))) {
    const fetch = db.prepare("SELECT start_date AS startDate, end_date AS endDate, response FROM mnb_fetches WHERE id = ?")
      .get(cached.fetchId) as Pick<RateResolution, "startDate" | "endDate" | "response"> | undefined;
    if (fetch) return { ...fetch, ...cached };
  }

  const existing = inflight.get(key);
  if (existing) return existing;

  const promise = (async () => {
    const result = await (options.fetcher
      ? fetchMnbRate(currency, performanceDate, options.fetcher, options.onMnbObservation)
      : fetchMnbRate(currency, performanceDate, fetch, options.onMnbObservation));
    const fetchId = randomUUID();
    const responseHash = createHash("sha256").update(result.response).digest("hex");
    const expiresAt = performanceDate < today
      ? null
      : new Date(now.getTime() + 15 * 60 * 1000).toISOString();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO mnb_fetches VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(fetchId, now.toISOString(), result.startDate, result.endDate, currency, result.response, responseHash);
      db.prepare("INSERT OR REPLACE INTO mnb_rates VALUES (?, ?, ?, ?, ?)")
        .run(currency, result.date, result.rate, result.unit, fetchId);
      db.prepare("INSERT OR REPLACE INTO mnb_resolutions VALUES (?, ?, ?, ?, ?)")
        .run(currency, performanceDate, result.date, fetchId, expiresAt);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    return { ...result, fetchId, expiresAt };
  })().finally(() => inflight.delete(key));

  inflight.set(key, promise);
  return promise;
}
