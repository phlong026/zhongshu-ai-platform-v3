const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, render } = require('../role-page-runtime.cjs');
const path = require('node:path');
const auth = require('../../miniprogram/api/auth');

const companyId = '9007199254740999123';
const brandId = '9007199254740999122';
const route = '/pages/headquarters/franchise-detail';
const post = { postId: '42', userId: '701', tenantId: '1', orgId: '7', orgType: 'headquarters', roleCode: 'hq-admin' };
const context = { tenantId: '1', headquartersOrgId: '7', postId: '42', roleCode: 'hq-admin', readOnly: true,
  companies: [{ id: companyId, orgType: 'store', brandId }], brands: [{ id: brandId }] };
function report(period = '2026-09') {
  const services = ['AI_VIDEO', 'AI_COPY', 'INSPIRATION', 'QUICK_BUDGET'].map((serviceCode, i) => ({
    serviceCode, count: i === 1 ? 7 : null, observedCount: i === 1 ? 7 : 0,
    lastUsedAt: i === 1 ? '2026-09-02T17:34:00Z' : null }));
  return { readOnly: true, scope: { brandId, period, dateFrom: period + '-01', dateTo: period + '-30' },
    franchise: { metrics: { companyId, name: '武汉样本店', brandName: '甲品牌', brandState: 'RESOLVED', brandId,
      newCustomers: 8, newCustomersMoM: null, signedContracts: 1, signedAmountCents: '90071992547409991231', services },
      region: { state: 'RESOLVED', provinceName: '湖北省', cityName: '武汉市' } },
    newCustomerTrend: [2, 4, 0, 5, 7, 8].map((value, i) => ({
      period: '2026-' + String(Number(period.slice(5)) - 5 + i).padStart(2, '0'), value })),
    engineering: { building: null, started: 0, completed: 1 },
    dataQuality: { usageCountsAreObservedOnly: true, unverifiedStartFacts: 2, unverifiedCompletionFacts: 0 } };
}
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const deliver = (request, data) => request.success({ statusCode: 200, data: { code: 0, data } });
async function open({ role = 'hq-admin', params, handle } = {}) {
  const runtime = await connect({ lifecycles: true });
  auth.saveLogin({ accessToken: 'fixture', userId: post.userId });
  auth.savePosts([{ ...post, roleCode: role }]); auth.switchPost(post.postId);
  const requests = [];
  wx.request = request => {
    requests.push(request);
    if (request.url.endsWith('/context')) deliver(request, context);
    else if (handle) handle(request);
    else deliver(request, report());
    return {};
  };
  await runtime.callWxMethod('navigateTo', {url: route + '?' + (params || 'companyId=' + companyId + '&brandId=' + brandId + '&period=2026-09')});
  await flush();
  const page = getCurrentPages().at(-1);
  const text = () => {
    const collect = nodes => nodes.map(n => (n.text || '') + collect(n.children || [])).join(' ');
    return collect(render(path.resolve(__dirname, '../../miniprogram' + route + '.wxml'), page.data));
  };
  return { page, requests, text };
}

test('从门店卡片打开的月份与品牌传给真实详情 API，按原始分展示大额、四项工具和未知指标', async () => {
  const { requests, text } = await open();
  const last = requests.at(-1);
  assert.ok(last.url.endsWith('/platform/headquarters/franchises/' + companyId));
  assert.equal(last.data.brandId, brandId);
  assert.equal(last.data.period, '2026-09');
  const visible = text();
  for (const content of ['武汉样本店', '武汉市', '新增客户', '900,719,925,474,099,912.31', 'AI 文案','AI 视频','灵感','快速预算','暂无记录','当前在建','开工项目','完工项目','9月'])
    assert.ok(visible.includes(content), content);
  assert.ok(visible.includes('—'), '未知开工事实与已知零开工分开');
});
test('非总部管理岗位及非法长整数不会读取门店详情', async () => {
  for (const args of [{role:'finance'}, {params:'companyId=9223372036854775809'}, {params:'companyId=1&period=2999-01'}]) {
    const { page, requests } = await open(args);
    assert.equal(requests.filter(r => r.url.includes('/franchises/')).length, 0);
    assert.ok(page.data.error);
  }
});
test('品牌或门店身份不符的结果不会显示，服务器失败可重试', async () => {
  let count = 0;
  const {page, text} = await open({handle(request) {
    count++;
    const data=report();
    if(count===1) data.franchise.metrics.companyId='55';
    if(count===2) data.scope.brandId='22';
    deliver(request,data);
  }});
  assert.ok(page.data.error); assert.ok(!text().includes('武汉样本店'));
  await page.reload(); assert.ok(page.data.error);
  await page.reload(); assert.ok(text().includes('武汉样本店'));
});
test('月切换丢弃旧回包，离页和撤岗清空详情', async () => {
  const pending=[];
  const {page,text}=await open({handle: request => pending.push(request)});
  const changed = page.changeMonth({detail:{value:'2026-08'}});
  await flush(); const current=report('2026-08'); current.franchise.metrics.name='新月份门店';
  deliver(pending[1],current); await changed; deliver(pending[0],report()); await flush();
  assert.ok(text().includes('新月份门店')); assert.ok(!text().includes('武汉样本店'));
  page.onHide(); assert.ok(!text().includes('新月份门店'));
  page.onShow(); await flush();
  auth.savePosts([{...post,roleCode:'finance'}]);
  deliver(pending.at(-1),report('2026-08')); await flush();
  assert.ok(!text().includes('武汉样本店')); assert.ok(page.data.error);
});

test('单店详情从明确年月切换至上一年，保留门店与品牌，未来月份不更改状态', async () => {
  const {page,requests} = await open({params:'companyId='+companyId+'&brandId='+brandId,
    handle:req=>deliver(req,report(req.data.period))});
  const {historical,done,returnToLatest} = require('./month-sheet.cjs').openPageSheet(page,'franchise-detail',page.data.latestMonth);
  await done;
  assert.equal(page.data.period,historical); assert.equal(page.data.ready,true);
  const detail = requests.filter(r=>r.url.endsWith('/franchises/'+companyId));
  assert.deepEqual(detail.map(r=>r.data.period), [page.data.latestMonth,historical]);
  assert.equal(detail[1].data.brandId,brandId);
  await page.changeMonth({detail:{value:'2999-01'}});
  assert.equal(page.data.period,historical); assert.equal(page.data.ready,true);
  await returnToLatest(); assert.equal(page.data.period,page.data.latestMonth);
});
