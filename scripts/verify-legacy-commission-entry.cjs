const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { render } = require('./role-page-runtime.cjs');
const pageFile = path.resolve(__dirname, '../miniprogram/pages/workflow/commission/index.js');
const real = createRequire(pageFile);

function fixture(role = 'sales', loggedIn = true, io = {}) {
  let page, generation = 1;
  const calls = [], routes = [], guards = {};
  let post = { postId:'91', userId:'92', orgId:'93', orgType:role.startsWith('hq-')?'headquarters':'store', roleCode:role };
  const navigation = { open:(url,options)=>routes.push({url,options}), home:()=>routes.push({home:true}) };
  const http = {
    token:()=>loggedIn?'session':'', sessionGeneration:()=>generation,
    sessionGuard:()=>{const current=generation;return()=>loggedIn&&generation===current;},
    requestGuard:key=>{const request=guards[key]={},current=generation;return()=>loggedIn&&generation===current&&guards[key]===request;},
    get:async(url,query)=>{calls.push({method:'GET',url,query});return response(url);},
    post:async(url,body,headers)=>{calls.push({method:'POST',url,body,headers});return io.post ? io.post(url,body) : {};}
  };
  let response = () => ({customerId:'90071992547409971',customerName:'历史客户',commissionId:null,commission:null});
  function load(file, requireFn, globals={}) {
    const module={exports:{}};
    vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,require:requireFn,...globals},{filename:file});
    return module.exports;
  }
  const api=load(path.resolve(__dirname,'../miniprogram/api/franchise/commission.js'),()=>http);
  const redirect=load(path.join(path.dirname(pageFile),'external-entry.js'),()=>navigation);
  load(pageFile,id=>id.endsWith('/api/http')?http:id.endsWith('/api/auth')?{currentApiPost:()=>post}
    :id.endsWith('/api/franchise/commission')?api:id.endsWith('/page-navigation')?navigation:id==='./external-entry'?redirect:io.modules?.[id]||real(id),
    {Page:value=>page=value,wx:{showToast(){},pageScrollTo(){},...io.wx}});
  page={...page,data:structuredClone(page.data),setData(patch){
    for(const [key,value] of Object.entries(patch)){
      const parts=key.split('.');let target=this.data;
      for(const part of parts.slice(0,-1))target=target[part]||={};
      target[parts.at(-1)]=value;
    }
  }};
  const nodes=()=>render(pageFile.replace(/\.js$/,'.wxml'),page.data);
  const text=nodes=>nodes.map(node=>(node.text||'')+text(node.children||[])).join('');
  return {page,calls,routes,nodes,text:()=>text(nodes()),reply:fn=>response=fn,login(){loggedIn=true;generation++;},
    switchPost(next = {}){ post = {...post,postId:String(93 + generation),userId:'95',...next}; generation++; },
    async open(options){page.onLoad(options);await page.onShow();}};
}

