import assert from "node:assert/strict";
import test from "node:test";
import { isValidTaxIdentifier, normalizePrintedTaxIdentifier, parseTaxIdentifier, sameTaxEntity, taxEntityKey } from "../src/validation/tax-identity.js";

test("Hungarian domestic and community forms share entity identity while retaining printed suffixes", () => {
  const domestic = parseTaxIdentifier(" 12345678-2-42 ");
  const community = parseTaxIdentifier("hu 12345678");
  assert.equal(domestic?.printed, "12345678-2-42");
  assert.equal(domestic?.type, "HU_VAT");
  assert.equal(community?.printed, "HU12345678");
  assert.equal(domestic?.entityKey, "HU:VAT:12345678");
  assert.equal(community?.entityKey, domestic?.entityKey);
  assert.equal(sameTaxEntity("12345678-2-42", "HU12345678"), true);
  assert.equal(sameTaxEntity("12345678-1-42", "12345678-2-42"), true);
  assert.notEqual(parseTaxIdentifier("12345678-2-42")?.printed, parseTaxIdentifier("12345678-1-42")?.printed);
});

test("distinct roots, countries, and identifier types stay separate; unknown formats remain unsupported", () => {
  assert.equal(taxEntityKey("12345678-1-12"), "HU:VAT:12345678");
  assert.equal(taxEntityKey("12-3456789"), "US:EIN:12-3456789");
  assert.equal(taxEntityKey("ATU12345678"), "AT:VAT:U12345678");
  assert.equal(sameTaxEntity("12345678-2-42", "HU87654321"), false);
  assert.notEqual(taxEntityKey("12-3456789"), taxEntityKey("US12345678"));
  assert.notEqual(taxEntityKey("DE12345678"), taxEntityKey("ATU12345678"));
  assert.equal(isValidTaxIdentifier("HU123456789"), false);
  assert.equal(isValidTaxIdentifier("OTHERORG"), false);
  assert.equal(isValidTaxIdentifier("XX#not-supported"), false);
  assert.throws(() => taxEntityKey("XX#not-supported"), /ISSUER_TAX_ID_UNSUPPORTED/u);
  assert.equal(normalizePrintedTaxIdentifier("  fr ab123456789 "), "FRAB123456789");
});
