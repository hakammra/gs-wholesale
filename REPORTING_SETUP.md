# Wholesale reporting and histories

This change adapts the Retail reporting layout and accounting ideas to Wholesale. Retail code/data and the existing Retail bridge changes were left alone. No live SQL, commit or push was performed.

## Database execution order

Run these in order in Wholesale's Supabase SQL editor. If 024 is already applied, start at 025.

1. `supabase/sql/024_reporting_history_read_model.sql`
2. `supabase/sql/025_financial_statement_closes.sql`

It requires the existing initial schema and the staff authorization helpers from `013_secure_authenticated_data_access.sql`. Keep the earlier migrations already applied to your installation. Do not rerun the old anonymous-access migration `004`.

Migration 024 adds read-model indexes, one small opening-history metadata table and two guarded functions. It does **not** change customer/supplier balances, stock, costs, invoices, payments or expenses. The report function reads a complete, consistent database snapshot as one JSON response, with counts checked by the client; the REST table row limit cannot silently shorten it. If fetching fails, exports are disabled instead of falling back to capped cached data.

After applying 024 and deploying the frontend, open Reports and click Refresh. Staff viewers may read/export. Only an unlocked admin may register verified existing opening metadata. Locked/anonymous sessions cannot use the report function.

## Monthly and three-month statements

Open **Reports → Financial Statements**. Choose the ending month and either one month or three consecutive months. The current month ends today. **Download Excel** exports the same calculations in Income Statement, Balance Sheet and Cash Flow tabs.

Enter salary, rent, travel, utilities and miscellaneous payments once in **Cashflow → + Expense** with the actual payment or cheque issue date. Existing categories still feed the reports. Use **+ Inflow** for other income, investor contributions or loans. Capital uses the investor name on the existing entry and stays in equity. Loan principal stays in financing. Cash flow uses actual cheque clearance dates. The income statement uses saved sale costs and recorded expense dates. Unpaid payroll and rent need a separate accrual outside this workflow.

The current balance sheet fills available POS balances. For a past closing date, enter verified figures through **Balance Sheet → Verify closing balances**. Use stock at cost, include reserved units in inventory on hand, and exclude uncleared cheques from the trade balances if they are shown on separate lines. Capture the current figures before starting the next month's transactions. Migration 025 saves the verification by date. Cash, recorded borrowing, contributions and retained earnings recalculate from dated records. Review any difference between assets and liabilities plus equity. A saved close does not lock or change source transactions, so recheck it after backdated edits.

These are management statements for the recorded Wholesale activity. Review unclassified cash references and missing cost or closing balances before relying on totals. Retail figures and profit-sharing percentages are outside the calculation.

## Available reports

- Monthly Profit & Loss, Profit & Margin and Sales Cost Detail.
- Sales Payment Types; Payment Types by Customers (separate tender columns); Customer Balance Payments; Sales by Customers; Invoice List including credit notes; Unpaid Sales; current Receivables.
- Purchase Payment Types; Payment Types by Suppliers (separate tender columns); Purchase Balance Payments; Supplier Money Paid by Type; Purchased Products; Purchase Invoice List; Unpaid Purchases.
- Damaged Items / Loss, current Inventory Valuation and persisted Stock Movement.
- Transaction History, realized Cash Flow and COD Invoices.

The menu is searchable. Reports offer date presets, custom dates, relevant party/tender filters, full totals, table search, pagination, printing, PDF and CSV. Table search only hides matching rows; totals and exports retain the complete dataset for the selected date/party/tender filters.

Wholesale has no separate jobs/repairs or tracked delivery-order workflow, so no dummy reports were added. Stock movements and damage reports cover its available inventory events. Inventory valuation and invoice balances are clearly identified as **current** snapshots, not historical closing valuations/balances.

## Accounting rules

- Sales revenue comes from invoices and signed credit notes, never from later settlements. Profit uses the unit-cost snapshot saved on each sale/returned item. Current WAC is not substituted. Missing historical costs remain unknown and make profit incomplete; an old unitemized document still contributes its recorded revenue. Explicit saved zero costs are flagged rather than replaced with current costs.
- Document-date tender reports show cash/bank/cheque/card, unpaid credit/COD, applied advances and return credit separately. A later settlement remains on its own payment date and does not rewrite the original split.
- Reservation deposits are held for their order. They appear as money received on the original payment date, but do not settle unrelated customer debt. They are applied once when the invoice is issued.
- Exchange history groups the owning invoice and its generated credit notes for one net customer balance movement. Profit reporting still uses the canonical invoice and credit notes. Offset allocations do not become cash receipts or a second return. Standalone credit notes/refunds remain visible.
- Transit goods commitments/payments are recorded once. Receipt conversion does not charge supplier goods again. Landed freight is capitalized into inventory/sale cost and excluded from operating expenses, while its actual cash payment remains in cashflow. Draft transit documents are excluded.
- Unpaid purchase figures use exact links/allocations when available. Old unlinked supplier settlements are shown in payment history but are not guessed onto invoices. Ambiguous shipment payments are not repeated across partial receipts.
- Supplier Money Paid by Type measures actual money movement; pending cheques/credit/transfers are excluded. Other tender-allocation/settlement reports may show cheque instruments before clearance, with that basis stated.
- Cashflow uses payment dates; cheques use recorded clearance dates. A recorded later return reverses cleared cash on its recorded return date. Missing clearance dates are not invented. Internal transfer identifiers affect individual account balances but are excluded from overall cash-in/out totals. No new transfer or bank-management workflow was introduced.
- P&L includes net sales less saved COGS, recorded operating expenses and additional damaged-stock losses, plus explicitly recorded `other_income`. Capital/loan funding is not profit. This is a report of recorded activity, not a reconstruction of missing tax/accrual entries.