test('总部下发的仍可移交旧委托只给客户确认凭据提供实际文件入口，相册、拍照和聊天文件验收后回显', async () => {
  const id = '90071992547409972', sources = {}, puts = [], previews = [];
  const png = Buffer.from('89504e470d0a1a0a', 'hex'), jpg = Buffer.from('ffd8ffe0', 'hex'), pdf = Buffer.from('%PDF-1.4');
  const files = { '/album': png, '/camera': jpg, '/chat.pdf': pdf, '/bad-photo': pdf };
  const type = { '301':'image/png', '302':'image/jpeg', '303':'application/pdf' };
  let selected = 300, completed = 'ACCEPTED';
  const io = {
    modules: {
      '../../../utils/b-asset-download': { downloadTicketFile: async ({downloadUrl}) => ({
        tempFilePath: downloadUrl, contentType: type[downloadUrl]
      }) }
    },
    wx: {
      showActionSheet: value => sources.sheet = value,
      chooseMedia: value => sources.media = value,
      chooseMessageFile: value => sources.chat = value,
      previewImage: value => previews.push(value),
      openDocument: value => previews.push(value)
    },
    post: (url, body) => url.endsWith('/upload-tickets') ? { assetId: String(++selected), uploadUrl: 'ticket/' + body.mimeType }
      : url.endsWith('/complete') ? { uploadStatus: completed } : { downloadUrl: url.split('/').at(-2) }
  };
  io.modules['../../../utils/commission-assets'] = assetUploader({
    read: async file => files[file].toString('base64'), post: io.post,
    put: async value => puts.push(value)
  });
  const h = fixture('sales', true, io);
  const detail = { commission: { id, customerId: '92', customerName: '隔离委托', workflowMode: 'LEGACY',
    status: 'DISPATCHED', dispatchSeq: 1, submissionVersion: 1 }, submissions: [{version:1}],
    progress: [], dispatches: [{dispatchSeq:1, submissionVersion:1, drawingVersion:'QA-V1', resultAssetId:'801', drawingAssetId:'802', reviewAssetId:'803'}],
    allowedActions: ['packet-submit'] };
  h.reply(url => url.endsWith('/handover-receivers') ? [{userId:'93',roleCode:'engineer',name:'隔离工程'}] : detail);
  await h.open({view:'handover',commissionId:id});
  assert.equal(h.page.action,'packet-submit');
  const flatten = nodes => nodes.flatMap(node => [node,...flatten(node.children || [])]);
  const picker = () => {
    const controls = flatten(h.nodes()).filter(node => node.attrs?.bindtap === 'chooseFile');
    assert.equal(controls.length,1);
    const key = controls[0].attrs['data-key'];
    assert.equal(key,'confirmationFile');
    h.page.chooseFile({currentTarget:{dataset:{key}}});
    return sources.sheet;
  };
  const sheet = picker();
  assert.deepEqual(Array.from(sheet.itemList), ['从相册选图片','拍照','从微信聊天选文件']);
  for (const [index, path, mime] of [[0,'/album','image/png'],[1,'/camera','image/jpeg'],[2,'/chat.pdf','application/pdf']]) {
    picker().success({tapIndex:index});
    if (index === 2) {
      assert.deepEqual(Array.from(sources.chat.extension),['pdf','jpg','jpeg','png']);
      await sources.chat.success({tempFiles:[{path,name:'隔离原件.pdf'}]});
    } else {
      assert.deepEqual(Array.from(sources.media.sourceType),[index === 0 ? 'album' : 'camera']);
      await sources.media.success({tempFiles:[{tempFilePath:path}]});
    }
    assert.equal(h.page.data.form.confirmationFile.mimeType,mime);
    assert.equal(puts.at(-1).mimeType,mime);
    assert.match(h.text(),/点击预览/);
    await h.page.preview({currentTarget:{dataset:{key:'confirmationFile'}}});
    if (index === 2) assert.equal(previews.at(-1).fileType,'pdf');
    else assert.equal(previews.at(-1).urls[0],h.page.data.form.confirmationFile.assetId);
  }
  const accepted = h.page.data.form.confirmationFile;
  picker().success({tapIndex:0});
  await sources.media.success({tempFiles:[{tempFilePath:'/bad-photo'}]});
  assert.match(h.page.data.error,/JPG 或 PNG/);
  assert.equal(h.page.data.form.confirmationFile,accepted);
  completed = 'REJECTED';
  picker().success({tapIndex:1});
  await sources.media.success({tempFiles:[{tempFilePath:'/camera'}]});
  assert.match(h.page.data.error,/校验未通过/);
  assert.equal(h.page.data.form.confirmationFile,accepted);
  picker().success({tapIndex:1});
  sources.media.fail({errMsg:'chooseMedia:fail cancel'});
  assert.equal(h.page.data.form.confirmationFile,accepted);
  assert.equal(h.page.data.form.resultFile.slot,'RESULT');
  assert.equal(h.page.data.form.drawingFile.slot,'DRAWING');
  assert.equal(h.page.data.form.reviewFile.slot,'REVIEW');
});

function assetUploader({read,post,put}) {
  const module = { exports: {} };
  const finance = require('../miniprogram/api/finance');
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../miniprogram/utils/commission-assets.js'), 'utf8'), {
    module, wx: { base64ToArrayBuffer: value => Uint8Array.from(Buffer.from(value,'base64')).buffer },
    require: name => name === '../api/http' ? { post }
      : name === '../api/finance' ? { ...finance, readFileBase64: read } : { putTicketBytes: put }
  });
  return module.exports;
}

function deferredFileStep() {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  return {waiting, release};
}

function fixturePacket(version, status = 'RETURNED') {
  return {id:String(500+version),commissionId:'90071992547409972',version,dispatchSeq:1,status,
    confirmationDate:'2026-11-25',confirmationFile:JSON.stringify({assetId:String(600+version),name:'原单已登记凭据.jpg'}),
    managerUserId:'93',note:'原单交底 '+version};
}

