const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const PF = require('../miniprogram/utils/platform-finance');
const path = require('node:path');
const {createRequire}=require('node:module');
const {render} = require('./role-page-runtime.cjs');
const tick = () => new Promise(resolve=>setImmediate(resolve));
function refreshHarness(count=2, wxOverrides={}, timers={setInterval,clearInterval}){
 let spec;const requests=[],patches=[],sequences={};
 const state={hold:false,session:1,token:'token-1',userId:'user-1',tenant:'tenant-1',post:{userId:'user-1',tenantId:'tenant-1',postId:'post-1',orgId:'org-1',roleCode:'finance',orgType:'headquarters'},receipts:Array.from({length:count},(_,i)=>({id:String(i+1),name:'收款'+(i+1),status:'已登记',receivedDate:'2026-11-10',amountCents:10000}))};
 const http={token:()=>state.token,currentUserId:()=>state.userId,tenantId:()=>state.tenant,currentPostId:()=>state.post.postId,sessionGeneration:()=>state.session,
  get:async()=>({nickname:'当前财务'}),requestGuard:domain=>{const id=sequences[domain]=(sequences[domain]||0)+1,session=state.session;return()=>session===state.session&&sequences[domain]===id;}};
 const auth={currentApiPost:()=>state.post};
 const todoModule={exports:{}};
 vm.runInNewContext(fs.readFileSync('miniprogram/utils/platform-todos-page.js','utf8'),{module:todoModule,
  require:n=>n.endsWith('/http')?http:n.endsWith('/auth')?auth:n.endsWith('/todos')?{list:post=>state.listTodos?state.listTodos(post):Promise.resolve({items:[],actionableCount:0,failedDomains:[]})}:n==='./platform-todos'?require('../miniprogram/utils/platform-todos'):{}});
 const reportModule={exports:{}};
 vm.runInNewContext(fs.readFileSync('miniprogram/utils/work-reports-page.js','utf8'),{module:reportModule,
  require:n=>n.endsWith('/http')?http:n.endsWith('/auth')?auth:n.endsWith('/franchise/reports')?{card:(...args)=>state.readReport?.(...args)}:require('../miniprogram/utils/work-reports')});
 const scopeModule={exports:{}};vm.runInNewContext(fs.readFileSync('miniprogram/utils/api-scope.js','utf8'),{module:scopeModule,require:p=>p.endsWith('/http')?http:auth});
 const call=(kind,args)=>{const value=kind==='reconciliation'?{month:args[0],grossReceiptsCents:state.receipts.length*10000,netReceivedCents:state.receipts.length*10000}:kind==='receipts'?structuredClone(args[0]?state.pendingReceipts||[]:state.receipts):kind==='bankFlows'?structuredClone(state.bankFlows||[]):[];
  const request={kind,args,value};requests.push(request);return state.hold?new Promise((resolve,reject)=>Object.assign(request,{resolve,reject})):Promise.resolve(value);};
 const api=Object.fromEntries(['receipts','payments','refunds','bankFlows','payables','reconciliation'].map(kind=>[kind,(...args)=>call(kind,args)]));
 const req=n=>n==='./month-reconciliation-export'?require('../miniprogram/pages/admin/finance-desk/month-reconciliation-export'):
  n.endsWith('/api/franchise/performance')?{operating:{reconciliation:month=>state.closing(month)}}:
  n.endsWith('/api/http')?http:n.endsWith('/api/auth')?auth:n.endsWith('/api/finance')?api:n.endsWith('/api-scope')?scopeModule.exports:n.endsWith('/finance-workbench-view')?require('../miniprogram/utils/finance-workbench-view'):n.endsWith('/accounting/model')?require('../miniprogram/pages/admin/accounting/model'):n.endsWith('/finance-date')?require('../miniprogram/utils/finance-date'):n.endsWith('/account')?{localDate:()=> '2026-11-27'}:n.endsWith('/platform-finance')?PF:n.endsWith('/finance-desk')?{url:()=>'/finance'}:n.endsWith('/view-container')?{routeValue:v=>v||''}:n.endsWith('/platform-todos-page')?todoModule.exports:n.endsWith('/work-reports-page')?reportModule.exports:n.endsWith('/profile/profile-page')?()=>state.profileController||({onShow(){},onHide(){},onUnload(){}}):n.endsWith('/finance-keyboard')?{start(){},stop(){}}:{};
 vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/index.js','utf8'),{Page:p=>spec=p,require:req,Date,Promise,console,...timers,wx:{pageScrollTo({complete}={}){complete?.();},showToast(){},...wxOverrides}});
 const page={...spec,__designFinance:true,__platformActions:true,__workbench:true,__journey:true,data:structuredClone(spec.data),
  setData(patch,done){patches.push(structuredClone(patch));for(const[k,v]of Object.entries(patch)){const keys=k.replace(/\[(\d+)\]/g,'.$1').split('.');let d=this.data;for(const key of keys.slice(0,-1))d=d[key]||(d[key]={});d[keys.at(-1)]=v;}if(done)done();},
  resumePayment(){},installWorkbenchActions(){},loadWorkbench(){},loadDesignFees(){},loadFinanceSourceRows(){},loadFinanceProjects(){},loadBookLedger(){}};
 page.onLoad({view:'flows',tab:'ledger',month:'2026-11'});
 return {page,state,requests,patches,http,api,req,scope:scopeModule.exports,release(start=0){for(const r of requests.slice(start))if(r.resolve)r.resolve(r.value);}};
}

test('门店首页仅取办理摘要，点击办理后重新取原单，切岗和拒绝访问都阻止旧办理',async t=>{
 const {page,state,requests,http}=refreshHarness();
 state.post.orgType='store';
 let summaries=0,opened=0,deny=false,choices=0,resume;
 http.get=async path=>{
  if(path.endsWith('/payment-options')){
   choices++;
   if(deny)throw {status:403};
   if(state.hold)await new Promise(resolve=>{resume=resolve;});
   return {payables:[{id:'25',totalCents:1000,paidCents:400,remainingCents:600,canPay:true,...state.payment}],accounts:['最近付款账户']};
  }
  if(path.endsWith('/desk')){
   summaries++;
   if(deny)throw {status:403};
   return {payables:[{id:'25',remainingCents:800}],corrections:[]};
  }
  return {nickname:'门店出纳'};
 };
 page.onLoad({view:'desk'});
 t.after(()=>page.onUnload());
 page.onShow();await tick();
 assert.equal(summaries,1);
 assert.equal(requests.length,0);
 assert.equal(page.data.platformFinance.status,'ready');
 const click=()=>page.openFinanceShortcut({currentTarget:{dataset:{type:'payment'}}});
 page.openRegister=()=>{
  assert.equal(page.__financeFacts,null);
  assert.equal(page.__deskPayables[0].remainingCents,600);
  assert.deepEqual(page.__paymentAccounts,['最近付款账户']);
  opened++;
 };
 state.hold=true;
 const stale=click();click();
 assert.equal(choices,1);
 assert.equal(requests.length,0);
 state.post={...state.post,postId:'post-2',orgId:'org-2'};
 resume();await stale;await tick();
 assert.equal(opened,0);
 assert.equal(page.__financeFacts,null);
 state.hold=false;
 page.onShow();await tick();
 assert.equal(summaries,2);
 deny=true;
 await page.loadPlatformFinance(true);
 assert.equal(page.__financeFacts,null);
 assert.equal(page.data.platformFinance.status,'degraded');
 assert.deepEqual(Array.from(page.data.journeyPayables),[]);
 deny=false;
 page.onShow();await tick();
 deny=true;
 await click();await tick();
 assert.equal(opened,0);
 assert.equal(page.data.platformFinance.status,'degraded');
 assert.equal(page.__paymentAccounts,null);
 deny=false;
 page.onShow();await tick();
 state.payment={stage:'engineering',materialReturnHold:true};
 await click();await tick();
 assert.equal(opened,0);
 state.payment={stage:'engineering',materialReturnHold:false};
 await click();await tick();
 assert.equal(opened,1);
 assert.equal(requests.length,0);
 assert.equal(page.data.view,'flows');
 page.setData({journeyPaymentOptions:page.__deskPayables,journeyPayment:page.__deskPayables[0],journeyAccounts:page.__paymentAccounts});
 state.post={...state.post,postId:'post-3',orgId:'org-3'};
 page.syncFinanceIdentity();
 assert.equal(page.data.journeyPayment,null);
 assert.equal(page.data.journeyPaymentOptions.length,0);
 assert.equal(page.data.journeyAccounts.length,0);
 page.onHide();page.onLoad({view:'desk'});page.onShow();await tick();
 page.openRegister=()=>{assert.equal(page.__financeFacts.receipts.length,2);opened++;};
 await page.openFinanceShortcut({currentTarget:{dataset:{type:'refund'}}});
 assert.equal(requests.length,7);
 assert.equal(opened,2);
});

test('流水首屏慢于筛选时旧请求不能将已核实的新汇总标成加载失败',async t=>{
 const {page,state,api}=refreshHarness();
 state.post.orgType='store';
 let finish;
 const first=new Promise(resolve=>{finish=resolve;});
 const empty={list:[],total:0,pageNo:1,pageSize:100};
 api.flows=({keyword})=>keyword?Promise.resolve({...empty,revision:'filtered'}):first;
 api.flowSummary=async()=>({incomingCents:100,outgoingCents:0,netCents:100,revision:'filtered'});
 require('../miniprogram/pages/admin/finance-desk/finance-flow-page').attach(page,api);
 t.after(()=>page.onUnload());
 page.onShow();
 const initial=page.__financeFlight.promise;
 page.setData({keyword:'筛选'});
 await page.loadFinanceFlows({reset:true,withSummary:false});
 finish({...empty,revision:'stale'});
 await initial;
 assert.equal(page.data.platformFinance.status,'ready');
 assert.equal(page.data.platformFinance.message,'');
 assert.equal(page.data.journeyTotals.net,'1.00');
 assert.equal(page.__financeFlowRevision,'filtered');
});

test('付款快捷入口仅在候选或完整事实已读取时跳过按需加载',()=>{
 const {page}=refreshHarness();const ready=[];
 page.setData({view:'flows',flowTab:'ledger',journeyEnabled:true});
 page.openRegister=(event,paymentReady)=>ready.push(paymentReady);
 const click=()=>page.openFinanceShortcut({currentTarget:{dataset:{type:'payment'}}});
 page.__financeFacts=null;page.__deskPayables=null;click();
 page.__deskPayables=[];click();
 page.__deskPayables=null;page.__financeFacts={};click();
 assert.deepEqual(ready,[false,true,true]);
});

function financeReportHarness(t){
 const h=refreshHarness(0), reports=[];
 h.state.post.orgType='store';
 h.state.readReport=(line,reportType,periodKey)=>new Promise((resolve,reject)=>reports.push({
  reportType,reject,ok:summaryText=>resolve({line,reportType,periodKey,summaryText,healthStatus:'GREEN',highlights:[]})
 }));
 h.page.onLoad({view:'desk'});h.page.onShow();
 t.after(()=>h.page.onUnload());
 return {...h,reports};
}

test('财务工作报告离开首页作废旧请求，返回刷新所选周期，拒绝访问清空两处卡片',async t=>{
 const {page,reports}=financeReportHarness(t);
 assert.equal(reports[0].reportType,'DAILY');
 page.switchFinReportType({detail:{type:'WEEKLY'}});
 reports[0].ok('迟到的日报');await tick();
 assert.equal(page.data.deskHome.finReport.status,'loading');
 for(const key of ['finance-books','profile']){
  const pending=reports.at(-1),count=reports.length;
  page.switchWorkspaceTab({key});pending.ok('离开后才返回');await tick();
  assert.equal(page.data.finReport.status,'idle');
  assert.equal(page.data.deskHome.finReport.card,null);
  page.retryFinReport();assert.equal(reports.length,count);
  page.switchWorkspaceTab({key:'finance-home'});
  assert.equal(reports.length,count+1);assert.equal(reports.at(-1).reportType,'WEEKLY');
 }
 reports.at(-1).ok('最新周报');await tick();
 assert.equal(page.data.deskHome.finReport.card.summaryText,'最新周报');
 page.retryFinReport();page.onHide();reports.at(-1).ok('隐藏后返回');await tick();
 assert.equal(page.data.finReport.card,null);assert.equal(page.data.deskHome.finReport.card,null);
 page.onShow();assert.equal(reports.at(-1).reportType,'WEEKLY');
 reports.at(-1).reject({statusCode:403});await tick();
 assert.equal(page.data.finReport.status,'idle');assert.equal(page.data.deskHome.finReport.status,'idle');
});

test('财务工作报告岗位或权限变化后先清空再加载日报，撤权后拒绝迟到响应',async t=>{
 const {page,state,reports,patches}=financeReportHarness(t);
 for(const change of [{permissions:['changed']},{postId:'post-2',roleCode:'finance-lead'}]){
  page.switchFinReportType({detail:{type:'MONTHLY'}});
  reports.at(-1).ok('旧岗位月报');await tick();
  assert.equal(page.data.deskHome.finReport.card.summaryText,'旧岗位月报');
  const start=patches.length;
  Object.assign(state.post,change);page.onShow();
  assert.equal(patches.slice(start).some(p=>p.deskHome?.finReport?.card||p['deskHome.finReport']?.card),false);
  assert.equal(reports.at(-1).reportType,'DAILY');
 }
 page.invalidateFinanceAccess({statusCode:403});reports.at(-1).ok('撤权后返回');await tick();
 assert.equal(page.data.finReport.status,'idle');assert.equal(page.data.deskHome,null);
 state.post.orgType='headquarters';const count=reports.length;
 page.onShow();page.retryFinReport();assert.equal(reports.length,count);
 assert.equal(page.data.deskHome.finReport.card,null);
});

test('财务工作报告本地返回时核对身份，权限在请求中变化不写回首页',async t=>{
 const {page,state,reports,patches}=financeReportHarness(t);
 page.switchFinReportType({detail:{type:'MONTHLY'}});
 page.switchWorkspaceTab({key:'profile'});
 state.post.postId='post-2';
 page.switchWorkspaceTab({key:'finance-home'});
 assert.equal(reports.length,3);assert.equal(reports.at(-1).reportType,'DAILY');
 const start=patches.length;
 state.post.permissions=['changed'];
 reports.at(-1).ok('权限变化前的日报');await tick();
 assert.equal(patches.slice(start).some(p=>p['deskHome.finReport']?.card),false);
 assert.equal(page.data.finReport.status,'idle');assert.equal(page.data.deskHome,null);
});

