const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { connect, render } = require('./role-page-runtime.cjs');
const CRM = require('../miniprogram/utils/platform-crm');
const Home = require('../miniprogram/utils/home-metrics');

const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children)]);
const text = node => (node.text || '') + node.children.map(text).join('');
const hasClass = (node, name) => String(node.attrs?.class || '').split(/\s+/).includes(name);
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
const file = path.resolve(__dirname, '../miniprogram/pages/admin/home/index.wxml');

test('老板资金关注 O03：已核实笔数在共用指标模板无占位参数时仍真实显示',()=>{
  const component=path.resolve(__dirname,'../miniprogram/components/home-overview/index.wxml');
  for(const [total,centsExact] of [[0,'0'],[1,'60000']]){
    const board=Home.view('owner',{metrics:{materialPayableReview:{total,centsExact}}});
    for(const tab of ['operating','ledger']){
      const card=flatten(render(component,{role:'owner',tab,board})).find(n=>n.attrs?.['data-key']==='materialPayableReview');
      assert.ok(card);assert.match(text(card),/材料取消待核实/);
      assert.ok(text(card).includes(total+' 笔待核实 · 未付余额'));
      assert.equal(card.attrs.disabled,false);
    }
  }
});

const focusRoute = '/franchise/home/team/focus';
const focusResponse = rows => ({rows, total: rows.length, more: false});
const ownerRoute='/franchise/home/owner-period';
const applyRange=(data,{range,asOf,period})=>{
  if(!range||!asOf)return data;
  const start=new Date(asOf+'T00:00:00Z'),end=new Date(start);
  if(range==='week')start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7);
  if(range==='month')start.setUTCDate(1);
  if(range==='year')start.setUTCMonth(0,1);
  end.setUTCDate(end.getUTCDate()+1);
  return {...data,period,role:'owner',range,asOf,startDate:start.toISOString().slice(0,10),
    endDateExclusive:end.toISOString().slice(0,10),receivableView:'verified-v1'};
};
const evidence=(key,total=0,centsExact='0',extra={})=>({key,total,centsExact,monthly:key!=='projectDueAmount',...extra});
const periodBoard=(request,metrics={})=>applyRange({metrics:{
  signed:evidence('signed',2,'350000'),customerNet:evidence('customerNet'),newCustomers:evidence('newCustomers'),visits:evidence('visits'),
  videoPublications:evidence('videoPublications',0,'0',{unit:'条',unclassifiedCount:0}),
  ...((request.data||request).includeCurrent?{projectDueAmount:evidence('projectDueAmount',0,'0',{unit:'元',reviewCount:0})}:{}),...metrics
}},request.data||request);
const clickRange=(page,range)=>page.changeOwnerRange({currentTarget:{dataset:{range}}});
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };

function departmentBoard(request,total,area=request.department){
  const keys=area==='business'?['signed','customerNet','newCustomers','visits','videoPublications','budgets','handover']:
    ['building','delivered','overdueNodes','rectifications','materials','attention'];
  const metrics=Object.fromEntries(keys.map(key=>[key,evidence(key,total,'120000',{monthly:['signed','customerNet','newCustomers','visits','delivered'].includes(key)})]));
  if(area==='business')metrics.videoPublications=evidence('videoPublications',total,'0',{unit:'条',unclassifiedCount:0});
  return applyRange({metrics,department:area},request);
}