async function returningFileFixture(upload, packet) {
  const id = '90071992547409972', native = {};
  const h = fixture('sales', true, {
    wx: { showActionSheet: value => native.sheet = value, chooseMedia: value => native.camera = value },
    modules: { '../../../utils/commission-assets': { upload } }
  });
  const detail = {
    commission: {id, customerId:'92', workflowMode:'LEGACY',status:packet?'HANDOVER_RETURNED':'DISPATCHED',
      dispatchSeq:1,submissionVersion:1,handoverVersion:packet?.version ?? null},
    submissions:[{version:1}], progress:[],
    dispatches:[{dispatchSeq:1,submissionVersion:1,drawingVersion:'QA-V1',resultAssetId:'801',drawingAssetId:'802',reviewAssetId:'803'}],
    handovers:packet?[packet]:[],
    allowedActions:['packet-submit']
  };
  const receivers = [{userId:'93',roleCode:'engineer',name:'隔离工程'}];
  h.reply(url => url.endsWith('/handover-receivers') ? receivers : detail);
  await h.open({view:'handover',commissionId:id});
  const pick = () => {
    const flatten = nodes => nodes.flatMap(node => [node,...flatten(node.children || [])]);
    const button = flatten(h.nodes()).find(node => node.attrs?.bindtap === 'chooseFile');
    assert.equal(button?.attrs['data-key'],'confirmationFile');
    h.page[button.attrs.bindtap]({currentTarget:{dataset:{key:button.attrs['data-key']}}});
    native.sheet.success({tapIndex:1});
    const camera = native.camera;
    assert.ok(camera);
    return {select: () => camera.success({tempFiles:[{tempFilePath:'/isolated-camera.jpg',size:20}]}),
      cancel: () => camera.fail({errMsg:'chooseMedia:fail cancel'})};
  };
  return {h, detail, receivers, pick, ...pick()};
}

test('旧委托可显式移交本人，接收和退回只在当前工程岗位开放', async () => {
  const {h,detail,receivers,select} = await returningFileFixture(async () => ({assetId:'901',name:'客户签字.jpg'}));
  receivers.splice(0, receivers.length,
    {userId:'92',roleCode:'project-manager',name:'双岗员工'},
    {userId:'93',roleCode:'engineer',name:'停用员工',active:false},
    {userId:'94',roleCode:'finance',name:'财务员工'});
  await h.page.onShow();
  const flatten = nodes => nodes.flatMap(node => [node,...flatten(node.children || [])]);
  const picker = flatten(h.nodes()).find(node => node.attrs?.bindchange === 'chooseManager');
  assert.deepEqual(Array.from(picker.attrs.range, person => person.id), ['', '92']);
  assert.equal(picker.attrs.value, 0);
  assert.equal(h.page.data.form.managerUserId, '');
  await select();
  h.page.input({currentTarget:{dataset:{key:'confirmationDate'}},detail:{value:'2026-11-25'}});
  h.page.input({currentTarget:{dataset:{key:'note'}},detail:{value:'本次交底'}});
  for (const key of ['received','confirmed']) h.page.check({currentTarget:{dataset:{key}},detail:{value:['yes']}});
  const commands = () => h.calls.filter(call => call.method === 'POST' && call.url.includes('/commands/packet-'));
  await h.page.submit();
  assert.deepEqual(commands(), []);
  h.page.chooseManager({detail:{value:1}});
  await h.page.submit();
  assert.equal(commands()[0].body.managerUserId, '92');

  const pending = {...detail, commission:{...detail.commission,status:'HANDOVER_SUBMITTED',handoverVersion:1},
    allowedActions:['packet-return','packet-receive'], handovers:[{...fixturePacket(1,'SUBMITTED'),managerUserId:'92',decisionToken:'receive-v1'}]};
  h.reply(() => pending);
  await h.open({view:'receive',commissionId:detail.commission.id});
  assert.equal(h.page.data.primary, '');
  assert.equal(h.page.data.canReturn, false);
  h.switchPost({userId:'92',roleCode:'project-manager'});
  await h.page.onShow();
  assert.equal(h.page.data.primary, '确认接收');
  assert.equal(h.page.data.canReturn, true);
  h.page.setData({'form.checked':true,'form.note':'复核通过'});
  h.switchPost({userId:'92',roleCode:'sales'});
  await h.page.submit(); await h.page.returnPacket();
  assert.equal(commands().length, 1);
  h.switchPost({userId:'92',roleCode:'project-manager'});
  await h.page.onShow();
  h.page.setData({'form.checked':true});
  await h.page.submit();
  assert.match(commands()[1].url, /packet-receive$/);
  assert.equal(commands()[1].body.decisionToken, 'receive-v1');
});

test('相机返回时先刷新，同一原单确认后仅上传一次',async()=>{
  let uploads=0;
  const {h,detail,receivers,select}=await returningFileFixture(async file=>{
    uploads++;
    assert.equal(file.path,'/isolated-camera.jpg');
    return {assetId:'901',name:'隔离确认照片.jpg'};
  });
  const read=deferredFileStep();
  h.reply(url=>url.endsWith('/handover-receivers')?receivers:read.waiting);
  const refreshing=h.page.onShow(), selected=select();
  assert.equal(h.page.data.platformStatus,'loading');
  assert.equal(uploads,0);
  read.release(detail);
  await Promise.all([refreshing,selected]);
  assert.equal(uploads,1);
  assert.equal(h.page.data.form.confirmationFile.assetId,'901');
});

