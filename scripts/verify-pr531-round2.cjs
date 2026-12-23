const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const repo = createRequire(path.join(process.cwd(), 'package.json'));
const Hub = repo('./miniprogram/pages/build/project-home');
const P = repo('./miniprogram/utils/platform-engineering');
const MaterialFlow = repo('./miniprogram/pages/build/material-flow/entry');
const { connect } = repo('./scripts/role-page-runtime.cjs');

const id = '9007199254740993';
const project = {id, name:'林宅', status:'IN_PROGRESS', managerUserId:'7', preparedAt:'2026-11-28', actualStartAt:'2026-11-29',
  nodes:[{id:'802', name:'主体一层', status:'IN_PROGRESS'}]};
const flush = async () => {for (let i=0;i<8;i++) await new Promise(resolve=>setImmediate(resolve));};
const snap = async page => {
  const file=path.join(tmpdir(),'pr531-round2-snapshot.json');
  await page.runtime.screenshot({path:file});
  return JSON.parse(readFileSync(file,'utf8'));
};
const { render } = require('./role-page-runtime.cjs');
const flat = nodes => nodes.flatMap(node=>[node,...flat(node.children||[])]);
const rendered = data => flat(render(
  path.resolve('miniprogram/pages/build/record/index.wxml'), {p:{id},view:'payments',...data}
)).map(node=>node.text||'').join('\n');
const pageRendered = page => flat(render(page.file,page.data));
const nodeText = node => (node.text || '') + (node.children || []).map(nodeText).join('');
const installmentCard = (page,name) => {
  const cards=pageRendered(page).filter(node=>String(node.attrs?.class||'').split(/\s+/).includes('eng-row')
    && nodeText(node).includes(name));
  assert.equal(cards.length,1,name+' 期次卡片应唯一');
  return nodeText(cards[0]);
};
const tapUrl = async (state,url) => {
  const page=await state.runtime.currentPage();
  const button=await page.$('[data-url="'+url+'"]');
  assert.ok(button,url);
  await button.tap();
  await flush();
};

async function fixture(post={postId:'91',userId:'7',orgId:'19',orgType:'store',roleCode:'finance',
  permissions:['franchise:engineering:query','franchise:engineering:terms','franchise:engineering:collect']}) {
  const runtime=await connect({lifecycles:true});
  const auth=repo('./miniprogram/api/auth');
  global.wx.getDeviceInfo=()=>({platform:'devtools'});
  global.wx.setStorageSync('zs-api-base','http://local');
  auth.saveLogin({accessToken:'pr531-round2',userId:'7'});auth.savePosts([post]);auth.switchPost(post.postId);
  const state={detail:{...project},post,runtime,auth,requests:[],writes:[]};
  wx.request=req=>{
    const route=new URL(req.url).pathname;
    state.requests.push(route);
    const send=(code,data)=>setImmediate(()=>req.success({statusCode:200,data:{code,data,msg:'ok'}}));
    if(req.method && req.method!=='GET'){state.writes.push({path:route,body:req.data});return send(0,{id});}
      const data=route==='/franchise/engineering/'+id?state.detail:route.endsWith('/finance/payables')?[]:route.endsWith('/finance/payments')?[]:route.endsWith('/finance/reconciliation')?{}
      :route.endsWith('/finance/receipts')?[]:route.endsWith('/finance/refunds')?[]:route.endsWith('/finance/bank-flows')?[]
      :route.endsWith('/workbench/stages')?[]
      :route.endsWith('/projects')?[state.detail]
      :route.endsWith('/payment-plan')?{paymentPlan:null,needsRefresh:false,contractChanged:false}
      :route.endsWith('/materials/summary')?(state.materials||{plans:[]})
      :route.endsWith('/collections')?(state.collections||{stages:[],records:[]})
      :route.endsWith('/settle-summary')?{}:route.endsWith('/followups')?[]
      :route.endsWith('/workbench/books')?(state.workbenchBooks||[]):route.endsWith('/workbench/reimbursements')?[]
      :route.endsWith('/workbench/staff')?[]:route.endsWith('/collection-declarations')?[]
      :route.endsWith('/financial-stages')?(state.financialStages||[]):route.endsWith('/commission/rows')?[]
      :route.endsWith('/platform/profile/mine')?{}:route.endsWith('/platform/todos')?[]:[];
    send(0,data);
  };
  state.attachFinanceReads=({payables,payments=[],stages=[],flowPage,flowSummary})=>{
    const request=wx.request;
    wx.request=req=>{
      const route=new URL(req.url).pathname;
      const value=route.endsWith('/finance/payables')?payables
        :route.endsWith('/finance/payments')?payments
        :route.endsWith('/workbench/flows')?flowPage
        :route.endsWith('/workbench/flow-summary')?flowSummary
        :route.endsWith('/workbench/stages')?stages:undefined;
      if(value!==undefined&&(!req.method||req.method==='GET'))return setImmediate(()=>req.success({statusCode:200,data:{code:0,data:value}}));
      return request(req);
    };
  };
  const load=async url=>{
    if(url.includes('/pages/admin/finance-desk/'))await runtime.callWxMethod('reLaunch',{url});
    else await runtime.callWxMethod('reLaunch',{url:'/pages/build/record/index?view=overview&id='+id});
    await flush();
    const page=getCurrentPages().at(-1);
    if(!url.includes('/pages/admin/finance-desk/'))page.onLoad(Object.fromEntries(new URL(url.replace(/^\/?/,'/'),'http://local').searchParams));
    page.__identity=undefined;
    page.__recordScope=undefined;
    page.onShow();
    for(let i=0;i<50&&!page.data.p;i++)await flush();
    if(page.route==='pages/build/record/index'){
      if(page.data.view==='material'&&!page.data.plan)throw Error('material target did not load: '+page.data.routeNotice);
      if(!page.data.p)throw Error('project did not load: '+page.data.error);
    }
    for(let i=0;i<20;i++)await flush();
    return page;
  };
  state.waitForFinance=async()=>{
    const finance=()=>getCurrentPages().at(-1);
    for(let i=0;i<20&&!finance().__financeFacts;i++)await flush();
    for(let i=0;i<20&&!finance().__messageWorkbenchReady;i++)await flush();
    for(let i=0;i<5&&!finance().data.journeyPayables?.length;i++)await flush();
  };
  state.open=load;
  return state;
}

