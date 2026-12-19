const test = require('node:test');
const assert = require('node:assert/strict');
const Hub = require('../miniprogram/pages/build/project-home');
const MaterialFlow = require('../miniprogram/pages/build/material-flow/entry');
const P = require('../miniprogram/utils/platform-engineering');
const {createRequire} = require('module');
const path = require('path');
const {connect} = require('./role-page-runtime.cjs');

const id = '9007199254740993';
let fixtureSequence = 0;
test('四入口使用同一工程并保留不透明事项 ID；未知标签回到本组默认页', () => {
  assert.equal(Hub.url(id, 'progress', {tab:'site', nodeId:'-9007199254740994'}), '/pages/build/record/index?view=progress&id='+id+'&nodeId=-9007199254740994&tab=site');
  assert.equal(Hub.view({view:'progress', tab:'site'}), 'node');
  assert.equal(Hub.view({view:'funds', tab:'payments', installmentId:id}), 'collection');
  assert.equal(Hub.view({view:'funds', materialId:id}), 'material');
  assert.equal(Hub.view({view:'funds', tab:'unknown'}), 'materials');
  assert.equal(Hub.view({view:'closure', tab:'archive'}), 'closure');
  assert.equal(Hub.view({view:'collection'}), 'payments');
  assert.equal(Hub.view({view:'material'}), 'materials');
  assert.equal(Hub.url('','funds',{tab:'payments',filter:'在建',installmentId:'30'}),'/pages/build/projects/index?destination=payments&filter='+encodeURIComponent('在建'));
});

test('材料行、供货与合同期次须同时匹配当前工程中的原事项', () => {
  const bundle = {detail:{id},materials:{plans:[{materialPlanId:'20', lines:[{materialId:'21',supplyId:'22'}]}]},
    collections:{stages:[{stageId:'30',stage:'stage:30'}]}};
  assert.deepEqual(Hub.item({materialId:'21',planId:'20'}, 'material', bundle), {planId:'20', materialId:'21', supplyId:'22'});
  assert.deepEqual(Hub.item({installmentId:'30'}, 'collection', bundle), {stage:'stage:30',installmentId:'30',readOnly:false});
  assert.throws(() => Hub.item({materialId:'21',homeSupply:'99'}, 'material', bundle), /材料/);
  assert.throws(() => Hub.item({installmentId:'30',stage:'wrong'}, 'collection', bundle), /期次/);
  assert.throws(() => Hub.item({installmentId:'30',stage:'base'}, 'collection',
    {...bundle,collections:{stages:[{stage:'BASE_DONE'}]}}), /期次/);
  for (const view of ['materials','funding','node','delay']) {
    assert.throws(() => Hub.item({nodeId:'91'}, view, {...bundle,detail:{id,nodes:[{id:'91',status:'CANCELLED'}]}}), /节点/);
  }
});

test('材料与款项单页保留固定工程和原事项直达，不回退到项目索引或默认事项', () => {
  const route = '/pages/build/record/index';
  assert.equal(Hub.view({view:'funds', materialId:'21'}), 'material');
  assert.equal(Hub.view({view:'funds', homeSupply:'22'}), 'material');
  assert.equal(Hub.view({view:'funds', planId:'20'}), 'material');
  assert.equal(Hub.view({view:'funds', tab:'payments', installmentId:'30'}), 'collection');
  assert.equal(Hub.view({view:'funds', tab:'payments', stage:'stage:30'}), 'collection');
  assert.equal(Hub.url(id, Hub.view({view:'funds'})), route + '?view=materials&id=' + id);
  assert.equal(Hub.url(id, Hub.view({view:'funds', tab:'payments'})), route + '?view=payments&id=' + id);
  assert.equal(Hub.url(id, Hub.view({view:'funds', planId:'20', materialId:'21', homeSupply:'22'}), {planId:'20', materialId:'21', homeSupply:'22'}), route + '?view=material&id=' + id + '&planId=20&homeSupply=22&materialId=21');
  assert.equal(Hub.url(id, Hub.view({view:'funds', tab:'payments', installmentId:'30', stage:'stage:30'}), {tab:'payments', installmentId:'30', stage:'stage:30'}), route + '?view=collection&id=' + id + '&stage=stage%3A30&installmentId=30&tab=payments');
});

test('材料供货详情展示三状态、合格实收、采购与财务原账；期次展开四项净额', () => {
  const bundle = {detail:{id, nodes:[{id:'802',name:'主体一层',status:'IN_PROGRESS'}]},
    materials:{plans:[{materialPlanId:'20', nodeId:'802', requiredDate:'2026-12-12', arrival:'部分到货',
      totalCents:1400000, paidCents:600000, remainingCents:800000,
      lines:[{materialId:'21',supplyId:'22',name:'商品混凝土 C30',spec:'C30',unit:'m³',quantity:35,received:6,remaining:29,
        requiredDate:'2026-12-12',supplier:'苏州宏鑫建材',paymentStatus:'部分已付',payableId:'500',termsLocked:true,
        receipts:[{id:'601',actualQuantity:6,qualified:true,occurredAt:'2026-12-05T08:00:00Z',transactionNo:'SH-1205-01'}],
        pendingReships:[{id:'701',parentReceiptId:'601',expectedQuantity:2}]}]}]},
    collections:{stages:[
      {stageId:'30',stage:'stage:30',label:'签约款',expectedCents:7200000,confirmedCents:7200000,remainingCents:0,pendingCents:0,due:'2026-11-01',waitingForWork:false},
      {stageId:'31',stage:'stage:31',label:'开工前款',expectedCents:14400000,confirmedCents:6000000,remainingCents:8400000,pendingCents:1000000,due:'2026-11-20',waitingForWork:false}
    ], records:[]}, settle:{}, followups:[]};
  const view = P.recordView(bundle,{view:'material',planId:'20',writeRole:true,userId:'7'});
  MaterialFlow.apply(view,bundle);
  const line = view.plan.lines[0];
  assert.deepEqual(MaterialFlow.materialPlanBuckets(view.plans),[{key:'pending',label:'待到货',count:1},{key:'confirm',label:'待确认',count:0},{key:'received',label:'已到货',count:0}]);
  assert.equal(line.receiptText,'合格实收 6 / 35m³ · 尚缺 29m³');
  assert.equal(line.supplyDetailUrl,'/pages/build/record/index?view=material&id='+id+'&planId=20&homeSupply=22&materialId=21');
  assert.equal(line.financeUrl,'/pages/admin/finance-desk/index?view=flows&tab=payables&homePayable=500&projectId='+id);
  assert.equal(line.reshipText,'待补发 2m³ · 原收货单 601');
  const funds = P.recordView(JSON.parse(JSON.stringify(bundle)),{view:'payments'});
  assert.deepEqual(funds.installments.map(row=>[row.name,row.netCents,row.pendingCents,row.balanceCents,row.status]),[
    ['签约款',7200000,0,0,'已收齐'],
    ['开工前款',6000000,1000000,8400000,'部分收款'],
  ]);
  assert.equal(funds.installments[1].detailUrl,'/pages/build/record/index?id='+id+'&view=collection&stage=stage%3A31&installmentId=31');
  assert.equal(funds.materialSummary.payableCents,1400000);
  assert.equal(funds.materialSummary.paidCents,600000);
  assert.equal(funds.materialSummary.remainingAmountCents,800000);
});

test('共用应付按原应付单汇总一次，取消计划不进入口径', () => {
  const shared={name:'共用供应商材料',spec:'C30',unit:'m³',quantity:10,received:10,remaining:0,remainingQty:0,
    payableId:'500',supplier:'建材商',paymentStatus:'部分已付',termsLocked:true};
  const other={name:'独立应付材料',unit:'片',quantity:2,received:2,remaining:0,remainingQty:0,
    payableId:'501',supplier:'瓦商',paymentStatus:'已付清',termsLocked:true};
  const bundle={detail:{id,nodes:[{id:'802',name:'主体一层',status:'IN_PROGRESS'}]},settle:{},followups:[],
    materials:{projectId:id,plans:[
      {materialPlanId:'20',nodeId:'802',arrival:'已验收齐全',lines:[{...shared,materialId:'21',supplyId:'22',
        totalCents:90000,paidCents:40000,remainingCents:50000}]},
      {materialPlanId:'30',nodeId:'802',arrival:'已验收齐全',lines:[{...shared,materialId:'31',supplyId:'23',
        totalCents:90000,paidCents:40000,remainingCents:50000}]},
      {materialPlanId:'40',nodeId:'802',arrival:'已取消',lines:[{...shared,materialId:'41',supplyId:'24',cancelled:true,
        totalCents:999999,paidCents:999999,remainingCents:999999}]},
      {materialPlanId:'50',nodeId:'802',arrival:'已验收齐全',lines:[{...shared,materialId:'42',supplyId:'25',cancelled:true,
        totalCents:null,paidCents:null,remainingCents:null}]},
      {materialPlanId:'60',nodeId:'802',arrival:'已验收齐全',lines:[{...other,materialId:'61',supplyId:'62',
        totalCents:70000,paidCents:70000,remainingCents:0}]}
    ]},
    collections:{stages:[{stageId:'70',stage:'SIGN_AFTER',label:'签约款',expectedCents:120000,confirmedCents:70000,
      remainingCents:50000,pendingCents:30000,due:'2026-12-01'}],records:[]}};
  const funds=P.recordView(JSON.parse(JSON.stringify(bundle)),{view:'payments'});
  assert.deepEqual(
    [funds.materialSummary.payableCents,funds.materialSummary.paidCents,funds.materialSummary.remainingAmountCents],
    [160000,110000,50000]
  );
  assert.deepEqual(
    [funds.materialSummary.receivedCents,funds.materialSummary.confirmedCents,funds.materialSummary.pendingCents,funds.materialSummary.remainingCents],
    [120000,70000,30000,50000]
  );
});

test('整单取消计划不开放到货、供货、款项或原账，仅 planId 直达回同项目清单', () => {
  const cancelledPlan = {materialPlanId:'20', nodeId:'802', arrival:'已取消', totalCents:0, paidCents:0,
    remainingCents:0, lines:[{materialId:'21',supplyId:'22',name:'商品混凝土 C30',unit:'m³',
    quantity:35,received:0,remaining:0,remainingQty:0,cancelled:true,termsLocked:true,
    payableId:'500',paymentStatus:'已取消',receipts:[{id:'601',actualQuantity:1,qualified:true}]}]};
  const bundle = {detail:{id, nodes:[{id:'802',name:'主体一层',status:'IN_PROGRESS'}]},
    materials:{plans:[cancelledPlan]},
    collections:{stages:[{stageId:'30',stage:'stage:30',expectedCents:10000,confirmedCents:0,
      remainingCents:10000,pendingCents:0,due:'2026-12-01',waitingForWork:false}], records:[]}, settle:{}, followups:[]};
  assert.throws(() => Hub.item({planId:'20'}, 'material', bundle), /材料/);
  const view = P.recordView(bundle,{view:'material',planId:'20',writeRole:true,userId:'7',termsRole:true});
  assert.equal(view.plan.arrival,'已取消');
  assert.deepEqual(view.plan.lines.map(line=>line.cancelled),[true]);
  assert.equal(view.fields.length,0);
  assert.deepEqual(view.actions,[]);
  assert.equal(view.canTerms,false);
  assert.equal(MaterialFlow.materialPlanBuckets(view.plans).find(bucket=>bucket.key==='pending').count,0);
  assert.equal(MaterialFlow.materialPlanBuckets(view.plans).find(bucket=>bucket.key==='confirm').count,0);
  const funds = P.recordView(JSON.parse(JSON.stringify(bundle)),{view:'payments',termsRole:true});
  assert.equal(funds.materialSummary.payableCents,0);
  assert.equal(funds.materialSummary.paidCents,0);
  assert.equal(funds.materialSummary.remainingAmountCents,0);
  assert.equal(Hub.fallbackUrl(id,{parent:'materials',kind:'material',nodeId:'802'},
    {tab:'materials',filter:'在建',tag:'现场',nodeId:'802'}),
    '/pages/build/record/index?view=materials&id='+id+'&nodeId=802&tab=materials&filter='+encodeURIComponent('在建')+'&tag='+encodeURIComponent('现场')+'&notice=material');
});

test('材料三状态按有效材料行计数并保留项目内筛选与权限边界', () => {
  const bundle = {detail:{id,nodes:[{id:'802',name:'主体一层',status:'IN_PROGRESS'}]},settle:{},followups:[],
    materials:{plans:[
      {materialPlanId:'20',nodeId:'802',arrival:'部分到货',lines:[
        {materialId:'21',supplyId:'22',quantity:12,received:6,remaining:6,cancelled:false,termsLocked:false,termsMissing:['SUPPLIER','UNIT_PRICE','BASIS']},
        {materialId:'31',supplyId:'32',quantity:8,received:0,remaining:8,cancelled:false,termsLocked:false,termsMissing:[]}
      ]},
      {materialPlanId:'40',nodeId:'802',arrival:'已验收齐全',lines:[
        {materialId:'41',supplyId:'42',quantity:5,received:5,remaining:0,cancelled:false,termsLocked:true,termsMissing:[]}
      ]}
    ]},
    collections:{stages:[],records:[]}};
  const view=P.recordView(bundle,{view:'material',planId:'20',termsRole:false});
  assert.deepEqual(MaterialFlow.materialPlanBuckets(view.plans),[
    {key:'pending',label:'待到货',count:1},
    {key:'confirm',label:'待确认',count:1},
    {key:'received',label:'已到货',count:1}
  ]);
  const materials=P.recordView(bundle,{view:'materials',nodeId:'802'});
  assert.deepEqual(materials.plans.map(plan=>plan.id),['20','40']);
  const materialsWithContext=P.recordView(bundle,{view:'materials',nodeId:'802',filter:'在建',tag:'现场'});
  assert.equal(materialsWithContext.links[2].url,'/pages/build/record/index?id='+id+'&view=materials&nodeId=802&filter='+encodeURIComponent('在建')+'&tag='+encodeURIComponent('现场'));
  assert.equal(materialsWithContext.links[3].url,'/pages/build/record/index?id='+id+'&view=payments&nodeId=802&filter='+encodeURIComponent('在建')+'&tag='+encodeURIComponent('现场'));
  assert.deepEqual(MaterialFlow.materialPlanBuckets(materialsWithContext.plans).map(row=>row.count),[1,1,1]);
  const line = view.plan.lines[0];
  assert.deepEqual(line.termsMissing, ['SUPPLIER','UNIT_PRICE','BASIS']);
  assert.equal(line.received, 6);
  const finance=P.recordView(JSON.parse(JSON.stringify(bundle)),{view:'payments',termsRole:true});
  assert.equal(finance.canTerms,false);
});

const project = {id,name:'林宅',status:'IN_PROGRESS',managerUserId:'7',preparedAt:'2026-11-28',actualStartAt:'2026-11-29',
  nodes:[{id:'801',name:'开工',status:'DONE',milestone:'START'}, {id:'802',name:'主体一层',status:'IN_PROGRESS'}]};
