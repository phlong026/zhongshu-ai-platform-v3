const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(
  path.join(__dirname, '../miniprogram/pages/studio/utils/content-upload.js'),
  'utf8'
);

function uploadHarness({
  bytes = 32,
  fileInfo = 'success',
  fileInfoSize = bytes,
  put = 'success',
  abortFails = false
} = {}) {
  const events = [];
  const pending = [];
  const calls = [];
  const api = {
    assets: {
      uploadTicket: async body => {
        events.push('ticket');
        calls.push(['ticket', body]);
        return { assetId: 'asset-101', uploadUrl: '/admin-api/franchise/assets/101/content?token=fixture' };
      },
      complete: async id => {
        events.push('complete');
        calls.push(['complete', id]);
        return { status: 'ACCEPTED' };
      }
    }
  };
  const fileManager = {
    readFile(options) {
      events.push('readFile');
      options.success({ data: new ArrayBuffer(bytes) });
    }
  };
  if (fileInfo === 'success' || fileInfo === 'oversize') {
    fileManager.getFileInfo = options => {
      events.push('getFileInfo');
      options.success({ size: fileInfo === 'oversize' ? fileInfoSize : bytes });
    };
  } else if (fileInfo === 'fail') {
    fileManager.getFileInfo = options => {
      events.push('getFileInfo');
      options.fail(new Error('metadata unavailable'));
    };
  } else if (fileInfo === 'throw') {
    fileManager.getFileInfo = () => {
      events.push('getFileInfo');
      throw Error('metadata API unavailable');
    };
  }
  const context = {
    module: { exports: {} },
    setInterval,
    clearInterval,
    require(name) {
      if (name.includes('/franchise/content')) return api;
      if (name.includes('/http')) {
        return {
          base: () => 'https://platform.example/admin-api',
          token: () => 'private-test-token',
          currentPostId: () => '21',
          tenantId: () => '11'
        };
      }
      return { sha256Hex: () => 'a'.repeat(64) };
    },
    wx: {
      getFileSystemManager: () => fileManager,
      request(options) {
        events.push('put');
        calls.push(['put', options]);
        if (put === 'success') {
          options.success({ statusCode: 200 });
        } else if (put === 'failure') {
          options.success({ statusCode: 500 });
        } else {
          pending.push({
            options,
            abort() {
              events.push('abort');
              if (abortFails) options.fail(Error('request:fail abort'));
            }
          });
          return pending[pending.length - 1];
        }
      }
    }
  };
  vm.runInNewContext(source, context, { filename: 'content-upload.js' });
  return {
    events,
    calls,
    run(alive = () => true, options) {
      return context.module.exports('/local/sample', 'audio/mpeg', alive, options);
    },
    resolvePut(index = 0, statusCode = 200) {
      const request = pending[index];
      assert.ok(request, 'expected a pending PUT request');
      request.options.success({ statusCode });
    },
    pending
  };
}

const tick = () => new Promise(resolve => setImmediate(resolve));
async function waitFor(predicate) {
  for (let i = 0; i < 30; i += 1) {
    if (predicate()) return;
    await tick();
  }
  assert.fail('timed out waiting for upload state');
}

test('metadata failure or unavailable API falls back to readFile without changing the upload contract', async () => {
  for (const fileInfo of ['fail', 'missing', 'throw']) {
    const harness = uploadHarness({ fileInfo });
    assert.equal(await harness.run(), 'asset-101');
    assert.deepEqual(harness.events, fileInfo === 'missing'
      ? ['readFile', 'ticket', 'put', 'complete']
      : ['getFileInfo', 'readFile', 'ticket', 'put', 'complete']);
    assert.equal(harness.calls[0][1].sizeBytes, 32);
    assert.equal(harness.calls[0][1].sha256, 'a'.repeat(64));
    assert.equal(harness.calls[1][1].header.Authorization, 'Bearer private-test-token');
    assert.equal(harness.calls[2][1], 'asset-101');
  }
});

test('metadata preflight rejects oversized input before reading bytes or requesting a ticket', async () => {
  const harness = uploadHarness({
    fileInfo: 'oversize',
    fileInfoSize: 20 * 1024 * 1024 + 1
  });
  await assert.rejects(harness.run(), /素材大小/);
  assert.deepEqual(harness.events, ['getFileInfo']);
  assert.equal(harness.calls.length, 0);
});

test('invalid custom limits fall back to contract limits while positive limits remain enforced', async () => {
  for (const maxBytes of [0, -1, NaN, Infinity, 'invalid']) {
    const harness = uploadHarness();
    assert.equal(await harness.run(() => true, { maxBytes }), 'asset-101');
  }
  const harness = uploadHarness();
  await assert.rejects(harness.run(() => true, { maxBytes: 1 }), /素材大小/);
  assert.deepEqual(harness.events, ['getFileInfo']);
});

test('in-flight cancellation aborts the request and releases the upload slot', async () => {
  const harness = uploadHarness({ put: 'pending', abortFails: true });
  let alive = true;
  const canceled = harness.run(() => alive);
  await waitFor(() => harness.pending.length === 1);
  alive = false;
  await assert.rejects(canceled, error => error && error.cancelled === true);
  assert.ok(harness.events.includes('abort'));
  const retry = harness.run();
  await waitFor(() => harness.pending.length === 2);
  harness.resolvePut(1);
  assert.equal(await retry, 'asset-101');
});

test('the global upload limit serializes requests and releases after success', async () => {
  const harness = uploadHarness({ put: 'pending' });
  const first = harness.run();
  await waitFor(() => harness.events.filter(event => event === 'put').length === 1);
  const second = harness.run();
  await tick();
  assert.equal(harness.events.filter(event => event === 'put').length, 1);
  harness.resolvePut(0);
  assert.equal(await first, 'asset-101');
  await waitFor(() => harness.events.filter(event => event === 'put').length === 2);
  harness.resolvePut(1);
  assert.equal(await second, 'asset-101');
  assert.equal(harness.events.filter(event => event === 'put').length, 2);
});

test('a failed upload releases the slot so a retry can proceed', async () => {
  const harness = uploadHarness({ put: 'pending' });
  const failed = harness.run();
  await waitFor(() => harness.pending.length === 1);
  const retry = harness.run();
  harness.resolvePut(0, 500);
  await assert.rejects(failed, /素材上传失败/);
  await waitFor(() => harness.pending.length === 2);
  harness.resolvePut(1);
  assert.equal(await retry, 'asset-101');
});

test('queued cancellation and an alive callback exception do not hang the queue', async () => {
  const harness = uploadHarness({ put: 'pending' });
  const first = harness.run();
  await waitFor(() => harness.pending.length === 1);
  const canceled = harness.run(() => false);
  const throws = harness.run(() => { throw Error('session closed'); });
  harness.resolvePut(0);
  await first;
  await assert.rejects(canceled, error => error && error.cancelled === true);
  await assert.rejects(throws, error => error && error.cancelled === true);
  assert.equal(harness.pending.length, 1);
  assert.equal(harness.events.filter(event => event === 'readFile').length, 1);
});
