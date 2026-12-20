import { useEffect, useState } from 'react';
import { api, time } from './api';
import { Help } from './components';
import type { Row } from './components';

export const planFields=['thesis','setup_tag','strategy_type','planned_target','planned_stop','planned_max_loss','confidence','plan_followed','mistake_tag','lesson'] as const;
export function planPayload(draft:Row,revision=0):Row{
 const value:Row={revision};
 for(const field of planFields){const raw=draft[field];value[field]=raw===''||raw==null?null:raw;}
 for(const key of ['planned_target','planned_stop','planned_max_loss','confidence']){
  if(value[key]!=null){const n=Number(value[key]);if(!Number.isFinite(n)||n<=0||(key==='confidence'&&(!Number.isInteger(n)||n<1||n>5)))throw new Error('Use valid positive planned amounts and confidence from 1 to 5.');value[key]=n;}
 }
 for(const [key,max] of [['thesis',4000],['setup_tag',80],['strategy_type',80],['mistake_tag',80],['lesson',1000]] as const){if(value[key]!=null){value[key]=String(value[key]).trim()||null;if(value[key]?.length>max)throw new Error('One of the journal notes is too long. Shorten it before saving.');}}
 return value;
}
export const hasPlanDraft=(draft:Row)=>planFields.some(field=>draft[field]!=null&&draft[field]!=='');
export function PlanFields({value,onChange,review=false,disabled=false}:{value:Row;onChange:(v:Row)=>void;review?:boolean;disabled?:boolean}){
 const change=(key:string,next:unknown)=>onChange({...value,[key]:next});
 return <div className="research-form">
  <label className="research-wide">Trade thesis<textarea disabled={disabled} maxLength={4000} value={value.thesis||''} onChange={e=>change('thesis',e.target.value)} placeholder="Why this paper trade, and what would invalidate the idea?"/></label>
  <label>Setup tag<input disabled={disabled} maxLength={80} value={value.setup_tag||''} onChange={e=>change('setup_tag',e.target.value)}/></label>
  <label>Strategy type<input disabled={disabled} maxLength={80} value={value.strategy_type||''} onChange={e=>change('strategy_type',e.target.value)} placeholder="Your classification"/></label>
  {([['planned_target','Planned profit target (₹ net P&L)'],['planned_stop','Planned loss stop (₹ loss amount)'],['planned_max_loss','Planned maximum loss (₹ loss amount)']] as const).map(([key,label])=><label key={key}>{label}<input disabled={disabled} type="number" min="0" step="0.01" value={value[key]??''} onChange={e=>change(key,e.target.value)}/></label>)}
  <label>Confidence<select disabled={disabled} value={value.confidence??''} onChange={e=>change('confidence',e.target.value)}><option value="">Not rated</option>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n} / 5</option>)}</select></label>
  {review&&<><label>Plan followed?<select disabled={disabled} value={value.plan_followed==null?'':value.plan_followed?'yes':'no'} onChange={e=>change('plan_followed',e.target.value===''?null:e.target.value==='yes')}><option value="">Not reviewed</option><option value="yes">Yes</option><option value="no">No</option></select></label><label>Mistake tag<input disabled={disabled} maxLength={80} value={value.mistake_tag||''} onChange={e=>change('mistake_tag',e.target.value)}/></label><label className="research-wide">One-line lesson<textarea disabled={disabled} maxLength={1000} value={value.lesson||''} onChange={e=>change('lesson',e.target.value)}/></label></>}
 </div>;
}
export default function TradePlanPanel({tradeId,readOnly=false}:{tradeId:string;readOnly?:boolean}){
 const [open,setOpen]=useState(false),[draft,setDraft]=useState<Row>({}),[revision,setRevision]=useState(0),[updated,setUpdated]=useState(''),[busy,setBusy]=useState(false),[loaded,setLoaded]=useState(false),[message,setMessage]=useState('');
 async function load(signal?:AbortSignal){const row=await api<Row>(`/api/trades/${encodeURIComponent(tradeId)}/plan`,{signal});setDraft(row);setRevision(row.revision||0);setUpdated(row.updated_at||'');setLoaded(true);}
 useEffect(()=>{setLoaded(false);setDraft({});setRevision(0);setUpdated('');setMessage('');},[tradeId]);
 useEffect(()=>{if(!open||loaded)return;const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);setBusy(true);void load(controller.signal).catch(()=>{if(!controller.signal.aborted)setMessage('Plan unavailable. Close and reopen this panel to retry.');}).finally(()=>setBusy(false));return()=>{clearTimeout(timer);controller.abort();};},[open,loaded,tradeId]);
 async function save(){setBusy(true);setMessage('');try{const row=await api<Row>(`/api/trades/${encodeURIComponent(tradeId)}/plan`,{method:'PUT',body:JSON.stringify(planPayload(draft,revision))});setDraft(row);setRevision(row.revision);setUpdated(row.updated_at);setMessage('Plan and review saved. Execution settings were not changed.');}catch(error){setMessage((error as {status?:number}).status===409?'This plan changed on another device. Reload the saved version before editing again.':(error as Error).message||'The plan was not saved. Your paper trade was not resubmitted.');}finally{setBusy(false);}}
 return <details className="research-panel" open={open} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Trade plan & review</summary>{open&&<>
  <Help>Planning notes only. These amounts do not place orders, trigger exits or alter margin, fills or P&L.</Help>
  {updated&&<p className="muted">Saved {time(updated,true)} IST · revision {revision}</p>}
  <PlanFields value={draft} onChange={setDraft} review disabled={busy||readOnly||!loaded}/>
  <div className="research-actions"><button className="btn secondary" disabled={busy||readOnly||!loaded} onClick={save}>Save plan & review</button><button className="text-btn" disabled={busy} onClick={()=>{setLoaded(false);setMessage('');}}>Reload saved version</button></div>
  {readOnly&&<Help>Retired broker history remains read-only.</Help>}{message&&<p role="status">{message}</p>}
 </>}</details>;
}