## Damaged-stock accounting

Use **Damaged Items / Loss** for the month's stock-loss expense schedule. It uses saved event costs from manual damage, damaged returns and damaged arrivals. Receipt-item fallback avoids double-counting a persisted damage movement. Warranty replacement costs already included in sales COGS are displayed with **zero additional P&L loss**.

The report creates no expense payment. Do not record an additional cash expense for the same stock loss in Wholesale, since that would count it twice in P&L and falsely reduce cash. For external monthly accounts, use the report's **Additional P&L loss** total. Existing damaged stock without a costed event is not retrospectively expensed at today's WAC.

## Customer/supplier and account histories

Customers: select a customer, then **Transaction History** (the new default tab). **Statement PDF** exports that complete history. Suppliers: use the **History** button.

Histories show Date, Type, Reference, every Payment/credit split, Amount, Balance after, Status and View. Running balances are calculated across all records before pagination, then displayed newest first. Similar customer names are kept separate by exact IDs. PDFs include all pages and opening rows. A genuine discrepancy has a short Balance difference notice; it never generates an opening automatically.

Cashflow shows a period balance starting at zero for the selected period/account. **Account history** shows all-time Balance after, including prior pages and verified openings. Document previews open over the history without dismissing it; closing them preserves its page and scroll position. Tables scroll horizontally on mobile.

## Verified existing openings

Use the admin **Opening** button only for an independently verified pre-system amount that is **already included** in the recorded balance. The confirmation is mandatory. This stores history metadata only; it never posts a new charge/credit/payment or changes the stored account total. Updating the same opening replaces the metadata rather than adding it again.

For customers, positive means debt and negative means customer credit. For suppliers, positive means payable and negative means an advance. For cash/payment accounts, use a signed opening cash balance. Leave the original date empty when unknown. Existing explicit legacy bank opening fields are used once unless overridden by verified metadata.

Example: verified opening 9,050 + later net movements 17,200 = 26,250 outstanding. A 9,550 invoice with 5,000 cash contributes only 4,550 to receivables. Do not copy Retail customer balances or derive an opening from an unexplained difference. New balance adjustments require a separate accounting action; this opening tool deliberately cannot create one.

## Verification

Core checks:

```powershell
npm run build
node scripts/check-report-data.mjs
node scripts/check-wholesale-finance.mjs
node scripts/check-financial-statements.mjs
```

Additional isolated checks (no live Supabase writes):

```powershell
# PGlite is an optional local test dependency, as used by existing SQL checks.
# Set GS_TEST_PGLITE_MODULE to its dist/index.js if installed elsewhere.
node scripts/check-reporting-sql.mjs

# Use an installed Playwright module/Chrome; these are not app dependencies.
# Set GS_TEST_PLAYWRIGHT_MODULE and GS_TEST_BROWSER_EXECUTABLE as needed.
node scripts/check-reporting-context.mjs
node scripts/check-reporting-browser.mjs
```

Checks cover split payments, later settlements, original costs, missing costs/items, verified/unknown openings, held deposits, offsets/refunds, transit/freight, supplier allocations, partial receipts, damage without duplicate warranty cost, cash/credit/cheque dates, transfers, 125-row running balances and complete exports. The SQL check seeds 1,250 records, verifies nested items/counts, migration idempotency, unchanged balances and admin/viewer/locked/anonymous access. Browser checks exercise desktop/390px/360px layouts, PDF downloads, pagination, mobile scrolling, nested previews, session isolation and incomplete-response rejection. Sample multi-page PDFs were generated and visually reviewed.

## Commit and push yourself

These commands stage this reporting work while leaving the pre-existing Retail bridge, migration 019, temporary Supabase version file and PROJECT_HANDOFF.md changes unstaged:

```powershell
git status --short
git add src scripts/check-financial-statements.mjs scripts/check-reporting-sql.mjs scripts/check-reporting-browser.mjs supabase/sql/025_financial_statement_closes.sql REPORTING_SETUP.md
git diff --cached --stat
git commit -m "Add monthly and three-month Wholesale financial statements"
git push origin HEAD
```

Applying SQL and deploying the frontend are still your steps. No live database reconciliation or production-data comparison was performed here.
