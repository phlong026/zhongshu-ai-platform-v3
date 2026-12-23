const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),{createRequire}=require('module'),path=require('path');
const J=require('../miniprogram/pages/admin/finance-desk/finance-journey-view'),V=require('../miniprogram/utils/finance-workbench-view'),PF=require('../miniprogram/utils/platform-finance');
test('流水按日期和原单数字顺序倒排，收付同号时只扣各自有效退款',()=>{
 const date='2026-12-01',id='9007199254740993';
 const receipt={id,status:'已登记',receivedDate:date,amountCents:900};
 const refund={id:'9',receiptId:id,status:'已核实',date,amountCents:100};
 const rows=J.cashRows({
  receipts:[receipt,{...receipt,id:'9007199254740992'},{...receipt,id:'1',receivedDate:'2026-12-02'}],
  payments:[{id,status:'已核实',payDate:date,amountCents:700}],
  refunds:[refund,{...refund,id:'10',paymentId:id,refundDirection:'expense',amountCents:250},
   {...refund,id:'11',deleted:true},{...refund,id:'12',replacedById:'9'},{...refund,id:'13',status:'已作废'}]
 },[],[],'finance');
 assert.deepEqual(rows.map(r=>r.id),['1',id,id,'9007199254740992','10','9']);
 assert.equal(rows.find(r=>r.sourceKind==='receipt'&&r.id===id).refundableCents,800);
 assert.equal(rows.find(r=>r.sourceKind==='payment'&&r.id===id).refundableCents,450);
});
test('employee recoveries stay in cash, not customer refund or revision; only the legacy mistake can be voided',()=>{
 const source={id:'9007199254740993',sourceType:'manual',sourceRef:'employee-recovery:9',status:'已登记',amountCents:50000,receivedDate:'2026-11-17'};
 const other={...source,id:'9007199254740994',sourceRef:null,name:'员工归还 · 同名普通收款'};
 const refund={id:'8',receiptId:source.id,status:'已核实',refundDirection:'client',amountCents:10000,date:'2026-11-17'};
 const refunds=[refund,{...refund,id:'10',status:'已作废'},{...refund,id:'11',replacedById:refund.id},{...refund,id:'12',deleted:true}];
 const rows=J.cashRows({receipts:[source,other],refunds},[],[],'finance-lead');
 const receipt=rows.find(r=>r.id===source.id),historical=rows.find(r=>r.id===refund.id);
 assert.equal(rows.length,3);
 assert.equal(receipt.canRefund,false);assert.equal(receipt.canRevise,false);
 assert.equal(receipt.statusText,'净归还 ¥400.00');
 assert.equal(historical.employeeRecoveryRefund,true);assert.equal(historical.canCorrect,true);
 assert.equal(historical.label,'员工归还退款');assert.equal(historical.sign,'−');
 const ordinary=rows.find(r=>r.id===other.id);assert.equal(ordinary.canRefund,true);assert.equal(ordinary.canRevise,true);
 const options=J.refundOptions([source,other].map(r=>({id:r.id,refundableCents:r.amountCents})),rows,'receipt');
 assert.deepEqual(options.map(o=>o.id),[other.id]);
 assert.equal(PF.metrics([source],[],refunds,'2026-11').net,'400.00');
 assert.equal(PF.ledgerRows([source],[],refunds,'2026-11').rows.length,2);
 const bill={id:'9',sourceType:'reimbursement',sourceRef:'3',totalCents:240000,status:'进行中'};
 const paid=[{id:'3',payableId:'1',amountCents:240000,status:'已核实',fundingType:'EMPLOYEE'},
             {id:'4',payableId:'9',amountCents:240000,status:'已核实',fundingType:'COMPANY'}];
 assert.equal(PF.payableProgress([bill],paid,refunds,[source])[0].remainingCents,40000);
 assert.equal(PF.payableProgress([bill],paid,[],[source])[0].remainingCents,50000);
 const rebate={id:'6',paymentId:'3',amountCents:50000,status:'已核实',refundDirection:'expense',fundingType:'EMPLOYEE'};
 assert.equal(PF.payableProgress([bill],paid,[...refunds,rebate],[source])[0].canPay,false);
});
test('contract receipts and their refunds show their source as contract collections',()=>{
 const source={id:'raw',sourceType:'business',status:'已登记',amountCents:5000};
 const refund={id:'ret',receiptId:source.id,status:'已核实',refundDirection:'client',amountCents:5000};
 const rows=J.cashRows({receipts:[source],refunds:[refund]},[],[],'finance');
 assert.equal(rows.length,2);assert.ok(rows.every(row=>row.sourceLabel==='合同回款'));
 assert.equal(rows.find(row=>row.id==='raw').statusText,'全额已退 ¥50.00');
 const partial=J.cashRows({receipts:[source],refunds:[{...refund,amountCents:1000}]},[],[],'finance');
 assert.equal(partial.find(row=>row.id==='raw').statusText,'已退 ¥10.00');
});
test('same-day identical refund choices distinguish original transactions and support missing or colliding references',()=>{
 const sources=['101','102','103','104','105'].map(id=>({id,refundableCents:id==='105'?0:5000}));
 const transactions=['BANK-111111-1','BANK-111111-2','','ALT-111111-2',''];
 const cash=sources.map(({id},i)=>({id,sourceKind:'receipt',projectName:'测试乡墅',name:'签约款',transaction_no:transactions[i]}));
 const options=J.refundOptions(sources,cash,'receipt');
 assert.equal(options.length,4);
 assert.equal(new Set(options.map(row=>row.label)).size,4);
 assert.match(options[0].label,/^流水尾号 111111-1/);
 assert.match(options[1].label,/^原单 102/);
 assert.equal(options[1].reference,'BANK-111111-2');
 assert.deepEqual([options[2].referenceLabel,options[2].reference],['原单号','103']);
 assert.match(options[3].label,/^原单 104/);
});
const facts={receipts:[{id:'r',status:'已登记',amountCents:100000,sourceType:'business',sourceRef:'sale:c:SIGN_AFTER:r',name:'业主首款',receivedDate:'2026-11-17'}],payables:[{id:'q',projectId:'9007199254740999',stage:'engineering',totalCents:50000,recipient:'材料商',status:'进行中'},{id:'d',projectId:'9007199254740999',stage:'FULL',sourceType:'design',totalCents:240000,status:'进行中'}],payments:[{id:'p',payableId:'q',status:'已核实',amountCents:20000,payDate:'2026-11-17',fundingType:'COMPANY'},{id:'personal',payableId:'d',status:'已核实',amountCents:240000,payDate:'2026-11-17',fundingType:'EMPLOYEE'}],refunds:[{id:'return',status:'已核实',paymentId:'p',refundDirection:'expense',fundingType:'COMPANY',amountCents:5000,date:'2026-11-17'},{id:'personal-return',status:'已核实',paymentId:'personal',refundDirection:'expense',fundingType:'EMPLOYEE',amountCents:10000,date:'2026-11-17'}]};
const books=[{scope:'company',name:'公司日常账'},{scope:'project:9007199254740999',name:'张先生乡墅'}],stages=[{id:'s',contract_id:'c',project_id:'9007199254740999',customer_name:'张先生',stage:'SIGN_AFTER',amount_cents:200000,collected_cents:100000}];
function harness(today='2026-11-17'){const dir=path.resolve('miniprogram/pages/admin/finance-desk'),http={currentPostId:()=>123,get:async()=>({entries:[]}),requestGuard:()=>()=>true,sessionGuard:()=>()=>true,post:async()=>({id:'new-record'})},auth={currentApiPost:()=>({roleCode:'finance',orgType:'store'})};let calls=[],opened=[];
 const wx={pageScrollTo(){},showToast(){},showModal(){}};
 function attach(name){
  const file=path.join(dir,name+'.js'),real=createRequire(file),mod={exports:{}};
  function load(n){
   if(n==='./cash-proof')return attach('cash-proof');
   if(n.endsWith('/api/finance'))return api;
   if(n.endsWith('/page-navigation'))return {...real(n),open:url=>opened.push(url)};
   if(n.endsWith('/api/http'))return http;
   if(n.endsWith('/api/auth'))return auth;
   if(n.endsWith('/api-scope'))return ()=>http.routeScope||real(n)();
   if(n.endsWith('/account'))return {localDate:()=>today};
   return real(n);
  }
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,require:load,wx,console});
  return mod.exports;
 }
 const api={revisions:async()=>[],idemKey:()=> 'sticky-key',registerPayment:async(body,key)=>{calls.push({body,key});return {paymentId:'p-new'}},uploadVoucher:async()=> 'voucher'};
 const page={data:{view:'book',title:'项目账本',flowTab:'ledger',journeyEnabled:true,bookScope:'project:9007199254740999',bookName:'张先生乡墅',bookFlowTab:'employee',workbenchBooks:books,financialStages:stages,collectionDeclarations:[],reimbursementRows:[{id:'reim',payable_id:'reim',project_id:'9007199254740999',payer_name:'业务甲',stage:'设计费报销',remaining:140000,eligible_cents:240000,reimbursed_cents:100000,pay_date:'2026-11-17'}],platformRegister:{payables:[],refundable:[],expenseRefundable:[]}},options:{view:'book',bookScope:'project:9007199254740999'},__financeFacts:facts,setData(patch){for(const[k,v]of Object.entries(patch)){let d=this.data;const bits=k.replace(/\[(\d+)\]/g,'.$1').split('.');for(const f of bits.slice(0,-1))d=d[f]||(d[f]={});d[bits.at(-1)]=v}},loadPlatformFinance(){},refresh(){},syncPlatformTasks(){},loadDesignFees(){},paySourceRow(){},openBookEntry(){}};
 attach('platform-actions')(page,api,PF);attach('workbench')(page,api);page.installWorkbenchActions();const readWorkbench=page.loadWorkbench.bind(page);page.loadWorkbench=()=>{};attach('journey')(page,api);page.refreshJourney();return {page,calls,http,api,wx,auth,opened,readWorkbench};}
const event=(type,extra={})=>({currentTarget:{dataset:{type,...extra}}});
const qTree=p=>require('./role-page-runtime.cjs').render(path.resolve('miniprogram/pages/admin/finance-desk/journey.wxml'),p.data);
const qFlat=n=>n.flatMap(x=>[x,...qFlat(x.children||[])]);
const qText=n=>qFlat(n).map(x=>x.text||'').join('');
const qClass=(p,c)=>qFlat(qTree(p)).filter(n=>String(n.attrs?.class||'').split(/\s+/).includes(c));
const qClaim=(id,name,remaining,eligible=120000,paid=60000)=>({id,payer_name:name,remaining,eligible_cents:eligible,reimbursed_cents:paid,recovered_cents:0,stage:'差旅费',pay_date:'2026-12-16'});


const candidateExpense = {type:'ENGINEERING_EXPENSE', id:'9223372036854775806', projectId:'9007199254740999',
 payableId:'9223372036854775807', label:'原工程运输', date:'2026-11-17', amountCents:'600000'};
function expenseHarness(today) {
  delete require.cache[require.resolve('../miniprogram/pages/admin/finance-desk/payment-recovery')];
  const h = harness(today), storage = new Map();
  h.wx.getStorageSync = key => storage.get(key);
  h.wx.setStorageSync = (key, value) => storage.set(key, structuredClone(value));
  h.wx.removeStorageSync = key => storage.delete(key);
  h.page.openWorkbenchEntry(event('expense'));
  h.page.setData({ 'wbForm.name': '工地运输', 'wbForm.counterparty': '运输供应商', 'wbForm.amount': '6000',
    'wbForm.date': '2026-11-17', 'wbForm.accountName': '公司账户' });
  return { ...h, storage };
}

test('财务通用补记先识别原工程费用和已挂应付，明确核对后才提交独立费用', async () => {
  const h = expenseHarness(), requests = [];
  h.http.post = async (url, body, headers) => {
    requests.push({ url, body, headers });
    return url.endsWith('/candidates') ? { candidates: [candidateExpense] } : { id:'9223372036854775805' };
  };
  await h.page.submitJourneyEntry();
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /workbench\/entries\/candidates$/);
  const [row] = h.page.data.expenseReview.sources;
  assert.match(row.payableUrl, /homePayable=9223372036854775807&projectId=9007199254740999$/);
  assert.match(row.sourceUrl, /view=expenses&expenseId=9223372036854775806$/);
  const { render } = require('./role-page-runtime.cjs');
  const flat = nodes => nodes.flatMap(node => [node, ...flat(node.children)]);
  const controls = flat(render(path.resolve('miniprogram/pages/admin/finance-desk/journey-forms.wxml'), h.page.data));
  assert(controls.some(node => node.attrs?.bindtap === 'openExpenseCandidate' && node.attrs['data-action'] === 'payable'));
  assert(controls.some(node => node.attrs?.bindinput === 'expenseReason'));
  await h.page.submitJourneyEntry();
  assert.equal(requests.length, 1);
  h.page.expenseReason({ detail: { value: '同日另一辆车，实际运输批次不同' } });
  await h.page.submitJourneyEntry();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.independentReason, '同日另一辆车，实际运输批次不同');
  assert.equal(requests[1].headers['Idempotency-Key'], 'sticky-key');
  assert.equal(h.storage.size, 0);
});

test('旧后端确实没有预查接口时，财务确认后原登记照常使用同一个键', async () => {
  for (const type of ['expense','payable']) {
    const h=expenseHarness(), requests=[];
    h.page.setData({'wbForm.type':type});
    let confirm;
    h.wx.showModal=options=>{confirm=options;};
    h.http.post=async(url,body,headers,opts)=>{
      requests.push({url,body,headers,opts});
      if(url.endsWith('/candidates'))throw {statusCode:404,code:500,message:'No mapping'};
      return {id:'9223372036854775805'};
    };
    const pending=h.page.submitJourneyEntry();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(requests.length,1);
    assert.equal(requests[0].opts?.includeHttpStatus,true);
    assert.match(confirm?.content||'',/采购.*工程费用.*应付/);
    assert.equal(h.storage.size,0,'确认前不能保存或发送登记');
    confirm.success({confirm:true});
    await pending;
    assert.equal(requests.length,2);
    assert.match(requests[1].url,/workbench\/entries$/);
    assert.deepEqual(requests[1].body,JSON.parse(JSON.stringify(requests[0].body)));
    assert.equal(requests[1].headers['Idempotency-Key'],'sticky-key');
    assert.equal(h.storage.size,0);
  }
});

test('旧版预查提示取消、切岗位后迟到确认，都不登记且保留原草稿',async()=>{
  for (const stale of [false,true]) {
    const h=expenseHarness(), requests=[];
    let modal, authorized=true;
    h.http.sessionGuard=()=>()=>authorized;
    h.wx.showModal=options=>{modal=options;};
    h.http.post=async url=>{requests.push(url);throw {statusCode:404,code:404};};
    const pending=h.page.submitJourneyEntry();await new Promise(resolve=>setImmediate(resolve));
    assert.ok(modal);
    if(stale)authorized=false;
    modal.success({confirm:stale});
    await pending;
    assert.equal(requests.length,1);
    assert.equal(h.storage.size,0);
    assert.equal(h.page.data.wbForm.name,'工地运输');
  }
});

test('权限拒绝、普通业务找不到以及断网不允许按旧后端继续登记',async()=>{
  for(const error of [{statusCode:403,code:403},{statusCode:200,code:404},{statusCode:503,code:503},{code:-1}]){
    const h=expenseHarness(), requests=[];
    let modal=0;
    h.wx.showModal=()=>modal++;
    h.http.post=async url=>{requests.push(url);throw {...error,message:'当前无法完成核对'};};
    await h.page.submitJourneyEntry();
    assert.equal(modal,0);
    assert.equal(requests.length,1);
    assert.match(h.page.data.wbError,/当前无法完成核对/);
  }
});

test('预查返回无效数据不等于确认没有重复',async()=>{
  const h=expenseHarness(), requests=[];
  let modal=0;
  h.wx.showModal=()=>modal++;
  h.http.post=async url=>{requests.push(url);return {};};
  await h.page.submitJourneyEntry();
  assert.equal(modal,0);
  assert.equal(requests.length,1);
  assert.match(h.page.data.wbError,/核对结果无效/);
});

test('即使旧版预查入口不可用，最终登记返回重复提示时仍要按原键核对原单',async()=>{
  const h=expenseHarness(), writes=[];
  h.wx.showModal=options=>options.success({confirm:true});
  h.http.get=async()=>({state:'NOT_REGISTERED'});
  h.http.post=async(url,body,headers)=>{
    if(url.endsWith('/candidates'))throw {statusCode:404,code:404};
    writes.push({body,headers});
    if(writes.length===1)throw {code:1102000051,data:{state:'DUPLICATE_EXPENSE_REVIEW',candidates:[candidateExpense]}};
    return {id:'9223372036854775805'};
  };
  await h.page.submitJourneyEntry();
  assert.equal(h.page.data.expenseReview.sources[0].id,candidateExpense.id);
  h.page.expenseReason({detail:{value:'已按原单核对，独立另一笔'}});
  await h.page.submitJourneyEntry();
  assert.equal(writes.length,2);
  assert.equal(writes[0].headers['Idempotency-Key'],writes[1].headers['Idempotency-Key']);
  assert.equal(writes[1].body.independentReason,'已按原单核对，独立另一笔');
});

test('预查后新出现的疑似重复保留原键，后续弱网用同一冻结确认重试', async () => {
  const h = expenseHarness(), writes = [], lookups = [];
  h.http.get = async (url, args) => {lookups.push({ url, args });return { state:'NOT_REGISTERED' };};
  h.http.post = async (url, body, headers) => {
    if (url.endsWith('/candidates')) return { candidates: [] };
    writes.push({ url, body, headers });
    if (writes.length === 1) throw {code:1102000051, data:{state:'DUPLICATE_EXPENSE_REVIEW', candidates:[candidateExpense]}};
    if (writes.length === 2) throw {code:-1, message:'响应丢失'};
    return { id:'9223372036854775805' };
  };
  await h.page.submitJourneyEntry();
  assert.equal(h.page.data.paymentPending, false);
  assert.equal(h.page.data.expenseReview.sources[0].id, candidateExpense.id);
  assert.equal(lookups[0].args.key, 'sticky-key');
  h.page.expenseReason({ detail: { value: '相同金额的独立支出，原单对应另一地点' } });
  await h.page.submitJourneyEntry();
  assert.equal(h.page.data.paymentPending, true);
  await h.page.retryPendingPayment();
  assert.deepEqual(writes[2], writes[1]);
  assert.equal(writes[0].headers['Idempotency-Key'], writes[2].headers['Idempotency-Key']);
  assert.equal(h.storage.size, 0);
});

