import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {CLOSE_FIELDS, liveClosingBalances, makeFinancialStatements, statementRange} from '../src/lib/financialStatements.js';
import {financialStatementWorkbook} from '../src/lib/financialStatementWorkbook.js';

const today = '2026-10-31';
const month = statementRange('2026-10', 1, today);
const quarter = statementRange('2026-10', 3, today);
assert.deepEqual(month, {start: '2026-10-01', end: today});
assert.deepEqual(quarter, {start: '2026-08-01', end: today});
assert.deepEqual(statementRange('2024-02', 3, today), {start: '2023-12-01', end: '2024-02-29'});
assert.equal(statementRange('2026-11', 1, today), null);
assert.equal(statementRange('2026-10', 1, '2026-10-07').end, '2026-10-07');

function paid(id, type, value, date, reference, notes, extra = {}) {
  return {id, payment_no: id, payment_type: type, amount: value, payment_date: date,
    payment_method: 'bank', reference, notes, ...extra};
}
const source = {
  as_of: today + 'T01:00:00Z',
  sales: [
    {id: 's1', doc_type: 'sales_invoice', doc_date: '2026-09-20', grand_total: 50000, items: [
      {product_id: 'p', qty: 5, unit_cost_snapshot: 6000, line_total: 50000},
    ]},
    {id: 's2', doc_type: 'sales_invoice', doc_date: '2026-10-04', grand_total: 100000, items: [
      {product_id: 'p', qty: 10, unit_cost_snapshot: 6000, line_total: 100000},
    ]},
  ],
  movements: [{id: 'd1', product_id: 'p', qty_change: -1, unit_cost_snapshot: 6000, created_at: '2026-10-12', reference_doc_type: 'inventory_damage'}],
  payments: [
    paid('C1', 'direct_income', 850000, '2026-08-01', "Owner's Capital Investment (Initial)", 'Investor A'),
    paid('C2', 'direct_income', 539000, '2026-08-02', 'Partner / Shareholder Contribution', 'Investor B'),
    paid('P1', 'transit_purchase_payment', 500000, '2026-09-02'),
    paid('F1', 'operational_expense', 10000, '2026-09-04', 'Shipping', '', {landed_cost_id: 'f'}),
    paid('R1', 'sales_receipt', 20000, '2026-09-20'),
    paid('R2', 'customer_settlement', 30000, '2026-10-02'),
    paid('R3', 'sales_receipt', 40000, '2026-10-04'),
    paid('R4', 'sales_receipt', 5000, '2026-10-05', '', '', {payment_method: 'cheque', cheque_id: 'q'}),
    paid('E1', 'operational_expense', 12000, '2026-10-27', 'Staff Salaries | October payroll'),
    paid('E2', 'operational_expense', 3000, '2026-10-09', 'Travel'),
    paid('O1', 'direct_income', 1000, '2026-10-16', 'Supplier Volume Rebate / Bonus'),
  ],
  cheques: [{id: 'q', status: 'received', direction: 'received', amount: 5000}],
  stock: [{product_id: 'p', qty_on_hand: 60}],
  products: [{id: 'p', weighted_cost_lkr: 7000}],
  customers: [{id: 'c', current_receivable: 55000}],
};
const amountFor = (report, section, title) => report[section].find(line => line.line === title)?.amount;
const live = makeFinancialStatements(source, month);
assert.equal(amountFor(live, 'income', 'Net sales after returns'), 100000);
assert.equal(amountFor(live, 'income', 'Cost of goods sold'), -60000);
assert.equal(amountFor(live, 'income', 'Salary & allowances'), -12000);
assert.equal(amountFor(live, 'income', 'Travel'), -3000);
assert.equal(amountFor(live, 'income', 'Net recorded profit / loss'), 20000);
assert.equal(amountFor(live, 'cash', 'Cash and bank at start'), 899000);
assert.equal(amountFor(live, 'cash', 'Net cash change'), 56000);
assert.equal(amountFor(live, 'cash', 'Cash and bank at end'), 955000);
assert.equal(amountFor(live, 'balance', 'Cash and bank'), 955000);
assert.equal(amountFor(live, 'balance', 'Inventory on hand'), 420000);
assert.equal(amountFor(live, 'balance', 'Uncleared cheques received'), 5000);
assert.equal(amountFor(live, 'balance', 'Investor A'), 850000);
assert.equal(amountFor(live, 'balance', 'Investor B'), 539000);
assert.equal(amountFor(live, 'balance', 'Retained earnings since start'), 40000);
assert.equal(amountFor(live, 'balance', 'Balance sheet difference'), 6000);

const three = makeFinancialStatements(source, quarter);
assert.equal(amountFor(three, 'income', 'Net recorded profit / loss'), 40000);
assert.deepEqual(three.balance, live.balance, 'Balance sheet uses the end date, independent of period length');
assert.equal(amountFor(three, 'cash', 'Capital contributions received'), 1389000);
assert.equal(amountFor(three, 'cash', 'Cash and bank at end'), 955000);

const historical = {start: '2026-09-01', end: '2026-09-30'};
const noClose = makeFinancialStatements(source, historical);
assert.equal(amountFor(noClose, 'balance', 'Total assets'), null);
assert.equal(amountFor(noClose, 'balance', 'Balance sheet difference'), null);
assert.equal(amountFor(noClose, 'cash', 'Cash and bank at end'), 899000);
const verified = Object.fromEntries(CLOSE_FIELDS.map(([key]) => [key, 0]));
verified.inventory = 480000;
verified.receivables = 30000;
const closed = makeFinancialStatements(source, historical, {close_date: historical.end, balances: verified});
assert.equal(closed.status, 'Verified balances saved');
assert.equal(amountFor(closed, 'balance', 'Balance sheet difference'), 0);
assert.equal(amountFor(closed, 'balance', 'Inventory on hand'), 480000);
assert.equal(liveClosingBalances({...source, products: []}, today).inventory, null);

const financing = {...source, payments: [...source.payments,
  paid('L1', 'direct_income', 50000, '2026-10-01', 'Bank Business Loan / Financing Facility'),
  paid('L2', 'operational_expense', 7000, '2026-10-29', 'Loan Principal Repayment'),
  paid('U1', 'direct_income', 3000, '2026-10-29', 'Unknown'),
]};
const financed = makeFinancialStatements(financing, month);
assert.equal(amountFor(financed, 'income', 'Net recorded profit / loss'), 20000);
assert.equal(amountFor(financed, 'balance', 'Recorded loans outstanding'), 43000);
assert.equal(amountFor(financed, 'cash', 'Unclassified cash, net'), 3000);
assert.ok(financed.notes.some(note => note.includes('U1')));

const workbook = financialStatementWorkbook(noClose, 'Wholesale test', historical);
const reopened = XLSX.read(XLSX.write(workbook, {type: 'buffer', bookType: 'xlsx'}), {type: 'buffer'});
assert.deepEqual(reopened.SheetNames, ['Income Statement', 'Balance Sheet', 'Cash Flow']);
for (const [sheet, line, expected] of [
  ['Income Statement', 'Net recorded profit / loss', 20000],
  ['Balance Sheet', 'Total assets', 'Needs verification'],
  ['Cash Flow', 'Cash and bank at end', 899000],
]) {
  const rows = XLSX.utils.sheet_to_json(reopened.Sheets[sheet], {header: 1});
  assert.equal(rows.find(([label]) => label === line)?.[1], expected);
}
console.log('Financial statements passed: monthly/three-month cutoffs, saved COGS, dated cash, damage, capital, financing, historical closing, balance tie and three-sheet XLSX round trip.');
