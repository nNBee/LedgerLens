import assert from "node:assert/strict";
import test from "node:test";
import { validateCandidateInput } from "../src/validation/invoice-candidate.js";
import { readPdfSnapshot, type PdfSourceSnapshot } from "../src/pdf/source.js";
import { pdfWithText } from "./pdf-fixture.js";

const pdf = pdfWithText("BT /F1 12 Tf 40 700 Td (Currency:) Tj 160 0 Td (JPY) Tj ET");

test("repeated PDF extraction produces identical snapshots and original source indices", async () => {
  const first = await readPdfSnapshot(pdf);
  const second = await readPdfSnapshot(pdf);
  assert.deepEqual(first, second);
  assert.ok(first.items.length > 0);
  for (const item of first.items) {
    assert.equal(item.sourceId, first.snapshotId + "/p" + item.page + "/i" + item.index);
    assert.equal(item.transform.length, 6);
    assert.equal(item.x, item.transform[4]);
    assert.ok(Object.isFrozen(item));
  }
  const different = await readPdfSnapshot(
    pdfWithText("BT /F1 12 Tf 40 700 Td (Currency:) Tj 160 0 Td (EUR) Tj ET"),
  );
  assert.notEqual(first.pdfSha256, different.pdfSha256);
  assert.notEqual(first.snapshotId, different.snapshotId);
});

function candidate(snapshot: PdfSourceSnapshot, ref: unknown) {
  return { snapshotId: snapshot.snapshotId, fields: {
    currency: { value: "JPY", valueRefs: [ref], contextRefs: [] },
  } };
}

test("input checks accept whole text and exclusive-end UTF-16 ranges", async () => {
  const original = await readPdfSnapshot(pdf);
  const source = { ...original.items[0], text: "A😀B" };
  const snapshot = { ...original, items: [source] };
  for (const ref of [
    { sourceId: source.sourceId },
    { sourceId: source.sourceId, start: 1, end: 3 },
    { sourceId: source.sourceId, start: 0, end: 4 },
  ]) {
    assert.equal(validateCandidateInput(snapshot, candidate(snapshot, ref)).valid, true);
  }
  for (const range of [
    { start: 0 }, { end: 1 }, { start: undefined, end: undefined },
    { start: -1, end: 1 }, { start: 1, end: 1 }, { start: 3, end: 2 },
    { start: 0, end: 5 }, { start: 0.5, end: 1 }, { start: 0, end: Infinity },
    { start: 1, end: 2 }, { start: 2, end: 3 },
  ]) {
    const result = validateCandidateInput(snapshot, candidate(snapshot, { sourceId: source.sourceId, ...range }));
    assert.equal(result.valid, false);
    assert.equal(result.issues[0]?.code, "INVALID_RANGE");
  }
});

test("foreign snapshot and missing value or context sources fail independently", async () => {
  const snapshot = await readPdfSnapshot(pdf);
  const input = candidate(snapshot, { sourceId: snapshot.items[0].sourceId });
  const mismatch = validateCandidateInput(snapshot, { ...input, snapshotId: "foreign" });
  assert.equal(mismatch.issues[0]?.code, "SNAPSHOT_MISMATCH");
  const missing = validateCandidateInput(snapshot, candidate(snapshot, { sourceId: "missing" }));
  assert.equal(missing.issues[0]?.code, "SOURCE_NOT_FOUND");
  const context = structuredClone(input);
  context.fields.currency.contextRefs.push({ sourceId: "missing" } as never);
  assert.equal(validateCandidateInput(snapshot, context).issues[0]?.code, "SOURCE_NOT_FOUND");
});

test("malformed candidates and invalid dependency declarations are rejected", async () => {
  const snapshot = await readPdfSnapshot(pdf);
  for (const fields of [
    { unknown: {} },
    { currency: { value: "JPY", valueRefs: [], contextRefs: [] } },
    { currency: { value: 1, valueRefs: [], contextRefs: [] } },
    { currency: { value: "JPY", valueRefs: [{ sourceId: snapshot.items[0].sourceId }], contextRefs: [], text: "injected" } },
    { direction: { value: "outgoing", derivedFrom: ["issuerTaxId"] } },
    { direction: { value: "outgoing", derivedFrom: ["issuerTaxId", "issuerTaxId"] } },
  ]) {
    assert.equal(validateCandidateInput(snapshot, { snapshotId: snapshot.snapshotId, fields }).valid, false);
  }
  assert.equal(validateCandidateInput(snapshot, { snapshotId: snapshot.snapshotId, fields: {
    direction: { value: "outgoing", derivedFrom: ["issuerTaxId", "buyerTaxId"] },
    partner: { value: "Other Company", derivedFrom: ["issuerName", "buyerName", "issuerTaxId", "buyerTaxId", "direction"] },
  } }).valid, true);
});