const flush = async () => {for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
async function fixture() {
  const runtime=await connect({lifecycles:true}), auth=require('../miniprogram/api/auth'), http=require('../miniprogram/api/http');
  const post={postId:'91',userId:'7',orgId:String(19+(++fixtureSequence)),orgType:'store',roleCode:'engineer',
    permissions:['franchise:engineering:query','franchise:engineering:write']};
  auth.saveLogin({accessToken:'project-home-test',userId:'7'});auth.savePosts([post]);auth.switchPost(post.postId);
  const baseGeneration=http.sessionGeneration();
  const state={detail:{...project},post,runtime,auth,requests:[],writes:[],pending:[]};
  wx.getFileSystemManager=()=>({readFile:({success})=>success({data:'/9j/4AAQ'}),statSync:()=>({size:6})});
  wx.base64ToArrayBuffer=data=>Buffer.from(data,'base64');
  const request=wx.request;
  wx.request=req=>{
    const path=new URL(req.url).pathname;
    state.requests.push(path);
    const send=(code,data,msg)=>setImmediate(()=>req.success({statusCode:200,data:{code,data,msg}}));
    if(path.endsWith('/upload-tickets'))return send(0,{assetId:'asset-1',uploadUrl:'https://upload.verify.test/site'});
    if(path.endsWith('/assets/asset-1/complete'))return send(0,{uploadStatus:'ACCEPTED'});
    if(req.url==='https://upload.verify.test/site')return send(0,{});
    if(path==='/admin-api/franchise/engineering/'+id){
      if(state.hold){state.pending.push((code=0,msg)=>send(code,project,msg));return;}
      return send(state.code||0,state.detail,state.message);
    }
    if(req.method && req.method!=='GET'){
      state.writes.push({path,body:req.data});
      if(state.planResult&&path.endsWith('/plan'))return state.planResult(req,send);
      if(state.planConflict&&/\/(plan|prepare)$/.test(path))return send(1115000013,null,'施工计划已更新');
      if(state.completeNode&&path.endsWith('/complete'))return send(0,state.completeNode(req.data));
      if(state.createSite&&path.endsWith('/site-records'))return send(0,state.createSite(req.data));
      if(state.noReceipt)return setImmediate(()=>req.fail({errMsg:'request:fail timeout'}));
      return send(0,{id});
    }
    if(path.endsWith('/plan/reschedule/preview')&&state.previewResult)return state.previewResult(req,send);
    if(path.endsWith('/projects/contract-filing')){
      const allowed=state.serverCanWrite??auth.currentApiPost()?.permissions.includes('franchise:engineering:write');
      return allowed?send(0,true):send(403,null,'无工程写授权');
    }
    const other=state.otherProjects?.find(project=>path.endsWith('/'+project.id));
    if(other)return send(0,other);
    if(path.endsWith('/payment-plan')&&state.paymentError)return send(state.paymentError,undefined,'无权查看该工程付款计划');
    if(state.outages?.some(suffix=>path.endsWith(suffix)))return send(503,null,'合成断网');
    if(path.endsWith('/followups')&&state.holdHistory){state.pending.push(code=>send(code,[{id:'2',kind:'COLLECTION',stage:'BASE_DONE'}]));return;}
    if(path.endsWith('/followups')&&state.history)return send(0,state.history);
    if(path.endsWith('/collections')){
      state.receivableRequest=req.data;
      return send(0,{...(state.collections||{stages:[],records:[]}),...(!state.oldBackend&&{receivableView:'verified-v1'})});
    }
    const data=path.endsWith('/projects')?[state.detail]:path.endsWith('/payment-plan')?(state.payment||{paymentPlan:null,needsRefresh:false,contractChanged:false}):
      path.endsWith('/materials/summary')?(state.materials||{plans:[]}):path.endsWith('/settle-summary')?{}:[];
    send(0,data);
  };
  state.open=async url=>{await runtime.callWxMethod('reLaunch',{url});await flush();return runtime.currentPage();};
  state.page=async (page,url)=>{page.__identity=String(http.currentPostId())+':'+baseGeneration;page.__recordScope=http.sessionGeneration()+'|'+url;await page.onShow();await flush();return page;};
  return state;
}

test('现场记录和材料计划以服务端写权限恢复负责人入口，同岗未分派仍只能查阅',async()=>{
  const f=await fixture();
  f.auth.savePosts([{...f.post,roleCode:'project-manager',permissions:[]}]);
  f.serverCanWrite=true;
  const site=Hub.url(id,'progress',{tab:'site',nodeId:'802',focus:'record'});
  const materials=Hub.url(id,'materials');
  let screen=await f.open(site);
  assert.ok(await screen.$('textarea[data-key="note"]'));
  assert.ok(await screen.$('button[data-action="site"]'));
  screen=await f.open(materials);
  assert.ok(await screen.$('button[bindtap="toggleMaterialPlan"]'));

  f.serverCanWrite=false;
  assert.equal(await (await f.open(site)).$('button[data-action="site"]'),null);
  assert.equal(await (await f.open(materials)).$('button[bindtap="toggleMaterialPlan"]'),null);

  f.serverCanWrite=true;
  f.detail={...f.detail,managerUserId:'99',assignedEngineerUserId:'99'};
  assert.equal(await (await f.open(site)).$('button[data-action="site"]'),null);
  assert.equal(await (await f.open(materials)).$('button[bindtap="toggleMaterialPlan"]'),null);
  assert.equal(f.writes.length,0);
});

test('材料详情沿用服务端工程写授权，既可收货催办也不开放采购金额',async()=>{
  const f=await fixture();
  f.materials={projectId:id,plans:[{materialPlanId:'20',nodeId:'802',arrival:'部分到货',
    lines:[{materialId:'21',supplyId:'22',name:'钢筋',quantity:12,received:6,remaining:6,unit:'吨',termsLocked:false}]}]};
  const list=Hub.url(id,'materials');
  const detail=Hub.url(id,'material',{planId:'20',materialId:'21',homeSupply:'22'});
  f.auth.savePosts([{...f.post,roleCode:'project-manager',permissions:[]}]);
  const controls=async()=>{
    await f.open(detail);
    const data=getCurrentPages().at(-1).data;
    assert.equal(data.plan.id,'20');
    return [data.canMaterialFollowup,data.actions.some(x=>x.action==='arrival'),data.canTerms];
  };

  f.serverCanWrite=true;
  assert.ok(await (await f.open(list)).$('button[bindtap="toggleMaterialPlan"]'));
  assert.deepEqual(await controls(),[true,true,false]);

  f.serverCanWrite=false;
  assert.deepEqual(await controls(),[false,false,false]);
  f.serverCanWrite=true;
  f.detail={...f.detail,managerUserId:'99',assignedEngineerUserId:'99'};
  assert.deepEqual(await controls(),[false,false,false]);
  assert.equal(f.writes.length,0);
});

test('工程岗从早到货供货原单继续收货，催办写计划号，选择凭据时拒绝 PDF 和伪装图片',async()=>{
  const f=await fixture();
  f.materials={projectId:id,plans:[{materialPlanId:'20',nodeId:'802',arrival:'部分到货',totalCents:98000,
    lines:[{materialId:'21',supplyId:'22',name:'钢筋',quantity:12,received:6,remaining:6,unit:'吨',termsLocked:false,
      termsMissing:['SUPPLIER','UNIT_PRICE','BASIS'],materialState:'confirm',totalCents:98000},
    {materialId:'31',supplyId:'32',name:'水泥',quantity:10,received:0,remaining:10,unit:'袋',termsLocked:false,
      termsMissing:['BASIS'],materialState:'confirm'}]}]};
  const screen=await f.open(Hub.url(id,'material',{planId:'20',materialId:'21',homeSupply:'22'}));
  const page=getCurrentPages().at(-1);
  assert.equal(page.data.canTerms,false);
  assert.equal(page.data.materialFinanceVisible,false);
  assert.ok(!f.requests.some(path=>path.endsWith('/settle-summary')));
  assert.equal(page.data.plan.lines[0].termsMissingText,'待补 实际供应方、单价、采购凭据');
  assert.equal(page.data.plan.lines[0].receiptText,'合格实收 6 / 12吨 · 尚缺 6吨');
  assert.deepEqual(page.data.form.supplyOptions.map(row=>row.id),['22']);
  assert.equal(page.data.canMaterialFollowup,true);
  assert.equal(await screen.$('.record-money-grid'),null);
  let pick, saved=[];
  wx.showActionSheet=options=>options.success({tapIndex:1});
  wx.chooseMessageFile=options=>{pick=options;};
  wx.saveFile=options=>{saved.push(options.tempFilePath);options.success({savedFilePath:options.tempFilePath});};
  const png=Buffer.from([137,80,78,71,13,10,26,10]).toString('base64');
  const pdf=Buffer.from('%PDF-1.7').toString('base64');
  wx.getFileSystemManager=()=>({readFile:({filePath,success})=>success({data:filePath.includes('real')?png:pdf}),statSync:()=>({size:8})});
  const upload=()=>page.upload({currentTarget:{dataset:{key:'file'}}});
  upload();
  assert.deepEqual(pick.extension,['jpg','jpeg','png']);
  await pick.success({tempFiles:[{name:'票据.pdf',path:'/tmp/arrival.pdf'}]});
  assert.match(page.data.error,/JPG 或 PNG/);
  assert.deepEqual(saved,[]);
  upload(); await pick.success({tempFiles:[{name:'伪装.jpg',path:'/tmp/renamed.jpg'}]});
  assert.deepEqual(saved,[]);
  upload(); await pick.success({tempFiles:[{name:'实收.png',path:'/tmp/real.png'}]});
  assert.equal(page.data.form.file.name,'实收.png');
  assert.deepEqual(saved,['/tmp/real.png']);

  const control=action=>({currentTarget:{dataset:{action,projectId:id,objectId:'22'}}});
  await page.perform(control('material-followup'));
  assert.equal(f.writes.length,0);
  assert.match(page.data.error,/联系说明/);
  page.setData({'form.materialFollowupNote':' 已核对剩余数量 '});
  await page.perform(control('material-followup'));
  assert.deepEqual(f.writes.find(row=>row.path.endsWith('/material-followups'))?.body,
    {materialPlanId:'20',promiseDate:null,note:'已核对剩余数量'});
  assert.deepEqual(f.writes.map(row=>row.path),['/admin-api/franchise/engineering/'+id+'/material-followups']);
});

test('工程首页仍有四入口，延期提醒直达延期原节点，查阅身份不展示写操作',async()=>{
  const f=await fixture();
  f.detail={...project,nodes:[
    ...project.nodes.map(node=>String(node.id)==='802'?{...node,deviationDays:0}:node),
    {id:'803',name:'屋面',status:'PENDING',deviationDays:4},
    {id:'804',name:'已停用',status:'PENDING',deviationDays:9,active:false}
  ]};
  let screen=await f.open(Hub.url(id));
  const data=getCurrentPages().at(-1).data;
  assert.equal(data.hub.entries.length,4);
  assert.equal(data.hub.delayReminder.text,'延期 1 个节点');
  assert.equal(data.hub.delayReminder.label,'处理延期');
  assert.equal(await (await screen.$('.hub-delay-node')).text(),'屋面');
  await (await screen.$('.hub-delay-link')).tap();await flush();
  assert.equal(getCurrentPages().at(-1).data.view,'delay');
  assert.equal(getCurrentPages().at(-1).data.node.id,'803');
  f.auth.savePosts([{...f.post,permissions:['franchise:engineering:query']}]);
  screen=await f.open(Hub.url(id));
  assert.equal(getCurrentPages().at(-1).data.hub.delayReminder.label,'查看延期');
  await (await screen.$('.hub-delay-link')).tap();await flush();
  assert.deepEqual(getCurrentPages().at(-1).data.actions,[]);
  assert.equal(f.writes.length,0);
  f.detail={...project,status:'DELIVERED',closure:{deliveredAt:'2026-12-05'},nodes:f.detail.nodes};
  screen=await f.open(Hub.url(id));
  assert.equal(await screen.$('.hub-delay-link'),null);
});

test('工程主页进度排除停用节点，全部完成后隐藏当前节点标题', async () => {
  const f = await fixture();
  const inactive = {id:'803',name:'历史节点',status:'PENDING',active:false,deviationDays:4};
  f.detail = {...project,nodes:[project.nodes[0],inactive]};
  const screen = await f.open(Hub.url(id));
  assert.deepEqual(current().data.hub.progress,{done:1,total:1,percent:100});
  assert.equal(await (await screen.$('.hub-progress-count')).text(),'已完成 1 / 1 个节点');
  assert.equal(await (await screen.$('.hub-heading')).text(),'施工节点已完成');
  assert.equal(await screen.$('.hub-context'),null);
  assert.equal(await screen.$('.hub-delay-link'),null);
});

test('工程主页明确区分同名的延期节点与当前节点', async () => {
  const f = await fixture();
  const active = {...project.nodes[1],deviationDays:0};
  const overdue = {...active,id:'803',status:'PENDING',deviationDays:4};
  f.detail = {...project,nodes:[project.nodes[0],active,overdue]};
  const screen = await f.open(Hub.url(id));
  assert.equal(await (await screen.$('.hub-heading')).text(),active.name);
  assert.equal(await (await screen.$('.hub-delay-node')).text(),active.name+'（第 3 个节点）');
  await (await screen.$('.hub-delay-link')).tap();
  await flush();
  assert.equal(current().data.view,'delay');
  assert.equal(current().data.node.id,overdue.id);
});

test('多个节点延期时仍显示实际打开的当前节点', async () => {
  const f = await fixture();
  const active = {...project.nodes[1],deviationDays:2};
  const overdue = {id:'803',name:'屋面',status:'PENDING',deviationDays:1};
  f.detail = {...project,nodes:[project.nodes[0],active,overdue]};
  const screen = await f.open(Hub.url(id));
  assert.equal(current().data.hub.delayReminder.text,'延期 2 个节点');
  assert.equal(await (await screen.$('.hub-delay-node')).text(),active.name);
  await (await screen.$('.hub-delay-link')).tap();
  await flush();
  assert.equal(current().data.node.id,active.id);
});

test('项目材料入口打开原清单，待到货分类排除取消和有限投影', async () => {
  const f = await fixture();
  const pending = {materialId:'21',supplyId:'22',name:'横梁',quantity:12,received:6,remaining:6,
    termsMissing:[],materialState:'pending',termsLocked:true};
  const cancelled = {...pending,materialId:'23',supplyId:'24',cancelled:true};
  const plan = {materialPlanId:'20',nodeId:'802',arrival:'部分到货'};
  const show = async lines => {
    f.materials = {projectId:id,plans:[{...plan,lines}]};
    const screen = await f.open(Hub.url(id));
    const entry = await screen.$('[data-url="' + Hub.url(id,'funds') + '"]');
    assert.equal((await entry.text()).trim(),'项目材料');
    await entry.tap();
    await flush();
    const {view,p,materialBuckets} = current().data;
    assert.equal(view,'materials');
    assert.equal(p.id,id);
    return materialBuckets.find(bucket=>bucket.key==='pending').count;
  };
  f.auth.savePosts([{...f.post,permissions:['franchise:engineering:query']}]);
  assert.equal(await show([pending,cancelled]),1);
  assert.equal(await show([cancelled]),0);
  f.detail = {...project,managerUserId:'97'};
  const {supplyId,termsMissing,materialState,...limited} = pending;
  assert.equal(await show([limited]),0);
});

test('从项目列表一次进入主页，再点击记现场直接到原节点表单',async()=>{
  const f=await fixture(), list=await f.open('/pages/build/projects/index');
  await (await list.$('.eng-project-open')).tap();await flush();
  const home=getCurrentPages().at(-1);
  assert.equal(home.id,id);assert.equal(home.data.hub.heading,'主体一层');
  assert.equal(home.data.paceDone,1);assert.equal(home.data.paceTotal,2);
  const screen=await f.runtime.currentPage();
  assert.deepEqual(home.data.hub.entries.map(entry=>entry.label),['项目资料','项目材料','项目账本','交付与结算']);
  assert.match(await (await screen.$('.hub-progress-card')).text(),/施工进度与现场\s*已完成 1 \/ 2 个节点/);
  assert.ok(await screen.$('.hub-progress-track view[style="width:50%"]'));
  await (await screen.$('.hub-action')).tap();await flush();
  const form=getCurrentPages().at(-1);
  assert.equal(form.id,id);assert.equal(form.data.node.id,'802');assert.deepEqual(form.data.actions.map(a=>a.action),['site']);
  assert.equal(form.data.fields.find(row=>row.key==='note').label,'记录事项');
});

test('施工记录原页展开日期、事项、照片及节点，项目账本独立显示',async()=>{
  const f=await fixture();
  f.auth.savePosts([{...f.post,permissions:[]}]);
  f.serverCanWrite=true;
  const home=await f.open(Hub.url(id));
  assert.equal(current().data.hub.action.title,'记现场');
  const finance=await home.$('.hub-entry[bindtap="openProjectLedger"]');
  assert.equal((await finance.text()).trim(),'项目账本');
  const screen=await f.open(Hub.url(id,'node',{nodeId:'802',focus:'site'}));
  const page=current();
  await (await screen.$('button[bindtap="toggleSiteEntry"]')).tap();
  await flush();
  assert.equal(current(),page);
  assert.ok(await screen.$('picker[data-key="date"]'));
  assert.ok(await screen.$('textarea[data-key="note"]'));
  assert.ok(await screen.$('button[bindtap="upload"][data-key="file"]'));
  assert.match(await (await screen.$('.site-form')).text(),/关联施工节点主体一层/);
  await (await screen.$('button[bindtap="toggleSiteEntry"]')).tap();
  await flush();
  assert.equal(current(),page);
  assert.equal(page.data.siteEntry,false);
});

test('现场记录原位显示照片，独立折叠同日条目并允许不选节点保存',async()=>{
  const f=await fixture();
  f.detail={...project,siteNodeOptional:true,siteRecords:[
    {id:'7001',node_id:'802',occurred_at:'2026-12-01',note:'复核轴线。',file_asset_ids:'["7101"]'},
    {id:'7002',node_id:null,occurred_at:'2026-12-01',note:'材料堆放区已确认。',file_asset_ids:'["7102"]'},
    {id:'7003',node_id:'802',occurred_at:'2026-12-01',note:'验收',completion:true,file_asset_ids:'["7103"]'}
  ]};
  const screen=await f.open(Hub.url(id,'node',{nodeId:'802',focus:'site'}));
  const first='[data-id="7001"][bindtap="toggleSiteRecord"]';
  const second='[data-id="7002"][bindtap="toggleSiteRecord"]';
  assert.equal(await screen.$('.site-record-body'),null);
  assert.equal(current().data.error,'');
  assert.deepEqual(current().data.constructionRecords.map(row=>row.id),['7001','7002']);
  const projectRow=await screen.$(second);
  assert.ok(projectRow,'A project-level record can be accessed as its own row');
  assert.match(await projectRow.text(),/未关联节点/);
  await (await screen.$(first)).tap();
  await (await screen.$(second)).tap();
  await (await screen.$(first)).tap();
  assert.equal(await screen.$('[data-record-id="7001"]'),null);
  assert.ok(await screen.$('[data-record-id="7002"]'));

  await (await screen.$('[bindtap="toggleSiteEntry"]')).tap();
  await flush();
  assert.equal(current().data.form.siteNodeId,'802');
  await (await screen.$('[bindchange="pickSiteNode"]')).trigger('change',{value:'0'});
  assert.equal(current().data.form.siteNodeId,'');
  wx.showActionSheet=({success})=>success({tapIndex:0});
  wx.chooseMedia=({success})=>success({tempFiles:[{tempFilePath:'/test/line.jpg'},{tempFilePath:'/test/level.jpg'}]});
  await (await screen.$('.node-evidence-add')).tap();
  assert.deepEqual(current().data.form.files.map(photo=>photo.path),['/test/line.jpg','/test/level.jpg']);
  assert.ok(await screen.$('[bindtap="openSitePhoto"][data-index="0"] image'));
  await (await screen.$('[bindtap="openSitePhoto"][data-index="1"]')).tap();
  assert.equal(current().data.sitePhotoIndex,1);
  wx.showModal=({success})=>success({confirm:true});
  await (await screen.$('[bindtap="deleteSitePhoto"]')).tap();
  assert.equal(current().data.sitePhotoIndex,0);
  assert.deepEqual(current().data.form.files.map(photo=>photo.path),['/test/line.jpg']);
  await (await screen.$('[bindtap="closeSitePhoto"]')).tap();
  await (await screen.$('textarea[data-key="note"]')).input('项目临时道路已清理。');
  await (await screen.$('[bindtap="toggleSiteEntry"]')).tap();
  await flush();
  await (await screen.$('[bindtap="toggleSiteEntry"]')).tap();
  await flush();
  assert.equal(current().data.form.siteNodeId,'');
  assert.deepEqual(current().data.form.files.map(photo=>photo.path),['/test/line.jpg']);
  await (await screen.$('button[data-action="site"]')).tap();
  await flush();
  assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].body.nodeId,null);
  assert.equal(f.writes[0].body.fileAssetIds.length,1);
  assert.ok(await screen.$('[data-record-id="7002"]'));
});

