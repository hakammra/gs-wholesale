import React, { useEffect, useState } from 'react';
import { useBusiness } from '../../context/BusinessContext';
import { formatCurrency, formatDate } from '../../lib/formatters';

export default function ReturnPicker({ customer, cartItems, onAdd, onClose }) {
  const { findReturnItems } = useBusiness();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [quantities, setQuantities] = useState({});
  const [damaged, setDamaged] = useState({});
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const result = await findReturnItems(customer.id, query);
        if (!cancelled) { setRows(result); setError(''); }
      } catch (err) { if (!cancelled) setError(err.message); }
      finally { if (!cancelled) setLoading(false); }
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [customer.id, query]);
  return <div className="modal-overlay"><div className="modal-box modal-lg pos-return-picker" role="dialog" aria-modal="true" aria-labelledby="return-title">
    <div className="modal-header"><h3 id="return-title">Return items · {customer.business_name}</h3><button className="modal-close" onClick={onClose} aria-label="Close returns">×</button></div>
    <div className="modal-body">
      <input type="search" autoFocus placeholder="Search item name, code or invoice number…" value={query} onChange={event => setQuery(event.target.value)} aria-label="Search return invoices" />
      <p className="muted">Recent invoices first. Returns use the original discounted price. Add replacements, or use Offset for a negative total to reduce the customer balance.</p>
      {error && <p role="alert" className="amount-out">{error}</p>}
      {loading ? <p role="status">Loading invoices…</p> : rows.length === 0 ? <p>No returnable items found.</p> : rows.map(item => {
        const pending = cartItems.filter(line => line.is_return && line.original_item_id === item.id).reduce((sum, line) => sum + Math.abs(Number(line.qty)), 0);
        const remaining = Math.max(0, Number(item.remaining_qty) - pending);
        const qty = quantities[item.id] ?? 1;
        const valid = Number(qty) > 0 && Number(qty) <= remaining;
        return <div className="pos-return-choice" key={item.id}>
          <div><strong>{item.product_name}</strong><small>{item.doc_no} · {formatDate(item.doc_date)} · {item.item_code}</small><small>{remaining} available to return · {formatCurrency(item.return_unit_price)} each</small></div>
          <div className="pos-return-choice-controls">
            <label>Qty<input type="number" min="0.01" step="0.01" max={remaining} value={qty} onChange={event => setQuantities(previous => ({ ...previous, [item.id]: event.target.value }))} /></label>
            <label className="pos-return-damaged"><input type="checkbox" checked={!!damaged[item.id]} onChange={event => setDamaged(previous => ({ ...previous, [item.id]: event.target.checked }))} />Damaged</label>
            <button className="primary-button" disabled={!valid} onClick={() => onAdd(item, Number(qty), !!damaged[item.id])}>{remaining > 0 ? 'Add return' : 'Already added'}</button>
          </div>
        </div>;
      })}
    </div><div className="modal-footer"><button className="secondary-button" onClick={onClose}>Done</button></div>
  </div></div>;
}