function departmentFixture(withPane=false) {
  const fs=require('node:fs'),vm=require('node:vm'),Home=require('../miniprogram/utils/home-metrics');
  const state={session:1,post:{postId:'boss',orgId:'store',tenantId:'tenant',orgType:'store',roleCode:'boss'}},pending=[],navigation=[],app={globalData:{}};
  let definition,barDefinition,page;
  const request=(kind,area)=>new Promise((resolve,reject)=>pending.push({kind,area,resolve,reject,done:false}));
  const http={token:()=>true,sessionGeneration:()=>state.session,currentUserId:()=>1,tenantId:()=>state.post.tenantId,sessionGuard(){const session=state.session;return()=>session===state.session;},get(url,params){if(url===ownerRoute)return Promise.resolve(departmentBoard(params,2));return url.includes('profile')?Promise.resolve({nickname:'老板'}):request(url.includes('/focus')?'focus':/\/team\//.test(url)?'member':'members',params.area);}};
  const tabs=()=>['home','business','engineering','profile'].map((name,i)=>({key:'owner-'+name,index:name==='profile'?4:10+i,url:name==='profile'?'/pages/profile/index':name==='home'?'/pages/admin/home/index':'/pages/admin/department/index?area='+name,native:name==='profile'}));
  const wx={redirectTo:o=>navigation.push(o),switchTab:o=>navigation.push(o),navigateTo:o=>navigation.push(o),showToast(){}};
  const dependencies=id=>{
    if(id.endsWith('/http'))return http;
    if(id.endsWith('/auth'))return {currentApiPost:()=>state.post};
    if(id.endsWith('/home-metrics'))return {...Home,details:async()=>null,load:()=>request('home',page.data.area),teamFocus:area=>request('focus',area)};
    if(id.endsWith('/business-home-period'))return require('../miniprogram/utils/business-home-period');
    if(id.endsWith('/owner-home-period'))return require('../miniprogram/utils/owner-home-period');
    if(id==='../dashboard')return require('../miniprogram/pages/admin/dashboard');
    if(id.endsWith('/api-scope'))return ()=>JSON.stringify(state);
    if(id.endsWith('/page-navigation'))return {open:url=>navigation.push({url})};
    if(id.endsWith('/workbench-nav'))return ()=>({tabs:tabs()});
    if(id.endsWith('/workspace-navigation')){const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../miniprogram/utils/workspace-navigation.js'),'utf8'),{module,require:dependencies,wx,getApp:()=>app,getCurrentPages:()=>[page],setTimeout,clearTimeout});return module.exports;}
    throw Error('Unexpected department dependency '+id);
  };
  const controllerModule={exports:{}};
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages/admin/department/controller.js'),'utf8'),{module:controllerModule,require:dependencies,wx});
  definition=controllerModule.exports;
  const applyData=function(patch){Object.assign(this.data,patch);};
  let active;
  if(withPane){
    const workspaceModule={exports:{}};
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages/admin/owner-workspace.js'),'utf8'),{module:workspaceModule,require:dependencies,wx});
    const pane=workspaceModule.exports.panel(definition);
    page={...pane.methods,data:structuredClone(pane.data),properties:{active:true,area:'business'},setData:applyData};
    pane.lifetimes.attached.call(page);
    active=value=>{page.properties.active=value;pane.properties.active.observer.call(page);};
  }else page={...definition,data:structuredClone(definition.data),route:'pages/admin/department/index',setData:applyData};
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages/admin/owner-nav/index.js'),'utf8'),{Component:value=>barDefinition=value,require:dependencies,wx,getApp:()=>app,getCurrentPages:()=>[page]});
  const bar={...barDefinition.methods,data:structuredClone(barDefinition.data),properties:{active:'business'},setData(patch){Object.assign(this.data,patch);}};
  const tap=area=>{bar.properties.active=page.data.area;bar.go({currentTarget:{dataset:{page:area}}});};
  const settle=async()=>{for(const item of pending.filter(x=>!x.done)){item.done=true;item.resolve(item.kind==='home'?{videoAsOf:require('../miniprogram/utils/business-home-period').anchorForMonth(page.data.period,CRM.today()),metrics:{
  ...Object.fromEntries(Object.keys(Home.labels).map(key=>[key,{total:1,cents:123400}])),
  videoPublications:evidence('videoPublications',2,'0',{unit:'条',unclassifiedCount:1})}}:item.kind==='members'?[{id:'m1',name:item.area+'同事',assigned:1,pending:0}]:{rows:[{id:item.area+'-1',title:item.area+'记录'}],total:1,more:false});}await flush();};
  if(!withPane)page.onLoad({area:'business'});
  return {page,bar,tap,state,pending,navigation,app,settle,active};
}

test('owner department return preserves visible content and shares an in-flight refresh',async()=>{
  const h=departmentFixture();h.page.onShow();await h.settle();
  const before=JSON.stringify([h.page.data.large,h.page.data.members,h.page.data.focus]),count=h.pending.length;
  h.page.onShow();h.page.onShow();
  assert.equal(JSON.stringify([h.page.data.large,h.page.data.members,h.page.data.focus]),before);
  assert.equal(h.pending.length-count,3);
  assert.equal(h.page.data.refreshing,true);
  await h.settle();assert.equal(h.page.data.refreshing,false);
});

test('owner business and engineering tabs reuse one page and restore their own loaded view',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=departmentFixture();h.page.onShow();await h.settle();
  const before=JSON.stringify(h.page.data.members);
  h.tap('engineering');t.mock.timers.tick(100);assert.equal(h.page.data.area,'engineering');assert.equal(h.navigation.length,0);
  await h.settle();assert.equal(h.page.data.members[0].name,'engineering同事');
  h.tap('business');t.mock.timers.tick(100);assert.equal(h.page.data.area,'business');assert.equal(h.navigation.length,0);
  assert.equal(JSON.stringify(h.page.data.members),before);
  await h.settle();
});

test('owner department network failure preserves its view but permission changes clear it',async()=>{
  const h=departmentFixture();h.page.onShow();await h.settle();
  h.page.onShow();const load=h.pending.find(x=>!x.done&&x.kind==='home');load.done=true;load.reject({code:500,message:'网络失败'});await flush();
  assert.equal(h.page.data.members.length,1);assert.match(h.page.data.error,/网络失败/);
  await h.settle();h.page.onShow();
  h.state.post={...h.state.post,roleCode:'owner'};h.page.onShow();
  assert.equal(h.page.data.members.length,0);
  await h.settle();assert.equal(h.page.data.members.length,1);
  for(const code of [403,1116000000]){
    h.page.onShow();await h.settle();assert.equal(h.page.data.members.length,1);
    h.page.onShow();const denied=h.pending.find(x=>!x.done&&x.kind==='home');denied.done=true;denied.reject({code,message:'没有权限'});await flush();
    assert.equal(h.page.data.members.length,0);assert.equal(h.page.data.large.length,0);
  }
});

test('owner navigation uses one transition and keeps only the last queued destination',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=departmentFixture();h.page.switchWorkspaceTab=()=>false;
  h.tap('home');t.mock.timers.tick(100);h.tap('engineering');h.tap('profile');
  assert.equal(h.navigation.length,1);
  h.page.route='pages/admin/home/index';h.navigation[0].complete();t.mock.timers.tick(100);
  assert.equal(h.navigation.length,2);assert.equal(h.navigation[1].url,'/pages/profile/index');
  h.page.route='pages/profile/index';h.navigation[1].complete();assert.equal(h.app.globalData.workspaceNavigating,false);
});

async function setup(initialFailure={}, kind='home', role='boss', focusRows) {
  focusRows = focusRows || ['IN_PROGRESS','PENDING_START','READY_DELIVER'].map((note, i) => ({ id:'p' + i, title:'工程' + i, note }));
  const runtime = await connect();
  const auth = require('../miniprogram/api/auth');
  const post = { postId:'boss-home', orgId:'store-home', orgName:'不应显示的门店名称', orgType:'store', roleCode:role };
  auth.saveLogin({ accessToken:'boss-home-test' }); auth.savePosts([post]); auth.switchPost(post.postId);
  const day = CRM.today();
  const later = CRM.toDate(Date.now() + 86400000), earlier = CRM.toDate(Date.now() - 86400000);
  const customers = Array.from({ length:135 }, (_, i) => ({
    id:String(i + 1), name:'客户' + i, status:i < 2 ? 'REGISTERED' : 'FOLLOWING',
    lastFollowAt:i < 2 ? null : '2026-01-01', nextVisitDate:i === 3 ? later : i === 4 ? earlier : null
  }));
  const commissions = Array.from({ length:125 }, (_, i) => ({ id:'m' + i, customerName:'委托客户' + i, createTime:day, totalCents:10000 }));
  commissions.push({ id:'old', createTime:'2025-01-01', totalCents:9999900 });
  const calls = [];
  let businessFailure = !!initialFailure.business, projectsFailure = !!initialFailure.projects, summaryFailure = !!initialFailure.summary;
  let intercept = () => false;
  global.wx.request = options => {
    const url = new URL(options.url).pathname.replace('/admin-api', '');
    calls.push({ url, data:options.data, method:options.method });
    if (intercept(url, options)) return;
    let data = [];
    let failed = false;
    if (url === '/platform/profile/mine') data = { nickname:'裴火荣' };
    else if (url === '/platform/todos') data = { items:[], failedDomains:[], actionableCount:0 };
    else if (url === ownerRoute) {
      data=periodBoard(options);
      if(initialFailure.noCurrentDue)delete data.metrics.projectDueAmount;
    }
    else if (url === '/franchise/home') data = {metrics:{signed:{total:2,cents:350000},building:{total:1,cents:0}}};
    else if (url === focusRoute) { data = focusResponse(focusRows); failed = projectsFailure; }
    // 业务首页的客户数字改读服务端跟进汇总，口径与这批客户数据一致：待跟进 3、预约 1、已逾期 1、跟进过 133。
    else if (url === '/franchise/customers/follow-summary') data = { total:customers.length, due:3, appointments:1, overdue:1, following:customers.length - 2, lost:0, paused:0 };
    else if (url === '/franchise/customers' || url === '/franchise/commissions') {
      failed = businessFailure;
      const rows = url === '/franchise/customers' ? customers : commissions;
      const { pageNo=1, pageSize=100 } = options.data || {};
      data = { list:rows.slice((pageNo - 1) * pageSize, pageNo * pageSize), total:rows.length };
    } else if (url.includes('performance')) {
      failed = summaryFailure;
      data = { departments:{ business:{ 'auto:collectionsAmount':1234500 }, engineering:{ 'auto:completedNodes':700 } }, totals:{}, trend:[], company:{}, members:[] };
    }
    if (url.endsWith('/operating/analytics')) data = {
      trend:[{ period:day.slice(0,7), incomeCents:1234500, paidCents:20000 }],
      totals:{ receivableCents:350000, payableOutstandingCents:60000 }
    };
    setImmediate(() => options.success({ statusCode:200, data:{ code:failed ? 500 : 0, msg:failed ? '测试接口失败' : '', data } }));
  };
  await runtime.callWxMethod('reLaunch', { url:'/pages/admin/'+kind+'/index' }); await flush();
  const page = getCurrentPages().at(-1);
  return {
    runtime, page, auth, post, customers, commissions, focusRows, calls,
    nodes:() => flatten(render(path.resolve(__dirname,'../miniprogram/'+page.route+'.wxml'), page.data)),
    failure:(type, value) => { if (type === 'business') businessFailure=value; if (type === 'projects') projectsFailure=value; if (type === 'summary') summaryFailure=value; },
    intercept:fn => { intercept=fn; }
  };
}

const unusedHomeRoutes = ['/franchise/customers','/franchise/commissions','/franchise/performance/tasks/summary','/franchise/performance/goals','/franchise/performance/operating/analytics'];

test('同一个老板岗位在工程页和首页读取同一份重点项目，首页按原顺序展示前三个', async () => {
  const focusRows = ['有逾期节点', '待交付项目', '待开工项目', '第四个项目'].map((title, index) => ({
    id: String(index + 1), title, note: ['IN_PROGRESS', 'READY_DELIVER', 'PENDING_START', 'IN_PROGRESS'][index]
  }));
  focusRows[0].actual_start_at = '2026-11-10';
  focusRows[2].actual_start_at = null;
  const h = await setup({}, 'department', 'boss', focusRows);
  await h.runtime.callWxMethod('reLaunch', { url:'/pages/admin/department/index?area=engineering' });
  await flush();
  const engineeringPage = getCurrentPages().at(-1);
  assert.deepEqual(engineeringPage.data.focus.map(row => row.title), focusRows.map(row => row.title));

  const start = h.calls.length;
  await h.runtime.callWxMethod('reLaunch', { url:'/pages/admin/home/index' });
  await flush();
  const homePage = getCurrentPages().at(-1);
  const cards = flatten(render(file, homePage.data)).filter(node => hasClass(node, 'home-project-row'));
  assert.deepEqual(cards.map(card => card.attrs['data-url']), focusRows.slice(0, 3).map(row => '/pages/build/record/index?id=' + row.id + '&view=overview'));
  assert.ok(cards.every((card, index) => text(card).includes(focusRows[index].title)));
  assert.ok(text(cards[0]).includes('开工 2026-11-10'));
  assert.ok(cards.slice(1).every(card => !text(card).includes('开工 ')));
  const focusCalls = h.calls.filter(call => call.url === focusRoute && call.data.area === 'engineering');
  assert.equal(focusCalls.length, 2);
  assert.deepEqual(focusCalls[0].data, focusCalls[1].data);
  assert.equal(h.auth.currentApiPost().postId, h.post.postId);
  assert.ok(h.calls.slice(start).every(call => call.url !== '/franchise/engineering/projects'));
});

function homeOverview(h) {
  const mod=path.resolve(__dirname,'../miniprogram/components/home-overview/index');
  let def;const previous=global.Component;
  try {global.Component=d=>{def=d;};delete require.cache[require.resolve(mod)];require(mod);}finally{global.Component=previous;delete require.cache[require.resolve(mod)];}
  const component={...def.methods,properties:{role:'owner',period:h.page.data.desk.period},data:structuredClone(def.data),
    setData(patch){Object.assign(this.data,patch);},triggerEvent(){}};
  return {component,attach:()=>def.lifetimes.attached.call(component)};
}

const ledgerBase = '/franchise/finance/workbench';
const ledgerProject = '9223372036854775801';
const ledgerGroup = 'PROJECT:' + ledgerProject;
const ledgerReceipt = '9223372036854775802';
const monetary = (contract, other, unclaimed, received, paid, net) => ({
  contractNetReceiptsCents: contract, projectOtherNetReceiptsCents: other, unclaimedNetReceiptsCents: unclaimed,
  netReceiptsCents: received, netPaymentsCents: paid, netCashCents: net
});
function cashOverview(period) {
  const november = monetary('3500000', '0', '0', '3500000', '2500000', '1000000');
  const december = monetary('-200000', '0', '0', '-200000', '0', '-200000');
  const latest = monetary('3300000', '0', '0', '3300000', '2500000', '800000');
  return {
    period, asOf: '2026-12-07', generatedAt: '2026-12-07T03:10:00Z',
    companyProfitCents: null, bankBalanceCents: null, missingSources: [],
    month: period === '2026-11' ? november : december, throughMonthEnd: period === '2026-11' ? november : latest, throughToday: latest,
    groups: [{ groupKey: ledgerGroup, groupType: 'PROJECT', label: '验收项目', projectId: ledgerProject,
      ...(period === '2026-11' ? monetary('3500000', '0', '0', '3500000', '2000000', '1500000') : december) }]
  };
}
function cashReceipt() {
  return { id: ledgerReceipt, date: '2026-11-01', type: 'RECEIPT', cashClass: 'CONTRACT', groupKey: ledgerGroup,
    amountCents: '4000000', netCashCents: '4000000', projectId: ledgerProject, contractId: '9223372036854775803', stageId: '9223372036854775804',
    voucherFileId: '9223372036854775805', sourceType: 'contract', sourceId: '9223372036854775803',
    allocationKind: 'PRELIMINARY_DEPOSIT', receiptRevisionVersion: 1 };
}
const cashSend = (request, data, code = 0) => request.success({ statusCode: 200, data: { code, msg: code ? '测试读取失败' : '', data } });

test('老板首页账本到同月资金，项目、原定金与同月修订用真实页面和原单编号', async () => {
  const h = await setup(), overview = homeOverview(h);
  await overview.attach();
  overview.component.changeMonth({ detail: { value: '2026-11' } });
  const body = {...cashReceipt(),engineeringCollectionId:'905'}, cashRequests = [];
  h.intercept((url, request) => {
    if (!url.startsWith(ledgerBase + '/cash-')) return false;
    cashRequests.push({ url, request });
    if (url.endsWith('cash-overview')) cashSend(request, cashOverview(request.data.period));
    else if (url.endsWith('cash-entries')) cashSend(request, { total: 1, list: [body] });
    else cashSend(request, { row: body, receiptRevisions: [{ version: 1, changedAt: '2026-11-02T02:00:00Z', beforeDate: '2026-10-31', afterDate: '2026-11-01',
      beforeAmountCents: '3900000', afterAmountCents: '4000000', beforeStageId: null, afterStageId: body.stageId }] });
    return true;
  });
  const componentFile = path.resolve('miniprogram/components/home-overview/index.wxml');
  overview.component.switchTab({ currentTarget: { dataset: { tab: 'ledger' } } });
  const button = flatten(render(componentFile, { ...overview.component.data, role: 'owner' })).find(node => node.attrs?.bindtap === 'openCashLedger');
  assert.ok(button);
  overview.component[button.attrs.bindtap]();
  await flush();
  const page = await h.runtime.currentPage(), live = getCurrentPages().at(-1);
  assert.equal(page.path, 'pages/admin/cash-ledger/index');
  assert.equal(cashRequests[0].request.data.period, '2026-11');
  assert.equal(live.data.overview.month[0].value, '¥10,000.00');
  assert.equal(live.data.overview.groups[0].metrics[0].value, '¥15,000.00');
  assert.equal(live.data.overview.throughToday[0].value, '¥8,000.00');
  const bucket = await page.$('button[bindtap="toggleBucket"][data-key="PROJECT"]');
  assert.match(await bucket.text(), /工程项目.*\+1.5万/s);
  await bucket.tap();
  assert.match(await (await page.$('view.cash-group')).text(), /35,000\.00/);
  assert.deepEqual(cashRequests.at(-1).request.data, { period: '2026-11', groupKey: ledgerGroup, pageNo: 1, pageSize: 30 });
  await (await page.$('button[bindtap="select"]')).tap();
  const entry = async () => (await page.$('view.cash-record-detail')).text();
  assert.match(await entry(), /前期定金已抵合同期款/);
  assert.ok(!(await entry()).includes(ledgerReceipt));
  await (await page.$('button[bindtap="toggleIds"]')).tap();
  assert.ok((await entry()).includes(ledgerReceipt));
  assert.ok((await entry()).includes(body.stageId));
  await (await page.$('button[bindtap="loadRevisions"]')).tap();
  assert.deepEqual(cashRequests.at(-1).request.data, { period: '2026-11', type: 'RECEIPT', id: ledgerReceipt });
  assert.match(await (await page.$('view.cash-record-detail')).text(), /2026-10-31 → 2026-11-01/);
  assert.match(live.data.selected.originalUrl, new RegExp('period=2026-11&type=receipt&id=' + ledgerReceipt));
  assert.match(live.data.selected.contractUrl,/contractId=/);
  assert.match(live.data.selected.collectionUrl,/view=payments&receiptId=905$/);
  await (await page.$('button[data-action="accounting"]')).tap();
  assert.equal((await h.runtime.currentPage()).path, 'pages/admin/accounting/index');
  await h.runtime.callWxMethod('navigateBack', {});
  assert.equal(getCurrentPages().at(-1).data.groupKey, ledgerGroup);
});

test('同月资金分页越过 500 条，换月和撤权不保留旧资金，网络错误保留同月最近成功', async () => {
  const h = await setup(), requests = [];
  h.intercept((url, request) => {
    if (!url.startsWith(ledgerBase + '/cash-')) return false;
    requests.push({ url, request });
    return true;
  });
  const overview = () => requests.filter(call => call.url.endsWith('overview')).at(-1).request;
  const entries = () => requests.filter(call => call.url.endsWith('entries')).at(-1).request;
  const pageOf = (request, total) => {
    const { pageNo, pageSize } = request.data;
    const start = (pageNo - 1) * pageSize;
    return { total, list: Array.from({ length: Math.min(pageSize, total - start) }, (_, i) => ({
      ...cashReceipt(), id: String(9223372036854775000n + BigInt(start + i))
    })) };
  };
  await h.runtime.callWxMethod('navigateTo', { url: '/pages/admin/cash-ledger/index?period=2026-11' });
  const page = getCurrentPages().at(-1);
  cashSend(overview(), cashOverview('2026-11')); cashSend(entries(), pageOf(entries(), 541)); await flush();
  while (page.data.more) {
    const loading = page.more();
    cashSend(entries(), pageOf(entries(), 541)); await loading;
  }
  assert.equal(page.data.rows.length, 541);
  assert.equal(page.data.rows.at(-1).id, '9223372036854775540');
  assert.equal(page.data.overview.month[0].value, '¥10,000.00');
  const refresh = page.loadOverview(); cashSend(overview(), null, 500); await refresh;
  assert.ok(page.data.overviewError); assert.equal(page.data.lastSuccess, '2026-12-07 11:10');
  const old = page.loadOverview(), late = overview();
  const newer = page.month({ detail: { value: '2026-12' } });
  assert.equal(page.data.overview, null); assert.equal(page.data.rows.length, 0);
  cashSend(overview(), cashOverview('2026-12')); cashSend(entries(), { total: 0, list: [] }); await newer;
  cashSend(late, cashOverview('2026-11')); await old;
  assert.equal(page.data.overview.month[0].value, '¥-2,000.00'); assert.equal(page.data.rowsReady, true);
  const revoked = page.loadEntries(); cashSend(entries(), null, 403); await revoked;
  assert.equal(page.data.overview, null); assert.equal(page.data.lastSuccess, ''); assert.match(page.data.accessError, /无法查看/);
});

async function openNovemberChannels(h) {
  const department = await h.runtime.currentPage();
  await (await department.$('button[bindtap="openChannels"]')).tap(); await flush();
  const ui = await h.runtime.currentPage(), page = getCurrentPages().at(-1);
  assert.equal(ui.path, 'pages/admin/department/channel');
  assert.equal(page.data.period, h.page.data.period);
  await (await ui.$('picker[bindchange="month"]')).trigger('change', {value:'2026-11'}); await flush();
  assert.equal(page.data.period, '2026-11');
  return { ui, page };
}

for (const role of ['boss', 'owner']) test(role + ' 老板业务 Tab 用渠道服务的关联、重复与跨月原单，显示实际净额及所选月', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T00:00:00Z') });
  const h = await setup({}, 'department', role);
  const routes = [];
  let failure = 0;
  const base = '/franchise/performance/dashboard/channel-journey';
  h.intercept((url, request) => {
    if (url !== base) return false;
    routes.push(request.data);
    const { period } = request.data;
    cashSend(request, { period, asOf: '2026-12-07', total: 3,
      groups: [{ channel: '视频号', leads: 2, visits: 0, contracts: 0, contractNetReceiptsCents: '-20000', unlinked: 1, duplicates: 1, crossMonth: 1 }],
      list: [
        { type: 'LEAD', sourceType: 'lead', sourceId: ledgerReceipt, channel: '视频号', leadId: ledgerReceipt, title: '后续线索', linkState: 'DUPLICATE', date: period + '-03' },
        { type: 'LEAD', sourceType: 'lead', sourceId: ledgerProject, title: '待关联线索', linkState: 'UNLINKED', date: period + '-02' },
        { type: 'REFUND', sourceType: 'refund', sourceId: '9223372036854775807', receiptId: ledgerReceipt,
          channel: '视频号', leadId: '9223372036854775805', title: '跨月退款', linkState: 'LINKED', crossMonth: true,
          leadDate: '2026-10-20', date: period + '-01', netReceiptCents: '-20000' }
      ] }, failure);
    return true;
  });
  const { ui, page } = await openNovemberChannels(h);
  assert.equal(routes[0].period,Home.currentPeriod());
  assert.deepEqual(routes.at(-1), { period: '2026-11', pageNo: 1, pageSize: 30 });
  const group=page.data.groups[0];
  assert.deepEqual([group.leads,group.visits,group.contracts,group.amount],['2','0','0','-200']);
  assert.match(await (await ui.$('view.channel-group')).text(), /待关联 1.*重复线索 1.*跨月 1/);
  assert.equal(await ui.$('.identifiers'),null);
  assert.equal(await ui.$('.record-detail'),null);
  const refund=await ui.$('button[bindtap="loadOriginal"][data-key="refund:9223372036854775807"]');
  assert.doesNotMatch(await refund.text(),/922337|已关联来源/);
  await refund.tap();await flush();
  assert.ok(await ui.$('.record-detail'));
  assert.ok(await ui.$('.original'));
  assert.equal(await ui.$('.identifiers'),null);
  await (await ui.$('.ids')).tap();await flush();
  assert.match(await (await ui.$('.identifiers')).text(),/9223372036854775807/);
  await refund.tap();await flush();
  assert.equal(await ui.$('.record-detail'),null);
  assert.equal(page.data.showIds,false);
  assert.deepEqual(page.data.rows.map(row => row.status), ['重复线索关系', '待补关联', '已关联来源']);
  assert.equal(page.data.rows[2].cash, '-200.00'); assert.equal(page.data.rows[2].crossMonth, true);
  assert.match(page.data.rows[2].url, /period=2026-11&type=refund&id=9223372036854775807$/);
  assert.equal(page.data.rows[1].url, '');
  failure = 500; await page.load();
  assert.equal(page.data.stale, true); assert.equal(page.data.rows.length, 3);
  failure = 403; await page.load();
  assert.equal(page.data.rows.length, 0); assert.equal(page.data.lastSuccess, '');
});

for (const role of ['boss', 'owner']) test(role + ' uses the separate read-only contract page, with exact stage and access denial', async () => {
  const h = await setup({}, 'home', role), requests = [], body = cashReceipt();
  const contractPath = '/franchise/sales/contracts/' + body.contractId + '/payment-plan';
  let failure = 0;
  h.intercept((url, request) => {
    if (url === ledgerBase + '/cash-overview') cashSend(request, cashOverview('2026-11'));
    else if (url === ledgerBase + '/cash-entries') cashSend(request, { total: 1, list: [body] });
    else if (url === contractPath) {
      requests.push(request);
      cashSend(request, { contract: { id: body.contractId, companyId: '31',
        customerId: '101', totalCents: 10000000, status: 'SIGNED', revision: 1, paymentPlanVersion: 1, signedDate: '2026-11-01' },
        stages: [{ stageId: body.stageId, label: '正式首期', amountCents: 10000000, trigger: 'ON_SIGN' }], canEdit: true }, failure);
    } else return false;
    return true;
  });
  h.auth.savePosts([{ ...h.post, orgId: '31' }]);
  await h.runtime.callWxMethod('navigateTo', { url: '/pages/admin/cash-ledger/index?period=2026-11' }); await flush();
  const ledger = await h.runtime.currentPage();
  await (await ledger.$('button.cash-tab[data-key="ALL"]')).tap();
  await (await ledger.$('button[bindtap="select"]')).tap();
  await (await ledger.$('button[data-action="contractUrl"]')).tap(); await flush();
  const ui = await h.runtime.currentPage(), page = getCurrentPages().at(-1);
  assert.equal(ui.path, 'pages/workflow/payment-plan/read');
  const stage = async () => (await ui.$('view.plan-stage')).text();
  assert.match(await stage(), /正式首期.*原单对应期次/s);
  assert.ok(!(await stage()).includes(body.stageId));
  await (await ui.$('button[bindtap="toggleIds"]')).tap();
  assert.ok((await stage()).includes(body.stageId));
  assert.ok((await (await ui.$('view.plan-summary')).text()).includes(body.contractId));
  assert.equal(await ui.$('button[bindtap="startEdit"]'), null);
  assert.equal(page.submit, undefined);
  assert.deepEqual(requests.map(request => request.method), ['GET']);
  failure = 403; await page.load(); assert.equal(page.data.record, null);
  assert.match(page.data.error, /失败|权限/);
  await h.runtime.callWxMethod('navigateBack', {});
  assert.equal(getCurrentPages().at(-1).data.selected.id, ledgerReceipt);
});

test('未日期现金用独立组读取，缺凭据与真实零和公司资料依赖分别显示', async () => {
  const h = await setup(), calls = [];
  const original = { ...cashReceipt(), date: null, projectId: null, groupKey: 'unassigned', cashClass: 'UNCLAIMED',
    missingEvidence: true, voucherFileId: null, title: '历史未归属收款' };
  h.intercept((url, request) => {
    if (!url.startsWith(ledgerBase + '/cash-')) return false;
    calls.push(request.data);
    if (url.endsWith('/cash-overview')) cashSend(request, { ...cashOverview('2026-11'),
      undated: { ...monetary('0','0','4000000','4000000','0','4000000'), recordCount: 1 },
      missingSources: { bankBalance: '账户期初与对账期末待补', companyProfit: '全公司会计成本待补' } });
    else if (url.endsWith('/cash-entries')) cashSend(request, request.data.groupKey === 'UNDATED' ? { total: 1, list: [original] } : { total: 0, list: [] });
    else cashSend(request, { row: original, receiptRevisions: [] });
    return true;
  });
  await h.runtime.callWxMethod('navigateTo', { url: '/pages/admin/cash-ledger/index?period=2026-11' }); await flush();
  const ui = await h.runtime.currentPage(), page = getCurrentPages().at(-1);
  assert.equal(page.data.overview.bankBalance, '—'); assert.equal(page.data.overview.bankSource, '账户期初与对账期末待补');
  assert.equal(page.data.overview.undated.metrics.find(item => item.key === 'netPaymentsCents').value, '¥0.00');
  await (await ui.$('button[data-key="UNDATED"]')).tap();
  await (await ui.$('button[bindtap="select"]')).tap();
  assert.match(await (await ui.$('view.cash-record-detail')).text(), /交易号或凭据待补齐/);
  assert.equal(await ui.$('button[bindtap="voucher"]'), null);
  await (await ui.$('button[bindtap="loadRevisions"]')).tap();
  assert.deepEqual(calls.at(-1), { period: '2026-11', type: 'RECEIPT', id: ledgerReceipt, undated: true });
  assert.equal(page.data.recordVerified, true);
});

test('财务归集的类别合计和待补预览分开读取，原应付入口保留所选月和完整编号', async () => {
  const h = await setup({}, 'home', 'finance-lead'), calls = [];
  const payableId = '9223372036854775806';
  const unassigned = { groupKey: 'unassigned', groupType: 'UNASSIGNED', recordCount: 2,
    ...monetary('0', '0', '0', '0', '500000', '-500000') };
  h.intercept((url, request) => {
    if (!url.startsWith(ledgerBase + '/cash-')) return false;
    calls.push(request.data);
    if (url.endsWith('/cash-overview')) {
      const data = cashOverview(request.data.period);
      cashSend(request, { ...data, groups: [...data.groups,
        { ...data.groups[0], groupKey: 'project:8', projectId: '8', netCashCents: '10000' }, unassigned] });
    } else {
      const row = { id: ledgerReceipt, date: '2026-11-08', title: '临时运输费', type: 'PAYMENT', groupKey: 'unassigned',
        cashClass: 'OTHER', amountCents: '320000', netCashCents: '-320000', payableId };
      cashSend(request, { total: 2, list: [row] });
    }
    return true;
  });
  await h.runtime.callWxMethod('navigateTo', { url: '/pages/admin/cash-ledger/index?period=2026-11' });
  await flush();
  const ui = await h.runtime.currentPage(), page = getCurrentPages().at(-1);
  assert.equal(page.data.overview.unassignedCount, 2);
  assert.equal(page.data.overview.buckets.find(bucket => bucket.key === 'PROJECT').net, '+1.51万');
  assert.ok(calls.some(call => call.groupKey === 'unassigned' && call.pageSize === 1));
  assert.match(await (await ui.$('view.cash-preview')).text(), /临时运输费.*已计入本月净付款/s);
  assert.match(page.data.pendingEntry.assignmentUrl, new RegExp('messageObject=' + payableId + '&month=2026-11$'));
  await (await ui.$('button[bindtap="toggleBucket"][data-key="PROJECT"]')).tap();
  assert.ok(await ui.$('button.cash-member[data-key="project:8"]'));
  await (await ui.$('button[bindtap="group"][data-key="unassigned"]')).tap();
  assert.deepEqual(calls.at(-1), { period: '2026-11', groupKey: 'unassigned', pageNo: 1, pageSize: 30 });
  assert.ok(await ui.$('button[bindtap="openLedger"]'));
});

test('老板资金关注按所选月份请求四个当前未结指标并打开各自原单', async () => {
  const h=await setup(), overview=homeOverview(h), calls=[];
  const keys=['projectDueReview','undatedReceipt','undatedPayable','materialPayableReview'];
  const exact='9223372036854775807', stage='9223372036854775805';
  let boardFails=false, detailFails=false;
  h.intercept((url,request)=>{
    if(!url.startsWith('/franchise/home'))return false;
    if(url==='/franchise/home/team/focus')return false;
    calls.push({url,data:request.data});
    const {period}=request.data;
    if(url==='/franchise/home') {
      const metrics=Object.fromEntries(keys.map(key=>[key,{total:1,centsExact:exact}]));
      assert.equal(request.data.receivableView,'verified-v1');
      cashSend(request,{period,role:'owner',metrics,receivableView:'verified-v1'},boardFails?500:0);
    } else if(url.endsWith('/record')) {
      cashSend(request,{id:request.data.id,title:'授权原单',status:'OPEN',original_cents:1200,amount:1200,date:null});
    } else {
      const key=url.split('/').at(-1), expense=['undatedPayable','materialPayableReview'].includes(key);
      assert.equal(request.data.receivableView,key==='undatedReceipt'?'verified-v1':undefined);
      cashSend(request,{period,page:1,pageSize:30,total:1,centsExact:'1200',monthly:false,receivableView:request.data.receivableView,rows:[{
        id:expense?exact:stage,source_id:exact,stage_id:expense?null:stage,source_type:expense?'payable':'receivable',title:'本公司原单',
        amount_cents:'1200',date:null,date_source:'UNDATED'}]},detailFails?503:0);
    }
    return true;
  });
  await overview.attach();
  overview.component.changeMonth({detail:{value:'2026-11'}});await flush();
  const template=path.resolve('miniprogram/components/home-overview/index.wxml');
  for(const key of keys){
    const card=flatten(render(template,{...overview.component.data,role:'owner'})).find(node=>node.attrs?.['data-key']===key);
    assert.ok(card);assert.equal(overview.component.data.board.metrics[key].value,'92,233,720,368,547,758.07');
    overview.component[card.attrs.bindtap]({currentTarget:{dataset:{key}}});await flush();
    const ui=await h.runtime.currentPage(), detail=getCurrentPages().at(-1);
    assert.equal(detail.data.period,'2026-11');
    assert.match(await (await ui.$('view.record')).text(),/未约定财务到期日/);
    detailFails=true;await detail.load();assert.equal(detail.data.stale,true);
    detailFails=false;
    await (await ui.$('button[bindtap="open"]')).tap();await flush();
    assert.deepEqual(calls.at(-1),{url:'/franchise/home/metrics/'+key+'/record',data:{role:'owner',period:'2026-11',
      type:['undatedPayable','materialPayableReview'].includes(key)?'payable':'receivable',id:['undatedPayable','materialPayableReview'].includes(key)?exact:stage}});
    await h.runtime.callWxMethod('navigateBack',{});await h.runtime.callWxMethod('navigateBack',{});
  }
  boardFails=true;await overview.component.load();assert.ok(overview.component.data.lastSuccess);
  overview.component.changeMonth({detail:{value:'2026-12'}});await flush();
  assert.equal(overview.component.data.lastSuccess,'');assert.equal(overview.component.data.board.metrics.undatedReceipt.value,'—');
});

if (process.env.LEDGER_PAIR_HTTP_FIXTURE) test('重放固定 Java MockMvc 业务响应到老板资金、归属、原定金和当前核算', async t => {
  const fs = require('node:fs'), { createHash } = require('node:crypto');
  const bytes = fs.readFileSync(process.env.LEDGER_PAIR_HTTP_FIXTURE), fixture = JSON.parse(bytes);
  assert.match(fixture.backendSha, /^[a-f0-9]{40}$/);
  assert.equal(fixture.backendSha, process.env.LEDGER_PAIR_BACKEND_SHA || fixture.backendSha);
  t.diagnostic('Backend ' + fixture.backendSha + ', fixture SHA-256 ' + createHash('sha256').update(bytes).digest('hex'));
  const parsed = fixture.http.map(entry => ({ ...entry, url: new URL(entry.path, 'https://fixture.invalid'), envelope: typeof entry.body === 'string' ? JSON.parse(entry.body) : entry.body }));
  const phaseBase = 'november-base', phaseLater = 'later-refund-and-unclaimed';
  const h = await setup(), matched = new Set();
  let phase = phaseBase;
  const find = (name, predicate = () => true) => parsed.find(entry => entry.phase === phase && entry.url.pathname.endsWith(name) && predicate(entry.url.searchParams));
  h.intercept((url, request) => {
    if (!url.startsWith(ledgerBase + '/')) return false;
    const query = request.data || {};
    const hit = parsed.find(entry => entry.phase === phase && entry.method === request.method && entry.url.pathname === url
      && [...entry.url.searchParams].every(([key, value]) => String(query[key]) === value)
      && Object.keys(query).length === [...entry.url.searchParams].length);
    if (hit) {
      matched.add(hit.phase + ' ' + hit.path);
      request.success({statusCode: hit.status, data: hit.envelope});
    } else if (url.endsWith('/snapshots')) {
      cashSend(request, { total: 0, list: [], pageNo: 1, pageSize: 20 });
    } else cashSend(request, null, 503);
    return true;
  });
  const projectKey = 'project:' + fixture.projectId, overview = homeOverview(h);
  await overview.attach();
  overview.component.changeMonth({ detail: { value: '2026-11' } });
  overview.component.switchTab({ currentTarget: { dataset: { tab: 'ledger' } } });
  const template = path.resolve('miniprogram/components/home-overview/index.wxml');
  const cashLink = flatten(render(template, { ...overview.component.data, role: 'owner' })).find(node => node.attrs?.bindtap === 'openCashLedger');
  assert.ok(cashLink);
  overview.component[cashLink.attrs.bindtap](); await flush();
  const ui = await h.runtime.currentPage(), page = getCurrentPages().at(-1);
  assert.equal(ui.path, 'pages/admin/cash-ledger/index');
  if (find('/cash-entries', params => params.get('groupKey') === 'ALL')) assert.equal(page.data.total, 5);
  assert.equal(page.data.overview.month[0].value, '¥10,000.00');
  assert.equal(page.data.overview.month.find(item => item.key==='contractNetReceiptsCents').value, '¥35,000.00');
  assert.equal(page.data.overview.groups.find(group => group.key === projectKey).metrics[0].value, '¥15,000.00');
  await (await ui.$('button[bindtap="toggleBucket"][data-key="PROJECT"]')).tap();
  if (page.data.view === 'summary') {
    await (await ui.$('button[bindtap="group"][data-key="' + projectKey + '"]')).tap();
  }
  const allocation = page.data.rows.find(row => row.allocationText.includes('前期定金'));
  assert.ok(allocation?.id);
  await (await ui.$('button[bindtap="select"][data-key="'+allocation.key+'"]')).tap();
  await (await ui.$('button[bindtap="loadRevisions"]')).tap();
  assert.equal(page.data.recordVerified, true);
  assert.match(await (await ui.$('view.cash-record-detail')).text(), /前期定金已抵合同期款/);
  const accountControl = await ui.$('button[bindtap="openProject"][data-action="accounting"][data-key="' + projectKey + '"]');
  await accountControl.tap(); await flush();
  const accounting = getCurrentPages().at(-1);
  assert.equal(accounting.route, 'pages/admin/accounting/index');
  assert.equal(accounting.data.row.profitText, '70,000.00'); assert.equal(accounting.data.row.costText, '30,000.00');
  assert.equal(accounting.data.row.outstandingText, '4,000.00');
  assert.equal(accounting.data.row.metrics.find(item => item.key === 'receivableCents').value, '65,000.00');
  await h.runtime.callWxMethod('navigateBack', {});
  phase = phaseLater;
  await page.loadOverview();
  const extra = page.data.overview.month;
  assert.equal(extra.find(item=>item.key==='projectOtherNetReceiptsCents').value, '¥100.00');
  assert.equal(extra.find(item=>item.key==='contractNetReceiptsCents').value, '¥35,000.00');
  assert.equal(extra.find(item=>item.key==='unclaimedNetReceiptsCents').value, '¥5.10');
  assert.equal(page.data.overview.throughToday[0].value, '¥9,905.10');
  const preview = find('/cash-entries', params => params.get('groupKey') === 'unassigned' && params.get('pageSize') === '1');
  if (preview) {
    await flush();
    assert.equal(page.data.pendingEntry.id, String(preview.envelope.data.list[0].id));
  }
  const hasFirst = find('/cash-entries', params => params.get('groupKey') === 'unassigned' && params.get('pageNo') === '1');
  if (hasFirst) {
    await (await ui.$('button[bindtap="group"][data-key="ALL"]')).tap();
    assert.equal(page.data.total, 516);
    await (await ui.$('button[bindtap="group"][data-key="unassigned"]')).tap();
    while (page.data.more && !page.data.rowError) await (await ui.$('button[bindtap="more"]')).tap();
    assert.equal(page.pageNo, 17);
    assert.equal(page.data.total, 510);
    assert.equal(page.data.rows.length, 510);
    assert.equal(new Set(page.data.rows.map(row => row.key)).size, 510);
    assert.equal(page.data.overview.month[0].value, '¥10,105.10');
  } else {
    t.diagnostic('Only the last unassigned page was recorded. Sequential loading is verified in the 541-row Page/WXML simulation.');
    const last = find('/cash-entries', params => params.get('groupKey') === 'unassigned' && params.get('pageNo') === '17');
    assert.equal(last.envelope.data.total, 510);
  }
  await page.month({ detail: { value: '2026-12' } });
  assert.equal(page.data.overview.month[0].value, '¥-200.00');
  assert.equal(page.data.rows[0].refundOrigin, fixture.receiptId);
  assert(matched.has(phaseLater + ' /franchise/finance/workbench/cash-overview?period=2026-12'));
  if (hasFirst) {
    assert.equal(matched.size, parsed.length);
    t.diagnostic(matched.size + ' captured HTTP exchanges, 17 unassigned pages and 510 distinct cash originals.');
  }
});

if (process.env.LEDGER_PAIR_PLAN_FIXTURE) test('重放固定后端老板合同响应并核验长编号边界', async t => {
  const bytes=require('node:fs').readFileSync(process.env.LEDGER_PAIR_PLAN_FIXTURE), fixture=JSON.parse(bytes);
  assert.equal(fixture.backendSha,process.env.LEDGER_PAIR_BACKEND_SHA||fixture.backendSha);
  t.diagnostic('Backend '+fixture.backendSha+', contract SHA-256 '+require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
  for (const role of ['boss','owner']) {
    const entry=fixture.http.find(row=>row.role===role&&row.method==='GET');
    assert.equal(entry.status,200);
    const envelope=typeof entry.body==='string'?JSON.parse(entry.body):entry.body;
    assert.equal(envelope.code,0);
    const contractId=entry.path.match(/\/contracts\/(\d+)\/payment-plan$/)[1], contract=envelope.data.contract;
    const h=await setup({},'home',role);
    h.auth.savePosts([{...h.post,orgId:String(contract.companyId)}]);
    h.intercept((url,request)=>{
      if(url!==entry.path)return false;
      request.success({statusCode:entry.status,data:envelope});return true;
    });
    await h.runtime.callWxMethod('navigateTo',{url:'/pages/workflow/payment-plan/read?contractId='+contractId});await flush();
    const page=getCurrentPages().at(-1), ui=await h.runtime.currentPage();
    assert.equal(ui.path,'pages/workflow/payment-plan/read');
    assert.equal(await ui.$('[bindtap="startEdit"]'),null);
    const ids=[contract.id,contract.customerId,contract.assetId,...envelope.data.stages.map(row=>row.stageId??row.id)];
    if(ids.some(id=>typeof id==='number'&&!Number.isSafeInteger(id))) {
      assert.equal(page.data.record,null);
      assert.match(page.data.error,/响应不匹配/);
      t.diagnostic(role+': captured controller authorized GET; recorder encoded unsafe IDs as numbers and the client rejected them.');
    } else {
      assert.equal(page.data.record.id,contractId);
      assert.ok(page.data.record.rows.length);
      assert.equal(page.data.record.assetId,contract.assetId||'');
      assert.deepEqual(page.data.record.rows.map(row=>row.stageId),envelope.data.stages.map(row=>row.stageId??row.id));
    }
  }
});

if(process.env.LEDGER_PAIR_CHANNEL_FIXTURE)for(const role of ['boss','owner'])test(role+' 重放固定后端渠道和三类原单到业务正常入口',async t=>{
  const bytes=require('node:fs').readFileSync(process.env.LEDGER_PAIR_CHANNEL_FIXTURE), fixture=JSON.parse(bytes);
  assert.equal(fixture.backendSha,process.env.LEDGER_PAIR_BACKEND_SHA||fixture.backendSha);
  t.diagnostic('Backend '+fixture.backendSha+', channel SHA-256 '+require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T00:00:00Z') });
  const h=await setup({},'department',role);
  h.intercept((url,request)=>{
    if(!url.startsWith('/franchise/performance/dashboard/channel-journey'))return false;
    const hit=fixture.http.find(item=>{
      const target=new URL(item.path,'https://fixture.invalid');
      return (!item.role||item.role===role)&&target.pathname===url&&[...target.searchParams].every(([key,value])=>value===String(request.data[key]));
    });
    assert.ok(hit,'uncaptured route '+url);
    request.success({statusCode:hit.status,data:typeof hit.body==='string'?JSON.parse(hit.body):hit.body});
    return true;
  });
  const { ui, page } = await openNovemberChannels(h);
  assert.equal(page.data.total,7);
  assert.ok(page.data.rows.some(row=>row.status==='重复线索关系'));
  assert.ok(page.data.rows.some(row=>row.status==='待补关联'));
  for(const key of ['lead:102','visit:12','introduction:10']){
    await (await ui.$('button[bindtap="loadOriginal"][data-key="'+key+'"]')).tap();
    assert.equal(page.data.selected,key);assert.ok(page.data.sourceInfo);assert.equal(page.data.sourceError,'');
  }
  await page.month({detail:{value:'2026-12'}});
  assert.equal(page.data.total,2);
  assert.ok(page.data.rows.every(row=>row.crossMonth&&row.receiptId&&row.cash.startsWith('-')));
});
test('老板和经营者只取实际消费的数据，当天状态和所选期间各走实际入口', async () => {
  for(const role of ['boss','owner']) {
    const h=await setup({business:true,summary:true},'home',role), overview=homeOverview(h);
    await overview.attach();
    assert.equal(h.page.data.desk.home.engineering.available,true);
    assert.equal(h.nodes().filter(n=>hasClass(n,'home-project-row')).length,3);
    assert.equal(overview.component.data.board.metrics.signed.known,true);
    assert.deepEqual(h.calls.filter(row=>row.url==='/franchise/home').map(row=>row.data),[{role:'owner',period:h.page.platPeriod,receivableView:'verified-v1'}]);
    await clickRange(h.page,'year');await flush();
    assert.equal(h.page.data.desk.period,Home.currentPeriod());
    assert.equal(h.calls.filter(row=>row.url==='/franchise/home').at(-1).data.period,Home.currentPeriod());
    assert.equal(h.calls.filter(row=>row.url===ownerRoute).at(-1).data.range,'year');
    h.page.retryHome();h.page.onShow();await flush();
    for(const route of unusedHomeRoutes)assert.equal(h.calls.filter(row=>row.url===route).length,0,route);
    assert.equal(h.page.platSummary,null);assert.equal(h.page.data.homeRefreshError,false);
  }
});
test('经营页面继续读取被消费的绩效汇总、目标和经营数据', async()=>{
  const h=await setup({},'finance');
  for(const route of unusedHomeRoutes.slice(2))assert.equal(h.calls.filter(row=>row.url===route).length,1,route);
  assert.equal(h.page.platSummary.summary.departments.business['auto:collectionsAmount'],1234500);
  assert.equal(h.page.data.desk.ledger.inTotal,'¥12,345.00');
  assert.equal(h.calls.filter(row=>row.url===focusRoute).length,0);
});

test('经营页按北京时间跨月，设备时区不同也读取正确月份的到账额', async t => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'UTC';
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-30T15:59:59Z') });
  for (const [instant, month] of [
    ['2026-11-30T15:59:59Z', '2026-11'],
    ['2026-11-30T16:00:00Z', '2026-12']
  ]) {
    t.mock.timers.setTime(Date.parse(instant));
    const h = await setup({}, 'finance');
    assert.equal(h.page.data.desk.period, month);
    assert.equal(h.calls.find(row => row.url.endsWith('/operating/analytics')).data.period, month);
    assert.equal(h.page.data.desk.ledger.inTotal, '¥12,345.00');
  }
});

async function ownerOverviewFixture(h) {
  const mod=path.resolve(__dirname,'../miniprogram/components/home-overview/index');
  let def;const previous=global.Component;
  try {global.Component=d=>{def=d;};delete require.cache[require.resolve(mod)];require(mod);}finally{global.Component=previous;delete require.cache[require.resolve(mod)];}
  const Home=require('../miniprogram/utils/home-metrics');const facts=Object.fromEntries(Object.keys(Home.labels).map(k=>[k,{total:2,cents:350000}]));
  assert.ok(h.nodes().some(n=>n.tag==='home-overview'&&n.attrs.role==='owner'));
  return h.runtime.mountFixture({file:mod+'.wxml',data:{role:'owner',tab:'operating',month:'2026-11',board:Home.view('owner',{metrics:facts})},methods:{switchTab:def.methods.switchTab,metric(e){return def.methods.metric.call({...this,properties:{role:'owner'}},e);}}});
}

test('经营与账本切换对应指标，工程交付和资金关注持续可见',async()=>{
  const h=await setup(), p=await ownerOverviewFixture(h);
  assert.ok(await p.$('[data-key="signed"]'));assert.equal(await p.$('[data-key="net"]'),null);
  await(await p.$('[data-tab="ledger"]')).tap();assert.ok(await p.$('[data-key="net"]'));assert.equal(await p.$('[data-key="signed"]'),null);
  for(const k of ['building','delivered','attention','dueReceipt','soonPayable'])assert.ok(await p.$('[data-key="'+k+'"]'),k);
  await(await p.$('[data-tab="operating"]')).tap();assert.ok(await p.$('[data-key="signed"]'));
});

test('经营指标打开所选月份及岗位的明细',async()=>{
  const h=await setup(),p=await ownerOverviewFixture(h);await(await p.$('[data-key="signed"]')).tap();await flush();
  const detail=getCurrentPages().at(-1);assert.equal(detail.route,'pages/home-metrics/index');assert.equal(detail.role,'owner');assert.equal(detail.data.key,'signed');assert.equal(detail.data.period,'2026-11');
});

test('普通失败保留重点工程，成功空结果才显示真实空态', async () => {
  const h = await setup();
  h.failure('projects',true);await h.page.refreshHomeModules();await flush();
  assert.equal(h.page.data.desk.home.engineering.sites.length,3);assert.ok(h.page.ownerProjectsError);
  h.failure('projects',false);h.focusRows.length=0;
  await h.page.refreshHomeModules();await flush();
  assert.equal(h.page.data.desk.home.engineering.sites.length,0);
  const empty=h.nodes().find(n=>hasClass(n,'home-empty'));assert.ok(empty);assert.equal(text(empty),'当前暂无在办项目');
});

test('老板首页切期只影响发生数据；换岗与迟到响应不会恢复旧模块内容', async () => {
  const h = await setup();
  const originalProjects = h.page.ownerProjects;
  clickRange(h.page,'year'); await flush();
  assert.deepEqual(h.page.ownerProjects,originalProjects);assert.equal(h.calls.filter(row=>unusedHomeRoutes.includes(row.url)).length,0);
  const delayed = deferred();
  h.intercept((url, options) => {
    if (url !== focusRoute) return false;
    delayed.promise.then(() => options.success({statusCode:200,data:{code:0,data:focusResponse([{id:'late',title:'旧岗位工程',note:'IN_PROGRESS'}])}}));
    return true;
  });
  const oldRequest = h.page.refreshHomeModules();
  const next = {...h.post,postId:'new-boss',orgId:'new-store'};
  h.auth.savePosts([next]); h.auth.switchPost(next.postId);
  h.customers.length=0; h.commissions.length=0; h.focusRows.length=0; h.intercept(() => false);
  await h.page.refreshHomeModules(); delayed.resolve(); await oldRequest; await flush();
  assert.deepEqual(h.page.data.desk.home.engineering.sites,[]);
  assert.equal(h.page.data.expandedBusiness,''); assert.equal(h.page.data.expandedEngineering,'');
});

// Append after the existing definitions in scripts/verify-boss-home.cjs.
// Read-only review: these tests were executed via Module._compile without editing the worktree.
test('warm network errors keep the actual team and focus nodes mounted',async()=>{
 const h=departmentFixture();h.page.onShow();await h.settle();
 const file=path.resolve(__dirname,'../miniprogram/pages/admin/department/index.wxml');
 assert.ok(flatten(render(file,h.page.data)).some(n=>hasClass(n,'team')));
 h.page.onShow();const failure=h.pending.find(x=>!x.done&&x.kind==='home');failure.done=true;failure.reject({code:500,message:'临时失败'});await flush();
 assert.ok(flatten(render(file,h.page.data)).some(n=>hasClass(n,'team')),'loaded team nodes were removed after a background refresh error');
});
test('hide and return release stale focus pagination loading state',async()=>{
 const h=departmentFixture();h.page.onShow();await h.settle();h.page.data.focusMore=true;h.page.showFocus();
 const expansion=h.page.expandFocus();assert.equal(h.page.data.focusBusy,true);
 h.page.onHide();h.page.onShow();await h.settle();await expansion;
 assert.equal(h.page.data.focusBusy,false,'load-more remains disabled after the invalidated request returns');
});
test('hide and return recover a selected member request',async()=>{
 const h=departmentFixture();h.page.onShow();await h.settle();h.page.showMember({currentTarget:{dataset:{id:'m1'}}});
 assert.equal(h.page.data.memberBusy,true);h.page.onHide();h.page.onShow();await h.settle();await h.settle();
 assert.equal(h.page.data.memberBusy,false,'the retained member sheet remains stuck loading');
});
test('repeated owner-home taps do not redirect to the just reached page again',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=departmentFixture();h.page.switchWorkspaceTab=()=>false;h.tap('home');t.mock.timers.tick(100);h.tap('home');
 assert.equal(h.navigation.length,1);h.page.route='pages/admin/home/index';h.navigation[0].complete();t.mock.timers.tick(100);
 assert.equal(h.navigation.length,1,'a queued tap to the current non-native owner page adds a second transition');
});
test('focus pagination rejects a same-session role change',async()=>{
 const h=departmentFixture();h.page.onShow();await h.settle();h.page.data.focusMore=true;
 const pending=h.page.expandFocus();h.state.post={...h.state.post,roleCode:'sales'};
 const response=h.pending.find(x=>!x.done&&x.kind==='focus');response.done=true;response.resolve({rows:[{id:'restricted',title:'旧老板范围'}],total:2,more:false});await pending;
 assert.equal(h.page.data.focus.some(row=>row.id==='restricted'),false,'the pagination response crossed a role boundary');
});


test('owner focus pagination waits for a full refresh instead of racing the first page',async()=>{
 const h=departmentFixture();h.page.onShow();await h.settle();h.page.data.focusMore=true;
 const refresh=h.page.reload(),before=h.pending.length;
 await h.page.expandFocus();assert.equal(h.pending.length,before);
 const nodes=flatten(render(path.resolve(__dirname,'../miniprogram/pages/admin/department/index.wxml'),{...h.page.data,focusOpen:true}));
 assert.equal(nodes.find(n=>n.tag==='button'&&n.attrs.bindtap==='expandFocus').attrs.disabled,true);
 await h.settle();await refresh;assert.equal(h.page.data.refreshing,false);
});

// Append after departmentFixture / flush in scripts/verify-boss-home.cjs.
// Independently reproduced in memory without modifying the F08 worktree.
test('loaded member sheet is refreshed after returning from a source record',async()=>{
 const h=departmentFixture();h.page.onShow();await h.settle();h.page.showMember({currentTarget:{dataset:{id:'m1'}}});await h.settle();
 assert.equal(h.page.data.records.length,1);const count=h.pending.filter(x=>x.kind==='member').length;
 h.page.onHide();h.page.onShow();await h.settle();
 assert.ok(h.pending.filter(x=>x.kind==='member').length>count,'retained selected member rows never revalidate on return');
});
test('interrupted member append retains all loaded pages after resuming',async()=>{
 const h=departmentFixture();h.page.onShow();await h.settle();h.page.showMember({currentTarget:{dataset:{id:'m1'}}});
 let item=h.pending.find(x=>!x.done&&x.kind==='member');item.done=true;item.resolve({rows:[{id:'page-1',title:'第一页'}],more:true});await flush();
 const second=h.page.memberRows(true);item=h.pending.find(x=>!x.done&&x.kind==='member');item.done=true;item.resolve({rows:[{id:'page-2',title:'第二页'}],more:true});await second;
 assert.equal(h.page.data.records.length,2);const third=h.page.memberRows(true);
 h.page.onHide();h.page.onShow();await h.settle();await third;
 item=h.pending.find(x=>!x.done&&x.kind==='member');assert.ok(item);item.done=true;item.resolve({rows:[{id:'page-1',title:'第一页刷新'}],more:true});await flush();
 assert.equal(h.page.data.records.length,2,'resumed member reload shrinks the visible retained list to the first page');
 item=h.pending.find(x=>!x.done&&x.kind==='member');assert.ok(item);item.done=true;item.resolve({rows:[{id:'page-2',title:'第二页刷新'}],more:false});await flush();assert.equal(h.page.data.records.length,2);assert.equal(h.page.data.records[1].title,'第二页刷新');
});

test('first owner reads that fail never invent zero metrics or cached projects',async()=>{
 const h=await setup({projects:true});
 assert.equal(h.page.data.desk.home.engineering.available,false);assert.equal(h.page.data.desk.home.engineering.sites.length,0);assert.equal(h.page.data.desk.ledger.inTotal,'—');
});
test('same-scope duplicate shows retain all owner cards and share pending domain reads',async()=>{
 const h=await setup(),before=JSON.stringify([h.page.data.desk.home,h.page.platSummary]);const held=[];
 h.intercept((url,o)=>{if(url===focusRoute){held.push(o);return true;}return false;});
 const start=h.calls.length;h.page.onShow();h.page.onShow();
 assert.equal(JSON.stringify([h.page.data.desk.home,h.page.platSummary]),before);
 await flush();for(const url of [focusRoute,'/platform/profile/mine'])assert.equal(h.calls.slice(start).filter(c=>c.url===url).length,1,url);
 assert.equal(h.nodes().filter(n=>hasClass(n,'home-project-row')).length,3);
 assert(h.nodes().some(n=>n.tag==='#text'&&n.text.includes('更新中')));
 held[0].success({statusCode:200,data:{code:0,data:focusResponse(h.focusRows)}});await flush();assert.equal(h.page.data.homeRefreshing,false);
});
test('an ordinary project refresh failure keeps mounted rows and retries from the existing heading',async()=>{
 const h=await setup();h.failure('projects',true);await h.page.refreshHomeModules();await flush();
 assert.equal(h.nodes().filter(n=>hasClass(n,'home-project-row')).length,3);assert(h.nodes().some(n=>n.tag==='#text'&&n.text.includes('更新失败')));
 h.failure('projects',false);const p=await h.runtime.currentPage();const retry=await p.$('.home-section-heading button');await retry.tap();await flush();
 assert(!h.page.ownerProjectsError);assert.equal(h.page.data.desk.home.engineering.sites.length,3);
});
test('owner summaries retain a failed domain while applying the other domain latest response',async()=>{
 const h=await setup({},'finance'),oldSummary=structuredClone(h.page.platSummary.summary);
 h.intercept((url,o)=>{if(url.endsWith('/tasks/summary')){setImmediate(()=>o.success({statusCode:200,data:{code:500,msg:'offline'}}));return true;}if(url.endsWith('/operating/analytics')){setImmediate(()=>o.success({statusCode:200,data:{code:0,data:{trend:[{period:h.page.platPeriod,incomeCents:990000,paidCents:0,netCents:990000}],totals:{}}}}));return true;}return false;});
 await h.page.refreshPlatSummary();await flush();assert.deepEqual(h.page.platSummary.summary,oldSummary);assert.equal(h.page.platSummary.operating.trend[0].incomeCents,990000);assert.equal(h.page.platDegraded,true);
 const oldOperating=structuredClone(h.page.platSummary.operating);
 h.intercept((url,o)=>{if(url.endsWith('/operating/analytics')){setImmediate(()=>o.success({statusCode:200,data:{code:500,msg:'offline'}}));return true;}if(url.endsWith('/tasks/summary')){setImmediate(()=>o.success({statusCode:200,data:{code:0,data:{departments:{business:{'auto:collectionsAmount':2220000}}}}}));return true;}return false;});
 await h.page.refreshPlatSummary();await flush();assert.deepEqual(h.page.platSummary.operating,oldOperating);assert.equal(h.page.platSummary.summary.departments.business['auto:collectionsAmount'],2220000);assert.equal(h.page.platOperatingDegraded,true);
});
test('same-post owner permission and organization changes clear every cached module before pending reads return',async()=>{
 for(const change of [{roleCode:'owner'},{orgType:'headquarters'},{permissions:['changed:scope']},{tenantId:'another-tenant'},{userId:'another-user'}]){
  const h=await setup(),old=[];h.intercept((url,o)=>{if(url===focusRoute){old.push(o);return true;}return false;});h.page.refreshHomeModules();await flush();
  h.auth.savePosts([{...h.post,...change}]);const held=[];h.intercept((url,o)=>{if(url.startsWith('/franchise/')){held.push(o);return true;}return false;});h.page.onShow();
  assert.equal(h.page.ownerProjects,null,JSON.stringify(change));assert.equal(h.page.ownerCustomers,null);assert.equal(h.page.platSummary,null);assert.equal(h.page.data.desk.home.engineering.sites.length,0);
  old[0].success({statusCode:200,data:{code:0,data:focusResponse([{id:'old-scope',note:'IN_PROGRESS'}])}});await flush();assert.equal(h.page.ownerProjects,null);
  h.page.onUnload();for(const o of held)o.success({statusCode:200,data:{code:0,data:[]}});await flush();
 }
});
test('hidden owner reads cannot merge with a return or overwrite its new projects, performance or profile',async()=>{
 for(const leave of ['onHide','onUnload']){
  const h=await setup(),held=[];
  h.intercept((url,o)=>{if([focusRoute,'/platform/profile/mine'].includes(url)){held.push({url,o});return true;}return false;});h.page.onShow();await flush();
  const start=h.calls.length;h.page[leave]();h.intercept(()=>false);h.page.onShow();await flush();
  for(const url of [focusRoute,'/platform/profile/mine'])assert.equal(h.calls.slice(start).filter(c=>c.url===url).length,1,url);
  const latest=JSON.stringify(h.page.data.desk);for(const {url,o}of held)o.success({statusCode:200,data:{code:url==='/platform/profile/mine'?0:403,data:{nickname:'旧姓名'}}});await flush();assert.equal(JSON.stringify(h.page.data.desk),latest);
 }
});
test('current owner denial representations clear all retained summaries and project data',async()=>{
 const original=Home.teamFocus;
 try{for(const error of [{code:401},{code:403},{status:401},{status:403},{statusCode:401},{statusCode:403},{code:1103000002},{postInvalid:true}]){
  Home.teamFocus=original;const h=await setup();Home.teamFocus=async()=>{throw error;};await h.page.refreshHomeModules();await flush();
  assert.equal(h.page.ownerProjects,null,JSON.stringify(error));assert.equal(h.page.ownerCustomers,null);assert.equal(h.page.platSummary,null);assert.equal(h.page.data.desk.home.engineering.sites.length,0);
 }}finally{Home.teamFocus=original;}
});
test('month changes clear only the financial snapshot and reject late previous-period responses',async()=>{
 const h=await setup({},'finance'),projects=h.page.ownerProjects,customers=h.page.ownerCustomers,held=[];
 h.intercept((url,o)=>{if(url.includes('/performance/')){held.push(o);return true;}return false;});h.page.refreshPlatSummary();await flush();
 h.intercept(()=>false);h.page.month({detail:{value:'2026-10'}});assert.equal(h.page.platSummary,null);assert.equal(h.page.ownerProjects,projects);assert.equal(h.page.ownerCustomers,customers);await flush();
 const latest=JSON.stringify(h.page.platSummary);for(const o of held)o.success({statusCode:200,data:{code:0,data:{departments:{private:'previous-month'}}}});await flush();assert.equal(JSON.stringify(h.page.platSummary),latest);
});


test('owner project retry starts a new read even when another home domain is still pending',async()=>{
 const h=await setup(),old=[];
 h.intercept((url,o)=>{if(url==='/platform/profile/mine'){old.push(o);return true;}if(url===focusRoute){setImmediate(()=>o.success({statusCode:200,data:{code:500,msg:'项目网络失败'}}));return true;}return false;});
 h.page.onShow();await flush();assert(h.page.ownerProjectsError);assert.equal(old.length,1);const start=h.calls.length;
 h.intercept(()=>false);const p=await h.runtime.currentPage();await(await p.$('.home-section-heading button')).tap();await flush();
 assert.equal(h.calls.slice(start).filter(c=>c.url===focusRoute).length,1,'explicit retry was swallowed by the other domain pending flight');
 assert.equal(h.page.ownerProjectsError,'');assert.equal(h.page.data.desk.home.engineering.sites.length,3);
 for(const o of old)o.success({statusCode:200,data:{code:0,data:{list:[],total:0}}});await flush();
});
test('owner summary retry starts a fresh failed domain while the parallel summary domain is pending',async()=>{
 const h=await setup({},'finance'),old=[];
 h.intercept((url,o)=>{if(url.endsWith('/tasks/summary')){old.push(o);return true;}if(url.endsWith('/operating/analytics')){setImmediate(()=>o.success({statusCode:200,data:{code:500,msg:'经营网络失败'}}));return true;}return false;});
 h.page.refreshPlatSummary();await flush();assert.equal(h.page.platOperatingDegraded,true);const start=h.calls.length;
 h.intercept(()=>false);h.page.retryHome();await flush();
 assert.equal(h.calls.slice(start).filter(c=>c.url.endsWith('/operating/analytics')).length,1,'explicit retry must not merge into the failed read batch');
 assert.equal(h.page.platOperatingDegraded,false);
 for(const o of old)o.success({statusCode:200,data:{code:0,data:{departments:{}}}});await flush();
});
test('current owner denial followed by same-scope retry cannot revive any earlier domain owner',async()=>{
 const h=await setup(),old=[];
 h.intercept((url,o)=>{if(url===focusRoute){old.push({url,o});return true;}if(url==='/platform/profile/mine'){setImmediate(()=>o.success({statusCode:200,data:{code:403,msg:'当前权限拒绝'}}));return true;}return false;});
 h.page.onShow();await flush();assert.equal(h.page.ownerProjects,null);assert.equal(h.page.ownerCustomers,null);assert.equal(h.page.platSummary,null);assert.equal(h.page.platProfileName,'');
 const fresh=[];h.intercept((url,o)=>{if(url==='/platform/todos')return false;fresh.push(o);return true;});h.page.retryHome();await flush();
 for(const{url,o}of old)o.success({statusCode:200,data:{code:0,data:url===focusRoute?focusResponse([{id:'old-private',title:'旧权限工程',note:'IN_PROGRESS'}]):url==='/platform/profile/mine'?{nickname:'旧姓名'}:{departments:{business:{private:'old'}}}}});await flush();
 assert.equal(h.page.ownerProjects,null);assert.equal(h.page.platSummary,null);assert.equal(h.page.platProfileName,'');assert.equal(h.page.data.desk.home.engineering.sites.length,0);
 for(const o of fresh)o.success({statusCode:200,data:{code:0,data:o.url.includes('/profile/mine')?{nickname:'当前姓名'}:focusResponse(h.focusRows)}});await flush();
 assert.equal(h.page.data.homeRefreshError,false);assert.equal(h.page.data.homeAccessError,'');assert.equal(h.page.data.desk.name,'当前姓名');
 assert.equal(h.page.data.desk.home.engineering.sites.length,3);
});
test('owner archive confirmation forces a new summary batch instead of joining its pre-archive read',async()=>{
 const h=await setup({},'finance'),old=[],writes=[];
 h.intercept((url,o)=>{if(url.endsWith('/operating/snapshot')){writes.push(o);return true;}if(url.includes('/performance/')){old.push(o);return true;}return false;});
 h.page.refreshPlatSummary();await flush();h.page.archivePlatSnapshot();await flush();assert.equal(writes.length,1);const start=h.calls.length;
 h.intercept(()=>false);writes[0].success({statusCode:200,data:{code:0,data:{}}});await flush();
 for(const url of ['/franchise/performance/tasks/summary','/franchise/performance/goals','/franchise/performance/operating/analytics'])assert.equal(h.calls.slice(start).filter(c=>c.url===url).length,1,url);
 const latest=JSON.stringify(h.page.platSummary);for(const o of old)o.success({statusCode:200,data:{code:0,data:{departments:{private:'pre-archive'}}}});await flush();assert.equal(JSON.stringify(h.page.platSummary),latest);
});

test('同月资金等总数替换后重读汇总和当前分组，不混接新旧明细页',async()=>{
 const h=await setup(), requests=[];
 let revision='initial', ids=Array.from({length:31},(_,i)=>String(1000-i));
 h.intercept((url,request)=>{
  if(!url.startsWith(ledgerBase+'/cash-'))return false;
  requests.push({url,data:request.data});
  if(url.endsWith('/cash-overview')) cashSend(request,{...cashOverview('2026-11'),revision});
  else {
   const start=(request.data.pageNo-1)*request.data.pageSize;
   cashSend(request,{revision,total:ids.length,list:ids.slice(start,start+request.data.pageSize).map(id=>({...cashReceipt(),id}))});
  }
  return true;
 });
 await h.runtime.callWxMethod('navigateTo',{url:'/pages/admin/cash-ledger/index?period=2026-11'});await flush();
 const page=getCurrentPages().at(-1);
 await page.showEntries(ledgerGroup);
 assert.equal(page.data.rows[0].id,'1000');
 revision='replacement';ids=['1001',...ids.slice(0,-1)];
 await page.more();
 assert.equal(page.data.groupKey,ledgerGroup);
 assert.equal(page.data.overview.revision,revision);
 assert.equal(page.data.rows[0].id,'1001');assert.equal(page.data.rows.length,30);
 assert.equal(requests.filter(row=>row.url.endsWith('/cash-overview')).length,2);
 await page.more();
 assert.equal(new Set(page.data.rows.map(row=>row.id)).size,31);assert.equal(page.data.more,false);
});

test('月度资金核对已修订原单时，同月项目明细和汇总一起重新读取', async () => {
  const h = await setup(), reads = [];
  let revision = 'v1', amount = '9800', version = 1;
  h.intercept((url, request) => {
    if (!url.startsWith(ledgerBase + '/cash-')) return false;
    reads.push({ endpoint: url.split('/').at(-1), data: request.data });
    const row = { ...cashReceipt(), amountCents: amount, netCashCents: amount, receiptRevisionVersion: version };
    if (url.endsWith('/cash-overview')) {
      const data = cashOverview(request.data.period);
      const facts = monetary(amount, '0', '0', amount, '0', amount);
      cashSend(request, { ...data, revision, month: facts, groups: [{ ...data.groups[0], ...facts }] });
    } else if (url.endsWith('/cash-entries')) cashSend(request, { total: 1, list: [row], revision });
    else cashSend(request, { row, receiptRevisions: [] });
    return true;
  });
  await h.runtime.callWxMethod('navigateTo', { url: '/pages/admin/cash-ledger/index?period=2026-11' });
  await flush();
  const page = getCurrentPages().at(-1), ui = await h.runtime.currentPage();
  await page.showEntries(ledgerGroup);
  assert.equal(page.data.overview.month[0].value, '¥98.00');
  assert.equal(page.data.rows[0].amount, '¥98.00');
  assert.equal(page.data.more, false);
  const selected = await ui.$('button[bindtap="select"]');
  await selected.tap();
  const before = reads.length;
  revision = 'v2'; amount = '10000'; version = 2;
  await (await ui.$('button[bindtap="loadRevisions"]')).tap();
  await flush();
  assert.deepEqual(reads.slice(before).map(call => call.endpoint), ['cash-record', 'cash-overview', 'cash-entries']);
  assert.ok(reads.slice(before).every(call => call.data.period === '2026-11'));
  assert.equal(reads.at(-1).data.groupKey, ledgerGroup);
  assert.equal(reads.at(-1).data.pageNo, 1);
  assert.equal(page.data.overview.month[0].value, '¥100.00');
  assert.equal(page.data.selectedGroup.metrics[0].value, '¥100.00');
  assert.equal(page.data.rows[0].amount, '¥100.00');
  assert.equal(page.data.rows[0].revisionVersion, '2');
  await (await ui.$('button[bindtap="select"]')).tap();
  const stable = reads.length;
  await (await ui.$('button[bindtap="loadRevisions"]')).tap();
  assert.deepEqual(reads.slice(stable).map(call => call.endpoint), ['cash-record']);
  assert.equal(page.data.recordVerified, true);
});

test('月度资金连续分版后，页面重试按钮恢复汇总和同组第一页', async () => {
  const h = await setup(), reads = [];
  let split = false;
  h.intercept((url, request) => {
    if (!url.startsWith(ledgerBase + '/cash-')) return false;
    const endpoint = url.split('/').at(-1);
    reads.push({ endpoint, data: request.data });
    if (endpoint === 'cash-overview') cashSend(request, { ...cashOverview(request.data.period), revision: 'stable' });
    else cashSend(request, { total: 1, list: [cashReceipt()], revision: split ? 'different' : 'stable' });
    return true;
  });
  await h.runtime.callWxMethod('navigateTo', { url: '/pages/admin/cash-ledger/index?period=2026-11' });
  await flush();
  const page = getCurrentPages().at(-1), ui = await h.runtime.currentPage();
  await page.showEntries(ledgerGroup);
  split = true;
  const before = reads.length;
  await page.reload();
  assert.deepEqual(reads.slice(before).map(call => call.endpoint), ['cash-overview', 'cash-entries', 'cash-overview', 'cash-entries']);
  assert.match(page.data.overviewError, /重新加载汇总和明细/);
  assert.equal(page.data.rowsReady, false);
  const retry = await ui.$('view.owner-error button');
  assert.ok(retry);
  split = false;
  const recover = reads.length;
  await retry.tap();
  await flush();
  assert.deepEqual(reads.slice(recover).map(call => call.endpoint), ['cash-overview', 'cash-entries']);
  assert.equal(reads.at(-1).data.groupKey, ledgerGroup);
  assert.equal(reads.at(-1).data.pageNo, 1);
  assert.equal(page.data.overviewError, '');
  assert.equal(page.data.rowsReady, true);
  assert.equal(page.data.rows[0].id, ledgerReceipt);
});

const Dashboard = require('../miniprogram/pages/admin/dashboard');

test('老板首页同排日周月年，定稿四格数据分清期间与当前，部门保留原有六项指标',async()=>{
  const h=await setup({}),period=h.page.platPeriod,ui=await h.runtime.currentPage();
  const month=Home.currentPeriod(),anchor=CRM.today(),held=[];
  const today=Object.fromEntries(Object.keys(Home.labels).map(key=>[key,{total:2,centsExact:'0'}]));
  today.dueReceipt={total:2,centsExact:'16500000',overdue_count:1,overdueCentsExact:'15000000'};
  h.page.overview({detail:{month,result:{period:month,metrics:today},error:'',loading:false}});
  h.intercept((url,req)=>{
    if(url!==ownerRoute)return false;
    held.push(req);return true;
  });
  assert.equal(h.page.data.ownerRange,'month');
  assert.deepEqual(h.nodes().filter(n=>hasClass(n,'range-choice')).map(text),['日','周','月','年']);
  const before=h.page.data.platformTodos;
  const calls=h.calls.length;
  const dayTap=(await ui.$('button[data-range="day"]')).tap();await flush();
  const weekTap=(await ui.$('button[data-range="week"]')).tap();await flush();
  assert.equal(held.length,2);
  assert.deepEqual(held.map(req=>[req.data.range,req.data.asOf,req.data.includeCurrent]),[['day',anchor,false],['week',anchor,false]]);
  cashSend(held[1],periodBoard(held[1].data,{signed:evidence('signed',3,'87620002')}));
  cashSend(held[0],periodBoard(held[0].data,{signed:evidence('signed',99,'99990000')}));
  await Promise.all([dayTap,weekTap]);await flush();
  const board=h.page.data.board;
  assert.deepEqual(board.large.map(item=>item.value),['87.62','0']);
  assert.deepEqual(board.counts.map(item=>[item.label,item.value,item.unit]),[
    ['新增客户','0','人'],['新增签约','3','单'],['在建项目','2','个'],['待交付','2','个']]);
  assert.deepEqual(board.business.map(item=>item.key),['newCustomers','visits','videoPublications','handover']);
  assert.deepEqual(board.engineering.map(item=>item.key),['building','overdueNodes','projectDueAmount','materialDifference']);
  assert.deepEqual([board.engineering[3].value,board.engineering[3].caption],['—','暂无可比预算']);
  assert.equal(board.overdueCount,1);assert.equal(board.overdue.value,'15');
  assert.equal(h.page.platPeriod,period);assert.deepEqual(h.page.data.platformTodos,before);
  assert.equal(h.calls.slice(calls).some(call=>call.url==='/platform/todos'),false);
  assert.doesNotMatch(h.nodes().map(text).join(''),/在建、待交付按当前状态/);
  const oldDepartment=Dashboard.metrics({metrics:today},period);
  assert.deepEqual(oldDepartment.business.map(item=>item.key),['newCustomers','visits','videoPublications','handover']);
  assert.equal(oldDepartment.budget.unit,'项');assert.equal(oldDepartment.engineeringSmall.find(x=>x.key==='materials').unit,'单');
});

test('老板首页和业务部门的待移交同用明细项数，不改变原单范围',async()=>{
  const h=await setup({},'home','boss',[]);
  const period=h.page.platPeriod;
  const fact={key:'handover',label:'待移交',unit:'项',total:2,centsExact:'0',monthly:false,note:'待移交的客户与历史业务。'};
  const rows=[
    {id:'991',title:'待移交客户',subtitle:'待移交',date:'2026-12-17',source_type:'customer_handover',source_id:'991',customer_id:'991',amount:0},
    {id:'992',title:'退回待移交客户',subtitle:'RETURNED',date:'2026-12-17',source_type:'customer_handover',source_id:'992',customer_id:'993',amount:0}
  ];
  h.intercept((url,req)=>{
    if(url==='/franchise/home')cashSend(req,{period:req.data.period,metrics:{handover:fact}});
    else if(url==='/franchise/home/metrics/handover')cashSend(req,{...fact,period:req.data.period,page:1,pageSize:30,rows});
    else return false;
    return true;
  });
  h.page.overview({detail:{month:period,result:{period,metrics:{handover:fact}},error:'',loading:false}});
  const check=async()=>{
    const tile=await (await h.runtime.currentPage()).$('button[data-key="handover"]');
    assert.ok(tile);
    assert.match(await tile.text(),/待移交\s*2\s*项/);
    await tile.tap();await flush();
    const detail=getCurrentPages().at(-1);
    assert.equal(detail.route,'pages/home-metrics/index');
    assert.deepEqual([detail.role,detail.data.key,detail.data.period],['owner','handover',period]);
    assert.deepEqual(detail.data.rows.map(row=>row.url),['/pages/external-handover/index?customerId=991','/pages/external-handover/index?customerId=993']);
    assert.match(await (await (await h.runtime.currentPage()).$('.detail-number')).text(),/2\s*项/);
  };
  await check();
  await h.runtime.callWxMethod('reLaunch',{url:'/pages/admin/department/index?area=business'});await flush();
  await check();
  assert.deepEqual(h.calls.filter(row=>row.url==='/franchise/home/metrics/handover').map(row=>row.data),[
    {role:'owner',period,page:1},{role:'owner',period,page:1}
  ]);
  const unloaded=Dashboard.homeMetrics().business.find(item=>item.key==='handover');
  assert.deepEqual([unloaded.value,unloaded.unit,unloaded.known],['—','',false]);
});

test('老板材料差额仅表示暂无可比依据，不否定已确认的项目预算或跳到无关累计',async()=>{
  const h=await setup();
  const month=h.page.platPeriod;
  h.page.overview({detail:{month,result:{period:month,metrics:{
    materialBudget:{status:'CONFIRMED',total:1,centsExact:'1200000',actualCentsExact:'1100000'},
    materials:{total:3,centsExact:'2400000'}
  }},error:'',loading:false}});
  const metric=h.page.data.board.engineering.find(r=>r.key==='materialDifference');
  assert.deepEqual([metric.value,metric.caption,metric.known],['—','暂无可比预算',false]);
  const tile=h.nodes().find(n=>n.attrs?.['data-key']==='materialDifference');
  assert.ok(tile);
  assert.match(text(tile),/材料差额.*—.*暂无可比预算/s);
  assert.doesNotMatch(text(tile),/待建预算|12,000|11,000|24,000/);
  const before=getCurrentPages().length;
  h.page.metric({currentTarget:{dataset:{key:'materialDifference'}}});
  assert.equal(getCurrentPages().length,before);
});

test('公司利润区分真实 0、缺失、已知待核项及核清后的负值，净现金不受影响',()=>{
  const month={netCashCents:'-12700',netReceiptsCents:'0',netPaymentsCents:'12700'};
  const valid={projectCount:1,incompleteCount:0,confirmedContributionCents:'900',companyExpenseCents:'900',profitCents:'0'};
  for(const managementProfit of [null,{...valid,profitCents:null},{...valid,companyExpenseCents:null},
    ...[null,undefined,false,'',' ','1.5',-1,'9007199254740992'].map(incompleteCount=>({...valid,incompleteCount}))]){
    const summary=Dashboard.financeSummary({month,managementProfit});
    assert.deepEqual(summary.large.map(item=>item.key),['profit','net']);
    assert.deepEqual(summary.large.map(item=>item.value),['—','-127']);
    assert.equal(summary.large[0].known,false);
    assert.equal(summary.counts[0].value,'0');
    assert.equal(summary.reviewCount,null);
  }
  const pending=Dashboard.financeSummary({month,managementProfit:{...valid,incompleteCount:'2'}});
  assert.equal(pending.large[0].value,'待核 2 项');
  assert.equal(pending.reviewCount,2);
  assert.equal(pending.canReview,false);
  assert.doesNotMatch(pending.explanation,/经营利润 0元/);
  const full=Dashboard.financeSummary({month,managementProfit:valid});
  assert.deepEqual(full.large.map(item=>item.value),['0','-127']);
  assert.match(full.explanation,/经营利润 0元/);
  assert.equal(Dashboard.financeSummary({month,managementProfit:{...valid,companyExpenseCents:'1200',profitCents:'-300'}}).large[0].value,'-3');
});

test('老板按需查看所选期间待核来源，项目直达核算，工资不显示员工资料，切期拒收旧原单',async()=>{
  const h=await setup({},'home','boss',[]);
  const held=[];
  const id='9223372036854775807';
  const valid={projectCount:1,incompleteCount:0,confirmedContributionCents:'300',companyExpenseCents:'300',profitCents:'0'};
  let pending=true,hold=false,reads=0;
  h.intercept((url,req)=>{
    const {period,pageNo}=req.data||{};
    if(url.endsWith('/cash-overview'))cashSend(req,applyRange({...cashOverview(period),managementProfit:pending?{incompleteCount:6,reviewAvailable:true}:valid},req.data));
    else if(url.endsWith('/profit-review')){
      reads++;
      if(hold){held.push(req);return true;}
      const list=pageNo===1?[{sourceType:'PROJECT_SNAPSHOT',reason:'CONTRIBUTION',id:'8',version:'2',projectId:id},
        {sourceType:'PAYROLL_MATCH',reason:'COMMISSION_LINK',projectId:id,id:'11111',employee:'不可显示',amountCents:'123456789'},
        {sourceType:'PAYROLL',reason:'WAGE_REFERENCE'},
        {sourceType:'PAYABLE',reason:'BUSINESS_DATE',id:'20'},
        {sourceType:'PAYABLE',reason:'ATTRIBUTION',id:'21'}]:[{sourceType:'PAYABLE',reason:'OVER_ALLOCATED',id:'22'}];
      cashSend(req,applyRange({period,pageNo,pageSize:5,total:6,list},req.data));
    }else if(url.endsWith('/dueReceipt'))cashSend(req,{period,page:1,pageSize:30,total:0,overdue_count:0,rows:[]});
    else return false;
    return true;
  });
  h.page.switchHomeFinanceTab({currentTarget:{dataset:{tab:'ledger'}}});await flush();
  assert.equal(reads,0);
  assert.equal(h.page.data.finance.large[0].value,'待核 6 项');
  await h.page.metric({currentTarget:{dataset:{key:'profit'}}});await flush();
  assert.equal(reads,1);
  const rows=h.page.data.profitReview.rows;
  assert.equal(rows.length,5);assert.equal(rows[0].url,'/pages/admin/accounting/index?projectId='+id);
  assert.match(h.nodes().map(text).join(''),/项目核算原单/);
  assert.doesNotMatch(JSON.stringify(rows),/不可显示|123456789|11111/);
  await h.page.reviewPage({currentTarget:{dataset:{page:2}}});await flush();
  assert.equal(h.page.data.profitReview.rows.length,1);
  assert.match(h.page.data.profitReview.rows[0].source,/22/);
  hold=true;h.page.reviewPage({currentTarget:{dataset:{page:1}}});await flush();
  assert.equal(held.length,1);
  pending=false;clickRange(h.page,'week');await flush();
  cashSend(held[0],{period:held[0].data.period,total:1,list:[{id:'999'}]});await flush();
  assert.equal(h.page.data.profitReview,null);
  assert.equal(h.page.data.finance.large[0].value,'0');
});

test('旧服务仅按原单编号匹配关注原因，未读完的列表不推断正常施工，新服务不重复读取',async()=>{
  const rows=[{id:'9223372036854775801',title:'同名项目'},{id:'9223372036854775802',title:'同名项目'}];
  const result=await Dashboard.focusStatus('engineering',rows,'2026-11',async()=>({
    period:'2026-11',total:31,rows:[{project_id:rows[1].id,subtitle:'整改未销项'}]
  }));
  assert.equal(Dashboard.status(result[0].attention_reason,'IN_PROGRESS').text,'在建');
  assert.equal(Dashboard.status(result[1].attention_reason,'IN_PROGRESS').text,'整改复验');
  const focus=[{id:'1',attention_reason:'节点逾期 · 整改未销项'},{id:'2',attention_reason:''}];
  let calls=0;
  assert.equal(await Dashboard.focusStatus('engineering',focus,'2026-11',async()=>{calls++;}),focus);
  assert.equal(calls,0);
  assert.equal(Dashboard.status(focus[0].attention_reason,'IN_PROGRESS').text,'节点逾期');
  assert.equal(Dashboard.status(focus[1].attention_reason,'IN_PROGRESS').text,'正常施工');
  assert.equal(Dashboard.customerStatus({awaiting_handover:true,following_due:true}).text,'待移交');
});

test('财务切期后旧响应不能回填，收支明细和资金原单锁定首页的周及截止日',async()=>{
  const h=await setup({},'home','boss',[]);
  const reads=[],entries=[],records=[];
  let holding=true;
  const row={...cashReceipt(),date:CRM.today(),groupKey:'project:'+ledgerProject};
  h.intercept((url,req)=>{
    if(url.endsWith('/cash-overview')){
      if(holding){reads.push(req);return true;}
      cashSend(req,applyRange({...cashOverview(req.data.period),revision:'linked'},req.data));return true;
    }
    if(url.endsWith('/dueReceipt')){cashSend(req,{period:req.data.period,page:1,pageSize:30,total:0,overdue_count:0,rows:[]});return true;}
    if(url.endsWith('/cash-entries')){
      entries.push(req.data);
      cashSend(req,applyRange({total:1,list:[row],revision:'linked',pageNo:req.data.pageNo,pageSize:req.data.pageSize,groupKey:req.data.groupKey},req.data));return true;
    }
    if(url.endsWith('/cash-record')){
      records.push(req.data);cashSend(req,applyRange({row,receiptRevisions:[]},req.data));return true;
    }
    return false;
  });
  h.page.switchHomeFinanceTab({currentTarget:{dataset:{tab:'ledger'}}});
  await flush();clickRange(h.page,'week');await flush();
  assert.equal(reads.length,2);
  assert.deepEqual(reads.map(req=>req.data.range),['month','week']);
  cashSend(reads[1],applyRange(cashOverview(reads[1].data.period),reads[1].data));await flush();
  const current=structuredClone(h.page.data.finance);
  cashSend(reads[0],applyRange({...cashOverview(reads[0].data.period),month:{netCashCents:'99999999'}},reads[0].data));await flush();
  assert.deepEqual(h.page.data.finance,current);
  assert.equal(h.page.data.financeWindow.range,'week');
  holding=false;
  const page=await h.runtime.currentPage();
  await (await page.$('[data-view="entries"]')).tap();await flush();
  const ledger=getCurrentPages().at(-1);
  assert.equal(ledger.route,'pages/admin/cash-ledger/index');
  assert.equal(ledger.data.view,'entries');assert.equal(ledger.data.period,Home.currentPeriod());
  assert.equal(ledger.data.ownerRangeMode,true);
  assert.deepEqual([entries[0].range,entries[0].asOf,ledger.data.rows[0].id],['week',CRM.today(),ledgerReceipt]);
  ledger.select({currentTarget:{dataset:{key:'RECEIPT:'+ledgerReceipt}}});await ledger.loadRevisions();
  assert.equal(ledger.data.recordVerified,true);
  assert.deepEqual([records[0].range,records[0].asOf,records[0].id],['week',CRM.today(),ledgerReceipt]);
});

test('逾期待收明细排除今天到期账款，汇总和可打开的原单一致',async()=>{
  const h=await setup();
  const period=h.page.platPeriod;
  h.intercept((url,req)=>{
    if(!url.endsWith('/dueReceipt'))return false;
    cashSend(req,{period,total:2,centsExact:'30000',overdue_count:1,overdueCentsExact:'10000',page:1,pageSize:30,
      rows:[{id:'2',date:CRM.today(),source_type:'receivable',amount_cents:'20000'},
        {id:'1',date:'2020-01-01',source_type:'receivable',amount_cents:'10000'}]});
    return true;
  });
  h.page.metric({currentTarget:{dataset:{key:'dueReceipt'}}});await flush();
  const d=getCurrentPages().at(-1).data;
  assert.equal(d.title,'逾期待收');assert.equal(d.metric.value,'100');
  assert.deepEqual(d.rows.map(row=>row.id),['1']);assert.match(d.rows[0].url,/type=receivable&id=1/);
});

if(process.env.OWNER_PAIR_FIXTURE)test('老板前后端配对，真实 MockMvc 结项确认、公司费用与项目核算响应驱动财务页',async()=>{
  const [cash,project]=JSON.parse(require('node:fs').readFileSync(process.env.OWNER_PAIR_FIXTURE,'utf8')).map(row=>row.body.data);
  const h=await setup({},'home','boss',[{id:project.projectId,title:project.projectName,note:'IN_PROGRESS',attention_reason:''}]);
  assert.equal(h.page.platPeriod,cash.period);
  h.intercept((url,req)=>{
    if(url.endsWith('/cash-overview'))cashSend(req,cash);
    else if(url.endsWith('/projects/'+project.projectId+'/accounting'))cashSend(req,project);
    else if(url.endsWith('/dueReceipt'))cashSend(req,{period:cash.period,page:1,pageSize:30,total:0,overdue_count:0,rows:[]});
    else return false;
    return true;
  });
  const page=await h.runtime.currentPage();
  await (await page.$('[data-tab="ledger"]')).tap();await flush();
  // Archived monthly backend responses are not a signed interval response for the new screen.
  assert.deepEqual(h.page.data.finance.large.map(item=>item.value),['—','—']);
  assert.deepEqual(Dashboard.financeSummary(cash).large.map(item=>item.value),['530','-350']);
  assert.equal(h.page.data.contributions[0].value,'+650');
  assert.equal(h.page.data.contributions[0].url,'/pages/admin/accounting/index?projectId='+project.projectId);
  assert.match(h.nodes().map(text).join(''),/公司经营利润管理口径/);
  assert.doesNotMatch(h.nodes().map(text).join(''),/待核算|超预算|未设预算/);
});

test('项目贡献利润按需展开，每次最多读取三个项目核算', async()=>{
  const projects=Array.from({length:7},(_,i)=>({id:String(i+1),title:'项目'+i,note:'IN_PROGRESS',attention_reason:''}));
  const h=await setup({},'home','owner',projects);
  const requested=[];
  h.intercept((url,req)=>{
    const match=/projects\/(\d+)\/accounting$/.exec(url);
    if(match){
      requested.push(match[1]);
      cashSend(req,{projectId:match[1],contractId:'23',sourceHash:'a'.repeat(64),state:'UNCONFIRMED',version:0,
        ready:false,canConfirm:false,projectContributionProfitCents:'52000'});
    }else if(url.endsWith('/cash-overview'))cashSend(req,cashOverview(req.data.period));
    else if(url.endsWith('/dueReceipt'))cashSend(req,{period:req.data.period,page:1,pageSize:30,total:0,overdue_count:0,rows:[]});
    else return false;
    return true;
  });
  h.page.switchHomeFinanceTab({currentTarget:{dataset:{tab:'ledger'}}});await flush();
  assert.deepEqual(requested,['1','2','3']);
  await Promise.all([h.page.moreContributions(),h.page.moreContributions()]);
  assert.equal(h.page.data.contributions.length,6);
  await h.page.moreContributions();
  assert.deepEqual(requested,projects.map(row=>row.id));
  assert.equal(h.page.data.contributions.length,7);
});

test('资金压力跳过今天到期的整页，跨页补满两笔逾期原单并与明细保持一致',async()=>{
  const h=await setup({},'home','boss',[]);
  let todayCount=60;
  const requests=[];
  h.intercept((url,req)=>{
    if(url.endsWith('/cash-overview'))cashSend(req,cashOverview(req.data.period));
    else if(url.endsWith('/dueReceipt')){
      const {page,period}=req.data;
      requests.push(page);
      const rows=Array.from({length:todayCount+2},(_,i)=>({id:String(i),stage_id:String(i),amount_cents:'5000',
        source_type:'receivable',date:i<todayCount?CRM.today():'2020-01-01',title:'合同'+i}));
      cashSend(req,{period,page,pageSize:30,total:rows.length,overdue_count:2,overdueCentsExact:'10000',rows:rows.slice((page-1)*30,page*30)});
    }else return false;
    return true;
  });
  h.page.switchHomeFinanceTab({currentTarget:{dataset:{tab:'ledger'}}});await flush();
  assert.deepEqual(requests,[1,3]);
  assert.deepEqual(h.page.data.overdueRows.map(row=>row.title),['合同60','合同61']);
  todayCount=29;requests.length=0;
  await h.page.reloadFinance();
  assert.deepEqual(requests,[1,2]);
  assert.deepEqual(h.page.data.overdueRows.map(row=>row.title),['合同29','合同30']);
  requests.length=0;
  h.page.metric({currentTarget:{dataset:{key:'dueReceipt'}}});await flush();
  const detail=getCurrentPages().at(-1);
  assert.equal(detail.data.more,true);
  await detail.more();
  assert.deepEqual(detail.data.rows.map(row=>row.title),['合同29','合同30']);
  assert.equal(detail.data.more,false);
});

test('渠道明细不重复零值提示，切换原单或月份后不显示先前备注和编号',async()=>{
  const h=await setup({},'department','boss');
  const path='/franchise/performance/dashboard/channel-journey';
  let pending;
  h.intercept((url,request)=>{
    if(url===path+'/record'){pending=request;return true;}
    if(url!==path)return false;
    const {period}=request.data;
    cashSend(request,{period,total:2,asOf:period+'-13',groups:[{channel:'到店',leads:1,visits:0,contracts:1,
      contractNetReceiptsCents:'105',unlinked:0,duplicates:0,crossMonth:0}],list:[
      {type:'LEAD',sourceType:'lead',sourceId:'102',title:'客户甲',date:period+'-01',channel:'到店',linkState:'LINKED'},
      {type:'CONTRACT',sourceType:'contract',sourceId:'103',contractId:'103',title:'客户甲',date:period+'-03',channel:'到店',linkState:'LINKED'}]});
    return true;
  });
  h.page.openChannels();await flush();
  const page=getCurrentPages().at(-1), ui=await h.runtime.currentPage();
  assert.equal(page.data.groups[0].warnings,'');
  assert.equal(page.data.groups[0].amount,'1.05');
  assert.equal(await ui.$('.warnings'),null);
  const open=key=>page.loadOriginal({currentTarget:{dataset:{key}}});
  const loading=open('lead:102');await flush();
  assert.equal(page.data.sourceLoading,true);
  await open('contract:103');
  cashSend(pending,{row:{sourceId:'102',sourceType:'lead'},fact:{note:'旧备注'}});await loading;
  assert.equal(page.data.selected,'contract:103');
  assert.equal(page.data.sourceInfo,null);
  page.toggleIds();
  assert.ok(await ui.$('.identifiers'));
  await page.month({detail:{value:'2024-01'}});
  assert.equal(page.data.showIds,false);
  assert.equal(page.data.selected,null);
  assert.equal(page.data.periodLabel,'2024年1月');
});

test('同一工程的待处理项用类型区分，跳转保留原项目和事项标识',async()=>{
 const {page}=departmentFixture();
 page.data.area='engineering';
 const rows=page.decorate(['overdue','quality','issue'].map(kind=>({kind,id:'9',title:'甲项目',project_id:'2',node_id:'3'})));
 assert.equal(new Set(rows.map(row=>row.recordKey)).size,3);
 assert.deepEqual(Array.from(rows,row=>row.pendingLabel),['节点逾期','材料质检','整改复验']);
 const data={...page.data,focusOpen:false,teamOpen:false,selected:{name:'负责人'},filters:[],records:rows,kind:'pending'};
 const nodes=flatten(render(path.resolve('miniprogram/pages/admin/department/index.wxml'),data));
 const items=nodes.filter(node=>node.attrs?.bindtap==='original'&&node.attrs['data-project']==='2');
 assert.deepEqual(items.map(node=>node.attrs['data-kind']),['overdue','quality','issue']);
});

test('待挂账费用与应付余额互斥：挂账前、挂账后、部分付款与旧服务缺项', () => {
  const sourceUrl=require('../miniprogram/utils/home-source-url');
  const owner=require('../miniprogram/pages/home-metrics/owner-display');
  const item=centsExact=>({centsExact,total:centsExact==='0'?0:1});
  for(const [unposted,posted,a,b] of [['100000','0','1,000','0'],['0','100000','0','1,000'],['0','60000','0','600']]){
    const board=Dashboard.metrics({metrics:{payable:item(posted),unpostedExpense:item(unposted)}},'2026-11');
    assert.equal(board.unposted.value,a);
    assert.equal(board.unposted.unit,'元');
    assert.equal(board.balances[1].value,b);
    assert.equal(board.extra.length,0);
  }
  assert.equal(Dashboard.metrics().unposted.known,false);
  assert.equal(Dashboard.metrics().unposted.value,'—');
  const row={source_type:'expense',source_id:'9223372036854775807',subtitle:'人工',date:null};
  assert.equal(sourceUrl(row,'owner','unpostedExpense','2026-11'),'/pages/home-metrics/record?role=owner&metric=unpostedExpense&period=2026-11&type=expense&id=9223372036854775807');
  assert.equal(sourceUrl(row,'finance','unpostedExpense','2026-11'),'');
  assert.equal(sourceUrl(row,'owner','payable','2026-11'),'');
  assert.equal(owner.detail(row,'unpostedExpense','待挂账费用',null,false),'人工 · 待挂账');
  const template=require('node:fs').readFileSync('miniprogram/pages/admin/home/index.wxml','utf8');
  assert.match(template,/data-key="unpostedExpense" bindtap="metric" disabled="\{\{!board\.unposted\.known\}\}"/);
  assert.match(template,/不含在应付余额内/);
});

test('runtime-16: 老板账本项目贡献不等待建档资格，建档仍按独立结果开放', async()=>{
  const h=await setup();
  let held;
  h.intercept((url,req)=>{
    if(url.endsWith('/projects/contract-filing')){held=req;return true;}
    return false;
  });
  const refresh=h.page.refreshHomeModules(true);
  h.page.setData({homeFinanceTab:'ledger'});
  const cash=h.page.reloadFinance();
  await flush();
  assert.ok(held);
  assert.equal(h.page.data.canCreate,false);
  assert.equal(h.page.data.contributions.length,3);
  held.success({statusCode:200,data:{code:0,data:true}});
  await Promise.all([refresh,cash]);await flush();
  assert.equal(h.page.data.canCreate,true);
});

test('老板新统计缺证不报零：旧服务只保留当前预警，切岗丢弃迟到期间数据',async()=>{
  const h=await setup({noCurrentDue:true});
  const held=[],period=h.page.platPeriod;
  h.page.overview({detail:{month:period,result:{period,metrics:{building:{total:4,centsExact:'0'},
    toDeliver:{total:1,centsExact:'0'},dueReceipt:{total:1,overdue_count:1,overdueCentsExact:'12000'}}},error:'',loading:false}});
  h.intercept((url,req)=>{
    if(url!==ownerRoute)return false;
    if(req.data.range==='day'){req.success({statusCode:404,data:{code:404,msg:'旧服务'}});return true;}
    if(req.data.range==='year'){
      cashSend(req,periodBoard(req.data,{videoPublications:evidence('videoPublications',0,'0',{unit:'条',unclassifiedCount:4}),
        projectDueAmount:evidence('projectDueAmount',0,'0',{unit:'元',reviewCount:2})}));return true;
    }
    held.push(req);
    return true;
  });
  await clickRange(h.page,'day');await flush();
  assert.match(h.page.data.ownerRangeError,/暂不支持/);
  assert.deepEqual(h.page.data.board.counts.map(r=>r.value),['—','—','4','1']);
  assert.equal(h.page.data.board.overdue.value,'120');
  await clickRange(h.page,'year');await flush();
  const video=h.page.data.board.business.find(r=>r.key==='videoPublications');
  assert.deepEqual([video.value,video.caption,video.known],['—','待核实',false]);
  assert.deepEqual([h.page.data.board.engineering[2].known,h.page.data.board.engineering[2].value,h.page.data.board.engineering[2].caption],
    [false,'—','待核实 2 期']);
  const waiting=clickRange(h.page,'week');await flush();
  // Same authenticated session, but a different valid store/post.
  h.auth.savePosts([h.post,{...h.post,postId:'another-boss',orgId:'store-2'}]);
  h.auth.switchPost('another-boss');
  cashSend(held[0],periodBoard(held[0].data,{signed:evidence('signed',1,'65000000')}));
  await waiting;await flush();
  assert.equal(h.page.data.board.large[0].value,'—');
  assert.equal(h.page.data.ownerWindow,null);
});

if(process.env.OWNER_PERIOD_METRICS_FIXTURE&&process.env.OWNER_PERIOD_FINANCE_FIXTURE)
test('老板 PostgreSQL+MockMvc实录 → 首页周切换 → 发布/工程/资金同一原单',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-03-01T10:00:00+08:00')});
  const read=filename=>Object.fromEntries(Object.entries(JSON.parse(require('node:fs').readFileSync(filename,'utf8')))
    .map(([key,body])=>[key,JSON.parse(body).data]));
  const performance=read(process.env.OWNER_PERIOD_METRICS_FIXTURE);
  const finance=read(process.env.OWNER_PERIOD_FINANCE_FIXTURE);
  const h=await setup({noCurrentDue:true},'home','boss',[]);
  const seen=new Set();
  h.intercept((url,req)=>{
    let match=null;
    if(url===ownerRoute&&req.data.range==='week')match='overview';
    if(url.startsWith(ownerRoute+'/metrics/'))match=url.endsWith('/record')?'installment':url.split('/').at(-1);
    if(match){
      assert.equal(req.data.asOf,'2026-03-01');
      assert.equal(req.data.range,'week');
      seen.add(match);cashSend(req,performance[match]);return true;
    }
    if(url.endsWith('/dueReceipt')){cashSend(req,{period:req.data.period,page:1,pageSize:30,total:0,overdue_count:0,rows:[]});return true;}
    const endpoint=url.split('/').at(-1);
    if(Object.hasOwn(finance,endpoint)){
      assert.equal(req.data.range,'week');
      assert.equal(req.data.asOf,'2026-03-01');
      seen.add(endpoint);cashSend(req,finance[endpoint]);return true;
    }
    return false;
  });
  const ui=await h.runtime.currentPage();
  await (await ui.$('button[data-range="week"]')).tap();await flush();
  assert.deepEqual(h.page.data.board.large.map(r=>r.value),['100','30']);
  assert.equal(h.page.data.board.counts[1].value,'2');
  const video=h.page.data.board.business.find(r=>r.key==='videoPublications');
  assert.deepEqual([video.value,video.unit,video.caption],['2','条','仅已核实']);
  await (await ui.$('button[data-key="videoPublications"]')).tap();await flush();
  let active=getCurrentPages().at(-1);
  assert.match(active.data.rows[0].url,/pages\/studio\/index\?view=detail&record=9223372036854775702&published=1$/);
  assert.equal(active.data.metric.unit,'条');
  await h.runtime.callWxMethod('navigateBack',{delta:1});await flush();
  const op=await h.runtime.currentPage();
  await (await op.$('button[data-key="projectDueAmount"]')).tap();await flush();
  active=getCurrentPages().at(-1);
  assert.equal(active.data.metric.value,'970');
  assert.equal(active.data.metric.reviewCount,1);
  const item=active.data.rows.find(row=>row.id==='9223372036854775801');
  const signing=active.data.rows.find(row=>row.id==='302');
  assert.match(signing.url,/contractId=202&planVersion=2$/);
  assert.ok(!signing.url.includes('projectId='));
  assert.match(item.url,/type=receivable&id=9223372036854775801&range=week&asOf=2026-03-01&contractId=201&planVersion=2&projectId=11$/);
  await active.open({currentTarget:{dataset:{key:item.key}}});await flush();
  active=getCurrentPages().at(-1);
  assert.equal(active.data.row.id,'9223372036854775801');
  assert.equal(active.data.row.metricAmount,'70');
  await h.runtime.callWxMethod('navigateBack',{delta:2});await flush();
  const homeUI=await h.runtime.currentPage();
  await (await homeUI.$('button[data-tab="ledger"]')).tap();await flush();
  assert.deepEqual(h.page.data.finance.large.map(r=>r.value),['待核 1 项','+100']);
  await h.page.metric({currentTarget:{dataset:{key:'profit'}}});await flush();
  assert.match(h.page.data.profitReview.rows[0].source,/32/);
  await (await homeUI.$('button[data-view="entries"]')).tap();await flush();
  active=getCurrentPages().at(-1);
  const entry=active.data.rows[0];
  assert.deepEqual([entry.id,entry.date],['9223372036854775803','2026-02-23']);
  active.select({currentTarget:{dataset:{key:entry.key}}});
  await active.loadRevisions();
  assert.equal(active.data.recordVerified,true);
  assert.deepEqual([...seen].sort(),['cash-entries','cash-overview','cash-record','installment','overview','profit-review','projectDueAmount','videoPublications'].sort());
});

