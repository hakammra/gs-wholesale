// In-memory PostgreSQL only. No Supabase connection or live SQL execution.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {PGlite}=await import(pathToFileURL(resolve(process.env.GS_TEST_PGLITE_MODULE || 'node_modules/.exchange-sql-test/node_modules/@electric-sql/pglite/dist/index.js')).href);
const db=new PGlite();
const sql=async path=>(await readFile(new URL('../'+path,import.meta.url),'utf8')).replace(/^\uFEFF/,'');
const scalar=async(query,args=[])=>Object.values((await db.query(query,args)).rows[0])[0];
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const reject=async(work,pattern)=>{let err;try{await work();}catch(error){err=error;}assert.match(err?.message || 'No rejection',pattern);};
try {
  await db.exec('create role anon; create role authenticated;');
  await db.exec((await sql('supabase/sql/001_wholesale_initial_schema.sql')).replace(/CREATE EXTENSION[^;]+;/g,''));
  await db.exec(`create function is_wholesale_staff() returns boolean language sql as $$ select current_setting('test.access',true) in ('admin','viewer') $$;
    create function is_wholesale_admin() returns boolean language sql as $$ select current_setting('test.access',true)='admin' $$;
    set test.access='admin';`);
  const migration=await sql('supabase/sql/024_reporting_history_read_model.sql');
  await db.exec(migration);await db.exec(migration);
  const closeMigration=await sql('supabase/sql/025_financial_statement_closes.sql');
  await db.exec(closeMigration);await db.exec(closeMigration);
  const verified = {inventory: 480000, transit: 0, receivables: 30000, chequesReceived: 0, supplierAdvances: 0, payables: 0, chequesIssued: 0, customerCredits: 0};
  const close = (balances, revision) => scalar('select to_jsonb(wholesale_save_statement_close_v25($1,$2,$3,$4))',
    ['2025-09-30', balances, 'Verified fixture close', revision]);
  assert.equal((await close(verified, null)).revision, 1);
  assert.equal((await close({...verified, inventory: 485000}, 1)).revision, 2);
  await reject(()=>close(verified, 1), /changed elsewhere/);
  await reject(()=>close({...verified, transit: -20}, 2), /nonnegative/);
  await reject(()=>close({}, 2), /Enter each closing balance/);
  assert.equal(await scalar('select count(*) from wholesale_statement_closes'),1);
  await db.exec(`insert into customers(id,customer_code,business_name,current_receivable) values('${id(1)}','C1','Wholesale only',26250);
    insert into suppliers(id,supplier_code,name,current_payable) values('${id(2)}','S1','Supplier',2000);
    insert into products(id,item_code,name) values('${id(3)}','P1','SSD');
    insert into sales_documents(doc_type,doc_no,customer_id,subtotal,grand_total,status)
      select 'sales_invoice','INV-'||n,'${id(1)}',100,100,'completed' from generate_series(1,1250) n;
    insert into sales_document_items(sales_document_id,product_id,qty,base_qty,unit_price,line_total,unit_cost_snapshot)
      select id,'${id(3)}',1,1,100,100,75 from sales_documents;
    insert into payments(payment_no,payment_type,party_type,party_id,amount,payment_method)
      select 'PAY-'||n,'customer_settlement','customer','${id(1)}',100,'cash' from generate_series(1,1250) n;`);
  const before=await scalar(`select current_receivable from customers where id='${id(1)}'`);
  const opening=await scalar('select wholesale_record_existing_opening_v24($1,$2,$3,$4,$5,$6)',['customer',id(1),9050,null,'Verified opening ledger',true]);
  assert.equal(opening.effective_date,null);
  assert.equal(await scalar(`select current_receivable from customers where id='${id(1)}'`),before,'Registering an included opening never charges again');
  await scalar('select wholesale_record_existing_opening_v24($1,$2,$3,$4,$5,$6)',['customer',id(1),9050,null,'Verified opening ledger',true]);
  assert.equal(await scalar('select count(*) from wholesale_history_openings'),1,'Upsert is idempotent');
  let snapshot=await scalar('select wholesale_reporting_snapshot_v24()');
  assert.equal(snapshot.version,24);assert.equal(snapshot.sales.length,1250);assert.equal(snapshot.payments.length,1250);
  assert.equal(snapshot.sales.every(d=>d.items.length===1),true);
  for(const [key,count] of Object.entries(snapshot.counts))assert.equal(snapshot[key].length,count);
  assert.equal(snapshot.openings.length,1);assert.deepEqual(snapshot.offsets,[],'Works before optional offset workflow is installed');
  await reject(()=>scalar('select wholesale_record_existing_opening_v24($1,$2,$3,$4,$5,$6)',['customer',id(1),100,null,'new debt',false]),/EXISTING opening/);
  await reject(()=>scalar('select wholesale_record_existing_opening_v24($1,$2,$3,$4,$5,$6)',['customer',id(99),100,null,'bad ID',true]),/not found/);
  await db.exec("set test.access='viewer';set role authenticated;");
  snapshot=await scalar('select wholesale_reporting_snapshot_v24()');
  assert.equal(snapshot.sales.length,1250,'Viewer can read complete report');
  assert.equal(await scalar('select count(*) from wholesale_history_openings'),1,'Viewer opening read allowed');
  assert.equal(await scalar('select count(*) from wholesale_statement_closes'),1,'Viewer close read allowed');
  await reject(()=>close(verified, 2),/Administrator PIN/);
  await reject(()=>db.exec('update wholesale_statement_closes set revision=1'),/permission denied/);
  await reject(()=>scalar('select wholesale_record_existing_opening_v24($1,$2,$3,$4,$5,$6)',['customer',id(1),1,null,'viewer',true]),/Administrator PIN/);
  await reject(()=>db.exec('update wholesale_history_openings set amount=1'),/permission denied/);
  await db.exec("set test.access='locked';");
  assert.equal(await scalar('select count(*) from wholesale_history_openings'),0,'Locked session sees no metadata');
  assert.equal(await scalar('select count(*) from wholesale_statement_closes'),0,'Locked session sees no closing balances');
  await reject(()=>scalar('select wholesale_reporting_snapshot_v24()'),/staff PIN required/);
  await db.exec('reset role;set role anon;');
  await reject(()=>scalar('select wholesale_reporting_snapshot_v24()'),/permission denied/);
  await reject(()=>scalar('select count(*) from wholesale_history_openings'),/permission denied/);
  await reject(()=>scalar('select count(*) from wholesale_statement_closes'),/permission denied/);
  await db.exec('reset role;');
  assert.equal(Number(await scalar(`select current_receivable from customers where id='${id(1)}'`)),26250);
  console.log('Reporting SQL passed: complete snapshot, verified openings and closes, concurrent close protection, admin/viewer/locked/anonymous permissions.');
}finally{await db.close();}
