'use strict';

// R03: offline audit of manually captured, de-identified facts only. No API calls.
const fs = require('node:fs');
const fields = names => Object.fromEntries(names.split(' ').map(name => [name, null]));
const scope = 'store customer contract project';
const settlement = scope + ' receivedCents receivableCents payableCents confirmedCostCents paidCents grossProfitCents commissionCents contributionProfitCents version';
function template() {
  return {
    ...fields('source frontend backend build os wechat month nextMonth'),
    order: fields(scope + ' openingStage tailStage'),
    sales: fields(scope + ' contractCents atHandover afterStart evidence'),
    engineering: fields(scope + ' pendingCents openingConfirmedBeforeReviewCents openingConfirmedCents tailAtArchiveCents archived tailAtFinishCents evidence'),
    receipts: Array.from({ length: 3 }, () => fields('project id stage method cents')),
    payments: Array.from({ length: 2 }, () => fields('project id payable kind cents')),
    finance: fields(settlement + ' receiptCount paymentCount tailAtArchiveCents evidence'),
    boss: fields(settlement + ' readOnly evidence'),
    weakNetwork: fields('project responseLost recoveredReceipt originalCount retryReceipt afterRetryCount evidence'),
    isolation: fields('sameStoreCustomer sameStoreProject selectedProject secondStore secondCustomer secondProject sameName firstStoreRecordsInSecond lateResponseProject staleRows evidence'),
    refund: fields('project id originalReceipt stage cents effectiveRefundCount priorMonthReceiptsCents refundMonthReceiptsCents contractNetCents openingRemainingCents tailRemainingCents financeReceivableCents bossReceivableCents evidence'),
  };
}

function requireFact(value, field) {
  if (!value) throw new Error('请核对记录：' + field);
}


// Only a filled-in copy of the blank form is accepted. Never echo input values.
function shape(row, blank, path = '') {
  if (blank === null) return;
  if (Array.isArray(blank)) {
    requireFact(Array.isArray(row) && row.length === blank.length, path);
  } else {
    requireFact(row && typeof row === 'object' && !Array.isArray(row), path || '表单');
  }
  for (const key of Object.keys(blank)) {
    const name = path ? path + '.' + key : key;
    requireFact(Object.hasOwn(row, key), name);
    shape(row[key], blank[key], name);
  }
  requireFact(Object.keys(row).length === Object.keys(blank).length, path || '表单含额外字段');
}

function expect(row, path, expected) {
  for (const [key, value] of Object.entries(expected)) {
    requireFact(row[key] === value, path + '.' + key);
  }
}

function alias(id, path) {
  requireFact(typeof id === 'string' && /^[a-zA-Z][a-zA-Z0-9._-]{0,79}$/.test(id), path);
}

function period(value, path) {
  requireFact(typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value), path);
  const [year, month] = value.split('-').map(Number);
  return year * 12 + month;
}

