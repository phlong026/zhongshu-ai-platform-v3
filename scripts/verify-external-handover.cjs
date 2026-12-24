const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), { createRequire } = require('node:module');
const { render } = require('./role-page-runtime.cjs');
const model = require('../miniprogram/pages/external-handover/model');
const root = path.resolve(__dirname, '..'), copy = value => JSON.parse(JSON.stringify(value));
const event = (key, value) => ({ currentTarget: { dataset: { key } }, detail: { value } });
const action = action => ({ currentTarget: { dataset: { action } } });
const fileEvent = file => ({ currentTarget: { dataset: file } });
const tick = () => new Promise(resolve => setImmediate(resolve));
function directState() {
  return {mode:'DIRECT',customerId:'42',customerName:'测试客户',status:'READY',revision:0,projectId:null,canSubmit:true,canDecide:false,
    missing:[],businessMaterials:{versionToken:'business-v1',sections:[]},paymentPlan:null,
    designFiles:[{stepCode:'HOUSE_SELECTION',title:'三层设计.pdf',assetId:'900719925474099999'}],
    quoteFiles:[{stepCode:'QUOTATION',title:'正式报价.pdf',assetId:'111'}],currentPacket:null,packets:[]};
}
const noEntrust = customerId => ({customerId,commissionId:null,mode:'EXTERNAL',status:'NOT_REGISTERED',revision:0});
function originalButton(h, source, assetId, groupKey) {
  const node=h.controls().find(n => n.tag==='button' && n.attrs.bindtap==='directPreview'
    && n.attrs['data-source']===source && n.attrs['data-asset-id']===assetId
    && (source!=='group' || n.attrs['data-group-key']===groupKey));
  assert.ok(node, '应直接显示原件按钮 '+[source,groupKey,assetId].filter(Boolean).join('/'));
  return fileEvent({source:node.attrs['data-source'],assetId:node.attrs['data-asset-id'],groupKey:node.attrs['data-group-key']});
}
test('签约后的客户入口遇到旧移交单时打开该原单并核对客户',async()=>{
  const value={...directState(),legacyCommissionId:'91',businessMaterials:null,canSubmit:false};
  const h=harness({route:{customerId:'42'},kind:'pending',api:{directGet:async()=>value}});
  await h.open();
  const legacy=h.navigations[0];
  assert.deepEqual(copy(legacy),{url:'/pages/workflow/commission/index?view=handover&id=91&handoverCustomerId=42',options:{replace:true}});
  assert.equal(h.page.data.ready,false);
  assert.deepEqual(h.calls.map(call=>call.name),['directGet']);
  const external=harness({route:{commissionId:'91',handoverCustomerId:'42'},kind:'pending'});
  await external.open();
  assert.equal(external.page.data.context.currentPacket.version,1);
  assert.equal(external.page.data.context.canSubmit,false);
  const wrong=harness({route:{commissionId:'91',handoverCustomerId:'42'},kind:'pending',api:{
    get:async()=>({...state('pending'),customerId:'43'})
  }});
  await wrong.open();
  assert.equal(wrong.page.data.ready,false);
  assert.match(wrong.page.data.error,/客户不匹配/);
  assert.equal(wrong.callsFor('submit').length,0);
});
test('退回外委的客户入口与原委托入口打开同一 V1，保留退回原因和可用动作',async()=>{
  const entrust={...source(),status:'HANDOVER_RETURNED',revision:3};
  const customer=harness({route:{customerId:'42'},api:{
    directGet:async()=>({...directState(),legacyCommissionId:null}),source:async()=>entrust,
    directReceivers:async()=>[]
  }});
  const original=harness({route:{commissionId:'91',handoverCustomerId:'42'},kind:'returned',api:{source:async()=>entrust}});
  await customer.open();
  await original.open();
  assert.equal(original.page.data.context.currentPacket.version,1);
  assert.equal(original.page.data.context.currentPacket.decisionNote,'请补充边界确认');
  assert.equal(original.page.data.context.canSubmit,true);
  assert.deepEqual(copy(customer.navigations),[{
    url:'/pages/workflow/commission/index?view=handover&id=91&handoverCustomerId=42',options:{replace:true}
  }]);
  assert.equal(customer.page.data.ready,false);
  assert.equal(customer.callsFor('directReceivers').length,0);
  await customer.page.directSubmit(action('submit'));
  assert.equal(customer.callsFor('directAction').length,0);
  const readonly=harness({route:{commissionId:'91',handoverCustomerId:'42'},kind:'returned',api:{
    get:async()=>({...state('returned'),canSubmit:false,allowedActions:[]})
  }});
  await readonly.open();
  assert.equal(readonly.page.data.context.currentPacket.decisionNote,'请补充边界确认');
  assert.equal(readonly.page.data.context.canSubmit,false);
  assert.equal(readonly.callsFor('source').length,0);
});
test('无直提旧包时只使用客户权威绑定，区分待接、已接收和历史内委',async()=>{
  for(const [mode,status] of [['EXTERNAL','HANDOVER_SUBMITTED'],['EXTERNAL','ACCEPTED'],['LEGACY','HANDOVER_RETURNED'],['LEGACY','DISPATCHED']]) {
    const h=harness({route:{customerId:'42'},api:{
      directGet:async()=>directState(), source:async()=>({customerId:'42',companyId:'9',commissionId:'91',mode,status})
    }});
    await h.open();
    assert.equal(h.navigations[0]?.url,'/pages/workflow/commission/index?view=handover&id=91&handoverCustomerId=42',status);
    assert.equal(h.page.data.direct,null);
    assert.equal(h.callsFor('directReceivers').length,0);
  }
});
test('客户或公司错配、历史歧义与无查看权均无原件、原单跳转或提交',async()=>{
  const original={customerId:'42',companyId:'9',commissionId:'91',mode:'EXTERNAL',status:'HANDOVER_RETURNED'};
  const ambiguous=[
    {...original,customerId:'43'},{...original,companyId:'10'},{...original,commissionId:['91','92']},
    [{...original},{...original,commissionId:'92'}],{...original,status:'UNKNOWN'},
    {...original,mode:'LEGACY',status:'DESIGNING'},
    {...original,mode:'LEGACY',status:'DISPATCHED',customerId:'43'},{...original,mode:'LEGACY',status:'DISPATCHED',companyId:'10'},
    {...noEntrust('42'),commissionId:undefined},{...noEntrust('42'),currentRequest:{version:1}}
  ];
  for (const result of [...ambiguous,null]) {
    const h=harness({route:{customerId:'42'},api:{directGet:async()=>directState(),source:async()=>{
      if(result===null) throw {code:403,msg:'无查看权'};
      return result;
    }}});
    await h.open();
    assert.match(h.page.data.error,/核对/);
    assert.equal(h.page.data.ready,false);
    assert.equal(h.navigations.length,0);
    assert.equal(h.callsFor('directReceivers').length,0);
    assert.equal(h.controls().some(node=>['directSubmit','directPreview'].includes(node.attrs?.bindtap)),false);
  }
  const unauthorized=harness({role:'engineer',route:{commissionId:'91',handoverCustomerId:'42'},api:{get:async()=>{throw {code:403,msg:'无查看权'};}}});
  await unauthorized.open();
  assert.equal(unauthorized.page.data.ready,false);
  assert.equal(unauthorized.callsFor('source').length,0);
  assert.equal(unauthorized.controls().some(node=>['submit','previewFile'].includes(node.attrs?.bindtap)),false);
});
test('首次直提前重新确认绑定，发现退回原单后保留原入口；查验故障可重读',async()=>{
  let entrust=noEntrust('42'), failure=false;
  const h=harness({route:{customerId:'42'},api:{
    directGet:async()=>directState(),directReceivers:async()=>[{userId:'8',name:'测试接收人'}],
    source:async()=>{if(failure) throw {code:503,msg:'原委托读取失败'};return entrust;}
  }});
  await h.open();
  assert.equal(h.page.data.direct.canSubmit,true);
  failure=true;
  await h.page.directSubmit(action('submit'));
  assert.match(h.page.data.error,/原委托读取失败/);
  assert.equal(h.page.data.conflict,true);
  assert.equal(h.callsFor('directAction').length,0);
  failure=false;
  await h.page.directReload();
  assert.equal(h.page.data.conflict,false);
  entrust={...source(),status:'HANDOVER_RETURNED'};
  await h.page.directSubmit(action('submit'));
  assert.equal(h.navigations[0]?.url,'/pages/workflow/commission/index?view=handover&id=91&handoverCustomerId=42');
  assert.equal(h.callsFor('directAction').length,0);
});
test('读原委托时切岗或离开，迟到的旧授权不会跳转或提交',async()=>{
  for(const checkAtSubmit of [false,true]){
    const waiting=deferred();
    let calls=0;
    const h=harness({route:{customerId:'42'},api:{
      directGet:async()=>directState(),directReceivers:async()=>[{userId:'8',name:'测试接收人'}],
      source:()=>checkAtSubmit && calls++===0 ? Promise.resolve(noEntrust('42')) : waiting.promise
    }});
    if(checkAtSubmit)await h.open();
    const pending=checkAtSubmit?h.page.directSubmit(action('submit')):h.open();
    await tick();
    h.page.onHide();
    h.switchSession({roleCode:'finance'});
    waiting.resolve({...source(),status:'HANDOVER_RETURNED'});
    await pending;
    assert.equal(h.navigations.length,0);
    assert.equal(h.callsFor('directAction').length,0);
  }
});
test('只标识已核对的 03/06 业务原件，按原归档位置申请预览',async()=>{
  const value=directState();
  const [scheme]=value.designFiles, [quote]=value.quoteFiles;
  const uploaded={stepCode:'QUOTATION',originStepCode:'QUOTATION',assetId:'112',title:'另行上传.pdf'};
  const unknown={...uploaded,originStepCode:'OTHER',assetId:'113',title:'原来源待核对.pdf'};
  Object.assign(quote,{originStepCode:'QUOTATION',originSource:'QUOTE_FILE',originVersionLabel:'报价 V2'});
  value.quoteFiles.push(uploaded,unknown);
  value.businessMaterials.sections=[
    {code:'HOUSE_SELECTION',status:'COMPLETED',files:[scheme],entries:[]},
    {code:'QUOTATION',status:'COMPLETED',files:value.quoteFiles,entries:[]}
  ];
  let deny=false;
  const h=harness({route:{customerId:'42'},permissions:['franchise:customer:write'],api:{
    directGet:async()=>{if(deny)throw {code:403,msg:'当前岗位无权查看'};return copy(value);},
    directReceivers:async()=>[{userId:'8',name:'王工'}]
  }});
  await h.open();
  assert.equal(h.page.data.direct.designFiles[0].reusedBusiness,true);
  assert.deepEqual(h.page.data.direct.quoteFiles.map(file=>file.reusedBusiness),[true,false,false]);
  const texts=h.controls().map(node=>node.text||'');
  assert.equal(texts.filter(text=>text==='沿用业务资料').length,2);
  assert.ok(texts.includes('来源 03 户型选择'));
  assert.ok(texts.includes('来源 06 别墅报价 · 报价文件 · 报价 V2'));
  assert.ok(texts.includes('来源待核对'));
  assert.ok(!texts.includes('沿用签约资料'));
  await h.page.directPreview(originalButton(h,'designFiles',scheme.assetId));
  await h.page.directPreview(originalButton(h,'quoteFiles',quote.assetId));
  assert.deepEqual(h.callsFor('workflowDownload').map(call=>call.args),[
    ['42','HOUSE_SELECTION',scheme.assetId],['42','QUOTATION',quote.assetId]
  ]);
  value.businessMaterials.sections[0].status='DRAFT';
  value.businessMaterials.sections[1].files=[uploaded];
  await h.open();
  assert.equal(h.controls().filter(node=>node.text==='沿用业务资料').length,0);
  Object.assign(quote,{originSource:'WORKFLOW_FILE',originVersionLabel:'',versionLabel:'报价 V3'});
  value.businessMaterials.sections[1].files.push(quote);
  await h.open();
  assert.equal(h.page.data.direct.quoteFiles[0].sourceLabel,'06 别墅报价 · 历史附件');
  assert.equal(h.page.data.direct.quoteFiles[0].filingLabel,'06 别墅报价 · 报价 V3');
  deny=true;
  await h.open();
  assert.equal(h.page.data.direct,null);
  assert.equal(h.controls().filter(node=>node.attrs?.bindtap==='directPreview').length,0);
});
test('客户直接移交按原件格式打开报价表，CAD 图纸不能当成图片',async()=>{
  const value=directState(), requests=[];
  value.designFiles[0].title='结构图.dwg'; value.quoteFiles[0].title='预算.xlsx';
  const h=harness({route:{customerId:'42'},api:{directGet:async()=>copy(value),directReceivers:async()=>[]},
    download:async options=>{
      requests.push(options);
      return {tempFilePath:'/ticket-file',contentType:requests.length===1?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'image/vnd.dwg'};
    }});
  await h.open();
  await h.page.directPreview(originalButton(h,'quoteFiles','111'));
  assert.equal(h.previews[0].fileType,'xlsx');
  await h.page.directPreview(originalButton(h,'designFiles',value.designFiles[0].assetId));
  assert.equal(h.previews.length,1);
  assert.match(h.page.data.error,/图纸|CAD/);
  assert.deepEqual(requests.map(r=>r.timeout),[120000,120000]);
});
test('外委移交已冻结的测量附件按原格式预览，并保留版本绑定',async()=>{
  const h=harness({kind:'pending',role:'engineer',download:async()=>({tempFilePath:'/private',contentType:'application/msword'})});
  const section={code:'MEASUREMENT',recordId:'23',entries:[],files:[{assetId:'292',title:'测量报告.doc'}]};
  h.state.currentPacket.businessMaterials={versionToken:'frozen',sections:[section]};
  h.state.packets=[copy(h.state.currentPacket)];
  await h.open();
  await h.page.previewFile(fileEvent({kind:'business',version:1,code:'MEASUREMENT',assetId:'292'}));
  assert.deepEqual(h.callsFor('businessDownload')[0].args,['91',1,'MEASUREMENT','292']);
  assert.equal(h.previews[0].fileType,'doc');
  await h.page.previewFile(fileEvent({kind:'business',version:2,code:'MEASUREMENT',assetId:'292'}));
  assert.equal(h.previews.length,1);
});
test('06 同源原件缺显式 originSource 时按授权同版目录标识，历史按自己冻结的材料核对',async()=>{
  const value=directState();
  const [quote]=value.quoteFiles;
  Object.assign(quote,{originStepCode:'QUOTATION',originSource:'',versionLabel:'V1',originVersionLabel:'V1'});
  const section={code:'QUOTATION',recordId:'46',status:'COMPLETED',entries:[{label:'报价版本',value:'V1'}],files:[quote]};
  value.businessMaterials.sections=[section];
  const h=harness({route:{customerId:'42'},permissions:['franchise:customer:write'],api:{
    directGet:async()=>copy(value),directReceivers:async()=>[{userId:'8',name:'王工'}]
  }});
  await h.open();
  assert.equal(h.page.data.direct.quoteFiles[0].reusedBusiness,true);
  await h.page.directPreview(originalButton(h,'quoteFiles',quote.assetId));
  assert.deepEqual(h.callsFor('workflowDownload')[0].args,['42','QUOTATION',quote.assetId]);
  assert.equal(h.previews.length,1);
  const frozen={...copy(value),status:'RETURNED',version:1,managerUserId:'8'};
  value.revision=2;
  value.status='RETURNED';value.currentPacket=frozen;value.packets=[frozen];
  value.businessMaterials.versionToken='new-version';
  section.entries[0].value='V2';
  await h.open();
  assert.equal(h.page.data.direct.quoteFiles[0].reusedBusiness,false);
  h.page.directTabChange(fileEvent({tab:'history'}));
  assert.equal(h.page.data.directRecord.quoteFiles[0].reusedBusiness,true);
  await h.page.directPreview(originalButton(h,'quoteFiles',quote.assetId));
  assert.deepEqual(h.callsFor('directDownload')[0].args,['42',1,'QUOTATION',quote.assetId]);
  value.customerId='47';
  await h.open();
  assert.match(h.page.data.error,/客户移交数据不匹配/);
  assert.equal(h.callsFor('directDownload').length,1);
});
test('退回后缺件展示当前待补清单，仍可补报价和签约；历史保留当时原件',async()=>{
  const original=directState(), archived={...original,version:1,status:'RETURNED',managerUserId:'8',managerName:'王工',decisionNote:'补报价'};
  for (const status of ['READY','RETURNED']) {
    const value={...original,canSubmit:false,quoteFiles:[],status,missing:['缺少本次正式报价原件','请完成现场测量并上传原件','请签署正式施工合同并核对付款计划'],
      currentPacket:status==='RETURNED'?archived:null,packets:status==='RETURNED'?[archived]:[]};
    const h=harness({route:{customerId:'42'},permissions:['franchise:customer:write'],api:{directGet:async()=>value,
      directReceivers:async()=>[{userId:'8',name:'王工'}]}});
    await h.open();assert.equal(h.page.data.direct.canPrepare,true);assert.equal(h.page.data.direct.quoteFiles.length,0);
    const flat=ns=>ns.flatMap(n=>[n,...flat(n.children||[])]);
    const nodes=flat(render(path.join(root,'miniprogram/pages/external-handover/index.wxml'),h.page.data));
    assert.equal(h.page.data.directReceiverId,'8');
    assert.equal(nodes.filter(n=>n.attrs?.bindtap==='directSupplement').length,3);
    const text=nodes.map(n=>n.text||'').join(' ');
    for(const missing of value.missing) assert.ok(text.includes(missing),missing);
    assert.ok(!nodes.some(n=>n.attrs?.['data-action']==='submit'));
    if(status==='RETURNED')assert.equal(h.page.data.direct.packets[0].quoteFiles.length,1);
  }
});
test('缺件时先选择工程对接人；按缺项补录回原页后保留人和交底，按新资料版本提交',async()=>{
  const items=[
    ['DESIGN_FILE','HOUSE_SELECTION','需补设计图'],['QUOTE_FILE','QUOTATION','需补报价原件'],
    ['CONTRACT','CONTRACT','需补签署的合同'],['MEASUREMENT','MEASUREMENT','需补测量原件'],
    ['PAYMENT_PLAN','CONTRACT','需补合同付款分期']
  ].map(([code,stepCode,message])=>({code,stepCode,message}));
  let value={...directState(),missingItems:items,missing:items.map(row=>row.message),canSubmit:false};
  value.designFiles[0].versionLabel='设计二稿';
  const h=harness({route:{customerId:'42'},permissions:['franchise:customer:write'],api:{
    directGet:async()=>copy(value),directReceivers:async()=>[{userId:'8',name:'王工'},{userId:'9',name:'张工'}],
    directAction:async()=>{throw Error('receipt');}
  }});
  await h.open();
  assert.equal(h.page.data.directReceiverIndex,-1);
  const entryWxml = fs.readFileSync(path.join(root, 'miniprogram/pages/external-handover/index.wxml'), 'utf8');
  assert.match(entryWxml, /is="direct-handover"[^>]*data="[^"]*\bdirectReceiverOptions\b/, '原生模板须接收包含“请选择”的候选名单');
  assert.match(entryWxml, /is="direct-handover"[^>]*data="[^"]*\breceiverError\b/, '原生模板须接收名单的加载错误');
  const picker=h.controls().find(n=>n.attrs?.bindchange==='directPickReceiver');
  const receiverRow=picker?.children.find(node=>node.attrs?.class?.split(' ').includes('direct-receiver'));
  assert.ok(receiverRow, '原生 picker 必须直接包含整行，避免全行伪元素拦截点按');
  assert.ok(receiverRow.children.some(node=>node.tag==='text' && node.children.some(child=>child.text?.includes('工程接收人'))));
  assert.ok(receiverRow.children.some(node=>node.attrs?.class?.includes('zs-select-trigger') && node.children.some(child=>child.text?.includes('请选择'))));
  assert.match(h.page.data.direct.designFiles[0].sourceLabel,/03 户型选择 · 设计二稿/);
  const rendered=h.controls().map(n=>n.text||'').join(' ');
  assert.ok(rendered.indexOf('工程接收人')<rendered.indexOf('待补资料'));
  h.page.directPickReceiver({currentTarget:{dataset:{placeholder:'1'}},detail:{value:1}}); assert.equal(h.page.data.directReceiverId,'8');
  h.page.directPickReceiver({currentTarget:{dataset:{placeholder:'1'}},detail:{value:2}}); h.page.directInput({detail:{value:'施工前核对边界'}});
  for(const [index,item] of items.entries()){
    h.page.directSupplement(fileEvent({key:index}));
    const target=item.stepCode==='CONTRACT'?'/pages/workflow/payment-plan/index?customerId=42&mode=sign'
      +(item.code==='PAYMENT_PLAN'?'&focus=paymentPlan':'')
      :'/pages/customer-flow/index?customerId=42&step='+item.stepCode;
    assert.equal(h.navigations.at(-1).url,target+'&fromHandover=42');
  }
  h.page.onHide();
  value={...value,missingItems:[],missing:[],canSubmit:true,businessMaterials:{versionToken:'after-repair',sections:[]}};
  await h.open();assert.equal(h.page.data.conflict,false);
  assert.equal(h.page.data.directReceiverIndex,1);assert.equal(h.page.data.directNote,'施工前核对边界');
  await h.page.directSubmit(action('submit'));
  assert.deepEqual(h.callsFor('directAction')[0].args[2],{
    managerUserId:'9',note:'施工前核对边界',checkedMaterialsVersion:'after-repair',revision:0});
});
test('工程对接人从名单移除时，多次刷新也不得自动换成唯一剩下的人',async()=>{
  for (const withDraft of [false,true]) {
    let receivers=withDraft?[{userId:'8',name:'甲'},{userId:'9',name:'乙'}]:[{userId:'8',name:'甲'}];
    const h=harness({route:{customerId:'42'},permissions:['franchise:customer:write'],api:{
      directGet:async()=>directState(),directReceivers:async()=>receivers,directAction:async()=>{throw Error('receipt');}
    }});
    await h.open();
    if(withDraft) {
      h.page.directPickReceiver({currentTarget:{dataset:{placeholder:'1'}},detail:{value:1}});
      h.page.directInput({detail:{value:'原交底说明'}});
    }
    assert.equal(h.page.data.directReceiverId,'8');
    receivers=[{userId:'9',name:'乙'}];
    for(let refresh=0;refresh<2;refresh++){
      await h.page.loadDirect();
      assert.equal(h.page.data.directReceiverIndex,-1);
      assert.match(h.page.data.error,/请重新选择/);
      assert.equal(h.page.data.directNote,withDraft?'原交底说明':'');
      const picker = h.controls().find(node => node.tag === 'picker' && node.attrs.bindchange === 'directPickReceiver');
      assert.ok(picker && !picker.attrs.disabled, '只剩一名候选时也应能打开选择器');
      assert.deepEqual(h.page.data.directReceiverOptions, ['请选择', '乙']);
      h.page.directPickReceiver({currentTarget:{dataset:{placeholder:picker.attrs['data-placeholder']}},detail:{value:0}});
      assert.equal(h.page.data.directReceiverIndex,-1);
      await h.page.directSubmit(action('submit'));
      assert.equal(h.callsFor('directAction').length,0);
    }
    h.page.directPickReceiver({currentTarget:{dataset:{placeholder:'1'}},detail:{value:1}});
    await h.page.directSubmit(action('submit'));
    assert.equal(h.callsFor('directAction')[0].args[2].managerUserId,'9');
  }
});
test('名单在提交时才变化，业务员能重新读取并保留原交底',async()=>{
  let people=[{userId:'8',name:'甲'},{userId:'9',name:'乙'}];
  const h=harness({route:{customerId:'42'},api:{
    directGet:async()=>directState(),directReceivers:async()=>people,
    directAction:async()=>{throw Object.assign(new Error('请选择同公司在岗的工程接收人'),{code:400});}
  }});
  await h.open();
  h.page.directPickReceiver({currentTarget:{dataset:{placeholder:'1'}},detail:{value:1}});
  h.page.directInput({detail:{value:'需要保留的现场交底'}});
  people=[{userId:'9',name:'乙'}];
  await h.page.directSubmit(action('submit'));
  assert.match(h.page.data.error,/在岗/);
  await h.page.directReload();
  assert.equal(h.page.data.directReceiverIndex,-1);
  assert.equal(h.page.data.directNote,'需要保留的现场交底');
  assert.match(h.page.data.error,/重新选择/);
  assert.equal(h.callsFor('directAction').length,1);
});
test('直接移交区分名单加载、失败、撤权与空名单，重读按编号恢复所选对接人',async()=>{
  const people=[{userId:'8',name:'测试甲'},{userId:'9',name:'测试乙'}];
  const networkError={code:-1,message:'网络暂时不可用'};
  let readReceivers=async()=>{throw networkError;};
  const h=harness({route:{customerId:'42'},api:{directGet:async()=>directState(),directReceivers:()=>readReceivers(),
    directAction:async(_id,_action,body)=>{
      const current={...directState(),version:1,status:'PENDING',managerUserId:body.managerUserId,managerName:'测试乙'};
      return {...directState(),revision:1,status:'PENDING',canSubmit:false,currentPacket:current,packets:[current]};
    }}});
  const text=()=>h.controls().map(node=>node.text||'').join(' ');
  const control=handler=>h.controls().find(node=>node.attrs?.bindchange===handler||node.attrs?.bindtap===handler);
  const pick=value=>h.page.directPickReceiver({currentTarget:{dataset:{placeholder:control('directPickReceiver').attrs['data-placeholder']}},detail:{value}});
  await h.open();
  assert.match(text(),/网络暂时不可用/);
  assert.doesNotMatch(text(),/暂无可选对接人/);
  assert.match(text(),/对接人名单加载失败/);
  assert.ok(control('directReload'));
  assert.equal(control('directPickReceiver'),undefined);
  assert.equal(control('directSubmit').attrs.disabled,true);

  readReceivers=async()=>[];
  await h.page.directReload();
  assert.match(text(),/暂无可选对接人/);
  assert.doesNotMatch(text(),/网络暂时不可用|对接人名单加载失败/);
  assert.equal(control('directSubmit').attrs.disabled,true);

  readReceivers=async()=>people;
  h.page.onUnload();h.mount({customerId:'42'});await h.open();
  assert.deepEqual(control('directPickReceiver').attrs.range,['请选择','测试甲','测试乙']);
  assert.equal(control('directPickReceiver').attrs.disabled,false);
  assert.equal(control('directSubmit').attrs.disabled,true);
  pick('1');assert.equal(h.page.data.directReceiverId,'8');
  assert.match(text(),/测试甲/);
  pick('2');assert.equal(h.page.data.directReceiverId,'9');
  assert.match(text(),/测试乙/);

  let rejectRefresh;
  readReceivers=()=>new Promise((_,reject)=>{rejectRefresh=reject;});
  h.page.onHide();const refresh=h.open();await tick();
  assert.match(text(),/正在读取对接人名单/);
  assert.equal(control('directPickReceiver'),undefined);
  assert.equal(control('directSubmit').attrs.disabled,true);
  rejectRefresh(networkError);await refresh;
  h.page.directInput({detail:{value:'保留交底'}});
  assert.match(text(),/网络暂时不可用/);
  assert.doesNotMatch(text(),/暂无可选对接人/);
  assert.equal(h.page.data.directReceiverId,'9');
  await h.page.directSubmit(action('submit'));
  assert.equal(h.callsFor('directAction').length,0);

  readReceivers=async()=>[...people].reverse();
  await h.page.directReload();
  assert.equal(control('directPickReceiver').attrs.value,1);
  assert.match(text(),/测试乙/);
  assert.equal(control('directSubmit').attrs.disabled,false);
  await h.page.directSubmit(action('submit'));
  assert.equal(h.callsFor('directAction')[0].args[2].managerUserId,'9');
  assert.equal(h.callsFor('directAction')[0].args[2].note,'保留交底');
  assert.equal(h.page.data.direct.current.managerUserId,'9');

  readReceivers=async()=>{throw {code:403,message:'当前身份无权读取名单'};};
  h.page.onUnload();h.mount({customerId:'42'});await h.open();
  assert.match(text(),/当前身份无权读取名单/);
  assert.doesNotMatch(text(),/暂无可选对接人|对接人名单加载失败|测试乙/);
  assert.deepEqual(h.page.data.directReceivers,[]);
  assert.equal(control('directPickReceiver'),undefined);
  await h.page.directSubmit(action('submit'));
  assert.equal(h.callsFor('directAction').length,1);
});
test('直接移交资料冲突锁住选人，核对最新版后保留交底并移交给第二名',async()=>{
  const initial=directState();
  const intermediate={...initial,businessMaterials:{...initial.businessMaterials,versionToken:'business-v2'}};
  const updated={...initial,businessMaterials:{...initial.businessMaterials,versionToken:'business-v3'}};
  const people=[{userId:'8',name:'测试甲'},{userId:'9',name:'测试乙'}];
  let read=async()=>initial, receivers=async()=>people;
  const h=harness({route:{customerId:'42'},api:{directGet:()=>read(),directReceivers:()=>receivers(),
    directAction:async(_id,_action,body)=>{
      const current={...updated,version:1,status:'PENDING',managerUserId:body.managerUserId,managerName:'测试乙',note:body.note};
      return {...updated,revision:1,status:'PENDING',canSubmit:false,currentPacket:current,packets:[current]};
    }}});
  const button=handler=>h.controls().find(node=>node.attrs?.bindtap===handler);
  const picker=()=>h.controls().find(node=>node.attrs?.bindchange==='directPickReceiver');
  const text=()=>h.controls().map(node=>node.text||'').join(' ');
  const reload=()=>h.page[button('directReload').attrs.bindtap]();
  const confirm=async()=>{await reload();h.modal.success({confirm:true});await tick();};
  await h.open();
  assert.equal(picker().attrs.disabled,false);
  h.page.directInput({detail:{value:'保留这份交底说明'}});

  let readComplete;
  read=()=>new Promise(resolve=>{readComplete=resolve;});
  h.page.onHide();const reopening=h.open();await tick();
  assert.equal(h.page.data.directReceivers.length,2);
  assert.match(text(),/正在读取对接人名单/);
  assert.equal(picker(),undefined);
  assert.equal(button('directSubmit').attrs.disabled,true);
  readComplete(intermediate);await reopening;
  assert.equal(h.page.data.conflict,true);
  assert.equal(picker(),undefined);
  assert.match(text(),/核对最新资料后可选/);
  assert.doesNotMatch(text(),/请选择/);
  await reload();h.modal.success({confirm:false});
  assert.equal(h.page.data.conflict,true);

  read=async()=>updated;
  h.page.onHide();await h.open();
  assert.equal(h.page.data.conflict,true);
  assert.equal(h.page.data.direct.businessMaterials.versionToken,'business-v3');
  read=async()=>intermediate;
  await confirm();
  assert.match(text(),/未获取到最新移交资料/);
  assert.equal(h.page.data.direct.businessMaterials.versionToken,'business-v3');
  assert.equal(h.page.data.conflict,true);
  assert.equal(h.page.data.directNote,'保留这份交底说明');
  assert.equal(picker(),undefined);
  assert.equal(button('directSubmit').attrs.disabled,true);

  read=async()=>initial;
  await confirm();
  assert.equal(h.page.data.direct.businessMaterials.versionToken,'business-v3');
  assert.equal(picker(),undefined);
  assert.equal(button('directSubmit').attrs.disabled,true);

  read=async()=>updated;
  receivers=async()=>{throw {code:-1,message:'网络暂时不可用'};};
  await confirm();
  assert.match(text(),/对接人名单加载失败/);
  assert.equal(h.page.data.conflict,true);
  assert.equal(h.page.data.directNote,'保留这份交底说明');
  assert.equal(picker(),undefined);
  await h.page.directSubmit(action('submit'));
  assert.equal(h.callsFor('directAction').length,0);

  receivers=async()=>people;
  read=()=>new Promise(resolve=>{readComplete=resolve;});
  h.page.onHide();const superseded=h.open();await tick();
  read=async()=>updated;
  h.page.onHide();await h.open();
  assert.equal(h.page.data.conflict,true,'普通重进不代替对最新版的明确核对');
  await confirm();
  readComplete(initial);await superseded;
  assert.equal(h.page.data.conflict,false);
  assert.equal(h.page.data.directNote,'保留这份交底说明');
  assert.equal(picker().attrs.disabled,false);
  assert.equal(button('directSubmit').attrs.disabled,true);
  h.page[picker().attrs.bindchange]({currentTarget:{dataset:{placeholder:picker().attrs['data-placeholder']}},detail:{value:'2'}});
  assert.match(text(),/测试乙/);
  await h.page[button('directSubmit').attrs.bindtap](action('submit'));
  assert.deepEqual(h.callsFor('directAction')[0].args[2],{
    revision:0,checkedMaterialsVersion:'business-v3',managerUserId:'9',note:'保留这份交底说明'});
  assert.equal(h.page.data.direct.current.managerUserId,'9');

  read=async()=>{throw {code:403,message:'当前身份无权查看移交'};};
  await h.open();
  assert.match(text(),/当前身份无权查看移交/);
  assert.equal(picker(),undefined);
  assert.equal(button('directSubmit'),undefined);
  assert.deepEqual(h.page.data.directReceivers,[]);

  read=async()=>initial;
  h.switchSession();await h.open();
  assert.equal(h.page.data.direct.businessMaterials.versionToken,'business-v1');
  assert.equal(h.page.data.directNote,'');
  assert.equal(picker().attrs.disabled,false);
});
test('待接收的原工程人员离岗后由业务显式改派，保留交底并使用当前资料版本',async()=>{
  const ready=directState();
  const old={...ready,version:1,status:'PENDING',managerUserId:'8',managerName:'原工程人员',note:'保留原交底'};
  let value={...ready,status:'PENDING',revision:6,canSubmit:true,canDecide:false,canReplaceReceiver:true,
    businessMaterials:{versionToken:'business-current',sections:[]},currentPacket:old,packets:[old]};
  const api={directGet:async()=>copy(value),directReceivers:async()=>[{userId:'9',name:'新工程人员'}],
    directAction:async(_id,method,body)=>{
      assert.equal(method,'submit');
      const current={...old,version:2,managerUserId:body.managerUserId,managerName:'新工程人员',note:body.note};
      value={...value,revision:8,canSubmit:false,canReplaceReceiver:false,currentPacket:current,packets:[current,{...old,status:'RETURNED'}]};
      return copy(value);
    }};
  const h=harness({route:{customerId:'42'},role:'sales',api});
  await h.open();
  assert.equal(h.page.data.direct.canReplaceReceiver,true);
  assert.equal(h.page.data.directReceiverIndex,-1,'即使只剩一名有效人员也必须手选');
  assert.equal(h.page.data.directNote,'保留原交底');
  assert.equal(h.page.data.direct.businessMaterials.versionToken,'business-current');
  assert.match(h.controls().map(node=>node.text||'').join(' '),/原工程人员已无法接收.*重新选择/);
  await h.page.directSubmit(action('submit'));
  assert.equal(h.callsFor('directAction').length,0);
  h.page.directPickReceiver({currentTarget:{dataset:{placeholder:'1'}},detail:{value:1}});
  await h.page.directSubmit(action('submit'));
  assert.deepEqual(h.callsFor('directAction')[0].args.slice(0,3),['42','submit',{
    revision:6,checkedMaterialsVersion:'business-current',managerUserId:'9',note:'保留原交底'}]);
  assert.equal(h.page.data.direct.canReplaceReceiver,false);
  assert.equal(h.page.data.direct.current.managerUserId,'9');

  const noneValue={...value,revision:8,canSubmit:true,canReplaceReceiver:true,currentPacket:old,packets:[old]};
  const none=harness({route:{customerId:'42'},role:'sales',api:{directGet:async()=>copy(noneValue),directReceivers:async()=>[]}});
  await none.open();
  await none.page.directSubmit(action('submit'));
  assert.equal(none.callsFor('directAction').length,0,'没有有效接收人时不得提交');

  for(const options of [{role:'engineer',replace:true},{role:'sales',replace:false}]){
    const readonly=harness({route:{customerId:'42'},role:options.role,api:{directGet:async()=>copy({...value,revision:9,
      canReplaceReceiver:options.replace}),directReceivers:async()=>{throw Error('不应读取名单');}}});
    await readonly.open();
    assert.equal(readonly.page.data.direct.canPrepare,false,options.role);
    assert.equal(readonly.callsFor('directReceivers').length,0,options.role);
  }

  const customerModel=require('../miniprogram/pages/customer-flow/model');
  const card=customerModel.handoverChecklist({steps:[]},{...noneValue,canReplaceReceiver:true});
  assert.equal(card.canReplaceReceiver,true);
  assert.match(card.statusLabel,/无法接收.*改派/);
  const customerWxml=fs.readFileSync(path.join(root,'miniprogram/pages/customer-flow/index.wxml'),'utf8');
  assert.match(customerWxml,/handoverCard\.canReplaceReceiver\?'改派工程接收人'/);
});
test('补件替换深层页面后仅同客户同岗位可恢复；历史包和并发版本继续校验',async()=>{
  for (const variant of ['same','post','customer','revision','unrelated']) {
    let value={...directState(),canSubmit:false,missing:['缺报价文件']};
    const h=harness({route:{customerId:'42'},permissions:['franchise:customer:write'],api:{
      directGet:async()=>copy(value),directReceivers:async()=>[{userId:'8',name:'王工'},{userId:'9',name:'张工'}]
    }});
    await h.open();h.page.directPickReceiver({detail:{value:1}});h.page.directInput({detail:{value:'交底草稿'}});
    h.page.directSupplement(fileEvent({key:0}));h.page.onUnload();
    if(variant==='post')h.switchSession();
    const customerId=variant==='customer'?'43':'42';
    value={...value,customerId,revision:variant==='revision'?1:0,businessMaterials:{versionToken:'corrected',sections:[]}};
    h.mount({customerId,resumeHandover:variant==='unrelated'?'':customerId});await h.open();
    assert.equal(h.page.data.directNote,['same','revision'].includes(variant)?'交底草稿':'',variant);
    assert.equal(h.page.data.directReceiverIndex,['same','revision'].includes(variant)?1:-1,variant);
    assert.equal(h.page.data.conflict,variant==='revision',variant);
  }
});
test('按客户复用设计和报价原件；未知回执用同一幂等键重试，工程打开冻结版本',async()=>{
  let value=directState(), fail=true;
  const api={
    directGet:async()=>copy(value),directReceivers:async()=>[{userId:'8',name:'王工'}],
    directDownload:async()=>({downloadUrl:'/files/authorized'}),
    directAction:async(_id,method,body)=>{
      if (fail){fail=false;throw Error('lost receipt');}
      if(method==='submit'){
        const row={version:1,status:'PENDING',managerUserId:'8',managerName:'王工',note:body.note,designFiles:value.designFiles,
          quoteFiles:value.quoteFiles,businessMaterials:value.businessMaterials,paymentPlan:null};
        value={...value,status:'PENDING',revision:1,canSubmit:false,canDecide:true,currentPacket:row,packets:[row]};
      } else if(method==='receive'){
        const accepted={...value.currentPacket,status:'ACCEPTED'};
        value={...value,status:'ACCEPTED',revision:2,canDecide:false,projectId:'55',currentPacket:accepted,packets:[accepted]};
      }
      return copy(value);
    }};
  const h=harness({role:'sales',route:{customerId:'42'},permissions:[],api});await h.open();
  assert.equal(h.page.data.direct.canSubmit,true);assert.equal(h.page.data.direct.designFiles[0].stepCode,'HOUSE_SELECTION');
  const tree=render(path.join(root,'miniprogram/pages/external-handover/index.wxml'),h.page.data);
  const flat=ns=>ns.flatMap(n=>[n,...flat(n.children||[])]);
  assert.ok(flat(tree).some(n=>n.attrs?.bindtap==='directSubmit'));
  assert.ok(!flat(tree).some(n=>['choosePhoto','chooseFile'].includes(n.attrs?.bindtap)));
  h.page.directPickReceiver({detail:{value:0}});await h.page.directSubmit(action('submit'));assert.ok(h.page.data.uncertain);
  await h.page.directRetry();const calls=h.callsFor('directAction');assert.deepEqual(calls[0].args,calls[1].args);
  assert.equal(h.callsFor('source').length,2);
  assert.deepEqual(calls[1].args[2],{revision:0,checkedMaterialsVersion:'business-v1',managerUserId:'8',note:''});
  const engineer=harness({role:'engineer',route:{customerId:'42'},permissions:[],api});await engineer.open();assert.ok(engineer.page.data.direct.canDecide);
  await engineer.page.directPreview(originalButton(engineer,'quoteFiles','111'));
  assert.deepEqual(engineer.callsFor('directDownload')[0].args,['42',1,'QUOTATION','111']);
  assert.equal(engineer.previews.length,1);assert.equal(engineer.callsFor('source').length,0);assert.equal(h.callsFor('get').length,0);
  assert.ok(engineer.controls().some(node => node.tag === 'button' && node.attrs['data-action'] === 'receive'));
  await engineer.page.directSubmit(action('receive'));
  assert.equal(engineer.callsFor('directAction').length,0);
  engineer.page.directCheck();
  await engineer.page.directSubmit(action('receive'));
  const received=engineer.callsFor('directAction')[0].args;
  assert.deepEqual(received.slice(0,3),['42','receive',{revision:1,handoverVersion:1,confirmed:true,reason:''}]);
  assert.equal(engineer.page.data.direct.status,'ACCEPTED');
  assert.equal(engineer.page.data.direct.projectId,'55');
  assert.equal(engineer.page.data.direct.current.managerUserId,'8');
});

