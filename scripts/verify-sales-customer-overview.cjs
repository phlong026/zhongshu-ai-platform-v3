const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const CRM = require('../miniprogram/utils/platform-crm');

test('客户阶段分布只统计已加载名单并保留服务端总数', () => {
  const rows = [
    { id: '1', stageName: '店面讲解' },
    { id: '2', stageName: '开工大吉' },
    { id: '3', stageName: '别墅报价' },
    { id: '4', stageName: '开工大吉' },
    { id: '5', stageName: '邀约进店' }
  ];
  const result = CRM.stageDistribution(rows, 8);
  assert.equal(result.loaded, 5);
  assert.equal(result.total, 8);
  assert.equal(result.complete, false);
  assert.deepEqual(result.segments.map(item => [item.name, item.count, item.percent]), [
    ['邀约进店', 1, 20], ['店面讲解', 1, 20], ['别墅报价', 1, 20], ['开工大吉', 2, 40]
  ]);
  assert.deepEqual(result.segments.map(item => [item.name, item.tone]), [
    ['邀约进店', 0], ['店面讲解', 1], ['别墅报价', 2], ['开工大吉', 3]
  ]);
  assert.equal(CRM.stageDistribution([{ stageName: '开工大吉' }], 1).segments[0].tone, 3, '筛选后阶段颜色保持稳定');
});

test('客户阶段分布为空时不制造阶段或人数', () => {
  assert.deepEqual(CRM.stageDistribution([], 0), { loaded: 0, total: 0, complete: true, segments: [] });
});

test('点击阶段只筛当前已加载名单，再点一次恢复名单', () => {
  const source = fs.readFileSync(path.join(root, 'miniprogram/utils/sales-customers-page.js'), 'utf8');
  const mod = { exports: {} };
  vm.runInNewContext(source, {
    module: mod,
    require(id) {
      if (id === './organization') return {};
      if (id === './platform-crm') return CRM;
      if (id === '../api/http') return {};
      throw new Error('未声明依赖：' + id);
    }
  });
  const page = mod.exports();
  page.setData = values => Object.assign(page.data, values);
  page.__pf = CRM;
  page.data.customers = [
    { id: '1', stageName: '店面讲解', rank: 1, sortKey: '1' },
    { id: '2', stageName: '开工大吉', rank: 2, sortKey: '2' },
    { id: '3', stageName: '开工大吉', rank: 3, sortKey: '3' }
  ];
  const event = { currentTarget: { dataset: { stage: '开工大吉' } } };
  page.selectStage(event);
  assert.equal(page.data.selectedStage, '开工大吉');
  assert.deepEqual(Array.from(page.data.visibleCustomers, row => row.id), ['2', '3']);
  page.selectStage(event);
  assert.equal(page.data.selectedStage, '');
  assert.deepEqual(Array.from(page.data.visibleCustomers, row => row.id), ['1', '2', '3']);
});

test('刷新后原阶段已不存在时自动解除筛选', async () => {
  const source = fs.readFileSync(path.join(root, 'miniprogram/utils/sales-customers-page.js'), 'utf8');
  const mod = { exports: {} };
  vm.runInNewContext(source, {
    module: mod,
    require(id) {
      if (id === './organization') return {};
      if (id === './platform-crm') return CRM;
      if (id === '../api/http') return {};
      throw new Error('未声明依赖：' + id);
    }
  });
  const page = mod.exports();
  page.setData = values => Object.assign(page.data, values);
  page.__pf = CRM;
  page.__post = { tenantId: '1', orgId: '2', postId: '3', roleCode: 'sales' };
  page.__postKey = '3';
  page.__http = { sessionGeneration: () => 1 };
  page.__crmApi = { customers: { page: async () => ({
    list: [{ id: '1', name: '客户', status: 'FOLLOWING', workflow: { currentStepCode: 'INTRODUCTION', completedCount: 1, totalSteps: 8 } }],
    total: 1
  }) } };
  page.data.selectedStage = '开工大吉';
  await page.loadPlatformList();
  assert.equal(page.data.selectedStage, '');
  assert.equal(page.data.visibleCustomers.length, 1);
});

