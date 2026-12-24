const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WR = require('../miniprogram/utils/work-reports');
const WRPage = require('../miniprogram/utils/work-reports-page');
const http = require('../miniprogram/api/http');
const auth = require('../miniprogram/api/auth');

const mockStorage = new Map();
global.wx = {
  getStorageSync: k => mockStorage.get(k),
  setStorageSync: (k, v) => mockStorage.set(k, v),
  removeStorageSync: k => mockStorage.delete(k)
};

function makePage(initData = {}) {
  const page = { data: { ...initData } };
  page.setData = patch => Object.assign(page.data, patch);
  return page;
}

test('权限矩阵严格隔离三线报告与老板汇总', () => {
  const store = roleCode => ({ tenantId: '1', orgId: '10', postId: 'p-' + roleCode, orgType: 'store', roleCode });
  const hq = roleCode => ({ tenantId: '1', orgId: '1', postId: 'hq-' + roleCode, orgType: 'headquarters', roleCode });

  assert.equal(WR.canReadLine(store('sales'), 'BIZ'), true);
  assert.equal(WR.canReadLine(store('sales'), 'ENG'), false);
  assert.equal(WR.canReadLine(store('sales'), 'FIN'), false);
  assert.equal(WR.canReadOverview(store('sales')), false);

  assert.equal(WR.canReadLine(store('engineer'), 'ENG'), true);
  assert.equal(WR.canReadLine(store('project-manager'), 'ENG'), true);
  assert.equal(WR.canReadLine(store('engineer'), 'BIZ'), false);

  assert.equal(WR.canReadLine(store('finance-lead'), 'FIN'), true);
  assert.equal(WR.canReadLine(store('finance'), 'FIN'), true);
  assert.equal(WR.canReadOverview(store('finance-lead')), false);

  assert.equal(WR.canReadOverview(store('boss')), true);
  assert.equal(WR.canReadOverview(store('owner')), true);
  assert.equal(WR.canReadLine(store('boss'), 'BIZ'), true);
  assert.equal(WR.canReadLine(store('boss'), 'ENG'), true);
  assert.equal(WR.canReadLine(store('boss'), 'FIN'), true);

  assert.equal(WR.canReadLine(hq('boss'), 'BIZ'), false);
  assert.equal(WR.canReadOverview(hq('boss')), false);
  assert.equal(WR.canReadLine(null, 'BIZ'), false);
});

test('周期键与展示标签按北京时间生成', () => {
  assert.equal(WR.defaultPeriodKey('DAILY', '2026-12-21'), '2026-12-21');
  assert.equal(WR.defaultPeriodKey('WEEKLY', '2026-12-21'), '2026-W52');
  assert.equal(WR.defaultPeriodKey('MONTHLY', '2026-12-21'), '2026-12');
  assert.equal(WR.periodLabel('DAILY', '2026-12-21'), '12月21日');
  assert.equal(WR.periodLabel('WEEKLY', '2026-W52'), '2026年 第52周');
  assert.equal(WR.periodLabel('MONTHLY', '2026-12'), '2026年12月');
});

test('金额格式化保留字符串分精度且 null 不误渲染为 0', () => {
  const money = WR.formatMetric({ key: 'signed', label: '今日签约', total: 1, centsExact: '36800000', unit: '元', known: true, deltaText: '↑18%' });
  assert.equal(money.value, '36.8');
  assert.equal(money.unit, '万');
  assert.equal(money.deltaTone, 'up');

  const unknown = WR.formatMetric({ key: 'signed', label: '今日签约', total: 0, centsExact: null, unit: '元', known: false });
  assert.equal(unknown.value, '—');
  assert.equal(unknown.unit, '');

  const negative = WR.formatMetric({ key: 'net', label: '收支净额', total: 2, centsExact: '-4300000', unit: '元', known: true });
  assert.equal(negative.value, '-4.3');
  assert.equal(negative.unit, '万');
});