test('展开全部业务分组和合同分期，可直接打开最后一份设计、报价及测量原件',async()=>{
  const value=directState();
  value.designFiles.push({stepCode:'HOUSE_SELECTION',assetId:'116',title:'二层立面修改图.pdf'});
  value.quoteFiles.push({stepCode:'QUOTATION',assetId:'117',title:'报价分项明细.pdf',
    versionLabel:'报价V3',originStepCode:'MEASUREMENT',originSource:'SUPPLEMENT',originVersionLabel:'复核V2'});
  const measurement={code:'MEASUREMENT',recordId:'35',title:'实测资料清单',status:'COMPLETED',
    entries:[{label:'实测地址',value:'戴河镇现场实测点'}],files:[{assetId:'118',title:'现场测量复核.pdf'}]};
  const additional=Array.from({length:24},(_,i)=>({code:'SUPPLEMENT',recordId:String(60+i),status:'RECORDED',
    title:'补充资料第'+(i+1)+'组',entries:[{label:'现场备注',value:'附注第'+(i+1)+'条'}],files:[]}));
  value.businessMaterials.sections=[quoteSection,measurement,...additional];
  value.paymentPlan={...plan(),source:'CONTRACT',contractId:'51',contractPlanVersion:2};
  const h=harness({route:{customerId:'42'},permissions:['franchise:customer:write'],
    api:{directGet:async()=>copy(value),directReceivers:async()=>[{userId:'8',name:'王工'}]}});
  await h.open();assert.equal(h.page.data.ready,true);
  assert.equal(h.page.data.direct.quoteFiles[1].sourceLabel,'05 现场测量 · 附加资料 · 复核V2');
  assert.equal(h.page.data.direct.quoteFiles[1].filingLabel,'06 别墅报价 · 报价V3');
  await h.page.directPreview(originalButton(h,'designFiles','116'));
  await h.page.directPreview(originalButton(h,'quoteFiles','117'));
  const materialsTab=h.controls().find(n=>n.attrs?.['data-tab']==='materials');
  assert.ok(materialsTab);
  h.page[materialsTab.attrs.bindtap](fileEvent({tab:materialsTab.attrs['data-tab']}));
  const nodes=h.controls(),viewport=nodes.find(n=>n.tag==='scroll-view' && 'scroll-y' in n.attrs);
  assert.ok(viewport,'长目录可在内容区滚动');
  const visibleText=n=>[n.text,...(n.children||[]).map(visibleText)].filter(Boolean).join(' ');
  const text=visibleText(viewport);
  for(const label of ['正式报价','实测资料清单','戴河镇现场实测点','补充资料第24组','附注第24条','开工前','完工验收','500.01']) {
    assert.ok(text.includes(label),'打开后可读到 '+label);
  }
  assert.ok(!nodes.some(n=>['directPickGroup','directGroupFacts','directPlan'].includes(n.attrs?.bindtap||n.attrs?.bindchange)));
  await h.page.directPreview(originalButton(h,'group','118','MEASUREMENT-35'));
  assert.deepEqual(h.callsFor('workflowDownload').map(c=>c.args),[
    ['42','HOUSE_SELECTION','116'],['42','QUOTATION','117'],['42','MEASUREMENT','118']]);
  await h.page.directPreview(fileEvent({source:'group',assetId:'118',groupKey:'QUOTATION-44'}));
  assert.equal(h.callsFor('workflowDownload').length,3);assert.equal(h.callsFor('directDownload').length,0);
  assert.equal(h.previews.length,3);
});

