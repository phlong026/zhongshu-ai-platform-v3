const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const P = require('../miniprogram/utils/platform-content');
const plain = value => JSON.parse(JSON.stringify(value));
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const input = value => ({ detail: { value } });

// Use the real scoped draft store and API adapter: storage reads are copies, as on WeChat.
function fixture({ submit = async () => ({ taskId: '9007199254740993', status: 'QUEUED' }), poll, personas = [], clones = [] } = {}) {
  let generation = 1, failStorage = false, confirmation = true;
  const actor={tenantId:'1',orgId:'org-1',userId:'user-1',postId:'one',roleCode:'sales'},modals=[];
  const storage = new Map(), requests = [], polls = [], toasts = [], seq = {};
  const wx = {
    getStorageSync: key => storage.has(key) ? plain(storage.get(key)) : '',
    setStorageSync(key, value) { if (failStorage) throw Error('存储空间不足'); storage.set(key, plain(value)); },
    showToast: value => toasts.push(value.title), redirectTo() {}, nextTick: fn => fn(),
    showModal(value) { modals.push(value.title);value.success({confirm:confirmation}); },
    showLoading() {}, hideLoading() {}, removeStorageSync: key => storage.delete(key)
  };
  const http = {
    token: () => 'token', sessionGeneration: () => generation, tenantId: () => actor.tenantId,currentUserId:()=>actor.userId,currentPostId:()=>actor.postId,
    requestGuard(domain) { const g = generation, n = seq[domain] = (seq[domain] || 0) + 1; return () => generation === g && seq[domain] === n; },
    post(url, body, headers) { requests.push(plain({ url, body, headers })); return submit(body, headers['Idempotency-Key']); }
  };
  const studioModule = { exports: {} }, apiModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/utils/studio'), 'utf8'), {
    module: studioModule, wx,
    require(name) {
      if (name === './runtime-compat') return {};
      if (name === './organization') return { has: () => false };
      if (name === './access') return { context: () => ({ active: false }) };
      if (name === './storage-keys') return { studio: 'studio', account: 'account', management: 'management' };
      if (name === './clone') return plain;
      if (name === '../api/http') return http;
      if (name === '../api/auth') return { currentApiPost: () => ({ ...actor }) };
      if (name === '../config/env') return require('../miniprogram/config/env');
      throw Error(name);
    }
  });
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/api/franchise/content'), 'utf8'), {
    module: apiModule, require: name => { assert.equal(name, '../http'); return http; }
  });
  const studio = studioModule.exports, api = { ...apiModule.exports, personas: { page: async () => personas }, clones: { ...apiModule.exports.clones, list: async () => clones } };
  const utility = { ...P, api, pollTask(id) { polls.push(id); return poll ? poll(id) : Promise.resolve({ id, status: 'SUCCEEDED', result: { text: '优化后的稿件' } }); } };
  studio.write({ ...studio.read(), original: '建房原文', script: '已有二创稿', scriptEdited: true });
  wx.setStorageSync(studio.scopedKey('creation-draft'), { text: '建房原文', rewrittenText: '已有二创稿' });
  function page(options = { view: 'remix' }) {
    let value;
    vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/studio/index'), 'utf8'), {
      Page: item => { value = item; }, wx,
      require(name) {
        if (name === '../../utils/studio') return studio;
        if (name === '../../utils/content-attempt') return require('../miniprogram/utils/content-attempt');
        if (name === '../../utils/platform-content') return utility;
        if (name === '../../api/http') return http;
        if (name === '../../api/auth') return { currentApiPost: () => ({ ...actor }) };
        if (name === '../../api/franchise/crm') return { leads: { capture: async () => ({ result: 'CREATED', customerId: 'customer-1' }) } };
        if (name === '../../utils/storage-keys') return { creationDraft: 'creation-draft' };
        if (name === '../../utils/creation-keyboard') return { open() {}, close() {}, stop() {} };
        if (name === '../../utils/creation-text-resize' || name === './material-library') return { data: {}, handlers: {} };
        if (name === './content-task-result' || name === './task-display') return {};
        throw Error(name);
      }
    });
    value.data = plain(value.data);
    value.setData = patch => Object.assign(value.data, patch);
    value.onLoad(options);
    return value;
  }
  return { page, studio, wx, storage, requests, polls, toasts, modals, confirm: value => {confirmation=value;},
    identity: fields => {Object.assign(actor,fields);generation++;},
    failStorage: value => { failStorage = value; },
    changeSession: () => { generation++; }, changePost: () => { actor.postId = 'two'; generation++; }
  };
}

