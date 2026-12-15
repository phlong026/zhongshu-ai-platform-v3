const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const model = require('../miniprogram/pages/customer-flow/model');
const { render } = require('./role-page-runtime.cjs');
const pageRoot = path.join(__dirname, '../miniprogram/pages/customer-flow');
const copy = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { for (let i = 0; i < 6; i++) await tick(); };
const later = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const CUSTOMER = '9007199254740993123', ASSET = '9007199254740993124';
const record = (step, values = {}) => ({ id: '9007199254740993125', customerId: CUSTOMER, stepCode: step,
  note: '签约后补照片', attachments: [], actorName: '李工', actorUserId: '9007199254740993126', createdAt: '2026-11-25T17:04:00Z', ...values });
function harness(step = 'CONTRACT') {
  const h = { calls: [], write: true, rows: [], post: '9', uploads: [], previews: [] };
  let definition, seq = 0;
  const api = {
    async listSupplements(id,code,page) { h.calls.push(['list',id,code,page]); return h.list ? h.list(id,code,page) : { list: h.rows, total: h.rows.length, canWrite: h.write }; },
    async addSupplement(id,code,body,key) { h.calls.push(['add',id,code,copy(body),key]); if (h.add) return h.add(id,code,body,key); const r=record(code,body); h.rows=[r,...h.rows]; return r; },
    async download(id,code,asset) { h.calls.push(['download',id,code,asset]); return { downloadUrl: '/original' }; }
  };
  const wx = { showActionSheet:options=>{h.sheet=options;}, chooseMedia: options => {h.picker=options;}, chooseMessageFile: options => {h.picker=options;},
    showModal:options=>{h.modal=options;}, shareFileMessage:options=>{h.shared=options;},
    getFileSystemManager:()=>({access:options=>h.access?h.access(options):options.success()}),
    showToast: () => {}, previewImage: options => h.previews.push(options), openDocument: options => h.previews.push(options) };
  const modules = {
    '../../../utils/business-document': require('../miniprogram/utils/business-document'),
    '../api': api, '../model': model, '../../../utils/api-scope': () => h.post ? 'orgA/post'+h.post : '',
    '../../../api/http': { token: () => h.post ? 'session' : '', currentPostId: () => h.post },
    '../../../api/auth': { currentApiPost: () => h.post ? { postId: h.post, orgId:'1', userId:'2' } : null },
    '../../../utils/platform-crm': { commandKey: () => 'supplement-'+ ++seq },
    '../upload': { run: async (job,alive) => {h.uploads.push(job); if(h.upload) return h.upload(job,alive); return {assetId:ASSET,title:job.file.name || '现场照片'};} },
    '../../../utils/b-asset-download': { downloadTicketFile: async opts => h.download ? h.download(opts) : {tempFilePath:'/local-file',contentType:'application/pdf'} }
  };
  vm.runInNewContext(fs.readFileSync(path.join(pageRoot,'supplements/index.js'),'utf8'), {
    Component: value => {definition=value;}, require: id => {assert.ok(id in modules,id);return modules[id];}, wx,console
  });
  h.mount = code => {
    const c={...definition.methods,data:{...copy(definition.data),customerId:CUSTOMER,stepCode:code},
      setData(values){Object.assign(this.data,copy(values));}};
    c.show=()=>definition.pageLifetimes.show.call(c); c.hide=()=>definition.pageLifetimes.hide.call(c);
    c.detach=()=>definition.lifetimes.detached.call(c);
    c.switchStep=code=>{c.data.stepCode=code;return definition.observers['customerId, stepCode'].call(c);};
    c.switchCustomer=id=>{c.data.customerId=id;return definition.observers['customerId, stepCode'].call(c);};
    c.start=()=>definition.lifetimes.attached.call(c);
    return c;
  };
  h.c=h.mount(step); h.input=value=>h.c.inputNote({detail:{value}});
  h.call=name=>h.calls.filter(r=>r[0]===name);
  h.nodes=()=>{const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);return flat(render(path.join(pageRoot,'supplements/index.wxml'),h.c.data));};
  h.tap=(handler,asset)=>{
    const node=h.nodes().find(n=>n.attrs?.bindtap===handler&&(!asset||n.attrs['data-asset']===asset));
    assert.ok(node,handler);assert.ok(!node.attrs.disabled,handler);
    return h.c[node.attrs.bindtap]({currentTarget:{dataset:{asset:node.attrs['data-asset'],id:node.attrs['data-id']}}});
  };
  h.choose=index=>{
    if(!h.c.data.expanded)h.tap('toggleExpanded');
    h.tap('chooseAttachment');assert.deepEqual(Array.from(h.sheet.itemList),['拍照','从相册选择','从聊天选择文件']);
    h.sheet.success({tapIndex:index});
  };
  return h;
}