test('只读历史按所选冻结版本与分组下载，旧版本撤权后不打开已取回的原件',async()=>{
  const current=directState();
  const supplement=(recordId,assetId,title)=>({code:'SUPPLEMENT',recordId,title,status:'RECORDED',
    entries:[{label:'补充说明',value:title+'说明'}],files:[{assetId,title:title+'.pdf'}]});
  const first={...current,version:1,status:'RETURNED',managerUserId:'8',managerName:'王工',decisionNote:'补充后再交',
    quoteFiles:[{stepCode:'QUOTATION',assetId:'201',title:'第一版正式报价.pdf'}],
    businessMaterials:{versionToken:'frozen-1',sections:[supplement('72','202','第一次复测'),supplement('73','203','第二次复测')]}};
  const latest={...current,version:2,status:'ACCEPTED',managerUserId:'8',managerName:'王工',
    businessMaterials:{versionToken:'frozen-2',sections:[supplement('81','204','最新复测')]}};
  let value={...current,status:'ACCEPTED',revision:4,projectId:'91',canSubmit:false,canDecide:false,
    currentPacket:latest,packets:[latest,first]};
  const held=deferred();let hold=false;
  const h=harness({route:{customerId:'42'},role:'boss',api:{directGet:async()=>copy(value),
    directDownload:async()=>({downloadUrl:'/frozen-ticket'})},
    download:async()=>hold?held.promise:{tempFilePath:'/from-history.pdf',contentType:'application/pdf'}});
  await h.open();
  const editing=['directPickReceiver','directInput','directCheck','directSubmit','directSupplement'];
  assert.ok(!h.controls().some(n=>editing.includes(n.attrs?.bindtap||n.attrs?.bindchange||n.attrs?.bindinput)));
  assert.ok(h.controls().some(n=>n.attrs?.['data-tab']==='history'));
  h.page.directTabChange(fileEvent({tab:'history'}));
  assert.ok(h.controls().some(n=>n.attrs?.bindchange==='directPickVersion'));
  h.page.directPickVersion({detail:{value:1}});
  assert.equal(h.page.data.directRecord.version,1);
  const text=h.controls().map(n=>n.text||'').join(' ');
  for(const term of ['第一版正式报价.pdf','第一次复测说明','第二次复测说明'])assert.ok(text.includes(term),term);
  assert.ok(!text.includes('最新复测说明'));
  await h.page.directPreview(originalButton(h,'quoteFiles','201'));
  const second=originalButton(h,'group','203','SUPPLEMENT-73');
  await h.page.directPreview(second);
  await h.page.directPreview(fileEvent({source:'group',assetId:'203',groupKey:'SUPPLEMENT-72'}));
  assert.deepEqual(h.callsFor('directDownload').map(c=>c.args),[['42',1,'QUOTATION','201'],['42',1,'SUPPLEMENT','203']]);
  assert.equal(h.callsFor('workflowDownload').length,0);assert.equal(h.previews.length,2);
  hold=true;
  const pending=h.page.directPreview(second);await tick();
  value={...value,packets:[latest]};
  held.resolve({tempFilePath:'/no-longer-permitted.pdf',contentType:'application/pdf'});await pending;
  assert.equal(h.previews.length,2);assert.equal(h.page.data.ready,false);
});
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function load(file, mocks, globals = {}) {
  const filename = path.join(root, file), real = createRequire(filename), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, require: name => name in mocks ? mocks[name] : real(name), ...globals }, { filename }); return module.exports;
}
function plan() { return { customerId: '42', companyId: '9', source: 'DRAFT', revision: 2, totalCents: '100001', contractId: null, contractPlanVersion: null,
  stages: [{ sequence: 1, label: '开工前', amountCents: '50000', ratioBps: 5000, trigger: 'BEFORE_START' }, { sequence: 2, label: '完工验收', amountCents: '50001', ratioBps: 5000, trigger: 'ON_FINISH' }] }; }
