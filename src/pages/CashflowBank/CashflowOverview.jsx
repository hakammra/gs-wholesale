import React, { useState } from 'react';
import CashflowLedger from '../../components/finance/CashflowLedger';
import { useWorkspaceState } from '../../hooks/useWorkspaceState';
import { useBusiness } from '../../context/BusinessContext';
import { useNotification } from '../../context/NotificationContext';
import { formatCurrency } from '../../lib/formatters';

export default function CashflowOverview() {
  const {
    recordDirectExpense,
    recordDirectIncome,
    deletePayment
  } = useBusiness();

  const { notifySuccess, notifyError } = useNotification();

  const [isExpenseModalOpen, setIsExpenseModalOpen] = useWorkspaceState('cashflow:isExpenseModalOpen', false);
  const [isIncomeModalOpen, setIsIncomeModalOpen] = useWorkspaceState('cashflow:isIncomeModalOpen', false);
  const [isSavingEntry, setIsSavingEntry] = useState(false);

  const [expenseForm, setExpenseForm] = useWorkspaceState('cashflow:expenseForm', {
    amount: '',
    expense_category: 'General Expense',
    payment_date: new Date().toISOString().slice(0, 10),
    payment_method: 'cash',
    cheque_no: '',
    cheque_date: new Date().toISOString().slice(0, 10),
    cheque_bank: '',
    cheque_branch: '',
    payee_name: '',
    reference: '',
    notes: ''
  });

  const [incomeForm, setIncomeForm] = useWorkspaceState('cashflow:incomeForm', {
    amount: '',
    income_category: "Owner's Capital Investment (Initial)",
    payment_date: new Date().toISOString().slice(0, 10),
    payment_method: 'cash',
    payer_name: '',
    reference: '',
    notes: ''
  });

  const handleSaveExpense = async (e) => {
    e.preventDefault();
    if (isSavingEntry) return;
    const amt = Number(expenseForm.amount);
    if (amt <= 0) {
      notifyError('Please enter a valid expense amount');
      return;
    }

    setIsSavingEntry(true);
    try {
      await recordDirectExpense({
        amount: amt,
        expense_category: expenseForm.expense_category,
        payment_date: expenseForm.payment_date,
        payment_method: expenseForm.payment_method,
        bank_account_id: null,
        cheque_no: expenseForm.cheque_no,
        cheque_date: expenseForm.cheque_date,
        cheque_bank: expenseForm.cheque_bank,
        cheque_branch: expenseForm.cheque_branch,
        payee_name: expenseForm.payee_name,
        reference: expenseForm.reference,
        notes: expenseForm.notes
      });
      setIsExpenseModalOpen(false);
      setExpenseForm({
        amount: '',
        expense_category: 'General Expense',
        payment_date: new Date().toISOString().slice(0, 10),
        payment_method: 'cash',
        cheque_no: '',
        cheque_date: new Date().toISOString().slice(0, 10),
        cheque_bank: '',
        cheque_branch: '',
        payee_name: '',
        reference: '',
        notes: ''
      });
    } catch (err) {
      notifyError(err.message);
    } finally {
      setIsSavingEntry(false);
    }
  };

  const handleSaveIncome = async (e) => {
    e.preventDefault();
    if (isSavingEntry) return;
    const amt = Number(incomeForm.amount);
    if (amt <= 0) {
      notifyError('Please enter a valid inflow amount');
      return;
    }

    setIsSavingEntry(true);
    try {
      await recordDirectIncome({
        amount: amt,
        income_category: incomeForm.income_category,
        payment_date: incomeForm.payment_date,
        payment_method: incomeForm.payment_method,
        bank_account_id: null,
        payer_name: incomeForm.payer_name,
        reference: incomeForm.reference,
        notes: incomeForm.notes
      });
      setIsIncomeModalOpen(false);
      setIncomeForm({
        amount: '',
        income_category: "Owner's Capital Investment (Initial)",
        payment_date: new Date().toISOString().slice(0, 10),
        payment_method: 'cash',
        payer_name: '',
        reference: '',
        notes: ''
      });
    } catch (err) {
      notifyError(err.message);
    } finally {
      setIsSavingEntry(false);
    }
  };

  const handleDeleteTransaction=async payment=>{
    if(!window.confirm('Delete this direct cashflow entry?'))return false;
    try {await deletePayment(payment.id);notifySuccess('Cashflow entry removed');return true;}
    catch(err){notifyError(err.message);return false;}
  };

  return (
    <div className="page-section" style={{ padding: 18 }}>
      <CashflowLedger onIncome={()=>setIsIncomeModalOpen(true)} onExpense={()=>setIsExpenseModalOpen(true)} onDelete={handleDeleteTransaction}/>

      {/* Modal: Record Direct Expense / Outflow */}
      {isExpenseModalOpen && (
        <div className="modal-overlay">
          <div className="modal-box modal-md">
            <div className="modal-header">
              <h3>+ Record Operational Expense / Cash Outflow</h3>
              <button type="button" onClick={() => setIsExpenseModalOpen(false)} className="modal-close">&times;</button>
            </div>

            <form onSubmit={handleSaveExpense}>
              <div className="modal-body">
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label>Expense Amount (Rs) *</label>
                    <input
                      type="number"
                      step="0.01"
                      required
                      autoFocus
                      className="mono font-semibold"
                      placeholder="e.g. 15000"
                      value={expenseForm.amount}
                      onChange={(e) => setExpenseForm(prev => ({ ...prev, amount: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label>Payment Date *</label>
                    <input
                      type="date"
                      required
                      value={expenseForm.payment_date}
                      onChange={(e) => setExpenseForm(prev => ({ ...prev, payment_date: e.target.value }))}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
                  <div>
                    <label>Expense Category</label>
                    <select
                      value={expenseForm.expense_category}
                      onChange={(e) => setExpenseForm(prev => ({ ...prev, expense_category: e.target.value }))}
                    >
                      <option value="General Expense">General Operational Expense</option>
                      <option value="Shop Rent">Shop / Warehouse Rent</option>
                      <option value="Electricity & Utilities">Electricity & Utilities</option>
                      <option value="Transport & Delivery">Transport & Local Delivery</option>
                      <option value="Staff Salaries">Staff Salaries / Allowance</option>
                      <option value="Petty Cash">Petty Cash Top-up</option>
                      <option value="Packaging & Printing">Packaging & Bill Printing</option>
                      <option value="Maintenance">Equipment / Repair Maintenance</option>
                    </select>
                  </div>
                  <div>
                    <label>Payee / Paid To</label>
                    <input
                      type="text"
                      placeholder="e.g. Landlord, CEB, Driver, Staff"
                      value={expenseForm.payee_name}
                      onChange={(e) => setExpenseForm(prev => ({ ...prev, payee_name: e.target.value }))}
                    />
                  </div>
                </div>

                <div style={{ marginTop: 12 }}>
                  <label>Payment Method *</label>
                  <div className="payment-method-selector">
                    <button
                      type="button"
                      className={`payment-method-btn cash ${expenseForm.payment_method === 'cash' ? 'active' : ''}`}
                      onClick={() => setExpenseForm(prev => ({ ...prev, payment_method: 'cash' }))}
                    >
                      <span>💵</span> Cash
                    </button>
                    <button
                      type="button"
                      className={`payment-method-btn bank ${expenseForm.payment_method === 'bank' ? 'active' : ''}`}
                      onClick={() => setExpenseForm(prev => ({ ...prev, payment_method: 'bank' }))}
                    >
                      <span>🏦</span> Bank Transfer
                    </button>
                    <button
                      type="button"
                      className={`payment-method-btn cheque ${expenseForm.payment_method === 'cheque' ? 'active' : ''}`}
                      onClick={() => setExpenseForm(prev => ({ ...prev, payment_method: 'cheque' }))}
                    >
                      <span>📝</span> Cheque
                    </button>
                  </div>
                </div>

                {expenseForm.payment_method === 'cheque' && (
                  <div className="transaction-details-grid" style={{ marginTop: 12 }}>
                    <div><label>Cheque Number *</label><input required value={expenseForm.cheque_no} onChange={(e) => setExpenseForm(prev => ({ ...prev, cheque_no: e.target.value }))} /></div>
                    <div><label>Cheque Date *</label><input type="date" required value={expenseForm.cheque_date} onChange={(e) => setExpenseForm(prev => ({ ...prev, cheque_date: e.target.value }))} /></div>
                    <div><label>Cheque Bank *</label><input required value={expenseForm.cheque_bank} onChange={(e) => setExpenseForm(prev => ({ ...prev, cheque_bank: e.target.value }))} /></div>
                    <div><label>Branch</label><input value={expenseForm.cheque_branch} onChange={(e) => setExpenseForm(prev => ({ ...prev, cheque_branch: e.target.value }))} /></div>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
                  <div>
                    <label>Bill / Voucher Reference</label>
                    <input
                      type="text"
                      placeholder="e.g. Receipt #, Bank Slip #, Bill #"
                      value={expenseForm.reference}
                      onChange={(e) => setExpenseForm(prev => ({ ...prev, reference: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label>Notes</label>
                    <input
                      type="text"
                      placeholder="Additional notes"
                      value={expenseForm.notes}
                      onChange={(e) => setExpenseForm(prev => ({ ...prev, notes: e.target.value }))}
                    />
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button type="button" onClick={() => setIsExpenseModalOpen(false)} className="secondary-button">
                  Cancel
                </button>
                <button type="submit" className="primary-button" style={{ fontWeight: 800 }} disabled={isSavingEntry}>
                  {isSavingEntry ? 'Saving…' : 'Save Expense Outflow'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Record Capital Investment / Direct Inflow */}
      {isIncomeModalOpen && (
        <div className="modal-overlay">
          <div className="modal-box modal-md" style={{ maxWidth: 540 }}>
            <div className="modal-header" style={{ background: '#12251a', borderBottom: '1px solid #10b981' }}>
              <h3 style={{ color: '#52e37e', display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <span>💰</span> Record Capital / Cash Inflow
              </h3>
              <button
                type="button"
                onClick={() => setIsIncomeModalOpen(false)}
                className="modal-close"
              >
                &times;
              </button>
            </div>

            <form onSubmit={handleSaveIncome}>
              <div className="modal-body" style={{ padding: 20 }}>
                <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 0, marginBottom: 14 }}>
                  Record initial starting capital, partner equity, bank loan, rebates, or non-sales cash injections to maintain accurate cashflow.
                </p>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label>Inflow Amount (LKR) *</label>
                    <input
                      type="number"
                      step="0.01"
                      required
                      autoFocus
                      className="mono font-semibold"
                      placeholder="e.g. 5000000"
                      value={incomeForm.amount}
                      onChange={(e) => setIncomeForm(prev => ({ ...prev, amount: e.target.value }))}
                      style={{ fontSize: 16, color: '#52e37e' }}
                    />
                  </div>
                  <div>
                    <label>Received Date *</label>
                    <input
                      type="date"
                      required
                      value={incomeForm.payment_date}
                      onChange={(e) => setIncomeForm(prev => ({ ...prev, payment_date: e.target.value }))}
                    />
                  </div>
                </div>

                <div style={{ marginTop: 12 }}>
                  <label>Inflow / Capital Category *</label>
                  <select
                    value={incomeForm.income_category}
                    onChange={(e) => setIncomeForm(prev => ({ ...prev, income_category: e.target.value }))}
                    style={{ fontWeight: 600 }}
                  >
                    <optgroup label="Owner & Equity Capital">
                      <option value="Owner's Capital Investment (Initial)">Owner's Initial Capital Investment</option>
                      <option value="Additional Owner Equity / Capital Injection">Additional Owner Equity / Capital Injection</option>
                      <option value="Partner / Shareholder Contribution">Partner / Shareholder Contribution</option>
                      <option value="Director / Owner Personal Loan to Business">Director / Owner Personal Loan to Business</option>
                    </optgroup>
                    <optgroup label="Financing & Loans">
                      <option value="Bank Business Loan / Financing Facility">Bank Business Loan / Financing Facility</option>
                      <option value="Short-term Working Capital Loan">Short-term Working Capital Loan</option>
                    </optgroup>
                    <optgroup label="Rebates & Supplier Incentives">
                      <option value="Supplier Volume Rebate / Bonus">Supplier Volume Rebate / Bonus</option>
                      <option value="Supplier Warranty Claim / Compensation">Supplier Warranty Claim / Compensation</option>
                    </optgroup>
                    <optgroup label="Assets & Other Inflows">
                      <option value="Disposal / Sale of Used Equipment or Assets">Disposal / Sale of Used Equipment or Assets</option>
                      <option value="Packaging Scrap / Recycling Income">Packaging Scrap / Recycling Income</option>
                      <option value="Bank Interest & Financial Income">Bank Interest & Financial Income</option>
                      <option value="Other Non-Sales Inflow">Other Non-Sales Inflow</option>
                    </optgroup>
                  </select>
                </div>

                <div style={{ marginTop: 12 }}>
                  <label>Investor / Payer / Source</label>
                  <input
                    type="text"
                    placeholder="e.g. Managing Director, Commercial Bank, Partner Name"
                    value={incomeForm.payer_name}
                    onChange={(e) => setIncomeForm(prev => ({ ...prev, payer_name: e.target.value }))}
                  />
                </div>

                <div style={{ marginTop: 12 }}>
                  <label>Deposit / Inflow Method *</label>
                  <div className="payment-method-selector">
                    <button
                      type="button"
                      className={`payment-method-btn cash ${incomeForm.payment_method === 'cash' ? 'active' : ''}`}
                      onClick={() => setIncomeForm(prev => ({ ...prev, payment_method: 'cash' }))}
                    >
                      <span>💵</span> Cash Drawer
                    </button>
                    <button
                      type="button"
                      className={`payment-method-btn bank ${incomeForm.payment_method === 'bank' ? 'active' : ''}`}
                      onClick={() => setIncomeForm(prev => ({ ...prev, payment_method: 'bank' }))}
                    >
                      <span>🏦</span> Bank Deposit
                    </button>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
                  <div>
                    <label>Deposit Slip / Reference #</label>
                    <input
                      type="text"
                      placeholder="e.g. Slip #8812, Transfer Ref, Cheque #"
                      value={incomeForm.reference}
                      onChange={(e) => setIncomeForm(prev => ({ ...prev, reference: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label>Description / Notes</label>
                    <input
                      type="text"
                      placeholder="e.g. Initial capital to purchase wholesale stock"
                      value={incomeForm.notes}
                      onChange={(e) => setIncomeForm(prev => ({ ...prev, notes: e.target.value }))}
                    />
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button type="button" onClick={() => setIsIncomeModalOpen(false)} className="secondary-button">
                  Cancel
                </button>
                <button type="submit" className="primary-button" style={{ background: '#1d733a', borderColor: '#28a745', fontWeight: 800 }} disabled={isSavingEntry}>
                  {isSavingEntry ? 'Saving…' : 'Save Capital Inflow'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