test('V3 03 前期账只使用右侧入口，并区别真空、搜索无结果、无权和等待',()=>{
 const file=path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),root={
   ready:true,platformApiMode:true,journeyEnabled:false,journeyDeclaration:null,designReceiptForm:null,wbForm:null,projectLedgerReadOnly:false,
   view:'projects',bookListTab:'book',bookSearchActive:false,financeProjects:[],financeProjectReady:true,financeProjectTotal:0,
   financeProjectLoading:false,financeProjectError:'',financeListedCount:0,keyword:'',canCreatePreBook:true
 };
 const flat=n=>n.flatMap(x=>[x,...flat(x.children||[])]);
 const get=override=>flat(render(file,{...root,...override}));
 const creates=nodes=>nodes.filter(x=>x.attrs?.bindtap==='createFinanceBook');
 const texts=nodes=>nodes.filter(x=>x.tag==='#text').map(x=>String(x.text??'').trim()).filter(Boolean).join(' ');
 assert.equal(creates(get()).length,1);
 assert.equal(creates(get({journeyEnabled:true})).length,1);
 assert.match(texts(get()),/暂无前期账.*可用右上角入口创建/);
 assert.equal(creates(get({canCreatePreBook:false})).length,0);
 assert.doesNotMatch(texts(get({canCreatePreBook:false})),/可用右上角入口创建/);
 assert.match(texts(get({keyword:'长词',bookSearchActive:true})),/没有匹配的账本/);
 assert.match(texts(get({keyword:'  ',bookSearchActive:false})),/暂无前期账/);
 assert.doesNotMatch(texts(get({financeProjectLoading:true,financeProjectReady:false})),/暂无前期账|没有匹配的账本/);
});

test('V3 03 真实项目账本直达时发布建账权限，权限撤回后旧按钮不打开表单',async()=>{
 const h=receivableHarness();
 const {page,state,http}=h,baseGet=http.get;
 let sourceReads=0;http.get=async(path,...args)=>{
  if(path.endsWith('/book-sources')){sourceReads++;return {items:[]};}
  return baseGet(path,...args);
 };
 h.navigate('/pages/admin/finance-desk/index?view=projects');
 page.onShow();
 await tick();await tick();
 assert.equal(page.data.canCreatePreBook,true);
 const entry=h.buttons().filter(n=>n.attrs?.bindtap==='createFinanceBook');
 assert.equal(entry.length,1);
 await page[entry[0].attrs.bindtap]({currentTarget:{dataset:{}}});
 assert.equal(page.data.wbForm?.type,'book');
 assert.equal(sourceReads,1);
 page.setData({wbForm:null});
 state.post={...state.post,permissions:[]};
 await page.createFinanceBook({currentTarget:{dataset:{}}});
 assert.equal(page.data.canCreatePreBook,false);
 assert.equal(page.data.wbForm,null);
 assert.equal(sourceReads,1);
 assert.equal(h.buttons().filter(n=>n.attrs?.bindtap==='createFinanceBook').length,0);
});

test('合同匹配保留普通入口首条、指定入口唯一工程和原单显式归属',()=>{
 const {page}=receivableHarness();
 page.openHomeStage=()=>{};
 page.openHomePayable=()=>{};
 page.openMessageSource=()=>{};
 const stages=['11','12','13','14','15'].map((id,i)=>({id,contract_id:i===4?'':String(i+1),project_id:i===3?'95':undefined}));
 Object.assign(page.data,{journeyEnabled:true,view:'desk',selectedMonth:'2026-11',workbenchBooks:[
  {sale_contract_id:1,project_id:'51'},{sale_contract_id:'1',project_id:'52'},
  {sale_contract_id:'2',project_id:'53'},{sale_contract_id:2,project_id:'53'},
  {sale_contract_id:3,project_id:null},{sale_contract_id:3,project_id:'54'},
  {sale_contract_id:'4',project_id:'55'},{sale_contract_id:'',project_id:'56'}
 ]});
 const ids=()=>Array.from(page.data.financialStages,row=>row.project_id);
 page.data.financialStages=stages;
 page.refreshJourney();
 assert.deepEqual(ids(),['51','53',null,'95','56']);
 page.options={homeStage:'11'};
 Object.assign(page.data,{view:'flows',flowTab:'receivables',financialStages:stages});
 page.refreshJourney();
 assert.deepEqual(ids(),[undefined,'53','54','95',undefined]);
});

const receivableId='9007199254740992',receivableContract='9007199254740987',receivableVersion='3';
const receivablePath='/pages/admin/finance-desk/index?view=flows&tab=receivables&homeStage='+receivableId+'&homeStageVersion='+receivableVersion;
function receivableHarness(workbenchOverrides={}){
 const h=refreshHarness(0),{page,state,http,api,req}=h,opens=[],reads=[];
 state.post={...state.post,orgType:'store',permissions:['franchise:fin:register']};
 const stage={id:receivableId,contract_id:receivableContract,label:'第二期',customer_name:'甲',stage:'BASE_DONE',
   plan_version:3,can_collect:true,amount_cents:40800000,collected_cents:0};
 const wx={pageScrollTo(){},showToast(){}};
 const loadModule=(filename,override={})=>{
  const file=path.resolve('miniprogram',filename),real=createRequire(file),module={exports:{}};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,wx,console,
    require:n=>Object.hasOwn(override,n)?override[n]:/api\/(?:http|auth)$|api-scope$|\/account$/.test(n)?req(n):real(n)});
  return module.exports;
 };
 let fail='',holdStage;
 const readiness=(key='')=>{fail=key;};
 api.idemKey=()=>'stage-test-key';http.sessionGuard=()=>{const session=state.session;return()=>session===state.session;};
 http.get=async endpoint=>{
  reads.push(endpoint);
  if(endpoint==='/platform/profile/mine')return {nickname:'原岗位'};
  if(endpoint.endsWith('/staff')&&fail==='staff')throw {statusCode:503,message:'员工名单暂不可用'};
  if(endpoint.endsWith('/staff')&&fail==='staff-denied')throw {statusCode:403,message:'员工名单权限未确认'};
  if(endpoint.endsWith('/workbench/books'))return state.stageBooks||[];
  if(endpoint==='/franchise/sales/financial-stages'){
   if(holdStage)return holdStage();
   return [{...stage,id:Number(receivableId),customer_name:'精度不可信的记录'},stage];
  }
  return [];
 };
 const originalBank=api.bankFlows;
 api.bankFlows=(...args)=>{
   if(fail==='bank')return Promise.reject({statusCode:503,message:'银行账本暂不可用'});
   return originalBank(...args);
 };
 loadModule('pages/admin/finance-desk/workbench.js',workbenchOverrides)(page,api);page.installWorkbenchActions();
 loadModule('pages/admin/finance-desk/journey.js')(page,api);
 const collect=page.collectJourneyStage;
 page.collectJourneyStage=function(e){opens.push(e.currentTarget.dataset.id);return collect.call(this,e);};
 const account=async()=>{
  let url;
  const raw={id:'todo:fr-fin-workbench:receivable:'+receivableId,actionable:true,module:'finance',actionPath:receivablePath};
  const msg={data:{},apiMessages:[{...raw,id:raw.id}],filter(){},setData(patch){Object.assign(this.data,patch);}};
  const controller=loadModule('pages/account/platform-messages-page.js',{
   '../../api/http':{...http,post:async()=>raw},'../../utils/page-navigation':{open:path=>{url=path;}}
  });
  await controller.action.call(msg,{currentTarget:{dataset:{id:raw.id}}});
  return url;
 };
 const home=()=>{
  let url;
  const key='fr-fin-workbench:receivable:'+receivableId;
  page.data.platformTodos={rows:[{key,path:receivablePath,title:'第二期',status:'收款待核对',clickable:true}]};
  page.go=e=>{url=e.currentTarget.dataset.url;};
  page.openFinanceTask({currentTarget:{dataset:{key,task:'1'}}});return url;
 };
 const navigate=url=>page.onLoad(Object.fromEntries(new URL('https://fixture.invalid'+url).searchParams));
 const buttons=()=>{const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
   return flat(render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),page.data));};
 return {...h,stage,opens,reads,readiness,account,home,navigate,buttons,
   holdStage:fn=>{holdStage=fn;}};
}
test('收款反回归：移交后首款和到期入口核版本，只开原单；已收、变版或缺失不递补下一期',async()=>{
 for(const condition of ['first','due','collected','version','missing']){
  const h=receivableHarness();
  const first={...h.stage,label:'首款',stage:'SIGN_AFTER',plan_version:condition==='version'?4:3,
    collected_cents:condition==='collected'?h.stage.amount_cents:0};
  const second={...h.stage,id:'9007199254740993'};
  h.holdStage(()=>Promise.resolve(condition==='missing'?[second]:[second,first]));
  const url=condition==='due'?await h.account():h.home();
  assert.equal(url,receivablePath);
  h.navigate(url);h.page.onShow();await tick();
  if(['first','due'].includes(condition)){
   assert.deepEqual(h.opens,[receivableId]);
   assert.equal(h.page.data.wbForm.stageId,receivableId);
  }else{
   assert.deepEqual(h.opens,[],condition);
   assert.equal(h.page.data.wbForm,null);
   assert.match(h.page.data.homeStageNotice,/已收齐|版本已变化|暂未核实/);
  }
  h.page.onUnload();
 }
});

for(const [source,failed] of [['home','staff'],['account','bank']])test('原期次入口: '+source+' 的 '+failed+' 失败明确可重试，恢复后仅打开一次',async()=>{
 const h=receivableHarness(),url=await h[source]();
 assert.equal(url,receivablePath);h.navigate(url);
 if(failed==='bank'){
  // A prior ready ledger exists for the same identity. It is not sufficient after a fresh failure.
  h.page.syncFinanceIdentity(h.scope());h.page.setData({journeyEnabled:true});await h.page.loadPlatformFinance();
  assert.equal(h.page.data.platformFinance.status,'ready');
 }
 h.readiness(failed);h.page.onShow();await tick();
 assert.deepEqual(h.opens,[]);assert.equal(h.page.data.wbForm,null);
 assert.equal(h.page.data.homeStageNotice,'原期次暂未核实');
 assert.equal(h.page.data.homeStageRetry,true);
 const retry=h.buttons().find(n=>n.attrs?.bindtap==='retryHomeStage');
 assert.ok(retry);assert.match(retry.children.map(node=>node.text||'').join(''),/重试原单/);
 assert.equal(h.page.options.homeStage,receivableId);
 assert.equal(h.page.options.homeStageVersion,receivableVersion);
 const firstReadCount=h.reads.filter(p=>p.endsWith('/financial-stages')).length;
 h.readiness();
 const inFlight=h.page[retry.attrs.bindtap]();
 h.page.retryHomeStage();
 await inFlight;await tick();
 assert.equal(h.reads.filter(p=>p.endsWith('/financial-stages')).length,firstReadCount+1);
 assert.deepEqual(h.opens,[receivableId]);
 assert.equal(h.page.data.wbForm.stageId,receivableId);
 assert.equal(h.page.data.wbForm.scope,'contract:'+receivableContract);
 assert.equal(h.page.data.wbForm.counterparty,'甲');
 assert.equal(h.page.data.journeyStage.customer_name,'甲');
 assert.equal(h.page.data.homeStageNotice,'');
 h.page.refreshJourney();h.page.retryHomeStage();await tick();
 assert.deepEqual(h.opens,[receivableId]);
 h.page.onUnload();
});

test('无关银行尚未返回而员工接口已失败，原期次立即显示重试，不开已可读原单',async()=>{
 const h=receivableHarness();
 h.navigate(h.home());h.readiness('staff');
 let finishBank;h.api.bankFlows=()=>new Promise(resolve=>{finishBank=resolve;});
 h.page.onShow();await tick();
 assert.ok(finishBank);assert.equal(h.page.data.homeStageNotice,'原期次暂未核实');
 assert.equal(h.page.data.homeStageRetry,true);assert.deepEqual(h.opens,[]);
 finishBank([]);await tick();assert.deepEqual(h.opens,[]);h.page.onUnload();
});

test('月末对账加载失败不改变已经核实的原期次打开口径',async()=>{
 const h=receivableHarness();h.navigate(h.home());
 h.api.reconciliation=async()=>{throw {statusCode:503,message:'月末对账暂未加载'};};
 h.page.onShow();await tick();
 assert.equal(h.page.data.reconciliation.status,'degraded');
 assert.deepEqual(h.opens,[receivableId]);assert.equal(h.page.data.homeStageNotice,'');
 h.page.onUnload();
});

test('未核实的原期次即使点击列表旧行也不能绕过原入口，重复精确 ID 继续待核',async()=>{
 const h=receivableHarness();h.navigate(h.home());
 h.holdStage(()=>Promise.resolve([h.stage,{...h.stage,plan_version:4}]));
 h.page.onShow();await tick();
 assert.equal(h.page.data.homeStageNotice,'原期次暂未核实');
 h.page.collectJourneyStage({currentTarget:{dataset:{id:receivableId}}});
 assert.equal(h.page.data.wbForm,null);assert.equal(h.page.data.homeStageRetry,true);
 h.page.onUnload();
});

test('原期次重试后换岗位，旧成功回应不能打开或污染新岗位；同岗原链接需重新获取',async()=>{
 const h=receivableHarness();
 h.navigate(h.home());h.readiness('staff');h.page.onShow();await tick();
 assert.equal(h.page.data.homeStageRetry,true);
 h.readiness();let finish;
 h.holdStage(()=>new Promise(resolve=>{finish=resolve;}));
 const old=h.page.retryHomeStage();await tick();
 h.holdStage();
 h.state.post={...h.state.post,postId:'post-B'};h.state.session++;
 h.page.onShow();await tick();
 assert.equal(h.page.data.homeStageRetry,false);assert.match(h.page.data.homeStageNotice,/切回/);
 finish([h.stage]);await old;await tick();
 assert.deepEqual(h.opens,[]);assert.equal(h.page.data.wbForm,null);
 assert.match(h.page.data.homeStageNotice,/切回/);
 h.page.onUnload();
});

