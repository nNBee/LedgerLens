import assert from "node:assert/strict";
import test from "node:test";
import { validateInvoiceValues } from "../src/validation/invoice-values.js";
import { resolveScalarReferences, type ScalarField } from "../src/validation/scalar-source-references.js";
import { withReferenceOrigin } from "../src/validation/source-reference-origin.js";
import type { SourceRef } from "../src/validation/invoice-candidate.js";
import type { PdfSourceItem, PdfSourceSnapshot } from "../src/pdf/source.js";
function item(index: number, text: string, x=40, y=700, width=text.length*5): PdfSourceItem {
  return { sourceId: `test/p1/i${index}`, page: 1, index, text, x, y, width, height: 10,
    transform: [10,0,0,10,x,y], direction: "ltr", hasEOL: false };
}
function snapshot(items: PdfSourceItem[]): PdfSourceSnapshot {
  return { snapshotId: "test", pdfSha256: "synthetic", pdfjsVersion: "synthetic", formatVersion: 1,
    options: {stopAtErrors:true,includeMarkedContent:false},pageCount:1,items };
}
function check(field: ScalarField, value: string, items: PdfSourceItem[], refs: SourceRef[]=items.map(i=>({sourceId:i.sourceId}))) {
  return validateInvoiceValues(snapshot(items),{snapshotId:"test",fields:{[field]:{value,valueRefs:refs,contextRefs:[]}}}).fields[field];
}
test("French bounded invoice label is source context; candidate must still be identifier-only",()=>{
  for(const caption of ["N° de facture", "Nº de facture"]){
    const text=caption+": Ab-000/26:Q",src=item(0,text);
    const v=check("invoiceNumber","Ab-000/26:Q",[src]);
    assert.equal(v.value,"PASS");assert.equal(v.referenceResolution?.references[0].contextRanges[0].end,text.indexOf("Ab-"));
    assert.equal(v.sourceRanges?.[0].start,text.indexOf("Ab-"));assert.equal(v.referenceResolution?.references[0].quote,text);
    const wrong=check("invoiceNumber",text,[src]);assert.equal(wrong.candidateFormat,"FAIL");assert.ok(wrong.issues.includes("INVOICE_NUMBER_CONTAINS_LABEL"));
  }
});
test("date labels in valueRefs become context only through verified linkage",()=>{
  const label=item(0,"Kiállítás dátuma:",40,700,85),value=item(1,"2026.05.14.",150,700);
  const v=check("issueDate","2026-05-14",[label,value]);assert.equal(v.value,"PASS");
  assert.deepEqual(v.sourceRanges,[{sourceId:value.sourceId,start:0,end:value.text.length}]);
  const traces=v.referenceResolution!.references;assert.equal(traces[0].interpretation,"LABEL_CONTEXT");assert.deepEqual(traces[0].supportSourceIds,[value.sourceId]);assert.equal(traces[1].interpretation,"VALUE");
});
test("inline and bilingual date label boundaries preserve exact value ranges",()=>{
  const src=item(0,"Teljesítés dátuma / Date of supply: 2026.05.14.");
  const v=check("performanceDate","2026-05-14",[src]);assert.equal(v.value,"PASS");assert.equal(v.sourceRanges![0].start,src.text.indexOf("2026"));
});
test("equal complete currency occurrences reinforce rather than concatenate",()=>{
  const a=item(0,"GBP"),b=item(1,"1 234,50 GBP",300,600);
  const v=check("currency","GBP",[a,b]);assert.equal(v.value,"PASS");
  assert.deepEqual(v.referenceResolution!.references.map(r=>r.interpretation),["REINFORCEMENT","REINFORCEMENT"]);
  assert.equal(v.sourceRanges![1].start,b.text.indexOf("GBP"));assert.equal(v.sourceRanges!.length,2);
  assert.equal(check("currency","EUR",[a,b]).value,"FAIL");
});
test("different complete currencies are conflicting regardless of candidate",()=>{
  const items=[item(0,"GBP"),item(1,"EUR",300,600)];
  for(const value of ["GBP","EUR"]){const v=check("currency",value,items);assert.notEqual(v.value,"PASS");assert.ok(v.issues.includes("CONFLICTING_COMPLETE_SOURCE_VALUES"));assert.equal(v.referenceResolution!.references.length,2);assert.deepEqual(v.referenceResolution!.references.map(r=>r.sourceValue?.status),["PASS","PASS"]);}
});
test("foreign or mixed date labels cannot be reclassified as correct context",()=>{
  for(const caption of ["Due date:","Invoice date / Due date:"]){
    const v=check("issueDate","2026-05-14",[item(0,caption,40,700,80),item(1,"2026-05-14",140)]);
    assert.notEqual(v.value,"PASS");assert.ok(v.issues.includes("FOREIGN_VALUE_REFERENCE_LABEL"));
  }
});
test("unlinked labels, column changes, overlap, intervening text and rotated geometry stay uncertain",()=>{
  const label=item(0,"Invoice date:",40,700,60);
  for(const value of [item(1,"2026-05-14",400),item(1,"2026-05-14",80),{...item(1,"2026-05-14",120),transform:[0,10,-10,0,120,700]}]){
    assert.notEqual(check("issueDate","2026-05-14",[label,value]).value,"PASS");
  }
  const value=item(1,"2026-05-14",150);assert.notEqual(check("issueDate","2026-05-14",[label,value,item(2,"unrelated",110,700,30)], [{sourceId:label.sourceId},{sourceId:value.sourceId}]).value,"PASS");
});
test("a closer competing date label owns the value",()=>{
  const items=[item(0,"Invoice date:",40,700,60),item(1,"Due date:",120,700,50),item(2,"2026-05-14",180)];
  const v=check("issueDate","2026-05-14",items,[{sourceId:items[0].sourceId},{sourceId:items[2].sourceId}]);assert.notEqual(v.value,"PASS");
});
test("unknown text cannot be silently dropped from currency references",()=>{
  const v=check("currency","GBP",[item(0,"not a value"),item(1,"GBP",300,600)]);assert.notEqual(v.value,"PASS");assert.equal(v.referenceResolution!.references.length,2);
});
test("ambiguous labeled identifiers and contradictory inline occurrences do not select by candidate",()=>{
  assert.notEqual(check("invoiceNumber","A-1",[item(0,"Invoice No.: A-1 / B-2")]).value,"PASS");
  for(const value of ["A-1","B-2"]){const v=check("invoiceNumber",value,[item(0,"Invoice No.: A-1"),item(1,"Invoice No.: B-2",40,600)]);assert.notEqual(v.value,"PASS");assert.ok(v.issues.includes("CONFLICTING_COMPLETE_SOURCE_VALUES"));}
});
test("real token fragments use geometry and visual order, not PDF indices",()=>{
  const right=item(0,"001",60,700,15),left=item(1,"AB-",40,700,20);
  const v=check("invoiceNumber","AB-001",[right,left]);assert.equal(v.value,"PASS");assert.deepEqual(v.referenceResolution!.references.map(r=>r.interpretation),["FRAGMENT","FRAGMENT"]);
  assert.notEqual(check("invoiceNumber","AB-001",[right,{...left,x:400}]).value,"PASS");
});
test("fragment joins cannot skip non-whitespace text within an original element",()=>{
  const src=item(0,"AB-x001");const v=check("invoiceNumber","AB-001",[src],[{sourceId:src.sourceId,start:0,end:3},{sourceId:src.sourceId,start:4,end:7}]);assert.notEqual(v.value,"PASS");assert.ok(v.issues.includes("SKIPPED_SOURCE_TEXT"));
});
test("standalone identifiers preserve punctuation, prefixes, case and leading zeroes",()=>{
  for(const value of ["aB-000/26:Q","Prefix: 0001","0001"]){assert.equal(check("invoiceNumber",value,[item(0,value)]).value,"PASS");}
});
test("source interpretation and trace do not depend on candidate value",()=>{
  const items=[item(0,"Invoice date:",40,700,60),item(1,"2026-05-14",120)];
  const a=check("issueDate","2026-05-14",items),b=check("issueDate","2026-05-15",items);assert.deepEqual(a.referenceResolution,b.referenceResolution);assert.equal(a.value,"PASS");assert.equal(b.value,"FAIL");
});
test("wire provenance and every value/context reference survives in the trace",()=>{
  const src=item(0,"GBP");const a=withReferenceOrigin({sourceId:src.sourceId,start:0,end:3},{externalSourceId:"p1_i0",quote:"GBP",contract:"source_alias_v1"});
  const ctx=withReferenceOrigin({sourceId:src.sourceId,start:0,end:3},{externalSourceId:src.sourceId,quote:"GBP",contract:"legacy_internal_v1"});
  const v=resolveScalarReferences(snapshot([src]),[a],"currency",[ctx]);assert.equal(v.references.length,2);assert.equal(v.references[0].origin!.externalSourceId,"p1_i0");assert.equal(v.references[1].origin!.contract,"legacy_internal_v1");assert.equal(v.references[1].referenceKind,"contextRefs");assert.equal(v.references[1].interpretation,"CONTEXT_HINT");
});
test("complete distinct identifiers are not silently joined because they are nearby",()=>{
  const v=check("invoiceNumber","A-1B-2",[item(0,"A-1",40,700,15),item(1,"B-2",55,700,15)]);
  assert.notEqual(v.value,"PASS");assert.ok(v.issues.includes("CONFLICTING_COMPLETE_SOURCE_VALUES"));
});
test("overlapping scalar ranges remain rejected even if each contains an equal complete value",()=>{
  const src=item(0,"GBP");const v=check("currency","GBP",[src],[{sourceId:src.sourceId,start:0,end:3},{sourceId:src.sourceId,start:0,end:3}]);assert.notEqual(v.value,"PASS");assert.ok(v.issues.includes("OVERLAPPING_RANGES"));
});
test("adjacent supported currency and calendar fragments resolve without concatenating complete occurrences",()=>{
  const a=item(0,"EU",40,700,10),b=item(1,"R",50,700,5);const cur=check("currency","EUR",[a,b]);
  assert.equal(cur.value,"PASS");assert.ok(cur.referenceResolution!.references.every(r=>r.interpretation==="FRAGMENT"));
  const date=check("performanceDate","2026-05-14",[item(2,"2026.",40,700,25),item(3,"05.14.",65,700,30)]);assert.equal(date.value,"PASS");
});
test("a separate French invoice label uses bounded scalar grammar without broadening role competition",()=>{
  const label=item(0,"N° de facture:",40,700,70),value=item(1,"AB-0001",140);
  const v=check("invoiceNumber","AB-0001",[label,value]);assert.equal(v.value,"PASS");assert.equal(v.referenceResolution!.references[0].interpretation,"LABEL_CONTEXT");
});

