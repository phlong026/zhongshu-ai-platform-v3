'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { render } = require('./role-page-runtime.cjs');
const Accounts = require('../miniprogram/pages/admin/finance-desk/contract-receivable-view');
const Allocation = require('../miniprogram/pages/admin/finance-desk/allocation-candidates');
const PaymentPlan = require('../miniprogram/pages/workflow/payment-plan/model');
const CRM = require('../miniprogram/utils/platform-crm');
const Brief = require('../miniprogram/pages/admin/brief/model');

const fixture = process.env.A03_STAGE_JSON && JSON.parse(fs.readFileSync(process.env.A03_STAGE_JSON, 'utf8'));
const synthetic = {
  id: '6001', contract_id: '8001', customer_id: '5001', customer_name: '原单客户', amount_cents: 100000,
  collected_cents: 81000, registration_collected_cents: 61000, verified_collected_cents: 40000,
  verified_balance_cents: 60000, verified_as_of: '2026-12-17', can_collect: true, label: '签约款'
};
const normalized = { ...synthetic, ...fixture?.financial, hasRemaining: true, remainingText: '190.00', stageName: '签约款' };
const compId = fixture?.companyId || '10';
const tpl = (rel, data) => {
  const nodes = render(path.join(__dirname, '..', 'miniprogram', 'pages', rel), data);
  const flat = rows => rows.flatMap(row => [row.text || '', ...flat(row.children || [])]).join('');
  return flat(nodes).replace(/\s+/g, ' ');
};

test('同一正式分期只读待收 ¥600，办理条件不使用这笔展示金额', () => {
  const source = { ...normalized, can_collect: true };
  const cards = Accounts.cards([source], [{ scope: 'company' }], { orgId: compId }, true, new Set());
  const stage = cards[0].stages[0];
  assert.equal(stage.remainingText, '600.00');
  assert.equal(stage.registrationText, '390.00');
  assert.equal(stage.canCollect, true);
  assert.equal(stage.canAllocate, true);
  const text = tpl('admin/finance-desk/journey.wxml', { view:'flows', flowTab:'receivables', receivableCards: cards });
  assert.match(text, /待收 ¥600\.00/);
  assert.match(text, /可登记 ¥390\.00/);
  assert.doesNotMatch(text, /待收 ¥190/);
  const blocked = Accounts.cards([{ ...source, registration_collected_cents: 100000 }], [], { orgId: compId }, true, new Set())[0].stages[0];
  assert.equal(blocked.remainingText, '600.00');
  assert.equal(blocked.canCollect, false);
  assert.equal(blocked.canAllocate, false);
  const missing = Accounts.cards([{ ...source, verified_balance_cents: null }], [], { orgId: compId }, true, new Set())[0].stages[0];
  assert.equal(missing.balanceKnown, false);
  const noPermission = Accounts.cards([{ ...source, can_collect: false }],[], { orgId: compId }, false, new Set())[0].stages[0];
  assert.equal(noPermission.canCollect, false);
  assert.equal(noPermission.canAllocate, false);
  const result = Allocation.candidates({ stageId: source.id, stages: [source] });
  assert.equal(result.remainingCents, 39000);
});

test('合同原单和登记页显示截止日应收，业务申报仍用锁内可办理金额', () => {
  const c = { id: normalized.contract_id, companyId: compId, customerId: normalized.customer_id, status: 'SIGNED',
    totalCents: 100000, revision: 1, paymentPlanVersion: 1 };
  const summary = {
    stageId: normalized.id, label: '签约款', amountCents: 100000, collectedCents: 61000, balanceCents: 39000,
    grossCents: 80000, refundedCents: 19000, verifiedCollectedCents: 40000, verifiedBalanceCents: 60000,
    verifiedRefundedCents: 10000, verifiedAsOf: '2026-12-17', ...fixture?.summary[0]
  };
  summary.stageId = normalized.id;
  const detail = { contract: c, stages: [summary] };
  const crm = CRM.contractRow(detail).stages[0];
  assert.equal(crm.balanceText, '390.00');
  assert.equal(crm.owing, true);
  assert.equal(crm.verifiedBalanceText, '600.00');
  const rows = PaymentPlan.preview(PaymentPlan.detail(detail, c.id, c.companyId).form).rows;
  assert.equal(rows[0].collectedCents, 61000);
  assert.equal(rows[0].verifiedCollectedText, '400.00');
  assert.match(tpl('workflow/payment-plan/read.wxml', { record: { rows, total: '1,000.00' } }), /待收 ¥600\.00/);
  if (fixture) {
    const brief = Brief.briefView({ period: '2026-12', currentPeriod: '2026-12', operating: fixture.analytics });
    assert.equal(brief.metrics.find(row=>row.key==='receivable').value, '¥600.00');
    assert.match(brief.metrics.find(row=>row.key==='receivable').sub, /待核 2 期/);
    assert.equal(fixture.projectLedger.accounting.receivableCents, '60000');
    assert.equal(fixture.snapshot.totals.verifiedReceivableCents, 60000);
  }
});