test('老板部门页严格按当前业务/工程取数，刷新失败不显示旧资金',async()=>{
  const h=await setup({},'department','owner');
  const calls=()=>h.calls.filter(c=>c.url==='/franchise/home');
  assert.equal(calls().at(-1).data.department,'business');
  assert.equal(calls().at(-1).data.role,'owner');
  await h.page.reload('engineering');assert.equal(calls().at(-1).data.department,'engineering');
  h.intercept((url,request)=>{if(url!=='/franchise/home')return false;request.fail({errMsg:'断网'});return true});
  await h.page.reload('business');
  assert.ok(h.page.data.large.every(c=>!c.known && c.value==='—'));
});

test('老板主页、业务和工程不展示简报，业务仍可查看所选月渠道，原简报页保持可用',async()=>{
  const home=await setup();
  assert.equal(await (await home.runtime.currentPage()).$('button[bindtap="openBrief"]'),null);
  const dept=await setup({},'department','owner');
  for(const area of ['business','engineering']){
    await dept.page.reload(area);
    const ui=await dept.runtime.currentPage();
    assert.equal(await ui.$('button[bindtap="openDepartmentBrief"]'),null);
    assert.equal(!!await ui.$('button[bindtap="openChannels"]'),area==='business');
  }
  await dept.runtime.callWxMethod('navigateTo',{url:'/pages/admin/brief/index?period=2026-10'});await flush();
  assert.equal(getCurrentPages().at(-1).route,'pages/admin/brief/index');
  assert.equal(getCurrentPages().at(-1).data.period,'2026-10');
});

