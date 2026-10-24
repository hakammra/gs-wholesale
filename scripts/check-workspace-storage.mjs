import assert from 'node:assert/strict';
import { workspaceStorageKey, readWorkspaceValue, writeWorkspaceValue, clearWorkspaceValues, workspaceAuthSessionKey } from '../src/lib/workspaceStorage.js';

const values = new Map();
const storage = {
  get length() { return values.size; }, key: index => [...values.keys()][index],
  getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key)
};
const key = workspaceStorageKey('owner', 'admin', 'transit:receivingItems');
const draft = [{ product_id: 'ssd', received_sellable_qty: 5, final_landed_unit_cost_lkr: '3620.50' }];
writeWorkspaceValue(storage, key, draft);
assert.deepEqual(readWorkspaceValue(storage, key, []), draft, 'Arrival quantities and editable decimal costs survive reload');
assert.deepEqual(readWorkspaceValue(storage, workspaceStorageKey('owner', 'viewer', 'transit:receivingItems'), []), [], 'Drafts belong to their staff member');
assert.deepEqual(readWorkspaceValue(storage, workspaceStorageKey('other-owner', 'admin', 'transit:receivingItems'), []), [], 'Drafts belong to their email account');
storage.setItem('corrupt', '{broken');
assert.equal(readWorkspaceValue(storage, 'corrupt', () => 'fallback'), 'fallback');
assert.equal(readWorkspaceValue({ getItem() { throw Error('Denied'); } }, key, 'fallback'), 'fallback');
assert.doesNotThrow(() => writeWorkspaceValue({ setItem() { throw Error('Quota'); } }, key, draft));
const session = (user, sessionId, issued) => ({ user: { id: user }, access_token: 'header.' + btoa(JSON.stringify({ session_id: sessionId, iat: issued })) + '.signature' });
assert.equal(workspaceAuthSessionKey(session('user', 'same-session', 1)), workspaceAuthSessionKey(session('user', 'same-session', 2)), 'Token renewal must retain the current staff workspace');
assert.notEqual(workspaceAuthSessionKey(session('user', 'first-session', 1)), workspaceAuthSessionKey(session('user', 'second-session', 1)), 'A new sign-in must recheck staff');
assert.equal(workspaceAuthSessionKey(null), null);
storage.setItem('unrelated', 'keep');
clearWorkspaceValues(storage);
assert.equal(storage.getItem(key), null);
assert.equal(storage.getItem('unrelated'), 'keep');
console.log('Workspace checks passed: draft recovery, staff/account isolation, blocked storage, renewed/new auth sessions and sign-out cleanup.');
