'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const projectPage = fs.readFileSync(path.join(root, 'miniprogram/pages/build/projects/page.js'), 'utf8');
const budgetQuickPage = fs.readFileSync(path.join(root, 'miniprogram/design-migration/pages/budget/quick.js'), 'utf8');
const projectView = fs.readFileSync(path.join(root, 'miniprogram/pages/build/projects/view.wxml'), 'utf8');
const materialsPage = fs.readFileSync(path.join(root, 'miniprogram/pages/build/materials/page.js'), 'utf8');
const previewPage = fs.readFileSync(path.join(root, 'miniprogram/pages/build/record/reschedule-preview.js'), 'utf8');

assert.match(projectPage, /floors:''/);
assert.match(projectPage, /请选择建筑层数，不能用默认值代替/);
assert.match(projectPage, /floors:Number\(f\.floors\)/);
assert.doesNotMatch(projectPage, /Number\(f\.floors\)\|\|2/);
assert.match(projectPage, /form\.floors!==''/);
assert.doesNotMatch(projectPage, /form\.floors!=='2'/);
assert.match(budgetQuickPage, /else if \(this\._sourceCustomer && this\._openBlankDraft\) await this\.newDraft\(\);\s+else if \(rows\.length\) await this\.openDraft\(rows\[0\]\.draftId\);/);
assert.match(budgetQuickPage, /cacheKey\(d\.draftId \+ ':attempt'\)/);
assert.match(budgetQuickPage, /createIndependentBudget\(d\.draftId, attempt\.body, attempt\.key\)/);
assert.match(projectPage, /__filingCommand\?\.fingerprint!==fingerprint/);
assert.match(materialsPage, /this\.__materialRequest !== request/);
assert.match(previewPage, /page\.__rescheduleRead===request/);

assert.doesNotMatch(budgetQuickPage, /if \(rows\.length\) await this\.openDraft\(rows\[0\]\.draftId\);\s+\/\/ A customer-scoped/);
assert.match(projectView, /\['请选择','1','2','3','4','5'\]/);
assert.match(projectView, /createForm\.floors \? createForm\.floors \+ ' 层' : '待选择'/);

assert.match(materialsPage, /materialAllSupported/);
assert.match(materialsPage, /tabs = \(counts, allSupported = true\)/);
assert.match(materialsPage, /当前后端暂不支持「全部」，已为你隐藏该筛选项。/);
assert.match(materialsPage, /materialAllSupported:false/);
assert.match(materialsPage, /materialTabs:tabs\(undefined, this\.data\.materialAllSupported !== false\)/);
assert.doesNotMatch(materialsPage, /\\\\n/);

assert.match(previewPage, /previewOnly!==true/);
assert.match(previewPage, /originalPromiseDate/);
assert.match(previewPage, /没有修改原计划/);
console.log('PASS engineering business batch A static contract checks');
