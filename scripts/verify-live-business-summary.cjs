const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { connect, render } = require('./role-page-runtime.cjs');

const root = path.join(__dirname, '../miniprogram');
const customer = '/franchise/customers';
const follow = customer + '/follow-summary';
const list = '/franchise/commissions';
const month = list + '/workbench/month';
const works = '/franchise/content/drafts';
const growth = '/franchise/content/growth/summary';
const profile = '/platform/profile/mine';
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => Promise.withResolvers();

function fixture(roleCode, total = 125, orgType = 'store', todoList) {
  const session = { generation: 1, token: 'session', day: '2026-11-14',
    post: { orgId: 'company', userId: '7', postId: '9', orgType, roleCode } };
  const calls = [], writes = [], opened=[], notices=[];
  const answers = {
    [profile]: () => ({ nickname: '业务同事' }),
    [customer]: () => ({ list: [{ id: '123', name: '客户甲', nextVisitDate: [2026,11,10] }], total: 1 }),
    [follow]: () => ({ total: 135, following: 120, overdue: 53, due: 74, appointments: 12 }),
    [list]: ({ pageNo, pageSize }) => ({ total, list: Array.from({length: Math.max(0, Math.min(pageSize, total-(pageNo-1)*pageSize))},
      (_,i) => ({ commissionId: String((pageNo-1)*pageSize+i), commission: { createTime: '2026-11-03' } })) }),
    [month]: () => ({ period: '2026-11', count: total }),
    [growth]: () => ({ consultations: 200, publishedCount: 30, linkedCustomers: 80, signedCustomers: 12, netPaidCustomers: 6 }),
    [works]: () => [{ workId: '34', title: '庭院采光' }]
  };
  const http = {
    token: () => session.token, sessionGeneration: () => session.generation,
    currentUserId: () => session.post.userId, currentPostId: () => session.post.postId,
    tenantId: () => session.post.tenantId,
    get: async (url, query) => {
      calls.push({ url, query: structuredClone(query) });
      return answers[url](query);
    }
  };
  const auth = { currentApiPost() {
    if (session.unreadable) throw Error('本地岗位信息暂不可读');
    return session.post;
  } };
  function load(file) {
    const module = {};
    vm.runInNewContext(fs.readFileSync(path.join(root, file + '.js'), 'utf8'), {
      module, require: key => key.endsWith('http') ? http : auth
    }, {filename: file});
    return module.exports;
  }
  const modules = {
    '../../utils/page-navigation':{open:url=>opened.push(url)},
    '../../utils/dashboard': { createDashboard: (_tab, config) => ({ onShow(){}, ...config }) },
    '../../utils/access': { context: () => ({active: true}) },
    '../../utils/platform-todos-page': { init() {}, refresh() {}, invalidate() {} },
    '../../utils/work-reports-page': { init() {}, invalidate() {}, load() { return Promise.resolve(); } },
    '../../utils/api-scope': load('utils/api-scope'),
    '../../config/env': load('config/env'),
    '../../api/http': http, '../../api/auth': auth,
    '../../utils/platform-crm': { ...require('../miniprogram/utils/platform-crm'), today: () => session.day },
    '../../utils/platform-content': { rowsOf: value => value },
    '../../api/franchise/crm': load('api/franchise/crm'),
    '../../api/franchise/commission': load('api/franchise/commission'),
    '../../api/franchise/content': load('api/franchise/content')
  };
  if (todoList) {
    const module = {};
    const helpers = { '../api/http':http, '../api/auth':auth, '../api/todos':{list:todoList},
      './platform-nav':{}, './platform-todos':require('../miniprogram/utils/platform-todos') };
    vm.runInNewContext(fs.readFileSync(path.join(root,'utils/platform-todos-page.js'),'utf8'), {
      module, require:key=>helpers[key]
    },{filename:'utils/platform-todos-page.js'});
    modules['../../utils/platform-todos-page']=module.exports;
  }
  let definition;
  vm.runInNewContext(fs.readFileSync(path.join(root,'pages/business/index.js'), 'utf8'), {
    require: key => { assert.ok(key in modules, 'unexpected dependency: '+key); return modules[key]; },
    wx:{showModal:row=>notices.push(row),showToast:row=>notices.push(row)},
    Page: value => { definition = value; }
  }, {filename: 'pages/business/index.js'});
  const page = { ...definition, data: structuredClone(definition.data),
    setData(patch) { writes.push(structuredClone(patch)); Object.assign(this.data, patch); } };
  const text = nodes => nodes.map(n => (n.text || '') + text(n.children)).join('');
  return { page, session, answers, calls, writes, opened, notices, content: modules['../../api/franchise/content'],
    visible: () => text(render(path.join(root,'pages/business/index.wxml'), page.data)) };
}

