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
  assert.equal(Hub.view({view:'closure', tab:'archive'}), 'archive');
  assert.equal(Hub.view({view:'collection'}), 'payments');
  assert.equal(Hub.view({view:'material'}), 'materials');
});

test('材料行、供货与合同期次须同时匹配当前工程中的原事项', () => {
  const bundle = {detail:{id},materials:{plans:[{materialPlanId:'20', lines:[{materialId:'21',supplyId:'22'}]}]},
    collections:{stages:[{stageId:'30',stage:'stage:30'}]}};
  assert.deepEqual(Hub.item({materialId:'21',planId:'20'}, 'material', bundle), {planId:'20', supplyId:'22'});
  assert.deepEqual(Hub.item({installmentId:'30'}, 'collection', bundle), {stage:'stage:30'});
  assert.throws(() => Hub.item({materialId:'21',homeSupply:'99'}, 'material', bundle), /材料/);
  assert.throws(() => Hub.item({installmentId:'30',stage:'wrong'}, 'collection', bundle), /期次/);
});

const project = {id,name:'林宅',status:'IN_PROGRESS',managerUserId:'7',preparedAt:'2026-11-28',actualStartAt:'2026-11-29',
  nodes:[{id:'801',name:'开工',status:'DONE',milestone:'START'}, {id:'802',name:'主体一层',status:'IN_PROGRESS'}]};
const flush = async () => {for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
async function fixture() {
  const runtime=await connect({lifecycles:true}), auth=require('../miniprogram/api/auth');
  const post={postId:'91',userId:'7',orgId:'19',orgType:'store',roleCode:'engineer',
    permissions:['franchise:engineering:query','franchise:engineering:write']};
  auth.saveLogin({accessToken:'project-home-test',userId:'7'});auth.savePosts([post]);auth.switchPost(post.postId);
  const state={detail:{...project},post,runtime,auth,requests:[],pending:[]};
  wx.request=req=>{
    const path=new URL(req.url).pathname;
    state.requests.push(path);
    const send=(code,data,msg)=>setImmediate(()=>req.success({statusCode:200,data:{code,data,msg}}));
    if(path.endsWith('/'+id)){
      if(state.hold){state.pending.push(()=>send(0,project));return;}
      return send(state.code||0,state.detail,state.message);
    }
    const data=path.endsWith('/projects')?[state.detail]:path.endsWith('/payment-plan')?{paymentPlan:null,needsRefresh:false,contractChanged:false}:
      path.endsWith('/materials/summary')?{plans:[]}:path.endsWith('/collections')?{stages:[],records:[]}:path.endsWith('/settle-summary')?{}:[];
    send(0,data);
  };
  state.open=async url=>{await runtime.callWxMethod('reLaunch',{url});await flush();return runtime.currentPage();};
  return state;
}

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
