const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const Sheet=require('../miniprogram/pages/workflow/commission/order-sheet');
const CRM=require('../miniprogram/utils/platform-crm');
test('customer list and detail reflect the actual commission without losing follow state',()=>{
 for(const [designStatus,text] of Object.entries({FEE_PENDING:'委托待审核',FEE_RETURNED:'委托待修改',DESIGNING:'设计中',DESIGN_COMPLETED:'设计完成',DISPATCHED:'成果已下发',ACCEPTED:'已移交工程'})){
  const customer={id:'90071992547409930',status:'FOLLOWING',designStatus};
  assert.equal(CRM.customerRow(customer,{}).stageName,text);assert.equal(CRM.detailView({customer},{}).customer.status,text);assert.equal(customer.status,'FOLLOWING');
 }
 assert.equal(CRM.customerRow({id:'1',status:'REGISTERED'},{}).status,'已登记');
});
test('commission export uses the visible snapshot, wraps long text and omits unavailable facts',()=>{
 const data={view:'progress',designBrief:{projectName:'测试项目',specialNeeds:'长文本需求'.repeat(100)},orderCustomer:{name:'测试客户',phone:'13800138000',address:'测试建房地址'},showCustomerPhone:false,budgetBasis:{version:2,area:240,floors:2,width:12,depth:10},form:{}};
 const sheet=Sheet.model(data,{commissionId:'90071992547409930',request:{version:3}},'设计中');
 assert.equal(sheet.number,'90071992547409930');assert.equal(sheet.version,3);assert.equal(sheet.fees.length,0);assert(!JSON.stringify(sheet).includes('13800138000'));
 const calls=[],ctx={measureText:s=>({width:Array.from(s).length*25}),fillRect(){},fillText:(...args)=>calls.push(args)};
 const canvas={getContext:()=>ctx},size=Sheet.draw(canvas,sheet);
 assert.equal(size.width,750);assert(size.height>1200);assert.equal(calls.filter(c=>c[0].includes('长文本')).map(c=>c[0]).join(''),data.designBrief.specialNeeds);assert(calls.every(c=>c[2]<size.height));
 assert.equal(Sheet.model({...data,view:'submit'},{}).status,'待提交 · 核对稿');
});
// [2026-12-01 退役缩壳，审计 raw/06 B-4] ai-design/index 已缩为守卫跳转壳（AI 生成器退役，
// flat/elevation 生成 POST 在 utils/design-retirement.js 封禁、页面被 access.js 无条件重定向）。
// 原 generation() 契约三例（submitAttempt 幂等/离页续跑/旧版提交拒绝）保护的是不可达代码，
// 随页面退役移除；attempt 幂等机制仍由 generating.js 的 resume 链路与
// verify-design-retirement.cjs 的退役断言覆盖。

test('retired legacy submission rejects even when older state advertises simulation or formal fees',()=>{
 let page;
 vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/workflow/commission/index.js'),'utf8'),{
  Page:value=>{page=value;},require:id=>id.endsWith('/view-container')?{makeFormHandlers:()=>({})}:{}
 });
 for(const testPayment of [true,false]){
  const ctx={data:{form:{__mode:'AREA_FULL',__budgetVersion:1,__pricingVersion:2,text:'原需求',scope:'原范围',checked:true,testPayment}},__context:{feeOffer:{simulationAllowed:true}}};
  assert.throws(()=>page.commandPayload.call(ctx,'commission-submit'),/旧委托新增已停用/);
 }
});

