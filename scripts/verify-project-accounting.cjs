const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { connect, render } = require('./role-page-runtime.cjs');
const auth = require('../miniprogram/api/auth');
const http = require('../miniprogram/api/http');
const model = require('../miniprogram/pages/admin/accounting/model');
const root = path.resolve(__dirname, '../miniprogram'), pagePath = '/pages/admin/accounting/index';
const project = '9007199254740999123', hash = 'a'.repeat(64), nextHash = 'b'.repeat(64);
const base = '/franchise/finance/workbench/projects/' + project + '/accounting';
const clone = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
async function flush() { for (let i = 0; i < 8; i++) await tick(); }
const allText = nodes => nodes.map(node => (node.text || '') + allText(node.children || [])).join('');
const fixture = patch => ({ projectId: project, projectName: '甲公司乡墅', basisCode: 'CONTRACT_CONFIRMED_COST_V1',
  basisLabel: '合同金额减已确认项目费用；员工垫付与报销只计一次费用，不含未归属费用和公司公共费用分摊',
  contractId: '51', contractRevenueCents: '10000000', confirmedCostCents: '7000000', netReceivedCents: '6000000',
  companyNetPaidCents: '4000000', cashNetCents: '2000000', grossProfitCents: '3000000',
  projectCommissionCents: '0', projectContributionProfitCents: '3000000',
  receivableCents: '4000000', payableOutstandingCents: '1234500',
  engineeringSettled: true, sourceHash: hash, latestSnapshot: null, version: 0, state: 'UNCONFIRMED', ready: true, canConfirm: true, ...patch });
function snapshot(row, version = 1) {
  const facts = clone(row); delete facts.latestSnapshot;
  return { id: String(8100 + version), version, sourceHash: row.sourceHash, snapshot: facts, note: '已核对全部原账', confirmedAt: '2026-11-25T15:00:00Z' };
}
function send(request, value, code = 0) { request.success({ statusCode: 200, data: { code, data: value, msg: code ? '核算请求未完成' : '' } }); }
async function setup(role = 'finance', orgType = 'store') {
  const runtime = await connect({ lifecycles: true }), env = { runtime, requests: [], current: fixture(), rows: [], handler: () => undefined };
  env.post = { postId: '42', userId: '701', tenantId: '1', orgId: '31', roleCode: role, orgType, orgName: '甲公司' };
  auth.saveLogin({ accessToken: 'accounting-token', userId: '701' }); auth.savePosts([env.post]); auth.switchPost('42');
  wx.request = request => {
    const route = new URL(request.url).pathname.replace('/admin-api', ''); env.requests.push({ route, request });
    const custom = env.handler(route, request);
    if (custom?.pending) return {};
    let value = custom;
    if (value === undefined) {
      if (route === base + '/confirm') {
        const record = snapshot(env.current, request.data.expectedVersion + 1); env.rows.unshift(record);
        env.current = { ...env.current, version: record.version, latestSnapshot: record, state: 'CURRENT' }; value = record;
      } else if (route === base) value = env.current;
      else if (route === base + '/snapshots') value = { list: env.rows.slice((request.data.pageNo - 1) * 20, request.data.pageNo * 20), total: env.rows.length, pageNo: request.data.pageNo, pageSize: 20 };
      else if (route === '/platform/posts/mine') value = [env.post];
      else value = [];
    }
    setImmediate(() => send(request, clone(value))); return {};
  };
  env.open = async () => { await runtime.callWxMethod('navigateTo', { url: pagePath + '?projectId=' + project }); await flush(); return getCurrentPages().at(-1); };
  env.text = page => allText(render(path.join(root, page.route + '.wxml'), page.data));
  env.posts = () => env.requests.filter(row => row.route === base + '/confirm');
  env.fill = page => { page.input({ detail: { value: '已核对合同、所有材料与人工费用' } }); page.check({ detail: { value: ['complete'] } }); };
  return env;
}

test('分字符串精确展示，不能把现金结余作为项目毛利或缺省为零', () => {
  assert.equal(model.money('9223372036854775807'), '92,233,720,368,547,758.07');
  assert.equal(model.money('-105'), '-1.05'); assert.equal(model.money(null), '—');
  assert.equal(model.money(Number.MAX_SAFE_INTEGER + 1), '—');
  assert.equal(model.id('9223372036854775808'), '');
  const view = model.view(fixture(), project);
  assert.equal(view.cashText, '20,000.00'); assert.equal(view.profitText, '30,000.00');
  assert.equal(view.projectCommissionText, '0.00'); assert.equal(view.contributionProfitText, '30,000.00');
  const split = model.view(fixture({ projectCommissionCents: '500000', projectContributionProfitCents: '2500000' }), project);
  assert.equal(split.profitText, '30,000.00'); assert.equal(split.projectCommissionText, '5,000.00');
  assert.equal(split.contributionProfitText, '25,000.00');
  assert.throws(() => model.view(fixture({ projectId: '9' }), project), /不匹配/);
  assert.throws(() => model.view(fixture({ confirmedCostCents: 'garbage' }), project), /金额/);
  const noContract = model.view(fixture({ contractRevenueCents: null, grossProfitCents: null,
    projectContributionProfitCents: null, contractId: null, ready: false, canConfirm: false }), project);
  assert.equal(noContract.profitText, '—'); assert.equal(noContract.contributionProfitText, '—');
});

test('未关联正式合同的旧项目只列示工程约定待收，无约定不当已结清，关联后只看合同', () => {
  const unlinked = fixture({ contractId: null, contractRevenueCents: null, grossProfitCents: null,
    projectContributionProfitCents: null, ready: false, canConfirm: false, receivableCents: '0', engineeringAgreedReceivableCents: '60000' });
  const page = (raw, ownerView = false) => allText(render(path.join(root, 'pages/admin/accounting/index.wxml'),
    { ready: true, row: model.view(raw, project), ownerView }));
  for (const ownerView of [false, true]) {
    const text = page(unlinked, ownerView);
    assert.match(text, /未关联正式合同/);
    assert.match(text, /工程约定待收\s*¥\s*600\.00/);
    assert.doesNotMatch(text, /合同待收\s*¥|已结清/);
    const review = page({ ...unlinked, engineeringAgreementNeedsReview: true }, ownerView);
    assert.match(review, /收据归属或状态待核/);
    assert.match(review, /工程约定待收\s*—/);
    const mixed = page({ ...unlinked, engineeringAgreementNeedsReview: true, agreementReviewCount: 2,
      verifiedEngineeringAgreedReceivableCents: '60000' }, ownerView);
    assert.match(mixed, /工程约定待收（已核）\s*¥\s*600\.00/);
    assert.match(mixed, /待核 2 期/);
    assert.doesNotMatch(mixed, /正式合同待收|已结清/);
    assert.doesNotMatch(review, /工程约定待收\s*¥|已结清/);
  }
  assert.match(page({ ...unlinked, engineeringAgreedReceivableCents: undefined }), /工程约定待收\s*—/);
  assert.match(page({ ...unlinked, engineeringAgreedReceivableCents: '0' }), /工程约定待收\s*¥\s*0\.00/);
  assert.throws(() => page({ ...unlinked, engineeringAgreedReceivableCents: '-1' }), /金额/);
  const linked = page(fixture({ receivableCents: '60000', engineeringAgreedReceivableCents: '60000' }));
  assert.match(linked, /正式合同待收\s*¥\s*600\.00/);
  assert.doesNotMatch(linked, /工程约定待收|未关联正式合同/);
});

