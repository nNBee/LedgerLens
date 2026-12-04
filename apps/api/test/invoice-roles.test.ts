import assert from "node:assert/strict";
import test from "node:test";
import { validateInvoiceRoles } from "../src/validation/invoice-roles.js";
import { validateInvoiceValues } from "../src/validation/invoice-values.js";
import type { PdfSourceItem, PdfSourceSnapshot } from "../src/pdf/source.js";

type Parties = { issuerName?: string; issuerTax?: string; buyerName?: string; buyerTax?: string; omitPerformanceLabel?: boolean };
function makeInvoice(parties: Parties = {}) {
  const items: PdfSourceItem[] = [];
  const add = (text: string, x: number, y: number, width = text.length * 5) => {
    const index = items.length;
    const sourceId = `synthetic/p1/i${index}`;
    items.push({ sourceId, page: 1, index, text, x, y, width, height: 10,
      transform: [10, 0, 0, 10, x, y], direction: "ltr", hasEOL: false });
    return sourceId;
  };
  const fields: Record<string, unknown> = {};
  const printed = (field: string, label: string, value: string, y: number, x = 50) => {
    const labelId = add(label, x, y);
    const valueId = add(value, x + label.length * 5 + 8, y);
    fields[field] = { value, valueRefs: [{ sourceId: valueId }], contextRefs: [{ sourceId: labelId }] };
  };
  printed("invoiceNumber", "Invoice Number", "INV-2026-1", 760);
  const party = (side: "issuer" | "buyer", x: number, name: string, tax: string) => {
    const heading = add(side === "issuer" ? "Seller" : "Bill to", x, 710);
    const nameId = add(name, x, 690);
    const taxLabel = add("VAT No.", x, 660);
    const taxId = add(tax, x + 55, 660);
    fields[side + "Name"] = { value: name, valueRefs: [{ sourceId: nameId }], contextRefs: [{ sourceId: heading }] };
    fields[side + "TaxId"] = { value: tax, valueRefs: [{ sourceId: taxId }], contextRefs: [{ sourceId: heading }, { sourceId: taxLabel }] };
  };
  party("issuer", 50, parties.issuerName ?? "Our Org", parties.issuerTax ?? "HU12345678");
  party("buyer", 300, parties.buyerName ?? "Other Org", parties.buyerTax ?? "HU87654321");
  printed("issueDate", "Invoice date", "2026-03-01", 610);
  if (!parties.omitPerformanceLabel) printed("performanceDate", "Date of supply", "2026-03-02", 590);
  else {
    const valueId = add("2026-03-02", 160, 590);
    fields.performanceDate = { value: "2026-03-02", valueRefs: [{ sourceId: valueId }], contextRefs: [] };
  }
  printed("dueDate", "Due date", "2026-04-01", 570);
  printed("grossAmount", "Total due", "100.00", 540);
  printed("currency", "Currency", "EUR", 520);
  fields.direction = { value: "outgoing", derivedFrom: ["issuerTaxId", "buyerTaxId"] };
  fields.partner = { value: "Other Org", derivedFrom: ["issuerName", "buyerName", "issuerTaxId", "buyerTaxId", "direction"] };
  const snapshot: PdfSourceSnapshot = { snapshotId: "synthetic", pdfSha256: "synthetic", pdfjsVersion: "synthetic",
    formatVersion: 1, options: { stopAtErrors: true, includeMarkedContent: false }, pageCount: 1, items };
  return { snapshot, candidate: { snapshotId: snapshot.snapshotId, fields } };
}
const company = { companyName: "Our Org", taxId: "HU12345678" };
function replaceItem(snapshot: PdfSourceSnapshot, sourceId: string, update: Partial<PdfSourceItem>) {
  const items = snapshot.items as PdfSourceItem[];
  const index = items.findIndex(item => item.sourceId === sourceId);
  items[index] = { ...items[index], ...update };
}
function replaceLabel(snapshot: PdfSourceSnapshot, candidate: { fields: Record<string, any> }, field: string, oldLabel: string, newLabel: string) {
  const label = snapshot.items.find(item => item.text === oldLabel)!;
  const width = newLabel.length * 5;
  replaceItem(snapshot, label.sourceId, { text: newLabel, width });
  const proposal = candidate.fields[field];
  if (proposal?.valueRefs?.length === 1) {
    const valueId = proposal.valueRefs[0].sourceId;
    const valueItem = snapshot.items.find(item => item.sourceId === valueId)!;
    if (Math.abs(valueItem.y - label.y) <= 3) {
      replaceItem(snapshot, valueId, { x: label.x + width + 8,
        transform: [10, 0, 0, 10, label.x + width + 8, valueItem.y] });
    }
  }
}

