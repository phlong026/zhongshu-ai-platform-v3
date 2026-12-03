const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const flowDir = path.join(root, 'miniprogram/pages/customer-flow');
const template = fs.readFileSync(path.join(flowDir, 'visit-fields.wxml'), 'utf8');
const styles = fs.readFileSync(path.join(flowDir, 'visit-fields.wxss'), 'utf8');

test('04 历史地点命令与当前工地输入分行展示', () => {
  assert.match(template, /class="visit-site-history"[\s\S]*?<picker\b[^>]*class="visit-site-picker zs-select-control"[\s\S]*?<view class="zs-select-trigger">选择已办带看地点<\/view>/);
  assert.doesNotMatch(template, /visit-site-label|item\.value\|\|'请选择'/);
  assert.match(styles, /\.visit-site-history\s*\{[^}]*flex:\s*0 0 100%[^}]*width:\s*100%/);
  assert.match(styles, /\.visit-site-picker\s*\{[^}]*width:\s*100%/);
  assert.match(styles, /\.visit-site-picker \.zs-select-trigger\s*\{[^}]*text-align:\s*right/);
  assert.doesNotMatch(template, /class="flow-link[^\"]*zs-select-trigger|class="zs-select-trigger[^\"]*flow-link/);
});

test('04 更早记录入口不与历史地点 picker 抢占同一行', () => {
  assert.match(template, /<\/picker>\s*<text wx:if="\{\{visitSiteError\}\}"[\s\S]*?<button wx:if="\{\{visitSiteMore\}\}"[^>]*class="flow-link visit-site-more"/);
  assert.match(styles, /\.visit-site-more\s*\{[^}]*box-sizing:\s*border-box[^}]*width:\s*100%[^}]*white-space:\s*normal/);
});