test('UTC Z 时间戳按北京时间显示，safeTargetUrl 拒绝路径穿越与非法地址', () => {
  assert.equal(WR.formatHHMMShanghai('2026-12-21T10:00:02Z'), '18:00');
  assert.equal(WR.formatHHMMShanghai('2026-12-21T18:30:00+08:00'), '18:30');
  assert.equal(WR.safeTargetUrl({ targetUrl: '/pages/../secret' }, 'BIZ'), '');
  assert.equal(WR.safeTargetUrl({ targetUrl: 'https://evil.example/a' }, 'BIZ'), '');
  assert.equal(WR.safeTargetUrl({ targetUrl: '/pages/customers/index?focus=due' }, 'BIZ'), '/pages/customers/index?focus=due');
});

test('normalizeCard 拒绝错线/错周期/空数组并输出模板标签', () => {
  assert.equal(WR.normalizeCard([], { line: 'BIZ', reportType: 'DAILY' }), null);
  assert.equal(WR.normalizeCard({ line: 'ENG', reportType: 'DAILY', highlights: [] }, { line: 'BIZ', reportType: 'DAILY' }), null);
  const card = WR.normalizeCard({
    id: '1870421889012345678',
    line: 'BIZ',
    reportType: 'DAILY',
    periodKey: '2026-12-21',
    version: 1,
    status: 'GENERATED',
    healthStatus: 'AMBER',
    summarySource: 'TEMPLATE',
    summaryText: '今日新增 5 人、签约 1 单。',
    generatedAt: '2026-12-21T18:00:02+08:00',
    highlights: [{ key: 'newCustomers', label: '新增客户', total: 5, unit: '人', known: true }],
    topAlert: { severity: 'RED', text: '逾期跟进 2 人', targetUrl: '/pages/customers/index?focus=due' },
    pushReceipt: { visible: true, statusText: '已推送老板工作台 · 老板已阅', bossRead: true }
  }, { line: 'BIZ', reportType: 'DAILY', periodKey: '2026-12-21' });
  assert.ok(card);
  assert.equal(card.summaryTag, '摘要');
  assert.equal(card.badge.text, '18:00 已生成');
  assert.equal(card.detailUrl, '/pages/admin/work-reports/index?line=BIZ&type=DAILY&period=2026-12-21&id=1870421889012345678');
});

test('normalizeOverview 与 normalizeDetail 保留三线顺序与缺失占位', () => {
  const overview = WR.normalizeOverview({
    reportType: 'DAILY',
    periodKey: '2026-12-21',
    mergedAt: '2026-12-21T19:05:00+08:00',
    lines: [{ line: 'FIN', reportId: '99', healthStatus: 'RED', generatedAt: '2026-12-21T19:00:00+08:00', ownerName: '罗财务', metrics: [], alertText: '逾期待收 12 万' }]
  }, { reportType: 'DAILY', periodKey: '2026-12-21' });
  assert.deepEqual(overview.lines.map(l => l.line), ['BIZ', 'ENG', 'FIN']);
  assert.equal(overview.lines[0].ready, false);
  assert.equal(overview.lines[0].hasMetrics, false);
  assert.equal(overview.lines[2].ready, true);
  assert.equal(overview.lines[2].cardTone, 'alert');

  const detail = WR.normalizeDetail({
    id: '101', line: 'ENG', reportType: 'WEEKLY', periodKey: '2026-W52', version: 2,
    healthStatus: 'AMBER', summaryText: '在建 8 个', metrics: [],
    sections: [{ key: 'nodes', title: '逾期节点', kind: 'list', rows: [{ key: 'n1', label: '基础验收', secondary: '原因：缺料', value: '逾期 2 天', sourceType: 'node', sourceId: '12', projectId: '3' }] }],
    alerts: [], versions: [{ id: '100', version: 1, isLatest: false }, { id: '101', version: 2, isLatest: true }]
  }, { line: 'ENG', reportType: 'WEEKLY', periodKey: '2026-W52' });
  assert.equal(detail.sections[0].rows[0].url, '/pages/build/record/index?id=3&view=node&nodeId=12');
  assert.equal(detail.sections[0].isEmpty, false);
  assert.equal(detail.versions.length, 2);
});

