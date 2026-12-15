const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../miniprogram');
const read = name => fs.readFileSync(path.join(root, name), 'utf8').replace(/\s/g, '');

test('全局输入文字靠左，单行原生输入框用控件自身高度居中，多行保留上下留白', () => {
  assert.ok(read('app.wxss').includes('@import"./styles/unified.wxss"'));
  const css = read('styles/unified.wxss');
  assert.ok(css.includes('input,textarea{text-align:left!important}'));
  const input = css.split('input{').find(part => part.startsWith('padding-top:0!important'));
  assert.ok(input?.split('}')[0].includes('padding-bottom:0!important'));
});

test('独立样式的登记地址、弹出表单和搜索框保持左对齐，单行不被内边距挤偏', () => {
  for (const [name,selector] of [['customer-address','address-manual'],['action-panel','input'],['search-box','search-input']]) {
    const css = read('components/' + name + '/index.wxss');
    const rule = css.split('.'+selector+'{').slice(1).map(part=>part.split('}')[0]).join(';');
    assert.ok(rule.includes('text-align:left'),name);
    assert.match(rule,/padding:0(?:\d+rpx)?(?:;|$)/,name);
  }
});
