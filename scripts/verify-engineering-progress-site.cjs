require('./review-pr532-third-round.cjs');

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

function loadSiteRecord(currentApiPost) {
  const source = readFileSync(join(__dirname, '../miniprogram/pages/build/record/site-record.js'), 'utf8');
  const module = { exports: {} };
  runInNewContext(source, { module, require: () => ({ currentApiPost }) });
  return module.exports;
}

test('cold restart looks up the original committed photo by key and never submits it again', async () => {
  const storage = new Map(), records = new Map();
  let post = '11', photo = 100;
  const http = {
    token: () => 'fixture-only-token', currentPostId: () => post, currentUserId: () => '1',
    tenantId: () => '3', sessionGeneration: () => 1, readStorage: k => storage.get(k),
    writeStorage: (k, v) => storage.set(k, v), removeStorage: k => storage.delete(k)
  };
  const boot = () => loadSiteRecord(() => ({ orgId: '2', postId: post, roleCode: 'engineer' }));
  let app = boot(), reads = 0, writes = 0, sentKey;
  function screen(nodeId = '5') {
    return {
      id: '20', nodeId, __identity: post + ':1',
      data: { view: 'node', node: { id: nodeId }, own: true, actions: [{ action: 'site' }],
        fields: [], form: {}, fileNames: {} },
      setData(d) { Object.assign(this.data, d); },
      fail(err) { throw Error(err); },
      async refreshOnline() {
        const data = { ...this.data, actions: [{ action: 'site' }], siteRecords: [...records.values()] };
        app.reconcile(this, data, { id: '20' }, http);
        this.setData(data);
      }
    };
  }
  const input = { note: '合成现场说明', date: '2026-12-06', file: { name: 'fixture.png', path: 'fixture.png' } };
  const api = {
    uploadVoucher: async () => String(++photo),
    site: {
      async create(id, nodeId, note, assets, date, key) {
        assert.equal(id, '20');
        writes++;
        sentKey = key;
        const row = { id: String(600 + records.size), nodeId, note, occurredAt: date, fileAssetIds: JSON.stringify(assets) };
        records.set(key, row);
        if (writes === 1) throw { code: 503 };
        return { records: { createdId: row.id, records: [...records.values()] } };
      },
      async receipt(id, node, key) {
        assert.equal(id, '20');
        assert.equal(node, '5');
        assert.equal(key, sentKey);
        reads++;
        return reads === 1 ? { state: 'NO_RECEIPT' } : { state: 'SAVED', recordId: '600' };
      }
    }
  };
  let p = screen();
  app.enter(p, http);
  await app.begin(p, http, api, input, p.data.node);
  assert.deepEqual([...storage.values()], [sentKey]);
  app = boot();
  post = '19';
  let other = screen();
  app.enter(other, http);
  await other.refreshOnline();
  assert.equal(other.data.siteCanRetry, false);
  post = '11';
  other = screen('6');
  app.enter(other, http);
  await other.refreshOnline();
  assert.equal(other.data.siteCanRetry, false);
  p = screen();
  app.enter(p, http);
  await p.refreshOnline();
  assert.equal(p.data.siteCanRetry, true);
  assert.equal(p.data.actions.length, 0);
  await app.retry(p, http, api);
  assert.equal(p.data.siteCanRetry, true);
  assert.equal(p.data.siteCanSetAside, true);
  assert.equal(writes, 1);
  await app.retry(p, http, api);
  assert.equal(p.data.siteCanRetry, false);
  assert.equal(p.data.actions[0].action, 'site');
  assert.equal(storage.size, 0);
  assert.equal(records.size, 1);
  await app.begin(p, http, api, input, p.data.node);
  assert.equal(writes, 2);
  assert.equal(records.size, 2);
  assert.equal(storage.size, 0);
  assert.notEqual([...records.values()][0].fileAssetIds, [...records.values()][1].fileAssetIds);
});