test('真实页面展示现金、毛利和口径，并有原账与确认记录入口', async () => {
  const env = await setup(), page = await env.open(), text = env.text(page);
  assert.equal(page.data.ready, true); assert.match(text, /30,000\.00/); assert.match(text, /20,000\.00/);
  assert.match(text, /工程毛利/); assert.match(text, /项目提成/); assert.match(text, /项目贡献利润/);
  assert.match(text, /累计项目净现金/); assert.match(text, /当前累计项目净收款减公司净付款/); assert.match(text, /核算确认记录/);
  assert.equal(env.requests.find(row => row.route === base).request.header['X-Post-Id'], '42');
  assert.equal(env.requests.find(row => row.route === base).request.header['tenant-id'], '1');
});

test('项目待付款使用后端金额，历史版本独立保留，旧版本显示未记录', async () => {
  const env = await setup();
  env.rows = [snapshot(fixture({ payableOutstandingCents: '501' }), 2), snapshot(fixture({ payableOutstandingCents: undefined }), 1)];
  const page = await env.open(), text = env.text(page);
  assert.equal(page.data.row.metrics.find(row => row.key === 'payableOutstandingCents')?.value, '12,345.00');
  assert.deepEqual(page.data.history.map(row => row.outstandingText), ['5.01', '—']);
  assert.match(text, /正式应付待付/);
  assert.match(text, /12,345\.00/);
  assert.match(text, /5\.01/);
  assert.match(text, /当时待付款[^¥]*¥\s*—/);
  const old = model.view(fixture({ payableOutstandingCents: undefined }), project);
  assert.equal(old.metrics.find(row => row.key === 'payableOutstandingCents')?.value, '—');
  assert.throws(() => model.view(fixture({ payableOutstandingCents: 'broken' }), project), /金额/);
});

test('门店财务可确认，老板和业主只读，总部和业务岗位不能通过门店页面写入', async () => {
  for (const [role, type, readable] of [['boss', 'store', true], ['finance-lead', 'store', true], ['owner', 'store', true], ['finance', 'headquarters', false], ['sales', 'store', false]]) {
    const env = await setup(role, type), page = await env.open(); assert.equal(page.data.ready, readable);
    if (role === 'owner' || role === 'boss') { assert.equal(page.data.row.canConfirm, false); env.fill(page); await page.submit(); assert.equal(env.posts().length, 0); }
    if (!readable) assert.equal(env.requests.filter(row => row.route.startsWith(base)).length, 0);
  }
});

test('老板和业主从核算查看原账，进入同项目账本读取原账和核算汇总', async () => {
  const ledger = '/franchise/finance/projects/' + project + '/ledger';
  for (const role of ['boss', 'owner']) {
    const env = await setup(role);
    env.handler = route => route === ledger ? { projectName: '甲公司乡墅', summary: {}, entries: { list: [], total: 0 } } : undefined;
    await env.open();
    const start = env.requests.length, page = await env.runtime.currentPage();
    await (await page.$('button[bindtap="ledger"]')).tap(); await flush();
    const target = getCurrentPages().at(-1);
    assert.equal(target.route, 'pages/admin/finance-desk/index');
    assert.equal(target.id, project); assert.equal(target.data.view, 'project');
    assert.equal(target.data.ready, true); assert.equal(target.data.projectLedgerReadOnly, true);
    assert.equal(target.openRegister, undefined);
    assert.deepEqual(env.requests.slice(start).map(row => row.route), [ledger, base]);
  }
});

test('财务核算原账入口保持项目账本，切换身份后旧核算不能打开原账', async () => {
  for (const role of ['finance', 'finance-lead']) {
    const env = await setup(role), page = await env.open(), urls = [];
    wx.navigateTo = request => { urls.push(request.url); request.success?.({}); request.complete?.({}); };
    page.ledger();
    assert.deepEqual(urls, ['/pages/admin/finance-desk/index?view=book&bookScope=' + encodeURIComponent('project:' + project)]);
    auth.savePosts([env.post, { ...env.post, postId: '43', orgId: '32' }]); auth.switchPost('43');
    page.ledger(); assert.equal(urls.length, 1);
  }
});

test('费用完整确认和说明必填，只提交来源版本，不提交客户端计算金额', async () => {
  const env = await setup(), page = await env.open(); await page.submit(); assert.equal(env.posts().length, 0);
  env.fill(page); await page.submit(); await flush();
  const request = env.posts()[0].request;
  assert.deepEqual(Object.keys(request.data).sort(), ['costsComplete', 'expectedVersion', 'note', 'sourceHash']);
  assert.equal(request.data.sourceHash, hash); assert.equal(request.data.expectedVersion, 0);
  assert.ok(request.header['Idempotency-Key']); assert.equal(page.data.row.state, 'CURRENT');
  assert.equal(page.data.history.length, 1); assert.match(env.text(page), /确认版本 V1/);
  await page.submit(); assert.equal(env.posts().length, 1);
});

test('不确定结果冻结原请求，重试保持同一键和版本', async () => {
  const env = await setup(); let pending, fail = true;
  env.handler = (route, request) => route === base + '/confirm' && fail ? (pending = request, { pending: true }) : undefined;
  const page = await env.open(); env.fill(page); const first = page.submit(); await flush(); pending.fail({ errMsg: 'timeout' }); await first;
  assert.equal(page.data.uncertain, true); const original = clone(env.posts()[0].request.data), key = env.posts()[0].request.header['Idempotency-Key'];
  page.input({ detail: { value: '不能修改' } }); assert.notEqual(page.data.note, '不能修改');
  fail = false; await page.retry(); await flush();
  assert.deepEqual(env.posts()[1].request.data, original); assert.equal(env.posts()[1].request.header['Idempotency-Key'], key);
  assert.equal(page.data.row.state, 'CURRENT');
});

test('返回页面会复核当前原账，同时保留未知请求的原键重试入口', async () => {
  const env = await setup(); let pending;
  env.handler = (route, request) => route === base + '/confirm' ? (pending = request, { pending: true }) : undefined;
  const page = await env.open(); env.fill(page); const saving = page.submit(); await flush(); page.onHide();
  assert.equal(page.data.row, null); assert.equal(page.data.ready, false);
  const recorded = snapshot(env.current); env.current = { ...env.current, state: 'CURRENT', version: 1, latestSnapshot: recorded }; env.rows = [recorded];
  send(pending, recorded); await saving; await page.onShow(); await flush();
  assert.equal(page.data.uncertain, true); assert.match(env.text(page), /用原请求重试/);
  env.handler = route => route === base + '/confirm' ? recorded : undefined;
  await page.retry(); await flush(); assert.equal(page.data.uncertain, false);
});

test('版本冲突阻止覆盖，刷新必须重新勾选费用完整确认', async () => {
  const env = await setup(); let pending;
  env.handler = (route, request) => route === base + '/confirm' ? (pending = request, { pending: true }) : undefined;
  const page = await env.open(); env.fill(page); const save = page.submit(); await flush(); send(pending, null, 409); await save;
  assert.equal(page.data.conflict, true); await page.submit(); assert.equal(env.posts().length, 1);
  env.current = fixture({ sourceHash: nextHash }); env.handler = () => undefined;
  await page.load(); await flush(); assert.equal(page.data.checked, false); assert.equal(page.data.row.sourceHash, nextHash);
  await page.submit(); assert.equal(env.posts().length, 1);
});