test('老板业务和工程均有日周月年，销售与交付明细跟随所选期间，当前项不套期间',async()=>{
  const h=await setup({},'department','boss'), page=h.page;
  const shown=()=>h.nodes().filter(n=>hasClass(n,'range-choice'));
  assert.deepEqual(shown().map(text),['日','周','月','年']);
  assert.equal(page.data.ownerRange,'month');
  const held=[];
  h.intercept((url,req)=>{
    if(url!==ownerRoute)return false;
    held.push(req);return true;
  });
  const send=(req,total,area)=>cashSend(req,departmentBoard(req.data,total,area));
  const day=clickRange(page,'day');await flush();
  const week=clickRange(page,'week');await flush();
  assert.deepEqual(held.map(r=>[r.data.department,r.data.range,r.data.asOf]),[['business','day',CRM.today()],['business','week',CRM.today()]]);
  send(held[1],3);send(held[0],9);await Promise.all([day,week]);await flush();
  assert.equal(page.data.ownerRange,'week');
  assert.equal(page.data.small[0].value,'3');
  assert.equal(page.data.large[0].value,'1,200');
  assert.ok(page.data.ownerWindow.label);
  const engineering=page.reload('engineering');await flush();send(held.at(-1),2);await engineering;
  assert.deepEqual(shown().map(text),['日','周','月','年']);
  const year=clickRange(page,'year');await flush();
  assert.equal(held.at(-1).data.department,'engineering');
  send(held.at(-1),7);await year;
  assert.equal(page.data.large[1].label,'本年交付');
  assert.equal(page.data.large[1].value,'7');
  const stale=clickRange(page,'day');await flush();send(held.at(-1),99,'business');await stale;
  assert.ok(page.data.error);assert.equal(page.data.summaryReady,false);
  await clickRange(page,'month');assert.equal(page.data.ownerRange,'month');
  assert.equal(page.data.ownerWindow,null);
});

