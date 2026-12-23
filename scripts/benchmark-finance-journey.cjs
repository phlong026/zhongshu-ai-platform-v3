'use strict';
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const auth = require.resolve('../miniprogram/api/auth');
require.cache[auth] = { id: auth, loaded: true, exports: { currentApiPost: () => ({ orgId: '1', roleCode: 'finance' }) } };
const http = require.resolve('../miniprogram/api/http');
require.cache[http] = { id: http, loaded: true, exports: { token: () => true, sessionGeneration: () => 1,
  currentUserId: () => '2', tenantId: () => '1', currentPostId: () => '3' } };
const attach = require('../miniprogram/pages/admin/finance-desk/journey');
const page = { data: { journeyEnabled: true, selectedMonth: '2026-12', view: 'desk' },
  setData(patch) { Object.assign(this.data, patch); } };
attach(page, {});
page.__financeIdentity = require('../miniprogram/utils/api-scope')();
page.openHomeStage = () => {};
page.data.workbenchBooks = [{ scope: 'company' }];
const stages = [];
for (let i = 1; i <= 1000; i++) {
  page.data.workbenchBooks.push({ scope: 'project:' + i, project_id: String(i), sale_contract_id: String(i), customer_id: String(i) });
  for (let j = 1; j <= 3; j++) stages.push({ id: String(stages.length + 1), contract_id: String(i), customer_id: String(i),
    stage: 'SIGN_AFTER', amount_cents: 10000, registration_collected_cents: 0, collected_cents: 0 });
}
page.__rawReceivableStages = stages;
const samples = [];
for (let n = -5; n < 31; n++) {
  page.data.financialStages = stages;
  const start = performance.now();
  page.refreshJourney();
  if (n >= 0) samples.push(performance.now() - start);
  assert.equal(page.data.receivableCards.length, 1000);
  assert.equal(page.data.financialStages.length, 3000);
  assert.ok(page.data.financialStages.every(row => row.project_id === row.contract_id));
}
samples.sort((a,b) => a-b);
process.stdout.write(JSON.stringify({ books: 1001, stages: 3000, n: 31,
  p50Ms: +samples[15].toFixed(3), p95Ms: +samples[29].toFixed(3) }) + '\n');