test('客户、步骤或身份未就绪时给出原因，身份恢复后展开即可填写并保存', async () => {
  for (const [field, value] of [['customerId', ''], ['stepCode', 'UNKNOWN']]) {
    const h = harness();
    h.c.data[field] = value;
    await h.c.start();
    await h.tap('toggleExpanded');
    assert.match(h.c.data.loadError, /客户|步骤/);
    assert.equal(h.call('list').length, 0);
    assert.ok(!h.nodes().some(n => n.text === '暂无附加资料'));
  }
  const h = harness('INTRODUCTION');
  h.post = '';
  await h.c.start();
  assert.match(h.c.data.loadError, /身份|登录/);
  h.post = '9';
  await h.tap('toggleExpanded');
  assert.ok(h.c.data.expanded);
  assert.ok(h.nodes().some(n => n.tag === 'textarea'));
  h.input('到店补充说明');
  await h.tap('saveSupplement');
  assert.equal(h.c.data.rows[0].note, '到店补充说明');
});

test('当前已验收的图片和 PDF 可保存前分别预览，保存与回读仍只传资产和标题',async()=>{
  const h=harness('INTRODUCTION'),c=h.c,photo=ASSET,pdf='202';
  await c.start();
  h.upload=async job=>job.file.tempFilePath ? {assetId:photo,title:'现场照片',mimeType:'image/png'}
    : {assetId:pdf,title:'凭据.pdf',mimeType:'application/pdf'};
  h.choose(1);
  await h.picker.success({tempFiles:[{tempFilePath:'/photo.png'}]});
  h.choose(2);
  h.picker.fail({errMsg:'chooseMessageFile:fail cancel'});
  assert.equal(c.data.writeError,'');
  h.choose(2);
  h.picker.fail({errMsg:'chooseMessageFile:fail system error'});
  assert.match(c.data.writeError,/请重试/);
  h.choose(2);
  assert.deepEqual(Array.from(h.picker.extension),['pdf','jpg','jpeg','png','dwg','dxf','doc','docx','xls','xlsx']);
  await h.picker.success({tempFiles:[{path:'/sample.pdf',name:'凭据.pdf'}]});
  await h.tap('openDraftAttachment',photo);
  await h.tap('openDraftAttachment',pdf);
  assert.equal(h.previews[0].urls[0],'/photo.png');
  assert.equal(h.previews[1].filePath,'/sample.pdf');
  assert.equal(h.previews[1].fileType,'pdf');
  assert.equal(h.call('download').length,0);
  await h.tap('saveSupplement');
  assert.deepEqual(h.call('add')[0][3],{note:'',attachments:[{assetId:photo,title:'现场照片'},{assetId:pdf,title:'凭据.pdf'}]});
  assert.ok(!h.nodes().some(n=>n.attrs?.bindtap==='openDraftAttachment'));
  await h.tap('openAttachment',pdf);
  assert.deepEqual(h.call('download')[0].slice(1),[CUSTOMER,'INTRODUCTION',pdf]);
});

test('附加资料拒收后能移除重选，传输中断重新上传不复用旧票据',async()=>{
  const h=harness('MEASUREMENT'), c=h.c;
  await c.start();h.choose(2);
  h.upload=async job=>{job.rejected=true;throw Error('资料验收未通过');};
  await h.picker.success({tempFiles:[{name:'无效图纸.dxf',path:'/tmp/reject'}]});
  assert.equal(c.data.retryUploadAllowed,false);
  await h.tap('discardUpload');assert.equal(c.data.uploadError,'');
  h.choose(2);
  h.upload=async job=>{job.ticket={assetId:'12'};job.restartRequired=true;throw Error('文件传输中断');};
  await h.picker.success({tempFiles:[{name:'图纸.dwg',path:'/tmp/retry'}]});
  assert.equal(c.data.retryUploadAllowed,true);
  h.upload=async job=>({assetId:ASSET,title:job.file.name,mimeType:'image/vnd.dwg'});
  await h.tap('retryUpload');
  assert.equal(h.uploads[2].ticket,undefined);
  assert.equal(h.uploads[2].file.path,'/tmp/retry');
  assert.deepEqual(c.data.files,[{assetId:ASSET,title:'图纸.dwg'}]);
});

