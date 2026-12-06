require('./review-pr532-third-round.cjs');

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

test('cold restart looks up the original committed photo by key and never submits it again', async () => {
  const source = readFileSync(join(__dirname, '../miniprogram/pages/build/record/site-record.js'), 'utf8');
  const storage = new Map(), records = new Map();
  let post = '11', photo = 100;
  const http = {
    token: () => 'fixture-only-token', currentPostId: () => post, currentUserId: () => '1',
    tenantId: () => '3', sessionGeneration: () => 1, readStorage: k => storage.get(k),
    writeStorage: (k, v) => storage.set(k, v), removeStorage: k => storage.delete(k)
  };
  const boot = () => {
    const module = { exports: {} };
    runInNewContext(source, { module, require: () => ({
      currentApiPost: () => ({ orgId: '2', postId: post, roleCode: 'engineer' })
    }) });
    return module.exports;
  };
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
