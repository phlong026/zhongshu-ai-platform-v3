const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { connect, render } = require('./role-page-runtime.cjs');

const rows = [
  { id: '9007199254740993', name: '林家乡墅', customer: '林先生', city: '泉州', status: 'IN_PROGRESS', nodes: [] },
  { id: '9007199254740994', name: '王家乡墅', customer: '王女士', city: '晋江', status: 'PENDING_START', nodes: [] },
  { id: '9007199254740995', name: '陈家乡墅', customer: '陈先生', city: '厦门', status: 'READY_DELIVER', nodes: [] }
];
const supply = (project, sequence = 1, state = 'pending') => ({
  projectId:project.id, projectName:project.name, materialPlanId:'20', materialId:String(1000+sequence),
  supplyId:String(2000+sequence), name:'螺纹钢 '+sequence, unit:'吨', quantity:12, received:6, remaining:6,
  materialState:state, termsMissing:state==='confirm'?['BASIS']:[], nodeName:'主体施工', nodeStartDate:'2026-12-08'
});
const flush = async () => { for (let i = 0; i < 14; i++) await new Promise(resolve => setImmediate(resolve)); };
const current = () => getCurrentPages().at(-1);
const flat = nodes => nodes.flatMap(node => [node, ...flat(node.children)]);
const content = node => (node.text || '') + node.children.map(content).join('');
const rendered = (file, data) => flat(render(path.resolve(__dirname, '../miniprogram', file), data));

async function setup(role = 'engineer', supportsFiling = true, permissions = [], userId) {
  const runtime = await connect({lifecycles:true});
  const auth = require('../miniprogram/api/auth');
  const post = { postId: 'workbench-ui-' + role, orgId: 'ui-test', orgType: 'store', roleCode: role, permissions, userId };
  auth.saveLogin({ accessToken: 'isolated-ui-test', ...(userId ? {userId} : {}) }); auth.savePosts([post]); auth.switchPost(post.postId);
  let projects = rows, details = rows;
  const writes = [];
  const filingRequests = [];
  const projectRequests = [], materialRequests = [];
  let materials = rows.map((project, index) => supply(project, index+1));
  const toasts = [];
  let filingResult = rows[0];
  wx.showToast = options => toasts.push(options.title);
  wx.request = options => {
    const url = new URL(options.url).pathname.replace('/admin-api', '');
    let data = [];
    if(url.endsWith('/contract-filing/candidates'))return setImmediate(()=>options.success({statusCode:404,data:{}}));
    if (url === '/franchise/engineering/projects/contract-filing') {
      if (!supportsFiling) return setImmediate(() => options.success({ statusCode: 404, data: {} }));
      if (options.method === 'GET') data = true;
      else {
        filingRequests.push(options.data);
        if (options.data.independent || options.data.parentProjectId || options.data.phone !== '13900008158') {
          return setImmediate(() => options.success({statusCode:200,data:{code:1115000001,msg:'请先核对已签正式施工合同，增项请在原工程办理'}}));
        }
        data = filingResult;
      }
    }
    if (url === '/platform/profile/mine') data = { nickname: '工程同事' };
    else if (url === '/platform/todos') data = { items: [], failedDomains: [], actionableCount: 0 };
    else if (url === '/franchise/home') data = { metrics: {} };
    else if (url === '/franchise/home/team/focus') data = { rows: [], total: 0, more: false };
    else if (url === '/franchise/engineering/projects') {
      const {page = 1, pageSize = 50} = options.data || {};
      data = projects.slice((page - 1) * pageSize, page * pageSize); projectRequests.push(options.data);
    }
    else if (/\/franchise\/engineering\/\d+$/.test(url)) data = details.find(row => url.endsWith('/' + row.id));
    else if (url.endsWith('/materials/page')) {
      const query = options.data || {};
      materialRequests.push(query);
      const scoped = materials.filter(row => !query.keyword || (row.projectName+row.name).includes(query.keyword));
      const counts = Object.fromEntries(['pending','confirm','received'].map(state=>[state,scoped.filter(row=>row.materialState===state).length]));
      const filtered = query.state==='all' ? scoped : scoped.filter(row => row.materialState===query.state);
      data = {items:filtered.slice((query.page-1)*query.pageSize, query.page*query.pageSize), counts,
        hasMore:query.page*query.pageSize<filtered.length, revision:JSON.stringify([counts,filtered])};
    }
    else if (url.endsWith('/materials/summary')) {
      const projectId = url.split('/').at(-3);
      const lines = materials.filter(row=>row.projectId===projectId).map(row=>({...row,termsLocked:false}));
      data = {projectId, plans:lines.length?[{materialPlanId:'20',arrival:'部分到货',lines}]:[]};
    }
    else if (url.includes('/collections')) data = { stages: [], records: [] };
    else if (url.includes('/settle')) data = {};
    if (options.method !== 'GET') writes.push(options.url);
    setImmediate(() => options.success({ statusCode: 200, data: { code: 0, data } }));
  };
  return { runtime, writes, filingRequests, projectRequests, materialRequests, materials(value) {materials=value;}, toasts, filing(value) {filingResult=value;}, projects(value) { projects = value; }, details(value) { details = value; }, async open(url) { await runtime.callWxMethod('reLaunch', { url }); await flush(); return runtime.currentPage(); } };
}

function workspaceBar(t) {
  t.mock.timers.enable({apis: ['setTimeout']});
  const fs = require('node:fs'), vm = require('node:vm');
  const file = require.resolve('../miniprogram/custom-tab-bar/index.js');
  let definition;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {Component: value => { definition = value; },
    require: require('node:module').createRequire(file), getCurrentPages, getApp, wx});
  const bar = { ...definition.methods, data: {}, properties: {activeIndex: current().data.navigationIndex, nested: true},
    setData(patch) { Object.assign(this.data, patch); } };
  bar.refresh();
  // These integration cases inspect each settled panel; burst taps are tested separately.
  return index => {
    bar.switchTab({currentTarget: {dataset: {index}}});
    t.mock.timers.tick(100);
    bar.properties.activeIndex = current().data.navigationIndex;
    definition.properties.activeIndex.observer.call(bar);
  };
}

async function openFiling(h) {
  const home = await h.open('/pages/build/home/index');
  assert.equal(await home.$('.eng-create-entry'),null);
  await h.runtime.callWxMethod('navigateTo',{url:'/pages/build/projects/index?mode=filing'});
  await flush();
  return h.runtime.currentPage();
}

test('工程列表停留时同步后台分派，离开页面或正在建档时暂停读取', async t => {
  t.mock.timers.enable({apis:['setInterval']});
  const h=await setup('project-manager');
  await h.open('/pages/build/projects/index');
  const page=current(),initial=h.projectRequests.length;
  assert.equal(page.data.cards.length,3);
  h.projects(rows.slice(1));
  t.mock.timers.tick(30000);
  await flush();
  assert.equal(h.projectRequests.length,initial+1);
  assert.deepEqual(page.data.cards.map(row=>row.id),rows.slice(1).map(row=>row.id));
  assert.equal(page.data.projectRequestPending,false);
  await page.openCreate();
  h.projects([]);
  t.mock.timers.tick(30000);
  await flush();
  assert.equal(h.projectRequests.length,initial+1);
  assert.equal(page.data.creating,true);
  page.cancelCreate();
  t.mock.timers.tick(30000);
  await flush();
  assert.equal(h.projectRequests.length,initial+2);
  assert.deepEqual(page.data.cards,[]);
  page.onHide();
  t.mock.timers.tick(30000);
  await flush();
  assert.equal(h.projectRequests.length,initial+2);
});

for (const role of ['engineer', 'project-manager']) {
  test(role + ' 的首页、项目、材料连续点击保留同一页面和已加载面板', async t => {
    const h = await setup(role);
    await h.open('/pages/build/home/index');
    const home = current(), initialRequests = h.projectRequests.length, navigations = [], lifecycles = [];
    for (const method of ['onLoad', 'onShow', 'onHide', 'onUnload']) {
      const original = home[method]; home[method] = function (...args) { lifecycles.push(method); return original.apply(this, args); };
    }
    for (const method of ['navigateTo', 'redirectTo', 'switchTab', 'reLaunch']) {
      const original = wx[method]; wx[method] = options => { navigations.push([method, options.url]); return original(options); };
    }
    const tap = workspaceBar(t);
    tap(8); tap(9); tap(2); tap(9);
    await flush();
    assert.equal(current(), home, '主导航不得重建 Page 或走中间路由');
    assert.deepEqual(navigations, []); assert.deepEqual(lifecycles, [], '局部切换不能手动重放 Page 生命周期');
    assert.equal(home.data.homeMounted, true); assert.equal(home.data.projectsMounted, true);
    assert.equal(home.data.workspaceView, 'materials');
    assert.equal(home.data.navigationIndex, 9);
    assert.equal(home.data.materialRows.length, 3);
    assert.equal(h.projectRequests.length - initialRequests, 1, '材料不重复请求项目列表');
    tap(8); home.setData({keyword: '王女士', expandedProjects: true}); home.applyProjectFilters();
    tap(2); tap(9); tap(8);
    assert.equal(home.data.keyword, '王女士');
    assert.equal(home.data.expandedProjects, true);
    assert.equal(home.data.cards[0].id, rows[1].id);
    assert.equal(h.projectRequests.length - initialRequests, 1, '就地返回已加载面板不再重拉列表');
  });
}

test('工程报告在首页和项目直链两个工作台入口均注册', () => {
  for (const entry of ['home', 'projects']) {
    const config = require('../miniprogram/pages/build/' + entry + '/index.json');
    assert.equal(config.usingComponents['work-report-card'], '/components/work-report-card/index', entry);
  }
});

for (const destination of ['profile', 'projects', 'materials', 'shortcut']) {
  test('工程报告未返回时切到 ' + destination + '，回首页只刷新已选周期的报告', async () => {
    const h = await setup(), request = wx.request, reports = [];
    wx.request = o => o.url.endsWith('/franchise/reports/card') ? reports.push(o) : request(o);
    await h.open('/pages/build/home/index');
    const page = current();
    assert.ok(page.data.eng.loaded);
    request(reports.shift());
    await flush();
    page.switchEngReportType({detail:{type:'WEEKLY'}});
    await flush();
    const pending = reports.shift();
    if (destination === 'shortcut') page.openWorkspaceUrl('/pages/build/projects/index?destination=schedule');
    else page.switchWorkspaceTab({key:destination});
    pending.success({statusCode:200,data:{code:0,data:{highlights:[],summaryText:'旧请求'}}});
    await flush();
    assert.equal(page.data.engReport.card, null, '离开首页后不能写回旧请求');
    const reads = h.projectRequests.length;
    page.switchWorkspaceTab({key:'engineering'});
    page.switchWorkspaceTab({key:'engineering'});
    await flush();
    assert.equal(h.projectRequests.length, reads, '保留已加载的项目概览');
    assert.deepEqual(reports.map(o => o.data.reportType), ['WEEKLY']);
    reports[0].success({statusCode:200,data:{code:0,data:{highlights:[],summaryText:'本周报告'}}});
    await flush();
    assert.equal(page.data.engReport.status, 'ready');
    assert.equal(page.data.engReport.card.summaryText, '本周报告');
    page.onUnload();
  });
}

test('工程报告在项目直链切回首页后随切岗清空，非门店岗位不发起报告请求', async () => {
  const h = await setup('project-manager'), auth = require('../miniprogram/api/auth');
  const request = wx.request, reports = [];
  wx.request = o => o.url.endsWith('/franchise/reports/card') ? reports.push(o) : request(o);
  await h.open('/pages/build/projects/index');
  const page = current();
  page.switchWorkspaceTab({key:'engineering'});
  await flush();
  assert.equal(reports.length, 1);
  reports[0].success({statusCode:200,data:{code:0,data:{highlights:[],summaryText:'旧门店'}}});
  await flush();
  assert.equal(page.data.engReport.status, 'ready');
  page.switchWorkspaceTab({key:'profile'});
  const post = {...auth.currentApiPost(), orgType:'headquarters', postId:'other-post'};
  auth.savePosts([post]); auth.switchPost(post.postId);
  page.switchWorkspaceTab({key:'engineering'});
  await flush();
  assert.equal(page.data.engReport.card, null);
  assert.equal(page.data.engReport.status, 'idle');
  assert.equal(reports.length, 1);
  page.onUnload();
});

test('工程报告在首页拒权清空后随手动重试恢复，页面隐藏不响应卡片操作', async () => {
  const h = await setup(), request = wx.request, reports = [];
  let denied = true;
  wx.request = o => {
    if (o.url.endsWith('/franchise/reports/card')) reports.push(o.data.reportType);
    if (denied && o.data?.projection === 'home') return setImmediate(() => o.success({statusCode:403,data:{code:403,msg:'无权查看'}}));
    return request(o);
  };
  await h.open('/pages/build/home/index');
  const page = current();
  assert.ok(page.data.homeError);
  assert.equal(page.data.engReport.status, 'idle');
  denied = false;
  page.retryLoad();
  await flush();
  assert.ok(page.data.eng.loaded);
  assert.deepEqual(reports, ['DAILY','DAILY']);
  page.onHide();
  page.switchEngReportType({detail:{type:'MONTHLY'}});
  page.retryEngReport();
  page.onShow();
  await flush();
  assert.deepEqual(reports, ['DAILY','DAILY','DAILY']);
  page.onUnload();
});

test('旧项目直链保留筛选、destination 和 mode，随后仍在原 Page 切换工作台', async t => {
  const h = await setup();
  await h.open('/pages/build/projects/index?filter=' + encodeURIComponent('在建') + '&destination=schedule&mode=tasks');
  const page = current(), tap = workspaceBar(t);
  assert.equal(page.data.filter, '在建'); assert.equal(page.data.destination, 'schedule'); assert.equal(page.data.mode, 'tasks');
  tap(9); tap(2); tap(8); await flush();
  assert.equal(current(), page); assert.equal(page.data.destination, ''); assert.equal(page.data.mode, '');
  assert.equal(page.data.filter, '在建');
});

test('项目建档草稿跨首页和材料保存，材料面板不显示项目建档表单', async t => {
  const h = await setup();
  await h.open('/pages/build/projects/index');
  const page = current(), tap = workspaceBar(t);
  await page.openCreate(); page.setData({'createForm.name': '未提交项目'});
  tap(9); await flush();
  assert.equal(current(), page);
  const material = await h.runtime.currentPage();
  assert.equal(await material.$('.eng-create-form'), null);
  assert.ok(await material.$('.material-supply'));
  tap(2); tap(8);
  assert.equal(page.data.creating, true); assert.equal(page.data.createForm.name, '未提交项目');
  assert.ok(await (await h.runtime.currentPage()).$('.eng-create-form'));
});

test('材料真实翻页并按供货事项返回原工作台，保留完整快照与滚动位置', async () => {
  const h = await setup();
  const many = Array.from({length:21}, (_, index) => supply(rows[index%2], index+1));
  h.materials(many);
  const facade = await h.open('/pages/build/projects/index?destination=materials&filter=' + encodeURIComponent('在建'));
  const page = current();
  assert.equal(page.data.materialRows.length,20);
  assert.deepEqual(h.materialRequests.map(row=>[row.page,row.pageSize,row.projectStatus]),[[1,20,'IN_PROGRESS']]);
  assert.deepEqual(page.data.materialTabs.map(row=>row.count),[21,21,0,0]);
  await page.moreMaterials();
  assert.equal(page.data.materialRows.length, 21);
  assert.equal(page.data.materialMore,false);
  assert.equal(new Set(page.data.materialRows.map(row=>row.supplyId)).size,21);
  page.onPageScroll({scrollTop: 760});
  await (await facade.$('.material-supply')).tap(); await flush();
  assert.equal(getCurrentPages().length, 2);
  assert.equal(current().data.view, 'material');
  assert.equal(current().__materialTarget.supplyId,many[0].supplyId);
  const request = wx.request, pending = [], scrolls = [];
  wx.request = options => options.url.endsWith('/franchise/engineering/materials/page') ? pending.push(options) : request(options);
  wx.pageScrollTo = options => scrolls.push(options);
  await h.runtime.callWxMethod('navigateBack', {delta: 1});
  assert.equal(current(), page); assert.equal(page.data.workspaceView, 'materials');
  assert.equal(page.data.materialProjectFilter, '在建');
  assert.equal(page.data.materialRows.length, 21); assert.equal(scrolls.at(-1).scrollTop, 760);
  const counts = {pending:21,confirm:0,received:0}, revision = JSON.stringify([counts,many]);
  pending[0].success({statusCode:200,data:{code:0,data:{items:many.slice(0,20),counts,hasMore:true,revision}}}); await flush();
  assert.equal(page.data.materialRows.length, 21, '不能先缩成第一页导致可见列表和滚动跳动');
  assert.equal(pending.length, 1, '同版本保留已读页，无须重新拉取第二页');
  assert.equal(page.data.materialRows.length, 21); assert.equal(page.data.materialPage, 2);
});