const line=(materialId,patch={})=>({materialId:String(materialId),supplyId:String(Number(materialId)+100),
  name:'材料'+materialId,unit:'件',quantity:2,received:0,remaining:2,termsLocked:false,...patch});
const plan=(materialPlanId,nodeId,lines,patch={})=>({materialPlanId:String(materialPlanId),nodeId,arrival:'待到货',lines,...patch});

test('已付原账用实际原单只读打开，不依赖采购金额编辑权',async()=>{
  const state=await fixture();
  const payable='9007199254741002';
  state.materials={projectId:id,plans:[plan(20,'802',[
    line(21,{payableId:'9007199254741001',totalCents:10000,paidCents:0,remainingCents:10000}),
    line(22,{payableId:payable,totalCents:5000,paidCents:5000,remainingCents:0,termsLocked:true})
  ])]};
  state.attachFinanceReads({payables:[
    {id:'9007199254741001',projectId:id,stage:'engineering',totalCents:10000,status:'进行中',name:'可付目标材料'},
    {id:payable,projectId:id,stage:'engineering',totalCents:5000,status:'进行中',name:'已付清目标材料'}
  ],payments:[{id:'991',payableId:payable,status:'已核实',amountCents:5000,payDate:'2026-11-17',fundingType:'COMPANY'}],
    flowPage:{pageNo:1,pageSize:100,total:1,revision:'paid-991',list:[
      {id:'991',sourceKind:'payment',type:'PAYMENT',payableId:payable,name:'已付清目标材料',scope:'project:'+id,
        projectName:project.name,sign:'−',status:'已核实',amountCents:5000,date:'2026-11-17',fundingType:'COMPANY',
        refundableCents:5000,canRefund:true,canVoid:false}
    ]},
    flowSummary:{incomingCents:0,outgoingCents:5000,netCents:-5000,revision:'paid-991'}});
  const url=Hub.url(id,'material',{planId:'20'});
  const page=await state.open(url);
  await state.waitForFinance();
  assert.equal(page.data.finance,true);
  assert.equal(page.data.plan.lines[0].financeRoleVisible,true);
  assert.equal(page.data.plan.lines[1].financeRoleVisible,true);
  const paidUrl=page.data.plan.lines[1].financeUrl;
  await tapUrl(state,page.data.plan.lines[0].financeUrl);
  let finance=getCurrentPages().at(-1);
  await state.waitForFinance();
  for(let i=0;i<30&&finance.data.registerForm?.payableId!=='9007199254741001';i++)await flush();
  assert.equal(finance.data.registerForm?.payableId,'9007199254741001');
  finance.cancelRegister();
  await state.open(url);
  await state.waitForFinance();
  await tapUrl(state,paidUrl);
  finance=getCurrentPages().at(-1);
  await state.waitForFinance();
  for(let i=0;i<20&&!finance.data.bookEntryDetail;i++)await flush();
  assert.equal(finance.data.bookEntryDetail?.id,'991');
  assert.equal(finance.data.bookEntryDetail?.name,'已付清目标材料');
  assert.equal(finance.data.bookEntryDetail?.amount,'50.00');
  assert.equal(finance.data.registerForm?.payableId,undefined);
  const screen=await snap({runtime:state.runtime});
  assert.ok(screen.renderedText.includes('已付清目标材料'),'已付原单明细应实际渲染');
  assert.equal(screen.data.bookEntryDetail?.id,'991');
  assert.equal(screen.controls.some(row=>/登记退款|撤销付款登记|补充说明或凭据/.test(row.text)),false,'已付原账详情不得出现退款、撤销或补凭据');
  assert.equal(state.writes.length,0);
  const normalRaw=await state.open('/pages/admin/finance-desk/index?view=flows&tab=ledger&scope=all');
  assert.equal(normalRaw.data.journeyTotals?.outgoing,'50.00');
  const normalFlow=await state.runtime.currentPage();
  normalRaw.options={...normalRaw.options,homePayable:'',projectId:''};
  await normalRaw.refreshJourney();
  await flush();
  const normalScreen=await snap({runtime:state.runtime});
  assert.ok(normalScreen.controls.some(row=>row.text.includes('已付清目标材料')),'常规流水入口保留原付款');
  const normalCash=await normalFlow.$('[bindtap="openJourneyCash"]');
  assert.ok(normalCash,'常规流水保留可点击付款行');
  await normalCash.tap();
  await flush();
  const normalDetail=await snap({runtime:state.runtime});
  assert.ok(normalDetail.controls.some(row=>row.text.includes('补充说明或凭据')),'常规流水保留补充入口');
  normalRaw.closeBookEntry();
  await state.open(url);
  await state.waitForFinance();
  await state.open(url);
  assert.ok((await snap({runtime:state.runtime})).controls.some(row=>row.text.includes('财务原账')),'全锁定仍保留查阅入口');
  const mismatchUrl=paidUrl.replace('&projectId='+id,'&projectId=99');
  await state.open(mismatchUrl);
  await state.waitForFinance();
  for(let i=0;i<30;i++)await flush();
  const mismatchFinancePage=await state.runtime.currentPage();
  const mismatchFinance=getCurrentPages().at(-1);
  assert.equal(mismatchFinance.route,'pages/admin/finance-desk/index');
  assert.match(mismatchFinance.data.workbenchError,/原应付单已变化/);
  assert.ok(!mismatchFinance.data.bookEntryDetail);
});

