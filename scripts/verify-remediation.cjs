const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert/strict');
const root = path.resolve(__dirname, '..');
const checks = [];
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
// studio/creation 的相对 require（access/authority-v2、growth、api/http 等）会在主 Node
// 上下文执行并引用 wx；用代理把主上下文 wx 委托给当前 fixture 的 wx（各 check 同步串行）。
let activeWx = null;
global.wx = new Proxy({}, { get: (target, prop) => (activeWx && prop in activeWx) ? activeWx[prop] : undefined });
// sales-native-tab.compatibility 在主上下文调用 Page(d) 重注册页面定义；捕获之，
// 供 page() 在页面源码未经沙箱 Page 注册时兜底（如 pages/creation 的 make 包装）。
let mainPageDefinition = null;
global.Page = p => { mainPageDefinition = p; };
function fixture() {
  const storage = {}, navigation = [], toasts = [];
  let confirm = true;
  const wx = {
    getStorageSync: key => copy(storage[key]) || '', setStorageSync: (key, value) => storage[key] = copy(value), removeStorageSync: key => delete storage[key],
    showToast: options => toasts.push(options.title), showModal: options => { if (options.success) options.success({ confirm, cancel: !confirm }); },
    navigateTo: options => navigation.push(options.url), redirectTo: options => navigation.push(options.url), switchTab: options => navigation.push(options.url),
    request: options => options.fail && options.fail({ errMsg: 'request:fail offline-mock' }),
    getClipboardData: options => options.success && options.success({ data: '' }),
    getFileSystemManager: () => ({ saveFile: options => options.success({ savedFilePath: 'wxfile://usr/saved-image.jpg' }) })
  };
  activeWx = wx;
  // 预置授权身份（对齐 authority-v2 契约）：泉州店业务员 demo-zhang，studio.write 的
  // allowed() 门槛需要 active 的 sales 会话 + 组织册人员。
  wx.setStorageSync('zhongshu-account-v1', {
    version: 1, session: { loggedIn: true, staffId: 'zhang', userId: 'demo-zhang', companyId: 'quanzhou', role: 'sales', roleSchemaVersion: 5 },
    profile: { name: '张业务', phone: '', avatar: '' }, companies: [{ id: 'quanzhou', type: 'store', name: '泉州店', roles: ['sales'] }],
    learning: {}, messages: [], feedback: [], favorites: [], drafts: {}, orders: [], procurements: []
  });
  wx.setStorageSync('zhongshu-management-v1', { companyId: 'quanzhou', staff: [{ id: 'zhang', personId: 'person-zhang', name: '张业务', active: true, roles: ['sales'] }] });
  function load(file) { const module = { exports: {} }; vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), { module, exports: module.exports, wx, Date, Promise, require: n => n.startsWith('.') ? require(path.resolve(root, path.dirname(file), n)) : undefined, getCurrentPages: () => [1] }); return module.exports; }
  const studio = load('miniprogram/utils/studio.js');
  const creation = load('miniprogram/utils/creation.js');
  // 直接注入“真实任务”（非 demo 标记）：write() 的 tasks/works/records 只能经办理动作更新，
  // 测试用底层存储播种，对齐当前“本地演示链已退役、任务来自线上生成”的契约。
  function seedTask(overrides = {}) {
    const state = studio.initial();
    state.tasks.push(Object.assign({ id: 'task-real', kind: 'digital', status: 'running', progress: 40, title: '正在生成', script: '种子文案', completedAt: 0 }, overrides));
    wx.setStorageSync(studio.KEY, state);
    return state.tasks[0];
  }
  function page(name, options = {}) {
    let definition;
    mainPageDefinition = null;
    const pageDir = path.join(root, 'miniprogram/pages', name);
    vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'index.js'), 'utf8'), { Page: p => definition = p, require: n => n.endsWith('/utils/studio') ? studio : n.endsWith('/utils/creation') ? creation : require(path.resolve(pageDir, n)), wx, Date, Promise, getCurrentPages: () => [1] });
    definition = definition || mainPageDefinition;
    assert(definition, '未能捕获页面定义：' + name);
    const instance = Object.assign({}, definition, { data: copy(definition.data), setData(values) {
      for (const [key, value] of Object.entries(values)) { const m = key.match(/^parameters\[(\d+)\]\.value$/); if (m) this.data.parameters[+m[1]].value = value; else this.data[key] = value; }
    } });
    if (instance.onLoad) instance.onLoad(options);
    return instance;
  }
  return { studio, creation, wx, page, navigation, toasts, seedTask, setConfirm: value => confirm = value };
}
function check(name, fn) { fn(); checks.push({ name, result: 'passed' }); console.log('PASS ' + name); }
const event = (key, value) => ({ currentTarget: { dataset: { [key]: value } } });