test('附加资料按原件类型打开 Excel，CAD 草稿与保存后回读均需手动确认转发',async()=>{
  const h=harness('MEASUREMENT'), c=h.c;
  await c.start();h.choose(2);
  assert.ok(h.nodes().some(n=>n.text?.includes('300 MB')&&n.text.includes('DWG')));
  h.upload=async job=>job.file.name.endsWith('xlsx')
    ? {assetId:'208',title:job.file.name,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}
    : {assetId:ASSET,title:job.file.name,mimeType:'image/vnd.dxf'};
  await h.picker.success({tempFiles:[{path:'/tmp/cad',name:'原图.dxf'},{path:'/tmp/table',name:'清单.xlsx'}]});
  await h.tap('openDraftAttachment','208');
  assert.equal(h.previews[0].fileType,'xlsx');
  await h.tap('openDraftAttachment',ASSET);
  assert.equal(h.shared,undefined);assert.equal(h.previews.length,1);
  const confirmDraft=h.modal.success;
  await h.tap('saveSupplement');
  confirmDraft({confirm:true});assert.equal(h.shared,undefined);
  h.download=async()=>({tempFilePath:'/tmp/download',contentType:'image/vnd.dxf; charset=binary'});
  await h.tap('openAttachment',ASSET);
  assert.equal(h.previews.length,1);
  h.modal.success({confirm:true});
  assert.equal(h.shared.fileName,'原图.dxf');assert.equal(h.shared.filePath,'/tmp/download');
});

test('切客户、切步、移除或收起后，未完成的草稿预览回调不会打开旧文件',async()=>{
  for(const change of ['customer','step','remove','collapse','role']){
    const h=harness('MEASUREMENT'),c=h.c;
    await c.start();
    h.choose(2);
    await h.picker.success({tempFiles:[{path:'/sample.pdf',name:'凭据.pdf'}]});
    let access;
    h.access=options=>access=options;
    const opening=h.tap('openDraftAttachment',ASSET);
    if(change==='customer')await c.switchCustomer('24');
    if(change==='step')await c.switchStep('QUOTATION');
    if(change==='remove')h.tap('removeAttachment',ASSET);
    if(change==='collapse'){h.tap('toggleExpanded');h.tap('toggleExpanded');}
    if(change==='role'){h.post='99';await c.refresh();}
    access.success();
    await opening;
    assert.deepEqual(h.previews,[],change);
    assert.equal(h.call('download').length,0);
  }
});

test('验收失败没有预览，验收成功后的本机文件过期则提示重新选择',async()=>{
  const h=harness(),c=h.c,accept=later();
  await c.start();
  h.upload=()=>accept.promise;
  h.choose(2);
  const uploading=h.picker.success({tempFiles:[{path:'/sample.pdf',name:'凭据.pdf'}]});
  const hasPreview=()=>h.nodes().some(n=>n.attrs?.bindtap==='openDraftAttachment');
  assert.equal(hasPreview(),false);
  accept.reject(Error('资产尚未验收'));
  await uploading;
  assert.equal(hasPreview(),false);
  h.upload=async()=>({assetId:ASSET,title:'凭据.pdf',mimeType:'application/pdf'});
  await h.tap('retryUpload');
  h.access=options=>options.fail({errMsg:'access:fail no such file'});
  await h.tap('openDraftAttachment',ASSET);
  assert.match(c.data.previewError,/重新选择附件/);
  assert.deepEqual(h.previews,[]);
});

test('明确只读和未返回写权限显示不同原因，均不开放写入', async () => {
  const h = harness();
  h.write = false;
  await h.c.start();
  await h.tap('toggleExpanded');
  assert.ok(h.nodes().some(n => /只能查看|仅可查看/.test(n.text || '')));
  assert.ok(!h.nodes().some(n => n.tag === 'textarea'));
  h.list = async () => ({ list: [], total: 0 });
  await h.c.refresh();
  assert.match(h.c.data.loadError, /权限/);
  assert.ok(!h.nodes().some(n => n.tag === 'textarea'));
  assert.equal(h.call('add').length, 0);
});

