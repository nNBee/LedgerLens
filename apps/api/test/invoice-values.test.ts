import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { extractEmbeddedSourceCandidates, normalizeCandidate, normalizeSource, parseSourceAmount, parseSourceDate, monthTokens, sameCompanyIdentity, type PrintedField } from "../src/validation/field-values.js";
import { validateInvoiceValues } from "../src/validation/invoice-values.js";
import type { PdfSourceSnapshot, PdfSourceItem } from "../src/pdf/source.js";

function item(index: number, text: string, x = 40, y = 700, width = text.length * 5): PdfSourceItem {
  return { sourceId: "test/p1/i" + index, page: 1, index, text, x, y, width, height: 10,
    transform: [10, 0, 0, 10, x, y], direction: "ltr", hasEOL: false };
}
function snapshot(items: PdfSourceItem[]): PdfSourceSnapshot {
  return { snapshotId: "test", pdfSha256: "synthetic", pdfjsVersion: "synthetic", formatVersion: 1,
    options: { stopAtErrors: true, includeMarkedContent: false }, pageCount: 1, items };
}
function check(field: PrintedField, value: string, items: PdfSourceItem[], refs: unknown[] = items.map(i => ({ sourceId: i.sourceId }))) {
  return validateInvoiceValues(snapshot(items), { snapshotId: "test", fields: {
    [field]: { value, valueRefs: refs, contextRefs: [] },
  } }).fields[field];
}

test("canonical candidate decimals are distinct from ambiguous raw PDF numbers", () => {
  assert.deepEqual(normalizeCandidate("grossAmount", "1.234"), { status: "PASS", value: "1.234" });
  assert.equal(parseSourceAmount("1.234").status, "UNCERTAIN");
  assert.equal(check("grossAmount", "1.234", [item(0, "1.234")]).value, "UNCERTAIN");
  assert.equal(check("grossAmount", "1234", [item(0, "1.234")]).value, "UNCERTAIN");
  assert.equal(check("grossAmount", "1234.00", [item(0, "1 234,00")]).value, "PASS");
});

test("localized numbers preserve exact decimals and reject irregular grouping", () => {
  for (const text of ["1 234,50", "1\u00a0234,50", "1\u202f234.50", "1,234.50", "1.234,50"]) {
    assert.deepEqual(parseSourceAmount(text), { status: "PASS", value: "1234.5" });
  }
  assert.deepEqual(parseSourceAmount("9,007,199,254,740,993.25"), { status: "PASS", value: "9007199254740993.25" });
  assert.equal(check("grossAmount", "9007199254740993.25", [item(0, "9 007 199 254 740 993,25")]).value, "PASS");
  for (const text of ["12 34,50", "1,23,456", "1.234.56", "1e3", "100 EUR"]) {
    assert.equal(parseSourceAmount(text).status, "FAIL");
  }
  assert.equal(check("grossAmount", "0.10", [item(0, "0,1000")]).value, "PASS");
  assert.equal(check("grossAmount", "1234.51", [item(0, "1 234,50")]).value, "FAIL");
  for (const text of ["01.2", "+1", "1,2", "1e3"]) {
    assert.equal(normalizeCandidate("grossAmount", text).status, "FAIL");
  }
});

test("negative source amounts preserve ASCII and Unicode minus and reject unsupported signs", () => {
  assert.deepEqual(parseSourceAmount("-1 234,50"), { status: "PASS", value: "-1234.5" });
  assert.deepEqual(parseSourceAmount("−1 234,50"), { status: "PASS", value: "-1234.5" });
  assert.deepEqual(normalizeCandidate("grossAmount", "-1234.50"), { status: "PASS", value: "-1234.5" });
  assert.equal(normalizeCandidate("grossAmount", "−1234.50").status, "FAIL");
  for (const text of ["(100)", "100-", "+100", "- 100"]) {
    assert.equal(parseSourceAmount(text).status, "FAIL");
  }

  const unicodeSource = item(0, "Gross total: −100.00 EUR");
  const negative = check("grossAmount", "-100.00", [unicodeSource]);
  assert.equal(negative.sourceValue, "PASS");
  assert.equal(negative.value, "PASS");
  assert.equal(negative.normalizedSource, "-100");
  assert.deepEqual(negative.sourceRanges, [{ sourceId: unicodeSource.sourceId,
    start: unicodeSource.text.indexOf("−"), end: unicodeSource.text.indexOf(" EUR") }]);
  const falselyPositive = check("grossAmount", "100.00", [unicodeSource]);
  assert.equal(falselyPositive.sourceValue, "PASS");
  assert.equal(falselyPositive.value, "FAIL");

  for (const sourceText of ["Total due: (100.00) EUR", "Total due: 100.00-"]) {
    const unsupported = check("grossAmount", "100.00", [item(1, sourceText)]);
    assert.notEqual(unsupported.value, "PASS");
  }
  const separatedSign = check("grossAmount", "100.00", [item(2, "Total due: - 100.00 EUR")]);
  assert.equal(separatedSign.sourceValue, "UNCERTAIN");
  assert.notEqual(separatedSign.value, "PASS");
});