if(process.env.LEDGER_PAIR_DUPLICATE_FIXTURE)test('固定后端业务拒绝响应进入实际通用补记的原单核对',async t=>{
 const bytes=fs.readFileSync(process.env.LEDGER_PAIR_DUPLICATE_FIXTURE),fixture=JSON.parse(bytes);
 assert.equal(fixture.backendSha,process.env.LEDGER_PAIR_BACKEND_SHA||fixture.backendSha);
 t.diagnostic('Backend '+fixture.backendSha+', duplicate SHA-256 '+require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
 const command=fixture.request, envelope=typeof fixture.body==='string'?JSON.parse(fixture.body):fixture.body;
 const h=expenseHarness(command.date),writes=[];
 h.page.setData({wbForm:{...command,amount:(command.amountCents/100).toFixed(2),scopeLabel:'公司日常账'}});
 h.http.get=async()=>({state:'NOT_REGISTERED'});
 h.http.post=async(url,body,headers)=>{
  if(url.endsWith('/candidates'))return {candidates:[]};
  writes.push({url,body,headers});
  if(writes.length===1)throw {code:envelope.code,msg:envelope.msg,data:envelope.data};
  return {id:'9223372036854775805'};
 };
 await h.page.submitJourneyEntry();
 assert.equal(writes[0].url,fixture.path);
 assert.deepEqual(JSON.parse(JSON.stringify(writes[0].body)),command);
 assert.equal(h.page.data.expenseReview.sources[0].id,envelope.data.candidates[0].id);
 assert.equal(h.page.data.paymentPending,false);
 h.page.expenseReason({detail:{value:'同一商家另一笔小额支出，已核对。'}});
 await h.page.submitJourneyEntry();
 assert.equal(writes[0].headers['Idempotency-Key'],writes[1].headers['Idempotency-Key']);
 assert.equal(writes[1].body.independentReason,'同一商家另一笔小额支出，已核对。');
});
function correctionHarness(storage=new Map()) {
 delete require.cache[require.resolve('../miniprogram/pages/admin/finance-desk/payment-recovery')];
 const h=harness(),id='9007199254742999',first='9007199254743001',second='9007199254743002';
 h.wx.getStorageSync=k=>storage.get(k);h.wx.setStorageSync=(k,v)=>storage.set(k,structuredClone(v));h.wx.removeStorageSync=k=>storage.delete(k);
 h.page.__financeFacts={...facts,receipts:[{...facts.receipts[0],id,revisionVersion:1}]};h.page.refreshJourney();
 h.api.contractReceiptCorrection=async()=>({receiptId:id,stageId:first,revisionVersion:1,amountCents:40000,receivedDate:'2026-11-16',
  stages:[{stageId:first,label:'首期'},{stageId:second,label:'节点款'}],history:[]});
 return {...h,id,first,second,storage,open:()=>h.page.openRevision(event('',{id:'r-'+id}))};
}
test('合同收款修订沿原单展示日期和原合同期次，保留长ID与更正历史',async()=>{
 const h=correctionHarness();await h.open();const f=h.page.data.revisionForm;
 assert.equal(f.contract,true);assert.equal(f.receiptId,h.id);assert.equal(f.stageId,h.first);assert.equal(f.amount,'400.00');
 const {render}=require('./role-page-runtime.cjs'),flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
 const nodes=flat(render(path.resolve('miniprogram/pages/admin/finance-desk/journey-forms.wxml'),h.page.data));
 assert.ok(nodes.some(n=>n.tag==='picker'&&n.attrs['data-field']==='receivedDate'&&n.attrs.bindchange==='revisionInput'));
 assert.ok(nodes.some(n=>n.tag==='picker'&&n.attrs['data-field']==='stageId'&&n.attrs['range-key']==='label'));
 h.page.revisionInput({currentTarget:{dataset:{field:'stageId'}},detail:{value:'1'}});assert.equal(f.stageId,h.second);
 h.page.revisionInput({currentTarget:{dataset:{field:'receivedDate'}},detail:{value:'2026-11-15'}});assert.equal(f.receivedDate,'2026-11-15');
 for(const role of ['boss','owner','sales'])assert.equal(J.cashRows(h.page.__financeFacts,books,stages,role)[0].canRevise,false);
});
test('合同原单未能读取或身份变化时不能提交更正，迟到数据不回填',async()=>{
 const h=correctionHarness();let resolve;h.api.contractReceiptCorrection=()=>new Promise(r=>resolve=r);let alive=true;h.http.sessionGuard=()=>()=>alive;
 const loading=h.open();assert.equal(h.page.data.revisionForm.loading,true);let writes=0;h.api.correctContractReceipt=async()=>{writes++;return {receiptId:h.id};};
 await h.page.submitRevision();assert.equal(writes,0);alive=false;resolve({stageId:h.first,stages:[],history:[],revisionVersion:1,amountCents:30000});await loading;
 assert.equal(h.page.data.revisionForm.loading,true);
 const failed=correctionHarness();failed.api.contractReceiptCorrection=async()=>{throw Error('network');};await failed.open();
 assert.equal(failed.page.data.revisionForm.failed,true);assert.equal(failed.page.data.revisionHistory.status,'failed');
 await failed.page.submitRevision();assert.equal(failed.storage.size,0);
});
test('合同收款更正断网重开后查询同一原单并用冻结内容原键重试',async()=>{
 const h=correctionHarness();await h.open();const requests=[];
 h.page.data.revisionForm.amount='300';h.page.data.revisionForm.note='核对原回单';h.page.data.revisionForm.stageId=h.second;
 h.api.correctContractReceipt=async(body,key)=>{requests.push(JSON.stringify({body,key}));throw {code:-1};};
 await h.page.submitRevision();assert.equal(h.page.data.paymentPending,true);assert.equal(h.storage.size,1);
 h.page.revisionInput({currentTarget:{dataset:{field:'amount'}},detail:{value:'999'}});assert.equal(h.page.data.revisionForm.amount,'300');
 h.page.closeFinanceEntry();assert.equal(h.page.data.registerType,'revision');h.page.__disposed=true;
 const reopened=correctionHarness(h.storage);
 reopened.http.get=async(path,args)=>{assert.equal(path,'/franchise/sales/receipts/'+h.id+'/correction/registration-result');assert.equal(args.key,'sticky-key');return {state:'NOT_REGISTERED'};};
 reopened.api.correctContractReceipt=async(body,key)=>{requests.push(JSON.stringify({body,key}));return {receiptId:h.id,revisionVersion:2};};
 await reopened.page.resumePayment();assert.equal(reopened.page.data.paymentPending,true);
 await reopened.page.retryPendingPayment();assert.equal(requests.length,2);assert.equal(requests[0],requests[1]);
 assert.equal(reopened.page.data.paymentPending,false);assert.equal(h.storage.size,0);
 const sent=JSON.parse(requests[1]);assert.equal(sent.body.receiptId,h.id);assert.equal(sent.body.stageId,h.second);assert.equal(sent.body.amountCents,30000);
});
test('合同更正回执丢失但已成功时只查询原单，不再发写请求',async()=>{
 const h=correctionHarness();await h.open();h.page.data.revisionForm.note='核对回单';h.api.correctContractReceipt=async()=>{throw {code:-1};};
 await h.page.submitRevision();h.page.__disposed=true;const next=correctionHarness(h.storage);let writes=0;
 next.http.get=async()=>({receiptId:h.id,revisionVersion:2,replayed:true});next.api.correctContractReceipt=async()=>{writes++;};
 await next.page.resumePayment();assert.equal(writes,0);assert.equal(next.page.data.paymentPending,false);assert.equal(h.storage.size,0);
});
function openDeclaration(h, overrides={}) {
 const row={id:'9007199254741999',contract_id:'c',stage_id:'s',stage:'SIGN_AFTER',customer_name:'张先生',
  amount_cents:15000,received_date:'2026-11-17',transaction_no:'actual-bank-reference',voucher_file_id:'9007199254742000',
  method:'bank',account_name:null,status:'PENDING',requires_method_confirmation:false,...overrides};
 h.page.data.collectionDeclarations=[row];h.page.refreshJourney();
 const click=event('',{id:row.id});h.page.openJourneyDeclaration(click);return click;
}
test('原到账核实表单带入已有账户与方式，并只把实际补齐资料提交到原申报',async()=>{
 const h=harness(),click=openDeclaration(h,{account_name:'已申报账户',method:'other'}),writes=[];
 h.http.post=async(...args)=>{writes.push(JSON.parse(JSON.stringify(args)));return {receiptId:'9007199254742999'};};
 assert.deepEqual(JSON.parse(JSON.stringify(h.page.data.declarationForm)),{accountName:'已申报账户',method:'other'});
 const {render}=require('./role-page-runtime.cjs'),flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);
 let nodes=flatten(render(path.resolve('miniprogram/pages/admin/finance-desk/journey.wxml'),h.page.data));
 assert.ok(nodes.some(n=>n.tag==='input'&&n.attrs?.['data-field']==='accountName'&&n.attrs.bindinput==='declarationInput'));
 assert.ok(nodes.some(n=>n.tag==='picker'&&n.attrs?.['data-field']==='method'&&n.attrs.bindchange==='declarationInput'));
 h.page.declarationInput({currentTarget:{dataset:{field:'accountName'}},detail:{value:' '}});
 await h.page.confirmCollectionDeclaration(click);assert.equal(writes.length,0);assert.match(h.page.data.workbenchError,/实际收款账户/);
 h.page.declarationInput({currentTarget:{dataset:{field:'method'}},detail:{value:'1'}});
 h.page.journeyPick({currentTarget:{dataset:{field:'account'}},detail:{value:String(h.page.data.journeyAccounts.indexOf('现金'))}});
 await h.page.confirmCollectionDeclaration(click);
 assert.deepEqual(writes,[['/franchise/sales/collection-declarations/9007199254741999/confirm',{accountName:'现金',method:'cash'},{'Idempotency-Key':'sticky-key'}]]);
 assert.equal(h.page.data.journeyResult.id,'9007199254742999');assert.equal(h.page.data.journeyResult.amount,'150.00');
 assert.equal(h.page.data.declarationPending,false);assert.equal(h.page.__declarationPending,null);
});
test('到账核实回执丢失后冻结原申报账户方式和键，只能原样重试',async()=>{
 const h=harness(),click=openDeclaration(h,{account_name:'实际银行账户'}),writes=[];
 h.http.post=async(...args)=>{writes.push(JSON.parse(JSON.stringify(args)));if(writes.length===1)throw {code:-1};return {receiptId:'9007199254742999'};};
 await h.page.confirmCollectionDeclaration(click);assert.equal(h.page.data.declarationPending,true);assert.equal(h.page.data.wbBusy,false);
 const {render}=require('./role-page-runtime.cjs'),flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);
 const nodes=flatten(render(path.resolve('miniprogram/pages/admin/finance-desk/journey.wxml'),h.page.data));
 assert.ok(nodes.filter(n=>['input','picker'].includes(n.tag)).every(n=>n.attrs.disabled));
 assert.ok(nodes.find(n=>n.attrs?.bindtap==='returnCollectionDeclaration').attrs.disabled);
 h.page.declarationInput({currentTarget:{dataset:{field:'accountName'}},detail:{value:'另一账户'}});
 h.page.journeyPick({currentTarget:{dataset:{field:'account'}},detail:{value:'0'}});
 h.page.closeFinanceEntry();h.page.openWorkbenchEntry(event('receipt'));
 let definition;vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/index.js','utf8'),{Page:p=>definition=p,require:n=>n.endsWith('/api/auth')?h.auth:{},wx:h.wx});
 const before={view:h.page.data.view,origin:h.page.__entryOrigin,options:h.page.options,entryOptions:h.page.__entryOptions,command:h.page.__declarationPending};
 h.page.__platformActions=true;
 for(const key of ['finance-home','finance-books','profile']){
  assert.equal(definition.switchWorkspaceTab.call(h.page,{key}),true);
  assert.equal(h.page.data.view,before.view);assert.equal(h.page.__entryOrigin,before.origin);
  assert.equal(h.page.options,before.options);assert.equal(h.page.__entryOptions,before.entryOptions);
  assert.equal(h.page.__declarationPending,before.command);
 }
 assert.equal(h.page.data.journeyDeclaration.id,'9007199254741999');assert.equal(h.page.data.declarationForm.accountName,'实际银行账户');
 await h.page.confirmCollectionDeclaration(event('',{id:'9007199254741888'}));assert.equal(writes.length,1);
 h.page.data.declarationForm={accountName:'绕过输入处理器的更改',method:'other'};
 await h.page.confirmCollectionDeclaration(click);
 assert.deepEqual(writes[1],writes[0]);assert.equal(h.page.data.journeyResult.id,'9007199254742999');assert.equal(h.page.data.declarationPending,false);
});
test('到账核实被明确拒绝后可修改；切岗清空冻结命令并拒绝旧回执',async()=>{
 const h=harness(),click=openDeclaration(h,{account_name:'公司银行'}),writes=[];let sequence=0;
 h.api.idemKey=()=> 'confirm-'+(++sequence);
 h.http.post=async(...args)=>{writes.push(JSON.parse(JSON.stringify(args)));if(writes.length===1)throw {code:409,message:'原申报待核对'};return {receiptId:'9007199254742999'};};
 await h.page.confirmCollectionDeclaration(click);assert.equal(h.page.data.declarationPending,false);assert.equal(h.page.__declarationPending,null);
 h.page.declarationInput({currentTarget:{dataset:{field:'accountName'}},detail:{value:'核对后的实际账户'}});
 await h.page.confirmCollectionDeclaration(click);
 assert.notEqual(writes[0][2]['Idempotency-Key'],writes[1][2]['Idempotency-Key']);assert.equal(writes[1][1].accountName,'核对后的实际账户');
 const switched=harness();let generation=1,resolve;
 switched.http.sessionGuard=()=>{const original=generation;return()=>generation===original;};
 const old=openDeclaration(switched,{account_name:'旧岗位账户'});
 switched.http.post=()=>new Promise(done=>{resolve=done;});
 const pending=switched.page.confirmCollectionDeclaration(old);
 assert.equal(switched.page.data.wbBusy,true);
 let definition;vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/index.js','utf8'),{Page:p=>definition=p,require:n=>n.endsWith('/platform-todos-page')?require('../miniprogram/utils/platform-todos-page'):({})});
 switched.page.clearFinanceSnapshot=definition.clearFinanceSnapshot;generation++;
 definition.syncFinanceIdentity.call(switched.page,'another-finance-post');
 assert.equal(switched.page.__declarationPending,null);assert.equal(switched.page.data.declarationForm,null);
 assert.equal(switched.page.data.journeyDeclaration,null);assert.equal(switched.page.data.declarationPending,false);
 resolve({receiptId:'9007199254742999'});await pending;
 assert.equal(switched.page.data.journeyResult,null);assert.equal(switched.page.data.journeyDeclaration,null);assert.equal(switched.page.data.wbBusy,false);
});
test('旧待核实列表打开同一补齐表单，非财务和过期岗位不能确认',async()=>{
 const h=harness(),click=openDeclaration(h,{account_name:'原账户'});let writes=0;
 h.http.post=async()=>{writes++;return {receiptId:'9007199254742999'};};
 h.auth.currentApiPost=()=>({roleCode:'engineer'});await h.page.confirmCollectionDeclaration(click);assert.equal(writes,0);
 h.auth.currentApiPost=()=>({roleCode:'finance'});h.page.__declarationFormAlive=()=>false;
 await h.page.confirmCollectionDeclaration(click);assert.equal(writes,0);
 h.page.data.journeyEnabled=false;h.page.data.journeyDeclarations=[];h.page.data.journeyDeclaration=null;h.page.openJourneyDeclaration(click);
 assert.equal(h.page.data.journeyDeclaration.id,'9007199254741999');assert.equal(h.page.data.declarationForm.accountName,'原账户');
 const {render}=require('./role-page-runtime.cjs'),flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);
 let definition;vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/index.js','utf8'),{Page:p=>definition=p,require:n=>n.endsWith('/platform-todos-page')?require('../miniprogram/utils/platform-todos-page'):({})});
 const data={...definition.data,...h.page.data,ready:true,view:'flows',platformApiMode:true,designReceiptForm:null,bookEntryDetail:null,projectLedgerReadOnly:false};
 const nodes=flatten(render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),data));
 assert.equal(nodes.filter(n=>n.tag==='button'&&n.attrs?.bindtap==='confirmCollectionDeclaration').length,1);
 assert.ok(nodes.some(n=>n.tag==='input'&&n.attrs?.bindinput==='declarationInput'));
 const old=flatten(render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),{...data,journeyDeclaration:null}));
 assert.ok(old.some(n=>n.attrs?.bindtap==='openJourneyDeclaration'));
 assert.equal(old.filter(n=>n.attrs?.bindtap==='confirmCollectionDeclaration').length,0);
});
test('旧列表共享核实表单退回成功回原列表，迟到回执不关闭另一张原单',async()=>{
 for(const openAnother of [false,true]){
  const h=harness();h.page.data.journeyEnabled=false;h.page.data.view='reimbursements';h.page.options={view:'reimbursements'};
  const click=openDeclaration(h);let respond,resolve,refreshes=0;const writes=[];
  h.wx.showModal=options=>{respond=options.success;};h.page.loadWorkbench=()=>{refreshes++;};
  h.http.post=(...args)=>{writes.push(JSON.parse(JSON.stringify(args)));return new Promise(done=>{resolve=done;});};
  h.page.returnCollectionDeclaration(click);const pending=respond({confirm:true,content:' 请补齐原到账凭据 '});
  if(openAnother)openDeclaration(h,{id:'9007199254741888',account_name:'另一张原单账户'});
  resolve(true);await pending;
  assert.deepEqual(writes,[['/franchise/sales/collection-declarations/9007199254741999/return',{reason:'请补齐原到账凭据'},{'Idempotency-Key':'sticky-key'}]]);
  assert.equal(refreshes,1);assert.equal(h.page.data.view,'reimbursements');assert.equal(h.page.options.view,'reimbursements');
  if(openAnother){assert.equal(h.page.data.journeyDeclaration.id,'9007199254741888');assert.equal(h.page.data.declarationForm.accountName,'另一张原单账户');}
  else{assert.equal(h.page.data.journeyDeclaration,null);assert.equal(h.page.data.declarationForm,null);assert.equal(h.page.__entryOrigin,null);}
 }
});
test('到账退回弱网回执丢失，同一单沿用原原因与原请求，不要求再填',async()=>{
 const h=harness(),click=openDeclaration(h);let respond,modals=0,sequence=0,reads=0,appliedKey='',applies=0;
 const requests=[];h.api.idemKey=()=>String(++sequence);
 h.wx.showModal=options=>{modals++;respond=options.success;};h.page.loadWorkbench=()=>{reads++;};
 h.http.post=async(path,body,headers)=>{
  const key=headers['Idempotency-Key'];requests.push([path,body.reason,key]);
  if(!appliedKey){appliedKey=key;applies++;throw {code:-1,msg:'网络超时'};}
  if(key!==appliedKey)throw {code:400,msg:'原单不在待核实'};
  return true;
 };
 h.page.returnCollectionDeclaration(click);
 await respond({confirm:true,content:'请补原凭据'});
 assert.match(h.page.data.workbenchError,/退回结果待核对/);
 assert.equal(h.page.data.journeyDeclaration.id,'9007199254741999');
 await h.page.confirmCollectionDeclaration(click);assert.equal(requests.length,1);
 assert.match(h.page.data.workbenchError,/先核对这笔退回/);
 await h.page.returnCollectionDeclaration(click);
 assert.equal(modals,1);assert.equal(requests.length,2);assert.deepEqual(requests[0],requests[1]);
 assert.equal(reads,1);assert.equal(applies,1);assert.equal(h.page.data.journeyDeclaration,null);
});
test('到账退回切换财务身份后旧回执失效，切回原身份也必须重新确认',async()=>{
 const h=harness(),click=openDeclaration(h);let respond,release,modals=0,reads=0,toasts=0,sequence=0;
 const writes=[];h.page.__financeIdentity='finance-a';h.page.clearFinanceSnapshot=()=>{};
 h.api.idemKey=()=>String(++sequence);h.wx.showModal=options=>{modals++;respond=options.success;};
 h.wx.showToast=()=>{toasts++;};h.page.loadWorkbench=()=>{reads++;};
 h.http.post=(...args)=>{writes.push(JSON.parse(JSON.stringify(args)));return new Promise(resolve=>{release=resolve;});};
 h.page.returnCollectionDeclaration(click);const pending=respond({confirm:true,content:'原身份退回原因'});
 let definition;vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/index.js','utf8'),{Page:value=>definition=value,require:n=>n.endsWith('/platform-todos-page')?require('../miniprogram/utils/platform-todos-page'):({})});
 definition.syncFinanceIdentity.call(h.page,'finance-b');
 definition.syncFinanceIdentity.call(h.page,'finance-a');
 release(true);await pending;
 assert.deepEqual([reads,toasts],[0,0]);
 const nextClick=openDeclaration(h);h.http.post=async(...args)=>{writes.push(JSON.parse(JSON.stringify(args)));return true;};
 h.page.returnCollectionDeclaration(nextClick);
 assert.equal(modals,2,'旧身份命令不得在切回后静默重放');
 await respond({confirm:true,content:'重新确认退回原因'});
 assert.equal(writes.length,2);assert.notEqual(writes[0][2]['Idempotency-Key'],writes[1][2]['Idempotency-Key']);
});
test('到账退回旧弹窗经过身份来回切换后不能发起写入',async()=>{
 const h=harness(),click=openDeclaration(h);let respond,modals=0,writes=0;
 h.page.__financeIdentity='finance-a';h.page.clearFinanceSnapshot=()=>{};
 h.wx.showModal=options=>{modals++;respond=options.success;};h.http.post=async()=>{writes++;return true;};
 h.page.returnCollectionDeclaration(click);const staleRespond=respond;
 let definition;vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/index.js','utf8'),{Page:value=>definition=value,require:n=>n.endsWith('/platform-todos-page')?require('../miniprogram/utils/platform-todos-page'):({})});
 definition.syncFinanceIdentity.call(h.page,'finance-b');definition.syncFinanceIdentity.call(h.page,'finance-a');
 await staleRespond({confirm:true,content:'旧身份弹窗原因'});assert.equal(writes,0);
 const nextClick=openDeclaration(h);h.page.returnCollectionDeclaration(nextClick);
 assert.equal(modals,2);await respond({confirm:true,content:'当前身份重新确认'});assert.equal(writes,1);
});
test('task targets retain original records and display remaining payment instead of full agreement',()=>{const {page}=harness();page.data.journeyPayables=[{id:'123',canPay:true,projectName:'张先生乡墅',name:'设计费',remainingText:'600.00',paidCents:180000}];assert.equal(page.financeTaskTarget('fr-design-fin:123').row.id,'123');const card=page.presentFinanceTask({key:'fr-design-fin:123'});assert.equal(card.name,'张先生乡墅 · 设计费');assert.equal(card.amount,'¥600.00');assert.equal(card.status,'部分付款');assert.equal(page.financeTaskTarget('fr-design-fin:123:other'),null);});
test('home task opens original payment and returns to home; completed task never opens an empty form',()=>{const {page}=harness();page.data.view='desk';page.data.journeyPayables=[{id:'123',canPay:true,remainingCents:60000,totalCents:240000,paidCents:180000,label:'设计费',scope:'company',projectName:'公司日常账'}];page.openFinanceTask(event('',{key:'fr-design-fin:123'}));assert.equal(page.data.registerForm.payableId,'123');assert.equal(page.data.journeyReturnLabel,'返回财务首页');page.closeFinanceEntry();assert.equal(page.data.view,'desk');page.data.journeyPayables[0].canPay=false;page.openFinanceTask(event('',{key:'fr-design-fin:123'}));assert.equal(page.data.registerType,'');assert.equal(page.data.view,'desk');});
test('cash listing matches company totals and excludes employee advances and personal refunds',()=>{const rows=J.cashRows(facts,books,stages,'finance');assert.equal(rows.length,3);assert.equal(rows.reduce((n,r)=>n+(r.sign==='+'?1:-1)*r.amount_cents,0),85000);assert.equal(PF.metrics(facts.receipts,facts.payments,facts.refunds,'2026-11').net,'850.00');assert.equal(rows.find(r=>r.type==='PAYMENT').name,'材料采购');assert.equal(rows.find(r=>r.type==='RECEIPT').projectName,'张先生乡墅');});
test('cash search, month and direction preserve record identity',()=>{const rows=J.cashRows(facts,books,stages,'finance');assert.equal(J.filterCash(rows,{month:'2026-10'}).length,0);assert.equal(J.filterCash(rows,{month:'2026-11',keyword:'材料商',direction:'out'})[0].id,'p');assert.equal(J.filterCash(rows,{scope:'project:9007199254740999'}).length,3);});
test('engineering uses company payment and snowflake identifiers survive selection',()=>{const q=J.payableRows(facts,books,stages)[0];assert.equal(q.allowEmployee,false);assert.equal(q.remainingCents,35000);assert.equal(q.scope,'project:9007199254740999');const {page}=harness();page.openRegister(event('payment'));page.selectJourneyPayable(q);assert.equal(page.data.registerForm.payableId,'q');assert.equal(page.data.registerForm.amount,'350.00');assert.equal(page.data.registerForm.fundingType,'COMPANY');});
const dueStage='9007199254741921',dueProject='9007199254740999',dueContract='9007199254741296';
function dueReceipt(projectId=dueProject) {
  const h=harness(),p=h.page;
  const appPath='/pages/admin/finance-desk/index?view=flows&tab=receivables&homeStage='+dueStage+(projectId?'&projectId='+projectId:'');
  const row=require('../miniprogram/utils/platform-todos').rowOf({key:'fr-fin-workbench:receivable:'+dueStage,
    title:'张先生 · 首笔收款待确认',amountCents:100000,actionable:true,appPath});
  Object.defineProperty(h.http,'routeScope',{get:()=>String(h.http.currentPostId())});
  h.auth.currentApiPost=()=>({roleCode:'finance',orgType:'store',permissions:['franchise:fin:register']});
  p.__financeIdentity=p.__ledgerRouteIdentity=h.http.routeScope;
  p.__homeStageLedgerState='ready';p.data.platformFinance={status:'ready'};
  p.data.platformTodos={rows:[row]};p.data.view='desk';
  // financial-stages 只有合同编号，工程编号由账本的 sale_contract_id 关联。
  p.data.financialStages=[{id:dueStage,contract_id:dueContract,customer_name:'张先生',stage:'STAGE_1',
    label:'首期款',sequence:1,plan_version:3,can_collect:true,amount_cents:200000,collected_cents:100000}];
  p.data.workbenchBooks=projectId?[books[0],{...books[1],project_id:projectId,sale_contract_id:dueContract}]:[books[0]];
  h.go=[];p.go=e=>h.go.push(e.currentTarget.dataset.url);
  h.http.post=(...args)=>{h.calls.push(args);throw Error('查看待办不能登记流水');};
  h.click=()=>p.openFinanceTask({detail:{item:{key:row.key,url:row.path}}});
  h.route=()=>{p.options={view:'flows',tab:'receivables',homeStage:dueStage,projectId};
    p.data.view='flows';p.data.flowTab='receivables';p.__messageWorkbenchReady=true;p.refreshJourney();};
  return {...h,row,appPath};
}
test('首页合同期次链接核实原工程和版本，错误归属或过期版本不能打开登记',()=>{
 const route=require('../miniprogram/utils/home-source-url');
 for(const change of ['same','project','version']){
  const h=dueReceipt(),p=h.page;
  const url=route({source_type:'receivable',id:dueStage,project_id:change==='project'?'99':dueProject,plan_version:change==='version'?2:3},'finance');
  p.options=Object.fromEntries(new URLSearchParams(url.split('?')[1]));
  p.data.view='flows';p.data.flowTab='receivables';p.__messageWorkbenchReady=true;p.refreshJourney();
  if(change==='same'){
   assert.equal(p.data.wbForm.stageId,dueStage);
   assert.equal(p.data.wbForm.scope,'project:'+dueProject);
  }else{
   assert.ok(!p.data.wbForm,change);assert.ok(p.data.homeStageNotice,change);
  }
  assert.deepEqual(h.calls,[]);
 }
});
test('工程申报和确认收款沿用原工程，旧合同账本不能改写归属',()=>{
 const h=dueReceipt(),p=h.page,project='9223372036854775807';
 const row={id:'301',stage_id:dueStage,contract_id:dueContract,project_id:project,project_name:'原申报工程',amount_cents:10000};
 p.data.collectionDeclarations=[row];p.data.view='flows';p.data.flowTab='receivables';
 p.refreshJourney();
 assert.equal(p.data.journeyDeclarations[0].scope,'project:'+project);
 assert.ok(qText(qTree(p)).includes('原申报工程'));
 const receipt={...facts.receipts[0],projectId:project,projectName:'原申报工程',sourceRef:'sale:'+dueContract+':SIGN_AFTER:r'};
 const [cash]=J.cashRows({receipts:[receipt]},p.data.workbenchBooks,p.data.financialStages,'finance');
 assert.equal(cash.scope,'project:'+project);assert.equal(cash.projectName,'原申报工程');
 p.data.collectionDeclarations=[{...row,project_id:null,project_name:null}];p.refreshJourney();
 assert.equal(p.data.journeyDeclarations[0].projectName,books[1].name);
 p.data.collectionDeclarations=[{...row,project_id:null,project_name:null,requires_method_confirmation:true}];p.refreshJourney();
 assert.equal(p.data.journeyDeclarations[0].projectName,'原工程待核实');
 assert.equal(p.data.journeyDeclarations[0].scope,'contract:'+dueContract);
});
test('申报深链按编号和原工程唯一匹配，保留缺少工程参数的旧入口',()=>{
 const route=require('../miniprogram/utils/home-source-url');
 for(const change of ['same','project','missing','duplicate','unsafe','switched','readonly','legacy']){
  const h=dueReceipt(),p=h.page;
  const id='9007199254740992';
  const url=route({source_type:'declaration',source_id:id,project_id:change==='legacy'?null:dueProject},'finance');
  p.options=Object.fromEntries(new URLSearchParams(url.split('?')[1]));
  assert.equal(p.options.projectId,change==='legacy'?undefined:dueProject);
  const row={id,stage_id:dueStage,contract_id:dueContract,project_id:dueProject,amount_cents:10000};
  if(change==='project')row.project_id='99';
  if(change==='switched')p.__ledgerRouteIdentity='999';
  if(change==='readonly')p.data.projectLedgerReadOnly=true;
  if(change==='missing'||change==='legacy')row.project_id=null;
  p.data.collectionDeclarations=change==='duplicate'?[{...row,project_id:'99'},row]:[row];
  if(change==='unsafe')p.data.collectionDeclarations.unshift({...row,id:Number(id),project_id:'99'});
  p.data.view='flows';p.data.flowTab='receivables';p.__messageWorkbenchReady=true;p.refreshJourney();
  if(change==='same'||change==='legacy')assert.equal(p.data.journeyDeclaration.id,id);
  else {assert.ok(!p.data.journeyDeclaration,change);assert.ok(p.data.workbenchError,change);}
  assert.deepEqual(h.calls,[]);
 }
});
test('门店财务首页及待办列表跳转到本项目首期收款，重新核对后只打开原表单',()=>{
  const h=dueReceipt(),p=h.page,card=p.presentFinanceTask(h.row);
  assert.equal(card.actionLabel,'去确认');assert.equal(card.status,'待确认收款');
  h.click();
  p.data.view='tasks';p.openFinanceTask(event('',{key:h.row.key,url:h.row.path}));
  assert.deepEqual(h.go,[h.appPath,h.appPath]);assert.equal(p.data.wbForm,undefined);
  h.route();
  assert.equal(p.data.wbForm.type,'receipt');assert.equal(p.data.wbForm.scope,'project:'+dueProject);
  assert.equal(p.data.wbForm.stageId,dueStage);assert.equal(p.data.journeyStage.remainingText,'1,000.00');
  assert.equal(p.data.wbForm.amount,undefined);assert.equal(p.data.wbForm.accountName,'');assert.deepEqual(h.calls,[]);
});
test('业务已提交但工程尚未建档时，首笔待办按合同和期次打开，不自动登记',()=>{
  const h=dueReceipt(''),p=h.page;
  h.click();assert.deepEqual(h.go,[h.appPath]);
  h.route();assert.equal(p.data.wbForm.type,'receipt');
  assert.equal(p.data.wbForm.scope,'contract:'+dueContract);assert.equal(p.data.wbForm.stageId,dueStage);
  assert.equal(p.data.wbForm.amount,undefined);assert.deepEqual(h.calls,[]);
});
test('财务岗位变更、只读、待办撤销和原单路径不匹配都不打开收款',()=>{
  for(const change of ['post','role','readonly','cancel','disabled','otherStage','busy']){
    const h=dueReceipt(),p=h.page;
    if(change==='post')h.http.currentPostId=()=>124;
    if(change==='role')h.auth.currentApiPost=()=>({roleCode:'sales',orgType:'store'});
    if(change==='readonly')p.data.projectLedgerReadOnly=true;
    if(change==='cancel')p.data.platformTodos.rows=[];
    if(change==='disabled')h.row.clickable=false;
    if(change==='otherStage')h.row.path=h.row.path.replace(dueStage,'22');
    if(change==='busy')p.data.paymentPending=true;
    h.click();assert.deepEqual(h.go,[],change);assert.deepEqual(h.calls,[]);
  }
});
test('到期收款保留服务端状态和版本，拒绝过期点击和与原单不符的链接',()=>{
  const h=dueReceipt(''),p=h.page;
  h.row.status='逾期收款待核对';
  h.row.path=h.appPath+'&homeStageVersion=3';
  const card=p.presentFinanceTask(h.row);
  assert.equal(card.status,h.row.status);
  p.openFinanceTask(event('',{task:'1',key:h.row.key}));
  assert.deepEqual(h.go,[h.row.path]);
  p.openFinanceTask({detail:{item:{key:h.row.key,url:h.appPath}}});
  for(const url of [h.appPath+'&homeStageVersion=',h.appPath+'&homeStageVersion=3&homeStageVersion=1',
    h.appPath+'&projectId=0',h.appPath.replace(dueStage,'22')]){
    h.row.path=url;h.click();
  }
  assert.deepEqual(h.go,[h.appPath+'&homeStageVersion=3']);assert.deepEqual(h.calls,[]);
});
test('旧首款链接不能绕过岗位、账本、计划版本和服务端授权核对，已有申报也不例外',()=>{
  for(const change of ['profile','readonly','denied','missing','version','failed']){
    const h=dueReceipt(),p=h.page;
    p.data.collectionDeclarations=[{id:'301',stage_id:dueStage,project_id:dueProject,amount_cents:10000}];
    if(change==='profile')h.auth.currentApiPost=()=>({roleCode:'finance',orgType:'store',permissions:[]});
    if(change==='readonly')p.data.projectLedgerReadOnly=true;
    if(change==='denied')p.data.financialStages[0].can_collect=false;
    if(change==='missing')delete p.data.financialStages[0].can_collect;
    if(change==='version')delete p.data.financialStages[0].plan_version;
    if(change==='failed')p.__homeStageLedgerState='failed';
    h.route();
    assert.ok(!p.data.wbForm,change);assert.ok(!p.data.journeyDeclaration,change);
    assert.ok(p.data.homeStageNotice,change);assert.deepEqual(h.calls,[]);
  }
});
test('关闭原申报后刷新不重复打开，手动再点同一期仍须核实收款权限',()=>{
  const h=dueReceipt(),p=h.page;
  p.data.collectionDeclarations=[{id:'301',stage_id:dueStage,project_id:dueProject,amount_cents:10000}];
  h.route();assert.equal(p.data.journeyDeclaration.id,'301');
  p.closeFinanceEntry();p.refreshJourney();
  assert.ok(!p.data.journeyDeclaration);assert.ok(!p.data.wbForm);
  p.data.financialStages[0].can_collect=false;
  p.collectJourneyStage(event('',{id:dueStage}));
  assert.ok(!p.data.wbForm);assert.ok(!p.data.journeyDeclaration);assert.match(p.data.homeStageNotice,/权限未确认/);
  assert.deepEqual(h.calls,[]);
});
test('进入收款时已有申报先核实，已收清、换项目或换岗时不打开登记表',()=>{
  for(const change of ['pending','several','wrongProject','wrongContract','duplicate','paid','project','post']){
    const h=dueReceipt(),p=h.page;
    const declaration={id:'301',stage_id:dueStage,project_id:dueProject,amount_cents:10000,received_date:'2026-11-17',customer_name:'张先生'};
    if(change==='pending')p.data.collectionDeclarations=[declaration];
    if(change==='several')p.data.collectionDeclarations=[declaration,{...declaration,id:'302'}];
    if(change==='wrongProject')p.data.collectionDeclarations=[{...declaration,project_id:'99'}];
    if(change==='wrongContract')p.data.collectionDeclarations=[{...declaration,contract_id:'99'}];
    if(change==='duplicate')p.data.collectionDeclarations=[{...declaration,stage_id:'22'},declaration];
    if(change==='paid')p.data.financialStages[0].collected_cents=200000;
    if(change==='project')p.data.workbenchBooks[1].project_id='99';
    if(change==='post')p.__ledgerRouteIdentity='999';
    h.route();
    assert.ok(!p.data.wbForm,change);
    if(change==='pending')assert.equal(p.data.journeyDeclaration.id,'301');
    else {assert.ok(!p.data.journeyDeclaration,change);assert.ok(p.data.homeStageNotice,change);}
    assert.deepEqual(h.calls,[]);
  }
});

