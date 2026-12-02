const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('数字人口播人物选择器在加载、空列表和错误后不可打开', () => {
  const wxml = read('miniprogram/pages/studio/index.wxml');

  assert.match(wxml, /range="{{digitalPersonas}}"[^>]*disabled="{{digitalLoading\|\|digitalSubmitting\|\|digitalRetry\|\|!digitalPersonas\.length}}"/);
  assert.match(wxml, /digital-select zs-select-trigger {{digitalLoading\|\|digitalSubmitting\|\|digitalRetry\|\|!digitalPersonas\.length\?'zs-select-disabled':''}}/);
  assert.match(wxml, /{{digitalLoading\?'正在加载人物…':!digitalPersonas\.length\?\(digitalResourceError\?'人物列表不可用':'暂无可选人物'\):digitalPersonas\[digitalPersonaIndex\]\.name\|\|'请选择人物'}}/);
  assert.match(wxml, /{{digitalResourceError \|\| \(digitalLoading \? '正在更新人物资源…' : ''\)}}/);
  assert.match(wxml, /bindtap="refreshDigitalResources"/);
});

test('人物库的动态人物选择器在列表加载或不可用时禁用并保留错误反馈', () => {
  const wxml = read('miniprogram/pages/studio/characters/index.wxml');
  const disabled = wxml.match(/range="{{digitalPeople}}"[^>]*disabled="{{loading\|\|cloneBusy\|\|cloneRetry\|\|!digitalPeople\.length}}"/g) || [];
  const arrows = wxml.match(/zs-select-trigger[^"\n]*{{loading\|\|cloneBusy\|\|cloneRetry\|\|!digitalPeople\.length\?'zs-select-disabled':''}}/g) || [];

  assert.equal(disabled.length, 2);
  assert.equal(arrows.length, 2);
  assert.equal((wxml.match(/{{loading\?'正在加载人物…':!digitalPeople\.length\?\(error\?'人物列表不可用':'暂无可选人物'\):digitalPersona\.name}}/g) || []).length, 2);
  assert.match(wxml, /wx:if="{{error}}" class="error-card"/);
  assert.match(wxml, /bindtap="load">重试<\/button>/);
});