test('照片先返回仍等待原单核对，同版本的在途验收不覆盖已有草稿',async()=>{
  const upload=deferredFileStep(), uploadStarted=deferredFileStep(), receiversRead=deferredFileStep();
  const {h,detail,receivers,select}=await returningFileFixture(()=>{
    uploadStarted.release();return upload.waiting;
  });
  h.page.input({currentTarget:{dataset:{key:'note'}},detail:{value:'同版本未保存的交底'}});
  h.page.chooseManager({detail:{value:'1'}});
  h.page.check({currentTarget:{dataset:{key:'received'}},detail:{value:['yes']}});
  const selected=select();
  await uploadStarted.waiting;
  h.reply(url=>url.endsWith('/handover-receivers')?receiversRead.waiting:detail);
  const refreshing=h.page.onShow();
  await new Promise(resolve=>setImmediate(resolve));
  upload.release({assetId:'902',name:'隔离确认照片.jpg'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.page.data.form.confirmationFile,null);
  receiversRead.release(receivers);
  await Promise.all([refreshing,selected]);
  assert.equal(h.page.data.form.confirmationFile.assetId,'902');
  assert.equal(h.page.data.form.note,'同版本未保存的交底');
  assert.equal(h.page.data.form.managerUserId,'93');
  assert.equal(h.page.data.form.received,true);
  await h.page.onShow();
  assert.equal(h.page.data.form.confirmationFile.assetId,'902');
  assert.equal(h.page.data.form.note,'同版本未保存的交底');
});

test('等原单刷新期间失去办理权限、换岗或离开，旧照片不会上传',async()=>{
  for(const reason of ['permission','identity','leave']){
    let uploads=0;
    const {h,detail,select}=await returningFileFixture(async()=>{uploads++;});
    const read=deferredFileStep();
    h.reply(()=>read.waiting);
    const refreshing=h.page.onShow(), selected=select();
    if(reason==='identity')h.switchPost();
    if(reason==='leave')h.page.onUnload();
    read.release({...detail,allowedActions:[]});
    await Promise.all([refreshing,selected]);
    assert.equal(uploads,0,reason);
    assert.equal(h.page.data.form.confirmationFile?.assetId,undefined,reason);
    if(reason==='permission')assert.match(h.page.data.error,/不能添加|不可添加/);
  }
});

const newerDispatch = detail => ({
  ...detail, commission:{...detail.commission,dispatchSeq:2,submissionVersion:2},
  submissions:[...detail.submissions,{version:2}],
  dispatches:[...detail.dispatches,{dispatchSeq:2,submissionVersion:2,drawingVersion:'QA-V2',resultAssetId:'811',drawingAssetId:'812',reviewAssetId:'813'}]
});
const newerPacket = (detail, packet, status = 'HANDOVER_RETURNED') => ({
  ...detail, commission:{...detail.commission,handoverVersion:packet.version,status},
  handovers:[...detail.handovers,packet],
  allowedActions:status === 'HANDOVER_RETURNED' ? ['packet-submit'] : []
});

for (const change of ['下发版本','同下发版本的移交包']) {
  for (const order of ['选取先到','刷新先发出','刷新已完成']) {
    test(`${change}变更，${order}时作废旧附件，按当前原单重选和提交`, async () => {
      const packet = change === '下发版本' ? undefined : fixturePacket(1);
      let uploads = 0;
      const {h,detail,receivers,pick,select} = await returningFileFixture(async () => {
        return {assetId:String(900 + ++uploads),name:'本次选件.jpg'};
      }, packet);
      await select();
      assert.equal(h.page.data.form.confirmationFile.assetId,'901');
      h.page.input({currentTarget:{dataset:{key:'note'}},detail:{value:'旧草稿交底'}});
      h.page.check({currentTarget:{dataset:{key:'received'}},detail:{value:['yes']}});
      h.page.check({currentTarget:{dataset:{key:'confirmed'}},detail:{value:['yes']}});
      const stale = pick(), read = deferredFileStep();
      const latest = packet ? newerPacket(detail,fixturePacket(2)) : newerDispatch(detail);
      h.reply(url => url.endsWith('/handover-receivers') ? receivers : read.waiting);
      const early = order === '选取先到' ? stale.select() : null;
      const refreshing = h.page.onShow();
      const during = order === '刷新先发出' ? stale.select() : null;
      assert.equal(uploads,1);
      read.release(latest);
      await Promise.all([early,during,refreshing]);
      if (!early && !during) await stale.select();
      assert.equal(uploads,1);
      assert.match(h.text(),/核对当前记录后重新选择凭据/);
      const current = h.page.data.form;
      const seq = packet ? 1 : 2;
      assert.equal(current.dispatchVersion,seq);
      assert.equal(current.drawingVersion,'QA-V'+seq);
      assert.equal(current.resultFile.dispatchSeq,seq);
      assert.equal(current.drawingFile.dispatchSeq,seq);
      assert.equal(current.reviewFile.dispatchSeq,seq);
      assert.equal(current.confirmationFile?.assetId,packet?'602':undefined);
      assert.equal(current.note,packet?'原单交底 2':'');
      assert.equal(current.received,false);
      assert.equal(current.confirmed,false);
      await pick().select();
      assert.equal(uploads,2);
      assert.equal(h.page.data.form.confirmationFile.assetId,'902');
      assert.doesNotMatch(h.text(),/核对当前记录后重新选择凭据/);
      h.page.input({currentTarget:{dataset:{key:'note'}},detail:{value:'本次交底'}});
      h.page.chooseManager({detail:{value:'1'}});
      h.page.check({currentTarget:{dataset:{key:'received'}},detail:{value:['yes']}});
      h.page.check({currentTarget:{dataset:{key:'confirmed'}},detail:{value:['yes']}});
      assert.match(h.text(),/移交给工程/);
      await h.page.submit();
      const command = h.calls.find(call => call.method === 'POST' && call.url.endsWith('/commands/packet-submit'));
      assert.equal(command?.body.dispatchSeq,seq);
      assert.equal(command?.body.confirmationAssetId,'902');
    });
  }
}

test('同一成果先提交后退回，当前包身份进入表单且不能沿用原选件', async () => {
  let uploads = 0;
  const {h,detail,receivers,select} = await returningFileFixture(async()=>{uploads++;});
  h.reply(url => url.endsWith('/handover-receivers') ? receivers : newerPacket(detail,fixturePacket(1)));
  await h.page.onShow();
  await select();
  assert.equal(uploads,0);
  assert.equal(h.page.data.form.dispatchVersion,1);
  assert.equal(h.page.__commission.handover.id,'501');
  assert.equal(h.page.data.form.confirmationFile.assetId,'601');
  assert.match(h.text(),/移交包已更新/);
});

test('退回包重提进入待接收后，旧回调失效且不显示办理控件', async () => {
  let uploads = 0;
  const {h,detail,select} = await returningFileFixture(async()=>{uploads++;},fixturePacket(1));
  h.reply(() => newerPacket(detail,fixturePacket(2,'PENDING'),'HANDOVER_SUBMITTED'));
  await h.page.onShow();
  await select();
  assert.equal(uploads,0);
  assert.equal(h.page.data.primary,'');
  assert.equal(h.page.data.form.confirmationFile.assetId,'602');
  assert.doesNotMatch(h.text(),/选择实际文件/);
});

test('当前移交包由委托头的 handoverVersion 定位', async () => {
  const {h,detail,receivers} = await returningFileFixture(async()=>{},fixturePacket(1));
  h.reply(url => url.endsWith('/handover-receivers') ? receivers : {
    ...detail,handovers:[fixturePacket(1),fixturePacket(2,'PENDING')]
  });
  await h.page.onShow();
  assert.equal(h.page.__commission.handover.id,'501');
  assert.equal(h.page.data.form.confirmationFile.assetId,'601');
});

for (const change of ['下发版本','移交包']) {
  test(`${change}在读取选件后变化，旧选件拿不到上传票据`, async () => {
    const bytes = deferredFileStep(), started = deferredFileStep();
    const packet = change === '移交包' ? fixturePacket(1) : undefined;
    let tickets = 0;
    const uploader = assetUploader({
      read: () => { started.release(); return bytes.waiting; },
      put: async () => assert.fail('旧选件不应传输'),
      post: async () => { tickets++; }
    });
    const {h,detail,receivers,select} = await returningFileFixture(uploader.upload,packet);
    const selected = select();
    await started.waiting;
    h.reply(url => url.endsWith('/handover-receivers') ? receivers
      : packet ? newerPacket(detail,fixturePacket(2)) : newerDispatch(detail));
    await h.page.onShow();
    bytes.release(Buffer.from('ffd8ffe0','hex').toString('base64'));
    await selected;
    assert.equal(tickets,0);
    assert.equal(h.page.data.form.confirmationFile?.assetId,packet?'602':undefined);
    assert.match(h.text(),/核对当前记录/);
  });
  for (const order of ['先收到验收响应','先核实版本变化']) {
    test(`${change}变更且验收在途，${order}都不会把旧资产写入新表单`, async () => {
      const confirm = deferredFileStep(), started = deferredFileStep();
      const calls = [];
      const uploader = assetUploader({
        read: async () => Buffer.from('ffd8ffe0','hex').toString('base64'),
        put: async () => calls.push('PUT'),
        post: async url => {
          calls.push(url);
          if (url.endsWith('/upload-tickets')) return {assetId:'901',uploadUrl:'https://isolated.invalid/put'};
          started.release();
          return confirm.waiting;
        }
      });
      const packet = change === '移交包' ? fixturePacket(1) : undefined;
      const {h,detail,receivers,select} = await returningFileFixture(uploader.upload,packet);
      const selected = select();
      await started.waiting;
      const read = deferredFileStep();
      h.reply(url => url.endsWith('/handover-receivers') ? receivers : read.waiting);
      const refreshing = h.page.onShow();
      if (order === '先收到验收响应') {
        confirm.release({uploadStatus:'ACCEPTED'});
        await new Promise(resolve => setImmediate(resolve));
        assert.notEqual(h.page.data.form.confirmationFile?.assetId,'901');
      }
      read.release(packet ? newerPacket(detail,fixturePacket(2)) : newerDispatch(detail));
      await refreshing;
      if (order === '先核实版本变化') confirm.release({uploadStatus:'ACCEPTED'});
      await selected;
      assert.equal(h.page.data.form.confirmationFile?.assetId,packet?'602':undefined);
      assert.equal(h.page.data.busy,false);
      assert.match(h.text(),/核对当前记录/);
      assert.deepEqual(calls,['/franchise/assets/upload-tickets','PUT','/franchise/assets/901/complete']);
    });
  }
}

test('取消和核对请求失败不消费旧选件，保留同版本已验收附件和草稿', async () => {
  let uploads = 0;
  const {h,detail,receivers,pick,select} = await returningFileFixture(async()=>{
    uploads++;
    return {assetId:String(900 + uploads),name:'验收完成.jpg'};
  });
  await select();
  h.page.input({currentTarget:{dataset:{key:'note'}},detail:{value:'保留交底'}});
  const cancelled = pick(), before = h.calls.length;
  cancelled.cancel();
  await cancelled.select();
  assert.equal(h.calls.length,before);
  assert.equal(h.page.data.error,'');
  const stale = pick();
  h.reply(async () => { throw Error('隔离网络中断'); });
  await stale.select();
  assert.equal(h.page.data.platformStatus,'degraded');
  assert.match(h.page.data.error,/隔离网络中断/);
  assert.equal(h.page.data.form.confirmationFile.assetId,'901');
  assert.equal(h.page.data.form.note,'保留交底');
  h.reply(url => url.endsWith('/handover-receivers') ? receivers : detail);
  await h.page.onShow();
  await stale.select();
  assert.equal(uploads,1);
  await pick().select();
  assert.equal(uploads,2);
});

test('重进另一委托，旧相机回调不能启动上传或覆盖新单草稿', async () => {
  let uploads = 0;
  const {h,detail,receivers,select} = await returningFileFixture(async()=>{uploads++;});
  const otherId='90071992547409973';
  h.reply(url=>url.endsWith('/handover-receivers')?receivers:{
    ...detail,commission:{...detail.commission,id:otherId,customerId:'99'}
  });
  await h.open({view:'handover',commissionId:otherId});
  h.page.input({currentTarget:{dataset:{key:'note'}},detail:{value:'另一原单交底'}});
  await select();
  assert.equal(uploads,0);
  assert.equal(h.page.data.form.confirmationFile,null);
  assert.equal(h.page.data.form.note,'另一原单交底');
});

test('原单接口明确撤权后清空此前已验收的草稿和在途旧选件', async () => {
  let uploads = 0;
  const {h,pick,select} = await returningFileFixture(async()=>{
    uploads++;
    return {assetId:'901',name:'验收完成.jpg'};
  });
  await select();
  const pending = pick();
  h.reply(async () => { throw {code:1111000000,msg:'委托不存在或无权访问'}; });
  await h.page.onShow();
  await pending.select();
  assert.equal(uploads,1);
  assert.equal(h.page.data.platformStatus,'degraded');
  assert.equal(h.page.data.form.confirmationFile,undefined);
  assert.equal(h.page.data.fields.length,0);
  assert.match(h.page.data.error,/无权访问/);
});

for(const role of ['sales','sales-lead','boss'])test(role+' customer links open quotation while existing commission links keep their records',async()=>{
  for(const options of [{view:'submit',customerId:'90071992547409971'}, {view:'submit',id:'90071992547409971'}, {view:'submit',commissionId:'90071992547409972'}]){
    const h=fixture(role);await h.open(options);
    assert.equal(h.calls.length,0);assert.equal(h.routes.length,1);
    assert.equal(h.routes[0].url,options.commissionId?'/pages/external-entrust/index?commissionId=90071992547409972':'/pages/customer-flow/index?customerId=90071992547409971&step=QUOTATION');
    assert.equal(h.page.data.fields.length,0);assert.equal(h.page.data.primary,'');
  }
});

for(const view of ['admin','projects'])test('retired '+view+' workbench has a current-home fallback and no role can activate it',async()=>{
  for(const role of ['sales','sales-lead','boss','engineer','finance','finance-lead','hq-design-admin','hq-finance']){
    const h=fixture(role);await h.open({view});
    assert.match(h.text(),/旧设计工作台已停用/);assert.match(h.text(),/返回当前工作台/);
    assert.doesNotMatch(h.text(),/今日待办|最近办理|项目加载中|补充设计需求/);
    assert.equal(h.calls.length,0);h.page.goHome();assert.deepEqual(h.routes,[{home:true}]);
  }
});

test('logged-out historical links keep the exact original document through login',async()=>{
  const h=fixture('engineer',false),id='90071992547409972';
  const options={view:'receive',commissionId:id,history:'1'};
  await h.open(options);assert.match(h.text(),/登录后查看/);assert.equal(h.calls.length,0);
  h.page.goHome();
  assert.equal(h.routes[0].url,'/pages/account/index?view=login&return='+encodeURIComponent('/pages/workflow/commission/index?view=receive&commissionId='+id+'&history=1'));
  h.login();h.reply(()=>({commission:{id,customerId:'90071992547409971',customerName:'历史客户',workflowMode:'LEGACY',status:'ACCEPTED'},submissions:[],handovers:[],progress:[],dispatches:[],allowedActions:[]}));
  await h.page.onShow();
  assert.equal(h.calls[0].url,'/franchise/commissions/'+id);assert.equal(h.page.data.customer.name,'历史客户');
  assert.equal(h.page.data.primary,'');assert.equal(h.page.data.canReturn,false);
});

test('historical originals retain the frozen brief, budget, fee and attachment without reopening new submission',async()=>{
  const h=fixture('finance'),id='90071992547409972',brief={projectName:'原委托项目',specialNeeds:'保留历史需求',customer:{name:'原客户',address:'原建房地址'}};
  h.reply(()=>({commission:{id,customerId:'90071992547409971',customerName:'历史客户',workflowMode:'LEGACY',status:'DESIGNING',submissionVersion:2},
    submissions:[{version:2,mode:'AREA_FULL',schemeSnapshot:JSON.stringify({designBrief:brief}),budgetVersion:3,width:12,depth:10,floors:2,area:240,totalCents:240000,rateCents:1000,pricingVersion:4,scope:'原交付范围',attachmentAssetId:'90071992547409973'}],
    handovers:[],progress:[],dispatches:[],allowedActions:['commission-submit']}));
  await h.open({view:'progress',commissionId:id,history:'1'});
  assert.equal(h.page.data.hasOrderSheet,true);assert.equal(h.page.data.orderSheet.title,'原委托项目');
  assert.equal(h.page.data.orderSheet.version,2);assert.equal(h.page.data.orderSheet.budgetVersion,3);
  assert.ok(h.page.data.rows.some(row=>row.file?.assetId==='90071992547409973'));
  assert.match(h.text(),/保留历史需求/);assert.match(h.text(),/保存委托单图片/);assert.doesNotMatch(h.text(),/预览委托单|补充设计需求/);
  h.page.historyOnly=false;h.page.action='commission-submit';await h.page.submit();
  assert.match(h.page.data.error,/旧委托新增已停用/);assert.equal(h.calls.filter(call=>call.method==='POST').length,0);
});

test('an old submit link outside business roles has a safe original-document fallback when no legacy record exists',async()=>{
  const h=fixture('engineer');await h.open({view:'submit',customerId:'90071992547409971'});
  assert.match(h.text(),/暂无可查看的历史委托/);assert.match(h.text(),/返回当前工作台/);
  assert.equal(h.page.data.customer,null);assert.equal(h.page.data.fields.length,0);assert.equal(h.page.data.primary,'');
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].method,'GET');
});