test('并发切换标签与 404/403 降级不会串台或误报为 0', async () => {
  const post = { tenantId: '1', orgId: '10', postId: 'p1', orgType: 'store', roleCode: 'sales-lead' };
  auth.saveLogin({ accessToken: 'tok-test', userId: 'u1' });
  auth.savePosts([post]);
  auth.switchPost(post.postId);

  const page = makePage();
  WRPage.init(page, 'bizReport', 'BIZ');
  let resolveDaily;
  const api = {
    card: (line, type) => type === 'DAILY'
      ? new Promise(r => { resolveDaily = r; })
      : Promise.resolve({ line, reportType: type, periodKey: WR.defaultPeriodKey(type), healthStatus: 'GREEN', summaryText: '周报数据', highlights: [] })
  };
  const p1 = WRPage.load(page, { key: 'bizReport', line: 'BIZ', reportType: 'DAILY', api });
  const p2 = WRPage.load(page, { key: 'bizReport', line: 'BIZ', reportType: 'WEEKLY', api });
  await p2;
  resolveDaily({ line: 'BIZ', reportType: 'DAILY', periodKey: '2026-12-21', healthStatus: 'RED', summaryText: '过期日报', highlights: [] });
  await p1;
  assert.equal(page.data.bizReport.reportType, 'WEEKLY');
  assert.equal(page.data.bizReport.card.summaryText, '周报数据');

  await WRPage.load(page, { key: 'bizReport', line: 'BIZ', reportType: 'MONTHLY', api: { card: () => Promise.reject({ statusCode: 404 }) } });
  assert.equal(page.data.bizReport.status, 'unavailable');
  assert.equal(page.data.bizReport.card, null);

  await WRPage.load(page, { key: 'bizReport', line: 'BIZ', reportType: 'DAILY', api: { card: () => Promise.reject({ statusCode: 403 }) } });
  assert.equal(page.data.bizReport.status, 'idle');
  assert.equal(page.data.bizReport.card, null);
});

test('Phase 1 页面与组件不包含 AI 摘要与补录说明交互', () => {
  const files = [
    'miniprogram/components/work-report-card/index.wxml',
    'miniprogram/pages/admin/components/owner-report-board/index.wxml',
    'miniprogram/pages/admin/work-reports/index.wxml'
  ];
  for (const f of files) {
    const content = fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');
    assert.equal(/AI摘要|AI 摘要|补录说明|<textarea|<input/.test(content), false, f + ' 不应包含 AI 摘要或补录输入');
  }
  assert.ok(http);
});

test('工程风险条和节点明细兼容已存旧地址，新版正式开工保留专用入口', () => {
  const projectId = '9134567890123456700', nodeId = '8134567890123456700';
  const raw = '/pages/build/project/index?id=' + projectId;
  const target = '/pages/build/record/index?id=' + projectId + '&view=node&nodeId=' + nodeId;
  const alert = { sourceType: 'node', sourceId: nodeId, targetUrl: raw, text: '逾期' };
  const detail = WR.normalizeDetail({
    line: 'ENG', reportType: 'DAILY', alerts: [alert],
    sections: [{ key: 'overdue', rows: [{ key: nodeId, projectId, url: raw }] }]
  });
  assert.equal(detail.alerts[0].url, target);
  assert.equal(detail.sections[0].rows[0].url, target);
  assert.equal(WR.normalizeCard({ line:'ENG', reportType:'DAILY', highlights:[], topAlert:alert }).topAlert.url, target);
  const start = '/pages/build/record/index?id=' + projectId + '&view=start';
  assert.equal(WR.safeTargetUrl({...alert, targetUrl: start, projectId}, 'ENG'), start);
  assert.equal(WR.safeTargetUrl({...alert, projectId:'2'}, 'ENG'), '');
  assert.equal(WR.safeTargetUrl({url:'https://evil.example'}, 'ENG'), '');
});

