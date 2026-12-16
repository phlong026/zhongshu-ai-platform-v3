const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../role-page-runtime.cjs');
const auth = require('../../miniprogram/api/auth');

const scope = { brandId: null, period: '2026-10', asOf: '2026-11-01', dateFrom: '2026-10-01', dateTo: '2026-10-31', brandCount: 2, franchiseCount: 3 };
const points = [5, 6, 7, 8, 9, 10].map((month, i) => ({ period: '2026-' + String(month).padStart(2, '0'), value: i }));
const response = { readOnly: true, scope, business: { newCustomers: 5, signedContracts: 2, signedFranchiseCount: 1, signedAmountCents: '9007199254740999300', signedContractsMoM: null, newCustomersMoM: 12.5 },
  platform: { usedFranchiseCount: null, coverageRate: null }, trends: { newCustomers: points, usedFranchises: points.map(p => ({ ...p, value: null })) },
  engineering: { building: 3, started: 0, completed: null }, franchisePreview: [{ companyId: '9007199254740999123', name: '甲店', newCustomers: 5, signedContracts: 2, signedAmountCents: '12345', usedServices: ['AI_COPY'] }] };
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
function send(request, data, code = 0) { request.success({ statusCode: 200, data: { code, data } }); }
async function setup(roleCode = 'hq-admin') {
  const runtime = await connect({ lifecycles: true });
  const post = { postId: '42', userId: '701', tenantId: '1', orgId: '7', orgType: 'headquarters', roleCode };
  auth.saveLogin({ accessToken: 'test-hq', userId: '701' }); auth.savePosts([post]); auth.switchPost('42');
  const context = { headquartersOrgId: post.orgId, ...post, readOnly: true, companies: [], brands: [{ id: '8', name: '品牌甲' }] };
  const dashboards = [];
  wx.request = request => {
    if (request.url.endsWith('/platform/headquarters/dashboard')) dashboards.push(request);
    else setImmediate(() => send(request, context));
    return {};
  };
  await runtime.callWxMethod('reLaunch', { url: '/pages/headquarters/workbench' }); await flush();
  return { page: getCurrentPages().at(-1), dashboards, post };
}
test('六项指标、两种趋势与真实门店ID保留零值、未知值和大额精度', async () => {
  const { page, dashboards } = await setup();
  send(dashboards[0], response); await flush();
  assert.equal(page.data.view.metrics.length, 6);
  assert.equal(page.data.view.metrics[1].value, '—');
  assert.equal(page.data.view.metrics[5].value.replaceAll(',', ''), '9007199254740.9993');
  assert.equal(page.data.view.engineering[1].value, '0');
  assert.equal(page.data.view.engineering[2].value, '—');
  assert.equal(page.data.points[0].value, 0);
  page.selectTrend({ currentTarget: { dataset: { key: 'usedFranchises' } } });
  assert.equal(page.data.points[0].value, null);
  const paths = [];
  wx.navigateTo = ({ url }) => paths.push(url);
  page.openStore({ currentTarget: { dataset: { index: 0 } } });
  assert.match(paths[0], /franchise-detail\?.*companyId=9007199254740999123/);
  assert.match(paths[0], /period=2026-10/);
});
test('品牌切换使旧响应失效，离页后不会展示返回的旧门店', async () => {
  const { page, dashboards } = await setup();
  page.selectBrand({ detail: { value: 1 } }); await flush();
  assert.equal(dashboards[1].data.brandId, '8');
  send(dashboards[1], { ...response, scope: { ...scope, brandId: '8' } }); await flush();
  send(dashboards[0], response); await flush();
  assert.equal(page.data.brandName, '品牌甲');
  page.onHide();
  assert.equal(page.data.view, null);
});
test('总部财务不能通过页面地址发起经营查询', async () => {
  const { page, dashboards } = await setup('finance');
  assert.equal(page.data.view, null);
  assert.equal(dashboards.length, 0);
  assert.ok(page.data.error);
});
test('身份撤回拒绝仍在途的成功回包，错误可重新读取', async () => {
  const { page, dashboards } = await setup();
  send(dashboards[0], null, 500); await flush();
  assert.ok(page.data.error);
  page.reload(); await flush();
  page.selectBrand({ detail: { value: 1 } }); await flush();
  send(dashboards[1], null, 403); await flush();
  send(dashboards[2], { ...response, scope: { ...scope, brandId: '8' } }); await flush();
  assert.equal(page.data.view, null);
  assert.equal(page.data.ready, false);
});

test('本期使用卡及品牌筛选带入加盟商列表', async () => {
  const { page, dashboards } = await setup();
  page.selectBrand({ detail: { value: 1 } }); await flush();
  send(dashboards[1], { ...response, scope: { ...scope, brandId: '8' } }); await flush();
  const paths = [];
  wx.navigateTo = ({ url }) => paths.push(url);
  page.openList({ currentTarget: { dataset: { key: 'used' } } });
  assert.equal(paths[0], '/pages/headquarters/franchises?brandId=8&period=2026-10&usageStatus=USED');
});

test('工程实绩缺项时提示正数只覆盖已核实记录，完整数据不显示提示', async () => {
  const { page, dashboards } = await setup();
  send(dashboards[0], { ...response, dataQuality: { unverifiedStartFacts: 2, unverifiedCompletionFacts: 0 } }); await flush();
  assert.equal(page.data.view.partialEngineering, true);
  assert.equal(page.data.view.engineering[0].value, '3');
  page.reload(); await flush();
  send(dashboards[1], { ...response, dataQuality: { unverifiedStartFacts: 0, unverifiedCompletionFacts: 0 } }); await flush();
  assert.equal(page.data.view.partialEngineering, false);
});

test('工作台月份弹层按后端截止月限制，跨年确认后查询所选年月', async () => {
  const {page, dashboards} = await setup();
  send(dashboards[0], {...response, scope:{...scope, period:'2026-11'}}); await flush();
  const {historical, done, returnToLatest} = require('./month-sheet.cjs').openPageSheet(page, 'workbench', '2026-11');
  assert.equal(dashboards[1].data.period,historical);
  send(dashboards[1], {...response, scope:{...scope, period:historical}}); await done;
  assert.equal(page.data.view.period,historical);
  assert.match(page.data.view.historyNote,/当前有效门店.*并非当月快照/);
  assert.match(page.data.view.historyNote,/无记录不代表未使用/);
  const restored = returnToLatest(); assert.equal(dashboards[2].data.period,'2026-11');
  send(dashboards[2], {...response, scope:{...scope, period:'2026-11'}}); await restored;
  assert.equal(page.data.view.period,'2026-11');
  assert.equal(page.data.view.historyNote,'');
});

test('原财务调用保留收支说明和跨年选择未来月份的能力', () => {
  let chosen;
  const picker = require('./month-sheet.cjs').sheet({value:'2026-11'}, detail => { chosen = detail.value; });
  picker.open();
  assert.equal(picker.data.caption,'按所选月份查看收支，待办事项持续保留');
  picker.changeYear({currentTarget:{dataset:{step:1}}});
  assert.equal(picker.data.year,2027);
  assert.ok(picker.data.months.every(month => !month.disabled));
  picker.choose({currentTarget:{dataset:{value:'2027-01'}}}); picker.confirm();
  assert.equal(chosen,'2027-01');
});
