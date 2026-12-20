const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');
const { setTimeout: wait } = require('node:timers/promises');
const { connect } = require('./role-page-runtime.cjs');
const http = require('../miniprogram/api/http');
const auth = require('../miniprogram/api/auth');
const api = require('../miniprogram/api/franchise/engineering');
const sales = require('../miniprogram/api/franchise/sales');
const Hub = require('../miniprogram/pages/build/project-home');

const fixture = JSON.parse(process.argv[2]);
const input = createInterface({input:process.stdin});
const replies = input[Symbol.asyncIterator]();
let queue = Promise.resolve();
let phase = 'setup';
let projectId;
let command = 0;
const key = () => 'engineering-journey-' + fixture.contractId + '-' + (++command);
const current = () => getCurrentPages().at(-1);
const ack = (result, path) => {
  if (result.code !== 0) throw Object.assign(Error(path+' · '+result.msg), {code:result.code, data:result.data});
  return result.data;
};
function request(actor, method, path, body, idem) {
  const next = queue.then(async () => {
    process.stdout.write(JSON.stringify({actor,method,path,body,key:idem})+'\n');
    const reply = await replies.next();
    assert.equal(reply.done,false,'Backend bridge closed during '+phase);
    return ack(JSON.parse(reply.value),path);
  });
  queue = next.catch(()=>{});
  return next;
}
function actor(role) {
  auth.savePosts([fixture.engineer,fixture.finance,fixture.secondEngineer].filter(Boolean));
  auth.switchPost(fixture[role].postId);
}
const identity = () => fixture.secondEngineer && String(auth.currentApiPost()?.postId)===String(fixture.secondEngineer.postId)?'secondEngineer':auth.currentApiPost()?.postId === fixture.finance.postId ? 'finance' : 'engineer';
const path = suffix => '/franchise/engineering/'+projectId+suffix;