test('老板财务异常使用只读逾期待收、待报销和资金概况，财务岗位仍能进入原操作页', () => {
  const alerts = ['overdueDue', 'reimbursements', 'unassigned'].map(sourceId => ({
    sourceId, targetUrl:'/pages/admin/finance-desk/index?view=flows&tab=ledger'
  }));
  const raw = {line:'FIN', reportType:'DAILY', alerts};
  for (const roleCode of ['boss','owner']) {
    const post = {orgType:'store',roleCode};
    const [due, reimburse, unassigned] = WR.normalizeDetail(raw, {post}).alerts;
    assert.match(due.url, /^\/pages\/home-metrics\/index\?role=owner&metric=dueReceipt&period=\d{4}-\d{2}&overdue=1$/);
    assert.match(reimburse.url, /^\/pages\/home-metrics\/index\?role=owner&metric=reimbursements&/);
    assert.match(unassigned.url, /^\/pages\/admin\/cash-ledger\/index\?period=\d{4}-\d{2}/);
    assert.match(unassigned.subtitle, /按月/);
    assert.equal(WR.normalizeCard({...raw, highlights:[], topAlert:{...alerts[0],text:'逾期'}}, {post}).topAlert.url, due.url);
  }
  assert.equal(WR.normalizeDetail(raw, {post:{orgType:'store',roleCode:'finance'}}).alerts[0].url,alerts[0].targetUrl);
});

const reports = require('../miniprogram/api/franchise/reports');
const tick = () => new Promise(resolve => setImmediate(resolve));
function loginReportPost(roleCode) {
  const post = { tenantId:'1', orgId:'10', postId:'p-' + roleCode, orgType:'store', roleCode };
  auth.saveLogin({ accessToken:'tok-report', userId:'u1' });
  auth.savePosts([post]);
  auth.switchPost(post.postId);
}
function detailPage(options) {
  const previous = global.Page;
  let page;
  global.Page = definition => { page = {...definition, ...makePage(definition.data)}; };
  const file = require.resolve('../miniprogram/pages/admin/work-reports/index');
  delete require.cache[file];
  try { require(file); } finally { global.Page = previous; }
  page.onLoad(options);
  return page;
}

test('主管详情在本期尚未生成时保留本期和所选历史日期，能切回实时报告', async t => {
  loginReportPost('sales-lead');
  t.mock.method(reports, 'detail', async (line, reportType, periodKey) => ({line, reportType, periodKey, status:'LIVE'}));
  for (const type of ['DAILY','WEEKLY','MONTHLY']) {
    const latest = WR.defaultPeriodKey(type);
    const past = WR.defaultPeriodKey(type, '2020-01-01');
    const older = WR.defaultPeriodKey(type, '2019-01-01');
    const periods = t.mock.method(reports, 'periods', async () => [{periodKey:past}]);
    const page = detailPage({line:'BIZ', type});
    page.onShow();
    await tick();
    const selected = () => page.data.periods[page.data.periodIndex].key;
    assert.equal(selected(), latest);
    page.pickPeriod({detail:{value:1}});
    await tick();
    assert.equal(selected(), past);
    assert.equal(page.data.detail.periodKey, past);
    page.pickPeriod({detail:{value:0}});
    await tick();
    assert.equal(page.data.detail.periodKey, latest);
    const historical = detailPage({line:'BIZ', type, period:older});
    historical.onShow();
    await tick();
    assert.equal(historical.data.periods[historical.data.periodIndex].key, older);
    periods.mock.restore();
  }
});

test('没有归档列表时，历史周报加载和刷新后日历保留所选日期，同周换日不重复请求', async t => {
  loginReportPost('sales-lead');
  t.mock.method(reports, 'periods', async () => []);
  const detail = t.mock.method(reports, 'detail', async (line, reportType, periodKey) => ({line, reportType, periodKey}));
  const page = detailPage({line:'BIZ', type:'WEEKLY', period:'2020-W52'});
  page.onShow();
  await tick();
  page.pickDate({detail:{value:'2021-01-01'}});
  await tick();
  assert.equal(page.data.periods.length, 0);
  assert.equal(page.data.detail.periodKey, '2020-W53');
  assert.equal(page.data.pickerDate, '2021-01-01');
  page.pickDate({detail:{value:'2021-01-03'}});
  assert.equal(page.data.pickerDate, '2021-01-03');
  assert.equal(detail.mock.callCount(), 2);
  page.retry();
  await tick();
  assert.equal(page.data.pickerDate, '2021-01-03');
  assert.equal(page.data.detail.periodKey, '2020-W53');
});

