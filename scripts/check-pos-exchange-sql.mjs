// Optional isolated PostgreSQL test. No network/live Supabase access.
// npm install --prefix ./node_modules/.exchange-sql-test --no-save --ignore-scripts --package-lock=false @electric-sql/pglite
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(pathToFileURL(resolve(process.env.GS_TEST_PGLITE_MODULE || 'node_modules/.exchange-sql-test/node_modules/@electric-sql/pglite/dist/index.js')).href);
const db = new PGlite();
const sql = async path => (await readFile(new URL('../' + path, import.meta.url), 'utf8')).replace(/^\uFEFF/, '');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const customer = id(1), otherCustomer = id(2), productA = id(3), productB = id(4), replacement = id(5), source = id(6), itemA = id(7), itemB = id(8);
const scalar = async query => Object.values((await db.query(query)).rows[0])[0];
const post = async (key, request) => (await db.query('select wholesale_post_exchange_v20($1,$2) result', [id(key), request])).rows[0].result;
const candidates = async (who, query = '') => (await db.query('select wholesale_return_candidates_v20($1,$2) result', [who, query])).rows[0].result;
const expectFailure = async (work, pattern) => {
  try { await work(); assert.fail('Expected database rejection'); }
  catch (error) { assert.match(error.message, pattern); }
};
try {
  await db.exec('create role anon; create role authenticated;');
  await db.exec((await sql('supabase/sql/001_wholesale_initial_schema.sql')).replace(/CREATE EXTENSION[^;]+;/g, ''));
  await db.exec(`alter table sales_documents add column receivable_posted boolean default false;
    create function is_wholesale_staff() returns boolean language sql as $$ select current_setting('test.access',true) in ('admin','viewer') $$;
    create function is_wholesale_admin() returns boolean language sql as $$ select current_setting('test.access',true)='admin' $$;
    create function current_wholesale_staff_id() returns uuid language sql as $$ select '${id(90)}'::uuid $$;
    set test.access='admin';`);
  const numbering = await sql('supabase/sql/018_retail_bridge_numbering_and_pending_cancellation.sql');
  await db.exec(numbering.slice(numbering.indexOf('create or replace function'), numbering.indexOf('-- A canceled')));
  await db.exec(await sql('supabase/sql/020_wholesale_pos_exchanges.sql'));
  // Rerunning migrations must be harmless.
  await db.exec(await sql('supabase/sql/020_wholesale_pos_exchanges.sql'));
  await db.exec(`insert into customers(id,customer_code,business_name) values('${customer}','C1','Wholesale customer'),('${otherCustomer}','C2','Other');
    insert into products(id,item_code,name,weighted_cost_lkr) values('${productA}','SSD','Branded SSD',5000),('${productB}','RAM','Memory',3000),('${replacement}','NEW','Replacement',7000);
    insert into stock_balances(product_id,qty_on_hand,qty_available) values('${productA}',2,2),('${productB}',0,0),('${replacement}',10,10);
    insert into sales_documents(id,doc_type,doc_no,customer_id,subtotal,doc_discount_total,grand_total,paid_amount,status,payment_status)
      values('${source}','sales_invoice','INV-ORIGINAL','${customer}',10000,1000,9000,9000,'completed','paid');
    insert into sales_document_items(id,sales_document_id,product_id,qty,base_qty,unit_price,line_total,unit_cost_snapshot)
      values('${itemA}','${source}','${productA}',2,2,3000,6000,2000),('${itemB}','${source}','${productB}',1,1,4000,4000,2500);`);
  const initial = await candidates(customer);
  assert.equal(initial.length, 2);
  assert.equal((await candidates(customer, 'branded'))[0].return_unit_price, 2700);
  assert.equal((await candidates(customer, 'INV-ORIGINAL')).length, 2);
  assert.equal((await candidates(otherCustomer)).length, 0);
  const request = { customer_id: customer, discount: 0, notes: '', items: [
    { original_item_id: itemA, qty: 2, damaged: false }, { original_item_id: itemB, qty: 1, damaged: true },
    { product_id: replacement, qty: 1, unit_price: 10000, discount: 0, warranty: false, notes: '' }
  ], payments: [{ method: 'cash', amount: 1000, reference: '', cheque_details: null }] };
  // Negative totals and stock failures must leave no partial credits/stock.
  await expectFailure(() => post(20, { ...request, items: request.items.slice(0,2).concat({ ...request.items[2], unit_price: 8000 }) }), /zero or more/);
  assert.equal(await scalar('select count(*)::int from wholesale_pos_exchanges'), 0);
  await expectFailure(() => post(21, { ...request, items: request.items.slice(0,2).concat({ ...request.items[2], qty: 11, unit_price: 1000 }), payments: [{method:'cash',amount:2000}] }), /Not enough/);
  assert.equal(await scalar('select count(*)::int from sales_documents'), 1);
  assert.equal(Number(await scalar(`select qty_on_hand from stock_balances where product_id='${productA}'`)), 2);
  const result = await post(22, request);
  assert.equal(result.net_total, 1000);
  assert.equal(result.invoice.grand_total, 10000);
  assert.equal(result.invoice.exchange_return_total, 9000);
  assert.equal(result.invoice.paid_amount, 10000);
  assert.equal(result.invoice.balance_due, 0);
  assert.equal(await scalar('select count(*)::int from sales_documents'), 4);
  assert.equal(Number(await scalar('select sum(amount) from payments')), 1000, 'Only the difference enters cashflow');
  assert.equal(Number(await scalar(`select qty_on_hand from stock_balances where product_id='${productA}'`)), 4);
  assert.equal(Number(await scalar(`select weighted_cost_lkr from products where id='${productA}'`)), 3500, 'WAC receives historical return cost');
  assert.equal(Number(await scalar(`select qty_damaged from stock_balances where product_id='${productB}'`)), 1);
  assert.equal(Number(await scalar(`select qty_on_hand from stock_balances where product_id='${productB}'`)), 0);
  assert.equal(Number(await scalar(`select qty_on_hand from stock_balances where product_id='${replacement}'`)), 9);
  assert.deepEqual(await post(22, request), result, 'Identical retry must not double-post');
  assert.equal(await scalar('select count(*)::int from payments'), 1);
  assert.equal((await candidates(customer)).length, 1, 'Returned original lines disappear; replacement can later be returned');
  await expectFailure(() => post(23, request), /exceeds units/);
  await expectFailure(() => post(22, { ...request, notes: 'Changed' }), /different details/);
  await expectFailure(() => db.exec(`delete from sales_documents where id='${source}'`), /cannot be deleted/);
  await expectFailure(() => db.exec(`update sales_document_items set qty=3 where id='${itemA}'`), /cannot be changed/);
  await expectFailure(() => db.exec(`delete from sales_document_items where id='${itemA}'`), /cannot be changed/);
  await expectFailure(() => db.exec(`insert into sales_document_items(sales_document_id,product_id,qty,base_qty,unit_price,line_total) values('${source}','${productA}',1,1,1,1)`), /cannot be changed/);
  await expectFailure(() => db.exec(`update sales_documents set grand_total=1 where id='${result.invoice.id}'`), /cannot be edited/);
  // Settlements still work on protected invoices.
  await db.exec(`update sales_documents set paid_amount=grand_total,balance_due=0,status='paid',payment_status='paid' where id='${result.invoice.id}'`);
  // Exchange a replacement again, paying by cheque and credit.
  const nextItem = result.invoice.items[0].id;
  const second = await post(24, { customer_id: customer, discount: 0, items: [
    { original_item_id: nextItem, qty: 1, damaged: false }, { product_id: replacement, qty: 1, unit_price: 12000, discount: 0 }
  ], payments: [{method:'cheque',amount:1000,cheque_details:{cheque_no:'TEST',cheque_date:'2026-10-24',bank_name:'Test bank'}},{method:'credit',amount:1000}] });
  assert.equal(second.invoice.balance_due, 1000);
  assert.equal(second.customer_receivable, 1000);
  assert.equal(Number(await scalar('select sum(amount) from cheque_register')), 1000);
  assert.ok(await scalar('select cheque_id from payments where payment_method=\'cheque\''));
  // A zero-value exchange needs neither cash nor a refund, and does not erase
  // existing unpaid debt on the original sale.
  const zero = await post(26, { customer_id: customer, discount: 0, items: [
    {original_item_id: second.invoice.items[0].id,qty:1,damaged:false},
    {product_id:replacement,qty:1,unit_price:12000,discount:0}
  ], payments: [] });
  assert.equal(zero.net_total, 0);
  assert.equal(zero.customer_receivable, 1000);
  assert.equal(zero.invoice.balance_due, 0);
  assert.equal(await scalar('select count(*)::int from payments'), 2);
  await expectFailure(() => post(27, {...request,customer_id:otherCustomer}), /selected customer/);
  await db.exec("set test.access='viewer'");
  assert.ok((await candidates(customer)).length > 0);
  await expectFailure(() => post(25, request), /Administrator PIN/);
  await db.exec("set test.access='locked'");
  await expectFailure(() => candidates(customer), /Staff PIN/);
  console.log('PostgreSQL checks passed: migration rerun, customer search, original discounts, mixed stock conditions, historical WAC, net payments, rollback, retries, duplicate returns, protected history, cheque/credit and access control.');
} catch (error) {
  console.error(error.message, error.detail || '', error.where || '');
  process.exitCode = 1;
} finally { await db.close(); }
