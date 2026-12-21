const fs = require('fs');
const path = require('path');

const read = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
const financeDesk = read('miniprogram/pages/admin/finance-desk/index.js');
const engineeringWorkspace = read('miniprogram/pages/build/workspace-page.js');
const methodBody = (source, name, next) => {
  const match = source.match(new RegExp(name + '\\\\(\\\\)\\\\{([\\\\s\\\\S]*?)\\\\n \\\\},\\\\n ' + next + '\\\\(\\\\)'));
  return match ? match[1] : '';
};
const financeHide = methodBody(financeDesk, 'onHide', 'onUnload');
const financeUnload = financeDesk.match(/onUnload\(\)\{([\s\S]*)$/)?.[1] || '';
const engineeringHide = methodBody(engineeringWorkspace, 'onHide', 'onUnload');
const engineeringUnload = engineeringWorkspace.match(/onUnload\(\)\{([\s\S]*)$/)?.[1] || '';

// Finance ledger: keep the immediate onShow/write-after refresh, but cap the
// visible fallback poll at 30s and never leave it alive when the page hides.
if (!/const BOOK_REFRESH_MS=30000;/.test(financeDesk)) {
  throw new Error('finance desk must declare BOOK_REFRESH_MS=30000');
}
if (!/this\.__bookRefreshTimer=setInterval\(\(\)=>\{[\s\S]*?this\.canRefreshVisibleBook\(\)[\s\S]*?this\.loadBookLedger\(true\)[\s\S]*?\},BOOK_REFRESH_MS\);/.test(financeDesk)) {
  throw new Error('finance desk must use guarded BOOK_REFRESH_MS polling');
}
if (/this\.__bookRefreshTimer=setInterval\(\(\)=>\{[\s\S]*?\},6000\);/.test(financeDesk)) {
  throw new Error('finance desk still has 6s ledger polling');
}
if (!/onShow\(\)[\s\S]*?loadBookLedger\(false,round\)/.test(financeDesk)) {
  throw new Error('finance desk must keep immediate onShow ledger loading');
}
if (!/canRefreshVisibleBook\(\)[\s\S]*?__financeHidden/.test(financeDesk)) {
  throw new Error('finance desk polling must guard hidden pages');
}
if (!/clearInterval\(this\.__bookRefreshTimer\)/.test(financeHide)) {
  throw new Error('finance desk must clear ledger polling in onHide');
}
if (!/clearInterval\(this\.__bookRefreshTimer\)/.test(financeUnload)) {
  throw new Error('finance desk must clear ledger polling in onUnload');
}

// Engineering project list already has the intended low-frequency fallback and
// hide/unload cleanup. Keep this contract covered so later changes do not
// regress into high-frequency or hidden-page requests.
if (!/this\.__projectRefreshTimer=setInterval\(\(\)=>\{[\s\S]*?__workspaceVisible[\s\S]*?canRefreshVisibleProjects\(\)[\s\S]*?\},30000\);/.test(engineeringWorkspace)) {
  throw new Error('engineering workspace must keep its visible 30s project poll');
}
if (!/__workspaceVisible=false/.test(engineeringHide) || !/clearInterval\(this\.__projectRefreshTimer\)/.test(engineeringHide)) {
  throw new Error('engineering workspace must clear project polling in onHide');
}
if (!/__workspaceVisible=false/.test(engineeringUnload) || !/clearInterval\(this\.__projectRefreshTimer\)/.test(engineeringUnload)) {
  throw new Error('engineering workspace must clear project polling in onUnload');
}

console.log('finance ledger and engineering project polling guard: PASS');
