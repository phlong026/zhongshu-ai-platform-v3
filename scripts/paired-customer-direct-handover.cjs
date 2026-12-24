// Runs from ExternalHandoverPgIntegrationTest with real HTTP controllers and originals.
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');
const fixture = JSON.parse(process.argv[2]);
const input = createInterface({input:process.stdin});
const replies = input[Symbol.asyncIterator]();
let actor = 'sales', lastWrite, loseSubmitReceipt=false, toast;
let nextPage;
global.getCurrentPages = () => [];
global.wx = {getStorageSync:()=>'', getSystemInfoSync:()=>({}), showToast(value){toast=value.title;}, redirectTo:({url})=>{nextPage=url;}};
const http = require('../miniprogram/api/http');
const auth = require('../miniprogram/api/auth');
auth.currentApiPost = () => fixture[actor];
Object.assign(http, {
  token:()=> 'paired', currentPostId:()=>fixture[actor].postId, currentUserId:()=>fixture[actor].userId,
  tenantId:()=>fixture.companyId, sessionGeneration:()=>1,
  get:(path,params)=>request('GET',params?path+'?'+new URLSearchParams(params):path),
  put:(path,body,headers={})=>request('PUT',path,body,headers['Idempotency-Key']),
  post:(path,body,headers={})=>request('POST',path,body,headers['Idempotency-Key'])
});
async function request(method,path,body,key) {
  const command = {actor,method,path,body,key};
  if (key) lastWrite=command;
  process.stdout.write(JSON.stringify(command)+'\n');
  const response=await replies.next();
  assert.equal(response.done,false,'PostgreSQL/MockMvc bridge closed');
  const result=JSON.parse(response.value);
  assert.equal(typeof result.code,'number');
  if (result.code!==0) throw Object.assign(new Error(result.msg),{code:result.code});
  if(loseSubmitReceipt && method==='POST' && path.endsWith('/engineering-handover/submit')){
    loseSubmitReceipt=false;
    throw Error('模拟服务已提交、客户端未收到回执');
  }
  return result.data;
}
const api=require('../miniprogram/pages/external-handover/api');
const model=require('../miniprogram/pages/external-handover/direct-model');
const crm=require('../miniprogram/api/franchise/crm');
const workflow=require('../miniprogram/pages/customer-flow/api');
const fields=require('../miniprogram/pages/customer-flow/model');
const salesApi=require('../miniprogram/api/franchise/sales');
let definition;
global.Page=page=>{definition=page;};
require('../miniprogram/pages/external-handover/index');
const handoverPage=definition;
require('../miniprogram/pages/workflow/payment-plan/index');
const signingPage=definition;
const {designAssetId,quoteAssetId,engineer,today}=fixture;
let customerId=fixture.customerId;
const key=action=>'direct-demo-'+fixture.caseId+'-'+action;
async function register() {
  const preferred=['河北省','秦皇岛市','北戴河区','戴河镇','杨各庄村民委员会'];
  const keys=['province','city','district','town','village'];
  const address={addressDetail:'模拟宅基地 1 号'};
  let code='';
  for (let i=0;i<keys.length;i++) {
    const options=await crm.regions.children(code);
    if(i===4&&!options.length){address.village='模拟村';break;}
    const chosen=options.find(row=>row.name===preferred[i])||options[0];assert.ok(chosen);
    address[keys[i]]=chosen.name;code=chosen.code;
  }
  address.regionCode=code;
  const receipt=await crm.leads.capture({name:'八步验收模拟客户',phone:fixture.phone,need:'二层乡墅自住',source:'朋友介绍',...address},key('register'));
  assert.equal(receipt.result,'CREATED');customerId=fields.id(receipt.customerId);assert.ok(customerId);
  const info=(await crm.customers.get(customerId)).customer;
  assert.equal(info.town,address.town);assert.equal(info.village,address.village);
  return [address.province,address.city,address.district,address.town,address.village].join(' ');
}
async function completeSalesSteps(address) {
  const samples=[
    ['INVITATION',{contactMethod:'微信',invitationResult:'CONFIRMED'}],
    ['INTRODUCTION',{receptionist:'模拟接待员',requirements:'二层乡墅自住',feedback:'想进一步了解'}],
    ['HOUSE_SELECTION',{selectionResult:'二层四室',versionLabel:'V1',confirmed:true}],
    ['SITE_VISIT',{siteName:'模拟示范工地',address,feedback:'已参观并认可'}],
    ['MEASUREMENT',{address,measurer:'模拟测量员',width:'10',depth:'12',area:'240',floors:'2',checked:true}],
    ['QUOTATION',{amountCents:'1000.00',scope:'主体施工',versionLabel:'V1',result:'已向客户说明',communicated:true}]
  ];
  let flow=await workflow.get(customerId);
  for (const [i,[code,values]] of samples.entries()) {
    const form=fields.form(flow.steps.find(row=>row.code===code));
    Object.assign(form,{occurredOn:today,nextFollowOn:today,note:'模拟办理'},code==='INVITATION'?{appointmentDate:today,appointmentTime:'10:00'}:{});
    Object.assign(form.fields,values);
    if (code==='HOUSE_SELECTION') form.attachments=[{assetId:designAssetId,title:'二层乡墅设计图.pdf'}];
    if (code==='MEASUREMENT') form.attachments=[{assetId:fixture.siteAssetId,title:'现场测量记录.pdf'}];
    if (code==='QUOTATION') {
      form.fields.quoteFileAssetId=quoteAssetId;
      form.fields.quoteFileName='主体施工正式报价.pdf';
      assert.equal(fields.readyToFinish(code,form,flow),true,'只上传正式报价即可完成');
      if (fixture.communicationAssetId) form.attachments=[{assetId:fixture.communicationAssetId,title:'沟通记录.png'}];
    }
    flow=await workflow.save(customerId,code,fields.payload(code,form,flow.revision,flow),key('save-'+code));
    flow=await workflow.complete(customerId,code,{revision:flow.revision},key('complete-'+code));
    assert.equal(flow.completedCount,i+1,code);
    if (['HOUSE_SELECTION','QUOTATION'].includes(code)) assert.equal(flow.steps.find(s=>s.code===code).fields.versionLabel,'V1');
  }
  const signer={...signingPage,data:structuredClone(signingPage.data),setData(patch){Object.assign(this.data,patch);}};
  signer.onLoad({customerId,mode:'sign'});await signer.onShow();
  assert.equal(signer.data.ready,true,signer.data.error);
  assert.equal(signer.data.canSign,true,signer.data.error);
  assert.equal(signer.data.form.total,'1000.00','签约应带入第06步已完成的正式报价金额');
  assert.deepEqual(signer.data.summary.rows.map(row=>[row.trigger,row.amountCents]),
    [['ON_SIGN',30000],['ON_TOPPING',40000],['ON_FINISH',30000]]);
  await signer.nextStep();
  assert.equal(signer.data.error,'');
  assert.equal(signer.data.panel,'signature');
  assert.equal(signer.data.context.status,'WAIT_SIGN');
  const savedId=signer.contractId;
  signer.onHide(); await signer.onShow();
  assert.equal(signer.contractId,savedId);
  assert.deepEqual(signer.data.form.rows.map(row=>row.label),['合同签约','主体封顶','整房交付']);
  signer.setSignatureDate({detail:{value:today}});
  signer.setData({signatureAsset:fixture.contractAssetId,signatureName:'已签施工合同.pdf',signatureDirty:true});
  await signer.submitSignature();
  assert.equal(signer.data.error,'');
  assert.ok(nextPage?.startsWith('/pages/external-handover/index?customerId='+customerId),'签完合同直达本客户的移交页');
  const contractId=fields.id(signer.contractId);assert.ok(contractId);
  const list=await salesApi.contracts.list(customerId);
  const row=list.find(row=>fields.id(row.contract.id)===contractId);assert.ok(row);
  assert.equal(row.contract.status,'SIGNED');assert.equal((await workflow.get(customerId)).completedCount,7);
  return contractId;
}
async function open(role) {
  actor=role;
  // 门店登录的 posts/mine 返回空地图权限，办理资格由本次移交的真实接口返回。
  auth.currentApiPost = () => ({...fixture[actor],permissions:[]});
  const page={...handoverPage,data:structuredClone(handoverPage.data),setData(patch){Object.assign(this.data,patch);}};
  page.onLoad({customerId});await page.onShow();
  assert.equal(page.data.ready,true,page.data.error);
  assert.equal(page.data.direct.customerId,customerId);
  return page;
}
function checkOriginals(context) {
  assert.ok(context.designFiles.some(file=>file.stepCode==='HOUSE_SELECTION'&&file.assetId===designAssetId),'03 原设计件须可直接使用');
  assert.deepEqual(context.quoteFiles.map(file=>[file.stepCode,file.assetId]),[['QUOTATION',quoteAssetId]],'06 只将专用原件归为正式报价');
  assert.equal(context.paymentPlan.source,'CONTRACT');
}
async function submit(page,action) {
  await page.directSubmit({currentTarget:{dataset:{action}}});
  assert.equal(page.data.error,'', '直接移交操作 '+action+' 应收到成功回执');
  return page.data.direct;
}
async function verify() {
  if (fixture.phase==='start') {
    actor='engineer';
    const engineering=require('../miniprogram/api/franchise/engineering');
    await engineering.plan.start(fixture.projectId,{date:today,note:'模拟客户工程实际开工',fileAssetId:fixture.startAssetId},key('start'));
    actor='sales';const flow=await workflow.get(customerId);assert.equal(flow.completedCount,8);
    process.stdout.write(JSON.stringify({done:true,completed:flow.completedCount})+'\n');return;
  }
  const address=await register(), contractId=await completeSalesSteps(address);
  let page=await open('sales'), state=page.data.direct;
  assert.equal(state.status,'READY');assert.deepEqual(state.missing,[]);checkOriginals(state);
  const idx=page.data.directReceivers.findIndex(person=>person.userId===engineer.userId);
  assert.ok(idx>=0,'真实接收人目录须返回指定工程师');
  page.directPickReceiver({currentTarget:{dataset:{placeholder:'1'}},detail:{value:idx+1}});
  const salesPage=page;
  loseSubmitReceipt=true;
  await page.directSubmit({currentTarget:{dataset:{action:'submit'}}});
  assert.equal(page.data.uncertain,true); const lostCommand=lastWrite;
  state=model.detail(await api.directGet(customerId),customerId,auth.currentApiPost());
  assert.equal(state.status,'PENDING');assert.equal(state.projectId,'');
  page=await open('engineer');
  page.directInput({detail:{value:'请补充交底说明'}});
  state=await submit(page,'return');assert.equal(state.status,'RETURNED');assert.equal(state.current.version,1);
  actor='sales';page=salesPage;
  await page.directRetry();
  assert.deepEqual(lastWrite,lostCommand);assert.equal(page.data.uncertain,false);
  assert.equal(toast,page.data.direct.statusLabel);assert.match(toast,/退回/);
  assert.equal(page.data.directReceiverId,engineer.userId);assert.equal(page.data.direct.projectId,'');
  assert.equal(page.data.direct.current.decisionNote,'请补充交底说明');
  page.directInput({detail:{value:'已核对图纸与报价，按原件交底'}});
  state=await submit(page,'submit');assert.equal(state.current.version,2);checkOriginals(state.current);
  page=await open('engineer');assert.equal(page.data.direct.canDecide,true);
  page.directCheck();state=await submit(page,'receive');
  assert.equal(state.status,'ACCEPTED');assert.ok(state.projectId);checkOriginals(state.current);
  const original=lastWrite;
  const replay=model.detail(await request(original.method,original.path,original.body,original.key),customerId,engineer);
  assert.equal(replay.projectId,state.projectId);assert.equal(replay.current.version,2);
  const design=await api.directDownload(customerId,2,'HOUSE_SELECTION',designAssetId);
  const quote=await api.directDownload(customerId,2,'QUOTATION',quoteAssetId);
  await assert.rejects(api.directDownload(customerId,2,'HOUSE_SELECTION',quoteAssetId),error=>Number(error.code)>0);
  actor='sales'; assert.equal((await workflow.get(customerId)).completedCount,7);
  process.stdout.write(JSON.stringify({done:true,customerId,contractId,projectId:state.projectId,designTicket:design.downloadUrl,quoteTicket:quote.downloadUrl})+'\n');
}
verify().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{input.close();process.stdin.destroy();});