test('权限资料不可读或未获收款能力，原期次重试不得打开写表单',async()=>{
 for(const permissions of [undefined,['franchise:engineering:query']]){
  const h=receivableHarness();
  h.state.post={...h.state.post,permissions};h.navigate(h.home());h.page.onShow();await tick();
  assert.match(h.page.data.homeStageNotice,/权限未确认/);
  assert.deepEqual(h.opens,[]);
  await h.page.retryHomeStage();await tick();assert.deepEqual(h.opens,[]);
  h.page.onUnload();
 }
 for(const canCollect of [false,undefined,'true']){
  const deniedByServer=receivableHarness();
  deniedByServer.stage.can_collect=canCollect;
  deniedByServer.navigate(deniedByServer.home());deniedByServer.page.onShow();await tick();
  assert.match(deniedByServer.page.data.homeStageNotice,/权限未确认/);
  assert.deepEqual(deniedByServer.opens,[]);
  deniedByServer.page.onUnload();
 }
 const denied=receivableHarness();
 denied.navigate(denied.home());denied.readiness('staff-denied');denied.page.onShow();await tick();
 assert.equal(denied.page.data.homeStageRetry,true);assert.deepEqual(denied.opens,[]);
 denied.readiness();denied.page.retryHomeStage();await tick();
 assert.deepEqual(denied.opens,[receivableId]);denied.page.onUnload();
});

test('旧项目路径用唯一合同账本绑定原项目，两书不同项目不可猜测',async()=>{
 const h=receivableHarness(),project='9007199254741011',other='9007199254741022';
 h.state.stageBooks=[{scope:'project:'+project,project_id:project,sale_contract_id:receivableContract},
  {scope:'project:'+other,project_id:other,sale_contract_id:receivableContract}];
 h.navigate(h.home()+'&projectId='+project);h.page.onShow();await tick();
 assert.deepEqual(h.opens,[]);
 assert.equal(h.page.data.homeStageNotice,'原期次暂未核实');
 assert.equal(h.page.data.homeStageRetry,true);
 h.state.stageBooks=h.state.stageBooks.slice(0,1);
 await h.page.retryHomeStage();await tick();
 assert.deepEqual(h.opens,[receivableId]);
 assert.equal(h.page.data.wbForm.scope,'project:'+project);
 h.page.onUnload();
});

