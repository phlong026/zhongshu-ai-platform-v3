const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');

test('客户更多按服务端状态显示流失、暂缓或恢复；取消和切岗不会修改客户',async()=>{
 const CRM=require('../miniprogram/utils/platform-crm');
 const mod={exports:{}},urls=[];let menu,session=1,reads=0;
 const wx={showActionSheet:options=>{menu=options;},navigateTo:({url})=>urls.push(url),showToast:()=>{}};
 vm.runInNewContext(fs.readFileSync('miniprogram/utils/sales-customers-page.js','utf8'),{module:mod,require:id=>id.endsWith('platform-crm')?CRM:id==='./page-navigation'?{open:url=>urls.push(url)}:{},wx});
 const p=mod.exports(), row=CRM.customerRow({id:'39',name:'陈先生'},{canWrite:true});
 p.setData=values=>Object.assign(p.data,values);p.data.visibleCustomers=[row];p.__postKey='sales';p.__http={sessionGeneration:()=>session};
 let flow={customerId:'39',status:'ACTIVE',canChangeStatus:true};
 p.__crmApi={customers:{workflow:async id=>{assert.equal(id,'39');reads++;return flow;}}};
 const click=()=>p.customerActions({currentTarget:{dataset:{id:row.id}}});
 await click();assert.deepEqual(Array.from(menu.itemList),['查看客户资料','暂缓跟进','标记流失']);menu.complete();
 assert.deepEqual(urls,[]);
 await click();menu.success({tapIndex:2});menu.complete();assert.deepEqual(urls,[row.flowUrl+'&status=lost']);
 flow={...flow,status:'LOST'};await click();assert.deepEqual(Array.from(menu.itemList),['查看客户资料','恢复跟进']);menu.success({tapIndex:1});menu.complete();
 assert.equal(urls.at(-1),row.flowUrl+'&status=resume');
 flow={...flow,status:'PAUSED'};await click();session++;menu.success({tapIndex:1});menu.complete();assert.equal(urls.length,2);
 flow={...flow,canChangeStatus:false};await click();assert.deepEqual(Array.from(menu.itemList),['查看客户资料']);menu.complete();
 const previousReads=reads;p.data.visibleCustomers=[{...row,canFollow:false}];await click();assert.equal(reads,previousReads);assert.deepEqual(Array.from(menu.itemList),['查看客户资料']);
});
function model(){const module={exports:{}};vm.runInNewContext(fs.readFileSync('miniprogram/utils/home-metrics.js','utf8'),{module,require:p=>p==='../api/http'?{}:{localDate:()=> '2026-11-18'}});return module.exports;}
test('金额以分计算，万元显示不丢原始明细金额，负净额保留负号',()=>{const h=model();assert.equal(h.money(18420000).value,'18.42');assert.equal(h.money(-9380000).value,'-9.38');assert.equal(h.money(12345,false).value,'123.45');assert.equal(h.money(null).value,'0');assert.equal(h.metric('net',null,'finance').value,'—');});
test('经营首页逾期金额按精确分值展示，未知字段不伪造零',()=>{
 const h=model(),large='9007199254740993',raw={total:2,centsExact:'9007199254741094',overdueCentsExact:large,overdue_cents:Number(large)};
 let v=h.view('owner',{metrics:{receivable:raw,dueReceipt:raw}}).metrics;
 assert.equal(v.dueReceipt.caption,'其中逾期 90,071,992,547,409.93元');
 assert.match(v.receivable.caption,/逾期 90,071,992,547,409\.93元$/);
 for(const bad of [undefined,null,'',true,' ',1.25,Number(large)]){
  v=h.view('finance',{metrics:{dueReceipt:{total:1,cents:100,overdue_cents:bad}}}).metrics;
  assert.equal(v.dueReceipt.caption,'其中逾期 —');
  assert.equal(h.metric('received',{total:1,cents:bad},'finance').known,false);
 }
 for(const count of [true,' ',null,-1,1.5])assert.equal(h.metric('received',{total:count,cents:0},'finance').known,false);
 assert.equal(h.metric('received',{total:0,centsExact:'0'},'finance').known,true);
 assert.equal(h.money('9007199254740991',false).value,'90,071,992,547,409.91');
 assert.equal(h.view('owner',{metrics:{dueReceipt:{total:1,cents:100,overdue_cents:0}}}).metrics.dueReceipt.caption,'其中逾期 0元');
});
test('退款和待报销按金额展示，工程到期未收按项目数展示',()=>{const h=model(),r={total:2,cents:240000};assert.equal(h.metric('reimbursements',r,'finance').value,'2,400');assert.equal(h.metric('projectDue',r,'engineering').value,'2');});
test('日期支持后端毫秒与LocalDate数组，不出现NaN逾期天数',()=>{const h=model(),r={total:1,cents:0};for(const first_date of [Date.parse('2026-11-15T00:00:00+08:00'),[2026,11,15],'2026-11-15'])assert.equal(h.metric('overdueNodes',{...r,first_date},'engineering').caption,'最长3天');});
test('岗位、月份、指标保留到详情URL；源单路由保留不透明大ID',()=>{const h=model(),id='9223372036854775807';assert.equal(h.detailUrl('business','signed','2026-10'),'/pages/home-metrics/index?role=business&metric=signed&period=2026-10');assert.ok(require('../miniprogram/utils/home-source-url')({source_type:'node',source_id:id,project_id:'12'},'engineering').includes('nodeId='+id));assert.ok(require('../miniprogram/utils/home-source-url')({source_type:'payment',source_id:id},'finance').includes('messageObject='+id));assert.ok(require('../miniprogram/utils/home-source-url')({source_type:'declaration',source_id:id},'finance').includes('messageType=sale_collection_declaration'));});
test('首页换月与换岗的迟到响应不能覆盖当前指标',async()=>{const h=model(),pending=[],http={sessionGeneration:()=>1,token:()=>true},auth={currentApiPost:()=>({postId:'p1'})};let definition;vm.runInNewContext(fs.readFileSync('miniprogram/components/home-overview/index.js','utf8'),{Component:d=>definition=d,require:p=>p.includes('home-metrics')?{...h,load:()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))}:p.endsWith('/http')?http:auth});const page={properties:{role:'business'},data:{month:'2026-11'},__attached:true,setData(p){Object.assign(this.data,p);}};Object.assign(page,definition.methods);const first=page.load();page.data.month='2026-10';const second=page.load();pending[1].resolve({metrics:{signed:{total:1,cents:12000000}}});await second;pending[0].resolve({metrics:{signed:{total:99,cents:99000000}}});await first;assert.equal(page.data.board.metrics.signed.value,'12');const third=page.load();auth.currentApiPost=()=>({postId:'p2'});pending[2].resolve({metrics:{signed:{total:1,cents:88000000}}});await third;assert.equal(page.data.board.metrics.signed.value,'—');});

test('材料和待接收入口定位原供货事项与接收办理',()=>{const h=model();assert.equal(require('../miniprogram/utils/home-source-url')({source_type:'material',source_id:'23',project_id:'12'},'engineering'),'/pages/build/record/index?id=12&view=material&homeSupply=23');assert.ok(require('../miniprogram/utils/home-source-url')({source_type:'handover',source_id:'45',customer_id:'6'},'engineering').endsWith('view=receive'));});
test('旧工作台入口选中客户后打开设计与报价文件',()=>{let mod={exports:{}},urls=[];vm.runInNewContext(fs.readFileSync('miniprogram/utils/sales-customers-page.js','utf8'),{module:mod,require:()=>({}),wx:{navigateTo:o=>urls.push(o.url)}});const p=mod.exports();p.setData=function(v){Object.assign(this.data,v);};p.data.customers=[{id:'7'}];p.data.canRegister=true;const e={currentTarget:{dataset:{id:'7'}}};p.onLoad({intent:'entrust'});p.open(e);assert.equal(urls.pop(),'/pages/customer-flow/index?customerId=7&step=QUOTATION');p.onLoad({});p.open(e);assert.equal(urls.pop(),'/pages/workflow/index?view=customer&id=7');});

test('home opens start registration and the original tail installment',()=>{
 const route=require('../miniprogram/utils/home-source-url');
 const start=route({project_id:'7',source_type:'node',milestone:'START',source_id:'200'},'engineering','nextNodes','2026-11','engineer');
 assert.match(start,/id=7&view=start$/);
 const legacyStart={project_id:'7',source_type:'project-receivable',stage_code:'START',stage_id:'79'};
 const legacyTopping={project_id:'7',source_type:'project-receivable',stage_code:'TOPPING',stage_id:'80'};
 assert.match(route(legacyStart,'owner','receivable','2026-11','boss'),/view=collection&stage=start&installmentId=79$/);
 assert.match(route(legacyTopping,'owner','receivable','2026-11','boss'),/view=collection&stage=topping&installmentId=80$/);
 const row={project_id:'7',source_type:'project-receivable',stage_code:'tail',stage_id:'81'};
 assert.match(route(row,'owner','projectDue','2026-11','boss'),/view=collection&stage=tail&installmentId=81$/);
 assert.match(route(row,'finance','projectDue','2026-11','finance'),/homeStage=81&projectId=7$/);
 assert.equal(route(row,'finance','projectDue','2026-11','finance',true),'/pages/build/record/index?id=7&view=payments');
 assert.equal(route({...row,agreement_term_id:'91'},'finance','projectDue','2026-11','finance'),'/pages/build/record/index?id=7&view=payments');
});