test('材料加载第二页失败后重试第二页，去重并继续第三页', async () => {
  const h = await setup();
  const project = {...rows[0],name:'合成分页工程'};
  const many = Array.from({length:41}, (_,index)=>({...supply(project,index+1),name:'合成分页材料 '+(index+1)}));
  const history = [supply(project,42,'confirm'),supply(project,43,'received')];
  h.materials([...many,...history]);
  const calls = [], request = wx.request;
  let secondPage;
  wx.request = options => {
    if (!options.url.endsWith('/materials/page')) return request(options);
    calls.push([options.data.page,options.data.projectStatus]);
    if (options.data.page !== 2) return request(options);
    if (calls.length===2) return setImmediate(()=>options.success({statusCode:503,data:{code:503,msg:'合成分页暂不可用'}}));
    secondPage = options;
  };

  const screen = await h.open('/pages/build/projects/index?destination=materials&filter='+encodeURIComponent('在建'));
  const page = current();
  await (await screen.$('.material-next')).tap();
  assert.equal(page.data.materialError,'合成分页暂不可用');
  assert.deepEqual(page.data.materialRows.map(row=>row.supplyId),many.slice(0,20).map(row=>row.supplyId));
  assert.equal(page.data.materialPage,1);
  assert.deepEqual(page.data.materialTabs.map(tab=>tab.count),[43,41,1,1]);

  const retry = await screen.$('.eng-empty button');
  const inFlight = retry.tap(); await flush();
  assert.deepEqual(calls.map(([number])=>number),[1,2,2],'加载更多失败后的原生重试按钮应请求第 2 页');
  await retry.tap();
  assert.equal(calls.length,3);
  const counts = {pending:41,confirm:1,received:1};
  secondPage.success({statusCode:200,data:{code:0,data:{items:[many[19],...many.slice(20,40)],counts,
    revision:JSON.stringify([counts,many]),hasMore:true}}});
  await inFlight;

  assert.equal(page.data.materialPage,2);
  assert.equal(page.data.materialError,'');
  assert.deepEqual(page.data.materialRows.map(row=>row.supplyId),many.slice(0,40).map(row=>row.supplyId));
  await (await screen.$('.material-next')).tap();
  assert.equal(page.data.materialPage,3);
  assert.deepEqual(page.data.materialRows.map(row=>row.supplyId),many.map(row=>row.supplyId));
  assert.deepEqual(page.data.materialTabs.map(tab=>tab.count),[43,41,1,1]);
  assert.deepEqual(calls,[[1,'IN_PROGRESS'],[2,'IN_PROGRESS'],[2,'IN_PROGRESS'],[3,'IN_PROGRESS']]);
  assert.equal(await screen.$('.material-next'),null);
});

test('初次读取材料第一页遇到 503 时重试第一页', async () => {
  const h = await setup();
  const requests = [], request = wx.request;
  wx.request = options => {
    if (!options.url.endsWith('/materials/page')) return request(options);
    requests.push(options.data.page);
    if (requests.length===1) return setImmediate(()=>options.success({statusCode:503,data:{code:503,msg:'合成首页暂不可用'}}));
    return request(options);
  };
  const screen = await h.open('/pages/build/projects/index?destination=materials');
  assert.equal(current().data.materialPage,0);
  await (await screen.$('.eng-empty button')).tap();
  assert.deepEqual(requests,[1,1]);
  assert.equal(current().data.materialPage,1);
  assert.equal(current().data.materialError,'');
});

for (const change of ['筛选','任职']) {
  test(`详情返回保留第二页重试位置，${change}变化丢弃迟到的重试响应`, async () => {
    const h = await setup();
    const project = {id:'71501',name:'合成续页工程',status:'IN_PROGRESS',nodes:[]};
    const many = Array.from({length:21}, (_,index)=>({...supply(project,index+1),name:'合成续页材料 '+(index+1)}));
    h.materials(many);
    const calls = [], request = wx.request;
    let delayed;
    wx.request = options => {
      if (options.url.endsWith('/engineering/'+project.id)) {
        return setImmediate(()=>options.success({statusCode:200,data:{code:0,data:project}}));
      }
      if (!options.url.endsWith('/materials/page')) return request(options);
      calls.push(options.data.page);
      if (options.data.page !== 2) return request(options);
      if (calls.length===2) return setImmediate(()=>options.success({statusCode:503,data:{code:503,msg:'合成续页失败'}}));
      delayed = options;
    };
    const screen = await h.open('/pages/build/projects/index?destination=materials');
    const page = current();
    await (await screen.$('.material-next')).tap();
    await (await screen.$('.material-supply')).tap(); await flush();
    assert.equal(current().data.view,'material');
    assert.equal(current().data.p.id,project.id);
    await h.runtime.callWxMethod('navigateBack',{delta:1}); await flush();
    assert.equal(current(),page);
    assert.equal(page.data.materialRows.length,20);
    assert.equal(page.data.materialError,'合成续页失败');
    assert.equal(page.data.materialAppendError,'合成续页失败');
    assert.ok(await screen.$('button.material-next'));
    const stale = (await screen.$('.eng-empty button')).tap(); await flush();
    assert.deepEqual(calls,[1,2,1,2]);

    if (change==='筛选') {
      await (await screen.$('.eng-search input')).trigger('confirm',{value:'合成无匹配'});
    } else {
      const auth = require('../miniprogram/api/auth');
      const currentPost = auth.currentApiPost();
      const next = {...currentPost,postId:'synthetic-material-retry-post',orgId:'synthetic-material-org'};
      auth.savePosts([currentPost,next]); auth.switchPost(next.postId);
      h.materials([]);
      page.onShow(); await flush();
    }

    delayed.success({statusCode:200,data:{code:0,data:{items:many.slice(20),counts:{pending:21,confirm:0,received:0},hasMore:false,revision:'旧查询版本'}}});
    await stale;
    assert.deepEqual(calls,[1,2,1,2,1]);
    assert.deepEqual(page.data.materialRows,[]);
    assert.deepEqual(page.data.materialTabs.map(tab=>tab.count),[0,0,0,0]);
    assert.equal(page.data.materialLoadedCount,0);
    assert.equal(page.data.materialTotalCount,0);
    assert.equal(page.data.materialPage,1);
    assert.equal(page.data.materialError,'');
  });
}

test('工程和材料列表省略未选筛选，保留显式筛选和页码', async () => {
  const h = await setup();
  await h.open('/pages/build/home/index');
  assert.equal(Object.hasOwn(h.projectRequests[0],'status'),false,'原生 wx.request 会把显式 undefined 发成字符串');
  await h.open('/pages/build/projects/index');
  assert.deepEqual(h.projectRequests.at(-1),{projection:'cards',page:1,pageSize:50});
  await current().search({detail:{value:'合成关键词'}});
  assert.deepEqual(h.projectRequests.at(-1),{projection:'cards',page:1,pageSize:50,keyword:'合成关键词'});
  await h.open('/pages/build/projects/index?destination=materials');
  assert.deepEqual(h.materialRequests.at(-1),{state:'pending',page:1,pageSize:20,keyword:''});
  await h.open('/pages/build/projects/index?destination=materials&filter='+encodeURIComponent('在建'));
  assert.equal(h.materialRequests.at(-1).projectStatus,'IN_PROGRESS');
});


test('旧后端没有跨项目材料接口时不显示假零量，沿当前项目打开原材料计划', async () => {
  const h = await setup();
  const request = wx.request, listCalls = [], summaries = [];
  wx.request = options => {
    if (options.url.endsWith('/materials/summary')) summaries.push(options.url);
    if (!options.url.endsWith('/materials/page')) return request(options);
    listCalls.push(options.method);
    // A proxy or old server may include its own code in a real HTTP 404 response.
    return setImmediate(() => options.success({statusCode:404,data:{code:500,msg:'No mapping'}}));
  };
  const screen = await h.open('/pages/build/projects/index?destination=materials');
  const page = current();
  const fallback = await screen.$('.material-project-fallback');
  assert.ok(fallback);
  assert.equal(await screen.$('.material-states'),null);
  assert.equal(await screen.$('button[bindtap="loadMaterials"]'),null);
  assert.equal(await screen.$('button[bindtap="retryMaterials"]'),null);
  assert.equal(await screen.$('.material-supply'),null);
  await fallback.tap(); await flush();
  assert.equal(current(),page);
  assert.equal(page.data.workspaceView,'projects');
  const project = await h.runtime.currentPage();
  await (await project.$('button[data-id="'+rows[0].id+'"][data-view="materials"]')).tap(); await flush();
  assert.equal(current().id,rows[0].id);
  assert.equal(current().data.view,'materials');
  assert.ok(summaries.some(url=>url.endsWith('/'+rows[0].id+'/materials/summary')));
  assert.ok(summaries.every(url=>url.endsWith('/'+rows[0].id+'/materials/summary')));
  assert.deepEqual(listCalls,['GET']);
  assert.deepEqual(h.writes,[]);
});

for (const [name,response] of [
  ['岗位拒绝',{statusCode:403,data:{code:403,msg:'当前岗位无权限'}}],
  ['普通业务错误',{statusCode:200,data:{code:404,msg:'当前材料暂不可读'}}],
  ['服务器故障',{statusCode:503,data:{code:503,msg:'服务暂时不可用'}}]
]) {
  test(name+'不误识别为旧后端无接口', async () => {
    const h = await setup();
    const request = wx.request;
    wx.request = options => options.url.endsWith('/materials/page')
      ? setImmediate(() => options.success(response)) : request(options);
    const screen = await h.open('/pages/build/projects/index?destination=materials');
    assert.equal(await screen.$('.material-project-fallback'),null);
    assert.match(await (await screen.$('.eng-error')).text(),new RegExp(response.data.msg));
    assert.ok(await screen.$('button[bindtap="retryMaterials"]'));
  });
}

test('旧接口冷开及从详情返回都只展示当次首屏，保留真实汇总和原供货入口', async () => {
  const h = await setup();
  const many = Array.from({length:21}, (_, index) => supply(rows[0], index+1));
  const request = wx.request, queries = [];
  let listed = many, counts = {pending:21,confirm:2,received:3};
  wx.request = options => {
    if (!options.url.endsWith('/materials/page')) return request(options);
    queries.push(options.data);
    return setImmediate(() => options.success({statusCode:200,data:{code:0,data:{
      items:listed.slice(0,20),counts,hasMore:listed.length>20
    }}}));
  };
  const screen = await h.open('/pages/build/projects/index?destination=materials');
  const page = current();
  assert.deepEqual(page.data.materialRows.map(row=>row.supplyId),many.slice(0,20).map(row=>row.supplyId));
  assert.deepEqual(page.data.materialTabs.map(row=>row.count),[26,21,2,3]);
  assert.match(await (await screen.$('.material-first-page')).text(),/旧版.*前 20 项/);
  assert.equal(await screen.$('.material-next'),null);
  await page.moreMaterials();
  assert.deepEqual(queries.map(row=>row.page),[1]);
  await (await screen.$('.material-supply')).tap(); await flush();
  assert.equal(current().__materialTarget.supplyId,many[0].supplyId);
  listed = [...many.slice(1), supply(rows[0],22), supply(rows[0],23)];
  counts = {pending:22,confirm:1,received:3};
  await h.runtime.callWxMethod('navigateBack',{delta:1}); await flush();
  assert.equal(current(),page);
  assert.deepEqual(page.data.materialRows.map(row=>row.supplyId),listed.slice(0,20).map(row=>row.supplyId));
  assert.deepEqual(page.data.materialTabs.map(row=>row.count),[26,22,1,3]);
  assert.deepEqual(queries.map(row=>[row.page,row.pageSize]),[[1,20],[1,20]]);
});

test('新版分页已读到第二页时降级到旧接口，仅替换为新的有效首屏', async () => {
  const h = await setup();
  const many = Array.from({length:21}, (_, index) => supply(rows[0], index+1));
  h.materials(many);
  const screen = await h.open('/pages/build/projects/index?destination=materials');
  const page = current();
  await page.moreMaterials();
  assert.equal(page.data.materialRows.length,21);
  const updated = [...many.slice(1),supply(rows[0],22)];
  const request = wx.request, queries = [];
  wx.request = options => {
    if (!options.url.endsWith('/materials/page')) return request(options);
    queries.push(options.data.page);
    return setImmediate(() => options.success({statusCode:200,data:{code:0,data:{
      items:updated.slice(0,20),counts:{pending:21,confirm:0,received:0},hasMore:true
    }}}));
  };
  await page.loadMaterials();
  assert.deepEqual(page.data.materialRows.map(row=>row.supplyId),updated.slice(0,20).map(row=>row.supplyId));
  assert.equal(page.data.materialTabs.find(tab=>tab.key==='pending').count,21);
  assert.equal(page.data.materialPage,1);
  assert.deepEqual(queries,[1]);
  assert.ok(await screen.$('.material-first-page'));
  assert.equal(await screen.$('.material-next'),null);
});

test('旧接口当前首页刷新失败会清空旧条目和徽标，重试可重新查到当次材料', async () => {
  const h = await setup();
  const request = wx.request, calls = [];
  let failed = false, list = [supply(rows[0])];
  wx.request = options => {
    if (!options.url.endsWith('/materials/page')) return request(options);
    calls.push(options.data.page);
    const response = failed ? {code:503,msg:'材料首屏暂不可用'} : {code:0,data:{
      items:list,counts:{pending:list.length,confirm:0,received:0},hasMore:false
    }};
    return setImmediate(() => options.success({statusCode:200,data:response}));
  };
  const screen = await h.open('/pages/build/projects/index?destination=materials');
  const page = current();
  assert.equal(page.data.materialRows.length,1);
  assert.equal(page.data.materialTabs.find(tab=>tab.key==='pending').count,1);
  failed = true;
  await page.loadMaterials();
  assert.deepEqual(page.data.materialRows,[]);
  assert.deepEqual(page.data.materialTabs.map(row=>row.count),[0,0,0,0]);
  assert.match(await (await screen.$('.eng-error')).text(),/材料首屏暂不可用/);
  list = [supply(rows[1],2),supply(rows[2],3)];
  failed = false;
  await (await screen.$('button[bindtap="retryMaterials"]')).tap();
  assert.deepEqual(page.data.materialRows.map(row=>row.supplyId),list.map(row=>row.supplyId));
  assert.equal(page.data.materialTabs.find(tab=>tab.key==='pending').count,2);
  assert.deepEqual(calls,[1,1,1]);
});

for (const change of ['首项转出', '等量更替', '排序变更']) {
  test('跨页间' + change + '后从一致版本重建当前查询', async () => {
    const h = await setup();
    const many = Array.from({length:21}, (_, index) => supply(rows[index%2], index+1));
    h.materials(many);
    await h.open('/pages/build/projects/index?destination=materials');
    const page = current();
    const next = change === '首项转出' ? [{...many[0], materialState:'received'}, ...many.slice(1)]
      : change === '等量更替' ? [...many.slice(1), supply(rows[0], 22)]
      : [...many.slice(1), {...many[0], nodeStartDate:'2026-12-30'}];
    h.materials(next);
    await page.moreMaterials();
    const visible = next.filter(row => row.materialState === 'pending');
    assert.deepEqual(page.data.materialRows.map(row=>row.supplyId), visible.map(row=>row.supplyId));
    assert.equal(page.data.materialTabs.find(tab=>tab.key==='pending').count, visible.length);
    assert.equal(page.data.materialMore, false);
    assert.deepEqual(h.materialRequests.map(row=>row.page), visible.length === 20 ? [1,2,1] : [1,2,1,2]);
    assert.ok(h.materialRequests.every(row=>row.pageSize===20));
  });
}