test('老板期间交付只接收所选期间的项目原单',()=>{
  const Period=require('../miniprogram/utils/owner-home-period');
  const selected={range:'week',asOf:'2026-12-18'};
  const row={id:'123',source_type:'project',source_id:'123',project_id:'123',date:'2026-12-14'};
  const detail=applyRange({...evidence('delivered',1),page:1,pageSize:30,rows:[row]},selected);
  assert.equal(Period.readDetail(detail,'delivered',1,selected).startDate,'2026-12-14');
  for(const change of [{project_id:'124'},{date:'2026-12-13'},{source_type:'contract'}])
    assert.throws(()=>Period.readDetail({...detail,rows:[{...row,...change}]},'delivered',1,selected));
});


test('老板业务和工程概况默认为当前月，期间明细带上概况的日期',async()=>{
  const h=departmentFixture(),page=h.page;
  page.onShow();await h.settle();
  const tap=key=>page.metric({currentTarget:{dataset:{key}}});
  tap('signed');
  assert.ok(h.navigation.at(-1).url.endsWith('metric=signed&period='+Home.currentPeriod()));
  const asOf=CRM.today();
  for(const [area,key,current] of [['business','signed','budgets'],['engineering','delivered','building']]){
    const reload=area==='business'?clickRange(page,'week'):page.reload(area);
    await h.settle();await reload;
    assert.equal(page.data.ownerWindow.asOf,asOf);
    tap(key);
    assert.ok(h.navigation.at(-1).url.endsWith('metric='+key+'&period='+asOf.slice(0,7)+'&range=week&asOf='+asOf));
    tap(current);
    assert.ok(h.navigation.at(-1).url.endsWith('metric='+current+'&period='+asOf.slice(0,7)));
  }
});