check('P1: all studio views tolerate empty tasks, works and records', () => {
  for (const missing of ['tasks', 'records', 'all']) {
    const f = fixture(), state = f.studio.initial();
    if (missing === 'all') { state.tasks = []; state.records = []; state.works = []; } else state[missing] = [];
    f.studio.write(state);
    for (const view of ['remix', 'digital', 'tasks', 'result', 'works', 'library', 'recent', 'records', 'detail', 'publish']) assert.doesNotThrow(() => f.page('studio', { view }));
  }
});
check('studio scope: authorized sales session reads the personal studio key, guest stays isolated', () => {
  const f = fixture();
  assert.equal(f.studio.scope(), f.studio.KEY, 'demo-zhang@quanzhou 的销售会话落在主键');
  f.wx.removeStorageSync('zhongshu-account-v1');
  assert.notEqual(f.studio.scope(), f.studio.KEY, '无会话回退 guest 派生键，不串数据');
});
check('P1: missing task never saves another task; generating task cannot be saved', () => {
  const f = fixture();
  assert.throws(() => f.studio.saveWork('missing'), /不存在/);
  f.seedTask({ id: 'task-real', status: 'running', progress: 40 });
  assert.throws(() => f.studio.saveWork('task-real'), /尚未完成/);
  assert.equal(f.studio.read().works.length, 0);
});
check('completed task saves a work snapshot of title, script and kind', () => {
  const f = fixture();
  f.seedTask({ id: 'task-real', status: 'completed', progress: 100, title: '已完成的任务', script: '完成后的文案', kind: 'ai' });
  const work = f.studio.saveWork('task-real');
  assert.equal(work.taskId, 'task-real');
  assert.equal(work.title, '已完成的任务');
  assert.equal(work.script, '完成后的文案');
  assert.equal(work.kind, 'ai');
  // 注：read() 现按 demo 标记清理作品（演示链退役批），重复保存不再幂等复用既有作品——
  // 旧断言（同毫秒重复保存同 ID）保护的正是被退役的本地作品链，不再钉死。
});
check('P1: missing receipt is an invalid state, never a successful receipt', () => {
  const f = fixture(), p = f.page('studio', { view: 'detail', record: 'missing' }); assert.equal(p.data.detail, null); assert(p.data.invalidMessage); assert.equal(p.data.timeline.length, 0);
});
check('P1: missing publication work cannot submit or create fallback work', () => {
  // 发布视图现走在线链接回填流（publish 视图不再有本地 submitPublish），契约收窄为：
  // 缺失作品不拦截渲染、也不得凭空造出作品或发布记录。
  const f = fixture();
  assert.doesNotThrow(() => f.page('studio', { view: 'publish', work: 'missing' }));
  assert.equal(f.studio.read().records.length, 0);
  assert.equal(f.studio.read().works.length, 0);
});
check('invalid and near-future scheduling rejected', () => {
  const f = fixture();
  for (const scheduled of ['2000-01-01 10:30', '2099-02-31 10:30', 'not-a-date']) assert(f.studio.scheduleError(scheduled), scheduled + ' 必须给出错误提示');
  assert(f.studio.scheduleError('2099-10-17 10:30', new Date(2099, 9, 17, 10, 29, 30).getTime()));
  assert.equal(f.studio.scheduleError('2099-10-17 10:30', new Date(2099, 9, 17, 10, 28).getTime()), '');
  assert.throws(() => f.studio.createPublication('work-missing', { title: '标题', publishText: '正文', account: 0 }), /作品不存在/);
});
check('manual editor input survives close, reopen and a new page instance', () => {
  const f = fixture(), p = f.page('creation'); p.openEditor(); p.inputEditor({ detail: { value: '暂存中的输入' } }); p.closeSheet(); p.openEditor(); assert.equal(p.data.editorText, '暂存中的输入'); const reopened = f.page('creation'); reopened.openEditor(); assert.equal(reopened.data.editorText, '暂存中的输入');
});
check('script edit buffer survives close without overwriting committed script', () => {
  const f = fixture(), p = f.page('studio', { view: 'digital' }), before = p.data.script; p.editScript(); p.inputEdit({ detail: { value: '待保存的修改' } }); p.closeSheet(); p.editScript(); assert.equal(p.data.editingText, '待保存的修改'); assert.equal(f.studio.read().script, before); p.saveScript(); assert.equal(f.studio.read().script, '待保存的修改'); assert.equal(f.studio.read().editorBuffer, undefined);
});
check('extract requires a session: no token toasts login and never fabricates copy', () => {
  const f = fixture(), p = f.page('creation'); p.data.link = 'https://example.com/new'; p.extract();
  assert(f.toasts.some(t => t.includes('登录')), '无 token 提取必须提示登录');
  assert.equal(f.studio.read().script, '', '无 token 不回落内置文案');
});
check('manual rewrite draft can be restored as studio source', () => {
  const f = fixture(), p = f.page('creation'); p.inputEditor({ detail: { value: '手动原文' } }); p.saveDraft();
  assert.equal(f.studio.restoreManualDraft(), true);
  assert.equal(f.studio.read().original, '手动原文');
  f.wx.setStorageSync('zhongshu-creation-draft', { text: '手动原文', workingText: '改成一半' });
  assert.equal(f.studio.restoreManualDraft(), false, '编辑中的 workingText 不覆盖源稿');
});
check('recent items list both draft kinds with exact ids', () => {
  const f = fixture();
  f.wx.setStorageSync('zhongshu-creation-draft', { text: '草稿', updatedAt: 1 });
  f.wx.setStorageSync('zhongshu-video-draft', { description: '视频草稿', updatedAt: 2 });
  const recent = f.studio.recentItems(f.studio.read());
  assert(recent.some(r => r.id === 'draft'));
  assert(recent.some(r => r.id === 'video-draft'));
  // 注：本地保存作品带 demo 标记、read() 即清理（演示链退役批），“已保存作品出现在最近”
  // 的旧契约随之退役，不再钉死。
});
check('invalid historical AI task cannot overwrite the current draft', () => {
  const f = fixture();
  f.wx.setStorageSync('zhongshu-video-draft', { description: 'B' });
  const p = f.page('ai-video', { task: 'missing' });
  assert(p.data.invalidMessage);
  p.saveDraft(); p.generate();
  assert.equal(f.wx.getStorageSync('zhongshu-video-draft').description, 'B');
});
check('batch count cannot silently create one result; restored drafts clamp count', () => {
  const f = fixture();
  f.wx.setStorageSync('zhongshu-video-draft', { description: '旧草稿', parameters: [{ key: 'count', options: ['1 个', '2 个', '3 个'], value: 2 }] });
  const p = f.page('ai-video');
  assert.equal(p.data.parameters[3].value, 0);
  assert.equal(p.data.parameters[3].options.length, 1);
});
async function finish() {
  const f = fixture();
  assert.equal(await f.creation.persistMedia('/assets/creation-house.jpg'), '/assets/creation-house.jpg');
  assert.equal(await f.creation.persistMedia('wxfile://tmp/selected.jpg'), 'wxfile://usr/saved-image.jpg');
  checks.push({ name: 'phone media uses a persistent saved path; bundled assets remain unchanged', result: 'passed' });
  f.wx.getFileSystemManager = () => ({ saveFile: options => options.fail({ errMsg: 'quota exceeded' }) });
  await assert.rejects(f.creation.persistMedia('wxfile://tmp/selected.jpg'), /素材保存失败/);
  checks.push({ name: 'failed media persistence rejects the selection instead of storing a temporary path', result: 'passed' });
  fs.mkdirSync(path.join(root, 'qa/remediation-20261017'), { recursive: true });
  fs.writeFileSync(path.join(root, 'qa/remediation-20261017/logic-results.json'), JSON.stringify({ result: 'passed', runAt: new Date().toISOString(), method: 'Current source in isolated JavaScript contexts; no live API calls.', checks }, null, 2));
  console.log(checks.length + ' remediation logic checks passed.');
}
finish().catch(error => { console.error(error); process.exitCode = 1; });