test('财务岗位可见性保持原账读入口与采购编辑入口分离',()=>{
  const bundle={detail:{id,nodes:[{id:'802',name:'主体一层',status:'IN_PROGRESS'}]},
    materials:{projectId:id,plans:[plan(20,'802',[line(21,{payableId:'500',termsLocked:true})])]},
    collections:{stages:[]}};
  const options={view:'material',planId:'20',userId:'7'};
  const finance=P.recordView(JSON.parse(JSON.stringify(bundle)),{...options,financeRole:true,termsRole:false,writeRole:false});
  const boss=P.recordView(JSON.parse(JSON.stringify(bundle)),{...options,financeRole:false,termsRole:true,writeRole:false});
  const engineer=P.recordView(JSON.parse(JSON.stringify(bundle)),{...options,financeRole:false,termsRole:false,writeRole:true});
  MaterialFlow.apply(finance,bundle);MaterialFlow.apply(boss,bundle);MaterialFlow.apply(engineer,bundle);
  assert.deepEqual([finance.plan.lines[0].financeRoleVisible,boss.plan.lines[0].financeRoleVisible,engineer.plan.lines[0].financeRoleVisible],[true,false,false]);
  assert.equal(finance.plan.lines[0].financeUrl.includes('homePayable=500'),true);
});

test('交付尾款从项目款项点击进入原财务期次上下文',async()=>{
  const state=await fixture({postId:'91',userId:'7',orgId:'19',orgType:'store',roleCode:'finance',
    permissions:['franchise:engineering:query','franchise:engineering:collect','franchise:fin:register']});
  const contractId='9007199254741001';
  state.workbenchBooks=[{scope:'project:'+id,project_id:id,sale_contract_id:contractId,name:'林宅'}];
  state.collections={stages:[{stageId:'951',stage:'tail',label:'交付尾款',
    expectedCents:3000,confirmedCents:0,remainingCents:3000}],records:[]};
  // /financial-stages supplies the contract and current version, not a guessed project ID.
  state.financialStages=[{id:'951',stage:'tail',label:'交付尾款',contract_id:contractId,plan_version:1,
    can_collect:true,amount_cents:3000,collected_cents:0,customer_name:'业主'}];
  const page=await state.open(Hub.url(id,'payments'));
  await state.waitForFinance();
  const tail=page.data.installments.find(row=>row.stage==='tail');
  assert.equal(tail.detailUrl,'/pages/admin/finance-desk/index?view=flows&homeStage=951&projectId='+id);
  await tapUrl(state,tail.detailUrl);
  const finance=getCurrentPages().at(-1);
  await state.waitForFinance();
  for(let i=0;i<20&&!finance.data.wbForm;i++)await flush();
  assert.equal(finance.data.wbForm?.stageId,'951');
  assert.equal(finance.data.wbForm?.scope,'project:'+id);
  assert.equal(state.writes.length,0);
});