test('老板工程概况各期间都不展示建档和经营简报，权限开启也不留空行',async()=>{
  const h=await setup({},'department','boss');
  h.intercept((url,req)=>{
    if(url===ownerRoute)cashSend(req,departmentBoard(req.data,3));
    else if(url.endsWith('/projects/contract-filing'))cashSend(req,true);
    else return false;
    return true;
  });
  await h.page.reload('engineering');
  for(const range of ['month','day','week','year']){
    await clickRange(h.page,range);await flush();
    const content=h.nodes().map(text).join('');
    assert.equal(h.page.data.viewReady,true);
    assert.equal(h.page.data.ownerRange,range);
    assert.doesNotMatch(content,/按合同建档|经营简报/);
    assert.equal(h.nodes().filter(n=>hasClass(n,'channel')).length,0);
    assert.match(content,/工程分工/);
  }
});

test('老板和岗位工作台暂不展示合同建档或经营简报入口',()=>{
  const fs=require('node:fs');
  for(const template of ['admin/home/index','admin/department/panel','admin/finance/index','admin/finance-desk/finance-home','business/index','build/home/index']){
    const source=fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages/'+template+'.wxml'),'utf8');
    if(template==='admin/finance-desk/finance-home'){
      assert.match(source,/bindtap="openFinanceShortcut"/);
      assert.ok(require('../miniprogram/utils/platform-finance').shortcuts(false)
        .some(item=>item.type==='cash'&&item.label==='资金归集'));
    }
    if(template==='admin/department/panel')assert.match(source,/渠道线索与原单/);
    assert.doesNotMatch(source,/按合同建档|经营简报|openContractFiling|openDepartmentBrief|openBrief|admin\/brief\/index/,template);
  }
});