test('客户列表阶段图可点击筛选，同时保留登记、详情、跟进、电话和更多入口', () => {
  const view = fs.readFileSync(path.join(root, 'miniprogram/templates/sales-customers.wxml'), 'utf8');
  const style = fs.readFileSync(path.join(root, 'miniprogram/styles/sales-customers.wxss'), 'utf8');
  assert.match(view, /customer-stage-overview/);
  assert.match(view, /data-stage="\{\{item\.name\}\}"[^>]+bindtap="selectStage"/);
  assert.doesNotMatch(view, />\{\{item\.percent\}\}%</, '阶段条不重复显示百分比');
  assert.match(view, /customer-row-copy[\s\S]+customer-follow[\s\S]+customer-row-actions/, '跟进应在资料第三行，尾部只放快捷操作');
  assert.match(view, /month-calendar\.svg/, '跟进日期使用已有日历图标');
  assert.match(style, /\.customer-stage-segment\s*\{[^}]*flex-basis:\s*0/s, '阶段段宽从零按人数伸展');
  assert.match(style, /\.customer-day-button\.active\s+\.customer-tab-label\s*\{[^}]*border-bottom-color/s, '选中下划线由文字自身绘制');
  for (const action of ['bindtap="register"', 'bindtap="open"', 'catchtap="act"', 'catchtap="call"', 'catchtap="customerActions"']) {
    assert.match(view, new RegExp(action));
  }
  assert.match(view, /\{\{item\.engineeringHint\}\}/, '历史委托提示仍应可见');
});

test('P-LAYOUT 客户阶段、筛选与同步提示在首屏、空态、更新和重试均保持原位', () => {
  const { render } = require('./role-page-runtime.cjs');
  const flat = nodes=>nodes.flatMap(n=>[n,...flat(n.children)]);
  const data = require('../miniprogram/utils/sales-customers-page')().data;
  const view=path.join(root,'miniprogram/templates/sales-customers.wxml');
  for (const status of ['loading','ready','refresh','retry','degraded']) {
    const stageOverview = CRM.stageDistribution(['refresh','retry'].includes(status)?[{stageName:'开工大吉'}]:[],1);
    const nodes=flat(render(view,{...data,platformMode:true,platformStatus:['refresh','retry'].includes(status)?'ready':status,
      platformError:status==='retry'?'重试':'',platformRefreshing:status==='refresh',stageOverview}));
    for(const cls of ['customer-stage-overview','customer-work-filters','customer-sync-state']){
      assert.equal(nodes.filter(n=>n.attrs?.class?.split(' ').includes(cls)).length,1,status+' '+cls);
    }
    assert.equal(nodes.filter(n=>n.attrs?.class?.includes('customer-stage-segment')).length,stageOverview.segments.length);
  }
  const css=fs.readFileSync(path.join(root,'miniprogram/styles/sales-customers.wxss'),'utf8');
  for(const name of ['customer-stage-overview','customer-sync-state']){
    assert.match(css,new RegExp('\\.'+name+'\\s*\\{[^}]*\\bheight:\\s*\\d+rpx'));
  }
});

test('P-LAYOUT 客户阶段图返回前已有固定的四个筛选入口，不显示其他岗位数据',async () => {
  const page=require('../miniprogram/utils/sales-customers-page')();
  assert.deepEqual(page.data.tabs.map(item=>item.key),['all','due','appointments','visited']);
  assert.ok(page.data.tabs.every(item=>!item.dot));
  assert.deepEqual(page.data.visibleCustomers,[]);
});