test('从历史周报链接进入且归档列表不可用时，日历定位到该周周一', async t => {
  loginReportPost('sales-lead');
  t.mock.method(reports, 'periods', async () => { throw Error('列表不可用'); });
  t.mock.method(reports, 'detail', async (line, reportType, periodKey) => ({line, reportType, periodKey}));
  const page = detailPage({line:'BIZ', type:'WEEKLY', period:'2020-W01'});
  page.onShow();
  await tick();
  assert.equal(page.data.pickerDate, '2019-12-30');
  assert.equal(page.data.detail.periodKey, '2020-W01');
});

test('老板详情刷新补传失败回执，成功后相同版本不重报，切岗不沿用旧快照和周期', async t => {
  loginReportPost('boss');
  const key = WR.defaultPeriodKey('DAILY');
  const raw = {line:'BIZ',reportType:'DAILY',periodKey:key};
  t.mock.method(reports, 'periods', async () => [{periodKey:'2020-01-01'}]);
  const get = t.mock.method(reports, 'getById', async id => ({...raw,id,status:'GENERATED'}));
  t.mock.method(reports, 'detail', async () => ({...raw,status:'LIVE'}));
  let count = 0;
  t.mock.method(reports, 'markRead', async () => { if (++count === 1) throw Error('offline'); });
  const page = detailPage({line:'BIZ',type:'DAILY',id:'77'});
  page.onShow();
  await tick();
  assert.equal(count, 1);
  assert.match(page.data.receiptError, /已读/);
  page.retry();
  await tick();
  assert.equal(count, 2);
  assert.equal(page.data.receiptError, '');
  page.retry();
  await tick();
  assert.equal(count, 2);
  page.onHide();
  loginReportPost('sales');
  page.onShow();
  assert.equal(page.data.detail, null);
  assert.deepEqual(page.data.periods, []);
  await tick();
  assert.equal(get.mock.callCount(), 3);
  assert.equal(page.data.detail.statusText, '实时预览 · 未归档');
});

test('实时报告和混合汇总不显示已推送或快照，完整汇总仍有合稿时间', () => {
  const generatedAt = '2026-12-21T10:00:00Z';
  const raw = {line:'BIZ',reportType:'DAILY',status:'LIVE',generatedAt,highlights:[]};
  assert.equal(WR.normalizeCard(raw).badge.text,'实时预览');
  assert.equal(WR.normalizeDetail(raw).statusText, '实时预览 · 未归档');
  const lines = ['BIZ','ENG','FIN'].map((line,i) => ({line,generatedAt,status:'GENERATED',reportId:String(i+1)}));
  const merged = {reportType:'DAILY',mergedAt:'2026-12-21T19:05:00+08:00',lines};
  assert.equal(WR.normalizeOverview(merged).mergedText, '12-21 19:05');
  const partial = WR.normalizeOverview({...merged,lines:[raw,...lines.slice(1)]});
  assert.equal(partial.mergedText, '');
  assert.equal(partial.complete, false);
  assert.match(partial.lines[0].metaText, /实时预览/);
  assert.doesNotMatch(partial.lines[0].metaText, /推送|已生成/);
  assert.match(partial.lines[1].metaText, /18:00/);
  assert.equal(WR.normalizeOverview({...merged,complete:false}).complete, false);
  assert.equal(WR.normalizeDetail({...raw,status:'GENERATED',line:'ENG'}, {line:'BIZ'}), null);
});

