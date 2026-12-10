const test = require('node:test');
const assert = require('node:assert/strict');
const {connect} = require('./role-page-runtime.cjs');
const auth = require('../miniprogram/api/auth');
const http = require('../miniprogram/api/http');
const engineering = require('../miniprogram/api/franchise/engineering');
const Hub = require('../miniprogram/pages/build/project-home');

const current = () => getCurrentPages().at(-1);
const flush = async () => { for (let i=0;i<24;i++) await new Promise(resolve => setImmediate(resolve)); };
const saveSelector = 'button[data-action="site"]';
const retrySelector = 'button[bindtap="retrySite"]';
let sequence = 9200;

async function fixture() {
  const runtime = await connect({lifecycles:true});
  const id = String(++sequence);
  const post = {postId:'91',userId:'7',orgId:'19',orgType:'store',roleCode:'engineer',
    permissions:['franchise:engineering:query','franchise:engineering:write']};
  const reader = {...post,postId:'92',userId:'8',orgId:'20',permissions:['franchise:engineering:query']};
  auth.saveLogin({accessToken:'pr532-fixture',userId:'7'});
  auth.savePosts([post,reader]);
  auth.switchPost(post.postId);
  const state = {id, post, reader, detail:{id,name:'合成工程',status:'IN_PROGRESS',managerUserId:'7',
    actualStartAt:'2026-11-29',nodes:[{id:'801',name:'开工',status:'DONE',milestone:'START'},
      {id:'802',name:'主体一层',status:'IN_PROGRESS'}, {id:'803',name:'屋面',status:'PENDING'}]},
    requests:[], commands:[], uploads:[], receiptQueries:[], ledger:new Map(), mode:'saved', hold:[]};
  const projectRoot = '/admin-api/franchise/engineering/'+id;
  wx.showActionSheet = ({success}) => success({tapIndex:0});
  wx.chooseMedia = ({success}) => success({tempFiles:[{tempFilePath:'/tmp/pr532-fixture-'+id+'.jpg'}]});
  wx.saveFile = ({tempFilePath,success}) => success({savedFilePath:tempFilePath});
  wx.getFileSystemManager = () => ({readFile:({success})=>success({data:'/9j/4AAQ'}),statSync:()=>({size:6})});
  wx.base64ToArrayBuffer = data => Buffer.from(data,'base64');
  wx.request = req => {
    const url = new URL(req.url);
    const {pathname} = url;
    const method = req.method || 'GET';
    const reply = (data,code=0,msg) => setImmediate(() => req.success({statusCode:200,data:{code,data,msg}}));
    state.requests.push({pathname,method});
    if (pathname.endsWith('/upload-tickets')) return reply({assetId:'7100',uploadUrl:'https://fixture.invalid/site.jpg'});
    if (url.hostname==='fixture.invalid') {
      state.uploads.push(method);
      if (state.uploadFail) return setImmediate(() => req.fail({errMsg:'request:fail timeout'}));
      if (state.uploadHold) { state.hold.push(() => reply({})); return; }
      return reply({});
    }
    if (pathname.endsWith('/assets/7100/complete')) return reply({uploadStatus:'ACCEPTED'});
    if (pathname===projectRoot+'/site-records/receipt' && method==='GET') {
      state.receiptQueries.push({nodeId:req.data.nodeId,key:req.header['Idempotency-Key']});
      state.releaseReceipt = receipt => reply(receipt);
      state.failReceipt = statusCode => statusCode
        ? req.success({statusCode})
        : req.fail({errMsg:'request:fail timeout'});
      return;
    }
    if (pathname===projectRoot+'/site-records' && method==='POST') {
      const key = Object.entries(req.header).find(([name])=>name.toLowerCase()==='idempotency-key')?.[1];
      assert.ok(key);
      state.commands.push({key,body:req.data});
      let row = state.ledger.get(key);
      if (!row) {
        if (state.concurrent && !state.concurrentAdded) {
          state.concurrentAdded = true;
          state.ledger.set('seed-7999',{id:'7999',node_id:'802',note:'同一说明',occurred_at:'2026-12-05',
            file_asset_ids:'["7002"]',completion:false,corrections:'[]'});
        }
        row = {id:state.firstRecordId && state.commands.length===1 ? state.firstRecordId : String(8000+state.ledger.size),
          node_id:req.data.nodeId,note:state.trimServerNotes ? req.data.note.trim() : req.data.note,
          occurred_at:req.data.occurredAt,file_asset_ids:JSON.stringify(req.data.fileAssetIds),completion:false,corrections:'[]'};
        state.ledger.set(key,row);
      }
      if (state.mode==='timeout') return setImmediate(() => req.fail({errMsg:'request:fail timeout'}));
      if (state.mode==='conflict') return reply(null,409,'原记录回查暂未完成');
      if (state.mode==='candidate') return reply({id:row.id,uncertain:true});
      if (state.mode==='deferred') { state.hold.push(() => reply({id:row.id})); return; }
      if (state.mode==='deferred-fail') {
        state.hold.push(() => req.fail({errMsg:'request:fail timeout'}));
        return;
      }
      const backendResult=()=>({records:{records:[...state.ledger.values()].sort((a,b)=>a.occurred_at.localeCompare(b.occurred_at)
        || (state.reverseTies ? Number(b.id)-Number(a.id) : 0)).map(record=>({
        id:record.id,nodeId:record.node_id,note:record.note,occurredAt:record.occurred_at,
        fileAssetIds:record.file_asset_ids,completion:record.completion,corrections:record.corrections}))}});
      if (state.mode==='backend-frozen-deferred') {
        const snapshot=backendResult();
        state.hold.push(() => reply(snapshot));
        return;
      }
      if (state.mode==='backend-deferred') {
        state.hold.push(() => reply(backendResult()));
        return;
      }
      if (state.mode==='backend-deferred-uncertain') {
        state.hold.push(() => {
          const body=backendResult();
          const shaped=state.transformReceipt ? state.transformReceipt(body,row) : {...body,recordId:row.id};
          return reply({...shaped,uncertain:true});
        });
        return;
      }
      if (state.mode==='backend') {
        return state.createdId ? reply({createdId:row.id,...backendResult()}) : reply(backendResult());
      }
      return reply({id:row.id});
    }
    if (pathname===projectRoot || pathname===projectRoot+'/site-records') {
      if (state.rejectDetail || (state.denyOtherOrg && auth.currentApiPost()?.orgId !== post.orgId)) return reply(null,1115000000,'工程不存在或无权查看');
      const siteRecords = state.hideReadback ? [] : [...state.ledger.values()].sort((a,b)=>
        b.occurred_at.localeCompare(a.occurred_at) || Number(b.id)-Number(a.id));
      if (pathname===projectRoot && state.holdNextDetail) {
        state.holdNextDetail = false;
        const snapshot = {...state.detail,siteRecords};
        state.releaseDetail = () => reply(snapshot);
        return;
      }
      return reply(pathname===projectRoot ? {...state.detail,siteRecords} : {records:siteRecords});
    }
    if (state.otherProjectId && pathname==='/admin-api/franchise/engineering/'+state.otherProjectId) {
      return reply({...state.detail,id:state.otherProjectId,siteRecords:[]});
    }
    if (pathname.endsWith('/collections')) return reply({stages:[],records:[]});
    if (pathname.endsWith('/materials/summary')) return reply({projectId:id,plans:[]});
    return reply(pathname.endsWith('/settle-summary') ? {} : []);
  };
  state.url = Hub.url(id,'progress',{tab:'site',nodeId:'802',focus:'record'});
  state.open = async (url=state.url,method='reLaunch') => {
    await runtime.callWxMethod(method,{url});
    await flush();
    return runtime.currentPage();
  };
  state.back = async () => { await runtime.callWxMethod('navigateBack'); await flush(); return runtime.currentPage(); };
  state.detailReads = () => state.requests.filter(({pathname,method}) => pathname===projectRoot && method==='GET').length;
  return state;
}
async function draft(screen,note='隔离现场') {
  if (!await screen.$(saveSelector)) throw Error(JSON.stringify({path:screen.path,entry:current().entry, error:current().data.error, routeNotice:current().data.routeNotice,p:current().data.p?.id,node:current().data.node?.id,actions:current().data.actions,post:auth.currentApiPost(),url:current().data.recoveryUrl}));
  await (await screen.$('picker[data-key="date"]')).trigger('change',{value:'2026-12-05'});
  await (await screen.$('textarea[data-key="note"]')).input(note);
  await (await screen.$('button[bindtap="upload"][data-key="file"]')).tap();
}
async function submit(screen) {
  await (await screen.$(saveSelector)).tap();
  await flush();
}