test('回页刷新遇到连续变动只重启一次，清空旧分栏并可手动重试', async () => {
  const h = await setup();
  const many = Array.from({length:21}, (_, index) => supply(rows[0], index+1));
  h.materials(many);
  const screen = await h.open('/pages/build/projects/index?destination=materials');
  const page = current();
  await page.moreMaterials();
  await (await screen.$('.material-supply')).tap(); await flush();
  const request = wx.request, pages = [];
  wx.request = options => {
    if (!options.url.endsWith('/materials/page')) return request(options);
    const {page: number,pageSize} = options.data;
    pages.push(number);
    const revised = [...many.slice(1), supply(rows[0], 21+pages.length)];
    return setImmediate(() => options.success({statusCode:200,data:{code:0,data:{
      items:revised.slice((number-1)*pageSize,number*pageSize),counts:{pending:21,confirm:0,received:0},
      hasMore:number === 1,revision:String(pages.length)
    }}}));
  };
  await h.runtime.callWxMethod('navigateBack',{delta:1}); await flush();
  assert.deepEqual(pages,[1,2,1,2]);
  assert.deepEqual(page.data.materialRows,[]);
  assert.match(page.data.materialError,/材料.*重试/);
  wx.request = request;
  await page.loadMaterials();
  assert.equal(page.data.materialRows.length,20);
  assert.equal(page.data.materialMore,true);
});

test('新搜索立即清空旧徽标，忽略旧分页和旧岗位的迟到回包', async () => {
  const h = await setup();
  const many = Array.from({length:21}, (_, index) => supply(rows[0], index+1));
  h.materials(many);
  await h.open('/pages/build/projects/index?destination=materials');
  const page = current(), pending = [], request = wx.request;
  wx.request = options => options.url.endsWith('/materials/page') ? pending.push(options) : request(options);
  const append = page.moreMaterials();
  const search = page.searchMaterials({detail:{value:'新查询'}});
  assert.equal(page.data.materialTabs.find(tab=>tab.key==='pending').count,0);
  pending[0].success({statusCode:200,data:{code:0,data:{items:many.slice(20),
    counts:{pending:21,confirm:0,received:0},hasMore:false,revision:'changed'}}});
  await append;
  assert.equal(pending.length,2);
  pending[1].success({statusCode:200,data:{code:1,msg:'查询失败'}});
  await search;
  assert.equal(page.data.materialTabs.find(tab=>tab.key==='pending').count,0);
  assert.equal(page.data.materialError,'查询失败');
  const read = page.loadMaterials();
  const auth = require('../miniprogram/api/auth'), original = auth.currentApiPost();
  auth.savePosts([original,{...original,postId:'other-material-post'}]); auth.switchPost('other-material-post');
  pending[2].success({statusCode:200,data:{code:0,data:{items:many.slice(0,20),
    counts:{pending:21,confirm:0,received:0},hasMore:true,revision:'new'}}});
  await read;
  assert.deepEqual(page.data.materialRows,[]);
  assert.equal(page.data.materialTabs.find(tab=>tab.key==='pending').count,0);
});

test('同岗位项目刷新失败保留可见列表，403 失权清空缓存和建档草稿', async () => {
  const h = await setup(); await h.open('/pages/build/projects/index');
  const page = current(); await page.openCreate(); page.setData({'createForm.name': '当前草稿'});
  wx.request = options => setImmediate(() => options.success({statusCode: 503, data: {code: 503, msg: '暂不可用'}}));
  await page.refreshOnline();
  assert.equal(page.data.cards.length, 3); assert.equal(page.data.createForm.name, '当前草稿');
  wx.request = options => setImmediate(() => options.success({statusCode: 403, data: {code: 403, msg: '权限已失效'}}));
  await page.refreshOnline();
  assert.deepEqual(page.data.cards, []); assert.deepEqual(page.__platRows, []);
  assert.equal(page.data.canCreate, false); assert.equal(page.data.creating, false); assert.equal(page.data.createForm.name, '');
});

test('详情返回的全量刷新期间下一页不能抢占请求或把旧第一页拼回列表', async () => {
  const h = await setup();
  const many = Array.from({length: 51}, (_, index) => ({...rows[0], id: String(BigInt(rows[0].id) + BigInt(index)), name: '原项目' + index}));
  h.projects(many); await h.open('/pages/build/projects/index');
  const page = current(); page.toggleProjects();
  const updated = many.map((row, index) => ({...row, name: '详情更新后' + index}));
  h.projects(updated);
  const request = wx.request, pending = [];
  wx.request = options => options.url.endsWith('/franchise/engineering/projects') ? pending.push(options) : request(options);
  const refresh = page.refreshOnline(), append = page.loadNextProjects(), started = pending.length;
  const nextButton = rendered('pages/build/projects/index.wxml', page.data).find(node => node.attrs?.bindtap === 'loadNextProjects');
  const nextPage = pending.find(options => options.data.page === 2);
  if (nextPage) nextPage.success({statusCode: 200, data: {code: 0, data: updated.slice(50)}});
  await append;
  pending[0].success({statusCode: 200, data: {code: 0, data: updated.slice(0, 50)}}); await refresh;
  assert.equal(page.data.cards[0].name, '详情更新后0');
  assert.equal(started, 1); assert.equal(nextButton.attrs.disabled, true);
  wx.request = request; await page.loadNextProjects();
  assert.equal(page.data.cards.length, 51); assert.equal(page.data.cards[0].name, '详情更新后0');
});

for (const source of ['home', 'projects']) for (const error of [{postInvalid: true, message: '工作身份已撤销'}, {code: 1103000002, message: '工作身份已撤销'}]) {
  test(source + ' 的 ' + (error.postInvalid ? 'postInvalid' : '1103000002') + ' 清空所有工程缓存和草稿', async t => {
    const h = await setup(); await h.open('/pages/build/home/index');
    const page = current(), tap = workspaceBar(t); tap(8); await flush();
    await page.openCreate(); page.setData({'createForm.name': '已撤销岗位草稿'});
    const api = require('../miniprogram/utils/platform-engineering').api.projects;
    const method = source === 'home' ? 'page' : 'pageChunk', original = api[method];
    api[method] = () => Promise.reject(error);
    try { await (source === 'home' ? page.loadOnline() : page.refreshOnline()); }
    finally { api[method] = original; }
    assert.equal(page.data.cards.length, 0); assert.equal(page.__platRows.length, 0);
    assert.equal(page.data.createForm.name, ''); assert.equal(page.data.creating, false); assert.equal(page.data.canCreate, false);
    assert.equal(page.data.eng?.recent || null, null);
    assert.match(source === 'home' ? page.data.homeError : page.data.error, /工作身份已撤销/);
  });
}

test('工程失权清理后，之前建档请求的迟到成功不能打开旧工程详情', async () => {
  const h = await setup(); await h.open('/pages/build/projects/index');
  const page = current(); await page.openCreate(); page.setData({'createForm.name': '失权前提交', 'createForm.floors': '2'});
  const api = require('../miniprogram/utils/platform-engineering').api.projects;
  const create = api.create, chunk = api.pageChunk; let finish;
  api.create = () => new Promise(resolve => { finish = resolve; });
  api.pageChunk = () => Promise.reject({postInvalid: true, message: '工作身份已撤销'});
  try {
    const submit = page.submitCreateOnline(); await page.refreshOnline();
    finish(rows[0]); await submit;
    assert.equal(current(), page); assert.equal(page.data.canCreate, false); assert.equal(page.data.cards.length, 0);
  } finally { api.create = create; api.pageChunk = chunk; }
});

test('已提交建档在其他页面返回结果时不会抢导航，回到工作台可继续使用', async t => {
  const h = await setup(); await h.open('/pages/build/projects/index');
  const page = current(), tap = workspaceBar(t); await page.openCreate();
  page.setData({'createForm.name': '后台建档', 'createForm.phone': '13900008158', 'createForm.floors': '2'});
  const request = wx.request, writes = [];
  wx.request = options => options.method === 'POST' ? writes.push(options) : request(options);
  const submit = page.submitCreateOnline(); tap(2); await flush();
  await h.runtime.callWxMethod('navigateTo', {url: '/pages/build/record/index?id=' + rows[0].id + '&view=overview'}); await flush();
  const detail = current();
  writes[0].success({statusCode: 200, data: {code: 0, data: rows[0]}}); await submit;
  assert.equal(current(), detail); assert.equal(page.data.busy, false); assert.equal(page.data.creating, false);
  await h.runtime.callWxMethod('navigateBack'); tap(8); await flush();
  assert.equal(current(), page); assert.equal(page.data.busy, false); assert.equal(page.data.canCreate, true);
});

for (const [field, value] of [['roleCode', 'project-manager'], ['orgType', 'headquarters'], ['orgId', 'other-org'], ['tenantId', 'other-tenant']]) {
test('同 postId 的 ' + field + ' 变更立即清掉常驻首页、列表和草稿，拒绝迟到旧请求', async t => {
  const h = await setup();
  await h.open('/pages/build/home/index');
  const page = current(), tap = workspaceBar(t); tap(8); await flush();
  await page.openCreate(); page.setData({'createForm.name': '旧岗位草稿'});
  const auth = require('../miniprogram/api/auth'), pending = [];
  wx.request = options => pending.push(options);
  const oldRequest = page.refreshOnline();
  const oldPost = auth.currentApiPost(); auth.savePosts([{...oldPost, [field]: value}]);
  page.onShow();
  assert.equal(page.data.eng, null); assert.deepEqual(page.data.cards, []);
  assert.equal(page.data.createForm.name, ''); assert.equal(page.data.creating, false);
  pending[0].success({statusCode: 200, data: {code: 0, data: [{...rows[0], name: '旧岗位项目'}]}});
  await oldRequest; await flush();
  assert.deepEqual(page.data.cards, []);
});
}

for (const role of ['boss', 'finance']) {
  test(role + ' 的工程只读直链不接管工程岗位主导航', async () => {
    const h = await setup(role);
    await h.open('/pages/build/projects/index?destination=materials&filter=' + encodeURIComponent('在建'));
    const page = current();
    assert.equal(page.data.materialRows[0].projectId, rows[0].id);
    assert.equal(page.data.workspaceView, 'materials');
    const view = await h.runtime.currentPage();
    assert.ok(await view.$('brand-header[back="true"]'));
    assert.equal(page.switchWorkspaceTab({key: 'engineering', index: 2}), false);
    if (role === 'finance') assert.equal(page.data.canCreate, false);
    else assert.equal(page.data.readOnly, true);
  });
}

test('旧后端可浏览工程列表，缺少合同建档能力时不展示入口也不能提交', async () => {
  const h = await setup('engineer', false);
  const page = await h.open('/pages/build/projects/index');
  assert.equal(current().data.cards.length, 3);
  assert.equal(await page.$('.eng-create-entry'), null);
  await current().openCreate();
  await current().submitCreateOnline();
  assert.deepEqual(h.writes, []);
  const home = await h.open('/pages/build/home/index');
  assert.equal(await home.$('.eng-create-entry'), null);
  const direct = await h.open('/pages/build/projects/index?mode=filing');
  assert.equal(await direct.$('.eng-create-form'), null);
  assert.match(current().data.error, /无法按合同建档/);
});

test('合同查询在页面隐藏时失效，回来后沿用搜索词重新查询', async () => {
  const h = await setup();
  await h.open('/pages/build/projects/index');
  const page = current(), request = wx.request, pending = [];
  wx.request = options => options.url.endsWith('/contract-filing/candidates')
    ? pending.push(options) : request(options);
  const initial = page.openCreate();
  page.setData({filingKeyword:'林宅'});
  page.onHide();
  pending[0].success({statusCode:200,data:{code:0,data:[{contractId:'old'}]}});
  await initial;
  assert.deepEqual(page.data.filingRows,[]);
  page.onShow();
  assert.equal(pending.length,2);
  assert.equal(pending[1].data.keyword,'林宅');
  pending[1].success({statusCode:200,data:{code:0,data:[{contractId:'current'}]}});
  await flush();
  assert.equal(page.data.filingMode,'select');
  assert.deepEqual(page.data.filingRows,[{contractId:'current'}]);
});

test('合同未匹配保留原表单；不能通过独立或增项开关绕过正式合同', async () => {
  const h = await setup();
  const page = await openFiling(h);
  const form = current();
  form.setData({'createForm.name':'陈家乡墅','createForm.customer':'陈先生','createForm.city':'武汉','createForm.phone':'13900008157','createForm.floors':'2'});
  await form.submitCreateOnline();
  assert.match(form.data.error,/已签正式施工合同/);
  assert.equal(form.data.creating,true);
  assert.equal(form.data.createForm.name,'陈家乡墅');
  assert.equal(h.filingRequests[0].independent,undefined);
  assert.equal(await page.$('switch'),null);
  assert.equal(typeof form.toggleIndependent,'undefined');
  assert.equal(typeof form.pickCreateParent,'undefined');
  form.setData({'createForm.phone':'13900008158','createForm.independent':true,'createForm.parentIndex':1});
  await form.submitCreateOnline();
  assert.equal(h.filingRequests[1].independent,undefined);
  assert.equal(h.filingRequests[1].parentProjectId,undefined);
  assert.equal(h.filingRequests[1].name,'陈家乡墅');
  assert.ok(h.writes.every(url=>url.endsWith('/projects/contract-filing')));
});

test('合同核对复用原工程时沿用返回的大 ID，不把复用提示成新项目或重建付款计划',async()=>{
 const h=await setup();
 h.filing({...rows[0],reused:true});
 await openFiling(h);
 current().setData({'createForm.name':'林家乡墅','createForm.customer':'林先生','createForm.city':'泉州','createForm.phone':'13900008158','createForm.floors':'2'});
 await current().submitCreateOnline();await flush();
 assert.equal(current().route,'pages/build/record/index');assert.equal(current().id,rows[0].id);assert.equal(current().data.view,'overview');
 assert(h.toasts.includes('已打开原工程'));assert(!h.toasts.includes('项目已创建'));
 assert.equal(h.filingRequests.length,1);assert.ok(h.writes.every(url=>url.endsWith('/projects/contract-filing')));
});

test('存量增项保留自己的记录 ID，并提供原主工程的合同及开工办理路径',async()=>{
 const h=await setup();
 const p=require('../miniprogram/utils/platform-engineering').projectView({...rows[2],sourceType:'INCREMENT',parentProjectId:rows[0].id});
 assert.equal(p.id,rows[2].id);assert.equal(p.parentProjectId,rows[0].id);
 const page=await h.runtime.mountFixture({file:path.resolve(__dirname,'../miniprogram/pages/build/record/index.wxml'),data:{p,view:'overview',actions:[]},
  methods:{go(e){require('../miniprogram/utils/page-navigation').open(e.currentTarget.dataset.url);}}});
 const original=await page.$('button[bindtap="go"]');assert.match(await original.text(),/打开原工程/);
 await original.tap();await flush();assert.equal(current().id,rows[0].id);assert.equal(current().data.view,'overview');
 assert.deepEqual(h.writes,[]);
});

test('工程首页使用专用概览，最近项目仍随数量显示原入口', async () => {
  const h = await setup();
  const home = await h.open('/pages/build/home/index');
  assert.ok(await home.$('engineering-overview'));
  assert.equal(await home.$('home-overview[role="engineering"]'),null);
  for (const count of [0, 1, 3]) {
    h.projects(rows.slice(0, count));
    const page = await h.open('/pages/build/home/index');
    assert.equal(!!(await page.$('.eng-recent-project')), count > 0);
    assert.equal(!!(await page.$('.eng-recent-footer button')), count > 1);
    const text = rendered('pages/build/home/index.wxml', current().data).map(content).join('');
    assert.ok(!/进度以项目详情为准|可在这里继续办理|平台待办|已加载可办理/.test(text));
  }
  assert.deepEqual(h.writes, []);
});

test('微信原生传入的编码筛选参数会解码后匹配项目', async () => {
  const h = await setup();
  await h.open('/pages/build/projects/index');
  current().onLoad({filter:encodeURIComponent('在建')});
  current().applyProjectFilters();
  assert.equal(current().data.filter,'在建');
  assert.equal(current().data.cards.length,1);
  assert.doesNotThrow(()=>current().onLoad({filter:'%E0%A4%A'}));
});