test('财务明细跳转保留原工程与期次版本，未关联工程的旧合同不附加项目',()=>{
 const route=require('../miniprogram/utils/home-source-url');
 const project='9223372036854775807',stage='9223372036854775806';
 const base='/pages/admin/finance-desk/index?view=flows&tab=receivables&homeStage='+stage;
 const row={source_type:'receivable',source_id:'89',id:stage,project_id:project};
 assert.equal(route(row,'finance'),base+'&projectId='+project);
 assert.equal(route({...row,plan_version:3},'finance'),base+'&projectId='+project+'&homeStageVersion=3');
 assert.equal(route({...row,project_id:null},'finance'),base);
 assert.equal(route({...row,source_type:'project-receivable',stage_code:'tail',stage_id:stage,id:project},'finance','projectDue','2026-11','finance-lead'),base+'&projectId='+project);
});

// Run the real component handlers and view mapper; only identity and API I/O are simulated.
function overviewFixture() {
 const pending = [], state = { session: 1, token: 'token', userId: 'u1', tenantId: 't1', post: { postId: 'p1', orgId: 'o1' } };
 const http = { sessionGeneration: () => state.session, token: () => state.token, currentUserId: () => state.userId, tenantId: () => state.tenantId };
 const home = { ...model(), load(role, month) { return new Promise((resolve, reject) => pending.push({ role, month, resolve, reject })); } };
 let definition;
 vm.runInNewContext(fs.readFileSync('miniprogram/components/home-overview/index.js','utf8'), {
  Component: value => { definition = value; },
  require: name => name.includes('home-metrics') ? home : name.endsWith('/http') ? http : { currentApiPost: () => state.post }
 });
 const page = { ...definition.methods, properties: { role: 'business', period: '2026-11' }, data: JSON.parse(JSON.stringify(definition.data)), __attached: true,
  setData(patch) { Object.assign(this.data, patch); }, triggerEvent() {} };
 page.data.month = '2026-11';
 return { page, definition, pending, state };
}
const overviewResult = cents => ({ metrics: { signed: { total: 1, cents } } });

test('overview attached and page show share one initial request',async()=>{
 const f=overviewFixture();
 const first=f.definition.lifetimes.attached.call(f.page);
 const second=f.definition.pageLifetimes.show.call(f.page);
 assert.equal(f.pending.length,1);
 f.pending[0].resolve(overviewResult(123400));await Promise.all([first,second]);
 assert.equal(f.page.data.board.metrics.signed.value,'1,234');
 assert.equal(f.page.data.loading,false);
});

test('same-scope overview refresh and network failure preserve visible metrics',async()=>{
 const f=overviewFixture(),first=f.page.load();f.pending[0].resolve(overviewResult(123400));await first;
 const visible=f.page.data.board,refresh=f.page.load();
 assert.equal(f.page.data.board,visible);
 assert.equal(f.page.data.loading,true);
 f.pending[1].reject({code:-1});await refresh;
 assert.equal(f.page.data.board,visible);
 assert.equal(f.page.data.loading,false);
 assert.match(f.page.data.error,/无法加载/);
 const retry=f.page.load();f.pending[2].resolve(overviewResult(222200));await retry;
 assert.equal(f.page.data.board.metrics.signed.value,'2,222');
 assert.equal(f.page.data.error,'');
});

for(const change of ['session','user','tenant','organization','post','postRole','orgType','role','month'])test('overview clears data when '+change+' changes',async()=>{
 const f=overviewFixture(),first=f.page.load();f.pending[0].resolve(overviewResult(123400));await first;
 const old=f.page.load();
 if(change==='session')f.state.session++;
 if(change==='user')f.state.userId='u2';
 if(change==='tenant')f.state.tenantId='t2';
 if(change==='organization')f.state.post={...f.state.post,orgId:'o2'};
 if(change==='post')f.state.post={...f.state.post,postId:'p2'};
 if(change==='postRole')f.state.post={...f.state.post,roleCode:'owner'};
 if(change==='orgType')f.state.post={...f.state.post,orgType:'company'};
 if(change==='role')f.page.properties.role='owner';
 if(change==='month')f.page.data.month='2026-10';
 const fresh=f.page.load();assert.equal(f.page.data.board.metrics.signed.known,false);
 f.pending[2].resolve(overviewResult(222200));await fresh;
 f.pending[1].resolve(overviewResult(999900));await old;
 assert.equal(f.page.data.board.metrics.signed.value,'2,222');
});

test('hide releases an unfinished request; show can refresh and ignores old permission failures',async()=>{
 const f=overviewFixture(),first=f.page.load();f.pending[0].resolve(overviewResult(123400));await first;
 const old=f.page.load();f.definition.pageLifetimes.hide.call(f.page);
 const next=f.definition.pageLifetimes.show.call(f.page);
 assert.equal(f.pending.length,3);
 assert.equal(f.page.data.board.metrics.signed.value,'1,234');
 f.pending[1].reject({code:403});await old;
 assert.equal(f.page.data.board.metrics.signed.value,'1,234');
 f.pending[2].resolve(overviewResult(222200));await next;
 assert.equal(f.page.data.board.metrics.signed.value,'2,222');assert.equal(f.page.data.loading,false);
});

for(const error of [{code:401},{code:403},{code:1103000002,postInvalid:true}])test('current overview authorization failure clears retained metrics: '+error.code,async()=>{
 const f=overviewFixture(),first=f.page.load();f.pending[0].resolve(overviewResult(123400));await first;
 const refresh=f.page.load();f.pending[1].reject(error);await refresh;
 assert.equal(f.page.data.board.metrics.signed.known,false);assert.equal(f.page.data.loading,false);
});

test('logout during an overview request clears the old board without accepting the response',async()=>{
 const f=overviewFixture(),first=f.page.load();f.pending[0].resolve(overviewResult(123400));await first;
 const old=f.page.load();f.state.session++;f.state.token='';f.state.post=null;
 f.pending[1].resolve(overviewResult(999900));await old;
 assert.equal(f.page.data.board.metrics.signed.known,false);assert.equal(f.page.data.loading,false);
});

test('非期间财务、工程、业务与老板保留原有可折叠状态栏',()=>{
 const file=require('path').resolve('miniprogram/components/home-overview/index.wxml');
 const css=fs.readFileSync('miniprogram/components/home-overview/index.wxss','utf8');
 const nodes=ns=>ns.flatMap(n=>[n,...nodes(n.children)]);
 for(const role of ['finance','engineering','business','owner'])for(const state of [{},{loading:true},{error:'读取失败'}]){
  const board=model().view(role);
  const status=nodes(require('./role-page-runtime.cjs').render(file,{role,board,financeSelection:null,loading:false,error:"",...state})).find(n=>n.attrs?.['aria-live']==='polite');
  assert.deepEqual(status.attrs.class.trim().split(/\s+/),state.loading||state.error?['overview-status','active']:['overview-status']);
 }
 assert.match(css,/\.overview-status\s*\{[^}]*\bheight:\s*0/);
 assert.match(css,/\.overview-status\.active\s*\{[^}]*\bheight:\s*56rpx/);
});

