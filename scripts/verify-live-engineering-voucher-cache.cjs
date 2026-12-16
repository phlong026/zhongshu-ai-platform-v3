const assert = require('node:assert/strict');
const test = require('node:test');

// 2026-11-24：凭据 MIME 改为字节魔数判定，夹具必须是能被识别的 JPEG 头部，
// 否则会在本地前置拒绝（本用例只验证缓存键分量，不验证格式）。
const JPEG_A = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]).toString('base64');
const JPEG_B = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x02]).toString('base64');

const storage = Object.create(null);
const files = Object.create(null);
let nextAssetId = 7000;
let ticketCalls = 0;
const ticketBodies = [];

global.wx = {
  getStorageSync(key) { return storage[key] === undefined ? '' : storage[key]; },
  setStorageSync(key, value) { storage[key] = value; },
  removeStorageSync(key) { delete storage[key]; },
  getFileSystemManager() {
    return {
      readFile({ filePath, success }) { success({ data: files[filePath] || '' }); },
      statSync(filePath) { return { size: Buffer.from(files[filePath] || '', 'base64').length }; }
    };
  },
  base64ToArrayBuffer(value) {
    const bytes = Uint8Array.from(Buffer.from(value, 'base64'));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  },
  request(options) { options.success({ statusCode: 204, data: '' }); }
};

const http = require('../miniprogram/api/http');
const auth = require('../miniprogram/api/auth');
const engineering = require('../miniprogram/api/franchise/engineering');

http.post = async (path, body) => {
  if (path.endsWith('/upload-tickets')) {
    ticketCalls += 1;
    ticketBodies.push(body);
    const assetId = ++nextAssetId;
    return { assetId, uploadUrl: 'https://cos.example/' + assetId };
  }
  if (path.endsWith('/complete')) {
    const assetId = Number(path.split('/').slice(-2)[0]);
    return { assetId, uploadStatus: 'ACCEPTED' };
  }
  throw new Error('unexpected POST ' + path);
};

function login(post, token) {
  auth.savePosts(post ? [post] : []);
  http.saveSession({ token: token || 'token', postId: post ? post.postId : '', tenantId: '1' });
}

test('engineering voucher cache is scoped to the exact authenticated post and session', async () => {
  const engineer = { postId: 'post-engineer', userId: 'user-9', orgId: 'org-1', roleCode: 'engineer' };
  const finance = { postId: 'post-finance', userId: 'user-9', orgId: 'org-1', roleCode: 'finance' };
  files['/tmp/same.jpg'] = JPEG_A;
  login(engineer, 'token-a');

  const first = await engineering.uploadVoucher('/tmp/same.jpg', 'ENG_DRAWING');
  const sameSession = await engineering.uploadVoucher('/tmp/same.jpg', 'ENG_DRAWING');
  assert.equal(sameSession, first, '同身份、同会话、同摘要应复用已完成资产');
  assert.equal(ticketCalls, 1);

  auth.savePosts([engineer, finance]);
  auth.switchPost(finance.postId);
  const afterPostSwitch = await engineering.uploadVoucher('/tmp/same.jpg', 'ENG_DRAWING');
  assert.notEqual(afterPostSwitch, first, '同组织换岗不得复用旧岗位资产');
  assert.equal(ticketCalls, 2);

  login(finance, 'token-b');
  const afterRelogin = await engineering.uploadVoucher('/tmp/same.jpg', 'ENG_DRAWING');
  assert.notEqual(afterRelogin, afterPostSwitch, '重新登录即使岗位相同也不得复用上一会话资产');
  assert.equal(ticketCalls, 3);

  login(null, 'token-without-post');
  const noPostFirst = await engineering.uploadVoucher('/tmp/same.jpg', 'ENG_DRAWING');
  const noPostSecond = await engineering.uploadVoucher('/tmp/same.jpg', 'ENG_DRAWING');
  assert.notEqual(noPostSecond, noPostFirst, '无法确认当前任职时不得查询或写入共享缓存');
  assert.equal(ticketCalls, 5);
});