test('项目页直接展示搜索和列表，建档原链接仍可取消并返回工程工作台', async () => {
  const h = await setup();
  let page = await h.open('/pages/build/projects/index');
  assert.equal(await page.$('.eng-project-title'), null);
  assert.equal(await page.$('.eng-create-entry'), null);
  assert.equal(current().data.visibleCards.length, 1);
  await (await page.$('.eng-project-more button')).tap();
  assert.equal(current().data.visibleCards.length, 3);
  const text = rendered('pages/build/projects/index.wxml', current().data).map(content).join('');
  assert.ok(!text.includes('-1%'), '未知进度不展示负数百分比');
  await (await page.$('.eng-project-more button')).tap();
  assert.equal(current().data.visibleCards.length, 1);
  await (await page.$('.eng-search-input')).input('王女士');
  assert.equal(current().data.cards[0].id, rows[1].id);
  await (await page.$('.eng-search-input')).input('厦门');
  assert.equal(current().data.cards[0].id, rows[2].id);
  h.projects([]);
  page = await h.open('/pages/build/projects/index');
  assert.equal(await page.$('.eng-project-open'), null);
  assert.equal(await page.$('.eng-project-more'), null);
  assert.equal(await page.$('button[bindtap="showProjects"]'), null);
  assert.equal(await page.$('.eng-create-entry'), null);
  page = await openFiling(h);
  assert.ok(await page.$('.eng-create-form'));
  assert.equal(await page.$('picker[range-key="name"]'),null,'不再新建没有独立应收依据的增项空壳');
  assert.equal(await page.$('.eng-project-open'), null);
  await (await page.$('[bindtap="cancelCreate"]')).tap();
  await flush();
  assert.equal(current().data.workspaceView, 'home');
  assert.deepEqual(h.writes, []);
});

test('材料Tab与常用入口打开跨项目材料，点击供货转到原工程材料详情', async () => {
  const h = await setup();
  const organization = require('../miniprogram/utils/organization');
  const material = organization.navigation({ loggedIn: true, active: true, orgType: 'store', role: 'engineer' }).tabs.find(tab => tab.key === 'materials');
  assert.equal(material.url, '/pages/build/projects/index?destination=materials');
  let page = await h.open('/pages/build/home/index');
  await (await page.$('button[data-action="materials"]')).tap(); await flush();
  assert.equal(current().data.workspaceView, 'materials');
  assert.equal(current().data.navigationIndex, 9);
  page = await h.runtime.currentPage();
  assert.match(await (await page.$('.material-supply')).text(), /合格实收 6/);
  assert.equal(await page.$('.eng-create-entry'), null);
  await (await page.$('.material-supply')).tap(); await flush();
  assert.equal(current().route, 'pages/build/record/index');
  assert.equal(current().id, rows[0].id);
  assert.equal(current().data.view, 'material');
  assert.equal(current().data.error, '');
  assert.ok(current().data.p);
  assert.deepEqual(h.writes, []);
});

test('门店任职的地图权限投影为空，材料底栏和项目入口沿后端授权打开同一原到货记录', async t => {
  const h = await setup();
  const auth = require('../miniprogram/api/auth');
  const post = {...auth.currentApiPost(), userId:'7101', permissions:[]};
  auth.savePosts([post]);
  const project = {id:'71001',name:'合成工程 A',status:'IN_PROGRESS',managerUserId:post.userId,nodes:[]};
  const item = {...supply(project),name:'合成材料 A',receipts:[{id:'71002',actualQuantity:6,quality:'OK',qualified:true}]};
  const original = wx.request, reads = [];
  wx.request = options => {
    const url = new URL(options.url).pathname.replace('/admin-api','');
    if (url === '/franchise/engineering/projects/contract-filing') {
      reads.push([url,options.method,options.header['X-Post-Id']]);
      return setImmediate(() => options.success({statusCode:200,data:{code:403,msg:'无工程写授权'}}));
    }
    let data;
    if (url === '/franchise/engineering/projects') data = [project];
    else if (url === '/franchise/engineering/'+project.id) data = project;
    else if (url.endsWith('/'+project.id+'/payment-plan')) data = {paymentPlan:null,needsRefresh:false,contractChanged:false};
    else if (url.endsWith('/'+project.id+'/materials/summary')) {
      data = {projectId:project.id,plans:[{materialPlanId:item.materialPlanId,lines:[item]}]};
    } else if (url.endsWith('/materials/page')) {
      data = {items:[item],counts:{pending:1,confirm:0,received:0},hasMore:false,revision:'fixture'};
    } else if (url === '/franchise/home/metrics/materials') {
      data = {rows:[{id:item.supplyId,source_id:item.supplyId,source_type:'material',project_id:project.id}],
        total:1,page:1,pageSize:20,cents:0};
    } else return original(options);
    reads.push([url,options.method,options.header['X-Post-Id']]);
    setImmediate(() => options.success({statusCode:200,data:{code:0,data}}));
  };

  const assertOriginal = async () => {
    await flush();
    const page = current().data;
    assert.equal(page.view,'material');
    assert.equal(page.p.id,project.id);
    assert.deepEqual(page.arrivals.map(row=>row.id),['71002']);
    assert.equal(page.materialFinanceVisible,false);
    assert.equal(page.own,false);
    assert.deepEqual(page.actions,[]);
  };

  await h.open('/pages/home-metrics/index?role=engineering&metric=materials');
  await (await (await h.runtime.currentPage()).$('button[bindtap="open"]')).tap();
  await assertOriginal();

  await h.open('/pages/build/projects/index');
  await (await (await h.runtime.currentPage()).$('.eng-project-open')).tap(); await flush();
  const hub = await h.runtime.currentPage();
  assert.equal(current().data.view,'overview',JSON.stringify({route:hub.path,error:current().data.error}));
  assert.ok(current().data.hub,current().data.error);
  const materialEntry=current().data.hub.entries.find(entry=>entry.key==='funds');
  await (await hub.$('button[data-url="'+materialEntry.url+'"]')).tap(); await flush();
  assert.equal(current().data.view,'materials');
  const materials = await h.runtime.currentPage();
  const lineUrl = current().data.plans[0].lines[0].supplyDetailUrl;
  await (await materials.$('button[data-url="'+lineUrl+'"]')).tap();
  await assertOriginal();

  await h.open('/pages/build/home/index');
  workspaceBar(t)(9); await flush();
  assert.equal(reads.filter(([url])=>url.endsWith('/materials/page')).length,1,
    '材料底栏首次读取应发送后端请求，页面错误：'+current().data.materialError);
  assert.deepEqual(current().data.materialTabs.map(row=>row.count),[1,1,0,0]);
  await (await (await h.runtime.currentPage()).$('.material-supply')).tap();
  await assertOriginal();
  assert.ok(reads.some(([url])=>url.endsWith('/projects/contract-filing')),'工程岗位只有读取授权时必须由服务端明确拒绝写权限');
  assert.ok(reads.every(([,method,postId])=>method==='GET'&&postId===post.postId));
  assert.deepEqual(h.writes,[]);
});

test('老板工程总览的四卡跳转与统计口径一致', async () => {
  const h = await setup('boss');
  for (const [action, filter] of [['projects', '全部'], ['active', '在建'], ['pending', '待开工'], ['delivery', '待交付']]) {
    const page = await h.open('/pages/engineering/index');
    assert.equal(current().data.activeCount, 1);
    await (await page.$('.eng-shortcuts button[data-action="' + action + '"]')).tap(); await flush();
    assert.equal(current().data.filter, filter);
  }
});

for (const role of ['boss', 'owner']) {
  test(role + ' 各工作台隐藏建档，原页面仍按权限校验', async () => {
    const h = await setup(role);
    const routes = ['/pages/admin/department/index?area=engineering', '/pages/admin/home/index'];
    const engineering=await h.open(routes[0]);
    assert.equal(await engineering.$('.eng-create-entry'),null);
    assert.equal(await engineering.$('button[bindtap="openDepartmentBrief"]'),null);
    const home=await h.open(routes[1]);
    assert.equal(await home.$('.eng-create-entry'),null);
    await h.runtime.callWxMethod('navigateTo',{url:'/pages/build/projects/index?mode=filing'});
    await flush();
    assert.ok(await (await h.runtime.currentPage()).$('.eng-create-form'));
    const business = await h.open('/pages/admin/department/index?area=business');
    assert.equal(await business.$('.eng-create-entry'), null);
    const blocked = await setup(role, false);
    for (const route of routes) {
      assert.equal(await (await blocked.open(route)).$('.eng-create-entry'), null);
    }
  });
}

test('工作台显示对应岗位的待办标题，积分卡异常态仍可重试', () => {
  const files = ['pages/build/home/index.wxml', 'pages/engineering/index.wxml', 'pages/business/index.wxml', 'pages/admin/home/index.wxml'];
  for (const file of files) {
    const source = require('node:fs').readFileSync(path.resolve(__dirname, '../miniprogram', file), 'utf8');
    if (file === 'pages/engineering/index.wxml') assert.match(source, />今日待办</);
    else {
      const tag = source.match(/<todo-preview\b[^>]*\/>/)[0];
      assert.match(tag, /appearance="home"/);
      const definition = {};
      const fs = require('node:fs');
      require('node:vm').runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/todo-preview/index.js'), 'utf8'),
        {Component: value => Object.assign(definition, value)});
      const title = tag.match(/\btitle="([^"]+)"/)?.[1] || definition.properties.title.value;
      const ownerMode = file.includes('admin/home');
      if (ownerMode) assert.match(tag, /owner-mode="{{true}}"/);
      const heading = rendered('components/todo-preview/index.wxml', {appearance:'home', title, ownerMode});
      assert.ok(heading.some(node => node.text === '今日待办'), file);
    }
    assert.ok(!source.includes('platformTodos.count'), file);
  }
  for (const state of ['ready', 'suspended', 'empty', 'error']) {
    const nodes = rendered('components/point-asset-card/index.wxml', { visible: true, state });
    assert.ok(!nodes.map(content).join('').includes('按当前工作身份使用'));
    assert.equal(nodes.some(node => node.tag === 'button'), state !== 'ready');
  }
});

test('项目搜索与材料三栏独立，晚返回的材料请求不能覆盖当前栏', async t => {
  const h=await setup();
  const waiting=supply(rows[1],2,'confirm'), received={...supply(rows[2],3,'received'),received:12,remaining:0};
  h.materials([supply(rows[0]),waiting,received]);
  await h.open('/pages/build/projects/index');
  const page=current();
  page.filter({currentTarget:{dataset:{value:'待交付'}}});
  await page.search({detail:{value:'陈家'}});
  const tap=workspaceBar(t);
  page.toggleProjects();
  tap(9); await flush();
  assert.equal(page.data.materialState,'pending');
  assert.deepEqual(page.data.materialTabs.map(row=>row.count),[3,1,1,1]);

  const request = wx.request, delayed = [];
  wx.request = options => options.url.endsWith('/materials/page') && options.data.state==='confirm'
    ? delayed.push(options) : request(options);
  const view = await h.runtime.currentPage();
  const slowTab = (await view.$('button[data-state="confirm"]')).tap(); await flush();
  await (await view.$('button[data-state="received"]')).tap(); await flush();
  delayed[0].success({statusCode:200,data:{code:0,data:{items:[waiting],counts:{pending:1,confirm:1,received:1},hasMore:false}}});
  await slowTab; await flush();
  assert.deepEqual(page.data.materialRows.map(row=>row.supplyId),[received.supplyId]);
  wx.request=request;
  await (await view.$('button[data-state="confirm"]')).tap(); await flush();
  assert.deepEqual(page.data.materialRows.map(row=>row.termsMissingText),['待补 采购凭据']);
  assert.equal(page.data.materialRows[0].receiptText,'合格实收 6 / 12吨 · 尚缺 6吨');

  tap(8); await flush();
  assert.equal(page.data.filter,'待交付');
  assert.equal(page.data.keyword,'陈家');
  assert.equal(page.data.expandedProjects,true);
  assert.deepEqual(page.data.cards.map(row=>row.id),[rows[2].id]);
  tap(9);await flush();
  assert.equal(page.data.materialState,'confirm');
  await page.searchMaterials({detail:{value:'林家'}});
  assert.deepEqual(page.data.materialTabs.map(row=>row.count),[1,1,0,0]);
  assert.deepEqual(page.data.materialRows,[]);
});

for (const [name,statusCode,code] of [['HTTP 403 使用代理业务码',403,9001],['HTTP 200 使用业务 403',200,403],['任职失效',200,1103000002]]) {
  test(name+' 清除原清单并丢弃迟到回包，即使地图投影未变化', async () => {
    const h = await setup();
    const many = Array.from({length:21}, (_,index)=>supply(rows[0],index+1));
    h.materials(many);
    const screen = await h.open('/pages/build/projects/index?destination=materials');
    const page = current(), pending = [], request = wx.request;
    assert.equal(page.data.materialRows.length,20);
    let recover;
    wx.request = options => {
      if (options.url.endsWith('/materials/page')) return pending.push(options);
      if (options.url.endsWith('/platform/posts/mine')) { recover=options; return; }
      return request(options);
    };
    const stale = page.loadMaterials();
    const read = page.loadMaterials(true);
    pending[1].success({statusCode,data:{code,msg:'当前身份无法查看材料'}});
    await read;
    pending[0].success({statusCode:200,data:{code:0,data:{items:many.slice(0,20),counts:{pending:21,confirm:0,received:0}}}});
    await stale;
    assert.deepEqual(page.data.materialRows,[]);
    assert.equal(page.data.materialPage,0);
    assert.equal(await (await screen.$('button[data-state="pending"]')).text(),'待到货');
    assert.match(await (await screen.$('.eng-error')).text(),/当前身份无法查看材料/);
    if (recover) {
      recover.success({statusCode:200,data:{code:0,data:[]}});
      await flush();
      assert.equal(current().route,'pages/account/index');
    }
  });
}

test('材料返回成功零量才展示空态和数字，缺少清单或任一计数可重试', async () => {
  const h = await setup();
  const auth = require('../miniprogram/api/auth');
  auth.savePosts([{...auth.currentApiPost(),permissions:[]}]);
  h.materials([]);
  const screen = await h.open('/pages/build/projects/index?destination=materials');
  const page = current(), request = wx.request;
  assert.equal(await (await screen.$('.eng-empty')).text(),'当前状态暂无材料');
  assert.equal(await (await screen.$('button[data-state="pending"]')).text(),'待到货 0');
  for (const invalid of [null,{items:[],counts:{pending:0,confirm:0}},{items:[],counts:{pending:0,confirm:0,received:null}}]) {
    wx.request = options => setImmediate(()=>options.success({statusCode:200,data:{code:0,data:invalid}}));
    await page.loadMaterials();
    assert.match(await (await screen.$('.eng-error')).text(),/未收到材料状态清单/);
    assert.equal(await (await screen.$('button[data-state="pending"]')).text(),'待到货');
  }
  wx.request = request;
  await (await screen.$('button[bindtap="retryMaterials"]')).tap();
  assert.equal(await (await screen.$('.eng-empty')).text(),'当前状态暂无材料');
});