test('ten optimization taps create one paid operation; success saves text/history and releases its key', async () => {
  const pending = deferred(), f = fixture({ submit: () => pending.promise }), page = f.page();
  page.openOptimization();
  const run = page.optimizeScript();
  for (let i = 0; i < 9; i++) page.optimizeScript();
  page.regenerate();
  assert.equal(f.requests.length, 1);
  assert.equal(page.data.optimizing, true);
  const saved = f.studio.read().optimizationAttempt;
  assert.equal(saved.key, f.requests[0].headers['Idempotency-Key']);
  assert.deepEqual(plain(saved.payload), { sourceText: '已有二创稿', requirement: '口语自然' });
  pending.resolve({ taskId: '9007199254740993', status: 'QUEUED' });
  await run;
  const state = f.studio.read();
  assert.equal(state.script, '优化后的稿件');
  assert.equal(page.data.scriptAi, true);
  assert.equal(f.page({ view: 'digital' }).data.scriptAi, true);
  assert.equal(f.wx.getStorageSync(f.studio.scopedKey('creation-draft')).scriptAi, true);
  assert.equal(state.optimizationAttempt, undefined);
  assert.equal(state.copyOptimizations.length, 1);
  assert.equal(state.copyOptimizations[0].taskId, '9007199254740993');
  assert.equal(f.wx.getStorageSync(f.studio.scopedKey('creation-draft')).rewrittenText, state.script);
  assert.equal(page.data.scriptLength, state.script.length);
  assert.equal(page.data.optimizing, false);
  assert.equal(page.data.optimizationRetry, false);
  page.editScript(); page.inputEdit(input('弹窗编辑稿')); page.saveScript();
  assert.equal(page.data.scriptAiEdited, true);
  assert.equal(f.wx.getStorageSync(f.studio.scopedKey('creation-draft')).scriptAiEdited, true);
  page.openOptimization(); await page.optimizeScript();
  assert.equal(page.data.scriptAiEdited, false);
  assert.notEqual(f.requests[1].headers['Idempotency-Key'], saved.key);
});

test('lost create response survives unload; retry keeps exact body/key despite edits and blocks regenerate', async () => {
  let submitted = 0;
  const f = fixture({ submit: async () => { if (++submitted === 1) throw { code: -1, message: '网络异常' }; return { taskId: 'accepted-before-disconnect', status: 'RUNNING' }; } });
  const first = f.page(); first.openOptimization(); await first.optimizeScript(); first.onUnload();
  const page = f.page();
  assert.equal(page.data.optimizationRetry, true);
  page.editScript(); page.inputEdit(input('用户的新稿件')); page.saveScript();
  page.openOptimization(); page.inputOptimization({ currentTarget: { dataset: { value: '精简表达' } } });
  page.regenerate(); await flush();
  assert.equal(f.requests.length, 1);
  await page.optimizeScript();
  assert.deepEqual(f.requests[1], f.requests[0]);
  assert.deepEqual(f.polls, ['accepted-before-disconnect']);
  assert.equal(f.studio.read().script, '用户的新稿件');
  assert.equal(page.data.scriptAi, false);
  assert.equal(f.studio.read().copyOptimizations[0].after, '优化后的稿件');
  assert.equal(f.studio.read().optimizationAttempt, undefined);
});

test('known task survives polling failure and re-entry; retry polls it without another POST', async () => {
  let count = 0;
  const f = fixture({ poll: async id => { if (++count === 1) throw { code: -1, message: '网络异常' }; return { id, status: 'SUCCEEDED', result: { text: '原任务的结果' } }; } });
  const first = f.page(); first.openOptimization(); await first.optimizeScript();
  assert.equal(f.studio.read().optimizationAttempt.taskId, '9007199254740993');
  first.onUnload();
  const next = f.page(); next.openOptimization(); await next.optimizeScript();
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.polls, ['9007199254740993', '9007199254740993']);
  assert.equal(f.studio.read().script, '原任务的结果');
});