test('带申报的项目款项按期次和状态过滤并实际渲染',async()=>{
  const state=await fixture();
  state.materials={projectId:id,plans:[
    plan(20,'802',[line(21,{payableId:'500',totalCents:5000,paidCents:2000,remainingCents:3000})]),
    plan(30,'802',[line(31,{payableId:'501',totalCents:8000,paidCents:0,remainingCents:8000,cancelled:true})]),
    {...plan(40,'802',[line(41,{payableId:'502',totalCents:7000,paidCents:1000,remainingCents:6000})]),cancelled:true}
  ]};
  state.collections={stages:[
    {stageId:'30',stage:'stage:30',label:'开工前款',expectedCents:10000,confirmedCents:2000,remainingCents:8000},
    {stageId:'31',stage:'stage:31',label:'封顶款',expectedCents:20000,confirmedCents:10000,remainingCents:10000}
  ],records:[],declarations:[
    {id:'91',stage:'stage:30',status:'PENDING',amountCents:3000,projectId:id},
    {id:'92',stage:'stage:31',status:'PENDING',amountCents:5000,projectId:id},
    {id:'93',stage:'stage:30',status:'CONFIRMED',amountCents:2000,projectId:id},
    {id:'94',stage:'stage:31',status:'RETURNED',amountCents:700,projectId:id},
    {id:'95',stage:'stage:30',status:'PENDING',amountCents:900,projectId:'other'},
    {id:'96',stage:'stage:30',status:'PENDING',amountCents:1100,projectId:id,materialPlanId:'30',materialId:'31'},
    {id:'97',stage:'stage:30',status:'PENDING',amountCents:1300,projectId:id,materialPlanId:'40'},
    {id:'98',stage:'stage:30',status:'PENDING',amountCents:1500,projectId:id,materialId:'21',lineCancelled:true}
  ]};
  const page=await state.open(Hub.url(id,'payments'));
  const data=page.data;
  assert.deepEqual(data.installments.map(row=>row.pendingCents),[3000,5000]);
  assert.equal(data.materialSummary.pendingCents,8000);
  assert.deepEqual(data.materialSummary.payableCents,5000);
  assert.deepEqual(data.paymentDeclarations.map(row=>row.id),['91','92','93','94']);
  assert.deepEqual(data.paymentDeclarations.map(row=>row.status),['待财务核实','待财务核实','已核实到账','已退回']);
  const screen=await snap({runtime:state.runtime});
  assert.ok(screen.renderedText.includes('30.00'));
  assert.ok(screen.renderedText.includes('50.00'));
  assert.ok(screen.renderedText.includes('¥ 80'));
  assert.ok(screen.renderedText.includes('已核实到账'));
  assert.ok(screen.renderedText.includes('已退回'));
  assert.equal(screen.renderedText.includes('9.00'),false,'外项目申报不应渲染');
  assert.equal(screen.renderedText.includes('11.00'),false,'整单取消申报不应渲染');
  assert.equal(screen.renderedText.includes('13.00'),false,'取消计划申报不应渲染');
  assert.equal(screen.renderedText.includes('15.00'),false,'取消行申报不应渲染');
  assert.equal(state.writes.length,0);
});

test('款项与具体期次显示同一待核实金额，并区分掩码和真实零',async()=>{
  const state=await fixture();
  const term={stage:'BASE_DONE',stageId:'91',label:'基础款',expectedCents:150000,confirmedCents:50000,remainingCents:100000};
  const masked={stage:'CAP_DONE',stageId:'92',label:'封顶款'};
  state.collections={stages:[term,masked],records:[],declarations:[
    {id:'93',stage:'BASE_DONE',status:'PENDING',amountCents:75000},
    {id:'94',stage:'BASE_DONE',status:'CONFIRMED',amountCents:50000},
    {id:'95',stage:'BASE_DONE',status:'RETURNED',amountCents:20000},
    {id:'96',stage:'BASE_DONE',status:'SUPERSEDED',amountCents:10000},
  ]};
  const url=Hub.url(id,'payments');
  let page=await state.open(url);
  assert.match(installmentCard(page,'基础款'),/待核实750\.00/);
  assert.match(installmentCard(page,'封顶款'),/待核实—/);
  const detail=page.data.installments[0].detailUrl;
  page=await state.open(detail);
  assert.equal(page.data.view,'collection');
  assert.match(installmentCard(page,'基础款'),/待核实750\.00/);
  assert.ok(page.data.collectionDeclarations.some(row=>row.amountText==='750.00'&&row.status==='待财务核实'));
  assert.deepEqual(state.writes,[]);
  state.collections.declarations.push({...state.collections.declarations[0]});
  page=await state.open(url);
  assert.match(installmentCard(page,'基础款'),/待核实750\.00/);
  state.collections={stages:[term,masked],records:[],declarations:[]};
  page=await state.open(url);
  assert.match(installmentCard(page,'基础款'),/待核实0\.00/);
  assert.match(installmentCard(page,'封顶款'),/待核实—/);
  assert.equal(page.data.materialSummary.pendingText,'—');
});