test('八个阶段各自显示一处选填区，合同、工程与快速预算原入口仍在', () => {
  const file=path.join(pageRoot,'index.wxml');
  const flatten = nodes => nodes.flatMap(n=>[n,...flatten(n.children||[])]);
  const cfg=JSON.parse(fs.readFileSync(path.join(pageRoot,'index.json'),'utf8'));
  assert.equal(cfg.usingComponents['step-supplements'],'./supplements/index');
  for (const s of model.STEPS) {
    const step={code:s.code,name:s.name,fields:{},completionErrors:[],canWrite:false,canReadEngineering:false};
    const state={workflow:{customerId:CUSTOMER,steps:[step]},step,skipMode:false,showHistory:false,expanded:{},form:{attachments:[],fields:{}},fields:[],facts:[]};
    const nodes=flatten(render(file,state));
    const areas=nodes.filter(n=>n.tag==='step-supplements');
    assert.equal(areas.length,1,s.code);assert.equal(areas[0].attrs['step-code'],s.code);assert.equal(areas[0].attrs['customer-id'],CUSTOMER);
    if(['CONTRACT','START'].includes(s.code))assert.ok(nodes.some(n=>n.attrs?.bindtap==='openSource'));
    if(s.code==='QUOTATION')assert.ok(nodes.some(n=>n.attrs?.bindtap==='openBudget'));
  }
});

test('完成后的阶段可单独补文字或附件，当前岗和北京时间可读，不请求办理与完成', async () => {
  const h=harness('START'),c=h.c;await c.start();
  h.input('  完工后补记  ');await c.saveSupplement();
  assert.equal(h.call('add').length,1);
  assert.deepEqual(h.call('add')[0].slice(1,4),[CUSTOMER,'START',{note:'完工后补记',attachments:[]}]);
  assert.equal(c.data.rows[0].actorName,'李工');assert.equal(c.data.rows[0].createdText,'2026-11-26 01:04');
  h.choose(0);assert.deepEqual(Array.from(h.picker.sourceType),['camera']);
  await h.picker.success({tempFiles:[{name:'核对照片.jpg',tempFilePath:'/p.jpg'}]});await flush();await c.saveSupplement();
  assert.deepEqual(h.call('add')[1][3],{note:'',attachments:[{assetId:ASSET,title:'核对照片.jpg'}]});
  h.choose(2);assert.ok(h.picker.extension.includes('pdf'));
  assert.ok(!h.calls.some(row=>['complete','save','reopen'].includes(row[0])));
});

test('附件核对失败后沿用同一上传，未知保存回执换页仍按原键正文重试', async () => {
  const h=harness(),c=h.c;await c.start();let fail=true;
  h.upload=async job=>{if(fail){fail=false;throw Error('网络中断');}return {assetId:ASSET,title:job.file.name};};
  h.choose(2);
  await h.picker.success({tempFiles:[{name:'凭据.pdf',path:'/file.pdf'}]});await flush();
  assert.ok(c.data.uploadError);await c.retryUpload();assert.equal(h.uploads[0],h.uploads[1]);
  h.input('合同后补');h.add=async()=>{throw {code:-1,message:'回执丢失'};};
  await c.saveSupplement();assert.ok(c.data.uncertain);const old=h.call('add')[0];
  c.detach();const resumed=h.mount('CONTRACT');await resumed.start();assert.ok(resumed.data.uncertain);
  resumed.inputNote({detail:{value:'继续改写'}});h.add=async()=>record('CONTRACT',old[3]);
  await resumed.saveSupplement();const again=h.call('add')[1];
  assert.equal(again[4],old[4]);assert.deepEqual(again[3],old[3]);assert.equal(resumed.data.uncertain,false);
});