test('计划与节点的施工记录入口读取同一条原记录，项目记录继续共用原清单',async()=>{
  const f=await fixture();
  f.detail={...project,managerName:'张工',preparedAt:1796805878,siteNodeOptional:true,
    nodes:[...project.nodes,{id:'803',name:'屋面',status:'PENDING'}],
    siteRecords:[{id:'9001',node_id:'802',completion:true,note:'验收记录',occurred_at:'2026-12-08'}]};
  const projectUrl=Hub.url(id,'project');
  const plan=await f.open(projectUrl);
  assert.match(await (await plan.$('.project-manager-row')).text(),/工程负责人\s*张工\s*转交工程/);
  assert.equal(await plan.$('.schedule-hint'),null);
  assert.ok(await plan.$('.record-event-row'));
  const projectEvents=current().data.events;
  assert.equal(projectEvents.find(row=>row.id==='prepare').time,'2026-12-09');
  const planEntry=await plan.$('.plan-site-entry');
  assert.equal((await planEntry.text()).trim(),'施工记录');
  await planEntry.tap();
  await flush();
  assert.equal(current().data.title,'施工记录');
  const site=await f.runtime.currentPage();
  await (await site.$('button[bindtap="toggleSiteEntry"]')).tap();
  await flush();
  const roof=current().data.siteNodeOptions.findIndex(row=>row.id==='803');
  await (await site.$('[bindchange="pickSiteNode"]')).trigger('change',{value:String(roof)});
  const note='屋面现场复核';
  f.createSite=({nodeId,note,occurredAt,fileAssetIds})=>{
    const record={id:'7004',node_id:nodeId,note,occurred_at:occurredAt,file_asset_ids:JSON.stringify(fileAssetIds)};
    f.detail.siteRecords.push(record);
    return {id:record.id};
  };
  current().setData({'form.date':'2026-12-09','form.note':note,
    'form.files':[{name:'屋面.jpg',path:'/test/roof.jpg'}]});
  await (await site.$('button[data-action="site"]')).tap();
  await flush();
  assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].body.nodeId,'803');
  const sourceRecord=current().data.constructionRecords[0];
  assert.deepEqual([sourceRecord.id,sourceRecord.nodeId,sourceRecord.note],['7004','803',note]);
  const savedRow='[data-id="7004"][bindtap="toggleSiteRecord"]';
  for(const capability of [true,false]){
    f.detail.siteNodeOptional=capability;
    const plan=await f.open(capability ? projectUrl : Hub.url(id,'project',{nodeId:'803'}));
    await (await plan.$('.plan-site-entry')).tap();
    await flush();
    const fromPlan=await f.runtime.currentPage();
    assert.ok(await fromPlan.$(savedRow));
    assert.deepEqual(current().data.constructionRecords,[sourceRecord]);

    const node=await f.open(Hub.url(id,'node',{nodeId:'803'}));
    const nodeEntry=await node.$('button[data-section="site"]');
    assert.match((await nodeEntry.text()).trim(),/^施工记录/);
    await nodeEntry.tap();
    await flush();
    const fromNode=await f.runtime.currentPage();
    assert.ok(await fromNode.$(savedRow));
    assert.deepEqual(current().data.constructionRecords,[sourceRecord]);
  }
  assert.equal(f.writes.length,1);
  const closure=await f.open(Hub.url(id,'closure'));
  assert.ok(await closure.$('.record-event-row'));
  assert.deepEqual(current().data.events,projectEvents);
});

test('材料计划原页选择节点和照片，保存并按原计划读取说明及图片',async()=>{
  const f=await fixture();
  f.detail={...project,nodes:[...project.nodes,{id:'803',name:'屋面',status:'PENDING'}]};
  f.materials={supportsPlanPhotos:true,plans:[]};
  const screen=await f.open(Hub.url(id,'funds'));
  assert.equal(await screen.$('.material-payment-link'),null);
  await (await screen.$('.material-add-button')).tap();
  const page=current();
  page.pickNode({detail:{value:1}});
  page.setData({'form.lines':[ {name:'瓦片',unit:'片',quantity:'2'} ],'form.note':'只用于测试'});
  wx.showActionSheet=({success})=>success({tapIndex:0});
  wx.chooseMedia=({success})=>success({tempFiles:[{tempFilePath:'/tmp/material.jpg'}]});
  await (await screen.$('.material-plan-photos button[data-key="file"]')).tap();
  await flush();
  assert.equal(page.data.form.files.length,1);
  await (await screen.$(button('material-plan','803'))).tap();
  await flush();
  const [saved]=f.writes;
  assert.equal(saved.body.nodeId,'803');
  assert.equal(saved.body.note,'只用于测试');
  assert.deepEqual(saved.body.photoAssetIds,['asset-1']);
  f.materials.plans=[{materialPlanId:'20',nodeId:'803',note:saved.body.note,photoAssetIds:['700000000000000001'],
    lines:[{materialId:'21',name:'瓦片',unit:'片',quantity:2}]}];
  const detail=await f.open(Hub.url(id,'material',{planId:'20'}));
  assert.match(await (await detail.$('.material-plan-evidence')).text(),/只用于测试/);
  assert.ok(await detail.$('button[data-asset-id="700000000000000001"]'));
});

test('五个阶段复用四入口，归档查原单且受限岗位只显示查阅动作',async()=>{
  const f=await fixture();
  for(const [status,action,closure] of [
    ['PENDING_START','去完善开工准备',{}], ['IN_PROGRESS','记现场',{}], ['READY_DELIVER','登记交付',{}],
    ['DELIVERED','登记工程结算',{deliveredAt:'2026-12-04'}], ['ARCHIVED','查看档案',{}]]){
    f.detail={...project,status,closure,...(status==='PENDING_START'?{actualStartAt:null,preparedAt:null}:{})};
    await f.open(Hub.url(id));
    const home=getCurrentPages().at(-1).data;
    assert.equal(home.hub.entries.length,4);assert.equal(home.hub.action.title,action);
    if(status==='ARCHIVED'){
      await f.open(home.hub.action.url);
      assert.equal(getCurrentPages().at(-1).data.p.archived,true);
      assert.deepEqual(getCurrentPages().at(-1).data.actions,[]);
    }
  }
  f.detail={...project};
  for(const change of [{userId:'20'},{permissions:['franchise:engineering:query']},{roleCode:'finance'}]){
    f.auth.savePosts([{...f.post,...change}]);await f.open(Hub.url(id));
    assert.equal(getCurrentPages().at(-1).data.hub.action.title,'查看施工计划');
    await f.open(Hub.url(id,'progress',{tab:'site',nodeId:'802',focus:'record'}));
    assert.deepEqual(getCurrentPages().at(-1).data.actions,[]);
  }
});

test('待开工 CTA 保留权限及原入口，开工准备金额核对期次和版本',async()=>{
  const f=await fixture();
  const startDate='2026-12-12', stageId='900719925474099311', stage='INSTALLMENT';
  f.detail={...project,status:'PENDING_START',preparedAt:null,actualStartAt:null,nodes:[
    {id:'801',name:'正式开工',status:'PENDING',milestone:'START'},
    {id:'802',name:'主材确认',status:'PENDING'}
  ]};
  f.payment={paymentPlan:{contractId:'51',version:2,totalCents:11286000,stages:[
    {id:stageId,key:stage,trigger:'BEFORE_START',label:'开工前',amountCents:11286000}
  ]},preparedVersion:null,needsRefresh:true,contractChanged:false};
  const balance={stageId,stage,planVersion:2,expectedCents:11286000,confirmedCents:0,remainingCents:11286000,pendingCents:0};
  f.collections={stages:[balance],records:[{id:'700',stage,amountCents:11286000}]};
  await f.open(Hub.url(id));
  let data=getCurrentPages().at(-1).data;
  assert.equal(data.hub.action.url,Hub.url(id,'opening'));
  assert.equal(data.hub.start.scheduleUrl,Hub.url(id,'opening'));
  assert.equal(data.hub.start.paymentUrl,Hub.url(id,'opening',{focus:'start'}));
  assert.equal(data.hub.start.date,'待设置');
  const home = await f.runtime.currentPage();
  assert.match(await (await home.$('.hub-progress-count')).text(), /已完成 0 \/ 2 个节点/);
  await (await home.$('.hub-task')).tap();
  await flush();
  assert.equal(getCurrentPages().at(-1).data.view,'prepare');
  assert.equal(getCurrentPages().at(-1).data.planEditorId,'801');
  assert.ok(await (await f.runtime.currentPage()).$('[bindtap="switchOpening"][data-view="start"]'));
  await f.open(data.hub.start.paymentUrl);
  assert.equal(getCurrentPages().at(-1).data.view,'start');
  assert.equal(data.paceDone,0);
  const preparation = await f.open(data.hub.action.url);
  data=getCurrentPages().at(-1).data;
  assert.equal(data.showPlan,true);
  assert.equal(data.planEditorId,'801');
  assert.equal(data.form.nodes.length,2);
  assert.deepEqual(data.prepareFunds,{expected:'¥ 112,860',net:'¥ 0',balance:'¥ 112,860'});
  assert.deepEqual(getCurrentPages().at(-1).data.openingFunds.map(row=>row.name),['开工前']);
  assert.equal(await preparation.$('.schedule-hint'),null);
  assert.equal(data.actions[0].action,'prepare');
  f.detail={...f.detail,preparedAt:'2026-12-08',nodes:[{...f.detail.nodes[0],startDate,endDate:startDate},f.detail.nodes[1]]};
  f.payment={...f.payment,preparedVersion:2,needsRefresh:false};
  await f.open(Hub.url(id));
  data=getCurrentPages().at(-1).data;
  assert.equal(data.hub.action.url,Hub.url(id,'opening',{focus:'start'}));
  assert.equal(data.hub.start.date,startDate);
  assert.equal(data.hub.start.payment,'待收齐');
  assert.equal(data.hub.action.title,'查看开工要求');
  await f.open(data.hub.action.url);
  assert.equal(getCurrentPages().at(-1).data.actions.length,0,'历史收款记录不能开启实际开工写入');
  f.collections.stages=[{...balance,confirmedCents:balance.expectedCents,remainingCents:0}];
  await f.open(Hub.url(id));
  assert.equal(getCurrentPages().at(-1).data.hub.action.title,'登记正式开工');
  f.auth.savePosts([{...f.post,permissions:['franchise:engineering:query']}]);
  f.collections.stages=[{stageId,stage,planVersion:2}];
  await f.open(Hub.url(id));
  data=getCurrentPages().at(-1).data;
  assert.equal(data.hub.action.title,'查看开工要求');
  await f.open(Hub.url(id,'prepare'));
  data=getCurrentPages().at(-1).data;
  assert.deepEqual(data.prepareFunds,{expected:'—',net:'—',balance:'—'});
  assert.deepEqual(data.actions,[]);
  f.collections.stages=[{...balance,planVersion:1}];
  await f.open(Hub.url(id,'prepare'));
  assert.deepEqual(getCurrentPages().at(-1).data.prepareFunds,{expected:'—',net:'—',balance:'—'});
  f.payment={paymentPlan:null,needsRefresh:false,contractChanged:false};
  await f.open(Hub.url(id,'prepare'));
  assert.deepEqual(getCurrentPages().at(-1).data.prepareFunds,{expected:'—',net:'—',balance:'—'});
  f.paymentError=403;
  await f.open(Hub.url(id,'prepare'));
  data=getCurrentPages().at(-1).data;
  assert.equal(data.p.id,id);
  assert.equal(data.form.nodes.length,2);
  assert.deepEqual(data.actions,[]);
  assert.match(data.paymentNotice,/仅可查看施工计划/);
  assert.equal(f.writes.length,0);
});

test('开工页可在当前页查阅缺少期次 ID 的历史款项原单',async()=>{
  const f=await fixture();
  f.detail={...project,status:'PENDING_START',preparedAt:null,actualStartAt:null};
  f.collections={stages:[{stage:'SIGN_AFTER',expectedCents:10000,confirmedCents:0,remainingCents:10000}],records:[]};
  const screen=await f.open(Hub.url(id,'opening'));
  const page=getCurrentPages().at(-1),depth=getCurrentPages().length;
  await (await screen.$('[bindtap="openOpeningInstallment"]')).tap();
  await flush();
  assert.equal(getCurrentPages().length,depth);
  assert.equal(page.data.view,'collection');
  assert.equal(page.data.form.stage,'SIGN_AFTER');
  assert.deepEqual(page.data.actions,[]);
  assert.equal(f.writes.length,0);
});

test('后台拒绝写授权时，从工作台的我的项目仍能查阅同一工程',async()=>{
  const f=await fixture();
  f.auth.savePosts([{...f.post,permissions:[]}]);
  const screen=await f.open('/pages/build/home/index');
  await (await screen.$('[data-action="projects"][bindtap="openEngineering"]')).tap();await flush();
  await (await screen.$('.eng-project-open')).tap();await flush();
  const home=getCurrentPages().at(-1);
  assert.equal(home.data.p.id,id);
  assert.equal(home.data.error,'');
  assert.equal(home.data.hub.action.title,'查看施工计划');
  assert.equal(home.data.hub.entries.length,4);
  for(const posts of [[],[f.post]]){
    f.auth.switchPost('93');
    f.auth.savePosts(posts);
    await f.open(Hub.url(id,'progress',{tab:'site',nodeId:'802',focus:'record'}));
    const record=getCurrentPages().at(-1);
    assert.equal(record.data.p.id,id);
    assert.deepEqual(record.data.actions,[]);
  }
  assert.deepEqual(f.writes,[]);
});

test('同组织换岗隔离加载和迟到响应，支持失败重试、失权直链和缺失 ID',async()=>{
  const f=await fixture();
  f.hold=true;let page=await f.open(Hub.url(id));
  assert.match(await (await page.$('.eng-empty')).text(),/加载中/);
  const old=f.pending.splice(0), instance=getCurrentPages().at(-1);
  f.auth.savePosts([f.post,{...f.post,postId:'92',roleCode:'sales',permissions:[]}]);f.auth.switchPost('92');
  f.code=403;f.message='没有该操作权限';
  f.hold=false;instance.onShow();await flush();old.forEach(reply=>reply());await flush();
  assert.equal(instance.data.p,null);assert.equal(instance.data.hub,null);assert.equal(instance.data.error,f.message);
  f.auth.switchPost('91');f.code=503;f.message='工程暂不可用';instance.onShow();await flush();
  assert.match(instance.data.error,/暂不可用/);
  f.code=0;await (await page.$('[bindtap="reloadProject"]')).tap();await flush();assert.equal(instance.data.p.id,id);
  f.code=1115000001;f.message='工程不存在或无权查看';
  await instance.refreshOnline();assert.equal(instance.data.p,null);assert.equal(instance.data.hub,null);assert.equal(instance.data.error,f.message);
  f.code=0;f.detail={...project,id:'99'};await instance.refreshOnline();assert.equal(instance.data.p,null);
  assert.equal(instance.data.error,'当前工程不存在或无权查看');
  const before=f.requests.length;page=await f.open('/pages/build/record/index?view=overview');
  assert.match(await (await page.$('.eng-empty')).text(),/未指定工程/);assert.equal(f.requests.length,before);
});

test('可见详情遇到后台换岗时丢弃成功的迟到回执，退出后旧 401 不清除重登会话',async()=>{
  const f=await fixture();
  await f.open(Hub.url(id));
  const page=getCurrentPages().at(-1);
  assert.equal(page.data.p.id,id);
  f.hold=true;
  const reading=page.refreshOnline();
  const [release]=f.pending.splice(0);
  f.auth.savePosts([f.post,{...f.post,postId:'92',roleCode:'sales',permissions:[]}]);f.auth.switchPost('92');
  f.hold=false;f.code=403;f.message='没有该操作权限';
  release();await reading;await flush();
  assert.equal(page.data.p,null);
  assert.equal(page.data.error,f.message);

  f.auth.switchPost(f.post.postId);f.code=0;f.hold=true;
  page.onShow();
  const [old401]=f.pending.splice(0);
  page.onHide();f.auth.logout();page.onShow();
  assert.equal(page.data.p,null);
  assert.equal(page.data.error,'请先登录后端账号');
  f.auth.saveLogin({accessToken:'new-engineering-session',userId:f.post.userId});
  f.auth.savePosts([{...f.post,permissions:[]}]);f.auth.switchPost(f.post.postId);
  f.hold=false;
  const reopened=await f.open(Hub.url(id));
  old401(401,'会话无效');await flush();
  assert.equal(require('../miniprogram/api/http').token(),'new-engineering-session');
  assert.equal(await reopened.$('.eng-error'),null);
  assert.equal(getCurrentPages().at(-1).data.p.id,id);
});