function flowViewport(){
 let view, offset=0;
 const limits={ledger:800,receivables:418.4,payables:13.6,reconcile:720};
 const viewport={deferReads:false,deferRenders:false,deferCompletions:false,reads:[],renders:[],completions:[],commands:[]};
 const measure=()=>({scrollTop:offset});
 const scroll=top=>{
  offset=Math.max(0,Math.min(top,limits[view.page.data.flowTab]));
  view.page.onPageScroll({scrollTop:offset});
 };
 const wx={
  createSelectorQuery(){
   const selectors=[];
   const query={
    select(selector){selectors.push(selector);return query;},
    selectViewport(){selectors.push('viewport');return query;},
    scrollOffset(){return query;},boundingClientRect(){return query;},
    exec(done){
     const result=selectors.map(selector=>selector==='viewport'?measure():{
      top:selector==='.journey'?102-offset:Math.max(92,102-offset)
     });
     if(viewport.deferReads)viewport.reads.push(()=>done(result));
     else return done(result);
    }
   };
   return query;
  },
  pageScrollTo({scrollTop,complete}){
   viewport.commands.push({tab:view.page.data.flowTab,top:scrollTop});
   scroll(scrollTop);
   if(complete&&viewport.deferCompletions)viewport.completions.push(complete);
   else complete?.();
  }
 };
 view=refreshHarness(205,wx);
 view.state.post.orgType='store';
 view.state.closing=async period=>({period,current:{sourceSignature:'合成',legacy:true,netCents:700}});
 view.page.refreshJourney=()=>{};
 const setData=view.page.setData.bind(view.page);
 view.page.setData=(patch,done)=>{
  if(done&&viewport.deferRenders&&Object.hasOwn(patch,'flowTab')){
   setData(patch);viewport.renders.push(done);
  }else setData(patch,done);
 };
 return {...view,measure,scroll,viewport,limits,
  click(tab){return view.page.segment({currentTarget:{dataset:{tab}}});}
 };
}
function pagedTabs(t) {
 const h=flowViewport(), {page,api,state}=h;
 const file=path.resolve('miniprogram/pages/admin/finance-desk/journey.js');
 const real=createRequire(file), mod={exports:{}}, pages=[];
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,require:n=>{
  if(n.endsWith('/api/auth')||n.endsWith('/api/http')||n.endsWith('/api-scope'))return h.req(n);
  if(n==='./ledger-ui')return ()=>{};
  if(n==='./receipt-options'||n==='./receipt-directory')return {attach(){}};
  return real(n);
 }});
 mod.exports(page,api);
 page.syncJourneyForm=()=>{};
 state.bankFlows=[{id:'73',amountCents:2100,status:'待匹配'}];
 state.pendingReceipts=[{id:'87',name:'预收',amountCents:2100,status:'待登记'}];
 api.payables=async()=>{
  h.requests.push({kind:'payables'});
  return [{id:'56',name:'人工',totalCents:1200,status:'进行中'}];
 };
 api.flows=async query=>{
  pages.push(query);
  const {pageNo,pageSize}=query;
  return {pageNo,pageSize,total:101,revision:'rev-1',list:Array.from({length:pageNo===1?100:1},(_,i)=>({
   id:String((pageNo-1)*100+i+1),date:'2026-11-10',amountCents:100,sourceKind:'payment',type:'PAYMENT',name:'人工',sign:'−',scope:'company'
  }))};
 };
 api.flowSummary=async()=>({revision:'rev-1',incomingCents:0,outgoingCents:10100,netCents:-10100});
 real('./finance-flow-page').attach(page,api);
 page.__financeFlowAttached=true;
 t.after(()=>page.onUnload());
 return {...h,pages};
}
test('分页流水按需补读待付与银行待匹配，切签保留已加载页、筛选和滚动位置',async t=>{
 const {page,click,pages,requests,scroll,measure}=pagedTabs(t);
 page.setData({keyword:'人工',journeyDirection:'out'});
 page.onShow();await tick();
 await page.loadMoreLedger();scroll(330);
 assert.equal(page.data.journeyCashRows.length,101);
 assert.deepEqual(requests.map(r=>r.kind),['reconciliation']);
 click('payables');await tick();
 assert.equal(page.data.journeyPayableLanes?.[0]?.items[0]?.id,'56');
 assert.equal(requests.some(r=>r.kind==='bankFlows'),false);
 click('receivables');await tick();
 assert.equal(page.data.platformFinance.bankFlows[0]?.candidates[0]?.id,'87');
 click('payables');click('receivables');click('ledger');await tick();
 for(const kind of ['payables','payments','refunds','bankFlows'])assert.equal(requests.filter(r=>r.kind===kind).length,1,kind);
 assert.equal(requests.filter(r=>r.kind==='receipts'&&r.args[0]==='待登记').length,1);
 assert.deepEqual(pages.map(p=>p.pageNo),[1,2]);
 assert.equal(page.data.ledgerPage,2);
 assert.equal(page.data.journeyCashRows.length,101);
 assert.equal(page.ledgerSource.at(-1).id,'p-101');
 assert.equal(page.data.journeyTotals.net,'-101.00');
 assert.equal(page.data.keyword,'人工');assert.equal(page.data.journeyDirection,'out');
 assert.equal(measure().scrollTop,330);
});
test('分页流水首屏在切签时仍在途，返回时正常显示，重复切签合并待付请求',async t=>{
 const {page,click,api,requests}=pagedTabs(t);
 let resolveLedger,resolvePayables;
 const flows=api.flows,payables=api.payables;
 api.flows=query=>new Promise(resolve=>{resolveLedger=()=>resolve(flows(query));});
 let calls=0;
 api.payables=()=>new Promise(resolve=>{calls++;resolvePayables=()=>resolve(payables());});
 page.onShow();await tick();
 click('payables');click('ledger');click('payables');
 assert.equal(calls,1);
 resolveLedger();await tick();
 resolvePayables();await tick();
 click('ledger');await tick();
 assert.equal(page.data.platformFinance.status,'ready');
 assert.equal(page.data.ledgerLoading,false);
 assert.equal(page.data.journeyCashRows.length,100);
 assert.equal(page.data.journeyPayables[0].id,'56');
 assert.equal(requests.filter(r=>r.kind==='payables').length,1);
});
test('按需读取的银行待匹配拒绝旧岗位结果，当前岗位拒绝访问时清空流水',async t=>{
 const {page,state,api,click}=pagedTabs(t);
 page.onShow();await tick();
 let resolveOld;
 api.bankFlows=()=>new Promise(resolve=>{resolveOld=resolve;});
 click('receivables');await tick();
 assert.equal(typeof resolveOld,'function');
 state.post={...state.post,postId:'new-post',orgId:'other'};
 resolveOld(state.bankFlows);await tick();
 assert.equal(page.data.platformFinance?.bankFlows?.length||0,0);
 page.setData({flowTab:'ledger'});
 page.onShow();await tick();
 api.bankFlows=async()=>{throw {code:403,message:'无权限'};};
 click('receivables');await tick();
 assert.equal(page.data.platformFinance?.status,'degraded');
 assert.equal(page.data.journeyCashRows.length,0);
 assert.equal(page.__financeFacts,null);
});
test('待付补读失败不报空，首屏晚到保留失败提示，原签重试不覆盖流水且成功清除错误',async t=>{
 const {page,click,api,pages}=pagedTabs(t);
 const flows=api.flows,payables=api.payables;
 let finish;
 api.flows=query=>new Promise(resolve=>{finish=()=>resolve(flows(query));});
 api.payables=async()=>{throw Error('待付暂时不可用');};
 page.onShow();await tick();
 click('payables');await tick();
 assert.equal(page.data.platformFinance.message,'待付暂时不可用');
 finish();await tick();
 assert.equal(page.data.platformFinance.message,'待付暂时不可用');
 assert.equal(page.data.financeRefreshing,false);
 assert.equal(page.data.journeyPayableLanes,null);
 api.payables=payables;
 await page.retryPlatformFinance();await tick();
 assert.equal(page.data.platformFinance.message,'');
 assert.equal(page.data.journeyPayables[0]?.id,'56');
 assert.equal(page.data.journeyCashRows.length,100);
 assert.equal(pages.length,1);
});
test('银行补读晚到失败不污染待付，返回后自动重试，不重复读取其他签',async t=>{
 const {page,click,api,pages,requests}=pagedTabs(t);
 const bankFlows=api.bankFlows;
 let fail;
 api.bankFlows=()=>new Promise((resolve,reject)=>{fail=reject;});
 page.onShow();await tick();
 click('receivables');click('payables');await tick();
 fail(Error('银行暂时不可用'));await tick();
 assert.equal(page.data.platformFinance.message,'');
 assert.equal(page.data.journeyPayables[0]?.id,'56');
 api.bankFlows=bankFlows;
 click('receivables');await tick();
 assert.equal(page.data.platformFinance.message,'');
 assert.equal(page.data.platformFinance.bankFlows[0]?.candidates[0]?.id,'87');
 assert.equal(requests.filter(r=>r.kind==='payables').length,1);
 assert.equal(pages.length,1);
});
test('分页流水搜索防抖期间切签，回流水补查原筛选，消息精确原单不混入列表',async t=>{
 const {page,click,api,pages}=pagedTabs(t);
 page.onShow();await tick();
 page.search({detail:{value:'人工'}});
 click('payables');click('ledger');await tick();
 assert.equal(pages.length,2);
 assert.equal(pages[1].keyword,'人工');
 const original=page.__journeyCash;
 api.flows=async()=>({list:[{id:'9000',sourceKind:'payment',type:'PAYMENT',amountCents:3100,scope:'contract:1',canVoid:true}],total:1,pageNo:1,pageSize:1,revision:'source'});
 page.__messageWorkbenchReady=true;
 page.options={messageType:'fin_payment',messageObject:'9000'};
 await page.openMessageSource();
 assert.equal(page.data.bookEntryDetail?.key,'p-9000');
 assert.equal(page.__journeyCash,original);
 assert.equal(page.__financeFlowRevision,'rev-1');
 assert.equal(page.data.journeyCashRows.length,100);
});
for(const waiting of ['首屏','原单'])test('消息等待'+waiting+'期间切签，回到流水仅打开一次，过期原单不会覆盖',async t=>{
 const {page,click,api}=pagedTabs(t);
 const flows=api.flows,opened=[];
 let release,targets=0;
 const target=amountCents=>({list:[{id:'9000',sourceKind:'payment',type:'PAYMENT',amountCents,scope:'contract:1',canVoid:true}]});
 api.flows=query=>{
  if(!query.sourceId)return waiting==='首屏'?new Promise(resolve=>{release=()=>resolve(flows(query));}):flows(query);
  assert.equal(query.sourceId,'9000');
  assert.equal(query.sourceKind,'payment');
  if(++targets===1&&waiting==='原单')return new Promise(resolve=>{release=()=>resolve(target(100));});
  return Promise.resolve(target(3100));
 };
 const open=page.openJourneyCash.bind(page);
 page.openJourneyCash=e=>{opened.push(e.currentTarget.dataset.key);return open(e);};
 page.onShow();
 page.options={messageType:'fin_payment',messageObject:'9000'};
 page.__messageWorkbenchReady=true;
 await tick();
 assert.equal(typeof release,'function');
 click('payables');await tick();
 if(waiting==='首屏'){release();await tick();}
 assert.deepEqual(opened,[]);
 click('ledger');await tick();
 if(waiting==='原单'){release();await tick();}
 assert.deepEqual(opened,['p-9000']);
 assert.equal(page.data.bookEntryDetail.amountCents,3100);
 page.setData({bookEntryDetail:null});
 click('payables');click('ledger');await tick();
 assert.deepEqual(opened,['p-9000']);
 assert.equal(targets,waiting==='首屏'?1:2);
 assert.equal(page.data.journeyCashRows.length,100);
 assert.equal(page.__journeyCash.some(row=>row.id==='9000'),false);
});
test('流水和业主收款各自恢复长列表位置',async()=>{
 const {page,scroll,click,measure}=flowViewport();
 page.onShow();await tick();
 scroll(160);click('receivables');scroll(420);click('ledger');
 assert.equal(measure().scrollTop,160,'回流水必须恢复它自己的 160 px');
 click('receivables');assert.equal(measure().scrollTop,418.4);
 click('ledger');assert.equal(measure().scrollTop,160);
});
test('收支四签首次落在标签区，短列表钳位并保留合法的页首和页尾',async()=>{
 const {page,scroll,click,measure,viewport,limits}=flowViewport();
 page.onShow();await tick();
 scroll(800);click('receivables');assert.equal(measure().scrollTop,10);
 scroll(418.4);click('payables');assert.equal(measure().scrollTop,10);
 scroll(50);assert.equal(measure().scrollTop,13.6);
 click('reconcile');assert.equal(measure().scrollTop,10);
 scroll(515);click('ledger');assert.equal(measure().scrollTop,800);
 assert.equal(page.data.ledgerPage,1,'程序恢复到页尾不追加分页');
 page.loadMoreLedger();assert.equal(page.data.ledgerPage,2,'保留现有加载更多入口');
 limits.ledger=600;
 click('receivables');assert.equal(measure().scrollTop,418.4);
 click('payables');assert.equal(measure().scrollTop,13.6);
 click('reconcile');assert.equal(measure().scrollTop,515);
 click('ledger');assert.equal(measure().scrollTop,600);assert.equal(page.__navigationScrollTop,600);
 scroll(0);click('payables');click('ledger');assert.equal(measure().scrollTop,0);
 const calls=viewport.commands.length;click('ledger');assert.equal(viewport.commands.length,calls);
 assert.equal(page.data.ledgerPage,2);
});
test('收支切签离页保留同岗位置，月、筛选、范围和换岗按各自上下文恢复',async()=>{
 const {page,state,scroll,click,measure}=flowViewport();
 page.onShow();await tick();
 scroll(160);click('receivables');scroll(370);
 page.onHide();page.onShow();await tick();
 assert.equal(measure().scrollTop,370);
 click('ledger');assert.equal(measure().scrollTop,160);
 click('receivables');
 page.search({detail:{value:'合成筛选'}});
 page.setData({journeyDirection:'out'});
 click('ledger');assert.equal(measure().scrollTop,10);scroll(320);
 click('receivables');assert.equal(measure().scrollTop,370);
 click('ledger');assert.equal(measure().scrollTop,320);
 click('receivables');page.setData({flowScope:'all'});
 click('ledger');assert.equal(measure().scrollTop,10);scroll(210);
 click('reconcile');scroll(155);click('ledger');assert.equal(measure().scrollTop,210);
 click('receivables');await page.financeMonth({detail:{value:'2026-10'}});
 click('reconcile');assert.equal(measure().scrollTop,10,'对账新月份从标签区开始');
 click('ledger');assert.equal(measure().scrollTop,210,'全部月份流水的范围未变');
 page.onHide();state.post={...state.post,postId:'post-2',roleCode:'finance-lead'};page.onShow();await tick();
 assert.equal(measure().scrollTop,0);
 click('receivables');assert.equal(measure().scrollTop,0,'新岗位无旧列表位置');
 assert.equal(page.data.selectedMonth,'2026-10');
 page.onUnload();click('ledger');assert.equal(page.data.flowTab,'receivables');
});
test('收支切签拒绝迟到的测量、视图回调和滚动事件',async()=>{
 const {page,scroll,click,measure,viewport}=flowViewport();
 page.onShow();await tick();scroll(160);
 viewport.deferReads=true;
 click('receivables');click('reconcile');
 assert.equal(viewport.reads.length,1);
 click('ledger');viewport.reads.shift()();assert.equal(page.data.flowTab,'ledger');
 click('receivables');page.search({detail:{value:'合成筛选'}});
 viewport.reads.shift()();assert.equal(page.data.flowTab,'ledger');
 viewport.deferReads=false;viewport.deferRenders=true;
 click('receivables');click('ledger');
 const [oldRender,newRender]=viewport.renders.splice(0);
 newRender();oldRender();
 assert.deepEqual(viewport.commands,[{tab:'ledger',top:160}]);
 page.onPageScroll({scrollTop:420}); // 上一签的事件晚于新签恢复回执
 viewport.deferRenders=false;viewport.deferCompletions=true;
 click('receivables');assert.equal(measure().scrollTop,10);
 click('reconcile');
 const [oldComplete,newComplete]=viewport.completions.splice(0);
 newComplete();oldComplete();
 assert.equal(page.data.flowTab,'reconcile');assert.equal(page.__navigationScrollTop,10);
 viewport.deferCompletions=false;click('ledger');assert.equal(measure().scrollTop,160);
});
test('收支切签跨页面生命周期只继续当前恢复，首页和账本保有原边界',async()=>{
 const {page,scroll,click,measure,viewport}=flowViewport();
 page.onShow();await tick();scroll(160);click('receivables');scroll(375);click('ledger');
 viewport.deferRenders=true;
 click('receivables');const preHide=viewport.renders.shift();
 page.onHide();preHide();assert.equal(measure().scrollTop,160);
 page.onShow();await tick();assert.equal(measure().scrollTop,375);
 click('ledger');const preHome=viewport.renders.shift();
 page.switchWorkspaceTab({key:'finance-home'});
 assert.equal(page.data.view,'desk');assert.equal(measure().scrollTop,0);
 page.switchWorkspaceTab({key:'finance-books'});
 assert.equal(page.data.view,'projects');assert.equal(measure().scrollTop,0);
 click('ledger');preHome();
 assert.equal(page.data.view,'flows');assert.equal(measure().scrollTop,0);
 assert.equal(viewport.commands.at(-1).top,0);
});
test('same-query finance refresh keeps the full visible ledger and reconciliation while coalescing duplicate shows',async()=>{
 const h=refreshHarness(205);h.page.onShow();await tick();h.page.loadMoreLedger();assert.equal(h.page.data.platformLedger.length,200);
 const before=JSON.stringify([h.page.data.platformFinance,h.page.data.reconciliation,h.page.data.platformLedger,h.page.data.deskHome.metrics]);
 h.state.hold=true;const start=h.requests.length;h.page.onShow();h.page.onShow();
 assert.equal(h.requests.length-start,7);assert.equal(h.page.data.platformFinance.status,'ready');assert.equal(h.page.data.platformLedger.length,200);
 assert.equal(JSON.stringify([h.page.data.platformFinance,h.page.data.reconciliation,h.page.data.platformLedger,h.page.data.deskHome.metrics]),before);
 const rendered=render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),h.page.data);
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children)]);assert(flat(rendered).filter(n=>n.attrs&&n.attrs.class==='fin-flow-row').length>=200);
 h.release(start);await tick();assert.equal(h.page.data.platformLedger.length,200);assert.equal(h.page.data.ledgerPage,2);
});
test('收支四个标签共享同一读取批次，切回流水保留原月份、范围和筛选',async()=>{
 const h=refreshHarness();
 h.state.post.orgType='store';
 h.state.hold=true;
 h.page.refreshJourney=()=>{};
 h.page.onShow();
 h.page.setData({keyword:'合成运费',journeyDirection:'out',flowScope:'all'});
 h.page.loadPlatformFinance();
 const start=h.requests.length;
 const closing=[];
 h.page.loadMonthClosing=()=>{
   closing.push(h.page.data.selectedMonth);
   h.page.setData({monthClosing:{status:'ready',period:h.page.data.selectedMonth}});
 };
 for(const tab of ['receivables','payables','reconcile','ledger','reconcile','ledger']){
   h.page.segment({currentTarget:{dataset:{tab}}});
   assert.equal(h.page.data.flowTab,tab);
 }
 assert.equal(h.page.data.keyword,'合成运费');
 assert.equal(h.page.data.journeyDirection,'out');
 assert.equal(h.page.data.flowScope,'all');
 assert.equal(h.page.data.selectedMonth,'2026-11');
 assert.deepEqual(closing,['2026-11']);
 h.page.loadPlatformFinance();
 assert.equal(h.requests.length,start);
 h.release(0);await tick();
 assert.equal(h.page.data.flowTab,'ledger');
 assert.equal(h.page.data.platformFinance.month,'2026-11');
});
test('离页失效的对账读取在回切时重启，健康请求和缓存继续复用', async () => {
 for (const late of ['while hidden', 'after new reply']) {
  const {page,state}=refreshHarness();
  state.post.orgType='store';
  page.refreshJourney=()=>{};
  const reads=[];
  state.closing=period=>new Promise(resolve=>reads.push({period,resolve}));
  const click=tab=>page.segment({currentTarget:{dataset:{tab}}});
  const result=signature=>({period:'2026-11',current:{sourceSignature:signature,
   grossReceiptsCents:1000,grossReceiptsCount:1,clientRefundsCents:0,clientRefundsCount:0,netReceivedCents:1000,
   companyPaidCents:300,companyPaidCount:1,companyReturnedCents:0,companyReturnedCount:0,
   netCompanyPaidCents:300,netCents:700,employeeAdvanceCents:0,employeeAdvanceCount:0,employeeReturnedCents:0,employeeReturnedCount:0}});

  page.onLoad({view:'flows',tab:'ledger',month:'2026-11',scope:'current'});
  page.onShow();await tick();
  page.setData({keyword:'合成运费',journeyDirection:'out'});
  page.onPageScroll({scrollTop:28});
  const initial=click('reconcile');await tick();
  click('ledger');
  click('reconcile');
  assert.equal(page.__monthClosingFlight.promise,initial);
  await tick();assert.equal(reads.length,1);
  click('ledger');page.onHide();
  assert.equal(page.__monthClosingFlight,null);
  if (late==='while hidden') { reads[0].resolve(result('旧回执'));await initial; }

  page.onShow();await tick();
  const restarted=click('reconcile');await tick();
  assert.deepEqual(reads.map(read=>read.period),['2026-11','2026-11'],late);
  assert.equal(page.data.monthClosing.status,'loading');
  reads[1].resolve(result('新回执'));await restarted;
  if (late==='after new reply') { reads[0].resolve(result('旧回执'));await initial; }

  for (const tab of ['ledger','receivables','payables','reconcile','ledger']) click(tab);
  assert.equal(reads.length,2);
  assert.equal(page.data.monthClosing.status,'ready');
  assert.equal(page.data.monthClosing.current.sourceSignature,'新回执');
  assert.equal(page.data.selectedMonth,'2026-11');
  assert.equal(page.data.keyword,'合成运费');
  assert.equal(page.data.journeyDirection,'out');
  assert.equal(page.data.flowScope,'current');
  assert.equal(page.__navigationScrollTop,28);
 }
});
test('ordinary finance and reconciliation failures retain the last figures and retry without a loading replacement',async()=>{
 const h=refreshHarness();h.page.onShow();await tick();const amount=h.page.data.platformFinance.metrics.received,net=h.page.data.reconciliation.netText;
 h.state.hold=true;const start=h.requests.length;h.page.loadPlatformFinance();
 for(const r of h.requests.slice(start))if(r.kind==='receipts'&&!r.args[0]||r.kind==='reconciliation')r.reject({code:500,message:'offline'});else r.resolve(r.value);
 await tick();assert.equal(h.page.data.platformFinance.status,'ready');assert.equal(h.page.data.platformFinance.metrics.received,amount);assert.equal(h.page.data.reconciliation.netText,net);assert.equal(h.page.data.platformLedger.length,2);
 assert(h.page.data.platformFinance.message);assert(h.page.data.reconciliation.message);
 const text=nodes=>nodes.map(n=>(n.text||'')+text(n.children)).join('');assert(text(render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),h.page.data)).includes('更新失败'));
 h.state.hold=false;await h.page.retryPlatformFinance();await tick();assert(!h.page.data.platformFinance.message);assert(!h.page.data.reconciliation.message);
});
test('month, post permission and tenant changes clear finance values and reject previous responses',async()=>{
 for(const field of ['month','roleCode','orgType','tenant','userId','permissions']){
  const h=refreshHarness();h.page.onShow();await tick();h.state.hold=true;let start=h.requests.length;h.page.loadPlatformFinance();
  if(field==='month')h.page.data.selectedMonth='2026-10';else if(['tenant','userId'].includes(field))h.state[field]+='-new';else h.state.post[field]=field==='roleCode'?'finance-lead':field==='orgType'?'store':['scope:new'];
  const nextStart=h.requests.length;h.page.loadPlatformFinance();assert.equal(h.page.data.platformLedger.length,0,field);assert.equal(h.page.data.platformRegister,null,field);
  h.release(nextStart);await tick();const latest=JSON.stringify(h.page.data.platformFinance);h.release(start);await tick();assert.equal(JSON.stringify(h.page.data.platformFinance),latest,field);
 }
});
test('hide and unload invalidate finance flights and a return reads again before the old batch settles',async()=>{
 for(const action of ['onHide','onUnload']){
  const h=refreshHarness();h.page.onShow();await tick();h.state.hold=true;const start=h.requests.length;h.page.loadPlatformFinance();h.page[action]();h.page.onShow();
  assert.equal(h.requests.length-start,14,action);h.release(start+7);await tick();const latest=JSON.stringify(h.page.data.platformFinance);
  h.requests[start].reject({code:403});for(const r of h.requests.slice(start+1,start+7))r.resolve(r.value);await tick();assert.equal(JSON.stringify(h.page.data.platformFinance),latest);
 }
});
test('an explicit post-transaction refresh cannot merge into an older pending financial snapshot',async()=>{
 const h=refreshHarness();h.page.onShow();await tick();h.state.hold=true;const start=h.requests.length;h.page.loadPlatformFinance();
 h.state.receipts=[{...h.state.receipts[0],amountCents:90000}];h.page.loadPlatformFinance(true);assert.equal(h.requests.length-start,14);
 h.release(start+7);await tick();assert.equal(h.page.data.platformFinance.metrics.received,'900.00');h.release(start);await tick();assert.equal(h.page.data.platformFinance.metrics.received,'900.00');
});
test('a current finance denial clears cached facts, visible cash and the other in-flight read result',async()=>{
 for(const error of [{code:401},{code:403},{status:401},{status:403},{statusCode:401},{statusCode:403},{code:1103000002},{postInvalid:true}]){
  const h=refreshHarness();h.page.onShow();await tick();h.page.data.journeyCashRows=[{key:'old'}];h.state.hold=true;const start=h.requests.length;h.page.loadPlatformFinance();h.requests[start].reject(error);await tick();
  assert.equal(h.page.data.platformLedger.length,0);assert.equal(h.page.data.journeyCashRows.length,0);assert.equal(h.page.__financeFacts,null);assert.equal(h.page.data.platformRegister,null);
  h.release(start+1);await tick();assert.notEqual(h.page.data.reconciliation&&h.page.data.reconciliation.status,'ready');
 }
});
test('auxiliary reads cannot restore finance content after a batch denial or hide and return',async()=>{
 for(const transition of ['denial','hide']){
  const h=refreshHarness();h.page.onShow();await tick();h.state.hold=true;const start=h.requests.length;h.page.loadPlatformFinance();
  const pending=[];h.http.get=url=>new Promise(resolve=>pending.push(()=>resolve(url.endsWith('/books')?[{id:'private-old-book'}]:[])));h.api.designFees=()=>new Promise(resolve=>pending.push(()=>resolve({list:[],total:0})));
  for(const name of ['workbench','design-finance']){const module={exports:{}};vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/'+name+'.js','utf8'),{module,require:h.req,Promise,console,wx:{showToast(){}}});module.exports(h.page,h.api);}
  const work=h.page.loadWorkbench(),design=h.page.loadDesignFees();
  if(transition==='denial'){h.requests[start].reject({statusCode:403});await tick();}
  else{h.page.onHide();h.page.__financeHidden=false;}
  h.release(start+1);for(const resolve of pending)resolve([]);await Promise.all([work,design]);assert.equal(h.page.data.workbenchBooks.length,0);
  if(transition==='denial'){assert.equal(h.page.data.deskHome,null);assert.equal(h.page.data.designFeeRows.length,0);}
  else{assert.notEqual(h.page.__messageWorkbenchReady,true,'hidden callbacks remain invalid after return');assert.notEqual(h.page.data.designFeeStatus,'ready');}
 }
});
test('cash net includes both refund directions and excludes personal funding', () => {
 const result=PF.metrics([{status:'已登记',receivedDate:'2026-11-01',amountCents:100000}],
  [{status:'已核实',payDate:'2026-11-01',amountCents:60000},{status:'已核实',payDate:'2026-11-01',amountCents:240000,fundingType:'EMPLOYEE'}],
  [{status:'已核实',date:'2026-11-02',amountCents:5000,refundDirection:'client'},{status:'已核实',date:'2026-11-02',amountCents:2000,refundDirection:'expense'},{status:'已核实',date:'2026-11-02',amountCents:1000,refundDirection:'expense',fundingType:'EMPLOYEE'}],'2026-11');
 assert.equal(result.net,'370.00');assert.equal(result.paid,'600.00');
 assert.equal(PF.metrics([],[{status:'已核实',payDate:'2026-11-01',amountCents:300}],[],'2026-11').net,'-3.00');
});
test('refund to employee reduces reimbursement eligibility without duplicating vendor payable',()=>{
 const rows=PF.payableProgress([{id:'2',sourceType:'reimbursement',sourceRef:'10',totalCents:240000,status:'进行中'}],
 [{id:'10',payableId:'1',status:'已核实',amountCents:240000,fundingType:'EMPLOYEE'},{id:'11',payableId:'2',status:'已核实',amountCents:100000}],
 [{id:'12',paymentId:'10',amountCents:50000,refundDirection:'expense',status:'已核实',fundingType:'EMPLOYEE'}]);
 assert.equal(rows[0].totalCents,190000);assert.equal(rows[0].remainingCents,90000);
});
test('returning an unallocated overpayment does not reopen the settled supplier balance',()=>{
 const row=PF.payableProgress([{id:'q',totalCents:800000,status:'进行中'}],[{id:'p',payableId:'q',amountCents:1000000,pendingLinkCents:200000,status:'已核实'}],[{id:'f',paymentId:'p',amountCents:200000,status:'已核实',refundDirection:'expense'}])[0];
 assert.equal(row.paidCents,800000);assert.equal(row.remainingCents,0);
});
test('the selected month survives loading and the picker reloads the actual selected value', async()=>{
 let spec;const api={receipts:async()=>[],payments:async()=>[],refunds:async()=>[],payables:async()=>[],bankFlows:async()=>[],reconciliation:async month=>({month})};
 vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/index.js','utf8'),{Page:p=>spec=p,require:n=>n.endsWith('/finance-workbench-view')?require('../miniprogram/utils/finance-workbench-view'):n.endsWith('/api/finance')?api:n.endsWith('/api-scope')?()=> 'finance-test-scope':n.endsWith('/api/auth')?{currentApiPost:()=>({roleCode:'finance'})}:n.endsWith('/api/http')?{requestGuard:()=>()=>true,get:async()=>({})}:n.endsWith('/platform-finance')?PF:n.endsWith('/finance-desk')?{url:()=>''}:n.endsWith('/platform-todos-page')?require('../miniprogram/utils/platform-todos-page'):{},Date,Promise,wx:{}});
 const p={...spec,data:{...spec.data,view:'desk',selectedMonth:'2026-10'},setData(patch){for(const [k,v]of Object.entries(patch)){const parts=k.split('.');let d=this.data;while(parts.length>1){const f=parts.shift();d=d[f]||(d[f]={});}d[parts[0]]=v;}}};
 p.loadPlatformFinance();await new Promise(r=>setImmediate(r));assert.equal(p.data.platformFinance.month,'2026-10');
 p.month({detail:{value:'2026-09'}});await new Promise(r=>setImmediate(r));assert.equal(p.data.platformFinance.month,'2026-09');
});
test('home keeps confirmed module order and a single month selector',()=>{
 const s=fs.readFileSync('miniprogram/pages/admin/finance-desk/finance-home.wxml','utf8');
 const markers=['fin-home-intro','<home-overview','id="today-todos"','常用办理','正在办理'].map(x=>s.indexOf(x));
 assert.match(s,/<todo-preview\b(?=[^>]*id="today-todos")(?=[^>]*appearance="home")[^>]*>/);
 assert.ok(markers.every((n,i)=>n>=0&&(!i||n>markers[i-1])));assert.ok(!s.includes('平台账簿'));assert.ok(!s.includes('本月'));assert.equal((s.match(/<month-select /g)||[]).length,1);assert.ok(s.includes('bind:change="financeMonth"'));
 assert.equal(PF.shortcuts(false)[2].label,'资金归集');
 assert.ok(s.includes('wx:if="{{!desk.hq}}" role="finance"'));assert.ok(s.includes('wx:if="{{desk.hq}}"'));assert.ok(s.includes('bind:rangechange="financeRange"'));
});
test('manual entries and contract receipts recover the frozen request after process reload',async()=>{
 const source=fs.readFileSync('miniprogram/pages/admin/finance-desk/workbench.js','utf8');
 const recovery=fs.readFileSync('miniprogram/pages/admin/finance-desk/payment-recovery.js','utf8');
 for(const type of ['receipt','expense','stage'])for(const committed of [false,true]){
  let uploads=0,lookups=0,postId='original-post',roleCode='finance';const calls=[],refreshes=[],storage=new Map();
  const result=type==='stage'?{receiptId:'9007199254742999'}:{id:'9007199254742999'};
  const endpoint=type==='stage'?'/franchise/sales/stages/9007199254741999/collect':'/franchise/finance/workbench/entries';
  const key='frozen-'+type+'-'+committed;
  const wx={showToast(){},pageScrollTo(){},setStorageSync:(k,v)=>storage.set(k,structuredClone(v)),getStorageSync:k=>storage.get(k),removeStorageSync:k=>storage.delete(k)};
  const auth={currentApiPost:()=>({orgId:'store',userId:'finance',postId,orgType:'store',roleCode})};
  const http={sessionGuard:()=>()=>true,currentPostId:()=>postId,tenantId:()=> 'tenant',requestGuard:()=>()=>true,
   post:async(url,body,headers)=>{calls.push(JSON.parse(JSON.stringify({url,body,headers})));if(calls.length===1)throw Error('network response lost');return result;},
   get:async(url,args)=>{lookups++;assert.equal(url,endpoint+'/registration-result');assert.equal(args.key,key);return committed?result:{state:'NOT_REGISTERED'};}};
  const api={idemKey:()=>key,uploadVoucher:async()=>{uploads++;return '9007199254740999';}};
  const form={type:type==='expense'?'expense':'receipt',scope:type==='stage'?'contract:91':'company',name:'原收付事项',category:'其他',amount:'860',date:'2026-11-17',accountName:'公司银行',counterparty:'原往来方',voucherPath:'/test/voucher.png',...(type==='stage'?{stageId:'9007199254741999'}:{})};
  function create(form){
   const module={exports:{}};vm.runInNewContext(source,{module,require:n=>n.endsWith('/api/http')?http:n.endsWith('/api/auth')?auth:n.endsWith('/platform-finance')?PF:n.endsWith('/account')?{localDate:()=> '2026-11-17'}:{},wx,Promise,Number,String});
   const page={data:{view:'book',wbForm:form},setData(patch){for(const[k,v]of Object.entries(patch)){const parts=k.split('.');let d=this.data;while(parts.length>1){const k=parts.shift();d=d[k]||(d[k]={});}d[parts[0]]=v;}},options:{},loadPlatformFinance(force){refreshes.push(force);}};
   module.exports(page,api);page.wbKey=key;page.wbGeneration=1;page.loadWorkbench=()=>{};
   const moduleRecovery={exports:{}};vm.runInNewContext(recovery,{module:moduleRecovery,require});moduleRecovery.exports(page,api,http,auth,wx,PF);
   return page;
  }
  const first=create({...form});
  if(type==='stage'){roleCode='engineer';await first.submitWorkbench();assert.equal(calls.length,0);assert.equal(uploads,0);roleCode='finance';}
  await first.submitWorkbench();
  assert.equal(calls.length,1);assert.equal(first.data.paymentPending,true);assert.equal(storage.size,1);
  first.wbInput({currentTarget:{dataset:{field:'amount'}},detail:{value:'999'}});
  assert.equal(first.data.wbForm.amount,'860');await first.submitWorkbench();assert.equal(calls.length,1);
  const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
  const controls=flat(render(path.resolve('miniprogram/pages/admin/finance-desk/journey-forms.wxml'),first.data)).filter(n=>['input','picker'].includes(n.tag));
  assert(controls.length>0);assert(controls.every(n=>n.attrs.disabled));
  first.__disposed=true;
  const reopened=create({...form,amount:'999',voucherPath:'/test/another.png'});
  postId='another-post';await reopened.resumePayment();assert.equal(lookups,0);assert.equal(calls.length,1);
  postId='original-post';await reopened.resumePayment();
  if(!committed){assert.equal(reopened.data.paymentPending,true);await reopened.retryPendingPayment();assert.equal(calls.length,2);assert.deepEqual(calls[1],calls[0]);}
  else assert.equal(calls.length,1);
  assert.equal(calls[0].url,endpoint);assert.equal(calls[0].body.amountCents,86000);assert.equal(calls[0].body.voucherFileId,'9007199254740999');
  assert(!Object.hasOwn(calls[0].body,'stageId'));assert.equal(uploads,1);assert.equal(storage.size,0);assert.equal(reopened.data.wbForm,null);assert.equal(reopened.data.paymentPending,false);assert.deepEqual(refreshes,[true]);
 }
});
// Append to scripts/verify-finance-workbench-20261117.cjs for review reproduction.
const reviewBooks=[{scope:'book:11',name:'旧岗位私有账本'}];
const reviewBookResult={summary:{received_cents:12345,paid_cents:0,refunded_cents:0,expense_refunded_cents:0,committed_cents:0},entries:[{id:'private-entry',type:'RECEIPT',name:'旧岗位私有收款',amount_cents:12345,date:'2026-11-10',status:'已登记'}]};
function attachReviewWorkbench(h){
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/workbench.js','utf8'),{module,require:h.req,Promise,console,wx:{showToast(){},pageScrollTo(){}}});
 module.exports(h.page,h.api);
}
for(const method of ['loadFinanceProjects','loadBookLedger'])for(const transition of ['denial','hide']){
 test('F09C review '+method+' cannot restore books after '+transition,async()=>{
  const h=refreshHarness();h.page.data.view=method==='loadBookLedger'?'book':'projects';h.page.options.bookScope='book:11';h.page.onShow();await tick();
  h.state.hold=true;const start=h.requests.length;const finance=h.page.loadPlatformFinance();
  const pending=[];h.http.get=url=>new Promise(resolve=>pending.push(()=>resolve(url.endsWith('/ledger')?structuredClone(reviewBookResult):structuredClone(reviewBooks))));
  attachReviewWorkbench(h);const read=h.page[method]();
  if(transition==='denial'){h.requests[start].reject({code:403});await tick();}else h.page.onHide();
  assert.equal(h.page.data.workbenchBooks.length,0);
  h.release(start+1);for(const resolve of pending)resolve();await read;
  if(transition==='denial')await finance;
  assert.equal(h.page.data.workbenchBooks.length,0,'a late auxiliary read repopulated books after its page was invalidated');
 });
}
for(const check of ['visible detail','cached rows'])test('F09C review denial removes old book '+check,async()=>{
 const h=refreshHarness();h.page.data.view='book';h.page.options.bookScope='book:11';h.page.onShow();await tick();
 attachReviewWorkbench(h);h.http.get=async url=>url.endsWith('/ledger')?structuredClone(reviewBookResult):structuredClone(reviewBooks);
 await h.page.loadBookLedger();h.page.openBookEntry({currentTarget:{dataset:{key:'RECEIPT:private-entry'}}});
 h.state.hold=true;const start=h.requests.length,read=h.page.loadPlatformFinance();h.requests[start].reject({code:403});h.release(start+1);await read;
 assert.equal(h.page.data.bookEntries.length,0);
 if(check==='visible detail'){
  const content=nodes=>nodes.map(n=>(n.text||'')+content(n.children)).join('');
  assert.equal(content(render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),h.page.data)).includes('旧岗位私有收款'),false,'the actual revoked page still renders the old entry detail');
  assert.equal(h.page.data.bookEntryDetail,null);
 }else{
  h.page.changeBookFlowTab({currentTarget:{dataset:{tab:'cash'}}});
  assert.equal(h.page.data.bookEntries.length,0,'switching the visible book tab resurrected rows from the old identity');
 }
});
test('the current book remains mounted through refresh and network error but clears when selecting another book',async()=>{
 const h=refreshHarness();h.page.data.view='book';h.page.options.bookScope='book:11';h.page.onShow();await tick();attachReviewWorkbench(h);
 h.http.get=async url=>url.endsWith('/ledger')?structuredClone(reviewBookResult):structuredClone(reviewBooks);await h.page.loadBookLedger();
 const content=()=>{const text=nodes=>nodes.map(n=>(n.text||'')+text(n.children)).join('');return text(render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),h.page.data));};
 let reject;h.http.get=url=>url.endsWith('/ledger')?new Promise((yes,no)=>reject=no):Promise.resolve(structuredClone(reviewBooks));const refresh=h.page.loadBookLedger();
 assert(content().includes('旧岗位私有收款'),'refresh must not remove the existing book subtree');reject({status:500,message:'暂时离线'});await refresh;assert(content().includes('旧岗位私有收款'));assert(content().includes('更新失败'));
 h.page.options.bookScope='book:22';const next=h.page.loadBookLedger();assert(!content().includes('旧岗位私有收款'));assert.equal(h.page.data.bookEntryRows.length,0);reject({status:500,message:'暂时离线'});await next;assert(!content().includes('旧岗位私有收款'));
});