// Real detail/record handlers, CRM adapter, identity scope and WXML; only I/O is simulated.
function budgetFixture(name='record',options){
 const state={session:1,userId:'u1',tenantId:'t1',post:{postId:'p1',orgId:'o1',roleCode:'sales',orgType:'store'}},calls=[],pending=[],urls=[],toasts=[],guards=new Map();
 const http={token:()=>true,sessionGeneration:()=>state.session,currentUserId:()=>state.userId,tenantId:()=>state.tenantId,currentPostId:()=>state.post?.postId,
  requestGuard(domain){const sequence=(guards.get(domain)||0)+1,session=state.session;guards.set(domain,sequence);return()=>guards.get(domain)===sequence&&session===state.session;},
  get(url,params){calls.push({method:'GET',url,params});if(url==='/franchise/home/metrics/budgets')return Promise.resolve({rows:state.budgetRows||[],total:state.budgetRows?.length||0,cents:0,pageSize:20});return new Promise((resolve,reject)=>pending.push({url,resolve,reject}));},
  post(url,body,headers){calls.push({method:'POST',url,body,headers});return Promise.resolve({});}
 };
 const auth={currentApiPost:()=>state.post};
 const load=(file,require)=>{const module={exports:{}};vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,require},{filename:file});return module.exports;};
 const view=load('miniprogram/utils/receivable-read-view.js',()=>http);
 const home=load('miniprogram/utils/home-metrics.js',p=>p==='../api/http'?http:p==='./receivable-read-view'?view:{localDate:()=> '2026-11-27'});
 const scope=load('miniprogram/utils/api-scope.js',p=>p==='../api/http'?http:auth);
 const crm=load('miniprogram/api/franchise/crm.js',()=>http);
 let definition;
 vm.runInNewContext(fs.readFileSync('miniprogram/pages/home-metrics/'+name+'.js','utf8'),{Page:d=>definition=d,
  wx:{showToast:o=>toasts.push(o.title)},require:p=>{
   if(p==='./owner-display')return require('../miniprogram/pages/home-metrics/owner-display');
   if(p==='../../utils/home-source-url')return require('../miniprogram/utils/home-source-url');
   if(p.endsWith('/home-metrics'))return home;
   if(p.endsWith('/business-home-period'))return require('../miniprogram/utils/business-home-period');
   if(p.endsWith('/http'))return http;
   if(p.endsWith('/auth'))return auth;
   if(p.endsWith('/api-scope'))return scope;
   if(p.endsWith('/finance-date'))return require('../miniprogram/utils/finance-date');
   if(p.endsWith('/franchise/crm'))return crm;
   if(p.endsWith('/page-navigation'))return {open:url=>urls.push(url)};
   throw Error('Unexpected module '+p);
  }
 });
 const page={...definition,data:JSON.parse(JSON.stringify(definition.data)),setData(p){Object.assign(this.data,p);}};
 page.onLoad(options||(name==='record'?{type:'budget',customerId:'101',id:'9223372036854775806',version:'1'}:{role:'business',metric:'budgets',period:'2026-11'}));
 return {page,state,calls,pending,urls,toasts};
}
function budgetDetail(){
 const itemizedBudget={model:'ITEMIZED_V1',completeness:'COMPLETE',totalCents:1234567,pricedSubtotalCents:1234567,regionName:'武汉',inputSummary:{footprintArea:'120',roofArea:'130'},
  items:[{publicName:'主体工程',category:'BODY',amountCents:1234567,lines:[{optionLabel:'原版配置',status:'PRICED',quantity:'120',unit:'㎡',amountCents:1234567,unitPriceCents:987654}]}]};
 const original={id:'9223372036854775806',customerId:'101',kind:'BUDGET',version:1,title:'原版参考预算',width:'10',depth:'12',floors:2,area:'240',totalCents:1234567,payload:JSON.stringify({itemizedBudget}),createTime:[2026,10,1]};
 return {customer:{id:'101',name:'张先生',salesStage:'QUOTED'},schemes:[original,{...original,id:'9223372036854775807',version:2,title:'新版预算',totalCents:9999999}]};
}
const budgetRow=(id='9223372036854775806')=>({id,key:'budget:'+id,source_type:'budget',source_id:id,customer_id:'101',title:'张先生'});
const loadBudgetRow=async(fixture,row=budgetRow())=>{fixture.state.budgetRows=[row];await fixture.page.load();};
const viewNodes=(name,data)=>require('./role-page-runtime.cjs').render(require('path').resolve('miniprogram/pages/home-metrics/'+name+'.wxml'),data);
const viewText=nodes=>nodes.map(n=>(n.text||'')+viewText(n.children)).join('');
const viewControls=nodes=>nodes.flatMap(n=>[...(n.attrs?.bindtap?[n.attrs.bindtap]:[]),...viewControls(n.children)]);

test('共享指标把口径收进提示，保持月份、当前空态、金额和原单操作',async()=>{
 const note='合成统计说明：包含符合条件的原单与冲减。';
 for(const [role,key,monthly] of [['engineering','overdueNodes',false],['finance','net',true],['finance','received',true],['finance','receivable',false],['owner','paid',true],['business','customerNet',true]]){
  const f=budgetFixture('index',{role,metric:key,period:'2026-10'});
  const rows=key==='overdueNodes'?[]:[{id:'71',source_id:'71',source_type:'receipt',title:'合成事项甲',amount_cents:'123456789123456789'}];
  const loading=f.page.load();f.pending[0].resolve({rows,total:rows.length,period:'2026-10',monthly,page:1,pageSize:20,cents:'123456789123456789',note});await loading;
  const view=()=>viewNodes('index',f.page.data),closed=viewText(view());
  assert.match(closed,monthly?/2026-10/:/当前/);
  assert.doesNotMatch(closed,/合成统计说明|条对应明细|最后成功/);
  if(rows.length){assert.match(closed,/¥1,234,567,891,234,567.89/);assert.ok(viewControls(view()).includes('open'));}
  else assert.match(closed,/当前暂无此类未结事项/);
  f.page.openDefinition();assert.match(viewText(view()),/合成统计说明/);
  f.page.closeDefinition();assert.doesNotMatch(viewText(view()),/合成统计说明/);
 }
});

test('指标首载失败、快照回退、重试、换月及权限失效保留各自提示',async()=>{
 const f=budgetFixture('index',{role:'finance',metric:'net',period:'2026-10'}),page=f.page;
 const view=()=>viewText(viewNodes('index',page.data));
 const settle=async(work,value,failed=false)=>{const call=f.pending.at(-1);(failed?call.reject:call.resolve)(value);await work;};
 const data={rows:[{id:'72',title:'合成收款乙',source_type:'receipt'}],total:2,cents:9500,monthly:true,period:'2026-10',page:1,pageSize:1,note:'合成月份口径'};
 const error=Error('合成连接失败');
 await settle(page.load(),error,true);assert.match(view(),/合成连接失败/);assert.doesNotMatch(view(),/最后成功|暂无/);
 await settle(page.retry(),data);assert.match(view(),/合成收款乙/);assert.doesNotMatch(view(),/最后成功/);
 await settle(page.more(),error,true);assert.match(view(),/最后成功/);assert.doesNotMatch(view(),/显示上次数据/);
 await settle(page.retry(),{...data,rows:[{id:'73',title:'合成收款丙',source_type:'receipt'}],page:2});assert.match(view(),/合成收款乙/);assert.match(view(),/合成收款丙/);
 await settle(page.load(),error,true);assert.match(view(),/显示上次数据 · 最后成功/);assert.match(view(),/合成收款乙/);
 page.openDefinition();assert.match(view(),/合成月份口径/);
 await settle(page.retry(),{code:403,message:'合成身份无权'},true);
 assert.match(view(),/合成身份无权/);assert.doesNotMatch(view(),/合成月份口径|合成收款乙|最后成功/);
 await settle(page.retry(),data);page.openDefinition();
 await settle(page.month({detail:{value:'2026-11'}}),{...data,period:'2026-11',rows:[],total:0,note:''});
 assert.match(view(),/2026-11/);assert.match(view(),/该月份暂无对应业务记录/);
 assert.doesNotMatch(view(),/合成月份口径|最后成功|统计口径/);
});

test('budget source carries its exact opaque ID and version through modal and read-only original page',async()=>{
 const index=budgetFixture('index');await loadBudgetRow(index);
 const opened=index.page.open({currentTarget:{dataset:{key:budgetRow().key}}});
 assert.equal(index.pending[0].url,'/franchise/customers/101');index.pending[0].resolve(budgetDetail());await opened;
 assert.equal(index.page.data.selected.budget.version,1);assert.equal(index.page.data.selected.writable,false);
 index.page.openBudget();
 assert.equal(index.urls[0],'/pages/home-metrics/record?type=budget&customerId=101&id=9223372036854775806&version=1');
 const options=Object.fromEntries(new URL(index.urls[0],'https://fixture.invalid').searchParams),record=budgetFixture('record',options);
 const reading=record.page.onShow();record.pending[0].resolve(budgetDetail());await reading;
 assert.equal(record.page.data.budget.id,'9223372036854775806');assert.equal(record.page.data.budget.version,1);
 assert.equal(record.page.data.budget.total,'¥12,345.67');assert.equal(record.page.data.budget.groups[0].lines[0].amount,'¥12,345.67');
 assert(!JSON.stringify(record.page.data).includes('unitPriceCents'));
 assert.deepEqual(record.calls.map(c=>[c.method,c.url]),[['GET','/franchise/customers/101']]);
 const nodes=viewNodes('record',record.page.data),text=viewText(nodes);
 assert.match(text,/原版参考预算/);assert.match(text,/归档版本 V1/);assert.match(text,/不代表第六步「别墅报价」已完成/);
 assert(!text.includes('新版预算'));assert.equal(viewControls(nodes).length,0);
});

for(const payload of ['{}','not-json',JSON.stringify({otherBudget:{totalCents:9999999}})])test('legacy budget shows only stored original fields without another budget fallback: '+payload,async()=>{
 const f=budgetFixture(),detail=budgetDetail();detail.schemes[0].payload=payload;
 const reading=f.page.onShow();f.pending[0].resolve(detail);await reading;
 assert.equal(f.page.data.budget.total,'¥12,345.67');assert.equal(f.page.data.budget.groups.length,0);
 const text=viewText(viewNodes('record',f.page.data));assert.match(text,/10m/);assert.match(text,/240㎡/);assert.match(text,/未保存可读取的分项明细/);assert.match(text,/未记录/);
 assert.equal(f.calls.length,1);
});

test('incomplete archived budget retains frozen priced subtotal and missing quantities instead of zero or recomputation',async()=>{
 const f=budgetFixture(),detail=budgetDetail(),original=detail.schemes[0];original.totalCents=null;
 original.payload=JSON.stringify({itemizedBudget:{model:'ITEMIZED_V1',completeness:'INCOMPLETE',totalCents:null,pricedSubtotalCents:456700,missingItems:['外墙石材'],items:[
  {publicName:'外装工程',category:'EXTERIOR',amountCents:null,pricedSubtotalCents:456700,lines:[{optionLabel:'原墙面',status:'PRICED',amountCents:456700},{optionLabel:'石材',status:'MISSING_QUANTITY',amountCents:null}]}]}});
 const reading=f.page.onShow();f.pending[0].resolve(detail);await reading;
 assert.equal(f.page.data.budget.total,'未记录');assert.equal(f.page.data.budget.subtotal,'¥4,567');assert.equal(f.page.data.budget.groups[0].subtotal,'¥4,567');
 assert.equal(f.page.data.budget.groups[0].lines[1].amount,'未记录');
 const text=viewText(viewNodes('record',f.page.data));assert.match(text,/归档已计价部分/);assert.match(text,/待补量/);assert.match(text,/外墙石材/);assert(!text.includes('¥0'));
});