test("partial amount references cannot drop a leading sign or borrow an unrelated hyphen", () => {
  for (const sign of ["-", "−"]) {
    const source = item(10, sign + "100 EUR");
    const omittedSign = check("grossAmount", "100", [source], [
      { sourceId: source.sourceId, start: 1, end: 4 },
    ]);
    assert.equal(omittedSign.sourceValue, "UNCERTAIN");
    assert.equal(omittedSign.value, "UNCERTAIN");
    assert.ok(omittedSign.issues.includes("OMITTED_AMOUNT_SIGN"));
  }

  const signedSource = item(11, "−100 EUR");
  const signed = check("grossAmount", "-100", [signedSource], [
    { sourceId: signedSource.sourceId, start: 0, end: 4 },
  ]);
  assert.equal(signed.sourceValue, "PASS");
  assert.equal(signed.value, "PASS");

  const positiveSource = item(12, "Total due: 100 EUR");
  const positiveStart = positiveSource.text.indexOf("100");
  const positive = check("grossAmount", "100", [positiveSource], [
    { sourceId: positiveSource.sourceId, start: positiveStart, end: positiveStart + 3 },
  ]);
  assert.equal(positive.sourceValue, "PASS");
  assert.equal(positive.value, "PASS");

  const referenceSource = item(13, "Ref-100 EUR");
  const referenceStart = referenceSource.text.indexOf("100");
  const reference = check("grossAmount", "100", [referenceSource], [
    { sourceId: referenceSource.sourceId, start: referenceStart, end: referenceStart + 3 },
  ]);
  assert.equal(reference.sourceValue, "PASS");
  assert.equal(reference.value, "PASS");

  for (const [index, sourceText] of [[14, "+100 EUR"], [15, "(100) EUR"]] as const) {
    const unsupportedSource = item(index, sourceText);
    const amountStart = unsupportedSource.text.indexOf("100");
    const unsupported = check("grossAmount", "100", [unsupportedSource], [
      { sourceId: unsupportedSource.sourceId, start: amountStart, end: amountStart + 3 },
    ]);
    assert.notEqual(unsupported.value, "PASS");
  }
});

test("calendar dates handle leap years and day/month ambiguity", () => {
  for (const text of ["2024-02-29", "2024. 2. 29.", "29/02/2024", "02/29/2024"]) {
    assert.deepEqual(parseSourceDate(text), { status: "PASS", value: "2024-02-29" });
  }
  for (const text of ["2023-02-29", "1900-02-29", "2026-04-31", "2026-00-10", "2026-13-10"]) {
    assert.equal(parseSourceDate(text).status, "FAIL");
  }
  assert.equal(parseSourceDate("2000-02-29").status, "PASS");
  assert.equal(parseSourceDate("03/04/2026").status, "UNCERTAIN");
  assert.equal(check("issueDate", "2026-04-03", [item(0, "03/04/2026")]).value, "UNCERTAIN");
  assert.equal(parseSourceDate("03/04/26").status, "FAIL");
  assert.equal(normalizeCandidate("issueDate", "2026-2-3").status, "FAIL");
});

test("explicit full month names and abbreviations work without altering name accents", () => {
  for (const [index, tokens] of monthTokens.entries()) {
    for (const token of tokens) {
      assert.deepEqual(parseSourceDate("5 " + token + ". 2026"), {
        status: "PASS", value: "2026-" + String(index + 1).padStart(2, "0") + "-05",
      });
    }
  }
  for (const text of ["March 5, 2026", "2026 március 5.", "5 März 2026", "5 février 2026",
    "5 enero 2026", "5 giugno 2026", "5 stycznia 2026"]) {
    assert.equal(parseSourceDate(text).status, "PASS");
  }
  assert.equal(parseSourceDate("5 unknown 2026").status, "FAIL");
});

