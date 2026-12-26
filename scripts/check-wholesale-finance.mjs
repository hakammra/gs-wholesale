import assert from 'node:assert/strict';
import {round,financeData,buildPartyHistory,saleSplits,purchaseSplits,purchaseDocuments,purchaseOutstanding,cashLedger,damageRows,buildWholesaleReport,partyHistoryReport} from '../src/lib/wholesaleFinance.js';
import {reportCsv,buildReportPdf} from '../src/lib/reportExports.js';
import {mkdir,writeFile} from 'node:fs/promises';

const range={start:'2026-09-01',end:'2026-09-30'};
assert.equal(round(-1.005),-1.01);assert.equal(round(1.005),1.01);
const invoice=(id,total,day='2026-09-02',extra={})=>({id,doc_no:'INV-'+id,doc_type:'sales_invoice',status:'completed',customer_id:'c',doc_date:day,created_at:day+'T05:00:00Z',grand_total:total,paid_amount:total,balance_due:0,items:[{id:'i-'+id,product_id:'p',qty:1,base_qty:1,line_total:total,unit_cost_snapshot:3400}],...extra});
const pay=(id,amount,method='cash',extra={})=>({id,payment_no:'PAY-'+id,amount,payment_method:method,payment_type:'sales_receipt',party_type:'customer',party_id:'c',payment_date:'2026-09-02',created_at:'2026-09-02T06:00:00Z',...extra});
const raw={customers:[{id:'c',business_name:'Wholesale Customer',current_receivable:26250}],products:[{id:'p',name:'SSD',weighted_cost_lkr:99999}],sales:[invoice('a',9550),invoice('b',15000)],payments:[pay('a',5000,'cash',{sales_doc_id:'a'}),pay('b',2350,'bank',{sales_doc_id:'b'})],openings:[{id:'o',party_type:'customer',party_key:'c',amount:9050,effective_date:null}]};
let data=financeData(raw),history=buildPartyHistory(data,'customer','c');
assert.equal(history.closing,26250,'9050 + 4550 + 12650 = 26250; no double opening');
assert.equal(history.difference,0);
assert.equal(history.rows.at(-1).date,null,'Unknown opening date remains unknown');
assert.equal(history.rows.find(r=>r.id==='sale:a').delta,4550);
assert.equal(history.rows.at(-1).view,undefined,'Openings never link a document');
assert.equal(buildPartyHistory({...raw,openings:[]},'customer','c').opening,0,'No inferred opening');

const settled={...raw,payments:[...raw.payments,pay('settle',4550,'bank',{payment_type:'customer_settlement',payment_date:'2026-10-02'})]};
assert.deepEqual(saleSplits(financeData(settled),data.sales[0]).map(s=>[s.method,s.amount]),[['cash',5000],['credit',4550]],'Final paid_amount never rewrites the original split');
assert.equal(buildWholesaleReport(settled,'customer_settlements',range).rows.length,0);
assert.equal(buildWholesaleReport(settled,'customer_settlements',{start:'2026-10-01',end:'2026-10-31'}).stats[0][1],4550);
assert.equal(buildWholesaleReport(settled,'sales_profit',range).stats[0][1],24550,'Settlement not additional revenue');
assert.equal(buildWholesaleReport({...raw,sales:[invoice('unitemized',9550,'2026-09-02',{items:[]})]},'sales_profit',range).stats[0][1],9550,'Missing item records do not silently erase sales');
assert.equal(buildWholesaleReport({...raw,sales:[invoice('unitemized',9550,'2026-09-02',{items:[]})]},'sales_profit',range).stats[2][1],null);
assert.equal(buildWholesaleReport(settled,'payment_types',range,{method:'cash'}).stats[0][1],5000);
assert.equal(buildWholesaleReport(settled,'payment_types',range,{method:'credit'}).stats[0][1],17200);
const pivot=buildWholesaleReport(settled,'payment_customers',range);
assert.equal(pivot.rows[0].cash,5000);assert.equal(pivot.rows[0].bank,2350);assert.equal(pivot.rows[0].credit,17200);assert.equal(pivot.totals.total,24550);
assert.equal(buildWholesaleReport({...raw,customers:[...raw.customers,{id:'other',business_name:'Wholesale Customer'}],sales:[...raw.sales,invoice('other',4000,'2026-09-03',{customer_id:'other'})]},'sales_customers',range).rows.length,2,'Same-name customer IDs are not merged');
assert.equal(buildPartyHistory(settled,'customer','c').closing,21700);
const profit=buildWholesaleReport(raw,'sales_profit',range);
assert.equal(profit.stats[1][1],6800);
assert.equal(profit.stats[2][1],17750);
assert.deepEqual(buildWholesaleReport({...raw,products:[{id:'p',weighted_cost_lkr:1}]},'sales_profit',range).stats,profit.stats);

