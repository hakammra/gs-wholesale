# Wholesale POS returns / exchanges

## Database setup

Run `supabase/sql/020_wholesale_pos_exchanges.sql` in the **Wholesale** Supabase SQL editor before using Return items. Existing migrations through 018 must already be applied. This feature does not require the separate Retail bridge migration 019 or any Retail code changes. The script can be rerun safely.

No Edge Function deployment, new credentials, or extra settings are required. Existing email + staff PIN permissions apply: only administrators can post exchanges; viewer accounts remain read-only.

## Use

1. Select the wholesale customer in POS, then click **Return items**.
2. Find their recent invoice lines using an item name/code or invoice number. Search covers older invoices too; up to 100 matching returnable lines are shown at once.
3. Set the return quantity and tick **Damaged** if needed, then Add return. Repeat for other items/invoices. The bill shows negative quantities/amounts. You can change the damaged checkbox in the bill too.
4. Add replacement products normally. Checkout is unavailable while the net total is negative. A zero-value exchange is allowed with no payment. Otherwise use the usual payment window or Cash/Credit/COD shortcuts for only the difference.

Return stock is not changed until checkout. Sellable returns add back the original inventory value into weighted average cost; damaged returns go only to damaged stock. The original sale-time unit cost is used for the return's profit reversal. Warranty replacement remains the existing separate Rs. 0 option.

## Records and safeguards

- One atomic database transaction saves the return credits, new invoice, inventory movements, customer due and additional payments. An error rolls everything back. Repeating an identical submission does not duplicate it.
- Return quantities are checked against the original sold quantity minus all completed linked credit notes, including Retail bridge credit notes.
- New sales keep their full value in reports; linked credit notes subtract the returned sales and original cost. The dashboard includes both. Only additional payments enter cashflow; applying a return credit is not another cash receipt or refund.
- PDFs/WhatsApp show the negative returned lines and the net exchange total. Sales-document detail shows new-item value, return credit and net bill. The invoice's recorded paid amount includes applied return credit, so its remaining balance stays correct.
- Existing debt on an original unpaid invoice remains owed. Its return credit is consumed by the replacement bill, not also used to cancel the old debt.
- Original invoices that have returns, their credit notes, and completed exchange invoices are protected against item editing/deletion. Subsequent payments can still be settled. This prevents historical returns from being detached or stock being reversed twice.
- Bulk reset is blocked when completed Wholesale exchanges exist, before any caches or balances are cleared. Exchange-linked cashflow payments cannot be deleted separately.
- Pure cash refunds and reservations containing return lines are deliberately not supported.

## Verification performed

- `node scripts/check-pos-returns.mjs`: negative/zero/positive totals, discounts, warranty isolation, document display and sale-time profit reporting.
- `node scripts/check-pos-exchange-sql.mjs`: isolated PostgreSQL runtime, no live database. Tests migration reruns, customer/item search, source discounts, mixed sellable/damaged returns, historical WAC, cash/cheque/credit, zero exchanges, rollback, retries, over-returns and history/access guards. See its header for the optional test dependency.
- `node scripts/check-pos-returns-browser.mjs`: real POS components with fake business data at desktop and 390px mobile, including keyboard protection and difference-only checkout. Uses the same optional Playwright environment variables as `check-workspace-browser.mjs`.