function packet(version = 1, status = 'PENDING') { return { version, resultVersion: 1, status, drawingVersion: '外部V2', confirmationDate: '2026-11-24', note: '客户确认窗位，注意现场坡差',
  managerUserId: '8', managerName: '本公司工程师', files: model.slots.map((slot, i) => ({ slot: slot.slot, assetId: ['900719925474099999', '101', '102', '103'][i], title: slot.label })),
  paymentPlan: plan(), submittedByUserId: '7', createdAt: '2026-11-24T10:00:00+08:00', decisionNote: status === 'RETURNED' ? '请补充边界确认' : '', decidedByUserId: status !== 'PENDING' ? '8' : null, decidedAt: status !== 'PENDING' ? '2026-11-25T09:00:00+08:00' : null }; }
function state(kind = 'ready') {
  const value = { commissionId: '91', customerId: '42', customerName: '本店客户', mode: 'EXTERNAL', status: 'EXTERNAL_READY', revision: 2, resultVersion: 1,
    projectId: null, canSubmit: true, canDecide: false, allowedActions: ['external-packet-submit'], currentPacket: null, packets: [] };
  if (kind !== 'ready') {
    value.currentPacket = packet(1, ({ pending: 'PENDING', returned: 'RETURNED', accepted: 'ACCEPTED' })[kind]); value.packets = [copy(value.currentPacket)];
    Object.assign(value, { status: { pending: 'HANDOVER_SUBMITTED', returned: 'HANDOVER_RETURNED', accepted: 'ACCEPTED' }[kind], revision: 3,
      canSubmit: kind === 'returned', canDecide: kind === 'pending', allowedActions: kind === 'pending' ? ['external-packet-return', 'external-packet-receive'] : kind === 'returned' ? ['external-packet-submit'] : [] });
    if (kind === 'accepted') value.projectId = '55';
  }
  return value;
}
function source() { return { commissionId: '91', customerId: '42', mode: 'EXTERNAL', currentRequest: { version: 2, paymentPlan: plan() },
  currentResult: { version: 1, data: { requestVersion: 2, drawingVersion: '外部V2', deliveredOn: '2026-11-24', resultAssetId: '900719925474099999', drawingAssetId: '101', reviewAssetId: '102' },
    attachments: model.slots.slice(0, 3).map((slot, i) => ({ assetId: ['900719925474099999', '101', '102'][i], title: slot.label })) } }; }