test('分页按编号去重，未知经办与时间保留，原件按当前客户和步骤重新授权', async () => {
  const h=harness('MEASUREMENT'),c=h.c;
  const first=record('MEASUREMENT',{attachments:[{assetId:ASSET,title:'测量原件.pdf'}]});
  const old=record('MEASUREMENT',{id:'27',actorName:'',actorUserId:null,createdAt:null});
  h.list=async (_id,_code,p)=>({list:p===1?[first]:[first,old],total:2,canWrite:false});
  await c.start();assert.equal(c.data.canWrite,false);await c.moreSupplements();assert.equal(c.data.rows.length,2);
  assert.equal(c.data.rows[1].actorName,'经办人未留存');assert.equal(c.data.rows[1].createdText,'时间未留存');
  const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);
  c.toggleExpanded();
  const shown=flatten(render(path.join(pageRoot,'supplements/index.wxml'),c.data));
  assert.ok(shown.some(n=>n.text==='李工'));assert.ok(shown.some(n=>n.text==='2026-11-26 01:04'));
  assert.ok(shown.some(n=>n.attrs?.bindtap==='openAttachment' && n.attrs['data-asset']===ASSET));
  assert.ok(!shown.some(n=>n.attrs?.bindtap==='saveSupplement'));
  await c.openAttachment({currentTarget:{dataset:{id:first.id,asset:ASSET}}});
  assert.deepEqual(h.call('download')[0].slice(1),[CUSTOMER,'MEASUREMENT',ASSET]);
  assert.equal(h.previews[0].filePath,'/local-file');h.input('越权尝试');await c.saveSupplement();assert.equal(h.call('add').length,0);
});

test('切步、切岗和撤权隔离旧读取、已发保存回执和原件预览', async () => {
  const h=harness('HOUSE_SELECTION'),c=h.c;const held=later();
  h.list=(_id,code)=>code==='HOUSE_SELECTION'?held.promise:Promise.resolve({list:[],total:0,canWrite:true});
  const first=c.start();await c.switchStep('SITE_VISIT');held.resolve({list:[record('HOUSE_SELECTION')],total:1,canWrite:true});await first;
  assert.equal(c.data.rows.length,0);h.input('现场');const write=later();h.add=()=>write.promise;
  const saving=c.saveSupplement();await flush();c.hide();h.post='99';
  h.list=async()=>({list:[],total:0,canWrite:false});await c.show();write.resolve(record('SITE_VISIT'));await saving;
  assert.equal(c.data.canWrite,false);assert.equal(c.data.rows.length,0);assert.equal(c.data.note,'');
  h.list=async()=>({list:[record('SITE_VISIT',{attachments:[{assetId:ASSET,title:'原件.pdf'}]})],total:1,canWrite:true});await c.show();
  const transfer=later();h.download=()=>transfer.promise;const opening=c.openAttachment({currentTarget:{dataset:{id:c.data.rows[0].id,asset:ASSET}}});await flush();
  h.list=async()=>{throw {code:403,message:'权限已撤回'};};await c.show();transfer.resolve({tempFilePath:'/old',contentType:'image/png'});await opening;
  assert.equal(h.previews.length,0);assert.equal(c.data.rows.length,0);assert.equal(c.data.canWrite,false);
});

test('附加资料首次折叠，展开后可看全部原件，收起保留草稿，进入下一步重新折叠',async()=>{
  const h=harness('MEASUREMENT'),c=h.c;
  h.rows=[record('MEASUREMENT',{attachments:Array.from({length:20},(_,i)=>({assetId:String(100+i),title:'测量'+i+'.pdf'}))})];
  await c.start();
  const flatten=nodes=>nodes.flatMap(node=>[node,...flatten(node.children||[])]);
  const collapsed=flatten(render(path.join(pageRoot,'supplements/index.wxml'),c.data));
  assert.ok(collapsed.some(node=>node.attrs?.bindtap==='toggleExpanded'));
  assert.ok(!collapsed.some(node=>node.attrs?.bindtap==='saveSupplement'));
  c.toggleExpanded();
  const nodes=flatten(render(path.join(pageRoot,'supplements/index.wxml'),c.data));
  assert.ok(nodes.some(node=>node.attrs?.bindtap==='saveSupplement'));
  const files=nodes.filter(node=>node.attrs?.bindtap==='openAttachment');
  assert.equal(files.length,20);assert.equal(files[19].attrs['data-asset'],'119');
  h.input('未保存的附加说明');c.toggleExpanded();c.toggleExpanded();assert.equal(c.data.note,'未保存的附加说明');
  h.rows=[];await c.switchStep('QUOTATION');assert.equal(c.data.expanded,false);
});