test('历史分页失败仍重试原页，其他项目的历史不能混入', async () => {
  const env = await setup(); env.rows = Array.from({ length: 21 }, (_, i) => snapshot(env.current, 21 - i)); let pending;
  env.handler = (route, request) => route === base + '/snapshots' && request.data.pageNo === 2 ? (pending = request, { pending: true }) : undefined;
  const page = await env.open(); assert.equal(page.data.history.length, 20);
  const next = page.moreHistory(); await flush(); send(pending, null, 500); await next; assert.equal(page._pageNo, 1);
  const retry = page.moreHistory(); await flush(); assert.equal(pending.data.pageNo, 2);
  send(pending, { list: [snapshot(fixture({ projectId: '9' }))], total: 21, pageNo: 2 }); await retry;
  assert.equal(page.data.history.length, 20); assert.match(page.data.historyError, /不匹配/);
});

test('切岗和离页后旧异步响应不能恢复项目金额，撤权清空全部核算', async () => {
  const env = await setup(); let pending;
  env.handler = (route, request) => route === base ? (pending = request, { pending: true }) : undefined;
  const page = await env.open(); page.onHide(); send(pending, fixture()); await flush(); assert.equal(page.data.row, null);
  const show = page.onShow(); await flush();
  const switched = { ...env.post, postId: '43', orgId: '32' }; auth.savePosts([env.post, switched]); auth.switchPost('43');
  send(pending, fixture()); await show; await flush(); assert.equal(page.data.row, null);
  env.post = switched; env.handler = () => undefined; await page.onShow(); await flush(); assert.equal(page.data.ready, true);
  env.handler = (route, request) => route === base ? (pending = request, { pending: true }) : undefined;
  const denied = page.load(); await flush(); send(pending, null, 403); await denied;
  assert.equal(page.data.row, null); assert.deepEqual(page.data.history, []); assert.equal(page.data.ready, false);
});

test('刷新当前核算废弃旧历史分页，从第一页重新加载且迟到旧页不能插入', async () => {
  const env = await setup(); env.rows = Array.from({ length: 41 }, (_, i) => snapshot(env.current, 41 - i)); let pending;
  env.handler = (route, request) => route === base + '/snapshots' && request.data.pageNo === 2 ? (pending = request, { pending: true }) : undefined;
  const page = await env.open(); assert.equal(page.data.history[0].version, 41);
  const oldPage = page.moreHistory(); await flush(); assert.equal(page.data.historyLoading, true);
  await page.load(); await flush(); assert.equal(page._pageNo, 1); assert.equal(page.data.history.length, 20);
  send(pending, { list: env.rows.slice(20, 40), total: 41, pageNo: 2, pageSize: 20 }); await oldPage;
  assert.equal(page._pageNo, 1); assert.equal(page.data.history[0].version, 41); assert.equal(page.data.history.length, 20);
  assert.equal(env.requests.filter(row => row.route.endsWith('/snapshots') && row.request.data.pageNo === 1).length, 2);
});

test('刷新当前核算在途期间，点击更多不能启动旧页分页', async () => {
  const env = await setup(); env.rows = Array.from({ length: 41 }, (_, i) => snapshot(env.current, 41 - i));
  const page = await env.open(); let pending;
  env.handler = (route, request) => route === base ? (pending = request, { pending: true }) : undefined;
  const loading = page.load(); await flush(); await page.moreHistory();
  assert.equal(env.requests.filter(row => row.route.endsWith('/snapshots') && row.request.data.pageNo === 2).length, 0);
  send(pending, env.current); await loading; await flush();
  assert.equal(page._pageNo, 1); assert.equal(page.data.history[0].version, 41); assert.equal(page.data.history.length, 20);
});

test('现有项目账本接入核算入口，切到公司账时清除项目核算', async () => {
  const env = await setup();
  env.handler = route => route.endsWith('/ledger') ? { summary: {}, entries: [], accounting: fixture(), scope: 'project:' + project }
    : route.endsWith('/books') ? [{ scope: 'project:' + project, name: '甲公司乡墅' }] : undefined;
  const page = { options: { bookScope: 'project:' + project }, data: {wbForm:null,registerType:'',journeyEnabled:true,projectLedgerReadOnly:false,designReceiptForm:null,collectionDeclarations:[],financialStages:[],reimbursementRows:[],workbenchStaff:[],allocationReceipts:[]}, setData(patch) { Object.assign(this.data, patch); } };
  require('../miniprogram/pages/admin/finance-desk/workbench')(page, {}); await page.loadBookLedger();
  assert.equal(page.data.bookAccounting.profitText, '30,000.00');
  assert.equal(page.data.bookAccounting.projectCommissionText, '0.00');
  assert.equal(page.data.bookAccounting.contributionProfitText, '30,000.00');
  assert.equal(page.data.bookAccountingUrl, pagePath + '?projectId=' + project);
  const file = path.join(root, 'pages/admin/finance-desk/index.wxml');
  const rendered = allText(render(file, { ...page.data, view: 'book', platformApiMode: true, ready: true }));
  assert.match(rendered, /项目核算/);
  assert.match(rendered, /成本待核实/);
  assert.match(rendered, /已确认成本\s*¥70,000\.00/);
  assert.doesNotMatch(rendered, /¥\s*30,000\.00/);
  const old = fixture({ contractId: null, contractRevenueCents: null, grossProfitCents: null, projectContributionProfitCents: null,
    ready: false, canConfirm: false, receivableCents: '0', engineeringAgreedReceivableCents: '60000' });
  const bookText = () => allText(render(file, { ...page.data, view: 'book', platformApiMode: true, ready: true }));
  env.handler = route => route.endsWith('/ledger') ? { summary: { receivable_cents: 0 }, entries: [], accounting: old, scope: 'project:' + project }
    : route.endsWith('/books') ? [{ scope: 'project:' + project, name: '旧项目' }] : undefined;
  await page.loadBookLedger();
  assert.match(bookText(), /未关联正式合同/);
  assert.match(bookText(), /工程约定待收\s*¥600\.00/);
  assert.doesNotMatch(bookText(), /合同待收\s*¥|已结清/);
  old.engineeringAgreementNeedsReview = true; await page.loadBookLedger();
  assert.match(bookText(), /收据归属或状态待核/);
  assert.match(bookText(), /工程约定待收\s*—/);
  assert.doesNotMatch(bookText(), /工程约定待收\s*¥|已结清/);
  old.agreementReviewCount = 2; old.verifiedEngineeringAgreedReceivableCents = '60000';
  await page.loadBookLedger();
  assert.match(bookText(), /工程约定待收（已核）\s*¥600\.00/);
  assert.match(bookText(), /待核 2 期/);
  env.handler = route => route.endsWith('/ledger') ? { summary: { receivable_cents: 60000 }, entries: [],
    accounting: fixture({ receivableCents: '60000' }), scope: 'project:' + project } : route.endsWith('/books') ? [] : undefined;
  await page.loadBookLedger();
  assert.match(bookText(), /合同待收\s*¥600\.00/);
  assert.doesNotMatch(bookText(), /工程约定待收|未关联正式合同/);
  env.handler = route => route.endsWith('/ledger') ? { summary: {}, entries: [], scope: 'company' } : route.endsWith('/books') ? [] : undefined;
  page.options.bookScope = 'company'; await page.loadBookLedger(); assert.equal(page.data.bookAccounting, null); assert.equal(page.data.bookAccountingUrl, '');
});

