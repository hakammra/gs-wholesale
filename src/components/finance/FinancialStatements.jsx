import React, {useEffect, useMemo, useState} from 'react';
import {useAuth} from '../../context/AuthContext';
import {supabase} from '../../lib/supabaseClient';
import {formatCurrency, formatDate} from '../../lib/formatters';
import {reportDateKey} from '../../lib/reportData';
import {CLOSE_FIELDS, makeFinancialStatements, statementRange} from '../../lib/financialStatements';
import {downloadFinancialStatements, STATEMENT_SHEETS} from '../../lib/financialStatementWorkbook';
import {useWorkspaceState} from '../../hooks/useWorkspaceState';

function closingError(error) {
  if (['42P01', 'PGRST205', 'PGRST202'].includes(error.code)) {
    return 'Run migration 025 in Wholesale Supabase to save closing balances.';
  }
  return error.message;
}

function ClosingForm({asOf, initial, saved, onSave, onClose}) {
  const [values, setValues] = useState(() => Object.fromEntries(CLOSE_FIELDS.map(([key]) => [key, initial?.[key] ?? ''])));
  const [source, setSource] = useState(saved?.source_note || '');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    if (!confirmed || busy) return;
    setBusy(true);
    setError('');
    try {
      const balances = Object.fromEntries(CLOSE_FIELDS.map(([key]) => [key, Number(values[key])]));
      const result = await supabase.rpc('wholesale_save_statement_close_v25', {
        p_close_date: asOf, p_balances: balances, p_source_note: source.trim(),
        p_expected_revision: saved?.revision ?? null,
      });
      if (result.error) throw result.error;
      onSave(result.data);
    } catch (failure) {
      setError(closingError(failure));
    } finally {
      setBusy(false);
    }
  }

  return <div className="modal-overlay finance-opening-overlay">
    <form className="modal-box" role="dialog" aria-modal="true" aria-label="Verify closing balances" onSubmit={submit}>
      <div className="modal-header">
        <h3>Closing balances for {formatDate(asOf)}</h3>
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
      </div>
      <div className="modal-body">
        <small>Use balances for this date. Include reserves in inventory on hand and enter zero for any line that does not apply. List outstanding cheques separately from trade balances.</small>
        <div className="statement-close-fields">
          {CLOSE_FIELDS.map(([key, title]) => <label key={key}>{title}
            <input type="number" required min="0" max="999999999999.99" step="0.01" value={values[key]}
              onChange={event => setValues(previous => ({...previous, [key]: event.target.value}))}/>
          </label>)}
        </div>
        <label>Source or reference<input required maxLength={500} value={source} onChange={event => setSource(event.target.value)}
          placeholder="e.g. stock count and month-end balances"/></label>
        <label className="finance-checkbox"><input type="checkbox" checked={confirmed} required
          onChange={event => setConfirmed(event.target.checked)}/>I verified these balances for the closing date.</label>
        {error && <p role="alert" className="amount-out">{error}</p>}
      </div>
      <div className="modal-footer">
        <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="primary-button" disabled={busy || !confirmed || !source.trim()}>{busy ? 'Saving…' : 'Save closing balances'}</button>
      </div>
    </form>
  </div>;
}