test('engineering voucher cache key includes tenant, user, org, type, path and sha', async () => {
  const base = { postId: 'post-components', userId: 'user-a', orgId: 'org-a', roleCode: 'engineer' };
  const before = ticketCalls;
  files['/tmp/components.jpg'] = JPEG_A;
  files['/tmp/components-copy.jpg'] = JPEG_B;
  login(base, 'token-components');

  const original = await engineering.uploadVoucher('/tmp/components.jpg', 'ENG_DRAWING');
  files['/tmp/components.jpg'] = JPEG_B;
  const changedSha = await engineering.uploadVoucher('/tmp/components.jpg', 'ENG_DRAWING');
  assert.notEqual(changedSha, original);

  const changedType = await engineering.uploadVoucher('/tmp/components.jpg', 'ENG_SITE_PHOTO');
  assert.notEqual(changedType, changedSha);
  const changedPath = await engineering.uploadVoucher('/tmp/components-copy.jpg', 'ENG_DRAWING');
  assert.notEqual(changedPath, changedSha);

  storage['zs-api-tenant-v1'] = '2';
  const changedTenant = await engineering.uploadVoucher('/tmp/components.jpg', 'ENG_DRAWING');
  assert.notEqual(changedTenant, changedSha);

  storage['zs-api-tenant-v1'] = '1';
  auth.savePosts([{ ...base, userId: 'user-b' }]);
  const changedUser = await engineering.uploadVoucher('/tmp/components.jpg', 'ENG_DRAWING');
  assert.notEqual(changedUser, changedSha);

  auth.savePosts([{ ...base, orgId: 'org-b' }]);
  const changedOrg = await engineering.uploadVoucher('/tmp/components.jpg', 'ENG_DRAWING');
  assert.notEqual(changedOrg, changedSha);
  assert.equal(ticketCalls, before + 7, '任一缓存键分量变化都必须重新签票');
});

test('node evidence selects existing types by actual bytes and ordinary site photos still reject PDF', async () => {
  login({ postId:'node-evidence',userId:'engineer',orgId:'org-1',roleCode:'engineer' },'evidence-session');
  files['/tmp/acceptance-without-extension'] = Buffer.from('%PDF-1.7\nTEST ONLY').toString('base64');
  files['/tmp/photo-named.pdf'] = JPEG_A;
  const before = ticketBodies.length;
  const pdf = await engineering.uploadVoucher('/tmp/acceptance-without-extension','ENG_SITE_PHOTO',{nodeEvidence:true});
  assert.equal(await engineering.uploadVoucher('/tmp/acceptance-without-extension','ENG_SITE_PHOTO',{nodeEvidence:true}),pdf);
  await engineering.uploadVoucher('/tmp/photo-named.pdf','ENG_SITE_PHOTO',{nodeEvidence:true});
  assert.deepEqual(ticketBodies.slice(before).map(r=>[r.assetType,r.mimeType]),[
    ['ENG_DRAWING','application/pdf'],['ENG_SITE_PHOTO','image/jpeg']
  ]);
  await assert.rejects(engineering.uploadVoucher('/tmp/acceptance-without-extension','ENG_SITE_PHOTO'),e=>/JPG.*PNG/.test(e.msg));
  assert.equal(ticketBodies.length,before+2,'ordinary photos cannot reuse the PDF evidence asset');
});

test('runtime-14: 工程直读二进制、按文件大小分配弱网时限且沿用原字节摘要', async t => {
  const previous = global.wx;
  let bytes, sent;
  login({postId:'eng-slow',userId:'user',orgId:'org',roleCode:'engineer'}, 'weak');
  global.wx = {...previous, getFileSystemManager: () => ({
    readFile({success,encoding}) {
      if (encoding) return success({data:Buffer.from(bytes).toString('base64')});
      success({data:bytes.buffer});
    },
    statSync: () => ({size:bytes.length})
  }),request(options) { sent=options;options.success({statusCode:204}); }};
  t.after(()=>{global.wx=previous;});
  for(const size of [128,4*1024*1024,5*1024*1024,10*1024*1024]) {
    bytes=new Uint8Array(size);
    bytes.set([255,216,255,224,0,16,74,70,73,70]);
    await engineering.uploadVoucher('/tmp/weak-'+size+'.jpg','ENG_SITE_PHOTO');
    const lanes=size<=5*1024*1024?2:1;
    const weakBudget=12000+Math.ceil(size*8*lanes*1.25/1000);
    if (size>128) assert.ok(sent.timeout >= weakBudget && sent.timeout <= 120000);
    else assert.equal(sent.timeout,15000);
    assert.equal(sent.data===bytes.buffer,true,'不经 Base64 复制');
    assert.equal(ticketBodies.at(-1).sha256,require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
  }
});