test('总部只读账本展示同口径且拒绝带写权限或项目不匹配的核算', () => {
  const hq = require('../miniprogram/pages/headquarters/model'), row = fixture({ canConfirm: false });
  row.latestSnapshot = snapshot({ ...row, payableOutstandingCents: '501' }); row.version = 1; row.state = 'STALE';
  const ledger = hq.ledger({ summary: {}, entries: [], accounting: row }, 'project:' + project);
  assert.equal(ledger.accounting.profit, '¥ 30,000.00'); assert.equal(ledger.accounting.latest.profit, '¥ 30,000.00');
  assert.equal(ledger.accounting.commission, '¥ 0.00'); assert.equal(ledger.accounting.contributionProfit, '¥ 30,000.00');
  assert.equal(ledger.accounting.latest.commission, '¥ 0.00'); assert.equal(ledger.accounting.latest.contributionProfit, '¥ 30,000.00');
  assert.equal(ledger.accounting.latest.outstanding, '¥ 5.01');
  const detail = allText(render(path.join(root, 'pages/headquarters/detail.wxml'), { ready: true, kind: 'ledger', ledger }));
  assert.match(detail, /当时待付款 ¥ 5\.01/);
  delete row.latestSnapshot.snapshot.payableOutstandingCents;
  assert.equal(hq.ledger({ summary: {}, entries: [], accounting: row }, 'project:' + project).accounting.latest.outstanding, '—');
  assert.throws(() => hq.ledger({ summary: {}, entries: [], accounting: fixture() }, 'project:' + project), /不匹配/);
  assert.throws(() => hq.ledger({ summary: {}, entries: [], accounting: row }, 'project:99'), /不匹配/);
});

test('核算历史翻页期间新增版本，清除旧页后从最新版本重读',async()=>{
 const env=await setup();
 env.rows=Array.from({length:21},(_,i)=>snapshot(env.current,21-i));
 env.handler=(route,request)=>route===base+'/snapshots'?{
   list:env.rows.slice((request.data.pageNo-1)*20,request.data.pageNo*20),
   total:env.rows.length,revision:env.rows[0].version,pageNo:request.data.pageNo
 }:undefined;
 const page=await env.open();assert.equal(page.data.history[0].version,21);
 env.rows.unshift(snapshot(env.current,22));
 await page.moreHistory();
 assert.equal(page.data.history.length,20);assert.equal(page.data.history[0].version,22);
 await page.moreHistory();
 assert.equal(new Set(page.data.history.map(row=>row.id)).size,22);assert.equal(page.data.historyMore,false);
});

test('老板首屏保留过程核算与真实提成，展开口径不提交确认',async()=>{
  const env = await setup('owner');
  env.current = fixture({engineeringSettled:false, ready:false, projectCommissionCents:'12345', projectContributionProfitCents:'2987655'});
  const page=await env.open(), first=env.text(page);
  assert.match(first,/过程核算/);assert.match(first,/29,876\.55/);
  assert.equal(first.split('123.45').length,2);assert.doesNotMatch(first,/员工垫付与报销/);
  page.toggleBasis();assert.match(env.text(page),/员工垫付与报销/);
  page.toggleBasis();assert.doesNotMatch(env.text(page),/员工垫付与报销/);
  assert.equal(page.data.row.canConfirm,false);assert.equal(env.posts().length,0);
});


test('经营简报和历史快照：只展示已核待收，待核不进账龄和全量回款率', () => {
  const Brief = require('../miniprogram/pages/admin/brief/model');
  const Owner = require('../miniprogram/utils/platform-owner-home');
  const period = '2026-11';
  const input = process.env.A03_REPORT ? JSON.parse(require('node:fs').readFileSync(process.env.A03_REPORT, 'utf8')) : {};
  const mixed = input.analytics || { trend: [], totals: { verifiedReceivableCents: 60000, verifiedCollectedCents: 40000,
    agreementReviewCount: 2, hasVerifiedTerms: true }, verifiedReceivableAging: { undated: 60000 } };
  const brief = operating => Brief.briefView({ period, currentPeriod: '2026-12', operating });
  const card = (view, key) => view.metrics.find(row => row.key === key);
  for (const operating of [mixed, input.snapshot || clone(mixed)]) {
    const view = brief(operating);
    assert.equal(card(view,'receivable').value, '¥600.00');
    assert.match(card(view,'receivable').sub, /已核.*待核 2 期/);
    assert.equal(card(view,'collection').value, '—');
    assert.equal(view.aging.receivableTotalText, '¥600.00');
    assert.equal(view.aging.rows.find(row => row.key === 'undated').receivableText, '¥600.00');
    const html = allText(render(path.join(root, 'pages/admin/brief/index.wxml'), { ready: true, brief: view }));
    assert.match(html, /待核 2 期/);
    assert.match(html, /账龄.*仅含已核/);
    const alternate = Owner.operatingBusiness(operating, period);
    assert.equal(alternate.summary.find(row => row.key === 'receivable').value, '¥600.00');
    assert.equal(alternate.aging.find(row => row.key === 'undated').receivable, '¥600.00');
  }
  const unverified = { totals: { agreementReviewCount: 3, hasVerifiedTerms: false, receivableCents: 0,
    verifiedReceivableCents: 0, collectionRate: 1 }, receivableAging: { undated: 0 } };
  const unknown = brief(unverified);
  assert.equal(card(unknown,'receivable').value, '—');
  assert.equal(card(unknown,'collection').value, '—');
  assert.equal(unknown.aging.receivableTotalText, '—');
  assert.ok(unknown.aging.rows.every(row => row.receivableText === '—'));
  assert.ok(Owner.operatingBusiness(unverified, period).aging.every(row => row.receivable === '—'));
  const zero = brief({ totals: { agreementReviewCount: 1, hasVerifiedTerms: true, verifiedReceivableCents: 0 },
    verifiedReceivableAging: { undated: 0 } });
  assert.equal(card(zero,'receivable').value, '¥0.00');
  assert.equal(zero.aging.receivableTotalText, '¥0.00');
  const prior = brief({ totals: { receivableCents: 60000, collectionRate: .4 }, receivableAging: { undated: 60000 } });
  assert.equal(card(prior,'receivable').value, '¥600.00');
  assert.equal(card(prior,'collection').value, '40.0%');
  const live = Brief.briefView({ period, currentPeriod: period, operating: { ...mixed, asOf: '2026-11-15' } });
  const liveText = allText(render(path.join(root, 'pages/admin/brief/index.wxml'), { ready: true, brief: live }));
  assert.match(liveText, /截至 2026-11-15/);
  assert.doesNotMatch(liveText, /截至所选月末|期末待收余额/);
});