function validate(data, front, back, { allowSynthetic = false } = {}) {
  shape(data, template());
  requireFact(data.source === (allowSynthetic ? 'synthetic' : 'wechat-device'), 'source');
  for (const [name, sha] of Object.entries({ frontend: front, backend: back })) {
    requireFact(typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha) && data[name] === sha, name);
  }
  for (const key of ['build', 'os', 'wechat']) {
    requireFact(typeof data[key] === 'string' && data[key].trim().length > 0, key);
  }
  requireFact(period(data.nextMonth, 'nextMonth') === period(data.month, 'month') + 1, 'nextMonth');
  const evidence = new Set();
  for (const name of ['sales', 'engineering', 'finance', 'boss', 'weakNetwork', 'isolation', 'refund']) {
    const ref = data[name].evidence;
    alias(ref, name + '.evidence');
    requireFact(!evidence.has(ref), name + '.evidence');
    evidence.add(ref);
  }

  for (const [key, value] of Object.entries(data.order)) alias(value, 'order.' + key);
  const { openingStage, tailStage, ...order } = data.order;
  requireFact(openingStage !== tailStage, 'order.tailStage');
  const { project } = order;
  const contract = 68_000_000, opening = 27_200_000, tail = contract - opening;
  const cash = 800_000, material = 3_000_000, other = 45_000_000, commission = 1_360_000;
  const cost = material + other;
  expect(data.sales, 'sales', { ...order, atHandover: 7, afterStart: 8, contractCents: contract });
  expect(data.engineering, 'engineering', { ...order, pendingCents: opening,
    openingConfirmedBeforeReviewCents: 0, openingConfirmedCents: opening,
    archived: true, tailAtArchiveCents: tail, tailAtFinishCents: 0 });

  const { receipts, payments } = data;
  for (const [path, rows, key] of [['receipts', receipts, 'id'], ['payments', payments, 'id'],
    ['payments', payments, 'payable']]) {
    rows.forEach((row, i) => alias(row[key], path + '.' + i + '.' + key));
    requireFact(new Set(rows.map(row => row[key])).size === rows.length, path + '.' + key);
  }
  expect(receipts[0], 'receipts.0', { project, stage: openingStage, method: 'bank', cents: opening });
  expect(receipts[1], 'receipts.1', { project, stage: tailStage, method: 'cash', cents: cash });
  expect(receipts[2], 'receipts.2', { project, stage: tailStage, method: 'bank', cents: tail - cash });
  expect(payments[0], 'payments.0', { project, kind: 'material', cents: material });
  expect(payments[1], 'payments.1', { project, kind: 'other', cents: other });

  alias(data.finance.version, 'finance.version');
  const settled = { ...order, receivedCents: contract, receivableCents: 0,
    payableCents: 0, confirmedCostCents: cost, paidCents: cost, grossProfitCents: contract - cost,
    commissionCents: commission, contributionProfitCents: contract - cost - commission,
    version: data.finance.version };
  expect(data.finance, 'finance', { ...settled, receiptCount: receipts.length,
    paymentCount: payments.length, tailAtArchiveCents: tail });
  expect(data.boss, 'boss', { ...settled, readOnly: true });
  expect(data.weakNetwork, 'weakNetwork', { project, responseLost: true,
    recoveredReceipt: receipts[0].id, originalCount: 1, retryReceipt: receipts[0].id, afterRetryCount: 1 });
  const second = data.isolation;
  for (const [name, original] of Object.entries({ secondStore: order.store,
    secondCustomer: order.customer, secondProject: order.project })) {
    alias(second[name], 'isolation.' + name);
    requireFact(original !== second[name], 'isolation.' + name);
  }
  alias(second.sameStoreCustomer, 'isolation.sameStoreCustomer');
  alias(second.sameStoreProject, 'isolation.sameStoreProject');
  requireFact(new Set([order.customer, second.sameStoreCustomer, second.secondCustomer]).size === 3,
    'isolation.sameStoreCustomer');
  requireFact(new Set([project, second.sameStoreProject, second.secondProject]).size === 3,
    'isolation.sameStoreProject');
  expect(second, 'isolation', { sameName: true, selectedProject: project, firstStoreRecordsInSecond: 0,
    lateResponseProject: second.secondProject, staleRows: 0 });

  const refund = 20_001;
  alias(data.refund.id, 'refund.id');
  expect(data.refund, 'refund', { project, originalReceipt: receipts[2].id,
    stage: tailStage, cents: refund, effectiveRefundCount: 1, priorMonthReceiptsCents: contract,
    refundMonthReceiptsCents: -refund, contractNetCents: contract - refund, openingRemainingCents: 0,
    tailRemainingCents: refund, financeReceivableCents: refund, bossReceivableCents: refund });
}

if (require.main === module) {
  const [input, front, back] = process.argv.slice(2);
  if (input === '--template' && process.argv.length === 3) {
    console.log(JSON.stringify(template(), null, 2));
  } else {
    try {
      requireFact(process.argv.length === 5, '文件及前后端提交');
      let data;
      try { data = JSON.parse(fs.readFileSync(input, 'utf8')); }
      catch { throw new Error('请提供脱敏 JSON、前端 SHA 和后端 SHA。'); }
      validate(data, front, back);
      console.log('R03 登记金额一致，差额 0 分。仅核登记值，真机截图、版本与回执仍须人工核验。');
    } catch (error) {
      console.error('R03 未通过：' + error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { validate, template };