test('V3 02 业主收款只按已核项目关系把原期次收在同一张卡片',()=>{
 const {page,auth,http}=harness(),render=require('./role-page-runtime.cjs').render;
 auth.currentApiPost=()=>({orgType:'store',roleCode:'finance',orgId:'17',permissions:['franchise:fin:register']});
 http.routeScope='org:17';page.__financeIdentity='org:17';
 Object.assign(page.data,{view:'flows',flowTab:'receivables',journeyEnabled:true,journeyDeclarations:[],
   workbenchBooks:[{scope:'company'},{scope:'project:101',customer_id:'42',sale_contract_id:'80',project_id:'101'},
   {scope:'project:102',customer_id:'42',sale_contract_id:'83',project_id:'102'},
   {scope:'project:103',customer_id:'42',sale_contract_id:'83',project_id:'103'}]});
 const stage=(id,contract_id,sequence,extra={})=>({id,contract_id,sequence,customer_id:'42',customer_name:'同名长业主示例',can_collect:true,
   stageLabel:'原期次'+id,amount_cents:250000,collected_cents:0,...extra});
 page.data.financialStages=[stage('9007199254740999','80',2,{can_collect:false}),stage('9007199254740998','80',1),
  stage('25','81',1),stage('31','83',1),stage('32','83',2),stage('35','84',1,{customer_id:null}),
  stage('45','81',2,{company_id:'99'})];
 page.refreshJourney();
 const snapshot=page.data.receivableCards||[];
 assert.equal(snapshot.length,5);
 assert.deepEqual(Array.from(snapshot[0].stages,x=>x.id),['9007199254740998','9007199254740999']);
 assert.equal(snapshot[0].stages[0].remainingText,'2,500.00');
 assert.equal(snapshot[0].stages[1].canCollect,false);
 assert.equal(snapshot[0].stages[1].canAllocate,true);
 assert.equal(snapshot[2].stages[0].canCollect,false);
 const wxml=path.resolve('miniprogram/pages/admin/finance-desk/journey.wxml');
 const flat=n=>n.flatMap(x=>[x,...flat(x.children||[])]);
 let nodes=flat(render(wxml,page.data));
 assert.deepEqual(nodes.filter(x=>x.attrs?.bindtap==='collectJourneyStage').map(x=>x.attrs['data-id']),
  ['9007199254740998','25']);
 assert.ok(nodes.some(x=>x.attrs?.bindtap==='openContractChange'&&x.attrs['data-id']==='80'));
 page.toggleReceivableGroup({currentTarget:{dataset:{key:snapshot[0].key}}});
 nodes=flat(render(wxml,page.data));
 assert.ok(!nodes.some(x=>x.attrs?.bindtap==='collectJourneyStage'&&x.attrs['data-id']==='9007199254740998'));
 http.routeScope='org:19';page.refreshJourney();
 assert.equal(page.data.receivableCards.length,0);
});

test('采购原账精确选中本项目应付，锁定已付不开放登记',()=>{
  const {page}=harness();
  page.options={...page.options,view:'flows',tab:'payables',homePayable:'q',projectId:'9007199254740999'};
  page.__messageWorkbenchReady=true;
  page.__financeFacts={...facts,payables:[facts.payables[0],{...facts.payables[0],id:'wrong',projectId:'9007199254740998',totalCents:70000,recipient:'错误项目'},facts.payables[1]]};
  page.refreshJourney();
  page.openRegister(event('payment'));
  page.selectJourneyPayable(page.data.journeyPayables.find(row=>row.id==='q'));
  assert.equal(page.data.registerForm.payableId,'q');
  assert.equal(page.data.registerForm.amount,'350.00');
  assert.equal(page.data.journeyReturnLabel,'返回项目账本');

  const lockedPage=harness().page;
  lockedPage.options={...lockedPage.options,view:'flows',tab:'payables',homePayable:'locked',projectId:'9007199254740999'};
  lockedPage.__messageWorkbenchReady=true;
  lockedPage.__financeFacts={receipts:[],payments:[{id:'paid',payableId:'locked',status:'已核实',amountCents:50000,payDate:'2026-11-17',fundingType:'COMPANY'}],refunds:[],payables:[{id:'locked',projectId:'9007199254740999',totalCents:50000,stage:'engineering',status:'进行中'}]};
  lockedPage.refreshJourney();
  if(!lockedPage.data.registerForm)lockedPage.data.registerForm={};
  assert.equal(lockedPage.data.registerForm.payableId,undefined);
  assert.equal(lockedPage.data.bookEntryDetail?.id,'paid');
  assert.equal(lockedPage.data.bookEntryDetail?.amount,'500.00');
  assert.ok(!lockedPage.data.wbForm);
});
test('switching an existing payment form to manual creates exactly one active form and returns to the original book tab',()=>{const {page}=harness();page.openRegister(event('payment'));page.openWorkbenchEntry(event('expense'));assert.equal(page.data.registerType,'');assert.equal(page.data.wbForm.type,'expense');assert.equal(page.data.wbForm.scope,'project:9007199254740999');page.closeFinanceEntry();assert.equal(page.data.view,'book');assert.equal(page.data.bookFlowTab,'employee');assert.equal(page.options.bookScope,'project:9007199254740999');assert.equal(page.data.wbForm,null);});
test('receipt cancel and successful result preserve the project return destination',()=>{const {page}=harness();page.openWorkbenchEntry(event('receipt'));page.financeEntrySaved('receipt',{amount:'500',scope:page.data.bookScope,scopeLabel:'张先生乡墅',name:'首款'},{receiptId:'1234567890123456789'});assert.equal(page.data.journeyResult.key,'r-1234567890123456789');page.closeFinanceEntry();assert.equal(page.data.view,'book');assert.equal(page.data.bookScope,'project:9007199254740999');});
test('home and reimbursement entry returns do not inherit an earlier form origin',()=>{const {page}=harness();page.data.view='desk';page.data.title='财务工作台';page.openRegister(event('reimbursement'));assert.equal(page.data.view,'reimbursements');assert.equal(page.__entryOrigin,null);page.reimburseEmployee(event('',{id:'reim'}));assert.equal(page.data.registerForm.reimbursement,true);assert.equal(page.data.registerForm.amount,'1400.00');assert.equal(page.data.registerForm.allowEmployee,false);page.closeFinanceEntry();assert.equal(page.data.view,'reimbursements');});
test('supplement and allocation forms restore the originating view',()=>{for(const name of ['openFinanceSupplement','openReceiptAllocation','openPayableAdjustment','createFinanceBook']){const {page}=harness();page[name](event('',{id:'s',kind:'receipt'}));assert.ok(page.data.wbForm,name);page.closeFinanceEntry();assert.equal(page.data.view,'book',name);assert.equal(page.data.bookFlowTab,'employee',name);}});
test('validation blocks missing source/account, excess payment and future dates without posting',()=>{const {page,calls}=harness();page.openRegister(event('payment'));page.submitJourneyRegister();assert.equal(page.data.journeyErrorField,'source');page.selectJourneyPayable(J.payableRows(facts,books,stages)[0]);page.data.registerForm.amount='351';page.submitJourneyRegister();assert.equal(page.data.journeyErrorField,'amount');page.data.registerForm.amount='200';page.submitJourneyRegister();assert.equal(page.data.journeyErrorField,'account');page.data.registerForm.accountName='公司银行';page.data.registerForm.payDate='2026-12-01';page.submitJourneyRegister();assert.equal(page.data.journeyErrorField,'date');assert.equal(calls.length,0);});
test('pending owner declaration blocks a duplicate manual collection but leaves the form open',()=>{const {page}=harness();page.openWorkbenchEntry(event('receipt'));page.data.wbForm={...page.data.wbForm,scope:'project:9007199254740999',stageId:'s',name:'首款',amount:'1000',date:'2026-11-17',accountName:'公司银行'};page.data.journeyReceiptPending=[{amount_cents:100000,date:'2026-11-17'}];page.submitJourneyEntry();assert.equal(page.data.journeyErrorField,'amount');assert.match(page.data.wbError,/先核实/);assert.ok(page.data.wbForm);});
test('payment submission retains source and saves a useful result without creating another expense',async()=>{const {page,calls}=harness();page.openRegister(event('payment'));page.selectJourneyPayable(J.payableRows(facts,books,stages)[0]);page.data.registerForm.amount='200';page.data.registerForm.accountName='公司银行';page.submitJourneyRegister();await new Promise(r=>setImmediate(r));assert.equal(calls.length,1);assert.equal(calls[0].body.payableId,'q');assert.equal(calls[0].body.fundingType,'COMPANY');assert.equal(page.data.journeyResult.key,'p-p-new');assert.equal(page.data.journeyResult.scope,'project:9007199254740999');assert.equal(page.data.registerType,'');});

test('employee advance retains its original payment for a refund and returns to employee tab',async()=>{const {page}=harness();page.data.reimbursementRows[0].origin_payment_id='personal';page.data.platformRegister.expenseRefundable=[{id:'personal',amountCents:240000,refundableCents:230000,label:'设计费垫付'}];page.refreshJourney();await page.openEmployeeAdvance(event('',{id:'reim'}));assert.equal(page.data.bookEntryDetail.type,'ADVANCE');assert.equal(page.data.bookEntryDetail.canRefund,true);page.refundBookEntry();assert.equal(page.data.registerType,'expense-refund');assert.equal(page.data.registerForm.paymentId,'personal');assert.equal(page.data.journeyRefund.remainingText,'2,300.00');assert.equal(page.data.registerForm.refundFundingType,undefined);page.closeFinanceEntry();assert.equal(page.data.bookFlowTab,'employee');assert.equal(page.data.bookScope,'project:9007199254740999');});

test('receipt revision opens from a book and keeps the original tab, with return blocked while saving',async()=>{const {page}=harness();page.__financeFacts={...facts,receipts:facts.receipts.map(r=>({...r,sourceType:'manual'}))};page.refreshJourney();page.openRevision(event('',{id:'r-r'}));await new Promise(r=>setImmediate(r));assert.equal(page.data.registerType,'revision');assert.equal(page.data.revisionHistory.status,'empty');const runtime=require('./role-page-runtime.cjs');const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);const nodes=flat(runtime.render(path.resolve('miniprogram/pages/admin/finance-desk/journey-forms.wxml'),{...page.data,wbForm:null}));assert.ok(nodes.some(n=>n.tag==='input'&&n.attrs?.['data-field']==='amount'));assert.ok(nodes.some(n=>n.tag==='button'&&n.attrs?.bindtap==='submitRevision'));page.data.revisionBusy=true;page.returnFinanceEntry();assert.equal(page.data.registerType,'revision');page.data.revisionBusy=false;page.returnFinanceEntry();assert.equal(page.data.view,'book');assert.equal(page.data.bookFlowTab,'employee');assert.equal(page.data.registerType,'');});

test('refund review blocks commission payment both in list and a stale open form',async()=>{const {page,calls,http}=harness();page.__financeFacts={receipts:[],payments:[],refunds:[],payables:[{id:'123',projectId:'9007199254740999',sourceType:null,stage:'performance',agreementRef:'perf-commission:policy:v2',totalCents:15000,status:'进行中'}]};page.__commissionStages=[{payableId:'123',eligible:true,reviewDue:false}];page.refreshJourney();const q=page.data.journeyPayables[0];assert.equal(q.canPay,true);page.openRegister(event('payment'));page.selectJourneyPayable(q);page.data.registerForm.accountName='公司银行';http.get=async()=>[{stages:[{payableId:'123',eligible:false,reviewDue:true}]}];await page.submitJourneyRegister();assert.equal(calls.length,0);assert.match(page.data.registerError,/由老板核对/);page.__commissionStages=[{payableId:'123',eligible:false,reviewDue:true}];page.refreshJourney();assert.equal(page.data.journeyPayables[0].canPay,false);assert.equal(page.data.journeyPayables[0].commissionHold,true);});
test('应付列表按原单权限显示操作，按钮保留单据长 ID',()=>{
 const {render}=require('./role-page-runtime.cjs');
 const resolve=require('node:path').resolve;
 const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children)]);
 const rows=[{id:'9007199254740993',name:'水泥',canPay:true,canAdjust:true,canAssign:false},{id:'9007199254740995',name:'中砂',canPay:false,canAdjust:false,canAssign:true,commissionHold:true}];
  const data={ready:true,view:'flows',flowTab:'payables',journeyEnabled:false,registerType:'',wbForm:null,designReceiptForm:null,platformApiMode:true,platformFinance:{status:'ready'},rows};
  const nodes=flatten(render(resolve('miniprogram/pages/admin/finance-desk/index.wxml'),data));
  const cards=nodes.filter(n=>String(n.attrs?.class||'').split(' ').includes('fin-flow-row'));assert.equal(cards.length,2);
  for(let i=0;i<2;i++){
   const buttons=flatten(cards[i].children).filter(n=>n.tag==='button'&&n.attrs['data-id']);
   assert.deepEqual(buttons.map(n=>n.attrs['data-id']),Array(buttons.length).fill(rows[i].id));
   assert.equal(buttons.some(n=>n.attrs.bindtap==='assignPayableBook'),rows[i].canAssign);
   assert.equal(buttons.some(n=>n.attrs.bindtap==='openPayableAdjustment'),rows[i].canAdjust);
   assert.equal(buttons.some(n=>n.attrs.bindtap==='paySourceRow'),rows[i].canPay);
  }
});

test('采购原账入口只渲染本项目目标应付的可读或可办理入口',()=>{
 const {render}=require('./role-page-runtime.cjs');
 const resolve=require('node:path').resolve;
 const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children)]);
 const rows=[
  {id:'9007199254741001',projectId:'9007199254741000',name:'本项目已付材料',canPay:false,paidCents:50000,totalCents:50000,remainingCents:0},
  {id:'9007199254741002',projectId:'9007199254741000',name:'本项目待付材料',canPay:true,paidCents:0,totalCents:50000,remainingCents:50000}
 ];
 const data={ready:true,view:'flows',flowTab:'payables',journeyEnabled:false,registerType:'',wbForm:null,designReceiptForm:null,platformApiMode:true,platformFinance:{status:'ready'},rows};
 const nodes=flatten(render(resolve('miniprogram/pages/admin/finance-desk/index.wxml'),data));
 const cards=nodes.filter(n=>String(n.attrs?.class||'').split(' ').includes('fin-flow-row'));
 assert.equal(cards.length,2);
 assert.equal(flatten(cards[0].children).some(n=>n.attrs?.bindtap==='paySourceRow'),false);
 assert.equal(flatten(cards[1].children).some(n=>n.attrs?.bindtap==='paySourceRow'),true);
});

test('late commission eligibility cannot register an edited, cancelled or switched entry',async()=>{
 for(const change of ['cancel','edit','post','hide','unload']){
  const {page,http,calls}=harness();
  let release;
  http.get=()=>new Promise(resolve=>{release=resolve;});
  page.openRegister(event('payment'));
  page.data.journeyPayment={sourceType:'performance',remainingCents:10000};
  Object.assign(page.data.registerForm,{payableId:'A',amount:'10',accountName:'公司',payDate:'2026-11-17'});
  const request=page.submitJourneyRegister();
  if(change==='cancel'){page.cancelRegister();page.openRegister(event('payment'));Object.assign(page.data.registerForm,{payableId:'B',amount:'20'});}
  if(change==='edit') page.data.registerForm.amount='11';
  if(change==='post') http.currentPostId=()=>456;
  if(change==='hide') page.__registerValidation=null;
  if(change==='unload') page.__disposed=true;
  release([{stages:[{payableId:'A',eligible:true}]}]);await request;
  assert.equal(calls.length,0,change);
  if(change==='cancel') assert.equal(page.data.registerForm.payableId,'B');
 }
});

test('commission task distinguishes payable, partly paid, and on hold',()=>{
 const {page}=harness();
 page.__financeFacts={...facts,payables:[{id:'321',stage:'performance',sourceType:'performance',totalCents:50000,status:'进行中',recipient:'收款人'}],payments:[],refunds:[]};
 page.__commissionStages=[{payableId:'321',eligible:true}];
 page.refreshJourney();
 const status=()=>page.presentFinanceTask({key:'payable:321'}).status;
 assert.equal(status(),'待付款');
 page.__financeFacts.payments=[{id:'222',payableId:'321',amountCents:100,status:'已核实',fundingType:'COMPANY'}];
 page.refreshJourney();assert.equal(status(),'部分付款');
 page.__commissionStages[0].reviewDue=true;page.refreshJourney();assert.match(status(),/核对/);
});

test('payment accepted before hide is confirmed by its original ID even before the delayed response',async()=>{
 const {page,api,http}=harness();
 let release, uploads=0, writes=0, lookups=0;
 api.uploadVoucher=async()=>{uploads++;return '667788';};
 api.registerPayment=(body,key)=>{writes++;assert.equal(key,'sticky-key');assert.equal(body.voucherFileId,'667788');return new Promise(resolve=>{release=resolve;});};
 page.openRegister(event('payment'));
 Object.assign(page.data.registerForm,{amount:'10',accountName:'公司',payDate:'2026-11-17',payableId:'A',voucherPath:'local-a'});
 const first=page.submitJourneyRegister();
 await new Promise(setImmediate);
 page.__financeHidden=true;page.__registerValidation=null;page._registerSeq++;
 assert.equal(page.data.paymentPending,true);
 page.__financeHidden=false;
 http.get=async(path,args)=>{assert.equal(path,'/franchise/finance/payments/registration-result');assert.equal(args.key,'sticky-key');lookups++;return {paymentId:'725'};};
 await page.resumePayment();
 assert.equal(page.data.journeyResult.id,'725');
 release({paymentId:'725'});await first;
 assert.deepEqual([uploads,writes,lookups],[1,1,1]);
 assert.equal(page.data.registerBusy,false);
});

test('unknown payment outcome retries the frozen body and key, including its uploaded voucher',async()=>{
 const {page,api,http}=harness(); const bodies=[];let uploads=0;
 api.uploadVoucher=async()=>String(++uploads);
 api.registerPayment=async(body,key)=>{bodies.push(JSON.stringify({body,key}));if(bodies.length===1)throw {code:-1};return {paymentId:'808'};};
 http.get=async()=>({});
 page.openRegister(event('payment'));
 Object.assign(page.data.registerForm,{amount:'12',accountName:'公司',payDate:'2026-11-17',payableId:'A',voucherPath:'local'});
 await page.submitJourneyRegister();assert.equal(page.data.paymentPending,true);
 page.data.registerForm.amount='25';await page.retryPendingPayment();
 assert.equal(uploads,1);assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1]);
 assert.equal(page.data.journeyResult.id,'808');
});