test('真实客户 API + 仅 HTTP 替身：第 201 条前等量换人不拼旧名单，重试保留检索和阶段', async t => {
  const http=require('../miniprogram/api/http');
  const api=require('../miniprogram/api/franchise/crm');
  const page=require('../miniprogram/utils/sales-customers-page')();
  page.setData=patch=>Object.assign(page.data,patch);
  Object.assign(page,{__pf:CRM,__post:{tenantId:'1',orgId:'99',roleCode:'sales',postId:'8'},__postKey:'8',__crmApi:api,__http:http});
  Object.assign(page.data,{tab:'due',keyword:'李'});
  const rows=Array.from({length:250},(_,i)=>({id:String(i+1),name:'李'+i,status:'REGISTERED'}));
  const calls=[],signature='a'.repeat(64);
  let changed=false;
  t.mock.method(http,'get',async(path,q)=>{
    calls.push(q);assert.equal(path,'/franchise/customers');
    const start=(q.pageNo-1)*q.pageSize;
    if (start&&q.stablePrefix&&changed&&q.previousPrefix===signature) return {changed:true,list:[],total:0,prefix:null};
    return {list:rows.slice(start,start+q.pageSize),total:250,...(q.stablePrefix?{prefix:changed?'b'.repeat(64):signature,changed:false}:{})};
  });
  await page.loadPlatformList();
  for(let i=1;i<4;i++)await page.loadPlatformList(true);
  const stage=page.data.stageOverview.segments[0].name;
  page.data.selectedStage=stage;
  rows[1]={...rows[1],id:'999'};changed=true;
  await page.loadPlatformList(true);
  assert.equal(calls[4].stablePrefix,true);
  assert.equal(calls[4].previousPrefix,signature);
  assert.equal(page.data.customers.length,0);
  assert.match(page.data.platformError,/名单已变化/);
  await page.retryPlatform();
  assert.equal(calls.at(-1).pageNo,1);
  assert.ok(!calls.at(-1).previousPrefix);
  assert.ok(calls.every(q=>q.keyword==='李'&&q.followFilter==='DUE'));
  assert.equal(page.data.selectedStage,stage);
  assert.ok(page.data.customers.some(row=>row.id==='999'));
  assert.ok(!page.data.customers.some(row=>row.id==='2'));
  for(let i=1;i<=4;i++)await page.loadPlatformList(true);
  assert.equal(page.data.customers.length,250);
  assert.equal(calls.at(-1).previousPrefix,'b'.repeat(64));
  await api.customers.page(1,10);
  assert.deepEqual(calls.at(-1),{pageNo:1,pageSize:10});
});

test('500 名客户深处返回用同一次前缀链最多请求三次，替换同数名单后保留筛选和可见深度', async t=>{
  const http=require('../miniprogram/api/http'),api=require('../miniprogram/api/franchise/crm');
  const page=require('../miniprogram/utils/sales-customers-page')();
  page.setData=patch=>Object.assign(page.data,patch);
  Object.assign(page,{__pf:CRM,__post:{tenantId:'8',orgId:'99',roleCode:'sales',postId:'8'},__postKey:'8',__crmApi:api,__http:http});
  Object.assign(page.data,{tab:'due',keyword:'李'});
  const rows=Array.from({length:500},(_,i)=>({id:String(i+1),name:'李'+i,status:'REGISTERED'}));
  let mutateMidway=false;
  const calls=[],stamp=end=>require('node:crypto').createHash('sha256').update(JSON.stringify(rows.slice(0,end).map(r=>r.id))).digest('hex');
  t.mock.method(http,'get',async(_,q)=>{
    calls.push(q);
    const start=(q.pageNo-1)*q.pageSize;
    if(mutateMidway&&start===200){mutateMidway=false;rows[2]={...rows[2],id:'1000'};}
    if(start&&q.previousPrefix!==stamp(start))return {changed:true};
    return {list:rows.slice(start,start+q.pageSize),prefix:stamp(start+q.pageSize),total:rows.length};
  });
  await page.loadPlatformList();
  for(let i=1;i<10;i++)await page.loadPlatformList(true);
  const stage=page.data.stageOverview.segments[0].name;
  Object.assign(page.data,{selectedStage:stage,pageSize:480});
  page.filterCustomers();page.onHide();calls.length=0;
  rows[245]={...rows[245],id:'999'};
  await page.loadPlatformList();
  assert.equal(calls.length,3);
  assert.ok(calls.every(q=>q.keyword==='李'&&q.followFilter==='DUE'&&q.pageSize<=200));
  assert.equal(page.data.customers.length,500);assert.equal(page.__pageNo,10);
  assert.equal(page.data.selectedStage,stage);assert.equal(page.data.visibleCustomers.length,480);
  assert.ok(page.data.customers.some(row=>row.id==='999'));
  assert.ok(!page.data.customers.some(row=>row.id==='246'));
  mutateMidway=true;await page.loadPlatformList();
  assert.equal(page.data.customers.length,0);
  assert.match(page.data.platformError,/名单已变化/);
  await page.retryPlatform();
  assert.equal(page.data.selectedStage,stage);assert.equal(page.data.visibleCustomers.length,480);
  assert.ok(page.data.customers.some(row=>row.id==='1000'));
});

