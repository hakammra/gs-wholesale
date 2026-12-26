import React,{useState} from 'react';
import {useAuth} from '../../context/AuthContext';
import {supabase} from '../../lib/supabaseClient';
export default function OpeningForm({kind,id,onSaved}) {
  const {isAdmin}=useAuth();
  const [open,setOpen]=useState(false),[value,setValue]=useState(''),[date,setDate]=useState(''),[source,setSource]=useState(''),[confirmed,setConfirmed]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  if(!isAdmin)return null;
  const save=async e=>{e.preventDefault();if(busy)return;setBusy(true);try{
    const {error}=await supabase.rpc('wholesale_record_existing_opening_v24',{p_party_type:kind,p_party_key:id,p_amount:Number(value),p_effective_date:date || null,p_source_note:source,p_already_included:confirmed});
    if(error)throw error;setOpen(false);await onSaved();
  }catch(err){setError(err.message);}finally{setBusy(false);}};
  return <><button className="secondary-button small-button" onClick={()=>{setOpen(true);setError('');}}>Opening</button>{open && <div className="modal-overlay finance-opening-overlay"><form className="modal-box" onSubmit={save} role="dialog" aria-label="Record existing opening">
    <div className="modal-header"><h3>Existing Opening</h3><button type="button" className="modal-close" onClick={()=>setOpen(false)}>×</button></div><div className="modal-body">
      <p>History only. This does not add debt, credit or a cash transaction.</p><label>Verified signed amount<input required type="number" step="0.01" value={value} onChange={e=>setValue(e.target.value)}/></label>
      <label>Original date (leave blank if unknown)<input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label><label>Verified source<input required value={source} onChange={e=>setSource(e.target.value)}/></label>
      <label className="finance-checkbox"><input required type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>Already included in the recorded balance — not a new adjustment</label>{error && <p role="alert" className="amount-out">{error}</p>}
    </div><div className="modal-footer"><button type="button" className="secondary-button" onClick={()=>setOpen(false)}>Cancel</button><button className="primary-button" disabled={busy || !confirmed}>{busy?'Saving…':'Record opening'}</button></div>
  </form></div>}</>;
}