for(const wrong of ['source','version','customer','scheme-customer','kind'])test('budget original rejects mismatched '+wrong+' without opening latest or creating a quote',async()=>{
 const f=budgetFixture(),detail=budgetDetail();
 if(wrong==='source')f.page.options.id='999';
 if(wrong==='version')f.page.options.version='2';
 if(wrong==='customer')detail.customer.id='202';
 if(wrong==='scheme-customer')detail.schemes[0].customerId='202';
 if(wrong==='kind')detail.schemes[0].kind='PLAN';
 const reading=f.page.onShow();f.pending[0].resolve(detail);await reading;
 assert.equal(f.page.data.budget,null);assert.match(f.page.data.error,/不匹配/);assert.equal(f.calls.length,1);assert.equal(f.urls.length,0);
});

for(const version of [undefined,'','0','1.5'])test('budget original requires an explicit valid version: '+version,async()=>{
 const f=budgetFixture();f.page.options.version=version;await f.page.onShow();
 assert.equal(f.calls.length,0);assert.equal(f.page.data.budget,null);assert.match(f.page.data.error,/无效/);
});

test('customer read rejection leaves no budget content or alternate design-provider request',async()=>{
 const f=budgetFixture(),reading=f.page.onShow();f.pending[0].reject({code:1110000000,msg:'客户不存在或无权访问'});await reading;
 assert.equal(f.page.data.budget,null);assert.match(viewText(viewNodes('record',f.page.data)),/无权访问/);assert.equal(f.calls.length,1);
});

for(const condition of ['reference-only','formal-only','both','signed'])test('budget origin stays exact for '+condition,async()=>{
 const f=budgetFixture(),detail=budgetDetail();
 if(condition==='reference-only')detail.customer.salesStage='REGISTERED';
 if(condition==='formal-only')detail.schemes=[];
 if(condition==='signed')detail.customer.salesStage='SIGNED';
 const reading=f.page.onShow();f.pending[0].resolve(detail);await reading;
 if(condition==='formal-only'){assert.equal(f.page.data.budget,null);assert.match(f.page.data.error,/不匹配/);}
 else{assert.equal(f.page.data.budget.id,'9223372036854775806');assert.equal(f.page.data.budget.total,'¥12,345.67');}
 assert.deepEqual(f.calls.map(c=>c.method),['GET']);assert.equal(f.urls.length,0);
});

test('only latest unconfirmed budget offers reference confirmation; original read remains available to boss and history',async()=>{
 for(const condition of ['latest','history','confirmed','boss']){
  const f=budgetFixture('index'),detail=budgetDetail(),row=budgetRow(condition==='history'?'9223372036854775806':'9223372036854775807');
  if(condition==='confirmed')detail.schemes[1].confirmedAt=[2026,11,1];
  if(condition==='boss')f.state.post.roleCode='boss';
  await loadBudgetRow(f,row);
  const reading=f.page.open({currentTarget:{dataset:{key:row.key}}});f.pending[0].resolve(detail);await reading;
  const nodes=viewNodes('index',f.page.data),controls=viewControls(nodes);
  assert(controls.includes('openBudget'));assert.equal(controls.includes('confirmBudget'),condition==='latest');
  if(condition!=='latest'){f.page.data.note='伪造确认';await f.page.confirmBudget();assert(!f.calls.some(c=>c.method==='POST'));}
  else{
   f.page.note({detail:{value:'  11月27日电话确认本版参考范围  '}});await f.page.confirmBudget();
   const writes=f.calls.filter(c=>c.method==='POST');assert.equal(writes.length,1);assert.equal(writes[0].url,'/franchise/customers/101/budget-confirmation');
   assert.deepEqual(JSON.parse(JSON.stringify(writes[0].body)),{schemeId:row.source_id,note:'11月27日电话确认本版参考范围'});
   assert(writes[0].headers['Idempotency-Key']);assert(!f.calls.some(c=>/quotes|workflow/.test(c.url)));
  }
 }
});

for(const surface of ['index','record'])for(const change of ['hide','post','company','session'])test(surface+' ignores late budget reads after '+change,async()=>{
 const f=budgetFixture(surface);if(surface==='index')await loadBudgetRow(f);
 const reading=surface==='record'?f.page.onShow():f.page.open({currentTarget:{dataset:{key:budgetRow().key}}});
 if(change==='hide')f.page.onHide();
 if(change==='post')f.state.post.postId='p2';
 if(change==='company')f.state.post.orgId='o2';
 if(change==='session')f.state.session++;
 f.pending[0].resolve(budgetDetail());await reading;
 assert.equal(surface==='record'?f.page.data.budget:f.page.data.selected,null);assert.equal(f.urls.length,0);
});

test('financial original still uses the existing scoped original-record endpoint',async()=>{
 const f=budgetFixture('record',{role:'business',period:'2026-11',metric:'customerNet',type:'receipt',id:'999'}),reading=f.page.onShow();
 assert.equal(f.pending[0].url,'/franchise/home/metrics/customerNet/record');
 f.pending[0].resolve({id:'999',title:'合同收款',status:'VERIFIED',original_cents:123400,amount_cents:'9223372036854775807',date:'2026-11-01'});await reading;
 assert.equal(f.page.data.budget,null);assert.equal(f.page.data.row.original,'1,234');assert.match(viewText(viewNodes('record',f.page.data)),/合同收款/);
 assert.equal(f.page.data.row.metricAmount,'92,233,720,368,547,758.07');
});

test('取消材料待核实显示零余额待办且两岗位原单只读路由保留精确 ID',()=>{const h=model(),row={source_type:'payable',source_id:'9223372036854775807'},raw={total:2,centsExact:'0'},route=require('../miniprogram/utils/home-source-url');for(const role of ['owner','finance']){const metric=h.metric('materialPayableReview',raw,role);assert.equal(metric.value,'0');assert.equal(metric.caption,'2 笔待核实 · 未付余额');assert.equal(metric.known,true);assert.equal(h.metric('materialPayableReview',null,role).value,'—');assert.equal(route(row,role,'materialPayableReview','2026-11'),'/pages/home-metrics/record?role='+role+'&metric=materialPayableReview&period=2026-11&type=payable&id='+row.source_id);}assert.ok(h.view('owner',{metrics:{materialPayableReview:raw}}).funds.some(x=>x.key==='materialPayableReview'));});

 // O05: actual detail Page/WXML, with controllable API completions.
test('财务首页仅在取消材料笔数与未付余额均为零时紧凑显示，缺数据仍显示未知',()=>{
 const h=model(), metric=(total,centsExact)=>h.metric('materialPayableReview',{total,centsExact},'finance');
 assert.equal(metric(0,'0').empty,true);assert.equal(metric(1,'0').empty,false);
 assert.equal(metric(0,'1').empty,false);assert.ok(!h.metric('materialPayableReview',null,'finance').empty);
});

test('财务期次隐藏技术阶段码，保留到期口径、原单编号及可读的业务阶段',async()=>{
 const f=budgetFixture('index',{role:'finance',metric:'receivable',period:'2026-11'}),p=f.page;
 f.state.post.roleCode='finance';
 const loading=p.load(),id='9223372036854775807';
 const base={source_type:'receivable',title:'测试客户',amount_cents:'10000'};
 f.pending[0].resolve({rows:[{...base,id,subtitle:'STAGE_'+id,date_source:'FINANCE_REGISTERED',date:'2026-11-09'},
  {...base,id:'21',subtitle:'BASE_DONE',date_source:'UNDATED'}],total:2,period:'2026-11',page:1,pageSize:30,monthly:false,centsExact:'20000'});
 await loading;
 assert.equal(p.data.rows[0].dateSource,'合同期次 · 财务到期日');
 assert.equal(p.data.rows[1].dateSource,'合同期次 · 基础完成 · 未约定到期日');
 assert.equal(p.data.rows[0].date,'2026-11-09');
 assert.ok(p.data.rows[0].url.endsWith('homeStage='+id));
});

test('材料取消零余额有单直接展示，零单在未结明细中仍可点击',async()=>{
 for(const total of [0,1]){
  const {page,screen}=await financeOverview({materialPayableReview:{total,centsExact:'0'}});
  if(!total){
   assert.ok(!screen().button('materialPayableReview'));
   page.toggleDetails();
  }
  const {button,text}=screen(),card=button('materialPayableReview');
  assert.ok(card);assert.equal(card.attrs.bindtap,'metric');
  assert.equal(card.attrs.disabled,false);
  assert.ok(text.includes('材料取消待核实'+total+'笔·未付0元'));
  assert.equal(card.attrs.class.includes('review-zero'),total===0);
 }
});

