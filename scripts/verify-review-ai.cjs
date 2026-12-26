const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const TaskResult = require('../miniprogram/pages/studio/content-task-result');
const read = file => fs.readFileSync(path.join(__dirname, '../miniprogram', file), 'utf8');
const template = read('pages/studio/index.wxml');

function fixture(raw = {}) {
  const storage = new Map([['studio:api:12', raw]]);
  const wx = {
    getStorageSync: key => structuredClone(storage.get(key)),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value))
  };
  const http = { token: () => 'token', sessionGeneration: () => 1 };
  const modules = {
    './runtime-compat': {}, './organization': { has: () => false },
    './access': { context: () => ({ active: false }) },
    './clone': structuredClone, './storage-keys': { studio: 'studio', creationDraft: 'draft' },
    '../config/env': {}, '../api/http': http, '../api/auth': { currentApiPost: () => ({ roleCode: 'sales', postId: '12' }) }
  };
  const module = { exports: {} };
  vm.runInNewContext(read('utils/studio.js'), { wx, module, require: name => modules[name] });
  const studio = module.exports;
  let page;
  const deps = {
    '../../utils/studio': studio, '../../api/http': http, '../../utils/storage-keys': modules['./storage-keys'],
    '../../utils/platform-content': { rowsOf: rows => rows, api: {} }, './content-task-result': TaskResult,
    './material-library': { data: {}, handlers: {} }, '../../utils/creation-text-resize': { data: {}, handlers: {} }
  };
  vm.runInNewContext(read('pages/studio/index.js'), { wx, Page: value => { page = value; }, require: name => deps[name] });
  page.actorScope = studio.scope();
  page.actorSessionGeneration = 1;
  page.setData = patch => Object.assign(page.data, patch);
  page.restoreRewritePending = () => {};
  page.go = () => {};
  page.refreshData();
  return { page, studio, wx };
}

test('only completed copy and playable generated videos are marked', () => {
  const result = { text: '正文', videoUrl: 'https://example.test/source.mp4' };
  const task = { status: 'SUCCEEDED', result, resultUrl: 'https://example.test/output.mp4' };
  for (const kind of ['copy', 'digital', 'ai_video', 'asr', 'link_parse']) {
    const mapped = TaskResult.describe({ ...task, kind });
    assert.equal(mapped.aiGenerated, ['copy', 'digital', 'ai_video'].includes(kind), kind);
    assert.equal(TaskResult.describe({ ...task, kind, status: 'RUNNING' }).aiGenerated, false);
  }
  assert.equal(TaskResult.describe({ ...task, kind: 'copy', result: { text: ' ' } }).aiGenerated, false);
  assert.equal(TaskResult.describe({ ...task, kind: 'digital', resultUrl: '' }).aiGenerated, false);
  assert.match(template, /activeTask\.aiGenerated[^>]*>AI生成<\/text>/);
  assert.match(template, /<video [^>]*id="digital-result"[^>]*><cover-view [^>]*>AI生成<\/cover-view>/);
  assert.doesNotMatch(template, /sourceVideoUrl[^<]*AI生成/);
  const styles = read('pages/studio/index.wxss');
  assert.match(styles, /\.ai-label, \.ai-video-label \{[^}]*color: #fff;[^}]*background: #824019;/);
  assert.match(styles, /\.ai-video-label \{\s*position: absolute;[^}]*top: 16rpx;[^}]*left: 16rpx;/);
});

test('作品列表只标识有生成任务的成片，混合来源的 remix 须打开任务详情核对', () => {
  const { page } = fixture();
  const works = [
    { workId: '1', taskId: '1', kind: 'digital' },
    { workId: '2', taskId: '2', kind: 'ai_video' },
    { workId: '3', taskId: '3', kind: 'remix' },
    { workId: '4', taskId: 0, kind: 'digital' },
    { workId: '5', kind: 'ai_video' },
    { workId: '6', taskId: '6', kind: 'upload' }
  ];
  page.loadList = (kind, request, render) => page.setData(render(works));
  page.syncApiWorks();
  assert.deepEqual(Array.from(page.data.works, row => row.aiGenerated), [true, true, false, false, false, false]);
  assert.match(template, /class="saved-work"[^>]*>\s*<image[^>]*\/><view>[^\n]*item\.aiGenerated[^>]*>AI生成<\/text>/);
});

test('旧稿只认已应用的在线改写或优化，人工稿和未应用结果不标记', () => {
  const script = '我写的文案';
  const row = { online: true, applied: true, script, original: '原文' };
  for (const [state, expected] of [
    [{}, false], [{ rewriteHistory: [row] }, true], [{ rewriteHistory: [{ ...row, applied: false }] }, false],
    [{ rewriteHistory: [{ ...row, online: false }] }, false], [{ copyOptimizations: [{ ...row, after: script }] }, true],
    [{ rewriteHistory: [row], scriptAi: false }, false], [{ rewriteHistory: [row], original: '另一份原文' }, false]
  ]) {
    const { page } = fixture({ original: '原文', script, ...state });
    assert.equal(page.data.scriptAi, expected);
  }
});

