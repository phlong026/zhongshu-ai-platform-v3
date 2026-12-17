// Invoked by the named Liuyang lifecycle on the pinned backend, never by a mock-data test.
const assert = require('node:assert/strict');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: wait } = require('node:timers/promises');
const { connect, render } = require('./role-page-runtime.cjs');
const auth = require('../miniprogram/api/auth');
const http = require('../miniprogram/api/http');
const P = require('../miniprogram/utils/platform-engineering');
const Flow = require('../miniprogram/pages/customer-flow/model');
const Material = require('../miniprogram/pages/build/material-flow/entry');
const Closeout = require('../miniprogram/pages/build/record/closeout');
const Accounting = require('../miniprogram/pages/admin/accounting/model');
const Book = require('../miniprogram/utils/finance-workbench-view');
const f = JSON.parse(process.argv[2] || '{}');
assert.equal(f.liuyangPageAudit,true);
assert.ok(['handover','material-review','archived-unpaid','finished'].includes(f.phase));
const input = createInterface({input:process.stdin});
const replies = input[Symbol.asyncIterator]();
const root = path.resolve(__dirname,'../miniprogram');
let actor='sales', generation=1, queue=Promise.resolve();
const checks=[];
const current=()=>getCurrentPages().at(-1);
const mark=name=>checks.push(name);
const txt=nodes=>nodes.map(node=>(node.text||'')+txt(node.children||[])).join('');
const displayed=(file,data)=>txt(render(path.join(root,file),data));
function includes(text,expected){assert.ok(text.includes(expected),'WXML missing '+expected);}
function selectActor(role){actor=role;generation++;}
function request(method,pathname,body,key) {
  const selected=actor;
  const p=queue.then(async()=>{
    process.stdout.write(JSON.stringify({actor:selected,method,path:pathname,body,key})+'\n');
    const reply=await replies.next();
    assert.equal(reply.done,false,'real PostgreSQL bridge ended early');
    const result=JSON.parse(reply.value);
    assert.equal(typeof result.code,'number');
    if(result.code!==0)throw Object.assign(Error(pathname+' · '+result.msg),{code:result.code});
    return result.data;
  });
  queue=p.catch(()=>{});
  return p;
}
function guard(){const saved=generation;return ()=>saved===generation;}
async function until(fn,label) {
  for(let i=0;i<200;i++){const result=fn();if(result)return result;await wait(30);}
  throw Error(label+' · '+JSON.stringify({route:current()?.route,error:current()?.data?.error,handoverError:current()?.data?.handoverError}));
}
async function customerPages(runtime,steps,count) {
  selectActor('sales');
  for(const code of steps) {
    await runtime.callWxMethod('reLaunch',{url:'/pages/customer-flow/index?customerId='+f.customerId+'&step='+code});
    const page=await until(()=>current()?.route==='pages/customer-flow/index'&&current().data.workflow&&current().data.step?.code===code&&!current().data.loading&&current(),'业务办理 '+code);
    const d=page.data;
    assert.equal(d.workflow.customerId,f.customerId);
    assert.equal(d.workflow.customerName,'李国平');
    assert.equal(d.workflow.completedCount,count);
    assert.equal(d.workflow.progressPercent,count*12.5);
    if(code==='START') {
      await until(()=>!page.data.handoverLoading&&(page.data.handoverCard||page.data.handoverError),'移交读取');
      assert.equal(page.data.handoverError,'');
      assert.equal(Flow.id(page.data.step.fields.projectId),f.projectId);
      assert.equal(page.data.step.finished,count===8);
    }
    if(code==='CONTRACT') {
      assert.equal(Flow.id(d.step.fields.contractId),f.contractId);
      assert.equal(Number(d.step.fields.totalCents),68000000);
    }
    if(code==='QUOTATION')assert.equal(Number(d.step.fields.amountCents),68000000);
    const visible=displayed(page.route+'.wxml',page.data);
    includes(visible,'李国平');includes(visible,count+' / 8 步');includes(visible,d.step.name);
    mark('sales:'+code+':actual Page/WXML');
  }
}
async function engineering(role,view,options={}) {
  selectActor(role);
  const bundle=await P.loadProject(f.projectId);
  assert.equal(String(bundle.detail.id),f.projectId);
  assert.equal(String(bundle.detail.saleContractId),f.contractId);
  const data=P.recordView(bundle,{view,today:f.today,userId:f[role].userId,
    writeRole:role==='engineer',financeRole:role==='finance',termsRole:role==='finance',
    planId:f.materialPlanId,...options});
  data.view=view;data.materialFinanceVisible=role==='finance'||role==='boss';
  return {bundle,data};
}
async function materialReview() {
  for(const role of ['engineer','finance','boss']) {
    const {bundle,data}=await engineering(role,'material');
    const line=data.plan.lines.find(row=>row.supplyId===f.supplyId);
    assert.ok(line);assert.equal(Number(line.quantity),1200);
    assert.equal(line.termsReviewPending,true);
    assert.equal(line.materialState,'confirm');
    assert.equal(Material.materialPlanBuckets(data.plans).find(tab=>tab.key==='confirm').count,1);
    const queueResult=await http.get('/franchise/engineering/materials/page',{state:'confirm',page:1,pageSize:20,keyword:'水泥'});
    const row=queueResult.items.find(row=>String(row.supplyId)===f.supplyId);
    assert.ok(row);assert.equal(row.termsReviewPending,true);
    const queueText=displayed('pages/build/materials/view.wxml',{materialsMounted:true,workspaceView:'materials',materialPage:1,
      materialState:'confirm',materialTabs:Material.materialBuckets(queueResult.counts),materialRows:[{...row,receiptText:Material.materialReceiptText(row)}]});
    includes(queueText,'待财务重新确认采购金额');
    Material.apply(data,bundle);
    assert.equal(data.form.lines.find(item=>item.id===line.id).termsReviewPending,true);
    if(role==='finance') {
      assert.equal(line.totalCents,2500000,'原应付尚未经财务重核');
      assert.equal(data.canTerms,true);
      assert.equal(data.plan.payment,'待财务重新确认采购金额');
    }
    includes(displayed('pages/build/record/index.wxml',data),'待财务重新确认采购金额');
    mark(role+':material queue/detail/terms projection');
  }
}
async function closeout(receivable) {
  // The owner's and finance's views use actual unredacted ledger facts;
  // engineers may correctly receive a redacted money projection.
  for(const role of ['engineer','finance','boss']){
    const {bundle,data}=await engineering(role,'closure');
    assert.equal(data.p.archived,true);
    assert.equal(data.p.delivery.recipient,'李国平');
    assert.ok(data.p.settlement);
    Closeout.apply(data,bundle.detail,{},true,f.today,bundle.settle);
    assert.equal(data.closure.action,'');
    if(role!=='engineer'){
      const outstanding=data.installments.reduce((n,row)=>n+row.remainingCents,0);
      assert.equal(outstanding,receivable);
      assert.equal(data.closureFinance.receipts,receivable?'1 期待财务确认收齐':'当前期次无待收余额');
      const text=displayed('pages/build/record/closeout.wxml',data);
      includes(text,data.closureFinance.receipts);
    }
    mark(role+':archive/settlement/receivables projection');
  }
}
async function accounting(runtime,role) {
  selectActor(role);
  await runtime.callWxMethod('reLaunch',{url:'/pages/admin/accounting/index?projectId='+f.projectId});
  const page=await until(()=>current()?.route==='pages/admin/accounting/index'&&current().data.ready&&!current().data.historyLoading&&current(),'项目核算 '+role);
  const d=page.data;
  assert.equal(d.error,'');assert.equal(d.historyError,'');assert.equal(d.row.projectId,f.projectId);
  assert.equal(d.row.profitText,'200,000.00');
  assert.equal(d.row.contributionProfitText,'186,400.00');
  assert.equal(d.row.projectCommissionText,'13,600.00');assert.equal(d.row.costText,'480,000.00');
  assert.equal(d.row.state,'CURRENT');assert.equal(d.history.length,2);
  assert.equal(d.row.commissionRows.length,1);
  assert.equal(d.row.commissionRows[0].userName,'刘思敏');
  assert.equal(d.row.metrics.find(x=>x.key==='receivableCents').value,'0.00');
  assert.equal(d.row.metrics.find(x=>x.key==='payableOutstandingCents').value,'0.00');
  assert.equal(d.row.metrics.find(x=>x.key==='payable').value,'0.00');
  assert.equal(d.row.metrics.find(x=>x.key==='actionable').value,'0.00');
  if(role==='boss')assert.equal(d.row.canConfirm,false);
  const rendered=displayed(page.route+'.wxml',d);
  assert.match(rendered,/已挂未付\s*¥\s*0\.00/);
  includes(rendered,'不代表可直接付款');
  for(const text of ['200,000.00','186,400.00','13,600.00','480,000.00','刘思敏'])includes(rendered,text);
  assert.ok(!rendered.includes('保存核算确认版本'),'确认完成后不能显示再次确认；老板必须只读');
  mark(role+':accounting actual Page/WXML');
  return d.row;
}
async function financeBook(receivable) {
  selectActor('finance');
  const bookScope='project:'+f.projectId;
  // Exercise the real finance desk ledger loader, with HTTP connected to Spring,
  // not hand-authored page facts. Other unrelated workbench loaders are out of scope.
  // Use the actual finance page's route and identity initialization. The previous
  // partial fixture omitted wbForm; the Node WXML evaluator then treated !wbForm
  // as an unresolved expression and hid the entire projectBook template. In the
  // real page syncFinanceIdentity explicitly initializes wbForm to null.
  // Do not start unrelated finance-home requests against the limited test bridge.
  const originalPage=global.Page;
  let definition;
  const entry=require.resolve('../miniprogram/pages/admin/finance-desk/index');
  try {
    global.Page=value=>{definition=value;};
    delete require.cache[entry];
    require(entry);
  } finally { global.Page=originalPage; }
  assert.ok(definition,'production finance Page definition not found');
  const page={...definition,data:structuredClone(definition.data),setData(patch){Object.assign(this.data,patch);}};
  page.onLoad({view:'book',bookScope});
  page.syncFinanceIdentity(require('../miniprogram/utils/api-scope')());
  assert.equal(page.data.wbForm,null,'finance identity initializer must clear edit form');
  assert.equal(page.data.registerType,'');
  page.setData({ready:true,platformApiMode:true,journeyEnabled:true,bookFlowTab:'cash',projectLedgerReadOnly:false});
  require('../miniprogram/pages/admin/finance-desk/workbench')(page,require('../miniprogram/api/finance'));
  await page.loadBookLedger();
  assert.equal(page.data.bookError,'');assert.ok(page.data.bookResult);
  const data=page.data, summary=data.bookResult.summary;
  assert.equal(Number(summary.received_cents),68000000-receivable);
  assert.equal(Number(summary.paid_cents),48000000);
  assert.equal(Number(summary.receivable_cents),receivable);
  assert.equal(Number(summary.outstanding_cents),0);
  assert.equal(data.bookCost,'480,000.00');
  assert.equal(data.bookNet,Book.money(68000000-receivable-48000000));
  // Check the visible accounting card and its exact project link, not an amount
  // that might happen to occur in a different receipt/payment row.
  assert.equal(data.bookAccounting.costText,'480,000.00');
  const nodes=render(path.join(root,'pages/admin/finance-desk/index.wxml'),data);
  const flatten=rows=>rows.flatMap(row=>[row,...flatten(row.children||[])]);
  const all=flatten(nodes);
  const cards=all.filter(row=>String(row.attrs?.class||'').split(/\s+/).includes('ledger-accounting'));
  assert.equal(cards.length,1,'exactly one visible project accounting card; rendered='+txt(nodes).slice(0,800));
  const card=cards[0];
  assert.equal(card.attrs['data-url'],'/pages/admin/accounting/index?projectId='+f.projectId);
  assert.match(txt([card]),/已确认成本\s*¥480,000\.00/);
  assert.match(txt([card]),/有效合同额\s*¥680,000\.00/);
  assert.match(txt(nodes),new RegExp('合同待收\\s*¥'+Book.money(receivable).replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&')));
  if(receivable===0){
    assert.equal(data.bookAccounting.profitText,'200,000.00');
    assert.equal(data.bookAccounting.contributionProfitText,'186,400.00');
    includes(txt([card]),'已确认');
  }
  mark('finance:project ledger real loader/WXML');
}
async function main(){
  const runtime=await connect({lifecycles:true});
  auth.currentApiPost=()=>f[actor];
  Object.assign(http,{token:()=> 'liuyang-paired',currentPostId:()=>f[actor].postId,currentUserId:()=>f[actor].userId,
    tenantId:()=>f[actor].tenantId,sessionGeneration:()=>generation,sessionGuard:guard,requestGuard:guard,
    get:(pathname,params)=>request('GET',params?pathname+(pathname.includes('?')?'&':'?')+new URLSearchParams(params):pathname),
    post:(pathname,body,headers={})=>request('POST',pathname,body,headers['Idempotency-Key']),
    put:(pathname,body,headers={})=>request('PUT',pathname,body,headers['Idempotency-Key'])});
  if(f.phase==='handover'){
    await customerPages(runtime,['QUOTATION','CONTRACT','START'],7);
    const {bundle,data}=await engineering('engineer','project');
    assert.equal(data.p.customer,'李国平');
    assert.equal(data.p.statusRaw,'PENDING_START');
    assert.equal(String(bundle.detail.managerUserId),f.engineer.userId);
    mark('engineer:received same customer/contract/manager');
  }else if(f.phase==='material-review'){
    await materialReview();
  }else if(f.phase==='archived-unpaid'){
    await closeout(40800000);await financeBook(40800000);
    if(f.materialBudget){
      for (const role of ['engineer','finance','boss']) {
        selectActor(role);
        await runtime.callWxMethod('reLaunch',{url:'/pages/build/material-budget/index?id='+f.projectId});
        const budget=await until(()=>current()?.data?.budget,'材料预算详情');
        assert.equal(budget.current.formatted,'¥25,000');
        assert.equal(current().data.editable,false);
        const text=displayed(current().route+'.wxml',current().data);
        if(role==='engineer') {
          assert.equal(budget.canSeeCosts,false);
          assert.ok(!text.includes('30,000'));
        } else {
          assert.equal(budget.actualText,'¥30,000');
          assert.equal(budget.deltaText,'+¥5,000');
          assert.equal(budget.rate,'超支 20.0%');
          includes(text,'¥30,000');
          includes(text,'超支 20.0%');
          assert.equal(String(budget.costs[0].planId),f.materialPlanId);
        }
        // The release guard pins the legacy phase's exact check names. Report this assertion separately.
        console.error('MATERIAL_BUDGET_PAGE PASS role='+role+' project='+f.projectId);
      }
    }
  }else {
    await customerPages(runtime,Flow.STEPS.map(step=>step.code),8);
    await closeout(0);await financeBook(0);
    const finance=await accounting(runtime,'finance'),boss=await accounting(runtime,'boss');
    assert.equal(finance.sourceHash,boss.sourceHash);
    assert.equal(finance.version,boss.version);
  }
  process.stdout.write(JSON.stringify({done:true,phase:f.phase,projectId:f.projectId,checks})+'\n');
  await runtime.disconnect();
}
main().catch(error=>{console.error('[LIUYANG_PAGE_AUDIT '+f.phase+']',error);process.stdout.write(JSON.stringify({done:true,phase:f.phase,failure:error.message})+'\n');process.exitCode=1;}).finally(()=>{input.close();process.stdin.destroy();});
