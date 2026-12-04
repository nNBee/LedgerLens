import type { FromSchema } from "json-schema-to-ts";

const reportAmountSchema = { type: "string", pattern: "^-?(?:0|[1-9]\\d*)$" } as const;
export const monthlyReportSchema = {
  type: "object", additionalProperties: false, required: ["months"],
  properties: { months: { type: "array", items: { type: "object", additionalProperties: false,
    required: ["month", "incomingHuf", "outgoingHuf"], properties: {
      month: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" }, incomingHuf: reportAmountSchema, outgoingHuf: reportAmountSchema,
    } } } },
} as const;
export const partnerReportSchema = {
  type: "object", additionalProperties: false, required: ["partners"],
  properties: { partners: { type: "array", items: { type: "object", additionalProperties: false,
    required: ["partnerId", "displayName", "incomingHuf", "outgoingHuf"], properties: {
      partnerId: { type: "string", minLength: 1 }, displayName: { type: "string", minLength: 1 },
      incomingHuf: reportAmountSchema, outgoingHuf: reportAmountSchema,
    } } } },
} as const;
export type MonthlyReport = FromSchema<typeof monthlyReportSchema>;
export type PartnerReport = FromSchema<typeof partnerReportSchema>;
