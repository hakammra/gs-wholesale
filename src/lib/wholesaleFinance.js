import {inReportRange, reportDateKey, salesProfitData} from './reportData.js';
import {classifyPayment, recordsMoney} from './financialCategories.js';

export const amount=value=>Number.isFinite(Number(value)) ? Number(value) : 0;
export const round=value=>(Math.sign(amount(value))*Math.round((Math.abs(amount(value))+Number.EPSILON)*100)/100) || 0;
export const label=value=>String(value || '').replaceAll('_',' ').replace(/\b\w/g,c=>c.toUpperCase());
export const day=value=>value ? reportDateKey(value) : '';
const live=d=>!['draft','preparing','cancelled','void','voided'].includes(d.status);
const date=d=>d.doc_date || d.receipt_date || d.shipping_date || d.created_at;
const order=(a,b)=>String(a.date || '').localeCompare(String(b.date || '')) || String(a.created_at || '').localeCompare(String(b.created_at || '')) || String(a.id).localeCompare(String(b.id));
const CASH_METHODS=new Set(['cash','bank','card','cheque','other']);
const OUT=new Set(['transit_purchase_payment','purchase_payment','supplier_payment','supplier_advance','operational_expense','expense','customer_refund']);
const CUSTOMER_SETTLEMENTS=new Set(['customer_settlement','customer_payment']);
const SUPPLIER_SETTLEMENTS=new Set(['supplier_payment']);