test('两期待核实留在项目款项页，材料应付由项目账本展示',async()=>{
  const state=await fixture();
  state.materials={projectId:id,plans:[plan(20,'802',[
    line(21,{payableId:'500',totalCents:5000,paidCents:2000,remainingCents:3000})
  ])]};
  state.collections={stages:[
    {stageId:'30',stage:'stage:30',label:'开工前款',expectedCents:10000,confirmedCents:2000,remainingCents:8000},
    {stageId:'31',stage:'stage:31',label:'封顶款',expectedCents:20000,confirmedCents:10000,remainingCents:10000}
  ],records:[],declarations:[
    {id:'91',stage:'stage:30',status:'PENDING',amountCents:3000},
    {id:'92',stage:'stage:31',status:'PENDING',amountCents:5000},
    {id:'93',stage:'stage:30',status:'CONFIRMED',amountCents:2000}
  ]};
  const page=await state.open(Hub.url(id,'payments'));
  const data=page.data;
  assert.deepEqual(data.installments.map(row=>row.pendingCents),[3000,5000]);
  assert.equal(data.materialSummary.pendingCents,8000);
  assert.deepEqual([data.materialSummary.payableCents,data.materialSummary.paidCents,data.materialSummary.remainingAmountCents],[5000,2000,3000]);
  const text=await (await snap({runtime:state.runtime})).renderedText;
  assert.ok(text.includes('30.00'),'第一期 30 元应渲染');
  assert.ok(text.includes('50.00'),'第二期 50 元应渲染');
  assert.ok(text.includes('¥ 80'),'客户待核实汇总 80 元应渲染');
  assert.ok(!text.includes('材料应付'),'项目款项只显示客户收款数据');
  assert.equal(state.writes.length,0);
  assert.match(installmentCard(page,'开工前款'),/待核实30\.00/);
  assert.match(installmentCard(page,'封顶款'),/待核实50\.00/);
});

test('材料响应外层不匹配时不并入外部应付，有申报仍显示期次待核实',async()=>{
  const state=await fixture();
  state.materials={projectId:'other',plans:[
    plan(20,'802',[line(21,{payableId:'external-payable',totalCents:90000,paidCents:40000,remainingCents:50000})])
  ]};
  state.collections={stages:[
    {stageId:'30',stage:'stage:30',label:'开工前款',expectedCents:10000,confirmedCents:2000,remainingCents:8000},
    {stageId:'31',stage:'stage:31',label:'封顶款',expectedCents:20000,confirmedCents:10000,remainingCents:10000}
  ],records:[],declarations:[
    {id:'91',stage:'stage:30',status:'PENDING',amountCents:3000,projectId:id},
    {id:'92',stage:'stage:31',status:'PENDING',amountCents:5000,projectId:id},
    {id:'93',stage:'stage:30',status:'CONFIRMED',amountCents:2000,projectId:id},
    {id:'94',stage:'stage:31',status:'RETURNED',amountCents:700,projectId:id}
  ]};
  const page=await state.open(Hub.url(id,'payments'));
  assert.equal(page.data.view,'payments');
  assert.deepEqual(page.data.plans,[]);
  assert.deepEqual([page.data.materialSummary.payableCents,page.data.materialSummary.paidCents,page.data.materialSummary.remainingAmountCents],[0,0,0]);
  assert.deepEqual(page.data.installments.map(row=>row.pendingCents),[3000,5000]);
  assert.equal(page.data.materialSummary.pendingCents,8000);
  assert.deepEqual(page.data.paymentDeclarations.map(row=>row.status),['待财务核实','待财务核实','已核实到账','已退回']);
  const screen=await snap({runtime:state.runtime});
  assert.ok(screen.renderedText.includes('¥ 80'),'客户待核实汇总应保留');
  assert.equal(screen.renderedText.includes('¥ 900'),false,'外部应付不应渲染');
  assert.equal(screen.renderedText.includes('¥ 400'),false,'外部已付不应渲染');
  assert.equal(screen.renderedText.includes('¥ 500'),false,'外部待付不应渲染');
  assert.match(installmentCard(page,'开工前款'),/待核实30\.00/);
  assert.match(installmentCard(page,'封顶款'),/待核实50\.00/);
  assert.ok(screen.renderedText.includes('已核实到账'),'确认申报状态应渲染');
  assert.ok(screen.renderedText.includes('已退回'),'退回申报状态应渲染');
  assert.equal(state.writes.length,0);
});

test('材料响应外层不匹配且无申报时款项页外部应付为零',async()=>{
  const state=await fixture();
  state.materials={projectId:'other',plans:[
    plan(20,'802',[line(21,{payableId:'external-payable',totalCents:90000,paidCents:40000,remainingCents:50000})])
  ]};
  state.collections={stages:[]};
  const page=await state.open(Hub.url(id,'payments'));
  assert.deepEqual(page.data.plans,[]);
  assert.deepEqual([page.data.materialSummary.payableCents,page.data.materialSummary.paidCents,page.data.materialSummary.remainingAmountCents],[0,0,0]);
  const screen=await snap({runtime:state.runtime});
  assert.equal(screen.renderedText.includes('材料21'),false,'外部材料不应渲染');
  assert.equal(screen.renderedText.includes('¥ 900'),false,'外部应付不应渲染');
  assert.equal(screen.renderedText.includes('¥ 400'),false,'外部已付不应渲染');
  assert.equal(screen.renderedText.includes('¥ 500'),false,'外部待付不应渲染');
  assert.equal(state.writes.length,0);
});

