import React,{useMemo,useState,useEffect} from 'react';
import {useReportingData} from '../../context/ReportingContext';
import {buildPartyHistory,partyHistoryReport,label} from '../../lib/wholesaleFinance';
import {formatCurrency,formatDate} from '../../lib/formatters';
import {downloadReportPdf,printReport} from '../../lib/reportExports';
import DocumentPreview from './DocumentPreview';
import OpeningForm from './OpeningForm';
export default function PartyHistory({kind,id,companyName}) {
  const {data,loading,error,refresh}=useReportingData();
  const [page,setPage]=useState(0),[preview,setPreview]=useState(null);
  useEffect(()=>{setPage(0);setPreview(null);},[kind,id]);
  const history=useMemo(()=>data ? buildPartyHistory(data,kind,id) : null,[data,kind,id]);
  if(!history)return <div className="panel-card"><p role={error?'alert':undefined}>{error || 'Loading complete history…'}</p><button className="secondary-button" disabled={loading} onClick={refresh}>Refresh</button></div>;
  const report=partyHistoryReport(history,kind),canExport=!loading && !error;
  const safePage=Math.min(page,Math.max(0,Math.ceil(history.rows.length/50)-1));
  const rows=history.rows.slice(safePage*50,safePage*50+50);
  return <section className="panel-card party-history-panel"><div className="finance-heading"><div><h3>Transaction History</h3><small>{history.rows.length} entries · Balance {formatCurrency(history.closing)}</small></div><div className="finance-actions">
    <OpeningForm kind={kind} id={id} onSaved={refresh}/><button className="secondary-button small-button" disabled={!canExport} onClick={()=>printReport(report,companyName)}>Print</button><button className="primary-button small-button" disabled={!canExport} onClick={()=>downloadReportPdf(report,companyName)}>PDF</button><button className="secondary-button small-button" disabled={loading} onClick={refresh}>Refresh</button></div></div>
    {error && <p role="alert" className="amount-out">{error}</p>}{Math.abs(history.difference)>=0.01 && <p className="finance-notice">Balance difference: {formatCurrency(history.difference)}</p>}
    <p className="finance-scroll-hint">Swipe the table to see all columns</p><div className="table-responsive finance-table"><table><thead><tr>{['Date','Type','Reference','Payment / credit','Amount','Balance after','Status','View'].map(s=><th key={s}>{s}</th>)}</tr></thead><tbody>{rows.map(row=><tr key={row.id} className={row.row_kind==='opening' ? 'finance-opening' : ''}>
      <td>{row.date ? formatDate(row.date) : 'Unknown'}</td><td>{row.type}</td><td>{row.reference}</td>
      <td><div className="finance-splits">{row.splits.map((p,i)=><span key={i} className={p.tone==='payment'?'amount-in':'amount-out'}>{label(p.method)} <strong>{formatCurrency(p.amount)}</strong></span>)}{!row.splits.length && '—'}</div></td>
      <td className="mono">{formatCurrency(row.amount)}</td><td className="mono">{formatCurrency(row.balance)}</td><td>{label(row.status)}</td><td>{row.view && <button className="secondary-button small-button" onClick={()=>setPreview(row.view)}>View</button>}</td>
    </tr>)}{!rows.length && <tr><td colSpan="8">No recorded history.</td></tr>}</tbody></table></div>
    <div className="finance-pagination"><button className="secondary-button small-button" disabled={safePage===0} onClick={()=>setPage(safePage-1)}>Previous</button><span>{history.rows.length ? safePage*50+1 : 0}–{Math.min((safePage+1)*50,history.rows.length)} of {history.rows.length}</span><button className="secondary-button small-button" disabled={(safePage+1)*50>=history.rows.length} onClick={()=>setPage(safePage+1)}>Older</button></div>
    {preview && <DocumentPreview raw={data} reference={preview} onClose={()=>setPreview(null)} companyName={companyName}/>}
  </section>;
}
