const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '../miniprogram/pages/customer-flow/supplements');
const read = name => fs.readFileSync(path.join(dir, name), 'utf8');

test('附加资料保持自定义组件，WXSS 无整表导入且选择器仅使用 WXML 中的类', () => {
  assert.equal(JSON.parse(read('index.json')).component, true);
  const wxml = read('index.wxml');
  const classes = new Set([...wxml.matchAll(/class="([^"]*)"/g)]
    .flatMap(match => match[1].match(/[\w-]+/g) || []));
  const css = read('index.wxss').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /@import\b/i);
  // Remove media wrappers, then inspect each actual selector (not property values).
  const rules = css.replace(/@media[^{]+\{/g, '');
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let count = 0;
  for (const [, selectors] of rules.matchAll(pattern)) {
    for (const raw of selectors.split(',')) {
      const selector = raw.trim();
      assert.match(selector, /^(?:\.[\w-]+)+(?:[:]{1,2}(?:after|last-child))?(?:(?:\s*>\s*|\s+)(?:\.[\w-]+)+(?:[:]{1,2}(?:after|last-child))?)*$/, selector);
      for (const [, name] of selector.matchAll(/\.([\w-]+)/g)) assert.ok(classes.has(name), selector + ': ' + name);
      count++;
    }
  }
  assert.ok(count > 0);
  assert.equal(rules.replace(pattern, '').replace(/[}\s]/g, ''), '', 'unparsed WXSS');
});

test('附加资料保留小屏及高屏布局、禁用样式和同排操作', () => {
  const css = read('index.wxss');
  assert.match(css, /\.flow-primary\.is-disabled,\s*\.flow-secondary\.is-disabled\s*\{[^}]*opacity:\s*\.55/);
  assert.match(css, /@media\s*\(max-height:\s*680px\)\s*\{[\s\S]*?\.flow-card\s+\.flow-file\s*\{[^}]*min-height:\s*55rpx/);
  assert.match(css, /@media\s*\(min-height:\s*700px\)\s*\{[\s\S]*?\.flow-card\s+\.flow-file\s*\{[^}]*min-height:\s*78rpx/);
  assert.match(css, /\.attachment-actions\s*\{[^}]*grid-template-columns:\s*repeat\(2,minmax\(0,1fr\)\)/);
});
