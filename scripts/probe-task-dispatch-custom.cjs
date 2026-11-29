#!/usr/bin/env node
/**
 * 行为探针：还原截图状态（自定义任务内容 + 未选责任人）与补全责任人后的派发路径，
 * 实测 submitTask 是否发出 POST、失败时 toast 文案是什么。
 * 用法：node scripts/probe-task-dispatch-custom.cjs
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (label, cond, extra) => {
  if (cond) { pass++; console.log('  ✅ ' + label); }
  else { fail++; console.log('  ❌ ' + label + (extra ? ' —— ' + extra : '')); }
};

// —— 极简 wx / 模块桩：捕获 http.post 调用 ——
const storage = {};
const calls = [];
let toasts = [];
const wxStub = {
  setStorageSync: (k, v) => { storage[k] = v; },
  getStorageSync: k => (k in storage ? storage[k] : ''),
  removeStorageSync: k => { delete storage[k]; },
  showToast: o => { toasts.push(o && o.title); },
  navigateTo: () => {},
  setNavigationBarTitle: () => {},
  request: opts => { // 网络层不应被走到（探针只驱动页面校验逻辑前的行为）
    calls.push({ method: opts.method, url: opts.url, data: opts.data });
    setTimeout(() => opts.success && opts.success({ statusCode: 200, data: { code: 0, data: {} } }), 5);
  },
  chooseMedia: () => {}, saveFile: () => {}
};

// 合成员工及门店，所有请求由桩截获。
storage['zs-api-token-v1'] = 'probe-token';
storage['zs-api-post-v1'] = '9000000000001234567';
const POSTS_KEY = 'zs-api-posts-v1';
storage[POSTS_KEY] = [{ postId: '9000000000001234567', roleCode: 'boss', orgId: 121, orgName: '合成测试门店' }];

// http 桩：tenant/post/session 全部走 storage；请求转发 wxStub.request
const Module = require('module');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === '../config/env') return path.join(__dirname, 'probe-stub-env.js');
  return origResolve.call(this, request, parent, ...rest);
};
if (!fs.existsSync(path.join(__dirname, 'probe-stub-env.js'))) {
  fs.writeFileSync(path.join(__dirname, 'probe-stub-env.js'), "module.exports = { API_BASE: 'https://probe.local/admin-api', ADMIN_WEB_BASE: '', FR_HOST: '' };\n");
}

// 真加载页面源码（miniprogram/pages/admin/tasks/index.js），替换全局 Page()
const pageSource = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/admin/tasks/index.js'), 'utf8');
const pageModule = { exports: {} };
const apiAuthStub = {
  currentApiPost: () => (storage[POSTS_KEY] || [])[0] || null,
  apiPosts: () => storage[POSTS_KEY] || []
};
const httpStub = {
  token: () => storage['zs-api-token-v1'],
  currentPostId: () => storage['zs-api-post-v1'],
  tenantId: () => '1',
  sessionGeneration: () => 1,
  requestGuard: () => () => true,
  sessionGuard: () => () => true,
  get: (url, params) => httpStub.__req('GET', url, params),
  post: (url, data, extra) => httpStub.__req('POST', url, data),
  put: (url, data) => httpStub.__req('PUT', url, data),
  del: (url, data) => httpStub.__req('DELETE', url, data),
  __req(method, url, data) {
    calls.push({ method, url, data });
    return new Promise(resolve => setTimeout(() => resolve({ code: 0, data: [] }), 5));
  }
};
let orgRows = [{ userId: 147, postId: 9000000000001234567, name: '测试店长', roleCode: 'boss', active: true }];
let orgFail = false;
let historicalTasks = [];
let orgStaffCalls = 0;
function orgApiStub() {
  return { orgStaff: () => { orgStaffCalls++; if (orgFail) return Promise.reject({ message: 'org/staff down' }); return Promise.resolve(orgRows); } };
}
function perfApiStub() {
  return {
    tasks: {
      list: () => httpStub.__req('GET', '/franchise/performance/tasks', {}).then(() => historicalTasks),
      create: (data, key) => httpStub.__req('POST', '/franchise/performance/tasks', data, { 'Idempotency-Key': key }).then(() => ({ id: '1', replayed: false })),
      archives: () => httpStub.__req('GET', '/franchise/performance/tasks/archives', {}).then(() => ({ archives: [] }))
    },
    commission: { rows: () => httpStub.__req('GET', '/franchise/performance/commission/rows', {}).then(() => []) }
  };
}
// 直接以 require.cache 播种桩，让真实 platform-performance 模块加载时命中
const seed = (rel, exports) => {
  const file = path.join(ROOT, rel);
  const resolved = require.resolve(file);
  require.cache[resolved] = { id: resolved, filename: file, loaded: true, exports };
};
seed('miniprogram/api/http.js', httpStub);
seed('miniprogram/api/auth.js', apiAuthStub);
seed('miniprogram/api/org.js', orgApiStub());
seed('miniprogram/api/franchise/performance.js', perfApiStub());
const perfPath = path.join(ROOT, 'miniprogram/utils/platform-performance.js');
const realPerf = require(perfPath);
const Page = config => { pageInstance = config; };
// 以真实模块方式编译页面源码：require 命中桩（http/api-auth/perf），wx 用桩
const pageMod = new Module(path.join(ROOT, 'miniprogram/pages/admin/tasks/index.js'), null);
pageMod.filename = path.join(ROOT, 'miniprogram/pages/admin/tasks/index.js');
pageMod.paths = Module._nodeModulePaths(path.dirname(pageMod.filename));
global.wx = wxStub; // 页面方法体内引用 wx
global.Page = Page;
pageMod.require = request => {
  if (request === '../../../api/http') return httpStub;
  if (request === '../../../utils/platform-performance') return realPerf;
  if (request === '../../../utils/account') return require(path.join(ROOT, 'miniprogram/utils/account.js'));
  return pageMod.constructor._load(request, pageMod, false);
};
pageMod._compile(pageSource, pageMod.filename);

// —— 页面运行时包装：Page(config) 是页面定义，框架才给 setData——这里自建实例语义 ——
const runtime = Object.assign({}, pageInstance);
runtime.data = JSON.parse(JSON.stringify(pageInstance.data || {}));
runtime.setData = patch => { mergeData(runtime.data, patch); };
pageInstance = runtime;
function mergeData(target, patch) {
  Object.keys(patch).forEach(key => {
    const value = patch[key];
    if (key.indexOf('.') >= 0) { setDeep(target, key, value); return; }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (!target[key] || typeof target[key] !== 'object') target[key] = {};
      mergeData(target[key], value);
    } else target[key] = value;
  });
}
function setDeep(target, dotPath, value) {
  const parts = dotPath.split('.');
  let node = target;
  for (let i = 0; i < parts.length - 1; i++) { if (!node[parts[i]]) node[parts[i]] = {}; node = node[parts[i]]; }
  node[parts[parts.length - 1]] = value;
}

(async () => {
  // 1) 还原测试身份并完成首刷（模拟 onLoad：先 resetTaskForm 再 refresh）
  pageInstance.messageTaskId = '';
  pageInstance.requestedView = 'team';
  pageInstance.initialMemberStaffId = '';
  pageInstance.requestedMemberStaffId = '';
  pageInstance.initialPeriod = '';
  pageInstance.requestedPeriod = '';
  pageInstance.resetTaskForm();
  await pageInstance.refresh();
  await new Promise(r => setTimeout(r, 30));
  const staffAfterRefresh = pageInstance.data.staff;
  ok('刷新后 staff=[测试店长]（org/staff 真源）', staffAfterRefresh.length === 1 && staffAfterRefresh[0].name === '测试店长',
    JSON.stringify(staffAfterRefresh));
  ok('canManage=true（boss 岗可见派发表单）', pageInstance.data.canManage === true);
  ok('组织仅一名成员时责任人已预选', pageInstance.data.form.assigneeId === '147' && pageInstance.data.assigneeIndex === 0,
    JSON.stringify(pageInstance.data.form));

  // 2) 修复后主路径：输入自定义内容 "undefined"（责任人已预选）→ 直接提交
  toasts = []; calls.length = 0;
  pageInstance.inputTask({ detail: { value: 'undefined' } });
  await new Promise(r => setTimeout(r, 30));
  await pageInstance.submitTask({ detail: { value: { title: 'undefined' } } });
  await new Promise(r => setTimeout(r, 10));
  const createPost = calls.find(c => c.method === 'POST' && String(c.url).indexOf('/franchise/performance/tasks') >= 0);
  ok('自定义任务（预选责任人后）发出 create POST', !!createPost, JSON.stringify(calls.map(c => c.method + ' ' + c.url)));
  if (createPost) {
    ok('create 正文 type=manual、targetCents=0（自定义任务契约）',
      createPost.data && createPost.data.type === 'manual' && createPost.data.targetCents === 0,
      JSON.stringify(createPost.data));
  }
  ok('成功 toast=任务已派发', toasts[0] === '任务已派发', JSON.stringify(toasts));

  // 3) 回归：多成员组织不预选时未选责任人 → 仍拦「请选择责任人」，且不发出 POST
  toasts = []; calls.length = 0;
  orgRows = [{ userId: 147, postId: '1', name: '测试店长', roleCode: 'boss', active: true }, { userId: 154, postId: '2', name: '测试员工', roleCode: 'sales', active: true }];
  pageInstance.resetTaskForm();
  await pageInstance.refresh();
  await new Promise(r => setTimeout(r, 30));
  pageInstance.submitTask({ detail: { value: { title: 'undefined' } } });
  await new Promise(r => setTimeout(r, 10));
  ok('多成员未选责任人 toast=请选择责任人', toasts[0] === '请选择责任人', JSON.stringify(toasts));
  ok('未选责任人时不发出任何 POST', !calls.some(c => c.method === 'POST'), JSON.stringify(calls));

  // 4) 成员加载失败（org/staff 网络错误）→ 引导文案准确
  toasts = []; calls.length = 0;
  orgFail = true;
  historicalTasks = [{id:'t1',assigneeUserId:'147',assigneeName:'上月已有任务的员工',period:pageInstance.data.period,title:'历史任务',type:'manual',status:'OPEN'}];
  pageInstance.resetTaskForm();
  await pageInstance.refresh();
  await new Promise(r => setTimeout(r, 30));
  pageInstance.submitTask({ detail: { value: { title: 'undefined' } } });
  await new Promise(r => setTimeout(r, 10));
  ok('名单失败时历史任务仍显示但不作为派发人员', pageInstance.data.rows.length===1&&pageInstance.data.staff.length===0&&!pageInstance.data.form.assigneeId);
  ok('名单失败且有历史任务，不发送派发', !calls.some(c=>c.method==='POST'));
  ok('成员加载失败时 toast=成员列表未加载成功，请重试', toasts[0] === '成员列表未加载成功，请重试', JSON.stringify(toasts));

  // 5) 实际刷新导致下标变化，显示的责任人必须和提交对象一致。
  orgFail = false;
  historicalTasks = [];
  const members = [
    {userId: '201', postId: '21', name: '甲', roleCode: 'sales', active: true},
    {userId: '202', postId: '22', name: '乙', roleCode: 'sales', active: true},
    {userId: '203', postId: '23', name: '丙', roleCode: 'sales', active: true}
  ];
  orgRows = members;
  pageInstance.resetTaskForm();
  await pageInstance.refresh();
  pageInstance.selectAssignee({detail:{value:'2'}});
  orgRows = members.slice(1);
  await pageInstance.refresh();
  ok('前面的成员离开后仍显示原责任人乙', pageInstance.data.staff[pageInstance.data.assigneeIndex]?.name === '乙');
  calls.length = 0;
  await pageInstance.submitTask({detail:{value:{title:'刷新后仍派给乙'}}});
  const stablePost = calls.find(c=>c.method==='POST');
  ok('派发对象仍为乙', stablePost?.data?.assigneeUserId === '202' && stablePost?.data?.assigneeName === '乙', JSON.stringify(stablePost));

  await pageInstance.refresh();
  pageInstance.selectAssignee({detail:{value:'1'}});
  pageInstance.inputTask({detail:{value:'保留待派发草稿'}});
  orgRows = members.slice(2);
  await pageInstance.refresh();
  ok('所选员工离开后保留草稿，但明确要求重选', !pageInstance.data.form.assigneeId && pageInstance.data.assigneeNeedsReselect && pageInstance.data.form.title === '保留待派发草稿');
  await pageInstance.refresh();
  calls.length = 0; toasts = [];
  await pageInstance.submitTask({detail:{value:{title:'保留待派发草稿'}}});
  ok('剩下唯一成员也不静默替换，不发出 POST', !calls.some(c=>c.method==='POST') && toasts[0]==='原责任人已不在名单，请重新选择');
  pageInstance.selectAssignee({detail:{value:'1'}});
  ok('主动选择剩余员工可继续', pageInstance.data.form.assigneeId==='203' && !pageInstance.data.assigneeNeedsReselect);

  calls.length = 0;
  await pageInstance.submitTask({detail:{value:{title:'保留待派发草稿'}}});
  ok('主动选丙后才实际派给丙', calls.find(c=>c.method==='POST')?.data?.assigneeUserId==='203');

  // 6) sales 岗（无 platform:org:query）：看不到团队 tab、team 请求落回本人视角、不调 org/staff
  toasts = []; calls.length = 0;
  orgFail = false;
  historicalTasks = [];
  orgRows = [];
  storage['zs-api-posts-v1'] = [{ postId: '9', roleCode: 'sales', orgId: 120 }];
  pageInstance.resetTaskForm();
  pageInstance.requestedView = 'team';
  const orgStaffCallsBefore = orgStaffCalls;
  await pageInstance.refresh();
  await new Promise(r => setTimeout(r, 30));
  ok('sales 视角不显示团队任务 tab', !pageInstance.data.tabs.some(t => t.id === 'team'), JSON.stringify(pageInstance.data.tabs));
  ok('sales 请求团队视角落回本人任务', pageInstance.data.view === 'mine', pageInstance.data.view);
  ok('sales 不发起 org/staff 调用', orgStaffCalls === orgStaffCallsBefore, 'orgStaffCalls=' + orgStaffCalls);

  console.log('\n结果：' + pass + ' 绿 / ' + fail + ' 红');
  process.exit(fail ? 1 : 0);
})().catch(error => { console.error('探针异常：', error); process.exit(2); });
