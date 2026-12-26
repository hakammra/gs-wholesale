import {cashLedger, damageRows, day, financeData, paymentCheque, round, amount} from './wholesaleFinance.js';
import {reportDateKey, salesProfitData} from './reportData.js';
import {capitalContributor, classifyPayment, expenseLabel, recordsMoney} from './financialCategories.js';

const money = values => round(values.reduce((total, value) => total + amount(value), 0));
const add = (...values) => values.some(value => value == null) ? null : money(values);
const row = (line, amount, kind = '') => ({line, amount, kind});
const startedBy = (value, end) => Boolean(day(value)) && day(value) <= end;
const inPeriod = (value, start, end) => Boolean(day(value)) && day(value) >= start && day(value) <= end;
const paymentDate = payment => payment.payment_date || payment.created_at;
const final = document => !['draft', 'preparing', 'cancelled', 'void', 'voided'].includes(document.status);
const sections = (...labels) => labels.map(label => row(label, null, 'section'));

export const CLOSE_FIELDS = [
  ['inventory', 'Inventory on hand'],
  ['transit', 'Stock in transit'],
  ['receivables', 'Customer receivables'],
  ['chequesReceived', 'Uncleared cheques received'],
  ['supplierAdvances', 'Advances paid to suppliers'],
  ['payables', 'Supplier payables'],
  ['chequesIssued', 'Uncleared cheques issued'],
  ['customerCredits', 'Customer deposits and credits'],
];

export function statementRange(month, months, today = reportDateKey()) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || ![1, 3].includes(months) || month > today.slice(0, 7)) return null;
  const [year, number] = month.split('-').map(Number);
  const start = new Date(Date.UTC(year, number - months, 1)).toISOString().slice(0, 10);
  const monthEnd = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
  return {start, end: monthEnd < today ? monthEnd : today};
}

export function incomeSummary(data, {start, end}) {
  const profit = salesProfitData(data.sales.filter(final), data.products, {start, end});
  const payments = data.payments.filter(payment => inPeriod(paymentDate(payment), start, end) && recordsMoney(payment));
  const expenses = new Map();
  let other = 0;
  for (const payment of payments) {
    const type = classifyPayment(payment);
    if (type === 'other_income') other += amount(payment.amount);
    if (type === 'expense') {
      const category = expenseLabel(payment);
      expenses.set(category, (expenses.get(category) || 0) + amount(payment.amount));
    }
  }
  const expenseRows = [...expenses].sort(([left], [right]) => left.localeCompare(right))
    .map(([category, value]) => row(category, round(value)));
  return {profit, other: round(other), expenseRows, expenseTotal: money(expenseRows.map(line => line.amount))};
}

function cashStatement(data, range) {
  const ledger = cashLedger(data);
  const dated = ledger.allRows.filter(line => line.date && !line.transfer && line.delta !== 0 && startedBy(line.date, range.end));
  const before = dated.filter(line => day(line.date) < range.start);
  const period = dated.filter(line => day(line.date) >= range.start);
  const openingBefore = ledger.openings.filter(entry => !entry.effective_date || startedBy(entry.effective_date, range.start));
  const addedOpenings = ledger.openings.filter(entry => entry.effective_date && day(entry.effective_date) > range.start && startedBy(entry.effective_date, range.end));
  const opening = money([...before.map(line => line.delta), ...openingBefore.map(entry => entry.amount)]);
  const recordedOpenings = money(addedOpenings.map(entry => entry.amount));
  const byType = type => money(period.filter(line => classifyPayment(line.payment) === type).map(line => line.delta));
  const operating = add(byType('customer'), byType('stock'), byType('expense'), byType('other_income'));
  const investing = byType('asset_disposal');
  const financing = add(byType('capital'), byType('loan_in'), byType('loan_out'));
  const unknown = period.filter(line => classifyPayment(line.payment) === 'unclassified');
  const unclassified = money(unknown.map(line => line.delta));
  const change = money(period.map(line => line.delta));
  const undated = ledger.allRows.some(line => !line.date && line.delta !== 0 && !line.transfer);
  const closing = undated ? null : add(opening, recordedOpenings, change);
  const rows = [
    row('Cash and bank at start', undated ? null : opening, 'total'),
    ...sections('Operating activities'),
    row('Customer receipts less refunds', byType('customer')),
    row('Supplier, inventory and freight payments, net', byType('stock')),
    row('Operating expenses paid', byType('expense')),
    row('Other operating receipts', byType('other_income')),
    row('Net operating cash flow', operating, 'subtotal'),
    ...sections('Investing activities'),
    row('Asset sale proceeds', investing),
    ...sections('Financing activities'),
    row('Capital contributions received', byType('capital')),
    row('Borrowings received', byType('loan_in')),
    row('Loan principal paid', byType('loan_out')),
    row('Net financing cash flow', financing, 'subtotal'),
    ...(unknown.length ? [row('Unclassified cash, net', unclassified)] : []),
    row('Net cash change', change, 'subtotal'),
    ...(addedOpenings.length ? [row('Verified opening balances added', recordedOpenings)] : []),
    row('Cash and bank at end', closing, 'total'),
  ];
  return {closing, rows, undated, unknown, throughEnd: dated};
}