// V3-C07：历史版本只能回放原快照，不借用最新金额。
function briefHarness(){
  const fs=require('node:fs'),vm=require('node:vm');
  const period='2026-11', report=net=>({trend:[{period,netCents:net}],totals:{payableOutstandingCents:net,verifiedReceivableCents:net}});
  const state={scope:'org-1',writes:0,version:1};
  state.rows=[{id:'90071992547409971',version:1,asOf:'2026-11-30',report:JSON.stringify(report(12300))},
    {id:'90071992547409972',version:2,asOf:'2026-11-30',supersedes:'90071992547409971',report:JSON.stringify(report(45600))}];
  state.api={analytics:async()=>report(79900),snapshots:async()=>({period,snapshots:state.rows}),snapshot:async()=>{state.writes++}};
  const deps={'../../../utils/platform-performance':{api:{operating:state.api},online:()=>true,apiPost:()=>({postId:'7',roleCode:'boss',orgType:'store'}),currentPeriod:()=>'2026-12'},
    './model':require('../miniprogram/pages/admin/brief/model'),'../../../api/http':{sessionGeneration:()=>state.version},'../../../utils/api-scope':()=>state.scope};
  vm.runInNewContext(fs.readFileSync(path.join(root,'pages/admin/brief/index.js'),'utf8'),{
    Page(page){state.page={...page,setData(p){Object.assign(this.data,p)}}},
    wx:{showModal(args){state.modal=args}},require:name=>deps[name]
  });
  state.page.onLoad({period});state.select=index=>state.page.openSnapshot({currentTarget:{dataset:{id:state.rows[index].id}}});
  state.net=()=>state.page.data.brief.metrics.find(m=>m.key==='net').value;
  return state;
}

test('经营简报回看历史 v1/v2 与当下重读互不覆盖',async()=>{
  const h=briefHarness();await h.page.onShow();
  assert.equal(h.net(),'¥799.00');assert.match(h.page.data.brief.modeText,/实时/);
  h.select(0);assert.equal(h.net(),'¥123.00');assert.match(h.page.data.brief.modeText,/v1/);
  h.select(1);assert.equal(h.net(),'¥456.00');assert.match(h.page.data.brief.modeText,/v2/);
  h.page.archive();assert.equal(h.modal,undefined);
  h.api.analytics=async()=>({trend:[{period:'2026-11',netCents:81500}],totals:{}});
  await h.page.showLive();assert.equal(h.net(),'¥815.00');assert.equal(h.writes,0);
});
test('错月、损坏快照、过期会话不回退到实时数字，不跨岗归档',async()=>{
  const h=briefHarness();h.rows[0].report='{}';h.rows[1].asOf='2026-10-31';await h.page.onShow();
  for(const i of [0,1]){h.select(i);assert.equal(h.page.data.brief.degraded,true);assert.deepEqual(Array.from(h.page.data.brief.metrics),[]);await h.page.showLive()}
  h.page.archive();assert.equal(h.modal,undefined);
  h.rows[1].asOf='2026-11-30';await h.page.retry();
  h.page.archive();assert.ok(h.modal);h.version++;h.modal.success({confirm:true,content:''});assert.equal(h.writes,0);
  h.select(0);assert.equal(h.page.data.brief,null);
});
test('实时简报失败不保留旧金额，仍可单独查看有效的冻结版本',async()=>{
  const h=briefHarness();await h.page.onShow();h.api.analytics=async()=>{throw Error('断网')};await h.page.retry();
  assert.equal(h.page.data.brief.degraded,true);h.select(1);assert.equal(h.net(),'¥456.00');
  h.scope='org-2';h.select(0);assert.equal(h.page.data.brief,null);
});
test('错月实时响应不能替代目标月，归档后的回看仍只展示原版本',async()=>{
  const h=briefHarness();h.api.analytics=async()=>({trend:[{period:'2026-10',netCents:10000}],totals:{}});
  await h.page.onShow();assert.equal(h.page.data.brief.degraded,true);
  h.select(1);assert.equal(h.net(),'¥456.00');assert.equal(h.writes,0);
});

test('简报归档：损坏的构成、趋势、汇总、账龄不能伪装成零，也不能回退实时或另一个版本',async()=>{
  const period='2026-11';
  for(const corrupt of [
    {incomeComposition:[{kind:'manual',cents:'broken'}]},
    {paidComposition:[{kind:'payment'}]},
    {paidComposition:[{kind:'payment',cents:false}]},
    {trend:[{period,incomeCents:' ',paidCents:100,netCents:0}]},
    {trend:[{period,netCents:'0.5'}]},
    {trend:[{period,netCents:0},{period,netCents:42}]},
    {totals:{payableOutstandingCents:[]}},
    {totals:{net6MonthsCents:'9007199254740993'}},
    {payableAging:{undated:null}},
    {verifiedReceivableAging:{notDue:'?'}}
  ]){
    const h=briefHarness();
    h.rows[0].report=JSON.stringify({...JSON.parse(h.rows[0].report),...corrupt});
    await h.page.onShow();
    h.select(0);
    const view=h.page.data.brief;
    assert.equal(view.degraded,true,JSON.stringify(corrupt));
    assert.equal(view.metrics.length,0);assert.equal(view.trend.length,0);
    assert.match(view.degradedText,/待核|核对/);
    h.select(1);assert.equal(h.net(),'¥456.00');
    await h.page.showLive();assert.equal(h.net(),'¥799.00');assert.equal(h.writes,0);
  }
});

test('简报归档：旧版未留金额显示占位，原始零值和负退回保留',async()=>{
  const h=briefHarness();
  h.rows[0].report={trend:[{period:'2026-11',netCents:'0'}],totals:{payableOutstandingCents:0},
    paidComposition:[{kind:'expense-refund',cents:-1}],receivableAging:{undated:0}};
  await h.page.onShow();h.select(0);
  const v=h.page.data.brief;
  assert.equal(v.degraded,false);assert.equal(h.net(),'¥0.00');
  assert.equal(v.trend[0].paidText,'—');assert.equal(v.trend[0].incomeText,'—');
  assert.equal(v.income.totalText,'—');assert.equal(v.paid.totalText,'-¥0.01');
  assert.equal(v.aging.receivableTotalText,'¥0.00');assert.equal(v.aging.payableTotalText,'—');
  assert.equal(v.metrics.find(row=>row.key==='payable').value,'¥0.00');
});

