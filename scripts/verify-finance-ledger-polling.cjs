const fs = require('fs');
const path = require('path');

const page = path.join(__dirname, '..', 'miniprogram', 'pages', 'admin', 'finance-desk', 'index.js');
const source = fs.readFileSync(page, 'utf8');

// Batch A guard: the visible project ledger must not poll more often than 30s.
if (!/const BOOK_REFRESH_MS=30000;/.test(source)) {
  throw new Error('finance desk must declare BOOK_REFRESH_MS=30000');
}
if (!/this\\.__bookRefreshTimer=setInterval\\(\\(\\)=>\\{[\\s\\S]*?\\},BOOK_REFRESH_MS\\);/.test(source)) {
  throw new Error('finance desk must use BOOK_REFRESH_MS for ledger polling');
}
if (/this\\.__bookRefreshTimer=setInterval\\(\\(\\)=>\\{[\\s\\S]*?\\},6000\\);/.test(source)) {
  throw new Error('finance desk still has 6s ledger polling');
}
if (!/clearInterval\\(this\\.__bookRefreshTimer\\)/.test(source)) {
  throw new Error('finance desk must clear ledger polling when hidden/unloaded');
}

console.log('finance ledger polling baseline guard: PASS');
