const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {render} = require('./role-page-runtime.cjs');
const route = path.resolve('miniprogram/pages/build/issues/index');
const project = '9007199254741001', manager = '9007199254741002', engineer = '9007199254741003', issue = '9007199254741004';
const snapshot = value => JSON.parse(JSON.stringify(value));
const event = data => ({currentTarget:{dataset:data}});
const pick = value => ({detail:{value}});
function setup({role='engineer',legacy=false,quality=false,hold=false,suspended=false,permissions}={}) {
  const calls=[],requests=[];
  const current={orgId:'4',userId:manager,roleCode:role,permissions};
  let session=1, definition, active=legacy, release, failProject=null, failHandlers=null, failSave=null;
  const row={id:issue,title:'楼梯整改',state:'OPEN',note:'原情况',ownerUserId:null,dueDate:null};
  const history=legacy?[{id:'1',action:'create',note:'首次转录',actorUserId:manager,actorName:'张工',occurredAt:'2026-11-01 09:05:00',ownerUserId:null,dueDate:null}]:[];
  const base='/franchise/engineering/'+project+'/rectifications';
  const api={projects:{get:async()=>{
      if(failProject)throw failProject;
      return {id:project,name:'原项目',managerUserId:manager,managerName:'张工',assignedEngineerUserId:engineer,status:'IN_PROGRESS'};
    }},
    materials:{summary:async()=>({plans:[{lines:[{name:'砂石',supplyId:'52',receipts:[{id:'53',transactionNo:'S53',qualified:false}]}]}]}),
      arrival:async(id,body,key)=>calls.push({id,body:snapshot(body),key})},uploadVoucher:async()=>'111'};
  const http={token:()=>true,sessionGeneration:()=>session,currentUserId:()=>current.userId,tenantId:()=>1,currentPostId:()=>String(session),
    get:async url=>{requests.push(url);if(url===base)return active?[snapshot(row)]:[];if(url===base+'/'+issue)return {...snapshot(row),canAssign:row.state==='OPEN',canSubmit:row.state==='OPEN'&&!!row.ownerUserId,canReview:row.state==='REVIEW',history:snapshot(history)};
      if(url===base+'/handlers'){if(failHandlers)throw failHandlers;return [{id:manager,name:'张工'},...(suspended?[]:[{id:engineer,name:'李工'}]),{id:'51',name:'外项目'}];}throw Error(url);},
    post:async(url,cmd,headers)=>{calls.push({url,cmd:snapshot(cmd),headers});if(hold)await new Promise(ok=>{release=ok;});if(failSave)throw failSave;active=true;
      if(cmd.ownerUserId){row.ownerUserId=cmd.ownerUserId;row.dueDate=cmd.dueDate;}
      row.state={submit:'REVIEW',pass:'CLOSED',return:'OPEN'}[cmd.action]||row.state;
      history.push({id:String(history.length+10),action:cmd.action,note:cmd.note,actorName:'张工',actorUserId:manager,ownerUserId:row.ownerUserId,dueDate:row.dueDate,occurredAt:'2026-11-26 14:00:00'});return issue;}};
  const auth={currentApiPost:()=>current},scope={exports:null};
  vm.runInNewContext(fs.readFileSync(path.resolve('miniprogram/utils/api-scope.js'),'utf8'),
    {module:scope,require:name=>name.endsWith('/auth')?auth:http});
  vm.runInNewContext(fs.readFileSync(route+'.js','utf8'),{Page:page=>definition=page,wx:{showToast(){}},
    require:name=>name.endsWith('/engineering')?api:name.endsWith('/auth')?auth:name.endsWith('/api-scope')?scope.exports:http});
  const page={...definition,data:snapshot(definition.data),setData(patch){Object.assign(this.data,patch);}};
  page.onLoad({project,...(legacy?{issue}:{}),...(quality?{supply:'52',receipt:'53'}:{})});
  const textOf=node=>(node.text||'')+(node.children||[]).map(textOf).join('');
  const screen=()=>render(route+'.wxml',page.data).map(textOf).join('');
  return {page,calls,requests,screen,base,switchPost:()=>session++,release:()=>release(),
    setProjectError:e=>failProject=e,setHandlerError:e=>failHandlers=e,setIssueState:state=>{row.state=state;if(state==="REVIEW")row.ownerUserId=engineer;},setSaveError:e=>failSave=e};
}