for (const role of ['sales','sales-lead']) {
  test(role+' only fetches one DUE preview and one recent work, independently, even with 10000 commissions', async () => {
    const { page, calls, answers, visible, content } = fixture(role, 10000);
    const slow = deferred();
    answers[works] = () => slow.promise;
    const pending = page.loadPlatformHome();
    for (let i=0; i<20; i++) assert.equal(page.loadPlatformHome(), pending);
    await flush();
    assert.deepEqual(calls.map(c=>c.url).sort(), [profile, customer, works].sort());
    assert.deepEqual(calls.find(c=>c.url===customer).query, {pageNo:1, pageSize:1, followFilter:'DUE'});
    assert.deepEqual(calls.find(c=>c.url===works).query, {recent:true});
    assert.match(visible(), /客户甲/);
    assert.doesNotMatch(visible(), /暂无最近/);
    slow.resolve([{ workId:'34', title:'作品甲' }, { workId:'35', title:'旧端多返回的作品' }]);
    await pending;
    assert.match(visible(), /作品甲/);
    assert.doesNotMatch(visible(), /旧端多返回/);
    await content.drafts.works();
    assert.equal(calls.at(-1).query, undefined, 'ordinary work library is never capped');
  });
}

for (const [role,org,total] of [['boss','store',801],['owner','store',10000],['boss','headquarters',125]]) {
  test(role+' '+org+' reads one scoped monthly count for '+total+' rows; no drafts or paged commission reads', async () => {
    const {page,answers,calls,visible} = fixture(role,total,org);
    const slow=deferred();
    answers[month] = () => slow.promise;
    const pending = page.loadPlatformHome();
    await flush();
    assert.deepEqual(calls.map(c=>c.url).sort(),[customer,follow,month,growth].sort());
    assert.deepEqual(calls.find(c=>c.url===customer).query,{pageNo:1,pageSize:20,followFilter:'DUE'});
    assert.equal(page.data.bossBiz.following,120);
    assert.equal(page.data.bossBiz.due,74);
    assert.equal(page.data.bossBiz.appointments,12);
    assert.equal(page.data.bossBiz.staleCount,53);
    assert.equal(page.data.bossBiz.staleNames,'客户甲');
    assert.equal(page.data.bossBiz.leads,200);
    assert.equal(page.data.bossBiz.signed,12);
    assert.deepEqual(Array.from(page.data.bossBiz.funnel,row=>row.value),[30,200,80,12,6]);
    assert.deepEqual(Array.from(page.data.bossBiz.funnel.slice(3),row=>row.label),['关联客户已签约','关联客户有净实收']);
    assert.doesNotMatch(visible(),/登录后查看|暂无委托|0 元/);
    slow.resolve({period:'2026-11',count:String(total)});
    await pending;
    assert.equal(page.data.bossBiz.commissionCount,total);
    assert.match(visible(), /金额待核/);
    assert.match(visible(), new RegExp(total+' 单'));
    assert.equal(page.data.platCommissions,undefined);
  });
}