test('无申报数组时仍按材料计划和行的工程归属汇总原应付',async()=>{
  const state=await fixture();
  state.materials={projectId:id,plans:[
    plan(20,'802',[line(21,{payableId:'external-plan',totalCents:90000,paidCents:40000,remainingCents:50000})],{project_id:'other'}),
    plan(22,'802',[
      line(23,{projectId:'other',payableId:'external-line',totalCents:30000,paidCents:10000,remainingCents:20000}),
      line(24,{project_id:id,payableId:'own-payable',totalCents:12000,paidCents:5000,remainingCents:7000})
    ])
  ]};
  state.collections={stages:[]};
  const page=await state.open(Hub.url(id,'payments'));
  const {payableCents,paidCents,remainingAmountCents}=page.data.materialSummary;
  assert.deepEqual([payableCents,paidCents,remainingAmountCents],[12000,5000,7000]);
  assert.equal(state.writes.length,0);
});

test('无申报数组时仍展示服务端期次已给出的待核实金额',async()=>{
  const state=await fixture();
  state.collections={stages:[{stage:'START',stageId:'804',label:'开工前款',
    expectedCents:10000,confirmedCents:0,remainingCents:10000,pendingCents:5000}]};
  const page=await state.open(Hub.url(id,'payments'));
  assert.match(installmentCard(page,'开工前款'),/待核实50\.00/);
  assert.equal(state.writes.length,0);
});

test('有申报数组时保留计划金额回退并继续过滤外工程和取消明细',async()=>{
  const state=await fixture();
  state.materials={projectId:id,plans:[
    plan(20,'802',[
      line(21,{payableId:'own-plan'}),
      line(22,{projectId:'other',payableId:'external-line'}),
      line(23,{cancelled:true,payableId:'cancelled-line'})
    ],{totalCents:10000,paidCents:3000,remainingCents:7000}),
    plan(24,'802',[line(25,{payableId:'own-line',totalCents:5000,paidCents:1000})])
  ]};
  state.collections={stages:[],declarations:[]};
  let page=await state.open(Hub.url(id,'payments'));
  const totals=({payableCents,paidCents,remainingAmountCents})=>[payableCents,paidCents,remainingAmountCents];
  assert.deepEqual(totals(page.data.materialSummary),[15000,4000,11000]);
  state.collections={stages:[]};
  page=await state.open(Hub.url(id,'payments'));
  assert.deepEqual(totals(page.data.materialSummary),[15000,4000,11000]);
  assert.equal(state.writes.length,0);
});

test('外层匹配的同工程材料进入材料页和共用应付汇总',async()=>{
  const state=await fixture();
  const shared={name:'共用材料',unit:'件',quantity:1,received:1,remaining:0,remainingQty:0,payableId:'500',termsLocked:true};
  state.materials={projectId:String(id),plans:[
    plan(20,'802',[{...shared,materialId:'21',supplyId:'22',totalCents:90000,paidCents:40000,remainingCents:50000}]),
    plan(30,'802',[{...shared,materialId:'31',supplyId:'32',totalCents:90000,paidCents:40000,remainingCents:50000}]),
    plan(40,'802',[line(41,{payableId:'600',totalCents:70000,paidCents:70000,remainingCents:0})])
  ]};
  state.collections={stages:[]};
  const page=await state.open(Hub.url(id,'payments'));
  assert.deepEqual(page.data.plans.map(row=>row.id),['20','30','40']);
  assert.deepEqual([page.data.materialSummary.payableCents,page.data.materialSummary.paidCents,page.data.materialSummary.remainingAmountCents],[160000,110000,50000]);
  const paymentsText=(await snap({runtime:state.runtime})).renderedText;
  for(const amount of ['¥ 1,600','¥ 1,100','¥ 500']) assert.ok(!paymentsText.includes(amount));
  await tapUrl(state,page.data.links[2].url);
  const materials=getCurrentPages().at(-1);
  assert.equal(materials.data.view,'materials');
  assert.deepEqual(materials.data.plans.map(row=>row.id),['20','30','40']);
  const materialsText=(await snap({runtime:state.runtime})).renderedText;
  assert.ok(materialsText.includes('材料计划'),'同工程材料页应渲染');
  assert.equal(state.writes.length,0);
});

test('共用应付按原单去重，与项目款项显示隔离',()=>{
  const shared={name:'共用材料',unit:'件',quantity:1,received:1,remaining:0,remainingQty:0,
    payableId:'500',termsLocked:true};
  const plans=[
    plan(20,'802',[{...shared,materialId:'21',supplyId:'22',totalCents:90000,paidCents:40000,remainingCents:50000}]),
    plan(30,'802',[{...shared,materialId:'31',supplyId:'23',totalCents:90000,paidCents:40000,remainingCents:50000}]),
    plan(40,'802',[{...shared,materialId:'61',supplyId:'62',totalCents:70000,paidCents:70000,remainingCents:0}])
  ];
  const view=P.recordView({detail:{id,nodes:[{id:'802',name:'主体一层',status:'IN_PROGRESS'}]},
    materials:{projectId:id,plans},collections:{stages:[]}},{view:'payments'});
  assert.deepEqual([view.materialSummary.payableCents,view.materialSummary.paidCents,view.materialSummary.remainingAmountCents],
    [160000,110000,50000]);
  const text=rendered(view);
  for(const amount of ['¥ 1,600','¥ 1,100','¥ 500']) assert.ok(!text.includes(amount));
});