const event=(action,objectId,projectId=id)=>({currentTarget:{dataset:{action,projectId,objectId}}});
const current=()=>getCurrentPages().at(-1);
const button=(action,objectId)=>'[data-action="'+action+'"][data-project-id="'+id+'"][data-object-id="'+objectId+'"]';

test('排期保存定位倒置日期，修正和改名后可保留并行和待排期节点',async t=>{
  const f=await fixture();
  f.detail={...project,nodes:[
    {id:'801',nodeIndex:1,name:'正式开工',milestone:'START',status:'PENDING',startDate:'2026-12-09',endDate:'2026-12-09'},
    {id:'802',nodeIndex:2,name:'基础工程',status:'PENDING',startDate:'2026-12-09',endDate:'2026-12-27'},
    {id:'803',nodeIndex:3,name:'外墙包柱、内外粉',status:'PENDING',startDate:'2027-03-06',endDate:'2027-03-23'},
    {id:'804',nodeIndex:4,name:'封顶验收',milestone:'TOPPING',status:'PENDING',startDate:'2027-03-01',endDate:'2027-03-01'},
    {id:'805',nodeIndex:5,name:'门窗安装',status:'PENDING',startDate:'2027-03-17',endDate:'2027-03-12',deviationDays:0},
    {id:'806',nodeIndex:6,name:'竣工验收',status:'PENDING'}
  ]};
  const screen=await f.open(Hub.url(id,'project'));
  const page=current(),save=await screen.$('button[data-action="plan"]');
  assert.ok(save);
  assert.equal(page.data.planScheduled,4);
  assert.equal(await screen.$('[id="plan-node-805"]'),null);
  await save.tap();
  assert.equal(f.writes.length,0);
  assert.equal(page.data.planEditorId,'805');
  assert.equal(page.data.expanded.plan,true);
  const row=await screen.$('[id="plan-node-805"]');
  assert.ok(row);
  assert.match(await row.text(),/结束日期 2027-03-12 早于开始日期 2027-03-17/);
  assert.match(page.data.error,/「门窗安装」/);
  const index=page.data.form.nodes.findIndex(node=>node.id==='805');
  assert.equal(page.data.form.nodes[index].start,'2027-03-17');
  assert.equal(page.data.form.nodes[index].end,'2027-03-12');
  const editor='[id="plan-node-805"] .schedule-editor';
  assert.equal(await screen.$(editor+' input[data-key="name"]'),null);
  assert.doesNotMatch(await row.text(),/按计划/);
  assert.ok(await screen.$(editor+' .schedule-date-pair picker[data-key="start"]'));
  await (await screen.$(editor+' .schedule-date-pair picker[data-key="end"]')).trigger('change',{value:'2027-03-20'});
  t.mock.method(wx,'showModal',({content,success})=>{
    assert.equal(content,'门窗安装');
    success({confirm:true,content:' 门窗施工 '});
  });
  await (await screen.$(editor+' [bindtap="renamePlanNode"]')).tap();
  assert.equal(page.data.planDateIssue,null);
  assert.equal(page.data.planScheduled,5);
  await save.tap();await flush();
  assert.equal(f.writes.length,1);
  assert.match(f.writes[0].path,/\/plan$/);
  const {nodes}=f.writes[0].body;
  assert.equal(nodes.find(node=>node.name==='门窗施工').endDate,'2027-03-20');
  assert.equal(nodes.find(node=>node.name==='外墙包柱、内外粉').endDate,'2027-03-23');
  assert.equal(nodes.find(node=>node.name==='竣工验收').endDate,'');
});

test('从旧节点资金入口打开原节点材料计划，控件和提交保留同一个非当前节点',async()=>{
  const f=await fixture();
  f.detail={...project,nodes:[...project.nodes,{id:'803',name:'屋面',status:'PENDING'}]};
  let screen=await f.open('/pages/build/index?projectId='+id+'&view=funding&nodeId=803');
  assert.equal(current().data.node.id,'803');
  await (await screen.$('[data-url="'+current().data.nodeRecordUrl+'"]')).tap();await flush();
  assert.equal(current().data.node.id,'803');
  screen=await f.runtime.currentPage();
  await (await screen.$('[data-url="'+current().data.nodeMaterialUrl+'"]')).tap();await flush();
  const page=current();screen=await f.runtime.currentPage();
  assert.equal(page.data.form.nodeId,'803');assert.equal(page.data.node.id,'803');
  await (await screen.$('.material-add-button')).tap();
  const save=await screen.$(button('material-plan','803'));assert.ok(save);
  await page.perform(event('material-plan','802'));
  await page.perform(event('material-plan','803','123'));
  page.setData({'form.nodeId':'802'});await save.tap();
  assert.equal(f.writes.length,0);
  page.setData({'form.nodeId':'803','form.lines':[{name:'瓦片',unit:'片',quantity:'2'}]});
  await save.tap();await flush();
  assert.equal(f.writes.length,1);assert.ok(f.writes[0].path.endsWith('/'+id+'/materials'));
  assert.equal(f.writes[0].body.nodeId,'803');
});

test('精确期次与旧编码同时核对，只有原工程、原期次控件能够发起催收',async()=>{
  const f=await fixture();
  const term={stage:'BASE_DONE',stageId:'30',expectedCents:100,remainingCents:100};
  f.collections={stages:[term,{...term,stage:'SIGN_AFTER',stageId:'31'}]};
  const screen=await f.open('/pages/build/index?id='+id+'&view=collection&stage=base&installmentId=30');
  const page=current(), save=await screen.$(button('dunning','30'));
  assert.ok(save);assert.equal(page.data.form.stage,'BASE_DONE');
  await page.perform(event('dunning','31'));await page.perform(event('dunning','30','123'));
  page.setData({'form.stageId':'31'});await save.tap();
  assert.equal(f.writes.length,0);page.setData({'form.stageId':'30'});await save.tap();
  assert.equal(f.writes.length,1);assert.ok(f.writes[0].path.endsWith('/'+id+'/dunning'));
  assert.equal(f.writes[0].body.stage,term.stage);
  f.collections={stages:[{...term,stageId:'31'}]};
  await page.refreshOnline(true);await flush();
  assert.equal(current().data.view,'payments');assert.equal(current().data.actions.length,0);
  await page.perform(event('dunning','30'));assert.equal(f.writes.length,1);
});

test('工程待办带原合同、任职和计划版本：本人催收可保存，财务待核原单只能查看',async()=>{
  const f=await fixture(),term={stage:'BASE_DONE',stageId:'30',planVersion:2,expectedCents:500000,confirmedCents:0,remainingCents:500000,pendingCents:0};
  f.detail={...f.detail,saleContractId:'71',companyId:f.post.orgId};f.collections={stages:[term]};
  const url='/pages/build/record/index?id='+id+'&view=collection&stage=BASE_DONE&metricOriginal=1&metricStoreId='+f.post.orgId+
    '&metricPostId='+f.post.postId+'&installmentId=30&contractId=71&installmentVersion=2';
  const full=await f.open(url), save=await full.$(button('dunning','30'));
  assert.ok(save);const page=current();page.setData({'form.dunningNote':'跟进本期回款'});
  await save.tap();assert.equal(f.writes.length,1);assert.ok(f.writes[0].path.endsWith('/dunning'));
  const stale=await f.open(url);const oldSave=await stale.$(button('dunning','30'));
  f.collections={stages:[{...term,pendingCents:500000}],declarations:[]};
  await oldSave.tap();await flush();assert.equal(f.writes.length,1);
  assert.equal(await stale.$(button('dunning','30')),null);assert.equal(current().data.installments[0].pendingCents,500000);
  const reopened=await f.open(url);assert.equal(await reopened.$(button('dunning','30')),null);
  f.collections={stages:[term],declarations:[]};await current().refreshOnline(false);await flush();
  assert.ok(await reopened.$(button('dunning','30')));
  const waiting=await f.open(url+'&todoReadOnly=1');assert.equal(await waiting.$(button('dunning','30')),null);
  assert.deepEqual(current().data.actions,[]);await current().perform(event('dunning','30'));assert.equal(f.writes.length,1);
  await f.open(url.replace('installmentVersion=2','installmentVersion=3'));assert.equal(current().data.actions.length,0);
  await f.open(url.replace('metricPostId='+f.post.postId,'metricPostId=99'));assert.equal(current().data.p,null);
  assert.equal(f.writes.length,1);
});

test('失效或缺失事项回同项目列表、保留筛选；刷新与显式返回不会重选或写入',async()=>{
  const f=await fixture();
  f.detail={...project,nodes:[...project.nodes,{id:'899',name:'已停用',status:'PENDING',active:false}]};
  f.materials={plans:[{materialPlanId:'50',nodeId:'802',lines:[{materialId:'51',supplyId:'52',name:'瓦片',remaining:2}]}]};
  f.collections={stages:[{stage:'BASE_DONE',expectedCents:100,remainingCents:100}]};
  for(const [path,parent,notice,action] of [
    ['view=node&nodeId=899','project','node','site'],
    ['view=delay','project','node','delay'],
    ['view=funding&nodeId=900','payments','node','dunning'],
    ['view=materials&nodeId=','materials','node','material-plan'],
    ['view=materials&nodeId=999','materials','node','material-plan'],
    ['view=funds&tab=materials&planId=59','materials','material','material-adjust'],
    ['view=material&planId=50&materialId=59&nodeId=802','materials','material','arrival'],
    ['view=material&planId=50&homeSupply=59','materials','material','arrival'],
    ['view=funds&tab=payments&installmentId=30&stage=base','payments','installment','dunning'],
    ['view=collection&installmentId=&stage=base','payments','installment','dunning'],
    ['view=collection','payments','installment','collect'],
    ['view=material','materials','material','material-plan']
  ]){
    const screen=await f.open('/pages/build/index?projectId='+id+'&'+path+'&filter=在建&tag=现场');
    const page=current();assert.equal(page.id,id,path);assert.equal(page.data.view,parent,path);
    assert.equal(page.data.routeNotice,Hub.notices[notice],path);
    assert.equal(page.entry.tag,'现场');assert.equal(page.entry.filter,'在建');
    assert.equal(page.entry.tab,path.includes('tab=materials')?'materials':path.includes('tab=payments')?'payments':undefined);
    for(const key of ['materialId','planId','homeSupply','installmentId','stage'])assert.equal(page.entry[key],undefined,path);
    assert.equal(page.data.form.nodeId||'',path.includes('nodeId=802')?'802':'',path);
    assert.equal(await screen.$('[bindtap="perform"]'),null,path);
    await page.perform(event(action,'899'));
    const before=f.requests.length;await page.refreshOnline(true);await flush();
    assert.equal(current(),page);assert.equal(page.data.p.id,id);assert.equal(await screen.$('[bindtap="perform"]'),null);
    const reads=f.requests.slice(before);assert.ok(reads.length>0);assert.ok(reads.every(url=>url.includes('/'+id)));
    assert.equal(f.writes.length,0);
    await (await screen.$('[data-url="'+page.data.projectHomeUrl+'"]')).tap();await flush();
    assert.equal(current().data.view,'overview');assert.equal(current().data.p.id,id);
  }
  f.code=403;f.message='当前身份无权查看本工程';
  const denied=await f.open(Hub.url(id,'funding',{nodeId:'999'}));
  assert.equal(current().data.p,null);assert.equal(current().data.view,'funding');
  assert.match(current().data.error,/无权/);assert.equal(await denied.$('[bindtap="perform"]'),null);
  await current().perform(event('material-plan','999'));assert.equal(f.writes.length,0);
});

test('仅 planId 的整单取消计划回同项目清单，保留 tab 和筛选且不触发写入',async()=>{
  const f=await fixture();
  f.detail={...project,nodes:[...project.nodes,{id:'803',name:'屋面',status:'PENDING'}]};
  f.materials={plans:[{materialPlanId:'60',nodeId:'802',arrival:'已取消',
    lines:[{materialId:'61',supplyId:'62',name:'混凝土',unit:'m³',quantity:5,received:0,remaining:0,
      remainingQty:0,cancelled:true,termsLocked:true,payableId:'700',paymentStatus:'已取消'}]}]};
  f.collections={stages:[{stageId:'30',stage:'stage:30',expectedCents:10000,confirmedCents:0,
    remainingCents:10000,pendingCents:0,due:'2026-12-01',waitingForWork:false}],records:[]};
  const screen=await f.open('/pages/build/record/index?id='+id+'&view=funds&tab=materials&planId=60&filter=在建&tag=现场');
  const page=current();
  assert.equal(page.id,id);assert.equal(page.data.view,'materials');assert.equal(page.data.routeNotice,Hub.notices.material);
  assert.equal(page.entry.tab,'materials');assert.equal(page.entry.filter,'在建');assert.equal(page.entry.tag,'现场');
  assert.equal(page.entry.planId,undefined);
  assert.equal(page.data.actions.length,0);
  assert.equal(page.data.canAdjust,false);
  assert.equal(page.data.canTerms,false);
  assert.equal(f.writes.length,0);
  const before=f.requests.length;
  await page.perform(event('arrival','62'));
  await page.refreshOnline(true);await flush();
  assert.equal(current(),page);assert.equal(page.data.p.id,id);assert.equal(page.data.view,'materials');
  assert.equal(page.data.routeNotice,Hub.notices.material);
  const reads=f.requests.slice(before);assert.ok(reads.length>0);assert.ok(reads.every(url=>url.includes('/'+id)));
  assert.equal(f.writes.length,0);
  await (await screen.$('[data-url="'+page.data.projectHomeUrl+'"]')).tap();await flush();
  assert.equal(current().data.view,'overview');assert.equal(current().data.p.id,id);
});

test('历史期次无具体编号仅可查阅；原材料行只开放自己的实际动作',async()=>{
  const f=await fixture();
  f.collections={stages:[{stage:'BASE_DONE',expectedCents:100,remainingCents:100}]};
  let screen=await f.open(Hub.url(id,'collection',{stage:'base'}));
  assert.equal(current().data.form.stage,'BASE_DONE');assert.match(current().data.routeNotice,/仅供查阅/);
  assert.equal(await screen.$('[bindtap="perform"]'),null);
  await current().perform(event('dunning','30'));assert.equal(f.writes.length,0);
  f.materials={plans:[{materialPlanId:'50',nodeId:'802',lines:['51','61'].map((materialId,i)=>({
    materialId,supplyId:i?'62':'52',remaining:2,name:'原材料'+i,unit:'片',quantity:2,received:0,termsLocked:false
  }))}]};
  screen=await f.open(Hub.url(id,'funds',{planId:'50',materialId:'61'}));const page=current();
  assert.ok(await screen.$(button('arrival','62')));assert.equal(page.data.form.supplyId,'62');
  assert.deepEqual(page.data.form.lines.map(line=>line.id),['61']);
  await page.perform(event('arrival','52'));assert.equal(f.writes.length,0);
  page.setData({'expanded.adjust':true,'form.lines[0].adjust':'3','form.adjustReason':'现场复核'});
  const adjust=await screen.$(button('material-adjust','62'));assert.ok(adjust);await adjust.tap();
  assert.equal(f.writes.length,1);assert.ok(f.writes[0].path.endsWith('/engineering/materials/61'));
  assert.equal(f.writes[0].body.quantity,3);
});


test('现场保存丢失回执时只提交一次，保留原工程节点和错误提示',async()=>{
  const f=await fixture();f.noReceipt=true;
  const screen=await f.open(Hub.url(id,'progress',{tab:'site',nodeId:'802',focus:'record'}));
  current().setData({'form.note':'现场复核','form.date':'2026-12-05',
    'form.file':{name:'site.jpg',path:'/tmp/site.jpg'},'form.files':[{name:'site.jpg',path:'/tmp/site.jpg'}]});
  await (await screen.$(button('site','802'))).tap();await flush();
  assert.equal(f.writes.length,1);assert.ok(f.writes[0].path.includes('/'+id+'/'));
  assert.equal(String(f.writes[0].body.nodeId),'802');assert.ok(current().data.error);
});

test('progress plan and site tabs share one project while preserving explicit node context', () => {
  assert.equal(Hub.view({view:'progress', tab:'plan'}), 'project');
  assert.equal(Hub.view({view:'progress', tab:'site'}), 'node');
  const route = Hub.url(id, 'progress', {tab:'site', nodeId:'802', focus:'record'});
  assert.equal(route, '/pages/build/record/index?view=progress&id='+id+'&nodeId=802&tab=site&focus=record');
});

test('ordinary and completion records keep one authoritative ID for node and site readback', () => {
  const P = require('../miniprogram/utils/platform-engineering');
  const bundle = {detail:{id, managerUserId:'7', assignedEngineerUserId:'7', actualStartAt:'2026-11-29',
    nodes:[{id:'801',nodeIndex:0,name:'开工',status:'DONE',milestone:'START',completedAt:'2026-11-29'},
      {id:'802',nodeIndex:1,name:'主体一层',status:'IN_PROGRESS'}],
    siteRecords:[{id:'6001',node_id:'801',completion:false,occurred_at:'2026-11-30',note:'普通现场记录',file_asset_ids:'[]',corrections:'[]'},
      {id:'6002',node_id:'801',completion:true,occurred_at:'2026-11-29',note:'开工完成',file_asset_ids:'["7001"]',corrections:'[]'}]},
    collections:{stages:[]}, materials:{plans:[]}, settle:{}, followups:[]};
  const own = {writeRole:true, userId:'7'};
  const node = P.recordView(bundle, {...own, view:'node', nodeId:'801'});
  const site = P.recordView(bundle, {...own, view:'progress', tab:'site', nodeId:'801'});
  assert.deepEqual(node.inspections.map(r=>r.id), ['6002']);
  assert.deepEqual(node.siteRecords.map(r=>r.id), ['6001','6002']);
  assert.equal(site.node.id, '801');
  assert.deepEqual(site.siteRecords.map(r=>r.id), ['6001','6002']);
  assert.ok(site.nodeRows.every(row=>row.id));
});

