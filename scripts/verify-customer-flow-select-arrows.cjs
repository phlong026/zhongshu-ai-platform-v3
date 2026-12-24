const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const flowDir = path.join(root, 'miniprogram/pages/customer-flow');
const flowStyles = fs.readFileSync(path.join(flowDir, 'index.wxss'), 'utf8');
const supplementStyles = fs.readFileSync(path.join(flowDir, 'supplements/index.wxss'), 'utf8');
const templates = [
  'index.wxml',
  'quote.wxml',
  'quote-dialog.wxml',
  'status-sheet.wxml',
  'visit-fields.wxml',
  'supplements/index.wxml',
].map(file => [file, fs.readFileSync(path.join(flowDir, file), 'utf8')]);

test('客户跟进页的选择控件统一使用行尾箭头', () => {
  for (const [file, source] of templates) {
    assert.doesNotMatch(source, /[⌄﹀▼]/u, `${file} 仍包含文本箭头`);
    const pickers = source.match(/<picker\b[\s\S]*?<\/picker>/g) || [];
    for (const picker of pickers) {
      assert.match(picker, /class="[^"]*zs-select-(?:trigger|compact)[^"]*"/, `${file} 的 picker 未使用统一选择箭头`);
    }
  }
});

test('下次跟进日期和清除按钮保持独立点击区域', () => {
  const index = templates.find(([file]) => file === 'index.wxml')[1];
  const quote = templates.find(([file]) => file === 'quote.wxml')[1];
  for (const [file, source] of [['index.wxml', index], ['quote.wxml', quote]]) {
    assert.match(source, /id="flow-field-nextFollowOn"[^>]*has-select-clear[^>]*step\.canWrite&&\(form\.nextFollowOn\|\|form\.overdueFollowOn\)\?'has-clear-value':''[\s\S]*?<picker\b[\s\S]*?<\/picker>\s*<button\b[^>]*catchtap="clearFollowUp"/, `${file} 的清除按钮应位于 picker 外部，且仅有值时为其预留空间`);
  }
  assert.match(flowStyles, /\.flow-field\.has-select-clear\.has-clear-value>picker \.zs-select-trigger[^}]*padding-right:/);
  assert.match(flowStyles, /\.flow-field\.has-select-clear\.has-clear-value>\.flow-link[^}]*right:/);
  assert.doesNotMatch(flowStyles, /\.flow-field\.has-select-clear>picker \.zs-select-trigger[^}]*padding-right:/);
});

test('报价沟通日期和下次跟进日期各占一行', () => {
  const quote = templates.find(([file]) => file === 'quote.wxml')[1];
  assert.match(quote, /class="q-pair q-date-pair"[\s\S]*?id="flow-field-occurredOn"[\s\S]*?id="flow-field-nextFollowOn"/);
  assert.match(flowStyles, /\.q-date-pair\s*\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
});

test('普通表单选择器覆盖整行并保持箭头固定在行尾', () => {
  const index = templates.find(([file]) => file === 'index.wxml')[1];
  const quote = templates.find(([file]) => file === 'quote.wxml')[1];
  assert.match(index, /id="flow-field-occurredOn" class="flow-field has-select[^"]*"/);
  assert.match(index, /item\.key!=='siteName'&&[\s\S]*item\.type==='pick'\|\|item\.type==='date'[\s\S]*\?'has-select':''/);
  assert.match(quote, /id="flow-field-occurredOn" class="q-row has-select[^"]*"/);
  assert.match(flowStyles, /\.flow-field\.has-select[^}]*display:grid[^}]*grid-template-columns:/);
  assert.match(flowStyles, /\.flow-field\.has-select>picker\.zs-select-control[^}]*grid-column:1 \/ -1[^}]*width:100%/);
  assert.match(flowStyles, /\.flow-field\.has-select>picker \.zs-select-trigger[^}]*position:relative[^}]*white-space:normal/);
  assert.match(flowStyles, /\.flow-field\.has-select>picker \.zs-select-trigger::after[^}]*right:0/);
});