test('customer-scoped historical originals keep the existing authorized customer information fallback',async()=>{
  const h=fixture('finance'),id='90071992547409972';
  h.reply(()=>({customerId:'90071992547409971',commissionId:id,customerName:'原客户',customerInfo:{name:'原客户',address:'已授权的原客户地址'},
    commission:{commission:{id,customerId:'90071992547409971',status:'DESIGNING',submissionVersion:1},
      submissions:[{version:1,text:'早期文字需求'}],handovers:[],progress:[],dispatches:[],allowedActions:[]}}));
  await h.open({view:'progress',customerId:'90071992547409971',history:'1'});
  assert.match(h.text(),/早期文字需求/);assert.match(h.text(),/已授权的原客户地址/);
  assert.equal(h.page.data.hasOrderSheet,true);assert.equal(h.page.data.designBriefEnabled,false);
});

test('old design edit links read the original record without reviving retired actions from stale server hints',async()=>{
  const id='90071992547409972';
  for(const view of ['feedback','complete','dispatch']){
    const h=fixture(view==='feedback'?'sales':'hq-design-admin');
    h.reply(()=>({commission:{id,customerId:'90071992547409971',customerName:'历史客户',workflowMode:'LEGACY',status:'DESIGNING',submissionVersion:2},
      submissions:[{version:2,text:'原需求'}],handovers:[],dispatches:[],progress:[{seq:1,kind:'FEEDBACK',note:'原修改意见'}],
      allowedActions:['commission-feedback','design-complete','design-dispatch','fee-decide']}));
    await h.open({view,commissionId:id});
    assert.equal(h.page.data.view,'progress');assert.equal(h.page.data.fields.length,0);assert.equal(h.page.data.primary,'');
    assert.match(h.text(),/原修改意见/);assert.doesNotMatch(h.text(),/批准本版费用|登记客户修改意见|上传并下发成果|线下完成说明/);
    assert.equal(h.page.decideFee,undefined);assert.equal(h.page.openFeedback,undefined);
    await h.page.submit();assert.equal(h.calls.filter(call=>call.method==='POST').length,0);
    for(const action of ['commission-feedback','design-complete','design-dispatch','fee-decide'])assert.throws(()=>h.page.commandPayload(action),/旧设计办理已停用/);
  }
});