for (const [statusCode,code] of [[401,9002],[200,401]]) {
  test(`材料鉴权到期 ${statusCode}/${code} 清场，旧岗位回包不影响重登和返回`, async () => {
    const h = await setup();
    const auth = require('../miniprogram/api/auth'), http = require('../miniprogram/api/http');
    const post = auth.currentApiPost();
    const url = '/pages/build/projects/index?destination=materials';
    await h.open(url);
    const pending = [], request = wx.request;
    wx.request = options => options.url.endsWith('/materials/page') ? pending.push(options) : request(options);
    const expired = current().loadMaterials();
    pending[0].success({statusCode,data:{code,msg:'登录已过期'}});
    await expired;
    assert.equal(http.token(),'');
    assert.equal(current().route,'pages/account/index');

    auth.saveLogin({accessToken:'isolated-material-relogin'});
    auth.savePosts([post]); auth.switchPost(post.postId);
    wx.request = request;
    const screen = await h.open(url), page = current();
    wx.request = options => options.url.endsWith('/materials/page') ? pending.push(options) : request(options);
    const old = page.loadMaterials();
    auth.switchPost('next-isolated-material-post');
    wx.request = request;
    const fresh = page.loadMaterials();
    pending[1].success({statusCode,data:{code,msg:'上一任职请求'}});
    await Promise.all([old,fresh]);
    assert.equal(http.token(),'isolated-material-relogin');
    assert.equal(page.data.materialRows.length,3);
    assert.equal(page.data.materialError,'');

    wx.request = options => options.url.endsWith('/materials/page') ? pending.push(options) : request(options);
    const exiting = page.loadMaterials();
    await (await screen.$('.material-supply')).tap();
    auth.logout();
    pending[2].success({statusCode:200,data:{code:0,data:{items:[supply(rows[0])],counts:{pending:1,confirm:0,received:0}}}});
    await exiting;
    await h.runtime.callWxMethod('navigateBack',{delta:1}); await flush();
    assert.equal(current(),page);
    assert.deepEqual(page.data.materialRows,[]);
    assert.equal(page.data.materialError,'请先登录后查看工程材料');
  });
}

test('在同一个页面切回材料底栏会重新向后端核对读取范围', async t => {
  const h = await setup();
  await h.open('/pages/build/home/index');
  const page = current(),tap = workspaceBar(t);
  tap(9); await flush();
  assert.equal(page.data.materialRows.length,3);
  tap(2);
  const request = wx.request;
  wx.request = options => options.url.endsWith('/materials/page')
    ? setImmediate(()=>options.success({statusCode:200,data:{code:403,msg:'当前身份无法查看材料'}}))
    : request(options);
  tap(9); await flush();
  assert.equal(current(),page);
  assert.deepEqual(page.data.materialRows,[]);
  assert.equal(page.data.materialError,'当前身份无法查看材料');
});

test('从项目列表进入工程办理后，再切材料栏会刷新已缓存的状态', async t => {
  const h=await setup();
  const pending=supply(rows[0]);
  h.materials([pending]);
  const screen=await h.open('/pages/build/projects/index');
  const page=current(), tap=workspaceBar(t);
  tap(9); await flush();
  assert.deepEqual(page.data.materialTabs.map(row=>row.count),[1,1,0,0]);
  tap(8); await flush();
  await (await screen.$('.eng-project-open')).tap(); await flush();
  h.materials([{...pending,materialState:'received',received:12,remaining:0}]);
  await h.runtime.callWxMethod('navigateBack',{delta:1}); await flush();
  assert.equal(current(),page);
  tap(9); await flush();
  assert.deepEqual(page.data.materialTabs.map(row=>row.count),[1,0,0,1]);
  assert.deepEqual(page.data.materialRows,[]);
});

for (const failure of [503, -1]) test(
  '建档直达链接二次查权临时失败时可留在原页重试：'+failure,
  async () => {
    const h = await setup('project-manager');
    const originalRequest = wx.request;
    let checks = 0, candidates = 0;
    wx.request = options => {
      const url = new URL(options.url).pathname;
      if (options.method === 'GET' && url.endsWith('/contract-filing/candidates')) candidates++;
      if (options.method === 'GET' && url.endsWith('/projects/contract-filing') && ++checks === 2) {
        return setImmediate(() => failure < 0
          ? options.fail({errMsg:'request:fail timeout'})
          : options.success({statusCode:failure,data:{msg:'服务暂时不可用'}}));
      }
      return originalRequest(options);
    };
    const home = await h.open('/pages/build/home/index');
    assert.equal(await home.$('.eng-create-entry'),null);
    await h.runtime.callWxMethod('navigateTo',{url:'/pages/build/projects/index?mode=filing'});await flush();
    let page = await h.runtime.currentPage();
    assert.equal(current().data.mode,'filing');
    assert.equal(current().data.canCreate,false);
    assert.match(current().data.error,/暂时无法校验建档权限/);
    assert.equal(await page.$('.eng-create-form'),null);
    assert.equal(candidates,0);
    await (await page.$('.eng-filing-retry')).tap(); await flush();
    page = await h.runtime.currentPage();
    assert.ok(await page.$('.eng-create-form'));
    assert.equal(await page.$('.eng-filing-retry'),null);
    assert.equal(checks,3);
    assert.equal(candidates,1);
    assert.deepEqual(h.writes,[]);
  });

test('建档二次校验明确拒绝时不开放表单或临时重试入口', async () => {
  const h = await setup('project-manager');
  const originalRequest = wx.request;
  let checks = 0;
  wx.request = options => {
    const url = new URL(options.url).pathname;
    if (options.method === 'GET' && url.endsWith('/projects/contract-filing') && ++checks === 2) {
      return setImmediate(() => options.success({statusCode:403,data:{code:403,msg:'岗位无权办理'}}));
    }
    return originalRequest(options);
  };
  const home = await h.open('/pages/build/home/index');
  assert.equal(await home.$('.eng-create-entry'),null);
  await h.runtime.callWxMethod('navigateTo',{url:'/pages/build/projects/index?mode=filing'}); await flush();
  const page = await h.runtime.currentPage();
  assert.equal(current().data.mode,'');
  assert.match(current().data.error,/当前工作身份无法按合同建档/);
  assert.equal(await page.$('.eng-create-form'),null);
  assert.equal(await page.$('.eng-filing-retry'),null);
  assert.deepEqual(h.writes,[]);
});

test('P-LAYOUT 工程搜索只发末次请求，输入时不报暂无；切页取消，迟到响应不覆盖', async t => {
  const h = await setup();
  await h.open('/pages/build/projects/index');
  const page = current(), start = h.projectRequests.length;
  t.mock.timers.enable({apis:['setTimeout']});
  const searches = ['陈','陈家','陈家乡墅'].map(value=>page.search({detail:{value}}));
  t.mock.timers.tick(249);
  assert.equal(h.projectRequests.length,start,'输入防抖期间不逐字请求');
  const view = () => render(page.file,page.data).map(content).join('');
  assert.doesNotMatch(view(), /暂无符合条件的项目|暂无项目/);
  t.mock.timers.tick(1);
  await Promise.all(searches);
  assert.equal(h.projectRequests.length,start+1);
  assert.equal(h.projectRequests.at(-1).keyword,'陈家乡墅');
  assert.deepEqual(page.data.cards.map(row=>row.id),[rows[2].id]);
  const req = wx.request, waiting = [];
  wx.request = options => options.url.endsWith('/engineering/projects') ? waiting.push(options) : req(options);
  const slow = page.search({detail:{value:'王家'}});
  t.mock.timers.tick(250);
  assert.equal(waiting.length,1);
  const next = page.search({detail:{value:'陈家'}});
  waiting[0].success({statusCode:200,data:{code:0,data:[rows[1]]}});
  await slow;
  assert.notEqual(page.__platRows[0]?.id, rows[1].id);
  assert.doesNotMatch(view(), /暂无符合条件的项目|暂无项目/);
  page.switchWorkspaceTab({key:'materials'});
  t.mock.timers.tick(500);
  await next;
  assert.equal(waiting.length,1,'离开项目时不再发送尾请求');
  page.switchWorkspaceTab({key:'projects'});
  assert.equal(waiting.length,2);
  waiting[1].success({statusCode:200,data:{code:0,data:[rows[2]]}});
  await flush();
  assert.equal(page.data.cards[0].id,rows[2].id);
  assert.equal(page.data.projectRequestPending,false);
});

test('P-LAYOUT 工程同表静默刷新不重写卡片，实际进度变化仍刷新', async () => {
  const h = await setup();
  await h.open('/pages/build/projects/index');
  const page = current(), writes = [], apply = page.setData.bind(page);
  page.setData = patch => { writes.push(Object.keys(patch)); apply(patch); };
  await page.refreshOnline(false,true);
  assert.deepEqual(writes,[], '相同快照不产生原生桥写入');
  h.projects([{...rows[0],completedNodes:1,totalNodes:4},...rows.slice(1)]);
  await page.refreshOnline(false,true);
  assert.equal(page.data.visibleCards[0].progress,25);
  assert.equal(writes.filter(keys=>keys.includes('visibleCards')).length,1);
});

test('P-LAYOUT 工程首屏未返回不可显示暂无，空结果或失败分别表达', async () => {
  const h = await setup(), request = wx.request, blocked = [];
  wx.request = o => o.url.endsWith('/engineering/projects') ? blocked.push(o) : request(o);
  const screen = await h.open('/pages/build/home/index');
  const recent = async()=> (await screen.$('.eng-recent')).text();
  assert.doesNotMatch(await recent(), /暂无项目/);
  assert.match(await recent(), /加载中/);
  blocked.shift().success({statusCode:200,data:{code:0,data:[]}});
  await flush();
  assert.match(await recent(), /暂无项目/);
  const other = await h.open('/pages/build/home/index');
  blocked.shift().success({statusCode:503,data:{code:503,msg:'暂时不可用'}});
  await flush();
  assert.doesNotMatch(await (await other.$('.eng-recent')).text(), /暂无项目|加载中/);
});

test('P-LAYOUT 工程深滚按筛选、项目 ID 及屏内偏移还原；切岗丢弃待回写位置', async t => {
  const h = await setup();
  await h.open('/pages/build/projects/index');
  const page=current(), moves=[];
  t.mock.timers.enable({apis:['setTimeout']});
  page.toggleProjects();
  const anchors = () => rendered('pages/build/projects/view.wxml',page.data)
    .filter(n=>n.attrs?.class?.split(' ').includes('eng-project-anchor')).map(n=>n.attrs['data-id']);
  assert.deepEqual(anchors(),rows.map(row=>row.id));
  let top=610, delayed, hold=false;
  wx.pageScrollTo = options => { moves.push(options.scrollTop); top=options.scrollTop; options.complete?.(); };
  wx.createSelectorQuery = () => {
    const result=[];
    return {
      in(){return this;},
      selectViewport(){return {scrollOffset(){result.push({scrollTop:top});}};},
      selectAll(){return {boundingClientRect(){result.push(anchors().map((id,i)=>{
        const y=(i===0?100:590+(i-1)*150)-top;
        return {dataset:{id},top:y,bottom:y+(i===0?480:140)};
      }));}};},
      exec(done){if(hold)delayed=()=>done(result);else done(result);}
    };
  };
  page.onPageScroll({scrollTop:top});
  t.mock.timers.tick(72);
  page.switchWorkspaceTab({key:'materials'});
  await flush();
  h.projects([rows[0],rows[2],rows[1]]);
  page.switchWorkspaceTab({key:'projects'});
  await page.refreshOnline(false,true);
  assert.equal(moves.at(-1),760,'第二行移到第三行，顶部仍在 -20px 而非旧的绝对位置');
  page.onPageScroll({scrollTop:top});
  t.mock.timers.tick(250);
  await page.filter({currentTarget:{dataset:{value:'在建'}}});
  assert.equal(moves.at(-1),0,'不同筛选不继承深滚');
  await page.filter({currentTarget:{dataset:{value:'全部'}}});
  assert.equal(moves.at(-1),760);
  hold=true;
  top=100;
  page.restoreWorkspaceScroll();
  const beforeTouch=moves.length;
  page.interruptWorkspaceScroll();
  delayed();
  assert.equal(moves.length,beforeTouch,'手动操作应取消迟到的布局校正');
  page.restoreWorkspaceScroll();
  const auth=require('../miniprogram/api/auth'), post=auth.currentApiPost();
  auth.savePosts([post,{...post,orgId:'next',postId:'next'}]);
  auth.switchPost('next');
  const count=moves.length;
  delayed();
  assert.equal(moves.length,count);
  hold=false;
  page.onShow(); await flush();
  assert.equal(moves.at(-1),0);
});

test('P-LAYOUT 材料同筛选换版两页整批替换，中途不坍缩，也不混用前后版本', async () => {
  const h=await setup();
  const old=Array.from({length:21},(_,i)=>supply(rows[0],i+1));
  h.materials(old);
  await h.open('/pages/build/projects/index?destination=materials');
  const page=current();
  await page.moreMaterials();
  const pending=[];
  wx.request=o=>pending.push(o);
  const incoming=old.slice(1).concat(supply(rows[0],22));
  const reply=(p,items,hasMore)=>p.success({statusCode:200,data:{code:0,data:{
    items,counts:{pending:21,confirm:0,received:0},revision:'rev-b',hasMore
  }}});
  const refresh=page.loadMaterials();
  reply(pending.shift(),incoming.slice(0,20),true);
  await flush();
  assert.equal(page.data.materialRows.length,21);
  assert.equal(page.data.materialRows[0].supplyId,old[0].supplyId);
  reply(pending.shift(),incoming.slice(20),false);
  await refresh;
  assert.deepEqual(page.data.materialRows.map(row=>row.supplyId),incoming.map(row=>row.supplyId));
});

test('P-LAYOUT 返回筛选时等待新列表，输入确认立即查一次，不读旧身份', async t => {
  const h=await setup();
  await h.open('/pages/build/projects/index');
  const page=current(), start=h.projectRequests.length;
  t.mock.timers.enable({apis:['setTimeout']});
  const value={detail:{value:'王家'}};
  const input=rendered('pages/build/projects/view.wxml',page.data).find(n=>n.attrs?.bindinput==='search');
  assert.equal(input.attrs.bindconfirm,'confirmProjectSearch');
  const first=page.search(value);
  page[input.attrs.bindconfirm](value);
  await first;
  assert.equal(h.projectRequests.length,start+1);
  const spaces=page.search({detail:{value:'王家 '}});
  t.mock.timers.tick(500);
  await spaces;
  assert.equal(h.projectRequests.length,start+1);
  const next=page.search({detail:{value:'陈家'}});
  const auth=require('../miniprogram/api/auth'), post=auth.currentApiPost();
  auth.savePosts([post,{...post,orgId:'another',postId:'another'}]);
  auth.switchPost('another');
  t.mock.timers.tick(250);
  await next;
  assert.equal(h.projectRequests.length,start+1);
  assert.deepEqual(page.data.visibleCards,[]);
  assert.equal(page.data.keyword,'');
});

test('P-LAYOUT 离线计时：不混淆稳定可点与数据到达，不以少量样本代替验收', () => {
  const measure = require('./measure-workspace-stability.cjs');
  const samples=Array.from({length:20},(_,i)=>({tap:100,highlight:140,usable:382+i,data:1600+i,
    offset:i===0?-4:null,defects:[]}));
  const batch={source:'synthetic',device:'android',network:'weak',mode:'warm',action:'normal',attempts:20,samples};
  assert.deepEqual(measure(batch),{source:'synthetic',device:'android',network:'weak',mode:'warm',n:20,
    action:'normal',attempts:20,failed:0,highlightP95:40,usableP95:300,usableMax:301,over300:1,dataP95:1518,maxOffset:4,issues:[]});
  assert.equal(measure({...batch,attempts:19,samples:samples.slice(1)}).issues.length,2);
  samples[0].defects=['flash'];
  samples[1].offset=-5;
  assert.equal(measure(batch).issues.length,2);
  samples[2].usable=null;
  assert.throws(()=>measure(batch),/第 3 条/);
});

test('P-LAYOUT A03 分组留住长尾和失败，不把漏记或全超时当达标', () => {
  const measure = require('./measure-workspace-stability.cjs');
  const samples=Array.from({length:20},()=>({tap:100,highlight:110,usable:300,data:350,offset:null,defects:[]}));
  const batch={source:'synthetic',device:'ios',network:'normal',mode:'warm',action:'burst',attempts:20,samples};
  samples[19].usable=4900;
  const tail=measure(batch);
  assert.equal(tail.usableP95,200);
  assert.equal(tail.usableMax,4800);
  assert.equal(tail.over300,1);
  assert.throws(()=>measure({...batch,samples:samples.slice(0,-1)}));
  assert.throws(()=>measure({...batch,action:'mixed'}));
  samples[1].defects=['flash'];
  samples[2]={tap:100,failed:true,defects:['timeout']};
  const failed=measure({...batch,action:'inflight'});
  assert.equal(failed.attempts,20);
  assert.equal(failed.failed,2);
  assert.equal(failed.n,19);
  assert.ok(failed.issues.length);
  const timeout=measure({...batch,attempts:1,samples:[samples[2]]});
  assert.equal(timeout.usableP95,null);
  assert.equal(timeout.usableMax,null);
  assert.ok(timeout.issues.length);
});