function harness(options = {}) {
  let definition, generation = 1, key = 0, token = 'token';
  let post = { postId: '70', userId: options.role === 'engineer' || options.role === 'project-manager' ? '8' : '7', orgId: '9', orgType: options.orgType || 'store', roleCode: options.role || 'sales', permissions: options.permissions ?? [] };
  const h = { state: state(options.kind), source: source(), calls: [], toasts: [], navigations: [], previews: [], overrides: options.api || {} };
  const api = Object.fromEntries(['get', 'source', 'receivers', 'submit', 'return', 'receive', 'download', 'businessDownload', 'workflowDownload', 'sourceDownload','directGet','directReceivers','directAction','directDownload'].map(name => [name, async (...args) => {
    h.calls.push({ name, args: copy(args) }); if (h.overrides[name]) return h.overrides[name](...args);
    if (name === 'get') return copy(h.state);
    if (name === 'source') return h.page.directId ? noEntrust(h.page.directId) : copy(h.source);
    if (name === 'receivers') return [{ userId: '7', name: '自己', roleCode: 'engineer' }, { userId: '8', name: '工程师', roleCode: 'engineer' }, { userId: '9', name: '项目经理', roleCode: 'project-manager' }, { userId: '10', name: '财务', roleCode: 'finance' }, { userId: '11', roleCode: 'engineer', active: false }];
    if (['download','sourceDownload','businessDownload','workflowDownload'].includes(name)) return { downloadUrl: 'https://store.test/authorized-file', expiresAt: 1891234567 };
    const body = copy(args[1]); h.state.revision += 1;
    if (name === 'submit') {
      const value = packet(h.state.packets.length + 1); Object.assign(value, { resultVersion: body.resultVersion, note: body.note, confirmationDate: body.confirmationDate, managerUserId: body.managerUserId });
      value.files[3].assetId = body.confirmationAssetId; h.state.currentPacket = value; h.state.packets.unshift(copy(value));
      Object.assign(h.state, { status: 'HANDOVER_SUBMITTED', canSubmit: false, canDecide: true, allowedActions: ['external-packet-return', 'external-packet-receive'] });
    } else {
      Object.assign(h.state.currentPacket, { status: name === 'receive' ? 'ACCEPTED' : 'RETURNED', decisionNote: body.reason, decidedByUserId: '8', decidedAt: '2026-11-25T09:00:00+08:00' });
      h.state.packets = h.state.packets.map(value => value.version === body.handoverVersion ? copy(h.state.currentPacket) : value);
      Object.assign(h.state, { status: name === 'receive' ? 'ACCEPTED' : 'HANDOVER_RETURNED', projectId: name === 'receive' ? '55' : null,
        canSubmit: name === 'return', canDecide: false, allowedActions: name === 'return' ? ['external-packet-submit'] : [] });
    }
    return copy(h.state);
  }]));
  const globals = { Date: class extends Date { static now() { return Date.UTC(2026, 10, 25, 1); } }, wx: { showToast: value => h.toasts.push(value), showModal: value => h.modal = value,
    chooseMessageFile: value => h.filePicker = value, chooseMedia: value => h.photoPicker = value, openDocument: value => h.previews.push(value), previewImage: value => h.previews.push(value) } };
  const mocks = { '../../api/http': { token: () => token, currentPostId: () => post?.postId || '' }, '../../api/auth': { currentApiPost: () => post },
    '../../utils/api-scope': () => JSON.stringify([generation, post]), '../../utils/page-navigation': { open: (url, options) => h.navigations.push({ url, options }), back: value => h.navigations.push({ back: value }) },
    '../../utils/platform-crm': { commandKey: prefix => prefix + '-' + ++key }, './api': api,
    './upload': { run: options.upload || (async pending => ({ assetId: '103', fileName: pending.file.name || '客户确认.pdf', mimeType: 'application/pdf' })) },
    '../../utils/b-asset-download': { downloadTicketFile: options.download || (async () => ({ tempFilePath: '/download.pdf', contentType: 'application/pdf' })) } };
  mocks['./files'] = load('miniprogram/pages/external-handover/files.js', mocks, globals);
  mocks['./direct'] = load('miniprogram/pages/external-handover/direct.js', mocks, globals);
  load('miniprogram/pages/external-handover/index.js', mocks, { ...globals, Page: value => definition = value });
  h.mount=route=>{
    h.page={...definition,data:copy(definition.data),setData(patch){Object.assign(this.data,copy(patch));}};
    h.page.onLoad(route);
  };
  h.mount(options.route || { commissionId: '91' }); h.open = () => h.page.onShow(); h.callsFor = name => h.calls.filter(call => call.name === name);
  h.fill = async () => { h.page.input(event('confirmationDate', '2026-11-24')); h.page.input(event('note', '已与客户核对窗位及现场坡差'));
    const receiverIndex = h.page.data.receivers.findIndex(person => person.userId === '8');
    h.page.pickReceiver({ detail: { value: receiverIndex + 1 } }); h.page.toggleConfirmed(); await h.page.startUpload({ path: '/confirmation.pdf', name: '客户签字.pdf' }); };
  h.switchSession = (next = {}) => { generation++; post = { ...post, postId: String(70 + generation), ...next }; };
  h.logout = () => { token = ''; };
  h.controls = () => { const flat = nodes => nodes.flatMap(node => [node, ...flat(node.children || [])]); return flat(render(path.join(root, 'miniprogram/pages/external-handover/index.wxml'), h.page.data)); };
  return h;
}

test('API uses exact external handover endpoints and original keys; source files have R09 result scope', async () => {
  const calls = [], api = load('miniprogram/pages/external-handover/api.js', { '../../api/http': { get: (...args) => calls.push(['GET', ...args]), post: (...args) => calls.push(['POST', ...args]) } });
  const body = { revision: 2, managerUserId: '900719925474099999' }; await api.get('91'); await api.submit('91', body, 'a'); await api.return('91', body, 'b'); await api.receive('91', body, 'c'); await api.download('91', 2, 'CONFIRMATION'); await api.sourceDownload('42', 1, '900719925474099999');
  assert.deepEqual(copy(calls), [['GET', '/franchise/commissions/91/external-handover'], ['POST', '/franchise/commissions/91/external-handover', body, { 'Idempotency-Key': 'a' }],
    ['POST', '/franchise/commissions/91/external-handover/return', body, { 'Idempotency-Key': 'b' }], ['POST', '/franchise/commissions/91/external-handover/receive', body, { 'Idempotency-Key': 'c' }],
    ['POST', '/franchise/commissions/91/external-handover/versions/2/assets/CONFIRMATION/download-tickets'], ['POST', '/franchise/customers/42/external-entrust/results/1/assets/900719925474099999/download-tickets']]);
});

