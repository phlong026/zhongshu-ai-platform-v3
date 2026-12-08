const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const pagesRoot = path.join(__dirname, '..', 'miniprogram', 'pages');
const excludedPageRoots = new Set(['business', 'customer-flow', 'sales']);

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(entryPath) : [entryPath];
  });
}

const pageFiles = walk(pagesRoot).filter((file) => {
  if (!file.endsWith('.wxml')) return false;
  const relative = path.relative(pagesRoot, file);
  return !excludedPageRoots.has(relative.split(path.sep)[0]);
});

const readPage = (relativePath) => fs.readFileSync(path.join(pagesRoot, relativePath), 'utf8');

test('native pickers use the shared selection trigger without duplicate arrows', () => {
  const missingSharedTrigger = [];
  const duplicateArrows = [];
  const multipleSharedTriggers = [];

  for (const file of pageFiles) {
    const source = fs.readFileSync(file, 'utf8');
    const pickerPattern = /<picker\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/picker>/g;
    for (const match of source.matchAll(pickerPattern)) {
      const body = match[1];
      if (!/<(?:view|button)\b[^>]*class="[^"]*\bzs-select-trigger\b/.test(body)) {
        missingSharedTrigger.push(path.relative(pagesRoot, file));
      }
      if ((body.match(/\bzs-select-trigger\b/g) || []).length !== 1) {
        multipleSharedTriggers.push(path.relative(pagesRoot, file));
      }
      if (/[⌄﹀▼▾›]/.test(body) || /creation-(?:down|chevron(?:-muted)?)\.png/.test(body)) {
        duplicateArrows.push(path.relative(pagesRoot, file));
      }
    }
  }

  assert.deepEqual([...new Set(missingSharedTrigger)], []);
  assert.deepEqual([...new Set(multipleSharedTriggers)], []);
  assert.deepEqual([...new Set(duplicateArrows)], []);
});

test('shared selection arrows are rendered by view or button elements', () => {
  const textTriggerFiles = pageFiles
    .filter((file) => /<text\b[^>]*class="[^"]*\bzs-select-trigger\b/.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(pagesRoot, file));

  assert.deepEqual(textTriggerFiles, []);
});

test('selection and disclosure controls do not render legacy down-arrow glyphs or images', () => {
  const legacyArrowFiles = pageFiles
    .filter((file) => /[⌄﹀▼▾]/.test(fs.readFileSync(file, 'utf8'))
      || /creation-down\.png/.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(pagesRoot, file));

  assert.deepEqual(legacyArrowFiles, []);
});

test('plain label and picker rows use one full-row hit target while split controls stay separate', () => {
  const account = readPage('account/index.wxml');
  const management = readPage('admin/management-settings.wxml');
  const financeDesk = readPage('admin/finance-desk/index.wxml');
  const financeWorkbench = readPage('admin/finance-desk/workbench.wxml');
  const paymentPlan = readPage('workflow/payment-plan/index.wxml');
  const materialFlow = readPage('build/material-flow/index.wxml');

  assert.match(account, /class="row zs-select-row"><text class="label">关联项目<\/text><picker/);
  assert.match(account, /class="row zs-select-row"><text class="label">期望到货<\/text><picker/);
  assert.doesNotMatch(account, /class="row inset zs-select-row"><text class="label">部门<\/text>/);
  assert.match(management, /class="owner-form-row zs-select-row"/);
  assert.match(financeDesk, /class="fin-form-row zs-select-row"><text class="fin-muted">收款日期<\/text><picker/);
  assert.doesNotMatch(financeDesk, /class="fin-flow-row zs-select-row"/);
  assert.match(financeWorkbench, /class="fin-form-row zs-select-row"><text>实际日期<\/text><picker/);
  assert.match(financeWorkbench, /class="fin-form-row zs-select-row"><text>原工程<\/text><picker[^\n]*?<\/picker><\/view>\s*<text[^\n]*class="book-tab-note"/);
  assert.match(paymentPlan, /<picker\b[^>]*bindchange="setSignatureDate"[^>]*><view[^>]*><text>实际签订日期/);
  assert.doesNotMatch(paymentPlan, /plan-label-row zs-select-row/);
  assert.doesNotMatch(materialFlow, /flow-field zs-select-row/);
});

test('standalone month and list filters stay compact', () => {
  for (const page of [
    'admin/brief/index.wxml',
    'admin/detail/index.wxml',
    'admin/finance/index.wxml',
    'admin/finance-desk/index.wxml',
    'admin/performance/index.wxml',
    'admin/tasks/index.wxml',
    'admin/payroll/index.wxml',
    'account/index.wxml',
    'headquarters/index.wxml',
    'headquarters/franchises.wxml',
  ]) {
    assert.match(readPage(page), /zs-select-trigger zs-select-compact/, page);
  }
});