test('统一期间控件：部门概况不显示独立月份行，始终用本月、不改历史明细',async()=>{
  const h=await setup({},'department','boss');
  const view=()=>h.nodes().map(text).join('');
  for(const area of ['business','engineering']){
    h.intercept((url,req)=>{
      if(url!==ownerRoute)return false;
      cashSend(req,departmentBoard(req.data,3));return true;
    });
    await h.page.reload(area);
    for(const range of ['week','year','day','month']){
      await clickRange(h.page,range);await flush();
      assert.equal(h.page.data.viewReady,true);
      assert.equal(h.nodes().filter(n=>hasClass(n,'range-choice')).length,4);
      assert.doesNotMatch(view(),/按当前状态|均为当前状态|\d+月\d+日/);
      assert.equal(h.nodes().some(n=>hasClass(n,'range-caption')),false);
      assert.equal(h.nodes().some(n=>n.attrs?.bindchange==='month'||hasClass(n,'department-date')),false);
    }
  }
  assert.equal(h.page.data.period,Home.currentPeriod());
});

test('各工作台概况不展示期间解释行，保留期间选择控件',()=>{
  const read=name=>require('node:fs').readFileSync(path.resolve(__dirname,'../miniprogram/'+name+'.wxml'),'utf8');
  for(const [name,action] of [['pages/admin/home/index','changeOwnerRange'],['components/home-overview/index','changeBusinessRange'],['pages/build/overview/index','select']]){
    const source=read(name);
    assert.ok(source.includes('bind:change="'+action+'"'));
    assert.doesNotMatch(source,/range-caption|business-period-label|eng-overview-dates|按当前状态|>截至今天</);
  }
});

