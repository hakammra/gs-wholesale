const money = value => Math.round((Number(value) || 0) * 100) / 100;

export function outgoingSubtotal(items = []) {
  return money(items.filter(item => !item.is_return).reduce((sum, item) => sum +
    (item.is_warranty_replacement ? 0 : Math.max(0, Number(item.qty) * Number(item.unit_price) - (Number(item.discount_amount) || 0))), 0));
}

export function exchangeCartTotals(items = [], discount = 0) {
  const subtotal = outgoingSubtotal(items);
  const returnTotal = money(items.filter(item => item.is_return).reduce((sum, item) =>
    sum + Math.abs(Number(item.qty)) * Number(item.unit_price), 0));
  const salesTotal = money(subtotal - Math.max(0, Number(discount) || 0));
  return { items_subtotal: money(subtotal - returnTotal), subtotal, sales_total: salesTotal,
    return_total: returnTotal, discount_amount: Number(discount) || 0, grand_total: money(salesTotal - returnTotal) };
}

export function makeReturnCartLine(item, quantity, damaged = false) {
  return { product: { id: item.product_id, name: item.product_name, item_code: item.item_code },
    product_id: item.product_id, original_item_id: item.id, original_invoice_id: item.invoice_id,
    original_invoice_no: item.doc_no, return_customer_id: item.customer_id,
    is_return: true, return_damaged: Boolean(damaged), qty: -Math.abs(Number(quantity)),
    return_max_qty: Number(item.remaining_qty), unit_price: Number(item.return_unit_price),
    unit_cost_snapshot: Number(item.unit_cost_snapshot), discount_amount: 0 };
}

// Stored invoices retain the complete new-sale value for reporting. Only their
// display/PDF adds the linked negative return lines and the net payment total.
export function exchangeDisplayDocument(document) {
  if (!document?.exchange_return_total || document.exchange_display) return document;
  const credit = Number(document.exchange_return_total) || 0;
  return { ...document, exchange_display: true,
    items: [...(document.items || []), ...(document.exchange_returns || [])],
    grand_total: money(Number(document.grand_total) - credit),
    paid_amount: Number(document.return_offset_amount) > 0 ? 0 : money(Number(document.paid_amount) - credit) };
}

export function isReturnProtected(document, documents = []) {
  return Boolean(Number(document?.return_credit_applied) > 0 || document?.wholesale_exchange_id || documents.some(entry =>
    entry.doc_type === 'credit_note' && entry.status !== 'cancelled' && entry.original_invoice_id === document?.id));
}

export function isExchangeSale(document) {
  return document?.doc_type === 'sales_invoice' && Boolean(document.wholesale_exchange_id);
}

export function canDeleteSalesDocument(document, documents = []) {
  return Boolean(document) && document.doc_type !== 'credit_note' && (isExchangeSale(document) || !isReturnProtected(document, documents));
}