test('保存成功一条，成功后应退出待确认态并容许下一条',async()=>{
  const f=await fixture();
  const screen=await f.open();
  await draft(screen);
  await submit(screen);
  assert.equal(f.commands.length,1);
  assert.equal(f.ledger.size,1);
  assert.deepEqual(current().data.siteRecords.map(row=>row.id),['8000']);
  assert.deepEqual({state:current().data.siteSaveState, save:!!await screen.$(saveSelector)},
    {state:'',save:true});
  assert.deepEqual({note:current().data.form.note,file:current().data.form.file,files:current().data.form.files},
    {note:'',file:null,files:[]});
  await submit(screen);
  assert.equal(f.commands.length,1);
  await draft(screen,'下一条现场');await submit(screen);
  assert.equal(f.ledger.size,2);
  assert.equal(f.commands[1].body.note,'下一条现场');
});

async function beginColdReceiptLookup(f) {
  const key = 'eng-site-1796565361000-187';
  const slot = `eng-site-receipt-v1:${http.tenantId()}:${f.post.orgId}:${f.post.userId}:${f.post.postId}:${f.id}:802`;
  wx.setStorageSync(slot,key);
  const screen = await f.open();
  const retry = await screen.$(retrySelector);
  assert.ok(retry);
  const lookup = retry.tap();
  await flush();
  assert.deepEqual(f.receiptQueries,[{nodeId:'802',key}]);
  return {key,slot,lookup,screen};
}

for (const resume of ['重开页面','返回原页面']) {
 test(`冷启动 SAVED 早于${resume}的旧详情时自动读回准确记录`,async()=>{
  const f = await fixture();
  const decoy = {id:'7999',node_id:'802',note:'同日同说明',occurred_at:'2026-12-05',file_asset_ids:'["7001"]'};
  f.ledger.set('decoy',decoy);
  const {lookup,key,slot} = await beginColdReceiptLookup(f);
  const back = resume==='返回原页面';
  if (back) await f.open(Hub.url(f.id,'overview'),'navigateTo');
  const beforeResume = f.detailReads();
  f.holdNextDetail = true;
  const reopened = back ? await f.back() : await f.open();
  assert.equal(typeof f.releaseDetail,'function');
  const firstReads = f.detailReads();
  assert.equal(firstReads,beforeResume+1);
  f.ledger.set(key,{...decoy,id:'8000',file_asset_ids:'["7100"]'});

  f.releaseReceipt({state:'SAVED',recordId:'8000'});
  await lookup;
  assert.equal(f.detailReads(),firstReads);
  assert.equal(wx.getStorageSync(slot),key);
  assert.equal(await reopened.$(saveSelector),null);

  f.holdNextDetail = true;
  f.releaseDetail();
  await flush();
  assert.equal(f.detailReads(),firstReads+1,'旧详情回包后应自动发起一次权威刷新');
  assert.equal(await (await reopened.$('text.eng-name')).text(),'正在核对现场记录');
  assert.equal(await reopened.$(retrySelector),null);
  f.releaseDetail();
  await flush();
  assert.equal(f.detailReads(),firstReads+1);
  assert.deepEqual(authorityPair(current()),{'7999':['7001'],'8000':['7100']});
  assert.ok(await reopened.$('view.node-site-records'));
  assert.ok(await reopened.$(saveSelector));
  assert.equal(await reopened.$(retrySelector),null);
  assert.equal(wx.getStorageSync(slot),undefined);
  assert.equal(f.receiptQueries.length,1);
  assert.deepEqual(f.commands,[]);
 });
}

test('冷启动只读核对期间在页面上显示正在核对',async()=>{
  const f = await fixture();
  const {lookup,screen} = await beginColdReceiptLookup(f);
  const headline = await (await screen.$('text.eng-name')).text();
  f.releaseReceipt({state:'NO_RECEIPT'});
  await lookup;
  assert.equal(headline,'正在核对现场记录');
  assert.deepEqual(f.commands,[]);
});

for (const [order,result] of [
  ['详情先到','SAVED'],
  ['详情先到','超时'],
  ['回执先到','超时'],
  ['详情先到','404'],
  ['回执先到','404']
]) {
  test(`重进现场页，${order}的冷启动核对收到 ${result}`,async()=>{
    const f = await fixture();
    const {lookup,key,slot} = await beginColdReceiptLookup(f);
    f.holdNextDetail = true;
    const reopened = await f.open();
    assert.equal(typeof f.releaseDetail,'function');
    const reads = f.detailReads();
    const releaseReceipt = () => result==='SAVED'
      ? f.releaseReceipt({state:'SAVED',recordId:'8000'})
      : f.failReceipt(result==='404' ? 404 : undefined);
    if (result==='SAVED') {
      f.ledger.set(key,{id:'8000',node_id:'802',note:'原现场记录',occurred_at:'2026-12-05',
        file_asset_ids:'["7100"]',completion:false,corrections:'[]'});
    }
    if (order==='详情先到') {
      f.releaseDetail();
      await flush();
      assert.equal(await (await reopened.$('text.eng-name')).text(),'正在核对现场记录');
      assert.equal(await reopened.$(retrySelector),null);
      releaseReceipt();
      await lookup;
    } else {
      releaseReceipt();
      await lookup;
      assert.equal(f.detailReads(),reads);
      assert.equal(wx.getStorageSync(slot),key);
      f.releaseDetail();
    }
    await flush();
    assert.equal(current().data.busy,false);
    assert.equal(f.receiptQueries.length,1);
    assert.deepEqual(f.commands,[]);
    assert.deepEqual(f.uploads,[]);
    if (result==='SAVED') {
      assert.equal(f.detailReads(),reads+1);
      assert.deepEqual(authorityPair(current()),{'8000':['7100']});
      assert.ok(await reopened.$('view.node-site-records'));
      assert.ok(await reopened.$(saveSelector));
      assert.equal(wx.getStorageSync(slot),undefined);
    } else {
      assert.equal(f.detailReads(),reads);
      assert.match(current().data.error,/暂时无法核对/);
      assert.equal(wx.getStorageSync(slot),key);
      assert.ok(await reopened.$(retrySelector));
      assert.equal(Boolean(await reopened.$('button[bindtap="setAsideSiteReceipt"]')),result==='404');
      assert.equal(await reopened.$(saveSelector),null);
    }
  });
}