test('definitive refusal after timeout releases only after the server confirms absence',async()=>{
 const {page,api,http}=harness(); let writes=0,offline=false;
 api.registerPayment=async()=>{writes++;if(writes===1)throw {code:-1};offline=true;throw {code:1102000050,message:'应付已作废'};};
 http.get=async()=>{if(offline)throw Error('offline');return {state:'NOT_REGISTERED'};};
 page.openRegister(event('payment'));
 Object.assign(page.data.registerForm,{amount:'12',accountName:'公司',payDate:'2026-11-17',payableId:'A'});
 await page.submitJourneyRegister();await page.retryPendingPayment();
 assert.equal(writes,2);assert.equal(page.data.paymentPending,true);
 offline=false;await page.retryPendingPayment();
 assert.equal(page.data.paymentPending,false);assert.equal(page.data.registerBusy,false);
 assert.match(page.data.paymentNotice,/作废/);assert.equal(writes,2);
 page.openRegister(event('payment'));assert.equal(page.data.registerType,'payment');
});

for(const type of ['refund','expense-refund']) {
 const method=type==='refund'?'registerRefund':'registerExpenseRefund';
 const source=type==='refund'?'receiptId':'paymentId';
 const endpoint=type==='refund'?'refunds':'expense-refunds';
 test(type+' timeout retries the original uploaded voucher, correction, amount and idempotency key',async()=>{
  const {page,api,http}=harness(), bodies=[];let uploads=0;
  http.currentPostId=()=>type+'-retry';
  api.uploadVoucher=async()=>String(++uploads);
  api[method]=async(body,key)=>{bodies.push(JSON.stringify({body,key}));if(bodies.length===1)throw {code:-1};return {refundId:'9223372036854775000'};};
  http.get=async(path,args)=>{assert.equal(path,'/franchise/finance/'+endpoint+'/registration-result');assert.equal(args.key,'sticky-key');return {state:'NOT_REGISTERED'};};
  page.openRegister(event(type));
  Object.assign(page.data.registerForm,{[source]:'9007199254740999',amount:'12',date:'2026-11-17',voucherPath:'local',replacesId:'9007199254741001',reason:'更正'});
  await page.submitRegister();assert.equal(page.data.paymentPending,true);
  page.data.registerForm.amount='25';page.data.registerForm.voucherPath='different-local';
  page.cancelRegister();assert.equal(page.data.registerType,type);
  await page.retryPendingPayment();
  assert.equal(uploads,1);assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1]);
  assert.equal(JSON.parse(bodies[1]).body.replacesId,'9007199254741001');
  assert.equal(page.data.journeyResult.id,'9223372036854775000');
  assert.equal(page.data.journeyResult.amount,'12.00');assert.equal(page.data.registerBusy,false);
 });
 test(type+' survives process reload and keeps an accepted response isolated from another account',async()=>{
  const first=harness(), storage=new Map();let release,writes=0,lookups=0;
  const storageApi={setStorageSync:(k,v)=>storage.set(k,JSON.parse(JSON.stringify(v))),getStorageSync:k=>storage.get(k),removeStorageSync:k=>storage.delete(k)};
  Object.assign(first.wx,storageApi);first.http.currentPostId=()=>type+'-persist';
  first.api.uploadVoucher=async()=> '9007199254742001';
  first.api[method]=(body)=>{writes++;assert.equal(body.voucherFileId,'9007199254742001');return new Promise(resolve=>{release=resolve;});};
  first.page.openRegister(event(type));Object.assign(first.page.data.registerForm,{[source]:'9007199254742003',amount:'10',date:'2026-11-17',voucherPath:'local'});
  const flight=first.page.submitRegister();await new Promise(setImmediate);first.page.__disposed=true;
  delete require.cache[require.resolve('../miniprogram/pages/admin/finance-desk/payment-recovery')];
  const second=harness();Object.assign(second.wx,storageApi);second.http.currentPostId=()=> 'another-post';
  second.http.get=async(path)=>{lookups++;assert.equal(path,'/franchise/finance/'+endpoint+'/registration-result');return {refundId:'9007199254742005'};};
  await second.page.resumePayment();assert.equal(lookups,0);assert.equal(second.page.data.journeyResult,undefined);
  second.http.currentPostId=()=>type+'-persist';await second.page.resumePayment();
  assert.equal(second.page.data.journeyResult.id,'9007199254742005');assert.equal(storage.size,0);
  release({refundId:'9007199254742005'});await flight;
  assert.equal(writes,1);assert.equal(first.page.data.journeyResult,null);
 });
 test(type+' releases a rejected frozen request only after confirmed absence',async()=>{
  const {page,api,http}=harness();let writes=0,offline=false;
  http.currentPostId=()=>type+'-reject';
  api[method]=async()=>{writes++;if(writes===1)throw {code:-1};offline=true;throw {code:1102000050,message:'原单已作废'};};
  http.get=async()=>{if(offline)throw Error('offline');return {state:'NOT_REGISTERED'};};
  page.openRegister(event(type));Object.assign(page.data.registerForm,{[source]:'123',amount:'12',date:'2026-11-17'});
  await page.submitRegister();await page.retryPendingPayment();assert.equal(page.data.paymentPending,true);
  offline=false;await page.retryPendingPayment();assert.equal(page.data.paymentPending,false);assert.equal(writes,2);
  assert.match(page.data.registerError,/作废/);
 });
 for(const originalFirst of [true,false])test(type+' keeps one frozen request when '+(originalFirst?'registration arrives before confirmation':'confirmation arrives before registration'),async()=>{
  const {page,api,http,wx}=harness(),sent=[],events=[],storage=new Map();
  let originalArrived=false,finishRetry,uploads=0,keys=0;
  const key='arrival-'+type+'-'+originalFirst,result={refundId:'9223372036854775000'};
  http.currentPostId=()=>key;
  Object.assign(wx,{
   setStorageSync:(scope,value)=>storage.set(scope,JSON.parse(JSON.stringify(value))),
   getStorageSync:scope=>storage.get(scope),removeStorageSync:scope=>storage.delete(scope)
  });
  api.idemKey=()=>{keys++;return key;};
  api.uploadVoucher=async()=>{uploads++;return '9007199254742001';};
  // Model transport order and confirmation visibility only; database uniqueness is covered by backend integration tests.
  api[method]=(body,idem)=>{
   sent.push(JSON.parse(JSON.stringify({body,key:idem})));
   if(sent.length===1)return Promise.reject({code:-1,message:'request:fail timeout'});
   return new Promise(resolve=>{finishRetry=resolve;});
  };
  http.get=async(path,args)=>{
   assert.equal(path,'/franchise/finance/'+endpoint+'/registration-result');assert.equal(args.key,key);
   events.push('confirmation');return originalArrived?result:{state:'NOT_REGISTERED'};
  };
  const deliverOriginal=()=>{originalArrived=true;events.push('registration');};
  page.openRegister(event(type));
  Object.assign(page.data.registerForm,{[source]:'9007199254740999',amount:'12.34',date:'2026-11-17',
   voucherPath:'original-voucher',voucherName:'原凭据.jpg',replacesId:'9007199254741001',
   reason:'原始退款原因',transactionNo:'ORIGINAL-'+type,refundFundingType:'COMPANY'});
  await page.submitRegister();
  const frozen=JSON.stringify([...storage.values()][0]);
  assert.equal(page.data.paymentPending,true);assert.equal(page.data.registerBusy,true);
  if(originalFirst)deliverOriginal();
  await page.resumePayment();
  if(!originalFirst){
   assert.equal(page.data.paymentPending,true);assert.equal(page.data.registerBusy,true);
   assert.equal(page.registerIdem,key);assert.equal(JSON.stringify([...storage.values()][0]),frozen);
   assert.match(page.data.paymentNotice,/尚未查到原单/);
   page.cancelRegister();page.openRegister(event('receipt'));await page.submitRegister();
   assert.equal(page.data.registerType,type);assert.equal(page.data.registerForm.amount,'12.34');
   assert.equal(page.data.registerForm.voucherPath,'original-voucher');assert.equal(sent.length,1);
   page.data.registerForm.amount='99';page.data.registerForm.voucherPath='different-voucher';
   const retry=page.retryPendingPayment();await new Promise(setImmediate);
   assert.equal(sent.length,2);assert.deepEqual(sent[1],sent[0]);
   assert.equal(JSON.stringify([...storage.values()][0]),frozen);
   assert.equal(page.data.paymentPending,true);assert.equal(page.data.registerBusy,true);
   deliverOriginal();finishRetry(result);await retry;
  }
  assert.equal(events[0],originalFirst?'registration':'confirmation');
  assert.equal(sent.length,originalFirst?1:2);assert.equal(keys,1);assert.equal(uploads,1);
  assert.equal(sent[0].body.amountCents,1234);assert.equal(sent[0].body.voucherFileId,'9007199254742001');
  assert.equal(sent[0].body.replacesId,'9007199254741001');
  assert.equal(page.data.journeyResult.id,result.refundId);assert.equal(page.data.journeyResult.amount,'12.34');
  assert.equal(page.data.paymentPending,false);assert.equal(page.data.registerBusy,false);assert.equal(storage.size,0);
 });
}


test('manual expenses expose initial attribution or audited correction while upstream and voided rows remain blocked',()=>{
 const originals=[
  {id:'9007199254740999',sourceType:'manual',status:'进行中',totalCents:100},
  {id:'engineer',stage:'engineering',sourceType:null,status:'进行中',projectId:'91',totalCents:100},
  {id:'linked',sourceType:'manual',status:'进行中',projectId:'91',totalCents:100},
  {id:'book',sourceType:'manual',status:'进行中',bookId:'92',totalCents:100},
  {id:'design',sourceType:'design',status:'进行中',totalCents:100},
  {id:'void',sourceType:'manual',status:'已作废',totalCents:100}
 ];
 assert.deepEqual(J.payableRows({payables:originals},[],[]).map(q=>q.canAssign),[true,false,true,true,false,false]);
 const page={__financeFacts:{payables:originals},data:{wbForm:null,workbenchBooks:[{scope:'project:91',name:'工程91'},{scope:'book:92',name:'前期账92'}]},setData(patch){Object.assign(this.data,patch);}};
 require('../miniprogram/pages/admin/finance-desk/workbench')(page,{idemKey:()=> 'original-key'});
 const tap=id=>({currentTarget:{dataset:{id}}});
 for(const q of [originals[1],originals[4],originals[5]]){page.assignPayableBook(tap(q.id));assert.equal(page.data.wbForm,null);}
 page.assignPayableBook(tap(originals[0].id));assert.equal(page.data.wbForm.payableId,originals[0].id);assert.equal(page.data.wbForm.isCorrection,false);
 page.data.wbForm=null;page.assignPayableBook(tap(originals[2].id));assert.equal(page.data.wbForm.isCorrection,true);assert.equal(page.data.wbForm.originalScopeLabel,'工程91');
 page.data.wbForm=null;page.assignPayableBook(tap(originals[3].id));assert.equal(page.data.wbForm.isCorrection,true);assert.equal(page.data.wbForm.originalScopeLabel,'前期账92');
});

test('资金待补归属入口打开可补的原手工应付，保持上游原单的归属限制', () => {
 for (const sourceType of ['manual','engineering']) {
  const h=harness(),id='9223372036854775807';
  h.page.options={view:'flows',fromCashLedger:'1',assign:'1',messageType:'fin_payable',messageObject:id};
  h.page.__financeFacts={...facts,payables:[{id,sourceType,status:'进行中',totalCents:1000,recipient:'原收款方'}]};
  h.page.__messageWorkbenchReady=true;
  h.page.setData({platformFinance:{status:'ready'}});
  h.page.refreshJourney();h.page.openMessageSource();
  if(sourceType==='manual'){
   assert.equal(h.page.data.wbForm.type,'assignbook');assert.equal(h.page.data.wbForm.payableId,id);
   assert.equal(h.page.data.wbForm.expectedScope,':');
  }else{
   assert.ok(!h.page.data.wbForm);assert.match(h.page.data.workbenchError,/上游原单/);
  }
 }
});


test('工程申报和旧后台都不把占位银行当成财务选择',async()=>{
 for(const marker of [true,undefined]){
  const h=harness(),click=openDeclaration(h,{account_name:'门店现金',requires_method_confirmation:marker}),writes=[];
  h.http.post=async(...args)=>{writes.push(JSON.parse(JSON.stringify(args)));return {receiptId:'9007199254742999'};};
  assert.equal(h.page.data.declarationForm.method,'');
  await h.page.confirmCollectionDeclaration(click);assert.equal(writes.length,0);
  h.page.declarationInput({currentTarget:{dataset:{field:'method'}},detail:{value:'1'}});
  await h.page.confirmCollectionDeclaration(click);
  assert.equal(writes.length,1);assert.deepEqual(writes[0][1],{accountName:'门店现金',method:'cash'});
 }
});

/* V04: payment cancellation confirmation must stay bound to the original identity and source. */
function paymentVoidHarness(){
 const file=path.resolve('miniprogram/pages/admin/finance-desk/platform-actions.js');
 const action={exports:{}},scope={exports:{}},real=createRequire(file);
 const state={session:1,user:'u1',tenant:'t1',token:true,post:{postId:'p1',orgId:'o1',orgType:'headquarters',roleCode:'finance-lead',permissions:['payment-void']}};
 const http={token:()=>state.token,sessionGeneration:()=>state.session,currentUserId:()=>state.user,tenantId:()=>state.tenant,currentPostId:()=>state.post.postId};
 const auth={currentApiPost:()=>state.post};
 vm.runInNewContext(fs.readFileSync(path.resolve('miniprogram/utils/api-scope.js'),'utf8'),{module:scope,require:n=>n.endsWith('/http')?http:auth});
 const modals=[],writes=[],refreshes=[],toasts=[];
 const wx={showModal:o=>modals.push(o),showToast:o=>toasts.push(o.title)};
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:action,require:n=>n.endsWith('/api/http')?http:n.endsWith('/api/auth')?auth:n.endsWith('/api-scope')?scope.exports:real(n),wx,console});
 const id='9007199254740999',row={id:'p-'+id,sourceKind:'payment',status:'已核实',amountCents:123400,date:'2026-11-17',canVoid:true};
 const page={data:{view:'flows',flowTab:'ledger',flowScope:'period',selectedMonth:'2026-11',platformLedger:[row],busy:false,voidNotice:'',ledgerError:''},
  ledgerSource:[row],__financeIdentity:scope.exports(),wbGeneration:1,__financeReadEpoch:1,setData(patch){Object.assign(this.data,patch);},loadPlatformFinance(force){refreshes.push(force);}};
 const api={idemKey:type=>'key-'+type,voidPayment(...args){writes.push(args);return Promise.resolve({});}};
 action.exports(page,api,PF);
 return {state,row,page,api,modals,writes,refreshes,toasts,id,open:()=>page.openPaymentVoid({currentTarget:{dataset:{id:'p-'+id}}}),confirm:(i=0,content='  原单登记有误  ')=>modals[i].success({confirm:true,content})};
}
test('付款撤销提交原长ID、原原因且确认回调仅消费一次',async()=>{
 const h=paymentVoidHarness();h.open();assert.equal(h.modals.length,1);await h.confirm();await h.confirm();
 assert.deepEqual(h.writes,[[h.id,'原单登记有误','key-payment-void']]);assert.deepEqual(h.refreshes,[true]);assert.equal(h.page.data.busy,false);assert.match(h.page.data.voidNotice,/付款已撤销/);
});
test('旧付款撤销弹窗不能跨岗位、租户、会话、权限、页面或月份提交',async()=>{
 const changes=[
  ['post',h=>{h.state.post.postId='p2';}],['role',h=>{h.state.post.roleCode='finance';}],['tenant',h=>{h.state.tenant='t2';}],['org',h=>{h.state.post.orgId='o2';}],
  ['permission',h=>{h.state.post.permissions=[];}],['session',h=>{h.state.session++;}],['logout',h=>{h.state.token=false;}],['user',h=>{h.state.user='u2';}],
  ['hidden',h=>{h.page.__financeHidden=true;}],['hide-return',h=>{h.page.__financeReadEpoch++;}],['disposed',h=>{h.page.__disposed=true;}],['generation',h=>{h.page.wbGeneration++;}],
  ['month',h=>{h.page.data.selectedMonth='2026-10';}],['tab',h=>{h.page.data.flowTab='payables';}],['busy',h=>{h.page.data.wbBusy=true;}],['pending',h=>{h.page.data.paymentPending=true;}]
 ];
 for(const [label,change] of changes){const h=paymentVoidHarness();h.open();change(h);await h.confirm();assert.equal(h.writes.length,0,label);assert.equal(h.refreshes.length,0,label);}
});
test('付款原单金额、状态变化或消失时必须重新核对',async()=>{
 for(const change of [h=>{h.row.amountCents=200;},h=>{h.row.status='已作废';},h=>{h.page.data.platformLedger=[];h.page.ledgerSource=[];}]){
  const h=paymentVoidHarness();h.open();change(h);await h.confirm();assert.equal(h.writes.length,0);assert.match(h.page.data.ledgerError,/原付款记录已变化/);
 }
});
test('新弹窗使旧弹窗失效，取消或空原因不发请求',async()=>{
 const h=paymentVoidHarness();h.open();h.open();await h.confirm(0);assert.equal(h.writes.length,0);await h.confirm(1);assert.equal(h.writes.length,1);
 const cancelled=paymentVoidHarness();cancelled.open();cancelled.modals[0].success({confirm:false});await cancelled.confirm();assert.equal(cancelled.writes.length,0);
 const invalid=paymentVoidHarness();invalid.open();await invalid.confirm(0,' ');assert.equal(invalid.writes.length,0);assert.match(invalid.page.data.ledgerError,/填写撤销原因/);
 const denied=paymentVoidHarness();denied.state.post.roleCode='finance';denied.open();assert.equal(denied.modals.length,0);
});
test('迟到的付款撤销成功或失败回执不能覆盖新岗位或释放新操作锁',async()=>{
 for(const fail of [false,true]){
  const h=paymentVoidHarness();let settle;h.api.voidPayment=()=>new Promise((resolve,reject)=>{settle=fail?()=>reject(new Error('old')):resolve;});
  h.open();const pending=h.confirm();assert.equal(h.page.data.busy,true);
  h.state.session++;h.state.post.postId='p2';h.page.__financeReadEpoch++;
  const newer={};h.page.__financeBusyOwner=newer;h.page.data.ledgerError='new';h.page.data.voidNotice='new';settle();await pending;
  assert.equal(h.page.__financeBusyOwner,newer);assert.equal(h.page.data.busy,true);assert.equal(h.page.data.ledgerError,'new');assert.equal(h.page.data.voidNotice,'new');assert.equal(h.refreshes.length,0);assert.equal(h.toasts.length,0);
 }
});

test('切岗后旧台账尚未刷新时，不允许打开撤销确认',()=>{
 const h=paymentVoidHarness();h.state.post.postId='p2';h.open();assert.equal(h.modals.length,0);assert.equal(h.writes.length,0);
});

test('撤销提交后切后台再回同一账号，成功回执必须刷新事实但不能恢复旧弹窗提示',async()=>{
 for(const mode of ['returned','hidden','other-tab','profile','disposed','failure']){
  const h=paymentVoidHarness();let settle;
  h.api.voidPayment=()=>new Promise((resolve,reject)=>{settle=mode==='failure'?()=>reject(new Error('old failure')):resolve;});
  h.open();const pending=h.confirm();assert.equal(h.page.data.busy,true);
  h.page.__financeReadEpoch++;
  if(mode==='hidden')h.page.__financeHidden=true;
  if(mode==='disposed')h.page.__disposed=true;
  if(mode==='other-tab')h.page.data.flowTab='payables';
  if(mode==='profile')h.page.data.view='profile';
  h.page.data.bookEntryDetail={id:'current-detail'};
  h.page.data.voidNotice='current-notice';h.page.data.ledgerError='current-error';
  settle();await pending;
  assert.deepEqual(h.refreshes,['returned','other-tab'].includes(mode)?[true]:[],mode);
  assert.equal(h.page.data.busy,false,mode);assert.equal(h.toasts.length,0,mode);
  assert.equal(h.page.data.voidNotice,'current-notice',mode);assert.equal(h.page.data.ledgerError,'current-error',mode);
  assert.equal(h.page.data.bookEntryDetail.id,'current-detail',mode);
 }
});

test('付款撤销与登记、更正的忙状态双向互斥，打开和确认时都要重新检查',async()=>{
 for(const field of ['busy','registerBusy','wbBusy','paymentPending','declarationPending']){
  const first=paymentVoidHarness();first.page.data[field]=true;first.open();
  assert.equal(first.modals.length,0,field);assert.equal(first.writes.length,0,field);
  const second=paymentVoidHarness();second.open();second.page.data[field]=true;await second.confirm();
  assert.equal(second.writes.length,0,field);assert.equal(second.page.data[field],true,field);
 }
});

test('首页与收支页只汇总对外流水，账本仍保留调拨两端及同名普通收款', () => {
  const date='2026-11-17',transfer={sourceRef:'fund-movement:51',category:'账户互转'};
  const received={receivedDate:date,status:'已登记'},paid={payDate:date,status:'已核实',fundingType:'COMPANY'};
  const rows={
    receipts:[{...received,...transfer,id:'1',amountCents:1000000},{...received,id:'2',category:'账户互转',amountCents:2000},
      {...received,id:'3',sourceRef:'fund-movement:52',category:'股东借款',amountCents:3000}],
    payables:[{...transfer,id:'6',totalCents:1000000},{id:'7',totalCents:1200,sourceRef:'fund-movement:53',category:'可退押金'}],
    payments:[{...paid,id:'4',payableId:'6',amountCents:1000000},{...paid,id:'5',payableId:'7',amountCents:1200}],refunds:[]
  };
  const {received:income,paid:out,net}=PF.metrics(rows.receipts,rows.payments,[],date.slice(0,7),rows.payables);
  assert.deepEqual([income,out,net],['50.00','12.00','38.00']);
  const {page}=harness();page.__financeFacts=rows;page.refreshJourney();
  assert.equal(page.data.journeyCashTotal,5);
  assert.deepEqual(Object.values(page.data.journeyTotals),['50.00','12.00','38.00']);
  const {monthPatch,ledgerRows}=require('../miniprogram/pages/admin/finance-desk/ledger-ui');
  const entries=ledgerRows(['RECEIPT','PAYMENT'].map((type,i)=>({id:String(i+1),type,date,amount_cents:1000000,category:transfer.category,source_ref:transfer.sourceRef})));
  const ledger=monthPatch('company',entries,'cash','2026-11',false,{incomingCents:'1000000',outgoingCents:'1000000',costCents:'0'});
  assert.deepEqual(ledger.companyLedger.metrics.map(row=>row.value),['¥0.00','¥0.00','¥0.00']);
  assert.equal(ledger.bookEntries.length,2);
});

test('历史追加付款单独计入公司现金，财务负责人可核实误录，互转原付款受保护',() => {
  const day='2026-11-12', q={id:'10',sourceRef:'fund-movement:1',category:'账户互转',totalCents:1000000};
  const p={payableId:q.id,status:'已核实',fundingType:'COMPANY',payDate:day};
  const payments=[{...p,id:'11',amountCents:1000000,fundMovementLeg:true},{...p,id:'12',amountCents:3300,fundMovementLeg:false}];
  const rows=J.cashRows({payables:[q],payments},[],[],'finance-lead');
  assert.equal(PF.metrics([],payments,[],'2026-11',[q]).paid,'33.00');
  assert.equal(rows.find(r=>r.id==='11').canVoid,false);
  const extra=rows.find(r=>r.id==='12');assert.equal(extra.internalTransfer,false);assert.equal(extra.canVoid,true);
  assert.equal(PF.isFundMovement({source_ref:q.sourceRef,fund_movement_leg:false}),false);
});

test('仅项目费用可搜索并选择保险，记支出后账本沿用该类目', async t => {
  const {page,wx,http}=expenseHarness(), oldWx=global.wx;
  global.wx=wx;
  t.after(()=>{global.wx=oldWx;});
  for (const scope of ['company','book:101']) {
    page.setData({'wbForm.scope':scope});
    page.openLedgerCategory();
    assert.ok(!page.data.ledgerCategories.includes('保险'));
    page.returnLedgerSubpage();
  }
  page.setData({'wbForm.scope':page.data.bookScope,'wbForm.name':'工程保险','wbForm.counterparty':'保险公司'});
  page.openLedgerCategory();
  assert.deepEqual(page.data.ledgerCategories.slice(-3),['售后返修','保险','其他费用']);
  page.searchLedgerCategory({detail:{value:'保险'}});
  assert.deepEqual(page.data.ledgerCategories,['保险']);
  page.chooseLedgerCategory(event('',{value:page.data.ledgerCategories[0]}));
  assert.equal(page.data.wbForm.category,'其他费用');
  page.saveLedgerCategory();
  assert.equal(page.data.wbForm.category,'保险');
  const entries=[];
  http.post=async (url,body)=>{
    if (url.endsWith('/candidates')) return {candidates:[]};
    entries.push({url,body});
    return {id:'612'};
  };
  await page.submitLedgerExpense();
  assert.equal(entries.length,1);
  const [{url,body}]=entries;
  assert.equal(url,'/franchise/finance/workbench/entries');
  assert.deepEqual([body.scope,body.category],[page.options.bookScope,'保险']);
  const {ledgerRows}=require('../miniprogram/pages/admin/finance-desk/ledger-ui');
  const rows=ledgerRows([{type:'PAYABLE',source_type:'manual',id:'612',category:body.category,amount_cents:body.amountCents}]);
  assert.deepEqual(V.filteredRows(rows,'cost').map(row=>row.sourceLabel),['保险']);
});