export function financeData(raw={}) {
  const data={...raw};
  for(const key of ['sales','purchases','shipments','payments','allocations','cheques','products','customers','suppliers','stock','movements','accounts','openings','offsets','groups','landedCosts'])data[key]=raw[key] || [];
  const products=new Map(data.products.map(p=>[p.id,p]));
  data.sales=data.sales.map(d=>({...d,customer_name:data.customers.find(c=>c.id===d.customer_id)?.business_name || 'Customer',items:(d.items || []).map(i=>({...i,product_name:products.get(i.product_id)?.name || i.product_name || 'Product',item_code:products.get(i.product_id)?.item_code || ''}))}));
  return data;
}
export function paymentCheque(data,p) {return data.cheques.find(c=>(p.cheque_id && c.id===p.cheque_id) || (p.id && c.payment_id===p.id));}
export function partyName(data,p) {
  return p.party_type==='customer' ? data.customers.find(c=>c.id===p.party_id)?.business_name || 'Customer'
    : p.party_type==='supplier' ? data.suppliers.find(s=>s.id===p.party_id)?.name || 'Supplier'
    : p.payee_name || p.payer_name || p.party_name || p.reference || 'Other';
}
export function initialSalesPayments(data,doc) {
  return data.payments.filter(p=>p.sales_doc_id===doc.id && ['sales_receipt','customer_advance'].includes(p.payment_type)
    && day(p.payment_date || p.created_at)===day(date(doc)) && CASH_METHODS.has(p.payment_method));
}
function earlierSalePayments(data,doc) {
  return data.payments.filter(p=>p.sales_doc_id===doc.id && ['customer_advance','sales_receipt'].includes(p.payment_type) && CASH_METHODS.has(p.payment_method) && day(p.payment_date || p.created_at)<day(date(doc)));
}
export function saleSplits(data,doc) {
  if(doc.doc_type==='credit_note') return [{method:'return_credit',amount:-Math.abs(amount(doc.grand_total)),tone:'credit'}];
  const lines=initialSalesPayments(data,doc).map(p=>({id:p.id,method:p.payment_method,amount:amount(p.amount),tone:'payment'}));
  const balanceCredit=data.payments.filter(p=>p.sales_doc_id===doc.id && p.payment_type==='sales_receipt' && p.payment_method==='customer_credit' && day(p.payment_date || p.created_at)===day(date(doc))).reduce((s,p)=>s+amount(p.amount),0);
  if(balanceCredit>0)lines.push({method:'customer_credit',amount:round(balanceCredit),tone:'credit'});
  // Relinked reservation deposits keep their original payment date. They are
  // applied credit on invoice day, not a second receipt of cash.
  const advances=earlierSalePayments(data,doc);
  if(advances.length)lines.push({method:'advance_applied',amount:round(advances.reduce((s,p)=>s+amount(p.amount),0)),tone:'credit'});
  const credit=Math.min(amount(doc.grand_total),amount(doc.exchange_return_total));
  if(credit>0)lines.push({method:'return_credit',amount:credit,tone:'credit'});
  const unpaid=round(amount(doc.grand_total)-lines.reduce((sum,line)=>sum+line.amount,0));
  if(unpaid>0)lines.push({method:/\bCOD\b|Cash on Delivery/i.test(doc.notes || '') || doc.is_cod ? 'cod' : 'credit',amount:unpaid,tone:'credit'});
  return lines;
}
export function purchaseOutstanding(data,doc) {
  const initial=purchaseSplits(data,doc).filter(p=>p.method==='credit').reduce((s,p)=>s+p.amount,0);
  const applied=new Map();
  for(const p of data.payments.filter(p=>SUPPLIER_SETTLEMENTS.has(p.payment_type) && p.party_id===doc.supplier_id)) {
    const allocated=data.allocations.filter(a=>a.payment_id===p.id && a.purchase_receipt_id===doc.id).reduce((s,a)=>s+amount(a.allocated_amount),0);
    const linked=doc.kind==='purchase' ? p.purchase_id===doc.id : p.transit_shipment_id===doc.id;
    if(allocated>0 || linked)applied.set(p.id,allocated || amount(p.amount));
  }
  return round(Math.max(0,initial-[...applied.values()].reduce((s,n)=>s+n,0)));
}
function directPurchase(data,purchase) {
  const shipment=data.shipments.find(s=>s.id===purchase.transit_shipment_id);
  return !shipment || /direct purchase companion/i.test(shipment.notes || '') || /direct purchase document/i.test(purchase.notes || '');
}
export function purchaseDocuments(data) {
  const received=data.purchases.filter(p=>p.is_fully_received!==false);
  return [...received.map(p=>({...p,reference:p.grn_no,kind:'purchase',date:p.receipt_date || p.created_at,total:amount(p.total_landed_lkr)})),
    ...data.shipments.filter(s=>live(s) && !/direct purchase companion/i.test(s.notes || '') && !received.some(p=>p.transit_shipment_id===s.id)).map(s=>({...s,reference:s.shipment_no,kind:'transit',date:s.shipping_date || s.created_at,total:amount(s.goods_amount_paid_lkr ?? amount(s.foreign_items_subtotal)*amount(s.exchange_rate_snapshot))}))];
}
export function purchaseSplits(data,doc) {
  const receipts=data.purchases.filter(p=>p.is_fully_received!==false && p.transit_shipment_id===doc.transit_shipment_id);
  const lines=data.payments.filter(p=>CASH_METHODS.has(p.payment_method) && ['purchase_payment','transit_purchase_payment','operational_expense','expense'].includes(p.payment_type)).flatMap(p=>{
    if(doc.kind==='transit')return p.transit_shipment_id===doc.id && p.payment_type==='transit_purchase_payment' ? [{method:p.payment_method,amount:amount(p.amount),tone:'payment'}] : [];
    const allocated=data.allocations.filter(a=>a.payment_id===p.id && a.purchase_receipt_id===doc.id).reduce((s,a)=>s+amount(a.allocated_amount),0);
    const linked=p.purchase_id===doc.id || doc.transit_shipment_id && p.transit_shipment_id===doc.transit_shipment_id && p.payment_type==='transit_purchase_payment' && receipts.length===1;
    // A shipment payment is unambiguous only with a sole receipt or an exact
    // allocation. Never repeat the whole payment on multiple partial receipts.
    return allocated>0 || linked ? [{method:p.payment_method,amount:allocated || amount(p.amount),tone:'payment'}] : [];
  });
  if(amount(doc.advance_applied_lkr)>0)lines.push({method:'advance_applied',amount:amount(doc.advance_applied_lkr),tone:'credit'});
  const remaining=round(doc.total-lines.reduce((sum,line)=>sum+line.amount,0));
  if(remaining>0)lines.push({method:'credit',amount:remaining,tone:'credit'});
  return lines;
}
export function buildPartyHistory(raw,kind,id) {
  const data=financeData(raw),customer=kind==='customer';
  const profile=(customer ? data.customers : data.suppliers).find(p=>p.id===id);
  if(!profile)return {rows:[],closing:0,recorded:0,difference:0,profile:null};
  const rows=[],bundled=new Set();
  const push=row=>rows.push({...row,date:row.date || null,created_at:row.created_at || '',splits:row.splits || []});
  if(customer) {
    const roots=new Set(data.sales.filter(d=>live(d) && d.customer_id===id && d.wholesale_exchange_id && d.doc_type==='sales_invoice').map(d=>d.wholesale_exchange_id));
    for(const doc of data.sales.filter(d=>d.customer_id===id && live(d) && d.doc_type!=='quotation')) {
      if(doc.doc_type==='credit_note' && roots.has(doc.wholesale_exchange_id))continue;
      const invoice=['sales_invoice','credit_note'].includes(doc.doc_type);
      const postedReservation=doc.doc_type==='sales_order' && doc.receivable_posted===true;
      const payments=initialSalesPayments(data,doc);
      payments.forEach(p=>bundled.add(p.id));
      const cash=payments.reduce((sum,p)=>sum+amount(p.amount),0);
      const total=invoice || postedReservation ? amount(doc.grand_total)-(doc.doc_type==='sales_invoice' ? amount(doc.exchange_return_total) : 0) : 0;
      const prepaid=doc.doc_type==='sales_invoice' ? earlierSalePayments(data,doc).reduce((s,p)=>s+amount(p.amount),0) : 0;
      const splits=invoice || postedReservation ? saleSplits(data,doc) : payments.map(p=>({method:p.payment_method,amount:amount(p.amount),tone:'payment'}));
      if(amount(doc.return_offset_amount)>0)splits.push({method:'balance_offset',amount:amount(doc.return_offset_amount),tone:'credit'});
      push({id:'sale:'+doc.id,date:date(doc),created_at:doc.created_at,type:doc.return_offset_amount>0 ? 'Return Offset' : label(doc.doc_type),reference:doc.doc_no,
        splits,amount:total,delta:invoice || postedReservation ? round(total-cash-prepaid) : 0,status:doc.payment_status || doc.status,view:{kind:'sale',id:doc.id}});
    }
  } else {
    for(const shipment of data.shipments.filter(s=>s.supplier_id===id && live(s) && !/direct purchase companion/i.test(s.notes || ''))) {
      const payments=data.payments.filter(p=>p.transit_shipment_id===shipment.id && p.payment_type==='transit_purchase_payment' && p.party_type==='supplier' && p.party_id===id && CASH_METHODS.has(p.payment_method));
      payments.forEach(p=>bundled.add(p.id));
      const total=amount(shipment.goods_amount_paid_lkr ?? amount(shipment.foreign_items_subtotal)*amount(shipment.exchange_rate_snapshot));
      const paid=payments.reduce((s,p)=>s+amount(p.amount),0);
      const splits=payments.map(p=>({method:p.payment_method,amount:amount(p.amount),tone:'payment'}));
      if(total>paid)splits.push({method:'credit',amount:round(total-paid),tone:'credit'});
      push({id:'transit:'+shipment.id,date:date(shipment),created_at:shipment.created_at,type:'Transit goods',reference:shipment.shipment_no,amount:total,delta:round(total-paid),splits,status:shipment.status,view:{kind:'transit',id:shipment.id}});
    }
    for(const doc of data.purchases.filter(p=>p.supplier_id===id && p.is_fully_received!==false)) {
      const direct=directPurchase(data,doc);
      const payments=data.payments.filter(p=>p.purchase_id===doc.id && p.payment_type==='purchase_payment' && p.party_type==='supplier' && p.party_id===id && CASH_METHODS.has(p.payment_method));
      payments.forEach(p=>bundled.add(p.id));
      const total=direct ? amount(doc.total_landed_lkr) : 0;
      const paid=payments.reduce((s,p)=>s+amount(p.amount),0);
      const splits=payments.map(p=>({method:p.payment_method,amount:amount(p.amount),tone:'payment'}));
      if(total>paid)splits.push({method:'credit',amount:round(total-paid),tone:'credit'});
      push({id:'purchase:'+doc.id,date:date(doc),created_at:doc.created_at,type:direct ? 'Purchase' : 'Goods arrived',reference:doc.grn_no,amount:total,delta:round(total-paid),splits,status:doc.is_fully_received ? 'Received' : 'Draft',view:{kind:'purchase',id:doc.id}});
    }
  }
  for(const p of data.payments.filter(p=>p.party_type===kind && p.party_id===id && !bundled.has(p.id))) {
    const refund=customer ? p.payment_type==='customer_refund' : p.payment_type==='supplier_refund';
    const monetary=CASH_METHODS.has(p.payment_method);
    const linked=customer && data.sales.find(d=>d.id===p.sales_doc_id);
    // Wholesale holds reservation deposits separately from receivables. The
    // invoice applies them once when issued; they do not settle older debt.
    const deposit=customer && (p.payment_type==='customer_advance' || p.payment_type==='sales_receipt' && linked && day(p.payment_date || p.created_at)<day(date(linked)));
    push({id:'payment:'+p.id,date:p.payment_date || p.created_at,created_at:p.created_at,type:label(p.payment_type),reference:p.payment_no,
      amount:amount(p.amount),delta:monetary && !deposit ? (refund ? amount(p.amount) : -amount(p.amount)) : 0,
      splits:[{method:p.payment_method,amount:amount(p.amount),tone:monetary ? 'payment' : 'credit'}],status:paymentCheque(data,p)?.status || 'Recorded',view:{kind:'payment',id:p.id}});
  }
  for(const cheque of data.cheques.filter(c=>c.party_type===kind && c.party_id===id && c.status==='returned')) {
    push({id:'bounce:'+cheque.id,date:cheque.return_date || null,type:'Cheque returned',reference:cheque.cheque_no,
      amount:amount(cheque.amount),delta:amount(cheque.amount),splits:[{method:'debt_reopened',amount:amount(cheque.amount),tone:'credit'}],status:'Returned',view:{kind:'payment',id:cheque.payment_id}});
  }
  for(const opening of data.openings.filter(o=>o.party_type===kind && o.party_key===id))push({id:'opening:'+opening.id,row_kind:'opening',date:opening.effective_date,type:'Opening Balance',reference:'Brought forward',amount:amount(opening.amount),delta:amount(opening.amount),status:'Verified',splits:[]});
  const chronological=rows.sort((a,b)=>(a.row_kind==='opening' ? 0 : 1)-(b.row_kind==='opening' ? 0 : 1) || order(a,b));
  let balance=0;
  for(const row of chronological){balance=round(balance+row.delta);row.balance=balance;row.paymentText=row.splits.map(p=>`${label(p.method)}: ${round(p.amount).toFixed(2)}`).join(' | ');}
  const recorded=customer ? round(amount(profile.current_receivable)-amount(profile.unallocated_credit)) : round(amount(profile.current_payable)-amount(profile.current_advance_balance));
  return {profile,rows:[...chronological].reverse(),closing:balance,recorded,difference:round(recorded-balance),opening:round(chronological.filter(r=>r.row_kind==='opening').reduce((s,r)=>s+r.delta,0))};
}

