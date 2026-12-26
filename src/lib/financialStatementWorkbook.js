import * as XLSX from 'xlsx';

export const STATEMENT_SHEETS = [
  ['income', 'Income Statement'],
  ['balance', 'Balance Sheet'],
  ['cash', 'Cash Flow'],
];

const amountFormat = '#,##0.00;(#,##0.00);"-"';

function wrappedLines(text, maxLength = 82) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + word.length + 1 > maxLength) {
      lines.push(line);
      line = word;
    } else {
      line = line ? line + ' ' + word : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export function financialStatementWorkbook(statements, company, range) {
  const workbook = XLSX.utils.book_new();
  workbook.Props = {Title: 'Wholesale Financial Statements', Company: company};
  for (const [key, title] of STATEMENT_SHEETS) {
    const period = key === 'balance' ? 'As at ' + range.end : range.start + ' to ' + range.end;
    const note = key === 'balance' ? statements.status : key === 'income'
      ? 'Sales by invoice date. Expenses by payment or cheque issue date.'
      : 'Cash and bank. Cheques use their clearance dates.';
    const rows = [[company], [title], [period], [note], [], ['Line item', 'LKR']];
    for (const line of statements[key]) {
      rows.push([line.line, line.kind === 'section' ? null : line.amount ?? 'Needs verification']);
    }
    const notes = [...statements.notes];
    if (key === 'balance' && statements.closeSource) notes.unshift('Verified against ' + statements.closeSource);
    const noteLines = notes.flatMap(message => wrappedLines(message));
    if (noteLines.length > 0) {
      rows.push([], ['Review'], ...noteLines.map(message => [message]));
    }
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet['!cols'] = [{wch: 64}, {wch: 24}];
    sheet['!merges'] = [0, 1, 2, 3, ...noteLines.map((_, index) => statements[key].length + 8 + index)]
      .map(index => ({s: {r: index, c: 0}, e: {r: index, c: 1}}));
    for (const [index, line] of statements[key].entries()) {
      const cell = sheet['B' + (index + 7)];
      if (cell?.t === 'n') cell.z = line.kind === 'check' ? '#,##0.00;(#,##0.00);0.00' : amountFormat;
    }
    XLSX.utils.book_append_sheet(workbook, sheet, title);
  }
  return workbook;
}

export function downloadFinancialStatements(statements, company, range) {
  XLSX.writeFile(financialStatementWorkbook(statements, company, range), `financial-statements_${range.start}_to_${range.end}.xlsx`);
}