// Only available on the date of this database read. Archived dates use a
// verified close because the source stores today's quantities and balances.
export function liveClosingBalances(raw, asOf) {
  if (!raw.as_of || day(raw.as_of) !== asOf) return null;
  const data = financeData(raw);
  const products = new Map(data.products.map(product => [product.id, product]));
  const unpriced = data.stock.some(item => amount(item.qty_on_hand) > 0 && !(Number(products.get(item.product_id)?.weighted_cost_lkr) > 0));
  const inventory = unpriced ? null : money(data.stock.map(item => amount(item.qty_on_hand) * amount(products.get(item.product_id)?.weighted_cost_lkr)));
  const inTransit = data.shipments.filter(shipment => final(shipment) && ['in_transit', 'partially_received'].includes(shipment.status)
    && startedBy(shipment.shipping_date || shipment.created_at, asOf) && !/direct purchase companion/i.test(shipment.notes || ''));
  const partial = inTransit.some(shipment => shipment.status === 'partially_received'
    || data.purchases.some(receipt => receipt.transit_shipment_id === shipment.id && receipt.is_fully_received));
  const transit = partial ? null : money(inTransit.map(shipment => {
    const goods = Number(shipment.goods_amount_paid_lkr) || amount(shipment.foreign_items_subtotal) * amount(shipment.exchange_rate_snapshot);
    const landed = money(data.landedCosts.filter(cost => cost.transit_shipment_id === shipment.id && startedBy(cost.payment_date || cost.created_at, asOf))
      .map(cost => cost.lkr_amount ?? cost.amount_lkr));
    return goods + landed;
  }));
  const orders = new Set(data.sales.filter(doc => doc.doc_type === 'sales_order' && final(doc)).map(doc => doc.id));
  const deposits = money(data.payments.filter(payment => payment.payment_type === 'customer_advance' && orders.has(payment.sales_doc_id)
    && recordsMoney(payment) && startedBy(paymentDate(payment), asOf) && !['returned', 'cancelled', 'replaced'].includes(paymentCheque(data, payment)?.status))
    .map(payment => payment.amount));
  const unpaidCheques = data.payments.filter(payment => payment.payment_method === 'cheque' && startedBy(paymentDate(payment), asOf))
    .map(payment => ({payment, cheque: paymentCheque(data, payment)}))
    .filter(({cheque}) => cheque && ['held', 'received', 'deposited', 'issued', 'pending'].includes(cheque.status));
  return {
    inventory, transit,
    receivables: money(data.customers.map(customer => customer.current_receivable)),
    supplierAdvances: money(data.suppliers.map(supplier => supplier.current_advance_balance)),
    payables: money(data.suppliers.map(supplier => supplier.current_payable)),
    customerCredits: add(deposits, money(data.customers.map(customer => customer.unallocated_credit))),
    chequesReceived: money(unpaidCheques.filter(({cheque}) => cheque.direction === 'received').map(({payment}) => payment.amount)),
    chequesIssued: money(unpaidCheques.filter(({cheque, payment}) => cheque.direction === 'issued' && classifyPayment(payment) !== 'loan_out').map(({payment}) => payment.amount)),
  };
}