for (const destination of ['岗位','工程','节点']) {
  test(`冷启动重进的旧详情不能在切换${destination}后触发刷新`,async()=>{
    const f = await fixture();
    const {lookup,key,slot} = await beginColdReceiptLookup(f);
    f.holdNextDetail = true;
    await f.open();
    assert.equal(typeof f.releaseDetail,'function');
    f.releaseReceipt({state:'SAVED',recordId:'8000'});
    await lookup;

    let url = f.url;
    if (destination==='岗位') auth.switchPost(f.reader.postId);
    if (destination==='工程') {
      f.otherProjectId = String(100000+Number(f.id));
      url = Hub.url(f.otherProjectId,'progress',{tab:'site',nodeId:'802',focus:'record'});
    }
    if (destination==='节点') url = Hub.url(f.id,'node',{nodeId:'803'});
    const other = await f.open(url);
    assert.equal(current().data.p.id,f.otherProjectId || f.id);
    assert.equal(current().data.node.id,destination==='节点' ? '803' : '802');
    const before = f.requests.length;
    f.releaseDetail();
    await flush();
    assert.equal(f.requests.length,before);
    assert.equal(await other.$(retrySelector),null);
    assert.deepEqual(current().data.siteRecords,[]);
    assert.equal(wx.getStorageSync(slot),key);
    assert.equal(f.receiptQueries.length,1);
    assert.deepEqual(f.commands,[]);
  });
}

test('同身份关闭重进应自动核对或保留旧票入口，不能重新产生新单',async()=>{
  const f=await fixture();
  f.mode='timeout';f.hideReadback=true;
  let screen=await f.open();
  await draft(screen);
  await submit(screen);
  assert.ok(await screen.$(retrySelector));
  const first=f.commands[0];
  const before=http.sessionGeneration();
  await f.open(Hub.url(f.id,'overview'));
  screen=await f.open();
  const details={siteState:current().data.siteSaveState,retry:!!await screen.$(retrySelector),
    save:!!await screen.$(saveSelector),sameSession:before===http.sessionGeneration()};
  if (details.retry) { f.mode='saved';await (await screen.$(retrySelector)).tap();await flush(); }
  else if (details.save) { await draft(screen); await submit(screen); }
  assert.deepEqual({details, count:f.ledger.size, commands:f.commands.map(x=>x.key)},
    {details:{siteState:'unknown',retry:true,save:false,sameSession:true},count:1,commands:[first.key,first.key]});
});

test('同页未知回执真实核对按钮重发原键原载荷，且不再上传',async()=>{
  const f=await fixture();
  f.mode='timeout';
  const screen=await f.open();
  await draft(screen);
  await submit(screen);
  const start=f.commands[0];
  const retry=await screen.$(retrySelector);
  assert.ok(retry);
  assert.equal(await screen.$(saveSelector),null);
  assert.equal(current().data.form.note,'隔离现场');
  f.mode='saved';
  await retry.tap();await flush();
  assert.deepEqual(f.commands,[start,start]);
  assert.equal(f.ledger.size,1);
  assert.deepEqual(f.uploads,['PUT']);
  assert.deepEqual(current().data.siteRecords.map(row=>row.id),['8000']);
  assert.deepEqual({note:current().data.form.note,file:current().data.form.file,files:current().data.form.files},
    {note:'',file:null,files:[]});
});

test('已交付且现场入口变只读，未决票不得继续提交',async()=>{
  const f=await fixture();
  f.mode='timeout';
  let screen=await f.open();
  await draft(screen);await submit(screen);
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  f.detail.closure={deliveredAt:'2026-12-06'};
  screen=await f.back();
  assert.ok(current().data.p.delivery);
  assert.equal(await screen.$(saveSelector),null);
  const retry=await screen.$(retrySelector);
  if (retry) await retry.tap();
  assert.deepEqual({retry:!!retry,requests:f.commands.length},{retry:false,requests:1});
});

test('归档及换组织身份和节点后，原保存/核对控件不可写原对象',async()=>{
  const f=await fixture();
  f.mode='timeout';
  let screen=await f.open();
  await draft(screen);await submit(screen);
  const staleRetry=await screen.$(retrySelector);
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  f.detail.status='ARCHIVED';
  f.detail.closure={archivedAt:'2026-12-06'};
  screen=await f.back();
  assert.equal(await screen.$(saveSelector),null);
  assert.equal(await screen.$(retrySelector),null);
  assert.equal(await screen.$('button[bindtap="pickSite"]'),null);
  assert.ok(current().data.siteRecords.every(row=>!row.canCorrect));
  await staleRetry.tap();
  auth.switchPost(f.reader.postId);
  screen=await f.open();
  assert.equal(await screen.$(saveSelector),null);
  assert.equal(await screen.$(retrySelector),null);
  await staleRetry.tap();
  auth.switchPost(f.post.postId);
  screen=await f.open(Hub.url(f.id,'progress',{tab:'site',nodeId:'803',focus:'record'}));
  assert.equal(current().data.node.id,'803');
  assert.deepEqual(current().data.siteRecords,[]);
  assert.equal(await screen.$(retrySelector),null);
  await staleRetry.tap();
  assert.equal(f.commands.length,1);
});

test('上传断开时无现场 POST，保留草稿和可重试保存',async()=>{
  const f=await fixture();
  f.uploadFail=true;
  const screen=await f.open();
  await draft(screen);await submit(screen);
  assert.equal(f.commands.length,0);
  assert.equal(f.uploads.length,1);
  assert.equal(current().data.form.note,'隔离现场');
  assert.ok(await screen.$(saveSelector));
  assert.equal(await screen.$(retrySelector),null);
  f.uploadFail=false;
  await submit(screen);
  assert.equal(f.ledger.size,1);
});

test('上传途中切换组织身份，原页迟到响应不能跨身份发现场 POST',async()=>{
  const f=await fixture();
  f.uploadHold=true;
  const screen=await f.open();
  await draft(screen);
  const pending=(await screen.$(saveSelector)).tap();
  await flush();
  assert.equal(f.hold.length,1);
  auth.switchPost(f.reader.postId);
  const other=await f.open();
  f.hold.shift()();
  await pending;await flush();
  assert.equal(await other.$(saveSelector),null);
  assert.equal(await other.$(retrySelector),null);
  assert.equal(f.commands.length,0);
});

for (const result of ['完成','失败']) {
  test(`切岗后上传${result}，回原岗位可重新保存未提交草稿`,async t=>{
    const f=await fixture();
    const firstUpload=Promise.withResolvers();
    const originalUpload=engineering.uploadVoucher;
    const uploads=[];
    t.mock.method(engineering,'uploadVoucher',(path,type)=>{
      uploads.push(path);
      return uploads.length===1 ? firstUpload.promise : originalUpload(path,type);
    });
    let screen=await f.open();
    await draft(screen,'切岗前草稿');
    const firstFile=current().data.form.files[0];
    current().setData({'form.files':[firstFile,{name:'另一张.jpg',path:'/tmp/pr532-second.jpg'}]});
    const saving=(await screen.$(saveSelector)).tap();
    await flush();
    assert.equal(uploads.length,1);
    auth.switchPost(f.reader.postId);
    screen=await f.open();
    if(result==='完成')firstUpload.resolve('7100');
    else firstUpload.reject({code:0,msg:'身份已切换，请重新选择文件'});
    await saving;await flush();
    assert.equal(uploads.length,1);
    assert.equal(f.commands.length,0);
    assert.equal(await screen.$(saveSelector),null);
    auth.switchPost(f.post.postId);
    screen=await f.open();
    assert.equal(current().data.busy,false);
    assert.equal(current().data.form.note,'切岗前草稿');
    assert.equal(await screen.$(retrySelector),null);
    assert.ok(await screen.$(saveSelector));
    await submit(screen);
    assert.equal(f.commands.length,1);
    assert.equal(f.ledger.size,1);
  });
}

