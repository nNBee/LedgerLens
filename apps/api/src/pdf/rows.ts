import type {PdfSourceSnapshot,PdfSourceItem} from './source.js';
export function readablePdfRows(snapshot:PdfSourceSnapshot){
 const lines:PdfSourceItem[][]=[];
 for(const item of [...snapshot.items].filter(i=>i.text.trim()).sort((a,b)=>a.page-b.page||b.y-a.y||a.x-b.x)){
  const line=lines.find(l=>l[0].page===item.page&&Math.abs(l[0].y-item.y)<=2);
  if(line)line.push(item);else lines.push([item]);
 }
 return lines.flatMap(line=>{
  const segments:PdfSourceItem[][]=[];
  for(const i of line.sort((a,b)=>a.x-b.x)){
   const last=segments.at(-1),prev=last?.at(-1);
   if(prev&&i.x-prev.x-prev.width<=Math.max(20,Math.max(prev.height,i.height)*3)&&i.x>=prev.x+prev.width-1)last!.push(i);
   else segments.push([i]);
  }
  return segments.map(s=>({page:s[0].page,y:s[0].y,x:s[0].x,text:s.map(i=>i.text).join(' '),sourceIds:s.map(i=>i.sourceId)}));
 });
}
export const summaryLabel=/total\s+due|gross\s+total|amount\s+due|grand\s+total|fizetendő|bruttó\s+végösszeg|razem\s+do\s+zapłaty/i;
export function payableGroupContext(snapshot:PdfSourceSnapshot,group:PdfSourceItem[]){
 const first=group[0],left=Math.min(...group.map(i=>i.x)),right=Math.max(...group.map(i=>i.x+i.width));
 const row=snapshot.items.filter(i=>i.page===first.page&&Math.abs(i.y-first.y)<=2);
 const label=row.filter(i=>i.x+i.width<=left+1&&summaryLabel.test(i.text));
 const currency=row.filter(i=>/^(?:HUF|EUR|USD|GBP|JPY|CHF|PLN|CZK)$/i.test(i.text.trim())&&i.x>=right-1&&i.x-right<=30);
 return {supported:label.length>0&&currency.length>0,sourceIds:[...label,...currency].map(i=>i.sourceId)};
}
export function grossRoleContext(snapshot:PdfSourceSnapshot, refs:{sourceId:string}[],contextRefs:{sourceId:string}[]){
 const sources=refs.map(r=>snapshot.items.find(i=>i.sourceId===r.sourceId)!).filter(Boolean);
 if(!sources.length)return {status:'UNCERTAIN' as const,code:'SUMMARY_CONTEXT_MISSING',sourceIds:[]};
 const a=sources[0];const headers=snapshot.items.filter(i=>i.page===a.page&&i.y>a.y+3&&i.y-a.y<=100);
 const quantity=headers.filter(i=>/\bqty\b|quantity|mennyiség|ilość/i.test(i.text));
 const price=headers.filter(i=>/unit\s*price|egységár|cena/i.test(i.text));
 const amount=headers.filter(i=>/net\s*amount|line\s*total|wartość|nettó\s*érték/i.test(i.text));
 const row=snapshot.items.filter(i=>i.page===a.page&&Math.abs(i.y-a.y)<=2&&/\d/.test(i.text));
 const aligned=(hs:PdfSourceItem[])=>hs.some(h=>row.some(i=>Math.abs(i.x-h.x)<=Math.max(h.width,40)));
 if(quantity.length&&price.length&&amount.length&&row.length>=3&&aligned(quantity)&&aligned(price)&&amount.some(h=>sources.some(i=>Math.abs(i.x-h.x)<=Math.max(h.width,40))))
  return {status:'FAIL' as const,code:'LINE_ITEM_AMOUNT_AS_GROSS',sourceIds:[...quantity,...price,...amount,...sources].map(i=>i.sourceId)};
 const context=contextRefs.map(r=>snapshot.items.find(i=>i.sourceId===r.sourceId)).filter((i):i is PdfSourceItem=>Boolean(i));
 const near=context.filter(i=>i.page===a.page&&Math.abs(i.y-a.y)<=Math.max(40,a.height*3)&&/\p{L}/u.test(i.text));
 return near.length?{status:'PASS' as const,code:'CITED_SUMMARY_CONTEXT',sourceIds:near.map(i=>i.sourceId)}:
 {status:'UNCERTAIN' as const,code:'SUMMARY_CONTEXT_MISSING',sourceIds:[]};
}