async function deferredColdReceipt() {
  const key = 'eng-site-1796565361000-187';
  const slot = 'eng-site-receipt-v1:3:2:1:11:20:5';
  const storage = new Map([[slot, key]]);
  let post = '11', generation = 1;
  const http = {
    token: () => 'fixture-only-token', currentPostId: () => post, currentUserId: () => '1',
    tenantId: () => '3', sessionGeneration: () => generation, readStorage: name => storage.get(name),
    removeStorage: name => storage.delete(name)
  };
  const app = loadSiteRecord(() => ({ orgId: '2', postId: post, roleCode: 'engineer' }));
  const reads = [];
  const response = Promise.withResolvers();
  const api = { site: {
    receipt(...args) { reads.push(args); return response.promise; },
    create() { assert.fail('cold receipt lookup must never POST'); }
  } };
  async function open(nodeId = '5') {
    const page = {
      id: '20', nodeId, __identity: `${post}:${generation}`,
      refreshes: 0,
      data: { view: 'node', node: { id: nodeId } },
      setData(data) {
        assert.ok(!this.__disposed, 'receipt updated an unloaded page');
        Object.assign(this.data, data);
      },
      async refreshOnline() {
        this.refreshes++;
        const data = { ...this.data, own: true, busy: false, error: '', actions: [{ action: 'site' }],
          fields: [], form: {}, fileNames: {},
          siteRecords: nodeId === '5' ? [{ id: '601', node_id: '5' }, { id: '600', node_id: '5' }] : [] };
        app.enter(this, http);
        app.reconcile(this, data, { id: '20' }, http);
        this.setData(data);
      }
    };
    await page.refreshOnline();
    return page;
  }
  const original = await open();
  assert.equal(original.data.siteCanRetry, true);
  const lookup = app.retry(original, http, api);
  assert.equal(original.data.busy, true);
  assert.deepEqual(reads, [['20', '5', key]]);
  original.__disposed = true;
  app.hide(original, http);
  return {
    open, response, lookup, reads, storage, slot, key,
    switchPost(postId) { post = postId; generation++; },
    retry(page) { return app.retry(page, http, api); }
  };
}

test('a saved cold receipt refreshes the reopened node and releases its save lock', async () => {
  const f = await deferredColdReceipt();
  const resumed = await f.open();
  assert.equal(resumed.data.busy, true);
  await f.retry(resumed);
  f.response.resolve({ state: 'SAVED', recordId: '600' });
  await f.lookup;
  assert.equal(resumed.data.busy, false);
  assert.equal(resumed.data.siteSaveState, '');
  assert.equal(resumed.data.actions[0].action, 'site');
  assert.equal(f.storage.size, 0);
  assert.equal(resumed.refreshes, 2);
  assert.equal(f.reads.length, 1);
});

for (const [description, settle, canSetAside] of [
  ['no receipt yet', response => response.resolve({ state: 'NO_RECEIPT' }), true],
  ['a network error', response => response.reject({ code: -1 }), false],
  ['an older server returning 404', response => response.reject({ code: 404 }), true]
]) {
  test(`the reopened node enables recovery after ${description}`, async () => {
    const f = await deferredColdReceipt();
    const resumed = await f.open();
    assert.equal(resumed.data.busy, true);
    settle(f.response);
    await f.lookup;
    assert.equal(resumed.data.busy, false);
    assert.equal(resumed.data.siteSaveState, 'unknown');
    assert.equal(resumed.data.siteCanRetry, true);
    assert.equal(resumed.data.siteCanSetAside, canSetAside);
    assert.match(resumed.data.error, /暂时/);
    assert.equal(f.storage.get(f.slot), f.key);
    assert.equal(f.reads.length, 1);
  });
}

test('a cold reply for another node stays with its original node until that node is reopened', async () => {
  const f = await deferredColdReceipt();
  const other = await f.open('6');
  f.response.resolve({ state: 'SAVED', recordId: '600' });
  await f.lookup;
  assert.equal(other.data.siteSaveState, '');
  assert.equal(other.data.actions[0].action, 'site');
  assert.deepEqual(other.data.siteRecords, []);
  assert.equal(other.refreshes, 1);
  assert.equal(f.storage.get(f.slot), f.key);

  const original = await f.open();
  assert.equal(original.data.siteSaveState, '');
  assert.equal(original.data.actions[0].action, 'site');
  assert.equal(f.storage.size, 0);
  assert.equal(f.reads.length, 1);
});

test('a switched post neither receives the cold reply nor clears the original post marker', async () => {
  const f = await deferredColdReceipt();
  f.switchPost('19');
  const other = await f.open();
  f.response.resolve({ state: 'SAVED', recordId: '600' });
  await f.lookup;
  assert.equal(other.refreshes, 1);
  assert.equal(other.data.error, '');
  assert.equal(other.data.siteCanRetry, false);
  assert.equal(f.storage.get(f.slot), f.key);

  f.switchPost('11');
  const original = await f.open();
  assert.equal(original.data.siteSaveState, 'unknown');
  assert.equal(original.data.siteCanRetry, true);
  assert.equal(f.reads.length, 1);
});