test('unsupported, denied, malformed or wrong-month responses never fall back to full paging, zero or a different permission', async () => {
  for (const bad of [{code:404},{code:403},{period:'2026-10',count:1},{period:'2026-11',count:null},
    {period:'2026-11',count:'1.2'},{period:'2026-11',count:-1},{period:'2026-11',count:'9007199254740993'}]) {
    const {page,answers,calls,visible}=fixture('boss');
    answers[month]=()=>{if(bad.code)throw bad;return bad;};
    await page.loadPlatformHome();
    assert.equal(page.data.platformStatus,'degraded');
    assert.equal(page.data.bossBiz.commissionCount,'—');
    assert.match(visible(), bad.code===403 ? /委托统计无权查看/ : /委托统计更新失败.*重试/s);
    if (bad.code===403) assert.doesNotMatch(visible(), /重试|重新加载/);
    assert.ok(calls.every(c=>c.url!==list&&!c.url.startsWith('/franchise/home')));
    answers[month]=()=>({period:'2026-11',count:0});
    await page.loadPlatformHome();
    assert.equal(page.data.platformStatus,'ready');
    assert.equal(page.data.bossBiz.commissionCount,0);
  }
});

test('failed follow totals remain unknown; a preview never masquerades as an overdue total', async () => {
  const {page,answers,visible}=fixture('boss');
  answers[follow]=()=>{throw Error('跟进汇总读取失败');};
  await page.loadPlatformHome();
  assert.equal(page.data.platformStatus,'degraded');
  assert.doesNotMatch(visible(), /没有跟进逾期|1 个客户跟进已逾期|今日待跟进 0 人/);
  assert.equal(page.data.bossBiz.commissionCount,125);
  assert.equal(page.data.bossBiz.signed,12);
});

test('same scope refresh preserves successful cards on transient failure, clears denied data and never flashes empty while loading', async () => {
  const {page,answers,visible}=fixture('sales');
  const waiting=deferred();
  answers[customer]=()=>waiting.promise; answers[works]=()=>[];
  const pending=page.loadPlatformHome(); await flush();
  assert.doesNotMatch(visible(), /暂无最近办理记录/);
  waiting.resolve({list:[{id:'4',name:'客户乙'}],total:1});await pending;
  answers[customer]=()=>{throw Error('网络暂不可用');};
  await page.loadPlatformHome();
  assert.equal(page.data.recentCustomer.name,'客户乙');
  assert.match(visible(),/重试|重新加载/);
  answers[customer]=()=>{throw {code:403};};
  await page.loadPlatformHome();
  assert.doesNotMatch(visible(),/客户乙|暂无最近办理记录/);
  answers[customer]=()=>({list:[],total:0});
  await page.loadPlatformHome();
  assert.match(visible(), /暂无最近办理记录/);
});

test('old role, company, user, authorization and session responses cannot paint into a new identity', async () => {
  for (const change of [{roleCode:'sales-lead'},{orgId:'org2'},{userId:'other'},{permissions:['new']},{tenantId:'other'}]) {
    const {page,session,answers,visible}=fixture('sales');
    const slow=deferred();
    answers[customer]=()=>slow.promise;
    const old=page.loadPlatformHome();
    Object.assign(session.post,change);
    answers[customer]=()=>({list:[{id:'9',name:'新岗客户'}],total:1});
    const current=page.loadPlatformHome();
    assert.notEqual(old,current);
    await current;
    slow.resolve({list:[{id:'4',name:'原岗客户'}],total:1}); await old;
    assert.match(visible(),/新岗客户/);
    assert.doesNotMatch(visible(),/原岗客户/);
    const late=deferred();
    answers[works]=()=>late.promise;
    const pending=page.loadPlatformHome();
    session.generation++;
    late.resolve([{id:5,title:'迟到旧作品'}]);await pending;
    assert.doesNotMatch(visible(), /新岗客户|迟到旧作品/);
  }
});

