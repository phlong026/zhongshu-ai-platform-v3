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

function newPage() {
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
  return page;
}

async function run(view, tab, cycle) {
  const page = newPage();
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
async function scale() {
  const [, w, id, count, base, samples, mode, writes, org, server, scope] = process.argv[2].split(':');
  const period = writes === 'month' || scope === 'month' ? { month: '2025-05' } : {};
  const cluster = writes === 'cluster', target = cluster && org === '0';
  const mixed = writes === 'mixed' || target, days = period.month ? 28 : 365;
  const churn = mode === 'true';
  const workers = Number(w), worker = Number(id), size = Number(count);
  const expected = [], groups = Array.from({ length: 100 }, () => []);
  for (const [kind, share] of [['r', 6], ['p', 3], ['f', 1]]) {
    for (let n = 1; n <= size * share / 10; n++) {
      expected.push({ key: kind + '-' + (BigInt(base) + BigInt(n)), n, kind });
    }
  }
  expected.sort((a, b) => a.n % days - b.n % days || b.n - a.n);
  const payments = expected.filter(r => r.kind === 'p');
  const renamed = expected.filter(r => r.n === 1 && r.kind !== 'p');
  for (const r of payments) groups[r.n % 100].push(r);
  const amount = whole => whole.toLocaleString('en-US') + '.00';
  let previousRevision;
  const check = (rows, reference, offset = 0, limit = 100) =>
    assert.deepEqual(rows.map(r => r.key), reference.slice(offset, offset + limit).map(r => r.key));
  const api = require('../miniprogram/api/finance');
  const runOnce = async round => {
    if (churn && round) await wire.get('/franchise/benchmark/gate', { phase: 'step' });
    const extra = churn || mixed ? round + (cluster || workers === 1 ? 0 : Number(samples) * 2 + 1) : 0;
    const totals = n => ({ incoming: amount(size * 60 + n), outgoing: amount(size * 31), net: amount(size * 29 + n) });
    const total = totals(extra);
    const page = newPage();
    const start = performance.now();
    page.onLoad({ view: 'flows', tab: 'ledger', ...period, scope: period.month ? 'period' : 'all' });
    page.onShow();
    await page.__financeFlight?.promise;
    await settle();
    const opened = performance.now();
    assert.equal(page.data.platformFinance.status, 'ready', page.data.ledgerError);
    if (cluster) {
      assert.equal(page.data.workbenchError, '');
      assert.equal(page.data.workbenchReady, true);
      assert.equal(page.data.reconciliation?.status, 'ready');
    }
    assert.equal(page.data.journeyCashTotal, size);
    assert.deepEqual(page.data.journeyTotals, totals(mixed && round ? extra - 1 : extra));
    check(page.data.journeyCashRows, expected);
    let revision = page.__financeFlowRevision;
    assert.ok(revision);
    if (writes && round) assert.equal(revision, previousRevision);
    if ((cluster || mixed) && round) await wire.get('/franchise/benchmark/gate', { phase: 'step' });
    let reload = 0;
    if (mixed && round) {
      const stale = performance.now();
      await page.loadMoreLedger();
      assert.match(page.data.ledgerError, /流水已变化/);
      assert.equal(page.data.journeyCashRows.length, 100);
      await page.loadFinanceFlows({ reset: true, withSummary: true });
      reload = performance.now() - stale;
      assert.deepEqual(page.data.journeyTotals, total);
      assert.notEqual(page.__financeFlowRevision, revision);
      revision = page.__financeFlowRevision;
    }
    if (churn && round) assert.notEqual(revision, previousRevision);
    previousRevision = revision;
    await page.loadMoreLedger();
    const more = performance.now();
    assert.equal(page.data.ledgerError, '');
    check(page.data.journeyCashRows, expected, 0, 200);
    // 按真实页码直取 90% 处，避免把此前数百页的下载和渲染算作单次深页。
    const offset = size * 9 / 10;
    const deep = await api.flows({ ...period, pageNo: offset / 100 + 1, pageSize: 100, revision });
    const jumped = performance.now();
    check(deep.list, expected, offset);
    assert.equal(deep.total, size);
    assert.equal(deep.revision, revision);
    const group = (round * workers + worker) % 100;
    page.setData({ keyword: 'mix%_码-' + group + '/' });
    await page.loadFinanceFlows({ reset: true, withSummary: false });
    const searched = performance.now();
    assert.equal(page.data.ledgerError, '');
    check(page.data.journeyCashRows, groups[group]);
    assert.equal(page.data.journeyCashTotal, groups[group].length);
    assert.deepEqual(page.data.journeyTotals, total);
    const last = await api.flows({ ...period, keyword: '运费', pageNo: payments.length / 100, pageSize: 100, revision });
    const broad = performance.now();
    if (cluster) {
      const version = Math.floor(extra / 2);
      for (const num of [version, version - 1]) {
        const checkName = await api.flows({ ...period, keyword: '更正%_' + num + '/', pageNo: 1, pageSize: 100, revision });
        const hit = target && num === version;
        assert.equal(checkName.total, hit ? 2 : 0);
        assert.equal(checkName.revision, revision);
        check(checkName.list, hit ? renamed : []);
        if (hit) assert.equal(Number(checkName.list[0].amountCents), 10000 + extra * 100);
      }
    }
    const verified = performance.now();
    check(last.list, payments, payments.length - 100);
    assert.equal(last.total, payments.length);
    assert.equal(last.revision, revision);
    const summary = await api.flowSummary(period);
    const ended = performance.now();
    assert.equal(summary.revision, revision);
    assert.deepEqual([summary.incomingCents, summary.outgoingCents, summary.netCents].map(Number),
      [6000 * size + extra * 100, 3100 * size, 2900 * size + extra * 100]);
    clearInterval(page.__bookRefreshTimer);
    clearInterval(page.__financeTodoTimer);
    const ms = n => +n.toFixed(3);
    return { open: ms(opened - start), reload: ms(reload), next: ms(more - opened), deep: ms(jumped - more),
      search: ms(searched - jumped), broad: ms(broad - searched), verify: ms(verified - broad), summary: ms(ended - verified),
      chain: ms(ended - start), bytes: wire.bytes(), setBytes, calls: calls.length };
  };
  if (cluster) await wire.get('/franchise/benchmark/gate', { phase: 'start' });
  const cold = await runOnce(0);
  await wire.get('/franchise/benchmark/gate', { phase: cluster ? 'warm' : 'start' });
  const times = [];
  const n = workers === 1 ? Number(samples) * 2 + 1 : Number(samples);
  for (let i = 1; i <= n; i++) times.push(await runOnce(i));
  await wire.get('/franchise/benchmark/gate', { phase: 'end' });
  process.stdout.write('BENCH ' + JSON.stringify({ view: 'scale', size, workers, worker, org, server, scope, churn, writes, cold, times }) + '\n');
}

wire.run(process.argv[2]?.startsWith('scale:') ? scale : /^(reads|cycle):/.test(process.argv[2]) ? concurrent : main);