test("calendar parsing produces identical output in UTC and Europe/Budapest", () => {
  const code = 'import {parseSourceDate} from "./src/validation/field-values.ts"; console.log(JSON.stringify(["2026-03-29","2026-10-25","2024-02-29"].map(parseSourceDate)));';
  const outputs = ["UTC", "Europe/Budapest"].map(TZ => {
    const run = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code],
      { env: { ...process.env, TZ }, encoding: "utf8", timeout: 5000 });
    assert.equal(run.status, 0);
    return run.stdout;
  });
  assert.equal(outputs[0], outputs[1]);
});

test("names preserve word boundaries, accents and punctuation", () => {
  assert.equal(check("issuerName", "Árvíz Kft.", [item(0, "  ÁRVÍZ\n Kft. ")]).value, "PASS");
  for (const candidate of ["Arviz Kft.", "Árvíz Kft", "ÁrvízKft."]) {
    assert.equal(check("issuerName", candidate, [item(0, "Árvíz Kft.")]).value, "FAIL");
  }
  const irregularSpacing = check("issuerName", "Árvíz  Kft.", [item(0, "Árvíz Kft.")]);
  assert.equal(irregularSpacing.candidateFormat, "FAIL");
  assert.equal(irregularSpacing.value, "NOT_CHECKED");
  assert.equal(check("invoiceNumber", "INV-001/26", [item(0, " INV-001/26 ")]).value, "PASS");
  assert.equal(check("invoiceNumber", "INV00126", [item(0, "INV-001/26")]).value, "FAIL");
});

test("a complete labeled invoice-number item yields one exact value range without rewriting identifiers", () => {
  const source = item(20, "Számlaszám: 000/AB-001.26");
  const expected = "000/AB-001.26";
  const start = source.text.indexOf(expected);
  const accepted = check("invoiceNumber", expected, [source]);
  assert.equal(accepted.sourceValue, "PASS");
  assert.equal(accepted.value, "PASS");
  assert.equal(accepted.normalizedSource, expected);
  assert.deepEqual(accepted.sourceRanges, [{ sourceId: source.sourceId, start, end: start + expected.length }]);

  const bilingual = check("invoiceNumber", expected, [item(23, "Számlaszám / Invoice No.: " + expected)]);
  assert.equal(bilingual.sourceValue, "PASS");
  assert.equal(bilingual.value, "PASS");

  const spanish = check("invoiceNumber", "000/AB-001.26", [item(24, "Nº de factura: 000/AB-001.26")]);
  assert.equal(spanish.sourceValue, "PASS");
  assert.equal(spanish.value, "PASS");

  const wrongCandidate = check("invoiceNumber", "000/AB-001.27", [source]);
  assert.equal(wrongCandidate.sourceValue, "PASS");
  assert.equal(wrongCandidate.normalizedSource, expected);
  assert.equal(wrongCandidate.value, "FAIL");

  const multiple = check("invoiceNumber", expected, [item(21, "Számlaszám: AB-001 Invoice No.: CD/002")]);
  assert.equal(multiple.sourceValue, "UNCERTAIN");
  assert.equal(multiple.value, "UNCERTAIN");
  assert.ok(multiple.issues.includes("MULTIPLE_INVOICE_NUMBER_CANDIDATES"));

  const trailingText = check("invoiceNumber", "AB-001", [item(22, "Invoice No.: AB-001 copy")]);
  assert.equal(trailingText.sourceValue, "UNCERTAIN");
  assert.notEqual(trailingText.value, "PASS");
  assert.ok(trailingText.issues.includes("INVOICE_NUMBER_VALUE_NOT_UNAMBIGUOUS"));
});