test('late old-month or old-boss totals cannot replace the current sales page, including after unload', async () => {
  const {page,answers,session,writes}=fixture('boss');
  const slow=deferred();
  answers[month]=()=>slow.promise;
  const old=page.loadPlatformHome();
  session.post.roleCode='sales';
  await page.loadPlatformHome();
  slow.resolve({period:'2026-11',count:900}); await old;
  assert.equal(page.data.bossBiz,null);
  assert.equal(page.data.recentCustomer.name,'客户甲');
  const next=page.loadPlatformHome();page.onUnload();
  const length=writes.length;
  await next;
  assert.equal(writes.length,length);
});

test('works may arrive first without jumping ahead of pending customers; unchanged refresh has zero content writes', async () => {
  const {page,writes,answers,visible}=fixture('sales');
  const wait=deferred(), initial=answers[customer];
  answers[customer]=()=>wait.promise;
  const pending=page.loadPlatformHome();
  await flush();
  assert.match(visible(), /客户加载中.*庭院采光/s);
  wait.resolve(initial());
  await pending;
  assert.match(visible(), /客户甲.*庭院采光/s);
  const count=writes.length;
  await page.loadPlatformHome();
  assert.equal(writes.length,count);
});

test('a delayed end-of-month result cannot appear in the new month', async () => {
  const {page,session,answers,writes}=fixture('boss');
  const old=deferred();
  answers[month]=()=>old.promise;
  const wait=page.loadPlatformHome();
  await flush();
  session.day='2026-12-01';
  answers[month]=()=>({period:'2026-12',count:4});
  old.resolve({period:'2026-11',count:55});
  await wait; await flush();
  assert.equal(page.data.bossBiz.commissionCount,4);
  assert.ok(!writes.some(p=>p.bossBiz?.commissionCount===55));
});


test('same height slots keep a fast work visible if the customer response is empty; denial is not an empty list', async () => {
  const {page,answers,visible}=fixture('sales');
  const wait=deferred();
  answers[customer]=()=>wait.promise;
  const loading=page.loadPlatformHome();
  await flush();
  assert.match(visible(),/客户加载中.*庭院采光/s);
  wait.resolve({list:[],total:0});await loading;
  assert.match(visible(),/暂无待跟进客户.*庭院采光/s);
  answers[customer]=()=>{throw {code:403};};
  await page.loadPlatformHome();
  assert.doesNotMatch(visible(),/暂无待跟进客户/);
  assert.match(visible(),/客户暂不可用.*庭院采光/s);
  const markup=fs.readFileSync(path.join(root,'pages/business/index.wxml'),'utf8');
  assert.match(markup,/class="sales-recent-row sales-empty"[^>]*>[^<]*客户加载中/);
  assert.match(markup,/class="sales-recent-row sales-empty sales-work-slot"[^>]*>作品加载中/);
});

test('unreadable post on show or pending refresh clears previous home data rather than throwing', async () => {
  const {page,answers,visible,session,calls}=fixture('sales');
  await page.loadPlatformHome();
  const wait=deferred();answers[customer]=()=>wait.promise;
  const loading=page.loadPlatformHome();
  session.unreadable=true;
  wait.resolve({list:[],total:0});await loading;
  assert.doesNotMatch(visible(),/客户甲|庭院采光/);
  const before=calls.length;
  await page.loadPlatformHome();
  assert.equal(calls.length,before);
});

test('after handling a customer, returning during a slow work read refreshes DUE once and ignores late work', async () => {
  const {page,answers,calls,visible,writes}=fixture('sales');
  const oldWork=deferred(), nextDue=deferred();
  answers[works]=()=>oldWork.promise;
  page.onShow();const first=page.loadPlatformHome();
  await flush();
  assert.match(visible(),/客户甲/);
  page.onHide?.();
  answers[works]=()=>[{workId:'78',title:'新作品'}];
  answers[customer]=()=>nextDue.promise;
  page.onShow();
  const current=page.loadPlatformHome();
  for(let i=0;i<10;i++) assert.equal(page.loadPlatformHome(),current);
  assert.equal(calls.filter(c=>c.url===customer).length,2);
  assert.equal(calls.filter(c=>c.url===works).length,2);
  assert.match(visible(),/客户甲/,'hot return keeps the last allowed row until replacement arrives');
  nextDue.resolve({list:[{id:'456',name:'客户乙'}],total:1});
  await current;
  const before=writes.length;
  oldWork.resolve([{workId:'79',title:'旧作品'}]);await first;
  assert.equal(writes.length,before);
  assert.match(visible(),/客户乙.*新作品/s);
  assert.doesNotMatch(visible(),/客户甲|旧作品/);
  assert.equal(page.data.platformStatus,'ready');
});

