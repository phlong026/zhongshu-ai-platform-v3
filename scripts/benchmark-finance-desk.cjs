'use strict';
// Invoked by FinanceDeskBenchmark. stdout is the request channel, stderr is reserved for failures.
const assert = require('node:assert/strict');
const wire = require('./benchmark-http.cjs');
const { performance } = require('node:perf_hooks');
let calls, setBytes, pageSpec;
const post = { userId: '1', orgId: '2', postId: '3', tenantId: '1', roleCode: 'finance', orgType: 'store',
  permissions: ['franchise:fin:query', 'franchise:fin:register'] };
const http = {
  token: () => true, currentPostId: () => post.postId, tenantId: () => post.tenantId,
  currentUserId: () => post.userId, sessionGeneration: () => 1, sessionGuard: () => () => true,
  requestGuard: () => () => true,
  async get(path, params) {
    if (path === '/platform/profile/mine') return { nickname: '财务' };
    if (path.startsWith('/franchise/sales/') || path === '/franchise/performance/commission/rows') return [];
    if (path === '/franchise/finance/design-fees') return { list: [], total: 0 };
    assert.match(path, /^\/franchise\/finance\//);
    calls.push(path.slice('/franchise/finance/'.length) + (params?.status || ''));
    return wire.get(path, params);
  }
};
for (const [name, api] of Object.entries({ http, auth: { currentApiPost: () => post } })) {
  const id = require.resolve('../miniprogram/api/' + name);
  require.cache[id] = { id, loaded: true, exports: api };
}
global.wx = { pageScrollTo() {}, getStorageSync: () => '', getWindowInfo: () => ({}) };
global.Page = page => { pageSpec = page; };
require('../miniprogram/pages/admin/finance-desk/index.js');

async function settle() {
  await new Promise(resolve => setImmediate(resolve));
  while (wire.pending.length) await new Promise(resolve => setTimeout(resolve, 1));
}

async function run(view, tab) {
  calls = [];
  wire.reset();
  setBytes = 0;
  const page = { ...pageSpec, data: structuredClone(pageSpec.data),
    loadFinReport() {}, refreshFinanceTasks() {},
    setData(patch, callback) {
      setBytes += Buffer.byteLength(JSON.stringify(patch));
      for (const [key, value] of Object.entries(patch)) {
        const path = key.replace(/\[(\d+)\]/g, '.$1').split('.');
        const field = path.pop();
        const parent = path.reduce((obj, name) => obj[name] ??= {}, this.data);
        parent[field] = value;
      }
      callback?.();
    }
  };
  const start = performance.now();
  const drill = view === 'desk-payment';
  page.onLoad({ view: drill ? 'desk' : view, tab });
  page.onShow();
  await page.__financeFlight.promise;
  await settle();
  if (drill) {
    await page.openFinanceShortcut({currentTarget:{dataset:{type:'payment'}}});
    await settle();
    assert.equal(page.data.registerType, 'payment');
    assert.equal(page.data.platformRegister.payables.length, 4);
  }
  const ms = performance.now() - start;
  clearInterval(page.__bookRefreshTimer);
  clearInterval(page.__financeTodoTimer);
  const data = page.data;
  assert.equal(data.workbenchError, '');
  assert.equal(data.workbenchReady, true);
  assert.equal(data.platformFinance.status, 'ready', data.platformFinance.message);
  assert.equal(data.financeRefreshing, false);
  if (view === 'desk') {
    assert.equal(data.deskHome.name, '财务');
    assert.ok(Number.isInteger(data.cashPendingCount));
    assert.deepEqual(data.deskHome.focus.map(r => [r.name, r.amount, r.status]),
      [504, 503, 502].map(i => ['运费' + i, '¥70.00', '部分付款']));
  } else {
    assert.equal(page.__financeFacts.receipts.length, 1000);
    assert.equal(page.__financeFacts.payments.length, 504);
    assert.equal(page.__financeFacts.refunds.length, 100);
    assert.equal(data.journeyPayables.filter(q => q.canPay).length, 4);
    assert.equal(data.reconciliation.status, 'ready');
  }
  return { ms, calls, bytes: wire.bytes(), setBytes, badge: data.cashPendingCount };
}

async function main() {
  for (const [view, tab] of [['desk'], ['flows', 'payables'], ['desk-payment']]) {
    const samples = [];
    for (let i = -5; i < 31; i++) {
      const result = await run(view, tab);
      if (i >= 0) samples.push(result);
    }
    samples.sort((a, b) => a.ms - b.ms);
    const { calls, bytes, setBytes, badge, ms } = samples[15];
    process.stdout.write('BENCH ' + JSON.stringify({ view, tab, badge, n: samples.length, calls, bytes, setBytes,
      p50Ms: +ms.toFixed(3), p95Ms: +samples[29].ms.toFixed(3) }) + '\n');
  }
}
wire.run(main);