const advanced=financeData({...raw,sales:[invoice('new',10000,'2026-09-08')],payments:[pay('deposit',3000,'cash',{payment_type:'customer_advance',sales_doc_id:'new',payment_date:'2026-09-01'}),pay('new',2000,'bank',{sales_doc_id:'new',payment_date:'2026-09-08'})]});
assert.deepEqual(saleSplits(advanced,advanced.sales[0]).map(s=>[s.method,s.amount]),[['bank',2000],['advance_applied',3000],['credit',5000]]);
assert.equal(buildPartyHistory(advanced,'customer','c').closing,14050,'Deposit is applied once when its invoice is issued');
assert.equal(buildPartyHistory(advanced,'customer','c').rows.at(-2).balance,9050,'Earlier reservation deposit does not settle prior debt');
const heldDeposit={customers:[{id:'c',current_receivable:0}],sales:[invoice('reserve',10000,'2026-09-02',{doc_type:'sales_order',receivable_posted:false})],payments:[pay('deposit',3000,'cash',{payment_type:'customer_advance',sales_doc_id:'reserve'})]};
assert.equal(buildPartyHistory(heldDeposit,'customer','c').closing,0,'Reservation deposit is held for the order, not applied to unrelated receivables');

const returned={...raw,openings:[],sales:[invoice('exchange',10000,'2026-09-02',{wholesale_exchange_id:'x',exchange_return_total:8000}),invoice('cn',-8000,'2026-09-02',{doc_type:'credit_note',wholesale_exchange_id:'x',items:[{product_id:'p',qty:2,line_total:8000,unit_cost_snapshot:2000}]})],payments:[pay('extra',1000,'cash',{sales_doc_id:'exchange'})]};
history=buildPartyHistory(returned,'customer','c');
assert.equal(history.rows.length,1,'Owning exchange and its credit notes grouped once');
assert.equal(history.closing,1000);
assert.equal(buildWholesaleReport(returned,'sales_profit',range).stats[0][1],2000);
assert.equal(buildWholesaleReport(returned,'payment_types',range).stats[0][1],2000,'Return credit allocation offsets the linked credit note');
const offset={...returned,sales:[invoice('offset',0,'2026-09-02',{wholesale_exchange_id:'x',exchange_return_total:8000,return_offset_amount:8000}),returned.sales[1]],payments:[]};
assert.equal(buildPartyHistory(offset,'customer','c').closing,-8000,'Offset is one non-cash movement');
assert.equal(cashLedger(offset,{range}).inflow,0);
const refund={...raw,openings:[],sales:[invoice('sale',10000),invoice('cn',-10000,'2026-09-04',{doc_type:'credit_note'})],payments:[pay('original',10000,'cash',{sales_doc_id:'sale'}),pay('refund',10000,'bank',{payment_type:'customer_refund',payment_date:'2026-09-04'})]};
assert.equal(buildPartyHistory(refund,'customer','c').closing,0);
assert.equal(cashLedger(refund,{range}).periodBalance,0);