test('材料页默认待到货，全部跨状态真分页，且只移除旧提醒文案', async () => {
  const h=await setup(), states=['pending','confirm','received'];
  h.materials(Array.from({length:24},(_,i)=>supply(rows[0],i+1,states[i%3])));
  await h.open('/pages/build/projects/index?destination=materials');
  const page=current();
  assert.equal(page.data.materialState,'pending');
  assert.deepEqual(page.data.materialTabs.map(t=>[t.key,t.count]),[['all',24],['pending',8],['confirm',8],['received',8]]);
  await page.selectMaterialState({currentTarget:{dataset:{state:'all'}}});
  assert.equal(page.data.materialRows.length,20);
  await page.moreMaterials();
  assert.equal(page.data.materialRows.length,24);
  assert.equal(new Set(page.data.materialRows.map(r=>r.supplyId)).size,24);
  assert.equal(page.data.materialMore,false);
  assert.equal(page.data.materialLoadedCount,24);
  assert.equal(page.data.materialTotalCount,24);
  assert.deepEqual(h.materialRequests.map(({state,page})=>[state,page]),[['pending',1],['all',1],['all',2]]);
  const nodes=rendered('pages/build/materials/view.wxml',page.data);
  assert.ok(nodes.find(n=>n.tag==='input'&&n.attrs['confirm-type']==='search'));
  assert.match(nodes.map(content).join(' '),/已加载 24 \/ 共 24 项/);
  assert.ok(!rendered('pages/build/materials/view.wxml',{...page.data,materialState:'pending'}).map(content).join(' ').includes('按节点计划开工日排序'));
});

test('旧后端不支持全部时不把部分查到的其他状态冒充全部', async()=>{
  const h=await setup();await h.open('/pages/build/projects/index?destination=materials');
  const page=current(), req=wx.request;
  wx.request=o=>o.url.endsWith('/franchise/engineering/materials/page')&&o.data?.state==='all'
    ? setImmediate(()=>o.success({statusCode:200,data:{code:1115000001,msg:'提交内容不合法：材料状态或页码无效'}})) : req(o);
  await page.selectMaterialState({currentTarget:{dataset:{state:'all'}}});
  assert.equal(page.data.materialPage,0);
  assert.equal(page.data.materialRows.length,0);
  assert.match(page.data.materialError,/暂不支持「全部」/);
  await page.selectMaterialState({currentTarget:{dataset:{state:'pending'}}});
  assert.equal(page.data.materialPage,1);
  assert.ok(page.data.materialRows.length);
});

test('材料搜索沿用去抖和清空，旧关键词返回不得覆盖新请求', async t=>{
  const h=await setup();
  await h.open('/pages/build/projects/index?destination=materials');
  const page=current(), req=wx.request, held=[];
  t.mock.timers.enable({apis:['setTimeout']});
  wx.request=o=>o.url.endsWith('/franchise/engineering/materials/page')?held.push(o):req(o);
  page.inputMaterialSearch({detail:{value:'螺'}});t.mock.timers.tick(100);
  page.inputMaterialSearch({detail:{value:'螺纹'}});t.mock.timers.tick(249);
  assert.equal(held.length,0);
  t.mock.timers.tick(1);await flush();
  assert.equal(held.length,1);
  assert.equal(held[0].data.keyword,'螺纹');
  page.clearMaterialSearch();await flush();
  assert.equal(held.length,2);
  assert.equal(held[1].data.keyword,'');
  req(held[1]);await flush();
  held[0].success({statusCode:200,data:{code:0,data:{items:[supply(rows[0],999)],counts:{pending:1,confirm:0,received:0},revision:'old'}}});await flush();
  assert.ok(!page.data.materialRows.some(r=>r.supplyId==='2999'));
  assert.equal(page.data.materialKeyword,'');
});

test('材料新建只对具有工程写权限的岗显示，先选授权在建或待开工工程而不写订单', async () => {
  const h=await setup('engineer',true,['franchise:engineering:write']);
  await h.open('/pages/build/projects/index?destination=materials');
  const p=current();
  assert.equal(p.data.materialPlanCreateAvailable,true);
  assert.ok(rendered('pages/build/materials/view.wxml',p.data).some(n=>n.attrs?.bindtap==='openNewMaterialPlan'));
  p.openNewMaterialPlan();
  await flush();
  const picker=current();
  assert.equal(picker.data.destination,'material-plan');
  assert.equal(picker.data.filter,'在建');
  assert.deepEqual(picker.data.cards.map(c=>c.id),[rows[0].id]);
  await picker.filter({currentTarget:{dataset:{value:'待开工'}}});
  assert.deepEqual(picker.data.cards.map(c=>c.id),[rows[1].id]);
  picker.open({currentTarget:{dataset:{id:rows[0].id}}});
  await flush();
  assert.equal(current().data.destination,'material-plan','已经不在当前项目结果中的编号不能打开');
  picker.open({currentTarget:{dataset:{id:rows[1].id}}});
  await flush();
  assert.equal(current().route,'pages/build/record/index');
  assert.equal(current().data.view,'materials');
  assert.equal(!!current().data.expanded.materialPlan,false,'原记录无未完节点时不得打开填写表单');
  assert.equal(h.writes.length,0);

  const other=await setup('engineer',true,[]);
  await other.open('/pages/build/projects/index?destination=materials');
  const readonly=current();
  assert.equal(readonly.data.materialPlanCreateAvailable,false);
  readonly.openNewMaterialPlan();
  await flush();
  assert.equal(current(),readonly);
});

test('材料选工程用真实返回按钮还原同页筛选；直链也能返回默认材料', async()=>{
  const h=await setup('engineer',true,['franchise:engineering:write']);
  h.materials([supply(rows[0],5,'confirm'),supply(rows[0],6)]);
  await h.open('/pages/build/projects/index?destination=materials&filter='+encodeURIComponent('在建'));
  const page=current();
  await page.selectMaterialState({currentTarget:{dataset:{state:'confirm'}}});
  await page.searchMaterials({detail:{value:'螺纹钢 5'}});
  await (await (await h.runtime.currentPage()).$('button[bindtap="openNewMaterialPlan"]')).tap();
  await flush();
  assert.equal(current().data.destination,'material-plan');
  assert.ok(current()!==page,'选工程使用独立窗口，不覆盖该工作台里的建档草稿');
  await (await (await h.runtime.currentPage()).$('button[bindtap="returnToMaterials"]')).tap();
  await flush();
  assert.ok(current()===page,'应回到原材料窗，而非重建一份新列表');
  assert.equal(page.data.workspaceView,'materials');
  assert.equal(page.data.materialState,'confirm');
  assert.equal(page.data.materialKeyword,'螺纹钢 5');
  assert.equal(page.data.materialProjectFilter,'在建');
  assert.deepEqual(page.data.materialRows.map(r=>r.supplyId),['2005']);
  assert.equal(h.writes.length,0);

  await h.open('/pages/build/projects/index?destination=material-plan');
  await (await (await h.runtime.currentPage()).$('button[bindtap="returnToMaterials"]')).tap();
  await flush();
  assert.equal(current().data.workspaceView,'materials');
  assert.equal(current().data.materialState,'pending');
});

test('组合回归：材料全部和搜索经过同页我的与独立选工程原路返回，输入值和权限不变',async t=>{
  const h=await setup('engineer',true,['franchise:engineering:write']);
  h.materials([supply(rows[0],5,'confirm'),supply(rows[0],6,'pending')]);
  let screen=await h.open('/pages/build/projects/index?destination=materials&filter='+encodeURIComponent('在建'));
  const source=current(), depth=getCurrentPages().length, nav=require('../miniprogram/utils/workspace-navigation');
  const button=await screen.$('button[data-state="all"]');
  await button.tap();await flush();
  await (await screen.$('.eng-search input')).trigger('confirm',{value:'螺纹钢 5'});await flush();
  t.mock.timers.enable({apis:['setTimeout']});
  nav.select(4,true,9);t.mock.timers.tick(100);await flush();
  assert.equal(current(),source);assert.equal(source.data.workspaceView,'profile');
  nav.select(9,true,4);t.mock.timers.tick(100);await flush();
  assert.equal(current(),source);assert.equal(getCurrentPages().length,depth);
  const verify=async()=>{
    assert.equal(source.data.materialState,'all');assert.equal(source.data.materialProjectFilter,'在建');
    assert.equal(source.data.materialKeyword,'螺纹钢 5');assert.equal(source.data.materialSearchValue,'螺纹钢 5');
    const nodes=rendered('pages/build/materials/view.wxml',source.data);
    assert.equal(nodes.find(n=>n.attrs?.bindconfirm==='searchMaterials').attrs.value,'螺纹钢 5');
    assert.deepEqual(source.data.materialRows.map(r=>r.supplyId),['2005']);
    assert.ok(nodes.some(n=>n.attrs?.bindtap==='openNewMaterialPlan'));
  };
  await verify();
  screen=await h.runtime.currentPage();
  await (await screen.$('button[bindtap="openNewMaterialPlan"]')).tap();await flush();
  assert.equal(current().data.destination,'material-plan');assert.equal(getCurrentPages().length,depth+1);
  await (await (await h.runtime.currentPage()).$('button[bindtap="returnToMaterials"]')).tap();await flush();
  assert.equal(current(),source);assert.equal(getCurrentPages().length,depth);await verify();
  assert.equal(h.writes.length,0);
});

test('工程只读岗位深链不能新建，但能从真实按钮返回授权材料查询', async()=>{
  const h=await setup('engineer',true,[]);
  await h.open('/pages/build/projects/index?destination=material-plan');
  assert.equal(current().data.allowed,false);
  await (await (await h.runtime.currentPage()).$('button[bindtap="returnToMaterials"]')).tap();
  await flush();
  assert.equal(current().data.workspaceView,'materials');
  assert.equal(current().data.materialPlanCreateAvailable,false);
  assert.equal(h.writes.length,0);
});

test('材料新建跳转只在真实负责人和未完节点时展开原表单，初次预算挡住提交', async()=>{
  const h=await setup('engineer',true,['franchise:engineering:write'],'8872');
  const target={...rows[1],companyId:'ui-test',managerUserId:'8872',materialBudgetState:'DRAFT',
    nodes:[{id:'8081',nodeIndex:1,name:'主体施工',milestone:'TOPPING',status:'PENDING',startDate:'2026-12-20',endDate:'2026-12-22'}]};
  h.details([target]);
  await h.open('/pages/build/projects/index?destination=materials');
  current().openNewMaterialPlan();await flush();
  const pick=current();
  assert.ok(pick.data.destination==='material-plan');
  await pick.filter({currentTarget:{dataset:{value:'待开工'}}});
  pick.open({currentTarget:{dataset:{id:rows[1].id}}});
  await flush();
  const page=current();
  assert.equal(page.data.expanded.materialPlan,true,JSON.stringify({route:page.route,entry:page.entry,err:page.data.error,nodes:page.data.materialNodes,own:page.data.own,actions:page.data.actions,can:page.data.canStartMaterialPlan}));
  assert.equal(page.data.form.nodeId,'8081');
  assert.equal(page.data.materialBudgetDue,true);
  await page.perform({currentTarget:{dataset:{action:'material-plan',projectId:target.id,objectId:''}}});
  assert.equal(h.writes.length,0);
  assert.match(page.data.error,/预算/);
  h.details([{...target,managerUserId:'9981'}]);
  await h.open('/pages/build/record/index?view=materials&id='+target.id+'&focus=new-material-plan');
  assert.equal(!!current().data.expanded.materialPlan,false);
  assert.equal(current().data.canStartMaterialPlan,false);
});

test('P-LAYOUT 同一身份材料刷新临时失败保留上版，403 必须清空', async () => {
  const h=await setup();
  await h.open('/pages/build/projects/index?destination=materials');
  const page=current(), snapshot=structuredClone(page.data.materialRows);
  let status=503;
  wx.request=o=>setImmediate(()=>o.success({statusCode:status,data:{code:status,msg:'合成异常'}}));
  await page.loadMaterials();
  assert.deepEqual(page.data.materialRows,snapshot);
  assert.match(page.data.materialError,/上次/);
  status=403;
  await page.retryMaterials();
  assert.deepEqual(page.data.materialRows,[]);
  assert.equal(page.data.materialPage,0);
});

test('P-LAYOUT 返回筛选保留已读第 2 页锚点，其他筛选不额外翻页', async t=>{
  const h=await setup();
  const projects=Array.from({length:54},(_,i)=>({...rows[0],id:String(i+1)}));
  h.projects(projects);
  await h.open('/pages/build/projects/index');
  const page=current();
  page.toggleProjects();
  await page.loadNextProjects();
  assert.equal(page.data.visibleCards.length,54);
  let top=2600;
  t.mock.timers.enable({apis:['setTimeout']});
  wx.pageScrollTo=o=>{top=o.scrollTop;};
  wx.createSelectorQuery=()=>({
    selectViewport:()=>({scrollOffset(){}}),
    selectAll:()=>({boundingClientRect(){}}),
    exec:done=>done([{scrollTop:top},page.data.visibleCards.map((r,i)=>({
      dataset:{id:r.id},top:50+i*50-top,bottom:100+i*50-top
    }))])
  });
  page.onPageScroll({scrollTop:top});
  t.mock.timers.tick(200);
  await page.filter({currentTarget:{dataset:{value:'在建'}}});
  assert.equal(top,0);
  h.projects([projects[53],...projects.slice(0,53)]);
  await page.filter({currentTarget:{dataset:{value:'全部'}}});
  assert.deepEqual(h.projectRequests.map(r=>r.page),[1,2,1,1,2]);
  assert.equal(top,2650);
});

test('P-LAYOUT 连续滚动只读一次布局，迟到测量只能补同次可见期的原位置', async t => {
  const h=await setup();
  await h.open('/pages/build/projects/index');
  const page=current(), pending=[], moves=[];
  t.mock.timers.enable({apis:['setTimeout']});
  page.toggleProjects();
  let top=590;
  wx.pageScrollTo=o=>{top=o.scrollTop;moves.push(top);};
  wx.createSelectorQuery=()=>({
    selectViewport:()=>({scrollOffset(){}}),
    selectAll:()=>({boundingClientRect(){}}),
    exec:done=>{
      const geometry=[{scrollTop:top},page.data.visibleCards.map((row,i)=>({
        dataset:{id:row.id},top:440+i*150-top,bottom:580+i*150-top
      }))];
      pending.push(()=>done(geometry));
    }
  });
  for(;top<=610;top++)page.onPageScroll({scrollTop:top});
  const key=page.workspaceKey();
  page.switchWorkspaceTab({key:'materials'});
  assert.equal(pending.length,1,'不依赖 90ms 到期或逐帧查询');
  const switched=moves.length;
  pending.shift()();
  assert.equal(moves.length,switched);
  assert.equal(page.__workspaceScroll[key].id,rows[1].id);
  assert.equal(page.__workspaceScroll[key].offset,-20);
  page.switchWorkspaceTab({key:'projects'});
  pending.shift()();
  assert.equal(top,610);
  page.onPageScroll({scrollTop:612});
  assert.equal(pending.length,1);
  page.onHide();
  page.onShow();
  pending.shift()();
  assert.equal(page.__workspaceScroll[key].id,undefined,'整页失焦后旧测量不得再回写');
  page.onUnload();
});

// One synthetic row = 100px. These numbers validate cross-page targeting,
// not actual device dimensions or frame times.
async function materialViewport(clamp=value=>value) {
  const h=await setup(), list=Array.from({length:75},(_,i)=>supply(rows[0],i+1));
  h.materials(list);
  await h.open('/pages/build/projects/index?destination=materials');
  const page=current(), moves=[];
  await page.moreMaterials();
  let top=0;
  wx.pageScrollTo=o=>{top=clamp(o.scrollTop,page.data.materialRows.length);moves.push(top);};
  wx.createSelectorQuery=()=>({
    selectViewport:()=>({scrollOffset(){}}),
    selectAll:()=>({boundingClientRect(){}}),
    exec:done=>done([{scrollTop:top},page.data.materialRows.map((row,i)=>({
      dataset:{id:row.supplyId},top:150+i*100-top,bottom:245+i*100-top
    }))])
  });
  const scroll=value=>{top=value;page.onPageScroll({scrollTop:top});};
  return {h,list,page,moves,scroll,top:()=>top};
}