async function main() {
  const runtime = await connect({lifecycles:true});
  auth.saveLogin({accessToken:'engineering-journey-fixture',userId:fixture.engineer.userId});
  actor('engineer');
  Object.assign(http, {
    get: (url, params) => request(identity(),'GET',url+(params?'?'+new URLSearchParams(params):'')),
    post: (url, body, headers) => request(identity(),'POST',url,body,headers?.['Idempotency-Key']),
    put: (url, body, headers) => request(identity(),'PUT',url,body,headers?.['Idempotency-Key'])
  });
  api.uploadVoucher = async (_file,type) => type==='ENG_SITE_PHOTO' ? fixture.photo : fixture.drawing;
  wx.showModal = ({success}) => success({confirm:true});
  async function until(fn) {
    for (const end=Date.now()+13000; Date.now()<end;) {
      const result=await fn();
      if (result) return result;
      await wait(25);
    }
    const data=current()?.data;
    throw Error(phase+' · '+JSON.stringify({route:current()?.route,view:data?.view,error:data?.error,actions:data?.actions,notice:data?.paymentNotice,filingMode:data?.filingMode,filingRows:data?.filingRows?.map(row=>row.contractId)}));
  }
  const control = selector => until(async () => (await runtime.currentPage()).$(selector));
  const tap = async selector => (await control(selector)).tap();
  const open = async (url, view) => {
    await runtime.callWxMethod('reLaunch',{url});
    return until(() => current()?.data?.p?.id===projectId && current().data.view===view && current());
  };
  const assertProject = () => assert.equal(String(current().data.p.id),projectId);
  const closeoutAction = action => '.closeout-confirm[data-action="'+action+'"]';

  phase = '按原合同建档并进入开工页';
  await runtime.callWxMethod('reLaunch',{url:'/pages/build/home/index'});
  // 工作台暂时隐藏建档入口，继续通过原页面验证权限、候选合同和提交。
  await runtime.callWxMethod('navigateTo',{url:'/pages/build/projects/index?mode=filing'});
  phase = '选择原合同';
  await tap('[data-id="'+fixture.contractId+'"]');
  assert.equal(current().data.filingSelected.contractId,fixture.contractId);
  // 建档楼层已改为明确选择，集成流程通过真实页面处理器选择 2 层。
  current().pickCreateFloors({detail:{value:'2'}});
  assert.equal(current().data.createForm.floors,'2');
  phase = '提交合同建档';
  await tap('button[bindtap="submitCreate"]');
  const opening = await until(() => current().data.opening&&current().data.p&&current());
  projectId = String(opening.data.p.id);
  const detail = await api.projects.get(projectId);
  assert.equal(String(detail.saleContractId),fixture.contractId);
  const original = await http.get('/franchise/engineering/projects/contract-filing/candidates',{keyword:fixture.contractId});
  assert.equal(original.find(row=>row.contractId===fixture.contractId).projectId,projectId);
  const reused = await api.projects.create({contractId:fixture.contractId},key());
  assert.equal(String(reused.id),projectId);
  assert.equal(reused.reused,true);
  assert.match(detail.name,/武汉市/);

  phase = '同页填写准备并核对开工前原期次';
  const date = await control('.schedule-editor picker[data-key="start"]');
  await date.trigger('change',{value:fixture.today});
  await (await control('textarea[data-key="note"]')).input('开工准备已现场核实');
  if (detail.materialBudgetState) {
    phase = '开工准备进入材料预算，保存草稿但不阻拦开工';
    assert.equal(detail.materialBudgetState,'EMPTY');
    await tap('.budget-entry-link');
    await until(()=>current()?.data?.editing);
    await tap('button[bindtap="add"]');
    for (const [field,value] of Object.entries({name:'水泥',unit:'袋',quantity:'10',unitPrice:'10'}))
      await (await control('input[data-field="'+field+'"]')).input(value);
    assert.equal(current().data.totalText,'¥ 100.00');
    await tap('button[data-action="SAVE"]');
    await until(()=>current()?.data?.budget?.state==='DRAFT');
    await runtime.callWxMethod('navigateBack');
    await until(()=>current()===opening && opening.data.materialBudgetLabel==='待确认');
    assert.equal(opening.data.form.note,'开工准备已现场核实');
    assert.ok(opening.data.form.nodes.some(node=>node.start===fixture.today));
  }
  await tap('.record-actions [data-action="prepare"]');
  await until(() => current()===opening&&opening.data.view==='start'&&opening.data.startReadiness?.prepare==='已保存');
  const installment = opening.data.installments.find(row=>row.trigger==='BEFORE_START');
  assert.ok(installment?.stageId);
  assert.equal(opening.data.openingFunds.length,1);
  assert.equal(opening.data.openingFunds[0].key,installment.key);
  await tap('[bindtap="openOpeningInstallment"]');
  await until(() => opening.data.view==='collection'&&opening.data.form.stageId===installment.stageId);
  assert.equal(current(),opening);
  assertProject();
  await tap('button[data-view="start"][bindtap="switchOpening"]');

  phase = '财务按原期次入账，原页刷新并记录实际开工';
  const collect = row => request('finance','POST','/franchise/sales/stages/'+row.stageId+'/collect',{
    amountCents:row.remainingCents,method:'bank',transactionNo:key(),receivedDate:fixture.today
  },key());
  await collect(installment);
  await tap('button[bindtap="reloadPayment"]');
  await control('.record-actions [data-action="start"]');
  opening.setData({'form.date':fixture.today,'form.file':{path:'fixture-drawing.pdf'},'form.startSite':'现场已就绪'});
  await tap('.record-actions [data-action="start"]');
  await until(() => opening.data.p?.actualStart);
  assert.equal(current(),opening);
  assertProject();

  phase = '当前工程现场记录与材料计划';
  let project = await api.projects.get(projectId);
  const nodes = project.nodes.filter(row=>row.milestone!=='START');
  const firstNode = String(nodes[0].id);
  await api.plan.startNode(projectId,firstNode,fixture.today,key());
  await api.site.create(projectId,firstNode,'施工现场记录',[fixture.photo],fixture.today,key());
  const plan = {nodeId:firstNode,due:fixture.today,
    lines:[{name:'水泥',unit:'袋',quantity:10}],usageAreas:['基础']};
  if (detail.materialBudgetState) {
    phase = '旧包直交首单被拦，工程材料页确认同一预算';
    await assert.rejects(api.materials.submit(projectId,plan,key()),/确认材料预算.*更新小程序/);
    await open(Hub.url(projectId,'materials'),'materials');
    await tap('.budget-entry-link');
    await until(()=>current()?.data?.editing);
    assert.equal(current().data.budget.state,'DRAFT');
    assert.equal(current().data.totalText,'¥ 100.00');
    await tap('button[data-action="CONFIRM"]');
    const budget=await until(()=>current()?.data?.budget?.state==='CONFIRMED' && current().data.budget);
    assert.equal(budget.original.total,10000);
    assert.equal(budget.canSeeCosts,false);
    await runtime.callWxMethod('navigateBack');
    await until(()=>current()?.data?.materialBudgetLabel==='已确认');
    phase = '当前工程现场记录与材料计划';
  }
  const saved = await api.materials.submit(projectId,plan,key());
  const planId = String(saved.materialPlanId);
  const supply = async () => (await api.materials.summary(projectId,planId)).plans[0].lines[0];
  const initialSupply = await supply();
  const supplyId = String(initialSupply.supplyId);
  const reservesBatch = Object.hasOwn(initialSupply,'ordinaryArrivalLimit');
  if (reservesBatch) assert.equal(Number(initialSupply.ordinaryArrivalLimit),10);
  await request('finance','POST','/franchise/engineering/supplies/'+supplyId+'/terms',
    {supplier:'验收供应方',unitPrice:'10',freight:'0',basis:'验收采购原单'},key());

  phase = '质检异常、复验防超量、原单更正';
  const arrival = (actual, quality, transactionNo) => api.materials.arrival(supplyId,{
    expected:actual,actual,quality,transactionNo,fileAssetId:fixture.photo,occurredAt:fixture.today
  },key());
  const bad = key(), good = key();
  await arrival(4,'REJECTED',bad);
  let row = await supply();
  // 新服务为拒收原批预留了 4 袋；旧服务没有预留字段，仍验证历史满额复验防超量。
  assert.equal(Object.hasOwn(row,'ordinaryArrivalLimit'),reservesBatch);
  if (reservesBatch) {
    assert.equal(Number(row.ordinaryArrivalLimit),6);
    assert.equal(row.reshipReviewRequired,false);
    await assert.rejects(arrival(10,'OK',good),error=>error.code===1115000001&&/原批次/.test(error.message));
    row = await supply();
    assert.equal(Number(row.received),0);
    assert.equal(row.receipts.length,1);
    assert.equal(row.receipts[0].transactionNo,bad);
  }
  await arrival(reservesBatch ? 5 : 10,'OK',good);
  row = await supply();
  assert.equal(Number(row.received),reservesBatch ? 5 : 10);
  assert.equal(row.qualityPending,true);
  const badReceipt = row.receipts.find(item=>item.transactionNo===bad).id;
  const goodReceipt = row.receipts.find(item=>item.transactionNo===good).id;
  const review = () => api.materials.arrival(supplyId,{qualityResolution:{
    receiptId:badReceipt,fileAssetId:fixture.photo,note:'核对原来货并复验'
  }},key());
  if (reservesBatch) {
    assert.equal(Number(row.ordinaryArrivalLimit),1);
    await assert.rejects(api.materials.arrivalCorrection(goodReceipt,7,'更正不得挤占待换货原批',key()),
      error=>error.code===1115000004&&/更正后累计到货超过计划数量.*本批最多6袋/.test(error.message));
    assert.equal(Number((await supply()).received),5);
  } else {
    await assert.rejects(review,error=>error.code===1115000004&&/超过计划数量/.test(error.message));
    assert.equal(Number((await supply()).received),10);
  }
  await api.materials.arrivalCorrection(goodReceipt,6,'复核合格批次实际到货六袋',key());
  row = await supply();
  assert.equal(Number(row.received),6);
  assert.equal(row.qualityPending,true);
  await review();
  row = await supply();
  assert.equal(row.receipts.length,2);
  assert.equal(row.pendingReships.length,0);
  assert.equal(Number(row.received),10);
  assert.equal(row.qualityPending,false);

  phase = '分派现场整改并完成施工节点验收';
  assert.ok(fixture.secondEngineer,'需要包含现场第二人的配套后端');
  await http.post(path('/field-engineer'),{userId:fixture.secondEngineer.userId,previousUserId:fixture.engineer.userId},{'Idempotency-Key':key()});
  const issueId=String(await http.post(path('/rectifications'),{action:'create',nodeId:firstNode,title:'现场整改',
    note:'留下整改并复验',ownerUserId:fixture.engineer.userId,dueDate:fixture.today},{'Idempotency-Key':key()}));
  for (const node of nodes) {
    const id=String(node.id);
    if(id!==firstNode)await api.plan.startNode(projectId,id,fixture.today,key());
    await api.plan.complete(projectId,id,{date:fixture.today,note:'节点验收 '+node.name,
      fileAssetIds:[fixture.photo],noMaterials:id!==firstNode},key());
  }
  project=await api.projects.get(projectId);
  assert.equal(project.status,'READY_DELIVER');

  phase = '交付、工程结算登记与财务尾款独立展示';
  await open(Hub.url(projectId,'closure'),'closure');
  current().setData({'form.recipient':'测试业主','form.date':fixture.today,'form.file':{path:'fixture-signature.pdf'}});
  await tap(closeoutAction('deliver'));
  await until(()=>current().data.p?.delivery&&current().data.closure?.stage==='settlement');
  const tail = current().data.installments.find(row=>row.afterDelivery&&row.collectible);
  assert.ok(tail?.stageId);
  assert.match(current().data.closureFinance.receipts,/待财务确认收齐/);
  current().setData({'form.note':'工程结算已登记，交付后尾款由财务跟进'});
  await tap(closeoutAction('settle'));
  await until(()=>current().data.p?.settlement&&current().data.closure?.stage==='archive');
  assert.match(current().data.closureFinance.receipts,/待财务确认收齐/);
  assert.equal((await runtime.currentPage()).path,'pages/build/record/index');

  phase = '归档门槛直达整改原单，销项后归档';
  const blocker = current().data.closure.archiveBlockers[0];
  assert.equal(blocker.key,'rectification-'+issueId);
  assert.equal(blocker.url,'/pages/build/issues/index?project='+projectId+'&issue='+issueId);
  assert.equal(await (await runtime.currentPage()).$(closeoutAction('archive')),null);
  await assert.rejects(()=>api.closure.archive(projectId,key()),error=>error.code===1115000012
    && String(error.data.blockers[0].issueId)===issueId);
  await tap('button[data-url="'+blocker.url+'"]');
  await until(()=>current().route==='pages/build/issues/index'&&current().data.selected?.id===issueId);
  const fixed = async action=>{
    await (await control('textarea')).input('工程复查 '+action);
    await tap('button[data-action="'+action+'"]');
    await until(()=>current().data.selected?.state===(action==='submit'?'REVIEW':'CLOSED'));
  };
  await fixed('submit');
  await assert.rejects(()=>api.closure.archive(projectId,key()),error=>error.code===1115000012);
  assert.equal(await (await runtime.currentPage()).$('button[data-action="pass"]'),null);
  assert.equal(current().data.selected.canReview,false);
  await assert.rejects(()=>http.post(path('/rectifications'),{action:'pass',issueId,note:'同人自验',expectedEventId:current().data.selected.eventId},{'Idempotency-Key':key()}));
  actor('secondEngineer');
  await current().load();
  assert.equal(current().data.selected.canReview,true);
  await fixed('pass');
  actor('engineer');
  await runtime.callWxMethod('navigateBack');
  await until(()=>current().data.closure?.archiveBlockers?.length===0 && current().data.closure?.action==='archive');
  await tap(closeoutAction('archive'));
  await until(()=>current().data.p?.archived);
  assertProject();

  phase = '归档后仍可按原合同尾款入账并回看状态';
  await collect(tail);
  await current().reloadProject();
  await until(()=>current().data.closureFinance.receipts==='当前期次无待收余额');
  assertProject();
  process.stdout.write(JSON.stringify({done:true, projectId, nodes:nodes.length})+'\n');
}
main().catch(error=>{
  console.error('['+phase+']',error);
  process.stdout.write(JSON.stringify({done:true,failure:phase+' · '+error.message})+'\n');
  process.exitCode=1;
})
  .finally(()=>{input.close();process.stdin.destroy();});