const shipment={id:'t',shipment_no:'TRN-1',supplier_id:'s',status:'received',shipping_date:'2026-09-01',goods_amount_paid_lkr:10000};
const receipt={id:'r',grn_no:'GRN-1',supplier_id:'s',transit_shipment_id:'t',receipt_date:'2026-09-10',total_landed_lkr:13000,is_fully_received:true,items:[{id:'ri',product_id:'p',received_sellable_qty:3,damaged_qty:1,final_landed_unit_cost_lkr:3250}]};
const supplier={...raw,openings:[],sales:[],suppliers:[{id:'s',name:'Supplier',current_payable:1500}],shipments:[shipment],purchases:[receipt],payments:[pay('goods',8000,'bank',{payment_type:'transit_purchase_payment',party_type:'supplier',party_id:'s',transit_shipment_id:'t',payment_date:'2026-09-01'}),pay('freight',3000,'cash',{payment_type:'operational_expense',party_type:'payee',party_id:null,purchase_id:'r',transit_shipment_id:'t',landed_cost_id:'l',payment_date:'2026-09-10'}),pay('later',500,'bank',{payment_type:'supplier_payment',party_type:'supplier',party_id:'s',purchase_id:'r',payment_date:'2026-09-20'})]};
data=financeData(supplier);
assert.equal(purchaseDocuments(data).length,1,'Received shipment is not a second purchase');
assert.equal(purchaseDocuments(financeData({...supplier,shipments:[...supplier.shipments,{id:'draft',status:'preparing',goods_amount_paid_lkr:100000}]})).length,1,'Draft transit is not a financial purchase');
assert.deepEqual(purchaseSplits(data,purchaseDocuments(data)[0]).map(s=>[s.method,s.amount]),[['bank',8000],['cash',3000],['credit',2000]]);
assert.equal(purchaseOutstanding(data,purchaseDocuments(data)[0]),1500,'Linked later settlement reduces current unpaid, not original split');
const partials=financeData({...supplier,purchases:[receipt,{...receipt,id:'r2',grn_no:'GRN-2'}],allocations:[{payment_id:'goods',purchase_receipt_id:'r',allocated_amount:4000},{payment_id:'goods',purchase_receipt_id:'r2',allocated_amount:4000}]});
assert.equal(purchaseDocuments(partials).flatMap(d=>purchaseSplits(partials,d)).filter(s=>s.method==='bank').reduce((s,p)=>s+p.amount,0),8000,'Split receipt allocations never duplicate a shipment payment');
assert.equal(buildPartyHistory(data,'supplier','s').closing,1500,'Arrival does not charge goods again');
assert.equal(buildWholesaleReport(supplier,'supplier_settlements',range).stats[0][1],500);
assert.equal(buildWholesaleReport(supplier,'supplier_money',range).stats[2][1],8500,'Supplier money includes goods and settlements, not payee freight');
assert.equal(buildWholesaleReport(supplier,'profit_loss',range).rows.find(r=>r.line==='Recorded operating expenses').amount,0,'Freight capitalized into landed cost, not expensed again');

const damaged={...raw,purchases:[receipt],movements:[{id:'damage',product_id:'p',reference_doc_type:'inventory_damage',movement_type:'stock_adjustment',qty_change:-2,unit_cost_snapshot:3000,created_at:'2026-09-11'},{id:'arrival',product_id:'p',movement_type:'damaged_receipt',reference_doc_id:'r',qty_change:1,unit_cost_snapshot:3250,created_at:'2026-09-10'},{id:'return',product_id:'p',movement_type:'sales_return_damaged',qty_change:1,unit_cost_snapshot:3400,created_at:'2026-09-12'}],sales:[...raw.sales,invoice('warranty',0,'2026-09-13',{items:[{product_id:'p',qty:1,line_total:0,unit_cost_snapshot:2500,notes:'Warranty Replacement'}]})]};
assert.equal(damageRows(damaged).length,4,'Receipt fallback does not duplicate a persisted damaged movement');
assert.equal(buildWholesaleReport(damaged,'damage',range).stats[1][1],12650,'Warranty already in sale COGS, not expensed twice');
assert.equal(buildWholesaleReport({...damaged,movements:[{...damaged.movements[0],unit_cost_snapshot:null}]},'damage',range).stats[1][1],null,'Missing damage cost not replaced by current WAC');

