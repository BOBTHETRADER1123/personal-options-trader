import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Check, CheckCheck, Clock3, FileSpreadsheet, FolderCheck, Laptop, Loader2, RefreshCw, ShieldCheck, WifiOff, ExternalLink, ChevronRight, KeyRound } from 'lucide-react';
import { api, API_BASE, brokers, brokerLabel, money, time } from './api';
import { Badge, Empty, Help, Modal, Panel, Stat } from './components';
import type { Row } from './components';
import { contractRequest, contractMasterBlocked, contractMasterDiagnostic, contractMasterSources, refreshContractMaster } from './OptionChain';

export async function downloadReport(job:Row,kind:'xlsx'|'csv_gz'='xlsx'){
 let filename=job.filename||`Trade_${job.trade_id}.xlsx`,checksum=job.checksum;
 if(kind==='csv_gz'){
  const listing=await api(`/api/exports/${job.id}/artifacts`),artifact=(listing.artifacts||[]).find((a:Row)=>a.kind===kind);
  if(!artifact)throw new Error('Detailed history is unavailable for this older report. The Excel summary remains available.');
  filename=artifact.filename;checksum=artifact.sha256;
 }
 const response=await fetch(`${API_BASE}/api/exports/${job.id}/download?kind=${kind}`,{credentials:'include'});
 if(!response.ok){const error=await response.json().catch(()=>({}));throw new Error(error.detail||'This report is not ready. Retry generation first.');}
 const blob=await response.blob();
 if(checksum&&globalThis.crypto?.subtle){
  const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()),actual=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  if(actual!==checksum)throw new Error('The download checksum did not match. No file was saved; retry the download.');
 }
 const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function ExportsPage({jobs,onRefresh,notify}:{jobs:Row[];onRefresh:()=>void;notify:(m:string,error?:boolean)=>void}){
 const [busy,setBusy]=useState(''),[report,setReport]=useState<Row|null>(null),[showSetup,setShowSetup]=useState(false);
 async function retry(job:Row){setBusy(job.id);try{await api(`/api/exports/${job.id}/retry`,{method:'POST'});notify('Export queued for another attempt.');onRefresh();}catch(error){notify((error as Error).message,true);}finally{setBusy('');}}
 async function download(job:Row,kind:'xlsx'|'csv_gz'){setBusy(`${job.id}:${kind}`);try{await downloadReport(job,kind);notify(kind==='xlsx'?'Excel summary downloaded.':'Compressed one-second history downloaded.');}catch(error){notify((error as Error).message,true);}finally{setBusy('');}}
 return <>
  <div className="stats-grid export-stats">
   <Stat label="Completed trade reports" value={jobs.length} sub="Separate records for each broker" icon={<FileSpreadsheet size={17}/>}/>
   <Stat label="Ready to download" value={jobs.filter(j=>Boolean(j.checksum)).length} sub="Excel summaries and available detailed archives" icon={<FolderCheck size={17}/>} positive/>
   <Stat label="Verified laptop copies" value={jobs.filter(j=>j.status==='saved').length} sub="Optional extra copies" icon={<Laptop size={17}/>}/>
   <Stat label="Needs attention" value={jobs.filter(j=>j.status==='failed').length} sub="Source records remain retained" icon={<WifiOff size={17}/>}/>
  </div>
  <div className="companion-banner"><div className="companion-visual"><FileSpreadsheet size={28}/><span><Check size={12}/></span></div><div><h3>Compact Excel. Complete history.</h3><p>Excel shows the final result and maximum observed profit and loss with their times. Detailed one-second records stay in a separate compressed CSV.</p></div><button className="btn secondary" onClick={()=>setShowSetup(true)}>How backups work<ChevronRight size={16}/></button></div>
  <Panel title="Trade reports" subtitle="Excel summary · compressed CSV history · verified archives" action={<button className="btn secondary small-btn" onClick={async()=>{try{setReport(await api('/api/exports/reconciliation'));}catch(error){notify((error as Error).message,true);}}}>Reconciliation<ArrowDownToLine size={14}/></button>}>
   {jobs.length?<div className="table-scroll"><table className="export-table"><thead><tr><th>Report</th><th>Broker</th><th>Created</th><th>Generation / laptop copy</th><th>Source records</th><th>Downloads</th></tr></thead><tbody>{jobs.map(job=><tr key={job.id}>
    <td><div className="file-cell"><FileSpreadsheet size={22}/><div><strong>{job.filename||`Trade ${job.trade_id.slice(0,8)}`}</strong>{job.demo&&<Badge tone="amber">Sample paper trade</Badge>}<small>{job.size?`${(job.size/1024).toFixed(1)} KB · `:''}{job.trade_id.slice(0,12)}</small>{job.error&&<small className="negative">{job.error}</small>}</div></div></td>
    <td><span className={`broker-dot ${job.broker}`}/>{brokerLabel(job.broker)}</td><td>{time(job.created_at,true)}</td>
    <td><Badge tone={job.status==='saved'?'green':job.status==='failed'?'red':job.checksum?'green':'amber'}>{job.status==='saved'?<CheckCheck size={12}/>:<Clock3 size={12}/>} {job.status==='saved'?'Laptop copy verified':job.status==='failed'?'Generation failed':job.checksum?'Report ready':'Generating'}</Badge></td>
    <td><Badge>{job.deletion_status||'Retained'}</Badge></td><td><div className="row-actions"><button className="btn secondary small-btn" disabled={!job.checksum||Boolean(busy)} onClick={()=>download(job,'xlsx')}>Excel<ArrowDownToLine size={14}/></button><button className="btn secondary small-btn" disabled={!job.checksum||Boolean(busy)} onClick={()=>download(job,'csv_gz')}>CSV.gz<ArrowDownToLine size={14}/></button><button className="icon-btn" aria-label="Retry export" disabled={Boolean(busy)} onClick={()=>retry(job)}><RefreshCw size={15} className={busy===job.id?'spin':''}/></button></div></td>
   </tr>)}</tbody></table></div>:<Empty title="Your reports will arrive here" description="Close a paper trade to generate its individual Excel summary and any recorded one-second history automatically."/>}
  </Panel>
  <Help>Cloud backups run on the server after Google Drive is connected. Laptop copies are optional and need the laptop on. Browser downloads do not acknowledge a cloud backup or authorize deletion. The cloud SQLite database remains the primary source of truth; Google Sheets is a near-live view.</Help>
  {report&&<Modal title="Export reconciliation" subtitle="Current export queue and verification results" onClose={()=>setReport(null)}><pre className="json-report">{JSON.stringify(report,null,2)}</pre><div className="modal-actions"><button className="btn primary" onClick={()=>{const blob=new Blob([JSON.stringify(report,null,2)],{type:'application/json'}),a=document.createElement('a'),url=URL.createObjectURL(blob);a.href=url;a.download=`reconciliation-${report.date||new Date().toISOString().slice(0,10)}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}}>Download report<ArrowDownToLine size={15}/></button></div></Modal>}
  {showSetup&&<Modal title="Reports and backups" subtitle="A summary for reading, detailed history for recovery" onClose={()=>setShowSetup(false)}><ol className="setup-list"><li>Closed trades generate a compact Excel workbook. Recorded one-second observations and gaps are exported separately as CSV.gz.</li><li>Connect Google Drive in Cloud services. The backend uploads reports, checks remote integrity and records verified file IDs without relying on this browser.</li><li>Until a remote backup is verified, the only remaining source data is never deleted. Review failures and authorization alerts in Cloud services.</li><li>Use the Excel or CSV.gz buttons to keep an additional copy on your phone or computer.</li><li>The existing laptop report saver remains optional. It runs only while the laptop is on; it is separate from server-to-Drive backups.</li></ol><div className="modal-actions"><button className="btn primary" onClick={()=>setShowSetup(false)}>Got it<Check size={15}/></button></div></Modal>}
 </>;
}

export function ConnectionsPage({accounts,quotes,onRefresh,notify}:{accounts:Row[];quotes:Row[];onRefresh:()=>void;notify:(message:string,error?:boolean)=>void}){
 const emptyKotak=()=>({consumer_key:'',mobile_number:'',ucc:'',mpin:'',totp_secret:''});
 const [help,setHelp]=useState(false),[busy,setBusy]=useState(''),[setupOpen,setSetupOpen]=useState(false),[kotakForm,setKotakForm]=useState(emptyKotak),[setupStatus,setSetupStatus]=useState<Row|null>(null),[statusError,setStatusError]=useState('');
 const [connectionHealth,setConnectionHealth]=useState<Row|null>(null),[healthError,setHealthError]=useState(false),[healthRefresh,setHealthRefresh]=useState(0);
 const [masterStatus,setMasterStatus]=useState<Row|null>(null),[masterStatusError,setMasterStatusError]=useState('');
 const masterController=useRef<AbortController|null>(null),masterInFlight=useRef(false);
 const reconnectController=useRef<AbortController|null>(null),reconnectInFlight=useRef(false);
 const documentation='https://github.com/Kotak-Neo/kotak-neo-python';
 async function refreshConfiguration(signal?:AbortSignal,isActive=()=>true){
  await Promise.allSettled([
   contractRequest('/api/brokers/kotak/setup',{signal}).then(value=>{if(isActive()){setSetupStatus(value);setStatusError('');}}).catch(error=>{if(isActive()&&error.name!=='AbortError')setStatusError('Kotak connection settings could not be loaded. Refresh the status or sign in to your workspace again.');}),
   contractRequest('/api/option-chain/master/status?broker=kotak',{signal}).then(value=>{if(isActive()){setMasterStatus(value);setMasterStatusError('');}}).catch(error=>{if(isActive()&&error.name!=='AbortError')setMasterStatusError('Contract refresh status could not be loaded. Check status before starting another refresh.');})
  ]);
 }
 useEffect(()=>{let active=true;const controller=new AbortController();void refreshConfiguration(controller.signal,()=>active);return()=>{active=false;controller.abort();masterController.current?.abort();reconnectController.current?.abort();};},[]);
 useEffect(()=>{
  let active=true,controller:AbortController|null=null,timer:number|undefined;
  async function poll(){
   window.clearTimeout(timer);
   if(document.visibilityState!=='visible')return;
   controller?.abort();
   const request=new AbortController();controller=request;
   const timeout=window.setTimeout(()=>request.abort(),10000);
   try{
    const result=await api('/api/system/health',{signal:request.signal});
    if(active&&controller===request){setConnectionHealth(result);setHealthError(false);}
   }catch{
    if(active&&controller===request&&document.visibilityState==='visible'){setConnectionHealth(null);setHealthError(true);}
   }finally{
    window.clearTimeout(timeout);
    if(active&&controller===request){controller=null;if(document.visibilityState==='visible')timer=window.setTimeout(()=>void poll(),30000);}
   }
  }
  function visibility(){
   window.clearTimeout(timer);
   if(document.visibilityState==='visible')void poll();
   else{controller?.abort();controller=null;setConnectionHealth(null);}
  }
  document.addEventListener('visibilitychange',visibility);void poll();
  return()=>{active=false;window.clearTimeout(timer);controller?.abort();document.removeEventListener('visibilitychange',visibility);};
 },[healthRefresh]);
 function closeSetup(){setSetupOpen(false);setKotakForm(emptyKotak());}
 async function saveKotak(){setBusy('kotak-setup');try{const result=await api('/api/brokers/kotak/setup',{method:'POST',body:JSON.stringify(kotakForm)});setSetupStatus(result);closeSetup();onRefresh();notify('Kotak details saved privately. Refresh contracts and select an instrument to check the market feed.');}catch(error){setKotakForm(emptyKotak());notify((error as Error).message,true);}finally{setBusy('');}}
 async function reload(){
  if(masterInFlight.current)return;
  masterInFlight.current=true;setBusy('kotak');
  const controller=new AbortController();masterController.current=controller;
  try{
   const result=await refreshContractMaster('kotak',controller.signal,status=>{setMasterStatus(status);setMasterStatusError('');});
   if(result.master)setMasterStatus(result.master);
   if(result.ok!==false)onRefresh();
   notify(result.master?.message||(result.ok===false?contractMasterDiagnostic(result.master||{})||'Contract refresh failed. Existing contracts are retained.':'Kotak Neo contracts refreshed.'),result.ok===false);
  }catch(error){
   if((error as Error).name==='AbortError')return;
   notify((error as Error).message,true);
   // Only check status after an uncertain result; never submit a duplicate job.
   try{setMasterStatus(await contractRequest('/api/option-chain/master/status?broker=kotak',{signal:controller.signal}));setMasterStatusError('');}catch{setMasterStatusError('Contract refresh status is unavailable. Check status before retrying the refresh.');}
  }finally{masterInFlight.current=false;masterController.current=null;setBusy('');}
 }
 async function reconnectFeed(){
  if(reconnectInFlight.current||masterInFlight.current)return;
  reconnectInFlight.current=true;setBusy('kotak-reconnect');
  const controller=new AbortController();reconnectController.current=controller;
  let timedOut=false;
  const timeout=window.setTimeout(()=>{timedOut=true;controller.abort();},30000);
  try{
   const result=await api('/api/brokers/kotak/reconnect',{method:'POST',signal:controller.signal});
   if(controller.signal.aborted)return;
   onRefresh();setHealthRefresh(value=>value+1);
   notify(result.message||'Reconnect requested. Check the feed status and latest quote timestamp.',result.ok===false&&!['market_closed','awaiting_selection','awaiting_instruments'].includes(result.status));
  }catch(error){
   if(timedOut)notify('The browser stopped waiting for the market-feed reconnect. The server may still be reconnecting. Refresh status before retrying.',true);
   else if((error as Error).name!=='AbortError')notify((error as Error).message,true);
  }finally{
   window.clearTimeout(timeout);reconnectInFlight.current=false;reconnectController.current=null;setBusy('');
  }
 }
 const account=accounts.find(a=>a.id==='kotak')||{},own=quotes.filter(q=>q.broker==='kotak'),last=own.reduce((a,b)=>new Date(a?.received_at||0)>new Date(b.received_at)?a:b,{} as Row),state=account.status||'disconnected',allStale=own.every(q=>q.stale);
 const sessionLegs:Row[]=(connectionHealth?.exchange_sessions||[]).filter((trade:Row)=>trade.broker==='kotak').flatMap((trade:Row)=>trade.legs||[]);
 const sessionsKnown=sessionLegs.length>0&&sessionLegs.every(leg=>leg.known===true),sessionsClosed=sessionsKnown&&sessionLegs.every(leg=>leg.open===false),openSessions=sessionLegs.filter(leg=>leg.known===true&&leg.open===true).length;
 // This endpoint describes active positions only. It cannot establish whether
 // another instrument selected in an option-chain view is currently trading.
 const closedIdle=sessionsClosed&&['disconnected','awaiting_instruments','awaiting_selection','market_closed'].includes(state);
 const labels:Record<string,string>={demo:'Sample feed',connected:allStale?'Quotes stale':'Connected',not_configured:'Setup required',authentication_required:'Daily sign-in required',awaiting_instruments:'Select instruments',awaiting_selection:'Select an instrument',market_closed:'Market session closed',connecting:'Connecting',awaiting_quotes:'Waiting for quotes',reconnecting:'Reconnecting',error:'Feed error',disconnected:'Feed disconnected'};
 const statusLabel=closedIdle?'Feed idle · sessions closed':labels[state]||state.replaceAll('_',' ');
 const statusTone=['error','authentication_required','not_configured'].includes(state)||(state==='disconnected'&&!closedIdle)?'red':closedIdle||state==='market_closed'?'muted':state==='connected'&&!allStale?'green':['demo','connecting','awaiting_quotes','reconnecting','awaiting_instruments','awaiting_selection'].includes(state)||allStale?'amber':'muted';
 const sessionSummary=sessionsClosed?'Open-position sessions closed':openSessions?`${openSessions} active ${openSessions===1?'leg is':'legs are'} in session`:sessionLegs.length?'Session schedule needs verification':'No open-position sessions to check';
 const feedDetail=closedIdle?'The verified sessions for your open positions are closed. Their saved state is preserved on the server.':state==='awaiting_instruments'||state==='awaiting_selection'?'Choose a contract in Option chain or Market watch. Refresh contracts if the instrument is missing.':account.feed?.detail||account.feed?.error;

 return <>
  <div className="banner"><ShieldCheck size={17}/><div><strong>Kotak Neo market data. Paper orders stay inside this app.</strong><span>Quotes retain their original broker timestamps. Broker secrets stay on the backend.</span></div></div>
  {statusError&&<div className="inline-error" role="status">{statusError}<button className="text-btn" disabled={Boolean(busy)} onClick={()=>void refreshConfiguration()}>Refresh connection status<RefreshCw size={14}/></button></div>}
  <div className="connection-grid"><section className="panel connection-card"><div className="connection-title"><span className="broker-logo kotak">K</span><Badge tone={statusTone}>{statusLabel}</Badge></div><h2>Kotak Neo</h2><p>Live broker quotes for simulated trades</p><div className="connection-data"><div><span>Latest quote received</span><strong>{time(account.feed?.last_quote_at||last.received_at)}</strong></div><div><span>Subscribed contracts</span><strong>{account.feed?.subscriptions??(state==='demo'?new Set(own.map(q=>q.instrument_id)).size:'—')}</strong></div><div><span>Reconnect attempts</span><strong>{account.feed?.reconnect_count??'—'}</strong></div><div><span>Broker margin</span><strong>Broker margin unavailable</strong></div><div><span>Trading sessions</span><strong>{connectionHealth?sessionSummary:healthError?'Status unavailable':'Checking verified schedule…'}</strong></div><div><span>Last successful contract refresh</span><strong>{masterStatus?.last_successful_refresh_at?`${time(masterStatus.last_successful_refresh_at,true)} IST`:masterStatus?'Never verified':'Status unavailable'}</strong></div><div><span>Contract master</span><strong>{masterStatus?.refresh_in_progress?'Refresh in progress':masterStatus?contractMasterBlocked(masterStatus)?'Stale / unverified · new trades blocked':'Current verified contracts':'Status unavailable'}</strong></div></div>
   {masterStatusError&&<div className="inline-error" role="status">{masterStatusError}<button className="text-btn" disabled={Boolean(busy)} onClick={()=>void refreshConfiguration()}>Check refresh status<RefreshCw size={14}/></button></div>}
   {masterStatus&&(contractMasterBlocked(masterStatus)||masterStatus.last_error)&&<Help>{contractMasterBlocked(masterStatus)&&'New paper trades require current verified contracts. Existing positions and one-second history are preserved. '}{contractMasterDiagnostic(masterStatus)}{contractMasterSources(masterStatus)&&` Last verified CSV dates: ${contractMasterSources(masterStatus)}.`}</Help>}
   <Help>{!setupStatus?'Loading private setup status…':setupStatus.stored?'Your Kotak setup is saved in encrypted server storage. Existing values are never displayed here.':setupStatus?.configured?'Kotak connection details are configured privately on the server.':'Add your Kotak application and registered authenticator details to enable its market feed.'}</Help>
   {feedDetail&&<div className={['error','authentication_required'].includes(state)?'inline-error':'help-note'}>{feedDetail}</div>}
   {healthError&&<Help>The trading schedule is temporarily unavailable. Check the connection status and quote times before placing a paper trade.</Help>}
   {connectionHealth&&sessionsClosed&&!closedIdle&&<Help>The verified sessions for your open positions are closed. Other selected instruments may have different sessions.</Help>}
   {connectionHealth&&sessionLegs.length>0&&!sessionsKnown&&<Help>Some position schedules could not be verified. Check system health before expecting unattended recording.</Help>}
   <button className="btn primary" disabled={Boolean(busy)} onClick={()=>{setKotakForm(emptyKotak());setSetupOpen(true);}}><KeyRound size={15}/>{setupStatus?.stored?'Update Kotak setup':'Set up Kotak Neo'}<ChevronRight size={15}/></button>
   <button className="btn secondary" disabled={Boolean(busy)} onClick={reconnectFeed}><RefreshCw size={15} className={busy==='kotak-reconnect'?'spin':''}/>Reconnect market feed</button>
   <Help>Opening your workspace requests the feed during verified sessions. It uses your selected contracts or a small set of listed reference futures. Use reconnect if it drops. Refresh contracts downloads the instrument list; it does not reconnect the market feed. Check for a current quote before recording a new paper trade.</Help>
   <button className="btn secondary" disabled={Boolean(busy)} onClick={reload}><RefreshCw size={15} className={busy==='kotak'?'spin':''}/>Refresh contracts</button><button className="text-btn" onClick={()=>setHelp(true)}>Connection help<ChevronRight size={15}/></button><a className="official-link" href={documentation} target="_blank" rel="noreferrer">Official documentation<ExternalLink size={12}/></a>
  </section></div>
  <Panel title="Kotak market feed" subtitle="Missing fields remain unavailable. Quotes keep their original receive times." action={<button className="text-btn" disabled={Boolean(busy)} onClick={()=>{onRefresh();void refreshConfiguration();setHealthRefresh(value=>value+1);}}><RefreshCw size={14}/>Refresh status</button>}><div className="table-scroll"><table><thead><tr><th>Contract</th><th>Source</th><th>LTP</th><th>Bid / ask</th><th>Received · IST</th><th>Quote age</th></tr></thead><tbody>{own.slice(0,24).map((quote,i)=><tr key={`${quote.broker}-${quote.instrument_id}-${i}`}><td>{quote.symbol||quote.instrument_id}<small className="cell-note">{quote.exchange} · {quote.underlying} {quote.demo?'· Sample':''}</small></td><td>Kotak Neo</td><td>{quote.ltp!=null?money(quote.ltp):'—'}</td><td>{quote.bid!=null?money(quote.bid):'—'} / {quote.ask!=null?money(quote.ask):'—'}</td><td>{time(quote.received_at)}</td><td><Badge tone={quote.stale?'amber':'green'}>{quote.stale?'Stale':quote.feed_age!=null?`${Number(quote.feed_age).toFixed(1)}s`:'Unknown'}</Badge></td></tr>)}</tbody></table>{!own.length&&<Empty title="Waiting for market data" description="Connect Kotak Neo, refresh its contracts and select valid instruments to subscribe."/>}</div></Panel>
  {setupOpen&&<Modal title="Private Kotak Neo setup" subtitle="Enter these details only in your own secure trading website" onClose={closeSetup}><form autoComplete="off" onSubmit={event=>{event.preventDefault();if(!busy)void saveKotak();}}><div className="guide-body"><p>Use your Trade API application and the authenticator registration you completed with Kotak. These details are encrypted on your server and used for market data. Real broker orders remain disabled.</p><div className="settings-fields">
   <label>Application API key<input type="password" autoComplete="new-password" spellCheck={false} required maxLength={512} value={kotakForm.consumer_key} onChange={event=>setKotakForm({...kotakForm,consumer_key:event.target.value})}/></label>
   <label>Registered mobile number<input type="password" autoComplete="new-password" inputMode="tel" spellCheck={false} required maxLength={20} placeholder="Include +91 if applicable" value={kotakForm.mobile_number} onChange={event=>setKotakForm({...kotakForm,mobile_number:event.target.value})}/></label>
   <label>Kotak client code (UCC)<input type="password" autoComplete="new-password" spellCheck={false} required maxLength={64} value={kotakForm.ucc} onChange={event=>setKotakForm({...kotakForm,ucc:event.target.value})}/></label>
   <label>Kotak MPIN<input type="password" autoComplete="new-password" inputMode="numeric" spellCheck={false} required maxLength={12} value={kotakForm.mpin} onChange={event=>setKotakForm({...kotakForm,mpin:event.target.value})}/></label>
   <label>Registered authenticator setup key<input type="password" autoComplete="new-password" spellCheck={false} required maxLength={256} value={kotakForm.totp_secret} onChange={event=>setKotakForm({...kotakForm,totp_secret:event.target.value})}/><span>Use the private setup key from TOTP registration, rather than a changing six-digit code. Keep it out of chat.</span></label>
  </div><Help>Saving replaces the previous private setup. The form is cleared after saving or closing. Connection success is confirmed separately when the broker accepts authentication and sends market data.</Help></div><div className="modal-actions"><button className="btn secondary" type="button" disabled={Boolean(busy)} onClick={closeSetup}>Cancel</button><button className="btn primary" type="submit" disabled={Boolean(busy)}>{busy==='kotak-setup'?<Loader2 size={15} className="spin"/>:<ShieldCheck size={15}/>}Save private setup</button></div></form></Modal>}
  {help&&<Modal title="Kotak Neo · market-data connection" subtitle="Private broker login and verified quotes" onClose={()=>setHelp(false)}><div className="guide-body"><ol className="setup-list"><li>Create your Trade API application and finish TOTP registration in Kotak Neo.</li><li>Use “Set up Kotak Neo” to save the application key, mobile number, client code, MPIN and registered authenticator setup key privately.</li><li>Refresh Kotak contracts, then select a supported instrument in Market watch or Option chain.</li><li>If the feed drops, use “Reconnect market feed”. This reuses the selected instruments without downloading the complete contract list again.</li><li>Check the latest quote timestamp and feed status before placing a simulated trade.</li></ol><Help>Broker permissions and actual instrument availability apply. Saved credentials alone do not prove that live market data is connected. The server keeps recording active trades without an open browser.</Help></div><div className="modal-actions"><a className="btn secondary" href={documentation} target="_blank" rel="noreferrer">Official documentation<ExternalLink size={15}/></a><button className="btn primary" onClick={()=>setHelp(false)}>Got it<Check size={15}/></button></div></Modal>}
 </>;
}

export function SettingsPage({settings,onSave,notify,totpRequired=false}:{settings:Row;onSave:(settings:Row)=>Promise<void>;notify:(message:string,error?:boolean)=>void;totpRequired?:boolean}){
 const initial=(value:Row)=>({...value,logging_mode:value.logging_mode||'full_history',preferred_feed:'broker',delete_after_local_save:false,auto_delete_online:false});
 const [form,setForm]=useState<Row>(()=>initial(settings)),[saving,setSaving]=useState(false),[password,setPassword]=useState({current_password:'',new_password:'',totp_code:''}),[passwordBusy,setPasswordBusy]=useState(false);
 useEffect(()=>setForm(initial(settings)),[settings]);
 const set=(key:string,value:unknown)=>setForm(previous=>({...previous,[key]:value}));
 <Panel title="Risk warnings (never automatic blocks)" subtitle="These limits only warn you. They never change fills, close positions or prevent a paper trade."><div className="settings-fields"><label>Maximum loss per trade<span>Warn when theoretical expiry loss exceeds this amount</span><div className="input-prefix"><span>₹</span><input type="number" min="0" step="0.01" value={form.risk_max_loss_per_trade??''} onChange={e=>set('risk_max_loss_per_trade',e.target.value===''?null:Number(e.target.value))}/></div></label><label>Daily loss limit<span>Warn when recorded IST P&amp;L falls below this amount</span><div className="input-prefix"><span>₹</span><input type="number" min="0" step="0.01" value={form.risk_daily_loss_limit??''} onChange={e=>set('risk_daily_loss_limit',e.target.value===''?null:Number(e.target.value))}/></div></label><label>Maximum margin-used warning<span>Broker basket margin is unavailable until verified</span><div className="input-prefix"><span>₹</span><input type="number" min="0" step="0.01" value={form.risk_max_margin_used??''} onChange={e=>set('risk_max_margin_used',e.target.value===''?null:Number(e.target.value))}/></div></label></div><Help>Unset a limit by clearing its field. Margin warnings remain unavailable when Kotak does not provide a verified basket result.</Help></Panel>
 async function save(){setSaving(true);try{await onSave({...form,preferred_feed:'broker',delete_after_local_save:false,auto_delete_online:false});}finally{setSaving(false);}}
 return <div className="settings-layout"><div>
  <Panel title="Paper trading assumptions" subtitle="Fees and slippage are paper assumptions; broker margin requires verified portfolio data."><div className="settings-fields"><label>Simulated starting capital<span>This is paper capital, never a real broker balance</span><div className="input-prefix"><span>₹</span><input type="number" min="0" value={form.paper_capital??1000000} onChange={e=>set('paper_capital',Number(e.target.value))}/></div></label><label>Brokerage per paper fill<div className="input-prefix"><span>₹</span><input type="number" min="0" step="0.01" value={form.brokerage_per_order??20} onChange={e=>set('brokerage_per_order',Number(e.target.value))}/></div></label><label>Estimated turnover charges<div className="input-prefix"><input type="number" min="0" step="0.001" value={form.charges_percent??0.05} onChange={e=>set('charges_percent',Number(e.target.value))}/><span>%</span></div></label><label>Slippage<span>Basis points per fill</span><input type="number" min="0" step="0.1" value={form.slippage_bps??0} onChange={e=>set('slippage_bps',Number(e.target.value))}/></label><label>Fill reference<select value={form.fill_basis||'bid_ask'} onChange={e=>set('fill_basis',e.target.value)}><option value="bid_ask">Own broker bid / ask where available</option><option value="ltp">Own broker last traded price</option></select></label><label>Valuation source<input readOnly value="Each account’s own broker"/><span>Kotak Neo quotes are used for every new paper trade.</span></label></div><div className="setting-toggle"><div><strong>Unlimited paper buying power</strong><p>Bypass simulated cash limits. Paper cash reserves are separate from broker margin and are not broker-provided funds.</p></div><button aria-label="Toggle unlimited paper buying power" aria-pressed={Boolean(form.unlimited_paper_buying_power)} className={`toggle ${form.unlimited_paper_buying_power?'on':''}`} onClick={()=>set('unlimited_paper_buying_power',!form.unlimited_paper_buying_power)}><span/></button></div></Panel>
  <Panel title="Market recording & reports" subtitle="The server records active trades during verified exchange sessions, even when this website is closed."><div className="settings-fields"><label>Recording policy<select value={form.logging_mode||'full_history'} onChange={e=>set('logging_mode',e.target.value)}><option value="full_history">One-second history + observed extrema</option><option value="summary">Observed extrema only · no second-by-second history</option>{!['full_history','summary'].includes(form.logging_mode)&&<option value={form.logging_mode}>Legacy {String(form.logging_mode).replaceAll('_',' ')} recording</option>}</select><span>Full history is the default. Reused quotes retain their original timestamps; outages are marked as gaps.</span></label><label>Excel content<input readOnly value="Daily workbook · one worksheet per broker-specific trade"/><span>Daily Excel includes the complete one-second history. Large days split into numbered files with supplementary compressed CSV archives.</span></label><label>Stale quote threshold<span>Seconds since quote receipt; missing data is labelled</span><input type="number" min="2" max="3600" value={form.stale_after_seconds??10} onChange={e=>set('stale_after_seconds',Number(e.target.value))}/></label></div><div className="setting-toggle"><div><strong>Sample mode</strong><p>Fictional contracts and prices are isolated from genuine broker data.</p></div><button aria-label="Toggle sample mode" aria-pressed={Boolean(form.demo_mode)} className={`toggle ${form.demo_mode?'on':''}`} onClick={()=>set('demo_mode',!form.demo_mode)}><span/></button></div><Help>Switching data mode preserves existing trades. Daily broker sign-in and valid market-data permissions are still required.</Help></Panel>
  <Panel title="Retention & recovery"><div className="workspace-summary"><strong>Retain trading records by default</strong><p>Daily cloud files can be cleaned up only after a finalized export and explicit confirmation of a checked local backup. Open positions, unsynchronized records and lifecycle continuity remain in the durable server database.</p></div><Help>Connect and review Google Drive in Cloud services. If authorization or upload fails, source records remain available for retry.</Help></Panel>
  <div className="save-bar"><span>Settings apply to this private workspace on all devices.</span><button className="btn primary" disabled={saving} onClick={save}>{saving?<Loader2 size={15} className="spin"/>:<Check size={15}/>}Save settings</button></div>
 </div><aside><Panel title="Your workspace"><div className="workspace-summary"><div><ShieldCheck size={26}/><strong>Paper orders only</strong><p>No real broker order route is enabled.</p></div><hr/><span>Accounting</span><strong>Weighted average entry · independent brokers</strong><span>Display timezone</span><strong>Asia/Kolkata (IST)</strong><span>Report content</span><strong>Daily full-history Excel + CSV.gz</strong><span>Background operation</span><strong>Cloud server; browser may be closed</strong></div></Panel><Panel title="Change your password"><form className="password-form" onSubmit={async event=>{event.preventDefault();setPasswordBusy(true);try{await api('/api/auth/password',{method:'POST',body:JSON.stringify({current_password:password.current_password,new_password:password.new_password,...(totpRequired?{totp_code:password.totp_code}:{})})});setPassword({current_password:'',new_password:'',totp_code:''});notify('Password changed. Sign in again on each device.');window.dispatchEvent(new Event('pot-session-changed'));}catch(error){notify((error as Error).message,true);}finally{setPasswordBusy(false);}}}><label>Current password<input type="password" autoComplete="current-password" required value={password.current_password} onChange={e=>setPassword({...password,current_password:e.target.value})}/></label><label>New password<input type="password" autoComplete="new-password" required minLength={12} placeholder="At least 12 characters" value={password.new_password} onChange={e=>setPassword({...password,new_password:e.target.value})}/></label>{totpRequired&&<label>Authenticator code<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={password.totp_code} onChange={e=>setPassword({...password,totp_code:e.target.value})}/></label>}<button className="btn secondary" type="submit" disabled={passwordBusy}>{passwordBusy?<Loader2 className="spin" size={14}/>:null}Update password<ChevronRight size={14}/></button></form></Panel></aside></div>;
}