test("supported labels and party geometry accept an outgoing invoice and derive its partner", () => {
  const { snapshot, candidate } = makeInvoice();
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.invoice.status, "ACCEPTED", JSON.stringify({ fields: Object.fromEntries(Object.entries(result.fields).map(([field, value]) =>
    [field, { role: value.role, consistency: value.consistency, issues: value.issues }])), derived: result.derived, reasons: result.invoice.reasons }));
  assert.equal(result.derived.direction.value, "outgoing");
  assert.equal(result.derived.partner.value, "Other Org");
  assert.equal(result.fields.issuerName.role, "PASS");
  assert.equal(result.fields.buyerTaxId.role, "PASS");
  assert.ok(result.fields.performanceDate.sourceIds.length > 0);
  assert.ok(result.fields.performanceDate.ruleIds.includes("ROLE_LABEL_ALLOWLIST_V1"));
});

test("a supported Spanish invoice-number label links to an exact value range inside the same item", () => {
  const { snapshot, candidate } = makeInvoice();
  const proposal = candidate.fields.invoiceNumber as { value: string; valueRefs: { sourceId: string; start?: number; end?: number }[];
    contextRefs: { sourceId: string; start?: number; end?: number }[] };
  const labelId = proposal.contextRefs[0].sourceId;
  const previousValueId = proposal.valueRefs[0].sourceId;
  const text = "Nº de factura: INV-2026-1";
  replaceItem(snapshot, labelId, { text, width: text.length * 5 });
  (snapshot.items as PdfSourceItem[]).splice(snapshot.items.findIndex(item => item.sourceId === previousValueId), 1);
  proposal.valueRefs = [{ sourceId: labelId, start: 0, end: text.length }];
  proposal.contextRefs = [{ sourceId: labelId, start: 0, end: text.length }];

  const values = validateInvoiceValues(snapshot, candidate);
  assert.equal(values.fields.invoiceNumber.value, "PASS");
  assert.deepEqual(values.fields.invoiceNumber.sourceRanges, [{ sourceId: labelId,
    start: text.indexOf("INV-2026-1"), end: text.length }]);
  const roles = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(roles.fields.invoiceNumber.role, "PASS");
  assert.ok(roles.fields.invoiceNumber.ruleIds.includes("ROLE_LABEL_ALLOWLIST_V1"));
});

test("swapped party identities derive incoming direction and the other party", () => {
  const { snapshot, candidate } = makeInvoice({
    issuerName: "Other Org", issuerTax: "HU87654321", buyerName: "Our Org", buyerTax: "HU12345678",
  });
  const fields = candidate.fields as Record<string, { value: string; derivedFrom?: string[] }>;
  fields.direction.value = "incoming";
  fields.partner.value = "Other Org";
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.derived.direction.status, "PASS");
  assert.equal(result.derived.direction.value, "incoming");
  assert.equal(result.derived.partner.value, "Other Org");
  assert.equal(result.invoice.status, "ACCEPTED");
});

test("direction is rejected when neither or both accepted parties match the company", () => {
  for (const parties of [
    { issuerName: "External A", issuerTax: "HU22222222", buyerName: "External B", buyerTax: "HU33333333" },
    { issuerName: "Our Org", issuerTax: "HU12345678", buyerName: "Our Org", buyerTax: "HU12345678" },
  ]) {
    const { snapshot, candidate } = makeInvoice(parties);
    const result = validateInvoiceRoles(snapshot, candidate, company);
    assert.equal(result.derived.direction.status, "FAIL");
    assert.equal(result.derived.direction.value, null);
    assert.ok(result.derived.direction.issues.includes("COMPANY_MUST_MATCH_EXACTLY_ONE_PARTY"));
    assert.equal(result.invoice.status, "REJECTED");
  }
});

test("correct values with missing role evidence are rejected and counted separately", () => {
  const { snapshot, candidate } = makeInvoice({ omitPerformanceLabel: true });
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.fields.performanceDate.role, "UNCERTAIN");
  assert.ok(result.fields.performanceDate.issues.includes("ROLE_EVIDENCE_MISSING"));
  assert.equal(result.invoice.status, "REJECTED");
  assert.ok(result.invoice.reasons.some(reason => reason.includes("ROLE_EVIDENCE_MISSING")));
});

