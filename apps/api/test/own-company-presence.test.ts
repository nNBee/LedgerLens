import assert from "node:assert/strict";
import test from "node:test";
import { ownCompanyPresence } from "../src/validation/own-company-presence.js";
import type { PdfSourceItem, PdfSourceSnapshot } from "../src/pdf/source.js";
const company = "12345678-2-42";
function snapshot(parts: { text: string; x?: number; y?: number; page?: number; hasEOL?: boolean }[]): PdfSourceSnapshot {
  return { snapshotId: "synthetic", pdfSha256: "synthetic", pdfjsVersion: "synthetic", formatVersion: 1,
    options: { stopAtErrors: true, includeMarkedContent: false }, pageCount: 2,
    items: parts.map((part,index): PdfSourceItem => ({ sourceId: `source-${index}`, index, page: part.page ?? 1,
      text: part.text, x: part.x ?? 0, y: part.y ?? 50, width: part.text.length * 6, height: 12,
      transform: [12,0,0,12,part.x ?? 0,part.y ?? 50], direction: "ltr", hasEOL: part.hasEOL ?? false })) };
}
test("own-company presence uses shared HU identity, domestic suffixes and presentation whitespace", () => {
  for (const text of ["VAT: HU12345678", "Adószám: 12345678-1-12", "HU 1 2 3 4 5 6 7 8", "1234 5678 - 2 - 42"])
    assert.equal(ownCompanyPresence(snapshot([{text}]),company).code,null,text);
  assert.equal(ownCompanyPresence(snapshot([{text:"VAT: HU12345678"}]),"HU12345678").code,null);
});
test("close same-line fragments join in visual order, not original element order", () => {
  const source=snapshot([{text:"5678",x:40,y:50.5},{text:"HU",x:0,y:50},{text:"1234",x:14,y:49.5}]);
  const result=ownCompanyPresence(source,company);
  assert.equal(result.code,null); assert.deepEqual(result.sourceIds,["source-1","source-2","source-0"]);
});
test("partial, different and embedded roots do not match; numeric continuation is not discarded", () => {
  for (const text of ["Other company HU87654321", "HU1234567", "HU123456789", "9912345678-2-42", "12345678-2-429",
    "991234 5678-2-42", "XHU12345678", "1 12345678-2-42"])
    assert.equal(ownCompanyPresence(snapshot([{text}]),company).code,"OWN_COMPANY_TAX_ID_NOT_FOUND",text);
  assert.equal(ownCompanyPresence(snapshot([{text:"HU12345678",x:0},{text:"9",x:61}]),company).code,"OWN_COMPANY_TAX_ID_NOT_FOUND");
});
test("distant, column, page, overlapping, intervening and EOL fragments are not assembled", () => {
  for(const parts of [
    [{text:"HU1234",x:0},{text:"5678",x:200}], [{text:"HU1234",x:0},{text:"5678",x:37,y:30}],
    [{text:"HU1234",x:0},{text:"5678",x:37,page:2}], [{text:"HU1234",x:0},{text:"5678",x:32}],
    [{text:"HU1234",x:0},{text:"VAT",x:37},{text:"5678",x:57}],
    [{text:"HU1234",x:0,hasEOL:true},{text:"5678",x:37}],
  ]) assert.equal(ownCompanyPresence(snapshot(parts),company).code,"OWN_COMPANY_TAX_ID_NOT_FOUND");
});
test("empty or unusable text is a reading failure, not missing own tax identity", () => {
  for(const text of ["", " \n\t", "\uFFFD\uFFFD\uFFFD", "..."])
    assert.equal(ownCompanyPresence(snapshot([{text}]),company).code,"PDF_TEXT_UNREADABLE");
  assert.equal(ownCompanyPresence(snapshot([]),company).code,"PDF_TEXT_UNREADABLE");
});