test('submit validates real customer confirmation, bounded handover note, receiver and explicit confirmation', () => {
  const context = model.detail(state(), '91', '9', { orgType: 'store', roleCode: 'sales' }), people = [{ userId: '8' }];
  const form = { confirmationDate: '2026-11-24', confirmationAssetId: '900719925474099999', note: '真实交底', managerUserId: '8', confirmed: true };
  assert.deepEqual(model.payload('submit', form, context, people, '2026-11-25'), { revision: 2, resultVersion: 1, ...form });
  for (const confirmationDate of ['', '2026-02-30', '2026-11-26', '2026-11-24T00:00']) assert.throws(() => model.payload('submit', { ...form, confirmationDate }, context, people, '2026-11-25'), /日期/);
  for (const note of ['', 'a'.repeat(1001)]) assert.throws(() => model.payload('submit', { ...form, note }, context, people, '2026-11-25'), /说明/);
  assert.throws(() => model.payload('submit', { ...form, managerUserId: '99' }, context, people, '2026-11-25'), /接收人/);
  assert.throws(() => model.payload('submit', { ...form, confirmed: false }, context, people, '2026-11-25'), /确认/);
  for (const confirmationAssetId of ['https://fake.test/file', 900719925474099999, '9223372036854775808']) assert.throws(() => model.payload('submit', { ...form, confirmationAssetId }, context, people, '2026-11-25'), /凭据/);
});

test('直移交同键重试以当前退回原单为准，恢复原因和接收人，不再提示已移交',async()=>{
  let value=directState(),lost=true;
  const h=harness({route:{customerId:'42'},role:'sales',api:{
    directGet:async()=>copy(value),directReceivers:async()=>[{userId:'8',name:'王工'}],
    directAction:async(_id,action,body)=>{
      if(lost){
        lost=false;
        const returned={...copy(value),version:1,status:'RETURNED',managerUserId:'8',managerName:'王工',
          decisionNote:'请补充边界确认',note:body.note};
        value={...value,revision:2,status:'RETURNED',currentPacket:returned,packets:[returned]};
        throw Error('原提交回执丢失');
      }
      return copy(value);
    }
  }});
  await h.open();h.page.directPickReceiver({detail:{value:0}});
  await h.page.directSubmit(action('submit'));
  assert.equal(h.page.data.uncertain,true);
  await h.page.directRetry();
  const writes=h.callsFor('directAction');
  assert.deepEqual(writes[0].args,writes[1].args);
  assert.equal(h.page.data.direct.current.decisionNote,'请补充边界确认');
  assert.match(h.toasts.at(-1).title,/退回/);
  assert.equal(h.page.data.directReceiverId,'8');
  assert.equal(h.page.data.direct.projectId,'');
});
for(const kind of ['returned','accepted'])test('外委移交回执丢失后按当前'+kind+'显示结果，回到可补提状态才重载原件',async()=>{
  let lost=true;
  const h=harness({api:{submit:async()=>{
    if(lost){lost=false;h.state=state(kind);throw Error('原提交回执丢失');}
    return copy(h.state);
  }}});
  await h.open();await h.fill();await h.page.submit(action('submit'));
  assert.equal(h.page.data.uncertain,true);
  await h.page.runPending();
  const writes=h.callsFor('submit');
  assert.deepEqual(writes[0].args,writes[1].args);
  assert.equal(h.toasts.at(-1).title,h.page.data.context.statusLabel);
  if(kind==='returned'){
    assert.equal(h.page.data.context.currentPacket.decisionNote,'请补充边界确认');
    assert.equal(h.page.data.source.files.length,3);assert.equal(h.page.data.receivers.length,3);
    assert.equal(h.page.data.form.managerUserId,'8');
  }else{
    assert.equal(h.page.data.context.projectId,'55');assert.equal(h.page.data.editing,false);
  }
});
test('first submit shows frozen request plan and three files, then adds confirmation; never creates contract or starts project', async () => {
  const h = harness(); await h.open(); assert.equal(h.callsFor('submit').length, 0); assert.equal(h.page.data.source.files.length, 3);
  assert.equal(h.page.data.source.plan.rows[1].amountText, '500.01'); assert.deepEqual(h.page.data.receivers.map(row => row.userId), ['7', '8', '9']);
  await h.fill(); await h.page.submit(action('submit')); const body = h.callsFor('submit')[0].args[1];
  assert.deepEqual(body, { revision: 2, resultVersion: 1, confirmationAssetId: '103', confirmationDate: '2026-11-24', note: '已与客户核对窗位及现场坡差', managerUserId: '8', confirmed: true });
  assert.equal(h.page.data.context.currentPacket.files.length, 4); assert.equal(h.page.data.context.status, 'HANDOVER_SUBMITTED'); assert.equal(h.page.data.context.projectId, '');
  assert.equal(h.calls.some(call => /contract|start|complete|workflow/.test(call.name)), false); assert.equal(h.navigations.length, 0);
});

test('直连移交的唯一本人候选须手选，待接收后同账号须切到工程岗位', async () => {
  let value = directState();
  const h = harness({ route: { customerId: '42' }, api: {
    directGet: async () => copy(value), directReceivers: async () => [{ userId: '7', name: '双岗员工' }],
    directAction: async (_id, command, body) => {
      const row = command === 'submit' ? { version: 1, status: 'PENDING', managerUserId: body.managerUserId,
        managerName: '双岗员工', designFiles: value.designFiles, quoteFiles: value.quoteFiles, businessMaterials: value.businessMaterials }
        : { ...value.currentPacket, status: 'ACCEPTED' };
      value = { ...value, status: row.status, revision: value.revision + 1, canSubmit: false,
        canDecide: command === 'submit', projectId: command === 'receive' ? '55' : null, currentPacket: row, packets: [row] };
      return copy(value);
    }
  } });
  await h.open();
  const picker = h.controls().find(node => node.attrs?.bindchange === 'directPickReceiver');
  assert.deepEqual(picker?.attrs.range, ['请选择', '双岗员工']);
  assert.equal(picker.attrs.value, 0);
  assert.equal(h.page.data.directReceiverId, '');
  await h.page.directSubmit(action('submit'));
  assert.deepEqual(h.callsFor('directAction'), []);
  h.page.directPickReceiver({ ...fileEvent({ placeholder: picker.attrs['data-placeholder'] }), detail: { value: 1 } });
  await h.page.directSubmit(action('submit'));
  assert.equal(h.callsFor('directAction')[0].args[2].managerUserId, '7');
  assert.equal(h.page.data.direct.status, 'PENDING');
  assert.equal(h.controls().some(node => node.attrs?.['data-action'] === 'receive'), false);
  await h.page.directSubmit(action('receive'));
  assert.equal(h.callsFor('directAction').length, 1);
  h.switchSession({ roleCode: 'engineer' });
  await h.open();
  assert.equal(h.page.data.direct.canDecide, true);
  h.page.directCheck();
  await h.page.directSubmit(action('receive'));
  assert.equal(h.callsFor('directAction')[1].args[2].handoverVersion, 1);
  assert.equal(h.page.data.direct.status, 'ACCEPTED');
});

test('外部委托可明确选择本人，同账号在业务岗位不能接收', async () => {
  const h = harness({ api: { receivers: async () => [{ userId: '7', name: '双岗员工', roleCode: 'project-manager' }] } });
  await h.open();
  const picker = h.controls().find(node => node.attrs?.bindchange === 'pickReceiver');
  assert.deepEqual(picker?.attrs.range, ['请选择', '双岗员工']);
  assert.equal(picker.attrs.value, 0);
  assert.equal(h.page.data.form.managerUserId, '');
  h.page.input(event('confirmationDate', '2026-11-24'));
  h.page.input(event('note', '交底已核对'));
  h.page.toggleConfirmed();
  await h.page.startUpload({ path: '/confirmation.pdf', name: '客户签字.pdf' });
  await h.page.submit(action('submit'));
  assert.deepEqual(h.callsFor('submit'), []);
  h.page.pickReceiver({ detail: { value: 1 } });
  await h.page.submit(action('submit'));
  assert.equal(h.callsFor('submit')[0].args[1].managerUserId, '7');
  assert.equal(h.page.data.context.status, 'HANDOVER_SUBMITTED');
  assert.equal(h.controls().some(node => node.attrs?.['data-action'] === 'receive'), false);
  await h.page.submit(action('receive'));
  assert.deepEqual(h.callsFor('receive'), []);
  h.switchSession({ roleCode: 'project-manager' });
  await h.open();
  assert.equal(h.page.data.context.canReceive, true);
  h.page.toggleConfirmed();
  await h.page.submit(action('receive'));
  assert.equal(h.callsFor('receive')[0].args[1].handoverVersion, 1);
  assert.equal(h.page.data.context.status, 'ACCEPTED');
});

test('engineering receiver reads only frozen packet, requires confirmation to receive and opens actual project after success', async () => {
  const h = harness({ kind: 'pending', role: 'engineer', permissions: [] }); await h.open(); assert.equal(h.callsFor('source').length + h.callsFor('receivers').length, 0);
  assert.equal(h.controls().some(node => node.attrs?.bindtap === 'openProject'), false);
  await h.page.submit(action('receive')); assert.equal(h.callsFor('receive').length, 0); assert.match(h.page.data.error, /确认/);
  h.page.toggleConfirmed(); h.page.input(event('reason', '资料核对完成')); await h.page.submit(action('receive'));
  assert.deepEqual(h.callsFor('receive')[0].args[1], { revision: 3, handoverVersion: 1, reason: '资料核对完成', confirmed: true });
  assert.equal(h.page.data.context.status, 'ACCEPTED');
  const receiptButton = h.controls().find(node => node.tag === 'button' && node.attrs.bindtap === 'openProject');
  assert.ok(receiptButton);
  h.page[receiptButton.attrs.bindtap]();
  assert.equal(h.navigations.at(-1).url, '/pages/build/record/index?id=55&view=overview');
  assert.equal(h.calls.some(call => /start|complete/.test(call.name)), false);
});

test('return needs specific reason; returned package remains immutable and sales resubmits a new version with fresh confirmation', async () => {
  const engineer = harness({ kind: 'pending', role: 'project-manager' }); await engineer.open(); await engineer.page.submit(action('return')); assert.equal(engineer.callsFor('return').length, 0);
  engineer.page.input(event('reason', '请补充边界确认')); await engineer.page.submit(action('return')); assert.equal(engineer.callsFor('return')[0].args[1].confirmed, false);
  const h = harness({ kind: 'returned' }); await h.open(); assert.equal(h.page.data.form.confirmationAssetId, ''); assert.equal(h.page.data.form.confirmed, false);
  const old = copy(h.page.data.context.currentPacket); await h.fill(); await h.page.submit(action('submit'));
  assert.equal(h.page.data.context.currentPacket.version, 2); assert.deepEqual(h.page.data.context.packets.find(row => row.version === 1), old);
});