test('在途登记返回原步骤时清除已入账草稿，其余步骤的文字保留', async()=>{
  const h=harness('INVITATION'),c=h.c,held=later();
  h.list=async()=>({list:[],total:0,canWrite:true});
  await c.start();h.input('邀约阶段补记');h.add=()=>held.promise;
  const saving=c.saveSupplement();await c.switchStep('INTRODUCTION');h.input('店面阶段未保存');
  held.resolve(record('INVITATION'));await saving;
  assert.equal(c.data.note,'店面阶段未保存');
  await c.switchStep('INVITATION');assert.equal(c.data.note,'');await c.saveSupplement();assert.equal(h.call('add').length,1);
  await c.switchStep('INTRODUCTION');assert.equal(c.data.note,'店面阶段未保存');
});

test('读取原件或保存时撤权会清空旧内容，并可从当前步骤重新核对授权', async()=>{
  const h=harness(),c=h.c;
  h.rows=[record('CONTRACT',{attachments:[{assetId:ASSET,title:'原件.pdf'}]})];
  await c.start();
  h.download=async()=>{throw {code:403,message:'该资料权限已收回'};};
  await c.openAttachment({currentTarget:{dataset:{id:c.data.rows[0].id,asset:ASSET}}});
  assert.match(c.data.loadError,/权限已收回/);assert.equal(c.data.rows.length,0);
  await c.refresh();assert.equal(c.data.rows.length,1);
  h.add=async()=>{throw {code:403,message:'工作岗位已调整'};};
  h.input('试记');await c.saveSupplement();assert.match(c.data.loadError,/工作岗位已调整/);assert.equal(c.data.canWrite,false);
  h.write=false;await c.refresh();assert.equal(c.data.rows.length,1);assert.equal(c.data.note,'');
});


test('上传时换步再返回会收到原步骤的文件，换客户或换岗会隔离在途选择', async () => {
  const h=harness('INVITATION'), c=h.c;
  await c.start(); h.input('邀约未保存');
  const select=name=>{h.choose(0);return h.picker.success({tempFiles:[{name,tempFilePath:'/camera/photo.jpg'}]});};
  const file=later(); h.upload=()=>file.promise;
  const selected=select('邀约现场.jpg'); assert.equal(c.data.uploading,true);
  await c.switchStep('INTRODUCTION');h.input('介绍阶段草稿');
  await c.switchStep('INVITATION');assert.equal(c.data.note,'邀约未保存');
  file.resolve({assetId:ASSET,title:'邀约现场.jpg'});await selected;
  assert.equal(c.data.uploading,false);assert.deepEqual(c.data.files,[{assetId:ASSET,title:'邀约现场.jpg'}]);
  await c.switchStep('INTRODUCTION');assert.equal(c.data.note,'介绍阶段草稿');assert.equal(c.data.files.length,0);
  const otherFile=later();h.upload=()=>otherFile.promise;
  const away=select('另一客户不可见.jpg');
  c.data.customerId='9007199254740993127';await c.show();
  assert.equal(c.data.note,'');otherFile.resolve({assetId:'9007199254740993128',title:'另一客户不可见.jpg'});await away;
  assert.equal(c.data.files.length,0);assert.equal(c.data.uploading,false);
  const revoked=later();h.upload=()=>revoked.promise;const switching=select('旧岗资料.jpg');
  c.hide();h.post='99';await c.show();revoked.resolve({assetId:'29',title:'旧岗资料.jpg'});await switching;
  assert.equal(c.data.note,'');assert.equal(c.data.files.length,0);assert.equal(h.call('add').length,0);
});

test('查看跟进记录时原步骤资料区保持挂载并隐藏，返回后可继续未保存内容', () => {
  const file=path.join(pageRoot,'index.wxml'), step={code:'INVITATION',name:'邀约',fields:{},completionErrors:[]};
  const state={workflow:{customerId:CUSTOMER,steps:[step]},step,skipMode:false,showHistory:false,expanded:{extra:true},form:{attachments:[],fields:{}},fields:[],facts:[]};
  const find=(nodes)=>{for(const node of nodes){if((node.children||[]).some(child=>child.tag==='step-supplements'))return node;
    const child=find(node.children||[]);if(child)return child;}return null;};
  const shown=find(render(file,{...state,showHistory:false}));assert.ok(shown);assert.ok(!shown.attrs.hidden);
  assert.equal(find(render(file,{...state,showHistory:true})),null);
  assert.match(fs.readFileSync(file,'utf8'),/<view hidden="{{showHistory}}">\s*<step-supplements\b/);
});