test('P-LAYOUT A11 材料筛选恢复第二页，第三页换版插入、移除锚点只回读已读深度',async()=>{
  const {h,list,page,scroll,top}=await materialViewport();
  const key=page.workspaceKey();
  scroll(2560);
  assert.equal(page.__workspaceScroll[key].id,'2025');
  const state=value=>{
    page.interruptWorkspaceScroll();
    return page.selectMaterialState({currentTarget:{dataset:{state:value}}});
  };
  await state('confirm');
  assert.equal(top(),0);
  await state('pending');
  assert.equal(page.data.materialPage,2);
  assert.deepEqual(h.materialRequests.map(r=>r.page),[1,2,1,1,2]);
  assert.equal(top(),2560);
  await page.moreMaterials();
  scroll(4660);
  assert.equal(page.__workspaceScroll[key].id,'2046');
  const updated=[supply(rows[1],101),...list];
  h.materials(updated);
  page.onHide();page.onShow();await flush();
  assert.equal(page.data.materialPage,3);
  assert.equal(top(),4760);
  assert.ok(page.data.materialRows.some(r=>r.supplyId==='2046'));
  scroll(top());
  h.materials(updated.filter(r=>r.supplyId!=='2046'));
  page.onHide();page.onShow();await flush();
  assert.equal(top(),0);
  assert.notEqual(page.__workspaceScroll[key]?.id,'2046');
  assert.deepEqual(h.materialRequests.slice(5).map(r=>r.page),[3,1,2,3,1,2,3]);
  assert.equal(page.data.materialMore,true,'不能为了找旧锚点自动拉取第 4 页');
  page.onUnload();
});

test('P-LAYOUT A11 材料跨页刷新期间触摸优先，拒权清除原位置',async()=>{
  const {h,list,page,moves,scroll}=await materialViewport();
  scroll(2560);
  const key=page.workspaceKey(),request=wx.request,held=[];
  h.materials([supply(rows[1],101),...list]);
  wx.request=o=>o.url.endsWith('/materials/page')&&o.data.page===2?held.push(o):request(o);
  page.onHide();page.onShow();await flush();
  assert.equal(held.length,1);
  page.interruptWorkspaceScroll();
  const before=moves.length;
  request(held.shift());await flush();
  assert.equal(page.data.materialRows[0].supplyId,'2101');
  assert.equal(moves.length,before);
  wx.request=o=>o.url.endsWith('/materials/page')
    ? setImmediate(()=>o.success({statusCode:403,data:{code:403,msg:'不可读'}})) : request(o);
  await page.loadMaterials();
  assert.equal(page.data.materialRows.length,0);
  assert.equal(page.__workspaceScroll[key],undefined);
  page.onUnload();
});

test('P-LAYOUT A11 项目数据重新排序期间手动触摸优先',async()=>{
  const h=await setup();
  await h.open('/pages/build/projects/index');
  const page=current(),moves=[];
  page.toggleProjects();
  wx.pageScrollTo=o=>moves.push(o.scrollTop);
  wx.createSelectorQuery=()=>({
    selectViewport:()=>({scrollOffset(){}}),
    selectAll:()=>({boundingClientRect(){}}),
    exec:done=>done([{scrollTop:610},page.data.visibleCards.map((row,i)=>({
      dataset:{id:row.id},top:440+i*150-610,bottom:580+i*150-610
    }))])
  });
  page.onPageScroll({scrollTop:610});
  h.projects([rows[0],rows[2],rows[1]]);
  const refresh=page.refreshOnline(false,true);
  page.interruptWorkspaceScroll();
  await refresh;
  assert.equal(page.data.visibleCards[2].id,rows[1].id);
  assert.deepEqual(moves,[]);
  page.onUnload();
});

test('按合同建档：输入立即使旧候选与在途同词请求失效，重选前确认未保存表单',async t=>{
  const h=await setup();
  const screen=await h.open('/pages/build/projects/index');
  const page=current(), request=wx.request, pending=[];
  wx.request=opts=>opts.url.endsWith('/contract-filing/candidates')?pending.push(opts):request(opts);
  const type=value=>page.filingKeyword({detail:{value}});
  const select=contractId=>page.pickFilingContract({currentTarget:{dataset:{id:contractId}}});
  const resolve=(n,rows)=>pending[n].success({statusCode:200,data:{code:0,data:rows}});
  const first=page.openCreate();
  type('林宅');
  assert.equal(page.data.filingMode,'idle');
  const second=page.searchFiling();
  type('余宅');type('林宅');
  resolve(1,[{contractId:'old'}]);resolve(0,[{contractId:'older'}]);
  await Promise.all([first,second]);
  assert.deepEqual(page.data.filingRows,[]);
  select('old');assert.equal(page.data.filingSelected,null);
  await page.submitCreateOnline();
  assert.equal(h.filingRequests.length,0);
  const latest=page.searchFiling();
  resolve(2,[{contractId:'301',customer:'林宅',city:'南昌'}]);await latest;
  assert.equal(page.data.filingRows.length,1);
  type('张宅');select('301');
  assert.equal(page.data.filingSelected,null);assert.deepEqual(page.data.filingRows,[]);
  const b=page.searchFiling();
  resolve(3,[{contractId:'302',customer:'张宅',city:'吉安'}]);await b;
  select('302');
  page.createInput({currentTarget:{dataset:{key:'name'}},detail:{value:'张宅 A 座'}});
  let confirm=false;
  t.mock.method(wx,'showModal',({content,success})=>{assert.match(content,/未保存/);success({confirm});});
  await page.searchFiling();
  assert.equal(page.data.filingSelected.contractId,'302');assert.equal(page.data.createForm.name,'张宅 A 座');
  assert.equal(pending.length,4);
  confirm=true;const reload=page.searchFiling();await flush();
  assert.equal(pending[4].data.keyword,'张宅');
  resolve(4,[]);await reload;
  assert.equal(page.data.filingSelected,null);
  assert.equal(page.data.createForm.name,'');
  assert.equal(page.data.filingMode,'select');
  assert.equal(h.filingRequests.length,0);
});


test('按合同建档：同页我的中止候选响应，返回原工程按原词恢复查询',async t=>{
  const h=await setup();
  const screen=await h.open('/pages/build/projects/index');
  const page=current(), tap=workspaceBar(t), request=wx.request, pending=[];
  // Real project pane and control; keep only this endpoint pending to simulate slow responses.
  wx.request=o=>o.url.endsWith('/contract-filing/candidates')?pending.push(o):request(o);
  const checkBefore=()=>({type:'confirm',detail:{value:'许宅'}});
  const initial=page.openCreate();await flush();
  assert.equal(pending.length,1);assert.equal(page.__projectsVisited,true);
  const search=page.searchFiling(checkBefore());await flush();
  assert.deepEqual(pending.map(o=>o.data.keyword),['','许宅']);
  const listReads=h.projectRequests.length;
  tap(4);await flush();assert.equal(current(),page);assert.equal(page.data.workspaceView,'profile');
  const reply=(i,id)=>pending[i].success({statusCode:200,data:{code:0,data:[{contractId:id}]}});
  reply(0,'old');reply(1,'wrong');await Promise.all([initial,search]);
  assert.deepEqual(page.data.filingRows,[]);
  tap(8);await flush();
  assert.equal(current(),page);assert.equal(page.data.workspaceView,'projects');
  assert.equal(page.data.filingKeyword,'许宅');assert.equal(page.data.creating,true);
  assert.deepEqual(pending.map(o=>o.data.keyword),['','许宅','许宅']);
  reply(2,'verified');await flush();
  assert.equal(page.data.filingMode,'select');
  assert.deepEqual(page.data.filingRows,[{contractId:'verified'}]);
  const form=await h.runtime.currentPage();
  assert.ok(await form.$('.eng-create-form'));
  assert.ok(rendered('pages/build/projects/view.wxml',page.data).some(n=>n.attrs?.bindtap==='searchFiling'&&!n.attrs.disabled));
  assert.equal(h.projectRequests.length,listReads,'已加载的工程列表不应为恢复候选重读');
  assert.equal(h.writes.length,0);
});

for(const target of ['projects','materials']){
 test('工程我的→'+target+'：同一工作台保留筛选与锚点，详情正常压栈返回',async t=>{
  const h=await setup(), nav=require('../miniprogram/utils/workspace-navigation');
  const material=target==='materials', index=material?9:8;
  if(material)h.materials(Array.from({length:24},(_,i)=>supply(rows[0],i+1)));
  else h.projects(Array.from({length:54},(_,i)=>({...rows[0],id:String(i+1)})));
  await h.open('/pages/build/projects/index'+(material?'?destination=materials':''));
  const source=current();
  if(material){
   await source.searchMaterials({detail:{value:'螺纹钢'}});
   await source.moreMaterials();
  }else{
   await source.filter({currentTarget:{dataset:{value:'在建'}}});
   source.toggleProjects();await source.loadNextProjects();
  }
  const key=source.workspaceKey(), list=()=>material?current().data.materialRows:current().data.visibleCards;
  let top=material?1100:2600;
  wx.pageScrollTo=o=>{top=o.scrollTop;};
  wx.createSelectorQuery=()=>({
   selectViewport:()=>({scrollOffset(){}}),selectAll:()=>({boundingClientRect(){}}),
   exec:done=>done([{scrollTop:top},list().map((r,i)=>({
     dataset:{id:material?r.supplyId:r.id},top:50+i*50-top,bottom:100+i*50-top
   }))])
  });
  source.onPageScroll({scrollTop:top});
  const mark=source.__workspaceScroll[key];
  assert.equal(mark.pages,2);
  t.mock.timers.enable({apis:['setTimeout']});
  const stack=getCurrentPages().length, visibleIds=list().map(r=>material?r.supplyId:r.id);
  nav.select(4,true,index);
  t.mock.timers.tick(100);await flush();
  assert.equal(current(),source);
  assert.equal(getCurrentPages().length,stack);
  assert.equal(source.data.workspaceView,'profile');
  assert.equal(source.data.navigationIndex,4);
  assert.equal(source.workspaceKey(),'profile');
  assert.equal(source.__workspaceVisible,true);
  const requests=material?h.materialRequests:h.projectRequests, before=requests.length;
  top=40;source.onPageScroll({scrollTop:top});
  nav.select(index,true,4);
  t.mock.timers.tick(100);await flush();
  const rebuilt=current();
  assert.equal(rebuilt,source);
  assert.equal(rebuilt.data.workspaceView,target);
  assert.equal(rebuilt.data.navigationIndex,index);
  assert.equal(rebuilt.workspaceKey(),key);
  assert.deepEqual(list().map(r=>material?r.supplyId:r.id),visibleIds);
  assert.deepEqual(requests.slice(before).map(q=>q.page),material?[1]:[]);
  assert.equal(top,mark.top);
  const previous=getCurrentPages().length;
  if(material)await (await (await h.runtime.currentPage()).$('.material-supply')).tap();
  else rebuilt.open({currentTarget:{dataset:{id:list()[0].id}}});
  await flush();
  assert.equal(getCurrentPages().length,previous+1);
  assert.equal(current().route,'pages/build/record/index');
  await h.runtime.callWxMethod('navigateBack',{delta:1});await flush();
  assert.equal(current(),rebuilt);assert.equal(current().data.navigationIndex,index);
  assert.equal(current().workspaceKey(),key);
 });
}

for(const changed of ['新登录','明确深链','首页']){
 test('工程我的仅同身份复用，深链接与新登录隔离：'+changed,async t=>{
  const h=await setup(), nav=require('../miniprogram/utils/workspace-navigation');
  await h.open('/pages/build/projects/index');
  const page=current();
  await page.filter({currentTarget:{dataset:{value:'在建'}}});
  t.mock.timers.enable({apis:['setTimeout']});
  nav.select(4,true,8);t.mock.timers.tick(100);await flush();
  assert.equal(current(),page);
  assert.equal(page.data.workspaceView,'profile');
  if(changed==='新登录'){
    const auth=require('../miniprogram/api/auth'),post=auth.currentApiPost();
    auth.saveLogin({accessToken:'new-fixture',userId:'new-engineer'});
    auth.savePosts([{...post,userId:'new-engineer'}]);auth.switchPost(post.postId);
  }
  if(changed==='明确深链'){
   await h.runtime.callWxMethod('navigateTo',{url:'/pages/build/projects/index?filter='+encodeURIComponent('待开工')});
  }else{
   nav.select(changed==='首页'?2:8,true,4);t.mock.timers.tick(100);
  }
  await flush();
  assert.equal(current().data.workspaceView,changed==='首页'?'home':'projects');
  assert.equal(current().data.navigationIndex,changed==='首页'?2:8);
  assert.equal(current().data.filter,changed==='明确深链'?'待开工':changed==='首页'?'在建':'全部');
  assert.equal(current().data.keyword,'');
 });
}

test('工程同页我的复用真实资料模板：只在可见时读，换号或失去身份不显示或操作旧资料',async t=>{
  const h=await setup('project-manager');
  await h.open('/pages/build/projects/index');
  const page=current(), auth=require('../miniprogram/api/auth');
  const post=auth.currentApiPost();
  auth.saveLogin({accessToken:'first-engineering-fixture',userId:'first-engineer'});
  auth.savePosts([{...post,userId:'first-engineer'}]);auth.switchPost(post.postId);
  page.syncWorkspaceScope();
  const profileRequests=[],request=wx.request;
  t.mock.method(wx,'request',options=>options.url.endsWith('/platform/profile/mine')?profileRequests.push(options):request(options));
  const file=require.resolve('../miniprogram/pages/build/profile/index.js');
  let definition;
  require('node:vm').runInNewContext(require('node:fs').readFileSync(file,'utf8'), {
    Component: value=>{definition=value;},require:require('node:module').createRequire(file)
  });
  const pane={...definition.methods,data:JSON.parse(JSON.stringify(definition.data)),properties:{active:false,identity:page.data.profileIdentity},
    setData(patch){Object.assign(this.data,patch);}};
  const prop=(name,value)=>{pane.properties[name]=value;definition.properties[name].observer.call(pane);};
  definition.lifetimes.attached.call(pane);
  assert.equal(profileRequests.length,0);
  const show=workspaceBar(t);show(4);
  assert.equal(current(),page);
  const host=rendered('pages/build/projects/index.wxml',page.data).find(n=>n.tag==='engineering-profile-pane');
  assert.equal(host?.attrs.active,true);
  assert.equal(host?.attrs.identity,page.data.profileIdentity);
  prop('active',true);await flush();
  assert.equal(profileRequests.length,1);
  const deliver=(index,nickname)=>profileRequests[index].success({statusCode:200,data:{code:0,data:{nickname}}});
  deliver(0,'原任职资料');await flush();
  const profileNodes=()=>rendered('pages/build/profile/index.wxml',{...pane.data,...pane.properties});
  assert.equal(content(profileNodes().find(n=>n.attrs?.class==='profile-name')),'原任职资料');
  assert.ok(profileNodes().some(n=>n.attrs?.['data-action']==='identity'),'仍是原“我的”岗位切换入口');
  prop('active',false);prop('active',true);await flush();
  assert.equal(profileRequests.length,2);
  auth.saveLogin({accessToken:'next-engineering-fixture',userId:'next-engineer'});
  auth.savePosts([{...post,userId:'next-engineer'}]);auth.switchPost(post.postId);
  const count=getCurrentPages().length;
  pane.open({currentTarget:{dataset:{action:'identity'}}});
  assert.equal(getCurrentPages().length,count,'换号后的旧事件不能执行');
  page.syncWorkspaceScope();prop('identity',page.data.profileIdentity);await flush();
  assert.equal(profileRequests.length,3);
  deliver(1,'迟到旧任职资料');await flush();
  assert.ok(!profileNodes().some(n=>n.text==='迟到旧任职资料'||n.text==='原任职资料'));
  deliver(2,'现任职资料');await flush();
  assert.equal(content(profileNodes().find(n=>n.attrs?.class==='profile-name')),'现任职资料');
  page.clearWorkspaceAccess();prop('identity',page.data.profileIdentity);
  assert.ok(!profileNodes().some(n=>n.text==='现任职资料'));
  pane.open({currentTarget:{dataset:{action:'identity'}}});
  assert.equal(getCurrentPages().length,count,'服务端拒绝后旧事件不能执行');
  definition.lifetimes.detached.call(pane);
  page.onUnload();
});