test('共用应付的不同投影分摊累计，跨项目投影不并入',()=>{
  const rows=[
    {materialId:'21',supplyId:'22',payableId:'500',projectId:'other',totalCents:999999,paidCents:999999,remainingCents:999999},
    {materialId:'31',supplyId:'32',payableId:'500',totalCents:40000,paidCents:10000,remainingCents:30000},
    {materialId:'41',supplyId:'42',payableId:'500',totalCents:60000,paidCents:10000,remainingCents:50000}
  ];
  const summary=P.fundsSummary([
    plan(20,'802',rows),
    plan(30,'802',[{...rows[1],materialId:'51',supplyId:'52'}])
  ],[],id);
  assert.deepEqual([summary.payableCents,summary.paidCents,summary.remainingAmountCents],[100000,20000,80000]);
});

test('从项目款项进入材料并返回时保留筛选，无节点不加空 ID',async()=>{
  const state=await fixture({postId:'91',userId:'7',orgId:'19',orgType:'store',roleCode:'engineer',
    permissions:['franchise:engineering:query','franchise:engineering:write']});
  state.detail={...state.detail,nodes:[]};
  state.materials={projectId:id,plans:[plan(20,'',[line(21,{supplyId:'121'})])]};
  const payments=await state.open(Hub.url(id,'payments',{filter:'在建',tag:'待到货'}));
  await flush();
  const materialUrl=payments.data.links[2].url;
  assert.equal(materialUrl.includes('nodeId='),false);
  assert.equal(materialUrl.includes('filter=%E5%9C%A8%E5%BB%BA'),true);
  assert.equal(materialUrl.includes('tag=%E5%BE%85%E5%88%B0%E8%B4%A7'),true);
  await tapUrl(state,materialUrl);
  const materials=getCurrentPages().at(-1);
  assert.equal(materials.data.view,'materials');
  assert.equal(materials.data.routeNotice,'');
  assert.equal(materials.data.canAddMaterial,false);
  const screen=await state.runtime.currentPage();
  assert.equal(await screen.$('.material-payment-link'),null);
  await state.runtime.callWxMethod('navigateBack',{delta:1});
  await flush();
  const returned=getCurrentPages().at(-1);
  assert.equal(returned.data.view,'payments');
  assert.equal(returned.data.links[2].url,materialUrl);
});

test('待开工工程从材料空状态提报多部位及两种单位，并在原单重新查看',async()=>{
  const state=await fixture({postId:'91',userId:'7',orgId:'19',orgType:'store',roleCode:'engineer',
    permissions:['franchise:engineering:query','franchise:engineering:write']});
  state.detail={...state.detail,status:'PENDING_START',actualStartAt:null};
  state.materials={projectId:id,supportsUsageAreas:true,plans:[]};
  const page=await state.open(Hub.url(id,'materials'));
  const screen=await state.runtime.currentPage();
  assert.equal(await screen.$('.material-stats'),null);
  assert.equal(await screen.$('[data-action="material-plan"]'),null);
  await (await screen.$('.material-add-button')).tap();
  assert.ok(await screen.$('[data-action="material-plan"]'));
  page.lineInput({currentTarget:{dataset:{index:0,key:'name'}},detail:{value:'水泥'}});
  await (await screen.$('button[bindtap="toggleMaterialPlan"]')).tap();
  assert.ok(await screen.$('.material-add-button'));
  await (await screen.$('.material-add-button')).tap();
  assert.equal(page.data.form.lines[0].name,'水泥');
  page.lineInput({currentTarget:{dataset:{index:0,key:'quantity'}},detail:{value:'20'}});
  page.input({currentTarget:{dataset:{key:'note'}},detail:{value:'按批次送货'}});
  await (await screen.$('[data-section="materialAreas"]')).tap();
  assert.match(pageRendered(page).map(nodeText).join(''),/主体一层.*屋面.*外墙/s);
  assert.ok(await screen.$('input[data-key="customUsageArea"]'));
  page.pickMaterialAreas({detail:{value:['屋面','外墙']}});
  page.input({currentTarget:{dataset:{key:'customUsageArea'}},detail:{value:' 东侧挡土墙 '}});
  const pickUnit=(index,unit)=>page.pickMaterialUnit({
    currentTarget:{dataset:{index}},detail:{value:String(page.data.materialUnits.indexOf(unit))}
  });
  pickUnit(0,'袋');
  page.addLine();
  page.lineInput({currentTarget:{dataset:{index:1,key:'name'}},detail:{value:'饰面砖'}});
  page.lineInput({currentTarget:{dataset:{index:1,key:'quantity'}},detail:{value:'2'}});
  pickUnit(1,'自定义单位');
  assert.ok(await screen.$('input[data-index="1"][data-key="unit"]'));
  page.lineInput({currentTarget:{dataset:{index:1,key:'unit'}},detail:{value:'托盘'}});
  const usageAreas=['屋面','外墙','东侧挡土墙'];
  state.materials={projectId:id,supportsUsageAreas:true,plans:[plan(20,'802',[
    line(21,{name:'水泥',unit:'袋'}),line(22,{name:'饰面砖',unit:'托盘'})
  ],{usageAreas})]};
  await (await screen.$('[data-action="material-plan"]')).tap();
  await flush();
  assert.equal(state.writes.length,1);
  assert.equal(state.writes[0].path,'/franchise/engineering/'+id+'/materials');
  assert.equal(state.writes[0].body.note,'按批次送货');
  assert.equal(state.writes[0].body.nodeId,'802');
  assert.deepEqual(state.writes[0].body.usageAreas,usageAreas);
  assert.deepEqual(state.writes[0].body.lines.map(row=>row.unit),['袋','托盘']);
  assert.match(pageRendered(page).map(nodeText).join(''),/计划清单.*水泥/s);
  assert.match(pageRendered(page).map(nodeText).join(''),/使用部位 屋面、外墙、东侧挡土墙/);
  assert.equal(await screen.$('[data-action="material-plan"]'),null);
  const original=await state.open(Hub.url(id,'material',{planId:'20'}));
  assert.match(pageRendered(original).map(nodeText).join(''),/使用部位 屋面、外墙、东侧挡土墙/);
});

