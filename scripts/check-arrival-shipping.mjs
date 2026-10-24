import assert from 'node:assert/strict';
import { arrivalShippingCostNo, arrivalShippingSourceKey, getArrivalShippingState, loadArrivalShippingState } from '../src/lib/arrivalShipping.js';

const id = 'abc12345-0000-4000-8000-000000000001';
const cost = { id: 'cost-1', cost_no: arrivalShippingCostNo(id), lkr_amount: 12000 };
const shipment = { id, total_landed_expenses_lkr: 12000, landed_expenses: [cost] };
const oldPayment = { id: 'payment-1', source_key: arrivalShippingSourceKey(id), landed_cost_id: cost.id,
  transit_shipment_id: id, purchase_id: 'deleted-purchase', amount: 12000, payment_method: 'cash' };
const goodsPayment = { id: 'goods', transit_shipment_id: id, payment_type: 'transit_purchase_payment', amount: 141000 };

assert.equal(getArrivalShippingState(shipment, [goodsPayment]).amount, 0,
  'The deleted arrival payment must not be inferred from its stale header or cost row');
assert.deepEqual(getArrivalShippingState(shipment, [goodsPayment]).orphanArrivalCosts, [cost]);
assert.equal(getArrivalShippingState(shipment, [goodsPayment, oldPayment]).amount, 12000);
assert.equal(getArrivalShippingState(shipment, [goodsPayment, oldPayment]).orphanArrivalCosts.length, 0);
assert.equal(getArrivalShippingState(shipment, [{ ...oldPayment, amount: 15000 }]).amount, 15000,
  'A new payment amount takes precedence over the previous header and cost amount');
const manualCost = { id: 'manual-1', cost_no: 'LC-MANUAL', lkr_amount: 2000 };
const manualPayment = { id: 'manual-payment', landed_cost_id: manualCost.id, amount: 2000 };
const mixed = getArrivalShippingState({ ...shipment, landed_expenses: [cost, manualCost] }, [manualPayment]);
assert.equal(mixed.amount, 2000);
assert.deepEqual(mixed.backedExpenses, [manualCost], 'Independent manual shipping survives purchase deletion');
assert.deepEqual(mixed.orphanArrivalCosts, [cost]);
assert.equal(getArrivalShippingState(shipment, [{ ...oldPayment, landed_cost_id: null }]).orphanArrivalCosts.length, 0,
  'Legacy arrival source keys must also protect a surviving payment');

const calls = [];
const client = { from(table) {
  calls.push(table);
  return { select() { return this; },
    eq: async () => ({ data: [cost], error: null }),
    or: async () => ({ data: [goodsPayment], error: null }) };
} };
assert.equal((await loadArrivalShippingState(client, id)).amount, 0);
assert.deepEqual(calls, ['landed_costs', 'payments']);
await assert.rejects(loadArrivalShippingState({ from() { return {
  select() { return this; }, eq: async () => ({ error: new Error('Offline') })
}; } }, id), /Offline/, 'A failed payment check must not silently assume nothing has been paid');
console.log('Arrival shipping checks passed: deleted payments, stale costs, new amounts, goods exclusion, preserved manual payments and cloud read failures.');