for (const org of ['store','headquarters']) {
  test('same boss re-entering '+org+' refreshes monthly total without accepting the old response', async () => {
    const {page,answers,calls,writes}=fixture('boss',5,org);
    const late=deferred();
    answers[month]=()=>late.promise;
    page.onShow();const first=page.loadPlatformHome();
    await flush();
    page.onHide?.();
    answers[month]=()=>({period:'2026-11',count:6});
    page.onShow();const current=page.loadPlatformHome();
    assert.equal(calls.filter(c=>c.url===month).length,2);
    await current;
    const before=writes.length;
    late.resolve({period:'2026-11',count:5});await first;
    assert.equal(writes.length,before);
    assert.equal(page.data.bossBiz.commissionCount,6);
    assert.equal(page.data.platformStatus,'ready');
  });
}

test('hidden business todos lose write permission; resume refreshes once without emptying the last visible snapshot', async () => {
  const tasks=[];
  const {page,writes,session}=fixture('sales',1,'store',()=>{
    const item=deferred();tasks.push(item);return item.promise;
  });
  const todos=title=>({items:[{key:'franchise:visit:1',title,actionable:true}],actionableCount:1,failedDomains:[]});
  page.onLoad();page.onShow();
  tasks[0].resolve(todos('之前成功'));await flush();
  page.onShow();await flush();
  page.onHide?.();const before=writes.length;
  tasks[1].resolve(todos('隐藏后过期'));await flush();
  assert.equal(writes.length,before);
  page.onShow();page.onShow();await flush();
  assert.equal(tasks.length,3);
  assert.equal(page.data.platformTodos.rows[0].title,'之前成功');
  page.onHide?.();page.onShow();page.onShow();
  assert.equal(tasks.length,4);
  tasks[3].resolve(todos('已更新'));await flush();
  tasks[2].reject({code:403});await flush();
  assert.equal(page.data.platformTodos.rows[0].title,'已更新');
  session.post.permissions=['changed'];
  page.onShow();
  assert.equal(page.data.platformTodos.rows.length,0);
  tasks[4].resolve(todos('新权限'));await flush();
  assert.equal(page.data.platformTodos.rows[0].title,'新权限');
});

for (const late of ['after recovery', 'during unreadable post', 'failure during unreadable post']) {
  test('earlier todos cannot win after a transient post read failure: '+late,async()=>{
    const tasks=[];
    const {page,session,writes}=fixture('sales',1,'store',()=>{
      const task=deferred();tasks.push(task);return task.promise;
    });
    const todos=title=>({items:[{key:'franchise:visit:9',title,actionable:true}],actionableCount:1,failedDomains:[]});
    page.onLoad();page.onShow();await flush();
    page.onHide();
    session.unreadable=true;page.onShow();await flush();
    assert.equal(page.data.platformTodos.rows.length,0);
    const before=writes.length;
    if(late.startsWith('failure'))tasks[0].reject({code:403});
    else if(late!=='after recovery')tasks[0].resolve(todos('原待办'));
    await flush();
    assert.equal(writes.length,before);
    session.unreadable=false;session.post.permissions=['new'];page.onShow();await flush();
    assert.equal(tasks.length,2);
    tasks[1].resolve(todos('新待办'));await flush();
    if(late==='after recovery')tasks[0].resolve(todos('原待办'));
    await flush();
    assert.equal(page.data.platformTodos.rows[0].title,'新待办');
  });
}