test("tax format equality remains separate from Hungarian company identity", () => {
  assert.equal(sameCompanyIdentity("12-3456789", "12-3456789"), true);
  assert.equal(check("issuerTaxId", "HU12345678", [item(0, "hu 12345678")]).value, "PASS");
  assert.equal(check("issuerTaxId", "12345678-1-23", [item(0, "12345678 - 1 - 23")]).value, "PASS");
  const identity = check("issuerTaxId", "12345678-1-23", [item(0, "HU12345678")]);
  assert.equal(identity.value, "FAIL");
  assert.equal(identity.identityMatch, true);
  const different = check("issuerTaxId", "87654321-2-23", [item(0, "12345678-1-23")]);
  assert.equal(different.value, "FAIL");
  assert.equal(different.identityMatch, false);
  const malformedTax = check("issuerTaxId", "HU123456789", [item(0, "HU123456789")]);
  assert.equal(malformedTax.candidateFormat, "FAIL");
  assert.equal(malformedTax.value, "NOT_CHECKED");
  assert.equal(check("buyerTaxId", "DE123456789", [item(0, "de 123456789")]).value, "PASS");
  assert.equal(check("buyerTaxId", "FRAB123456789", [item(0, "fr AB 123456789")]).value, "PASS");
  assert.equal(check("buyerTaxId", "ESB12345678", [item(0, "es B12345678")]).value, "PASS");
  assert.equal(check("buyerTaxId", "ATU12345678", [item(0, "at U12345678")]).value, "PASS");
  const malformedFrTax = check("buyerTaxId", "FR12345678", [item(0, "FR12345678")]);
  assert.equal(malformedFrTax.candidateFormat, "FAIL");
  assert.equal(malformedFrTax.value, "NOT_CHECKED");
  const malformedAtTax = check("buyerTaxId", "AT12345678", [item(0, "AT12345678")]);
  assert.equal(malformedAtTax.candidateFormat, "FAIL");
  assert.equal(malformedAtTax.value, "NOT_CHECKED");
  assert.equal(check("currency", "EUR", [item(0, "eur")]).value, "PASS");
  const malformedCurrency = check("currency", "EUR", [item(0, "$")]);
  assert.equal(malformedCurrency.candidateFormat, "PASS");
  assert.equal(malformedCurrency.sourceValue, "FAIL");
  assert.equal(malformedCurrency.value, "FAIL");
});

test("UTF-16 value ranges exclude labels and context text", () => {
  const src = item(0, "😀 VAT: HU12345678");
  const start = src.text.indexOf("HU");
  assert.equal(check("issuerTaxId", "HU12345678", [src],
    [{ sourceId: src.sourceId, start, end: src.text.length }]).value, "PASS");
  const input = { snapshotId: "test", fields: { currency: {
    value: "EUR", valueRefs: [{ sourceId: "test/p1/i0" }], contextRefs: [{ sourceId: "test/p1/i1" }],
  } } };
  const result = validateInvoiceValues(snapshot([item(0, "USD"), item(1, "EUR")]), input);
  assert.equal(result.fields.currency.source, "PASS");
  assert.equal(result.fields.currency.value, "FAIL");
});

test("geometry reconstructs visual order despite reversed PDF item indices and refs", () => {
  const first = item(9, "12", 40, 700, 10);
  const second = item(2, "34,50", 50, 700, 25);
  assert.equal(check("grossAmount", "1234.5", [second, first]).value, "PASS");
  const parts = [item(9, "Own", 40, 700, 15), item(2, "Company", 59, 700, 35)];
  assert.equal(check("issuerName", "Own Company", parts.reverse()).value, "PASS");
});

test("multiline names require aligned consecutive lines", () => {
  assert.equal(check("issuerName", "Own Company", [item(0, "Own", 40, 700), item(1, "Company", 40, 685)]).value, "PASS");
  assert.equal(check("issuerName", "Own Company", [item(0, "Own", 40, 700), item(1, "Company", 200, 685)]).value, "UNCERTAIN");
  assert.equal(check("grossAmount", "1234", [item(0, "12", 40, 700), item(1, "34", 40, 685)]).value, "UNCERTAIN");
});

test("overlapping ranges and skipped non-whitespace fail with valid sources", () => {
  const src = item(0, "12 X 34");
  const refs = [{ sourceId: src.sourceId, start: 0, end: 2 }, { sourceId: src.sourceId, start: 5, end: 7 }];
  const result = check("grossAmount", "1234", [src], refs);
  assert.equal(result.source, "PASS");
  assert.equal(result.value, "FAIL");
  assert.deepEqual(result.issues, ["SKIPPED_SOURCE_TEXT"]);
  assert.equal(check("grossAmount", "1234", [src], [refs[0], refs[0]]).value, "FAIL");
  const spaced = item(0, "1 234");
  assert.equal(check("grossAmount", "1234", [spaced], [
    { sourceId: spaced.sourceId, start: 0, end: 1 },
    { sourceId: spaced.sourceId, start: 2, end: 5 },
  ]).value, "PASS");
});

