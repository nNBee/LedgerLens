import assert from 'node:assert/strict';import test from 'node:test';
import {readablePdfRows,grossRoleContext} from '../src/pdf/rows.js';import {validateInvoiceValues} from '../src/validation/invoice-values.js';
import type {PdfSourceItem,PdfSourceSnapshot} from '../src/pdf/source.js';
const item=(index:number,text:string,x:number,y:number,width=text.length*5):PdfSourceItem=>({sourceId:'rows/'+index,index,page:1,text,x,y,width,height:10,direction:'ltr',hasEOL:false,transform:[10,0,0,10,x,y]});
const snapshot=(items:PdfSourceItem[]):PdfSourceSnapshot=>({snapshotId:'rows',pdfSha256:'synthetic',pdfjsVersion:'synthetic',formatVersion:1,pageCount:1,options:{stopAtErrors:true,includeMarkedContent:false},items});

test('readable rows reconstruct fragmented supply label/date in visual order and preserve columns',()=>{
 const s=snapshot([item(2,'2026-05-04',130,700),item(1,'supply:',75,700),item(0,'Date of',30,700),item(3,'Other column',350,700)]);
 const rows=readablePdfRows(s);assert.equal(rows.length,2);assert.equal(rows[0].text,'Date of supply: 2026-05-04');assert.deepEqual(rows[0].sourceIds,['rows/0','rows/1','rows/2']);assert.deepEqual(rows[1].sourceIds,['rows/3']);
});

test('line-item headers contradict a gross amount even when source value is exact',()=>{
 const s=snapshot([item(0,'Quantity',20,730),item(1,'Unit price',100,730),item(2,'Net amount',200,730),item(3,'2',20,700),item(4,'100',100,700),item(5,'200',200,700)]);
 const r=grossRoleContext(s,[{sourceId:'rows/5'}],[{sourceId:'rows/2'}]);assert.equal(r.status,'FAIL');assert.equal(r.code,'LINE_ITEM_AMOUNT_AS_GROSS');
});

test('unknown but cited nearby summary context is permitted and missing context remains uncertain',()=>{
 const s=snapshot([item(0,'Custom payable balance',20,700),item(1,'100',150,700)]);
 assert.equal(grossRoleContext(s,[{sourceId:'rows/1'}],[{sourceId:'rows/0'}]).status,'PASS');assert.equal(grossRoleContext(s,[{sourceId:'rows/1'}],[]).status,'UNCERTAIN');
});

test('two three-digit groups require summary context and currency, preserving completeness',()=>{
 const items=[item(0,'Total due',10,700),item(1,'123',100,700),item(2,'456',120,700),item(3,'EUR',140,700)];
 const check=(parts:number[],all=items)=>validateInvoiceValues(snapshot(all),{snapshotId:'rows',fields:{grossAmount:{value:'123456',valueRefs:parts.map(i=>({sourceId:'rows/'+i})),contextRefs:[{sourceId:'rows/0'}]}}}).fields.grossAmount;
 assert.equal(check([1,2]).value,'PASS');assert.equal(check([2]).value,'FAIL');assert.equal(check([1,2],items.filter(i=>i.index!==3)).value,'UNCERTAIN');
 const foreign=[...items,item(4,'999',400,700)];assert.equal(check([1,2,4],foreign).value,'FAIL');
});


test('negative grouped total preserves its sign and cannot omit it in a partial reference',()=>{
 const s=snapshot([item(0,'Total due',10,700),item(1,'−123',100,700),item(2,'456',125,700),item(3,'EUR',145,700)]);
 const check=(value:string,start=0)=>validateInvoiceValues(s,{snapshotId:'rows',fields:{grossAmount:{value,valueRefs:[{sourceId:'rows/1',start,end:4},{sourceId:'rows/2'}],contextRefs:[{sourceId:'rows/0'}]}}}).fields.grossAmount;
 assert.equal(check('-123456').value,'PASS');assert.equal(check('123456',1).value,'FAIL');assert.equal(check('123456').value,'FAIL');
});