const many={payments:Array.from({length:125},(_,i)=>pay(String(i).padStart(3,'0'),100,'cash',{payment_date:'2026-09-'+String(1+Math.floor(i/5)).padStart(2,'0')})),openings:[{id:'cash',party_type:'payment_account',party_key:'cash',amount:500,effective_date:null}]};
let ledger=cashLedger(many,{account:'cash',range:{start:'2026-09-20',end:'2026-09-30'}});
assert.equal(ledger.balance,13000);
assert.equal(ledger.rows[0].balance,13000);
assert.equal(ledger.rows[0].periodBalance,3000);
assert.equal(ledger.allRows[50].balance,8000,'Older page includes all earlier transactions and opening');
const instruments={payments:[pay('cash',100),pay('credit',900,'credit'),pay('cheque',500,'cheque'),pay('clear',400,'cheque'),pay('transferout',100,'cash',{payment_type:'transfer_out',transfer_id:'tx'}),pay('transferin',100,'bank',{payment_type:'transfer_in',transfer_id:'tx'})],cheques:[{payment_id:'cheque',status:'received'},{payment_id:'clear',status:'cleared',cleared_date:'2026-10-01'}]};
ledger=cashLedger(instruments,{range});
assert.equal(ledger.inflow,100,'No pending cheques, future clearance, credit or internal transfer in cash-in');
assert.equal(ledger.outflow,0);
assert.equal(ledger.periodBalance,100);
assert.equal(cashLedger(instruments,{range:{start:'2026-10-01',end:'2026-10-31'}}).inflow,400);
assert.equal(cashLedger(instruments,{account:'cash',range}).periodBalance,0,'Transfers still affect individual accounts');
const bounced={payments:[pay('bounced',500,'cheque')],cheques:[{id:'q',payment_id:'bounced',party_type:'customer',party_id:'c',amount:500,status:'returned',cleared_date:'2026-09-05',return_date:'2026-10-01'}]};
assert.equal(cashLedger(bounced,{range}).inflow,500,'Historical clearing is preserved after return');
assert.equal(cashLedger(bounced,{range:{start:'2026-10-01',end:'2026-10-31'}}).outflow,500,'Cash reversal uses the actual return date');
assert.equal(cashLedger(bounced).balance,0);

const longHistory=buildPartyHistory({...many,customers:[{id:'c',business_name:'Full History',current_receivable:7500}],openings:[{id:'o',party_type:'customer',party_key:'c',amount:20000,effective_date:null}]},'customer','c');
const exported=partyHistoryReport(longHistory,'customer');
assert.equal(exported.rows.length,126,'All pages exported');
const csv=reportCsv(exported);
assert.ok(csv.includes('PAY-000') && csv.includes('PAY-124') && csv.includes('Brought forward'));
assert.equal(exported.rows[0].balance,7500);
if(process.env.GS_REPORT_ARTIFACT_DIR) {
  await mkdir(process.env.GS_REPORT_ARTIFACT_DIR,{recursive:true});
  for(const [name,report] of [['history',exported],['damage',buildWholesaleReport(damaged,'damage',range)],['profit-loss',buildWholesaleReport(damaged,'profit_loss',range)]]) {
    await writeFile(process.env.GS_REPORT_ARTIFACT_DIR+'/'+name+'.pdf',new Uint8Array(buildReportPdf({...report,period:'September 2026'},'Wholesale Test').output('arraybuffer')));
  }
}
console.log('Finance checks passed: splits, settlements, historical costs, openings, refunds/offsets, transit freight, supplier allocations, damage, 125-row balances, transfers, cheques and complete exports.');