for (const result of ['switched','retry','hidden']) {
 test('工程我的任职复核期间不显示旧机构项目：'+result,async t=>{
  const h=await setup('project-manager'), auth=require('../miniprogram/api/auth');
  const old=auth.currentApiPost(), next={...old,postId:'new-engineering-role',orgId:'other-engineering-store',orgName:'新门店'};
  h.projects([{...rows[0],name:'旧门店项目'}]);
  await h.open('/pages/build/home/index');
  const page=current();
  assert.equal(page.data.eng.recent.name,'旧门店项目');
  const tap=workspaceBar(t);tap(4);
  assert.equal(current(),page);
  const posts=[],request=wx.request;
  let first=true;
  const http=require('../miniprogram/api/http');
  http.endPostInvalidRecovery();t.after(()=>http.endPostInvalidRecovery());
  t.mock.method(wx,'request',options=>{
    if(options.url.endsWith('/platform/posts/mine'))return posts.push(options);
    if(first&&options.url.endsWith('/platform/profile/mine')){
      first=false;return options.success({statusCode:200,data:{code:1103000002}});
    }
    return request(options);
  });
  const file=require.resolve('../miniprogram/pages/build/profile/index.js');
  let definition;
  require('node:vm').runInNewContext(require('node:fs').readFileSync(file,'utf8'),{Component:value=>{definition=value;},
    require:require('node:module').createRequire(file)});
  const pane={...definition.methods,data:JSON.parse(JSON.stringify(definition.data)),properties:{active:true,identity:page.data.profileIdentity},
    setData(patch){Object.assign(this.data,patch);}};
  page.selectComponent=id=>id==='#engineering-profile'?pane:null;
  definition.lifetimes.attached.call(pane);await flush();
  assert.equal(posts.length,1,'真实个人资料拒绝触发实际 auth 任职复核');
  assert.equal(pane.data.profileLoading,true);
  tap(2);await flush();
  assert.equal(current(),page);
  assert.equal(page.data.workspaceView,'profile','复核期间点首页不得回露已撤旧店');
  assert.equal(page.data.eng,null,'已授权旧数据也应随旧岗位失效清除');
  assert.deepEqual(page.data.cards,[]);
  const deliver=(index,data)=>posts[index].success({statusCode:200,data:{code:0,data}});
  if(result==='hidden'){
    pane.open({currentTarget:{dataset:{action:'retryProfileWorkspace'}}});
    await h.runtime.callWxMethod('navigateTo',{url:'/pages/account/index?view=privacy'});await flush();
    definition.pageLifetimes.hide.call(pane);
    const detail=current();
    assert.notEqual(detail,page);
    h.projects([{...rows[1],name:'新门店项目'}]);
    deliver(0,[next]);await flush();
    assert.equal(current(),detail,'终态不能劫持其他已打开的详情');
    assert.equal(auth.currentApiPost().orgId,next.orgId);
    assert.equal(page.data.eng,null);
    return;
  }
  if(result==='retry'){
    deliver(0,{unexpected:true});await flush();
    assert.match(pane.data.profileError,/未核实/);
    tap(2);await flush();
    assert.equal(page.data.workspaceView,'profile');
    assert.equal(auth.currentApiPost().orgId,old.orgId);
    pane.open({currentTarget:{dataset:{action:'retryProfileWorkspace'}}});await flush();
    assert.equal(posts.length,2,'保留同原岗显式核对入口');
  }
  h.projects([{...rows[0],name:'新门店项目'}]);
  deliver(result==='retry'?1:0,[next]);await flush();
  assert.notEqual(current(),page);
  assert.equal(current().route,'pages/build/home/index');
  assert.equal(current().data.eng.recent.name,'新门店项目');
  assert.equal(auth.currentApiPost().orgId,next.orgId);
  definition.lifetimes.detached.call(pane);
 });
}

test('P-LAYOUT A11 锚点恰在页尾仍恢复已读后页，不能被视口高度截断',async()=>{
  const v=await materialViewport((target,count)=>Math.min(target,Math.max(0,150+100*count+160-650)));
  const {h,page}=v;
  v.scroll(2060);
  assert.equal(page.__workspaceScroll[page.workspaceKey()].id,'2020');
  await page.selectMaterialState({currentTarget:{dataset:{state:'confirm'}}});
  await page.selectMaterialState({currentTarget:{dataset:{state:'pending'}}});
  assert.deepEqual(h.materialRequests.map(r=>r.page),[1,2,1,1,2]);
  assert.equal(v.top(),2060);
  page.onUnload();

  const projects=await setup();
  projects.projects(Array.from({length:75},(_,i)=>({...rows[0],id:String(i+1)})));
  await projects.open('/pages/build/projects/index');
  const list=current();
  list.toggleProjects();
  await list.loadNextProjects();
  let top=5060;
  wx.pageScrollTo=o=>{top=Math.min(o.scrollTop,Math.max(0,150+100*list.data.visibleCards.length+160-650));};
  wx.createSelectorQuery=()=>({
    selectViewport:()=>({scrollOffset(){}}),
    selectAll:()=>({boundingClientRect(){}}),
    exec:done=>done([{scrollTop:top},list.data.visibleCards.map((row,i)=>({
      dataset:{id:row.id},top:150+i*100-top,bottom:245+i*100-top
    }))])
  });
  list.onPageScroll({scrollTop:top});
  assert.equal(list.__workspaceScroll[list.workspaceKey()].id,'50');
  await list.filter({currentTarget:{dataset:{value:'在建'}}});
  await list.filter({currentTarget:{dataset:{value:'全部'}}});
  assert.deepEqual(projects.projectRequests.map(r=>r.page),[1,2,1,1,2]);
  assert.equal(top,5060);
  list.onUnload();
});

test('runtime-15: 工程首页统计不再为每项建立卡片，最近档案和统计仍精确',async t=>{
  const h=await setup();
  const P=require('../miniprogram/utils/platform-engineering');
  const sizes=[],make=P.listCards;
  t.mock.method(P,'listCards',function(records){sizes.push(records.length);return make(records);});
  h.projects(Array.from({length:200},(_,i)=>({...rows[i%3],id:String(i+1)})));
  await h.open('/pages/build/home/index');const page=current();
  assert.equal(page.data.eng.projectCount,200);
  assert.deepEqual(page.data.eng.stats.map(x=>x.value),[67,67,66,200]);
  assert.equal(page.data.eng.recent.name, rows[0].name);
  assert.deepEqual(sizes,[1]);
});

test('runtime-15: 工程列表闲置才退避，变更后恢复首轮，隐藏即停',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const h=await setup(); await h.open('/pages/build/projects/index');const page=current();
  const start=h.projectRequests.length;
  const tick=async()=>{t.mock.timers.tick(30000);await flush();};
  await tick();assert.equal(h.projectRequests.length-start,1);
  await tick();assert.equal(h.projectRequests.length-start,1,'内容不变时跳过第二次整表读取');
  h.projects(rows.slice(1));
  await tick();assert.equal(page.data.cards.length,2);
  await tick();assert.equal(h.projectRequests.length-start,3);
  page.onHide();await tick();assert.equal(h.projectRequests.length-start,3);
});

// Server opt-in on the existing route: an old backend ignores projection and returns an array.
function projectProjection(feed) {
  const old=wx.request, calls=[];
  wx.request=options=>{
    if(!options.url.endsWith('/franchise/engineering/projects'))return old(options);
    const {projection,page,pageSize,probe}=options.data;
    if(!projection)return old(options);
    calls.push(options.data);
    const data=feed({projection,page,pageSize,probe});
    setImmediate(()=>options.success({statusCode:200,data:{code:0,data}}));
  };
  return calls;
}

test('P5: 两个工程首页一次读取200个项目的摘要，空摘要不冒充零', async ()=>{
  for(const role of ['engineer','boss']){
    const h=await setup(role);
    h.projects(Array.from({length:200},(_,i)=>({...rows[0],id:String(i+1)})));
    const calls=projectProjection(()=>({total:200,active:141,pending:30,delivery:20,recent:rows[0]}));
    await h.open(role==='engineer'?'/pages/build/home/index':'/pages/engineering/index');
    assert.deepEqual(calls.map(c=>c.projection),['home']);
    assert.equal(h.projectRequests.length,0);
    const data=current().data;
    if(role==='engineer'){
      assert.deepEqual(data.eng.stats.map(s=>s.value),[141,30,20,200]);
      assert.equal(data.eng.recent.name,rows[0].name);
      assert.ok(data.eng.recent.url.includes('9007199254740993'));
    }else assert.deepEqual([data.activeCount,data.pendingCount,data.deliveryCount,data.projectCount],[141,30,20,200]);
  }
  const h=await setup();projectProjection(()=>({total:200,pending:30}));
  await h.open('/pages/build/home/index');
  assert.equal(current().data.eng.loaded,false);
  assert.ok(current().data.homeError);
  assert.ok(current().data.eng.stats.every(item=>item.value==='—'));
});

test('P5: 四页快照只探测一次，节点进度变化即更新；追加遇漂移不能拼接旧页',async()=>{
  const h=await setup();
  let source=Array.from({length:201},(_,i)=>({...rows[0],id:String(i+1),completedNodes:1,totalNodes:2}));
  let epoch=0;
  const tag=n=>String(epoch*100+n).padStart(64,'0');
  const calls=projectProjection(({page,pageSize,probe})=>{
    const offset=(page-1)*pageSize;
    return {previous:tag(page-1),revision:tag(page),items:probe?[]:source.slice(offset,offset+pageSize),hasMore:offset+pageSize<source.length};
  });
  await h.open('/pages/build/projects/index');
  const page=current();
  for(let p=2;p<=4;p++)await page.loadNextProjects();
  assert.equal(page.data.cards.length,200);
  const cards=page.data.cards;
  const start=calls.length;
  await page.refreshOnline(false,true);
  assert.equal(calls.length-start,1);
  assert.deepEqual([calls.at(-1).probe,calls.at(-1).page],[true,4]);
  assert.equal(page.data.cards,cards,'未变化不要重绘');
  source[176]={...source[176],completedNodes:2};epoch++;
  await page.refreshOnline(false,true);
  assert.equal(page.data.cards[176].progress,100);
  source=[{...rows[1],id:'new'},...source];epoch++;
  await page.loadNextProjects();
  assert.equal(page.data.cards[0].id,'new');
  assert.equal(page.data.cards.length,202);
  assert.equal(new Set(page.data.cards.map(row=>row.id)).size,202);
  assert.equal(page.data.hasMoreProjects,false);
});

test('P5: 旧服务首批数组不丢不重，跨版本途中不能混用两种分页',async()=>{
  const h=await setup();
  const source=Array.from({length:200},(_,i)=>({...rows[0],id:String(i+1)}));
  h.projects(source);
  await h.open('/pages/build/home/index');
  assert.deepEqual(h.projectRequests.map(q=>q.page),[1,2,3]);
  assert.equal(current().data.eng.projectCount,200);
  const legacy=wx.request;
  projectProjection(()=>({revision:'a'.repeat(64),items:source.slice(0,50),hasMore:true}));
  await h.open('/pages/build/projects/index');
  const page=current();
  wx.request=legacy;
  h.projects([{...rows[1],id:'new'},...source]);
  await page.loadNextProjects();
  assert.equal(page.data.cards.length,100);
  assert.equal(page.data.cards[0].id,'new');
  assert.equal(page.__projectRevision,'');
});

test('P5: 已知项目权限范围变化，首次重读失败也不能留旧卡片；恢复可再读',async()=>{
  const h=await setup();
  let mode='original';
  projectProjection(({probe})=>mode==='broken'&&!probe?{}:{
    revision:(mode==='original'?'a':'b').repeat(64),items:probe?[]:mode==='original'?rows:rows.slice(1),hasMore:false
  });
  await h.open('/pages/build/projects/index');
  const page=current();
  mode='broken';await page.refreshOnline(false,true);
  assert.deepEqual(page.data.cards,[]);
  assert.deepEqual(page.__platRows,[]);
  assert.ok(page.data.error);
  mode='recovered';await page.refreshOnline();
  assert.equal(page.data.cards.length,2);
  assert.equal(page.data.error,'');
  const before=page.data.cards;
  await page.refreshOnline();
  assert.equal(page.data.cards,before);
});

test('P5: 静默探测已确认失效，加载更多抢占后重读失败仍清空旧行，迟到响应不能复活',async()=>{
  const h=await setup();
  const old=wx.request;
  const source=Array.from({length:50},(_,i)=>({...rows[0],id:String(i+1)}));
  const calls=[];
  let mode='first',held;
  wx.request=options=>{
    if(!options.url.endsWith('/franchise/engineering/projects'))return old(options);
    calls.push(options.data);
    const success=data=>options.success({statusCode:200,data:{code:0,data}});
    if(mode==='first')return setImmediate(()=>success({revision:'a'.repeat(64),items:source,hasMore:true}));
    if(mode==='malformed')return setImmediate(()=>success({}));
    if(mode==='unknown'||mode==='supersede')return setImmediate(()=>options.success({statusCode:503,data:{code:503,msg:'暂时无法读取'}}));
    if(options.data.probe)return setImmediate(()=>success({revision:'b'.repeat(64),items:[],hasMore:false}));
    if(mode==='hold'){held=success;return;}
    return setImmediate(()=>success({revision:'c'.repeat(64),items:rows,hasMore:false}));
  };
  await h.open('/pages/build/projects/index');
  const page=current();
  mode='unknown';await page.refreshOnline(false,true);
  mode='malformed';await page.refreshOnline(false,true);
  assert.equal(page.data.cards.length,50,'首次探测网络错误，不等于已知范围变化');
  assert.equal(page.data.error,'');
  mode='hold';
  const quiet=page.refreshOnline(false,true);await flush();
  assert.ok(held,'静默读取已进入新版本的首屏');
  page.open({currentTarget:{dataset:{id:page.data.cards[0].id}}});
  await flush();assert.equal(current(),page,'新版本尚未到达，旧项目不可点开');
  mode='supersede';await page.loadNextProjects();
  assert.equal(page.data.cards.length,0,'不能继续点击已从当前权限范围移除的旧项目');
  assert.deepEqual(page.data.visibleCards,[]);
  assert.deepEqual(page.__platRows,[]);
  assert.equal(page.data.hasMoreProjects,false);
  assert.equal(page.data.projectRequestPending,false);
  assert.ok(page.data.error);
  assert.equal(calls.at(-1).page,1,'已知旧前缀失效时不得继续追加');
  held({revision:'b'.repeat(64),items:rows.slice(1),hasMore:false});await quiet;
  assert.deepEqual(page.data.cards,[]);
  mode='retry';await page.refreshOnline();
  assert.equal(page.data.cards.length,3);
  assert.equal(page.data.error,'');
});

test('P5: 静默重读失败后自动恢复时只清除当前列表自己的错误',async()=>{
  const h=await setup();
  let revision='a',broken=false;
  projectProjection(({probe})=>broken&&!probe?{}:{
    revision:revision.repeat(64),items:probe?[]:revision==='a'?rows:rows.slice(1),hasMore:false
  });
  await h.open('/pages/build/projects/index');
  const page=current();
  revision='b';broken=true;await page.refreshOnline(false,true);
  assert.ok(page.data.error);
  assert.deepEqual(page.data.cards,[]);
  broken=false;await page.refreshOnline(false,true);
  assert.equal(page.data.cards.length,2);
  assert.equal(page.data.error,'','无需手动刷新才能消除列表读取错误');
  await page.refreshOnline(false,true);
  assert.equal(page.data.error,'','后续无变化探测不再遗留错误');

  revision='c';broken=true;await page.refreshOnline(false,true);
  assert.ok(page.data.error);
  page.setData({error:'请核对合同建档信息'});
  broken=false;await page.refreshOnline(false,true);
  assert.equal(page.data.cards.length,2);
  assert.equal(page.data.error,'请核对合同建档信息','不能吞掉后写入的非列表错误');
  await page.refreshOnline(false,true);
  assert.equal(page.data.error,'请核对合同建档信息');
});
