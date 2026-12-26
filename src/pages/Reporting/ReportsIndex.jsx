import React,{useMemo,useState,useEffect} from 'react';
import {useWorkspaceState} from '../../hooks/useWorkspaceState';
import {useBusiness} from '../../context/BusinessContext';
import {useReportingData} from '../../context/ReportingContext';
import {REPORT_MENU,buildWholesaleReport,financeData,label} from '../../lib/wholesaleFinance';
import {REPORT_PRESETS,reportRange,reportDateKey} from '../../lib/reportData';
import {formatDate} from '../../lib/formatters';
import {downloadReportCsv,downloadReportPdf,printReport} from '../../lib/reportExports';
import FinanceTable,{financeCell} from '../../components/finance/FinanceTable';
import DocumentPreview from '../../components/finance/DocumentPreview';
import FinancialStatements from '../../components/finance/FinancialStatements';

const reportMenu = [['statements', 'Financial Statements', 'Finance'], ...REPORT_MENU];

export default function ReportsIndex() {
  const {companySettings={}}=useBusiness();
  const {data,loading,error,refresh}=useReportingData();
  const [chosen,setChosen]=useWorkspaceState('reports:reportType','profit_loss');
  const type=reportMenu.some(r=>r[0]===chosen)?chosen:'profit_loss';
  const [menuSearch,setMenuSearch]=useState(''),[rowSearch,setRowSearch]=useState('');
  const [preset,setPreset]=useWorkspaceState('reports:preset','this_month');
  const [start,setStart]=useWorkspaceState('reports:customStart',reportDateKey().slice(0,7)+'-01');
  const [end,setEnd]=useWorkspaceState('reports:customEnd',reportDateKey());
  const [customer,setCustomer]=useState(''),[supplier,setSupplier]=useState(''),[method,setMethod]=useState(''),[page,setPage]=useState(0),[preview,setPreview]=useState(null);
  const range=reportRange(preset,start,end),invalid=!range.end || (preset==='custom' && !range.start) || (range.start && range.start>range.end);
  const customerFilter=['sales_profit','sales_detail','payment_types','payment_customers','customer_settlements','sales_customers','invoices','unpaid_sales','aging','delivery'].includes(type);
  const supplierFilter=type.startsWith('purchase_') || ['supplier_settlements','supplier_money','purchased_products','unpaid_purchases'].includes(type);
  const methodFilter=['payment_types','payment_customers','customer_settlements','purchase_methods','purchase_suppliers','supplier_settlements','supplier_money'].includes(type);
  const report=useMemo(()=>type==='statements' ? {rows:[],columns:[]} : buildWholesaleReport(data || {},type,range,{customer:customerFilter?customer:'',supplier:supplierFilter?supplier:'',method:methodFilter?method:''}),[data,type,range.start,range.end,customer,supplier,method,customerFilter,supplierFilter,methodFilter]);
  const normalized=useMemo(()=>financeData(data || {}),[data]);
  useEffect(()=>{setPage(0);},[type,preset,start,end,customer,supplier,method,rowSearch]);
  const searched=useMemo(()=>rowSearch.trim()?report.rows.filter(r=>report.columns.some(c=>String(r[c.key] ?? '').toLowerCase().includes(rowSearch.trim().toLowerCase()))):report.rows,[report,rowSearch]);
  const period=report.isSnapshot?'Current snapshot - '+formatDate(reportDateKey()):(range.start?formatDate(range.start):'Since start')+' to '+formatDate(range.end);
  const exported={...report,period,monthHeadings:['transactions','cashflow'].includes(type),fileName:type+'-'+(report.isSnapshot?reportDateKey():(range.start || 'start')+'-to-'+range.end)};
  const ready=Boolean(data) && !error && !loading && (report.isSnapshot || !invalid);
  const menu=reportMenu.filter(r=>r.slice(1).join(' ').toLowerCase().includes(menuSearch.toLowerCase()));
  const safePage=Math.min(page,Math.max(0,Math.ceil(searched.length/50)-1));
  return <div className="reports-page finance-reports">
    <div className="reports-page-intro"><h3>Reports & Export</h3><p>Sales, settlements, costs and stock losses from Wholesale records.</p></div>
    <div className="finance-report-layout">
      <aside className="panel-card finance-report-menu"><label>Find a report<input type="search" placeholder="Profit, credit, damage…" value={menuSearch} onChange={e=>setMenuSearch(e.target.value)}/></label>
        {['Finance','Sales','Purchases','Inventory','Operations'].map(category=>{const entries=menu.filter(r=>r[2]===category);return entries.length>0 && <div key={category}><h4>{category}</h4>{entries.map(([key,title])=><button key={key} className={'report-selector '+(type===key?'active':'')} aria-pressed={type===key} onClick={()=>{setChosen(key);setPreview(null);}}>{title}</button>)}</div>;})}
        {!menu.length && <p>No matching reports.</p>}
      </aside>
      <div className="finance-report-content">
        {type==='statements' ? <FinancialStatements data={data} loading={loading} error={error} refresh={refresh} companyName={companySettings.business_name}/> : <>
        {!report.isSnapshot && <div className="panel-card reports-range-panel"><div className="reports-range-presets">{REPORT_PRESETS.map(([key,title])=><button key={key} className={'secondary-button small-button '+(preset===key?'active':'')} aria-pressed={preset===key} onClick={()=>setPreset(key)}>{title}</button>)}</div>
          {preset==='custom' && <div className="reports-custom-range"><label>From<input type="date" value={start} onChange={e=>setStart(e.target.value)}/></label><label>To<input type="date" value={end} onChange={e=>setEnd(e.target.value)}/></label></div>}
          <small className={invalid?'amount-out':'reports-period-label'}>{invalid?'Choose a valid date range.':period}</small></div>}
        <div className="panel-card">
          <div className="finance-heading"><h3>{report.title}</h3><div className="finance-actions"><button className="secondary-button small-button" disabled={loading} onClick={refresh}>{loading?'Loading…':'Refresh'}</button><button className="secondary-button small-button" disabled={!ready} onClick={()=>printReport(exported,companySettings.business_name)}>Print</button><button className="secondary-button small-button" disabled={!ready} onClick={()=>downloadReportCsv(exported)}>CSV</button><button className="primary-button small-button" disabled={!ready} onClick={()=>downloadReportPdf(exported,companySettings.business_name)}>PDF</button></div></div>
          <div className="finance-filters">
            {customerFilter && <label>Customer<select aria-label="Customer" value={customer} onChange={e=>setCustomer(e.target.value)}><option value="">All customers</option>{normalized.customers.map(c=><option key={c.id} value={c.id}>{c.business_name}</option>)}</select></label>}
            {supplierFilter && <label>Supplier<select aria-label="Supplier" value={supplier} onChange={e=>setSupplier(e.target.value)}><option value="">All suppliers</option>{normalized.suppliers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
            {methodFilter && <label>Payment / credit<select aria-label="Payment / credit" value={method} onChange={e=>setMethod(e.target.value)}><option value="">All types</option>{['cash','bank','card','cheque','credit','customer_credit','return_credit','advance_applied','cod','other'].map(m=><option key={m} value={m}>{label(m)}</option>)}</select></label>}
          </div>
          {error && <p role="alert" className="amount-out">{error}</p>}
          {!data && !error && <p>Loading complete reporting history…</p>}
          {data && !error && (report.isSnapshot || !invalid) && <>
            <div className="report-summary-grid" style={{'--report-stat-count':report.stats.length}}>{report.stats.map(([title,value,unit='currency'])=><div key={title}><small>{title}</small><strong>{financeCell(value,unit)}</strong></div>)}</div>
            <p className="reports-cost-note">{report.note}</p>
            <div className="finance-heading"><label className="finance-row-search">Search table<input type="search" value={rowSearch} onChange={e=>setRowSearch(e.target.value)} placeholder="Reference, customer, product…"/></label><small>{searched.length} of {report.rows.length} rows · Totals and exports include every filtered record.</small></div>
            <FinanceTable report={{...report,rows:searched}} page={safePage} onPage={setPage} onView={setPreview} monthHeadings={['transactions','cashflow'].includes(type)}/>
          </>}
        </div></>}
      </div>
    </div>
    {preview && <DocumentPreview raw={data} reference={preview} companyName={companySettings.business_name} onClose={()=>setPreview(null)}/>}
  </div>;
}