test('F09C review retry after denial cannot revive an older workbench authorization',async()=>{
 const h=refreshHarness();h.page.onShow();await tick();attachReviewWorkbench(h);
 h.state.hold=true;const first=h.requests.length;h.page.loadPlatformFinance();
 const auxiliary=[];
 h.http.get=url=>url==='/platform/profile/mine'?Promise.resolve({nickname:'当前财务'}):new Promise(resolve=>auxiliary.push(()=>resolve(url.endsWith('/books')?structuredClone(reviewBooks):[])));
 const old=h.page.loadWorkbench(),oldReceipt=h.requests.at(-1),identity=h.page.__financeIdentity;
 h.requests[first].reject({code:403});await tick();assert.equal(h.page.__financeIdentity,'');
 h.page.retryPlatformFinance();assert.equal(h.page.__financeIdentity,identity);
 assert.equal(h.page.data.workbenchBooks.length,0);
 for(const resolve of auxiliary)resolve();oldReceipt.resolve(oldReceipt.value);await old;
 assert.equal(h.page.data.workbenchBooks.length,0,'restoring the identity string revived a request from before the denial');
 assert.notEqual(h.page.__messageWorkbenchReady,true);
});
for (const scope of ['book:11','company']) test('首次打开账本遇到 503，点击重试读回原账本和账期 '+scope, async () => {
 const h=refreshHarness();
 h.page.data.view='book';h.page.options.bookScope=scope;h.page.data.bookMonth='2026-11';
 h.page.onShow();await tick();attachReviewWorkbench(h);
 const books=[{scope,name:'当前账本'}];let reads=0;
 h.http.get=async (url,params)=>{
  if (!url.endsWith('/ledger')) return structuredClone(books);
  assert.equal(params.scope,scope);assert.equal(params.month,scope==='company'?'2026-11':undefined);
  if (++reads===1) throw {statusCode:503,message:'服务暂不可用'};
  return structuredClone(reviewBookResult);
 };
 await h.page.loadBookLedger();
 assert.equal(h.page.data.bookResult,null);
 assert.equal(h.page.data.bookError,'服务暂不可用');
 const nodes=render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),h.page.data);
 const flatten=items=>items.flatMap(node=>[node,...flatten(node.children)]);
 const control=flatten(nodes).find(node=>node.attrs?.class==='fin-refresh-status');
 assert.ok(control);
 await h.page[control.attrs.bindtap]({type:'tap',currentTarget:{dataset:{}}});
 assert.equal(reads,2);assert.equal(h.page.data.bookName,books[0].name);
 assert.equal(h.page.data.bookError,'');
});