test('record gate names missing supplies and links to the matching supply task', () => {
  const P = require('../miniprogram/utils/platform-engineering');
  const bundle = {detail:{id, managerUserId:'7', assignedEngineerUserId:'7', actualStartAt:'2026-11-29',
    nodes:[{id:'802',nodeIndex:1,name:'主体一层',status:'IN_PROGRESS'}]},
    collections:{stages:[]}, settle:{}, followups:[],
    materials:{plans:[{materialPlanId:'20',nodeId:'802',arrival:'部分到货',
      lines:[{materialId:'21',supplyId:'22',name:'商品混凝土 C30',quantity:35,remaining:29,unit:'m³',cancelled:false,supplier:'供应商'}]}]}};
  const view = P.recordView(bundle, {view:'node', nodeId:'802', writeRole:true, userId:'7'});
  assert.equal(view.actions.map(row=>row.action).includes('node'), true);
  assert.deepEqual(view.materialGate.missing, [{supplyId:'22', label:'商品混凝土 C30 · 尚缺 29m³',
    url:'/pages/build/record/index?id='+id+'&view=material&planId=20&homeSupply=22'}]);
  assert.equal(view.materialGate.url, '/pages/build/record/index?id='+id+'&view=material&planId=20&homeSupply=22');
});

test('archive read-only context does not expose completion or record actions', () => {
  const P = require('../miniprogram/utils/platform-engineering');
  const bundle = {detail:{id, status:'ARCHIVED', closure:{archivedAt:'2026-12-01'}, managerUserId:'7',
    assignedEngineerUserId:'7', actualStartAt:'2026-11-29',
    nodes:[{id:'802',nodeIndex:1,name:'主体一层',status:'IN_PROGRESS'}]}, collections:{stages:[]},
    materials:{plans:[]}, settle:{}, followups:[]};
  const view = P.recordView(bundle, {view:'node', nodeId:'802', writeRole:true, userId:'7'});
  assert.equal(view.own, false);
  assert.deepEqual(view.actions, []);
  assert.deepEqual(view.materialGate.missing, []);
});

test('site save distinguishes success, retryable failure, and uncertain receipts without a new command', async () => {
  const f=await fixture();
  const pageRequire=createRequire(path.join(__dirname,'../miniprogram/pages/build/record/index.js'));
  const engineering=pageRequire('../../../../miniprogram/api/franchise/engineering');
  const bundle={detail:{id,managerUserId:'7',assignedEngineerUserId:'7',actualStartAt:'2026-11-29',
    nodes:[{id:'802',nodeIndex:1,name:'主体一层',status:'IN_PROGRESS'}],
    siteRecords:[{id:'6000',node_id:'802',completion:false,occurred_at:'2026-12-04',note:'旧记录',file_asset_ids:'[]',corrections:'[]'}]},
    collections:{stages:[]},materials:{plans:[]},settle:{},followups:[]};
  const commands=[],uploads=[],pending=[];let mode='ready';
  const form={date:'2026-12-05',note:'现场事实',file:{name:'site.jpg',path:'/tmp/site.jpg'},
    files:[{name:'site.jpg',path:'/tmp/site.jpg'}]};
  const previousUpload=engineering.uploadVoucher,previousCreate=engineering.site.create;
  engineering.uploadVoucher=async()=>{uploads.push('site.jpg');return '7002';};
  engineering.site.create=(...args)=>{commands.push(args);if(mode==='ready'){let reply;const held=new Promise(resolve=>{reply=resolve;});pending.push(reply);return held;}
    if(mode==='failed')return Promise.reject({code:1115000000,msg:'工程暂不可用'});
    if(mode==='conflict')return Promise.reject({code:409,msg:'该现场记录已保存，请刷新核对'});
    return Promise.resolve({id:'7001'});};
  const runtime=f.runtime;
  const detail={...project,actualStartAt:'2026-11-29',
    siteRecords:[{id:'6000',node_id:'802',completion:false,occurred_at:'2026-12-04',note:'旧记录',file_asset_ids:'[]',corrections:'[]'}]};
  f.detail=detail;
  await f.open('/pages/build/record/index?view=node&id='+id+'&nodeId=802');
  const page=getCurrentPages().at(-1);
  page.__identity='91:10';
  page.__recordScope=page.recordScope().replace('[20,','[10,');
  page.data.form=form;
  const submit=page.perform({currentTarget:{dataset:{action:'site'}}});
  await Promise.resolve();
  assert.equal(page.__siteContext,'91:10:'+page.id+':802');
  for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(page.data.siteSaveState,'sending');
  assert.equal(commands.length,1);
  page.onHide();for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(page.__inactive,true);
  page.onShow();for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(page.data.siteSaveState,'sending');
  const duplicate=page.perform({currentTarget:{dataset:{action:'site'}}});
  for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(commands.length,1);
  mode='failed';page.__inactive=true;pending.splice(0).forEach(resolve=>resolve({id:'7001',uncertain:true}));await Promise.all([submit,duplicate]);
  assert.equal(page.data.siteSaveState,'unknown');
  const firstKey=commands[0][5];
  mode='conflict';await page.retrySite();for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([...new Set(commands.map(row=>row[5]))],[firstKey]);
  mode='ready';page.__inactive=false;const saved=page.retrySite();
  await new Promise(resolve=>setImmediate(resolve));
  detail.siteRecords=[...detail.siteRecords,{id:'7001',node_id:'802',completion:false,occurred_at:'2026-12-05',note:'现场事实',file_asset_ids:'["7002"]',corrections:'[]'}];
  pending.splice(0).forEach(resolve=>resolve({id:'7001'}));
  for(let i=0;i<50;i++)await new Promise(resolve=>setImmediate(resolve));
  await Promise.race([saved,new Promise(resolve=>setImmediate(resolve))]);
  assert.deepEqual([...new Set(commands.map(row=>row[5]))],[firstKey]);
  page.__inactive=false;for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));
  const savedRecords=page.data.siteRecords;
  assert.deepEqual(savedRecords.map(row=>row.id),['6000','7001']);
  assert.deepEqual(savedRecords.at(-1).completion,false);
  engineering.uploadVoucher=previousUpload;engineering.site.create=previousCreate;
});
test('项目列表验收及只带项目的旧现场进入本工程节点，显式节点不改选',async()=>{
  const f=await fixture();
  f.otherProjects=[{...project,id:'902',nodes:[{id:'901',name:'另一工程楼板',status:'IN_PROGRESS'}]}];
  await f.open(Hub.url('902','node',{nodeId:'901'}));assert.equal(current().data.p.id,'902');assert.equal(current().data.node.id,'901');
  const list=await f.open('/pages/build/projects/index');
  await (await list.$('.eng-project-tool[data-view="node"]')).tap();await flush();
  assert.equal(current().data.view,'node');assert.equal(current().data.p.id,id);
  assert.equal(current().data.node.id,'802');
  assert.ok(await (await f.runtime.currentPage()).$(button('node','802')));
  for(const view of ['site','inspection']){
    const screen=await f.open('/pages/build/index?id='+id+'&view='+view);
    assert.equal(current().data.node.id,'802');assert.ok(await screen.$(button(view==='inspection'?'node':'site','802')));
    await current().perform(event('site','888'));assert.equal(f.writes.length,0);
  }
  const old=current();
  f.detail={...project,nodes:[{id:'803',name:'下一节点',status:'IN_PROGRESS'}]};
  await old.refreshOnline(true);await flush();
  assert.equal(current().data.view,'project');assert.match(current().data.routeNotice,/节点/);
  assert.equal(await (await f.runtime.currentPage()).$('[bindtap="perform"]'),null);
  for(const view of ['site','inspection']){
    let screen=await f.open('/pages/build/index?id='+id+'&view='+view+'&nodeId=803');
    assert.equal(current().data.node.id,'803');assert.ok(await screen.$(button(view==='inspection'?'node':'site','803')));
    for(const nodeId of ['802','901','']){
      screen=await f.open('/pages/build/index?id='+id+'&view='+view+'&nodeId='+nodeId);
      assert.equal(current().data.p.id,id);assert.equal(current().data.view,'project');
      assert.equal(await screen.$('[bindtap="perform"]'),null);
      await current().perform(event('site',nodeId));assert.equal(f.writes.length,0);
    }
  }
  f.detail={...project,nodes:[project.nodes[0],{id:'802',status:'PENDING',active:false}]};
  const empty=await f.open('/pages/build/index?id='+id+'&view=site');
  assert.equal(current().data.p.id,id);assert.match(current().data.routeNotice,/暂无可.*节点/);
  assert.equal(await empty.$('[bindtap="perform"]'),null);
  await current().perform(event('site','802'));assert.equal(f.writes.length,0);
});

test('材料服务投影的有效、整单取消和单行取消共用一个汇总回归',async()=>{
  const f=await fixture();
  const line=(materialId,supplyId,cancelled)=>({materialId,supplyId,nodeId:'802',name:'瓦片',unit:'片',
    quantity:2,received:0,remaining:cancelled?0:2,termsLocked:false,cancelled});
  f.materials={projectId:id,plans:[
    {materialPlanId:50,arrival:'待到货',lines:[line(51,52,false)]},
    {materialPlanId:60,arrival:'已取消',lines:[line(61,62,true)]},
    {materialPlanId:70,arrival:'待到货',lines:[line(71,72,true),line(73,74,false)]}
  ]};
  const valid=await f.open(Hub.url(id,'material',{planId:'50'}));
  current().setData({'expanded.adjust':true,'form.lines[0].adjust':'1','form.adjustReason':'数量复核'});
  await (await valid.$(button('material-adjust','50'))).tap();
  assert.equal(f.writes.length,1);assert.ok(f.writes[0].path.endsWith('/engineering/materials/51'));
  for(const context of [{planId:'60'},{planId:'60',materialId:'61'},{planId:'70',materialId:'71'}]){
    const screen=await f.open(Hub.url(id,'material',{...context,tag:'待到货',filter:'在建'}));
    const page=current();assert.equal(page.data.p.id,id);assert.equal(page.data.view,'materials');
    assert.equal(page.data.routeNotice,Hub.notices.material);assert.equal(page.entry.tag,'待到货');assert.equal(page.entry.filter,'在建');
    assert.equal(page.entry.planId,undefined);assert.equal(page.entry.materialId,undefined);
    assert.equal(await screen.$('[bindtap="perform"]'),null);
    await page.perform(event('material-adjust',context.planId));await page.refreshOnline(true);
    assert.equal(await screen.$('[bindtap="perform"]'),null);assert.equal(f.writes.length,1);
    await (await screen.$('[data-url="'+page.data.projectHomeUrl+'"]')).tap();await flush();
    assert.equal(current().data.p.id,id);assert.equal(current().data.view,'overview');
  }
  await f.open(Hub.url(id,'material',{planId:'70'}));
  assert.deepEqual(current().data.form.lines.map(row=>row.id),['73']);
  const cancelled=current().data.plan.lines.find(row=>row.id==='71');
  current().setData({'form.lines':[{...cancelled,locked:false,adjust:'1'}],'form.adjustReason':'已取消行'});
  await current().perform(event('material-adjust','70'));assert.equal(f.writes.length,1);
  const active=await f.open(Hub.url(id,'material',{planId:'70',materialId:'73'}));
  assert.ok(await active.$(button('arrival','74')));assert.deepEqual(current().data.form.lines.map(row=>row.id),['73']);
});
test('材料与款项直达返回保留工程，工程和财务权限不混用',async()=>{
  const materialDetail={...project,materials:{plans:[{materialPlanId:'20',nodeId:'802',arrival:'部分到货',
    lines:[{materialId:'21',supplyId:'22',name:'混凝土',unit:'m³',quantity:5,received:0,remaining:5,remainingQty:5,termsLocked:true,requiredDate:'2026-12-12'}]}]}};
  const financeDetail={...project,collections:{stages:[{stageId:'30',stage:'stage:30',label:'开工前款',expectedCents:10000,
    confirmedCents:2000,remainingCents:8000,pendingCents:0,due:'2026-12-01',waitingForWork:false}],records:[]}};
  const f=await fixture();
  f.detail={...project};
  f.materials=materialDetail.materials;
  const materialUrl=Hub.url(id,'material',{planId:'20',materialId:'21',homeSupply:'22'});
  let page=await f.open(materialUrl);
  const materialPage=getCurrentPages().at(-1);
  assert.equal(materialPage.id,id);assert.equal(materialPage.data.plan?.id,'20');
  assert.deepEqual(materialPage.data.materialBuckets,[{key:'pending',label:'待到货',count:1},{key:'confirm',label:'待确认',count:0},{key:'received',label:'已到货',count:0}]);
  materialPage.onShow();await flush();
  assert.equal(materialPage.id,id);assert.equal(materialPage.data.plan?.id,'20');

  f.detail={...project};
  f.collections=financeDetail.collections;
  const financePost={...f.post,postId:'93',roleCode:'finance',permissions:['franchise:engineering:query','franchise:engineering:collect','franchise:engineering:terms']};
  f.auth.savePosts([f.post,financePost]);f.auth.switchPost(financePost.postId);
  const paymentsUrl=Hub.url(id,'funds',{tab:'payments',installmentId:'30',stage:'stage:30'});
  page=await f.open(paymentsUrl);
  const paymentPage=getCurrentPages().at(-1);
  assert.equal(paymentPage.data.view,'collection');assert.equal(paymentPage.data.stage,'stage:30');
  assert.equal(paymentPage.data.finance,true);assert.equal(paymentPage.data.canTerms,false);
  assert.equal(paymentPage.data.installments[0].netCents,2000);
  paymentPage.onShow();await flush();
  assert.equal(paymentPage.id,id);assert.equal(paymentPage.data.stage,'stage:30');

  f.auth.switchPost(f.post.postId);
  const engineerPage=getCurrentPages().at(-1);
  engineerPage.onShow();await flush();
  assert.equal(engineerPage.data.finance,false);assert.equal(engineerPage.data.canTerms,false);
});

test('验收从节点概况进入登记页，提交后留在原记录并可进入下一节点',async()=>{
  const f=await fixture();
  const active={...project.nodes[1],id:'802',name:'基础工程',status:'IN_PROGRESS'};
  const next={id:'803',name:'1层主体',status:'PENDING'};
  f.detail={...project,nodes:[project.nodes[0],active,next],siteRecords:[]};
  f.completeNode=body=>{
    Object.assign(active,{status:'DONE',completedAt:body.date});
    next.status='IN_PROGRESS';
    f.detail.siteRecords.push({id:'6501',node_id:active.id,completion:true,result:'PASS',
      occurred_at:body.date,note:body.note,author_name:'工程负责人',file_asset_ids:JSON.stringify(body.fileAssetIds)});
    return f.detail;
  };
  let screen=await f.open(Hub.url(id,'node',{nodeId:active.id}));
  assert.equal(current().data.title,'施工节点记录');
  assert.equal(await screen.$(button('node',active.id)),null);
  await (await screen.$('[data-section="inspection"]')).tap();await flush();
  screen=await f.runtime.currentPage();
  assert.equal(current().data.title,'登记验收');
  const submit=await screen.$(button('node',active.id));
  assert.ok(submit);
  await submit.tap();
  assert.equal(f.writes.length,0);
  const sample={name:'现场照片.jpg',path:'/synthetic/site.jpg'};
  current().setData({'form.date':'2026-11-18','form.note':'基础现场核验通过','form.files':[sample]});
  await submit.tap();await flush();
  screen=await f.runtime.currentPage();
  assert.equal(f.writes.length,1);
  assert.match(f.writes[0].path,/\/nodes\/802\/complete$/);
  assert.equal(current().data.title,'验收记录');
  assert.equal(current().data.node.id,active.id);
  assert.match(await (await screen.$('.node-inspection')).text(),/基础现场核验通过/);
  assert.equal(await screen.$(button('node',active.id)),null);
  const nextButton=await screen.$('[data-url="'+current().data.nextNodeUrl+'"]');
  assert.equal(await nextButton.text(),'查看下一施工节点');
  await nextButton.tap();await flush();
  assert.equal(current().data.node.id,next.id);
  assert.equal(current().data.node.status,'施工中');
});

