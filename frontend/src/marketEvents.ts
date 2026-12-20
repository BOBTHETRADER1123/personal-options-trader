import type { Row } from './components';
export type MarketEvent={id:string;title:string;kind:'rbi'|'naturalgas'|'crudeoil';date_ist:string;at:string|null;source_url:string;verified_at:string;owner_verified:true;underlyings:string[];exchanges:string[]};
/** Owner-maintained date-specific releases. Do not infer release dates from weekdays. */
export const VERIFIED_MARKET_EVENTS:MarketEvent[]=[];
export const EVENT_SOURCE_LINKS=[{label:'RBI official releases',url:'https://www.rbi.org.in/Scripts/BS_PressReleaseDisplay.aspx'},{label:'EIA natural-gas report',url:'https://ir.eia.gov/ngs/ngs.html'},{label:'EIA petroleum release schedule',url:'https://www.eia.gov/petroleum/supply/weekly/schedule.php'}];
const officialHosts=new Set(['rbi.org.in','www.rbi.org.in','eia.gov','www.eia.gov','ir.eia.gov']);
const stamp=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(Date.parse(value));
export function validDateKey(value:unknown):value is string{return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;}
export function istDateKey(instant:number|string=Date.now()):string{const date=new Date(instant);if(!Number.isFinite(date.getTime()))return '';const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);return `${parts.find(p=>p.type==='year')?.value}-${parts.find(p=>p.type==='month')?.value}-${parts.find(p=>p.type==='day')?.value}`;}
export function validateMarketEvent(value:unknown,now=Date.now()):{event:MarketEvent|null;reason:string|null}{
 if(!value||typeof value!=='object')return {event:null,reason:'Invalid event record.'};const row=value as Row;
 if(typeof row.id!=='string'||!row.id.trim()||row.id.length>100||typeof row.title!=='string'||!row.title.trim()||row.title.length>180||!['rbi','naturalgas','crudeoil'].includes(row.kind)||row.owner_verified!==true||!validDateKey(row.date_ist))return {event:null,reason:'Event identity, IST date or owner verification is missing.'};
 if(!stamp(row.verified_at)||Date.parse(row.verified_at)>now+5000)return {event:null,reason:'Event verification timestamp is invalid.'};
 if(now-Date.parse(row.verified_at)>30*86400000)return {event:null,reason:'Event verification is older than 30 days; review its official source again.'};
 try{const url=new URL(row.source_url);if(url.protocol!=='https:'||!officialHosts.has(url.hostname)||url.username||url.password||url.port||url.search||url.hash)throw Error();}catch{return {event:null,reason:'Event source must be a public official RBI or EIA URL.'};}
 if(row.at!==null&&(!stamp(row.at)||istDateKey(row.at)!==row.date_ist))return {event:null,reason:'Event time must include its offset and match its stated IST date.'};
 const underlyings=row.underlyings,exchanges=row.exchanges;
 if(!Array.isArray(underlyings)||underlyings.length>20||underlyings.some((v:unknown)=>typeof v!=='string'||!v.trim()||v.length>60)||!Array.isArray(exchanges)||!exchanges.length||exchanges.length>3||exchanges.some((v:unknown)=>!['NSE','BSE','MCX'].includes(String(v))))return {event:null,reason:'Event relevance must declare supported exchanges and underlyings.'};
 return {event:{id:row.id,title:row.title,kind:row.kind,date_ist:row.date_ist,at:row.at,source_url:row.source_url,verified_at:row.verified_at,owner_verified:true,underlyings:[...underlyings],exchanges:[...exchanges]},reason:null};
}
const normalized=(value:unknown)=>String(value||'').replace(/\s/g,'').toUpperCase();
export function heldThroughEvent(trade:Row,event:MarketEvent,now=Date.now()):boolean{
 if(trade.demo!==false||trade.history_hidden||!['OPEN','ACTIVE'].includes(String(trade.status).toUpperCase())||event.date_ist<istDateKey(now))return false;
 const legs=(Array.isArray(trade.legs)?trade.legs:[]).filter((leg:Row)=>Number(leg.open_lots)>0&&String(leg.status).toLowerCase()!=='pending');
 return legs.some((leg:Row)=>event.exchanges.includes(String(leg.exchange||trade.exchange).toUpperCase())&&(!event.underlyings.length||event.underlyings.some(value=>normalized(value)===normalized(leg.underlying||trade.underlying)))&&(leg.option_type==='EQ'||!validDateKey(leg.expiry)||leg.expiry>=event.date_ist));
}
export function upcomingContractExpiries(trades:Row[],contracts:Row[]=[],now=Date.now()):{key:string;label:string;date:string;openTrades:number}[]{
 const today=istDateKey(now),end=istDateKey(now+31*86400000),rows=new Map<string,{key:string;label:string;date:string;tradeIds:Set<string>}>();
 const add=(contract:Row,trade?:Row)=>{if(contract.demo===true||contract.broker!=='kotak'||!['CE','PE','FUT'].includes(contract.option_type)||!validDateKey(contract.expiry)||contract.expiry<today||contract.expiry>end||!['NSE','BSE','MCX'].includes(contract.exchange)||!contract.underlying)return;const key=`${contract.exchange}:${contract.underlying}:${contract.expiry}`;const row=rows.get(key)||{key,label:`${contract.underlying} · ${contract.exchange}`,date:contract.expiry,tradeIds:new Set<string>()};if(trade?.id)row.tradeIds.add(trade.id);rows.set(key,row);};
 for(const trade of trades.slice(0,1000)){if(trade.demo!==false||!['OPEN','ACTIVE'].includes(String(trade.status).toUpperCase()))continue;for(const leg of (trade.legs||[]).slice(0,50))if(Number(leg.open_lots)>0)add({...leg,broker:trade.broker,demo:trade.demo},trade);}
 for(const contract of contracts.slice(0,4000))if(contract.demo===false&&contract.master_active===true)add(contract);
 return [...rows.values()].sort((a,b)=>a.date.localeCompare(b.date)||a.label.localeCompare(b.label)).slice(0,20).map(row=>({key:row.key,label:row.label,date:row.date,openTrades:row.tradeIds.size}));
}