test('自定义选择器保持行尾箭头且输入框独占下一行', () => {
  const index = templates.find(([file]) => file === 'index.wxml')[1];
  const quote = templates.find(([file]) => file === 'quote.wxml')[1];
  assert.match(index, /class="flow-field \{\{step\.canWrite&&expanded\[item\.key\]\?'custom-field':''\}\}/);
  assert.match(index, /flow-field flow-field-long \{\{step\.canWrite\?\(expanded\.note\?'custom-field':'has-select'\):''\}\}/);
  assert.match(quote, /class="q-row \{\{step\.canWrite\?\(expanded\.note\?'custom-field':'has-select'\):''\}\}/);
  assert.match(flowStyles, /\.flow-body \.custom-field,.q-board \.q-row\.custom-field[^}]*display:grid[^}]*grid-template-columns:/);
  assert.match(flowStyles, /\.flow-body \.custom-field>picker\.zs-select-control,.q-board \.q-row\.custom-field>picker\.zs-select-control[^}]*grid-column:1 \/ -1[^}]*width:100%/);
  assert.match(flowStyles, /\.flow-body \.custom-field>picker \.zs-select-trigger,.q-board \.q-row\.custom-field>picker \.zs-select-trigger[^}]*justify-content:flex-end[^}]*padding-left:calc\(48% \+ 16rpx\)[^}]*padding-right:30rpx/);
  assert.match(flowStyles, /\.flow-body \.custom-field>picker \.zs-select-trigger::after,.q-board \.q-row\.custom-field>picker \.zs-select-trigger::after[^}]*right:0/);
  assert.match(flowStyles, /\.flow-body \.custom-field>\.custom-input,.q-board \.custom-field>\.custom-input[^}]*grid-column:1 \/ -1[^}]*grid-row:2/);
});

test('全部步骤和附加资料使用可表达展开状态的统一箭头', () => {
  const index = templates.find(([file]) => file === 'index.wxml')[1];
  const supplements = templates.find(([file]) => file === 'supplements/index.wxml')[1];
  assert.match(index, /class="zs-disclosure-arrow \{\{journeyOpen\?'is-open':''\}\}"/);
  assert.match(supplements, /class="zs-disclosure-arrow \{\{expanded\?'is-open':''\}\}"/);
  // The component must not import the whole selection sheet (it contains tag/attribute selectors).
  const shared = fs.readFileSync(path.join(root, 'miniprogram/styles/selection.wxss'), 'utf8');
  const ruleBody = (css, selector) => {
    const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = [...uncommented.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .find(match => match[1].split(',').some(part => part.trim() === selector));
    assert.ok(rule, selector);
    return rule[2].replace(/\s/g, '');
  };
  for (const selector of ['.zs-disclosure-arrow', '.zs-disclosure-arrow.is-open']) {
    assert.equal(ruleBody(supplementStyles, selector), ruleBody(shared, selector), selector);
  }
  assert.doesNotMatch(supplementStyles, /@import\b/);
  assert.doesNotMatch(supplements, /supplement-arrow/);
});

test('办理类选择器复用行尾对齐并保留分期切换箭头', () => {
  const styles = [
    [path.join(flowDir, 'status-sheet.wxss'), '.css-input'],
    [path.join(root, 'miniprogram/pages/workflow/payment-plan/index.wxss'), '.plan-picker'],
    [path.join(root, 'miniprogram/pages/contract-documents/index.wxss'), '.evidence-picker'],
  ];
  for (const [file, selector] of styles) {
    const css = fs.readFileSync(file, 'utf8');
    const rule = css.split(selector + '{')[1].split('}')[0];
    assert.doesNotMatch(rule, /justify-content:\s*(?:space-between|flex-start)/, selector);
  }
  const payment = fs.readFileSync(styles[1][0], 'utf8');
  assert.doesNotMatch(payment, /(?:^|[},])\.plan-link::after[^{}]*\{border:0\}/m);
});

test('约定到店的日期和时间在窄屏仍可与标签同排', () => {
  assert.doesNotMatch(flowStyles, /\.flow-field\.has-choices\s*>\s*\.flow-datetime\s*\{[^}]*flex:\s*1 0 100%/);
});