test('同周期刷新失败保留旧数据，跨日周月失败必须移除上期内容和链接', async t => {
  loginReportPost('owner');
  const now = t.mock.method(Date, 'now', () => Date.parse('2027-01-31T23:59:59+08:00'));
  for (const mode of ['overview','card']) for (const reportType of ['DAILY','WEEKLY','MONTHLY']) {
    now.mock.mockImplementation(() => Date.parse('2027-01-31T23:59:59+08:00'));
    const page = makePage(), key='report', line='BIZ';
    const oldKey=WR.defaultPeriodKey(reportType);
    const options = {key,line,mode,reportType,api:{[mode]:async()=>({line,reportType,periodKey:oldKey,highlights:[],lines:[{line}]})}};
    await WRPage.load(page,options);
    options.api[mode]=async()=>{throw Error('offline');};
    await WRPage.load(page,options);
    assert.equal(page.data.report.status,'stale');
    assert.ok(page.data.report[mode]);
    now.mock.mockImplementation(() => Date.parse('2027-02-01T00:00:01+08:00'));
    await WRPage.load(page,options);
    assert.notEqual(page.data.report.periodKey, oldKey);
    assert.equal(page.data.report[mode],null);
    assert.equal(page.data.report.status,'error');
  }
});

test('同岗位变更团队后，断网不保留原团队卡片，详情不复用原快照编号', async t => {
  loginReportPost('sales-lead');
  const post = {...auth.currentApiPost(), teamId:'100'};
  t.mock.method(auth, 'currentApiPost', () => post);
  const raw = {id:'93',line:'BIZ',reportType:'DAILY',periodKey:WR.defaultPeriodKey('DAILY'),highlights:[]};
  const page = makePage();
  const options = {key:'report', line:'BIZ', api:{card:async()=>raw}};
  await WRPage.load(page, options);
  assert.equal(page.data.report.card.id, '93');
  t.mock.method(reports, 'periods', async () => [raw.periodKey]);
  const get = t.mock.method(reports, 'getById', async () => raw);
  t.mock.method(reports, 'detail', async () => ({...raw, id:null, status:'LIVE'}));
  const detail = detailPage({line:'BIZ', id:'93'});
  detail.onShow();
  await tick();
  detail.onHide();
  post.teamId='101';
  options.api.card = async () => { throw Error('offline'); };
  await WRPage.load(page, options);
  assert.equal(page.data.report.card, null);
  detail.onShow();
  assert.equal(detail.data.detail, null);
  assert.equal(detail.data.reportId, '');
  await tick();
  assert.equal(get.mock.callCount(), 1);
  assert.match(detail.data.detail.statusText, /实时/);
});

test('三线报告呈现新增指标和时间口径，待核实账龄不显示为无记录，笔数不冒充金额', () => {
  const { render } = require('./role-page-runtime.cjs');
  const file = path.resolve(__dirname, '../miniprogram/pages/admin/work-reports/index.wxml');
  const nodeText = node => String(node.text ?? '') + node.children.map(nodeText).join('');
  const display = raw => {
    const detail = WR.normalizeDetail({reportType:'MONTHLY', periodKey:'2026-11', ...raw});
    return render(file, {status:'ready',detail,periods:[],tabs:WR.TYPE_TABS}).map(nodeText).join('');
  };
  const biz = display({line:'BIZ',sections:[{key:'steps',kind:'table',title:'八步跟进分布',
    note:'按生成时存量',rows:[{label:'客户邀约',value:3}]}]});
  for (const label of ['八步跟进分布','按生成时存量','客户邀约','3']) assert.ok(biz.includes(label));
  const eng = display({line:'ENG',cutoffNote:'按计划结束日计算',metrics:[
    {key:'projectDue',label:'到期未收',unit:'元',known:true,centsExact:'78900'},
    {key:'materialPayableReview',label:'材料取消待核实',unit:'元',known:true,total:2,centsExact:'8000',caption:'2 笔待核实 · 未付余额'}]});
  for (const label of ['到期未收','789元','材料取消待核实','80元','2 笔待核实 · 未付余额','按计划结束日计算']) assert.ok(eng.includes(label),label);
  const fin = display({line:'FIN',metrics:[{key:'overdueDue',label:'逾期待收',unit:'元',known:true,total:3,centsExact:null}],
    sections:[{key:'payableAging',kind:'table',title:'应付账龄分布',note:'历史期次待核实，暂不展示合计',rows:[]}]});
  assert.match(fin, /应付账龄分布/);
  assert.match(fin, /历史期次待核实/);
  assert.doesNotMatch(fin, /本周期暂无记录|3元/);
  assert.match(fin, /—/);
});
