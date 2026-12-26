import React,{useState,useEffect,useRef} from 'react';
import {financeData,label,amount,partyName} from '../../lib/wholesaleFinance';
import {formatCurrency,formatDate} from '../../lib/formatters';
import {downloadReportPdf,printReport} from '../../lib/reportExports';
import FinanceTable from './FinanceTable';

export default function DocumentPreview({raw,reference,onClose,companyName,extraActions}) {
  const [source,setSource]=useState(null);
  const dialog=useRef(null);
  useEffect(()=>{
    const previous=document.activeElement;
    dialog.current?.focus({preventScroll:true});
    return()=>{if(previous?.isConnected)previous.focus({preventScroll:true});};
  },[]);
  const data=financeData(raw);
  const doc=reference.kind==='sale' ? data.sales.find(d=>d.id===reference.id)
    : reference.kind==='purchase' ? data.purchases.find(d=>d.id===reference.id)
    : reference.kind==='transit' ? data.shipments.find(d=>d.id===reference.id)
    : data.payments.find(d=>d.id===reference.id);
  if(!doc)return <div className="modal-overlay finance-document-overlay"><div className="modal-box"><p>Document not available in this snapshot.</p><button onClick={onClose}>Close</button></div></div>;
  const returns=reference.kind==='sale' && doc.wholesale_exchange_id && doc.doc_type==='sales_invoice'
    ? data.sales.filter(d=>d.doc_type==='credit_note' && d.wholesale_exchange_id===doc.wholesale_exchange_id && d.status!=='cancelled').flatMap(d=>d.items.map(i=>({...i,returnLine:true}))) : [];
  const rows=[...(doc.items || []),...returns].map((item,index)=>{
    const quantity=amount(item.qty ?? item.shipped_qty ?? (amount(item.received_sellable_qty)+amount(item.damaged_qty)));
    const unit=amount(item.unit_price ?? item.final_landed_unit_cost_lkr ?? item.foreign_unit_cost);
    const direction=item.returnLine || doc.doc_type==='credit_note' ? -1 : 1;
    return {
      id:item.id || index,
      product:(item.returnLine?'Return: ':'')+(item.product_name || data.products.find(p=>p.id===item.product_id)?.name || data.groups.find(g=>g.id===item.transit_group_id)?.name || 'Transit group'),
      quantity:quantity*direction,unit,value:amount(item.line_total ?? quantity*unit)*direction
    };
  });
  const value=amount(doc.grand_total ?? doc.total_landed_lkr ?? doc.goods_amount_paid_lkr ?? doc.amount)-(returns.length?amount(doc.exchange_return_total):0);
  const party=reference.kind==='sale' ? 'Customer: '+(data.customers.find(c=>c.id===doc.customer_id)?.business_name || 'Customer')
    : ['purchase','transit'].includes(reference.kind) ? 'Supplier: '+(data.suppliers.find(s=>s.id===doc.supplier_id)?.name || 'Supplier')
    : partyName(data,doc);
  const note=[party,reference.kind==='payment'?[label(doc.payment_type),label(doc.payment_method),doc.reference].filter(Boolean).join(' / '):'',
    amount(doc.doc_discount_total)>0?'Document discount: '+formatCurrency(doc.doc_discount_total):'',doc.notes].filter(Boolean).join(' | ');
  const report={
    title:doc.doc_no || doc.grn_no || doc.shipment_no || doc.payment_no || 'Document',
    fileName:'document-'+doc.id,
    period:formatDate(doc.doc_date || doc.receipt_date || doc.shipping_date || doc.payment_date),
    note,stats:[['Document value',value]],rows,
    columns:[{key:'product',label:'Product'},{key:'quantity',label:'Qty',type:'number'},
      ...(reference.kind==='transit'?[]:[{key:'unit',label:'Unit value',type:'currency'},{key:'value',label:'Line value',type:'currency'}])]
  };
  return <div className="modal-overlay finance-document-overlay" onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();onClose();}}}>
    <div ref={dialog} tabIndex={-1} className="modal-box modal-lg" role="dialog" aria-modal="true" aria-label="Document preview">
      <div className="modal-header"><h3>{report.title}</h3><button className="modal-close" onClick={onClose} aria-label="Close document">×</button></div>
      <div className="modal-body">
        <p>{label(reference.kind)} · {report.period} · {formatCurrency(value)}</p><p>{note}</p>
        {rows.length>0 && <FinanceTable report={report}/>}
        {reference.kind==='payment' && (doc.sales_doc_id || doc.purchase_id || doc.transit_shipment_id) &&
          <button className="secondary-button" onClick={()=>setSource(doc.sales_doc_id?{kind:'sale',id:doc.sales_doc_id}:doc.purchase_id?{kind:'purchase',id:doc.purchase_id}:{kind:'transit',id:doc.transit_shipment_id})}>View source document</button>}
      </div>
      <div className="modal-footer">{extraActions}<button className="secondary-button" onClick={()=>printReport(report,companyName)}>Print</button><button className="primary-button" onClick={()=>downloadReportPdf(report,companyName)}>PDF</button><button className="secondary-button" onClick={onClose}>Close</button></div>
    </div>
    {source && <DocumentPreview raw={raw} reference={source} companyName={companyName} onClose={()=>setSource(null)}/>}
  </div>;
}
