import assert from 'node:assert/strict';
import { persistCustomer } from '../src/lib/customerPersistence.js';

function fakeClient(result) {
  const calls = [];
  const query = Object.fromEntries(['update','eq','upsert','select'].map(method => [method, (...args) => { calls.push([method,...args]); return query; }]));
  query.single = async () => result;
  return { calls, from(table) { assert.equal(table, 'customers'); return query; } };
}
const saved = { id: 'new-id', customer_code: 'CUST-1000', business_name: 'New customer', current_receivable: 0 };
const client = fakeClient({ data: saved });
assert.deepEqual(await persistCustomer(client, { business_name: 'New customer' }, 'new-id'), saved);
const payload = client.calls.find(call => call[0] === 'upsert')[1];
assert.equal(payload.customer_code, null, 'No browser-side count or guessed code');
assert.equal(payload.id, 'new-id');
assert.equal('credit_allowed' in payload, false, 'Omitted fields must retain database defaults');
assert.deepEqual(client.calls.find(call => call[0] === 'upsert')[2], { onConflict: 'id' });
assert.ok(client.calls.some(call => call[0] === 'select'), 'Use the authoritative saved row');
const update = fakeClient({ data: { ...saved, business_name: 'Changed' } });
await persistCustomer(update, {id: saved.id,business_name:'Changed',customer_code:'DO-NOT-CHANGE',current_receivable:999}, 'unused');
const profile = update.calls.find(call => call[0] === 'update')[1];
assert.equal('customer_code' in profile, false);
assert.equal('current_receivable' in profile, false);
assert.equal(profile.business_name, 'Changed');
await assert.rejects(persistCustomer(fakeClient({error:{code:'23502',message:'null value in column "customer_code"'}}), {}, 'id'), /021_unique_customer_codes/);
await assert.rejects(persistCustomer(fakeClient({error:new Error('Network failure')}), {}, 'id'), /Network failure/);
await assert.rejects(persistCustomer(fakeClient({data:null}), {}, 'id'), /did not confirm/);
console.log('Customer persistence passed: server-assigned code, confirmed cloud row, defaults, update fields and save failures.');
