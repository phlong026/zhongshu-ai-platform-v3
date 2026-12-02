const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = (name) => readFileSync(join(__dirname, '../miniprogram', name), 'utf8');

test('地址、月份和预算选择使用同一箭头，固定排序说明不出现选择提示', () => {
  for (const page of [
    'components/customer-address/index', 'components/home-overview/index',
    'design-migration/pages/budget/quick', 'design-migration/pages/budget/prices',
    'design-migration/pages/budget/parameters',
  ]) {
    const pickers = read(page + '.wxml').match(/<picker\b[\s\S]*?<\/picker>/g);
    assert.ok(pickers?.length, page);
    for (const picker of pickers) assert.match(picker, /zs-select-trigger/, page);
  }
  const sortRow = read('design-migration/pages/library/index.wxml').split('\n').find(row => row.includes('面积从小到大'));
  assert.ok(sortRow);
  assert.doesNotMatch(sortRow, /chevron|zs-select-trigger/);
});

test('组件样式隔离下仍加载共享箭头，展开状态与面板同步', () => {
  for (const component of ['customer-address', 'month-select', 'home-overview', 'todo-preview']) {
    assert.match(read('components/' + component + '/index.wxss'), /@import[^;]*selection\.wxss/);
  }
  for (const component of ['month-select', 'todo-preview']) {
    assert.match(read('components/' + component + '/index.wxml'), /zs-disclosure-arrow[^"]*is-open/);
  }
  assert.match(read('app.wxss'), /@import[^;]*selection\.wxss/);
});