test('the book retry after an explicit denial performs a fresh authorized read on its first tap',async()=>{
 const h=refreshHarness();h.page.data.view='book';h.page.options.bookScope='book:11';h.page.onShow();await tick();attachReviewWorkbench(h);
 h.http.get=async url=>url.endsWith('/ledger')?structuredClone(reviewBookResult):structuredClone(reviewBooks);await h.page.loadBookLedger();
 h.state.hold=true;const start=h.requests.length,read=h.page.loadPlatformFinance();h.requests[start].reject({status:403});h.release(start+1);await read;assert.equal(h.page.data.bookResult,null);
 await h.page.loadBookLedger();assert.equal(h.page.data.bookName,'旧岗位私有账本');assert.equal(h.page.data.bookEntries.length,1);assert.equal(h.page.data.bookError,'');
});

const employeeFacts=[
 {payable_id:'9007199254740999',origin_payment_id:'101',payer_name:'未报销员工',eligible_cents:10000,reimbursed_cents:0,recovered_cents:0},
 {payable_id:'9007199254741000',origin_payment_id:'102',payer_name:'部分报销员工',eligible_cents:10000,reimbursed_cents:4000,recovered_cents:0},
 {payable_id:'9007199254741001',origin_payment_id:'103',payer_name:'待归还员工',eligible_cents:2000,reimbursed_cents:4000,recovered_cents:500},
 {payable_id:'9007199254741002',origin_payment_id:'104',payer_name:'已结清员工',eligible_cents:2000,reimbursed_cents:4000,recovered_cents:2000},
 {payable_id:'9007199254741003',origin_payment_id:'105',payer_name:'另一项目员工',eligible_cents:8000,reimbursed_cents:0,recovered_cents:0}
].map(r=>({...r,stage:'原交通垫付',pay_date:'2026-11-01'}));
const employeeLedger=(scope,ids,entries=[])=>({scope,reimbursementIds:ids,entries,summary:{received_cents:0,paid_cents:0,refunded_cents:0,expense_refunded_cents:0,committed_cents:0,outstanding_cents:0}});
for(const count of [501,1001])test(`${count} cash entries do not hide original employee balances or their actions`,async()=>{
 const h=refreshHarness();h.page.data.view='book';h.page.data.bookFlowTab='employee';h.page.options.bookScope='project:11';h.page.onShow();await tick();attachReviewWorkbench(h);
 const ids=employeeFacts.slice(0,4).map(r=>r.payable_id),books=[{scope:'project:11',name:'原项目'}];
 const entries=Array.from({length:count},(_,i)=>({id:String(2000+i),type:'RECEIPT',date:'2026-11-27',amount_cents:1,name:'较新流水',status:'已登记'})).slice(0,500);
 h.http.get=async url=>url.endsWith('/ledger')?employeeLedger('project:11',ids,entries):url.endsWith('/books')?books:url.endsWith('/reimbursements')?structuredClone(employeeFacts):[];
 if(count===501){await h.page.loadBookLedger();await h.page.loadWorkbench();}else{await h.page.loadWorkbench();await h.page.loadBookLedger();}
 assert.equal(h.page.data.bookEntryRows.length,500);
 assert.deepEqual(Array.from(h.page.data.bookEmployeeRows,r=>r.id),ids);
 assert.deepEqual(Array.from(h.page.data.bookEmployeeRows,r=>r.remaining),[10000,6000,-1500,0]);
 assert.equal(h.page.data.bookEmployeeRows[2].remainingText,'15.00');
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children)]),nodes=flat(render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),h.page.data));
 assert.equal(nodes.filter(n=>n.attrs?.class==='book-employee-row').length,4);
 assert.equal(nodes.filter(n=>n.attrs?.bindtap==='reimburseEmployee').length,2);
 assert.equal(nodes.filter(n=>n.attrs?.bindtap==='recoverEmployee').length,1);
 h.page.openRegister=()=>h.page.setData({registerForm:{}});
 h.page.reimburseEmployee({currentTarget:{dataset:{id:ids[1]}}});
 assert.equal(h.page.data.registerForm.payableId,ids[1]);assert.equal(h.page.data.registerForm.amount,'60.00');
 h.api.idemKey=()=> 'original-recovery';
 h.page.recoverEmployee({currentTarget:{dataset:{id:ids[2]}}});
 assert.equal(h.page.data.wbForm.payableId,ids[2]);assert.equal(h.page.data.wbForm.amount,'15.00');
});

for(const transition of ['book','company','post'])test(`employee balances cannot return from an older ${transition} request`,async()=>{
 const h=refreshHarness();h.page.data.view='book';h.page.options.bookScope='project:11';h.page.onShow();await tick();attachReviewWorkbench(h);
 const first=employeeFacts[0],second=employeeFacts[4],books=[{scope:'project:11',name:'项目A'},{scope:'project:22',name:'项目B'}];
 let facts=[first,second];
 h.http.get=async url=>url.endsWith('/ledger')?employeeLedger('project:11',[first.payable_id]):url.endsWith('/books')?books:url.endsWith('/reimbursements')?structuredClone(facts):[];
 await h.page.loadWorkbench();await h.page.loadBookLedger();
 assert.deepEqual(Array.from(h.page.data.bookEmployeeRows,r=>r.id),[first.payable_id]);
 const pending=[];
 h.http.get=(url,args)=>url.endsWith('/ledger')?new Promise(resolve=>pending.push({scope:args.scope,resolve})):Promise.resolve(url.endsWith('/books')?books:url.endsWith('/reimbursements')?structuredClone(facts):[]);
 const old=h.page.loadBookLedger();
 h.page.options.bookScope='project:22';
 if(transition==='company'){h.state.post.orgId='org-2';h.state.tenant='tenant-2';h.state.session++;}
 if(transition==='post'){h.state.post.postId='post-2';h.state.post.roleCode='finance-lead';}
 const next=h.page.loadBookLedger();assert.equal(h.page.data.bookEmployeeRows.length,0);
 facts=[second];await h.page.loadWorkbench();pending[1].resolve(employeeLedger('project:22',[second.payable_id]));await next;
 pending[0].resolve(employeeLedger('project:11',[first.payable_id]));await old;
 assert.equal(h.page.data.bookScope,'project:22');
 assert.deepEqual(Array.from(h.page.data.bookEmployeeRows,r=>r.id),[second.payable_id]);
 assert.equal(h.page.data.bookEmployeeRows[0].remaining,8000);
});

test('employee balances fail closed when the backend omits complete scoped IDs',async()=>{
 const h=refreshHarness();h.page.data.view='book';h.page.data.bookFlowTab='employee';h.page.options.bookScope='project:11';h.page.onShow();await tick();attachReviewWorkbench(h);
 const first=employeeFacts[0],books=[{scope:'project:11',name:'兼容账本'}];
 const entry={id:first.origin_payment_id,type:'ADVANCE',date:'2026-11-27',amount_cents:10000,name:'原垫付',status:'已核实'};
 let ledger=employeeLedger('project:11',undefined,[entry]);delete ledger.reimbursementIds;
 h.http.get=async url=>url.endsWith('/ledger')?ledger:url.endsWith('/books')?books:url.endsWith('/reimbursements')?structuredClone(employeeFacts):[];
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children)]);
 const renderBook=()=>flat(render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),h.page.data));
 const hasText=value=>renderBook().map(n=>n.text||'').join('').includes(value);
 const findRetry=()=>renderBook().find(n=>n.tag==='button'&&n.attrs.bindtap==='loadBookLedger'&&n.children.some(child=>child.text==='重试'));
 await h.page.loadWorkbench();await h.page.loadBookLedger();
 assert.deepEqual(Array.from(h.page.data.bookEmployeeRows,r=>r.id),[]);
 assert.equal(h.page.data.bookResult.employeeScopeIncomplete,true);
 assert(hasText('员工往来未读全，暂不展示'),'old backend must never present a partial advance list as complete');
 assert(!hasText('暂无可显示的近期员工往来')&&!hasText('暂无员工往来'),'an incomplete response must not look like a confirmed empty balance');
 const retry=findRetry();assert(retry,'show a real retry button when the complete scope is unavailable');
 ledger=employeeLedger('project:11',[],[entry]);
 await h.page[retry.attrs.bindtap]();assert.equal(h.page.data.bookEmployeeRows.length,0);
 assert.equal(h.page.data.bookResult.employeeScopeIncomplete,false);
 assert(!hasText('员工往来未读全'));assert(!findRetry());
 assert(hasText('暂无员工往来'));
});

for(const scenario of ['slow','failure','partial'])test(`project employee balances never report empty before scoped details are ready (${scenario})`, async()=>{
 const h=refreshHarness();h.page.data.view='book';h.page.data.bookFlowTab='employee';h.page.options.bookScope='project:11';h.page.onShow();await tick();attachReviewWorkbench(h);
 const facts=employeeFacts.slice(0,2), ids=facts.map(r=>r.payable_id),books=[{scope:'project:11',name:'项目A'}];
 let resolveDetails, detailCalls=0, ledgerCalls=0;
 h.http.get=async (url)=>{
  if(url.endsWith('/ledger')){ledgerCalls++;return employeeLedger('project:11',ids);}
  if(url.endsWith('/books'))return books;
  if(!url.endsWith('/reimbursements'))return [];
  if(++detailCalls>1)return structuredClone(facts);
  if(scenario==='failure')throw Error('weak network');
  if(scenario==='partial')return structuredClone(facts.slice(0,1));
  return new Promise(resolve=>{resolveDetails=resolve;});
 };
 const loading=h.page.loadWorkbench();await h.page.loadBookLedger();
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children)]), redraw=()=>flat(render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),h.page.data));
 const hasText=value=>redraw().map(n=>n.text||'').join('').includes(value);
 assert(!hasText('暂无员工往来'),'a nonempty scope cannot be treated as no balances');
 assert.equal(h.page.data.bookEmployeeRows.length,0,'do not present a partial list as complete');
 if(scenario==='slow'){
  assert(hasText('正在读取员工往来'));
  assert(!redraw().some(n=>n.attrs?.bindtap==='retryBookEmployees'));
  resolveDetails(structuredClone(facts));await loading;
 }else{
  await loading;
  assert(hasText('员工往来明细暂未读全'));
  const retry=redraw().find(n=>n.tag==='button'&&n.attrs.bindtap==='retryBookEmployees');assert(retry);
  await h.page[retry.attrs.bindtap]();
  assert.equal(detailCalls,2);assert.equal(ledgerCalls,2);
 }
 assert.deepEqual(Array.from(h.page.data.bookEmployeeRows,r=>r.id),ids);
 assert(!hasText('暂无员工往来')&&!hasText('员工往来明细暂未读全'));
});

test('finance desk foreground loop catches new work and drops the pre-hide/pre-mutation snapshot', async()=>{
 const active=new Set();
 const timers={setInterval(run,ms){const timer={run,ms};active.add(timer);return timer;},clearInterval(timer){active.delete(timer);}};
 const {page,state}=refreshHarness(0,{},timers);
 const queue=[];
 state.listTodos=()=>new Promise((resolve,reject)=>queue.push({resolve,reject}));
 const item={key:'fr-fin-workbench:receivable:9007199254740999',title:'第二期',status:'逾期收款待核对',amountCents:40800000,actionable:true,appPath:'/pages/admin/finance-desk/index?view=flows&tab=receivables&homeStage=9007199254740999'};
 const reply=(items,failedDomains=[])=>({items,actionableCount:items.length,failedDomains});
 page.onLoad({view:'desk'});page.onShow();await tick();
 assert.equal(queue.length,1);assert.equal(page.data.financeTodoState.loading,true);
 page.onHide();assert.equal(active.size,0);
 page.onShow();await tick();assert.equal(queue.length,2);
 queue[1].resolve(reply([item]));await tick();
 queue[0].resolve(reply([]));await tick();
 assert.equal(page.data.deskHome.tasks[0].url,item.appPath);
 assert.equal(page.data.deskHome.tasks[0].status,item.status);
 const scheduled=[...active].filter(t=>t.ms===30000);assert.ok(scheduled.length);
 // Both the ledger and todo fallback loops use 30s; run the active 30s timers so
 // this test remains deterministic regardless of Set insertion order.
 scheduled.forEach(timer=>timer.run());await tick();assert.equal(queue.length,3);
 page.refreshFinanceTasks();await tick();assert.equal(queue.length,4);
 queue[3].resolve(reply([]));await tick();
 queue[2].resolve(reply([item]));await tick();
 assert.equal(page.data.financeTodoState.empty,true);
 page.onUnload();assert.equal(active.size,0);
});