test("column gaps, crossed pages, intervening text and ambiguous joins stay uncertain", () => {
  assert.equal(check("grossAmount", "1234", [item(0, "12"), item(1, "34", 300)]).value, "UNCERTAIN");
  assert.equal(check("grossAmount", "1234", [item(0, "12"), { ...item(1, "34"), page: 2 }]).value, "UNCERTAIN");
  const a = item(0, "12", 40, 700, 10), b = item(1, "34", 58, 700, 10), middle = item(2, "X", 51, 700, 5);
  assert.equal(check("grossAmount", "1234", [a, b, middle], [
    { sourceId: a.sourceId }, { sourceId: b.sourceId },
  ]).value, "UNCERTAIN");
  assert.equal(check("issuerName", "AB", [item(0, "A", 40, 700, 5), item(1, "B", 45, 700, 5)]).value, "UNCERTAIN");
});

test("invalid source references and canonical candidates have separate statuses", () => {
  const src = item(0, "123,45");
  const missing = check("grossAmount", "123.45", [src], [{ sourceId: "missing" }]);
  assert.equal(missing.source, "FAIL");
  assert.equal(missing.value, "NOT_CHECKED");
  const malformed = check("grossAmount", "123,45", [src]);
  assert.equal(malformed.source, "PASS");
  assert.equal(malformed.candidateFormat, "FAIL");
  assert.equal(malformed.sourceValue, "PASS");
  assert.equal(malformed.value, "NOT_CHECKED");
  assert.deepEqual(malformed.issues, ["INVALID_CANDIDATE_FORMAT"]);
});

test("candidate format, raw source parsing and source agreement remain separate", () => {
  const raw = item(0, "1 234,50");
  const malformed = check("grossAmount", "1,234.50", [raw]);
  assert.equal(malformed.candidateFormat, "FAIL");
  assert.equal(malformed.sourceValue, "PASS");
  assert.equal(malformed.normalizedSource, "1234.5");
  assert.equal(malformed.value, "NOT_CHECKED");

  const validButWrong = check("grossAmount", "1234.51", [raw]);
  assert.equal(validButWrong.candidateFormat, "PASS");
  assert.equal(validButWrong.sourceValue, "PASS");
  assert.equal(validButWrong.value, "FAIL");
});

test("repeated complete occurrences are not concatenated as one field value", () => {
  const first = item(0, "INV-42", 40, 700);
  const second = item(1, "INV-42", 160, 700);
  const result = check("invoiceNumber", "INV-42", [first, second]);
  assert.equal(result.candidateFormat, "PASS");
  assert.equal(result.sourceValue, "PASS");
  assert.equal(result.value, "PASS");
  assert.deepEqual(result.issues, []);

  const split = item(2, "INV-42", 40, 650);
  const fragments = check("invoiceNumber", "INV-42", [split], [
    { sourceId: split.sourceId, start: 0, end: 4 }, { sourceId: split.sourceId, start: 4, end: 6 },
  ]);
  assert.equal(fragments.sourceValue, "PASS");
  assert.equal(fragments.value, "PASS");
});

test("full tax-ID items isolate one value and preserve the printed domestic or community form", () => {
  const communityItem = item(0, "Tax ID: HU12345678");
  const community = check("issuerTaxId", "HU12345678", [communityItem]);
  assert.equal(community.sourceValue, "PASS");
  assert.equal(community.value, "PASS");
  assert.equal(community.normalizedSource, "HU12345678");
  assert.deepEqual(community.sourceRanges, [{ sourceId: communityItem.sourceId,
    start: communityItem.text.indexOf("HU"), end: communityItem.text.length }]);

  const domesticItem = item(1, "Tax ID: 12345678-1-12");
  const domesticAsCommunity = check("issuerTaxId", "HU12345678", [domesticItem]);
  assert.equal(domesticAsCommunity.sourceValue, "PASS");
  assert.equal(domesticAsCommunity.value, "FAIL");
  assert.equal(domesticAsCommunity.identityMatch, true);
  assert.equal(domesticAsCommunity.normalizedSource, "12345678-1-12");
  assert.deepEqual(domesticAsCommunity.sourceRanges, [{ sourceId: domesticItem.sourceId,
    start: domesticItem.text.indexOf("123"), end: domesticItem.text.length }]);
});