export function makeFinancialStatements(raw, range, verifiedClose) {
  const data = financeData(raw);
  const currentBalances = liveClosingBalances(raw, range.end);
  const saved = verifiedClose?.close_date === range.end ? verifiedClose : null;
  const balances = saved?.balances || currentBalances;
  const income = incomeSummary(data, range);
  const cumulative = incomeSummary(data, {start: '0001-01-01', end: range.end});
  // The existing report and these statements share dated, costed stock losses.
  const damages = damageRows(data);
  const loss = start => {
    const selected = damages.filter(line => inPeriod(line.date, start, range.end));
    return selected.some(line => line.expense == null) ? null : money(selected.map(line => line.expense));
  };
  const damage = loss(range.start);
  const earnings = (summary, writeOff) => add(summary.profit.profit, summary.other, -summary.expenseTotal, writeOff == null ? null : -writeOff);
  const net = earnings(income, damage);
  const retained = earnings(cumulative, loss('0001-01-01'));
  const cash = cashStatement(data, range);
  const funding = new Map();
  let borrowing = 0;
  for (const entry of cash.throughEnd) {
    const type = classifyPayment(entry.payment);
    if (type === 'capital') {
      const name = capitalContributor(entry.payment);
      const key = name.toLocaleLowerCase();
      const existing = funding.get(key);
      funding.set(key, {name: existing?.name || name, amount: (existing?.amount || 0) + entry.delta});
    }
    if (type === 'loan_in' || type === 'loan_out') borrowing += entry.delta;
  }
  const capital = [...funding.values()].sort((a, b) => a.name.localeCompare(b.name))
    .map(contribution => row(contribution.name, round(contribution.amount)));
  const assets = add(cash.closing, balances?.inventory, balances?.transit, balances?.receivables, balances?.chequesReceived, balances?.supplierAdvances);
  const liabilities = add(balances?.payables, balances?.chequesIssued, balances?.customerCredits, borrowing);
  const equity = add(money(capital.map(line => line.amount)), retained);
  const total = add(liabilities, equity);
  const difference = assets == null || total == null ? null : round(assets - total);
  const status = saved ? 'Verified balances saved' : currentBalances ? 'Current balances' : 'Closing balances needed';
  const notes = [
    ...(status === 'Closing balances needed' ? ['Enter verified balances for this closing date to complete the balance sheet.'] : []),
    ...(status === 'Current balances' ? ['Current POS balances are provisional. Verify cash, stock and outstanding balances at close.'] : []),
    ...(difference != null && difference !== 0 ? ['Assets and liabilities plus equity differ. Check the closing balances and unclassified entries.'] : []),
    ...(balances && CLOSE_FIELDS.some(([key]) => balances[key] == null) ? ['Inventory or closing balances need verification.'] : []),
    ...(cash.unknown.length ? [`Check unclassified cash entries: ${cash.unknown.slice(0, 4).map(entry => entry.reference).filter(Boolean).join(', ')}${cash.unknown.length > 4 ? ' and others' : ''}.`] : []),
    ...(cash.undated ? ['A cleared cheque lacks a date. Starting and ending cash need verification.'] : []),
    ...(income.profit.missingCosts || damage == null ? ['Profit is incomplete because some sale or damage costs are missing.'] : []),
    ...(income.profit.zeroCosts ? ['Some sales have a recorded cost of zero. Review those cost snapshots.'] : []),
  ];
  return {
    status, notes, currentBalances, closeSource: saved?.source_note,
    income: [
      row('Net sales after returns', round(income.profit.revenue)),
      row('Cost of goods sold', income.profit.cost == null ? null : -round(income.profit.cost)),
      row('Gross profit', income.profit.profit == null ? null : round(income.profit.profit), 'subtotal'),
      row('Other operating income', income.other),
      ...sections('Expenses'),
      ...income.expenseRows.map(line => ({...line, amount: -line.amount})),
      row('Damaged stock expense', damage == null ? null : -damage),
      row('Total expenses', damage == null ? null : -add(income.expenseTotal, damage), 'subtotal'),
      row('Net recorded profit / loss', net, 'total'),
    ],
    balance: [
      ...sections('Assets'),
      row('Cash and bank', cash.closing),
      ...CLOSE_FIELDS.slice(0, 5).map(([key, label]) => row(label, balances?.[key] ?? null)),
      row('Total assets', assets, 'total'),
      ...sections('Liabilities'),
      ...CLOSE_FIELDS.slice(5).map(([key, label]) => row(label, balances?.[key] ?? null)),
      row('Recorded loans outstanding', round(borrowing)),
      row('Total liabilities', liabilities, 'subtotal'),
      ...sections('Equity'),
      ...capital,
      row('Retained earnings since start', retained),
      row('Total equity', equity, 'subtotal'),
      row('Total liabilities and equity', total, 'total'),
      row('Balance sheet difference', difference, 'check'),
    ],
    cash: cash.rows,
  };
}