test('新单需明确选择本项目负责人和期限，状态操作使用原单，逐次历史可读',async()=>{
  const {page,calls,screen,base,requests}=setup();await page.load();
  assert.deepEqual(snapshot(page.data.handlers.map(h=>h.id)),[manager,engineer]);
  assert.equal(page.data.ownerUserId,'');assert.equal(page.data.dueDate,'');
  page.setData({title:'楼梯整改',note:'梯段钢筋复核'});await page.save(event({action:'create'}));assert.equal(calls.length,0);
  page.pickOwner(pick('1'));page.pickDate(pick('2026-12-03'));await page.save(event({action:'create'}));
  assert.deepEqual(calls[0].cmd,{action:'create',note:'梯段钢筋复核',title:'楼梯整改',nodeId:null,ownerUserId:engineer,dueDate:'2026-12-03'});
  assert.ok(requests.includes(base+'/'+issue));assert.match(screen(),/2026-12-03/);assert.match(screen(),/张工/);
  page.setData({note:'提交现场复核'});await page.save(event({action:'submit'}));
  assert.deepEqual(calls[1].cmd,{action:'submit',note:'提交现场复核',issueId:issue});assert.match(screen(),/提交复验/);
});

test('历史无负责人无期限允许经办人明确补录，所有者只读，切换岗位阻止过期表单',async()=>{
  const {page,screen,calls,switchPost}=setup({legacy:true});await page.load();
  assert.match(screen(),/负责人未登记/);assert.match(screen(),/期限未登记/);assert.match(screen(),/首次转录/);
  page.pickOwner(pick('0'));page.pickDate(pick('2026-12-02'));page.setData({note:'查原单补录'});await page.save(event({action:'assign'}));
  assert.equal(calls[0].cmd.issueId,issue);assert.equal(calls[0].cmd.ownerUserId,manager);
  assert.match(screen(),/查原单补录/);assert.match(screen(),/首次转录/);
  switchPost();page.setData({note:'过期页面'});await page.save(event({action:'submit'}));assert.equal(calls.length,1);
  const reader=setup({role:'owner',legacy:true});await reader.page.load();assert.equal(reader.page.data.editable,false);assert.match(reader.screen(),/首次转录/);
});

test('材料质检仍回原收货单，分派字段不进入换货请求',async()=>{
  const {page,calls,requests}=setup({quality:true});await page.load();assert.equal(requests.length,0);
  assert.equal(page.data.selected.id,'53');page.setData({note:'验收合格',photo:'receipt.jpg'});await page.load();await page.save(event({action:'resolve'}));
  assert.deepEqual(calls[0].body,{qualityResolution:{receiptId:'53',note:'验收合格',fileAssetId:'111'}});assert.equal(calls[0].id,'52');
});

test('前后台刷新及原单切换不能重复登记或让旧回执改写当前页面',async()=>{
  const {page,calls,release,switchPost}=setup({hold:true});await page.load();
  page.setData({title:'一层整改',note:'原说明',ownerUserId:engineer,ownerIndex:1,dueDate:'2026-12-01'});
  const first=page.save(event({action:'create'}));
  assert.equal(calls.length,1);await page.load();assert.equal(page.data.saving,true);
  page.input({currentTarget:{dataset:{field:'note'}},detail:{value:'尚在提交'}});
  await page.save(event({action:'create'}));assert.equal(calls.length,1);
  await page.open(event({id:'other'}));assert.equal(page.options.issue,undefined);
  switchPost();await page.load();assert.equal(page.data.saving,false);
  assert.equal(page.data.note,'');release();await first;
  assert.equal(page.options.issue,undefined);assert.equal(page.data.selected,null);assert.equal(calls.length,1);
});

test('岗位被撤销后，项目原指针不能重新把该人加入分派名单',async()=>{
  const {page,calls}=setup({suspended:true});await page.load();
  assert.deepEqual(snapshot(page.data.handlers.map(h=>h.id)),[manager]);
  page.setData({title:'原单',note:'原岗位已撤销',ownerUserId:engineer,dueDate:'2026-12-04'});await page.save(event({action:'create'}));
  assert.equal(calls.length,0);
});

test('同岗位同原单弱网后可重试，笔记、期限及已选人员不丢失，未重验不可提交',async()=>{
  const h=setup();const {page,calls}=h;await page.load();
  page.setData({title:'二层楼梯',note:'护栏位置需复核'});
  page.pickOwner(pick('1'));page.pickDate(pick('2026-12-09'));
  h.setProjectError({code:503,message:'临时断网'});await page.load();await page.load();
  assert.equal(page.data.note,'护栏位置需复核');assert.equal(page.data.editable,false);
  await page.save(event({action:'create'}));assert.equal(calls.length,0);
  h.setProjectError(null);h.setHandlerError({code:503,message:'人员列表临时不可用'});await page.load();
  assert.equal(page.data.ownerUserId,engineer);assert.equal(page.data.ownerIndex,-1);
  await page.save(event({action:'create'}));assert.equal(calls.length,0);
  h.setHandlerError(null);await page.load();
  assert.equal(page.data.ownerIndex,1);assert.equal(page.data.dueDate,'2026-12-09');
  await page.save(event({action:'create'}));assert.equal(calls.length,1);
  assert.equal(calls[0].cmd.note,'护栏位置需复核');assert.equal(calls[0].cmd.ownerUserId,engineer);
  assert.equal(page.data.note,'');
});