test("LLM role claims can pass without an allowlisted label, but explicit conflicting evidence still rejects", () => {
  const missingLabels = makeInvoice();
  replaceLabel(missingLabels.snapshot, missingLabels.candidate, "issuerName", "Seller", "Ausstellerblock");
  replaceLabel(missingLabels.snapshot, missingLabels.candidate, "buyerName", "Bill to", "Empfaengerblock");
  replaceLabel(missingLabels.snapshot, missingLabels.candidate, "performanceDate", "Date of supply", "Leistungszeitraum");

  const labelDriven = validateInvoiceRoles(missingLabels.snapshot, missingLabels.candidate, company);
  assert.equal(labelDriven.invoice.status, "REJECTED");
  assert.ok(labelDriven.fields.issuerName.issues.includes("ROLE_EVIDENCE_MISSING"));

  const llmDriven = validateInvoiceRoles(missingLabels.snapshot, missingLabels.candidate, company,
    { allowLlmRoleClaimsWithoutLabel: true });
  assert.equal(llmDriven.fields.issuerName.role, "PASS");
  assert.equal(llmDriven.fields.buyerName.role, "PASS");
  assert.equal(llmDriven.fields.performanceDate.role, "PASS");
  assert.ok(llmDriven.fields.issuerName.ruleIds.includes("LLM_ROLE_CLAIM_WITH_SOURCE_VALUE_CHECKS_V1"));
  assert.equal(llmDriven.derived.direction.value, "outgoing");
  assert.equal(llmDriven.invoice.status, "ACCEPTED");

  const conflict = makeInvoice();
  replaceLabel(conflict.snapshot, conflict.candidate, "issuerName", "Seller", "Bill to");
  const rejected = validateInvoiceRoles(conflict.snapshot, conflict.candidate, company,
    { allowLlmRoleClaimsWithoutLabel: true });
  assert.notEqual(rejected.invoice.status, "ACCEPTED");
  assert.notEqual(rejected.fields.issuerName.role, "PASS");
});

test("a competing supported label defeats caller context and marks the role conflict", () => {
  const { snapshot, candidate } = makeInvoice();
  const due = snapshot.items.find(item => item.text === "2026-04-01")!;
  const fields = candidate.fields as Record<string, { value: string; valueRefs: { sourceId: string }[]; contextRefs: { sourceId: string }[] }>;
  fields.issueDate = { value: "2026-04-01", valueRefs: [{ sourceId: due.sourceId }],
    contextRefs: [{ sourceId: snapshot.items.find(item => item.text === "Invoice date")!.sourceId }] };
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(validateInvoiceValues(snapshot, candidate).fields.issueDate.value, "PASS");
  assert.equal(result.fields.issueDate.role, "FAIL");
  assert.ok(result.fields.issueDate.issues.includes("CONFLICTING_ROLE_LABEL"));
  assert.equal(result.invoice.status, "REJECTED");
});

test("matching and competing nearby labels leave a field role uncertain", () => {
  const { snapshot, candidate } = makeInvoice();
  const items = snapshot.items as PdfSourceItem[];
  const label = items.find(item => item.text === "Due date")!;
  items.push({ ...label, sourceId: "synthetic/p1/competing-date-label", index: items.length, text: "Performance date" });
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.fields.dueDate.role, "UNCERTAIN");
  assert.ok(result.fields.dueDate.issues.includes("COMPETING_ROLE_LABELS"));
  assert.equal(result.invoice.status, "REJECTED");
});

test("two distinct values linked to one supported role remain uncertain", () => {
  const { snapshot, candidate } = makeInvoice();
  const items = snapshot.items as PdfSourceItem[];
  const label = items.find(item => item.text === "Invoice date")!;
  items.push({ sourceId: "synthetic/p1/competing-date-value", page: 1, index: items.length,
    text: "2026-03-03", x: label.x + label.width + 62, y: label.y, width: 50, height: 10,
    transform: [10, 0, 0, 10, label.x + label.width + 62, label.y], direction: "ltr", hasEOL: false });
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.fields.issueDate.role, "PASS");
  assert.equal(result.fields.issueDate.consistency, "FAIL");
  assert.ok(result.fields.issueDate.issues.includes("COMPETING_ROLE_VALUES"));
  assert.equal(result.invoice.status, "REJECTED");
});

