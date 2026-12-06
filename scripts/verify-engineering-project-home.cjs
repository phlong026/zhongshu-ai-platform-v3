const test = require('node:test');
const assert = require('node:assert/strict');
const Hub = require('../miniprogram/pages/build/project-home');
const {connect} = require('./role-page-runtime.cjs');

const id = '9007199254740993';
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

const project = {id,name:'林宅',status:'IN_PROGRESS',managerUserId:'7',preparedAt:'2026-11-28',actualStartAt:'2026-11-29',
  nodes:[{id:'801',name:'开工',status:'DONE',milestone:'START'}, {id:'802',name:'主体一层',status:'IN_PROGRESS'}]};
const flush = async () => {for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
async function fixture() {
  const runtime=await connect({lifecycles:true}), auth=require('../miniprogram/api/auth');
  const post={postId:'91',userId:'7',orgId:'19',orgType:'store',roleCode:'engineer',
    permissions:['franchise:engineering:query','franchise:engineering:write']};
  auth.saveLogin({accessToken:'project-home-test',userId:'7'});auth.savePosts([post]);auth.switchPost(post.postId);
  const state={detail:{...project},post,runtime,auth,requests:[],writes:[],pending:[]};
  wx.request=req=>{
    const path=new URL(req.url).pathname;
    state.requests.push(path);
    const send=(code,data,msg)=>setImmediate(()=>req.success({statusCode:200,data:{code,data,msg}}));
    if(req.method && req.method!=='GET'){
      state.writes.push({path,body:req.data});
      if(state.noReceipt)return setImmediate(()=>req.fail({errMsg:'request:fail timeout'}));
      return send(0,{id});
    }
    if(path.endsWith('/'+id)){
      if(state.hold){state.pending.push(()=>send(0,project));return;}
      return send(state.code||0,state.detail,state.message);
    }
    const other=state.otherProjects?.find(project=>path.endsWith('/'+project.id));
    if(other)return send(0,other);
    const data=path.endsWith('/projects')?[state.detail]:path.endsWith('/payment-plan')?{paymentPlan:null,needsRefresh:false,contractChanged:false}:
      path.endsWith('/materials/summary')?(state.materials||{plans:[]}):path.endsWith('/collections')?(state.collections||{stages:[],records:[]}):path.endsWith('/settle-summary')?{}:[];
    send(0,data);
  };
  state.open=async url=>{await runtime.callWxMethod('reLaunch',{url});await flush();return runtime.currentPage();};
  return state;
}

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
  assert.equal(data.hub.delayReminder.label,'处理延期：屋面');
  await (await screen.$('.hub-delay-link')).tap();await flush();
  assert.equal(getCurrentPages().at(-1).data.view,'delay');
  assert.equal(getCurrentPages().at(-1).data.node.id,'803');
  f.auth.savePosts([{...f.post,permissions:['franchise:engineering:query']}]);
  screen=await f.open(Hub.url(id));
  assert.equal(getCurrentPages().at(-1).data.hub.delayReminder.label,'查看延期：屋面');
  await (await screen.$('.hub-delay-link')).tap();await flush();
  assert.deepEqual(getCurrentPages().at(-1).data.actions,[]);
  assert.equal(f.writes.length,0);
  f.detail={...project,status:'DELIVERED',closure:{deliveredAt:'2026-12-05'},nodes:f.detail.nodes};
  screen=await f.open(Hub.url(id));
  assert.equal(await screen.$('.hub-delay-link'),null);
});

test('从项目列表一次进入主页，再点击记现场直接到原节点表单',async()=>{
  const f=await fixture(), list=await f.open('/pages/build/projects/index');
  await (await list.$('.eng-project-open')).tap();await flush();
  const home=getCurrentPages().at(-1);
  assert.equal(home.id,id);assert.equal(home.data.hub.heading,'主体一层');
  assert.equal(home.data.paceDone,1);assert.equal(home.data.paceTotal,2);
  assert.deepEqual(home.data.hub.entries.map(e=>e.label),['进度与现场','材料与款项','项目资料','交付与结算']);
  await (await (await f.runtime.currentPage()).$('.hub-action')).tap();await flush();
  const form=getCurrentPages().at(-1);
  assert.equal(form.id,id);assert.equal(form.data.node.id,'802');assert.deepEqual(form.data.actions.map(a=>a.action),['site']);
  assert.equal(form.data.fields.find(row=>row.key==='note').label,'现场说明');
});

