import { useEffect, useState } from 'react';
import { api, num } from './api';
import { Help } from './components';
import type { Row } from './components';

export function relativeTemplate(legs:Row[],strikes:number[],reference:number,policy='selected'):Row{
 const ordered=[...new Set(strikes)].sort((a,b)=>a-b),base=ordered.indexOf(reference);
 const active=legs.filter(leg=>leg.enabled!==false&&Number(leg.open_lots??leg.lots)>0);
 if(!active.length||active.length>20)throw new Error('Choose between 1 and 20 enabled legs before saving a template.');
 const expiries=new Set(active.map(leg=>leg.expiry));if(expiries.size>1)throw new Error('Save one expiry at a time. Each use selects a current expiry.');
 return {expiry_policy:policy,legs:active.map(leg=>{
  if(!['BUY','SELL'].includes(leg.side)||!['CE','PE','FUT'].includes(leg.option_type)||!Number.isInteger(Number(leg.lots))||Number(leg.lots)<1||Number(leg.lots)>1000)throw new Error('Check the direction, instrument type and whole lots.');
  const index=ordered.indexOf(Number(leg.strike)),offset=leg.option_type==='FUT'?0:index-base;
  if(leg.option_type!=='FUT'&&(base<0||index<0||Math.abs(offset)>100))throw new Error('Choose a reference strike from the current chain.');
  return {side:leg.side,option_type:leg.option_type,strike_offset:offset,lots:Number(leg.lots)};
 })};
}
export function resolveRelativeTemplate(definition:Row,strikes:number[],reference:number):Row[]{
 const ordered=[...new Set(strikes)].sort((a,b)=>a-b),base=ordered.indexOf(reference);
 if(!Array.isArray(definition.legs)||!definition.legs.length||definition.legs.length>20)throw new Error('This template has no valid legs.');
 return definition.legs.map((leg:Row)=>{
  const offset=Number(leg.strike_offset),lots=Number(leg.lots),index=base+offset;
  if(!['BUY','SELL'].includes(leg.side)||!['CE','PE','FUT'].includes(leg.option_type)||!Number.isInteger(offset)||Math.abs(offset)>100||!Number.isInteger(lots)||lots<1||lots>1000)throw new Error('The saved template needs correction.');
  if(leg.option_type!=='FUT'&&(base<0||index<0||index>=ordered.length))throw new Error('The selected expiry has too few strikes for this template. Choose another reference or expiry.');
  return {...leg,strike:leg.option_type==='FUT'?0:ordered[index]};
 });
}
const wizardChoices:Record<string,string[]>={Bullish:['Long Call','Bull Call Spread','Bull Put Spread'],Bearish:['Long Put','Bear Put Spread','Bear Call Spread'],Neutral:['Iron Condor','Iron Butterfly','Short Straddle','Short Strangle'],Volatility:['Long Straddle','Long Strangle']};
export default function TemplateTools({legs,strikes,reference,name,onApply,onPreset}:{legs:Row[];strikes:number[];reference:number;name:string;onApply:(definition:Row,name:string,reference:number)=>void;onPreset:(name:string)=>void}){
 const [open,setOpen]=useState(false),[rows,setRows]=useState<Row[]>([]),[offset,setOffset]=useState(0),[next,setNext]=useState<number|null>(null),[reload,setReload]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(''),[savedName,setSavedName]=useState(''),[base,setBase]=useState<number|null>(null),[policy,setPolicy]=useState('selected'),[bias,setBias]=useState('Bullish'),[choice,setChoice]=useState('Long Call'),[editing,setEditing]=useState<Row|null>(null);
 const chosenBase=base!=null&&strikes.includes(base)?base:strikes.length?strikes.reduce((a,b)=>Math.abs(a-reference)<=Math.abs(b-reference)?a:b):0;
 useEffect(()=>{if(!open)return;let active=true;const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);setBusy(true);api(`/api/strategy-templates?include_deleted=true&limit=50&offset=${offset}`,{signal:controller.signal}).then(value=>{if(active){setRows(value.templates||[]);setNext(value.next_offset??null);setError('');}}).catch(()=>{if(active)setError('Saved templates could not be loaded. Use Reload to retry.');}).finally(()=>{if(active)setBusy(false);clearTimeout(timer);});return()=>{active=false;controller.abort();clearTimeout(timer);};},[open,offset,reload]);
 async function mutate(path:string,method:string,body?:Row){setBusy(true);setError('');try{await api(path,{method,...(body?{body:JSON.stringify(body)}:{})});setEditing(null);setReload(v=>v+1);}catch(e){setError((e as {status?:number}).status===409?'The saved version changed or the 100-template limit was reached. Reload, then retry.':'The template was not saved. Check its name and legs, then retry.');}finally{setBusy(false);}}
 async function save(){try{const definition=relativeTemplate(legs,strikes,chosenBase,policy);const label=(savedName||name).trim();if(!label||label.length>80)throw new Error('Give the template a name of up to 80 characters.');await mutate('/api/strategy-templates','POST',{name:label,definition});}catch(e){setError((e as Error).message);}}
 return <details className="research-panel" open={open} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Saved templates & guided strategy setup</summary>{open&&<>
  <Help>Templates store directions, lots and relative strike steps, never prices or old contract IDs. Review current contracts and quotes before any paper trade. Removed templates can be restored.</Help>
  <div className="research-form"><label>Reference strike (choose before applying)<select value={chosenBase} onChange={e=>setBase(Number(e.target.value))}>{strikes.map(strike=><option key={strike} value={strike}>{num(strike,0)}</option>)}</select></label><label>Expiry selection<select value={policy} onChange={e=>setPolicy(e.target.value)}><option value="selected">Use selected expiry each time</option><option value="nearest">Use nearest available expiry</option></select></label><label>Template name<input maxLength={80} value={savedName} placeholder={name} onChange={e=>setSavedName(e.target.value)}/></label></div>
  <div className="research-actions"><button className="btn secondary" disabled={busy} onClick={save}>Save current legs</button><button className="text-btn" disabled={busy} onClick={()=>setReload(v=>v+1)}>Reload saved templates</button></div>
  <div className="research-list">{rows.map(row=><div key={row.id}><span><strong>{row.name}</strong> · {row.definition?.legs?.length||0} legs · revision {row.revision}{row.is_deleted?' · Removed':''}</span><div className="research-actions">{row.is_deleted?<button className="text-btn" disabled={busy} onClick={()=>mutate(`/api/strategy-templates/${row.id}/restore`,'POST',{revision:row.revision})}>Restore</button>:<><button className="btn secondary small-btn" disabled={busy} onClick={()=>{try{onApply(row.definition,row.name,chosenBase);}catch(e){setError((e as Error).message);}}}>Use in builder</button><button className="text-btn" disabled={busy} onClick={()=>setEditing({...row})}>Rename</button><button className="text-btn" disabled={busy} onClick={()=>mutate(`/api/strategy-templates/${row.id}?revision=${row.revision}`,'DELETE')}>Remove</button></>}</div></div>)}</div>
  {editing&&<div className="research-form"><label>New template name<input maxLength={80} value={editing.name} onChange={e=>setEditing({...editing,name:e.target.value})}/></label><div className="research-actions"><button className="btn secondary" disabled={busy} onClick={()=>mutate(`/api/strategy-templates/${editing.id}`,'PATCH',{name:editing.name,definition:editing.definition,revision:editing.revision})}>Save name</button><button className="text-btn" onClick={()=>setEditing(null)}>Cancel</button></div></div>}
  <div className="research-actions"><button className="text-btn" disabled={busy||offset===0} onClick={()=>setOffset(Math.max(0,offset-50))}>Previous</button><button className="text-btn" disabled={busy||next==null} onClick={()=>next!=null&&setOffset(next)}>Next</button></div>
  <h3>Guided setup</h3><div className="research-form"><label>1. Choose a view<select value={bias} onChange={e=>{setBias(e.target.value);setChoice(wizardChoices[e.target.value][0]);}}>{Object.keys(wizardChoices).map(key=><option key={key}>{key}</option>)}</select></label><label>2. Choose a starting structure<select value={choice} onChange={e=>setChoice(e.target.value)}>{wizardChoices[bias].map(key=><option key={key}>{key}</option>)}</select></label></div>
  <Help>Short options can have very large or unlimited risk. These structures are starting points, not recommendations. Step 3: check expiry, every leg and lot quantity, then use the existing Review paper trade button.</Help><button className="btn secondary" onClick={()=>onPreset(choice)}>Load guided structure</button>
  {error&&<p role="alert">{error}</p>}
 </>}</details>;
}