test("full amount items isolate currency-adjacent values and preserve competing ranges", () => {
  const amountItem = item(0, "Gross total: 1.234,50 EUR");
  const amount = check("grossAmount", "1234.50", [amountItem]);
  assert.equal(amount.sourceValue, "PASS");
  assert.equal(amount.value, "PASS");
  assert.equal(amount.normalizedSource, "1234.5");
  assert.deepEqual(amount.sourceRanges, [{ sourceId: amountItem.sourceId,
    start: amountItem.text.indexOf("1.234,50"), end: amountItem.text.indexOf(" EUR") }]);

  const competing = item(1, "Total: 100,00 EUR; VAT: 27,00 EUR");
  const uncertain = check("grossAmount", "100.00", [competing]);
  assert.equal(uncertain.sourceValue, "UNCERTAIN");
  assert.equal(uncertain.value, "UNCERTAIN");
  assert.equal(uncertain.issues[0], "MULTIPLE_SOURCE_VALUES");
  assert.equal(uncertain.sourceRanges?.length, 2);

  const mismatchItem = item(2, "Amount: 100.00 EUR");
  const mismatch = check("grossAmount", "101.00", [mismatchItem]);
  assert.equal(mismatch.sourceValue, "PASS");
  assert.equal(mismatch.value, "FAIL");
  assert.deepEqual(mismatch.sourceRanges, [{ sourceId: mismatchItem.sourceId,
    start: mismatchItem.text.indexOf("100.00"), end: mismatchItem.text.indexOf(" EUR") }]);
});

test("full tax source with distinct identifiers remains uncertain", () => {
  const src = item(0, "Issuer ID: HU12345678; buyer ID: HU87654321");
  const result = check("issuerTaxId", "HU12345678", [src]);
  assert.equal(result.sourceValue, "UNCERTAIN");
  assert.equal(result.value, "UNCERTAIN");
  assert.equal(result.issues[0], "MULTIPLE_SOURCE_VALUES");
  assert.equal(result.sourceRanges?.length, 2);
});

function dateCheck(anchorTexts: string[], value: string, raw = "04/05/2026") {
  const valueSource = item(0, raw);
  const anchors = anchorTexts.map((text, index) => item(index + 1, text, 40, 650 - index * 20));
  return check("issueDate", value, [valueSource, ...anchors], [{ sourceId: valueSource.sourceId }]);
}

test("document-local day-first evidence resolves ambiguity with traceable source IDs", () => {
  const result = dateCheck(["Invoice date: 26/03/2026"], "2026-05-04");
  assert.equal(result.value, "PASS");
  assert.equal(result.normalizedSource, "2026-05-04");
  assert.deepEqual(result.dateResolutions, [{
    format: "year-last:/", rule: "DOCUMENT_DMY", sourceIds: ["test/p1/i1"],
  }]);
});

test("document-local month-first evidence resolves ambiguity", () => {
  const result = dateCheck(["03/26/2026"], "2026-04-05");
  assert.equal(result.value, "PASS");
  assert.equal(result.dateResolutions?.[0]?.rule, "DOCUMENT_MDY");
});

test("conflicting document formats retain ambiguity and both evidence IDs", () => {
  const result = dateCheck(["26/03/2026", "03/26/2026"], "2026-05-04");
  assert.equal(result.value, "UNCERTAIN");
  assert.deepEqual(result.dateResolutions, [{
    format: "year-last:/", rule: "CONFLICTING_DOCUMENT_FORMAT", sourceIds: ["test/p1/i1", "test/p1/i2"],
  }]);
});

test("separator, year position, named dates, invalid and symmetric dates cannot supply the wrong format evidence", () => {
  for (const anchors of [
    [], ["26.03.2026"], ["26-03-2026"], ["2026/03/26"], ["March 26, 2026"],
    ["03/03/2026"], ["31/02/2026"], ["serial-X26/03/2026Y"], ["126/03/2026"],
  ]) {
    const result = dateCheck(anchors, "2026-05-04");
    assert.equal(result.value, "UNCERTAIN");
    assert.equal(result.dateResolutions?.[0]?.rule, "NO_DOCUMENT_FORMAT");
    assert.deepEqual(result.dateResolutions?.[0]?.sourceIds, []);
  }
});

test("format identity ignores token padding, adjacent whitespace and terminal dot", () => {
  const result = dateCheck(["26 / 3 / 2026."], "2026-05-04", "4/5/2026");
  assert.equal(result.value, "PASS");
});

test("candidate changes do not change source interpretation or document evidence", () => {
  const good = dateCheck(["26/03/2026"], "2026-05-04");
  const wrong = dateCheck(["26/03/2026"], "2026-04-05");
  assert.equal(good.value, "PASS");
  assert.equal(wrong.value, "FAIL");
  assert.equal(good.normalizedSource, wrong.normalizedSource);
  assert.deepEqual(good.dateResolutions, wrong.dateResolutions);
});

