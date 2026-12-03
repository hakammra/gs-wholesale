// Isolated PostgreSQL tests; uses the optional PGlite install described in
// check-pos-exchange-sql.mjs. Never connects to the live business database.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(pathToFileURL(resolve(process.env.GS_TEST_PGLITE_MODULE || 'node_modules/.exchange-sql-test/node_modules/@electric-sql/pglite/dist/index.js')).href);
const db = new PGlite();
const sql = async path => (await readFile(new URL('../'+path,import.meta.url),'utf8')).replace(/^\uFEFF/,'');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const customer=id(1), a=id(2), b=id(3), replacement=id(4), source=id(5), itemA=id(6), itemB=id(7);
const scalar = async query => Object.values((await db.query(query)).rows[0])[0];
const post = async (key, request) => (await db.query('select wholesale_post_exchange_v20($1,$2) result',[id(key),request])).rows[0].result;
const remove = async invoiceId => (await db.query('select wholesale_delete_exchange_v22($1) result',[invoiceId])).rows[0].result;
const reject = async (work, pattern) => {
  try { await work(); assert.fail('Expected rejection'); }
  catch(error) { assert.match(error.message,pattern); }
};
const snapshot = async () => (await db.query(`select
  (select jsonb_agg(to_jsonb(s) order by product_id) from stock_balances s) stock,
  (select jsonb_agg(to_jsonb(d) order by id) from sales_documents d) docs,
  (select jsonb_agg(to_jsonb(p) order by id) from products p) products,
  (select jsonb_agg(to_jsonb(p) order by id) from payments p) payments,
  (select jsonb_agg(to_jsonb(c) order by id) from customers c) customers`)).rows[0];