test("a supplied derived direction is checked against the independently computed result", () => {
  const { snapshot, candidate } = makeInvoice({
    issuerName: "External", issuerTax: "HU87654321", buyerName: "Our Org", buyerTax: "HU12345678",
  });
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.derived.direction.value, "incoming");
  assert.equal(result.fields.direction.consistency, "FAIL");
  assert.ok(result.fields.direction.issues.includes("DERIVED_DIRECTION_MISMATCH"));
  assert.equal(result.invoice.status, "REJECTED");
});

test("a company tax identifier paired with a conflicting configured name rejects the invoice", () => {
  const { snapshot, candidate } = makeInvoice({ issuerName: "Unrelated Name" });
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.fields.issuerName.consistency, "FAIL");
  assert.ok(result.fields.issuerName.issues.includes("COMPANY_NAME_TAX_ID_CONTRADICTION"));
  assert.equal(result.invoice.status, "REJECTED");
});

test("an adjacent gross-total currency conflict rejects both linked fields", () => {
  const { snapshot, candidate } = makeInvoice();
  const items = snapshot.items as PdfSourceItem[];
  const amount = items.find(item => item.text === "100.00")!;
  items.push({ sourceId: "synthetic/p1/adjacent-currency", page: 1, index: items.length, text: "EUR",
    x: amount.x + amount.width + 4, y: amount.y, width: 15, height: 10,
    transform: [10, 0, 0, 10, amount.x + amount.width + 4, amount.y], direction: "ltr", hasEOL: false });
  const currencyIndex = items.findIndex(item => item.text === "EUR");
  items[currencyIndex] = { ...items[currencyIndex], text: "USD" };
  const currencyField = (candidate.fields as Record<string, { value: string }>).currency;
  currencyField.value = "USD";
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.fields.currency.consistency, "FAIL");
  assert.ok(result.fields.currency.issues.includes("TOTAL_CURRENCY_CONTRADICTION"));
  assert.equal(result.fields.grossAmount.consistency, "FAIL");
  assert.equal(result.invoice.status, "REJECTED");
});

test("a supplied partner candidate is compared with the other accepted party", () => {
  const { snapshot, candidate } = makeInvoice();
  (candidate.fields as Record<string, { value: string }>).partner.value = "Wrong Partner";
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.derived.partner.value, "Other Org");
  assert.equal(result.fields.partner.consistency, "FAIL");
  assert.ok(result.fields.partner.issues.includes("DERIVED_PARTNER_MISMATCH"));
  assert.equal(result.invoice.status, "REJECTED");
});

test("a value range after an inline gross label is accepted, but the net amount is not", () => {
  const evaluate = (start: number, end: number, value: string) => {
    const { snapshot, candidate } = makeInvoice();
    const items = snapshot.items as PdfSourceItem[];
    const grossLabel = items.find(item => item.text === "Total due")!;
    const grossValue = items.find(item => item.text === "100.00")!;
    const remove = new Set([grossLabel.sourceId, grossValue.sourceId]);
    for (let index = items.length - 1; index >= 0; index--) if (remove.has(items[index].sourceId)) items.splice(index, 1);
    const sourceId = "synthetic/p1/inline-total";
    const text = "Total due: 100 Net: 80";
    items.push({ sourceId, page: 1, index: items.length, text, x: 50, y: 540, width: text.length * 5,
      height: 10, transform: [10, 0, 0, 10, 50, 540], direction: "ltr", hasEOL: false });
    (candidate.fields as Record<string, { value: string; valueRefs: { sourceId: string; start: number; end: number }[]; contextRefs: { sourceId: string }[] }>).grossAmount = {
      value, valueRefs: [{ sourceId, start, end }], contextRefs: [{ sourceId }],
    };
    return validateInvoiceRoles(snapshot, candidate, company);
  };
  const text = "Total due: 100 Net: 80";
  const right = evaluate(text.indexOf("100"), text.indexOf("100") + 3, "100");
  assert.equal(right.fields.grossAmount.role, "PASS");
  assert.equal(right.fields.grossAmount.consistency, "PASS");
  const wrong = evaluate(text.indexOf("80"), text.indexOf("80") + 2, "80");
  assert.equal(wrong.fields.grossAmount.role, "UNCERTAIN");
  assert.equal(wrong.fields.grossAmount.consistency, "NOT_CHECKED");
  assert.ok(wrong.invoice.reasons.some(reason => reason.includes("ROLE_EVIDENCE_MISSING")));
});