test('任务转入编辑器时，改写和转写分别保留真实来源', () => {
  const { page, studio } = fixture();
  for (const kind of ['copy', 'asr']) {
    page.data.activeTask = TaskResult.describe({ kind, status: 'SUCCEEDED', result: { text: '正文' } });
    page.useTextResult();
    page.refreshData();
    assert.equal(page.data.originalAi, kind === 'copy');
    assert.equal(page.data.scriptAi, kind === 'copy');
    assert.equal(studio.read().original, '正文');
    assert.equal(studio.read().script, kind === 'copy' ? '正文' : '');
  }
});

test('二创和口播编辑保留 AI 来源，清空、换原文或切回手动草稿时重置', () => {
  const { page, studio, wx } = fixture({ original: '原文', script: '生成稿', scriptAi: true });
  assert.equal(page.data.scriptAi, true);
  assert.equal(page.data.scriptAiEdited, false);
  page.inputRewrittenScript({ detail: { value: '生成稿，补充一句' } });
  assert.equal(page.data.scriptAi, true);
  assert.equal(page.data.scriptAiEdited, true);
  page.refreshData();
  assert.equal(page.data.scriptAiEdited, true);
  page.inputDigitalScript({ detail: { value: '口播改稿' } });
  assert.equal(page.data.scriptAi, true);
  assert.equal(page.data.scriptAiEdited, true);
  page.inputOriginal({ detail: { value: '另一份原文' } });
  assert.equal(page.data.scriptAi, false);
  assert.equal(page.data.scriptAiEdited, false);
  wx.setStorageSync(studio.scopedKey('draft'), { text: '原文', rewrittenText: '生成稿', scriptAi: true, scriptAiEdited: true });
  assert.ok(studio.restoreManualDraft());
  page.refreshData();
  assert.equal(page.data.scriptAi, true);
  assert.equal(page.data.scriptAiEdited, true);
  assert.equal(page.data.script, '生成稿');
  page.inputRewrittenScript({ detail: { value: '' } });
  page.inputRewrittenScript({ detail: { value: '手写稿' } });
  assert.equal(page.data.scriptAi, false);
  assert.equal(page.data.scriptAiEdited, false);
  wx.setStorageSync(studio.scopedKey('draft'), { text: '人工原文', rewrittenText: '手写稿' });
  assert.ok(studio.restoreManualDraft());
  page.refreshData();
  assert.equal(page.data.scriptAi, false);
  assert.equal(page.data.scriptAiEdited, false);
  assert.equal(template.match(/wx:if="{{scriptAi}}"[^>]*>{{scriptAiEdited\?'AI生成 · 已编辑':'AI生成'}}<\/text>/g)?.length, 2);
  assert.match(template, /wx:if="{{originalAi}}"[^>]*>AI生成<\/text>/);
});

test('口播首次修改标明已编辑，转写后手写口播不继承标识', () => {
  const { page } = fixture({ original: '原文', script: '生成稿', scriptAi: true });
  page.inputDigitalScript({ detail: { value: '生成稿' } });
  assert.equal(page.data.scriptAiEdited, false);
  page.inputDigitalScript({ detail: { value: '口播改稿' } });
  assert.equal(page.data.scriptAiEdited, true);
  page.data.activeTask = TaskResult.describe({ kind: 'asr', status: 'SUCCEEDED', result: { text: '转写' } });
  page.useTextResult();
  page.refreshData();
  page.inputDigitalScript({ detail: { value: '人工口播' } });
  assert.equal(page.data.scriptAi, false);
  assert.equal(page.data.scriptAiEdited, false);
});

test('口播待确认重进时，标识随冻结的文案恢复', () => {
  const { page, studio, wx } = fixture({ original: '新原文', script: '手动稿' });
  const payload = { avatarCloneId: '1', voiceCloneId: '2', text: '冻结的编辑稿', title: '标题' };
  wx.setStorageSync(studio.scopedKey('zs-digital-attempt'), {
    key: 'task', payload, scriptAi: true, scriptAiEdited: true
  });
  page.restoreDigitalAttempt();
  assert.equal(page.data.script, payload.text);
  assert.equal(page.data.scriptAi, true);
  assert.equal(page.data.scriptAiEdited, true);
  assert.equal(studio.read().scriptAiEdited, true);
});

test('设计结果、候选图和记录详情保留现有标识，输入和素材不贴生成标签', () => {
  for (const file of ['ai-design/result', 'ai-design/generating', 'profile/record']) {
    assert.match(read('design-migration/pages/' + file + '.wxml'), /AI ?生成/);
  }
  for (const file of ['ai-video/index', 'creation/index', 'studio/material-library']) {
    assert.doesNotMatch(read('pages/' + file + '.wxml'), /AI ?生成/);
  }
});