test('partial, failed and still-loading finance task lists never render a cleared empty state', async()=>{
 const {page,state}=refreshHarness(0);
 const queue=[];
 state.listTodos=()=>new Promise((resolve,reject)=>queue.push({resolve,reject}));
 page.onLoad({view:'tasks'});page.onShow();await tick();
 const financeDir='miniprogram/pages/admin/finance-desk/';
 const flatten=tree=>tree.flatMap(n=>n.tag==='#text'?[n.text]:flatten(n.children));
 const content=name=>flatten(render(financeDir+name,{...page.data,journeyResult:null,workbenchReady:true})).join('');
 assert.match(content('index.wxml'),/待办加载中/);
 assert.doesNotMatch(content('index.wxml'),/今日暂无待办/);
 assert.doesNotMatch(content('journey.wxml'),/暂无待办事项/);
 queue[0].resolve({items:[],actionableCount:0,failedDomains:['fr-fin-workbench']});await tick();
 assert.match(content('index.wxml'),/部分待办暂时无法加载/);
 assert.match(content('journey.wxml'),/部分待办暂时无法加载/);
 assert.doesNotMatch(content('journey.wxml'),/暂无待办事项/);
 page.refreshFinanceTasks();await tick();queue[1].resolve({items:[],actionableCount:0,failedDomains:[]});await tick();
 assert.match(content('index.wxml'),/今日暂无待办/);
 assert.match(content('journey.wxml'),/暂无待办事项/);
 page.refreshFinanceTasks();await tick();queue[2].reject(Error('网络失败'));await tick();
 assert.match(content('index.wxml'),/网络失败/);
 assert.doesNotMatch(content('index.wxml'),/今日暂无待办/);
 assert.doesNotMatch(content('journey.wxml'),/暂无待办事项/);
 page.refreshFinanceTasks();await tick();queue[3].resolve({items:[{title:'缺失原单键',actionable:false}],actionableCount:0,failedDomains:[]});await tick();
 assert.match(content('index.wxml'),/部分待办数据异常/);
 assert.doesNotMatch(content('journey.wxml'),/暂无待办事项/);
 page.onUnload();
});

test('opening a bank reminder focuses its exact long ID and proposes but does not claim the matching receipts',async()=>{
 const {page,state}=refreshHarness(0);
 const id='9007199254740999', other='9007199254740998';
 state.bankFlows=[{id,bankRef:'测试-无候选',status:'待匹配',amountCents:900},
  {id:other,bankRef:'测试-有候选',status:'待匹配',amountCents:800,companyId:'74',tenantId:'7'}];
 state.pendingReceipts=[
  {id:'11',name:'合规本店',amountCents:800,status:'待登记',companyId:'74',tenantId:'7'},
  {id:'12',name:'设计款',amountCents:800,status:'待登记',sourceType:'design'},
  {id:'13',name:'已登记',amountCents:800,status:'已登记'},
  {id:'14',name:'已删除',amountCents:800,status:'待登记',deleted:true},
  {id:'15',name:'外门店',amountCents:800,status:'待登记',companyId:'75',tenantId:'7'},
  {id:'16',name:'外租户',amountCents:800,status:'待登记',companyId:'74',tenantId:'8'}];
 state.post.orgType='store';
 page.onLoad({view:'flows',tab:'ledger',bankFlowId:id});
 page.onShow();await tick();
 assert.equal(page.data.flowTab,'receivables');
 assert.equal(page.data.bankFlowId,id);
 assert.equal(page.bankReceiptOptions(id).length,0);
 assert.equal(page.bankReceiptOptions(other)[0].id,'11');
 assert.equal(page.bankReceiptOptions(other).length,1);
 assert.equal(Object.keys(page.data.bankReceiptIds).length,0);
 const flattened=tree=>tree.flatMap(n=>n.tag==='#text'?[n.text]:flattened(n.children)).join('');
 const vars={...page.data,journeyResult:null,workbenchReady:true};
 const card=flattened(render('miniprogram/pages/admin/finance-desk/journey.wxml',vars));
 assert.match(card,/测试-无候选/);assert.match(card,/请核对流水来源/);assert.doesNotMatch(card,/测试-有候选/);
 page.dismissBankFocus();assert.equal(page.data.bankFlowId,'');
 const previousWx=global.wx;global.wx={showToast(){}};
 try{require('../miniprogram/pages/admin/finance-desk/platform-actions')(page,{},PF);}finally{global.wx=previousWx;}
 const pick=index=>page.bankPick({currentTarget:{dataset:{flowId:other,hasPlaceholder:'1'}},detail:{value:index}});
 pick(0);assert.equal(page.data.bankReceiptIds[other],'');
 pick(1);assert.equal(page.data.bankReceiptIds[other],'11');
 pick(0);assert.equal(page.data.bankReceiptIds[other],'');
 page.onUnload();
});

test('P-LAYOUT 财务首页与账本更新位不挤动下方卡片；闲置时无空白重试按钮', () => {
  const base=path.resolve('miniprogram/pages/admin/finance-desk');
  const {render}=require('./role-page-runtime.cjs');
  const flat = nodes=>nodes.flatMap(n=>[n,...flat(n.children)]);
  const file=path.join(base,'index.wxml');
  for(const view of ['desk','projects']) for(const status of ['loading','ready','retry']){
    const busy=status==='loading', error=status==='retry'?'失败':'';
    const nodes=flat(render(file,{view,ready:true,platformApiMode:true,journeyEnabled:false,wbForm:null,keyword:"",bookListTab:"all",financeProjectReady:!busy,financeListedCount:0,financeProjectTotal:0,
      financeProjectLoading:busy,financeProjectError:error,financeProjects:[],financeRefreshing:busy,
      deskHome:{title:'测试',hq:true,metrics:[],focus:[],shortcuts:[],tasks:[]},platformTodos:{},
      platformFinance:{status:busy?'loading':'ready',message:error,refundCorrections:[]}}));
    assert.ok(nodes.some(n=>n.attrs?.class==='fin-refresh-slot'),view+' '+status);
    assert.equal(nodes.some(n=>n.attrs?.class==='fin-refresh-status'&&n.attrs.bindtap),status==='retry');
    if(busy)assert.ok(!nodes.some(n=>String(n.text||'').includes('暂无在办事项')));
  }
});

test('batch2: 新旧报销页慢请求或失败不报空，成功空态才显示；刷新与首卡计数同槽', () => {
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
 const words=nodes=>flat(nodes).map(n=>n.text||'').join('');
 const file=path.resolve('miniprogram/pages/admin/finance-desk/index.wxml');
 const base={view:'reimbursements',title:'报销办理',ready:true,platformApiMode:true,projectLedgerReadOnly:false,sourceReturn:false,
  bankConfirmRetry:false,journeyResult:null,journeyDeclaration:null,designReceiptForm:null,wbForm:null,registerType:'',
  ledgerFundsForm:null,ledgerSplit:null,ledgerCategoryOpen:false,ledgerSpending:false,workbenchError:'',
  workbenchReady:false,bookEmployeeFactsLoading:false,journeyReimbursements:[],journeyReimbursementCounts:[],reimbursementRows:[]};
 const {reimbursementPanel}=require('../miniprogram/pages/admin/finance-desk/finance-queue-view');
 for (const journeyEnabled of [false,true]) {
  const draw=extra=>render(file,{...base,journeyEnabled,...extra,
   reimbursementPanel:extra.workbenchReady&&!extra.bookEmployeeFactsLoading?reimbursementPanel([]):null});
  for(const extra of [{workbenchReady:false,bookEmployeeFactsLoading:false},{workbenchReady:true,bookEmployeeFactsLoading:true}]){
   const out=words(draw(extra));
   assert.doesNotMatch(out,/暂无员工(?:报销事项|垫付记录)/);
   assert.match(out,/正在读取报销|更新中/);
  }
  const failed=draw({workbenchReady:false,workbenchError:'弱网暂未读到报销'});
  assert.match(words(failed),/弱网暂未读到报销/);
  assert.doesNotMatch(words(failed),/暂无员工(?:报销事项|垫付记录)/);
  assert.ok(flat(failed).some(n=>['bindtap','bind:tap'].some(k=>n.attrs?.[k]==='loadWorkbench')));
  assert.match(words(draw({workbenchReady:true})),/暂无员工(?:报销事项|垫付记录)/);
 }
 const pending={id:'12000001',payer_name:'验收同事',projectName:'验收项目',stage:'差旅费报销',
   pay_date:'2026-12-16',remaining:120000,eligible_cents:120000,reimbursed_cents:0,eligibleText:'1,200.00',remainingText:'1,200.00',paidText:'0.00',state:'待报销'};
 const state={...base,journeyEnabled:true,workbenchReady:true,journeyReimbursements:[pending],reimbursementPanel:reimbursementPanel([pending])};
 const css=fs.readFileSync('miniprogram/pages/admin/finance-desk/index.wxss','utf8');
 assert.match(css,/\.fin-content\.reimbursement-content\s*\{[^}]*padding-top:\s*10rpx/);
 assert.match(css,/\.reimbursement-toolbar\s*\{[^}]*min-height:\s*34rpx/);
 for(const loading of [false,true]){
  const out=flat(render(file,{...state,bookEmployeeFactsLoading:loading}));
  const toolbar=out.find(n=>String(n.attrs?.class||'').split(/\s+/).includes('reimbursement-toolbar'));
  assert.ok(toolbar);
  assert.match(words([toolbar]),/共 1 笔/);
  assert.equal(/更新中/.test(words([toolbar])),loading);
  const button=out.find(n=>n.attrs?.bindtap==='reimburseEmployee');
  assert.equal(button?.attrs?.['data-id'],pending.id,'刷新不更改卡片的原单');
  assert.ok(out.find(n=>n.tag==='brand-header'&&n.attrs.title==='报销办理'));
 }
});

test('batch2: 小程序门店财务首次进我的在真实身份写入前只见中性占位，同岗回切不重新清屏', () => {
 const h=refreshHarness(0),p=h.page;
 h.state.post={...h.state.post,orgType:'store',orgName:'验收门店',permissions:['franchise:fin:register']};
 p.setData({view:'desk',ready:true,journeyEnabled:true,financeKeyboardOpen:false,designReceiptForm:null,loggedIn:true,name:'旧组织姓名',identityRole:'旧岗位'});
 const file=path.resolve('miniprogram/pages/admin/finance-desk/index.wxml');
 const all=nodes=>nodes.flatMap(n=>[n,...all(n.children||[])]);
 const snaps=[], original=p.setData.bind(p);
 p.setData=(patch,done)=>{original(patch,done);if(p.data.view==='profile'){
  const nodes=all(render(file,p.data)),t=nodes.map(n=>n.text||'').join('');
  snaps.push({t,nav:nodes.find(n=>n.tag==='workspace-nav')?.attrs?.['active-index']});
 }};
 h.state.profileController={onShow(){this.setData({loggedIn:true,identityRole:'财务专员',name:'真实验收身份'});},onHide(){},onUnload(){}};
 assert.equal(p.switchWorkspaceTab({key:'profile'}),true);
 assert.match(snaps[0].t,/正在确认个人资料/);
 assert.doesNotMatch(snaps[0].t,/欢迎来到众墅之家|旧组织姓名|旧岗位/);
 assert.equal(snaps[0].nav,4);
 assert.match(snaps.at(-1).t,/真实验收身份/);
 const previous=snaps.length;
 p.showFinanceProfile();
 assert.ok(snaps.slice(previous).every(s=>!/正在确认个人资料|旧组织姓名/.test(s.t)));
});

test('batch2: 总部财务确有旧账本入口，只有可对应的栏位才高亮',()=>{
 const file=path.resolve('miniprogram/pages/admin/finance-desk/index.wxml');
 const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);
 const base={ready:true,journeyEnabled:false,financeKeyboardOpen:false,journeyDeclaration:null,platformApiMode:true,
  wbForm:null,registerType:'',ledgerFundsForm:null,ledgerSplit:null,ledgerCategoryOpen:false,journeyResult:null,
  designReceiptForm:null,headquartersFinanceTabs:true};
 const index=(view,flowTab,override={})=>flatten(render(file,{...base,view,flowTab,...override})).find(n=>n.tag==='workspace-nav').attrs['active-index'];
 assert.equal(index('desk','ledger'),21);
 assert.equal(index('flows','ledger'),22);
 assert.equal(index('flows','payables'),-1,'总部应付原页不伪装成账本入口');
 assert.equal(index('project','ledger'),-1);
 assert.equal(index('profile','ledger'),4);
 assert.equal(index('desk','ledger',{headquartersFinanceTabs:false}),16);
 assert.equal(index('projects','ledger',{headquartersFinanceTabs:false}),17);
});