test("equal adjoining identifier fragments reconstruct the full value before candidate comparison",()=>{
  const left=item(30,"00",40,700,10),right=item(31,"00",50,700,10);
  for(const items of [[left,right],[right,left]]) {
    const full=check("invoiceNumber","0000",items),short=check("invoiceNumber","00",items);
    assert.equal(full.value,"PASS");assert.equal(short.value,"FAIL");
    assert.equal(full.normalizedSource,"0000");assert.equal(short.normalizedSource,"0000");
    assert.deepEqual(full.referenceResolution,short.referenceResolution);
    assert.equal(full.referenceResolution!.occurrenceBoundary!.outcome,"FRAGMENTS");
    assert.ok(full.referenceResolution!.references.every(ref=>ref.interpretation==="FRAGMENT"));
    assert.equal(full.referenceResolution!.references.length,2);
    assert.deepEqual(full.referenceResolution!.references.map(ref=>ref.quote),["00","00"]);
    assert.deepEqual(full.referenceResolution!.sourceRanges.map(ref=>[ref.start,ref.end]),[[0,2],[0,2]]);
  }
});

test("equal contiguous ranges inside one PDF item remain fragments",()=>{
  const source=item(32,"0000");const refs=[{sourceId:source.sourceId,start:0,end:2},{sourceId:source.sourceId,start:2,end:4}];
  const full=check("invoiceNumber","0000",[source],refs),short=check("invoiceNumber","00",[source],refs);
  assert.equal(full.value,"PASS");assert.equal(short.value,"FAIL");
  assert.equal(full.referenceResolution!.occurrenceBoundary!.links[0].ruleId,"CONTIGUOUS_ORIGINAL_RANGES_V2");
  assert.deepEqual(full.sourceRanges,[{sourceId:source.sourceId,start:0,end:4}]);
});

