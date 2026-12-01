// Isolated PostgreSQL test, using the optional PGlite install documented in
// scripts/check-pos-exchange-sql.mjs. No live Supabase access or changes.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(pathToFileURL(resolve(process.env.GS_TEST_PGLITE_MODULE || 'node_modules/.exchange-sql-test/node_modules/@electric-sql/pglite/dist/index.js')).href);
const db = new PGlite();
const readSql = async path => (await readFile(new URL('../'+path,import.meta.url),'utf8')).replace(/^\uFEFF/,'');
const insert = async (code = null, id = crypto.randomUUID()) => (await db.query(
  'insert into customers(id,customer_code,business_name) values($1,$2,$3) returning *', [id,code,'New customer'])).rows[0];
const scalar = async query => Object.values((await db.query(query)).rows[0])[0];
const migration = await readSql('supabase/sql/021_unique_customer_codes.sql');
try {
  await db.exec('create role anon; create role authenticated;');
  await db.exec((await readSql('supabase/sql/001_wholesale_initial_schema.sql')).replace(/CREATE EXTENSION[^;]+;/g,''));
  await insert('CUST-001'); await insert('CUST-003'); await insert('CUST-004'); await insert('CUST-999');
  await insert('RTL-STORE');
  const originalCodes = (await db.query('select customer_code from customers order by customer_code')).rows;
  await db.exec(migration);
  await db.exec(migration);
  assert.deepEqual((await db.query('select customer_code from customers order by customer_code')).rows,originalCodes,'Existing codes never change');
  assert.equal((await insert()).customer_code,'CUST-1000','Four-digit codes must not be truncated');
  assert.equal((await insert('CUST-004')).customer_code,'CUST-1001','Stale count-based collision is reassigned');
  assert.equal((await insert('CUST-005')).customer_code,'CUST-005','An unused explicit code is preserved');
  assert.equal((await insert('CUST-005')).customer_code,'CUST-1002','A second stale device gets its own code');
  const deleted = await insert('');
  assert.equal(deleted.customer_code,'CUST-1003');
  await db.query('delete from customers where id=$1',[deleted.id]);
  await db.exec(migration);
  const next = await insert();
  assert.equal(next.customer_code,'CUST-1004','Deletion and rerun must not reset the counter');
  await db.query("insert into customers(id,business_name) values($1,'Retry') on conflict(id) do update set business_name=excluded.business_name returning *",[next.id]);
  assert.equal(await scalar(`select customer_code from customers where id='${next.id}'`),'CUST-1004','Retrying same id retains its identity');
  await assert.rejects(insert('RTL-STORE'),/customers_customer_code_key/,'Custom bridge identity must not become a duplicate account');
  const batch = await Promise.all(Array.from({length:25},() => insert('CUST-003')));
  assert.equal(new Set(batch.map(row => row.customer_code)).size,25,'Repeated stale client requests all receive unique codes');
  await insert('CUST-5000');
  assert.equal((await insert()).customer_code,'CUST-5001','Explicit high codes advance the server counter');
  const beforeFailure = Number(await scalar('select last_number from wholesale_customer_numbering'));
  await assert.rejects(db.exec('insert into customers(business_name) values(null)'),/business_name/);
  assert.equal(Number(await scalar('select last_number from wholesale_customer_numbering')),beforeFailure,'Failed customer insert also rolls back its allocation');
  // Exercise the trigger as authenticated, with no direct counter/function grant.
  await db.exec(`alter table customers enable row level security;
    grant select,insert,update on customers to authenticated;
    create policy customer_read on customers for select to authenticated using(true);
    create policy customer_insert on customers for insert to authenticated with check(current_setting('test.access',true)='admin');
    set role authenticated; set test.access='admin';`);
  assert.equal((await insert()).customer_code,'CUST-5002');
  await assert.rejects(db.query('select * from wholesale_customer_numbering'),/permission denied/);
  await db.exec("set test.access='viewer'");
  await assert.rejects(insert(),/row-level security/);
  await db.exec('reset role');
  assert.equal(Number(await scalar('select last_number from wholesale_customer_numbering')),5002,'Denied insert leaves no counter write');
  console.log('Customer numbering PostgreSQL checks passed: gaps, legacy devices, 999→1000, retries, reruns, deletion, high codes, uniqueness, rollback and RLS.');
} catch(error) {
  console.error(error.message,error.detail || '',error.where || '');
  process.exitCode=1;
} finally { await db.close(); }
