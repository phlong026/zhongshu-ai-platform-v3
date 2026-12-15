'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validate, template } = require('./verify.cjs');

const front = 'a'.repeat(40), back = 'b'.repeat(40);
const project = 'P-9007199254740999';
function example() {
  const data = template();
  Object.assign(data, { source: 'synthetic', frontend: front, backend: back, build: 'TEST-01',
    os: 'test-os', wechat: 'test-client', month: '2026-12', nextMonth: '2027-01' });
  const scope = { store: 'A', customer: 'C1', contract: 'CT1', project };
  Object.assign(data.order, scope, { openingStage: 'S1', tailStage: 'S2' });
  Object.assign(data.sales, scope, { contractCents: 68000000, atHandover: 7, afterStart: 8 });
  Object.assign(data.engineering, scope, { pendingCents: 27200000, openingConfirmedBeforeReviewCents: 0,
    openingConfirmedCents: 27200000, tailAtArchiveCents: 40800000, archived: true, tailAtFinishCents: 0 });
  const settlement = { ...scope, receivedCents: 68000000, receivableCents: 0, payableCents: 0,
    confirmedCostCents: 48000000, paidCents: 48000000, grossProfitCents: 20000000,
    commissionCents: 1360000, contributionProfitCents: 18640000, version: 'V2' };
  Object.assign(data.finance, settlement, { receiptCount: 3, paymentCount: 2, tailAtArchiveCents: 40800000 });
  Object.assign(data.boss, settlement, { readOnly: true });
  const receipts = [['R1', 'S1', 'bank', 27200000], ['R2', 'S2', 'cash', 800000], ['R3', 'S2', 'bank', 40000000]];
  data.receipts = receipts.map(([id, stage, method, cents]) => ({ project, id, stage, method, cents }));
  data.payments = [
    { project, id: 'P1', payable: 'AP1', kind: 'material', cents: 3000000 },
    { project, id: 'P2', payable: 'AP2', kind: 'other', cents: 45000000 },
  ];
  Object.assign(data.weakNetwork, { project, responseLost: true, recoveredReceipt: 'R1',
    originalCount: 1, retryReceipt: 'R1', afterRetryCount: 1 });
  Object.assign(data.isolation, { sameStoreCustomer: 'C3', sameStoreProject: 'P3', selectedProject: project,
    secondStore: 'B', secondCustomer: 'C2', secondProject: 'P2',
    sameName: true, firstStoreRecordsInSecond: 0, lateResponseProject: 'P2', staleRows: 0 });
  Object.assign(data.refund, { project, id: 'RF1', originalReceipt: 'R3', stage: 'S2', cents: 20001,
    effectiveRefundCount: 1, priorMonthReceiptsCents: 68000000, refundMonthReceiptsCents: -20001,
    contractNetCents: 67979999, openingRemainingCents: 0, tailRemainingCents: 20001,
    financeReceivableCents: 20001, bossReceivableCents: 20001 });
  for (const section of ['sales', 'engineering', 'finance', 'boss', 'weakNetwork', 'isolation', 'refund'])
    data[section].evidence = 'EV-' + section;
  return data;
}

const check = row => validate(row, front, back, { allowSynthetic: true });
test('合成样本核对到分且不等于真机验收，空模板不能通过', () => {
  assert.doesNotThrow(() => check(example()));
  assert.throws(() => validate(example(), front, back), /source/);
  assert.throws(() => check(template()));
});
for (const [description, mutate, path] of [
  ['现金差一分', r => r.receipts[1].cents++, /receipts/],
  ['总额不变但两笔互相抵销', r => { r.receipts[0].cents--; r.receipts[1].cents++; }, /receipts/],
  ['金额传浮点元', r => {r.refund.cents = 200.01;}, /refund/],
  ['尾款串期', r => {r.receipts[2].stage = 'S1';}, /receipts/],
  ['同一原单被重复登记', r => {r.receipts[2].id = 'R1';}, /receipts/],
  ['付款相互抵销', r => {r.payments[0].cents++; r.payments[1].cents--;}, /payments/],
  ['成本串应付', r => {r.payments[0].payable = 'AP2';}, /payments/],
  ['归档误报结清', r => {r.finance.tailAtArchiveCents = 0;}, /finance/],
  ['未核先算', r => {r.engineering.openingConfirmedBeforeReviewCents = 27200000;}, /engineering/],
  ['老板核算版本滞后', r => {r.boss.version = 'V1';}, /boss/],
  ['委托项目混入', r => {r.boss.project = 'P2';}, /boss/],
  ['假定 0 而缺少结果', r => {delete r.isolation.staleRows;}, /isolation/],
  ['同名误选项目', r => {r.isolation.selectedProject = 'P3';}, /isolation/],
  ['跨店迟到结果', r => {r.isolation.lateResponseProject = project;}, /isolation/],
  ['丢回执后又登记', r => {r.weakNetwork.afterRetryCount = 2;}, /weakNetwork/],
  ['跨月改写原月', r => {r.refund.priorMonthReceiptsCents = 67979999;}, /refund/],
  ['跨月把净额当退款', r => {r.refund.refundMonthReceiptsCents = 67979999;}, /refund/],
  ['退款串原单', r => {r.refund.originalReceipt = 'R2';}, /refund/],
  ['无真机记录编号', r => {r.sales.evidence = '';}, /sales/],
  ['省略精确提交', r => {r.frontend = 'a'.repeat(8);}, /frontend/],
  ['同店代替另店', r => {r.isolation.secondStore = 'A';}, /isolation/],
  ['证据混用', r => {r.refund.evidence = r.sales.evidence;}, /refund/],
  ['提交不符', r => {r.backend = 'c'.repeat(40);}, /backend/],
  ['数字 ID 丢精度', r => {r.order.project = 9007199254740992;}, /order/],
  ['回滚月份', r => {r.nextMonth = '2026-11';}, /nextMonth/],
]) test(description, () => { const data = example(); mutate(data); assert.throws(() => check(data), path); });