test('授权财务从归档账本提交带实际日期、售后事项和凭据的费用', async t => {
  const h=expenseHarness(),{page}=h, scope=page.options.bookScope;
  h.auth.currentApiPost=()=>({orgType:'store',roleCode:'finance',permissions:['franchise:fin:register']});
  t.mock.method(require('../miniprogram/api/auth'),'currentApiPost',h.auth.currentApiPost);
  const summary={received_cents:0,paid_cents:0,refunded_cents:0,expense_refunded_cents:0,committed_cents:0};
  h.http.get=async url=>url.endsWith('/books')?[{scope,name:'已归档乡墅',status:'ARCHIVED'}]:
      {summary,entries:[],reimbursementIds:[],ledgerBusinessVersion:1,archivedAfterSaleEnabled:true};
  await page.loadBookLedger();
  assert.equal(page.data.bookAfterSaleScope,scope);
  page.openLedgerSpending();
  assert.equal(page.data.wbForm.archivedAfterSale,true);
  page.openLedgerCategory();
  assert.equal(page.data.wbForm.category,'售后返修');assert.ok(!page.data.ledgerCategoryOpen);
  page.setData({'wbForm.name':'屋面返修','wbForm.amount':'120','wbForm.counterparty':'防水班组',
    'wbForm.accountName':'公司账户','wbForm.date':'2026-11-12','wbForm.voucherFileId':'9876'});
  const sent=[];h.http.post=async (url,body)=>{
    sent.push({url,body});return url.endsWith('/candidates')?{candidates:[]}:{id:'612'};
  };
  await page.submitLedgerExpense();assert.equal(sent.length,0);assert.match(page.data.wbError,/原售后事项/);
  page.wbInput({currentTarget:{dataset:{field:'afterSaleReference'}},detail:{value:'WX-17 屋面渗水'}});
  await page.submitLedgerExpense();
  assert.equal(sent.length,2);
  const body=sent.at(-1).body;
  assert.deepEqual([body.scope,body.category,body.date,body.afterSaleReference,body.voucherFileId],[scope,'售后返修','2026-11-12','WX-17 屋面渗水','9876']);
});

test('旧后端与只读岗位无归档登记入口', async () => {
  const {page,http,auth}=harness();
  const summary={received_cents:0,paid_cents:0,refunded_cents:0,expense_refunded_cents:0,committed_cents:0};
  let capable=false,roleCode='finance';
  auth.currentApiPost=()=>({orgType:'store',roleCode});
  http.get=async url=>url.endsWith('/books')?[{scope:page.options.bookScope,status:'ARCHIVED'}]:{summary,entries:[],archivedAfterSaleEnabled:capable};
  await page.loadBookLedger();assert.equal(page.data.bookAfterSaleScope,'');
  capable=true;roleCode='owner';await page.loadBookLedger();assert.equal(page.data.bookAfterSaleScope,'');
});

test('按原单查资金往来，负责人撤销丢回执复用原原因和键', async t => {
  const {page,api}=harness(),http=require('../miniprogram/api/http'),auth=require('../miniprogram/api/auth');
  const row={id:'9223372036854775805',kind:'TRANSFER',paymentId:'7',receiptId:'8',amountCents:'1000000',reversalSupported:true};
  let role='finance';t.mock.method(auth,'currentApiPost',()=>({orgType:'store',roleCode:role}));
  t.mock.method(http,'sessionGuard',()=>()=>true);
  t.mock.method(http,'get',async url=>{assert.ok(url.endsWith('/'+row.id));return {...row};});
  const writes=[];
  t.mock.method(http,'post',async (url,body,headers)=>{
    writes.push({url,body,headers});if(writes.length===1)throw Error('回执丢失');
    return {...row,voidedAt:'2026-11-18',voidReason:body.reason};
  });
  let keys=0;api.idemKey=()=> 'reverse-'+(++keys);
  page.loadBookLedger=()=>{};page.setData({bookScope:'company',ledgerFundLookup:row.id});
  await page.findFundMovement(event(''));assert.equal(page.data.journeyResult.detail.canReverse,false);
  await page.reverseFundMovement();assert.equal(writes.length,0);
  role='finance-lead';await page.findFundMovement(event(''));
  page.editFundReverseReason({detail:{value:'错记转出账户'}});await page.reverseFundMovement();
  assert.match(page.data.journeyResult.error,/结果待确认/);
  page.editFundReverseReason({detail:{value:'另一操作'}});await page.reverseFundMovement();
  assert.deepEqual(writes[0],writes[1]);assert.equal(writes[1].body.reason,'错记转出账户');
  assert.ok(writes[1].url.endsWith('/'+row.id+'/reverse'));assert.equal(keys,1);
  assert.equal(page.data.journeyResult.detail.canReverse,false);
  assert.deepEqual([page.data.journeyResult.detail.paymentId,page.data.journeyResult.detail.receiptId],['7','8']);
});

test('应付记录分别提交生效日和原凭据，两种操作沿用原应付版本', async () => {
  const h = harness('2026-12-11'), id = '9223372036854775805', writes = [];
  const terms = { originalDate: '2026-11-24', dueDate: '2026-11-25', totalCents: 100000, version: 3,
    canCorrect: true, history: [] };
  h.http.get = async url => { assert.match(url, new RegExp('/payables/' + id + '/terms$')); return terms; };
  h.http.post = async (url, body, headers) => { writes.push({ url, body, headers }); return true; };
  h.page.loadWorkbench = () => {};
  h.page.loadBookLedger = () => {};
  await h.page.openPayableAdjustment(event('', { id }));
  assert.equal(h.page.data.wbForm.amount, '1000.00');
  h.page.setData({ 'wbForm.amount': '1500', 'wbForm.effectiveDate': '2026-12-05',
    'wbForm.dueDate': '2026-12-15', 'wbForm.reason': '追加结算' });
  await h.page.submitWorkbench();
  assert.equal(writes.length, 1);
  assert.match(writes[0].url, new RegExp('/payables/' + id + '/adjust$'));
  assert.deepEqual(JSON.parse(JSON.stringify(writes[0].body)), {
    totalCents: 150000, reason: '追加结算', dueDate: '2026-12-15', kind: 'ADJUST', effectiveDate: '2026-12-05', expectedVersion: 3
  });
  await h.page.openPayableAdjustment(event('', { id }));
  h.page.choosePayableChange(event('', { kind: 'CORRECT' }));
  h.page.setData({ 'wbForm.reason': '原始单据误录', 'wbForm.amount': '0.00' });
  await h.page.submitWorkbench();
  assert.equal(writes.length, 1);
  h.page.setData({ 'wbForm.voucherFileId': '9223372036854775804' });
  await h.page.submitWorkbench();
  assert.deepEqual(JSON.parse(JSON.stringify(writes[1].body)), {
    totalCents: 0, reason: '原始单据误录', dueDate: '2026-11-25', kind: 'CORRECT',
    expectedVersion: 3, evidenceFileId: '9223372036854775804'
  });
});

test('转账更正丢回执保持原凭据和幂等键，另一负责人看到成对差异才可复核', async t => {
  const h = harness('2026-12-11'), http = require('../miniprogram/api/http'), auth = require('../miniprogram/api/auth');
  const id = '9223372036854775805', cid = '9223372036854775804', voucher = '9223372036854775803';
  const original = { amountCents: 100000, businessDate: '2026-11-24', fromAccount: '账户甲', toAccount: '账户乙' };
  const proposed = { ...original, amountCents: 150000, businessDate: '2026-12-05', toAccount: '账户丙' };
  const row = { id, kind: 'TRANSFER', ...original, paymentId: '7', receiptId: '8', correctionVersion: '0', reversalSupported: true };
  const pending = { ...row, corrections: [{ id: cid, state: 'PENDING', reason: '银行回单', original, proposed, requestedBy: '101', evidenceFileId: voucher }] };
  let userId = '101', roleCode = 'finance-lead', read = row, count = 0, keys = 0;
  t.mock.method(auth, 'currentApiPost', () => ({ orgType: 'store', roleCode, userId }));
  t.mock.method(http, 'sessionGuard', () => () => true);
  t.mock.method(http, 'get', async () => read);
  const writes = [];
  t.mock.method(http, 'post', async (url, body, headers) => {
    writes.push({ url, body, headers });
    if (writes.length === 1) throw Error('回执丢失');
    return writes.length === 2 ? pending : { ...pending, ...proposed, correctionVersion: cid,
      corrections: [{ ...pending.corrections[0], state: 'APPROVED' }] };
  });
  h.api.idemKey = () => 'key-' + ++keys;
  h.api.uploadVoucher = async () => { count++; return voucher; };
  h.page.loadBookLedger = () => {};
  h.page.setData({ bookScope: 'company' });
  await h.page.findFundMovement(event('', { id }));
  h.page.openTransferCorrection();
  h.page.setData({ 'journeyResult.correctionForm.amount': '1500', 'journeyResult.correctionForm.businessDate': proposed.businessDate,
    'journeyResult.correctionForm.toAccount': proposed.toAccount, 'journeyResult.correctionForm.reason': '银行回单',
    'journeyResult.correctionForm.evidence': { path: '/bank.pdf', name: '银行回单.pdf' } });
  await h.page.saveTransferCorrection(event('', { action: 'propose' }));
  assert.match(h.page.data.journeyResult.error, /结果待确认/);
  h.page.editTransferCorrection({ ...event('', { field: 'amount' }), detail: { value: '100' } });
  await h.page.saveTransferCorrection(event('', { action: 'propose' }));
  assert.deepEqual(writes[0], writes[1]);
  assert.equal(count, 1);
  assert.equal(h.page.data.journeyResult.detail.canReview, false);
  assert.equal(h.page.data.journeyResult.detail.amount, '1,000.00');
  read = pending; userId = '102';
  await h.page.findFundMovement(event('', { id }));
  const detail = h.page.data.journeyResult.detail;
  assert.equal(detail.canReview, true);
  assert.equal(detail.pending.proposed.toAccount, '账户丙');
  assert.equal(detail.pending.original.businessDate, '2026-11-24');
  h.page.editTransferCorrection({ ...event('', { field: 'reviewReason' }), detail: { value: '双方流水已核' } });
  await h.page.saveTransferCorrection(event('', { action: 'approve' }));
  assert.match(writes[2].url, new RegExp('/corrections/' + cid + '/review$'));
  assert.equal(writes[2].body.approve, true);
  assert.equal(h.page.data.journeyResult.detail.toAccount, '账户丙');
  assert.equal(h.page.data.journeyResult.detail.paymentId, '7');
  assert.equal(h.page.data.journeyResult.detail.receiptId, '8');
});

test('实际银行回转保留原转账，新流水按相反方向成对登记', async t => {
  const { page } = harness('2026-12-11');
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T08:00:00+08:00') });
  const previousWx = global.wx;
  global.wx = { ...previousWx, pageScrollTo() {} };
  t.after(() => { global.wx = previousWx; });
  const http = require('../miniprogram/api/http'), auth = require('../miniprogram/api/auth');
  const id = '9223372036854775805';
  t.mock.method(auth, 'currentApiPost', () => ({ orgType: 'store', roleCode: 'finance', userId: '103' }));
  t.mock.method(http, 'sessionGuard', () => () => true);
  t.mock.method(http, 'get', async () => ({ id, kind: 'TRANSFER', businessDate: '2026-12-05',
    fromAccount: '账户甲', toAccount: '账户丙', amountCents: 150000, correctionVersion: '0', returnableCents: 100000 }));
  page.setData({ bookScope: 'company' });
  await page.findFundMovement(event('', { id }));
  assert.equal(page.data.journeyResult.detail.canPropose, false);
  assert.equal(page.data.journeyResult.detail.canBankReturn, true);
  page.openTransferBankReturn();
  const form = page.data.ledgerFundsForm;
  assert.equal(form.originId, id);
  assert.equal(form.fromAccount, '账户丙');
  assert.equal(form.toAccount, '账户甲');
  const writes = [];
  page.dispatchPreparedPayment = async (body, key) => { writes.push({ body, key }); };
  await page.submitLedgerFund();
  assert.equal(writes.length, 0);
  page.setData({ 'ledgerFundsForm.amount': '500', 'ledgerFundsForm.voucherPath': '/returned.pdf',
    'ledgerFundsForm.voucherName': '回转.pdf', 'ledgerFundsForm.outgoingReference': 'RETURN-NEW' });
  await page.submitLedgerFund();
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(writes[0].body)), { kind: 'TRANSFER', originId: id, amountCents: 50000,
    date: '2026-12-11', fromAccount: '账户丙', toAccount: '账户甲', outgoingReference: 'RETURN-NEW',
    incomingReference: '', voucherFileId: 'voucher', note: '' });
});

if (process.env.LEDGER_RULES_HTTP_FIXTURE) test('固定 PostgreSQL 和 MockMvc 原单响应进入小程序更正入口', async t => {
  const fixture = JSON.parse(fs.readFileSync(process.env.LEDGER_RULES_HTTP_FIXTURE, 'utf8'));
  assert.equal(fixture.backendSha, process.env.LEDGER_PAIR_BACKEND_SHA);
  const h = harness(fixture.today);
  h.http.get = async () => fixture.terms;
  await h.page.openPayableAdjustment(event('', { id: fixture.payableId }));
  assert.equal(h.page.data.wbForm.terms.version, 2);
  assert.deepEqual(Array.from(h.page.data.wbForm.terms.history, row => row.kind), ['CORRECT', 'ADJUST', 'ORIGINAL']);
  assert.equal(h.page.data.wbForm.amount, '1500.00');

  const http = require('../miniprogram/api/http'), auth = require('../miniprogram/api/auth');
  const old = fixture.proposed, current = fixture.transfer, id = current.id;
  let read = old;
  t.mock.method(auth, 'currentApiPost', () => ({ orgType: 'store', roleCode: 'finance-lead', userId: fixture.reviewer }));
  t.mock.method(http, 'sessionGuard', () => () => true);
  t.mock.method(http, 'get', async url => { assert.ok(url.endsWith('/' + id)); return read; });
  h.page.setData({ bookScope: 'company' });
  await h.page.findFundMovement(event('', { id }));
  let detail = h.page.data.journeyResult.detail;
  assert.equal(detail.canReview, true);
  assert.equal(detail.pending.original.amountCents, 100000);
  assert.equal(detail.pending.proposed.amountCents, 150000);
  assert.notEqual(detail.pending.original.businessDate.slice(0, 7), detail.pending.proposed.businessDate.slice(0, 7));
  read = current;
  await h.page.findFundMovement(event('', { id }));
  detail = h.page.data.journeyResult.detail;
  assert.equal(detail.pending, undefined);
  assert.equal(detail.amountCents, 150000);
  assert.equal(detail.returnableCents, 100000);
  assert.equal(detail.canBankReturn, true);
  assert.deepEqual([detail.receiptId, detail.paymentId, detail.outgoingReference, detail.incomingReference],
    [old.receiptId, old.paymentId, old.outgoingReference, old.incomingReference]);
});

test('公司账月份筛选以账本原单计算并标示不完整金额', () => {
  const { monthPatch } = require('../miniprogram/pages/admin/finance-desk/ledger-ui');
  const rows = [
    { id:'1', type:'PAYABLE', date:'2026-12-01', amount_cents:300000, status:'进行中' },
    { id:'2', type:'PAYMENT', date:'2026-12-04', amount_cents:100000 },
    { id:'3', type:'PAYMENT', date:'2026-11-30', amount_cents:200000 },
  ];
  const current = monthPatch('company', rows, 'cash', '2026-12', false);
  assert.deepEqual(current.bookEntries.map(row=>row.id), ['2']);
  assert.equal(current.companyLedger.cost, '3,000.00');
  assert.deepEqual(current.companyLedger.metrics.map(row=>row.value), ['¥0.00', '¥1,000.00', '−¥1,000.00']);
  assert.equal(monthPatch('company', rows, 'cash', '2026-12', true).companyLedger.cost, '—');
});

test('跨工地费用试算守住原单金额，不能填入超额分摊', () => {
  const { splitState } = require('../miniprogram/pages/admin/finance-desk/ledger-ui');
  const projects = [{ scope:'project:1', name:'甲' }, { scope:'project:2', name:'乙' }];
  const draft = { source:{ amount_cents:600000 }, projects, mode:'amount',
    rows:[{ ...projects[0], value:'4000' }, { ...projects[1], value:'2000' }] };
  const result = splitState(draft);
  assert.equal(result.valid, true);
  assert.equal(result.assigned, '6,000.00');
  assert.equal(result.retained, '0.00');
  assert.deepEqual(result.available, []);
  assert.equal(splitState({ ...draft, rows:[{ ...projects[0],value:'6000.01' }] }).valid, false);
  assert.equal(splitState({ ...draft, mode:'percent', rows:[{ ...projects[0],value:'100.01' }] }).valid, false);
});
test('分摊比例以分为单位四舍五入，三份尾差合计仍等于原单', () => {
  const { splitState } = require('../miniprogram/pages/admin/finance-desk/ledger-ui');
  const result=splitState({source:{amount_cents:100}, mode:'percent',projects:[],
    rows:[{value:'33.33'},{value:'33.33'},{value:'33.34'}]});
  assert.deepEqual(result.portions,[33,33,34]);
  assert.equal(result.assigned,'1.00');
  assert.equal(result.retained,'0.00');
});

test('回放 PostgreSQL 真实账本接口的配对数据', {skip:!process.env.LEDGER_BUSINESS_PAIR}, async t => {
  const data=JSON.parse(fs.readFileSync(process.env.LEDGER_BUSINESS_PAIR,'utf8'));
  assert.match(data.backendSha,/^[0-9a-f]{40}$/);
  assert.equal(data.backendSha,process.env.LEDGER_BUSINESS_BACKEND_SHA);
  const { monthPatch, ledgerRows }=require('../miniprogram/pages/admin/finance-desk/ledger-ui');
  const company=monthPatch('company',ledgerRows(data.company.entries),'cash',data.month,false,data.company.monthSummary);
  assert.equal(data.company.ledgerBusinessVersion,1);
  assert.deepEqual(company.companyLedger.metrics.map(row=>row.value),['¥300.00','¥7,000.00','−¥6,700.00']);
  assert.equal(company.companyLedger.cost,'0.00');
  const companyCost=ledgerRows(data.company.entries).find(row=>row.name==='共用吊车费'&&row.type==='PAYABLE');
  assert.equal(companyCost.retainedText,'0.00');
  const primary=ledgerRows(data.project.entries);
  assert.equal(V.filteredRows(primary,'cost').find(row=>row.label==='分入费用').amount,'4,000.00');
  assert.equal(V.filteredRows(ledgerRows(data.otherProject.entries),'cost').find(row=>row.label==='分入费用').amount,'2,000.00');
  assert.equal(Number(data.project.summary.outstanding_cents),700000);
  assert.equal(Number(data.project.summary.paid_cents),500000);
  assert.equal(Number(data.project.summary.committed_cents),1600000);
  assert.equal(data.allocation.shares.reduce((sum,row)=>sum+Number(row.amountCents),0),600000);
  assert.equal(Number(data.funds.openItems.find(row=>row.kind==='DEPOSIT_OUT').remainingCents),70000);
  assert.equal(data.funds.entries.filter(row=>row.kind==='TRANSFER').length,1);
  t.mock.method(require('../miniprogram/api/auth'),'currentApiPost',()=>({orgType:'store',roleCode:'finance-lead'}));
  if (data.company.allocationSourcesPaged) {
    const { page } = harness(), http = require('../miniprogram/api/http');
    t.mock.method(http, 'sessionGuard', () => () => true);
    t.mock.method(http, 'get', async (url, query) => {
      if (url.endsWith('/allocation-sources')) {
        assert.deepEqual(query, { month: data.month, pageNo: 1, pageSize: 30 });
        return data.sources;
      }
      if (url.endsWith('/payables/'+data.allocation.source.id+'/allocations')) return data.allocation;
      if (url.endsWith('/fund-movements/'+data.movement.id)) return data.movement;
      throw Error(url);
    });
    const oldWx = global.wx;
    global.wx = { pageScrollTo(){} };
    t.after(() => { global.wx = oldWx; });
    page.setData({ bookScope:'company', bookMonth:data.month, bookResult:data.company, companyLedger:{entries:[]} });
    await page.openSplitPreview();
    assert.equal(page.data.ledgerSplit.source.id, data.allocation.source.id);
    assert(page.data.ledgerSplit.rows.some(row => row.basis === '甲工地两天'));
    page.financeEntrySaved('fund-movement',{amount:'250',scope:'company'},{id:data.movement.id});
    await page.viewJourneyResult();
    assert.ok(page.data.journeyResult.detail,page.data.journeyResult.error);
    assert.equal(page.data.journeyResult.detail.paymentId, data.movement.paymentId);
    assert.equal(page.data.journeyResult.detail.receiptId, data.movement.receiptId);
    assert.equal(page.data.journeyResult.detail.kind, 'TRANSFER');
  }
  if (data.company.monthSummary?.externalTransfersExcluded) {
    const repair = ledgerRows(data.archivedProject.entries).find(row=>row.id===data.repair.id);
    assert.equal(repair.after_sale_reference,'WX-17 屋面渗水');assert.equal(repair.amount,'120.00');
    assert.equal(data.archivedBooks.find(b=>b.scope===data.archivedProject.scope).status,'ARCHIVED');
    const {page}=harness(), http=require('../miniprogram/api/http');
    t.mock.method(http,'sessionGuard',()=>()=>true);
    t.mock.method(http,'get',async url=>{
      assert.ok(url.endsWith('/'+data.movement.id));return data.reversedMovement;
    });
    page.setData({bookScope:'company',ledgerFundLookup:data.movement.id});
    await page.findFundMovement(event(''));
    const row=page.data.journeyResult.detail;
    assert.equal(row.voidReason,'付款账户录错');assert.equal(row.canReverse,false);
    assert.equal(row.receiptId,data.movement.receiptId);assert.equal(row.paymentId,data.movement.paymentId);
  }
  console.log('Paired backend '+data.backendSha);
});

test('部分付款切回公司，员工全额垫付仍可选择', async () => {
  const h=expenseHarness(), sent=[];
  h.page.setData({ledgerSpending:true,bookResult:{ledgerBusinessVersion:1},'wbForm.category':'差旅车辆'});
  const payer={currentTarget:{dataset:{field:'fundingType'}},detail:{value:1}};
  h.page.wbInput(payer);
  assert.equal(h.page.data.wbForm.fundingType,'EMPLOYEE');
  h.page.selectLedgerSpendStatus(event('',{value:'partial'}));
  h.page.wbInput(payer);
  assert.equal(h.page.data.wbForm.fundingType,'COMPANY');
  h.page.setData({'wbForm.initialPayment':'500'});
  h.http.post=async (url,body)=>{
    if (url.endsWith('/candidates')) return {candidates:[]};
    sent.push(body);return {id:'42'};
  };
  await h.page.submitLedgerExpense();
  assert.equal(sent.length,1);
  assert.equal(sent[0].fundingType,'COMPANY');
  assert.equal(sent[0].initialPaymentCents,50000);
});

test('互转的两端排除普通退款，员工垫付仍可退回', () => {
  const transfer='fund-movement:9007199254740999';
  const rows=J.cashRows({
    receipts:[{id:'1',sourceRef:transfer,status:'已登记',amountCents:1000}],
    payables:[{id:'9',sourceRef:transfer}],payments:[{id:'2',payableId:'9',fundingType:'COMPANY',status:'已核实',amountCents:1000}]
  },[],[],'finance');
  assert(rows.every(row=>row.fundMovement&&!row.canRefund));
  const original=id=>({id,refundableCents:1000});
  assert.equal(J.refundOptions([original('1')],rows,'receipt').length,0);
  assert.deepEqual(J.refundOptions([original('2'),original('employee')],rows,'payment').map(row=>row.id),['employee']);
});

