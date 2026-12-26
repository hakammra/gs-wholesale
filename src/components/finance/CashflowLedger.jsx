import React,{useMemo,useState,useEffect} from 'react';
import {useReportingData} from '../../context/ReportingContext';
import {useBusiness} from '../../context/BusinessContext';
import {useAuth} from '../../context/AuthContext';
import {cashLedger,label} from '../../lib/wholesaleFinance';
import {REPORT_PRESETS,reportRange,reportDateKey} from '../../lib/reportData';
import {formatCurrency,formatDate} from '../../lib/formatters';
import {downloadReportPdf,downloadReportCsv,printReport} from '../../lib/reportExports';
import FinanceTable from './FinanceTable';
import DocumentPreview from './DocumentPreview';
import OpeningForm from './OpeningForm';

const columns=[{key:'date',label:'Date',type:'date'},{key:'reference',label:'Reference'},{key:'type',label:'Type'},{key:'party',label:'Party'},{key:'accountLabel',label:'Payment / account'},{key:'amount',label:'Amount',type:'currency'},{key:'periodBalance',label:'Period balance',type:'currency'},{key:'status',label:'Status'}];
const direct=p=>['operational_expense','expense','direct_income','other_income'].includes(p.payment_type) && !p.sales_doc_id && !p.purchase_id && !p.purchase_doc_id && !p.transit_shipment_id && !p.landed_cost_id && !p.order_id;
export default function CashflowLedger({onIncome,onExpense,onDelete}) {
  const {data,loading,error,refresh}=useReportingData(),{companySettings={}}=useBusiness(),{isAdmin}=useAuth();
  const [preset,setPreset]=useState('this_month'),[start,setStart]=useState(reportDateKey().slice(0,7)+'-01'),[end,setEnd]=useState(reportDateKey());
  const [account,setAccount]=useState('all'),[search,setSearch]=useState(''),[page,setPage]=useState(0),[historyOpen,setHistoryOpen]=useState(false),[historyPage,setHistoryPage]=useState(0),[preview,setPreview]=useState(null);
  const range=reportRange(preset,start,end),invalid=!range.end || (preset==='custom' && !range.start) || (range.start && range.start>range.end);
  const ledger=useMemo(()=>cashLedger(data || {},{account,range}),[data,account,range.start,range.end]);
  const accounts=[['all','All payment accounts'],['cash','Cash'],['bank','Bank'],['card','Card'],['other','Other'],['cheque','Pending cheques'],['credit','Credit / non-cash'],...(data?.accounts || []).map(a=>['bank:'+a.id,a.account_name || a.name || 'Bank account'])];
  useEffect(()=>{setPage(0);setHistoryPage(0);},[preset,start,end,account,search]);
  const report={title:'Cashflow',monthHeadings:true,fileName:'cashflow-'+(range.start || 'start')+'-to-'+range.end,period:(range.start?formatDate(range.start):'Since start')+' to '+formatDate(range.end),note:'Period balance starts at zero for the selected period/account. Pending cheques and credit have zero cash effect. Internal transfers are excluded from overall cash-in/out totals.',stats:[['Cash in',ledger.inflow],['Cash out',ledger.outflow],['Period balance',ledger.periodBalance]],columns,rows:ledger.rows};
  const visible=ledger.rows.filter(r=>!search || [r.reference,r.party,r.type,r.accountLabel].some(v=>String(v || '').toLowerCase().includes(search.toLowerCase())));
  const ready=Boolean(data) && !loading && !error && !invalid;
  const historyRows=[...ledger.allRows,...[...ledger.openings].reverse().map(o=>({id:'opening:'+o.id,row_kind:'opening',date:o.effective_date,reference:'Brought forward',type:'Opening Balance',accountLabel:label(o.party_key.split(':')[0]),amount:Number(o.amount),balance:o.balance,status:'Verified'}))];
  const accountHistory={...report,title:'Payment-account History — '+(accounts.find(a=>a[0]===account)?.[1] || account),fileName:'payment-account-history',period:'Complete history',note:'All-time cash balance, including prior pages and verified opening metadata. Unknown opening dates stay unknown. Credit and pending instruments are not cash.',stats:[['All-time cash balance',ledger.balance]],columns:columns.map(c=>c.key==='periodBalance'?{key:'balance',label:'Balance after',type:'currency'}:c),rows:historyRows};
  const safePage=Math.min(page,Math.max(0,Math.ceil(visible.length/50)-1)),safeHistoryPage=Math.min(historyPage,Math.max(0,Math.ceil(historyRows.length/50)-1));
  const actions=(exported,valid=ready)=><div className="finance-actions"><button className="secondary-button small-button" disabled={!valid} onClick={()=>printReport(exported,companySettings.business_name)}>Print</button><button className="secondary-button small-button" disabled={!valid} onClick={()=>downloadReportCsv(exported)}>CSV</button><button className="primary-button small-button" disabled={!valid} onClick={()=>downloadReportPdf(exported,companySettings.business_name)}>PDF</button></div>;
  return <section className="finance-cashflow"><div className="finance-heading"><h3>Cashflow & Payment History</h3><div className="finance-actions">{isAdmin && <><button className="success-button" onClick={onIncome}>+ Inflow</button><button className="secondary-button" onClick={onExpense}>+ Expense</button></>}<button className="secondary-button" disabled={loading} onClick={refresh}>{loading?'Loading…':'Refresh'}</button></div></div>
    <div className="panel-card"><div className="reports-range-presets">{REPORT_PRESETS.map(([key,title])=><button key={key} className={'secondary-button small-button '+(preset===key?'active':'')} onClick={()=>setPreset(key)}>{title}</button>)}</div>
      {preset==='custom' && <div className="reports-custom-range"><label>From<input type="date" value={start} onChange={e=>setStart(e.target.value)}/></label><label>To<input type="date" value={end} onChange={e=>setEnd(e.target.value)}/></label></div>}
      <div className="finance-filters"><label>Payment account<select aria-label="Payment account" value={account} onChange={e=>setAccount(e.target.value)}>{accounts.map(([key,title])=><option key={key} value={key}>{title}</option>)}</select></label><label>Search<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Reference or party…"/></label><button className="secondary-button" disabled={!data || Boolean(error)} onClick={()=>setHistoryOpen(true)}>Account history</button></div>
      {error && <p role="alert" className="amount-out">{error}</p>}{invalid && <p role="alert" className="amount-out">Choose a valid date range.</p>}
      {!data && !error && <p>Loading complete payment history…</p>}
      {data && !error && !invalid && <><div className="report-summary-grid" style={{'--report-stat-count':3}}>{report.stats.map(([title,value])=><div key={title}><small>{title}</small><strong>{formatCurrency(value)}</strong></div>)}</div><div className="finance-heading"><p className="reports-cost-note">{report.note}</p>{actions(report)}</div><FinanceTable report={{...report,rows:visible}} page={safePage} onPage={setPage} monthHeadings onView={setPreview}/></>}
    </div>
    {historyOpen && <div className="modal-overlay finance-history-overlay"><div className="modal-box finance-history-modal" role="dialog" aria-label="Payment-account history"><div className="modal-header"><h3>{accountHistory.title}</h3><button className="modal-close" onClick={()=>setHistoryOpen(false)}>×</button></div><div className="modal-body"><div className="finance-heading"><strong>All-time cash balance: {formatCurrency(ledger.balance)}</strong><div className="finance-actions">{['cash','bank','card','other'].includes(account) || account.startsWith('bank:') ? <OpeningForm kind="payment_account" id={account} onSaved={refresh}/> : null}{actions(accountHistory,Boolean(data) && !loading && !error)}</div></div><p className="reports-cost-note">{accountHistory.note}</p><FinanceTable report={accountHistory} page={safeHistoryPage} onPage={setHistoryPage} monthHeadings onView={setPreview}/></div></div></div>}
    {preview && <DocumentPreview raw={data} reference={preview} companyName={companySettings.business_name} onClose={()=>setPreview(null)} extraActions={isAdmin && preview.kind==='payment' && direct((data?.payments || []).find(p=>p.id===preview.id) || {}) ? <button className="secondary-button" onClick={async()=>{if(await onDelete(data.payments.find(p=>p.id===preview.id))){setPreview(null);await refresh();}}}>Delete direct entry</button>:null}/>}
  </section>;
}
