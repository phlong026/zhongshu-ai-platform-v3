'use strict';
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const wire = require('./benchmark-http.cjs');
const [view, id, count] = process.argv[2].split(':');
const auth = require.resolve('../miniprogram/api/auth');
require.cache[auth] = { id: auth, loaded: true, exports: { currentApiPost: () => ({ roleCode: 'finance' }) } };
const http = require.resolve('../miniprogram/api/http');
require.cache[http] = { id: http, loaded: true, exports: { get: wire.get, sessionGuard: () => () => true } };

function stageSummary() {
  const { contractRow } = require('../miniprogram/utils/platform-crm');
  return async () => {
    const stages = await wire.get('/franchise/sales/contracts/' + id + '/stage-summary');
    const card = contractRow({ contract: { id }, stages });
    assert.equal(card.stages.length, +count);
    assert.equal(card.stages[0].verifiedStageStatus, '退款待补收');
    assert.equal(card.stages[0].balanceText, '30.00');
    assert.equal(card.stages[Math.floor(+count / 2)].owing, false);
    assert.equal(card.stages.at(-1).verifiedBalanceText, '60.00');
    return card.stages.map(item => item.id);
  };
}

async function allocation() {
  const attach = require('../miniprogram/pages/admin/finance-desk/workbench');
  const financialStages = await wire.get('/franchise/sales/financial-stages');
  const page = { data: { financialStages, workbenchBooks: [], wbForm: { type: 'allocation', stageId: id } },
    setData(patch) { Object.assign(this.data, patch); } };
  attach(page, {
    receipts: () => wire.get('/franchise/finance/receipts'),
    refunds: () => wire.get('/franchise/finance/refunds')
  });
  return async () => {
    await page.loadAllocationCandidates(id);
    assert.equal(page.data.allocationReceiptsError, '');
    assert.equal(page.data.allocationReceipts.length, +count);
    return page.data.allocationReceipts.map(row => [row.id, row.label]);
  };
}

wire.run(async () => {
  const load = view === 'stage' ? stageSummary() : await allocation();
  const expected = await load();
  const samples = [];
  for (let i = -5; i < 31; i++) {
    wire.reset();
    const start = performance.now();
    const rows = await load();
    if (i >= 0) samples.push(performance.now() - start);
    assert.deepEqual(rows, expected);
  }
  samples.sort((a, b) => a - b);
  process.stdout.write('BENCH ' + JSON.stringify({ view, count: +count, n: samples.length, bytes: wire.bytes(),
    p50Ms: +samples[15].toFixed(3), p95Ms: +samples[29].toFixed(3) }) + '\n');
});