test("nearest date labels keep side-by-side due dates out of performance-date competition", () => {
  const { snapshot, candidate } = makeInvoice();
  const fields = candidate.fields as Record<string, { value: string; valueRefs: { sourceId: string }[] }>;
  const issueLabel = snapshot.items.find(item => item.text === "Invoice date")!;
  const issueValue = snapshot.items.find(item => item.text === "2026-03-01")!;
  const perfLabel = snapshot.items.find(item => item.text === "Date of supply")!;
  const perfValue = snapshot.items.find(item => item.text === "2026-03-02")!;
  const dueLabel = snapshot.items.find(item => item.text === "Due date")!;
  const dueValue = snapshot.items.find(item => item.text === "2026-04-01")!;
  replaceItem(snapshot, issueLabel.sourceId, { x: 50, y: 680 });
  replaceItem(snapshot, issueValue.sourceId, { x: 118, y: 680, transform: [10, 0, 0, 10, 118, 680] });
  replaceItem(snapshot, perfLabel.sourceId, { x: 50, y: 610 });
  replaceItem(snapshot, perfValue.sourceId, { x: 128, y: 610, transform: [10, 0, 0, 10, 128, 610] });
  replaceItem(snapshot, dueLabel.sourceId, { x: 150, y: 610 });
  replaceItem(snapshot, dueValue.sourceId, { x: 198, y: 610, transform: [10, 0, 0, 10, 198, 610] });
  fields.performanceDate.valueRefs = [{ sourceId: perfValue.sourceId }];
  fields.dueDate.valueRefs = [{ sourceId: dueValue.sourceId }];
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.fields.performanceDate.role, "PASS");
  assert.equal(result.fields.performanceDate.consistency, "PASS");
  assert.equal(result.fields.dueDate.role, "PASS");
  assert.equal(result.fields.dueDate.consistency, "PASS");
});

test("same-role bilingual labels count once, while mixed roles and arbitrary substrings stay uncertain", () => {
  const { snapshot, candidate } = makeInvoice();
  replaceLabel(snapshot, candidate, "invoiceNumber", "Invoice Number", "Számlaszám / Invoice No.:");
  replaceLabel(snapshot, candidate, "performanceDate", "Date of supply", "Teljesítés dátuma / Date of supply:");
  replaceLabel(snapshot, candidate, "buyerName", "Bill to", "Vevő / Bill to");
  const accepted = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(accepted.fields.invoiceNumber.role, "PASS");
  assert.equal(accepted.fields.performanceDate.role, "PASS");
  assert.equal(accepted.fields.buyerName.role, "PASS");
  assert.equal(accepted.invoice.status, "ACCEPTED");
  assert.equal(accepted.fields.buyerName.sourceIds.filter(id => id === snapshot.items.find(item => item.text === "Vevő / Bill to")?.sourceId).length, 1);

  const mixed = makeInvoice();
  replaceLabel(mixed.snapshot, mixed.candidate, "issueDate", "Invoice date", "Invoice date / Due date");
  const mixedResult = validateInvoiceRoles(mixed.snapshot, mixed.candidate, company);
  assert.equal(mixedResult.fields.issueDate.role, "UNCERTAIN");
  assert.ok(mixedResult.fields.issueDate.issues.includes("AMBIGUOUS_BILINGUAL_ROLE"));

  const substring = makeInvoice();
  replaceLabel(substring.snapshot, substring.candidate, "invoiceNumber", "Invoice Number", "Header Invoice Number");
  const substringResult = validateInvoiceRoles(substring.snapshot, substring.candidate, company);
  assert.equal(substringResult.fields.invoiceNumber.role, "UNCERTAIN");
  assert.equal(substringResult.invoice.status, "REJECTED");
});

test("invalid source references do not receive a role decision", () => {
  const { snapshot, candidate } = makeInvoice();
  const fields = candidate.fields as Record<string, { value: string; valueRefs: { sourceId: string }[]; contextRefs: { sourceId: string }[] }>;
  fields.invoiceNumber.valueRefs = [{ sourceId: "missing" }];
  const result = validateInvoiceRoles(snapshot, candidate, company);
  assert.equal(result.fields.invoiceNumber.role, "NOT_CHECKED");
  assert.equal(result.fields.invoiceNumber.consistency, "NOT_CHECKED");
  assert.equal(result.invoice.status, "REJECTED");
});

