import React from 'react';
import {formatCurrency,formatDate} from '../../lib/formatters';
export function financeCell(value,type) {
  if(value==null)return type==='date' ? 'Unknown' : ['currency','number','percent'].includes(type) ? 'Not recorded' : '-';
  if(type==='currency')return formatCurrency(value);
  if(type==='number')return Number(value).toLocaleString('en-LK',{maximumFractionDigits:2});
  if(type==='percent')return Number(value).toFixed(2)+'%';
  if(type==='date')return value ? formatDate(value) : 'Opening';
  return String(value);
}
export default function FinanceTable({report,page=0,pageSize=50,onPage,onView,monthHeadings=false}) {
  const rows=report.rows.slice(page*pageSize,(page+1)*pageSize);
  let month='';
  return <><p className="finance-scroll-hint">Swipe the table to see all columns</p><div className="table-responsive finance-table"><table><thead><tr>{report.columns.map(c=><th key={c.key}>{c.label}</th>)}{onView && <th>View</th>}</tr></thead>
    <tbody>{rows.map((row,index)=>{
      const key=String(row.date || '').slice(0,7) || 'Unknown date';
      const heading=monthHeadings && key!==month;month=key;
      const monthLabel=/^\d{4}-\d{2}$/.test(key)?new Intl.DateTimeFormat('en-GB',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(key+'-01T12:00:00Z')):key;
      return <React.Fragment key={row.id || index}>{heading && <tr className="finance-month"><th colSpan={report.columns.length+(onView?1:0)}><span>{monthLabel}</span></th></tr>}
        <tr className={row.row_kind==='opening' ? 'finance-opening' : ''}>{report.columns.map(c=><td key={c.key} className={['currency','number','percent'].includes(c.type)?'mono finance-number':''}>{c.key==='periodBalance' && row.status==='Non-cash' && row[c.key]==null ? '—' : financeCell(row[c.key],c.type)}</td>)}
          {onView && <td>{row.view && row.row_kind!=='opening' ? <button className="secondary-button small-button" onClick={()=>onView(row.view)}>View</button> : '—'}</td>}</tr></React.Fragment>;
    })}{!rows.length && <tr><td colSpan={report.columns.length+(onView?1:0)}>No recorded entries.</td></tr>}</tbody>
    {report.totals && <tfoot><tr>{report.columns.map((c,i)=><td key={c.key}>{i===0?'TOTAL':Object.hasOwn(report.totals,c.key)?financeCell(report.totals[c.key],c.type):''}</td>)}{onView&&<td/>}</tr></tfoot>}
  </table></div>{onPage && <div className="finance-pagination"><button className="secondary-button small-button" disabled={page===0} onClick={()=>onPage(page-1)}>Previous</button><span>{report.rows.length ? page*pageSize+1 : 0}–{Math.min((page+1)*pageSize,report.rows.length)} of {report.rows.length}</span><button className="secondary-button small-button" disabled={(page+1)*pageSize>=report.rows.length} onClick={()=>onPage(page+1)}>Next</button></div>}</>;
}