test("spatially separate complete equal identifiers reinforce, never concatenate",()=>{
  for(const second of [item(34,"INV-42",180,700),item(34,"INV-42",40,600)]) {
    const sources=[item(33,"INV-42"),second];
    const repeated=check("invoiceNumber","INV-42",sources);assert.equal(repeated.value,"PASS");
    assert.equal(repeated.referenceResolution!.occurrenceBoundary!.outcome,"INDEPENDENT");
    assert.ok(repeated.referenceResolution!.references.every(ref=>ref.interpretation==="REINFORCEMENT"));
    assert.equal(check("invoiceNumber","INV-42INV-42",sources).value,"FAIL");
  }
});

test("equal values with unclear spacing cannot select either the short or full candidate",()=>{
  const sources=[item(35,"00",40,700,10),item(36,"00",54,700,10)];
  const short=check("invoiceNumber","00",sources),full=check("invoiceNumber","0000",sources);
  assert.equal(short.value,"UNCERTAIN");assert.equal(full.value,"UNCERTAIN");
  assert.deepEqual(short.referenceResolution,full.referenceResolution);
  assert.ok(short.issues.includes("SCALAR_OCCURRENCE_BOUNDARY_AMBIGUOUS"));
  assert.equal(short.referenceResolution!.occurrenceBoundary!.links[0].gap,4);
});