const request = {customer_id:customer,discount:0,items:[
  {original_item_id:itemA,qty:2,damaged:false},{original_item_id:itemB,qty:1,damaged:true},
  {product_id:replacement,qty:1,unit_price:10000,discount:0}
],payments:[{method:'cash',amount:1000}]};
try {
  await db.exec('create role anon; create role authenticated;');
  await db.exec((await sql('supabase/sql/001_wholesale_initial_schema.sql')).replace(/CREATE EXTENSION[^;]+;/g,''));
  await db.exec(`alter table sales_documents add column receivable_posted boolean default false;
    create function is_wholesale_staff() returns boolean language sql as $$ select current_setting('test.access',true) in ('admin','viewer') $$;
    create function is_wholesale_admin() returns boolean language sql as $$ select current_setting('test.access',true)='admin' $$;
    create function current_wholesale_staff_id() returns uuid language sql as $$ select '${id(90)}'::uuid $$;
    set test.access='admin';`);
  const numbering = await sql('supabase/sql/018_retail_bridge_numbering_and_pending_cancellation.sql');
  await db.exec(numbering.slice(numbering.indexOf('create or replace function'),numbering.indexOf('-- A canceled')));
  await db.exec(await sql('supabase/sql/020_wholesale_pos_exchanges.sql'));
  const migration=await sql('supabase/sql/022_delete_exchange_with_credit_notes.sql');
  await db.exec(migration); await db.exec(migration);
  await db.exec(`insert into customers(id,customer_code,business_name) values('${customer}','C1','Customer');
    insert into products(id,item_code,name,weighted_cost_lkr) values('${a}','SSD','SSD',5000),('${b}','RAM','RAM',3000),('${replacement}','NEW','New SSD',7000);
    insert into stock_balances(product_id,qty_on_hand,qty_available) values('${a}',2,2),('${b}',0,0),('${replacement}',10,10);
    insert into sales_documents(id,doc_type,doc_no,customer_id,subtotal,doc_discount_total,grand_total,paid_amount,status,payment_status)
      values('${source}','sales_invoice','INV-SOURCE','${customer}',10000,1000,9000,9000,'completed','paid');
    insert into sales_document_items(id,sales_document_id,product_id,qty,base_qty,unit_price,line_total,unit_cost_snapshot)
      values('${itemA}','${source}','${a}',2,2,3000,6000,2000),('${itemB}','${source}','${b}',1,1,4000,4000,2500);
    insert into payments(payment_no,payment_type,party_type,party_id,amount,payment_method,sales_doc_id)
      values('PAY-SOURCE','sales_receipt','customer','${customer}',9000,'cash','${source}');`);
  const before=await snapshot();
  const sale=await post(20,request);
  const creditId=await scalar("select id from sales_documents where doc_type='credit_note' limit 1");
  await reject(() => remove(creditId),/not an exchange sale/);
  await reject(() => remove(source),/not an exchange sale/);
  await reject(() => db.exec(`delete from sales_documents where id='${sale.invoice.id}'`),/cannot be deleted independently/);
  await reject(() => db.exec(`delete from sales_document_items where sales_document_id='${sale.invoice.id}'`),/cannot be changed/);
  await db.exec("set test.access='viewer'");
  await reject(() => remove(sale.invoice.id),/Administrator PIN/);
  await db.exec("set test.access='admin'");

  // Safety failures roll back ALL stock/financial changes and leave documents.
  await db.exec(`update stock_balances set qty_on_hand=1,qty_available=1 where product_id='${a}'`);
  const soldSnapshot=await snapshot();
  await reject(() => remove(sale.invoice.id),/Returned stock has since/);
  assert.deepEqual(await snapshot(),soldSnapshot);
  await db.exec(`update stock_balances set qty_on_hand=4,qty_available=4 where product_id='${a}';
    update stock_balances set qty_damaged=0 where product_id='${b}'`);
  await reject(() => remove(sale.invoice.id),/Returned stock has since/);
  await db.exec(`update stock_balances set qty_damaged=1 where product_id='${b}';
    update stock_balances set qty_reserved=3,qty_available=1 where product_id='${a}'`);
  await reject(() => remove(sale.invoice.id),/Returned stock has since/);
  await db.exec(`update stock_balances set qty_reserved=0,qty_available=4 where product_id='${a}'`);

  // Later returns must be deleted newest-first, never cascaded unexpectedly.
  const next=await post(21,{customer_id:customer,discount:0,items:[
    {original_item_id:sale.invoice.items[0].id,qty:1,damaged:false},
    {product_id:replacement,qty:1,unit_price:12000,discount:0}
  ],payments:[{method:'cheque',amount:1000,cheque_details:{cheque_no:'TEST',cheque_date:'2026-12-03',bank_name:'Test bank'}},{method:'credit',amount:1000}]});
  await reject(() => remove(sale.invoice.id),/newer exchange first/);
  // Do not erase a later settlement, including legacy unallocated payments.
  await db.exec(`update sales_documents set paid_amount=paid_amount+500,balance_due=balance_due-500 where id='${next.invoice.id}';
    update customers set current_receivable=500 where id='${customer}'`);
  await reject(() => remove(next.invoice.id),/later settlements/);
  await db.exec(`update sales_documents set paid_amount=paid_amount-500,balance_due=balance_due+500 where id='${next.invoice.id}';
    update customers set current_receivable=1000 where id='${customer}';
    insert into bank_accounts(id,account_name,account_number,bank_name,current_balance) values('${id(60)}','Old bank','123','Test bank',1000);
    update cheque_register set status='cleared',deposit_bank_account_id='${id(60)}';`);
  const removedNext=await remove(next.invoice.id);
  assert.equal(removedNext.credit_notes_deleted,1);
  assert.equal(Number(await scalar('select current_balance from bank_accounts')),0,'Cleared legacy cheque reverses bank balance');
  assert.equal(Number(await scalar('select current_receivable from customers')),0,'Unpaid difference is removed');
  assert.equal(await scalar('select count(*)::int from cheque_register'),0);

  const removed=await remove(sale.invoice.id);
  assert.equal(removed.credit_notes_deleted,2);
  assert.equal(await scalar('select count(*)::int from sales_documents'),1,'Keep only the original source');
  assert.equal(await scalar('select count(*)::int from sales_document_items'),2);
  assert.equal(await scalar('select count(*)::int from payments'),1,'Keep original invoice payment');
  assert.equal(Number(await scalar('select amount from payments')),9000);
  assert.equal(await scalar('select count(*)::int from stock_movements'),0);
  assert.equal(Number(await scalar(`select qty_on_hand from stock_balances where product_id='${a}'`)),2);
  assert.equal(Number(await scalar(`select weighted_cost_lkr from products where id='${a}'`)),5000);
  assert.equal(Number(await scalar(`select qty_damaged from stock_balances where product_id='${b}'`)),0);
  assert.equal(Number(await scalar(`select qty_on_hand from stock_balances where product_id='${replacement}'`)),10);
  const after=await snapshot();
  assert.deepEqual(after.docs,before.docs,'Original customer invoice is unchanged');
  assert.equal((await remove(sale.invoice.id)).already_deleted,true);
  assert.deepEqual(await snapshot(),after,'Repeated delete does not reverse anything twice');
  await reject(() => post(20,request),/exchange was deleted/);
  const returnable=(await db.query('select wholesale_return_candidates_v20($1,\'INV-SOURCE\') result',[customer])).rows[0].result;
  assert.deepEqual(returnable.map(line => Number(line.remaining_qty)).sort(),[1,2]);

  const zero=await post(23,{...request,items:[...request.items.slice(0,2),{product_id:replacement,qty:1,unit_price:9000,discount:0}],payments:[]});
  await remove(zero.invoice.id);
  assert.equal(await scalar('select count(*)::int from payments'),1,'Zero-value exchange needs no payment reversal');
  const warranty=await post(24,{...request,items:[...request.items,{product_id:a,qty:1,unit_price:0,discount:0,warranty:true}]});
  assert.equal(Number(await scalar(`select qty_damaged from stock_balances where product_id='${a}'`)),1);
  await remove(warranty.invoice.id);
  assert.equal(Number(await scalar(`select qty_damaged from stock_balances where product_id='${a}'`)),0,'Undo warranty damage without touching other returns');
  assert.equal(Number(await scalar(`select weighted_cost_lkr from products where id='${a}'`)),5000);

  // Later purchases retain their value when removing a historical return.
  const later=await post(22,request);
  await db.exec(`update stock_balances set qty_on_hand=6,qty_available=6 where product_id='${a}';
    update products set weighted_cost_lkr=5000 where id='${a}'`);
  await remove(later.invoice.id);
  assert.equal(Number(await scalar(`select qty_on_hand from stock_balances where product_id='${a}'`)),4);
  assert.equal(Number(await scalar(`select weighted_cost_lkr from products where id='${a}'`)),6500);
  // Retry results reflect newer inventory rather than an old deletion snapshot.
  await db.exec(`update stock_balances set qty_on_hand=5,qty_available=5 where product_id='${a}'`);
  const retry=await remove(later.invoice.id);
  assert.equal(retry.stock_balances.find(row => row.product_id===a).qty_on_hand,5);
  console.log('Exchange deletion PostgreSQL checks passed: mixed return conditions, stock/WAC, cash/cheque/credit reversal, source preservation, restored return eligibility, dependency/settlement guards, rollback, idempotent delete and no resurrection.');
} catch(error) {
  console.error(error.message,error.detail || '',error.where || '');
  process.exitCode=1;
} finally { await db.close(); }