export function cashLedger(raw,{account='all',range={start:'',end:'9999-12-31'}}={}) {
  const data=financeData(raw);
  const rows=data.payments.map(p=>{
    const cheque=paymentCheque(data,p),method=p.payment_method;
    const cleared=cheque?.status==='cleared' || Boolean(cheque?.cleared_date);
    const realized=CASH_METHODS.has(method) && (method!=='cheque' || cleared);
    const accountKey=method==='cheque' ? (cleared ? cheque.deposit_bank_account_id ? 'bank:'+cheque.deposit_bank_account_id : 'bank' : 'cheque')
      : p.bank_account_id ? 'bank:'+p.bank_account_id : CASH_METHODS.has(method) ? method : 'credit';
    const transfer=p.internal_transfer===true || Boolean(p.transfer_id) || ['transfer_in','transfer_out','account_transfer'].includes(p.payment_type);
    const out=OUT.has(p.payment_type) || p.payment_type==='transfer_out';
    return {id:p.id,date:method==='cheque' && cleared ? cheque.cleared_date || null : p.payment_date || p.created_at,created_at:p.created_at,
      reference:p.payment_no || p.reference,type:label(p.payment_type),party:partyName(data,p),method,account:accountKey,
      accountLabel:method==='cheque' ? 'Cheque / '+(cleared?'Bank':'Pending') : accountKey.startsWith('bank:') ? 'Bank / '+(data.accounts.find(a=>'bank:'+a.id===accountKey)?.account_name || 'Bank account') : label(method),
      amount:amount(p.amount)*(out ? -1 : 1),delta:realized ? amount(p.amount)*(out ? -1 : 1) : 0,transfer,
      status:method==='cheque' && cleared ? 'Cleared' : cheque?.status || (realized ? 'Recorded' : 'Non-cash'),payment:p,view:{kind:'payment',id:p.id}};
  }).flatMap(row=>{
    const cheque=paymentCheque(data,row.payment);
    return row.method==='cheque' && cheque?.cleared_date && cheque.status==='returned' && cheque.return_date ? [row,{...row,id:row.id+':returned',date:cheque.return_date,type:'Cheque returned',amount:-row.amount,delta:-row.delta,status:'Returned'}] : [row];
  }).filter(r=>account==='all' || r.account===account || (account==='bank' && r.account.startsWith('bank:'))).sort(order);
  const bankOpenings=data.accounts.filter(a=>amount(a.opening_balance)!==0 && !data.openings.some(o=>o.party_type==='payment_account' && o.party_key==='bank:'+a.id)).map(a=>({id:'bank:'+a.id,party_type:'payment_account',party_key:'bank:'+a.id,amount:amount(a.opening_balance),effective_date:null,source_note:'Recorded bank account opening'}));
  const openings=[...data.openings,...bankOpenings].filter(o=>o.party_type==='payment_account' && (account==='all' || o.party_key===account || (account==='bank' && o.party_key.startsWith('bank:'))));
  let allTime=round(openings.reduce((s,o)=>s+amount(o.amount),0)),period=0;
  let openingBalance=0;
  for(const opening of openings){openingBalance=round(openingBalance+amount(opening.amount));opening.balance=openingBalance;}
  for(const row of rows){allTime=round(allTime+row.delta);row.balance=allTime;if(inReportRange(row.date,range)){period=round(period+row.delta);row.periodBalance=period;}}
  const selected=rows.filter(r=>inReportRange(r.date,range));
  return {rows:[...selected].reverse(),allRows:[...rows].reverse(),openings,
    inflow:round(selected.filter(r=>!r.transfer && r.delta>0).reduce((s,r)=>s+r.delta,0)),
    outflow:round(-selected.filter(r=>!r.transfer && r.delta<0).reduce((s,r)=>s+r.delta,0)),periodBalance:period,balance:allTime};
}

