export const EXPENSE_CATEGORIES = [
  ['General Expense', 'Miscellaneous'],
  ['Staff Salaries', 'Salary & allowances'],
  ['Shop Rent', 'Rent'],
  ['Electricity & Utilities', 'Utilities'],
  ['Travel', 'Travel'],
  ['Transport & Delivery', 'Transport & delivery'],
  ['Packaging & Printing', 'Packaging & printing'],
  ['Maintenance', 'Maintenance'],
  ['Finance Charges', 'Interest & bank charges'],
  ['Loan Principal Repayment', 'Loan principal repayment'],
];

const capital = new Set([
  "Owner's Capital Investment (Initial)",
  'Additional Owner Equity / Capital Injection',
  'Partner / Shareholder Contribution',
]);
const loans = new Set([
  'Director / Owner Personal Loan to Business',
  'Bank Business Loan / Financing Facility',
  'Short-term Working Capital Loan',
]);
const otherIncome = new Set([
  'Supplier Volume Rebate / Bonus',
  'Supplier Warranty Claim / Compensation',
  'Packaging Scrap / Recycling Income',
  'Bank Interest & Financial Income',
  'Other Non-Sales Inflow',
  'Other Operating Income',
]);

function firstPart(value) {
  return String(value || '').split(' | ')[0].trim();
}

export function paymentCategory(payment) {
  return payment.expense_category || payment.income_category || firstPart(payment.reference);
}

export function classifyPayment(payment) {
  const category = paymentCategory(payment);
  switch (payment.payment_type) {
    case 'direct_income':
    case 'other_income':
      if (capital.has(category)) return 'capital';
      if (loans.has(category)) return 'loan_in';
      if (category === 'Disposal / Sale of Used Equipment or Assets') return 'asset_disposal';
      if (otherIncome.has(category) || payment.payment_type === 'other_income') return 'other_income';
      return 'unclassified';
    case 'operational_expense':
    case 'expense':
      if (payment.landed_cost_id || payment.purchase_id || payment.transit_shipment_id) return 'stock';
      if (category === 'Loan Principal Repayment') return 'loan_out';
      if (category === 'Petty Cash') return 'unclassified';
      return 'expense';
    case 'purchase_payment':
    case 'transit_purchase_payment':
    case 'supplier_payment':
    case 'supplier_advance':
    case 'supplier_refund':
      return 'stock';
    case 'sales_receipt':
    case 'customer_advance':
    case 'customer_payment':
    case 'customer_settlement':
    case 'customer_refund':
      return 'customer';
    default:
      return 'unclassified';
  }
}

export function expenseLabel(payment) {
  const category = paymentCategory(payment);
  return EXPENSE_CATEGORIES.find(([key]) => key === category)?.[1] || 'Miscellaneous';
}

export function capitalContributor(payment) {
  const name = firstPart(payment.payer_name || payment.payee_name || payment.notes);
  return name && name !== paymentCategory(payment) ? name : 'Unnamed contribution';
}

export function recordsMoney(payment) {
  return ['cash', 'bank', 'card', 'cheque', 'other'].includes(payment.payment_method);
}