test('owner and finance detail ignore old month success or denial after new month loads',async()=>{
 for(const role of ['owner','finance'])for(const late of ['success','denied']){
  const f=budgetFixture('index',{role,metric:'received',period:'2026-10'}),p=f.page;
  f.state.post.roleCode=role==='owner'?'boss':'finance';
  const result=(period,id,title)=>({rows:[{id,source_id:id,source_type:'receipt',title,amount_cents:'123400'}],total:1,centsExact:'123400',period,monthly:true,page:1,pageSize:30,note:'资金口径'});
  const old=p.load(),fresh=p.month({detail:{value:'2026-11'}});
  assert.equal(f.pending.length,2);assert.equal(p.data.rows.length,0);
  f.pending[1].resolve(result('2026-11','200','十一月收款'));await fresh;
  if(late==='success')f.pending[0].resolve(result('2026-10','100','十月收款'));
  else f.pending[0].reject({code:403,message:'旧月份权限失败'});
  await old;
  assert.equal(p.data.period,'2026-11');assert.equal(p.data.rows.length,1);
  assert.equal(p.data.rows[0].source_id,'200');assert.equal(p.data.error,'');
  const text=viewText(viewNodes('index',p.data));
  assert.match(text,/十一月收款/);assert.doesNotMatch(text,/十月收款|旧月份权限失败/);
 }
});
test('finance detail rejects inconsistent month or page and clears pending rows after organization changes',async()=>{
 const f=budgetFixture('index',{role:'finance',metric:'received',period:'2026-11'}),p=f.page;
 f.state.post.roleCode='finance';
 const result=(period,page,id,title)=>({rows:[{id,source_id:id,source_type:'receipt',title,amount_cents:'100'}],total:2,centsExact:'200',period,monthly:true,page,pageSize:1,note:'资金口径'});
 const first=p.load();f.pending[0].resolve(result('2026-11',1,'10','原有收款'));await first;
 const wrongMonth=p.load();f.pending[1].resolve(result('2026-10',1,'20','错误月份收款'));await wrongMonth;
 assert.match(p.data.error,/月份或页码不符/);assert.equal(p.data.stale,true);assert.equal(p.data.rows[0].source_id,'10');
 const refresh=p.retry();f.pending[2].resolve(result('2026-11',1,'10','原有收款'));await refresh;
 const wrongPage=p.more();f.pending[3].resolve(result('2026-11',1,'20','错误页码收款'));await wrongPage;
 assert.match(p.data.error,/月份或页码不符/);assert.equal(p.data.rows.length,1);assert.equal(p.data.rows[0].source_id,'10');
 const pending=p.retry();f.state.post.orgId='o2';
 f.pending[4].resolve(result('2026-11',2,'30','原公司收款'));await pending;
 assert.equal(p.data.rows.length,0);assert.equal(p.data.metric,null);assert.equal(p.data.ready,false);
 assert.match(p.data.error,/工作身份已变化/);
 await p.open({currentTarget:{dataset:{key:'receipt:10'}}});assert.equal(f.urls.length,0);
 const text=viewText(viewNodes('index',p.data));
 assert.doesNotMatch(text,/原有收款|错误月份收款|错误页码收款|原公司收款/);
 assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});

async function financeOverview(overrides={},oldReceivableView=false) {
 const {page,pending}=overviewFixture();
 page.properties.role='finance';
 page.data.month='2026-12';
 const metrics=Object.fromEntries(Object.keys(model().labels).map(k=>[k,{total:0,cents:0}]));
 Object.assign(metrics,{
  received:{total:2,cents:19500000},paid:{total:1,cents:7000000},net:{total:3,cents:12500000},
  receivable:{total:4,cents:45500000},dueReceipt:{total:0,cents:0,overdue_cents:0},
  incomplete:{total:3,cents:0},...overrides
 });
 const load=page.load();
 pending[0].resolve({role:'finance',period:page.data.month,metrics,oldReceivableView});
 await load;
 const file=require('path').resolve('miniprogram/components/home-overview/index.wxml');
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children)]);
 function screen(){
  const nodes=require('./role-page-runtime.cjs').render(file,{...page.data,role:'finance',financeSelection:null});
  const controls=flat(nodes).filter(n=>n.attrs?.['data-key']);
  const balances=flat(nodes).find(n=>n.attrs?.class?.includes('balance-grid'));
  return {text:viewText(nodes).replace(/\s/g,''),keys:controls.map(n=>n.attrs['data-key']),
   balanceKeys:flat(balances.children).map(n=>n.attrs?.['data-key']).filter(Boolean),
   button:key=>controls.find(n=>n.attrs['data-key']===key),toggle:flat(nodes).find(n=>n.attrs?.bindtap==='toggleDetails')};
 }
 return {page,screen};
}

test('门店财务同屏核对三项月度金额与两项余额，资料提醒独立，展开可查看零值',async()=>{
 const {page,screen}=await financeOverview();
 const closed=screen();
 assert.match(closed.text,/月度收支2026年12月已登记收款19.5万已登记付款7万收支净额12.5万/);
 assert.match(closed.text,/当前未结明细待收余额45.5万待付余额0元资料待完善3笔/);
 assert.doesNotMatch(closed.text,/去查看|已含|未付余额/);
 assert.match(closed.button('incomplete').attrs['aria-label'],/查看.*3.*笔/);
 assert.deepEqual(closed.balanceKeys,['receivable','payable','incomplete']);
 assert.deepEqual(closed.keys,['received','paid','net','receivable','payable','incomplete']);
 assert.equal(closed.button('incomplete').attrs.bindtap,'metric');
 assert.equal(closed.toggle.attrs['aria-expanded'],false);
 page.toggleDetails();
 const open=screen();
 assert.match(open.text,/收起.*到期未收0元.*其中逾期0元.*近期需付0元.*待核实0笔.*待报销0元.*材料取消待核实/);
 assert.doesNotMatch(open.text,/待付已含报销款和已取消材料的未付款/);
 assert.equal(open.toggle.attrs['aria-expanded'],true);
 page.toggleDetails();
 assert.deepEqual(screen().keys,closed.keys);
});

test('门店财务待收余额保留已核实小计、待核期数和旧服务提示',async()=>{
 const receivable={total:1,centsExact:'100000',verifiedCentsExact:'60000',agreementReviewCount:2,hasVerifiedTerms:true};
 const current=await financeOverview({receivable});
 assert.match(current.screen().text,/待收余额600元已核实小计·待核2期/);
 assert.match(current.screen().button('receivable').attrs['aria-label'],/已核实小计.*待核 2 期/);
 const pending=await financeOverview({receivable:{total:0,agreementReviewCount:1,hasVerifiedTerms:false}});
 assert.match(pending.screen().text,/待收余额—.*暂无已核金额·待核1期/);
 const old=await financeOverview({receivable},true);
 assert.match(old.screen().text,/待收余额—.*服务暂不支持原单核实，金额暂不显示/);
 assert.doesNotMatch(old.screen().text,/待收余额(600|1,000)元/);
});

test('门店财务有退款、到期款、待核实、报销或零余额取消单时保持可见',async()=>{
 const {screen}=await financeOverview({
  net:{total:2,cents:-925000},clientRefund:{total:1,cents:6000},incomplete:{total:0,cents:0},
  dueReceipt:{total:1,cents:60000,overdueCentsExact:'30000'},verify:{total:2,cents:0},
  reimbursements:{total:1,cents:4000},materialPayableReview:{total:2,centsExact:'0'}
 });
 const {text,button}=screen();
 assert.match(text,/收支净额-9,250元/);
 assert.match(text,/客户退款60元/);
 assert.match(text,/到期未收600元其中逾期300元/);
 assert.match(text,/待核实2笔.*待报销40元/);
 assert.match(text,/材料取消待核实2笔.*未付0元/);
 assert.doesNotMatch(text,/支出退回0元|待付已含|2笔待核实/);
 assert.ok(button('materialPayableReview'));
 assert.ok(!button('incomplete'));
 assert.deepEqual(screen().balanceKeys,['receivable','payable']);
});

test('门店财务按原始笔数和精确分值判断零值，金额不足一元也要提示',async()=>{
 const {screen}=await financeOverview({
  incomplete:{total:'00',cents:0},
  dueReceipt:{total:0,cents:0,overdueCentsExact:'1'},
  clientRefund:{total:0,cents:0,centsExact:'1'},
  materialPayableReview:{total:0,cents:0,centsExact:'1'}
 });
 const {text,button}=screen();
 assert.ok(!button('incomplete'));
 assert.match(text,/其中逾期0.01元/);
 assert.match(text,/客户退款0.01元/);
 assert.ok(button('materialPayableReview'));
});

test('门店财务未返回的指标不按零隐藏，不可点击未知值',async()=>{
 const {screen}=await financeOverview({materialPayableReview:null,incomplete:null,expenseRefund:null,soonPayable:null});
 const {text,button}=screen();
 assert.match(text,/近期需付—/);
 for(const key of ['materialPayableReview','incomplete','expenseRefund']){
  const node=button(key);
  assert.ok(node,key);
  assert.equal(node.attrs.disabled,true,key);
  assert.match(viewText([node]),/—/);
 }
});

test('门店财务保持归集入口及四类操作，图标可区分且不改变总部',()=>{
 const {shortcuts}=require('../miniprogram/utils/platform-finance');
 const links=shortcuts(false);
 assert.deepEqual(links.map(i=>i.label),['收款登记','付款登记','资金归集','提成核算']);
 assert.equal(new Set(links.map(i=>i.icon)).size,4);
 assert.ok(links.every(i=>fs.existsSync('miniprogram'+i.icon)));
 assert.deepEqual(shortcuts(true).map(i=>i.label),['确认到账','登记退款','收支流水']);
 const file=require('path').resolve('miniprogram/pages/admin/finance-desk/index.wxml');
 const nodes=require('./role-page-runtime.cjs').render(file,{view:'desk',ready:true,financeRefreshing:false,platformFinance:{},platformTodos:{status:'ready'},deskHome:{
  hq:false,name:'门店财务',period:'2026-12',cashPendingCount:2,shortcuts:links,tasks:[],focus:[],focusUrl:'/pages/admin/finance-desk/index?view=progress'
 }});
 assert.match(viewText(nodes),/资金归集\s*待补归属 2笔/);
 assert.doesNotMatch(viewText(nodes),/暂无进行中事项/);
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children)]);
 const progress=flat(nodes).find(n=>n.attrs?.['data-url']?.endsWith('view=progress'));
 assert.equal(progress.attrs.bindtap,'go');
 assert.match(viewText([progress]),/正在办理\s*查看全部/);
 assert.doesNotMatch(viewText([progress]),/暂无/);
});

