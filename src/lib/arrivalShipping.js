export const arrivalShippingSourceKey = shipmentId => `arrival-shipping:${shipmentId}`;
export const arrivalShippingCostNo = shipmentId => `LC-ARR-${String(shipmentId).slice(0, 8).toUpperCase()}`;

// Shipment totals and landed-cost rows can survive purchase deletion. Only a
// surviving payment proves that shipping is already recorded. Goods payments
// also reference the shipment, so never count them as shipping.
export function getArrivalShippingState(shipment, payments = []) {
  const expenses = shipment.landed_expenses || [];
  const expenseIds = new Set(expenses.map(expense => expense.id));
  const sourceKey = arrivalShippingSourceKey(shipment.id);
  const shippingPayments = payments.filter(payment =>
    payment.source_key === sourceKey || (payment.landed_cost_id && expenseIds.has(payment.landed_cost_id))
  );
  const paidExpenseIds = new Set(shippingPayments.map(payment => payment.landed_cost_id).filter(Boolean));
  if (shippingPayments.some(payment => payment.source_key === sourceKey)) {
    expenses.filter(expense => expense.cost_no === arrivalShippingCostNo(shipment.id))
      .forEach(expense => paidExpenseIds.add(expense.id));
  }
  const backedExpenses = expenses.filter(expense => paidExpenseIds.has(expense.id));
  const orphanArrivalCosts = expenses.filter(expense =>
    expense.cost_no === arrivalShippingCostNo(shipment.id) && !paidExpenseIds.has(expense.id)
  );
  return {
    amount: shippingPayments.reduce((sum, payment) => sum + Math.max(0, Number(payment.amount) || 0), 0),
    payments: shippingPayments,
    backedExpenses,
    orphanArrivalCosts
  };
}

// Read directly from the cloud before opening or posting an arrival; another
// device may have deleted or recorded the payment since the last sync.
export async function loadArrivalShippingState(client, shipmentId) {
  const expensesResult = await client.from('landed_costs').select('*').eq('transit_shipment_id', shipmentId);
  if (expensesResult.error) throw expensesResult.error;
  const expenses = expensesResult.data || [];
  const filters = [
    `transit_shipment_id.eq.${shipmentId}`,
    `source_key.eq.${arrivalShippingSourceKey(shipmentId)}`
  ];
  if (expenses.length) filters.push(`landed_cost_id.in.(${expenses.map(expense => expense.id).join(',')})`);
  const paymentsResult = await client.from('payments').select('*').or(filters.join(','));
  if (paymentsResult.error) throw paymentsResult.error;
  return getArrivalShippingState({ id: shipmentId, landed_expenses: expenses }, paymentsResult.data || []);
}
