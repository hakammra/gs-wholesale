# Wholesale POS returns / exchanges

## Database setup

Run `supabase/sql/020_wholesale_pos_exchanges.sql` in the **Wholesale** Supabase SQL editor before using Return items. Existing migrations through 018 must already be applied. This feature does not require the separate Retail bridge migration 019 or any Retail code changes. The script can be rerun safely.

No Edge Function deployment, new credentials, or extra settings are required. Existing email + staff PIN permissions apply: only administrators can post exchanges; viewer accounts remain read-only.

To enable coordinated deletion of exchange sales, also run `supabase/sql/022_delete_exchange_with_credit_notes.sql` after migration 020. This works with previously created exchanges; there is no need to recreate them. It is safe to rerun.

For negative return bills, run `supabase/sql/023_return_balance_offset.sql` after 022. It adds **Offset**, a non-cash action enabled only below zero (greyed out at zero/positive totals). It supports returns alone or a mixed bill where returns exceed replacements. The regular **Credit** button still means a new sale on account.

## Use

1. Select the wholesale customer in POS, then click **Return items**.
2. Find their recent invoice lines using an item name/code or invoice number. Search covers older invoices too; up to 100 matching returnable lines are shown at once.
3. Set the return quantity and tick **Damaged** if needed, then Add return. Repeat for other items/invoices. The bill shows negative quantities/amounts. You can change the damaged checkbox in the bill too.
4. Add replacement products normally. If the net total is negative, use **Offset** to reduce outstanding invoices, oldest first. Any excess is retained as visible customer credit. No cash receipt or refund is recorded. A zero-value exchange is allowed with no payment. For a positive total, use the usual payment window or Cash/Credit/COD shortcuts for only the difference.

Return stock is not changed until checkout. Sellable returns add back the original inventory value into weighted average cost; damaged returns go only to damaged stock. The original sale-time unit cost is used for the return's profit reversal. Warranty replacement remains the existing separate Rs. 0 option.

## Records and safeguards

- One atomic database transaction saves the return credits, new invoice, inventory movements, customer due and additional payments. An error rolls everything back. Repeating an identical submission does not duplicate it.
- Return quantities are checked against the original sold quantity minus all completed linked credit notes, including Retail bridge credit notes.
- New sales keep their full value in reports; linked credit notes subtract the returned sales and original cost. The dashboard includes both. Only additional payments enter cashflow; applying a return credit is not another cash receipt or refund.
- PDFs/WhatsApp show the negative returned lines and the net exchange total. Sales-document detail shows new-item value, return credit and net bill. The invoice's recorded paid amount includes applied return credit, so its remaining balance stays correct.
- In ordinary replacement exchanges, existing debt on an original unpaid invoice remains owed: return credit is consumed by the replacement bill, not also used to cancel the old debt. **Offset** instead applies only the remaining negative total against outstanding invoice balances.
- Documents linked to returns remain protected against item editing. Subsequent payments can still be settled. To remove an exchange, select its new sales invoice and choose **Delete Sale & Credit Notes**. This atomically deletes that sale, all its automatically created credit notes, linked payments/cheques and stock movements. It reverses replacement stock, returned sellable/damaged stock, inventory value/WAC and the remaining customer due. Original source invoices and their payments are kept; their items become returnable again.
- Credit notes cannot be deleted independently. Their preview links to the owning exchange sale. Original source invoices stay protected while they still have returns. A newer exchange returning the replacement must be removed first. Later settlements/allocations or insufficient available returned stock block deletion without partially changing anything.
- A deletion audit and idempotency tombstone are retained. Retrying deletion does not reverse stock twice, and retrying the deleted exchange's original posting request cannot recreate it.
- Bulk reset is blocked when completed Wholesale exchanges exist, before any caches or balances are cleared. Exchange-linked cashflow payments cannot be deleted separately.
- Offset allocations update the actual invoice balances, so a cloud refresh does not restore the old debt. Allocated invoices cannot be edited/deleted independently. Deleting the Offset sale reverses those allocations and unused excess credit while keeping later genuine customer cash payments. If excess credit has been used, reverse that use before deleting the return. Credit is shown separately from the cash/bank balance; this update does not add automatic credit spending on later sales.
- Pure cash refunds and reservations containing return lines are deliberately not supported.

## Verification performed

- `node scripts/check-pos-returns.mjs`: negative/zero/positive totals, discounts, warranty isolation, document display and sale-time profit reporting.
- `node scripts/check-pos-exchange-sql.mjs`: isolated PostgreSQL runtime, no live database. Tests migration reruns, customer/item search, source discounts, mixed sellable/damaged returns, historical WAC, cash/cheque/credit, zero exchanges, rollback, retries, over-returns and history/access guards. See its header for the optional test dependency.
- `node scripts/check-pos-returns-browser.mjs`: real POS components with fake business data at desktop and 390px mobile, including keyboard protection and difference-only checkout. Uses the same optional Playwright environment variables as `check-workspace-browser.mjs`.
- `node scripts/check-exchange-deletion-sql.mjs`: isolated PostgreSQL deletion checks for mixed return conditions, source preservation, stock/WAC (including later purchases), cash/cheque/credit reversal, restored return eligibility, dependency/settlement guards, rollback, retries and stale-post prevention.
- `node scripts/check-exchange-deletion-browser.mjs`: desktop/mobile confirmation, credit-note-to-sale navigation, safe error handling and paired removal from the document list using fake data.
- `node scripts/check-return-offset-sql.mjs`: negative-only and mixed offsets, oldest-invoice allocation, excess credit, zero cashflow, stock/costs, deletion, preservation of later cash payments, idempotency, permissions and coexistence with normal exchanges.
