import React, {createContext, useCallback, useContext, useEffect, useRef, useState} from 'react';
import {supabase} from '../lib/supabaseClient';
import {useAuth} from './AuthContext';
import {useBusiness} from './BusinessContext';
import {useWorkspacePageActive} from '../components/layout/WorkspacePages';

export async function loadReportingSnapshot(client) {
  const {data,error}=await client.rpc('wholesale_reporting_snapshot_v24');
  if(error) throw new Error(error.code==='PGRST202' ? 'Run 024_reporting_history_read_model.sql in Wholesale Supabase, then refresh.' : error.message);
  if(data?.version!==24 || !data.counts) throw new Error('Complete reporting data could not be verified.');
  for(const [key,count] of Object.entries(data.counts)) if(!Array.isArray(data[key]) || data[key].length!==count) throw new Error('Incomplete reporting dataset: '+key);
  return data;
}
const Context=createContext(null);
export function ReportingProvider({children}) {
  const {user,activeStaff}=useAuth();
  return <SnapshotProvider key={(user?.id || '')+':'+(activeStaff?.id || '')} user={user} activeStaff={activeStaff}>{children}</SnapshotProvider>;
}
function SnapshotProvider({children,user,activeStaff}) {
  const {syncState}=useBusiness();
  const [data,setData]=useState(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
  const inFlight=useRef(null),hasLoaded=useRef(false),reloadAfter=useRef(false),lastSync=useRef(syncState?.lastSyncedAt);
  const refresh=useCallback(async()=>{
    if(!user || !activeStaff) return;
    if(inFlight.current) return inFlight.current;
    setLoading(true);
    const promise=loadReportingSnapshot(supabase).then(next=>{setData(next);setError('');hasLoaded.current=true;return next;})
      .catch(err=>{setError(err.message);return null;})
      .finally(()=>{inFlight.current=null;if(reloadAfter.current){reloadAfter.current=false;refresh();}else setLoading(false);});
    inFlight.current=promise;return promise;
  },[user?.id,activeStaff?.id]);
  useEffect(()=>{if(lastSync.current===syncState?.lastSyncedAt)return;lastSync.current=syncState?.lastSyncedAt;if(inFlight.current)reloadAfter.current=true;else if(hasLoaded.current)refresh();},[syncState?.lastSyncedAt,refresh]);
  return <Context.Provider value={{data,loading,error,refresh}}>{children}</Context.Provider>;
}
export function useReportingData() {
  const context=useContext(Context);
  const active=useWorkspacePageActive();
  useEffect(()=>{if(active && context)context.refresh();},[active,context?.refresh]);
  if(!context)throw new Error('ReportingProvider is required');
  return context;
}