test('切岗后现场 POST 拒绝回包，回原岗位仍可核对原请求',async()=>{
  const f=await fixture();
  f.mode='deferred-fail';f.hideReadback=true;
  let screen=await f.open();
  await draft(screen);
  const saving=(await screen.$(saveSelector)).tap();
  await flush();
  const original=f.commands[0];
  assert.ok(original);
  auth.switchPost(f.reader.postId);
  screen=await f.open();
  f.hold.shift()();
  await saving;await flush();
  assert.equal(await screen.$(retrySelector),null);
  auth.switchPost(f.post.postId);
  screen=await f.open();
  assert.equal(current().data.busy,false);
  const retry=await screen.$(retrySelector);
  assert.ok(retry);
  assert.equal(await screen.$(saveSelector),null);
  f.mode='backend';f.hideReadback=false;
  await retry.tap();await flush();
  assert.deepEqual(f.commands,[original,original]);
  assert.equal(f.uploads.length,1);
  assert.equal(f.ledger.size,1);
});

test('普通现场与节点页回看同一服务端记录和凭据',async()=>{
  const f=await fixture();
  let screen=await f.open();
  await draft(screen);await submit(screen);
  const rows=[...f.ledger.values()];
  for(let i=1;i<=3;i++) f.ledger.set('seed-'+i,{...rows[0],id:String(8000-i),note:'旧记录 '+i,file_asset_ids:'[]'});
  for(const url of [Hub.url(f.id,'node',{nodeId:'802',focus:'site'}),f.url]) {
    screen=await f.open(url);
    assert.deepEqual(current().data.siteRecords.map(row=>row.id),[rows[0].id,'7999','7998','7997']);
    await (await screen.$('button.record-more[data-section="site"]')).tap();
    assert.match(await (await screen.$('.node-site-records')).text(),/隔离现场/);
    assert.deepEqual(current().data.siteRecords[0].files,[{assetId:'7100'}]);
    // Verify the readback asset in Page state. Preview execution is an independent native check.
  }
  assert.equal(f.commands.length,1);
});
test('换组织后切回原权限，已提交但无回执的原单不能用新键重做',async()=>{
  const f=await fixture();
  f.mode='timeout';f.hideReadback=true;
  let screen=await f.open();
  await draft(screen);await submit(screen);
  const first=f.commands[0];
  auth.switchPost(f.reader.postId);
  screen=await f.open();
  assert.equal(await screen.$(retrySelector),null);
  assert.equal(await screen.$(saveSelector),null);
  auth.switchPost(f.post.postId);
  screen=await f.open();
  const retry=await screen.$(retrySelector);
  const save=await screen.$(saveSelector);
  f.mode='saved';
  if (retry) await retry.tap();
  else if(save) { await draft(screen);await save.tap(); }
  assert.deepEqual({keys:f.commands.map(x=>x.key),records:f.ledger.size},
    {keys:[first.key,first.key],records:1});
});

test('带ID的未知回执应在已读到同一服务端记录后解除待确认',async()=>{
  const f=await fixture();
  f.mode='candidate';
  let screen=await f.open();
  await draft(screen);await submit(screen);
  const row=current().data.siteRecords.find(item=>item.id==='8000');
  assert.equal(row.uncertain,true);
  assert.equal(row.canCorrect,false);
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  screen=await f.back();
  assert.equal(current().data.siteRecords.filter(item=>item.id==='8000').length,1);
  assert.deepEqual({retry:!!await screen.$(retrySelector), save:!!await screen.$(saveSelector)},
    {retry:false,save:true});
});

test('现有后端 records 响应应直接确认并回显新保存的一条',async()=>{
  const f=await fixture();
  f.mode='backend';
  const screen=await f.open();
  await draft(screen);
  await submit(screen);
  assert.equal(f.commands.length,1);
  assert.equal(f.ledger.size,1);
  const rendered=await (await screen.$('.record-page')).text();
  assert.deepEqual({ids:current().data.siteRecords.map(row=>row.id),
    unknown:rendered.includes('现场保存结果待确认'),save:!!await screen.$(saveSelector)},
    {ids:['8000'],unknown:false,save:true});
});

test('按发生日期排序的全工程回执必须回显刚补录的较早记录',async()=>{
  const f=await fixture();
  f.mode='backend';
  f.ledger.set('existing',{id:'7999',node_id:'802',note:'已有较晚记录',occurred_at:'2026-12-06',
    file_asset_ids:'[]',completion:false,corrections:'[]'});
  const screen=await f.open();
  await draft(screen,'补录前一日');await submit(screen);
  const newRow=[...f.ledger.values()].find(row=>row.note==='补录前一日');
  assert.ok(newRow);
  assert.deepEqual({row:current().data.siteRecords.find(row=>row.id===newRow.id)?.note,
    waiting:current().data.siteSaveState},{row:'补录前一日',waiting:''});
});

test('旧项目级现场链接切组织再切回后仍沿用原票',async()=>{
  const f=await fixture();
  f.mode='timeout';f.hideReadback=true;f.denyOtherOrg=true;
  const legacy='/pages/build/index?id='+f.id+'&view=site';
  let screen=await f.open(legacy);
  assert.equal(current().data.node.id,'802');
  await draft(screen);await submit(screen);
  const first=f.commands[0];
  auth.switchPost(f.reader.postId);
  screen=await f.open(legacy);
  assert.equal(current().data.p,null);
  assert.equal(await screen.$(retrySelector),null);
  auth.switchPost(f.post.postId);
  screen=await f.open(legacy);
  const retry=await screen.$(retrySelector);
  f.mode='saved';
  if(retry) await retry.tap();
  else if(await screen.$(saveSelector)) { await draft(screen);await submit(screen); }
  assert.deepEqual({retry:!!retry,commands:f.commands,records:f.ledger.size},
    {retry:true,commands:[first,first],records:1});
});

test('切换为同组织只读角色后返回旧页面，不展示原角色未确认候选',async()=>{
  const f=await fixture();
  f.mode='candidate';f.hideReadback=true;
  auth.savePosts([f.post,{...f.reader,orgId:f.post.orgId,userId:f.post.userId}]);
  let screen=await f.open();
  await draft(screen,'未确认原角色候选');await submit(screen);
  assert.deepEqual({rows:current().data.siteRecords,state:current().data.siteSaveState,
    retry:!!await screen.$(retrySelector),save:!!await screen.$(saveSelector)},
    {rows:[],state:'unknown',retry:true,save:false});
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  auth.switchPost(f.reader.postId);
  screen=await f.back();
  assert.equal(await screen.$(retrySelector),null);
  assert.equal(await screen.$(saveSelector),null);
  assert.deepEqual({rows:current().data.siteRecords,state:current().data.siteSaveState},
    {rows:[],state:''});
});