export function damageRows(raw) {
  const data=financeData(raw),rows=[];
  const add=(id,date,reference,productId,qty,cost,type,expense=true)=>rows.push({id,date,reference,productId,code:data.products.find(p=>p.id===productId)?.item_code || '-',product:data.products.find(p=>p.id===productId)?.name || 'Product',quantity:Math.abs(amount(qty)),unitCost:cost==null ? null : amount(cost),cost:cost==null ? null : round(Math.abs(amount(qty))*amount(cost)),expense:expense ? cost==null ? null : round(Math.abs(amount(qty))*amount(cost)) : 0,type});
  for(const m of data.movements) {
    if(m.reference_doc_type==='inventory_damage')add(m.id,m.created_at,m.reference_doc_no,m.product_id,m.qty_change,m.unit_cost_snapshot,'Stock damage');
    if(m.movement_type==='sales_return_damaged' && (!m.reference_doc_id || data.sales.some(d=>d.id===m.reference_doc_id && live(d))))add(m.id,m.created_at,m.reference_doc_no,m.product_id,m.qty_change,m.unit_cost_snapshot,'Damaged return');
    if(m.movement_type==='damaged_receipt' && (!m.reference_doc_id || data.purchases.some(d=>d.id===m.reference_doc_id && d.is_fully_received!==false)))add(m.id,m.created_at,m.reference_doc_no,m.product_id,m.qty_change,m.unit_cost_snapshot,'Damaged arrival');
  }
  for(const purchase of data.purchases.filter(p=>p.is_fully_received!==false))for(const item of purchase.items || [])if(amount(item.damaged_qty)>0 && !data.movements.some(m=>m.movement_type==='damaged_receipt' && m.product_id===item.product_id && m.reference_doc_id===purchase.id))add('receipt:'+item.id,purchase.receipt_date,purchase.grn_no,item.product_id,item.damaged_qty,item.final_landed_unit_cost_lkr,'Damaged arrival');
  for(const doc of data.sales.filter(d=>d.doc_type==='sales_invoice' && live(d)))for(const item of doc.items || [])if(/warranty replacement/i.test(item.notes || ''))add('warranty:'+item.id,date(doc),doc.doc_no,item.product_id,item.qty,item.unit_cost_snapshot,'Warranty (in COGS)',false);
  return rows;
}

