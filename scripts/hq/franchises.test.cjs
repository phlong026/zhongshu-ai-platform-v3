const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../role-page-runtime.cjs');
const auth = require('../../miniprogram/api/auth');
const route = '/pages/headquarters/franchises';
const companyId = '9007199254740999123';
const event = value => ({detail:{value}});
const tick = () => new Promise(resolve => setImmediate(resolve));
async function flush() { for (let i = 0; i < 8; i++) await tick(); }

function result(q, name = '武汉江夏店') {
  return { readOnly:true, scope:{period:q.period, brandId:q.brandId || null}, pageNo:q.pageNo, pageSize:20,
    summary:{franchiseCount:21,signedFranchiseCount:3,usedFranchiseCount:null,observedUsedFranchiseCount:0}, total:21,
    list:[{metrics:{companyId, name, brandId:'4', brandName:'众墅之家', brandState:'RESOLVED', newCustomers:2,
      newCustomersMoM:null, signedContracts:1, signedAmountCents:'162000000', usedServices:[], usageStatus:'NO_OBSERVED_USAGE'},
      region:{state:'PARTIAL',provinceName:'湖北省',cityName:'武汉市'}}] };
}
async function setup(role = 'hq-admin', options = '') {
  const runtime = await connect({lifecycles:true});
  const post = {postId:'10',userId:'2',tenantId:'1',orgId:'20',roleCode:role,orgType:'headquarters'};
  auth.saveLogin({accessToken:'fixture',userId:'2'}); auth.savePosts([post]); auth.switchPost('10');
  const requests = [];
  let handler = q => result(q);
  wx.request = req => {
    const pathname = new URL(req.url).pathname;
    requests.push({pathname,q:req.data});
    const context = {tenantId:'1', headquartersOrgId:'20', postId:'10', roleCode:role,readOnly:true,brands:[{id:'4',name:'众墅之家'}]};
    const value = pathname.endsWith('/context') ? context : pathname.endsWith('/regions') ?
      [{code:'420000',name:'湖北省',level:'province'}, {code:'420100',parentCode:'420000',name:'武汉市',level:'city'}] : handler(req.data);
    Promise.resolve(value).then(v => req.success({statusCode:200, data:{code:0, data:v}}),
      err => req.success({statusCode:200,data:{code:err.code,msg:err.message}}));
    return {};
  };
  await runtime.callWxMethod('reLaunch',{url:route+options}); await flush();
  return {page:getCurrentPages().at(-1), requests, lists:() => requests.filter(r => r.pathname.endsWith('/franchises')).map(r => r.q),
    handle:fn=>{ handler=fn; }};
}
test('总部从工作台打开筛选后的经营列表，保留精确门店编号和月份进入单店', async () => {
  const {page,lists} = await setup('hq-admin','?period=2026-06&brandId=4&signedStatus=SIGNED&sort=SIGNED_AMOUNT');
  assert.deepEqual([lists()[0].brandId,lists()[0].period,lists()[0].signedStatus,lists()[0].sort],['4','2026-06','SIGNED','SIGNED_AMOUNT']);
  assert.equal(page.data.summary.used,'—'); assert.equal(page.data.rows[0].amount,'162万');
  let url; wx.navigateTo = options => { url=options.url; };
  page.openDetail({currentTarget:{dataset:{id:companyId}}});
  const details = new URL(url,'https://fixture.invalid');
  assert.equal(details.pathname,'/pages/headquarters/franchise-detail');
  assert.equal(details.searchParams.get('companyId'),companyId); assert.equal(details.searchParams.get('period'),'2026-06');
  assert.equal(details.searchParams.get('brandId'),'4');
});
test('按地区选择城市后翻页，下一页失败可重试；同名门店按编号区分', async () => {
  const env = await setup(), p = env.page;
  await p.selectRegion(event([1,1,0]));
  assert.equal(env.lists().at(-1).regionCode,'420100');
  env.handle(async () => {throw {code:500,message:'暂时不可用'};});
  await p.more(); assert.equal(p.data.pageNo,1); assert.equal(p.data.rows.length,1); assert.ok(p.data.error);
  env.handle(q => {const v=result(q);v.list[0].metrics.companyId='33';return v;});
  await p.retry(); assert.equal(env.lists().at(-1).pageNo,2);
  assert.deepEqual(p.data.rows.map(r=>r.id),[companyId,'33']);
});
test('切换查询后慢响应不覆盖新结果，按旧条件返回的撤权清空当前列表', async () => {
  const env = await setup(), p=env.page;
  let resolveOld, rejectOld;
  env.handle(q => q.sort === 'SIGNED_AMOUNT' ? new Promise((resolve,reject)=>{resolveOld=resolve;rejectOld=reject;}) : result(q,'新结果'));
  const old = p.selectOption({detail:{value:2},currentTarget:{dataset:{field:'sort'}}}); await flush();
  await p.selectOption({detail:{value:1},currentTarget:{dataset:{field:'sort'}}});
  resolveOld(result(env.lists().at(-2),'旧结果')); await old;
  assert.equal(p.data.rows[0].name,'新结果');
  const revoked = p.selectOption({detail:{value:2},currentTarget:{dataset:{field:'sort'}}}); await flush();
  await p.selectOption({detail:{value:0},currentTarget:{dataset:{field:'sort'}}});
  rejectOld({code:403,message:'撤权'}); await revoked;
  assert.deepEqual(p.data.rows,[]); assert.equal(p.data.ready,false);
});
test('财务身份不请求经营列表，越界品牌参数不会退回全部品牌', async () => {
  for(const [role,query] of [['finance',''],['hq-admin','?brandId=5']]) {
    const env=await setup(role,query); assert.equal(env.lists().length,0);
    assert.ok(env.page.data.error); assert.deepEqual(env.page.data.rows,[]);
  }
});

test('加盟商筛选从明确年月切换至上一年，取消或未来月份不改变查询', async () => {
  const {page,lists} = await setup();
  const {historical, done, returnToLatest} = require('./month-sheet.cjs').openPageSheet(page, 'franchises', page.data.maxPeriod);
  await done;
  assert.deepEqual(lists().map(q => q.period), [page.data.maxPeriod,historical]);
  await page.selectPeriod(event('2999-02'));
  assert.equal(page.data.period,historical); assert.equal(lists().length,2);
  await returnToLatest(); assert.equal(lists().at(-1).period,page.data.maxPeriod);
});