for (const [label, edit] of [
  ['inline edit', p => { p.inputRewrittenScript(input('原位修改后的稿件')); }],
  ['saved edit reverted to the original text', p => { p.editScript(); p.inputEdit(input('临时修改')); p.inputEdit(input('已有二创稿')); p.saveScript(); }],
  ['unsaved editor buffer', p => { p.editScript(); p.inputEdit(input('还没保存的改稿')); }],
  ['new source', p => { p.inputOriginal(input('另一篇原文')); }]
]) test('late optimization cannot overwrite ' + label, async () => {
  const pending = deferred(), f = fixture({ poll: () => pending.promise }), page = f.page();
  page.openOptimization(); const run = page.optimizeScript(); await flush();
  const beforeRevision = f.studio.read().copyRevision;
  edit(page);
  const edited = plain(f.studio.read()), draft = f.wx.getStorageSync(f.studio.scopedKey('creation-draft'));
  assert.ok(edited.copyRevision > beforeRevision);
  pending.resolve({ status: 'SUCCEEDED', result: { text: '迟到优化稿' } }); await run;
  const after = f.studio.read();
  assert.equal(after.original, edited.original); assert.equal(after.script, edited.script);
  assert.deepEqual(after.editorBuffer, edited.editorBuffer);
  assert.deepEqual(f.wx.getStorageSync(f.studio.scopedKey('creation-draft')), draft);
  assert.equal(after.copyOptimizations[0].after, '迟到优化稿');
  assert.equal(after.copyOptimizations[0].applied, false);
  if (edited.editorBuffer) assert.equal(page.data.sheet, 'editor');
});

for (const leave of ['onHide', 'onUnload']) test(leave + ' ignores the old create response; re-entry resumes the original operation', async () => {
  const oldResponse = deferred(); let count = 0;
  const f = fixture({ submit: () => ++count === 1 ? oldResponse.promise : Promise.resolve({ taskId: 'same-task', status: 'QUEUED' }) });
  const first = f.page(); first.openOptimization(); const run = first.optimizeScript();
  first[leave]();
  const next = leave === 'onHide' ? first : f.page(); if (leave === 'onHide') next.onShow();
  next.openOptimization(); await next.optimizeScript();
  oldResponse.resolve({ taskId: 'same-task', status: 'QUEUED' }); await run;
  assert.deepEqual(f.requests[1], f.requests[0]);
  assert.deepEqual(f.polls, ['same-task']);
  assert.equal(f.studio.read().copyOptimizations.length, 1);
  assert.equal(f.toasts.filter(t => t === '文案优化已完成').length, 1);
});

test('leaving during polling cancels it and retains the task for recovery', async () => {
  const pending = deferred(); let cancelled = 0;
  pending.promise.cancel = () => { cancelled++; pending.reject({ cancelled: true }); };
  const f = fixture({ poll: () => pending.promise }), page = f.page();
  page.openOptimization(); const run = page.optimizeScript(); await flush();
  page.onHide(); await run;
  assert.equal(cancelled, 1);
  assert.equal(page.data.optimizing, false);
  assert.equal(f.studio.read().optimizationAttempt.taskId, '9007199254740993');
  assert.deepEqual(f.toasts, []);
});

for (const change of ['changeSession', 'changePost']) test(change + ' makes late results silent and prevents writes', async () => {
  const pending = deferred(), f = fixture({ poll: () => pending.promise }), page = f.page();
  page.openOptimization(); const run = page.optimizeScript(); await flush();
  const before = plain(Array.from(f.storage));
  f[change](); pending.resolve({ status: 'SUCCEEDED', result: { text: '旧会话结果' } }); await run; await flush();
  assert.deepEqual(plain(Array.from(f.storage)), before);
  assert.deepEqual(f.toasts, []);
  assert.equal(page.data.script, '已有二创稿');
});

test('definite input rejection allows a new operation; unknown failures retain the same operation', async () => {
  let count = 0;
  const f = fixture({ submit: async () => { throw ++count === 1 ? { code: 1114000001, message: '提交内容不合法' } : { code: 500, message: '暂时不可用' }; } });
  const page = f.page(); page.openOptimization(); await page.optimizeScript();
  assert.equal(f.studio.read().optimizationAttempt, undefined);
  page.openOptimization(); await page.optimizeScript();
  assert.notEqual(f.requests[0].headers['Idempotency-Key'], f.requests[1].headers['Idempotency-Key']);
  await page.optimizeScript();
  assert.deepEqual(f.requests[1], f.requests[2]);
  assert.equal(page.data.optimizationRetry, true);
});