test("document order cannot make an invalid calendar date acceptable", () => {
  const result = dateCheck(["26/03/2026"], "2026-03-03", "31/02/2026");
  assert.equal(result.value, "FAIL");
  assert.deepEqual(result.issues, ["INVALID_SOURCE_DATE"]);
});

test("document-local inference and its evidence are identical in UTC and Europe/Budapest", () => {
  const code = 'import {parseSourceDate} from "./src/validation/field-values.ts"; import {documentDateEvidence} from "./src/validation/document-date-format.ts"; const evidence=documentDateEvidence({items:[{sourceId:"anchor",text:"26/03/2026"}]}); console.log(JSON.stringify(parseSourceDate("04/05/2026",evidence)));';
  const runs = ["UTC", "Europe/Budapest"].map(TZ =>
    spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code],
      { env: { ...process.env, TZ }, encoding: "utf8", timeout: 5000 }));
  for (const run of runs) assert.equal(run.status, 0);
  assert.equal(runs[0].stdout, runs[1].stdout);
  assert.equal(JSON.parse(runs[0].stdout).value, "2026-05-04");
});

test('complete grouped amounts reject omitted leading and trailing groups',()=>{
 const items=[item(2,'1',40,700,5),item(0,'234',50,700,15),item(1,'567',70,700,15)];
 assert.equal(check('grossAmount','1234567',items).value,'PASS');
 for(const refs of [[{sourceId:items[2].sourceId}],[{sourceId:items[1].sourceId},{sourceId:items[2].sourceId}],[{sourceId:items[0].sourceId},{sourceId:items[1].sourceId}]]){
  const r=check('grossAmount',refs.length===1?'567':'234567',items,refs);
  assert.equal(r.value,'FAIL');assert.ok(r.issues.includes('INCOMPLETE_AMOUNT_REFERENCE'));
  assert.equal(r.completeAmount?.refs.length,3);
 }
});

test('fragmented decimal and negative grouped amounts preserve signs',()=>{
 const items=[item(0,'−1',40,700,10),item(1,'234',55,700,15),item(2,',',72,700,3),item(3,'50',77,700,10)];
 assert.equal(check('grossAmount','-1234.5',items).value,'PASS');
 assert.notEqual(check('grossAmount','1234.5',items).value,'PASS');
});

test('independent amounts and columns are not combined; ambiguous geometry stays uncertain',()=>{
 const items=[item(0,'100.00',40,700,30),item(1,'200.00',75,700,30)];
 assert.equal(check('grossAmount','100',items,[{sourceId:items[0].sourceId}]).value,'PASS');
 const columns=[item(0,'1',40,700,5),item(1,'234',150,700,15)];
 assert.equal(check('grossAmount','234',columns,[{sourceId:columns[1].sourceId}]).value,'PASS');
 const ambiguous=[item(0,'1',40,700,5),item(1,'234',54,702.5,15)];
 assert.equal(check('grossAmount','234',ambiguous,[{sourceId:ambiguous[1].sourceId}]).value,'UNCERTAIN');
 const pair=[item(0,'100',40,700,15),item(1,'200',60,700,15)];
 assert.equal(check('grossAmount','200',pair,[{sourceId:pair[1].sourceId}]).value,'UNCERTAIN');
});


test('complete amount must account for every value reference, allowing only intervening whitespace', () => {
  const parts = [item(0, '1', 40, 700, 5), item(1, '234', 50, 700, 15)];
  const foreign = item(2, '999', 200, 700, 15);
  const result = check('grossAmount', '1234', [...parts, foreign]);
  assert.equal(result.value, 'FAIL');
  assert.ok(result.issues.includes('FOREIGN_AMOUNT_REFERENCE'));
  assert.equal(check('grossAmount', '1234', [...parts, foreign], parts.map(i => ({sourceId:i.sourceId}))).value, 'PASS');
  const space = item(3, ' ', 45, 700, 5);
  assert.equal(check('grossAmount', '1234', [...parts, space]).value, 'PASS');
  const outsideSpace = item(4, ' ', 300, 700, 5);
  assert.equal(check('grossAmount', '1234', [...parts, outsideSpace]).value, 'FAIL');
});