const col=(key,label,type)=>({key,label,type});
const money=(key,title)=>col(key,title,'currency');
const sum=(rows,key)=>round(rows.reduce((s,r)=>s+amount(r[key]),0));
const hasUnknown=(rows,key)=>rows.some(r=>r[key]==null);
const aggregate=(rows,key)=>[...rows.reduce((map,row)=>{const value=row[key];const entry=map.get(value)||{[key]:value,party:row.party,amount:0,count:0};entry.amount=round(entry.amount+amount(row.amount));entry.count++;map.set(value,entry);return map;},new Map()).values()];
export const REPORT_MENU=[
  ['profit_loss','Monthly Profit & Loss','Finance'],['sales_profit','Profit & Margin','Sales'],['sales_detail','Sales Cost Detail','Sales'],
  ['payment_types','Payment Types','Sales'],['payment_customers','Payment Types by Customers','Sales'],['customer_settlements','Customer Balance Payments','Sales'],
  ['sales_customers','Sales by Customers','Sales'],['invoices','Invoice List','Sales'],['unpaid_sales','Unpaid Sales','Sales'],
  ['purchase_methods','Purchase Payment Types','Purchases'],['purchase_suppliers','Purchase Payment Types by Suppliers','Purchases'],['supplier_settlements','Purchase Balance Payments','Purchases'],
  ['supplier_money','Supplier Money Paid by Type','Purchases'],['purchased_products','Purchased Products','Purchases'],['purchase_invoices','Purchase Invoice List','Purchases'],['unpaid_purchases','Unpaid Purchases','Purchases'],
  ['damage','Damaged Items / Loss','Inventory'],['inventory','Inventory Valuation','Inventory'],['stock_movement','Stock Movement','Inventory'],
  ['transactions','Transaction History','Finance'],['cashflow','Realized Cash Flow','Finance'],['aging','Receivables','Sales'],['delivery','COD Invoices','Operations']
];

