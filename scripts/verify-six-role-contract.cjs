const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const P = require('../miniprogram/pages/workflow/commission/presentation');
const detail = { commissionId: '2121799549299286999', commission: { id: '2121799549299286999', customerId: '2121799549299286017', customerName: 'TEST ONLY', submissionVersion: 1 }, submissions: [{ version: 1, text: '需求', scope: '施工图', mode: 'AREA_FULL', budgetVersion: 3, width: 12, depth: 15, floors: 2, area: 360, totalCents: 360000, firstCents: 0, rateCents: 1000, pricingVersion: 2 }], progress: [], handovers: [], dispatches: [], allowedActions: [] };
const c = P.normalize(detail);
assert.equal(c.id, detail.commission.customerId);
assert.equal(c.commissionId, detail.commissionId);
assert.equal(c.request.basis.version, 3);
assert.equal(c.fee.mode, 'AREA_FULL');
assert.equal(P.canDo(c, 'complete', { role: 'hq-design-admin' }), false, 'empty server actions must fail closed');
assert.equal(P.canDo({...c,allowedActions:['commission-submit']}, 'submit'), false, 'an old backend cannot re-enable the removed submit form');
assert.equal(P.fieldsFor(c, 'submit', true).length, 0);
assert.deepEqual(P.formInit(c, 'submit'), {});
assert.equal(c.fee.quote.pricingVersion, 2, 'historical fee version is still readable');
const summary = P.normalize({ commission: { id: 'commission-summary', customerId: 'customer-summary', status: 'DESIGNING', customerName: 'TEST ONLY' }, commissionId: 'commission-summary', displayStatus: '设计中', allowedActions: ['design-complete'] });
assert.equal(summary.commissionId, 'commission-summary');
assert.match(P.url(summary.commissionId), /commissionId=commission-summary/);
const frozen = P.normalize({ ...detail, commission: { ...detail.commission, dispatchSeq: 2 }, dispatches: [{ dispatchSeq: 1, resultAssetId: 'old', drawingAssetId: 'old', reviewAssetId: 'old' }, { dispatchSeq: 2, resultAssetId: 'new', drawingAssetId: 'new', reviewAssetId: 'new', drawingVersion: 'V2' }], handovers: [{ version: 1, dispatchSeq: 1, resultFile: 'old-string', confirmationFile: '{"assetId":"123","name":"确认"}', status: 'RETURNED' }] });
assert.equal(frozen.dispatch.resultFile.dispatchSeq, 2);
assert.equal(typeof frozen.packet.resultFile, 'object');
const historyFiles = P.rowsFor(frozen, P.stateOf(frozen)).filter(r => /^历史第 1 次/.test(r.label) && r.file);
assert.equal(historyFiles.length, 3, 'authorized participants need real historical result/drawing/review file entries');
assert.equal(historyFiles[1].file.dispatchSeq, 1);
assert.equal(P.formInit(frozen, 'handover').confirmationFile, null, 'new dispatch must not inherit old customer confirmation');
const workflow = fs.readFileSync(path.join(root, 'miniprogram/pages/workflow/index.wxml'), 'utf8');
assert.match(workflow, /data-tool="documents" bindtap="openDesignTool"/);
assert.doesNotMatch(workflow, /发起设计委托/);
const pagePath = path.join(root, 'miniprogram/pages/workflow/commission/index.js');
let page;
const actualRequire = createRequire(pagePath);
const http = { sessionGuard: () => () => true };
vm.runInNewContext(fs.readFileSync(pagePath, 'utf8'), {
  require: name => name.endsWith('/api/http') ? http : name.endsWith('/utils/view-container') ? { makeFormHandlers: () => ({}) } : actualRequire(name),
  Page: definition => { page = definition; }, console
});
page.data.form = { __mode: 'AREA_FULL', __budgetVersion: 3, __pricingVersion: 2, text: '需求', scope: '图纸', checked: true, attachment: { assetId: '9007199254740999', path: '/private/local.pdf' } };
assert.throws(() => page.commandPayload('commission-submit'), /旧委托新增已停用/);
let body;
for (const [view, action] of [['feedback', 'commission-feedback'], ['complete', 'design-complete'], ['dispatch', 'design-dispatch']]) {
  assert.equal(P.canDo({...c,allowedActions:[action]}, view), false, 'an old backend cannot re-enable retired design editing');
  assert.equal(P.fieldsFor(c, view, true).length, 0);
  assert.deepEqual(P.formInit(c, view), {});
  assert.throws(() => page.commandPayload(action), /旧设计办理已停用/);
}
page.data.form = { drawingVersion:'原施工图 V1', confirmationDate:'2020-01-01', received:true, confirmed:true, note:'原文件交底',
  confirmationFile:{assetId:'9007199254740998'}, managerUserId:'9007199254740997', dispatchVersion:2 };
body = page.commandPayload('packet-submit');
assert.equal(body.confirmationAssetId, '9007199254740998');
assert.equal(body.managerUserId, '9007199254740997');
assert.equal(body.dispatchSeq, 2);
assert.equal(body.confirmed, true);
const receiptBody = require('../miniprogram/pages/admin/finance-desk/design-finance').receiptBody;
const form = { amount: '1.23', receivedDate: '2020-01-01', transactionNo: 'TEST ONLY' };
body = receiptBody({ commissionId: '9007199254740997', stage: 'FULL' }, { paymentId: '9007199254740999', receivableCents: 200 }, form);
assert.equal(body.originPaymentId, '9007199254740999');
assert.equal(body.sourceType, 'design');
assert.equal(body.amountCents, 123);
assert.throws(() => receiptBody({ commissionId: '1', stage: 'FULL' }, { paymentId: '2', receivableCents: 100 }, form), /不超过/);
console.log('PASS six-role nested DTO, IDs, server actions, area-full, natural entry, formal assets and origin-payment partial receipts');