test('老板部门换期不卸载概览和下方工作台，保留同月团队，跨自然月隐藏旧原单',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T23:59:00+08:00')});
 const h=departmentFixture(),page=h.page;
 page.onShow();await h.settle();
 const initial=JSON.stringify(page.data.members);
 const week=clickRange(page,'week');
 assert.ok(page.data.periodFrame);
 assert.deepEqual(Array.from(page.data.large,x=>x.key),['signed','customerNet']);
 assert.ok(page.data.large.every(x=>x.value==='—'&&!x.known));
 assert.equal(JSON.stringify(page.data.members),initial);
 page.metric({currentTarget:{dataset:{key:'signed'}}});assert.equal(h.navigation.length,0);
 await h.settle();await week;
 const month=clickRange(page,'month');await h.settle();await month;
 t.mock.timers.tick(120000);page.onShow();
 assert.equal(page.data.period,'2027-01');
 assert.ok(page.data.periodFrame);assert.ok(page.data.periodFrame.team>0);
 assert.equal(page.data.members.length,0);assert.equal(page.data.focus.length,0);
 assert.ok(page.data.large.every(x=>x.value==='—'));
 await h.settle();
 const template=require('node:fs').readFileSync('miniprogram/pages/admin/department/panel.wxml','utf8');
 assert.match(template,/viewReady\|\|periodFrame/);
 assert.match(template,/class="message department-status"/);
});

function departmentAction(page,selector){
 const elements=flatten(render(path.resolve('miniprogram/pages/admin/department/index.wxml'),page.data));
 const node=elements.find(selector);assert.ok(node,'source button is rendered');
 const dataset=Object.fromEntries(Object.entries(node.attrs).filter(([k])=>k.startsWith('data-'))
   .map(([k,v])=>[k.slice(5).replace(/-([a-z])/g,(_,a)=>a.toUpperCase()),v]));
 return ()=>page[node.attrs.bindtap]({currentTarget:{dataset}});
}

test('旧期间的排队原单和卡片事件在换店无骨架时也不能落入新视图',async()=>{
 const h=departmentFixture(),page=h.page;
 page.onShow();await h.settle();
 page.showFocus();
 const focus=departmentAction(page,n=>n.attrs?.bindtap==='original');
 const metric=departmentAction(page,n=>n.attrs?.['data-key']==='signed');
 focus();assert.match(h.navigation.at(-1).url,/view=customer&id=business-1$/);
 h.navigation.length=0;
 h.state.post={...h.state.post,postId:'other-owner',orgId:'other-company'};
 const refresh=page.reload('engineering');
 assert.equal(page.data.periodFrame,null);
 assert.equal(page.data.viewReady,false);
 focus();metric();assert.equal(h.navigation.length,0,'换店首帧即拒绝旧客户、旧指标');
 await h.settle();await refresh;
 focus();metric();assert.equal(h.navigation.length,0,'新机构工程已加载也不能打开旧客户或业务指标');
 page.showFocus();
 const next=departmentAction(page,n=>n.attrs?.bindtap==='original');
 next();assert.match(h.navigation.at(-1).url,/id=engineering-1&view=overview$/);
});

test('人员切换筛选后排队的旧事项不能跳转，当前事项仍按原项目和类型打开',async()=>{
 const h=departmentFixture(),page=h.page;
 page.onShow();await h.settle();
 const engineering=page.reload('engineering');await h.settle();await engineering;
 page.showMember({currentTarget:{dataset:{id:'m1'}}});await h.settle();
 const select=kind=>page.selectKind({currentTarget:{dataset:{kind}}});
 select('pending');
 const pending=h.pending.find(x=>!x.done&&x.kind==='member');pending.done=true;
 pending.resolve({rows:[{kind:'quality',id:'811',project_id:'245',node_id:'904',title:'材料质检'}],more:false});await flush();
 const old=departmentAction(page,n=>n.attrs?.id==='personal-0');
 old();assert.match(h.navigation.at(-1).url,/project=245&supply=904&receipt=811$/);
 h.navigation.length=0;select('projects');
 old();assert.equal(h.navigation.length,0,'切筛选后旧事项迟到不跳转');
 await h.settle();
 old();assert.equal(h.navigation.length,0,'新筛选已加载仍无旧质检事项');
 const fresh=departmentAction(page,n=>n.attrs?.id==='personal-0');
 fresh();assert.match(h.navigation.at(-1).url,/id=engineering-1&view=overview$/);
});

test('老板工程和业务概况不等慢团队才展示，切换同月不重复查询列表',async()=>{
 const h=await setup({},'department','boss'),page=h.page;
 const held=[];
 h.intercept((url,req)=>{
   if(url==='/franchise/home/team'){held.push(req);return true;}
   if(url===ownerRoute){cashSend(req,departmentBoard(req.data,6));return true;}
   return false;
 });
 const engineering=page.reload('engineering');await flush();
 assert.equal(page.data.summaryReady,true,'已验证的工程概况先展示');
 assert.equal(page.data.viewReady,false,'团队仍在等待');
 assert.equal(held.length,1);
 cashSend(held[0],[]);await engineering;
 assert.equal(page.data.viewReady,true);
 await clickRange(page,'week');
 assert.equal(held.length,1,'日期变化不重新查询同月团队');
 assert.equal(page.data.large[1].value,'6');
 const business=page.reload('business');await flush();
 assert.equal(page.data.summaryReady,true);
 assert.equal(page.data.viewReady,false);
 assert.equal(held.length,2);
 held[1].fail({errMsg:'模拟团队接口慢后失败'});await business;
 assert.equal(page.data.summaryReady,true,'非权限型团队故障不应擦除已核指标');
 assert.match(page.data.rowsError,/模拟团队接口/);
});

test('老板业务真实嵌入面板：旧同月团队撤权不能被新周期复用盖掉，关闭已有原单入口',async()=>{
 const h=departmentFixture(true),page=h.page;
 await h.settle();
 const refresh=page.reload(),revoked=h.pending.find(r=>r.kind==='members'&&!r.done);assert.ok(revoked);
 revoked.done=true;
 await clickRange(page,'week');
 assert.equal(page.data.summaryReady,true);
 assert.equal(page.data.viewReady,true);
 page.showFocus();
 const queued=departmentAction(page,n=>n.attrs?.bindtap==='original');
 await h.settle();
 h.active(false);
 revoked.reject({statusCode:403,msg:'当前任职撤权'});await refresh;
 assert.equal(page.data.viewReady,false);
 assert.equal(page.data.summaryReady,false);
 assert.equal(page.data.focus.length,0);
 assert.match(page.data.error,/当前任职撤权/);
 h.active(true);queued();page.openChannels();assert.equal(h.navigation.length,0);
 await h.settle();
});

test('老板迟到的旧门店拒绝不擦新门店团队，也不擦更新请求已复核的团队',async()=>{
 for(const lossOfScope of [true,false]){
  const h=departmentFixture(),page=h.page;
  page.onShow();await h.settle();
  const refresh=page.reload(),late=h.pending.find(r=>r.kind==='members'&&!r.done);assert.ok(late);
  late.done=true;
  if(lossOfScope)h.state.post={...h.state.post,postId:'new-boss',orgId:'new-store'};
  else page.onHide();
  const newer=page.reload();
  await h.settle();await newer;
  assert.equal(page.data.viewReady,true);assert.equal(page.data.summaryReady,true);
  late.reject({statusCode:403,msg:'旧请求拒绝'});await refresh;
  assert.equal(page.data.viewReady,true);assert.equal(page.data.members.length,1);
  assert.doesNotMatch(page.data.error,/旧请求拒绝/);
 }
});


test('老板业务四周期点已核视频原单，预算与采购保留自己的事实和单位',async()=>{
 const h=departmentFixture(),p=h.page,tap=key=>p.metric({currentTarget:{dataset:{key}}});
 p.onShow();await h.settle();
 for(const range of ['day','week','year','month']){
   await Promise.all([clickRange(p,range),h.settle()]);await h.settle();
   const row=p.data.small.find(item=>item.key==='videoPublications');
   assert.equal(row.label,'视频发布');assert.equal(row.value,'2');assert.equal(row.unit,'条');
   assert.equal(p.data.budget.unit,'项');
   tap('videoPublications');assert.ok(h.navigation.at(-1).url.endsWith('&range='+range+'&asOf='+CRM.today()));
   tap('budgets');assert.match(h.navigation.at(-1).url,/metric=budgets&period=\d{4}-\d{2}$/);
 }
 assert.equal(require('../miniprogram/utils/business-home-period').anchorForMonth('2026-10','2026-12-23'),'2026-10-31');
 const missing=Dashboard.metrics({metrics:{publications:{total:999,centsExact:'0'},budgets:{total:1,centsExact:'0'}}},'2026-10');
 assert.equal(missing.business.find(x=>x.key==='videoPublications').known,false);
 const review=Dashboard.metrics({metrics:{videoPublications:evidence('videoPublications',0,'0',{unit:'条',unclassifiedCount:3})}},'2026-10');
 assert.equal(review.business.find(x=>x.key==='videoPublications').caption,'待核实');
});

function ownerReportRequests(h) {
  const requests=[];
  h.intercept((url,request)=>{
    if(url!=='/franchise/reports/overview')return false;
    requests.push(request);
    return true;
  });
  return requests;
}
function answerReport(request,label) {
  const {reportType,periodKey}=request.data;
  request.success({statusCode:200,data:{code:0,data:{reportType,periodKey,
    lines:['BIZ','ENG','FIN'].map(line=>({line,alertText:label,healthStatus:'GREEN'}))}}});
}

test('老板报告：权限请求失败后，财务概况切回经营概况会重新核实日报',async()=>{
  const h=await setup(), page=h.page, requests=ownerReportRequests(h);
  const tab=value=>page.switchHomeFinanceTab({currentTarget:{dataset:{tab:value}}});
  page.retryOwnerReport();
  requests[0].success({statusCode:200,data:{code:403,msg:'当前岗位无权查看'}});
  await flush();
  assert.equal(page.data.ownerReport.status,'idle');
  assert.equal(page.data.ownerReport.overview,null);
  tab('ledger');await flush();
  page.onHide();page.onShow();await flush();
  assert.equal(requests.length,1);
  tab('operating');tab('operating');await flush();
  assert.equal(requests.length,2);
  assert.equal(requests[1].data.reportType,'DAILY');
  answerReport(requests[1],'最新日报');await flush();
  assert.equal(page.data.ownerReport.status,'ready');
  assert.equal(page.data.ownerReport.overview.lines[0].alertText,'最新日报');
});

test('老板报告：从财务和部门页返回保留周报，离开前的迟到响应不得覆盖',async()=>{
  const h=await setup(), page=h.page, requests=ownerReportRequests(h);
  page.switchOwnerReportType({detail:{type:'WEEKLY'}});
  page.switchHomeFinanceTab({currentTarget:{dataset:{tab:'ledger'}}});
  answerReport(requests[0],'旧周报');await flush();
  assert.equal(page.data.ownerReport.overview,null);
  page.switchHomeFinanceTab({currentTarget:{dataset:{tab:'operating'}}});
  assert.equal(requests.length,2);
  page.switchWorkspaceTab({key:'owner-business'});
  page.switchWorkspaceTab({key:'owner-home'});await flush();
  assert.equal(requests.length,3);
  assert.ok(requests.every(r=>r.data.reportType==='WEEKLY'));
  answerReport(requests[2],'新周报');await flush();
  answerReport(requests[1],'过时周报');await flush();
  assert.equal(page.data.ownerReport.overview.lines[0].alertText,'新周报');
});

test('老板概况快切：冻结上期预览只读、状态不插行、迟到结果不覆盖',async()=>{
 const h=await setup(),p=h.page,held={};const hero=()=>h.nodes().find(n=>hasClass(n,'hero-row')),status=()=>h.nodes().find(n=>hasClass(n,'overview-feedback'));
 assert.ok(p.data.ownerWindow);const previous=p.data.board.large[0].value;
 assert.ok(status());const running=range=>clickRange(p,range);
 h.intercept((url,req)=>{if(url!==ownerRoute)return false;held[req.data.range]=req;return true;});
 const week=running('week');await flush();
 assert.ok(text(hero()).includes(previous));assert.match(text(status()),/上次.*本月|上次.*月度|仍显示.*月/);
 const frozen=hero().children.filter(n=>n.tag==='button');assert.equal(frozen.length,2);assert.ok(frozen.every(n=>n.attrs.disabled));
 const year=running('year');await flush();
 cashSend(held.year,periodBoard(held.year,{signed:evidence('signed',1,'65000000')}));await year;
 cashSend(held.week,periodBoard(held.week,{signed:evidence('signed',1,'100')}));await week;
 assert.equal(p.data.ownerWindow.range,'year');assert.equal(p.data.board.large[0].value,'65');assert.ok(text(hero()).includes('65'));assert.doesNotMatch(text(status()),/上次|仍显示/);
 const oldHero={key:'signed',heroRange:'year',heroTab:'operating'};
 const day=running('day');await flush();const depth=getCurrentPages().length;
 p.metric({currentTarget:{dataset:oldHero}});assert.equal(getCurrentPages().length,depth);held.day.fail({errMsg:'timeout'});await day;
 assert.ok(status());assert.match(text(status()),/重试/);assert.ok(!text(hero()).includes('65'));assert.equal(p.data.ownerWindow,null);
});
test('老板首页只删红框，日报周报月报保留原明细、催办',()=>{
 const fs=require('node:fs');const read=p=>fs.readFileSync(path.resolve('miniprogram',p),'utf8');
 assert.doesNotMatch(read('pages/admin/home/index.wxml'),/ownerRangeCaption/);
 const report=read('pages/admin/components/owner-report-board/index.wxml');
 assert.doesNotMatch(report,/overview\.pills|orb-pills/);assert.match(report,/overview\.lines/);assert.match(report,/bindtap="openLine"/);
 assert.match(read('pages/admin/work-reports/index.wxml'),/bindchange="pickPeriod"/);
});

test('老板财务首读等宽占位、已读切期明确旧期、离开财务不带金额，拒绝迟到和失权回写',async()=>{
 const h=await setup({},'home','boss',[]),p=h.page,held=[];
 const ui=await h.runtime.currentPage(),tab=key=>p.switchHomeFinanceTab({currentTarget:{dataset:{tab:key}}});
 h.intercept((url,req)=>{if(!url.endsWith('/cash-overview'))return false;held.push(req);return true;});
 const first=tab('ledger');await flush();
 assert.ok(await ui.$('.hero-placeholder'));assert.equal(p.data.heroPreview,null);
 cashSend(held[0],applyRange(cashOverview(held[0].data.period),held[0].data));await first;
 const initial=p.data.finance.large.map(x=>x.value);
 const sw=clickRange(p,'week');await flush();
 assert.deepEqual(p.data.heroPreview.large.map(x=>x.value),initial);assert.match(await (await ui.$('.overview-feedback')).text(),/仍显示本月/);
 tab('operating');await flush();assert.equal(p.data.heroPreview,null);
 cashSend(held[1],applyRange(cashOverview(held[1].data.period),held[1].data));await sw;
 assert.equal(p.data.homeFinanceTab,'operating');assert.equal(p.data.financeWindow,null);
 const refresh=tab('ledger');await flush();cashSend(held[2],applyRange(cashOverview(held[2].data.period),held[2].data));await refresh;
 const again=clickRange(p,'year');await flush();assert.match(p.data.heroPreview.label,/本周/);
 held[3].success({statusCode:403,data:{code:403,msg:'无权查看'}});await again;await flush();
 assert.equal(p.data.heroPreview,null);assert.ok(p.data.finance.large.every(x=>!x.known));assert.equal(p.data.financeWindow,null);
});

test('经营财务双向冷切：从切换标题的第一帧就有骨架，不依赖跨 setData 合帧',async()=>{
 const h=await setup({},'home','boss',[]),p=h.page,held=[];
 h.intercept((url,req)=>{if(url!==ownerRoute&&!url.endsWith('/cash-overview'))return false;held.push(req);return true;});
 const frames=[],original=p.setData;
 p.setData=function(patch,...rest){
   const result=original.call(this,patch,...rest);
   if(patch.homeFinanceTab){
     const hero=h.nodes().find(n=>hasClass(n,'hero-row'));
     frames.push({tab:patch.homeFinanceTab,placeholders:flatten([hero]).filter(n=>hasClass(n,'hero-placeholder')).length,values:text(hero)});
   }
   return result;
 };
 const tab=key=>p.switchHomeFinanceTab({currentTarget:{dataset:{tab:key}}});
 tab('ledger');clickRange(p,'week');const back=tab('operating');await flush();
 const reverse=held.find(r=>r.url.endsWith(ownerRoute));cashSend(reverse,periodBoard(reverse));await back;
 assert.deepEqual(frames.map(f=>f.tab),['ledger','operating']);
 for(const f of frames){assert.equal(f.placeholders,2,f.tab+'首帧：'+f.values);assert.doesNotMatch(f.values,/—/);}
});