test('已交付成功迟到时不恢复写入口，也不能再次发POST',async()=>{
  const f=await fixture();
  f.mode='deferred';
  let screen=await f.open();
  await draft(screen);
  const pending=(await screen.$(saveSelector)).tap();
  await flush();
  assert.equal(f.commands.length,1);
  assert.equal(f.hold.length,1);
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  f.detail.closure={deliveredAt:'2026-12-06'};
  screen=await f.back();
  assert.ok(current().data.p.delivery);
  assert.equal(await screen.$(saveSelector),null);
  f.hold.shift()();
  await pending;await flush();
  const save=await screen.$(saveSelector);
  f.mode='saved';
  if(save) { await draft(screen,'不应保存');await submit(screen); }
  assert.deepEqual({save:!!save,commands:f.commands.length},{save:false,commands:1});
});

test('同组织同岗位更新为仅查询后，不能核对或新写原记录',async()=>{
  const f=await fixture();
  f.mode='timeout';
  let screen=await f.open();
  await draft(screen);await submit(screen);
  const staleRetry=await screen.$(retrySelector);
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  auth.savePosts([{...f.post,permissions:['franchise:engineering:query']}]);
  screen=await f.back();
  assert.equal(await screen.$(saveSelector),null);
  assert.equal(await screen.$(retrySelector),null);
  await staleRetry.tap();
  assert.equal(f.commands.length,1);
});

test('同节点同日同说明多条时，日期排序同日逆序仍应回显新ID和对应凭据',async()=>{
  const f=await fixture();
  f.mode='backend';f.reverseTies=true;
  for (const [id,asset] of [['7998','7001'],['7999','7002']]) {
    f.ledger.set('seed-'+id,{id,node_id:'802',note:'同一说明',occurred_at:'2026-12-05',
      file_asset_ids:JSON.stringify([asset]),completion:false,corrections:'[]'});
  }
  let screen=await f.open();
  await draft(screen,'同一说明');await submit(screen);
  const newest=[...f.ledger.values()].find(row=>row.id==='8002');
  assert.ok(newest);
  const immediate=current().data.siteRecords.filter(row=>row.id===newest.id).map(row=>row.files);
  for (const url of [Hub.url(f.id,'node',{nodeId:'802'}),f.url]) {
    screen=await f.open(url);
    assert.deepEqual(current().data.siteRecords.map(row=>row.id).sort(),['7998','7999','8002']);
    assert.deepEqual(current().data.siteRecords.find(row=>row.id===newest.id).files,[{assetId:'7100'}]);
  }
  assert.deepEqual({commands:f.commands.length,immediate},{commands:1,immediate:[[{assetId:'7100'}]]});
});

test('已有后端修剪前后空格时新记录仍应按真实ID立即回显',async()=>{
  const f=await fixture();
  f.mode='backend';f.trimServerNotes=true;
  const screen=await f.open();
  await draft(screen,'  现场补录  ');await submit(screen);
  assert.equal(f.commands.length,1);
  assert.deepEqual(current().data.siteRecords.map(row=>[row.id,row.note]),[['8000','现场补录']]);
});

test('待核对从另一实例打开后，只有新页面核对且重发原键原载荷',async()=>{
  const f=await fixture();
  f.mode='timeout';f.hideReadback=true;
  let screen=await f.open();
  const initialPage=current();
  await draft(screen);await submit(screen);
  const stale=await screen.$(retrySelector);
  const request=f.commands[0];
  screen=await f.open(f.url,'navigateTo');
  assert.notEqual(current(),initialPage);
  assert.equal(await screen.$(saveSelector),null);
  const retry=await screen.$(retrySelector);
  assert.ok(retry);
  await stale.tap();await flush();
  assert.equal(f.commands.length,1);
  f.mode='backend';f.hideReadback=false;
  await retry.tap();await flush();
  assert.deepEqual(f.commands,[request,request]);
  assert.deepEqual(f.uploads,['PUT']);
  assert.equal(f.ledger.size,1);
  screen=await f.back();
  assert.equal(await screen.$(retrySelector),null);
  assert.deepEqual(current().data.siteRecords.map(row=>row.id),['8000']);
});

test('同组织另一个可写岗位新开页面仅见自己的结果，返回原岗位恢复原票',async()=>{
  const f=await fixture();
  f.mode='candidate';f.hideReadback=true;
  auth.savePosts([f.post,{...f.post,postId:f.reader.postId,roleCode:'project-manager'}]);
  let screen=await f.open();
  await draft(screen,'原岗现场');await submit(screen);
  assert.deepEqual({rows:current().data.siteRecords,state:current().data.siteSaveState,
    retry:!!await screen.$(retrySelector),save:!!await screen.$(saveSelector)},
    {rows:[],state:'unknown',retry:true,save:false});
  const first=f.commands[0];
  auth.switchPost(f.reader.postId);
  screen=await f.open(f.url,'navigateTo');
  assert.equal(current().data.siteSaveState,'');
  assert.deepEqual(current().data.siteRecords,[]);
  assert.equal(await screen.$(retrySelector),null);
  f.mode='saved';
  await draft(screen,'另岗现场');await submit(screen);
  assert.deepEqual({rows:current().data.siteRecords,state:current().data.siteSaveState,
    retry:!!await screen.$(retrySelector),save:!!await screen.$(saveSelector)},
    {rows:[],state:'unknown',retry:true,save:false});
  assert.notEqual(f.commands[1].key,first.key);
  auth.switchPost(f.post.postId);
  screen=await f.back();
  const retry=await screen.$(retrySelector);
  assert.ok(retry);
  await retry.tap();await flush();
  assert.deepEqual(f.commands[2],first);
  assert.equal(f.ledger.size,2);
});

test('回到仍在栈内的原页面，其他组织无权读取时不能删除原岗未确认票',async()=>{
  const f=await fixture();
  f.mode='timeout';f.hideReadback=true;f.denyOtherOrg=true;
  const legacy='/pages/build/index?id='+f.id+'&view=site';
  const initial=await f.open(legacy);
  const oldPage=current();
  await draft(initial);await submit(initial);
  const first=f.commands[0];
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  auth.switchPost(f.reader.postId);
  const denied=await f.back();
  assert.equal(current(),oldPage);
  assert.equal(current().data.p,null);
  assert.match(current().data.error,/无权/);
  assert.equal(await denied.$(retrySelector),null);
  auth.switchPost(f.post.postId);
  const home=await f.open(legacy);
  const retry=await home.$(retrySelector);
  f.mode='saved';
  if (retry) await retry.tap();
  else if (await home.$(saveSelector)) { await draft(home);await submit(home); }
  assert.deepEqual({retry:!!retry,commands:f.commands,rows:f.ledger.size},
    {retry:true,commands:[first,first],rows:1});
});

test('转交付的页面收到迟到成功时应结束发送态但保持只读',async()=>{
  const f=await fixture();
  f.mode='deferred';
  let screen=await f.open();
  await draft(screen);
  const save=(await screen.$(saveSelector)).tap();
  await flush();
  assert.equal(f.hold.length,1);
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  f.detail.closure={deliveredAt:'2026-12-06'};
  screen=await f.back();
  assert.ok(current().data.p.delivery);
  f.hold.shift()();
  await save;await flush();
  assert.deepEqual({busy:current().data.busy,state:current().data.siteSaveState,
    write:!!await screen.$(saveSelector),retry:!!await screen.$(retrySelector),commands:f.commands.length},
    {busy:false,state:'',write:false,retry:false,commands:1});
});