test('附加资料展开后的同排操作支持取消、相册和聊天文件，上限只禁用添加',async()=>{
  const h=harness(),c=h.c;await c.start();h.tap('toggleExpanded');
  const row=h.nodes().find(node=>node.attrs?.class==='attachment-actions');
  const buttons=row.children.filter(node=>node.tag==='button');
  assert.deepEqual(buttons.map(n=>n.children[0].text),['添加文件','保存附加资料']);
  assert.deepEqual(buttons.map(n=>n.attrs.class.trim().split(/\s+/)),[['flow-secondary'],['flow-primary']]);
  h.input('保留说明');
  h.tap('chooseAttachment');const cancelled=h.sheet;c.chooseAttachment();assert.equal(h.sheet,cancelled);
  cancelled.fail({errMsg:'showActionSheet:fail cancel'});assert.equal(c.data.picking,false);assert.equal(h.picker,undefined);
  h.choose(1);assert.deepEqual(Array.from(h.picker.sourceType),['album']);h.picker.fail({errMsg:'chooseMedia:fail cancel'});
  assert.equal(c.data.note,'保留说明');assert.equal(c.data.writeError,'');assert.equal(c.data.picking,false);
  h.upload=async job=>({assetId:job.file.name.split('.')[0],title:job.file.name});
  let issued=100;
  for(const expected of [9,9,2]){
    h.choose(2);assert.equal(h.picker.count,expected);assert.equal(h.picker.type,'file');
    const selected=Array.from({length:9},()=>({name:(++issued)+'.pdf',path:'/chat.pdf'}));
    await h.picker.success({tempFiles:selected});
  }
  assert.equal(c.data.files.length,20);
  assert.equal(h.nodes().find(n=>n.attrs?.bindtap==='chooseAttachment').attrs.disabled,true);
  const fullSheet=h.sheet;c.chooseAttachment();assert.equal(h.sheet,fullSheet);
  await h.tap('saveSupplement');assert.equal(h.call('add')[0][3].attachments.length,20);
  assert.equal(h.call('add')[0][3].note,'保留说明');assert.equal(c.data.files.length,0);
  assert.ok(!h.nodes().find(n=>n.attrs?.bindtap==='chooseAttachment').attrs.disabled);
});

test('在系统来源菜单和文件选择器打开期间切步或失去权限，旧回调不写入当前客户',async()=>{
  const h=harness(),c=h.c;await c.start();h.tap('toggleExpanded');h.tap('chooseAttachment');
  const staleMenu=h.sheet;await c.switchStep('INVITATION');staleMenu.success({tapIndex:2});
  assert.equal(h.picker,undefined);assert.equal(c.data.picking,false);
  h.choose(1);const stalePicker=h.picker;c.data.customerId='9007199254740993129';await c.show();
  await stalePicker.success({tempFiles:[{name:'旧客户照片.jpg'}]});assert.deepEqual(c.data.files,[]);assert.equal(h.uploads.length,0);
  h.tap('toggleExpanded');h.tap('chooseAttachment');const revoked=h.sheet;h.write=false;await c.refresh();
  revoked.success({tapIndex:0});assert.equal(h.picker,stalePicker);assert.equal(c.data.canWrite,false);assert.equal(c.data.picking,false);
});

test('附加资料的禁用样式与按钮 disabled 状态一致，未知回执仍能重试', async () => {
  const h = harness(), c = h.c;
  await c.start();
  h.tap('toggleExpanded');
  for (const [state, expected] of [
    [{}, [false, false]],
    [{picking:true}, [true, true]],
    [{saving:true}, [true, true]],
    [{uploading:true}, [true, true]],
    [{uploadName:'待上传.pdf'}, [true, true]],
    [{uncertain:true}, [true, false]],
    [{files:Array.from({length:20}, (_, i) => ({assetId:String(i+1),title:'资料.pdf'}))}, [true, false]],
  ]) {
    c.setData({picking:false,saving:false,uploading:false,uploadName:'',uncertain:false,files:[],...state});
    const buttons = ['chooseAttachment','saveSupplement'].map(handler =>
      h.nodes().find(node => node.attrs?.bindtap === handler));
    assert.ok(buttons.every(Boolean));
    assert.deepEqual(buttons.map(node => Boolean(node.attrs.disabled)), expected);
    assert.deepEqual(buttons.map(node => node.attrs.class.split(/\s+/).includes('is-disabled')), expected);
  }
});