// C07：同月重叠、数值类型和账龄完整性必须同时覆盖实时和历史。
test('简报 C07：跨月趋势碰巧含目标月时，实时与冻结均不得拼接后一月总额',async()=>{
  const period='2026-11',valid={period,netCents:12300},later={period:'2026-12',netCents:777700};
  for (const trend of [[valid,later],[later,valid],[valid,valid],[],[valid,{period:'2026-13'}]]) {
    const h=briefHarness();
    const report={trend,totals:{payableOutstandingCents:999900,net6MonthsCents:999900}};
    h.api.analytics=async()=>report;
    h.rows[0].report=JSON.stringify(report);
    const before=JSON.stringify(h.rows);
    await h.page.onShow();
    assert.equal(h.page.data.lastSuccess,'');
    assert.equal(h.page.data.brief.degraded,true);
    assert.equal(h.page.data.brief.metrics.length,0);
    h.page.archive();assert.equal(h.modal,undefined);
    h.select(0);
    assert.equal(h.page.data.brief.degraded,true);
    assert.equal(h.page.data.brief.metrics.length,0);
    h.select(1);assert.equal(h.net(),'¥456.00');
    await h.page.showLive();assert.equal(h.page.data.brief.degraded,true);
    assert.equal(JSON.stringify(h.rows),before);assert.equal(h.writes,0);
  }
});
test('简报 C07：旧归档无顶层月份可读，行月份、截止日和版本如提供则须与所选一致',async()=>{
  const h=briefHarness();
  const report={trend:[{period:'2026-11',netCents:700},{period:'2026-06',netCents:500}],totals:{}};
  h.api.analytics=async()=>({...report,asOf:'2026-12-01'});
  h.rows[0].report=report;
  await h.page.onShow();assert.equal(h.page.data.brief.degraded,true);
  h.select(0);assert.equal(h.net(),'¥7.00');
  for(const changed of [{period:'2026-12'},{version:true},{asOf:['2026-11-30']}]) {
    const other=briefHarness();Object.assign(other.rows[0],changed);
    await other.page.onShow();other.select(0);
    assert.equal(other.page.data.brief.degraded,true);
    assert.equal(other.writes,0);
  }
});
test('简报 C07：归档本身不可靠，即使实时可读也不能回落到实时或套用下月总额',async()=>{
  const h=briefHarness();
  h.rows[0].report={trend:[{period:'2026-11',netCents:100},{period:'2026-12',netCents:999900}],
    totals:{payableOutstandingCents:999900}};
  await h.page.onShow();assert.equal(h.net(),'¥799.00');h.select(0);
  assert.equal(h.page.data.brief.degraded,true);
  assert.equal(h.page.data.brief.metrics.length,0);
  assert.match(h.page.data.brief.degradedText,/待核/);
  assert.equal(h.writes,0);
});
test('简报 C07：比率拒绝空白、布尔、数组和溢出，保留原始零、合法小数和负覆盖',async()=>{
  for(const [rate,coverage,rateText,coverageText] of [
    [' ',false,'—','—'], [[],[0],'—','—'], [true,'','—','—'],['0x1',{},'—','—'],
    ['1e307','1e309','—','—'],[0,'0','0.0%','0.00×'],['0.375',-2.5,'37.5%','-2.50×']
  ]) {
    const h=briefHarness(),report={trend:[{period:'2026-11',netCents:0}],totals:{collectionRate:rate,coverage}};
    h.api.analytics=async()=>report;
    h.rows[0].report=JSON.stringify(report);
    await h.page.onShow();
    for (const archived of [false,true]) {
      if (archived) h.select(0);
      const value=key=>h.page.data.brief.metrics.find(m=>m.key===key).value;
      assert.equal(value('collection'),rateText);assert.equal(value('coverage'),coverageText);
      assert.equal(h.net(),'¥0.00');
    }
    assert.equal(h.writes,0);
  }
});
test('简报 C07：仅按同口径余额校验账龄总计，不改已核小计、真零及历史稀疏桶',async()=>{
  for(const [totals,aging,ar,ap,hasGap] of [
    [{payableOutstandingCents:17200,receivableCents:9300},
      {payableAging:{undated:0},receivableAging:{notDue:9300}},'¥93.00','—',true],
    [{payableOutstandingCents:0,receivableCents:9300},
      {payableAging:{undated:0},receivableAging:{notDue:300}},'—','¥0.00',true],
    [{payableOutstandingCents:17200,payableHistoryUnverifiedCount:1,agreementReviewCount:2,hasVerifiedTerms:true,verifiedReceivableCents:500},
      {payableAging:{undated:200,notDue:17000},verifiedReceivableAging:{undated:500},receivableAging:{undated:700}},'¥5.00','¥172.00',false],
    [{},{payableAging:{d1_30:0},receivableAging:{undated:0}},'¥0.00','¥0.00',false]
  ]) {
    const h=briefHarness(),report={trend:[{period:'2026-11',netCents:0}],totals,...aging};
    h.api.analytics=async()=>report;h.rows[0].report=report;
    const before=JSON.stringify(report);
    await h.page.onShow();
    for(const archived of [false,true]) {
      if(archived)h.select(0);
      const v=h.page.data.brief;
      assert.equal(v.degraded,false);
      assert.equal(v.aging.receivableTotalText,ar);assert.equal(v.aging.payableTotalText,ap);
      assert.equal(/账龄合计/.test(v.aging.note),hasGap);
      if(totals.agreementReviewCount)assert.match(v.aging.note,/已核小计/);
      if(totals.payableOutstandingCents===17200)assert.equal(v.metrics.find(m=>m.key==='payable').value,'¥172.00');
    }
    assert.equal(JSON.stringify(report),before);assert.equal(h.writes,0);
  }
});

test('简报 C07 冻结续看：切后台和重试只按原编号和版本重读，显式返回再取实时',async()=>{
  const h=briefHarness();let live=0,reads=0;
  h.api.analytics=async()=>({trend:[{period:'2026-11',netCents:++live*1000}],totals:{}});
  h.api.snapshots=async()=>{reads++;return {period:'2026-11',snapshots:[...h.rows].reverse()}};
  await h.page.onShow();assert.equal(h.net(),'¥10.00');
  h.select(0);assert.equal(h.net(),'¥123.00');
  h.page.onHide();assert.equal(h.page.data.brief,null);
  await h.page.onShow();await h.page.retry();
  assert.equal(h.net(),'¥123.00');assert.equal(h.page.data.brief.mode,'frozen');
  assert.deepEqual([reads,live,h.writes],[3,1,0]);
  await h.page.showLive();assert.equal(h.net(),'¥20.00');
  await h.page.retry();assert.equal(h.net(),'¥30.00');assert.deepEqual([reads,live,h.writes],[5,3,0]);
});
test('简报 C07 冻结续看：断网、同编号换版本、同版本换编号、重复编号不借用另一版',async()=>{
  const h=briefHarness();await h.page.onShow();h.select(0);
  const source=h.api.snapshots;let live=0;
  h.api.analytics=async()=>{live++;throw Error('禁止回退')};
  const other={...h.rows[1],id:h.rows[0].id};
  for(const rows of [null,[],[other],[{...h.rows[1],version:1}],[h.rows[0],other]]) {
    h.api.snapshots=async()=>{if(!rows)throw Error('断网');return {period:'2026-11',snapshots:rows}};
    await h.page.retry();
    const v=h.page.data.brief;
    assert.equal(v.mode,'frozen');assert.equal(v.degraded,true);assert.match(v.modeText,/v1/);
    assert.match(v.degradedText,/重试|待核/);
    assert.equal(v.metrics.length,0);assert.equal(h.page.data.lastSuccess,'');
    h.page.archive();assert.equal(h.modal,undefined);
    h.api.snapshots=source;await h.page.retry();assert.equal(h.net(),'¥123.00');
  }
  assert.equal(live,0);assert.equal(h.writes,0);
});
test('简报 C07 冻结续看：同档迟到回复不覆盖新选择，原身份权限变化即清屏',async()=>{
  const h=briefHarness();await h.page.onShow();h.select(0);
  const source=h.api.snapshots;let resolve;
  h.api.snapshots=()=>new Promise(r=>{resolve=r});
  const old=h.page.retry();h.page.onHide();h.api.snapshots=source;
  await h.page.onShow();h.select(1);assert.equal(h.net(),'¥456.00');
  resolve({period:'2026-11',snapshots:[h.rows[0]]});await old;
  assert.equal(h.net(),'¥456.00');
  h.api.snapshots=async()=>{throw {statusCode:403}};
  await h.page.retry();assert.equal(h.page.data.brief,null);assert.match(h.page.data.error,/身份/);
  assert.equal(h.writes,0);
});
test('简报 C07 冻结续看：换公司即使有相同编号也不沿用上一主体，不在迟到时还原',async()=>{
  for(const during of [false,true]){
    const h=briefHarness();await h.page.onShow();h.select(0);
    let live=0,reads=0,resolve;
    h.api.analytics=async()=>{live++;throw Error('不能用实时替换原档')};
    h.api.snapshots=()=>{reads++;return new Promise(r=>{resolve=r})};
    if(during){
      const pending=h.page.retry();h.scope='org-2';
      resolve({period:'2026-11',snapshots:h.rows});await pending;
    } else {
      h.page.onHide();h.scope='org-2';
      const pending=h.page.onShow();
      if(resolve)resolve({period:'2026-11',snapshots:h.rows});
      await pending;
    }
    assert.equal(h.page.data.brief,null);assert.match(h.page.data.error,/身份/);
    assert.deepEqual([reads,live,h.writes],[during?1:0,0,0]);
  }
});

