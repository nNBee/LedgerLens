import {selectRate} from './parser.js';
export const MNB_ENDPOINT='http://www.mnb.hu/arfolyamok.asmx';
export const MNB_TIMEOUT_MS = 10_000;
const fail=(code:string,message:string):never=>{throw new Error(`${code}: ${message}`);};
const esc=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
export type MnbFetchResult={date:string;rate:string;unit:string;startDate:string;endDate:string;response:string};
export type MnbObservation = { statusCode:number|null; responseBody:string|null; outcome:'success'|'error'; errorCode?:string; elapsedMs:number };
export function requestBody(start:string,end:string,currency:string){return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://www.mnb.hu/webservices/"><soap:Body><m:GetExchangeRates><m:startDate>${start}</m:startDate><m:endDate>${end}</m:endDate><m:currencyNames>${esc(currency)}</m:currencyNames></m:GetExchangeRates></soap:Body></soap:Envelope>`;}
export async function fetchMnbRate(currency:string,performanceDate:string,fetcher:typeof fetch=fetch,observe?:(event:MnbObservation)=>Promise<unknown>|unknown):Promise<MnbFetchResult>{
 const end=performanceDate, start=new Date(Date.parse(performanceDate+'T12:00:00Z')-14*86400000).toISOString().slice(0,10);
 const started=Date.now(); let observed=false;
 const notify=async(event:MnbObservation)=>{ if(!observe||observed)return; observed=true; try{await observe(event);}catch{/* Evidence logging must not alter conversion behavior. */} };
 try {
  const response=await fetcher(MNB_ENDPOINT,{method:'POST',headers:{'content-type':'text/xml; charset=utf-8',SOAPAction:'http://www.mnb.hu/webservices/MNBArfolyamServiceSoap/GetExchangeRates'},body:requestBody(start,end,currency),signal:AbortSignal.timeout(MNB_TIMEOUT_MS)});
  const body=await response.text();
  let outcome:'success'|'error'='success', errorCode:string|undefined;
  try {
   if(/<[^>]*Fault\b/i.test(body))fail('MNB_SOAP_FAULT','MNB returned a SOAP Fault.');
   if(!response.ok)fail(`MNB_HTTP_ERROR_${response.status}`,`MNB returned HTTP ${response.status}.`);
  }catch(e){outcome='error';errorCode=e instanceof Error?e.message.split(':',1)[0]:'MNB_INVALID_RESPONSE';}
  if(outcome==='error')await notify({statusCode:response.status,responseBody:body,outcome,errorCode,elapsedMs:Date.now()-started});
  if(outcome==='error')fail(errorCode!,'MNB request failed.');
  try{
   const quote=selectRate(body,currency,performanceDate);
   if(quote.date<start)throw new Error('Applicable rate is missing within the 14-day lookup boundary');
   await notify({statusCode:response.status,responseBody:body,outcome:'success',elapsedMs:Date.now()-started});
   return {...quote,startDate:start,endDate:end,response:body};
  }catch(e){
   const message=e instanceof Error?e.message:'';
   const code=/missing/i.test(message)?'MNB_RATE_NOT_FOUND':/invalid|ambiguous/i.test(message)?'MNB_RATE_INVALID':'MNB_INVALID_RESPONSE';
   await notify({statusCode:response.status,responseBody:body,outcome:'error',errorCode:code,elapsedMs:Date.now()-started});
   return fail(code,code==='MNB_RATE_NOT_FOUND'?'No matching quote was published in the requested interval.':code==='MNB_RATE_INVALID'?'The latest applicable quote is invalid; an earlier quote was not substituted.':'The SOAP response did not contain a valid exchange-rate document.');
  }
 } catch(e) {
  if(e instanceof Error&&/^MNB_/.test(e.message))throw e;
  const code=e instanceof Error&&e.name==='TimeoutError'?'MNB_TIMEOUT':'MNB_NETWORK_ERROR';
  await notify({statusCode:null,responseBody:null,outcome:'error',errorCode:code,elapsedMs:Date.now()-started});
  if(code==='MNB_TIMEOUT')return fail('MNB_TIMEOUT','The request exceeded the 10-second time limit.');
  return fail('MNB_NETWORK_ERROR','The MNB service could not be reached.');
 }
}
