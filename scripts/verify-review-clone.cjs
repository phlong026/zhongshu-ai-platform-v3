const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = path.resolve(__dirname, '../miniprogram');
const characters = 'pages/studio/characters';
const consent = value => ({detail:{value:value ? ['authorized'] : []}});
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(kind = 'AVATAR') {
  const calls = [], storage = new Map();
  const people = ['42','43'].map(id => ({id,name:'人物'+id,enabled:true,canManage:true}));
  const file = {tempFilePath:kind === 'AVATAR' ? 'wxfile://local.mov' : 'wxfile://local.amr',size:1024};
  let page, generation = 1;
  const harness = {calls,file};
  const http = {tenantId:()=>1,token:()=>true,sessionGeneration:()=>generation,requestGuard:()=>()=>true};
  const api = {
    assets:{
      uploadTicket:async () => {
        calls.push('ticket');
        await harness.afterTicket?.();
        return {assetId:'51',uploadUrl:'https://upload.test/51'};
      },
      complete:async () => { calls.push('complete'); return {status:'ACCEPTED'}; }
    },
    clones:{
      list:async () => [],
      quote:async () => ({available:true,credits:3,consentVersion:'v1'}),
      assetUpload:async (id,body) => {
        calls.push('bind');
        assert.equal(id,'42');
        assert.equal(body.kind,kind);
        if (harness.bindError) throw harness.bindError;
        return {assetId:body.assetId,uploadId:'61',status:'UPLOADED'};
      },
      create:async (id,body,key) => {
        calls.push('create');
        harness.submission = {id,body,key};
        return {status:'RUNNING'};
      }
    }
  };
  const pick = options => {
    if (harness.cancel) return options.fail({errMsg:'cancel'});
    options.success({tempFiles:[{...file}]});
  };
  const wx = {
    showActionSheet:o=>o.success({tapIndex:0}), chooseMedia:pick, chooseMessageFile:pick,
    getStorageSync:key=>storage.get(key), setStorageSync:(key,value)=>storage.set(key,value),
    removeStorageSync:key=>storage.delete(key),
    getFileSystemManager:()=>({
      statSync:()=>({size:file.size}),
      readFile:o=>{ calls.push('read'); o.success({data:new ArrayBuffer(file.size)}); }
    }),
    request:o=>{ calls.push(o.method); o.success({statusCode:200}); }
  };
  const deps = {
    '../../../api/franchise/content':api, '../api/franchise/content':api,
    '../../../api/http':http, '../api/http':http,
    '../../../api/auth':{currentApiPost:()=>({userId:1,orgId:2,postId:3,roleCode:'sales'})},
    '../../../utils/studio':{guard:()=>true,scope:()=>1,scopedKey:key=>key},
    '../../../utils/platform-content':{rowsOf:rows=>rows,degradeMessage:error=>error.message},
    './media-formats':require('../miniprogram/utils/media-formats'),
    '../api/finance':{sha256Hex:()=>'a'.repeat(64)}
  };
  function load(fileName) {
    const module = {exports:{}};
    vm.runInNewContext(fs.readFileSync(path.join(root,fileName),'utf8'),{
      module,wx,require:key=>deps[key]||{},Page:definition=>{page=definition;},
      setInterval,clearInterval,setTimeout,clearTimeout
    });
    return module.exports;
  }
  deps['../../../utils/content-media'] = load('utils/content-media.js');
  deps['./clone-upload'] = load(characters+'/clone-upload.js');
  load(characters+'/index.js');
  page.data = structuredClone(page.data);
  page.setData = patch=>Object.assign(page.data,patch);
  page.onLoad();
  Object.assign(page.data,{rows:people,digitalPeople:people});
  page.openDigital({currentTarget:{dataset:{id:'42',kind}}});
  harness.page = page;
  harness.switchSession = () => {generation++;};
  return harness;
}

for (const kind of ['AVATAR','VOICE']) {
  test(kind+' 本地选择和未授权提交不读文件、不申请票据、不上传', async () => {
    const {page,calls,file} = setup(kind);
    await flush();
    await page.uploadClone();
    assert.deepEqual(calls,[]);
    assert.equal(kind === 'AVATAR' ? page.data.cloneVideoPath : page.data.cloneAudioPath,file.tempFilePath);
    assert.equal(page.data.cloneConsented,false);
    await page.createClone();
    assert.deepEqual(calls,[]);
    page.consent(consent(true));
    page.consent(consent(false));
    await page.submitCloneFile();
    await page.createClone();
    assert.deepEqual(calls,[]);
    page.consent(consent(true));
    await Promise.all([page.createClone(),page.createClone()]);
    assert.deepEqual(calls,['read','ticket','PUT','complete','bind','create']);
    assert.equal(page.data.cloneConsented,false);
    assert.equal(page.data.cloneVideoPath,'');
    assert.equal(page.data.cloneAudioPath,'');
  });
}

