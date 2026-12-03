import React from 'react';
import { createRoot } from 'react-dom/client';
import WholesalePOS from '../../src/pages/POS/WholesalePOS.jsx';
window.posPosts = [];
window.posNotices = [];
const customer = { id: '00000000-0000-4000-8000-000000000001', business_name: 'Customer One', customer_code: 'C1', credit_allowed: true };
const other = { id: '00000000-0000-4000-8000-000000000002', business_name: 'Customer Two', customer_code: 'C2', credit_allowed: true };
const product = { id: '00000000-0000-4000-8000-000000000003', name: 'Replacement SSD', item_code: 'SSD-NEW', wholesale_price: 10000, weighted_cost_lkr: 7000 };
const returnRows = [1, 2].map(index => ({ id: 'old-item-' + index, invoice_id: 'old-invoice', doc_no: 'INV-TEST-001', doc_date: '2026-10-24',
  customer_id: customer.id, product_id: 'old-product-' + index, product_name: 'Returned SSD ' + index, item_code: 'OLD' + index,
  remaining_qty: index === 1 ? 2 : 1, return_unit_price: index === 1 ? 3000 : 2000, unit_cost_snapshot: 1000 }));
const business = {
  customers: [customer, other], products: [product], salesDocuments: [], companySettings: {},
  stockBalances: { [product.id]: { qty_on_hand: 10, qty_available: 10 } },
  getCategoryPath: () => '', findReturnItems: async (id, query) => returnRows.filter(row => row.customer_id === id &&
    [row.doc_no, row.product_name, row.item_code].join(' ').toLowerCase().includes(query.toLowerCase())),
  postSalesDocument: async data => {
    window.posPosts.push(data);
    if (data.return_mode === 'offset') return { ...data, id: 'completed', doc_no: 'INV-OFFSET', grand_total: 0, paid_amount: 0, balance_due: 0,
      return_offset_amount: 8000, return_credit_added: 8000, customer_credit: 8000, customer_receivable: 0 };
    return { ...data, id: 'completed', doc_no: 'INV-NEW', grand_total: 2000, paid_amount: 2000, balance_due: 0, customer_receivable: 0 };
  }
};
export const useBusiness = () => business;
export const useNotification = () => Object.fromEntries(['notifySuccess','notifyWarning','notifyError','notifyInfo'].map(key => [key, message => window.posNotices.push(message)]));
export const useWorkspaceState = (_name, value) => React.useState(value);
createRoot(document.getElementById('root')).render(<WholesalePOS />);