test('returning to the original post before completion restores retry without using the old session reply', async () => {
  const f = await deferredColdReceipt();
  f.switchPost('19');
  f.switchPost('11');
  const resumed = await f.open();
  assert.equal(resumed.data.busy, true);
  f.response.resolve({ state: 'SAVED', recordId: '600' });
  await f.lookup;
  assert.equal(resumed.data.busy, false);
  assert.equal(resumed.data.siteCanRetry, true);
  assert.equal(resumed.refreshes, 1);
  assert.equal(f.storage.get(f.slot), f.key);
  assert.equal(f.reads.length, 1);
});

for (const restart of [false, true]) test(
  '不关联节点的现场记录在同工程换到下一节点后能核对原回执（'+(restart?'重启':'同会话')+'）',
  async () => {
    const storage = new Map();
    let post = '11', writes = 0, reads = 0, sentKey, showOriginal = false;
    const http = {
      token: () => 'fixture-only-token', currentPostId: () => post, currentUserId: () => '1',
      tenantId: () => '3', sessionGeneration: () => 1, readStorage: k => storage.get(k),
      writeStorage: (k, v) => storage.set(k, v), removeStorage: k => storage.delete(k)
    };
    const boot = () => loadSiteRecord(() => ({orgId: '2', postId: post, roleCode: 'engineer'}));
    let app = boot();
    function screen(nodeId, id = '20', own = true) {
      return {
        id, nodeId, __identity: post + ':1',
        data: {view: 'node', node: {id: nodeId}, own, siteNodeOptional: true, actions: [{action:'site'}],
          fields: [], form: {}, fileNames: {}},
        setData(data) { Object.assign(this.data, data); },
        fail(message) { throw Error(message); },
        async refreshOnline() {
          const rows = showOriginal ? [
            {id:'35', nodeId:'', note:'项目现场原记录', completion:false},
            {id:'36', nodeId:'6', note:'另一条节点记录', completion:false}
          ] : [];
          const data = {...this.data, actions:own ? [{action:'site'}] : [], siteRecords: rows};
          app.reconcile(this, data, {id}, http);
          this.setData(data);
        }
      };
    }
    const form = {siteNodeId:'', note:'项目现场原记录', date:'2026-12-10',
      file:{name:'fixture.png', path:'fixture.png'}};
    const api = {
      uploadVoucher: async () => '77',
      site: {
        async create(id, node, note, assets, date, key) {
          assert.equal(id, '20');
          assert.equal(node, null);
          assert.equal(note, form.note);
          writes++;
          if (sentKey) assert.equal(key, sentKey);
          sentKey = key;
          throw {code:503};
        },
        async receipt(id, node, key) {
          assert.equal(id, '20');
          assert.equal(node, null);
          assert.equal(key, sentKey);
          reads++;
          showOriginal = true;
          return {state:'SAVED',recordId:'35'};
        }
      }
    };
    const previous = screen('5');
    app.enter(previous,http);
    await app.begin(previous,http,api,form,previous.data.node);
    assert.deepEqual([...storage.values()],[sentKey]);
    app.hide(previous,http);
    if (restart) app = boot();
    post = '19';
    const otherPost = screen('6');
    app.enter(otherPost,http);
    await otherPost.refreshOnline();
    assert.equal(otherPost.data.siteCanRetry,false);
    post = '11';
    const otherProject = screen('6','21');
    app.enter(otherProject,http);
    await otherProject.refreshOnline();
    assert.equal(otherProject.data.siteCanRetry,false);
    const reopened = screen('6');
    app.enter(reopened,http);
    await reopened.refreshOnline();
    assert.equal(reopened.data.siteCanRetry,true);
    assert.equal(reopened.data.actions.length,0);
    if (restart) {
      await app.retry(reopened,http,api);
      assert.equal(reads,1);
      assert.equal(writes,1);
      assert.equal(reopened.data.siteRecords.find(row=>row.id==='35').nodeId,'');
      assert.equal(storage.size,0);
    } else {
      // 原会话有完整原请求，手动试同一幂等键；绝不生成第二个键。
      await app.retry(reopened,http,api);
      assert.equal(writes,2);
      assert.deepEqual([...storage.values()],[sentKey]);
    }
  });