test('开工草稿跨同页标签和原期次往返保留，合同、权限和保存仍使用最新回包',async()=>{
  const f=await fixture();
  const stageId='904', stage='INSTALLMENT', day='2027-03-20';
  f.detail={...project,status:'PENDING_START',preparedAt:null,actualStartAt:null,nodes:[
    {id:'801',nodeIndex:0,name:'正式开工',status:'PENDING',milestone:'START'},
    {id:'802',nodeIndex:1,name:'主材确认',status:'PENDING'}
  ]};
  const plan=version=>({paymentPlan:{contractId:'51',version,totalCents:10000,stages:[
    {id:stageId,key:stage,trigger:'BEFORE_START',label:'开工前',amountCents:10000}
  ]},preparedVersion:null,needsRefresh:true,contractChanged:false});
  const balance=planVersion=>({stageId,stage,planVersion,expectedCents:10000,confirmedCents:0,remainingCents:10000,pendingCents:0});
  f.payment=plan(4);f.collections={stages:[balance(4)],records:[]};
  await f.open(Hub.url(id,'opening'));
  const page=getCurrentPages().at(-1);
  const current=()=>f.runtime.currentPage();
  const tap=async selector=>{const shown=await current(), element=await shown.$(selector);assert.ok(element,selector);await element.tap();await flush();};
  const enter=(key,value)=>page.input({currentTarget:{dataset:{key}},detail:{value}});
  await (await (await current()).$('textarea[data-key="note"]')).input('检查完成');
  enter('workers','班组甲');
  page.nodeInput({currentTarget:{dataset:{index:0,key:'start'}},detail:{value:day}});
  const assertDraft=()=>{
    assert.equal(page.data.form.note,'检查完成');
    assert.equal(page.data.form.workers,'班组甲');
    assert.equal(page.data.form.nodes[0].start,day);
    assert.equal(page.data.form.nodes[0].end,day);
  };
  await tap('[bindtap="switchOpening"][data-view="start"]');
  assert.equal(page.data.view,'start');
  await tap('[bindtap="switchOpening"][data-view="prepare"]');
  assertDraft();
  await tap('[bindtap="openOpeningInstallment"]');
  assert.equal(page.data.view,'collection');
  assert.equal(page.installmentId,stageId);
  f.payment=plan(5);f.collections={stages:[balance(5)],records:[]};
  await tap('[bindtap="switchOpening"][data-view="prepare"]');
  assertDraft();
  assert.equal(page.data.paymentPlan.version,5);
  assert.equal(f.writes.length,0);
  await tap('button[data-action="prepare"]');
  assert.equal(f.writes.length,1,JSON.stringify([page.data.error,page.data.form,page.data.actions]));
  assert.equal(f.writes[0].body.paymentPlanVersion,5);
  assert.equal(page.data.view,'start');
  await tap('[bindtap="switchOpening"][data-view="prepare"]');
  assert.equal(page.data.form.note,'');
  enter('note','不能带到别的岗位');
  await tap('[bindtap="switchOpening"][data-view="start"]');
  f.auth.savePosts([{...f.post,permissions:['franchise:engineering:query']}]);
  await page.onShow();await flush();
  await tap('[bindtap="switchOpening"][data-view="prepare"]');
  assert.equal(page.data.form.note,'');
  assert.deepEqual(page.data.actions,[]);
  assert.equal(f.writes.length,1);
});

test('开工准备在切后台时收到成功回执，返回只显示服务端最新内容',async()=>{
  const f=await fixture();
  const stageId='904';
  f.detail={...project,status:'PENDING_START',preparedAt:null,actualStartAt:null,nodes:[
    {id:'801',nodeIndex:0,name:'正式开工',status:'PENDING',milestone:'START'}
  ]};
  f.payment={paymentPlan:{contractId:'51',version:5,totalCents:10000,stages:[
    {id:stageId,key:'INSTALLMENT',trigger:'BEFORE_START',label:'开工前',amountCents:10000}
  ]},preparedVersion:null,needsRefresh:true,contractChanged:false};
  f.collections={stages:[{stageId,stage:'INSTALLMENT',planVersion:5,expectedCents:10000,
    confirmedCents:0,remainingCents:10000,pendingCents:0}],records:[]};
  const screen=await f.open(Hub.url(id,'opening'));
  const page=getCurrentPages().at(-1), request=wx.request;
  let pending, writes=0;
  wx.request=options=>{
    if(options.method==='POST'&&new URL(options.url).pathname.endsWith('/prepare')){
      writes+=1;pending=options;return;
    }
    return request(options);
  };
  await (await screen.$('textarea[data-key="note"]')).input('保存时的准备稿');
  const submitted=(await screen.$('button[data-action="prepare"]')).tap();await flush();
  assert.ok(pending);
  assert.equal(pending.data.note,'保存时的准备稿');
  page.onHide();
  f.detail={...f.detail,preparedAt:'2026-12-09',preparedNote:'服务器已更新的准备说明'};
  f.payment={...f.payment,preparedVersion:5,needsRefresh:false};
  pending.success({statusCode:200,data:{code:0,data:{id}}});
  await submitted;await flush();
  assert.equal(writes,1);
  assert.equal(page.data.view,'prepare','后台成功回执无需切换视图');
  await page.onShow();await flush();
  assert.equal(page.data.form.note,'服务器已更新的准备说明');
  const tap=async view=>{
    const current=await f.runtime.currentPage();
    await (await current.$('[bindtap="switchOpening"][data-view="'+view+'"]')).tap();
    await flush();
  };
  await tap('start');
  await tap('prepare');
  assert.equal(page.data.form.note,'服务器已更新的准备说明');
  assert.equal(writes,1);
});

test('返回施工记录时临时断网不应丢失同页尚未提交的记录草稿',async()=>{
  const f=await fixture();
  const screen=await f.open(Hub.url(id,'node',{nodeId:'802',focus:'record'}));
  const page=current();
  assert.equal(page.data.siteEntry,true);
  page.setData({'form.date':'2026-12-08','form.note':'模拟现场情况','form.files':[{name:'构造照片.jpg',path:'/tmp/synthetic.jpg'}]});
  f.code=503;f.message='模拟临时读失败';
  const back=await screen.$('button[bindtap="toggleSiteEntry"]');
  assert.ok(back);
  await back.tap();await flush();
  assert.match(page.data.error,/模拟临时读失败/);
  f.code=0;f.message='';
  await page.refreshOnline(false);await flush();
  await page.toggleSiteEntry();await flush();
  assert.equal(page.data.siteEntry,true);
  assert.deepEqual([page.data.form.date,page.data.form.note,page.data.form.files?.map(x=>x.name)],['2026-12-08','模拟现场情况',['构造照片.jpg']]);
  assert.equal(f.writes.length,0);
});

test('施工记录读权限撤回时不保留未提交内容与办理动作',async()=>{
  const f=await fixture();
  const screen=await f.open(Hub.url(id,'node',{nodeId:'802',focus:'record'}));
  const page=current();
  assert.equal(page.data.siteEntry,true);
  page.setData({'form.date':'2026-12-08','form.note':'模拟授权内容','form.files':[{name:'构造照片.jpg',path:'/tmp/synthetic.jpg'}]});
  f.code=403;f.message='模拟当前岗位无权查看';
  await (await screen.$('button[bindtap="toggleSiteEntry"]')).tap();await flush();
  assert.deepEqual(page.data.form,{});
  assert.deepEqual(page.data.actions,[]);
  assert.equal(f.writes.length,0);
});

test('网络正常时返回记录再打开仍保留未提交草稿',async()=>{
  const f=await fixture();
  const screen=await f.open(Hub.url(id,'node',{nodeId:'802',focus:'record'}));
  const page=current();
  page.setData({'form.note':'正常网络同页暂存','form.files':[{name:'构造照片.jpg',path:'/tmp/synthetic-normal.jpg'}]});
  await (await screen.$('button[bindtap="toggleSiteEntry"]')).tap();await flush();
  await (await screen.$('button[bindtap="toggleSiteEntry"]')).tap();await flush();
  assert.equal(page.data.siteEntry,true);
  assert.equal(page.data.form.note,'正常网络同页暂存');
  assert.equal(page.data.form.files.length,1);
  assert.equal(f.writes.length,0);
});

test('返回小程序时临时网错后恢复未提交的施工日期、事项与照片',async()=>{
  const f=await fixture();
  await f.open(Hub.url(id,'node',{nodeId:'802',focus:'record'}));
  const page=current(), files=[{name:'构造照片.jpg',path:'/tmp/project-home-synthetic-resume.jpg'}];
  assert.equal(page.data.siteEntry,true);
  page.setData({'form.date':'2026-12-08','form.note':'构造施工草稿','form.files':files});
  page.onHide();f.code=503;f.message='模拟临时读失败';
  page.onShow();await flush();
  assert.match(page.data.error,/模拟临时读失败/);
  assert.deepEqual(page.data.form,{});
  assert.deepEqual(page.data.actions,[]);
  f.code=0;f.message='';
  await page.reloadProject();await flush();
  assert.equal(page.data.siteEntry,true);
  assert.deepEqual([page.data.form.date,page.data.form.note,page.data.form.files],[ '2026-12-08','构造施工草稿',files]);
  assert.equal(f.writes.length,0);
});

test('返回小程序的施工草稿不跨读权限撤回、换岗或换工程恢复',async()=>{
  for(const changed of ['revoked','post','project']){
    const f=await fixture();
    await f.open(Hub.url(id,'node',{nodeId:'802',focus:'record'}));
    const page=current(), note='不应恢复的构造草稿';
    assert.equal(page.data.siteEntry,true);
    page.setData({'form.date':'2026-12-08','form.note':note,'form.files':[{name:'构造照片.jpg',path:'/tmp/project-home-synthetic-scope.jpg'}]});
    page.onHide();f.code=503;f.message='模拟临时读失败';
    page.onShow();await flush();
    if(changed==='revoked'){
      f.code=403;f.message='模拟权限撤回';
      await page.reloadProject();await flush();
      assert.match(page.data.error,/模拟权限撤回/);
    }else if(changed==='post'){
      const next={...f.post,postId:'93'};
      f.auth.savePosts([f.post,next]);f.auth.switchPost(next.postId);
    }else{
      const nextId='9007199254741010';
      f.otherProjects=[{...f.detail,id:nextId}];
      page.id=nextId;
    }
    f.code=0;f.message='';
    page.onShow();await flush();
    assert.equal(page.data.siteEntry,true);
    assert.notEqual(page.data.form.note,note);
    assert.equal(page.data.form.files?.length||0,0);
    assert.equal(f.writes.length,0);
  }
});

function syntheticMaterialWriter(f) {
 const regular=wx.request, submissions=[], plans=new Map();
 let loseNext=false, failNext=null;
 wx.request=req=>{
  const path=new URL(req.url).pathname;
  if(path!=='/admin-api/franchise/engineering/'+id+'/materials'||req.method!=='POST')return regular(req);
  if(failNext){
   const response=failNext;failNext=null;
   return setImmediate(()=>req.success(response));
  }
  const key=req.header['Idempotency-Key'],body=structuredClone(req.data);
  submissions.push({key,body});
  let row=plans.get(key);
  if(row)assert.deepEqual(body,row.body,'replay must use the original uploaded asset IDs and body');
  else {
   row={body,materialPlanId:String(20+plans.size)};
   plans.set(key,row);
   f.materials.plans.push({materialPlanId:row.materialPlanId,nodeId:body.nodeId,note:body.note,
    photoAssetIds:body.photoAssetIds,lines:body.lines.map((line,i)=>({...line,materialId:String(100+i) }))});
  }
  if(loseNext){
   const failure=loseNext;loseNext=false;
   return setImmediate(()=>failure===true?req.fail({errMsg:'request:fail timeout'}):req.success(failure));
  }
  setImmediate(()=>req.success({statusCode:200,data:{code:0,data:{materialPlanId:row.materialPlanId}}}));
 };
 return {submissions,plans,dropNext(response=true){loseNext=response;},denyNext(response){failNext=response;}};
}
async function submitFixtureMaterial(page,note,nodeId='802',files=[{name:'图片.jpg',path:'/tmp/material-receipt-photo.jpg'}]) {
 page.setData({'expanded.materialPlan':true,'form.nodeId':nodeId,'form.due':'2026-12-12',
  'form.lines':[{name:'瓦片',unit:'片',quantity:'2'}],'form.note':note,
  'form.files':files});
 await page.perform(event('material-plan',nodeId));
 await flush();
}
test('材料计划回执丢失后跨页重试复用原键和上传凭据；确认后可另建计划',async()=>{
 const f=await fixture();
 f.materials={supportsPlanPhotos:true,plans:[]};
 const server=syntheticMaterialWriter(f),url=Hub.url(id,'materials');
 await f.open(url);server.dropNext();
 await submitFixtureMaterial(current(),'原单备注');
 assert.equal(server.plans.size,1);
 assert.equal(current().data.materialPlanPending,'unknown');
 await f.open(url);const page=current();
 const receipt=await (await f.runtime.currentPage()).$('button[bindtap="retryMaterialPlan"]');
 assert.ok(receipt);
 await receipt.tap();await flush();
 assert.equal(server.submissions.length,2);
 assert.equal(server.plans.size,1);
 assert.deepEqual(server.submissions[0],server.submissions[1]);
 assert.deepEqual(server.submissions[0].body.photoAssetIds,['asset-1']);
 assert.equal(server.submissions[0].body.note,'原单备注');
 assert.equal(f.requests.filter(x=>x.endsWith('/upload-tickets')).length,1);
 assert.match(page.data.materialPlanReceiptUrl,/planId=20/);
 await submitFixtureMaterial(page,'明确新计划');
 assert.equal(server.plans.size,2);
 assert.notEqual(server.submissions[2].key,server.submissions[0].key);
});

test('C03 联测：材料预算保留原入口，未确认阻断新首单，确认后原回执安全重放',async()=>{
 const f=await fixture(), url=Hub.url(id,'materials');
 f.materials={supportsPlanPhotos:true,plans:[]};
 const server=syntheticMaterialWriter(f);
 for(const [budgetState,label] of [['EMPTY','待建预算'],['DRAFT','待确认']]){
  f.detail.materialBudgetState=budgetState;
  const screen=await f.open(url),page=current();
  assert.ok(await screen.$('.budget-entry-link'));
  assert.equal(page.data.materialBudgetLabel,label);
  assert.match(page.data.materialBudgetUrl,/material-budget\/index\?id=9007199254740993$/);
  await submitFixtureMaterial(page,'预算没确认不能发新首单','802',[]);
  assert.match(page.data.error,/先确认本项目材料预算/);
  assert.equal(server.submissions.length,0);
 }
 f.detail.materialBudgetState='CONFIRMED';
 await f.open(url);assert.equal(current().data.materialBudgetLabel,'已确认');
 server.dropNext();
 await submitFixtureMaterial(current(),'已核预算后的原首单','802',[]);
 assert.equal(current().data.materialPlanPending,'unknown');
 const reopened=await f.open(url), retry=await reopened.$('[bindtap="retryMaterialPlan"]');
 assert.ok(retry);await retry.tap();await flush();
 assert.equal(server.plans.size,1);
 assert.deepEqual(server.submissions,[server.submissions[0],server.submissions[0]]);
 assert.equal(server.submissions[0].body.note,'已核预算后的原首单');
});

test('材料计划丢回执后在原页核对只找回原单', async () => {
 const f = await fixture();
 f.materials = { supportsPlanPhotos:true, plans:[] };
 const server = syntheticMaterialWriter(f);
 const screen = await f.open(Hub.url(id,'materials'));
 const page = current();
 server.dropNext();
 await submitFixtureMaterial(page,'同一批瓦片','802',[]);
 const originalId = f.materials.plans[0].materialPlanId;
 assert.equal(page.data.materialPlanPending,'unknown');
 const retry = await screen.$('button[bindtap="retryMaterialPlan"]');
 await retry.tap();
 await flush();
 assert.equal(server.submissions.length,2);
 assert.ok(server.submissions[0].key);
 assert.deepEqual(server.submissions[1],server.submissions[0]);
 assert.equal(server.plans.size,1);
 assert.equal(page.data.materialPlanPending,'');
 assert.equal(new URLSearchParams(page.data.materialPlanReceiptUrl.split('?')[1]).get('planId'),originalId);
});

test('原页核对后再建内容相同且无照片的材料计划会生成新单', async () => {
 const f = await fixture();
 f.materials = { supportsPlanPhotos:true, plans:[] };
 const server = syntheticMaterialWriter(f);
 const screen = await f.open(Hub.url(id,'materials'));
 const page = current();
 server.dropNext();
 await submitFixtureMaterial(page,'同一批瓦片','802',[]);
 await (await screen.$('button[bindtap="retryMaterialPlan"]')).tap();
 await flush();
 await (await screen.$('button[bindtap="toggleMaterialPlan"]')).tap();
 await submitFixtureMaterial(page,'同一批瓦片','802',[]);
 const [original,retry,second] = server.submissions;
 assert.deepEqual(second.body,original.body);
 assert.deepEqual(second.body.photoAssetIds || [],[]);
 assert.equal(retry.key,original.key);
 assert.notEqual(second.key,original.key);
 assert.equal(server.plans.size,2);
 assert.equal(new Set(page.data.plans.map(plan=>plan.id)).size,2);
});

test('材料计划待核对不跨工程、岗位或403恢复',async()=>{
 for(const changed of ['project','post','403']){
  const f=await fixture(),url=Hub.url(id,'materials');
  f.materials={supportsPlanPhotos:true,plans:[]};
  const server=syntheticMaterialWriter(f);
  await f.open(url);
  server.dropNext();
  await submitFixtureMaterial(current(),'不跨范围的合成材料备注');
  if(changed==='project'){
   const nextId='9007199254741111';
   f.otherProjects=[{...f.detail,id:nextId}];
   await f.open(Hub.url(nextId,'materials'));
  }else if(changed==='post'){
   const next={...f.post,postId:'102'};
   f.auth.savePosts([f.post,next]);f.auth.switchPost(next.postId);
   await f.open(url);
  }else{
   f.code=403;f.message='模拟撤回工程授权';
   await f.open(url);
   f.code=0;f.message='';
   await f.open(url);
  }
  assert.ok(!current().data.materialPlanPending);
  assert.equal(await (await f.runtime.currentPage()).$('button[bindtap="retryMaterialPlan"]'),null);
  assert.equal(server.submissions.length,1);
 }
});