test('简报 C07 冻结续看：原归档写入失联，查看历史再返回不丢同月重试键',async()=>{
  const h=briefHarness();const keys=[];
  h.api.snapshot=async (period,note,key)=>{keys.push(key);throw Error('回执未到')};
  await h.page.onShow();
  h.page.archive();h.modal.success({confirm:true,content:'查看总计'});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(keys.length,1);assert.ok(keys[0]);
  h.select(0);await h.page.retry();await h.page.showLive();
  assert.equal(h.page.data.archiveRetry,true);
  h.page.retryArchive();h.modal.success({confirm:true});await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(keys,[keys[0],keys[0]]);
});
test('C07 归档门禁：实时成功不代表归档列表可用，空列表确认后才可首次归档',async()=>{
  const h=briefHarness(),period='2026-11';
  const row={id:'9981',version:1,asOf:'2026-11-30'};
  for(const invalid of [null,{period:'2026-10',snapshots:[]},{period,snapshots:null},
    {period,snapshots:[row,{...row,version:2}]},
    {period,snapshots:[{...row,asOf:'2026-10-31'}]},
    {period,snapshots:[{...row,asOf:'2026-11-29'}]},
    {period,snapshots:[{...row,period:'2026-10'}]}]){
    h.api.snapshots=async()=>{if(!invalid)throw Error('加载快照失败');return invalid};
    await h.page.retry();
    assert.equal(h.net(),'¥799.00');
    assert.equal(h.page.data.brief.archive.disabled,true);
    assert.match(h.page.data.brief.archive.reason,/列表.*(未|失败|核)/);
    h.page.archive();assert.equal(h.modal,undefined);assert.equal(h.writes,0);
  }
  h.api.snapshots=async()=>({period,snapshots:[]});
  await h.page.retry();h.page.archive();
  assert.match(h.page.data.brief.archive.label,/归档本月/);
  assert.match(h.modal.content,/首版/);
  assert.equal(h.writes,0);
});

test('C07 归档门禁：已经核实有快照时明确下一版本，新的读取使旧弹窗失效',async()=>{
  const h=briefHarness(),period='2026-11';await h.page.retry();
  h.page.archive();const prior=h.modal;
  assert.match(prior.content,/已有 v2/);
  assert.match(prior.content,/旧版本保留/);
  h.modal=undefined;
  let release;h.api.snapshots=()=>new Promise(resolve=>{release=resolve});
  const pending=h.page.retry();
  h.page.archive();assert.equal(h.modal,undefined);
  prior.success({confirm:true,content:'不能复用旧列表'});
  assert.equal(h.writes,0);
  release({period,snapshots:[]});await pending;
  prior.success({confirm:true,content:'不能复用已经被替代的读取'});
  assert.equal(h.writes,0);
  h.page.archive();const same=h.modal;
  h.scope='org-2';
  same.success({confirm:true,content:'不能跨公司'});
  assert.equal(h.writes,0);
});

