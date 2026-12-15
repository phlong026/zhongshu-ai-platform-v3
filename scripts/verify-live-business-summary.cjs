const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { render } = require('./role-page-runtime.cjs');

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
  const calls = [], writes = [];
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
    '../../utils/dashboard': { createDashboard: (_tab, config) => ({ onShow(){}, ...config }) },
    '../../utils/access': { context: () => ({active: true}) },
    '../../utils/platform-todos-page': { init() {}, refresh() {}, invalidate() {} },
    '../../utils/api-scope': load('utils/api-scope'),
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
    Page: value => { definition = value; }
  }, {filename: 'pages/business/index.js'});
  const page = { ...definition, data: structuredClone(definition.data),
    setData(patch) { writes.push(structuredClone(patch)); Object.assign(this.data, patch); } };
  const text = nodes => nodes.map(n => (n.text || '') + text(n.children)).join('');
  return { page, session, answers, calls, writes, content: modules['../../api/franchise/content'],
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
    assert.match(visible(), /重试|重新加载/);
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
