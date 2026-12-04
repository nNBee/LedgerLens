import {payableGroupContext} from "../pdf/rows.js";
import type { PdfSourceSnapshot, PdfSourceItem } from '../pdf/source.js';
import type { SourceRef } from './invoice-candidate.js';
import { reconstructSourceValue } from './source-value.js';
import { parseSourceAmount } from './field-values.js';

export type CompleteAmount = { refs: {sourceId: string; start: number; end: number}[];
  originalTexts: string[]; texts: string[]; status: 'PASS' | 'UNCERTAIN' };
const numeric = (s: string) => /^[-−]?[0-9]+(?:[.,][0-9]+)?$/u.test(s.trim()) || /^[-−.,]$/u.test(s.trim());
const plain = (s: string) => s.trim();
function supported(i: PdfSourceItem) {return i.direction==='ltr' && i.width>0 && i.height>0 && i.transform[1]===0 && i.transform[2]===0;}

// This discovery uses only trusted PDF items. Reference/candidate values are deliberately absent.
export function completeAmountCandidates(snapshot: PdfSourceSnapshot): CompleteAmount[] {
  const items=snapshot.items.filter(i=>numeric(i.text)).sort((a,b)=>a.page-b.page || b.y-a.y || a.x-b.x);
  const edges=new Map<string, Set<string>>(); const uncertain=new Set<string>();
  for(const a of items) for(const b of items){
    if(a===b || a.page!==b.page || b.x<=a.x || Math.abs(a.y-b.y)>3)continue;
    const gap=b.x-a.x-a.width, h=Math.min(a.height,b.height);
    if(gap < -1 || gap>Math.max(a.height,b.height))continue;
    if(snapshot.items.some(i=>i.sourceId!==a.sourceId&&i.sourceId!==b.sourceId&&i.text.trim()&&i.page===a.page&&Math.abs(i.y-a.y)<=3&&i.x>=a.x+a.width-1&&i.x+i.width<=b.x+1))continue;
    const l=plain(a.text),r=plain(b.text);
    // Only a continuation group, decimal fragment, or sign can extend an amount.
    if(!(/^[−-]$/.test(l)|| /^[.,]$/.test(l)|| /^[.,]$/.test(r)|| /^[-−]?\d+$/.test(l)&&/^\d{3}(?:[.,]\d+)?$/.test(r)))continue;
    const add=(x:string,y:string)=>{const set=edges.get(x)??new Set<string>();set.add(y);edges.set(x,set);};
    add(a.sourceId,b.sourceId);add(b.sourceId,a.sourceId);
    if(!supported(a)||!supported(b)||a.hasEOL||gap<0||gap>h*.8||Math.abs(a.y-b.y)>h*.2){uncertain.add(a.sourceId);uncertain.add(b.sourceId);}
  }
  const seen=new Set<string>(),out:CompleteAmount[]=[];
  for(const a of items){if(seen.has(a.sourceId)||!edges.has(a.sourceId))continue;
    const ids=new Set<string>(),todo=[a.sourceId];while(todo.length){const id=todo.pop()!;if(ids.has(id))continue;ids.add(id);seen.add(id);todo.push(...(edges.get(id)??[]));}
    const group=items.filter(i=>ids.has(i.sourceId)).sort((a,b)=>a.x-b.x);
    const refs=group.map(i=>({sourceId:i.sourceId,start:0,end:i.text.length}));
    const reconstructed=reconstructSourceValue(snapshot,refs,'grossAmount');
    const raw=group.map(i=>plain(i.text));
    // Explicit decimal/sign fragments join without inserting spaces at their boundary.
    const text=raw.reduce((s,t,i)=>s+(i && !/^[-−.,]$/.test(raw[i-1])&&!/^[.,]$/.test(t)?' ':'')+t,'');
    const grammar=/^[-−]?\d{1,3}(?: \d{3})+(?:[.,]\d+)?$/.test(text)||/^[-−]?\d+[.,]\d+$/.test(text);
    const ambiguousPair=raw.length===2&&/^[-−]?\d{3}$/.test(raw[0])&&/^\d{3}$/.test(raw[1])&&!payableGroupContext(snapshot,group).supported;
    const pass=grammar&&!ambiguousPair&&!group.some(i=>uncertain.has(i.sourceId))&&reconstructed.status==='PASS'&&parseSourceAmount(text).status==='PASS';
    out.push({refs,originalTexts:group.map(i=>i.text),texts:[text],status:pass?'PASS':'UNCERTAIN'});
  }
  return out;
}

export function checkAmountCompleteness(snapshot: PdfSourceSnapshot, refs: SourceRef[]) {
  const groups=completeAmountCandidates(snapshot).filter(g=>g.refs.some(r=>refs.some(ref=>ref.sourceId===r.sourceId)));
  if(groups.length>1)return {status:'UNCERTAIN' as const,code:'MULTIPLE_AMOUNT_GROUPS',group:groups[0]};
  for(const group of groups){
    const members = snapshot.items.filter(item => group.refs.some(ref => ref.sourceId === item.sourceId));
    const left = Math.min(...members.map(item => item.x));
    const right = Math.max(...members.map(item => item.x + item.width));
    const foreignRef = refs.some(ref => {
      if (group.refs.some(member => member.sourceId === ref.sourceId)) return false;
      const item = snapshot.items.find(source => source.sourceId === ref.sourceId)!;
      const text = item.text.slice(ref.start ?? 0, ref.end ?? item.text.length);
      return Boolean(text.trim()) || item.page !== members[0].page ||
        Math.abs(item.y - members[0].y) > 3 || item.x < left || item.x + item.width > right;
    });
    if (foreignRef) return {status:'FAIL' as const,code:'FOREIGN_AMOUNT_REFERENCE',group};
    if(group.status==='UNCERTAIN')return {status:'UNCERTAIN' as const,code:'AMOUNT_GROUPING_UNCERTAIN',group};
    if(group.refs.some(r=>!refs.some(ref=>ref.sourceId===r.sourceId&&(ref.start??0)<=r.start&&(ref.end??snapshot.items.find(i=>i.sourceId===r.sourceId)!.text.length)>=r.end)))
      return {status:'FAIL' as const,code:'INCOMPLETE_AMOUNT_REFERENCE',group};
    return {status:'PASS' as const,group};
  }
  return undefined;
}