test('batch2: 走实际财务页面加载，弱网有原单状态而不是假空或重复报销',async()=>{
 const h=receivableHarness(),page=h.page;
 page.onLoad({view:'reimbursements'});
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
 const screen=()=>flat(render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),page.data));
 const textOf=nodes=>nodes.map(n=>n.text||'').join('');
 const orig=h.http.get, replies=[];
 h.http.get=url=>url.endsWith('/reimbursements')?new Promise((resolve,reject)=>replies.push({resolve,reject})):orig(url);
 const jobs=[],workbench=page.loadWorkbench;
 page.loadWorkbench=function(...args){const result=workbench.apply(this,args);jobs.push(result);return result;};
 page.onShow();await tick();
 const first=jobs[0];
 assert.equal(replies.length,1);
 assert.match(textOf(screen()),/正在读取报销事项/);
 assert.doesNotMatch(textOf(screen()),/暂无员工报销事项/);
 replies[0].reject(Error('隔离弱网'));
 await first;
 assert.match(textOf(screen()),/隔离弱网/);
 assert.doesNotMatch(textOf(screen()),/暂无员工报销事项/);
 const second=page.loadWorkbench();
 assert.match(textOf(screen()),/正在读取报销事项/);
 const id='9007199254740997';
 replies[1].resolve([{payable_id:id,payer_name:'验收同事',stage:'差旅费报销',eligible_cents:120000,reimbursed_cents:0,recovered_cents:0,pay_date:'2026-12-16'}]);
 await second;
 const nodes=screen();
 assert.equal(nodes.find(n=>n.attrs?.bindtap==='reimburseEmployee')?.attrs?.['data-id'],id);
 assert.match(textOf(nodes),/¥1,200\.00/);
 assert.match(textOf(nodes),/已报销 ¥0\.00/);
 assert.doesNotMatch(textOf(nodes),/隔离弱网|暂无员工报销事项/);
 const third=page.loadWorkbench();
 replies[2].resolve([]);await third;
 assert.match(textOf(screen()),/暂无员工报销事项/);
 page.onUnload();
});

test('batch2: 已进入岗位恢复时保留共用我的页核对入口，不覆盖为一直加载',()=>{
 const h=refreshHarness(0),p=h.page,actions=[];
 h.state.post={...h.state.post,orgType:'store',orgName:'验收新门店',permissions:['franchise:fin:register']};
 p.setData({view:'profile',ready:true,journeyEnabled:true,loggedIn:null,profileLoading:false,profileError:'新工作台打开失败，请重新进入'});
 h.state.profileController={onShow(){},open(e){actions.push(e.currentTarget.dataset.action);},logout(){actions.push('logout');}};
 p.showFinanceProfile();
 assert.equal(p.data.loggedIn,null);
 assert.equal(p.data.financeProfileIdentityPending,false);
 const input=action=>({currentTarget:{dataset:{action}}});
 p.open(input('profile'));p.open(input('retryProfileWorkspace'));
 assert.deepEqual(actions,['retryProfileWorkspace']);
 // The shared Profile only offers logout when recovery is no longer in flight.
 p.setData({profileLoading:true});p.logout();
 assert.deepEqual(actions,['retryProfileWorkspace']);
 p.setData({profileLoading:false});p.logout();
 assert.deepEqual(actions,['retryProfileWorkspace','logout']);
 // If the shared access guard enters while the placeholder is rendered, it must win immediately.
 p.setData({financeProfileIdentityPending:true});
 p.open(input('retryProfileWorkspace'));
 assert.deepEqual(actions,['retryProfileWorkspace','logout','retryProfileWorkspace']);
 const nodes=render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),p.data);
 const flat=views=>views.flatMap(node=>[node,...flat(node.children||[])]);
 assert.ok(!flat(nodes).some(node=>node.attrs?.class?.includes('finance-profile-neutral')));
});

test('batch2: 详情期间改成非财务岗位，仍把正在核验的我的交还共享页面',()=>{
 const h=refreshHarness(0),p=h.page;
 h.state.post={...h.state.post,roleCode:'sales',postId:'new-sales',orgType:'store'};
 h.state.profileController={onShow(){return 'recovery-delegated';}};
 p.setData({view:'profile',loggedIn:null});p.__profileRecovery={id:'old-finance',status:'switched'};
 assert.equal(p.onShow(),'recovery-delegated');
 assert.equal(p.data.loggedIn,null);
 assert.equal(h.requests.length,0,'撤岗核验不发旧财务读取');
});

// A04: use the store finance page, real month picker / tab handlers and WXML, with deferred reads only.
function companyMonth(month) {
 const id = month.replace('-', '');
 return { summary: { ...reviewBookResult.summary, received_cents: 0, paid_cents: 12345 }, reimbursementIds: [], entries: [
  {id:id+'1',type:'PAYMENT',name:month+' 办公付款',date:month+'-08',amount_cents:12345,status:'已核实',voucher_file_id:'123'},
  {id:id+'2',type:'PAYABLE',name:month+' 办公应付',date:month+'-01',amount_cents:12345,status:'待付款'}
 ] };
}

async function companyMonthPage(t,overrides) {
 t.mock.method(require('../miniprogram/utils/account'),'localDate',()=> '2026-11-27');
 const h=receivableHarness(overrides), {page,http,state}=h, originalGet=http.get, pending=[];
 state.stageBooks=[{scope:'company',name:'公司日常账'},{scope:'book:11',name:'前期账'}];
 http.get=(url,p)=>url.endsWith('/ledger') ? Promise.resolve(companyMonth(p.month)) : originalGet(url,p);
 h.navigate('/pages/admin/finance-desk/index?view=book&bookScope=company');
 page.onShow();t.after(()=>page.onUnload());await tick();
 assert.equal(page.data.bookMonth,'2026-11');
 assert.equal(page.data.bookEntries[0].amount,'123.45');
 assert.equal(h.reads.filter(path=>path.endsWith('/workbench/books')).length,1);
 const picker=h.buttons().find(n=>n.attrs?.bindchange==='changeLedgerMonth');
 assert.ok(picker);
 http.get=(url,p)=>{
  if(!url.endsWith('/ledger'))return originalGet(url,p);
  const request=Promise.withResolvers();
  pending.push({...request,...p});return request.promise;
 };
 const change=value=>page[picker.attrs.bindchange]({detail:{value}});
 const tab=tab=>page.changeBookFlowTab({currentTarget:{dataset:{tab}}});
 const open=key=>page.openBookEntry({currentTarget:{dataset:{key}}});
 const text=()=>h.buttons().map(n=>n.text||'').join('');
 return {...h,pending,change,tab,open,text};
}

test('A04 公司账切月加载中点费用明细不复活上月应付，断网后按新账期重试',async t=>{
 const {page,change,tab,pending,text,buttons}=await companyMonthPage(t);
 const loading=change('2026-10');
 tab('cost');
 assert.equal(page.data.bookEntries.length,0,'新月份不得显示上月应付');
 assert.doesNotMatch(text(),/2026-11 办公/);
 pending[0].reject(new Error('暂时离线'));await loading;
 tab('cash');assert.equal(page.data.bookEntries.length,0);
 assert.match(text(),/更新失败/);
 const retry=buttons().find(n=>n.attrs?.bindtap==='loadBookLedger');
 const reading=page[retry.attrs.bindtap]({type:'tap'});
 assert.equal(pending[1].month,'2026-10');
 pending[1].resolve(companyMonth('2026-10'));await reading;
 assert.match(text(),/2026-10 办公付款/);
 assert.doesNotMatch(text(),/2026-11 办公/);
});

test('A04 公司账切月时清除已打开的明细，离线时旧点击不能复活列表或详情',async t=>{
 const {page,open,change,tab,pending}=await companyMonthPage(t);
 const key=page.data.bookEntries[0].key;
 open(key);assert.equal(page.data.bookEntryDetail.amount,'123.45');
 const loading=change('2026-10');
 assert.equal(page.data.bookEntryDetail,null);
 pending[0].reject(new Error('断网'));await loading;
 tab('cash');open(key);
 assert.equal(page.data.bookEntryDetail,null);assert.equal(page.data.bookEntries.length,0);
 assert.equal(page.data.bookEntryRows.length,0);
 assert.equal(page.data.bookResult,null);
});

test('A04 公司账连切三次，迟到成功和失败都不串月，混月明细只能点开当前月',async t=>{
 const {page,open,change,tab,pending,text}=await companyMonthPage(t);
 const staleKey=page.data.bookEntries[0].key;
 const first=change('2026-10'),second=change('2026-09'),last=change('2026-10');
 assert.deepEqual(pending.map(p=>p.month),['2026-10','2026-09','2026-10']);
 const current=companyMonth('2026-10');current.entries.push(...companyMonth('2026-11').entries);
 pending[2].resolve(current);await last;
 pending[0].resolve(companyMonth('2026-08'));await first;
 pending[1].reject(new Error('旧请求失败'));await second;
 assert.equal(page.data.bookMonth,'2026-10');assert.equal(page.data.bookError,'');
 for(const selected of ['cost','cash']){
  tab(selected);assert.equal(page.data.bookEntries.length,1);assert.match(text(),/2026-10 办公/);
  open(staleKey);assert.equal(page.data.bookEntryDetail,null,'其他月份的原单不可打开');
  open(page.data.bookEntries[0].key);assert.match(page.data.bookEntryDetail.date,/^2026-10-/);
  page.closeBookEntry();
 }
});

test('A04 同页公司账切前期账再回公司账，未返回前不借用上一账本明细',async t=>{
 const {page,tab,pending}=await companyMonthPage(t);
 page.options.bookScope='book:11';const pre=page.loadBookLedger();
 assert.equal(page.data.companyLedger,null);
 page.options.bookScope='company';const company=page.loadBookLedger();
 tab('cash');assert.equal(page.data.bookEntries.length,0);
 pending[0].resolve(reviewBookResult);await pre;
 assert.equal(page.data.bookEntries.length,0);
 pending[1].resolve(companyMonth(pending[1].month));await company;
 assert.equal(page.data.bookEntries[0].name,pending[1].month+' 办公付款');
});

test('A04 换门店同时清除公司账月汇总，原门店的在途刷新和详情点击均失效',async t=>{
 const {page,state,open,pending,tab}=await companyMonthPage(t);
 const key=page.data.bookEntries[0].key;
 const quiet=page.loadBookLedger(true);
 state.post={...state.post,orgId:'org-2'};page.onShow();
 assert.equal(page.data.companyLedger,null);
 tab('cash');open(key);assert.equal(page.data.bookEntryDetail,null);
 pending[0].resolve(companyMonth('2026-11'));await quiet;
 assert.equal(page.data.bookEntries.length,0);
 pending[1].reject(new Error('新门店断网'));await tick();
 tab('cash');assert.equal(page.data.bookEntries.length,0);
});

test('A04 新月离线也不允许从收支流水、详情或资金往来再取旧月值',async t=>{
 const {page,change,open,pending,tab,text}=await companyMonthPage(t);
 const oldKey=page.data.bookEntries[0].key;
 page.setData({ledgerFundReceivable:'123.45',ledgerFundRows:[{id:'1'}],ledgerFundHistory:[{id:'1'}]});
 const read=change('2026-10');pending[0].reject(new Error('断网'));await read;
 tab('cash');open(oldKey);
 assert.doesNotMatch(text(),/2026-11 办公|123\.45/);
 assert.equal(page.data.bookEntryDetail,null);assert.equal(page.data.ledgerFundRows.length,0);
 assert.equal(page.data.ledgerFundReceivable,'');assert.equal(page.data.ledgerFundHistory.length,0);
});

test('A04 月份与门店相同的普通刷新不卸载已核实的当前列表，写后重读不用旧请求',async t=>{
 const {page,pending,text}=await companyMonthPage(t);
 const stale=page.loadBookLedger(true),refresh=page.loadBookLedger();
 assert.match(text(),/2026-11 办公付款/);
 const latest=companyMonth('2026-11');latest.entries[0].amount_cents=999;
 pending[1].resolve(latest);await refresh;
 pending[0].resolve(companyMonth('2026-11'));await stale;
 assert.equal(page.data.bookEntries[0].amount,'9.99');
});

test('A04 切换门店到 onShow 之间旧页点击不显示原门店公司账',async t=>{
 const {page,state,open,tab}=await companyMonthPage(t);
 const key=page.data.bookEntries[0].key;
 state.post={...state.post,orgId:'org-2'};
 open(key);assert.equal(page.data.bookEntryDetail,null);
 tab('cash');assert.equal(page.data.bookEntries.length,0);
});

test('A04 当前月明细不被同号但账期或归属不同的工作台流水覆盖',async t=>{
 const {page,open}=await companyMonthPage(t);
 const row=page.data.bookEntries[0];
 for(const change of [{date:'2026-10-08'},{scope:'book:11'}]){
  page.__journeyCash=[{...row,scope:'company',...change,amount:'999.00',name:'旧流水'}];
  open(row.key);
  assert.equal(page.data.bookEntryDetail.date,row.date);
  assert.equal(page.data.bookEntryDetail.amount,row.amount);
  page.closeBookEntry();
 }
});

test('A04 旧月明细的凭据票据迟到不再触发下载',async t=>{
 const downloads=[];
 const {page,http,open,change,pending}=await companyMonthPage(t,{
  '../../../utils/b-asset-download':{downloadTicketFile:async args=>{downloads.push(args.downloadUrl);throw Error('不应该下载');}}
 });
 const ticket=Promise.withResolvers();
 http.post=()=>ticket.promise;
 open(page.data.bookEntries[0].key);const opening=page.openBookVoucher();
 const read=change('2026-10');
 ticket.resolve({downloadUrl:'fixture-old'});await opening;
 pending[0].resolve(companyMonth('2026-10'));await read;
 assert.deepEqual(downloads,[]);
});

test('A04 同月快速重复确认只读一次，切回应按新请求更新',async t=>{
 const {change,pending}=await companyMonthPage(t);
 const original=change('2026-10');change('2026-10');
 assert.equal(pending.length,1);
 pending[0].resolve(companyMonth('2026-10'));await original;
});

test('A04 当前请求如带回另一账本的同月原单，保持可重试而不显示',async t=>{
 const {page,change,pending,text}=await companyMonthPage(t);
 const read=change('2026-10');
 pending[0].resolve({...companyMonth('2026-10'),scope:'book:11'});await read;
 assert.equal(page.data.bookEntries.length,0);assert.equal(page.data.bookResult,null);
 assert.match(text(),/更新失败/);
});

test('A04 切月后又回原月，前一轮的资金往来不能趁新账本未返回写入',async t=>{
 const {page,change,pending}=await companyMonthPage(t);
 const funds=Promise.withResolvers();
 t.mock.method(require('../miniprogram/api/http'),'get',()=>funds.promise);
 page.setData({'bookResult.ledgerBusinessVersion':1});
 const previous=page.loadLedgerFunds();
 const away=change('2026-10'),back=change('2026-11');
 funds.resolve({openItems:[],entries:[{id:'11',kind:'TRANSFER',amountCents:12345,businessDate:'2026-11-08'}]});
 await previous;
 assert.equal(page.data.ledgerFundHistory.length,0);
 pending[0].resolve(companyMonth('2026-10'));pending[1].resolve(companyMonth('2026-11'));
 await Promise.all([away,back]);
 assert.equal(page.data.ledgerFundHistory.length,0);
});