test('boss, finance and headquarters remain readonly; server flags alone do not authorize an unrelated engineer', async () => {
  for (const [role, orgType] of [['boss', 'store'], ['finance', 'store'], ['finance-lead', 'store'], ['hq-admin', 'headquarters']]) {
    const h = harness({ role, orgType, kind: 'pending' }); await h.open(); h.page.toggleConfirmed(); await h.page.submit(action('receive')); await h.page.submit(action('submit'));
    assert.equal(h.page.data.editing, false, role); assert.equal(h.controls().some(node => node.attrs?.bindtap === 'submit'), false, role); assert.equal(h.callsFor('source').length, 0);
  }
  const other = harness({ role: 'engineer', kind: 'pending' }); other.state.currentPacket.managerUserId = '9'; other.state.packets[0].managerUserId = '9'; await other.open(); assert.equal(other.page.data.editing, false);
  const readOnly = harness({ permissions: [] });
  readOnly.state.canSubmit = false;
  await readOnly.open(); assert.equal(readOnly.page.data.context.canSubmit, false);
  assert.equal(readOnly.callsFor('receivers').length, 0);
});

test('accepted handover opens engineering for eligible posts with empty map permissions', async () => {
  for (const role of ['sales', 'sales-lead']) {
    const h = harness({ role, kind: 'accepted' }); await h.open(); assert.equal(h.page.data.context.projectId, '55'); h.page.openProject();
    assert.equal(h.navigations.length, 0); assert.equal(h.controls().some(node => node.attrs?.bindtap === 'openProject'), false);
  }
  for (const role of ['engineer', 'project-manager', 'finance', 'finance-lead', 'boss', 'owner']) {
    const h = harness({ role, kind: 'accepted', permissions: [] }); await h.open();
    assert.ok(h.controls().some(node => node.attrs?.bindtap === 'openProject'),role);
    h.page.openProject(); assert.equal(h.navigations.length, 1,role);
    h.switchSession(); h.page.openProject(); assert.equal(h.navigations.length, 1,role);
  }
});

test('incomplete, invalid or denied handover receipts cannot open an engineering project', async () => {
  for (const change of [state => state.projectId = null, state => state.projectId = 'bad-id', state => state.status = 'HANDOVER_SUBMITTED',
    state => state.commissionId = '99', state => state.currentPacket = null]) {
    const h = harness({ role:'engineer', kind:'accepted', permissions:[] });
    change(h.state);
    await h.open(); h.page.openProject();
    assert.equal(h.controls().some(node => node.attrs?.bindtap === 'openProject'), false);
    assert.equal(h.navigations.length, 0);
  }
  const h = harness({ role:'engineer', kind:'accepted', permissions:[] });
  await h.open();
  h.overrides.get = async () => { throw {code:403,msg:'没有该操作权限'}; };
  await h.page.load(); h.page.openProject();
  assert.equal(h.page.data.context, null);
  assert.equal(h.controls().some(node => node.attrs?.bindtap === 'openProject'), false);
  assert.equal(h.navigations.length, 0);
});

test('a malformed refresh disables an earlier accepted receipt entry until a valid receipt returns', async () => {
  for (const [change,error] of [
    [receipt => receipt.commissionId = '99', /响应不匹配/],
    [receipt => receipt.projectId = 'bad-id', /响应不匹配/],
    [receipt => receipt.currentPacket.note = '不同于历史包', /当前移交与历史版本不匹配/]
  ]) {
    const h = harness({role:'engineer',kind:'accepted'});
    const valid = copy(h.state);
    const button = () => h.controls().find(node => node.attrs?.bindtap === 'openProject');
    await h.open();
    const staleHandler = button().attrs.bindtap;
    change(h.state); await h.page.load();
    assert.match(h.page.data.error,error);
    assert.equal(button(),undefined);
    const readCount = h.calls.length;
    h.page[staleHandler]();
    assert.equal(h.navigations.length,0);
    assert.equal(h.calls.length,readCount);

    h.state = valid; await h.page.load();
    assert.equal(h.page.data.error,'');
    h.page[button().attrs.bindtap]();
    assert.equal(h.navigations[0].url,'/pages/build/record/index?id=55&view=overview');
  }
});

test('late malformed receipts cannot disable a newer session and logout stops its old button', async () => {
  const h = harness({role:'engineer',kind:'accepted'});
  const late = deferred();
  await h.open();
  h.overrides.get = () => late.promise;
  const request = h.page.load();
  h.switchSession();
  delete h.overrides.get;
  await h.open();
  late.resolve({...h.state,commissionId:'99'}); await request;
  assert.equal(h.page.data.error,'');
  assert.ok(h.controls().some(node => node.attrs?.bindtap === 'openProject'));
  h.logout(); h.page.openProject();
  assert.equal(h.navigations.length,0);
  await h.open();
  assert.equal(h.page.data.context,null);
  assert.equal(h.controls().some(node => node.attrs?.bindtap === 'openProject'),false);
});

test('a failed network read preserves the accepted receipt and a valid retry clears the error', async () => {
  const h = harness({role:'engineer',kind:'accepted'});
  await h.open();
  h.overrides.get = async () => {throw {code:503,msg:'网络异常'};};
  await h.page.load();
  assert.equal(h.page.data.error,'网络异常');
  assert.ok(h.controls().some(node => node.attrs?.bindtap === 'openProject'));
  delete h.overrides.get; await h.page.load();
  assert.equal(h.page.data.error,'');
  assert.ok(h.controls().some(node => node.attrs?.bindtap === 'openProject'));
});

test('cross-response request or result changes refuse to mix source and handover versions', async () => {
  for (const change of [value => value.currentResult.version++, value => value.currentResult.data.requestVersion++, value => value.customerId = '43', value => value.commissionId = '92', value => value.currentRequest.paymentPlan.companyId = '10']) {
    const h = harness(); change(h.source); await h.open(); assert.equal(h.page.data.ready, false); assert.equal(h.page.data.source, null); await h.page.submit(action('submit')); assert.equal(h.callsFor('submit').length, 0);
  }
});

test('failed receiver list can retry without losing selected files or draft; inactive and non-engineering choices are excluded', async () => {
  const h = harness({ api: { receivers: async () => { throw Error('network'); } } }); await h.open(); h.page.input(event('note', '保留我的交底'));
  await h.page.startUpload({ path: '/customer.pdf' }); assert.equal(h.page.data.receiverError, 'network'); delete h.overrides.receivers; await h.page.load();
  assert.equal(h.page.data.form.note, '保留我的交底'); assert.equal(h.page.data.form.confirmationAssetId, '103'); assert.deepEqual(h.page.data.receivers.map(row => row.userId), ['7', '8', '9']);
});

test('file chooser return/onShow preserves the original edit, while identity change ignores old chooser and upload', async () => {
  const h = harness(); await h.open(); const original = h.page._edit; h.page.chooseFile(); h.page.onHide(); await h.open();
  assert.equal(h.page._edit, original); h.filePicker.success({ tempFiles: [{ path: '/chosen.pdf' }] }); await tick(); assert.equal(h.page.data.form.confirmationAssetId, '103');
  h.page.chooseFile(); h.switchSession(); h.filePicker.success({ tempFiles: [{ path: '/old.pdf' }] }); assert.equal(h.page._pendingFile, null);
  const late = deferred(), pending = harness({ upload: () => late.promise }); await pending.open(); const uploading = pending.page.startUpload({ path: '/old.pdf' }); pending.switchSession(); await pending.open();
  late.resolve({ assetId: '104', fileName: 'old.pdf', mimeType: 'application/pdf' }); await uploading; assert.equal(pending.page.data.form.confirmationAssetId, '');
});

test('unknown result freezes immutable body/key and prevents edits, navigation and resubmission with another key', async () => {
  const h = harness({ api: { submit: async () => { throw Error('response lost'); } } }); await h.open(); await h.fill(); await h.page.submit(action('submit'));
  assert.equal(h.page.data.uncertain, true); const note = h.page.data.form.note; h.page.input(event('note', 'wrong new request')); h.page.changeTab({ currentTarget: { dataset: { tab: 'history' } } }); h.page.navigationBack();
  assert.equal(h.page.data.form.note, note); assert.equal(h.page.data.tab, 'current'); assert.equal(h.navigations.length, 0);
  delete h.overrides.submit; await h.page.runPending(); assert.deepEqual(h.callsFor('submit')[0].args, h.callsFor('submit')[1].args); assert.equal(h.page.data.uncertain, false);
});

test('write invalidates late GET and refuses lower revisions; explicit conflict reload replaces draft only after confirmation', async () => {
  const h = harness(); await h.open(); await h.fill(); const pending = deferred(); h.overrides.get = () => pending.promise; const reading = h.page.load();
  await h.page.submit(action('submit')); pending.resolve(state()); await reading; assert.equal(h.page.data.context.revision, 3); assert.equal(h.page.data.context.currentPacket.version, 1);
  h.overrides.get = async () => state(); await h.page.load(); assert.equal(h.page.data.context.revision, 3);
  const conflict = harness({ api: { submit: async () => { throw { code: 1099000001, msg: '版本更新' }; } } }); await conflict.open(); await conflict.fill(); await conflict.page.submit(action('submit'));
  assert.equal(conflict.page.data.conflict, true); assert.ok(conflict.page.data.form.note); conflict.page.reloadLatest(); assert.ok(conflict.modal); conflict.modal.success({ confirm: true }); await tick();
  assert.equal(conflict.page.data.conflict, false); assert.equal(conflict.page.data.form.note, ''); assert.equal(conflict.page._localFile, null);
});

test('revocation clears customer, local files and all pending commands; late writes cannot refill a switched session', async () => {
  for (const code of [401, 403, 404, 1110000000, 1110000001, 1112000000]) {
    const h = harness(); await h.open(); await h.fill(); h.overrides.get = async () => { throw { code, msg: '权限已变化' }; }; await h.page.load();
    assert.equal(h.page.data.context, null); assert.equal(h.page.data.form, null); assert.equal(h.page._localFile, null); assert.equal(h.page._pending, null);
  }
  const late = deferred(), h = harness({ api: { submit: () => late.promise } }); await h.open(); await h.fill(); const writing = h.page.submit(action('submit'));
  h.switchSession({ roleCode: 'boss', userId: '15' }); await h.open(); late.resolve(state('pending')); await writing;
  assert.equal(h.page.data.context.revision, 2); assert.equal(h.page.data.editing, false); assert.equal(h.toasts.length, 0);
});

test('frozen files require exact slot/version and fresh authorization after download; source files use only R09 route', async () => {
  const h = harness({ kind: 'pending', role: 'engineer' }); await h.open(); const file = h.page.data.context.currentPacket.files[0]; await h.page.previewFile(fileEvent(file));
  assert.deepEqual(h.callsFor('download')[0].args, ['91', 1, 'RESULT']); assert.equal(h.callsFor('get').length, 2); assert.equal(h.previews.length, 1);
  await h.page.previewFile(fileEvent({ ...file, assetId: '999' })); assert.equal(h.callsFor('download').length, 1);
  const sales = harness(); await sales.open(); await sales.page.previewFile(fileEvent(sales.page.data.source.files[0])); assert.deepEqual(sales.callsFor('sourceDownload')[0].args, ['42', 1, '900719925474099999']); assert.equal(sales.callsFor('download').length, 0);
  const revoke = harness({ kind: 'pending', role: 'engineer', download: async () => { revoke.overrides.get = async () => { throw { code: 404, msg: '接收人已变更' }; }; return { tempFilePath: '/private.pdf', contentType: 'application/pdf' }; } });
  await revoke.open(); await revoke.page.previewFile(fileEvent(revoke.page.data.context.currentPacket.files[0])); assert.equal(revoke.previews.length, 0); assert.equal(revoke.page.data.context, null);
});