test('门店正在办理只在已加载且没有事项时在查看全部按钮内显示“暂无”',()=>{
 const file=require('path').resolve('miniprogram/pages/admin/finance-desk/index.wxml');
 const {render}=require('./role-page-runtime.cjs');
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children)]);
 const url='/pages/admin/finance-desk/index?view=progress';
 function progress({status='ready',message='',refreshing=false,focus=[],focusUrl=url,workbenchReady=true,bookEmployeeFactsLoading=false,workbenchError='',todoState={complete:true}}={}){
  const nodes=render(file,{view:'desk',ready:true,financeRefreshing:refreshing,platformFinance:{status,message},
   workbenchReady,bookEmployeeFactsLoading,workbenchError,
   platformTodos:{status:'ready'},deskHome:{hq:false,period:'2026-12',shortcuts:[],tasks:[],focus,focusUrl,todoState}});
  return flat(nodes).find(n=>n.attrs?.class?.split(' ').includes('fin-home-progress'));
 }
 const empty=progress();
 assert.equal(empty.tag,'button');
 assert.equal(empty.attrs.bindtap,'go');
 assert.equal(empty.attrs['data-url'],url);
 assert.equal(viewText([empty]).replace(/\s/g,''),'正在办理暂无查看全部');
 assert.match(empty.attrs['aria-label'],/暂无/);
 for(const state of [{status:'loading'},{refreshing:true},{status:'degraded'},{message:'更新失败'},
  {workbenchReady:false},{bookEmployeeFactsLoading:true},{workbenchError:'账本及报销加载失败'},
  {todoState:null},{todoState:{complete:false,loading:true}},{todoState:{complete:false,problem:'待办加载失败'}},
  {focusUrl:''},{focus:[{id:'p1',name:'材料付款',status:'审核中',amount:'600元'}]}]){
  const row=progress(state);
  assert.ok(row,JSON.stringify(state));
  assert.doesNotMatch(viewText([row]),/暂无/,JSON.stringify(state));
  assert.doesNotMatch(row.attrs['aria-label']||'',/暂无/);
  if(state.focus)assert.ok(viewText([row]).includes('材料付款'));
 }
});