function commissionPage(postSubmit, postCommand) {
 let definition;
 const offer={mode:'AREA_FULL',ruleVersion:2,scope:'设计方案',totalCents:1000,simulationPaymentMode:'TEST_SIMULATION'};
 const api={commissions:{
   context:async()=>({customerId:'7',customerName:'张工',allowedActions:['commission-submit'],
     latestBudget:{version:1},feeOffer:{...offer}}),
   submit:postSubmit,
   command:postCommand,
 }};
 const presentation=require('../miniprogram/pages/workflow/commission/presentation');
 vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/workflow/commission/index.js'),'utf8'),{
  Page:value=>{definition=value;},
  wx:{showToast(){},pageScrollTo(){},removeStorageSync(){}},
  require:id=>({
   '../../../utils/view-container':{makeFormHandlers:()=>({})},
   '../../../api/franchise/commission':api,'../../../api/http':{sessionGeneration:()=>1,sessionGuard:()=>()=>true},
   './presentation':presentation,'./design-brief':require('../miniprogram/pages/workflow/commission/design-brief')
  }[id]||{})
 });
 const page={...definition,view:'submit',action:'commission-submit',customerId:'7',__byCustomer:true,options:{},
  initialized:true,__post:{},__context:{feeOffer:{...offer}},actor:()=>({}),
  setData(patch){for(const [key,value] of Object.entries(patch)){
   if(key.startsWith('form.'))this.data.form[key.slice(5)]=value;
   else this.data[key]=value;
  }},
  refresh(){if(this.view==='submit')return this.refreshCommission(()=>true,false);},
  refreshOrderSheet(){}};
 page.data={...definition.data,platformStatus:'ready',simulationAllowed:true,
   form:{__mode:'AREA_FULL',__budgetVersion:1,__pricingVersion:2,text:'建房需求',scope:'设计方案',checked:true,testPayment:true}};
 return {page,withdraw:()=>{delete offer.simulationPaymentMode;}};
}
test('原负责人转交后，指定接收人可以在原页面确认移交',async()=>{
 const calls=[]; let approved=false;
 const {page}=commissionPage(null,async(id,action,payload,key)=>{
  calls.push({id,action,payload,key});
  if(!approved)throw {code:1115000011,message:'请联系现负责人在工程档案中变更负责人'};
  return {};
 });
 page.__commission={handover:{decisionToken:'current-packet'}};page.view='receive';page.id='8001';page.action='packet-receive';page.data.form={checked:true};
 page.post=()=>({postId:'receiver',orgType:'store',roleCode:'engineer'});page.__identity='receiver:1';
 await page.submit();
 assert.equal(page.view,'receive');
 assert.match(page.data.error,/联系现负责人/);
 approved=true;
 await page.submit();
 assert.equal(calls.length,2);
 for(const call of calls) assert.deepEqual({...call.payload},{confirmed:true,decisionToken:'current-packet',reviewed:false});
 assert.equal(calls[1].key,calls[0].key);
 assert.equal(page.view,'progress');
});
test('stale formal and simulated drafts cannot send a new LEGACY request',async()=>{
 const calls=[];const {page}=commissionPage(async(...call)=>{calls.push(call);return {commissionId:'8'};});
 for(const testPayment of [true,false]){
  page.data.form.testPayment=testPayment;page.data.form.checked=true;
  await page.submit();assert.match(page.data.error,/旧委托新增已停用/);assert.equal(page.data.busy,false);
 }
 assert.deepEqual(calls,[]);
});

test('archive pagination uses the committed keyword and discards stale search responses',async()=>{
 let definition;
 const requests=[];
 vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/design-migration/pages/customer/archive.js'),'utf8'),{
  require:path=>({
   '../../utils/access':{protectedPage:p=>definition=p},
   '../../../api/franchise/crm':{customers:{page:(number,size,keyword)=>new Promise(resolve=>{
    requests.push({number,size,keyword,resolve});
   })}},
   '../../utils/record-view':{id:String},
  }[path]||{})
 });
 const page={...definition,data:{...definition.data},current:()=>true,setData(patch){Object.assign(this.data,patch);}};
 page.input({detail:{value:'陈'}});
 const first=page.search();
 requests[0].resolve({list:[{id:'1'}],total:22});await first;
 page.choose({currentTarget:{dataset:{id:'1'}}});
 page.input({detail:{value:'王'}});
 const oldPage=page.more();
 assert.equal(requests[1].keyword,'陈');
 const newPage=page.search();
 assert.equal(page.data.selected,'');
 assert.equal(requests[2].keyword,'王');
 requests[2].resolve({list:[{id:'2'}],total:1});await newPage;
 requests[1].resolve({list:[{id:'3'}],total:22});await oldPage;
 page.choose({currentTarget:{dataset:{id:'3'}}});
 assert.equal(page.data.rows.length,1);
 assert.equal(page.data.rows[0].id,'2');
 assert.equal(page.data.selected,'');
});

test('B01 旧接收页无版本不可提交，接收与退回都带本次检查凭据',()=>{
 const {page}=commissionPage(null,async()=>{});
 page.view='receive';page.id='8001';page.data.form={checked:true,note:'待补资料'};
 assert.throws(()=>page.commandPayload('packet-receive'),/重新/);
 page.__commission={handover:{version:2,decisionToken:'test-A',decisionReview:true}};
 page.data.form.checked=false;
 assert.throws(()=>page.commandPayload('packet-return'),/复核/);
 page.data.form.checked=true;
 for (const action of ['packet-receive','packet-return']) {
   const input=page.commandPayload(action);
   assert.equal(input.decisionToken,'test-A');assert.equal(input.reviewed,true);
 }
});
