import assert from "node:assert/strict";
import test from "node:test";
import { fetchMnbRate, MNB_TIMEOUT_MS, requestBody } from "../src/rates/client.js";

const soap = (inner: string) => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><GetExchangeRatesResponse xmlns="http://www.mnb.hu/webservices/"><GetExchangeRatesResult>${inner.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</GetExchangeRatesResult></GetExchangeRatesResponse></s:Body></s:Envelope>`;
const rates = (entries: string) => `<MNBExchangeRates>${entries}</MNBExchangeRates>`;

test("requests the inclusive 14-day window and parses escaped inner XML", async () => {
  let request: RequestInit | undefined;
  const fetcher = async (_url: string | URL | Request, init?: RequestInit) => {
    request = init;
    return new Response(soap(rates('<Day date="2026-01-02"><Rate curr="EUR" unit="1">300,00</Rate></Day><Day date="2026-01-14"><Rate curr="EUR" unit="1">400,00</Rate></Day><Day date="2026-01-16"><Rate curr="EUR" unit="100">410,00</Rate></Day>')));
  };
  const result = await fetchMnbRate("EUR", "2026-01-16", fetcher as typeof fetch);
  assert.equal(result.startDate, "2026-01-02");
  assert.equal(result.endDate, "2026-01-16");
  assert.equal(result.date, "2026-01-16");
  assert.equal(result.rate, "410.00");
  assert.equal(result.unit, "100");
  assert.match(String(request?.body), /GetExchangeRates/);
  assert.match(String(request?.headers && (request.headers as Record<string, string>).SOAPAction), /GetExchangeRates/);
  assert.match(String(request?.signal), /AbortSignal/);
});

test("accepts a quote on the inclusive lookup boundary and rejects a quote before it", async () => {
  const onBoundary = async () => new Response(soap(rates('<Day date="2026-01-02"><Rate curr="EUR" unit="1">300,00</Rate></Day>')));
  const accepted = await fetchMnbRate("EUR", "2026-01-16", onBoundary as typeof fetch);
  assert.equal(accepted.date, "2026-01-02");
  const beforeBoundary = async () => new Response(soap(rates('<Day date="2026-01-01"><Rate curr="EUR" unit="1">299,00</Rate></Day>')));
  await assert.rejects(fetchMnbRate("EUR", "2026-01-16", beforeBoundary as typeof fetch), /MNB_RATE_NOT_FOUND/);
});

test("reports missing currency and rejects invalid latest quote instead of falling back", async () => {
  const missing = async () => new Response(soap(rates('<Day date="2026-01-16"><Rate curr="USD" unit="1">300,00</Rate></Day>')));
  await assert.rejects(fetchMnbRate("EUR", "2026-01-16", missing as typeof fetch), /MNB_RATE_NOT_FOUND/);

  const invalidLatest = async () => new Response(soap(rates('<Day date="2026-01-15"><Rate curr="EUR" unit="1">400,00</Rate></Day><Day date="2026-01-16"><Rate curr="EUR" unit="0">410,00</Rate></Day>')));
  await assert.rejects(fetchMnbRate("EUR", "2026-01-16", invalidLatest as typeof fetch), /MNB_RATE_INVALID/);
});

test("recognizes SOAP Fault even on a non-success HTTP response", async () => {
  const fetcher = async () => new Response('<s:Envelope><s:Body><s:Fault><faultstring>Fault</faultstring></s:Fault></s:Body></s:Envelope>', { status: 500 });
  await assert.rejects(fetchMnbRate("EUR", "2026-01-16", fetcher as typeof fetch), /MNB_SOAP_FAULT/);
});

test("reports a non-SOAP HTTP error with its status", async () => {
  const fetcher = async () => new Response("unavailable", { status: 503 });
  await assert.rejects(fetchMnbRate("EUR", "2026-01-16", fetcher as typeof fetch), /MNB_HTTP_ERROR_503/);
});

test("reports timeout without retrying", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    const error = new Error("timeout");
    error.name = "TimeoutError";
    throw error;
  };
  await assert.rejects(fetchMnbRate("EUR", "2026-01-16", fetcher as typeof fetch), /MNB_TIMEOUT/);
  assert.equal(calls, 1);
  assert.equal(MNB_TIMEOUT_MS, 10_000);
});

test("XML request escapes user-supplied parameter text", () => {
  const body = requestBody("2026-01-02", "2026-01-16", "EUR&USD");
  assert.match(body, /EUR&amp;USD/);
});