test('销售作品 503 立即在最近办理提示；称呼仍挂起且已加载客户继续显示', async () => {
  const {page,answers,visible} = fixture('sales');
  const slow=deferred();
  answers[profile]=()=>slow.promise;
  answers[works]=()=>{throw {code:503};};
  page.onShow(); const round=page.loadPlatformHome();
  try {
    await flush();
    assert.match(visible(),/最近办理.*客户甲.*作品更新失败/s);
    assert.doesNotMatch(visible(),/作品加载中|暂无最近办理记录/);
  } finally {slow.resolve({nickname:'业务同事'});await round;}
});

test('老板委托统计 503 立即提示；获客仍挂起、跟进不丢失且未知非零', async () => {
  const {page,answers,visible} = fixture('boss');
  await page.loadPlatformHome();
  const slow=deferred();
  answers[growth]=()=>slow.promise;
  answers[month]=()=>{throw {code:503};};
  page.onShow(); const round=page.loadPlatformHome();
  try {
    await flush();
    assert.match(visible(),/本月设计委托.*金额待核.*— 单.*委托统计更新失败/s);
    assert.match(visible(),/120.*跟进中|今日待跟进 74 人/s);
    assert.doesNotMatch(visible(),/125 单|0 单/);
  } finally {slow.resolve({consultations:201});await round;}
});

test('原生业务 Tab 的可见重试只重读失败区块，跨岗迟回不污染，待办仍跳精确原期次', async t => {
  const oldGlobals = [global.wx, global.Page, global.getCurrentPages, global.getApp];
  const runtime = await connect({lifecycles:true});
  const http=require('../miniprogram/api/http'), auth=require('../miniprogram/api/auth'), CRM=require('../miniprogram/utils/platform-crm');
  const oldHttp=[http.token,http.get,http.sessionGeneration],oldPost=auth.currentApiPost;
  t.after(async () => {
    [http.token,http.get,http.sessionGeneration]=oldHttp;
    auth.currentApiPost=oldPost;
    await runtime.disconnect();
    ['wx','Page','getCurrentPages','getApp'].forEach((key,i)=>{if(oldGlobals[i]===undefined)delete global[key];else global[key]=oldGlobals[i];});
  });
  let generation=1;
  const post={postId:'701',userId:'31',orgId:'21',orgType:'store',roleCode:'sales'};
  const days=CRM.today(),period=days.slice(0,7), slowProfile=deferred(), slowGrowth=deferred(), slowWork=deferred(), slowMonth=deferred();
  const stage='900719925474099393', path='/pages/workflow/index?view=contract&id=900', todos='/platform/todos';
  const calls=[], navs=[];
  http.token=()=> 'test-workbench'; http.sessionGeneration=()=>generation; auth.currentApiPost=()=>post;
  http.get=async url=>{
    calls.push(url);
    if(url===profile)return slowProfile.promise;
    if(url===growth)return slowGrowth.promise;
    if(url===customer)return {list:[{id:'88',name:'王先生'}],total:1};
    if(url===follow)return {following:7,due:2,appointments:3,overdue:1};
    if(url===todos)return {items:post.roleCode==='sales'?[{
      key:'fr-sale:stage-pending:'+stage, title:'回款待收 · 第二期', actionable:true, appPath:path
    }]:[],failedDomains:[]};
    if(url===works||url===month){
      if(calls.filter(u=>u===url).length===1)throw {statusCode:503};
      return (url===works?slowWork:slowMonth).promise;
    }
    throw Error('unexpected request: '+url);
  };
  wx.navigateTo=o=>navs.push(o.url); // 截断最终导航，仅验证工作台交给微信的真实路径。
  wx.switchTab({url:'/pages/business/index'});await flush();
  const sales=await runtime.currentPage(), rawSales=getCurrentPages().at(-1);
  assert.equal(sales.path,'pages/business/index');
  assert.match(await (await sales.$('.sales-recent')).text(), /王先生.*作品更新失败/s);
  const workButton=await sales.$('.sales-recent button[data-section="work"]');
  assert.equal(await workButton.text(),'重试');
  const salesReads=calls.slice(), retryWork=workButton.tap(), duplicateWork=workButton.tap();
  await flush();assert.deepEqual(calls.slice(salesReads.length),[works]);
  assert.equal(await (await sales.$('button[data-section="work"]')).text(),'重试中…');
  const todo=rawSales.data.platformTodos.rows[0];
  rawSales.openPlatformTodo({detail:{item:todo}});
  assert.deepEqual(navs,[path+'&todoStageId='+stage]);
  generation++;Object.assign(post,{roleCode:'boss',postId:'702'});
  wx.switchTab({url:'/pages/business/index'});await flush();
  const boss=await runtime.currentPage(), rawBoss=getCurrentPages().at(-1);
  assert.equal(rawBoss.data.bossBiz.commissionCount,'—');
  assert.match(await (await boss.$('.boss-biz-hero')).text(), /— 单.*委托统计更新失败.*7.*跟进中/s);
  const monthButton=await boss.$('.boss-biz-hero button[data-section="commission"]'), bossReads=calls.slice();
  const retryMonth=monthButton.tap(), duplicateMonth=monthButton.tap();
  await flush();assert.deepEqual(calls.slice(bossReads.length),[month]);
  slowWork.resolve([{workId:'90',title:'前岗旧作品'}]);slowProfile.resolve({nickname:'前岗旧称呼'});
  await Promise.all([retryWork,duplicateWork]);
  assert.equal(rawSales.data.recentCreation,null);
  assert.equal(rawBoss.data.recentCreation,null);
  assert.doesNotMatch(await (await boss.$('.business-page')).text(),/前岗旧作品|前岗旧称呼/);
  slowMonth.resolve({period,count:0});await Promise.all([retryMonth,duplicateMonth]);
  assert.match(await (await boss.$('.boss-biz-hero')).text(),/0 单/);
  assert.equal(await boss.$('button[data-section="commission"]'),null);
  slowGrowth.resolve({consultations:3});await flush();
  assert.equal(rawBoss.data.bossBiz.leads,3);
});