test('门店财务加载和切月不闪现全部未结明细，展开后零笔资料不显示催办',async()=>{
 const {page,pending}=overviewFixture();
 page.properties.role='finance';
 const screen=()=>viewText(require('./role-page-runtime.cjs').render(
  require('path').resolve('miniprogram/components/home-overview/index.wxml'),{...page.data,role:'finance',financeSelection:null}));
 const first=page.load();
 page.toggleDetails();
 assert.equal(page.data.detailsExpanded,false);
 assert.doesNotMatch(screen(),/明细/);
 assert.doesNotMatch(screen(),/材料取消待核实|去查看|待报销|客户退款/);
 pending[0].resolve({metrics:{incomplete:{total:0,cents:0}}});
 await first;
 page.toggleDetails();
 assert.doesNotMatch(screen(),/去查看/);
 assert.match(screen(),/待完善\s*0\s*笔/);
 page.changeMonth({detail:{value:'2026-10'}});
 assert.equal(page.data.detailsExpanded,false);
 assert.equal(page.data.monthLabel,'2026年10月');
 assert.doesNotMatch(screen(),/材料取消待核实|去查看|待报销|客户退款/);
 pending[1].resolve({period:'2026-10',metrics:{incomplete:{total:1,cents:0}}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(screen(),/资料待完善\s*1\s*笔/);
});

test('老板看板只保留自定义插槽，通知加载、成功与失权清空',async()=>{
 const {page,pending}=overviewFixture(),events=[];
 Object.assign(page.properties,{role:'owner',dashboard:true});
 page.triggerEvent=(name,detail)=>{assert.equal(name,'overview');events.push(detail);};
 const first=page.load();
 assert.equal(events[0].clear,true);
 assert.equal(events[0].loading,true);
 const result={...overviewResult(123400),role:'owner',period:'2026-11'};
 pending[0].resolve(result);await first;
 assert.equal(events.at(-1).result,result);
 assert.equal(events.at(-1).loading,false);
 const nodes=require('./role-page-runtime.cjs').render(require('path').resolve('miniprogram/components/home-overview/index.wxml'),{...page.data,...page.properties});
 assert.ok(nodes.some(n=>n.children.some(child=>child.tag==='slot')));
 assert.deepEqual(viewControls(nodes),[]);
 const refresh=page.load();
 pending[1].reject({code:403});await refresh;
 assert.equal(events.at(-1).clear,true);
 assert.equal(events.at(-1).result,null);
 assert.ok(events.at(-1).error);
});

test('老板紧凑待办只保留总数和全部待办入口',()=>{
 const nodes=require('./role-page-runtime.cjs').render(require('path').resolve('miniprogram/components/todo-preview/index.wxml'),
  {ownerMode:true,compact:true,title:'今日待办',total:5});
 assert.deepEqual(viewControls(nodes),['openOwnerList']);
 assert.equal(nodes.find(n=>n.tag==='button').attrs['data-mode'],'all');
 assert.ok(viewText(nodes).includes('今日待办5'));
});

test('老板指标只显示一次标题，业务标签不暴露自定义期次编号，按原编号和月份跳转',async()=>{
 const f=budgetFixture('index',{role:'owner',metric:'dueReceipt',period:'2026-11'});
 const stage='9223372036854775806';
 const row={id:'31',stage_id:stage,title:'样例客户',source_type:'receivable',subtitle:'STAGE_'+stage,
  date_source:'FINANCE_REGISTERED',date:'2026-11-20',amount_cents:'103'};
 const loaded=f.page.load();f.pending[0].resolve({rows:[row],period:'2026-11',page:1,pageSize:20,total:1,cents:'103',monthly:false});await loaded;
 const nodes=viewNodes('index',f.page.data),content=viewText(nodes);
 assert.doesNotMatch(content,/STAGE_|查看原单|到期待收/);
 assert.match(content,/合同期次 · 财务登记到期日 · 2026-11-20/);
 assert.match(content,/¥1\.03/);assert.ok(viewControls(nodes).includes('open'));
 await f.page.open({currentTarget:{dataset:{key:f.page.data.rows[0].key}}});
 assert.equal(f.urls[0],'/pages/home-metrics/record?role=owner&metric=dueReceipt&period=2026-11&type=receivable&id='+stage);
});

test('老板合同应收保留原始单号、零余额和差额，同额只显示一次',async()=>{
 for(const remaining of ['0','-100','12345']){
  const id='9223372036854775806',f=budgetFixture('record',{role:'owner',metric:'receivable',period:'2026-11',type:'receivable',id});
  const loading=f.page.onShow();f.pending[0].resolve({id,title:'样例客户',status:'STAGE_'+id,original_cents:'12345',amount_cents:remaining,date:'2026-11-23'});await loading;
  const text=()=>viewText(viewNodes('record',f.page.data));
  assert.doesNotMatch(text(),/STAGE_|9223372036854775806/);
  assert.match(text(),/到期日/);assert.equal(text().split('¥123.45').length,2);
  if(remaining==='12345')assert.doesNotMatch(text(),/本指标计入/);
  else assert.ok(text().includes(remaining==='0'?'¥0':'¥-1'));
  f.page.toggleId();assert.ok(text().includes(id));f.page.toggleId();assert.ok(!text().includes(id));
 }
});

test('F07 财务、老板和工程只展示已核实小计；仅待核时不称为零，正式到期口径不混入',()=>{
 const h=model(), raw={total:1,agreementReviewCount:2,hasVerifiedTerms:true,verifiedCentsExact:'60000'};
 const metrics={receivable:raw,undatedReceipt:raw,projectDue:raw,dueReceipt:{total:0,cents:0,overdue_cents:0}};
 const owner=require('../miniprogram/pages/admin/dashboard');
 const finance=h.view('finance',{metrics}).metrics;
 assert.equal(finance.receivable.value,'600');
 assert.match(finance.receivable.caption,/已核实小计.*待核 2 期/);
 assert.doesNotMatch(finance.dueReceipt.caption,/待核/);
 const project=h.view('engineering',{metrics}).metrics.projectDue;
 assert.equal(project.value,'1');assert.match(project.caption,/已核实小计.*600.*待核 2 期/);
 const board=owner.metrics({metrics},'2026-11');
 assert.equal(board.balances[0].value,'600');
 const {render}=require('./role-page-runtime.cjs'),path=require('node:path');
 const visible=nodes=>nodes.map(n=>(n.text||'')+visible(n.children||[])).join('');
 const draw=(name,data)=>visible(render(path.resolve('miniprogram/pages',name,'index.wxml'),data));
 const page=draw('admin/home',{ownerHomeMounted:true,ownerArea:'home',homeFinanceTab:'ledger',board,expandedFunds:true});
 assert.match(page,/已核实小计/);assert.match(page,/待核 2 期/);
 const pending={total:0,agreementReviewCount:1,hasVerifiedTerms:false};
 const unknown=h.metric('receivable',pending,'finance');
 assert.equal(unknown.value,'—');assert.match(unknown.caption,/待核 1 期/);
 assert.equal(owner.metrics({metrics:{undatedReceipt:pending}},'2026-11').extra.length,1);
 const detail=draw('home-metrics',{metric:unknown,title:'待收余额',ready:true,rows:[]});
 assert.match(detail,/待核 1 期/);assert.doesNotMatch(detail,/当前暂无此类未结事项/);
 const mixed=h.metric('receivable',{...raw,cents:100000,centsExact:'100000'},'owner');
 assert.equal(mixed.value,'600');
 assert.equal(h.metric('receivable',{...raw,verifiedCentsExact:undefined},'finance').value,'—');
 assert.equal(h.metric('receivable',{total:0,centsExact:'0'},'finance').value,'0');
 assert.equal(h.metric('receivable',{...raw,total:0,verifiedCentsExact:'0'},'owner').value,'0');
});

test('F07 回滚时看板原接口返回的旧估算不展示为公司待收或已核实',async()=>{
 const f=budgetFixture('index',{role:'owner',metric:'receivable',period:'2026-11'});
 const row={id:'31',project_id:'101',title:'合成旧项目',source_type:'project-receivable',stage_code:'START',amount_cents:'50000'};
 const result={rows:[row],period:'2026-11',page:1,pageSize:30,total:1,centsExact:'50000'};
 const loaded=f.page.load();f.pending[0].resolve(result);await loaded;
 const content=viewText(viewNodes('index',f.page.data));
 assert.equal(f.calls[0].params.receivableView,'verified-v1');
 assert.match(content,/服务暂不支持原单核实，金额暂不显示/);
 assert.doesNotMatch(content,/¥500|已核实小计/);
 assert.equal(f.page.data.metric.value,'—');
 const reread=f.page.load();f.pending[1].resolve({...result,receivableView:'verified-v1',
   centsExact:undefined,agreementReviewCount:2,hasVerifiedTerms:true,verifiedCentsExact:'60000'});await reread;
 assert.equal(f.page.data.metric.value,'600');
 assert.match(viewText(viewNodes('index',f.page.data)),/已核实小计 · 待核 2 期/);
});

// Exercise the real detail Page + WXML with the API adapter negotiating each response.
const f07Period='2026-11', f07Project='9223372036854775806';
const f07Turn=()=>new Promise(resolve=>setImmediate(resolve));
const f07Rows=page=>Array.from(page.data.rows,row=>row.title);
const f07Wxml=page=>viewText(viewNodes('index',page.data));
function f07Reply(ack,page,title,id='31',period=f07Period,more=true){
 const row={id,project_id:f07Project,title,source_type:'project-receivable',stage_code:'START',amount_cents:ack?'60000':'50000',
   ...(ack?{stage_id:null,agreement_term_id:id}:{stage_id:id})};
 return {rows:[row],period,page,pageSize:1,total:more?4:page,monthly:false,
   ...(ack?{receivableView:'verified-v1',agreementReviewCount:2,hasVerifiedTerms:true,verifiedCentsExact:'60000'}:{centsExact:'50000'})};
}
function f07Button(page,key){
 const flatten=nodes=>nodes.flatMap(node=>[node,...flatten(node.children)]);
 return flatten(viewNodes('index',page.data)).find(node=>node.attrs?.bindtap==='open'&&node.attrs['data-key']===key);
}
async function f07Tap(f,key){
 const button=f07Button(f.page,key);
 assert.ok(button);
 await f.page[button.attrs.bindtap]({currentTarget:{dataset:{key:button.attrs['data-key']}}});
}

for(const wasVerified of [true,false])test('F07 续页'+(wasVerified?'回滚':'升级')+'只重读一次第一页，不混接两套金额或入口',async()=>{
 const f=budgetFixture('index',{role:'owner',metric:'receivable',period:f07Period}),p=f.page;
 const first=p.load();
 f.pending[0].resolve(f07Reply(wasVerified,1,'原页1'));
 await first;
 const originalKey=p.data.rows[0].key;
 assert.ok(f07Button(p,originalKey));
 if(wasVerified)assert.match(f07Wxml(p),/¥600/);
 const next=p.more();
 assert.equal(f.calls[1].params.page,2);
 f.pending[1].resolve(f07Reply(!wasVerified,2,'不得直接展示的偏移页','32'));
 await f07Turn();
 assert.deepEqual(f.calls.map(call=>call.params.page),[1,2,1]);
 assert.deepEqual(f07Rows(p),[]);
 assert.equal(p.data.metric,null);
 assert.equal(p.data.loading,true);
 assert.doesNotMatch(f07Wxml(p),/原页1|不得直接展示|¥600|已核实小计/);
 assert.equal(f07Button(p,originalKey),undefined);
 await p.open({currentTarget:{dataset:{key:originalKey}}});
 assert.deepEqual(f.urls,[]);
 await p.more();
 assert.equal(f.calls.length,3);
 f.pending[2].resolve(f07Reply(!wasVerified,1,'当前口径页1','61'));
 await next;
 assert.deepEqual(f07Rows(p),['当前口径页1']);
 assert.match(f07Wxml(p),wasVerified?/金额暂不显示/:/已核实小计 · 待核 2 期/);
 assert.doesNotMatch(f07Wxml(p),/原页1|不得直接展示/);
 const after=p.more();
 assert.equal(f.calls[3].params.page,2);
 f.pending[3].resolve(f07Reply(!wasVerified,2,'相同口径页2','62',f07Period,false));
 await after;
 assert.deepEqual(f07Rows(p),['当前口径页1','相同口径页2']);
 assert.equal(f.calls.length,4);
 await f07Tap(f,p.data.rows[0].key);
 const expected='/pages/build/record/index?id='+f07Project+(wasVerified?'&view=payments':'&view=collection&stage=START&agreementTermId=61');
 assert.deepEqual(f.urls,[expected]);
});

test('F07 无确认的旧工程行只开同项目款项，正式合同期次仍按原单定位',async()=>{
 const f=budgetFixture('index',{role:'owner',metric:'receivable',period:f07Period}),p=f.page;
 const result=f07Reply(false,1,'历史工程行','9223372036854775804',f07Period,false);
 const official={id:'63',title:'正式合同期次',source_type:'receivable',stage_id:'9223372036854775805',amount_cents:'7000'};
 result.rows.push(official,{...result.rows[0],id:'64',project_id:null,title:'无对应项目'});
 result.total=3;result.pageSize=30;
 const load=p.load();f.pending[0].resolve(result);await load;
 assert.match(f07Wxml(p),/历史工程行[\s\S]*正式合同期次/);
 assert.doesNotMatch(f07Wxml(p),/¥500/);
 assert.equal(p.data.rows[0].amount_cents,null);
 assert.equal(p.data.rows[0].stage_id,null);
 assert.equal(p.data.rows[1].stage_id,official.stage_id);
 await f07Tap(f,p.data.rows[0].key);
 await f07Tap(f,p.data.rows[1].key);
 await p.open({currentTarget:{dataset:{key:p.data.rows[2].key}}});
 assert.deepEqual(f.urls,[
   '/pages/build/record/index?id='+f07Project+'&view=payments',
   '/pages/home-metrics/record?role=owner&metric=receivable&period='+f07Period+'&type=receivable&id=9223372036854775805'
 ]);
});

test('F07 版本重读中切指标、月份及公司，迟到的原请求不能复回金额或再启动重读',async()=>{
 const f=budgetFixture('index',{role:'owner',metric:'receivable',period:f07Period}),p=f.page;
 const first=p.load();f.pending[0].resolve(f07Reply(true,1,'公司甲原指标'));await first;
 const old=p.more();f.pending[1].resolve(f07Reply(false,2,'回退页不应出现','32'));await f07Turn();
 assert.equal(f.calls[2]?.params.page,1);
 // The already-issued recovery belongs to the old query.
 p.key='undatedReceipt';p.month({detail:{value:'2026-10'}});
 assert.ok(f.calls[3].url.endsWith('undatedReceipt'));assert.equal(f.calls[3].params.period,'2026-10');
 f.pending[3].resolve(f07Reply(true,1,'十月新指标','71','2026-10'));await f07Turn();
 const pull=p.more();f.state.post.orgId='o2';
 f.pending[4].resolve(f07Reply(false,2,'切换前公司续页','72','2026-10'));
 await pull;
 assert.equal(f.calls.length,5);
 assert.match(p.data.error,/工作身份已变化/);
 f.pending[2].resolve(f07Reply(false,1,'旧公司重读页','73'));
 await old;
 assert.deepEqual(f07Rows(p),[]);
 assert.doesNotMatch(f07Wxml(p),/公司甲|十月新指标|切换前|旧公司重读页/);
 assert.equal(f.calls.length,5);
 const replacement=p.load();f.pending[5].resolve(f07Reply(false,1,'新公司第一页','74','2026-10',false));await replacement;
 assert.deepEqual(f07Rows(p),['新公司第一页']);
 assert.equal(f.calls[5].params.page,1);

 // The same organization and month do not make a different metric a continuation.
 p.key='projectDue';const sameMonth=p.load();
 assert.equal(f.calls[6].params.period,'2026-10');
 assert.ok(f.calls[6].url.endsWith('projectDue'));
 assert.deepEqual(f07Rows(p),[]);
 f.pending[6].resolve(f07Reply(true,1,'新公司另一指标','75','2026-10',false));
 await sameMonth;
 assert.deepEqual(f07Rows(p),['新公司另一指标']);
});

test('F07 换口径重读失败时保空，手动重试不能递增旧页号',async()=>{
 const f=budgetFixture('index',{role:'finance',metric:'undatedReceipt',period:f07Period}),p=f.page;
 const first=p.load();f.pending[0].resolve(f07Reply(true,1,'早先的核实行'));await first;
 const applying=p.more();f.pending[1].resolve(f07Reply(false,2,'旧版偏移页','81'));await f07Turn();
 assert.equal(f.calls[2]?.params.page,1);
 f.pending[2].reject(Error('临时离线'));await applying;
 assert.match(f07Wxml(p),/临时离线/);
 assert.doesNotMatch(f07Wxml(p),/早先的核实行|旧版偏移页|¥600/);
 assert.equal(p.data.more,false);
 await p.more();
 assert.equal(f.calls.length,3);
 const retry=p.retry();assert.equal(f.calls[3].params.page,1);
 f.pending[3].resolve(f07Reply(false,1,'重新加载成功','82',f07Period,false));await retry;
 assert.deepEqual(f07Rows(p),['重新加载成功']);
});

test('F07 旧口径无回执的空列表不能被显示成已核实没有待收',async()=>{
 const f=budgetFixture('index',{role:'owner',metric:'receivable',period:f07Period}),p=f.page;
 const emptyResult={rows:[],period:f07Period,page:1,pageSize:30,total:0,centsExact:'0',monthly:false};
 const old=p.load();f.pending[0].resolve(emptyResult);await old;
 assert.match(f07Wxml(p),/暂无法核实此类待收/);
 assert.doesNotMatch(f07Wxml(p),/当前暂无此类未结事项/);
 assert.equal(p.data.metric.value,'—');

 const verified=p.load();f.pending[1].resolve({...emptyResult,receivableView:'verified-v1'});await verified;
 assert.match(f07Wxml(p),/当前暂无此类未结事项/);
 assert.doesNotMatch(f07Wxml(p),/暂无法核实此类待收/);
 assert.equal(p.data.metric.value,'0');
});

test('老板首页面板暂停不读库，跨月唤醒只读目标月并拒绝休眠前回包', async ()=>{
 const f=overviewFixture();
 f.page.properties.role='owner';
 const pending=f.page.load();
 assert.equal(f.pending.length,1);
 f.page.properties.suspended=true;f.definition.properties.suspended.observer.call(f.page,true);
 f.page.properties.period='2020-01';
 f.definition.properties.period.observer.call(f.page,'2020-01');
 f.definition.pageLifetimes.show.call(f.page);
 assert.equal(f.pending.length,1,'隐藏面板上的月份刷新不请求');
 f.page.properties.suspended=false;f.definition.properties.suspended.observer.call(f.page,false);
 const resumed=f.page.load();
 assert.equal(f.pending.length,2,'唤醒及重复 onShow 共享同一请求');
 assert.equal(f.pending[1].month,'2020-01');
 f.pending[0].resolve({period:'2026-11',...overviewResult(555000)});await pending;
 assert.equal(f.page.data.board.metrics.signed.known,false,'迟到旧月结果不能补回');
 f.pending[1].resolve({period:'2020-01',...overviewResult(432100)});await resumed;
 assert.equal(f.page.data.board.metrics.signed.value,'4,321');
});

test('batch2: 财务首页仅门店显示动态一行招呼，紧凑同时保留刷新槽和总部选月', () => {
 const { render }=require('./role-page-runtime.cjs');
 const file='miniprogram/pages/admin/finance-desk/index.wxml';
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
 const copy=n=>(n?.text||'')+(n?.children||[]).map(copy).join('');
 const base={view:'desk',ready:true,financeRefreshing:false,platformFinance:{},platformTodos:{status:'ready'}};
 const draw=(hq,name,financeRefreshing=false)=>flat(render(file,{...base,financeRefreshing,deskHome:{hq,name,period:'2026-12',metrics:[],tasks:[],shortcuts:[],focus:[]}}));
 const cls=(nodes,name)=>nodes.find(n=>String(n.attrs?.class||'').split(/\s+/).includes(name));
 const main=draw(false,'验收同事'), empty=draw(false,''), hq=draw(true,'总部验收');
 assert.equal(copy(cls(main,'fin-home-greeting')),'你好，验收同事');
 assert.equal(copy(cls(empty,'fin-home-greeting')),'你好，财务同事');
 assert.equal(copy(cls(hq,'fin-home-greeting')),'总部验收');
 assert.ok(hq.some(n=>n.tag==='month-select'&&n.attrs.id==='finance-month'));
 assert.ok(cls(main,'fin-refresh-slot'));
 assert.ok(copy(cls(draw(false,'验收同事',true),'fin-refresh-slot')).includes('更新中'));
 const css=fs.readFileSync('miniprogram/pages/admin/finance-desk/index.wxss','utf8');
 assert.match(css,/\.store-finance\s+\.wb-content\.wb-content\s*\{[^}]*padding-top:\s*12rpx/);
 assert.match(css,/\.store-finance\s+\.wb-content\s+\.fin-home-intro\.wb-greeting\s*\{[^}]*min-height:\s*52rpx/);
});

test('04 门店：招呼与刷新状态同一行，长姓名原值和重试保留；四入口、在办与退款继续可达',()=>{
 const {render}=require('./role-page-runtime.cjs');
 const PF=require('../miniprogram/utils/platform-finance');
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
 const css=fs.readFileSync('miniprogram/pages/admin/finance-desk/index.wxss','utf8');
 const cls=(n,name)=>String(n.attrs?.class||'').split(/\s+/).includes(name);
 const name='萧'.repeat(60), month='2026-12', file='miniprogram/pages/admin/finance-desk/index.wxml';
 const draw=(state,hq=false,person=name)=>flat(render(file,{view:'desk',ready:true,workbenchReady:true,bookEmployeeFactsLoading:false,workbenchError:'',financeRefreshing:state==='loading',
   platformFinance:{status:state,message:state==='error'?'网络暂时不可用':'',refundCorrections:[{id:'117',label:'上次退回',amount:'10.00'}]},
   platformTodos:{status:'ready'},deskHome:{hq,name:person,period:month,cashPendingCount:2,shortcuts:PF.shortcuts(hq),
    metrics:[],tasks:[{id:'1',title:'测试待核实'}],focus:[],focusUrl:'/pages/admin/finance-desk/index?view=progress'}}));
 for(const state of ['ready','loading','error']){
  const nodes=draw(state), header=nodes.find(n=>cls(n,'fin-home-hero'));
  assert.ok(header);
  assert.ok(cls(header.parent,'wb-content'));
  const row=flat(header.children), greeting=row.find(n=>cls(n,'fin-home-greeting'));
  assert.equal(viewText([greeting]),'你好，'+name);
  const refresh=row.find(n=>cls(n,'fin-refresh-slot')), status=flat(refresh.children).find(n=>cls(n,'fin-refresh-status'));
  if(state==='ready')assert.equal(status,undefined);
  if(state==='loading')assert.match(viewText([status]),/更新中/);
  if(state==='error')assert.equal(status.attrs.bindtap,'retryPlatformFinance');
  assert.equal(nodes.find(n=>n.tag==='home-overview'&&n.attrs.role==='finance').attrs['bind:rangechange'],'financeRange');
  assert.equal(nodes.find(n=>n.attrs?.id==='today-todos').attrs['bind:activate'],'openFinanceTask');
  const shortcuts=nodes.filter(n=>cls(n,'fin-shortcut'));
  assert.deepEqual(shortcuts.map(n=>viewText([n]).trim().replace(/待补归属 \d+笔$/,'')),['收款登记','付款登记','资金归集','提成核算']);
  assert.deepEqual(shortcuts.map(n=>[n.attrs['data-url'],n.attrs['data-type']]),PF.shortcuts(false).map(s=>[s.url,s.type]));
  assert.ok(shortcuts.every(n=>n.attrs.bindtap==='openFinanceShortcut'));
  assert.ok(nodes.some(n=>n.attrs?.bindtap==='resumeRefundCorrection'));
  assert.ok(nodes.some(n=>n.attrs?.['data-url']?.endsWith('view=progress')&&n.attrs.bindtap==='go'));
 }
 assert.ok(draw('ready',false,'').some(n=>cls(n,'fin-home-greeting')&&viewText([n])==='你好，财务同事'));
 const hq=draw('ready',true,'总部验收');
 assert.ok(hq.some(n=>n.tag==='month-select'&&n.attrs.id==='finance-month'));
 assert.ok(hq.some(n=>cls(n,'fin-home-greeting')&&viewText([n])==='总部验收'));
 assert.deepEqual(hq.filter(n=>cls(n,'fin-shortcut')).map(n=>viewText([n]).trim()),['确认到账','登记退款','收支流水']);
 assert.match(css,/\.store-finance\s+\.fin-home-hero\s*\{[^}]*display:flex/);
 assert.match(css,/\.store-finance\s+\.wb-content\s+\.fin-home-intro\s+\.fin-home-greeting\s*\{[^}]*text-overflow:ellipsis/);
});

// Business interval is opt-in; keep all role homepage and original-record checks in the same CI entry.
require('./verify-sales-home-period.cjs');
require('./verify-finance-home-period.cjs');