test('费用分摊从公司日常账进入：比例后缀不进入草稿，键盘开合不影响提交，金额模式保留', async t => {
  const h = harness(), { page } = h, { render } = require('./role-page-runtime.cjs');
  const http = require('../miniprogram/api/http');
  t.mock.method(http, 'sessionGuard', () => () => true);
  let afterRender, saved, scrolls = 0, keyboard;
  const oldWx = global.wx;
  global.wx = h.wx;
  h.wx.pageScrollTo = options => {
    assert.deepEqual({ ...options }, { scrollTop: 0, duration: 0 });
    scrolls++;
  };
  h.wx.onKeyboardHeightChange = fn => { keyboard = fn; };
  h.wx.offKeyboardHeightChange = () => {};
  const Keyboard = require('../miniprogram/utils/finance-keyboard');
  Keyboard.start(page);
  try {
    const setData = page.setData;
    page.setData = function (patch, cb) {
      setData.call(this, patch);
      if (cb) afterRender = cb;
    };
    const pathToDesk = path.resolve('miniprogram/pages/admin/finance-desk/index.wxml');
    const suite = () => qFlat(render(pathToDesk, page.data));
    const byClass = (selector, tree = suite()) => tree.find(n => String(n.attrs?.class || '').split(/\s+/).includes(selector));
    const click = (node, kind, detail = {}) => page[node.attrs['bind' + kind]]({
      currentTarget: { dataset: Object.fromEntries(Object.entries(node.attrs).filter(([k]) => k.startsWith('data-')).map(([k,v]) => [k.slice(5),v])) },
      detail
    });
    t.mock.method(http, 'get', async url => url.endsWith('/allocation-sources')
      ? { list: [{ id:'11', name:'挖机费用', amount_cents:120000, date:1797523200000 }], hasMore:false }
      : { source:{ total_cents:120000 }, version:2, shares:[], history:[] });
    t.mock.method(http, 'post', async (url, body) => { saved = { url, body }; return { version:3 }; });
    page.loadBookLedger = () => {};
    page.setData({ ready:true, designReceiptForm:null, journeyDeclaration:null, journeyResult:null, wbForm:null, registerType:'',
      ledgerSplit:null, ledgerFundsForm:null, ledgerCategoryOpen:false, ledgerSpending:false,
      bookScope:'company', bookName:'公司日常账', bookMonth:'2026-12',
      bookResult:{ ledgerBusinessVersion:1, allocationSourcesPaged:true }, companyLedger:{ entries:[], metrics:[] } });
    const open = suite().find(n => n.attrs?.bindtap === 'openSplitPreview');
    assert(open);
    assert.equal(byClass('ledger-split-content'), undefined);
    await click(open, 'tap');
    assert.equal(scrolls, 0);
    afterRender();
    assert.equal(scrolls, 1);
    assert.equal(byClass('ledger-split-header').attrs['inline-action'], true);
    assert(byClass('ledger-split-content'));
    assert.match(qText(suite().filter(n => n.tag === '#text')), /挖机费用[\s\S]*1797523200000/);
    const header = path.resolve('miniprogram/components/brand-header/index.wxml');
    const headerNodes = inlineAction => qFlat(render(header, { action:true, inlineAction, statusHeight:20 }));
    assert(byClass('action-spacer', headerNodes(false)));
    assert.equal(byClass('action-spacer', headerNodes(true)), undefined);

    await click(suite().find(n => n.attrs?.bindchange === 'addSplitProject'), 'change', { value:0 });
    assert.equal(byClass('ledger-inline-input').attrs.placeholder, '填金额（元）');
    assert.equal(byClass('ledger-percent-unit'), undefined);
    await click(byClass('ledger-inline-input'), 'input', { value:'125.50' });
    assert.equal(page.data.ledgerSplit.assigned, '125.50');

    await click(suite().find(n => n.attrs?.['data-mode'] === 'percent'), 'tap');
    assert.equal(byClass('ledger-inline-input'), undefined);
    assert.equal(qText([byClass('ledger-percent-unit')]).trim(), '%');
    keyboard({ height:280 });
    assert(byClass('ledger-editing'));
    await click(byClass('ledger-percent-input'), 'input', { value:'100' });
    assert.equal(byClass('ledger-percent-input').attrs.value, '100');
    keyboard({ height:0 });
    assert.equal(byClass('ledger-editing'), undefined);
    assert.equal(byClass('ledger-percent-input').attrs.value, '100');
    assert.equal(page.data.ledgerSplit.assigned, '1,200.00');
    await click(suite().find(n => n.attrs?.bindinput === 'editSplitReason'), 'input', { value:'按台班分摊' });
    const submit = suite().find(n => n.attrs?.bindtap === 'showSplitPreview');
    assert.equal(Boolean(submit.attrs.disabled), false);
    await click(submit, 'tap');
    assert(saved.url.endsWith('/payables/11/allocations'));
    assert.deepEqual(JSON.parse(JSON.stringify(saved.body)), {
      expectedVersion:2, expectedSourceCents:120000, reason:'按台班分摊',
      shares:[{ projectId:'9007199254740999', amountCents:120000, basis:'' }]
    });
    assert.equal(page.data.ledgerSplit, null);
  } finally {
    Keyboard.stop(page);
    global.wx = oldWx;
  }
});

test('分摊通过独立分页选取月初原单，保留项目依据和归档份额', async t => {
  const {page}=harness(), http=require('../miniprogram/api/http');
  const oldWx=global.wx;global.wx={pageScrollTo(){},showToast(){}};
  t.after(()=>{global.wx=oldWx;});
  t.mock.method(http,'sessionGuard',()=>()=>true);
  t.mock.method(http,'get',async (url,query)=>{
    if (url.endsWith('/allocation-sources')) {
      assert.equal(query.month,'2026-11');
      return {list:[{id:query.pageNo===1?'99':'11',name:'吊车费',date:'2026-11-01',amount_cents:600000}],hasMore:query.pageNo===1};
    }
    assert.match(url,/payables\/11\/allocations$/);
    return {source:{total_cents:600000},version:1,history:[],shares:[
      {projectId:'7',status:'ARCHIVED',name:'已归档工程',amountCents:200000,basis:'原依据'},
      {projectId:'8',status:'ACTIVE',name:'在建工程',amountCents:100000,basis:'原台班'}]};
  });
  let saved;
  t.mock.method(http,'post',async (url,body)=>{saved=body;return {version:2};});
  page.loadBookLedger=()=>{};
  page.setData({bookMonth:'2026-11',bookResult:{ledgerBusinessVersion:1,allocationSourcesPaged:true},companyLedger:{entries:[]}});
  await page.openSplitPreview();
  await page.loadSplitSources();
  assert.deepEqual(page.data.ledgerSplit.sources.map(item=>item.id),['99','11']);
  await page.chooseSplitSource({detail:{value:1}});
  page.removeSplitProject(event('',{index:0}));
  page.editSplitValue({currentTarget:{dataset:{index:1,field:'basis'}},detail:{value:'实际两天'}});
  page.editSplitReason({detail:{value:'台班核对'}});
  await page.showSplitPreview();
  assert.deepEqual(saved.shares,[{projectId:'7',amountCents:200000,basis:'原依据'},{projectId:'8',amountCents:100000,basis:'实际两天'}]);
});

test('原生支出表单只在配对后端声明支持时发送首付金额，并保留原应付总额', async () => {
  const h=expenseHarness();
  const sent=[];
  h.http.post=async (url,body)=>{
    if (url.endsWith('/entries/candidates')) return {candidates:[]};
    if (url.endsWith('/entries')) { sent.push({...body}); return {id:'12345'}; }
    throw Error(url);
  };
  h.page.setData({ledgerSpendStatus:'partial','wbForm.initialPayment':'500'});
  await h.page.submitLedgerExpense();
  assert.equal(sent.length,0);
  assert.match(h.page.data.wbError,/后端版本/);
  h.page.setData({bookResult:{ledgerBusinessVersion:1}});
  await h.page.submitLedgerExpense();
  assert.equal(sent.length,1);
  assert.equal(sent[0].type,'expense');
  assert.equal(sent[0].amountCents,600000);
  assert.equal(sent[0].initialPaymentCents,50000);
  assert.equal(h.page.data.journeyResult.amount,'500.00');
});

test('分摊原单同月翻页遇到新增或同笔数更正时重新读取，不丢所选原单和未提交分摊', async t => {
 const http=require('../miniprogram/api/http');
 const oldWx=global.wx;global.wx={pageScrollTo(){},showToast(){}};
 t.after(()=>{global.wx=oldWx;});
 const calls=[];
 let revision='first',rows=[];
 t.mock.method(http,'sessionGuard',()=>()=>true);
 t.mock.method(http,'get',async (url,query)=>{
  if(url.endsWith('/allocation-sources')){
   assert.equal(query.month,'2026-11');
   calls.push(query.pageNo);
   const offset=(query.pageNo-1)*30;
   return {revision,list:rows.slice(offset,offset+30),hasMore:rows.length>offset+30};
  }
  assert.match(url,/payables\/31\/allocations$/);
  return {source:{total_cents:600000},version:1,history:[],shares:[{projectId:'8',status:'ACTIVE',
   name:'在建工程',amountCents:100000,basis:'原台班'}]};
 });
 const row=id=>({id:String(id),name:'费用 '+id,date:'2026-11-12',amount_cents:600000});
 for(const mutation of ['insert','same-count']){
  const {page}=harness();
  rows=Array.from({length:31},(_,i)=>row(31-i)); revision='first'; calls.length=0;
  page.setData({bookMonth:'2026-11',bookResult:{ledgerBusinessVersion:1,allocationSourcesPaged:true},companyLedger:{entries:[]}});
  await page.openSplitPreview();
  await page.chooseSplitSource({detail:{value:0}});
  page.editSplitReason({detail:{value:'未提交说明'}});
  page.editSplitValue({currentTarget:{dataset:{index:0,field:'basis'}},detail:{value:'未提交依据'}});
  const draft=structuredClone(page.data.ledgerSplit);
  rows=mutation==='insert'?[row(32),...rows]:rows.map((item,i)=>i?item:{...item,name:'更正名称，不改原单编号'});
  revision='changed';
  await page.loadSplitSources();
  assert.deepEqual(calls,[1,2,1]);
  assert.equal(page.data.ledgerSplit.sourcePage,1);
  assert.equal(page.data.ledgerSplit.sources[0].name,mutation==='insert'?'费用 32':'更正名称，不改原单编号');
  assert.deepEqual(page.data.ledgerSplit.source,draft.source);
  assert.deepEqual(page.data.ledgerSplit.rows,draft.rows);
  assert.equal(page.data.ledgerSplit.reason,draft.reason);
  await page.loadSplitSources();
  assert.deepEqual(calls,[1,2,1,2]);
  assert.equal(new Set(page.data.ledgerSplit.sources.map(item=>item.id)).size,mutation==='insert'?32:31);
  assert.equal(page.data.ledgerSplit.hasMoreSources,false);
 }
});


test('分摊原单金额变化须明确复核；保留手输草稿，不覆盖他人新版本', async t => {
 const http=require('../miniprogram/api/http');
 const oldWx=global.wx;global.wx={pageScrollTo(){},showToast(){}};
 t.after(()=>{global.wx=oldWx;});
 let amount, version, revision, rows, conflicts, posts, reads;
 t.mock.method(http,'sessionGuard',()=>()=>true);
 t.mock.method(http,'get',async (url,query)=>{
  if(url.endsWith('/allocation-sources')){
   assert.equal(query.month,'2026-11');
   const offset=(query.pageNo-1)*30;
   return {revision,list:rows.slice(offset,offset+30),hasMore:rows.length>offset+30};
  }
  assert.match(url,/payables\/31\/allocations$/);
  reads++;
  return {source:{id:'31',total_cents:amount},version,history:[],shares:[{projectId:'8',status:'ACTIVE',
    name:'在建工程',amountCents:120000,basis:'原依据'}]};
 });
 t.mock.method(http,'post',async (url,payload)=>{
  assert.match(url,/payables\/31\/allocations$/);posts.push(payload);
  if(conflicts)throw {code:1099000001,message:'数据版本已过期，请刷新后重试'};
  return {version:8};
 });
 for(const scenario of ['amount','version','save-conflict','percent']){
  amount=600000;version=7;revision='first';conflicts=false;posts=[];reads=0;
  rows=Array.from({length:31},(_,i)=>({id:String(31-i),name:'费用 '+(31-i),date:'2026-11-12',amount_cents:amount}));
  const {page}=harness();page.loadBookLedger=()=>{};
  page.setData({bookMonth:'2026-11',bookResult:{ledgerBusinessVersion:1,allocationSourcesPaged:true},companyLedger:{entries:[]}});
  await page.openSplitPreview();
  await page.chooseSplitSource({detail:{value:0}});
  if(scenario==='percent')page.changeSplitMode(event('',{mode:'percent'}));
  page.editSplitValue({currentTarget:{dataset:{index:0,field:'value'}},detail:{value:scenario==='percent'?'25':'1250'}});
  page.editSplitValue({currentTarget:{dataset:{index:0,field:'basis'}},detail:{value:'新依据'}});
  page.editSplitReason({detail:{value:'未提交的说明'}});
  const before=structuredClone(page.data.ledgerSplit);
  amount=800000;revision='second';rows[0]={...rows[0],amount_cents:amount};
  if(scenario==='version')version=8;
  if(scenario==='save-conflict'){
   conflicts=true;await page.showSplitPreview();conflicts=false;
   assert.equal(posts.length,1);
  }else await page.loadSplitSources();
  assert.equal(page.data.ledgerSplit.sourceReview.state,'needed');
  const beforeCount=posts.length;await page.showSplitPreview();assert.equal(posts.length,beforeCount);
  await page.chooseSplitSource({detail:{value:0}});
  assert.equal(reads,2);
  assert.deepEqual(page.data.ledgerSplit.rows,before.rows);
  assert.equal(page.data.ledgerSplit.reason,before.reason);
  assert.equal(page.data.ledgerSplit.source.amount_cents,600000);
  assert.equal(page.data.ledgerSplit.assigned,before.assigned);
  await page.showSplitPreview();assert.equal(posts.length,beforeCount);
  page.confirmSplitSourceAmount();
  assert.equal(posts.length,beforeCount);
  if(scenario==='version'){
   assert.equal(page.data.ledgerSplit.sourceReview.state,'version');
   assert.equal(page.data.ledgerSplit.version,7);
   await page.showSplitPreview();assert.equal(posts.length,0);
  }else{
   assert.equal(page.data.ledgerSplit.source.amount_cents,800000);
   await page.showSplitPreview();
   assert.equal(posts.length,beforeCount+1);
   assert.equal(posts.at(-1).expectedSourceCents,800000);
   assert.equal(posts.at(-1).expectedVersion,7);
   assert.equal(posts.at(-1).shares[0].amountCents,scenario==='percent'?200000:125000);
   assert.equal(posts.at(-1).shares[0].basis,'新依据');
   assert.equal(posts.at(-1).reason,'未提交的说明');
  }
 }
});

test('原单首次读取期间翻页发现调价，仍可在原页复核并保留草稿', async t => {
  const http = require('../miniprogram/api/http');
  const originalWx = global.wx;
  global.wx = { pageScrollTo() {} };
  t.after(() => { global.wx = originalWx; });
  t.mock.method(http, 'sessionGuard', () => () => true);

  let latestAmount = 600000;
  let finishFirstRead;
  const firstRead = new Promise(resolve => { finishFirstRead = resolve; });
  let detailReads = 0;
  t.mock.method(http, 'get', async (url, query) => {
    if (url.endsWith('/allocation-sources')) {
      const source = { id: '31', name: '吊车费', date: '2026-11-12', amount_cents: latestAmount };
      return { revision: String(latestAmount), list: query.pageNo === 1 ? [source] : [], hasMore: query.pageNo === 1 };
    }
    assert.ok(url.endsWith('/payables/31/allocations'));
    const amount = latestAmount;
    if (++detailReads === 1) await firstRead;
    return { source: { id: '31', total_cents: amount }, version: 7, shares: [], history: [] };
  });

  const { page } = harness();
  page.setData({ bookMonth: '2026-11', bookResult: { allocationSourcesPaged: true } });
  await page.openSplitPreview();
  const opening = page.chooseSplitSource({ detail: { value: 0 } });
  page.editSplitReason({ detail: { value: '按台班分摊' } });
  latestAmount = 800000;
  await page.loadSplitSources();
  finishFirstRead();
  await opening;
  assert.equal(page.data.ledgerSplit.loading, false);
  assert.equal(page.data.ledgerSplit.version, 7);
  await page.recheckSplitSource();
  assert.equal(page.data.ledgerSplit.sourceReview.state, 'confirm');
  page.confirmSplitSourceAmount();
  assert.equal(page.data.ledgerSplit.source.amount_cents, 800000);
  assert.equal(page.data.ledgerSplit.reason, '按台班分摊');
});

test('换退款原单清除凭据和旧请求键，同一原单保留输入，早于实际收款不提交', async()=>{
 const {page,api}=harness('2026-12-10');
 page.data.platformRegister.refundable=['11','12'].map(id=>({id,date:'2026-12-02',label:id,amountCents:5000,refundableCents:5000}));
 page.openRegister(event('refund'));page.syncJourneyForm();
 const choose=value=>page.journeyChooseRefund({detail:{value}});
 choose(0);page.registerIdem='route-11';
 page.setData({'registerForm.voucherPath':'/test/a.jpg','registerForm.voucherName':'a.jpg'});
 choose(0);
 assert.equal(page.data.registerForm.voucherPath,'/test/a.jpg');assert.equal(page.registerIdem,'route-11');
 choose(1);
 assert.equal(page.data.registerForm.receiptId,'12');assert.equal(page.data.registerForm.voucherPath,'');assert.equal(page.registerIdem,null);
 let writes=0;api.registerRefund=async()=>{writes++;return {id:'22'};};
 page.setData({'registerForm.amount':'20','registerForm.reason':'模拟退款','registerForm.date':'2026-12-01'});
 await page.submitJourneyRegister();
 assert.equal(writes,0);assert.match(page.data.registerError,/不能早于原收款日期/);
});

test('普通收款修订冲突的迟到读取不会覆盖新原单',async()=>{
 const {page,api}=harness();
 page.data.platformLedger=[{id:'r-11',category:'收款',amountText:'¥100.00',revisionVersion:1},{id:'r-12',category:'收款',amountText:'¥600.00',revisionVersion:1}];
 let finish,started=false;
 api.reviseReceipt=async()=>{throw {code:1102000003};};
 api.receipts=()=>{started=true;return new Promise(resolve=>{finish=resolve;});};
 api.revisions=async id=>[{baseRevisionVersion:1,originalAmountCents:100,newAmountCents:200,note:'历史 '+id}];
 await page.openRevision(event('',{id:'r-11'}));
 page.setData({'revisionForm.amount':'125','revisionForm.note':'旧单'});
 const submitting=page.submitRevision();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(started,true);
 page.cancelRegister();
 await page.openRevision(event('',{id:'r-12'}));
 finish([{id:'11',revisionVersion:6,amountCents:12500}]);await submitting;
 assert.equal(page.data.revisionForm.receiptId,'12');
 assert.equal(page.data.revisionForm.baseRevisionVersion,1);
 assert.equal(page.data.revisionForm.originAmount,'¥600.00');
 assert.equal(page.data.revisionHistory.rows[0].note,'历史 12');
});

test('待付款与报销办理复用后端确认的员工剩余余额',()=>{
 const {page}=harness();
 page.__financeFacts={...facts,payables:[{id:'reim',sourceType:'reimbursement',sourceRef:'personal',status:'已结清',totalCents:10000}],
   payments:[{id:'personal',amountCents:10000,status:'已核实',payableId:'origin',fundingType:'EMPLOYEE'},{id:'reimbursed',amountCents:10000,status:'已核实',payableId:'reim',fundingType:'COMPANY'}],refunds:[]};
 page.data.reimbursementRows=[{id:'reim',eligible_cents:10000,reimbursed_cents:10000,recovered_cents:5000,remaining:5000}];
 page.refreshJourney();
 assert.equal(page.data.journeyPayables[0].remainingCents,5000);
 assert.equal(page.data.journeyPayables[0].canPay,true);
 assert.equal(page.data.journeyReimbursements[0].remaining,5000);
});

test('归档售后补记按费用发生日和实付日提交，旧后端不发混账期写入',async()=>{
 const {page,http}=expenseHarness('2026-12-10'), sent=[];
 page.data.ledgerSpendStatus='partial';
 page.setData({'wbForm.archivedAfterSale':true,'wbForm.afterSaleReference':'WX-17','wbForm.category':'售后返修',
   'wbForm.date':'2026-11-28','wbForm.separatePaymentDate':true,'wbForm.paymentDate':'2026-12-02',
   'wbForm.amount':'1200','wbForm.initialPayment':'500'});
 http.post=async(url,body)=>{sent.push({url,body});return url.endsWith('candidates')?{candidates:[]}:{id:'81'};};
 await page.submitJourneyEntry();assert.equal(sent.length,0);assert.match(page.data.wbError,/不能分别登记/);
 page.data.bookResult={ledgerBusinessVersion:1,archivedAfterSalePaymentDateEnabled:true};
 await page.submitJourneyEntry();
 assert.deepEqual(sent.map(({body})=>[body.date,body.paymentDate,body.initialPaymentCents]),
   [['2026-11-28','2026-12-02',50000],['2026-11-28','2026-12-02',50000]]);
});

test('转账更正银行凭据只在当前原单显示，返回同一单也不接收旧预览', async t => {
  const h = harness('2026-12-11');
  const http = require('../miniprogram/api/http'), auth = require('../miniprogram/api/auth');
  const download = require('../miniprogram/utils/b-asset-download'), previews = [], pending = new Map(), tickets = [];
  const row = (id, evidenceFileId) => {
    const original = { amountCents: 1000000, businessDate: '2026-12-10', fromAccount: '甲', toAccount: '乙' };
    return { ...original, id, kind: 'TRANSFER', reversalSupported: true, correctionVersion: '0', corrections: [
      { id: '9' + id, state: 'PENDING', original, proposed: { ...original, amountCents: 980000 },
        requestedBy: '2', evidenceFileId },
    ] };
  };
  const rows = { '71': row('71', '301'), '72': row('72', '302') };
  t.mock.method(http, 'sessionGuard', () => () => true);
  t.mock.method(auth, 'currentApiPost', () => ({ orgType: 'store', roleCode: 'finance-lead', userId: '3' }));
  t.mock.method(http, 'get', async url => rows[url.split('/').at(-1)]);
  h.http.post = async url => {
    const id = url.split('/').at(-2); tickets.push(id);
    return { downloadUrl: id };
  };
  t.mock.method(download, 'downloadTicketFile', ({ downloadUrl }) => new Promise(resolve => {
    pending.set(downloadUrl, () => resolve({ contentType: 'image/png', tempFilePath: '/mock/' + downloadUrl }));
  }));
  h.wx.previewImage = ({ urls }) => previews.push({ file: urls[0], transfer: h.page.data.journeyResult.id });
  h.page.setData({ bookScope: 'company' });
  const open = id => h.page.findFundMovement(event('', { id }));
  const peek = id => h.page.openChangeEvidence(event('', { id }));
  await open('71');
  const stale = peek('301'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof pending.get('301'), 'function', '前一单的凭据下载已开始');
  await open('72'); pending.get('301')(); await stale;
  assert.deepEqual(previews, []);
  await peek('301'); assert.deepEqual(tickets, ['301']);
  const current = peek('302'); await new Promise(resolve => setImmediate(resolve));
  pending.get('302')(); await current;
  assert.deepEqual(previews, [{ file: '/mock/302', transfer: '72' }]);
  await open('71');
  const reopen = peek('301'); await new Promise(resolve => setImmediate(resolve));
  await open('72'); await open('71');
  pending.get('301')(); await reopen;
  assert.equal(previews.length, 1);
});

test('cancelled material is separate from active payables and its actual payment uses the same original id',()=>{
 const pending={...facts.payables[0],status:'待核实',materialReviewId:'9223372036854775805'};
 const rows=J.payableRows({...facts,payables:[pending,...facts.payables.slice(1)]},books,stages);
 const q=rows.find(row=>row.id===pending.id);
 assert.equal(q.totalCents,50000);assert.equal(q.paidCents,15000);
 assert.equal(q.remainingCents,0);assert.equal(q.canPay,false);assert.equal(q.materialReview,true);
 const cleared=J.payableRows({...facts,payables:[{...pending,status:'进行中',materialReviewId:null,totalCents:21000}]},books,stages)[0];
 assert.equal(cleared.remainingCents,6000);assert.equal(cleared.canPay,true);
 const {page,calls}=harness();
 page.setData({journeyPayables:[q]});
 page.recordCancelledMaterialPayment(event('payment',{id:q.id}));
 assert.equal(page.data.registerForm.payableId,q.id);
 assert.equal(page.data.registerForm.materialReviewId,pending.materialReviewId);
 assert.equal(page.data.registerForm.amount,'');assert.equal(page.data.registerForm.payDate,'');
 assert.equal(calls.length,0);
});

