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
      : Promise.resolve({ line, reportType: type, periodKey: '2026-W52', healthStatus: 'GREEN', summaryText: '周报数据', highlights: [] })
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