test('材料空状态按工程任职和施工节点提供可执行的下一步',async()=>{
  const post={postId:'91',userId:'7',orgId:'19',orgType:'store',roleCode:'engineer',
    permissions:['franchise:engineering:query','franchise:engineering:write']};
  const state=await fixture(post);
  state.detail={...state.detail,nodes:[]};
  const withoutNodes=await state.open(Hub.url(id,'materials'));
  assert.match(pageRendered(withoutNodes).map(nodeText).join(''),/查看施工计划/);
  assert.equal(await (await state.runtime.currentPage()).$('.material-add-button'),null);
  const readonly=await fixture({...post,permissions:['franchise:engineering:query']});
  const withoutWrite=await readonly.open(Hub.url(id,'materials'));
  assert.match(pageRendered(withoutWrite).map(nodeText).join(''),/请联系本项目负责人或指定工程师提交/);
  assert.equal(await (await readonly.runtime.currentPage()).$('.material-add-button'),null);
});

test('供货详情只渲染选中有效行，缺编号隐藏入口',async()=>{
  const state=await fixture({postId:'91',userId:'7',orgId:'19',orgType:'store',roleCode:'engineer',
    permissions:['franchise:engineering:query','franchise:engineering:write']});
  state.materials={projectId:id,plans:[plan(20,'802',[
    line(21),line(22,{cancelled:true,remaining:0,remainingQty:0}),line(23,{supplyId:null})
  ])]};
  const url=Hub.url(id,'material',{planId:'20'});
  const page=await state.open(url);
  await tapUrl(state,page.data.plan.lines[0].supplyDetailUrl);
  const detail=getCurrentPages().at(-1);
  assert.deepEqual(detail.data.plan.lines.map(row=>row.id),['21']);
  assert.deepEqual(detail.data.form.lines.map(row=>row.id),['21']);
  assert.deepEqual(detail.data.form.supplyOptions.map(row=>row.id),['121']);
  const snapshot=await snap({runtime:state.runtime});
  assert.equal(snapshot.renderedText.includes('材料22'),false,'未选中行不应渲染');
  assert.equal(snapshot.renderedText.includes('材料23'),false,'未选中行不应渲染');
  const missingPage=await state.open(url);
  assert.equal(missingPage.data.plan.lines[2].supplyDetailUrl,'');
  assert.equal(await state.runtime.currentPage().then(page=>page.$('[data-url="'+missingPage.data.plan.lines[2].supplyDetailUrl+'"]')),null);
});

test('整单取消不计入待到货，缺可用节点不显示提交入口',async()=>{
  const bundle={detail:{...project,nodes:[]},materials:{projectId:id,plans:[
    plan(20,'',[{...line(21,{supplyId:'121',termsLocked:true}),remainingQty:2}]),
    {...plan(30,'',[line(31,{supplyId:'131',remainingQty:2})]),cancelled:true}
  ]},collections:{stages:[]}};
  const view=P.recordView(JSON.parse(JSON.stringify(bundle)),{view:'materials',writeRole:true,userId:'7',filter:'在建',tag:'待到货'});
  assert.deepEqual(view.plans.map(row=>row.id),['20']);
  assert.deepEqual(MaterialFlow.materialPlanBuckets(view.plans).map(row=>row.count),[1,0,0]);
  assert.deepEqual(view.actions,[]);
  const flatNodes=nodes=>nodes.flatMap(row=>[row,...flatNodes(row.children||[])]);
  const markup=flatNodes(render(path.resolve('miniprogram/pages/build/record/index.wxml'),{p:{id},view:'materials',...view}))
    .filter(node=>node.attrs?.bindtap==='perform').map(node=>node.text||'');
  assert.equal(markup.some(text=>text.includes('提交材料计划')),false,'无可用节点不得显示提交入口');
});