test('作品权限撤回后立即清掉旧卡，不提供针对 403 的重试入口', async () => {
  const {page,answers,visible}=fixture('sales');
  await page.loadPlatformHome();
  const slow=deferred();
  answers[profile]=()=>slow.promise;
  answers[works]=()=>{throw {statusCode:403};};
  const pending=page.loadPlatformHome();
  try {
    await flush();
    assert.match(visible(),/客户甲.*作品无权查看/s);
    assert.doesNotMatch(visible(),/庭院采光|重试/);
    assert.equal(page.data.recentCreation,null);
  } finally {slow.resolve({});await pending;}
});

test('业务工作台直接核验原作品，切岗时丢弃晚到的原文和跳转', async()=>{
  const {page,answers,opened,notices,session}=fixture('sales');
  await page.loadPlatformHome();
  const tap={currentTarget:{dataset:{id:'work:34'}}};
  answers[works+'/34']=()=>({workId:'34',script:'原稿正文'});
  await page.continueSalesCreation(tap);
  assert.equal(notices.at(-1).content,'原稿正文');
  answers[works]=()=>[{workId:'34',taskId:'9007199254740998'}];
  await page.loadPlatformHome();
  await page.continueSalesCreation(tap);
  assert.deepEqual(opened,['/pages/studio/index?view=result&task=9007199254740998']);
  const pending=deferred();answers[works+'/34']=()=>pending.promise;
  const task=page.continueSalesCreation(tap);
  session.generation++;pending.resolve({workId:'34',script:'换岗不应显示'});
  await task;assert.equal(notices.length,1);assert.equal(opened.length,1);
});