test('五个阶段复用四入口，归档查原单且受限岗位只显示查阅动作',async()=>{
  const f=await fixture();
  for(const [status,action,closure] of [
    ['PENDING_START','填写开工准备与施工计划',{}], ['IN_PROGRESS','记现场',{}], ['READY_DELIVER','登记交付',{}],
    ['DELIVERED','办理结算',{deliveredAt:'2026-12-04'}], ['ARCHIVED','查看档案',{}]]){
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

test('同组织换岗隔离加载和迟到响应，支持失败重试、失权直链和缺失 ID',async()=>{
  const f=await fixture();
  f.hold=true;let page=await f.open(Hub.url(id));
  assert.match(await (await page.$('.eng-empty')).text(),/加载中/);
  const old=f.pending.splice(0), instance=getCurrentPages().at(-1);
  f.auth.savePosts([f.post,{...f.post,postId:'92',permissions:[]}]);f.auth.switchPost('92');
  f.hold=false;instance.onShow();await flush();old.forEach(reply=>reply());await flush();
  assert.equal(instance.data.p,null);assert.equal(instance.data.hub,null);assert.match(instance.data.error,/无权/);
  f.auth.switchPost('91');f.code=503;f.message='工程暂不可用';instance.onShow();await flush();
  assert.match(instance.data.error,/暂不可用/);
  f.code=0;await (await page.$('[bindtap="reloadProject"]')).tap();await flush();assert.equal(instance.data.p.id,id);
  f.code=1115000000;await instance.refreshOnline();assert.equal(instance.data.p,null);assert.equal(instance.data.hub,null);
  f.code=0;f.detail=null;await instance.refreshOnline();assert.match(instance.data.error,/工程不存在/);
  const before=f.requests.length;page=await f.open('/pages/build/record/index?view=overview');
  assert.match(await (await page.$('.eng-empty')).text(),/未指定工程/);assert.equal(f.requests.length,before);
});

const event=(action,objectId,projectId=id)=>({currentTarget:{dataset:{action,projectId,objectId}}});
const current=()=>getCurrentPages().at(-1);
const button=(action,objectId)=>'[data-action="'+action+'"][data-project-id="'+id+'"][data-object-id="'+objectId+'"]';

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
  f.auth.savePosts([{...f.post,permissions:[]}]);
  const denied=await f.open(Hub.url(id,'funding',{nodeId:'999'}));
  assert.equal(current().data.p,null);assert.equal(current().data.view,'funding');
  assert.match(current().data.error,/无权/);assert.equal(await denied.$('[bindtap="perform"]'),null);
  await current().perform(event('material-plan','999'));assert.equal(f.writes.length,0);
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
  current().setData({'form.note':'现场复核'});
  await (await screen.$(button('site','802'))).tap();await flush();
  assert.equal(f.writes.length,1);assert.ok(f.writes[0].path.includes('/'+id+'/'));
  assert.equal(String(f.writes[0].body.nodeId),'802');assert.ok(current().data.error);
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
    assert.equal(current().data.node.id,'802');assert.ok(await screen.$(button('site','802')));
    await current().perform(event('site','888'));assert.equal(f.writes.length,0);
  }
  const old=current();
  f.detail={...project,nodes:[{id:'803',name:'下一节点',status:'IN_PROGRESS'}]};
  await old.refreshOnline(true);await flush();
  assert.equal(current().data.view,'project');assert.match(current().data.routeNotice,/节点/);
  assert.equal(await (await f.runtime.currentPage()).$('[bindtap="perform"]'),null);
  for(const view of ['site','inspection']){
    let screen=await f.open('/pages/build/index?id='+id+'&view='+view+'&nodeId=803');
    assert.equal(current().data.node.id,'803');assert.ok(await screen.$(button('site','803')));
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