test('actual cancelled-material payment submits the original payable despite zero ordinary outstanding, and retry freezes the request',async()=>{
 const {page,api,http}=harness('2026-12-12'); const calls=[];
 http.currentPostId=()=> 'cancelled-material-actual';
 http.get=async()=>({});
 api.registerPayment=async()=>assert.fail('explicit supplement must never use ordinary payment');
 http.post=async(url,body,headers)=>{
  assert.equal(url,'/franchise/finance/payments/cancelled-material-supplements');
  calls.push(JSON.stringify({body,key:headers['Idempotency-Key']}));
  if(calls.length===1)throw {code:-1};
  return {paymentId:'808'};
 };
 const id='9007199254741011';
 const pending={id,status:'待核实',stage:'engineering',totalCents:8000,materialReviewId:'9007199254741012'};
 const q=J.payableRows({payables:[pending]},[],[])[0];
 page.setData({journeyPayables:[q]});
 page.recordCancelledMaterialPayment(event('payment',{id}));
 Object.assign(page.data.registerForm,{amount:'40',accountName:'公司银行'});
 await page.submitJourneyRegister();
 assert.equal(page.data.journeyErrorField,'date');assert.equal(calls.length,0);
 page.data.registerForm.payDate='2026-12-11';
 page.setData({'journeyPayment.id':'wrong'});
 await page.submitJourneyRegister();
 assert.equal(page.data.journeyErrorField,'source');assert.equal(calls.length,0);
 page.setData({'journeyPayment.id':id,'journeyPayment.materialReviewId':'9007199254741013'});
 await page.submitJourneyRegister();
 assert.equal(page.data.journeyErrorField,'source');assert.equal(calls.length,0);
 page.setData({'journeyPayment.materialReviewId':pending.materialReviewId});
 await page.submitJourneyRegister();
 assert.match(page.data.registerError,/付款流水号或上传付款凭据/);assert.equal(calls.length,0);
 page.data.registerForm.transactionNo='OFFLINE-40';
 await page.submitJourneyRegister();
 assert.equal(page.data.paymentPending,true);
 const recorded=JSON.parse(calls[0]);
 assert.equal(recorded.body.amountCents,4000);assert.equal(recorded.body.payableId,id);
 assert.equal(recorded.body.materialReviewId,pending.materialReviewId);
 assert.equal(recorded.body.transactionNo,'OFFLINE-40');
 assert.equal(recorded.body.payDate,'2026-12-11');assert.equal(recorded.key,'sticky-key');
 page.data.registerForm.amount='45';
 await page.retryPendingPayment();
 assert.equal(calls.length,2);assert.equal(calls[0],calls[1]);
 assert.equal(page.data.journeyResult.id,'808');
 const [confirmed]=J.payableRows({payables:[{...pending,status:'进行中',materialReviewId:null,totalCents:6000}],
   payments:[{id:'808',payableId:id,status:'已核实',amountCents:4000}]},[],[]);
 assert.equal(confirmed.remainingCents,2000);assert.equal(confirmed.canPay,true);
});

test('旧后端未开放取消材料补记时，不回退普通付款且保留原草稿',async()=>{
 const {page,api,http}=harness('2026-12-12'); const posts=[],lookups=[];
 http.currentPostId=()=> 'cancelled-material-unsupported';
 api.registerPayment=async()=>assert.fail('旧后端不能自动改为普通付款');
 http.post=async(url,body,headers,options)=>{
  posts.push({url,body,headers,options});
  throw {statusCode:404,code:500,message:'No mapping'};
 };
 http.get=async(url,params)=>{lookups.push({url,params});return {state:'NOT_REGISTERED'};};
 const id='9007199254741011',materialReviewId='9007199254741012';
 page.setData({journeyPayables:J.payableRows({payables:[{id,status:'待核实',stage:'engineering',totalCents:8000,materialReviewId}]},[],[])});
 page.recordCancelledMaterialPayment(event('payment',{id}));
 Object.assign(page.data.registerForm,{amount:'40',accountName:'公司银行',payDate:'2026-12-11',transactionNo:'OFFLINE-40'});
 await page.submitJourneyRegister();
 assert.equal(posts.length,1);
 assert.equal(posts[0].url,'/franchise/finance/payments/cancelled-material-supplements');
 assert.equal(posts[0].body.materialReviewId,materialReviewId);
 assert.equal(posts[0].options.includeHttpStatus,true);
 assert.equal(lookups[0].url,'/franchise/finance/payments/registration-result');
 assert.equal(lookups[0].params.key,'sticky-key');
 assert.equal(page.data.registerForm.amount,'40');
 assert.equal(page.data.paymentPending,false);
 assert.match(page.data.registerError,/没有改用普通付款登记/);
});

test('付款入口只列有权限的项目，保持精确编号，选计划不产生支出',()=>{
 const {page,opened,calls,auth}=harness();
 const second={scope:'project:9223372036854775807',name:'同名客户',location:'东区'};
 page.setData({workbenchReady:true,view:'flows',workbenchBooks:[...books,{scope:'book:89'},second,{scope:'project:NaN'}]});
 page.syncJourneyForm();
 assert.deepEqual(Array.from(page.data.materialProjects,b=>b.scope),[books[1].scope,second.scope]);
 const select={detail:{value:'1'}};
 page.openMaterialProject(select);
 assert.deepEqual(opened,['/pages/build/record/index?id=9223372036854775807&view=materials']);
 assert.equal(page.data.materialScope,second.scope);
 for(const blocked of [{bookEmployeeFactsLoading:true},{paymentPending:true},{registerForm:{cancelledMaterialPayment:true}},
   {workbenchError:'读取失败'},{workbenchBooks:books},{journeyEnabled:false}]){
   const saved=page.data;page.data={...saved,...blocked};page.openMaterialProject(select);page.data=saved;
 }
 auth.currentApiPost=()=>({orgType:'store',roleCode:'engineer'});page.openMaterialProject(select);
 assert.equal(opened.length,1);assert.equal(calls.length,0);
 page.__entryOrigin={view:'book'};page.syncJourneyForm();
 assert.deepEqual(Array.from(page.data.materialProjects,b=>b.scope),[books[1].scope]);
 page.setData({bookScope:'company'});page.syncJourneyForm();assert.equal(page.data.materialProjects.length,0);
});
test('合同期次按分比较，已收齐可查变更但不再显示收款按钮',()=>{
 const {page}=harness();
 page.data.financialStages=['90','100'].map((v,i)=>({...stages[0],id:String(i+1),amount_cents:'100',collected_cents:v}));
 page.refreshJourney();
 assert.equal(page.data.financialStages[0].hasRemaining,true);
 assert.equal(page.data.financialStages[0].remainingText,'0.10');
 assert.equal(page.data.financialStages[1].hasRemaining,false);
});

test('a fresh 30k paused payable cannot be overridden or opened by a stale 25k payable snapshot',()=>{
 const {page}=harness();
 const PT=require('../miniprogram/utils/platform-todos');
 const key='fr-fin-workbench:payable:123',base={key,title:'材料采购',amountCents:3000000,actionable:true,appPath:'/pages/admin/finance-desk/index?view=flows&tab=payables'};
 page.data.view='desk';
 page.data.journeyPayables=[{id:'123',canPay:true,remainingCents:2500000,remainingText:'25,000.00',projectName:'同一项目',name:'已调整材料'}];
 for(const status of ['付款已暂停，请先核对采购','待付款']){
  const task=PT.rowOf({...base,status});
  page.data.platformTodos={status:'ready',rows:[task]};
  const card={amount:task.amount,status:task.status,...page.presentFinanceTask(task)};
  assert.equal(card.amount,'¥30000.00');assert.equal(card.status,status);assert.equal(card.actionLabel,'重新核对');
  page.openFinanceTask(event('',{key,task:'1'}));
  assert.equal(page.data.registerType,undefined);
 }
 const task=PT.rowOf({...base,status:'待付款',amountCents:2500000});
 page.data.platformTodos.rows=[task];
 page.openFinanceTask(event('',{key,task:'1'}));
 assert.equal(page.data.registerForm.payableId,'123');
});

test('cancelled material review URL verifies exact project, payable and event before opening only review',()=>{
 const {page}=harness();
 const id='9007199254740993',project='9007199254740994',review='9007199254740995';
 page.__messageWorkbenchReady=true;
 const cases=[
  {p:project,e:review,canPay:false,shouldOpen:true},
  {p:project,e:'9007199254740996',canPay:true,shouldOpen:false},
  {p:'9007199254740997',e:review,canPay:true,shouldOpen:false}
 ];
 for(const c of cases){
  page.data.view='flows';page.options={view:'flows',homePayable:id,projectId:c.p,materialReviewId:c.e};
  page.__homePayableOpened=false;page.data.journeyPayables=[{id,projectId:project,materialReview:!c.canPay,materialReviewId:review,canPay:c.canPay}];
  let target=null;
  page.openPayableAdjustment=e=>{target=e.currentTarget.dataset;};
  page.payJourneyRow=()=>assert.fail('review route cannot downgrade to normal payment');
  page.openJourneyCash=()=>assert.fail('review route cannot silently open another original record');
  page.openHomePayable();
  if(c.shouldOpen){assert.equal(target.id,id);assert.equal(target.materialReview,review);}
  else{assert.equal(target,null);assert.match(page.data.workbenchError,/已变化/);}
 }
});

test('progress dedup is by typed source ID, not amount, label or untyped ID',()=>{
 const {page}=harness();
 page.data.deskHome={};
 page.__journeyProgress=[{id:'payable:123'},{id:'payable:124'},{id:'declaration:123'},{id:'employee:123'},{id:'declaration:125'}];
 page.data.platformTodos={rows:[
  {key:'fr-fin-material:cancel:123:456',clickable:true},
  {key:'fr-fin-workbench:receivable:125',clickable:true},
  {key:'fr-sale-finance:123',clickable:true},
  {key:'fr-fin-workbench:reimburse:123',clickable:true}
 ]};
 page.syncFinanceProgress();
 assert.equal(page.data.journeyProgress.map(r=>r.id).join(','),'payable:124,declaration:125');
});

test('a typed due-receivable route refuses an earlier plan version, while same-version and legacy links resolve the exact stage',()=>{
 const {page,http,auth}=harness();
 const id='9007199254740999',contract='9007199254740998';
 http.routeScope=page.__financeIdentity=page.__ledgerRouteIdentity='finance-stage-test';
 auth.currentApiPost=()=>({roleCode:'finance',orgType:'store',permissions:['franchise:fin:register']});
 page.__messageWorkbenchReady=true;page.__homeStageLedgerState='ready';
 for(const candidate of [{homeStageVersion:'2'},{homeStageVersion:''},{homeStageVersion:'3'},{}]){
  page.options={homeStage:id,...candidate};
  page.__homeStageOpened=false;
  page.setData({view:'flows',flowTab:'receivables',wbForm:null,platformFinance:{status:'ready'},
    financialStages:[{id,contract_id:contract,plan_version:3,can_collect:true,amount_cents:40800000,collected_cents:0}]});
  page.refreshJourney();
  if(candidate.homeStageVersion==='3'||!Object.hasOwn(candidate,'homeStageVersion')){
   assert.equal(page.data.wbForm.stageId,id);assert.equal(page.data.wbForm.scope,'contract:'+contract);
  }else{
   assert.equal(page.data.wbForm,null);assert.match(page.data.homeStageNotice,/版本已变化|原单已变化/);
  }
 }
});

test('batch2: 报销按余额分组并准确计数，已结清不再显示待报销零元',()=>{
 const h=harness(),flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
 const words=nodes=>flat(nodes).map(n=>n.text||'').join('');
 const p=h.page;
 p.setData({view:'reimbursements',workbenchReady:true,reimbursementRows:[
  {id:'3',payer_name:'已结清验收人',stage:'差旅费报销',pay_date:'2026-12-16',remaining:0,eligible_cents:120000,reimbursed_cents:120000},
  {id:'2',payer_name:'待归还验收人',stage:'差旅费报销',pay_date:'2026-12-16',remaining:-10000,eligible_cents:110000,reimbursed_cents:120000},
  {id:'1',payer_name:'待报销验收人',stage:'差旅费报销',pay_date:'2026-12-16',remaining:120000,eligible_cents:120000,reimbursed_cents:0},
  {id:'4',payer_name:'待核验收人',stage:'差旅费报销',pay_date:'2026-12-16',remaining:0.5,eligible_cents:120000,reimbursed_cents:120000}
 ]});p.refreshJourney();
 const file=path.resolve('miniprogram/pages/admin/finance-desk/journey.wxml'),render=require('./role-page-runtime.cjs').render;
 const cards=()=>flat(render(file,p.data)).filter(n=>String(n.attrs?.class||'').split(/\s+/).includes('journey-employee'));
 assert.deepEqual(Array.from(p.data.journeyReimbursements.map(row=>row.id)),['1','2','3','4']);
 for(const [state,person,action,id] of [
  ['待报销','待报销验收人','reimburseEmployee','1'],
  ['待归还','待归还验收人','recoverEmployee','2'],
  ['已结清','已结清验收人',null,'3'],
  ['待核实','待核验收人',null,'4']
 ]){
  p.changeReimbursementTab(event('',{state}));
  const rows=cards();
  assert.equal(rows.length,1);
  const text=words(rows);
  assert.ok(text.includes(person));
  const writes=flat(rows).filter(n=>['reimburseEmployee','recoverEmployee'].includes(n.attrs?.bindtap));
  assert.deepEqual(writes.map(n=>[n.attrs.bindtap,n.attrs['data-id']]),action?[[action,id]]:[]);
  if(state==='已结清')assert.doesNotMatch(text,/待报销|待归还/);
  if(state==='待核实')assert.match(text,/待核验收人.*原单余额待核实/s);
 }
 const view=render(file,p.data);
 const toolbar=flat(view).find(n=>String(n.attrs?.class||'').split(/\s+/).includes('reimbursement-toolbar'));
 assert.match(words([toolbar]),/待报销\s*1.*待归还\s*1.*已结清\s*1.*待核实\s*1/s);
});

test('batch2: 项目账结清仍保留原金额和历史，未结及归还仍使用各自原单',()=>{
 const {page}=harness(),flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
 const words=nodes=>flat(nodes).map(n=>n.text||'').join('');
 const data={...page.data,view:'book',ready:true,platformApiMode:true,projectLedgerReadOnly:false,journeyDeclaration:null,designReceiptForm:null,wbForm:null,registerType:null,bookScope:'project',bookFlowTab:'employee',bookResult:{},bookEmployeeRows:[
  {id:'settled-1200',payer_name:'结清验收',remaining:0,remainingText:'0.00',eligibleText:'1,200.00',paidText:'1,200.00'},
  {id:'pending-1200',payer_name:'待报销验收',remaining:120000,remainingText:'1,200.00',eligibleText:'1,200.00',paidText:'0.00'},
  {id:'return-100',payer_name:'归还验收',remaining:-10000,remainingText:'100.00',eligibleText:'1,100.00',paidText:'1,200.00'}
 ]};
 for(const journeyEnabled of [true,false]){
  const view=require('./role-page-runtime.cjs').render(path.resolve('miniprogram/pages/admin/finance-desk/index.wxml'),{...data,journeyEnabled});
  const rows=flat(view).filter(n=>n.attrs?.class==='book-employee-row');
  assert.equal(rows.length,3);
  const [settled,pending,returning]=rows;
  assert.match(words([settled]),/结清验收.*已结清.*应报销 ¥1,200\.00.*已报销 ¥1,200\.00/s);
  assert.doesNotMatch(words([settled]),/待报销|员工应归还|办理报销|登记归还/);
  assert.match(words([pending]),/待报销.*¥ 1,200\.00/s);
  assert.match(words([returning]),/员工应归还.*¥ 100\.00/s);
  assert.ok(flat([pending]).some(n=>n.attrs?.bindtap==='reimburseEmployee'&&n.attrs?.['data-id']==='pending-1200'));
  assert.ok(flat([returning]).some(n=>n.attrs?.bindtap==='recoverEmployee'&&n.attrs?.['data-id']==='return-100'));
  if(journeyEnabled)assert.ok(flat([settled]).some(n=>n.attrs?.bindtap==='openEmployeeAdvance'&&n.attrs?.['data-id']==='settled-1200'));
 }
});

test('batch2: 付款详情严格显示真实原始付款信息，办理按钮仍按现有权限与能力',()=>{
 const {render}=require('./role-page-runtime.cjs');
 const file=path.resolve('miniprogram/pages/admin/finance-desk/index.wxml');
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]),words=node=>flat([node]).map(n=>n.text||'').join('');
 const byClass=(nodes,name)=>nodes.find(n=>String(n.attrs?.class||'').split(/\s+/).includes(name));
 const id='9223372036854773123',key='p-'+id,number='原流水20261216abcdefghijklmnopqrstuvwxyz9876543210';
 const payment={id,key,type:'PAYMENT',label:'付款',fundMovement:false,name:'验收窗户及工地运输费用（一期暖色调样式）',sign:'−',amount:'20,000.00',tone:'expense',statusText:'已登记',date:'2026-12-15',counterparty:'李师傅',sourceLabel:'材料',account_name:'验收银行账户',transaction_no:number,note:'保留长备注与原字段',payable_id:'9223372036854773122',voucher_file_id:'12345',canRefund:true,canVoid:true};
 const state={view:'flows',flowTab:'ledger',journeyEnabled:true,journeyDeclaration:null,designReceiptForm:null,ready:true,bookEntryReadOnly:false,homeBookEntryReadOnly:false,projectLedgerFinance:false,
  wbForm:null,registerType:'',journeyResult:null,ledgerFundsForm:null,ledgerSplit:null,ledgerCategoryOpen:false,ledgerSpending:false,platformFinance:{status:'ready'}};
 const draw=(detail,extra={})=>flat(render(file,{...state,bookEntryDetail:detail,...extra}));
 const action=(nodes,name)=>nodes.find(n=>n.attrs?.bindtap===name);
 const nodes=draw(payment);
 assert.ok(byClass(nodes,'book-detail-sheet'),'真实付款详情模板要先渲染');
 const sheet=byClass(nodes,'payment-detail-sheet'),summary=byClass(nodes,'payment-detail-summary');
 assert.ok(sheet&&summary,'按确认稿显示付款专属米色摘要');
 assert.match(words(sheet),/付款详情.*(?:已登记).*付款信息.*日期.*对方.*分类.*账户.*记录编号/s);
 assert.match(words(summary),/验收窗户及工地运输费用.*−¥20,000\.00.*已登记/s);
 assert.equal(nodes.filter(n=>n.attrs?.selectable!=null && [id,number].includes(words(n))).length,2,'编号及流水不脱敏/不截断并可选择复制');
 assert.ok(words(sheet).includes(payment.note));
 assert.ok(words(sheet).includes(payment.payable_id));
 assert.ok(byClass(nodes,'book-detail-scroll')?.attrs?.['scroll-y']!==undefined);
 assert.ok(byClass(nodes,'book-detail-mask')?.attrs?.bindtap==='closeBookEntry');
 assert.equal(action(nodes,'refundBookEntry')?.attrs?.class?.includes('fin-primary'),true);
 assert.equal(action(nodes,'openFinanceSupplement')?.attrs?.['data-id'],id);
 assert.equal(action(nodes,'openFinanceSupplement')?.attrs?.['data-kind'],'payment');
 assert.equal(action(nodes,'openPaymentVoid')?.attrs?.['data-id'],key);
 assert.ok(action(nodes,'openBookVoucher'));
 const unlockedOrder=flat([byClass(nodes,'payment-detail-actions')]).filter(n=>n.tag==='button').map(n=>n.attrs.bindtap);
 assert.deepEqual(unlockedOrder,['refundBookEntry','openBookVoucher','openFinanceSupplement','openPaymentVoid']);
 const locked=draw({...payment,canRefund:false,canVoid:false,statusText:'已作废',voucher_file_id:''});
 assert.match(words(byClass(locked,'payment-detail-summary')),/已作废/);
 assert.ok(!action(locked,'refundBookEntry')&&!action(locked,'openPaymentVoid')&&!action(locked,'openBookVoucher'));
 const readonly=draw(payment,{bookEntryReadOnly:true,homeBookEntryReadOnly:true});
 assert.ok(action(readonly,'openBookVoucher')&&!action(readonly,'openFinanceSupplement')&&!action(readonly,'refundBookEntry')&&!action(readonly,'openPaymentVoid'));
 const fund=draw({...payment,fundMovement:true});
 assert.ok(!byClass(fund,'payment-detail-sheet')&&!action(fund,'refundBookEntry')&&!action(fund,'openPaymentVoid'));
 const receipt=draw({...payment,type:'RECEIPT',label:'收款',sign:'+'});
 assert.ok(!byClass(receipt,'payment-detail-sheet')&&words(action(receipt,'refundBookEntry'))==='登记退款');
 const css=fs.readFileSync('miniprogram/pages/admin/finance-desk/project-books.wxss','utf8');
 assert.match(css,/\.payment-detail-summary-row\s*\{[^}]*flex-wrap:\s*wrap/);
 assert.match(css,/\.payment-detail-sheet \.book-info-row>text:last-child\s*\{[^}]*overflow-wrap:\s*anywhere/);
});

test('退料未结的原应付从旧提醒打开不得进付款或误开已付历史，待核原额保持',()=>{
 const h=harness(),{page}=h;
 const [q]=J.payableRows({...facts,payables:[{...facts.payables[0],materialReturnHold:true}]},books,stages);
 assert.equal(q.canPay,false);assert.equal(q.remainingCents,35000);assert.match(q.label,/退料待核实/);
 page.data.view='flows';page.options={view:'flows',homePayable:q.id,projectId:q.projectId};
 page.__homePayableOpened=false;page.__messageWorkbenchReady=true;page.data.journeyPayables=[q];
 page.payJourneyRow=()=>assert.fail('held original cannot enter ordinary pay');
 page.openJourneyCash=()=>assert.fail('old reminder cannot open a historical payment as the return');
 page.openHomePayable();
 assert.match(page.data.workbenchError,/有退料待核实/);
 const rendered=require('./role-page-runtime.cjs').render(path.resolve('miniprogram/pages/admin/finance-desk/journey.wxml'),{
  ...page.data,visible:true,journeyEnabled:true,flowTab:'payables',platformFinance:{status:'ready'},journeyPayableCount:1
 });
 const flatten=nodes=>nodes.flatMap(node=>[node,...flatten(node.children)]);
 const controls=flatten(rendered);
 assert.match(controls.map(node=>node.text||'').join(''),/退料待核实/);
 assert(!controls.some(node=>node.attrs?.bindtap==='payJourneyRow'));
});

test('approved #05 distinct lanes keep their original order IDs, actions and displayed amounts',()=>{
 const {page:p}=harness(),ordinary='90071992547409931',cancelled='90071992547409932',returning='90071992547409933',employee='90071992547409934',review='90071992547409935';
 const history={id:'advance',payableId:'source',status:'已核实',fundingType:'EMPLOYEE',amountCents:120000,payDate:'2026-12-16'};
 p.__financeFacts={receipts:[],refunds:[],payments:[history,{id:'paid',payableId:employee,status:'已核实',fundingType:'COMPANY',amountCents:60000,payDate:'2026-12-16'}],
  payables:[
   {id:ordinary,name:'正常材料',stage:'engineering',status:'进行中',totalCents:3600000},
   {id:employee,name:'员工差旅原单',sourceType:'reimbursement',sourceRef:'advance',status:'进行中',totalCents:120000},
   {id:cancelled,name:'已取消材料',stage:'engineering',status:'待核实',totalCents:3600000,materialReviewId:review},
   {id:returning,name:'退料原单',stage:'engineering',status:'进行中',totalCents:2500,materialReturnHold:true}
  ]};
 p.setData({view:'flows',flowTab:'payables',platformFinance:{status:'ready'},workbenchReady:true,reimbursementRows:[qClaim(employee,'员工',60000)]});p.refreshJourney();
 const lanes=qClass(p,'payable-lane');
 assert.equal(lanes.length,3);
 assert.match(qText([lanes[0]]),/材料待核实.*已取消材料.*退料原单/s);
 assert.match(qText([lanes[1]]),/员工报销.*员工差旅原单.*待报销.*600\.00/s);
 assert.match(qText([lanes[2]]),/待付款.*正常材料.*36,000\.00/s);
 const c=(nodes,handlers)=>qFlat(nodes).filter(n=>handlers.includes(n.attrs?.bindtap)).map(n=>[n.attrs.bindtap,n.attrs['data-id'],n.attrs['data-material-review']||'']);
 assert.deepEqual(c([lanes[0]],['payJourneyRow','recordCancelledMaterialPayment','openPayableAdjustment']),[
  ['openPayableAdjustment',cancelled,review],['recordCancelledMaterialPayment',cancelled,''],['openPayableAdjustment',returning,'']]);
 assert.deepEqual(c(lanes.slice(1),['payJourneyRow']).map(x=>x[1]),[employee,ordinary]);
 assert.equal(p.data.journeyPayableCount,4);assert.equal(p.data.journeyPayables[2].remainingCents,0);
 p.setData({reimbursementRows:[qClaim(employee,'员工',120000,120000,null)]});p.refreshJourney();
 const unknown=qClass(p,'payable-lane')[1];
 assert.match(qText([unknown]),/金额待核实.*余额待核实.*合计 待核实/s);
 assert(!qFlat([unknown]).some(n=>n.attrs?.bindtap==='payJourneyRow'));
 assert.equal(p.data.journeyPayables.find(row=>row.id===employee).remainingCents,120000,'only the presentation is gated');
 let definition;
 vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/index.js','utf8'),
  {Page:page=>definition=page,require:()=>({})});
 const pageFile=path.resolve('miniprogram/pages/admin/finance-desk/index.wxml');
 const wholePage=require('./role-page-runtime.cjs').render(pageFile,{...p.data,ready:true,platformApiMode:true,registerType:'',wbForm:null,designReceiptForm:null});
 assert.equal(qFlat(wholePage).filter(n=>n.attrs?.class==='payable-lane').length,3);
 definition.clearFinanceSnapshot.call(p);assert.equal(qClass(p,'payable-lane').length,0);
});