test('late file response after role switch never opens bytes; asset denial first clears old view and rechecks access', async () => {
  const late = deferred(), h = harness({ kind: 'pending', role: 'engineer', download: () => late.promise }); await h.open(); const preview = h.page.previewFile(fileEvent(h.page.data.context.currentPacket.files[0])); await tick();
  h.switchSession({ roleCode: 'finance' }); await h.open(); late.resolve({ tempFilePath: '/old.pdf', contentType: 'application/pdf' }); await preview; assert.equal(h.previews.length, 0);
  let sawCleared = false; const denied = harness({ kind: 'pending', role: 'engineer', api: { download: async () => { denied.overrides.get = async () => { sawCleared = denied.page.data.context === null && denied.page._localFile === null; throw { code: 404, msg: '不可读' }; }; throw { code: 1099000002 }; } } });
  await denied.open(); await denied.page.previewFile(fileEvent(denied.page.data.context.currentPacket.files[0])); assert.equal(sawCleared, true); assert.equal(denied.page.data.context, null);
});

test('real WXML shows four packet files, exact form limits, readonly history and decision buttons only for current receiver', async () => {
  const submit = harness(); await submit.open();
  assert.equal(submit.controls().filter(node => node.attrs?.bindtap === 'previewFile').length,0);
  submit.page.toggleGroup({currentTarget:{dataset:{group:'files'}}});
  const controls = submit.controls(); assert.equal(controls.find(node => node.tag === 'picker' && node.attrs.mode === 'date').attrs.end, '2026-11-25');
  assert.equal(Number(controls.find(node => node.attrs?.['data-key'] === 'note').attrs.maxlength), 1000); assert.equal(controls.filter(node => node.attrs?.bindtap === 'previewFile').length, 3);
  const h = harness({ kind: 'pending', role: 'engineer' }); await h.open();
  assert.equal(h.controls().filter(node => node.attrs?.bindtap === 'previewFile').length,0);
  h.page.toggleGroup({currentTarget:{dataset:{group:'files'}}}); assert.equal(h.controls().filter(node => node.attrs?.bindtap === 'previewFile').length, 4);
  assert.equal(Number(h.controls().find(node => node.attrs?.['data-key'] === 'reason').attrs.maxlength), 500); assert.equal(h.controls().filter(node => node.attrs?.bindtap === 'submit').length, 2);
  h.page.changeTab({ currentTarget: { dataset: { tab: 'history' } } }); h.page.toggleHistory({ currentTarget: { dataset: { version: 1 } } });
  assert.equal(h.controls().filter(node => node.attrs?.bindtap === 'previewFile').length, 4); assert.equal(h.controls().some(node => node.tag === 'textarea' || node.attrs?.bindtap === 'submit'), false);
});

test('new-ticket recovery is explicit, retains bytes and does not associate an unconfirmed confirmation file', async () => {
  let attempts = 0, first; const h = harness({ upload: async pending => {
    if (++attempts === 1) { first = pending; pending.bytes = new ArrayBuffer(8); pending.mimeType = 'application/pdf'; pending.ticket = { assetId: '103' }; pending.restartRequired = true; throw { code: 1071000001, msg: '资产尚未上传完成' }; }
    assert.notEqual(pending, first); assert.equal(pending.ticket, undefined); assert.equal(pending.bytes, first.bytes); return { assetId: '104', fileName: 'confirmation.pdf', mimeType: 'application/pdf' };
  } }); await h.open(); await h.page.startUpload({ path: '/confirmation.pdf' }); assert.equal(h.page.data.form.confirmationAssetId, ''); assert.equal(h.page.data.uploadRestartAllowed, true);
  await h.page.restartUpload(); assert.equal(h.page.data.form.confirmationAssetId, '104'); assert.equal(h.page.data.uploadFailed, false);
});

test('invalid deep link never requests private data; modal confirmation during a new submission cannot discard it', async () => {
  const invalid = harness({ route: { commissionId: 'https://fake.test/' } }); await invalid.open(); assert.equal(invalid.calls.length, 0);
  const h = harness(); await h.open(); await h.fill(); h.page.reloadLatest(); h.page.data.busy = true; h.modal.success({ confirm: true }); await tick(); assert.equal(h.callsFor('get').length, 1);
  h.page.data.busy = false; h.page.navigationBack(); h.page.data.uncertain = true; h.modal.success({ confirm: true }); assert.equal(h.navigations.length, 0);
});

test('legacy handover/receive deep links redirect EXTERNAL after authorized GET without invoking old command renderer', async () => {
  for (const view of ['handover', 'receive']) {
    let definition; const opened = [], read = [];
    load('miniprogram/pages/workflow/commission/index.js', { '../../../utils/view-container': { makeFormHandlers: () => ({}) },
      '../../../utils/page-navigation': { open: (...args) => opened.push(args) }, '../../../api/franchise/commission': { commissions: { get: async id => { read.push(id); return { commission: { id, workflowMode: 'EXTERNAL' } }; } } },
      './presentation': { normalize: () => { throw Error('external must not render legacy action'); } } }, { Page: value => definition = value });
    const page = { ...definition, id: '91', view, data: {}, setData(value) { Object.assign(this.data, value); }, failState: value => { page.cleared = value; } };
    await page.refreshCommission(() => true, false); assert.deepEqual(read, ['91']); assert.deepEqual(copy(opened), [['/pages/external-handover/index?commissionId=91', { replace: true }]]);
    assert.ok(page.cleared);
  }
});

test('已有原单按授权委托类型打开，内部原单留在旧页，外部原单带客户核对', async()=>{
  const presentation=require('../miniprogram/pages/workflow/commission/presentation');
  const cases=[
    {mode:'INTERNAL',customerId:'42',id:'91'},
    {mode:'INTERNAL',customerId:'42',id:'91',status:'DISPATCHED',action:true},
    {mode:'EXTERNAL',customerId:'42',id:'91'},
    {mode:'EXTERNAL',customerId:'43',id:'91'},
    {mode:'INTERNAL',customerId:'42',id:'92'}
  ];
  for (const fixture of cases) {
    let definition;
    const opened=[], calls=[];
    const dto={commission:{id:fixture.id,customerId:fixture.customerId,workflowMode:fixture.mode,status:fixture.status||'ACCEPTED',handoverVersion:fixture.action?0:1},
      submissions:[],handovers:fixture.action?[]:[{id:'81',version:1,status:'ACCEPTED',dispatchSeq:1}],allowedActions:fixture.action?['packet-submit']:[]};
    load('miniprogram/pages/workflow/commission/index.js',{
      '../../../utils/view-container':{makeFormHandlers:()=>({})},
      '../../../utils/page-navigation':{open:(...args)=>opened.push(args)},
      '../../../api/franchise/commission':{commissions:{get:async id=>{calls.push(id);return dto;}}},
      './presentation':presentation
    },{Page:value=>definition=value});
    const page={...definition,id:'91',view:'handover',options:{handoverCustomerId:'42'},
      data:{},setData(value){Object.assign(this.data,value);},failState(value){this.error=value;},prepareBrief(){},refreshOrderSheet(){}};
    await page.refreshCommission(()=>true,false);
    assert.deepEqual(calls,['91']);
    if(fixture.id!=='91'||fixture.customerId!=='42') {
      assert.match(page.error,/不匹配/);
      assert.equal(opened.length,0);
    } else if(fixture.mode==='EXTERNAL') {
      assert.deepEqual(copy(opened),[['/pages/external-handover/index?commissionId=91&handoverCustomerId=42',{replace:true}]]);
    } else {
      assert.equal(page.data.platformStatus,'ready');
      assert.equal(page.data.customer.id,'42');
      if(fixture.action) {
        assert.equal(page.action,'packet-submit');
        assert.equal(page.__commission.handover,null);
      } else {
        assert.equal(page.__commission.handover.id,'81');
        assert.equal(page.action,'');
      }
      assert.equal(opened.length,0);
    }
  }
});

module.exports = { load, harness, state, packet, plan, deferred, tick };

const quoteSection = {code:'QUOTATION',title:'正式报价',status:'COMPLETED',recordId:'44',revision:1,occurredOn:'2026-11-24',
  entries:[{label:'金额',value:'680000'}], files:[{assetId:'71',title:'报价V1.pdf'}]};
const terms = versionToken => ({plan:{...plan(),source:'CONTRACT',contractId:'51',contractPlanVersion:2},
  businessMaterials:{versionToken,sections:[quoteSection]}});
test('本次业务目录在签约后随提交冻结，预览期间报价改变要重新核对',async()=>{
  const h=harness();h.state.submissionTerms=terms('source-a');await h.open();
  h.page.toggleMaterial({currentTarget:{dataset:{key:'QUOTATION-44',version:0}}});
  assert.ok(h.controls().some(node=>node.attrs?.['data-kind']==='workflow' && node.attrs?.['data-asset-id']==='71'));
  await h.page.previewFile(fileEvent({kind:'workflow',code:'QUOTATION',assetId:'71',version:0}));
  assert.deepEqual(h.callsFor('workflowDownload')[0].args,['42','QUOTATION','71']);
  await h.fill();h.state.submissionTerms=terms('source-b');await h.page.load();
  assert.equal(h.page.data.conflict,true);await h.page.submit(action('submit'));assert.equal(h.callsFor('submit').length,0);
  await h.page.load({replace:true});assert.equal(h.page.data.form.confirmed,false);await h.fill();await h.page.submit(action('submit'));
  assert.equal(h.callsFor('submit')[0].args[1].checkedMaterialsVersion,'source-b');
  const unsigned=harness();unsigned.state.submissionTerms={...terms('unsigned'),plan:plan()};
  await unsigned.open();await unsigned.fill();await unsigned.page.submit(action('submit'));
  assert.equal(unsigned.callsFor('submit').length,0);assert.match(unsigned.page.data.error,/施工合同/);
});
test('工程目录按版本和分组取票，旧包不补新目录，退回预填原交底与接收人',async()=>{
  const h=harness({kind:'pending',role:'engineer'});
  const supplement=id=>({...quoteSection,code:'SUPPLEMENT',status:'RECORDED',recordId:id,files:[{assetId:id,title:'补充资料'}]});
  const materials={versionToken:'frozen',sections:[quoteSection,supplement('99'),supplement('98'),
    {...quoteSection,code:'INTRODUCTION',recordId:'77',status:'DRAFT',files:[]}]};
  h.state.currentPacket.businessMaterials=materials;h.state.packets=[copy(h.state.currentPacket)];
  await h.open();const sections=h.page.data.context.currentPacket.businessMaterials.sections;
  assert.deepEqual(sections.map(row=>row.status),['已完成','已登记','已登记','草稿']);
  h.page.toggleMaterial({currentTarget:{dataset:{version:1,key:'SUPPLEMENT-98'}}});
  assert.ok(h.controls().some(node=>node.attrs?.['data-kind']==='business'&&node.attrs?.['data-asset-id']==='98'));
  await h.page.previewFile(fileEvent({kind:'business',code:'SUPPLEMENT',assetId:'98',version:1}));
  assert.deepEqual(h.callsFor('businessDownload')[0].args,['91',1,'SUPPLEMENT','98']);assert.equal(h.previews.length,1);
  await h.page.previewFile(fileEvent({kind:'business',code:'QUOTATION',assetId:'98',version:1}));
  await h.page.previewFile(fileEvent({kind:'business',code:'SUPPLEMENT',assetId:'98',version:2}));assert.equal(h.callsFor('businessDownload').length,1);
  const old=harness({kind:'returned'});await old.open();assert.equal(old.page.data.context.currentPacket.businessMaterials,null);
  assert.equal(old.page.data.form.note,old.state.currentPacket.note);assert.equal(old.page.data.form.managerUserId,'8');assert.equal(old.page.data.form.confirmationAssetId,'');
});