test('the existing authorized rule entries retain original versions and amounts as read-only records',async()=>{
  for(const [view,role,url] of [['policy','boss','/franchise/design-policies/current'],['pricing','hq-design-admin','/franchise/design-pricing-policies/current']]){
    const h=fixture(role);
    h.reply(()=>({version:4,totalCents:123400,firstCents:50000,rateCents:1000,scope:'原交付范围',recipient:'原收款主体'}));
    await h.open({view});
    assert.equal(h.calls.length,1);assert.equal(h.calls[0].method,'GET');assert.equal(h.calls[0].url,url);
    assert.equal(h.page.data.fields.length,0);assert.equal(h.page.data.primary,'');
    assert.match(h.text(),/V4/);assert.match(h.text(),/原交付范围/);assert.match(h.text(),/原收款主体/);assert.match(h.text(),/原规则仅供查阅/);
    assert.match(h.text(),view==='policy'?/1,234.00/:/10.00/);
    assert.doesNotMatch(h.text(),/保存计价规则|保存历史授权规则|批准本版费用/);
    h.page.data.form={total:'9999',rate:'200'};await h.page.submit();
    assert.equal(h.calls.filter(call=>call.method==='POST').length,0);
  }
});

test('rule reads keep their original role restriction',async()=>{
  for(const view of ['policy','pricing'])for(const role of ['sales','engineer','finance','hq-finance']){
    const h=fixture(role);await h.open({view});
    assert.equal(h.calls.length,0);assert.equal(h.page.data.fields.length,0);assert.equal(h.page.data.primary,'');
    assert.equal(h.page.data.platformStatus,'degraded');
  }
});

test('old pay and paid links preserve the original historical receipt and never create another payment',async()=>{
  const id='90071992547409972',order={commissionId:id,submissionVersion:2,number:'原模拟记录',status:'PAID',amountCents:123400};
  for(const view of ['pay','paid']){
    const h=fixture('finance');
    h.reply(url=>url.endsWith('/simulated-payment-receipt')?order:{commission:{id,customerId:'90071992547409971',customerName:'原客户',workflowMode:'LEGACY',status:'DESIGNING'},
      submissions:[],handovers:[],progress:[],dispatches:[],simulatedPayment:order,allowedActions:[]});
    await h.open({view,commissionId:id});
    assert.equal(h.page.data.paymentOrder.status,'PAID');assert.equal(h.page.data.paymentOrder.number,'原模拟记录');
    assert.equal(h.page.data.primary,'');assert.equal(h.page.data.fields.length,0);
    assert.match(h.text(),/不计入实际收支/);assert.doesNotMatch(h.text(),/登记付款|确认支付|选择模拟登记方式/);
    await h.page.submit();assert.equal(h.calls.filter(call=>call.method==='POST').length,0);
    assert.ok(h.calls.every(call=>call.url.startsWith('/franchise/commissions/'+id)));
  }
});