test('材料计划 HTTP 503 带其他业务码仍待核对；拒绝按 HTTP 或业务码都清票据',async()=>{
 for(const [statusCode,code] of [[403,1170000000],[503,403]]){
  const f=await fixture(),url=Hub.url(id,'materials');
  f.materials={supportsPlanPhotos:true,plans:[]};
  const server=syntheticMaterialWriter(f);
  await f.open(url);
  server.dropNext({statusCode:503,data:{code:1170000000,msg:'代理返回的其他业务码'}});
  await submitFixtureMaterial(current(),'已提交、代理返回503');
  assert.equal(server.plans.size,1);
  assert.equal(current().data.materialPlanPending,'unknown');
  await f.open(url);
  const page=current();
  assert.equal(page.data.materialPlanPending,'unknown');
  server.denyNext({statusCode,data:{code,msg:'明确没有权限'}});
  await page.retryMaterialPlan();await flush();
  assert.equal(page.data.materialPlanPending,'');
  await f.open(url);
  assert.ok(!current().data.materialPlanPending);
  assert.equal(server.submissions.length,1);
  assert.equal(server.plans.size,1);
 }
});


test('原材料节点完成后仅只读核对，仍可登记同工程的下一节点',async()=>{
 const f=await fixture(),url=Hub.url(id,'materials');
 const nextNode={id:'803',name:'下一节点',status:'IN_PROGRESS'};
 f.detail={...f.detail,nodes:[...f.detail.nodes,nextNode]};
 f.materials={supportsPlanPhotos:true,plans:[]};
 const server=syntheticMaterialWriter(f);
 await f.open(url);server.dropNext();
 await submitFixtureMaterial(current(),'原提交说明');
 assert.equal(server.plans.size,1);
 f.detail={...f.detail,nodes:f.detail.nodes.map(node=>node.id==='802'?{...node,status:'DONE'}:node)};
 const screen=await f.open(url),page=current();
 assert.equal(await screen.$('button[bindtap="retryMaterialPlan"]'),null);
 const review=await screen.$('.material-plan-review');
 assert.ok(review);
 assert.match(await review.text(),/不代表已确认上次提交/);
 assert.deepEqual(page.data.materialPlanReview.map(row=>[row.id,row.plans.map(plan=>plan.id)]),[['802',['20']]]);
 assert.equal(page.data.materialPlanReceiptUrl,'');
 await page.retryMaterialPlan({currentTarget:{dataset:{nodeId:'802'}}});
 assert.equal(server.submissions.length,1);
 const add=await screen.$('button[bindtap="toggleMaterialPlan"]');
 assert.ok(add);
 await add.tap();
 assert.equal(page.data.form.nodeId,'803');
 await submitFixtureMaterial(page,'下一节点独立登记','803');
 assert.deepEqual(server.submissions.map(row=>row.body.nodeId),['802','803']);
 assert.equal(server.plans.size,2);
 assert.ok(page.data.materialPlanReview.some(row=>row.id==='802'));
 await f.open(url);
 assert.ok(current().data.materialPlanReview.some(row=>row.id==='802'));
 assert.equal(current().data.materialPlanReceiptUrl,'');
 assert.equal(server.submissions.length,2);
});

test('F07 工程原约定同收据净收400、待收600；不明期次不当结清，项目汇总不冒充完整',async()=>{
  const f=await fixture(), termId='900719925474099353';
  const paid={stage:'START',engineeringAgreement:true,agreementTermId:termId,
    expectedCents:100000,confirmedCents:40000,remainingCents:60000};
  const pending={stage:'TOPPING',engineeringAgreement:true,agreementTermId:'32',
    engineeringAgreementNeedsReview:true,agreementExpectedCents:50000};
  f.collections={stages:[paid],records:[]};
  await f.open(Hub.url(id,'payments'));
  let data=current().data;
  assert.equal(data.materialSummary.netText,'¥ 400');
  assert.equal(data.materialSummary.balanceText,'¥ 600');
  assert.equal(data.installments[0].status,'部分收款');
  const source=require('../miniprogram/utils/home-source-url');
  const legacy={source_type:'project-receivable',stage_code:'START',stage_id:null,agreement_term_id:termId,project_id:id};
  assert.match(source({...legacy,stage_id:'91'},'owner','receivable','2026-11','boss'),/view=payments$/);
  const entry=source(legacy,'owner','receivable','2026-11','boss');
  assert.match(entry,/agreementTermId=900719925474099353/);
  assert.doesNotMatch(entry,/installmentId=/);
  await f.open(entry);
  assert.equal(current().data.form.stage,'START');
  assert.ok(!current().data.form.stageId);
  assert.deepEqual(current().data.actions,[]);
  assert.equal(current().data.routeNotice,'工程原约定，仅供查阅。');
  for (const route of [{stage:'start',installmentId:'32'},{stage:'START',agreementTermId:'32'},
    {stage:'TOPPING',agreementTermId:termId},{stage:'START',agreementTermId:termId,installmentId:termId}]) {
    assert.throws(()=>Hub.item(route,'collection',f),/期次/);
  }
  f.collections.stages.push(pending);
  const screen=await f.open(Hub.url(id,'payments'));
  data=current().data;
  assert.equal(data.materialSummary.balanceText,'—');
  assert.equal(data.materialSummary.netText,'—');
  assert.equal(data.materialSummary.remainingCents,null);
  assert.equal(data.installments[1].status,'待财务核原单');
  assert.equal(data.installments[1].expected,'¥ 500');
  assert.equal(data.installments[1].balanceCents,null);
  assert.equal(data.installments[1].remaining,'—');
  assert.equal(data.installments[1].settled,false);
  assert.equal(data.installments[1].collectible,false);
  assert.match(await (await screen.$('.agreement-review')).text(),/待核 1 期/);
  assert.equal(f.writes.length,0);
  const zero=P.stagesView([{...paid,confirmedCents:100000,remainingCents:0}]);
  assert.equal(zero[0].status,'已收齐');
  assert.equal(P.fundsSummary([],zero,id).balanceText,'¥ 0');
  assert.equal(P.fundsSummary([],P.stagesView([{stage:'START'}]),id).balanceText,'—');
  const linked=P.stagesView([{...paid,stageId:'91',engineeringAgreementNeedsReview:true}])[0];
  assert.equal(linked.status,'部分收款');
  assert.ok(!linked.agreementTermId);
  f.collections.stages=[{stage:'SIGN_AFTER',stageId:termId,expectedCents:100000,remainingCents:60000}];
  assert.throws(()=>Hub.item({stage:'START',agreementTermId:termId},'collection',f),/期次/);
});

test('F07 待核只影响实收，开工准备只修改说明时保留原约定、分角与零值',async()=>{
  const f=await fixture(), start='2026-12-12';
  f.detail={...project,status:'PENDING_START',contractTotalCents:null,preparedAt:null,actualStartAt:null,nodes:[
    {id:'801',name:'正式开工',status:'PENDING',milestone:'START',startDate:start,endDate:start}
  ]};
  f.collections={records:[],stages:[
    {stage:'SIGN_AFTER',engineeringAgreement:true,agreementTermId:'31',engineeringAgreementNeedsReview:true,agreementExpectedCents:'100000'},
    {stage:'BASE_DONE',expectedCents:0,confirmedCents:0,remainingCents:0},
    {stage:'CAP_DONE',engineeringAgreement:true,agreementTermId:'32',expectedCents:12345,confirmedCents:0,remainingCents:12345}
  ]};
  const screen=await f.open(Hub.url(id,'prepare')), page=current();
  for(const [key,amount] of Object.entries({total:'1123.45',signAfter:'1000',baseDone:'0',capDone:'123.45'})){
    assert.ok(await screen.$('input[data-key="'+key+'"]'),key);
    assert.equal(page.data.form[key],amount,key);
  }
  await (await screen.$('textarea[data-key="note"]')).input('原约定不动，只补施工准备说明');
  page.setData({'form.file':{path:'fixture.jpg'}});
  await (await screen.$('button[data-action="prepare"]')).tap();
  await flush();
  assert.equal(f.writes.length,1);
  const [{path,body}]=f.writes;
  assert.match(path,/\/prepare$/);
  assert.deepEqual([body.total,body.signAfter,body.baseDone,body.capDone],[1123.45,1000,0,123.45]);
  assert.equal(body.note,'原约定不动，只补施工准备说明');
});

test('F07 回滚后端保留原开工准备字段，不把旧收款口径冒充已核实',async()=>{
  const f=await fixture();
  f.oldBackend=true;
  f.detail={...project,status:'PENDING_START',contractTotalCents:0,preparedAt:null,actualStartAt:null,nodes:[]};
  f.collections={records:[],declarations:[],stages:[
    {stage:'SIGN_AFTER',expectedCents:12345,confirmedCents:12345,remainingCents:0},
    {stage:'BASE_DONE',expectedCents:100000,confirmedCents:0,remainingCents:100000},
    {stage:'CAP_DONE',expectedCents:0,confirmedCents:0,remainingCents:0}
  ]};
  let screen=await f.open(Hub.url(id,'payments'));
  assert.equal(f.receivableRequest.receivableView,'verified-v1');
  assert.equal(current().data.materialSummary.balanceText,'—');
  assert.equal(current().data.installments[0].status,'暂缺核实口径');
  assert.match(await (await screen.$('.legacy-read-notice')).text(),/实收与待收暂不显示/);
  screen=await f.open(Hub.url(id,'prepare'));
  await (await screen.$('textarea[data-key="note"]')).input('回滚期间只更新原说明');
  current().setData({'form.file':{path:'fixture.jpg'}});
  await (await screen.$('button[data-action="prepare"]')).tap();await flush();
  assert.equal(f.writes.length,1);
  const {body}=f.writes[0];
  assert.deepEqual([body.total,body.signAfter,body.baseDone,body.capDone],[1123.45,123.45,1000,0]);
  assert.ok(!Object.hasOwn(body,'receivableView'));
});

test('整单收货：换行不带旧凭据，原行同时收齐不能自动改记另一种材料',async()=>{
 const f=await fixture();
 const lines=[
   {materialId:'21',supplyId:'22',name:'钢筋',quantity:12,received:6,remaining:6,unit:'吨',termsLocked:false},
   {materialId:'31',supplyId:'32',name:'水泥',quantity:10,received:0,remaining:10,unit:'袋',termsLocked:false}
 ];
 f.materials={projectId:id,plans:[{materialPlanId:'20',nodeId:'802',arrival:'部分到货',lines}]};
 await f.open(Hub.url(id,'material',{planId:'20'}));
 const p=getCurrentPages().at(-1);
 const draft=()=>p.setData({'form.actual':'2','form.batchExpected':'3','form.note':'钢筋到场','form.transaction':'steel-1',
   'form.file':{path:'/steel.jpg'},'fileNames.file':'steel.jpg','form.date':'2026-01-01','form.quality':'不合格'});
 draft();
 p.supplyPick({detail:{value:'0'}});
 assert.equal(p.data.form.transaction,'steel-1');
 p.supplyPick({detail:{value:'1'}});
 assert.equal(p.data.form.supplyId,'32');
 for(const k of ['actual','batchExpected','note','transaction','file'])assert.ok(!p.data.form[k],k);
 assert.notEqual(p.data.form.date,'2026-01-01');
 assert.notEqual(p.data.form.quality,'不合格');
 assert.ok(!p.data.fileNames.file);
 p.supplyPick({detail:{value:'0'}});draft();
 lines.reverse();
 await p.refreshOnline(false);
 assert.equal(p.data.form.supplyId,'22');assert.equal(p.data.form.transaction,'steel-1');
 lines[1].remaining=0;lines[1].received=12;
 await p.refreshOnline(false);await p.refreshOnline(false);
 assert.ok(!p.data.form.supplyId);
 assert.ok(!p.data.form.file);
 assert.match(p.data.form.supplyReview,/重新选择|核对/);
 await p.perform({currentTarget:{dataset:{action:'arrival'}}});
 assert.equal(f.writes.length,0);
 p.supplyPick({detail:{value:'0'}});
 assert.equal(p.data.form.supplyId,'32');assert.ok(!p.data.form.supplyReview);
 assert.ok(!p.data.form.transaction);
});
test('同号供应事项更换项目、计划、材料或原项取消均不继承已选凭据',()=>{
 for(const target of ['project','plan','line','cancel']){
  const line={materialId:'21',supplyId:'22',name:'钢筋',quantity:12,received:6,remaining:6,unit:'吨'};
  const plan={materialPlanId:'20',arrival:'部分到货',lines:[line]};
  const data={detail:{id,managerUserId:'71'},materials:{plans:[plan]}};
  const ctx={view:'material',planId:'20',userId:'71',writeRole:true};
  const form=P.recordView(data,ctx).form;form.transaction='A';form.file={path:'/A.jpg'};
  if(target==='project')data.detail.id='9191';
  if(target==='plan')plan.materialPlanId=ctx.planId='9090';
  if(target==='line')line.materialId='98';
  if(target==='cancel')line.cancelled=true;
  const changed=P.recordView(data,{...ctx,initialized:true,form});
  assert.ok(!changed.form.file,target);assert.ok(!changed.form.transaction,target);
  assert.ok(!changed.form.supplyId,target);
 }
});

test('材料计划拦截半填行，保留完整行且不签发上传；修正后按顺序仅提交非空行',async()=>{
 const f=await fixture();f.materials={supportsPlanPhotos:true,plans:[]};
 const server=syntheticMaterialWriter(f);
 await f.open(Hub.url(id,'materials'));
 const p=current(),untouched={name:'  ',unit:'包',quantity:'',spec:''};
 const partial={name:' ',spec:'HRB400',unit:'吨',quantity:'3'};
 const lines=[{name:'水泥',unit:'袋',quantity:'2'},partial,untouched];
 p.setData({'expanded.materialPlan':true,'form.nodeId':'802','form.due':'2026-12-18','form.lines':lines,
  'form.files':[{name:'照片.jpg',path:'/tmp/material-receipt-photo.jpg'}]});
 const before=f.writes.length;
 await p.perform(event('material-plan','802'));
 assert.equal(server.submissions.length,0);
 assert.equal(f.writes.length,before);
 assert.equal(p.data.materialLineIssue.index,1);
 assert.match(p.data.materialLineIssue.message,/第2行.*名称/);
 assert.equal(p.data.form.lines[0].name,'水泥');
 assert.ok(await (await f.runtime.currentPage()).$('.material-line-error'));
 p.lineInput({currentTarget:{dataset:{index:1,key:'name'}},detail:{value:'钢筋'}});
 await p.perform(event('material-plan','802'));await flush();
 assert.equal(server.submissions.length,1);
 assert.deepEqual(server.submissions[0].body.lines.map(l=>l.name),['水泥','钢筋']);
});

test('单位、规格、数量单独填写均非空行；数量与后端三位小数及上限一致',()=>{
 const full={name:'水泥',unit:'袋',quantity:'2'};
 for(const row of [{unit:'吨'},{unit:'',customUnit:true},{spec:'HRB400'},{quantity:0},{quantity:'2'},
   {...full,quantity:'0'},{...full,quantity:'0.0001'},{...full,quantity:'10000001'},{...full,unit:' '}]) {
  assert.throws(()=>P.materialPlanPayload({lines:[full,row]}),/第2行/);
 }
 assert.equal(P.materialPlanPayload({lines:[full,{},{name:' ',unit:'包'}]}).lines.length,1);
 assert.equal(P.materialPlanPayload({lines:[{...full,quantity:'0.001'}]}).lines[0].quantity,0.001);
});

test('施工计划：保存携带草稿原版本，冲突保留日期，取消不动，确认后只用新版本重填',async t=>{
  const f=await fixture();
  f.detail={...project,constructionPlanToken:'A',nodes:[
    {id:'801',nodeIndex:0,name:'正式开工',milestone:'START',status:'DONE',startDate:'2026-12-09',endDate:'2026-12-09'},
    {id:'802',nodeIndex:1,name:'主体施工',milestone:'TOPPING',status:'PENDING',startDate:'2026-12-10',endDate:'2026-12-27'}
  ]};
  const screen=await f.open(Hub.url(id,'project'));
  const page=current(),save=await screen.$('button[data-action="plan"]');
  page.nodeInput({currentTarget:{dataset:{index:1,key:'end'}},detail:{value:'2026-12-28'}});
  f.detail={...f.detail,constructionPlanToken:'B',nodes:[f.detail.nodes[0],{...f.detail.nodes[1],endDate:'2026-12-31'}]};
  f.planConflict=true;
  await save.tap();await flush();
  assert.equal(f.writes[0].body.expectedPlanToken,'A');
  assert.equal(page.data.planConflict,true);
  assert.equal(page.data.form.nodes[1].end,'2026-12-28');
  await page.refreshOnline(false);
  assert.equal(page.data.form.constructionPlanToken,'A');
  assert.equal(page.data.planConflict,true);
  await save.tap();await flush();
  assert.equal(f.writes.length,1);
  let confirm=false;
  t.mock.method(wx,'showModal',({success})=>success({confirm}));
  const reload=await screen.$('[bindtap="reloadConstructionPlan"]');
  await reload.tap();await flush();
  assert.equal(page.data.form.nodes[1].end,'2026-12-28');
  confirm=true;f.planConflict=false;
  await reload.tap();await flush();
  assert.equal(page.data.form.nodes[1].end,'2026-12-31');
  assert.equal(page.data.planConflict,false);
  await (await screen.$('button[data-action="plan"]')).tap();await flush();
  assert.equal(f.writes[1].body.expectedPlanToken,'B');
  assert.equal(f.writes[1].body.nodes[1].endDate,'2026-12-31');
});

