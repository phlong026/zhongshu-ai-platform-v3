const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const desk = path.join(root, 'miniprogram/pages/admin/finance-desk');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function wxmlFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(dir, entry.name);
    return entry.isDirectory() ? wxmlFiles(target) : entry.name.endsWith('.wxml') ? [target] : [];
  });
}

const pickers = wxmlFiles(desk).flatMap(file => {
  const source = fs.readFileSync(file, 'utf8');
  return [...source.matchAll(/<picker\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)]
    .map(match => ({ file: path.relative(root, file), tag: match[0] }));
});

assert.strictEqual(pickers.length, 59, 'finance-desk picker 数量变化后须重新复核');
for (const { file, tag } of pickers) {
  assert(/\bvalue=/.test(tag), `${file} 的业务 picker 未绑定当前值：${tag}`);
}

for (const file of ['index.wxml', 'workbench.wxml', 'journey.wxml', 'journey-forms.wxml', 'ledger-forms.wxml', 'receipt-revision.wxml']) {
  assert(read(`miniprogram/pages/admin/finance-desk/${file}`).includes('module="fp"'), `${file} 未接入统一索引助手`);
}

const picker = require(path.join(desk, 'picker.wxs'));
assert(!read('miniprogram/pages/admin/finance-desk/picker.wxs').includes('String('), 'WXS 不使用仓库未验证的全局 String 构造');
assert.strictEqual(picker.index([{ id: '7' }, { id: '8' }], 8, 'id'), 1, '数字和字符串 ID 应匹配同一项');
assert.strictEqual(picker.index([{ scope: 'book:1' }, { scope: 'project:2' }], 'project:2', 'scope'), 1);
assert.strictEqual(picker.index(['公司银行账户', '现金'], '现金'), 1);
assert.strictEqual(picker.index([{ id: '7' }], 'missing', 'id'), 0, '失效值回落首项但不得伪造业务 ID');
assert.strictEqual(picker.label([{id:'7',label:'工程款 · 原单 7'},{id:'8',label:'工程款 · 原单 8'}], 8),'工程款 · 原单 8');
assert.strictEqual(picker.label([{id:'7',label:'工程款 · 原单 7'}], 'missing'),'');

const platform = read('miniprogram/pages/admin/finance-desk/platform-actions.js');
const indexJs = read('miniprogram/pages/admin/finance-desk/index.js');
assert(platform.includes('bankReceiptIds'), '到账匹配须保存待登记收款 ID，而不是易漂移的数组下标');
assert(indexJs.includes('bankReceiptIds'), 'finance-desk 须以收款 ID 保存到账匹配选择');
assert(platform.includes("find(r => String(r.id) === String(receiptId))"), '到账确认须按当前选中 ID 反查原单');

console.log(`picker-content-finance: ok (${pickers.length} pickers)`);