test('已填普通付款同时发生新退料，查同一原应付的新状态后不发付款请求',async()=>{
 const h=harness(),{page,http,calls}=h;
 const [open]=J.payableRows({...facts,payables:[{...facts.payables[0],materialReturnHold:false}]},books,stages);
 for(const response of [{payableId:'q',materialReturnHold:true},{payableId:'different',materialReturnHold:false},{payableId:'q'}]){
  page.setData({journeyPayables:[open]});
  page.payJourneyRow(event('payment',{id:'q'}));
  page.setData({'registerForm.amount':'200','registerForm.accountName':'银行','registerForm.payDate':'2026-11-17'});
  const reads=[];http.get=async url=>{reads.push(url);return response;};
  await page.submitJourneyRegister();
  assert.deepEqual(reads,['/franchise/finance/workbench/payables/q/terms']);
  assert.equal(calls.length,0);assert.match(page.data.registerError,/核对|待核实/);
 }
});

const recoveryTestPayable='9007199254740818';
const recoveryTestReceipt='9007199254740819';
function recoveryDispatchHarness(storage=new Map()) {
  delete require.cache[require.resolve('../miniprogram/pages/admin/finance-desk/payment-recovery')];
  const h=harness(), refreshed=[];
  h.auth.currentApiPost=()=>({roleCode:'finance',orgType:'store',orgId:'92',userId:'45'});
  h.wx.getStorageSync=key=>storage.get(key);
  h.wx.setStorageSync=(key,value)=>storage.set(key,structuredClone(value));
  h.wx.removeStorageSync=key=>storage.delete(key);
  h.page.loadWorkbench=()=>refreshed.push('employee-balance');
  h.page.loadPlatformFinance=force=>refreshed.push(force?'cash-forced':'cash');
  h.page.refreshFinanceTasks=()=>refreshed.push('todo');
  h.page.loadBookLedger=()=>refreshed.push('original-book');
  h.page.financeEntrySaved=(type,form,result)=>refreshed.push([type,result.receiptId]);
  h.page.data.reimbursementRows=[{id:recoveryTestPayable,payable_id:recoveryTestPayable,
    project_id:'9007199254740999',payer_name:'隔离验收员工',stage:'差旅报销',remaining:-5000,
    eligible_cents:5000,reimbursed_cents:10000,pay_date:'2026-11-17'}];
  return {...h,storage,refreshed};
}

test('员工归还回执丢失后重开只读原键，确认为同一原单后刷新账本与员工余额', async()=>{
  const first=recoveryDispatchHarness(), writes=[];
  let uploads=0;
  first.api.uploadVoucher=async()=>{uploads++;return '9007199254740820';};
  first.http.post=async(url,body,headers)=>{
    writes.push({url,body:structuredClone(body),key:headers['Idempotency-Key']});
    throw {code:-1,message:'已发出但回执丢失'};
  };
  first.page.recoverEmployee(event('',{id:recoveryTestPayable}));
  first.page.setData({'wbForm.accountName':'公司账户','wbForm.amount':'20.00','wbForm.voucherPath':'fixture.jpg','wbForm.voucherName':'fixture.jpg'});
  await first.page.submitWorkbench();
  assert.equal(writes.length,1);
  assert.equal(uploads,1);
  assert.equal(first.storage.size,1,'写结果未知时必须持久保存原键和冻结凭据');
  assert.equal(first.page.data.paymentPending,true);
  assert.equal(writes[0].url,'/franchise/finance/workbench/reimbursements/'+recoveryTestPayable+'/recover');
  assert.equal(writes[0].body.voucherFileId,'9007199254740820');
  assert.equal(writes[0].body.amountCents,2000);
  assert.equal(writes[0].body.payableId,undefined);

  const reopened=recoveryDispatchHarness(first.storage);
  let refreshedBalance;
  const priorRow=reopened.page.data.reimbursementRows[0];
  reopened.api.receipts=async()=>[];
  reopened.page.loadWorkbench=()=>{
    reopened.refreshed.push('employee-balance');
    return refreshedBalance=reopened.readWorkbench();
  };
  reopened.page.setData({bookResult:{reimbursementIds:[recoveryTestPayable]}});
  reopened.http.post=async()=>assert.fail('回执已找到不允许再次写');
  reopened.http.get=async(url,args)=>{
    if (url==='/franchise/finance/workbench/reimbursements') return [{...priorRow,recovered_cents:2000}];
    if (url.endsWith('/books')) return books;
    if (url!=='/franchise/finance/workbench/entries/registration-result') return [];
    assert.equal(url,'/franchise/finance/workbench/entries/registration-result');
    assert.equal(args.key,writes[0].key);
    assert.equal(args.reimbursementId,recoveryTestPayable);
    return {kind:'EMPLOYEE_RECOVERY',state:'REGISTERED',payableId:recoveryTestPayable,receiptId:recoveryTestReceipt};
  };
  await reopened.page.resumePayment();
  assert.equal(reopened.page.data.paymentPending,false);
  assert.equal(first.storage.size,0);
  assert.deepEqual(reopened.refreshed,[['recovery',recoveryTestReceipt],'cash-forced','employee-balance','todo','original-book']);
  await refreshedBalance;
  assert.equal(reopened.page.data.reimbursementRows[0].remaining,-3000);
  assert.equal(reopened.page.data.journeyReimbursements[0].state,'待归还');
  assert.equal(reopened.page.data.bookEmployeeRows[0].remaining,-3000);
});

test('员工归还回执不绑定本单则不认领，旧服务仅在明确点击时用冻结原命令重试',async()=>{
  const first=recoveryDispatchHarness(), posts=[];
  first.http.post=async(url,body,headers)=>{
    posts.push({url,body:structuredClone(body),key:headers['Idempotency-Key']});
    throw {code:-1,message:'回执丢失'};
  };
  first.page.recoverEmployee(event('',{id:recoveryTestPayable}));
  first.page.setData({'wbForm.accountName':'公司现金','wbForm.amount':'15.00'});
  await first.page.submitWorkbench();

  const reopened=recoveryDispatchHarness(first.storage);
  reopened.http.post=async(url,body,headers)=>{
    posts.push({url,body:structuredClone(body),key:headers['Idempotency-Key']});
    return {receiptId:recoveryTestReceipt};
  };
  reopened.http.get=async()=>({kind:'EMPLOYEE_RECOVERY',state:'REGISTERED',payableId:'9007199254740821',receiptId:recoveryTestReceipt});
  await reopened.page.retryPendingPayment();
  assert.equal(reopened.page.data.paymentPending,true);
  assert.equal(posts.length,1,'错误原单的回执也不能触发重写');
  assert.equal(reopened.refreshed.length,0);

  reopened.http.get=async()=>({kind:'EMPLOYEE_RECOVERY',state:'REVIEW_REQUIRED',payableId:recoveryTestPayable});
  await reopened.page.retryPendingPayment();
  assert.equal(posts.length,1,'已有原登记迹象但缺确认凭据，不能重发');
  assert.equal(reopened.page.data.paymentPending,true);

  reopened.http.get=async()=>({kind:'EMPLOYEE_RECOVERY',state:'REGISTERED',
    payableId:recoveryTestPayable,receiptId:'9223372036854775808'});
  await reopened.page.retryPendingPayment();
  assert.equal(posts.length,1,'溢出 Java Long 的回执不是有效凭据');
  assert.equal(reopened.page.data.paymentPending,true);

  reopened.http.get=async()=>({state:'NOT_REGISTERED'}); // Older generic endpoint ignored reimbursementId.
  await reopened.page.resumePayment();
  assert.equal(reopened.page.data.paymentPending,true);
  assert.match(reopened.page.data.paymentNotice,/核对|核验/);
  assert.equal(posts.length,1);
  await reopened.page.retryPendingPayment();
  assert.deepEqual(posts,[posts[0],posts[0]],'现金无流水也只能用同一键、同一原单和冻结资料重放');
  assert.equal(posts[1].body.transactionNo,undefined);
  assert.equal(reopened.page.data.paymentPending,false);
});

test('员工归还回执在跨岗位时不写结果也不清理另一个原单',async()=>{
  const first=recoveryDispatchHarness();
  first.http.post=async()=>{throw {code:-1};};
  first.page.recoverEmployee(event('',{id:recoveryTestPayable}));
  first.page.setData({'wbForm.accountName':'公司银行','wbForm.amount':'30.00'});
  await first.page.submitWorkbench();
  const reopened=recoveryDispatchHarness(first.storage);
  reopened.http.post=async()=>assert.fail('另一个组织不能重放原登记');
  let reads=0, publish;
  reopened.http.get=async()=>{reads++;return await new Promise(resolve=>{publish=resolve;});};
  const previousRead=reopened.page.resumePayment();
  await new Promise(setImmediate);
  reopened.auth.currentApiPost=()=>({roleCode:'finance',orgType:'store',orgId:'93',userId:'45'});
  reopened.http.currentPostId=()=>456;
  publish({kind:'EMPLOYEE_RECOVERY',state:'REGISTERED',payableId:recoveryTestPayable,receiptId:recoveryTestReceipt});
  await previousRead;
  await reopened.page.retryPendingPayment();
  assert.equal(reads,1,'新岗位不得查询前一个岗位的待确认原单');
  assert.equal(reopened.refreshed.length,0);
  assert.equal(first.storage.size,1,'旧回执不可清理其他岗位的待确认记录');
});

test('approved #06 tabs use the authorized snapshot: remaining highlighted, no due balance after settlement, recovery by original ID',()=>{
 const {page:p}=harness(),origin='90071992547409933';
 p.setData({view:'reimbursements',workbenchReady:true,reimbursementRows:[
  qClaim('31','部分报销人',60000),qClaim(origin,'需要退回人',-30000,30000),qClaim('33','已经结清人',0,120000,120000)
 ]});p.refreshJourney();
 const cards=()=>qClass(p,'journey-employee'), tap=state=>p.changeReimbursementTab(event('',{state}));
 assert.equal(cards().length,1);assert.match(qText(cards()),/部分报销人.*待报销.*600\.00/s);
 tap('待归还');assert.equal(cards().length,1);assert.match(qText(cards()),/需要退回人.*待归还.*300\.00/s);
 assert(qFlat(cards()).some(n=>n.attrs?.bindtap==='recoverEmployee'&&n.attrs?.['data-id']===origin));
 tap('已结清');assert.equal(cards().length,1);assert.match(qText(cards()),/已经结清人.*已结清/s);assert.doesNotMatch(qText(cards()),/待报销|待归还/);
 assert(!qFlat(cards()).some(n=>['reimburseEmployee','recoverEmployee'].includes(n.attrs?.bindtap)));
 tap('待报销');assert.match(qText(cards()),/部分报销人/);
});

test('approved #06 missing amounts display as pending and refresh or error never invents an empty result',()=>{
 const {page:p}=harness(),tap=state=>p.changeReimbursementTab(event('',{state})),words=()=>qText(qTree(p));
 p.setData({view:'reimbursements',workbenchReady:false,bookEmployeeFactsLoading:true,reimbursementRows:[]});p.refreshJourney();
 assert.match(words(),/正在读取报销事项/);assert.doesNotMatch(words(),/暂无/);
 p.setData({workbenchReady:true,bookEmployeeFactsLoading:false,reimbursementRows:[
   qClaim('31','可查原单',60000),qClaim('32','缺项原单',0,null,undefined)
 ]});p.refreshJourney();
 tap('待核实');const card=qClass(p,'journey-employee');assert.match(qText(card),/缺项原单.*待核实/s);
 assert.doesNotMatch(qText(card),/已结清|¥0\.00/);assert(!qFlat(card).some(n=>['reimburseEmployee','recoverEmployee'].includes(n.attrs?.bindtap)));
 tap('待归还');p.setData({bookEmployeeFactsLoading:true});assert.match(words(),/更新中/);assert.doesNotMatch(words(),/暂无待归还/);
 tap('待报销');assert.match(words(),/可查原单/);
 p.setData({bookEmployeeFactsLoading:false,workbenchError:'网络不可用'});assert.match(words(),/点此重试/);assert.match(words(),/可查原单/);
 tap('已结清');assert.doesNotMatch(words(),/暂无已结清/);
});

test('作废合同的历史悬单保留待核、原始凭据和退回入口，禁止直接入账',async()=>{
 const h=harness(),click=openDeclaration(h,{contract_voided:true,account_name:'原账户'}),writes=[];
 h.http.post=async(...args)=>{writes.push(args);return {receiptId:'100'};};
 const tree=qTree(h.page),nodes=qFlat(tree);
 assert.match(qText(tree),/原合同已作废/);
 assert.match(qText(tree),/待核对/);
 assert.match(qText(tree),/actual-bank-reference/);
 assert.ok(nodes.some(n=>n.attrs?.bindtap==='openJourneyVoucher'));
 assert.ok(nodes.some(n=>n.attrs?.bindtap==='returnCollectionDeclaration'));
 assert.ok(!nodes.some(n=>n.attrs?.bindtap==='confirmCollectionDeclaration'));
 assert.ok(!nodes.some(n=>n.attrs?.bindinput==='declarationInput'));
 await h.page.confirmCollectionDeclaration(click);
 assert.equal(writes.length,0);
 assert.match(h.page.data.workbenchError,/原合同已作废/);
 let modal;
 h.wx.showModal=opts=>{modal=opts;};
 h.page.returnCollectionDeclaration(click);
 assert.match(modal.title,/退回原申报/);
 await modal.success({confirm:true,content:'核对原单，未收到款'});
 assert.equal(writes.length,1);
 assert.equal(writes[0][0],'/franchise/sales/collection-declarations/9007199254741999/return');
 assert.equal(writes[0][1].reason,'核对原单，未收到款');
});

test('财务旧列表收到合同已作废的明确拒绝时立即切为原单待核', async () => {
 const h=harness(),click=openDeclaration(h,{account_name:'原账户'}),writes=[];
 h.http.post=async(...args)=>{writes.push(args);throw {code:1113000014,message:'原合同已作废，请核对'};};
 await h.page.confirmCollectionDeclaration(click);
 assert.equal(h.page.data.journeyDeclaration.contract_voided,true);
 assert.match(qText(qTree(h.page)),/待核对/);
 await h.page.confirmCollectionDeclaration(click);
 assert.equal(writes.length,1);
});


test('原资料待办点选同额中的确切收款，缺项逐项消失；断线只读回这笔，不重复写',async()=>{
 const h=harness(),p=h.page,one='9223372036854775805',two='9223372036854775804';
 h.auth.currentApiPost=()=>({postId:123,roleCode:'finance',orgType:'store'});h.http.routeScope='same-org-user-post';p.__ledgerRouteIdentity=h.http.routeScope;
 const row=id=>require('../miniprogram/utils/platform-todos').rowOf({key:'fr-fin-evidence:receipt:'+id,title:'补齐收款资料',actionable:true,amountCents:30000,appPath:'/pages/admin/finance-desk/index?view=flows&tab=ledger&scope=all&evidence=1&evidenceType=receipt&evidenceId='+id});
 const rows=[row(two),row(one)];p.data.platformTodos={rows};let url;
 p.go=e=>{url=e.currentTarget.dataset.url;};p.openFinanceTask({detail:{item:rows[1]}});assert.equal(url,rows[1].path);
 p.options=Object.fromEntries(new URL(url,'https://mini.invalid').searchParams);assert.equal(p.options.messageType,undefined);assert.equal(p.options.messageObject,undefined);
 let missingNumber=true,missingVoucher=true,posts=0,gets=0;
 const expected='/franchise/finance/evidence/receipt/'+one;
 h.http.get=async(path,params)=>{if(path===expected+'/receipt'){assert.equal(params.key,'sticky-key');return !missingVoucher;}assert.equal(path,expected);gets++;return {type:'receipt',id:one,name:'同额原单',date:'2025-11-30',amountCents:'30000',missingNumber,missingVoucher};};
 h.http.post=async(path,body,header)=>{assert.equal(path,expected);assert.equal(header['Idempotency-Key'],'sticky-key');posts++;
  if(posts===1){assert.deepEqual(Object.keys(body),['transactionNo']);assert.equal(body.transactionNo,'bank-9');missingNumber=false;return true;}
  else{assert.deepEqual(Object.keys(body),['voucherFileId']);assert.equal(body.voucherFileId,'voucher');missingVoucher=false;throw Error('网络连接已断');}};
 await p.openMessageSource();assert.equal(p.data.wbForm.sourceId,one);assert.equal(p.data.wbForm.missingNumber,true);assert.equal(posts,0);
 p.wbInput({currentTarget:{dataset:{field:'transactionNo'}},detail:{value:'bank-9'}});await p.submitWorkbench();
 assert.equal(p.data.wbForm.missingNumber,false);assert.equal(p.data.wbForm.missingVoucher,true);
 p.setData({'wbForm.voucherPath':'test.pdf','wbForm.voucherName':'test.pdf'});await p.submitWorkbench();
 assert.equal(posts,2);assert.equal(gets,3);assert.equal(p.data.wbForm,null);assert.match(p.data.paymentNotice,/已齐/);
});
test('现金不要求流水，失去本人门店身份和错误原单均不能提交补资料',async()=>{
 const h=harness(),p=h.page,one='9007199254744993';h.auth.currentApiPost=()=>({postId:123,roleCode:'finance',orgType:'store'});h.http.routeScope='A';p.__ledgerRouteIdentity='A';
 p.options={evidence:'1',evidenceType:'receipt',evidenceId:one};
 let finish;h.http.get=()=>new Promise(resolve=>finish=resolve);
 const r=p.openMessageSource();h.http.routeScope='B';finish({type:'receipt',id:one,name:'甲',date:'2025-12-01',amountCents:'100',missingNumber:false,missingVoucher:true});await r;
 assert.equal(p.data.wbForm,undefined);await p.openMessageSource();assert.match(p.data.paymentNotice,/身份/);
 h.http.routeScope='A';p.__proofOpened=false;h.http.get=async()=>({type:'receipt',id:one+'1',amountCents:'100',missingNumber:true,missingVoucher:true});await p.openMessageSource();
 assert.equal(p.data.wbForm,null);h.http.get=async()=>({type:'receipt',id:one,name:'现金原单',date:'2025-12-01',amountCents:'100',missingNumber:false,missingVoucher:true});await p.openMessageSource();assert.equal(p.data.wbForm.missingNumber,false);
 let writes=0;h.http.post=()=>writes++;p.setData({'wbForm.transactionNo':'not-needed'});await p.submitWorkbench();
 assert.equal(writes,0);assert.match(p.data.wbError,/已有资料/);
});

test('补资料上传中切出再回来、换原单或岗位，旧回包不会写入或清除新表单',async()=>{
 for(const scenario of ['hide-show','new-target','new-post']){
  const h=harness(),p=h.page,id='9007199254740997'; h.http.routeScope='who';p.__ledgerRouteIdentity='who';
  h.auth.currentApiPost=()=>({postId:123,orgType:'store',roleCode:'finance'});p.options={evidence:'1',evidenceType:'payment',evidenceId:id};
  h.http.get=async()=>({type:'payment',id,name:'支出',date:null,amountCents:'6000',missingNumber:false,missingVoucher:true});
  await p.openMessageSource();assert.match(p.data.wbForm.proofLabel,/日期待核/);
  p.setData({'wbForm.voucherPath':'/stub.pdf'});let release,writes=0;
  h.api.uploadVoucher=()=>new Promise(r=>release=r);h.http.post=()=>{writes++;};
  const first=p.submitWorkbench();
  if(scenario==='hide-show')p.__financeReadEpoch=(p.__financeReadEpoch||0)+1;
  if(scenario==='new-target')p.options.evidenceId='9007199254740998';
  if(scenario==='new-post')h.http.currentPostId=()=>987;
  p.setData({wbBusy:false,wbForm:{proofOnly:true,name:'新表单'}});release('15');await first;
  assert.equal(writes,0);assert.equal(p.data.wbForm.name,'新表单');assert.equal(p.data.wbBusy,false);
 }
});

test('断网后同事先补或原回执延迟，不拿原单齐全冒充成功；重按仍使用同键同附件',async()=>{
 const h=harness(),p=h.page,one='9223372036854775805';h.http.routeScope='A';p.__ledgerRouteIdentity='A';
 h.auth.currentApiPost=()=>({postId:123,roleCode:'finance',orgType:'store',orgId:37,userId:42});
 p.options={evidence:'1',evidenceType:'payment',evidenceId:one};
 let issued=0,uploaded=0,complete=false,accepted=false,queries=0;const sent=[];
 h.api.idemKey=()=>'warm-'+ ++issued;h.api.uploadVoucher=async()=>String(++uploaded);
 h.http.get=async(path,params)=>{if(path.endsWith('/receipt')){queries++;assert.equal(params.key,'warm-1');return accepted;}return {type:'payment',id:one,amountCents:'100',missingNumber:false,missingVoucher:!complete};};
 h.http.post=async(path,body,headers)=>{sent.push([headers['Idempotency-Key'],body.voucherFileId]);if(sent.length===1){complete=true;throw Error('响应丢失');}accepted=true;return true;};
 await p.openMessageSource();p.setData({'wbForm.voucherPath':'/stub.pdf'});await p.submitWorkbench();
 assert.equal(p.data.wbForm.proofWaiting,true);assert.equal(queries,1);assert.equal(issued,1);assert.equal(sent.length,1);
 await p.submitWorkbench();assert.equal(uploaded,1);assert.equal(issued,1);assert.deepEqual(sent,[['warm-1','1'],['warm-1','1']]);assert.equal(p.data.wbForm,null);
});

test('凭据补齐后只按本次原键回执刷新待办一次，包括当页断线及重开；尚缺另一项保留同单',async()=>{
 for(const reopen of [false,true]){
  const cache=new Map(),id='9223372036854775805',original='/franchise/finance/evidence/receipt/'+id;
  let number=true,voucher=true,accepted=null,acceptNumber=true,posts=0,uploads=0,seq=0;
  const reviews=[],receipts=[],bodies=[];
  function session(){
   const h=harness(),p=h.page;h.http.routeScope='A';p.__ledgerRouteIdentity='A';
   h.auth.currentApiPost=()=>({postId:123,userId:42,tenantId:1,orgId:37,roleCode:'finance',orgType:'store'});
   p.options={evidence:'1',evidenceType:'receipt',evidenceId:id};
   h.wx.getStorageSync=k=>cache.get(k);h.wx.setStorageSync=(k,v)=>cache.set(k,structuredClone(v));h.wx.removeStorageSync=k=>cache.delete(k);
   h.api.idemKey=()=>'K-'+ ++seq;h.api.uploadVoucher=async()=>String(++uploads);
   p.refreshFinanceTasks=()=>reviews.push(number||voucher?[id]:[]);
   h.http.get=async(path,params)=>{if(path===original+'/receipt'){receipts.push(params.key);return accepted===params.key;}
    assert.equal(path,original);return {type:'receipt',id,date:'2026-12-17',amountCents:'2500',missingNumber:number,missingVoucher:voucher};};
   h.http.post=async(path,body,headers)=>{assert.equal(path,original);posts++;bodies.push({...body});
    if(acceptNumber){number=false;accepted=headers['Idempotency-Key'];return true;}
    voucher=false;accepted=reopen?null:headers['Idempotency-Key'];throw Error('写入回包断开');};
   return p;
  }
  let page=session();await page.openMessageSource();
  page.setData({'wbForm.transactionNo':'bank-2500'});await page.submitWorkbench();
  assert.deepEqual(reviews,[[id]]);assert.equal(page.data.wbForm.missingVoucher,true);
  acceptNumber=false;page.setData({'wbForm.voucherPath':'/original.pdf'});await page.submitWorkbench();
  if(reopen){assert.equal(page.data.wbForm.proofWaiting,true);assert.deepEqual(reviews,[[id]]);accepted='K-2';page=session();await page.openMessageSource();}
  assert.deepEqual(reviews,[[id],[]]);assert.equal(page.data.wbForm,null);assert.equal(cache.size,0);
  assert.equal(posts,2);assert.equal(uploads,1);assert.deepEqual(bodies,[{transactionNo:'bank-2500'},{voucherFileId:'1'}]);assert.ok(receipts.every(key=>key==='K-2'));
  await page.openMessageSource();assert.equal(reviews.length,2);
 }
});