test('同一岗位撤写权限后收到迟到成功，表单不恢复也没有二次POST',async()=>{
  const f=await fixture();
  f.mode='deferred';
  let screen=await f.open();
  await draft(screen);
  const handler=(await screen.$(saveSelector)).tap();
  await flush();
  assert.equal(f.hold.length,1);
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  auth.savePosts([{...f.post,permissions:['franchise:engineering:query']}]);
  screen=await f.back();
  f.hold.shift()();
  await handler;await flush();
  assert.deepEqual({busy:current().data.busy,state:current().data.siteSaveState,
    write:!!await screen.$(saveSelector),retry:!!await screen.$(retrySelector),commands:f.commands.length},
    {busy:false,state:'',write:false,retry:false,commands:1});
});

test('详情暂未回显已有同说明记录时，保存回执不能把新凭据挂在旧ID',async()=>{
  const f=await fixture();
  f.mode='backend';f.reverseTies=true;f.hideReadback=true;
  f.ledger.set('seed',{id:'7999',node_id:'802',note:'同一说明',occurred_at:'2026-12-05',
    file_asset_ids:'["7003"]',completion:false,corrections:'[]'});
  const screen=await f.open();
  await draft(screen,'同一说明');await submit(screen);
  assert.equal(f.ledger.size,2);
  const wrongRow=current().data.siteRecords.some(row=>row.id==='7999' && row.files[0]?.assetId==='7100');
  assert.deepEqual({newRow:current().data.siteRecords.some(row=>row.id==='8001' && row.files[0]?.assetId==='7100'),wrongRow,
    state:current().data.siteSaveState,retry:!!await screen.$(retrySelector),error:current().data.error},
    {newRow:true,wrongRow:false,state:'',retry:false,error:''});
});

test('并发同内容不同凭据时按原始凭据指纹归属',async()=>{
  const f=await fixture();
  f.mode='backend';f.concurrent=true;f.reverseTies=true;
  f.ledger.set('seed-7998',{id:'7998',node_id:'802',note:'同一说明',occurred_at:'2026-12-05',
    file_asset_ids:'["7001"]',completion:false,corrections:'[]'});
  let screen=await f.open();
  await draft(screen,'同一说明');await submit(screen);
  const own=[...f.ledger.values()].find(row=>row.id==='8002');
  assert.ok(own);
  assert.deepEqual(current().data.siteRecords.map(row=>[row.id,row.files[0]?.assetId]),
    [['8002','7100'],['7999','7002'],['7998','7001']]);
  assert.deepEqual({state:current().data.siteSaveState,retry:!!await screen.$(retrySelector),
    error:current().data.error,commands:f.commands.length},
    {state:'',retry:false,error:'',commands:1});
});

test('后端 createdId 可在并发同内容中可靠回显原请求记录',async()=>{
  const f=await fixture();
  f.mode='backend';f.concurrent=true;f.createdId=true;f.reverseTies=true;
  f.ledger.set('seed-7998',{id:'7998',node_id:'802',note:'同一说明',occurred_at:'2026-12-05',
    file_asset_ids:'["7001"]',completion:false,corrections:'[]'});
  const screen=await f.open();
  await draft(screen,'同一说明');await submit(screen);
  assert.equal(f.commands.length,1);
  assert.deepEqual(current().data.siteRecords.map(row=>[row.id,row.files[0]?.assetId]),
    [['8002','7100'],['7999','7002'],['7998','7001']]);
  assert.deepEqual({state:current().data.siteSaveState,save:!!await screen.$(saveSelector),retry:!!await screen.$(retrySelector)},
    {state:'',save:true,retry:false});
});

function authorityPair(page) {
  return Object.fromEntries(page.data.siteRecords.map(row=>[row.id,row.files.map(file=>file.assetId)]));
}

test('回执列表按原始凭据指纹归属并逐行回显各自凭据',async()=>{
  const f=await fixture();
  f.firstRecordId='8000';f.mode='backend';
  let screen=await f.open();
  await draft(screen,'同一说明');
  await submit(screen);
  f.ledger.set('authorized-other-command',{
    id:'8001',node_id:'802',note:'同一说明',occurred_at:'2026-12-05',
    file_asset_ids:'["7002"]',completion:false,corrections:'[]'
  });
  const expected={'8000':['7100'],'8001':['7002']};
  for(const url of [Hub.url(f.id,'node',{nodeId:'802'}),f.url]) {
    screen=await f.open(url);
    assert.deepEqual(authorityPair(current()),expected);
    assert.equal(current().data.siteSaveState,'');
  }
});

test('同键重放接受服务端已更正的原行和最新凭据',async()=>{
  const f=await fixture();
  f.mode='timeout';
  const screen=await f.open();
  await draft(screen,'原说明');await submit(screen);
  const command=f.commands[0];
  const row=f.ledger.get(command.key);
  row.note='服务端已更正说明';
  row.file_asset_ids='["7002"]';
  f.mode='backend';
  await (await screen.$(retrySelector)).tap();await flush();
  assert.deepEqual({commands:f.commands.map(item=>item.key),
    records:current().data.siteRecords.map(item=>[item.id,item.note,item.files[0]?.assetId]),
    state:current().data.siteSaveState},
    {commands:[command.key,command.key],records:[[row.id,'服务端已更正说明','7002']],state:''});
});

test('合成未知回包不使用最大ID提前解除核对',async()=>{
  const f=await fixture();
  f.firstRecordId='8000';f.mode='backend-deferred-uncertain';
  let screen=await f.open();
  await draft(screen,'同一说明');
  const inFlight=(await screen.$(saveSelector)).tap();await flush();
  f.ledger.set('authorized-other-command',{
    id:'8001',node_id:'802',note:'同一说明',occurred_at:'2026-12-05',
    file_asset_ids:'["7002"]',completion:false,corrections:'[]'
  });
  f.hold.shift()();
  await inFlight;await flush();
  const candidate=current().data.siteRecords.find(row=>row.uncertain);
  assert.deepEqual({candidate:candidate&&[candidate.id,candidate.files[0]?.assetId],
    retry:!!await screen.$(retrySelector),state:current().data.siteSaveState,commands:f.commands.length},
    {candidate:['8000','7100'],retry:true,state:'unknown',commands:1});
});

test('同授权详情暂拒并恢复时保留原幂等键',async()=>{
  const f=await fixture();
  f.mode='timeout';f.hideReadback=true;
  let screen=await f.open();
  await draft(screen,'同一说明');await submit(screen);
  const command=f.commands[0];
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  f.rejectDetail=true;
  screen=await f.back();
  assert.equal(current().data.p,null);
  assert.equal(await screen.$(retrySelector),null);
  f.rejectDetail=false;f.mode='backend';
  screen=await f.open();
  await (await screen.$(retrySelector)).tap();await flush();
  assert.deepEqual({keys:f.commands.map(row=>row.key),records:f.ledger.size,state:current().data.siteSaveState},
    {keys:[command.key,command.key],records:1,state:''});
});