test('C07 归档门禁：只允许显式重提原请求，不改备注和幂等键，不自动开新单',async()=>{
  const h=briefHarness(),attempts=[];
  h.api.snapshot=async (...args)=>{attempts.push(args);throw {code:-1,message:'回执未到'}};
  await h.page.retry();h.page.archive();
  h.modal.success({confirm:true,content:'原请求备注'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.page.data.archiveRetry,true);
  assert.equal(attempts.length,1);
  h.api.snapshots=async()=>{throw Error('列表未核实')};
  await h.page.retry();assert.equal(h.net(),'¥799.00');
  assert.equal(h.page.data.brief.archive.disabled,true);
  h.modal=undefined;h.page.archive();
  assert.equal(h.modal,undefined);
  assert.equal(attempts.length,1);
  h.page.retryArchive();assert.match(h.modal.content,/原请求/);
  h.modal.success({confirm:true,content:'绝不能改成这段新备注'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(attempts,[attempts[0],attempts[0]]);
  assert.equal(attempts[0][1],'原请求备注');
  h.version++;h.modal=undefined;h.page.retryArchive();
  assert.equal(h.modal,undefined);assert.equal(attempts.length,2);
});

test('C07 归档门禁：确定拒绝后必须重读，旧公司在途回执不污染新公司',async()=>{
  const h=briefHarness(),period='2026-11',calls=[];
  let reject;
  h.api.snapshot=async (...args)=>{calls.push(args);return new Promise((_resolve,no)=>{reject=no})};
  const submit=()=>{h.page.archive();h.modal.success({confirm:true,content:'核对留存'})};
  await h.page.retry();submit();
  reject({code:1116000002,message:'无修订'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.page.data.archiveRetry,false);
  assert.equal(h.page.data.brief.archive.disabled,true);
  assert.match(h.page.data.archiveError,/已有快照/);
  assert.equal(h.net(),'¥799.00');
  h.modal=undefined;h.page.archive();assert.equal(h.modal,undefined);
  await h.page.retry();submit();assert.notEqual(calls[0][2],calls[1][2]);
  h.scope='org-2';h.api.snapshots=async()=>({period,snapshots:[]});
  h.page.onHide();await h.page.onShow();
  assert.equal(h.page.data.archiveRetry,false);
  reject({code:-1,message:'旧组织网络超时'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.page.data.archiveBusy,false);assert.equal(h.page.data.archiveRetry,false);
  assert.equal(h.page.data.archiveError,'');assert.equal(h.page.data.brief.archive.disabled,false);
  h.modal=undefined;h.page.archive();assert.match(h.modal.content,/首版/);
  assert.equal(calls.length,2);
});

test('C07 未来月既不读取财务接口，也不能归档或跳到实时账本',async()=>{
  const h=briefHarness(),reads=[];
  h.api.analytics=async p=>{reads.push(['analytics',p]);return {trend:[{period:p,netCents:99900}],totals:{}}};
  h.api.snapshots=async p=>{reads.push(['snapshots',p]);return {period:p,snapshots:[]}};
  h.page.onLoad({period:'2027-01'});
  await h.page.onShow();
  assert.deepEqual(reads,[]);
  assert.equal(h.page.data.period,'2027-01');assert.equal(h.page.data.brief,null);
  assert.match(h.page.data.error,/尚未开始/);
  h.page.archive();h.page.cashLedger();assert.equal(h.modal,undefined);
  await h.page.month({detail:{value:'2026-12'}});
  assert.equal(h.page.data.period,'2026-12');assert.equal(h.net(),'¥999.00');
  await h.page.month({detail:{value:'2027-02'}});
  assert.equal(h.page.data.brief,null);assert.deepEqual(reads,[['analytics','2026-12'],['snapshots','2026-12']]);
});
test('C07 待核计数损坏既不能伪装为零，也不能借用整店余额',async()=>{
  const period='2026-11';
  for (const count of ['',false,[],[2],null,'坏值',-1,1.1,'9007199254740993']) {
    const h=briefHarness(),payload={trend:[{period,netCents:300}],totals:{agreementReviewCount:count,hasVerifiedTerms:false,receivableCents:0}};
    h.api.analytics=async()=>payload;h.rows[0].report=JSON.stringify(payload);
    await h.page.onShow();assert.equal(h.page.data.brief.degraded,true,JSON.stringify(count));
    assert.equal(h.page.data.lastSuccess,'');
    h.select(0);assert.equal(h.page.data.brief.degraded,true,JSON.stringify(count));
    assert.equal(h.page.data.brief.metrics.length,0);
  }
  const h=briefHarness(),payload={trend:[{period,netCents:300}],totals:{agreementReviewCount:2,hasVerifiedTerms:true,verifiedReceivableCents:0}};
  h.rows[0].report=JSON.stringify(payload);await h.page.onShow();h.select(0);
  const partial=h.page.data.brief.metrics.find(row=>row.key==='receivable');
  assert.equal(partial.value,'¥0.00');assert.match(partial.sub,/已核小计.*待核 2 期/);
});

test('已作废的原核算独立只读提醒，不占可办理数量，打开原单/原账不能确认；迟到旧门店行不导航', async()=>{
 const env=await setup(), deskPath='/pages/admin/finance-desk/index';
 await env.runtime.callWxMethod('navigateTo',{url:deskPath});await flush();
 let home=getCurrentPages().at(-1);const convert=require('../miniprogram/utils/platform-todos').rowOf;
 const valid=convert({key:'fr-project-accounting-review:'+project,actionable:true,title:'复核原账',status:'变动',appPath:pagePath+'?projectId='+project});
 const warning=convert({key:'fr-project-accounting-review:hold:'+project,actionable:false,title:'合同已作废 · 甲项目',status:'仅查看已确认原单',appPath:pagePath+'?projectId='+project+'&reviewNotice=1'});
 home.setData({view:'desk',platformApiMode:true,deskHome:{metrics:[{},{},{},{}]},platformTodos:{status:'ready',rows:[valid,warning]}});
 home.syncPlatformTasks();
 assert.equal(home.data.deskHome.taskCount,1);assert.deepEqual(home.data.deskHome.tasks.map(r=>r.key),[valid.key]);
 assert.deepEqual(home.data.deskHome.accountingNotices.map(r=>r.key),[warning.key]);
 home.setData({view:'tasks'});home.syncPlatformTasks();assert.equal(home.data.rows.length,1);assert.equal(home.data.accountingNotices.length,1);
 const before=env.requests.filter(x=>x.route===base).length;
 home.openAccountingNotice({currentTarget:{dataset:{key:'fr-project-accounting-review:hold:99'}}});await flush();
 assert.equal(env.requests.filter(x=>x.route===base).length,before);
 const other={...env.post,postId:'43',orgId:'32'};auth.savePosts([env.post,other]);auth.switchPost('43');
 home.openAccountingNotice({currentTarget:{dataset:{key:warning.key}}});await flush();assert.equal(getCurrentPages().at(-1),home);
 auth.switchPost('42');home.openAccountingNotice({currentTarget:{dataset:{key:warning.key}}});await flush();assert.equal(getCurrentPages().at(-1),home);
 // Even after switching back, only a newly loaded page and freshly read task may open the original.
 await env.runtime.callWxMethod('navigateTo',{url:deskPath});await flush();home=getCurrentPages().at(-1);
 home.setData({platformApiMode:true,platformTodos:{status:'ready',rows:[warning]}});
 env.current=fixture({state:'STALE',canConfirm:false,reviewHoldReason:'合同已作废',latestSnapshot:snapshot(fixture()),version:1,ready:false});
 home.openAccountingNotice({currentTarget:{dataset:{key:warning.key}}});await flush();
 const target=getCurrentPages().at(-1);assert.equal(target.route,pagePath.slice(1));assert.equal(target.projectId,project);
 assert.match(env.text(target),/合同已作废.*仅查看/);assert.equal(target.data.row.canConfirm,false);
 env.current=fixture({state:'STALE',canConfirm:true,ready:true});await target.load();env.fill(target);await target.submit();
 assert.equal(target.data.row.canConfirm,false);assert.equal(env.posts().length,0);
 await target.ledger();await flush();const ledger=getCurrentPages().at(-1);
 assert.equal(ledger.data.projectLedgerReadOnly,true);assert.equal(ledger.id,project);
});

test('财务真实页面请求独立核算提醒，合同作废原单展示一条提醒、零条待办',async()=>{
 const env=await setup(),key='fr-project-accounting-review:hold:'+project;
 const notice={key,actionable:false,title:'合同已作废 · 甲项目',status:'仅查看已确认原单',appPath:pagePath+'?projectId='+project+'&reviewNotice=1'};
 env.handler=(url,req)=>url==='/platform/todos'?{items:req.data?.accountingNotices==='1'?[notice]:[],actionableCount:0,failedDomains:[]}:undefined;
 await env.runtime.callWxMethod('navigateTo',{url:'/pages/admin/finance-desk/index?view=tasks'});await flush();
 const page=getCurrentPages().at(-1);await page.loadFinanceTasks(true);await flush();
 const calls=env.requests.filter(x=>x.route==='/platform/todos');
 assert.ok(calls.length>0);assert.ok(calls.every(x=>x.request.data?.accountingNotices==='1'));
 assert.deepEqual(page.data.platformTodos.rows.map(x=>x.key),[key]);assert.equal(page.data.platformTodos.count,0);
 // This Page fixture applies setData synchronously without the WeChat completion callback.
 page.syncPlatformTasks();
 assert.deepEqual(page.data.rows,[]);assert.deepEqual(page.data.accountingNotices.map(x=>x.key),[key]);
});

test('总部财务不请求门店项目核算提醒，仍使用原待办读取方式',async()=>{
 const env=await setup('finance','headquarters');
 env.handler=url=>url==='/platform/todos'?{items:[],actionableCount:0,failedDomains:[]}:undefined;
 await env.runtime.callWxMethod('navigateTo',{url:'/pages/admin/finance-desk/index?view=tasks'});await flush();
 const page=getCurrentPages().at(-1);await page.loadFinanceTasks(true);await flush();
 const reads=env.requests.filter(x=>x.route==='/platform/todos');assert.ok(reads.length);assert.ok(reads.every(x=>!x.request.data?.accountingNotices));
});
