import assert from "node:assert/strict";
import test from "node:test";
import { formatMoney } from "../../src/shared/format.ts";

test("money formatting preserves exact digits, sign, and fractional precision", () => {
  assert.equal(formatMoney("900719925474099312345.678900", "HUF"), "900,719,925,474,099,312,345.678900 HUF");
  assert.equal(formatMoney("-123456789012345678901.05"), "-123,456,789,012,345,678,901.05");
  assert.equal(formatMoney("-0.50", "EUR"), "-0.50 EUR");
});
