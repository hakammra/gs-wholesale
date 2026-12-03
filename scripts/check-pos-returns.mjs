import assert from 'node:assert/strict';
import { canDeleteSalesDocument, exchangeCartTotals, exchangeDisplayDocument, isReturnProtected, makeReturnCartLine, outgoingSubtotal } from '../src/lib/posReturns.js';
import { salesProfitData } from '../src/lib/reportData.js';

const original = { id: 'item1', invoice_id: 'invoice1', doc_no: 'INV-001', product_id: 'p1',
  product_name: 'SSD', item_code: 'SSD1', customer_id: 'c1', remaining_qty: 2,
  return_unit_price: 4000, unit_cost_snapshot: 3300 };
const returned = makeReturnCartLine(original, 2);
assert.equal(returned.qty, -2);
assert.equal(returned.return_damaged, false);
assert.equal(makeReturnCartLine(original, 1, true).return_damaged, true);
const replacement = { product_id: 'p2', qty: 1, unit_price: 10000, discount_amount: 0 };
assert.equal(exchangeCartTotals([returned]).grand_total, -8000, 'A negative total must stay negative so checkout can block it');
assert.equal(exchangeCartTotals([returned, replacement]).grand_total, 2000);
assert.equal(exchangeCartTotals([returned, { ...replacement, unit_price: 8000 }]).grand_total, 0);
assert.equal(exchangeCartTotals([returned, replacement], 500).grand_total, 1500);
assert.equal(outgoingSubtotal([returned, replacement]), 10000, 'Discounts apply only to replacement items');
assert.equal(exchangeCartTotals([returned, { ...replacement, is_warranty_replacement: true }]).grand_total, -8000);
const invoice = { id: 'new', doc_type: 'sales_invoice', status: 'completed', doc_date: '2026-10-24',
  grand_total: 10000, paid_amount: 10000, balance_due: 0, wholesale_exchange_id: 'exchange', exchange_return_total: 8000,
  items: [{ ...replacement, unit_cost_snapshot: 7000 }],
  exchange_returns: [{ ...returned, line_total: -8000 }] };
const display = exchangeDisplayDocument(invoice);
assert.equal(display.grand_total, 2000);
assert.equal(display.paid_amount, 2000);
assert.equal(display.items.length, 2);
const offsetDisplay = exchangeDisplayDocument({ ...invoice, grand_total: 0, paid_amount: 0, return_offset_amount: 8000 });
assert.equal(offsetDisplay.grand_total, -8000);
assert.equal(offsetDisplay.paid_amount, 0, 'Non-cash balance offset must not display a negative paid amount');
assert.equal(isReturnProtected({ id: 'credited', return_credit_applied: 1000 }), true);
assert.equal(invoice.items.length, 1, 'Presentation must not mutate accounting records');
assert.deepEqual(exchangeDisplayDocument(display), display, 'PDF/share transformations must not duplicate return credits');
assert.equal(isReturnProtected(invoice), true);
const credit = { doc_type: 'credit_note', original_invoice_id: 'invoice1', status: 'completed', doc_date: '2026-10-24',
  grand_total: -8000, items: [{ product_id: 'p1', qty: 2, unit_price: 4000, line_total: 8000, unit_cost_snapshot: 3300 }] };
assert.equal(isReturnProtected({ id: 'invoice1' }, [credit]), true);
assert.equal(canDeleteSalesDocument(invoice, [credit]), true, 'The exchange sale can be deleted through the coordinated RPC');
assert.equal(canDeleteSalesDocument({ id: 'invoice1' }, [credit]), false, 'Original sources stay protected');
assert.equal(canDeleteSalesDocument(credit), false, 'Credit notes cannot be independently deleted');
assert.equal(canDeleteSalesDocument({ id: 'normal', doc_type: 'sales_invoice' }), true);
const profit = salesProfitData([invoice, credit], [], { start: '2026-10-24', end: '2026-10-24' });
assert.equal(profit.revenue, 2000);
assert.equal(profit.cost, 400);
assert.equal(profit.profit, 1600);
assert.equal(profit.returnedSales, 8000);
console.log('POS returns: signed cart, discounts, warranty separation, net payment display, historical cost/profit passed.');