test('迟到成功列表不能覆盖已读取的新并发记录和凭据',async()=>{
  const f=await fixture();
  f.firstRecordId='8000';f.mode='backend-frozen-deferred';
  let screen=await f.open();
  await draft(screen,'同一说明');
  const inFlight=(await screen.$(saveSelector)).tap();await flush();
  f.ledger.set('authorized-other-command',{
    id:'8001',node_id:'802',note:'同一说明',occurred_at:'2026-12-05',
    file_asset_ids:'["7002"]',completion:false,corrections:'[]'
  });
  f.ledger.get(f.commands[0].key).file_asset_ids='["7003"]';
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  screen=await f.back();
  const expected={'8000':['7003'],'8001':['7002']};
  assert.deepEqual(authorityPair(current()),expected);
  f.hold.shift()();
  await inFlight;await flush();
  assert.deepEqual({records:authorityPair(current()),state:current().data.siteSaveState},
    {records:expected,state:''});
});

const SITE_OWN_ID='8000',SITE_OTHER_ID='8001',SITE_OTHER_ASSET='7002';

function competingRecord(nodeId='802',assetId=SITE_OTHER_ASSET) {
  return {id:nodeId==='802'?SITE_OTHER_ID:'8002',node_id:nodeId,note:'同一说明',occurred_at:'2026-12-05',
    file_asset_ids:JSON.stringify([assetId]),completion:false,corrections:'[]'};
}

async function uncertainReceipt(transform) {
  const f=await fixture();
  f.firstRecordId=SITE_OWN_ID;f.mode='backend-deferred-uncertain';
  let screen=await f.open();
  await draft(screen,'同一说明');
  const save=(await screen.$(saveSelector)).tap();await flush();
  f.ledger.set('competing-802',competingRecord());
  f.ledger.set('competing-803',competingRecord('803','7003'));
  f.transformReceipt=transform;
  f.hold.shift()();
  await save;await flush();
  return {f,screen,candidates:current().data.siteRecords.filter(row=>row.uncertain).map(row=>row.id)};
}

test('明确 createdId 匹配本节点行时保留同一候选',async()=>{
  const {screen,candidates}=await uncertainReceipt((body,row)=>({...body,createdId:row.id}));
  assert.deepEqual({candidates,retry:!!await screen.$(retrySelector)},{candidates:[SITE_OWN_ID],retry:true});
});

test('唯一相符凭据可核对未知原请求',async()=>{
  const {screen,candidates}=await uncertainReceipt(body=>body);
  assert.deepEqual({candidates,retry:!!await screen.$(retrySelector)},{candidates:[SITE_OWN_ID],retry:true});
});

test('createdId 指向其他节点时不生成本节点候选',async()=>{
  const {screen,candidates}=await uncertainReceipt((body,row)=>({...body,createdId:'8002'}));
  assert.deepEqual({candidates,retry:!!await screen.$(retrySelector)},{candidates:[],retry:true});
});

for(const mismatch of ['缺失','不匹配','多条共享']) {
  test('无明确ID且凭据'+mismatch+'时不凭说明绑定候选',async()=>{
    const {screen,candidates}=await uncertainReceipt((body,written)=>{
      const actual=body.records.records.find(row=>row.id===written.id);
      actual.note='已被更正';
      if(mismatch==='缺失') {actual.fileAssetIds=null;body.records.records.find(row=>row.id===SITE_OTHER_ID).fileAssetIds=null;}
      if(mismatch==='不匹配') actual.fileAssetIds='["7009"]';
      if(mismatch==='多条共享') body.records.records.find(row=>row.id===SITE_OTHER_ID).fileAssetIds=actual.fileAssetIds;
      return body;
    });
    assert.deepEqual({candidates,retry:!!await screen.$(retrySelector)},{candidates:[],retry:true});
  });
}

test('成功回执返回同内容两行时结清提交并显示完整授权列表',async()=>{
  const f=await fixture();
  f.firstRecordId=SITE_OWN_ID;f.mode='backend-deferred';
  const screen=await f.open();
  await draft(screen,'同一说明');
  const save=(await screen.$(saveSelector)).tap();await flush();
  f.ledger.set('competing-802',competingRecord('802','7100'));
  f.hold.shift()();
  await save;await flush();
  assert.deepEqual({list:authorityPair(current()),state:current().data.siteSaveState,
    writes:f.commands.length,save:!!await screen.$(saveSelector),retry:!!await screen.$(retrySelector)},
    {list:{[SITE_OWN_ID]:['7100'],[SITE_OTHER_ID]:['7100']},state:'',writes:1,save:true,retry:false});
});

test('补录后保留同节点其他日期历史行',async()=>{
  const f=await fixture();
  f.firstRecordId=SITE_OWN_ID;f.mode='backend';
  const old=competingRecord();old.occurred_at='2026-12-04';
  f.ledger.set('old-other-date',old);
  const screen=await f.open();
  assert.deepEqual(authorityPair(current()),{[SITE_OTHER_ID]:[SITE_OTHER_ASSET]});
  await draft(screen,'同一说明');await submit(screen);
  assert.deepEqual(authorityPair(current()),{[SITE_OWN_ID]:['7100'],[SITE_OTHER_ID]:[SITE_OTHER_ASSET]});
});

async function unknownSingleOther(evidence) {
  const f=await fixture();
  f.firstRecordId=SITE_OWN_ID;f.mode='backend-deferred-uncertain';f.hideReadback=true;
  const screen=await f.open();
  await draft(screen,'同一说明');
  const waiting=(await screen.$(saveSelector)).tap();await flush();
  const other={id:SITE_OTHER_ID,node_id:'802',note:'本项目同日另一项记录',occurred_at:'2026-12-05',
    file_asset_ids:evidence==='缺失' ? null : evidence==='验收' ? '["7100"]' : '["7003"]',
    completion:evidence==='验收',corrections:'[]'};
  f.ledger.set('other',other);
  f.transformReceipt=body=>({records:{records:[other]}});
  f.hold.shift()();
  await waiting;await flush();
  return {f,screen,candidates:current().data.siteRecords.filter(row=>row.uncertain).map(row=>row.id)};
}

for(const evidence of ['缺失','不匹配','验收']) {
  test('未知回执只有同节点单行时'+evidence+'证据不足以绑定',async()=>{
    const {f,screen,candidates}=await unknownSingleOther(evidence);
    assert.deepEqual({candidates,retry:!!await screen.$(retrySelector),writes:f.commands.length},
      {candidates:[],retry:true,writes:1});
  });
}

test('回到栈内旧页面时恢复当前岗位自己的原票',async()=>{
  const f=await fixture();
  f.mode='backend-frozen-deferred';f.hideReadback=true;
  const other={...f.post,postId:f.reader.postId,roleCode:'project-manager'};
  auth.savePosts([f.post,other]);
  const first=await f.open();
  const firstPage=current();
  await draft(first,'前一个岗位的现场');
  const earlier=(await first.$(saveSelector)).tap();await flush();
  auth.switchPost(other.postId);
  const second=await f.open(f.url,'navigateTo');
  await draft(second,'当前岗位的现场');
  f.mode='timeout';
  await submit(second);
  const secondCommand=f.commands[1];
  f.hold.shift()();await earlier;await flush();
  auth.switchPost(f.post.postId);auth.switchPost(other.postId);
  const back=await f.back();
  const retry=await back.$(retrySelector);
  f.mode='backend';
  await retry.tap();await flush();
  assert.deepEqual({currentKey:f.commands[2]?.key,currentPayload:f.commands[2]?.body,
    retriesOriginal:!!retry,rows:f.ledger.size},
    {currentKey:secondCommand.key,currentPayload:secondCommand.body,retriesOriginal:true,rows:2});
});