for (const saveRetryable of [false, true]) test('terminal failure ' + (saveRetryable ? 'of result saving keeps the original task' : 'of generation releases the attempt'), async () => {
  const f = fixture({ poll: async id => ({ id, status: 'FAILED', saveRetryable, generationStatus: saveRetryable ? 'SUCCEEDED' : 'FAILED', failedReason: '测试失败' }) });
  const page = f.page(); page.openOptimization(); await page.optimizeScript();
  assert.equal(!!f.studio.read().optimizationAttempt, saveRetryable);
  if (saveRetryable) { await page.optimizeScript(); assert.equal(f.requests.length, 1); }
});

test('a failed durable write blocks the paid HTTP call', async () => {
  const f = fixture(), page = f.page(); await flush(); page.openOptimization(); f.failStorage(true);
  await page.optimizeScript();
  assert.equal(f.requests.length, 0);
  assert.equal(page.data.optimizing, false);
  assert.match(page.data.operationError, /存储|保存/);
});

test('rewrite in progress blocks optimization and WXML disables both entry and submit controls', async () => {
  const f = fixture(), page = f.page(); page.data.rewriting = true; page.optimizeScript();
  assert.equal(f.requests.length, 0);
  const source = fs.readFileSync(require.resolve('../miniprogram/pages/studio/index').replace(/\.js$/, '.wxml'), 'utf8');
  assert.match(source, /copy-optimize"[^>]*disabled="\{\{[^}]*optimizing/);
  assert.match(source, /rewrite-generate"[^>]*disabled="\{\{[^}]*optimizationRetry/);
  assert.match(source, /sheet-confirm"[^>]*bindtap="optimizeScript"[^>]*loading="\{\{optimizing\}\}"[^>]*disabled="\{\{optimizing/);
});

test('rewrite result is a body-only inline editor, including after clearing its contents', () => {
  const source = fs.readFileSync(require.resolve('../miniprogram/pages/studio/index').replace(/\.js$/, '.wxml'), 'utf8');
  const result = source.slice(source.indexOf('class="creation-card studio-card rewritten-card"'), source.indexOf('class="page-actions studio-bottom-pair"'));
  assert.doesNotMatch(result, /\{\{title\}\}|rewritten-title/);
  assert.match(result, /<textarea[^>]*value="\{\{script\}\}"[^>]*bindinput="inputRewrittenScript"/);
  assert.doesNotMatch(result, /wx:if="\{\{script\}\}"/);
});

test('inline edits save exact paragraphs immediately and reach the actual oral generation request', async () => {
  const f = fixture({ submit: async () => ({ id: 'oral-task' }),
    personas: [{ id: 'person-1', name: '张工' }],
    clones: [{ id: 'avatar-1', kind: 'AVATAR', title: '张工分身', ready: true }, { id: 'voice-1', kind: 'VOICE', title: '张工声音', ready: true }]
  }), page = f.page();
  const body = '先看预算，再定方案。\n\n标题只是作品名称，不该混入口播正文。';
  const revision = f.studio.read().copyRevision;
  page.inputRewrittenScript(input(body));
  assert.equal(page.data.script, body);
  assert.equal(page.data.scriptLength, body.length);
  assert.equal(f.studio.read().script, body);
  assert.equal(f.studio.read().scriptEdited, true);
  assert.ok(f.studio.read().copyRevision > revision);
  assert.equal(f.wx.getStorageSync(f.studio.scopedKey('creation-draft')).rewrittenText, body);
  let destination;
  page.go = view => { destination = view; };
  page.makeDigital();
  assert.equal(destination, 'digital');
  const oral = f.page({ view: 'digital' });
  assert.equal(oral.data.script, body);
  await oral.loadDigitalProfiles('person-1');
  assert.equal(oral.data.avatarCloneId, 'avatar-1');assert.equal(oral.data.voiceCloneId, 'voice-1');
  oral.go = () => {};
  await oral.generateDigital();
  assert.equal(f.requests[0].body.kind, 'digital');
  assert.equal(f.requests[0].body.text, body);
  assert.equal(f.page().data.script, body);
});

test('clearing inline text persists an empty body and lets the user keep editing', () => {
  const f = fixture(), page = f.page();
  page.inputRewrittenScript(input(''));
  assert.equal(f.studio.read().script, '');
  assert.equal(f.wx.getStorageSync(f.studio.scopedKey('creation-draft')).rewrittenText, '');
  assert.equal(f.page().data.script, '');
  page.makeDigital();
  assert.equal(f.toasts.at(-1), '请先生成二创文案');
  page.inputRewrittenScript(input('重新输入的正文'));
  assert.equal(f.studio.read().script, '重新输入的正文');
});

for (const [label, edit] of [
  ['inline edit', p => p.inputRewrittenScript(input('人工确认的正文'))],
  ['source replacement', p => p.inputOriginal(input('另一份原文'))]
]) test('late regeneration preserves ' + label + ' and retains the generated result in history', async () => {
  const pending = deferred(), f = fixture({ poll: () => pending.promise }), page = f.page();
  const run = page.regenerate();
  await flush();
  edit(page);
  const edited = plain(f.studio.read());
  pending.resolve({ status: 'SUCCEEDED', result: { text: '迟到的二创结果' } });
  await run;
  await flush();
  const state = f.studio.read();
  assert.equal(state.script, edited.script);
  assert.equal(state.original, edited.original);
  assert.equal(state.rewriteHistory.at(-1).script, '迟到的二创结果');
  assert.equal(state.rewriteHistory.at(-1).applied, false);
  assert.equal(page.data.scriptAi, false);
  assert.equal(page.data.rewriting, false);
});

for (const change of ['changeSession', 'changePost']) test('inline edit after ' + change + ' cannot write another session draft', () => {
  const f = fixture(), page = f.page();
  const before = plain(Array.from(f.storage));
  f[change]();
  page.inputRewrittenScript(input('过期输入事件'));
  assert.deepEqual(plain(Array.from(f.storage)), before);
  assert.equal(page.data.script, '已有二创稿');
});

test('generated results drop an explicit first-line title without guessing from the first spoken line', async () => {
  const f = fixture({poll: async () => ({status:'SUCCEEDED',result:{text:'## **标题：**'+'很长的标题'.repeat(60)+'\n\n正文：今天聊建房。\n这是第二句。'}})});
  const p=f.page();
  assert.equal(await p.resolveText(Promise.resolve({text:'标题：模型标题\n正文第一句。'})), '正文第一句。');
  assert.equal(await p.resolveText(Promise.resolve({taskId:'copy-123'})), '今天聊建房。\n这是第二句。');
  assert.equal(await p.resolveText(Promise.resolve({text:'这是一句很长但没有标记的开场白。\n正文不变。'})), '这是一句很长但没有标记的开场白。\n正文不变。');
  await assert.rejects(p.resolveText(Promise.resolve({text:'标题：只有标题'})), /未返回文案/);
});

for (const accepted of [false,true]) test('rewrite loss '+(accepted?'after acceptance':'before acceptance')+' restores the original brief/key only after consent',async()=>{
  const ledger=new Map();
  const f=fixture({ submit:async(body,key)=>{
    if(f.requests.length===1){if(accepted)ledger.set(key,{taskId:'301'});throw{code:503,message:'丢回包'};}
    if(!ledger.has(key))ledger.set(key,{taskId:'301'});return ledger.get(key);
  }});
  const page=f.page();await flush();
  page.inputRequirement(input('原补充要求'));
  await page.regenerate();page.onUnload();
  const next=f.page();await flush();
  assert.equal(next.data.rewritePending,true);assert.equal(f.requests.length,1);
  next.inputOriginal(input('另一篇原文'));next.inputRewrittenScript(input('人工新稿'));
  next.inputRequirement(input('新补充要求'));
  f.confirm(false);await next.regenerate();assert.equal(f.requests.length,1);
  f.confirm(true);await next.regenerate();
  assert.equal(f.requests.length,2);assert.deepEqual(f.requests[1],f.requests[0]);
  assert.equal(ledger.size,1);assert.deepEqual(f.polls,['301']);
  assert.equal(f.studio.read().script,'人工新稿');
  assert.equal(f.studio.read().rewriteHistory.at(-1).applied,false);
  assert.equal(next.data.rewritePending,false);
});

test('rewrite polling failure retains known task ID; reopen and read without another POST',async()=>{
  let polls=0;
  const f=fixture({poll:async id=>{if(++polls===1)throw{code:504,message:'读取超时'};return{id,status:'SUCCEEDED',result:{text:'原二创稿'}};}});
  const first=f.page();await flush();await first.regenerate();first.onUnload();
  const next=f.page();await flush();assert.equal(next.data.rewritePending,true);
  f.confirm(false);await next.regenerate();
  assert.equal(f.requests.length,1);assert.deepEqual(f.polls,['9007199254740993','9007199254740993']);
  assert.equal(f.studio.read().script,'原二创稿');assert.equal(next.data.rewritePending,false);
  assert.equal(next.data.scriptAi, true);
  assert.equal(f.page().data.scriptAi, true);
  next.inputRewrittenScript(input('人工替换的稿件'));
  assert.equal(f.page().data.scriptAi, true);
  assert.equal(f.page().data.scriptAiEdited, true);
  assert.equal(f.wx.getStorageSync(f.studio.scopedKey('creation-draft')).scriptAiEdited, true);
  next.inputRewrittenScript(input(''));
  next.inputRewrittenScript(input('手写稿'));
  assert.equal(f.page().data.scriptAi, false);
  assert.equal(f.wx.getStorageSync(f.studio.scopedKey('creation-draft')).scriptAi, false);
  assert.equal(f.modals.length,0,'known tasks only do read-only recovery');
});

test('expired/inaccessible rewrite receipt is not made into another paid attempt',async()=>{
  const f=fixture({poll:async()=>{throw{code:1114000004,message:'任务不存在'};}});
  const first=f.page();await flush();await first.regenerate();first.onUnload();
  const next=f.page();await flush();await next.regenerate();await next.regenerate();
  assert.equal(f.requests.length,1);assert.equal(next.data.rewritePending,true);
  assert.match(next.data.operationError,/任务中心/);
});

test('different tenant, organization, account and role cannot restore another rewrite attempt',async()=>{
  const f=fixture({submit:async()=>{throw{code:503,message:'丢回包'};}});
  const first=f.page();await flush();await first.regenerate();first.onUnload();
  for(const changes of [{tenantId:'2'},{orgId:'other'},{userId:'other'},{postId:'other'}]){
    f.identity(changes);
    const page=f.page();await flush();assert.equal(page.data.rewritePending,false);assert.equal(f.requests.length,1);
    f.identity({tenantId:'1',orgId:'org-1',userId:'user-1',postId:'one'});
  }
  const page=f.page();await flush();assert.equal(page.data.rewritePending,true);
});

test('storage failure prevents rewrite POST and a game of double-tap cannot create a second intent',async()=>{
  const pending=deferred();let hold=false;const f=fixture({submit:()=>hold?pending.promise:Promise.resolve({taskId:'100'})});
  const page=f.page();await flush();
  f.failStorage(true);await page.regenerate();assert.equal(f.requests.length,0);
  f.failStorage(false);hold=true;const initial=page.regenerate();for(let i=0;i<10;i++)page.regenerate();
  await flush();assert.equal(f.requests.length,1);
  pending.resolve({taskId:'101'});await initial;
  assert.equal(f.requests.length,1);
});


test('an unavailable old receipt keeps the last good draft while explicit generation failure allows a deliberate new intent',async()=>{
  let options={};
  const f=fixture({poll:async id=>({id,status:'FAILED',saveRetryable:options.saveRetryable,failedReason:'明确生成失败'})});
  const p=f.page();await flush();await p.regenerate();
  assert.equal(p.data.rewritePending,false);
  assert.equal(f.studio.read().script,'已有二创稿');
  options={saveRetryable:true};await p.regenerate();
  assert.equal(f.requests.length,2);assert.notEqual(f.requests[0].headers['Idempotency-Key'],f.requests[1].headers['Idempotency-Key']);
  assert.equal(p.data.rewritePending,true);
  await p.regenerate();
  assert.equal(f.requests.length,2);
});

test('closing or changing work scope during user confirmation never replays an unknown rewrite',async()=>{
  for(const leave of ['close','switch']){
    const f=fixture({submit:async()=>{throw{code:503,message:'未确认'};}});
    const page=f.page();await flush();await page.regenerate();
    let modal;f.wx.showModal=value=>{modal=value;};
    const run=page.regenerate();await flush();assert.equal(modal.title,'按原内容重试');
    if(leave==='close')page.onUnload();else f.identity({tenantId:'2'});
    modal.success({confirm:true});await run;
    assert.equal(f.requests.length,1);
  }
});