test('500 名客户返回时旧服务缺少前缀：弃旧后按原筛选完整重读，失败不暴露半份名单',async t=>{
  const http=require('../miniprogram/api/http'),api=require('../miniprogram/api/franchise/crm');
  const page=require('../miniprogram/utils/sales-customers-page')();
  page.setData=patch=>Object.assign(page.data,patch);
  Object.assign(page,{__pf:CRM,__post:{tenantId:'8',orgId:'99',roleCode:'sales',postId:'8'},__postKey:'8',__crmApi:api,__http:http});
  Object.assign(page.data,{tab:'due',keyword:'李'});
  const rows=Array.from({length:500},(_,i)=>({id:String(i+1),name:'李'+i,status:'REGISTERED'}));
  let legacy=false,failAt=0;
  const calls=[];
  t.mock.method(http,'get',async(_,q)=>{
    calls.push(q);
    const start=(q.pageNo-1)*q.pageSize;
    if(legacy&&q.pageNo===failAt)throw {code:503};
    return {list:rows.slice(start,start+q.pageSize),total:rows.length,...(!legacy?{prefix:'b'.repeat(64)}:{})};
  });
  await page.loadPlatformList();
  for(let i=1;i<10;i++)await page.loadPlatformList(true);
  const stage=page.data.stageOverview.segments[0].name;
  Object.assign(page.data,{selectedStage:stage,pageSize:480});
  page.filterCustomers();page.onHide();calls.length=0;
  legacy=true;rows[1]={...rows[1],id:'5001'};
  await page.loadPlatformList();
  assert.equal(calls[0].stablePrefix,true);
  assert.equal(calls.length,1);
  assert.equal(page.data.customers.length,0);
  assert.equal(page.data.visibleCustomers.length,0);
  calls.length=0;failAt=6;
  await page.retryPlatform();
  assert.equal(calls.length,6);
  assert.equal(page.data.visibleCustomers.length,0);
  calls.length=0;failAt=0;
  await page.retryPlatform();
  assert.equal(page.data.customers.length,500);assert.equal(page.data.visibleCustomers.length,480);
  assert.deepEqual(calls.map(q=>q.pageNo),[1,2,3,4,5,6,7,8,9,10]);
  assert.ok(calls.every(q=>q.keyword==='李'&&q.followFilter==='DUE'&&q.pageSize===50&&!q.stablePrefix&&!q.previousPrefix));
  assert.equal(page.data.selectedStage,stage);
  assert.equal(page.__pageNo,10);
  assert.ok(page.data.customers.some(row=>row.id==='5001'));
  assert.ok(!page.data.customers.some(row=>row.id==='2'));
});