test('成功回执遇到无写权限详情时不恢复旧操作',async()=>{
  const f=await fixture();
  f.mode='backend-frozen-deferred';
  let screen=await f.open();
  await draft(screen,'同一说明');
  const saving=(await screen.$(saveSelector)).tap();await flush();
  await f.open(Hub.url(f.id,'overview'),'navigateTo');
  f.detail.closure={deliveredAt:'2026-12-06'};
  screen=await f.back();
  f.hold.shift()();await saving;await flush();
  assert.deepEqual({retry:!!await screen.$(retrySelector),save:!!await screen.$(saveSelector),
    busy:current().data.busy,state:current().data.siteSaveState,writes:f.commands.length},
    {retry:false,save:false,busy:false,state:'',writes:1});
});

async function explicitIdReceipt(target) {
  const f=await fixture();
  f.firstRecordId=SITE_OWN_ID;f.mode='backend-deferred-uncertain';
  const screen=await f.open();
  await draft(screen,'同一说明');
  const saving=(await screen.$(saveSelector)).tap();await flush();
  let explicit=SITE_OWN_ID;
  if(target==='other-node') {
    f.ledger.set('foreign-node',{id:'8002',node_id:'803',note:'同一说明',occurred_at:'2026-12-05',
      file_asset_ids:'["7003"]',completion:false,corrections:'[]'});
    explicit='8002';
  } else if(target==='other-project') {
    explicit='9007199254741201';
  } else if(target==='completion') {
    f.ledger.set('completion-row',{id:'8003',node_id:'802',note:'同一说明',occurred_at:'2026-12-05',
      file_asset_ids:'["7100"]',completion:true,corrections:'[]'});
    explicit='8003';
  }
  f.transformReceipt=()=>({createdId:explicit});
  f.hold.shift()();await saving;await flush();
  return {f,screen,explicit};
}

test('仅记录编号回执经同节点普通现场读回后结清',async()=>{
  const {f,screen,explicit}=await explicitIdReceipt('own');
  assert.deepEqual({candidate:current().data.siteRecords.find(row=>row.uncertain)?.id ?? null,
    retry:!!await screen.$(retrySelector),commands:f.commands.length},
    {candidate:explicit,retry:true,commands:1});
});

test('仅记录编号指向其他节点时不生成候选且仍可原键核对',async()=>{
  const {f,screen,explicit}=await explicitIdReceipt('other-node');
  assert.deepEqual({candidate:current().data.siteRecords.find(row=>row.uncertain)?.id ?? null,
    foreign:current().data.siteRecords.some(row=>row.id===explicit),commands:f.commands.length},
    {candidate:null,foreign:false,commands:1});
  f.mode='backend';
  await (await screen.$(retrySelector)).tap();await flush();
  assert.deepEqual({commands:f.commands.map(row=>row.key),records:f.ledger.size},
    {commands:[f.commands[0].key,f.commands[0].key],records:2});
});

test('仅记录编号无对应权威行时不拼草稿记录',async()=>{
  const {f,screen,explicit}=await explicitIdReceipt('other-project');
  assert.deepEqual({candidate:current().data.siteRecords.find(row=>row.uncertain)?.id ?? null,
    foreign:current().data.siteRecords.some(row=>row.id===explicit),
    retry:!!await screen.$(retrySelector),commands:f.commands.length},
    {candidate:null,foreign:false,retry:true,commands:1});
});

test('仅记录编号指向验收行时不结清普通现场请求',async()=>{
  const {f,screen,explicit}=await explicitIdReceipt('completion');
  assert.deepEqual({candidate:current().data.siteRecords.find(row=>row.uncertain)?.id ?? null,
    row:current().data.siteRecords.find(row=>row.id===explicit)?.completion ?? null,
    state:current().data.siteSaveState,retry:!!await screen.$(retrySelector),commands:f.commands.length},
    {candidate:null,row:true,state:'unknown',retry:true,commands:1});
});

test('仅编号成功回执未确认时当前核对复用原请求',async()=>{
  const f=await fixture();
  f.mode='saved';f.hideReadback=true;
  const screen=await f.open();
  await draft(screen,'待授权详情确认');await submit(screen);
  const original=f.commands[0];
  assert.deepEqual({rows:current().data.siteRecords,state:current().data.siteSaveState,
    retry:!!await screen.$(retrySelector),save:!!await screen.$(saveSelector),commands:f.commands.length},
    {rows:[],state:'unknown',retry:true,save:false,commands:1});
  f.mode='backend';f.hideReadback=false;
  await (await screen.$(retrySelector)).tap();await flush();
  assert.deepEqual({commands:f.commands,rows:f.ledger.size,uploads:f.uploads,
    state:current().data.siteSaveState,retry:!!await screen.$(retrySelector)},
    {commands:[original,original],rows:1,uploads:['PUT'],state:'',retry:false});
});

test('仅编号成功回执未确认时重进继续原请求',async()=>{
  const f=await fixture();
  f.mode='saved';f.hideReadback=true;
  let screen=await f.open();
  await draft(screen,'待授权详情确认');await submit(screen);
  const original=f.commands[0];
  assert.ok(await screen.$(retrySelector));
  await f.open(Hub.url(f.id,'overview'));
  screen=await f.open();
  const retry=await screen.$(retrySelector);
  const save=await screen.$(saveSelector);
  f.mode='backend';
  if(retry) await retry.tap();
  else if(save) {await draft(screen,'待授权详情确认');await submit(screen);}
  assert.deepEqual({showedRetry:!!retry,showedSave:!!save,commands:f.commands,rows:f.ledger.size},
    {showedRetry:true,showedSave:false,commands:[original,original],rows:1});
});

test('离页后收到仅编号成功回执，原岗位重进可立即核对原请求',async()=>{
  const f=await fixture();
  f.mode='deferred';f.hideReadback=true;
  let screen=await f.open();
  await draft(screen,'离页前的现场记录');
  const saving=(await screen.$(saveSelector)).tap();await flush();
  const original=f.commands[0];
  assert.ok(original);
  await f.open(Hub.url(f.id,'overview'));
  f.hold.shift()();await saving;await flush();
  auth.switchPost(f.reader.postId);
  screen=await f.open();
  assert.equal(await screen.$(retrySelector),null);
  auth.switchPost(f.post.postId);
  screen=await f.open();
  assert.equal(current().data.siteSaveState,'unknown');
  assert.equal(await screen.$(saveSelector),null);
  const retry=await screen.$(retrySelector);
  assert.ok(retry);
  f.mode='backend';f.hideReadback=false;
  await retry.tap();await flush();
  assert.deepEqual(f.commands,[original,original]);
  assert.equal(f.ledger.size,1);
  assert.equal(current().data.siteSaveState,'');
});

test('离页后收到仅编号成功回执，后续读到原记录可直接结清',async()=>{
  const f=await fixture();
  f.mode='deferred';f.hideReadback=true;
  const screen=await f.open();
  await draft(screen);
  const saving=(await screen.$(saveSelector)).tap();await flush();
  await f.open(Hub.url(f.id,'overview'));
  f.hold.shift()();await saving;await flush();
  await f.open();
  assert.equal(current().data.siteSaveState,'unknown');
  f.hideReadback=false;
  await current().refreshOnline(false);await flush();
  assert.equal(current().data.siteSaveState,'');
  assert.deepEqual(current().data.siteRecords.map(row=>row.id),['8000']);
  assert.equal(f.commands.length,1);
});