test('授权被撤销或切岗后不会找回上一岗位的现场草稿',async()=>{
  for(const mode of ['denied','switched','route']){
    const h=setup({quality:true});const {page}=h;await page.load();
    page.setData({note:'之前的质检结论',photo:'before.jpg'});
    h.setProjectError({code:503,message:'临时断网'});await page.load();
    if(mode==='switched')h.switchPost();
    if(mode==='route')page.options.receipt='other-receipt';
    h.setProjectError(mode==='denied'?{code:403,message:'失去权限'}:null);await page.load();
    assert.equal(page.data.note,'',mode);assert.equal(page.data.photo,'',mode);
    assert.equal(h.calls.length,0,mode);
  }
});

test('同一原单待整改变待复验，原草稿仅供参考，不能作为销项意见',async()=>{
  const h=setup({legacy:true});const {page,calls}=h;await page.load();
  page.setData({note:'护栏已加固，申请复验'});
  h.setProjectError({code:503,message:'临时断网'});await page.load();
  h.setIssueState('REVIEW');h.setProjectError(null);await page.load();
  assert.equal(page.data.note,'');assert.equal(page.data.previousDraftNote,'护栏已加固，申请复验');
  assert.match(h.screen(),/上一办理草稿/);assert.match(h.screen(),/护栏已加固，申请复验/);
  await page.save(event({action:'pass'}));assert.equal(calls.length,0);
  page.setData({note:'已复测，确认通过'});await page.save(event({action:'pass'}));
  assert.equal(calls.length,1);assert.deepEqual(calls[0].cmd,{action:'pass',issueId:issue,note:'已复测，确认通过'});
  assert.equal(page.data.previousDraftNote,'');
});

test('项目经理可退回再提交，提交失败显示原因并保留说明，已销项及仅查询岗位无办理控件',async()=>{
  const h=setup({legacy:true,role:'project-manager',permissions:[]});
  h.setIssueState('REVIEW'); await h.page.load();
  assert.match(h.screen(),/复验通过并销项/); assert.doesNotMatch(h.screen(),/分派或调整/);
  h.setSaveError({code:503,message:'合成保存失败'});
  h.page.setData({note:'补齐现场复验说明'});
  await h.page.save(event({action:'return'}));
  assert.match(h.screen(),/合成保存失败/); assert.equal(h.page.data.note,'补齐现场复验说明');
  h.setSaveError(null); await h.page.save(event({action:'return'}));
  assert.equal(h.calls[0].headers['Idempotency-Key'],h.calls[1].headers['Idempotency-Key']);
  assert.equal(h.page.data.selected.state,'OPEN'); assert.match(h.screen(),/提交复验/);
  h.page.setData({note:'已重新核查'}); await h.page.save(event({action:'submit'}));
  h.page.setData({note:'符合要求'}); await h.page.save(event({action:'pass'}));
  assert.equal(h.page.data.selected.state,'CLOSED'); assert.equal(h.page.data.editable,false);
  assert.doesNotMatch(h.screen(),/分派或调整/);
  const read=setup({legacy:true,role:'boss',permissions:[]});
  read.setIssueState('REVIEW'); await read.page.load();
  assert.match(read.screen(),/当前岗位无权办理/); assert.doesNotMatch(read.screen(),/退回整改/);
});

test('岗位仅有地图能力时不误判工程权限，后端拒绝仍不能销项',async()=>{
  const h=setup({legacy:true,permissions:[]});
  h.setIssueState('REVIEW');
  await h.page.load();
  assert.ok(h.requests.includes(h.base+'/handlers'));
  assert.match(h.screen(),/复验通过并销项/);
  h.setHandlerError({code:403,message:'没有该操作权限'});
  await h.page.load();
  assert.equal(h.page.data.editable,false);
  assert.doesNotMatch(h.screen(),/复验通过并销项/);
  await h.page.save(event({action:'pass'}));
  assert.equal(h.calls.length,0);
});

test('整改读取失败不同时声称没有整改单，只有成功空响应才显示空态',async()=>{
  const h=setup();
  h.setProjectError({code:503,message:'项目暂时无法加载'});
  await h.page.load();
  assert.match(h.screen(),/项目暂时无法加载/);
  assert.doesNotMatch(h.screen(),/暂无现场整改单/);
  h.setProjectError(null);
  await h.page.load();
  assert.match(h.screen(),/暂无现场整改单/);
  assert.doesNotMatch(h.screen(),/项目暂时无法加载/);
});