export function buildWholesaleReport(raw,type,range,filters={}) {
  const data=financeData(raw),customer=filters.customer || '',supplier=filters.supplier || '',method=filters.method || '';
  const selected=d=>inReportRange(date(d),range),saleDocs=data.sales.filter(d=>live(d) && ['sales_invoice','credit_note'].includes(d.doc_type) && selected(d) && (!customer || d.customer_id===customer));
  const profit=salesProfitData(saleDocs,data.products,range),purchases=purchaseDocuments(data).filter(d=>inReportRange(d.date,range) && (!supplier || d.supplier_id===supplier));
  const result={title:REPORT_MENU.find(r=>r[0]===type)?.[1] || 'Report',fileName:type,rows:[],columns:[],stats:[],note:'Currency: LKR. Complete recorded history; no inferred openings.'};
  const make=(rows,columns,stats,note)=>({...result,rows,columns,stats,note:note || result.note});
  const paymentRows=saleDocs.flatMap(d=>saleSplits(data,d).filter(p=>!method || p.method===method).map((p,i)=>({id:d.id+':'+i,date:date(d),reference:d.doc_no,partyId:d.customer_id || 'unassigned',party:d.customer_name,methodKey:p.method,method:label(p.method),amount:p.amount,status:d.payment_status})));
  const purchaseRows=purchases.flatMap(d=>purchaseSplits(data,d).filter(p=>!method || p.method===method).map((p,i)=>({id:d.id+':'+i,date:d.date,reference:d.reference,partyId:d.supplier_id,party:data.suppliers.find(s=>s.id===d.supplier_id)?.name || 'Supplier',methodKey:p.method,method:label(p.method),amount:p.amount})));
  const paymentColumns=[col('date','Date','date'),col('reference','Reference'),col('party','Party'),col('method','Payment / credit'),money('amount','Amount')];
  if(type==='sales_profit' || type==='sales_detail') {
    const cols=[col('code','Code'),col('product','Product'),col('soldQty','Quantity','number'),money('cost','Saved cost'),money('revenue','Net sales'),money('profit','Profit'),col('margin','Margin','percent')];
    const report=make(type==='sales_profit' ? profit.rows : profit.details,type==='sales_profit' ? cols : [col('date','Date','date'),col('reference','Invoice'),col('customer','Customer'),...cols],
      [['Net sales',profit.revenue],['Sale-time cost',profit.cost],['Gross profit',profit.profit]],profit.missingCosts ? 'Some sale costs were not recorded; cost/profit are incomplete.' : 'Original sale/return cost snapshots only; current WAC is never substituted.'+(profit.zeroCosts?' '+profit.zeroCosts+' line(s) have a saved cost of zero.':''));
    report.totals={cost:profit.cost,revenue:profit.revenue,profit:profit.profit,soldQty:sum(profit.rows,'soldQty')};return report;
  }
  if(['payment_types','payment_customers','purchase_methods','purchase_suppliers'].includes(type)) {
    const rows=type.startsWith('purchase') ? purchaseRows : paymentRows;
    if(type==='payment_types' || type==='purchase_methods')return make(aggregate(rows,'method'),[col('method','Payment / credit'),col('count','Entries','number'),money('amount','Allocated')],[['Allocated',sum(rows,'amount')]],'Document-date allocation. Credit is unpaid at issue, not cash. Later settlements are reported separately on their payment dates.');
    const methods=[...new Set(rows.map(r=>r.methodKey))].sort();
    const pivot=[...rows.reduce((map,row)=>{const entry=map.get(row.partyId) || {id:row.partyId,party:row.party,total:0};entry[row.methodKey]=round(amount(entry[row.methodKey])+row.amount);entry.total=round(entry.total+row.amount);map.set(row.partyId,entry);return map;},new Map()).values()];
    for(const row of pivot)for(const key of methods)row[key] ??= 0;
    const report=make(pivot,[col('party',type==='payment_customers'?'Customer':'Supplier'),...methods.map(key=>money(key,label(key))),money('total','Allocated total')],[['Allocated',sum(rows,'amount')]],'Document-date allocation by party. Credit, applied advances and return credits are non-cash. Cheques are instruments, not cleared cash. Later settlements are separate payment-date transactions.');
    report.totals={...Object.fromEntries(methods.map(key=>[key,sum(pivot,key)])),total:sum(pivot,'total')};return report;
  }
  if(['customer_settlements','supplier_settlements','supplier_money'].includes(type)) {
    if(type==='supplier_money') {
      const payments=cashLedger(data,{range}).rows.filter(r=>r.payment.party_type==='supplier' && (!supplier || r.payment.party_id===supplier) && (!method || r.method===method) && r.delta!==0 && !r.transfer);
      const rows=[...payments.reduce((map,r)=>{const entry=map.get(r.method) || {method:label(r.method),count:0,paid:0,refunded:0,net:0};entry.count++;if(r.delta<0)entry.paid=round(entry.paid-r.delta);else entry.refunded=round(entry.refunded+r.delta);entry.net=round(entry.paid-entry.refunded);map.set(r.method,entry);return map;},new Map()).values()];
      return make(rows,[col('method','Payment type'),col('count','Entries','number'),money('paid','Paid'),money('refunded','Refunds received'),money('net','Net paid')],[['Money paid',sum(rows,'paid')],['Refunds received',sum(rows,'refunded')],['Net paid',sum(rows,'net')]],'Actual supplier cash/bank/card movements, advances and settlements. Cheques use clearance dates. Credit and internal transfers are excluded.');
    }
    const sales=type==='customer_settlements';
    const rows=data.payments.filter(p=>inReportRange(p.payment_date || p.created_at,range) && (!method || p.payment_method===method)
      && (sales ? CUSTOMER_SETTLEMENTS.has(p.payment_type) && (!customer || p.party_id===customer) : p.party_type==='supplier' && (!supplier || p.party_id===supplier) && (type==='supplier_money' || SUPPLIER_SETTLEMENTS.has(p.payment_type))))
      .map(p=>({id:p.id,date:p.payment_date || p.created_at,reference:p.payment_no,party:partyName(data,p),method:label(p.payment_method),amount:amount(p.amount)*(p.payment_type==='supplier_refund' ? -1 : 1)}));
    return make(rows,paymentColumns,[['Payment total',sum(rows,'amount')]],'Payment-date receipts/settlements only. These are not additional sales or purchases. Pending cheques are payment instruments, not cleared cash.');
  }
  if(['invoices','unpaid_sales','delivery','aging','sales_customers'].includes(type)) {
    let rows=saleDocs.filter(d=>type==='invoices' || d.doc_type==='sales_invoice').map(d=>({id:d.id,date:date(d),reference:d.doc_no,type:label(d.doc_type),party:d.customer_name,amount:amount(d.grand_total),paid:amount(d.paid_amount),balance:amount(d.balance_due),status:d.payment_status || d.status,view:{kind:'sale',id:d.id}}));
    if(type==='unpaid_sales' || type==='aging')rows=rows.filter(r=>r.balance>0);
    if(type==='delivery')rows=rows.filter(r=>{const d=data.sales.find(d=>d.id===r.id);return /\bCOD\b|Cash on Delivery/i.test(d.notes || '') || d.is_cod;});
    if(type==='sales_customers') {rows=aggregate(saleDocs.map(d=>({partyId:d.customer_id || 'unassigned',party:d.customer_name,amount:amount(d.grand_total)})),'partyId');return make(rows,[col('party','Customer'),col('count','Documents','number'),money('amount','Net sales')],[['Net sales',sum(rows,'amount')]]);}
    return make(rows,[col('date','Date','date'),col('reference','Invoice'),col('type','Type'),col('party','Customer'),money('amount','Document value'),money('paid','Settled incl. credits'),money('balance','Current due'),col('status','Status')],
      [['Document value',sum(rows,'amount')],['Current due',sum(rows,'balance')]],'Selected document dates; balances are current, not historical period-closing receivables. Invoice List includes signed credit notes. Credits in settled amounts are not cash.');
  }
  if(['purchase_invoices','unpaid_purchases'].includes(type)) {
    let rows=purchases.map(d=>({id:d.id,date:d.date,reference:d.reference,party:data.suppliers.find(s=>s.id===d.supplier_id)?.name || 'Supplier',amount:d.total,
      balance:purchaseOutstanding(data,d),status:label(d.status || 'Received'),view:{kind:d.kind==='transit' ? 'transit' : 'purchase',id:d.id}}));
    if(type==='unpaid_purchases')rows=rows.filter(r=>r.balance>0);
    return make(rows,[col('date','Date','date'),col('reference','Document'),col('party','Supplier'),money('amount','Value'),money('balance','Unallocated / unpaid'),col('status','Status')],[['Value',sum(rows,'amount')],['Unallocated / unpaid',sum(rows,'balance')]],'Received purchases and unreceived transit goods, counted once. Unlinked supplier settlements are not guessed onto invoices.');
  }
  if(type==='purchased_products') {
    const rows=data.purchases.filter(d=>d.is_fully_received!==false && selected(d) && (!supplier || d.supplier_id===supplier)).flatMap(d=>(d.items || []).map(i=>({id:i.id,date:date(d),reference:d.grn_no,product:data.products.find(p=>p.id===i.product_id)?.name || 'Product',quantity:amount(i.received_sellable_qty)+amount(i.damaged_qty),unitCost:amount(i.final_landed_unit_cost_lkr),amount:round((amount(i.received_sellable_qty)+amount(i.damaged_qty))*amount(i.final_landed_unit_cost_lkr))})));
    return make(rows,[col('date','Date','date'),col('reference','Purchase'),col('product','Product'),col('quantity','Qty incl. damage','number'),money('unitCost','Landed unit cost'),money('amount','Value')],[['Purchase value',sum(rows,'amount')]]);
  }
  const damages=damageRows(data).filter(r=>inReportRange(r.date,range));
  if(type==='damage')return make(damages,[col('date','Date','date'),col('reference','Reference'),col('product','Product'),col('type','Type'),col('quantity','Qty','number'),money('unitCost','Saved unit cost'),money('cost','Damaged value'),money('expense','Additional P&L loss')],
    [['Damaged units',sum(damages,'quantity'),'number'],['Additional loss',hasUnknown(damages,'expense') ? null : sum(damages,'expense')]],'Damage at recorded event costs. Warranty replacement costs already in COGS are shown but not expensed twice. No automatic expense payment is created.');
  if(type==='profit_loss') {
    const expenses=data.payments.filter(p=>classifyPayment(p)==='expense' && recordsMoney(p) && inReportRange(p.payment_date || p.created_at,range));
    const expenseTotal=sum(expenses,'amount'),damage=hasUnknown(damages,'expense') ? null : sum(damages,'expense');
    const otherIncome=sum(data.payments.filter(p=>classifyPayment(p)==='other_income' && recordsMoney(p) && inReportRange(p.payment_date || p.created_at,range)),'amount');
    const net=profit.profit==null || damage==null ? null : round(profit.profit+otherIncome-expenseTotal-damage);
    return make([{line:'Net sales after returns',amount:profit.revenue},{line:'Cost at sale',amount:profit.cost},{line:'Gross profit',amount:profit.profit},{line:'Other recorded income',amount:otherIncome},{line:'Recorded operating expenses',amount:expenseTotal},{line:'Additional damaged-stock loss',amount:damage},{line:'Net recorded profit / loss',amount:net}],
      [col('line','Line'),money('amount','LKR')],[['Net sales',profit.revenue],['Gross profit',profit.profit],['Expenses + damage',damage==null ? null : expenseTotal+damage],['Net profit / loss',net]],
      'Recorded P&L: sale-date saved COGS and expense/damage record dates. Purchases, capital, loan funding and capitalized freight are not operating expenses. Do not post the same damage again as a cash expense. Missing costs make profit incomplete.'+(profit.zeroCosts?' '+profit.zeroCosts+' line(s) have a saved cost of zero.':''));
  }
  if(type==='stock_movement') {
    const rows=data.movements.filter(m=>inReportRange(m.created_at,range)).map(m=>({id:m.id,date:m.created_at,reference:m.reference_doc_no,product:data.products.find(p=>p.id===m.product_id)?.name || 'Product',type:label(m.movement_type),quantity:amount(m.qty_change),unitCost:m.unit_cost_snapshot==null ? null : amount(m.unit_cost_snapshot),balance:amount(m.balance_after)}));
    return make(rows,[col('date','Date','date'),col('reference','Reference'),col('product','Product'),col('type','Movement'),col('quantity','Qty change','number'),money('unitCost','Saved cost'),col('balance','Recorded balance','number')],[['Recorded movements',rows.length,'number']],'Persisted movements only; legacy workflows may not have written a complete movement audit. Missing history is not invented.');
  }
  if(type==='inventory') {
    const rows=data.products.map(p=>{const s=data.stock.find(s=>s.product_id===p.id)||{};return {id:p.id,product:p.name,quantity:amount(s.qty_on_hand),damaged:amount(s.qty_damaged),unitCost:amount(p.weighted_cost_lkr),amount:round(amount(s.qty_on_hand)*amount(p.weighted_cost_lkr))};});
    return {...make(rows,[col('product','Product'),col('quantity','On hand','number'),col('damaged','Damaged','number'),money('unitCost','Current WAC'),money('amount','Sellable value')],[['Current sellable value',sum(rows,'amount')]],'Current snapshot only. This is not a historical damage-expense valuation.'),isSnapshot:true};
  }
  const ledger=cashLedger(data,{range,account:filters.account || 'all'});
  let rows=ledger.rows.filter(r=>(!method || r.method===method) && (!customer || r.payment.party_type==='customer' && r.payment.party_id===customer) && (!supplier || r.payment.party_type==='supplier' && r.payment.party_id===supplier));
  if(type==='transactions')rows=[...rows,...saleDocs.filter(()=>!supplier).flatMap(d=>saleSplits(data,d).filter(s=>s.tone==='credit' && (!method || s.method===method)).map((s,i)=>({id:d.id+':credit:'+i,date:date(d),reference:d.doc_no,party:d.customer_name,type:'Non-cash sales allocation',accountLabel:label(s.method),amount:s.amount,periodBalance:null,status:'Non-cash',view:{kind:'sale',id:d.id}}))),
    ...purchases.filter(()=>!customer).flatMap(d=>purchaseSplits(data,d).filter(s=>s.tone==='credit' && (!method || s.method===method)).map((s,i)=>({id:d.id+':credit:'+i,date:d.date,reference:d.reference,party:data.suppliers.find(p=>p.id===d.supplier_id)?.name || 'Supplier',type:'Non-cash purchase allocation',accountLabel:label(s.method),amount:-s.amount,periodBalance:null,status:'Non-cash',view:{kind:d.kind,id:d.id}})))].sort((a,b)=>-order(a,b));
  const filteredPayments=rows.filter(r=>r.payment);
  return make(rows,[col('date','Date','date'),col('reference','Reference'),col('type','Type'),col('party','Party'),col('accountLabel','Payment / account'),money('amount','Amount'),money('periodBalance','Period balance'),col('status','Status')],
    [['Cash in',sum(filteredPayments.filter(r=>!r.transfer && r.delta>0),'delta')],['Cash out',-sum(filteredPayments.filter(r=>!r.transfer && r.delta<0),'delta')],['Account period balance',ledger.periodBalance]],'Actual payment-date cash; cheques on clearing dates. Credit activity is not cash. Transfers affect accounts but not overall cash-in/out totals. Search hides rows without changing the running balance.');
}

export function partyHistoryReport(history,kind) {
  return {title:(history.profile?.business_name || history.profile?.name || label(kind))+' - Transaction History',fileName:kind+'-history',period:'Complete history',note:history.difference ? 'Balance difference: '+history.difference.toFixed(2) : 'Complete recorded history. Verified openings are included once; an unknown opening date is retained.',
    stats:[['Verified opening',history.opening],['History closing balance',history.closing],['Recorded net balance',history.recorded]],
    columns:[col('date','Date','date'),col('type','Type'),col('reference','Reference'),col('paymentText','Payment / credit'),money('amount','Amount'),money('balance','Balance after'),col('status','Status')],rows:history.rows};
}
