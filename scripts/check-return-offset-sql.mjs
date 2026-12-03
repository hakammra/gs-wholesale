// Isolated PostgreSQL, no live Supabase access. Optional PGlite dependency:
// see scripts/check-pos-exchange-sql.mjs.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {PGlite}=await import(pathToFileURL(resolve(process.env.GS_TEST_PGLITE_MODULE || 'node_modules/.exchange-sql-test/node_modules/@electric-sql/pglite/dist/index.js')).href);
const db=new PGlite();
const sql=async path=>(await readFile(new URL('../'+path,import.meta.url),'utf8')).replace(/^\uFEFF/,'');
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const customer=id(1),product=id(2),replacement=id(3),source=id(4),other=id(5),item=id(6);
const scalar=async query=>Object.values((await db.query(query)).rows[0])[0];
const post=async(key,request)=>(await db.query('select wholesale_post_offset_v23($1,$2) result',[id(key),request])).rows[0].result;
const remove=async invoice=>(await db.query('select wholesale_delete_offset_v23($1) result',[invoice])).rows[0].result;
const reject=async(work,pattern)=>{try{await work();assert.fail('Expected rejection');}catch(error){assert.match(error.message,pattern);}};
const request={customer_id:customer,discount:0,items:[{original_item_id:item,qty:2,damaged:false}],payments:[]};
try{
  await db.exec('create role anon;create role authenticated;');
  await db.exec((await sql('supabase/sql/001_wholesale_initial_schema.sql')).replace(/CREATE EXTENSION[^;]+;/g,''));
  await db.exec(`alter table sales_documents add column receivable_posted boolean default false;
    create function is_wholesale_staff() returns boolean language sql as $$select current_setting('test.access',true) in ('admin','viewer')$$;
    create function is_wholesale_admin() returns boolean language sql as $$select current_setting('test.access',true)='admin'$$;
    create function current_wholesale_staff_id() returns uuid language sql as $$select '${id(90)}'::uuid$$;set test.access='admin';`);
  const numbering=await sql('supabase/sql/018_retail_bridge_numbering_and_pending_cancellation.sql');
  await db.exec(numbering.slice(numbering.indexOf('create or replace function'),numbering.indexOf('-- A canceled')));
  await db.exec(await sql('supabase/sql/020_wholesale_pos_exchanges.sql'));
  await db.exec(await sql('supabase/sql/022_delete_exchange_with_credit_notes.sql'));
  const migration=await sql('supabase/sql/023_return_balance_offset.sql');
  await db.exec(migration);await db.exec(migration);
  await db.exec(`insert into customers(id,customer_code,business_name,current_receivable,unallocated_credit) values('${customer}','C1','Customer',11000,100);
    insert into products(id,item_code,name,weighted_cost_lkr) values('${product}','OLD','Original SSD',4000),('${replacement}','NEW','New SSD',1000);
    insert into stock_balances(product_id,qty_on_hand,qty_available) values('${product}',2,2),('${replacement}',10,10);
    insert into sales_documents(id,doc_type,doc_no,customer_id,doc_date,subtotal,grand_total,paid_amount,balance_due,status)
      values('${source}','sales_invoice','INV-SOURCE','${customer}','2026-09-01',6000,6000,0,6000,'completed'),
      ('${other}','sales_invoice','INV-OTHER','${customer}','2026-10-01',5000,5000,0,5000,'completed');
    insert into sales_document_items(id,sales_document_id,product_id,qty,base_qty,unit_price,line_total,unit_cost_snapshot)
      values('${item}','${source}','${product}',2,2,3000,6000,2000);`);
  const result=await post(20,request);
  assert.equal(result.invoice.grand_total,0);
  assert.equal(result.invoice.paid_amount,0);
  assert.equal(result.invoice.balance_due,0);
  assert.equal(result.invoice.return_offset_amount,6000);
  assert.equal(result.customer_receivable,5000);
  assert.equal(result.customer_credit,100);
  assert.equal(result.offset_applied,6000);
  assert.equal(Number(await scalar(`select balance_due from sales_documents where id='${source}'`)),0);
  assert.equal(Number(await scalar(`select return_credit_applied from sales_documents where id='${source}'`)),6000);
  assert.equal(await scalar('select count(*)::int from payments'),0,'Offset is never a cash receipt or refund');
  assert.deepEqual(await post(20,request),result,'Retry must not deduct the balance twice');
  await db.exec(migration);
  assert.equal(Number(await scalar('select current_receivable from customers')),5000,'Reapplying migration does not change existing allocations');
  await reject(()=>db.exec(`delete from sales_documents where id='${source}'`),/linked return/);
  await reject(()=>db.exec(`update sales_documents set return_credit_applied=0 where id='${source}'`),/Offset workflow/);
  await remove(result.invoice.id);
  assert.equal(Number(await scalar('select current_receivable from customers')),11000);
  assert.equal(Number(await scalar(`select balance_due from sales_documents where id='${source}'`)),6000);
  assert.equal(Number(await scalar(`select weighted_cost_lkr from products where id='${product}'`)),4000);
  assert.equal(await scalar('select count(*)::int from wholesale_return_balance_allocations'),0);
  assert.equal((await remove(result.invoice.id)).already_deleted,true);
  await reject(()=>post(20,request),/exchange was deleted/);

  // Mixed cart with a negative net total. A later cash payment stays recorded
  // when the earlier non-cash offset is undone.
  const mixedRequest={...request,items:[...request.items,{product_id:replacement,qty:1,unit_price:2000,discount:0}]};
  const mixed=await post(21,mixedRequest);
  assert.equal(mixed.invoice.grand_total,2000);
  assert.equal(mixed.invoice.paid_amount,2000);
  assert.equal(mixed.invoice.return_offset_amount,4000);
  assert.equal(mixed.customer_receivable,7000);
  await db.exec(`update sales_documents set paid_amount=paid_amount+1000,balance_due=balance_due-1000 where id='${source}';
    update customers set current_receivable=current_receivable-1000 where id='${customer}';
    insert into payments(payment_no,payment_type,party_type,party_id,amount,payment_method,sales_doc_id)
      values('LATER-PAYMENT','sales_receipt','customer','${customer}',1000,'cash','${source}');`);
  await remove(mixed.invoice.id);
  assert.equal(Number(await scalar('select current_receivable from customers')),10000);
  assert.equal(Number(await scalar(`select paid_amount from sales_documents where id='${source}'`)),1000);
  assert.equal(await scalar('select count(*)::int from payments'),1);

  // Credit in excess of the remaining due is retained separately, not hidden
  // in a negative receivable or recorded as a payment.
  await db.exec(`update sales_documents set paid_amount=5000,balance_due=1000 where id='${source}';
    update sales_documents set paid_amount=2000,balance_due=3000 where id='${other}';
    update customers set current_receivable=4000 where id='${customer}';`);
  const split=await post(27,request);
  assert.equal(split.offset_applied,4000);
  assert.equal(await scalar('select count(*)::int from wholesale_return_balance_allocations'),2);
  assert.equal(split.customer_credit,2100);
  await remove(split.invoice.id);
  assert.equal(Number(await scalar('select current_receivable from customers')),4000);
  assert.equal(Number(await scalar('select unallocated_credit from customers')),100);
  await db.exec(`update sales_documents set paid_amount=5000,balance_due=1000 where id='${source}';
    update sales_documents set paid_amount=5000,balance_due=0 where id='${other}';
    update customers set current_receivable=1000 where id='${customer}';`);
  const excess=await post(22,{...request,items:[{...request.items[0],damaged:true}]});
  assert.equal(excess.customer_receivable,0);
  assert.equal(excess.customer_credit,5100);
  assert.equal(excess.credit_added,5000);
  assert.equal(excess.invoice.return_credit_added,5000);
  assert.equal(Number(await scalar(`select qty_damaged from stock_balances where product_id='${product}'`)),2);
  await db.exec(`update customers set unallocated_credit=0 where id='${customer}'`);
  await reject(()=>remove(excess.invoice.id),/already been used/);
  assert.equal(Number(await scalar(`select qty_damaged from stock_balances where product_id='${product}'`)),2,'Failed reversal rolls back inventory');
  await db.exec(`update customers set unallocated_credit=5100 where id='${customer}'`);
  await remove(excess.invoice.id);
  assert.equal(Number(await scalar('select current_receivable from customers')),1000);
  assert.equal(Number(await scalar('select unallocated_credit from customers')),100);
  assert.equal(Number(await scalar(`select qty_damaged from stock_balances where product_id='${product}'`)),0);
  await reject(()=>post(23,{...request,payments:[{method:'cash',amount:1}]}),/Payments must equal/);
  await reject(()=>post(24,{...request,items:[...request.items,{product_id:replacement,qty:1,unit_price:6000,discount:0}]}),/Offset is available only/);
  await reject(()=>db.query('select wholesale_post_exchange_v20($1,$2)',[id(25),request]),/Select returns and replacement/);
  const ordinary=(await db.query('select wholesale_post_exchange_v20($1,$2) result',[id(28),{...mixedRequest,
    items:[...request.items,{product_id:replacement,qty:1,unit_price:7000,discount:0}],payments:[{method:'cash',amount:1000}]}])).rows[0].result;
  await db.query('select wholesale_delete_exchange_v22($1)',[ordinary.invoice.id]);
  assert.equal(Number(await scalar('select current_receivable from customers')),1000,'Ordinary exchange/delete is unchanged after Offset migration');
  await db.exec("set test.access='viewer'");
  await reject(()=>post(26,request),/Administrator PIN/);
  await reject(()=>remove(excess.invoice.id),/Administrator PIN/);
  console.log('Offset PostgreSQL checks passed: return-only/mixed carts, invoice balance allocation, no cashflow, excess credit, stock/WAC, later cash preservation, safe deletion, retries, schema rerun and permissions.');
}catch(error){console.error(error.message,error.detail || '',error.where || '');process.exitCode=1;}finally{await db.close();}