test('开工准备：跨步骤未保存日期不借用新施工版本，刷新保留现场说明，独立提交付款版本',async t=>{
  const f=await fixture();
  f.detail={...project,status:'PENDING_START',preparedAt:null,actualStartAt:null,constructionPlanToken:'old',nodes:[
    {id:'801',nodeIndex:0,name:'正式开工',status:'PENDING',milestone:'START'},
    {id:'802',nodeIndex:1,name:'主体施工',status:'PENDING',milestone:'TOPPING'}
  ]};
  f.payment={paymentPlan:{contractId:'51',version:5,totalCents:10000,stages:[
    {id:'904',key:'INSTALLMENT',trigger:'BEFORE_START',label:'开工前',amountCents:10000}
  ]},preparedVersion:null,needsRefresh:true,contractChanged:false};
  f.collections={stages:[{stageId:'904',stage:'INSTALLMENT',planVersion:5,expectedCents:10000,confirmedCents:0,remainingCents:10000,pendingCents:0}],records:[]};
  const screen=await f.open(Hub.url(id,'opening')),page=current();
  const tap=async selector=>{const el=await screen.$(selector);assert.ok(el,selector);await el.tap();await flush();};
  page.input({currentTarget:{dataset:{key:'note'}},detail:{value:'现场已清理'}});
  page.nodeInput({currentTarget:{dataset:{index:0,key:'start'}},detail:{value:'2027-01-08'}});
  await tap('[bindtap="switchOpening"][data-view="start"]');
  f.detail={...f.detail,constructionPlanToken:'new',nodes:[{...f.detail.nodes[0],startDate:'2027-01-10',endDate:'2027-01-10'},f.detail.nodes[1]]};
  await tap('[bindtap="switchOpening"][data-view="prepare"]');
  assert.equal(page.data.planConflict,true);
  assert.equal(page.data.form.nodes[0].start,'2027-01-08');
  await tap('button[data-action="prepare"]');
  assert.equal(f.writes.length,0);
  t.mock.method(wx,'showModal',({success})=>success({confirm:true}));
  await tap('[bindtap="reloadConstructionPlan"]');
  assert.equal(page.data.form.note,'现场已清理');
  assert.equal(page.data.form.nodes[0].start,'2027-01-10');
  f.planConflict=true;
  await tap('button[data-action="prepare"]');
  assert.equal(f.writes[0].body.expectedPlanToken,'new');
  assert.equal(f.writes[0].body.paymentPlanVersion,5);
  assert.equal(page.data.planConflict,true);
  assert.equal(page.data.paymentUncertain,false);
});

test('现场留照只读项目及授权，不被结算、催办、材料或款项汇总异常卡住', async()=>{
  const f=await fixture();
  f.outages=['/settle-summary','/followups','/materials/summary','/collections'];
  const screen=await f.open(Hub.url(id,'progress',{tab:'site',nodeId:'802',focus:'site'}));
  await (await screen.$('[bindtap="toggleSiteEntry"]')).tap();await flush();
  assert.ok(await screen.$('button[data-action="site"]'));
  assert.deepEqual(f.requests.filter(path=>f.outages.some(s=>path.endsWith(s))),[]);
  f.detail.siteRecords=[];
  f.createSite=body=>{f.detail.siteRecords.push({id:'7010',node_id:body.nodeId,note:body.note,occurred_at:body.occurredAt,file_asset_ids:JSON.stringify(body.fileAssetIds)});return {id:'7010'};};
  const save=await screen.$('button[data-action="site"]');
  await save.tap();await flush();assert.equal(f.writes.length,0);
  current().setData({'form.date':'2026-12-09','form.note':'核实现场','form.files':[{path:'/test/site.jpg',name:'site.jpg'}]});
  await save.tap();await flush();
  assert.equal(f.writes.length,1);assert.equal(f.writes[0].body.note,'核实现场');
});

test('催收记录未载入有独立重试，保留表单且不发写命令', async()=>{
  const f=await fixture();
  f.outages=['/followups'];
  f.collections={stages:[{stage:'BASE_DONE',stageId:'30',expectedCents:100,remainingCents:100}]};
  const screen=await f.open('/pages/build/index?id='+id+'&view=collection&stage=base&installmentId=30');
  assert.equal(current().data.followupsUnavailable,true);
  current().setData({'form.note':'核对中'});
  f.history=[{id:'1',kind:'COLLECTION',stage:'BASE_DONE',note:'本期'},{id:'2',kind:'COLLECTION',stage:'START',note:'其他'}];
  f.outages=[];const retry=await screen.$('[bindtap="reloadFollowups"]');
  assert.ok(retry);await retry.tap();await flush();
  assert.equal(current().data.followupsUnavailable,false);
  assert.deepEqual(current().data.dunning.map(r=>r.note),['本期']);
  assert.equal(current().data.form.note,'核对中');assert.equal(f.writes.length,0);
});

test('重试材料催办记录不重读项目，不抹掉原行调整草稿，也不混入其他计划', async()=>{
  const f=await fixture();
  f.materials={plans:[{materialPlanId:'50',nodeId:'802',lines:[{materialId:'61',supplyId:'62',
    remaining:2,name:'原材料',unit:'片',quantity:2,received:0,termsLocked:false}]}]};
  f.outages=['/followups'];
  const screen=await f.open(Hub.url(id,'funds',{planId:'50',materialId:'61'}));
  const page=current();
  assert.equal(page.data.canAdjust,true);
  page.setData({'expanded.adjust':true,'form.lines[0].adjust':'3','form.adjustReason':'现场复核'});
  const retry=await screen.$('[bindtap="reloadFollowups"]');
  const start=f.requests.length;
  await retry.tap();await flush();
  assert.equal(page.data.form.lines[0].adjust,'3');
  assert.equal(page.data.followupsUnavailable,true);
  f.outages=[];
  f.history=[{id:'1',kind:'MATERIAL',materialPlanId:'50',note:'目标'},{id:'2',kind:'MATERIAL',materialPlanId:'60',note:'其他'}];
  await retry.tap();await flush();
  assert.equal(page.data.followupsUnavailable,false);
  assert.equal(page.data.form.lines[0].adjust,'3');
  assert.equal(page.data.form.adjustReason,'现场复核');
  assert.deepEqual(page.data.materialFollowups.map(r=>r.note),['目标']);
  assert.deepEqual(f.requests.slice(start).map(p=>p.split('/').pop()),['followups','followups']);
  assert.equal(f.writes.length,0);
});

test('催办重试只发一笔，撤权后不能保留写入口，离页面迟到的历史不能回填',async()=>{
  for(const stale of [true,false]) {
    const f=await fixture();
    f.outages=['/followups'];
    f.collections={stages:[{stage:'BASE_DONE',stageId:'30',expectedCents:100,remainingCents:100}]};
    await f.open('/pages/build/index?id='+id+'&view=collection&stage=base&installmentId=30');
    const page=current();
    f.outages=[];
    f.holdHistory=true;
    const first=page.reloadFollowups(), second=page.reloadFollowups();
    await flush();
    assert.equal(f.pending.length,1);
    if(stale)page.onHide();
    f.pending[0](stale?0:403);
    await Promise.all([first,second]);await flush();
    if(stale) {
      assert.equal(page.data.followupsUnavailable,true);
      assert.deepEqual(page.data.dunning,[]);
    } else {
      assert.equal(page.data.p,null);
      assert.equal(page.__writeTarget,null);
      assert.deepEqual(page.data.actions,[]);
    }
    assert.equal(f.writes.length,0);
  }
});

test('工程原计划已保存节点整体改期只读预览，分清候选、保留承诺和待核原单',async()=>{
 const f=await fixture();
 f.detail={...f.detail,constructionPlanToken:'original-plan-v1',nodes:[
  {id:'801',nodeIndex:1,name:'开工',status:'DONE',startDate:'2026-12-01',endDate:'2026-12-01'},
  {id:'802',nodeIndex:2,name:'主体',status:'IN_PROGRESS',startDate:'2026-12-03',endDate:'2026-12-10'},
  {id:'803',nodeIndex:3,name:'屋面',status:'PENDING',startDate:'2026-12-11',endDate:'2026-12-13'}]};
 const seen=[],material=(id,name,disposition,after,promise)=>({materialId:id,nodeId:'802',name,disposition,
  previousRequiredDate:'2026-12-04',proposedRequiredDate:after,originalPromiseDate:promise});
 const response={projectId:id,constructionPlanToken:'original-plan-v1',previewOnly:true,nodes:[{nodeId:'802',nodeIndex:2,name:'主体',previousStart:'2026-12-03',
  previousEnd:'2026-12-10',proposedStart:'2026-12-05',proposedEnd:'2026-12-12'}],
  materials:[material('904','扎丝','UNORDERED_CANDIDATE','2026-12-06'),material('905','钢筋','KEEP_ORIGINAL','2026-12-04','2026-12-04'),material('906','砂石','SOURCE_REVIEW','2026-12-04')]};
 f.previewResult=(r,send)=>{seen.push([r.method,r.data]);return send(0,response)};
 const screen=await f.open(Hub.url(id,'project')),page=current();await (await screen.$('button[bindtap="openReschedule"]')).tap();
 assert.deepEqual(page.data.rescheduleNodes.map(n=>n.id),['802','803']);assert.equal(seen.length,0);
 await (await screen.$('picker[bindchange="pickRescheduleDate"]')).trigger('change',{value:'2026-12-05'});
 await (await screen.$('button[bindtap="previewReschedule"]')).tap();await flush();
 assert.deepEqual(seen,[['GET',{nodeIndex:2,newStart:'2026-12-05'}]]);assert.equal(page.data.reschedulePreview.loaded,true);
 assert.deepEqual(page.data.reschedulePreview.materials.map(m=>[m.label,m.candidate,m.promise]),[['未下单候选','2026-12-06',''],['保留原约定','','2026-12-04'],['需核原单','','']]);
 assert.equal(page.data.form.nodes.find(n=>n.id==='802').start,'2026-12-03');assert.equal(f.writes.length,0);
 response.constructionPlanToken='updated';await (await screen.$('button[bindtap="previewReschedule"]')).tap();await flush();
 assert.match(page.data.reschedulePreview.error,/重新读取/);assert.equal(page.data.reschedulePreview.nodes,undefined);assert.equal(f.writes.length,0);
 f.previewResult=(r)=>setImmediate(()=>r.success({statusCode:404,data:{message:'not available'}}));
 await (await screen.$('button[bindtap="previewReschedule"]')).tap();await flush();
 assert.ok(page.data.reschedulePreview.error);assert.equal(page.data.reschedulePreview.loaded,undefined);
 assert.equal(page.data.form.nodes.find(n=>n.id==='802').start,'2026-12-03');assert.equal(f.writes.length,0);
 f.detail={...f.detail,managerUserId:'other',assignedEngineerUserId:'other'};const other=await f.open(Hub.url(id,'project'));
 assert.equal(await other.$('button[bindtap="openReschedule"]'),null);assert.equal(f.writes.length,0);
});
test('读取工程改期预览中离开页面，迟到响应不能留下上个项目或任职的影响清单',async()=>{
 const f=await fixture();f.detail={...f.detail,constructionPlanToken:'plan',nodes:[{id:'802',nodeIndex:2,name:'主体',status:'IN_PROGRESS',startDate:'2026-12-03',endDate:'2026-12-10'}]};
 const screen=await f.open(Hub.url(id,'project')),page=current();let answer;
 f.previewResult=(_req,send)=>{answer=()=>send(0,{projectId:id,previewOnly:true,constructionPlanToken:'plan',nodes:[{nodeId:'802',proposedStart:'2026-12-05'}],materials:[]});};
 await (await screen.$('button[bindtap="openReschedule"]')).tap();await (await screen.$('picker[bindchange="pickRescheduleDate"]')).trigger('change',{value:'2026-12-05'});
 const flight=page.previewReschedule();await flush();assert.equal(typeof answer,'function');
 page.onHide();answer();await flight;assert.equal(page.data.reschedulePreview,null);assert.equal(f.writes.length,0);
});


async function previewRaceFixture() {
 const f=await fixture(),reads=[];
 f.detail={...project,constructionPlanToken:'race-plan-old',nodes:[
  {id:'801',nodeIndex:1,name:'正式开工',milestone:'START',status:'DONE',startDate:'2026-12-01',endDate:'2026-12-01'},
  {id:'802',nodeIndex:2,name:'主体',status:'IN_PROGRESS',startDate:'2026-12-03',endDate:'2026-12-10'}]};
 f.previewResult=(req,send)=>{
  assert.equal(req.method,'GET');
  const date=req.data.newStart,token=f.detail.constructionPlanToken,node=f.detail.nodes[1];
  reads.push((fail=false)=>fail?send(503,null,'合成预览失败'):send(0,{
   projectId:id,previewOnly:true,constructionPlanToken:token,materials:[],
   nodes:[{nodeId:node.id,name:node.name,previousStart:node.startDate,previousEnd:node.endDate,proposedStart:date,proposedEnd:'2026-12-20'}]
  }));
 };
 const screen=await f.open(Hub.url(id,'project')),page=current(),preview='button[bindtap="previewReschedule"]';
 const pick=async date=>(await screen.$('picker[bindchange="pickRescheduleDate"]')).trigger('change',{value:date});
 const open=async()=>{await (await screen.$('button[bindtap="openReschedule"]')).tap();await pick('2026-12-05');};
 const save=async()=>{
  // Update only the ordinary plan draft, not the hypothetical preview.
  page.nodeInput({currentTarget:{dataset:{index:1,key:'end'}},detail:{value:'2026-12-15'}});
  const button=await screen.$('button[data-action="plan"]');assert.ok(button);
  return button.tap();
 };
 return {f,page,screen,reads,preview,pick,open,save};
}

for(const early of [true,false])for(const failedRead of [true,false]){
 test('普通施工计划保存失败：预览'+(failedRead?'失败':'成功')+(early?'先返回':'后返回')+'，应可用同一日期重试看',async()=>{
  const {f,page,screen,reads,preview,open,save}=await previewRaceFixture();await open();
  let rejectSave;
  f.planResult=(_req,send)=>{rejectSave=()=>send(503,null,'合成保存失败')};
  const original=(await screen.$(preview)).tap();await flush();assert.equal(reads.length,1);
  const posted=save();await flush();assert.equal(page.data.busy,true);
  if(early){reads[0](failedRead);await original;}
  rejectSave();await posted;assert.equal(page.data.busy,false);
  assert.equal(await (await screen.$(preview)).text(),'查看改期影响');
  assert.equal(page.data.reschedulePreview.date,'2026-12-05');
  assert.equal(page.data.reschedulePreview.loaded,undefined);
  assert.equal(page.data.reschedulePreview.error,undefined);
  const retry=(await screen.$(preview)).tap();await flush();assert.equal(reads.length,2);
  if(!early){
   reads[0](failedRead);await original;assert.equal(page.data.reschedulePreview.loading,true);
  }
  reads[1]();await retry;assert.equal(page.data.reschedulePreview.loaded,true);
  assert.equal(f.writes.length,1);assert.match(f.writes[0].path,/\/plan$/);
  assert.equal(f.writes[0].body.expectedPlanToken,'race-plan-old');
  assert.equal(f.writes[0].body.nodes[1].endDate,'2026-12-15');
 });
}

test('普通施工计划保存成功，按刷新后的原计划重新发起只读预览',async()=>{
 const {f,page,screen,reads,preview,open,save}=await previewRaceFixture();await open();
 let acceptSave;
 f.planResult=(_req,send)=>{acceptSave=()=>{
  f.detail={...f.detail,constructionPlanToken:'race-plan-new',nodes:[f.detail.nodes[0],{...f.detail.nodes[1],endDate:'2026-12-15'}]};
  send(0,{id});
 }};
 const original=(await screen.$(preview)).tap();await flush();assert.equal(reads.length,1);
 const posted=save();await flush();assert.equal(page.data.busy,true);acceptSave();await posted;
 reads[0]();await original;
 assert.equal(page.data.reschedulePreview,null);
 assert.equal(page.data.form.constructionPlanToken,'race-plan-new');
 assert.equal(page.data.form.nodes[1].end,'2026-12-15');
 await open();const retry=(await screen.$(preview)).tap();await flush();reads[1]();await retry;
 assert.equal(page.data.reschedulePreview.loaded,true);
 assert.match(page.data.reschedulePreview.nodes[0].before,/2026-12-15/);
 assert.equal(f.writes.length,1);
});

test('预览期间换拟定日期、项目或任职，旧回包不改变当前原单',async()=>{
 const {f,page,screen,reads,preview,pick,open}=await previewRaceFixture();await open();
 const first=(await screen.$(preview)).tap();await flush();
 await pick('2026-12-08');const recent=(await screen.$(preview)).tap();await flush();
 reads[0]();await first;assert.equal(page.data.reschedulePreview.loading,true);
 reads[1]();await recent;assert.equal(page.data.reschedulePreview.loaded,true);
 assert.match(page.data.reschedulePreview.nodes[0].after,/2026-12-08/);
 const prior=(await screen.$(preview)).tap();await flush();
 f.auth.savePosts([f.post,{...f.post,postId:'92',roleCode:'sales',permissions:[]}]);
 f.auth.switchPost('92');page.onShow();await flush();
 reads[2]();await prior;assert.equal(page.data.reschedulePreview,null);
 f.auth.switchPost('91');page.onShow();await flush();await open();
 const outgoing=(await screen.$(preview)).tap();await flush();
 const another='9007199254740998';f.otherProjects=[{...f.detail,id:another,name:'第二个工程'}];
 await f.open(Hub.url(another,'project'));const next=current();assert.equal(next.data.p.id,another);
 reads[3]();await outgoing;assert.equal(next.data.reschedulePreview||null,null);assert.equal(page.data.reschedulePreview,null);
 assert.equal(f.writes.length,0);
});