test('取消保留原文件和授权，重新选择或切换人物须重新确认', async () => {
  const h = setup(), {page,calls,file} = h;
  await flush();
  await page.uploadClone();
  page.consent(consent(true));
  h.cancel = true;
  await page.uploadClone();
  assert.equal(page.data.cloneVideoPath,file.tempFilePath);
  assert.equal(page.data.cloneConsented,true);
  h.cancel = false;
  file.tempFilePath = 'wxfile://other.mp4';
  await page.uploadClone();
  assert.equal(page.data.cloneVideoPath,file.tempFilePath);
  assert.equal(page.data.cloneConsented,false);
  await page.createClone();
  page.consent(consent(true));
  page.chooseDigitalPerson({detail:{value:1}});
  assert.equal(page.data.digitalPersona.id,'43');
  assert.equal(page.data.cloneVideoPath,'');
  assert.equal(page.data.cloneConsented,false);
  await page.createClone();
  assert.deepEqual(calls,[]);
});

test('无权限、人物停用或报价不可用均阻止新上传', async () => {
  const {page,calls} = setup();
  await flush();
  await page.uploadClone();
  page.consent(consent(true));
  page.data.canManage = false;
  await page.createClone();
  page.data.canManage = true;
  page.data.digitalPersona.enabled = false;
  await page.createClone();
  page.data.digitalPersona.enabled = true;
  page.data.cloneQuote = {available:false};
  await page.createClone();
  assert.deepEqual(calls,[]);
});

test('票据返回时身份变化或授权失效，停止传输', async () => {
  for (const change of ['session','consent','permission']) {
    const h = setup(), {page,calls} = h;
    await flush();
    await page.uploadClone();
    page.consent(consent(true));
    h.afterTicket = () => {
      if (change === 'session') h.switchSession();
      if (change === 'consent') page.data.cloneConsented = false;
      if (change === 'permission') page.data.canManage = false;
    };
    await page.createClone();
    assert.deepEqual(calls,['read','ticket']);
  }
});

test('回执失败和取消替换保留待确认记录，重试不重传，确认后须重新勾选', async () => {
  const h = setup(), {page,calls} = h;
  await flush();
  await page.uploadClone();
  page.consent(consent(true));
  h.bindError = {code:1114000012,message:'素材处理中'};
  await page.createClone();
  assert.equal(page.data.cloneReceiptPending,true);
  assert.equal(page.data.cloneConsented,false);
  h.cancel = true;
  await page.replaceCloneFile();
  assert.equal(page.data.cloneReceiptPending,true);
  h.bindError = null;
  await page.uploadClone();
  assert.equal(page.data.cloneUploadId,'61');
  await page.createClone();
  assert.deepEqual(calls,['read','ticket','PUT','complete','bind','bind']);
  page.consent(consent(true));
  await page.createClone();
  assert.equal(calls.at(-1),'create');
  assert.equal(h.submission.body.sourceUploadId,'61');
});

test('页面在提交前说明处理用途和他人的单独同意条件', () => {
  const xml = fs.readFileSync(path.join(root,characters,'index.wxml'),'utf8');
  assert.match(xml,/提取人脸和形象特征/);
  assert.match(xml,/提取声音特征/);
  assert.match(xml,/已告知对方上述用途并取得其单独同意/);
  assert.match(xml,/bindtap="createClone"[^>]*!cloneConsented/);
});

test('已上传素材遭明确拒绝后无法再次提交旧素材或继续授权', async () => {
  const h = setup(), {page,calls} = h;
  await flush();
  await page.uploadClone();
  page.consent(consent(true));
  h.bindError = {code:403,message:'无权限'};
  await page.createClone();
  assert.equal(page.data.cloneReceiptPending,false);
  assert.equal(page.data.cloneVideoPath,'');
  assert.equal(page.data.cloneConsented,false);
  page.consent(consent(true));
  await page.createClone();
  assert.deepEqual(calls,['read','ticket','PUT','complete','bind']);
});
