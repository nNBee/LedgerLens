import type { FromSchema } from "json-schema-to-ts";

export const healthOkSchema = {
  type: "object",
  additionalProperties: false,
  required: ["status"],
  properties: { status: { const: "ok" } },
} as const;

export const healthUnavailableSchema = {
  type: "object",
  additionalProperties: false,
  required: ["error"],
  properties: {
    error: {
      type: "object",
      additionalProperties: false,
      required: ["code", "message"],
      properties: {
        code: { const: "DATABASE_UNAVAILABLE" },
        message: { const: "Database unavailable" },
      },
    },
  },
} as const;

export type HealthOk = FromSchema<typeof healthOkSchema>;
export type HealthUnavailable = FromSchema<typeof healthUnavailableSchema>;