export default function FinancialStatements({data, loading, error, refresh, companyName}) {
  const {isAdmin} = useAuth();
  const today = reportDateKey();
  const [month, setMonth] = useWorkspaceState('statements:month', today.slice(0, 7));
  const [months, setMonths] = useWorkspaceState('statements:months', 1);
  const [tab, setTab] = useState('income');
  const [closeState, setCloseState] = useState(null);
  const [editing, setEditing] = useState(false);
  const [reload, setReload] = useState(0);
  const range = statementRange(month, months, today);
  const end = range?.end;

  useEffect(() => {
    if (!data || !end) return;
    let active = true;
    setCloseState(null);
    supabase.from('wholesale_statement_closes').select('close_date,balances,source_note,revision')
      .eq('close_date', end).maybeSingle().then(result => {
        if (active) setCloseState({end, record: result.data, error: result.error && closingError(result.error)});
      }, failure => {
        if (active) setCloseState({end, error: closingError(failure)});
      });
    return () => { active = false; };
  }, [Boolean(data), end, reload]);

  const closeLoaded = closeState?.end === end;
  const saved = closeLoaded ? closeState?.record : null;
  const statements = useMemo(() => data && range ? makeFinancialStatements(data, range, saved) : null, [data, range?.start, end, saved]);
  const name = companyName || 'Gatronix Store - Wholesale';
  const ready = statements && closeLoaded && !loading && !error;
  const title = STATEMENT_SHEETS.find(([key]) => key === tab)[1];
  return <section className="panel-card statement-panel">
    <div className="finance-heading"><h3>Financial Statements</h3><div className="finance-actions">
      <button className="secondary-button" disabled={loading} onClick={() => {refresh(); setReload(value => value + 1);}}>Refresh</button>
      <button className="primary-button" disabled={!ready} onClick={() => downloadFinancialStatements(statements, name, range)}>Download Excel</button>
    </div></div>
    <div className="finance-filters">
      <label>Ending month<input type="month" value={month} min="2000-01" max={today.slice(0, 7)}
        onChange={event => {setMonth(event.target.value); setEditing(false);}}/></label>
      <label>Period<select value={months} onChange={event => setMonths(Number(event.target.value))}>
        <option value={1}>One month</option><option value={3}>Three months ending in selected month</option>
      </select></label>
    </div>
    {range ? <small>{formatDate(range.start)} to {formatDate(range.end)} · LKR</small> : <p>Choose an ending month up to the current month.</p>}
    {error && <p role="alert" className="amount-out">{error}</p>}
    {closeState?.error && closeLoaded && <p role="alert" className="finance-notice">{closeState.error}</p>}
    {range && !ready && !error && <p>Loading statements…</p>}
    {ready && <>
      <div className="finance-actions statement-tabs" aria-label="Statements">
        {STATEMENT_SHEETS.map(([key, name]) => <button key={key} className={'secondary-button ' + (tab === key ? 'active' : '')}
          aria-pressed={tab === key} onClick={() => {setTab(key); setEditing(false);}}>{name}</button>)}
      </div>
      <div className="finance-heading">
        <div><h3>{title}</h3>
          {tab === 'balance' && <small>As at {formatDate(end)} · {statements.status}</small>}
          {tab === 'income' && <small>Expenses come from Cashflow. Salary, rent and travel can be recorded there as they are paid.</small>}
          {tab === 'cash' && <small>Cheques use their clearance dates. Account transfers are excluded.</small>}
        </div>
        {tab === 'balance' && isAdmin && !closeState?.error && <button className="secondary-button"
          onClick={() => setEditing(true)}>{saved ? 'Edit closing balances' : 'Verify closing balances'}</button>}
      </div>
      {saved && tab === 'balance' && <p className="statement-source">Verified against {saved.source_note}</p>}
      {statements.notes.map(note => <p key={note} className="finance-notice">{note}</p>)}
      <table className="statement-table">
        <thead><tr><th scope="col">Line item</th><th scope="col">LKR</th></tr></thead>
        <tbody>{statements[tab].map(line => <tr key={line.line} className={'statement-' + (line.kind || 'detail')}>
          {line.kind === 'section' ? <th scope="row" colSpan={2}>{line.line}</th> : <>
            <th scope="row">{line.line}</th>
            <td className={line.kind === 'check' && line.amount !== 0 ? 'amount-out' : ''}>
              {line.amount == null ? 'Needs verification' : formatCurrency(line.amount)}
            </td>
          </>}
        </tr>)}</tbody>
      </table>
      {editing && <ClosingForm key={end} asOf={end} initial={saved?.balances || statements.currentBalances} saved={saved}
        onClose={() => setEditing(false)} onSave={record => {setCloseState({end, record}); setEditing(false);}}/>}
    </>}
  </section>;
}