test("tax competitors require tax context: address-like tokens cannot contradict the labeled identifier", () => {
 const {snapshot,candidate}=makeInvoice({buyerTax:"DE123456789"});
 const index=snapshot.items.length;
 (snapshot.items as PdfSourceItem[]).push({sourceId:`synthetic/p1/i${index}`,page:1,index,text:"Industrial Road 17",x:300,y:675,width:100,height:10,transform:[10,0,0,10,300,675],direction:"ltr",hasEOL:false});
 const result=validateInvoiceRoles(snapshot,candidate,company);
 assert.equal(result.fields.buyerTaxId.consistency,"PASS");
 assert.equal(result.invoice.status,"ACCEPTED");
});
test("same-entity printed tax forms are not competing identities, genuine different tax identities still conflict",()=>{
 for(const [tax,expected] of [["87654321-2-42","PASS"],["HU11111111","FAIL"]] as const){
  const {snapshot,candidate}=makeInvoice();const i=snapshot.items.length;
  const add=(index:number,text:string,x:number,width:number)=>(snapshot.items as PdfSourceItem[]).push({sourceId:`synthetic/p1/i${index}`,page:1,index,text,x,y:645,width,height:10,transform:[10,0,0,10,x,645],direction:'ltr',hasEOL:false});
  add(i,'VAT No.',300,35);add(i+1,tax,355,70);
  const result=validateInvoiceRoles(snapshot,candidate,company);
  assert.equal(result.fields.buyerTaxId.consistency,expected);
  if(expected==='FAIL')assert.ok(result.fields.buyerTaxId.issues.includes('COMPETING_ROLE_VALUES'));
 }
});

test("same-field labels on equal complete occurrences corroborate, but distinct values still reject", () => {
  const { snapshot, candidate } = makeInvoice();
  const originalLabel = snapshot.items[0], originalValue = snapshot.items[1];
  const index = snapshot.items.length;
  const label = { ...originalLabel, sourceId: `synthetic/p1/i${index}`, index, y: 300,
    transform: [10,0,0,10,originalLabel.x,300] };
  const value = { ...originalValue, sourceId: `synthetic/p1/i${index+1}`, index:index+1,y:300,
    transform: [10,0,0,10,originalValue.x,300] };
  (snapshot.items as PdfSourceItem[]).push(label,value);
  const proposal = candidate.fields.invoiceNumber as {value: string;valueRefs: {sourceId:string}[];contextRefs: {sourceId:string}[]};
  proposal.valueRefs.push({sourceId:value.sourceId});proposal.contextRefs.push({sourceId:label.sourceId});
  const repeated = validateInvoiceRoles(snapshot,candidate,company);
  assert.equal(repeated.fields.invoiceNumber.role,"PASS");assert.equal(repeated.fields.invoiceNumber.consistency,"PASS");assert.equal(repeated.invoice.status,"ACCEPTED");
  value.text="DIFFERENT-42";
  const conflict = validateInvoiceValues(snapshot,candidate);
  assert.notEqual(conflict.fields.invoiceNumber.value,"PASS");assert.ok(conflict.fields.invoiceNumber.issues.includes("CONFLICTING_COMPLETE_SOURCE_VALUES"));
  assert.equal(validateInvoiceRoles(snapshot,candidate,company).invoice.status,"REJECTED");
});

test("splitting an inline date into ranges cannot hide its conflicting field label", () => {
  const {snapshot,candidate}=makeInvoice();
  const index=snapshot.items.length,text="Due date: 2026-03-01",start=text.indexOf("2026");
  const source:PdfSourceItem={sourceId:`synthetic/p1/i${index}`,page:1,index,text,x:40,y:800,width:100,height:10,
    transform:[10,0,0,10,40,800],direction:"ltr",hasEOL:false};(snapshot.items as PdfSourceItem[]).push(source);
  const fields=candidate.fields as Record<string,unknown>;
  fields.issueDate={value:"2026-03-01",valueRefs:[{sourceId:source.sourceId,start,end:start+5},
    {sourceId:source.sourceId,start:start+5,end:text.length}],contextRefs:[]};
  const values=validateInvoiceValues(snapshot,candidate);assert.equal(values.fields.issueDate.value,"PASS");
  assert.deepEqual(values.fields.issueDate.sourceRanges,[{sourceId:source.sourceId,start,end:text.length}]);
  const roles=validateInvoiceRoles(snapshot,candidate,company);assert.equal(roles.fields.issueDate.role,"FAIL");
  assert.ok(roles.fields.issueDate.issues.includes("CONFLICTING_ROLE_LABEL"));assert.equal(roles.invoice.status,"REJECTED");
});
