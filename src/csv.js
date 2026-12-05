'use strict';
// CSV reader with the rules of the Python "excel" dialect: comma, double quote, "" escape.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let state = 'start'; // start | field | quoted | quote_in_quoted
  let rowOpen = false;
  const endField = () => { row.push(field); field = ''; };
  const endRow = () => { rows.push(row); row = []; rowOpen = false; state = 'start'; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (state === 'quoted') {
      if (c === '"') state = 'quote_in_quoted'; else field += c;
      continue;
    }
    if (state === 'quote_in_quoted') {
      if (c === '"') { field += '"'; state = 'quoted'; continue; }
      if (c === ',') { endField(); state = 'start'; rowOpen = true; continue; }
      if (c === '\n' || c === '\r') {
        endField();
        if (c === '\r' && text[i + 1] === '\n') i++;
        endRow();
        continue;
      }
      field += c;
      state = 'field';
      continue;
    }
    if (c === '\n' || c === '\r') {
      if (rowOpen || state === 'field') endField();
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
      continue;
    }
    rowOpen = true;
    if (c === ',') { endField(); state = 'start'; continue; }
    if (state === 'start' && c === '"') { state = 'quoted'; continue; }
    field += c;
    state = 'field';
  }
  if (rowOpen || state === 'field' || state === 'quoted' || state === 'quote_in_quoted') {
    endField();
    rows.push(row);
  }
  return rows;
}

module.exports = { parseCsv };
