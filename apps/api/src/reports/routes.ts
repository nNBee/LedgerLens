import type { FastifyInstance, FastifyReply } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import {
  healthUnavailableSchema, invoiceListDataInvalidSchema, InvoiceListDataInvalidError,
  monthlyReportSchema, partnerReportSchema,
  type MonthlyReport, type PartnerReport,
} from "@ledgerlens/contracts";
import type { CompanyIdentity } from "../validation/invoice-roles.js";
import { issuerIdentityKey } from "../imports/store.js";
import { InvalidStoredInvoiceError, readStoredInvoiceItems } from "../invoices/list.js";

function errorReply(reply: FastifyReply) {
  return reply.code(500).send(InvoiceListDataInvalidError);
}

function monthIndex(value: string) {
  const match = /^(\d{4})-(\d{2})$/u.exec(value);
  if (!match) throw new InvalidStoredInvoiceError();
  return Number(match[1]) * 12 + Number(match[2]) - 1;
}

function monthText(index: number) {
  const year = Math.floor(index / 12);
  const month = index % 12 + 1;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

function addTotal(target: Map<string, { incoming: bigint; outgoing: bigint }>, key: string, direction: string, value: string) {
  if (!/^-?(?:0|[1-9]\d*)$/u.test(value)) throw new InvalidStoredInvoiceError();
  const current = target.get(key) ?? { incoming: 0n, outgoing: 0n };
  if (direction === "incoming") current.incoming += BigInt(value);
  else if (direction === "outgoing") current.outgoing += BigInt(value);
  else throw new InvalidStoredInvoiceError();
  target.set(key, current);
}

function expectedDirection(issuerIsOwn: boolean, buyerIsOwn: boolean) {
  if (issuerIsOwn === buyerIsOwn) throw new InvalidStoredInvoiceError();
  return issuerIsOwn ? "outgoing" : "incoming";
}

export function registerReportRoutes(app: FastifyInstance, db: DatabaseSync, company?: CompanyIdentity) {
  app.get<{ Reply: { 200: MonthlyReport; 500: typeof InvoiceListDataInvalidError; 503: { error: { code: "DATABASE_UNAVAILABLE"; message: "Database unavailable" } } } }>(
    "/api/reports/monthly", { schema: { response: { 200: monthlyReportSchema, 500: invoiceListDataInvalidSchema, 503: healthUnavailableSchema } } },
    async (_request, reply) => {
      let invoices;
      try { invoices = readStoredInvoiceItems(db); }
      catch (error) {
        if (error instanceof InvalidStoredInvoiceError) return errorReply(reply);
        return reply.code(503).send({ error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" } });
      }
      try {
        const totals = new Map<string, { incoming: bigint; outgoing: bigint }>();
        for (const item of invoices) addTotal(totals, item.conversion.reportingMonth, item.fields.direction, item.conversion.grossHuf);
        if (!totals.size) return reply.code(200).send({ months: [] });
        let first = Number.POSITIVE_INFINITY; let last = Number.NEGATIVE_INFINITY;
        for (const month of totals.keys()) {
          const index = monthIndex(month);
          first = Math.min(first, index); last = Math.max(last, index);
        }
        const months: MonthlyReport["months"] = [];
        for (let index = first; index <= last; index++) {
          const value = totals.get(monthText(index)) ?? { incoming: 0n, outgoing: 0n };
          months.push({ month: monthText(index), incomingHuf: value.incoming.toString(), outgoingHuf: value.outgoing.toString() });
        }
        return reply.code(200).send({ months });
      } catch (error) {
        if (error instanceof InvalidStoredInvoiceError) return errorReply(reply);
        return reply.code(503).send({ error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" } });
      }
    },
  );

  app.get<{ Reply: { 200: PartnerReport; 500: typeof InvoiceListDataInvalidError; 503: { error: { code: "DATABASE_UNAVAILABLE"; message: "Database unavailable" } } } }>(
    "/api/reports/partners", { schema: { response: { 200: partnerReportSchema, 500: invoiceListDataInvalidSchema, 503: healthUnavailableSchema } } },
    async (_request, reply) => {
      let invoices;
      try { invoices = readStoredInvoiceItems(db); }
      catch (error) {
        if (error instanceof InvalidStoredInvoiceError) return errorReply(reply);
        return reply.code(503).send({ error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" } });
      }
      if (invoices.length === 0) return reply.code(200).send({ partners: [] });
      if (!company) return errorReply(reply);
      try {
        const ownIdentity = issuerIdentityKey(company.taxId);
        const partners = new Map<string, { name: string; firstAt: string; firstId: string; incoming: bigint; outgoing: bigint }>();
        for (const item of invoices) {
          const issuerId = issuerIdentityKey(item.fields.issuerTaxId);
          const buyerId = issuerIdentityKey(item.fields.buyerTaxId);
          const issuerIsOwn = issuerId === ownIdentity; const buyerIsOwn = buyerId === ownIdentity;
          const direction = expectedDirection(issuerIsOwn, buyerIsOwn);
          if (direction !== item.fields.direction) throw new InvalidStoredInvoiceError();
          const partnerId = issuerIsOwn ? buyerId : issuerId;
          const name = issuerIsOwn ? item.fields.buyerName : item.fields.issuerName;
          if (!name.trim()) throw new InvalidStoredInvoiceError();
          const current = partners.get(partnerId) ?? { name, firstAt: item.recordedAt, firstId: item.invoiceId, incoming: 0n, outgoing: 0n };
          if (direction === "incoming") current.incoming += BigInt(item.conversion.grossHuf);
          else current.outgoing += BigInt(item.conversion.grossHuf);
          if (item.recordedAt < current.firstAt || (item.recordedAt === current.firstAt && item.invoiceId < current.firstId)) {
            current.name = name; current.firstAt = item.recordedAt; current.firstId = item.invoiceId;
          }
          partners.set(partnerId, current);
        }
        const result: PartnerReport["partners"] = [...partners.entries()].map(([partnerId, value]) => ({
          partnerId, displayName: value.name, incomingHuf: value.incoming.toString(), outgoingHuf: value.outgoing.toString(),
        })).sort((a, b) => {
          const left = a.displayName.normalize("NFC").replace(/[\s\p{Z}]+/gu, " ").trim().toLowerCase();
          const right = b.displayName.normalize("NFC").replace(/[\s\p{Z}]+/gu, " ").trim().toLowerCase();
          return left < right ? -1 : left > right ? 1 : a.partnerId < b.partnerId ? -1 : a.partnerId > b.partnerId ? 1 : 0;
        });
        return reply.code(200).send({ partners: result });
      } catch (error) {
        if (error instanceof InvalidStoredInvoiceError) return errorReply(reply);
        return errorReply(reply);
      }
    },
  );
}