test("whitespace within one original item does not prove two independent invoice identifiers",()=>{
  const source=item(37,"00 00");const refs=[{sourceId:source.sourceId,start:0,end:2},{sourceId:source.sourceId,start:3,end:5}];
  const result=check("invoiceNumber","00",[source],refs);assert.equal(result.value,"UNCERTAIN");
  assert.equal(result.referenceResolution!.references.length,2);
});

test("equal values do not bypass overlapping or unsupported geometry",()=>{
  const first=item(38,"00",40,700,10);
  for(const second of [item(39,"00",48,700,10),{...item(39,"00",200,700,10),direction:"rtl"},
    {...item(39,"00",200,700,10),transform:[0,10,-10,0,200,700]}]) {
    assert.equal(check("invoiceNumber","00",[first,second]).value,"UNCERTAIN");
  }
});

test("intervening unreferenced text cannot become proof of independent repeated values",()=>{
  const first=item(40,"00",40,700,10),second=item(41,"00",180,700,10),omitted=item(42,"middle",90,700,30);
  const result=check("invoiceNumber","00",[first,second,omitted],[{sourceId:first.sourceId},{sourceId:second.sourceId}]);
  assert.equal(result.value,"UNCERTAIN");
  assert.equal(result.referenceResolution!.occurrenceBoundary!.links[0].ruleId,"INTERVENING_BOUNDARY_SOURCE_V2");
});

test("equal fragments cannot omit adjoining characters of their original text item",()=>{
  const source=item(43,"000000");
  for(const refs of [
    [{sourceId:source.sourceId,start:0,end:2},{sourceId:source.sourceId,start:2,end:4}],
    [{sourceId:source.sourceId,start:2,end:4},{sourceId:source.sourceId,start:4,end:6}],
  ]) {
    const v=check("invoiceNumber","0000",[source],refs);
    assert.equal(v.value,"UNCERTAIN");assert.ok(v.issues.includes("SCALAR_REFERENCE_INCOMPLETE"));
    assert.equal(v.referenceResolution!.references.length,2);
  }
});

test("equal substrings with adjacent omitted digits are not complete repeated identifiers",()=>{
  const a=item(44,"Invoice No.: 0012"),b=item(45,"Invoice No.: 0034",40,600);
  for(const includeLabel of [false,true]) {
    const refs=[a,b].map(source=>({sourceId:source.sourceId,start:includeLabel?0:source.text.indexOf("00"),end:source.text.indexOf("00")+2}));
    const v=check("invoiceNumber","00",[a,b],refs);assert.equal(v.value,"UNCERTAIN");
    assert.equal(v.referenceResolution!.occurrenceBoundary!.outcome,"UNCERTAIN");
  }
});
