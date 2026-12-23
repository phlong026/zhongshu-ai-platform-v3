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
  async post(path, payment, headers) {
    assert.equal(path, '/franchise/finance/payments');
    const key = headers['Idempotency-Key'];
    assert.ok(key);
    calls.push('POST payments', 'POST payments');
    const saved = await wire.pay(path, payment, key);
    assert.deepEqual(await wire.pay(path, payment, key), saved);
    // 同批提交全部完成再读账，防止将另一笔在途付款算作漏单。
    await wire.get('/franchise/benchmark/gate', { phase: 'step' });
    return saved;
  },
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

async function run(view, tab, cycle) {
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
  const ledger = view.startsWith('ledger');
  page.onLoad(ledger ? { view: 'flows', tab: 'ledger', scope: 'all' } : { view: drill ? 'desk' : view, tab });
  page.onShow();
  await page.__financeFlight?.promise;
  await settle();
  if (cycle) {
    await page.openFinanceShortcut({ currentTarget: { dataset: { type: 'payment' } } });
    await settle();
    const index = cycle.worker % 4;
    const selected = page.data.journeyPaymentOptions[index];
    assert.equal(selected.name, '运费' + (504 - index));
    const paid = cycle.workers === 1 ? cycle.round : 2 * cycle.round + (index === 0 ? 35 : 0);
    assert.equal(selected.remainingCents, 7000 - 100 * paid);
    page.journeyChoosePayable({ detail: { value: index } });
    page.setData({ flowScope: 'all', 'registerForm.accountName': '付款户', 'registerForm.amount': '1.00' });
    await wire.get('/franchise/benchmark/gate', { phase: 'step' });
    await page.submitJourneyRegister();
    await page.__financeFlight?.promise;
    await settle();
    assert.equal(page.data.paymentPending, false, page.data.registerError || page.data.paymentNotice);
    const saved = page.data.journeyResult;
    assert.equal(saved?.type, 'payment', page.data.registerError);
    const posted = page.data.journeyCashRows.find(row => row.key === saved.key);
    assert.equal(posted?.amount_cents, 100, page.data.ledgerError || page.data.platformFinance?.message);
    assert.equal(String(posted.payableId), String(selected.id));
    const committed = (cycle.workers === 1 ? 0 : 35) + (cycle.round + 1) * cycle.workers;
    assert.equal(page.data.journeyCashTotal, 1604 + committed);
    const outgoing = (51120 + committed).toLocaleString('en-US') + '.00';
    assert.equal(page.data.journeyTotals.outgoing, outgoing);
  }
  if (drill) {
    assert.equal(page.data.cashPendingCount, 504);
    await page.openFinanceShortcut({currentTarget:{dataset:{type:'payment'}}});
    await settle();
    assert.equal(page.data.registerType, 'payment');
    assert.deepEqual(page.data.journeyPaymentOptions.map(q => [q.name, q.remainingCents]),
      [504, 503, 502, 501].map(i => ['运费' + i, 7000]));
    assert.deepEqual(page.data.journeyAccounts.slice(0, 2), ['付款户', '收款户']);
    page.journeyChoosePayable({ detail: { value: 0 } });
    assert.equal(page.data.registerForm.amount, '70.00');
    assert.equal(page.data.registerForm.payableId, page.data.journeyPaymentOptions[0].id);
  }
  if (ledger) {
    const count = view === 'ledger-all' ? 1604 : view === 'ledger-next' ? 200 : 100;
    while (page.data.journeyCashRows.length < count) {
      const previous = page.data.journeyCashRows.length;
      await page.loadMoreLedger();
      await settle();
      assert.ok(page.data.journeyCashRows.length > previous, '流水未能继续翻页');
    }
    assert.equal(page.data.journeyCashTotal, 1604);
    assert.deepEqual(page.data.journeyTotals, { incoming: '100,000.00', outgoing: '51,120.00', net: '48,880.00' });
    const rows = page.data.journeyCashRows.slice(0, count);
    assert.equal(new Set(rows.map(row => row.key)).size, count);
    assert.deepEqual(rows.slice(0, 3).map(row => row.name), ['营业收款', '运费504', '运费503']);
    if (view === 'ledger-all') {
      const base = BigInt(rows[0].id) - 730n;
      const expected = [];
      for (const [kind, n] of [['r', 1000], ['p', 504], ['f', 100]]) {
        for (let i = 1; i <= n; i++) expected.push({ kind, i, days: kind === 'r' ? i % 365 : 0 });
      }
      expected.sort((a, b) => a.days - b.days || b.i - a.i);
      assert.deepEqual(rows.map(r => r.key), expected.map(r => r.kind + '-' + (base + BigInt(r.i))));
    }
  }
  const ms = performance.now() - start;
  clearInterval(page.__bookRefreshTimer);
  clearInterval(page.__financeTodoTimer);
  const data = page.data;
  assert.equal(data.workbenchError, '');
  assert.equal(data.workbenchReady, true);
  assert.equal(data.platformFinance.status, 'ready', data.platformFinance.message);
  assert.equal(data.financeRefreshing, false);
  if (view === 'desk' && !cycle) {
    assert.equal(data.deskHome.name, '财务');
    assert.ok(Number.isInteger(data.cashPendingCount));
    assert.deepEqual(data.deskHome.focus.map(r => [r.name, r.amount, r.status]),
      [504, 503, 502].map(i => ['运费' + i, '¥70.00', '部分付款']));
  } else if (!ledger && !drill && !cycle) {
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
async function concurrent() {
  const [, workers, worker] = process.argv[2].split(':').map(Number);
  const cycle = process.argv[2].startsWith('cycle:');
  if (!cycle && workers === 1) await run('ledger-all');
  for (const view of cycle ? ['desk'] : ['desk-payment', 'ledger', 'ledger-next']) {
    const replay = round => run(view, null, cycle ? { workers, worker, round } : null);
    const times = [];
    for (let i = 0; i < 4; i++) await replay(i);
    await wire.get('/franchise/benchmark/gate', { phase: 'start' });
    let responseBytes = 0, updatedBytes = 0;
    for (let i = 0; i < (workers === 1 ? 31 : 13); i++) {
      const result = await replay(i + 4);
      responseBytes += result.bytes;
      updatedBytes += result.setBytes;
      times.push(+result.ms.toFixed(3));
    }
    await wire.get('/franchise/benchmark/gate', { phase: 'end' });
    const bytes = responseBytes / times.length;
    const setBytes = updatedBytes / times.length;
    process.stdout.write('BENCH ' + JSON.stringify({ view: cycle ? 'cycle' : view, workers, worker, calls, bytes, setBytes, times }) + '\n');
  }
}
wire.run(/^(reads|cycle):/.test(process.argv[2]) ? concurrent : main);