test('issuer EIN requires explicit linked label evidence and preserves its printed form',()=>{
 const labelled=item(0,'EIN: 12-3456789');
 assert.equal(check('issuerTaxId','12-3456789',[labelled]).value,'PASS');
 assert.equal(check('issuerTaxId','12-3456789',[item(0,'12-3456789')]).value,'UNCERTAIN');
 assert.equal(check('issuerTaxId','12-3456780',[labelled]).value,'FAIL');
 assert.notEqual(check('buyerTaxId','12-3456789',[labelled]).value,'PASS');
});

test('same-company domestic/community identifiers retain exact chosen source ranges',()=>{
 const text='Adószám: 12345678-1-12; VAT: HU12345678';
 for(const value of ['12345678-1-12','HU12345678']){
  const r=check('issuerTaxId',value,[item(0,text)]);
  assert.equal(r.value,'PASS'); assert.equal(r.sourceRanges?.length,1);
  const range=r.sourceRanges![0];assert.equal(text.slice(range.start,range.end),value);
 }
 assert.equal(check('issuerTaxId','HU12345678',[item(0,'HU12345678 HU87654321')]).value,'UNCERTAIN');
});

test("invoice-number candidates cannot contain an identified label even when the complete PDF string matches", () => {
 for(const label of ['Invoice No.','Invoice Number','Számlaszám','Fattura n.','Rechnungsnummer']){
  const text=label+': Ab:0007-X/09';const source=item(0,text);
  const bad=check('invoiceNumber',text,[source]);
  assert.equal(bad.source,'PASS');assert.equal(bad.candidateFormat,'FAIL');assert.ok(bad.issues.includes('INVOICE_NUMBER_CONTAINS_LABEL'));
  assert.notEqual(bad.value,'PASS');
  const good=check('invoiceNumber','Ab:0007-X/09',[source]);assert.equal(good.value,'PASS');
  assert.equal(good.normalizedSource,'Ab:0007-X/09');
  assert.deepEqual(good.sourceRanges,[{sourceId:source.sourceId,start:label.length+2,end:text.length}]);
 }
});
test("separate invoice-number label and identifier retain exact source and candidate spelling",()=>{
 const s=snapshot([item(0,'Rechnungsnummer:',40,700),item(1,'aB:0007/00-x',150,700)]);
 const evaluate=(value:string)=>validateInvoiceValues(s,{snapshotId:s.snapshotId,fields:{invoiceNumber:{value,valueRefs:[{sourceId:s.items[1].sourceId}],contextRefs:[{sourceId:s.items[0].sourceId}]}}}).fields.invoiceNumber;
 assert.equal(evaluate('aB:0007/00-x').value,'PASS');
 assert.ok(evaluate('Rechnungsnummer: aB:0007/00-x').issues.includes('INVOICE_NUMBER_CONTAINS_LABEL'));
});
test("bilingual invoice-number labels are excluded from candidates and resolved as one source prefix",()=>{
 const text='Számlaszám / Fattura n.: Fv/00009-a';
 assert.equal(check('invoiceNumber','Fv/00009-a',[item(0,text)]).value,'PASS');
 const bad=check('invoiceNumber',text,[item(0,text)]);assert.equal(bad.candidateFormat,'FAIL');assert.ok(bad.issues.includes('INVOICE_NUMBER_CONTAINS_LABEL'));
});
test("spaces, colons and label-like letter prefixes inside standalone invoice IDs are not labels",()=>{
 for(const value of ['INV:00007-a/B','EU West:00/001-x','INVOICE-NO-0007','AcmeRechnungsnummer-0007','Fattura-n-0001','N000.007_X']){
  assert.equal(normalizeCandidate('invoiceNumber',value).status,'PASS');
  assert.equal(check('invoiceNumber',value,[item(0,value)]).value,'PASS');
 }
});
test("ambiguous labeled invoice-number sources cannot select a candidate or silently truncate",()=>{
 for(const text of ['Rechnungsnummer: AA-001 / BB-002','Fattura n.: AA-001 other words',
  'Invoice No.: AA-001 Rechnungsnummer: BB-002','Invoice Number / Fattura n. / Rechnungsnummer: AA-001']){
  assert.notEqual(check('invoiceNumber','AA-001',[item(0,text)]).value,'PASS');
 }
 assert.notEqual(check('invoiceNumber','AA-001',[item(0,'Unlisted reference: AA-001')]).value,'PASS');
 assert.equal(extractEmbeddedSourceCandidates('invoiceNumber','Unlisted reference: AA-001'),undefined);
});
