const navigate=options=>require('../../../utils/page-navigation').open(options.url);
const P=require('../../../utils/platform-engineering'); // 工程域 API 门（在线判定/列表/新建；本地回落已下线）
const Access=require('../../../utils/access'),Job=require('../../../utils/organization');
const pageSize=50;
const Hub=require('../project-home');
const createForm=()=>({contractId:'',name:'',customer:'',city:'',phone:'',floors:'',area:''});
const statuses={'在建':'IN_PROGRESS','待开工':'PENDING_START','待交付':'READY_DELIVER','已交付':'DELIVERED','已归档':'ARCHIVED','待接收':'PENDING_ACCEPT'};
const {routeValue}=require('../../../utils/view-container');
const scope=require('../workspace-scope');
const {canOpenMaterialPlan}=require('../material-flow/entry');
const materialProjectStatuses=['在建','待开工'];
const canPickMaterialProject=()=>P.online()&&canOpenMaterialPlan(require('../../../api/auth').currentApiPost());
const denied=e=>e?.postInvalid||[e?.code,e?.statusCode,e?.status].some(code=>[401,403,1103000002].includes(Number(code)));
// 同一次读取仅在各页前缀一致时替换当前视图。遇到重排、换服务版本，最多从头重试一次。
async function readWindow(status,keyword,last,prior,alive,invalidate){
 const read=(page,probe=false)=>P.api.projects.pageChunk(status,keyword,page,pageSize,'cards',probe);
 const valid=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
 if(prior.probe&&prior.revision){
  const check=await read(last,true);
  if(!alive())return;
  if(!Array.isArray(check)&&(!valid(check?.revision)||typeof check.hasMore!=='boolean'||!Array.isArray(check.items)||check.items.length))throw Error('项目版本校验失败，请刷新重试');
  if(check?.revision===prior.revision&&check.hasMore===prior.more)return {unchanged:true,rows:prior.rows,page:last,more:prior.more,revision:prior.revision};
  invalidate();
 }
 for(let attempt=0;attempt<2;attempt++){
  const append=prior.append&&!attempt;
  const rows=append?prior.rows.slice():[],seen=new Set(rows.map(row=>String(row.id)));
  let revision=append?prior.revision:'';
  for(let page=append?last:1;page<=last;page++){
   const result=await read(page);
   if(!alive())return;
   const legacy=Array.isArray(result),batch=legacy?result:result?.items;
   if(!Array.isArray(batch)||batch.length>pageSize||!legacy&&(!valid(result.revision)||typeof result.hasMore!=='boolean'
      ||result.hasMore&&batch.length!==pageSize))throw Error('项目列表不完整，请刷新重试');
   if(page>1&&(legacy?!!revision:!revision||result.previous!==revision))break;
   revision=legacy?'':result.revision;
   const before=rows.length;
   for(const row of batch)if(!seen.has(String(row.id))){seen.add(String(row.id));rows.push(row);}
   if(!legacy&&rows.length-before!==batch.length)break;
   const more=legacy?batch.length===pageSize&&rows.length>before:result.hasMore;
   if(!more||page===last)return {rows,page,more,revision};
  }
  invalidate();
 }
 throw Error('项目列表已变化，请刷新重试');
}
module.exports={
 data:{ allowed:false,canCreate:false,readOnly:true,hasMoreProjects:false,allCount:0,taskCount:0,moreSelected:false,platEng:false,projectRequestPending:false,navigationIndex:8,filter:'全部',keyword:'',destination:'',selectedLabel:'',mode:'',cards:[],visibleCards:[],expandedProjects:false,incoming:[],tasks:[],error:'',loading:true,filters:['全部','在建','待交付'],creating:false,createForm:createForm(),filingRows:[],filingSelected:null,filingMode:'',filingKeyword:'',busy:false},
 applyProjectEntry(o={}){
  const labels={prepare:'开工准备',schedule:'施工计划',documents:'项目资料',payments:'项目款项',site:'现场记录',inspection:'节点验收',materials:'材料','material-plan':'新建材料计划'};
  const destination=Object.prototype.hasOwnProperty.call(labels,o.destination) ? o.destination : '';
  const mode=o.mode==='tasks'||(o.mode==='filing'&&!destination)?o.mode:'';
  const requested=routeValue(o.filter);
  const filter=destination==='material-plan' ? (materialProjectStatuses.includes(requested)?requested:'在建')
    : requested||(destination==='prepare'?'待开工':'全部');
  this.setData({filter,destination,selectedLabel:labels[destination]||'',navigationIndex:destination==='materials'?9:8,mode});
 },
 showProjectList(){this.__disposed=false;this.__inactive=false;const identity=scope();if(this.__identity!==identity){this.__identity=identity;this.__projectReadError=null;this.__platRows=[];this.__projectStale=false;this.__projectRevision='';this.setData({cards:[],visibleCards:[],expandedProjects:false,incoming:[],tasks:[],creating:false,createForm:{name:'',customer:'',city:'',phone:'',floors:'',area:''},canCreate:false,readOnly:true,busy:false,error:'',loading:true});}this.refresh();
  if(this.data.creating&&this.data.filingMode==='loading'&&!this.__filingRequest)return this.searchFiling();
  },
 hideProjectList(){this.cancelProjectSearch();this.__inactive=true;this.__projectLoadGen=(this.__projectLoadGen||0)+1;this.__projectFlight=null;this.__filingRequest=null;this.setData({projectRequestPending:false});},
 disposeProjectList(){this.__disposed=true;this.hideProjectList();},
 markProjectInteraction(){this.__projectInteractionAt=Date.now();this.__projectInteractionToken=(this.__projectInteractionToken||0)+1;},
 refresh(){this.refreshOnline();}, // 本地快照分支已删除：无条件在线拉取，失败显示错误态
 cancelProjectSearch(){
  const pending=this.__projectSearch;
  if(!pending)return;
  clearTimeout(pending.timer);
  this.__projectSearch=null;
  this.__projectsVisited=false;
  pending.resolve();
 },
 restoreProjectExpansion(){
  if(this.__workspaceScroll?.[this.workspaceKey()]?.expanded)this.setData({expandedProjects:true});
 },
 changeProjectQuery(patch,debounce=false){
  this.syncWorkspaceScope();
  this.cancelProjectSearch();
  this.__projectsVisited=true;
  // Invalidate the previous read immediately, not at the end of the debounce window.
  this.__projectLoadGen=(this.__projectLoadGen||0)+1;
  this.__projectFlight=null;this.__projectReadError=null;
  this.setData({...patch,expandedProjects:false,projectRequestPending:true,error:'',hasMoreProjects:false,
    ...(this.data.cards.length?{cards:[],visibleCards:[]}:{}),
    moreSelected:!this.data.filters.includes(patch.filter||this.data.filter)});
  this.restoreProjectExpansion();
  this.restoreWorkspaceScroll();
  if(!debounce)return this.refreshOnline();
  const identity=scope();
  return new Promise(resolve=>{
   const job=this.__projectSearch={resolve};
   job.run=()=>{
    if(this.__projectSearch!==job)return;
    this.__projectSearch=null;
    if(!this.__workspaceVisible||this.data.workspaceView!=='projects'||identity!==scope()){
     this.__projectsVisited=false;
     this.syncWorkspaceScope();
     return resolve();
    }
    resolve(this.refreshOnline());
   };
   job.timer=setTimeout(job.run,250);
  });
 },
 search(e){
  this.markProjectInteraction();
  const keyword=e.detail.value;
  if(keyword===this.data.keyword)return;
  if(keyword.trim()===this.data.keyword.trim())return this.setData({keyword});
  return this.changeProjectQuery({keyword},true);
 },
 confirmProjectSearch(e){
  this.markProjectInteraction();
  if(e.detail.value.trim()!==this.data.keyword.trim())return this.changeProjectQuery({keyword:e.detail.value});
  const pending=this.__projectSearch;
  if(pending){clearTimeout(pending.timer);pending.run();}
 },
 clear(){return this.changeProjectQuery({keyword:''});},
 filter(e){
  const filter=e.currentTarget.dataset.value;
  if(this.data.destination==='material-plan'&&!materialProjectStatuses.includes(filter))return;
  if(filter!==this.data.filter||this.data.mode)return this.changeProjectQuery({filter,mode:''});
 },
 more(){const itemList=['待接收','待开工','已交付','已归档'];
  wx.showActionSheet({itemList,success:r=>this.changeProjectQuery({filter:itemList[r.tapIndex],mode:''})});},
 showProjects(){return this.changeProjectQuery({mode:'',filter:this.data.destination==='material-plan'?'在建':'全部',keyword:''});},
 applyProjectFilters(extra={},touch){
  const d=this.data, keyword=d.keyword.trim().toLowerCase();
  const cards=P.listCards(this.__platRows||[]).filter(c=>P.statusMatches(c.statusRaw||c.status,d.filter)
    &&(!keyword||[c.name,c.customer,c.city].some(value=>String(value||'').toLowerCase().includes(keyword))));
  const patch={...extra,allCount:(this.__platRows||[]).length,moreSelected:!d.filters.includes(d.filter)};
  // listCards projects flat primitive fields. A changed progress or status must still paint.
  const changed=cards.length!==d.cards.length||cards.some((card,i)=>Object.keys(card).some(k=>card[k]!==d.cards[i][k]));
  const visibleCards=d.expandedProjects?cards:cards.slice(0,1);
  if(changed)patch.cards=cards;
  if(changed||visibleCards.length!==d.visibleCards.length)patch.visibleCards=visibleCards;
  for(const key of Object.keys(patch))if(patch[key]===d[key])delete patch[key];
  if(Object.keys(patch).length)this.setData(patch);
  if(changed&&d.workspaceView==='projects'&&!d.creating&&touch===this.__scrollTouch)this.restoreWorkspaceScroll(true);
  return changed;
 },
 loadNextProjects(){this.markProjectInteraction();if(this.data.hasMoreProjects)return this.refreshOnline(true);},
 toggleProjects(){this.markProjectInteraction();this.setData({expandedProjects:!this.data.expandedProjects});this.applyProjectFilters();},
 open(e){
  if(this.__projectStale){if(!this.__projectFlight)return this.refresh();return;}
  const d=e.currentTarget.dataset;
  if(this.data.destination==='material-plan'){
   this.syncWorkspaceScope();
   if(this.data.destination!=='material-plan'||!canPickMaterialProject())return;
   const p=this.data.cards.find(card=>card.id===d.id&&materialProjectStatuses.includes(card.status)
     &&card.status===this.data.filter);
   if(p)navigate({url:Hub.url(String(p.id),'materials',{focus:'new-material-plan'})});
   return;
  }
  if(d.url){navigate({url:d.url});return;}const p=this.data.cards.find(p=>p.id===d.id);if(!p)return this.refresh();
  const view=({prepare:'opening',schedule:'project',documents:'documents',payments:'payments',site:'site',inspection:'inspection',node:'inspection',materials:'materials'})[d.view||this.data.destination]||'overview';
  navigate({url:'/pages/build/record/index?id='+encodeURIComponent(String(p.id))+'&view='+view});},
 returnToMaterials(){
  this.syncWorkspaceScope();
  if(!this.__workspaceVisible||this.data.destination!=='material-plan'||!this.data.workspaceEnabled)return;
  const previous=getCurrentPages().slice(-2,-1)[0], identity=scope();
  const fallback=()=>{
   if(this.__workspaceVisible&&this.data.destination==='material-plan'&&scope()===identity)
    return this.switchWorkspaceTab({key:'materials'});
  };
  if(previous?.data.workspaceView==='materials'&&previous.__workspaceScope===identity
     &&['pages/build/home/index','pages/build/projects/index'].includes(previous.route))
   return wx.navigateBack({delta:1,fail:fallback});
  return fallback();
 },
 openCreate(){
  if(!this.data.canCreate)return;
  this.__projectReadError=null;
  this.setData({creating:true,error:'',createForm:createForm(),filingMode:'loading',filingKeyword:'',filingRows:[],filingSelected:null});
  return this.searchFiling();
 },
 cancelCreate(){
  if(this.data.busy)return;
  const fromWorkbench=this.data.mode==='filing';
  this.__filingRequest=null;this.setData({mode:'',creating:false,error:'',filingRows:[],filingSelected:null});
  if(fromWorkbench&&getCurrentPages().length>1)wx.navigateBack({delta:1});
 },
 filingKeyword(e){
  if(!this.data.creating||this.data.busy||this.data.filingSelected)return;
  const filingKeyword=e.detail.value;
  if(filingKeyword.trim()===this.data.filingKeyword.trim())return this.setData({filingKeyword});
  // 即使用户将 A 改为 B 再改回 A，也不能复活第一次查询或选中旧结果。
  this.__filingRequest=null;
  this.setData({filingKeyword,filingMode:'idle',filingRows:[],error:''});
 },
 async searchFiling(e){
  if(!this.data.creating||this.data.busy||this.__filingConfirm||this.__disposed||this.__inactive)return;
  if(e?.type==='confirm'&&typeof e.detail?.value==='string')this.filingKeyword(e);
  const request={}, identity=scope(), {filingSelected:selected,createForm:form}=this.data;
  if(selected&&!selected.projectId&&(form.name||form.area||form.city!==(selected.city||'')||form.floors!=='')){
   const previous=this.__filingRequest;
   this.__filingConfirm=true;
   const confirmed=await new Promise(resolve=>wx.showModal({title:'重选合同？',content:'当前项目有未保存的内容，重选将清空这些填写。',confirmText:'继续重选',
    success:({confirm})=>resolve(confirm),fail:()=>resolve(false)}));
   this.__filingConfirm=false;
   if(!confirmed||previous!==this.__filingRequest||scope()!==identity||this.__inactive||this.__disposed
     ||this.data.busy||!this.data.creating||this.data.filingSelected?.contractId!==selected.contractId)return;
  }
  const keyword=this.data.filingKeyword.trim();
  this.__filingRequest=request;
  this.setData({filingMode:'loading',filingRows:[],filingSelected:null,createForm:createForm(),error:''});
  const visible=()=>this.__filingRequest===request&&this.data.creating&&!this.__inactive&&!this.__disposed
    &&scope()===identity&&this.data.filingKeyword.trim()===keyword;
  try {
   const rows=await require('../../../api/http').get('/franchise/engineering/projects/contract-filing/candidates',
    {keyword});
   if(!visible())return;
   if(!Array.isArray(rows))throw Error('未收到已签合同清单，请重新查询');
   this.setData({filingMode:'select',filingRows:rows});
  } catch(error) {
   if(!visible())return;
   if(denied(error)){this.clearWorkspaceAccess();return;}
   if(Number(error?.code)===404||Number(error?.statusCode)===404){this.setData({filingMode:'legacy'});return;}
   this.setData({filingMode:'error',error:P.errorText(error)});
  }
 },
 pickFilingContract(e){
  if(!this.data.creating||this.data.busy||this.data.filingMode!=='select'||this.data.filingSelected||this.__inactive||this.__disposed)return;
  const row=this.data.filingRows.find(item=>item.contractId===e.currentTarget.dataset.id);
  if(!row)return;
  this.setData({filingSelected:row,createForm:{...createForm(),contractId:row.contractId,city:row.city||''},error:''});
 },
 createInput(e){const d=e.currentTarget.dataset;this.setData({['createForm.'+d.key]:e.detail.value,error:''});},
 pickCreateFloors(e){const values=['','1','2','3','4','5'];this.setData({'createForm.floors':values[Number(e.detail.value)]||''});},
 submitCreate(){if(!P.online()){wx.showToast({title:'请先登录后端账号',icon:'none'});return;}return this.submitCreateOnline();},
 async checkContractFiling(navCtx, retainTransientError=false){
  if(!navCtx||(!['boss','owner'].includes(navCtx.role)&&!Job.has(navCtx.role,'engineer')))return false;
  const supported=await P.api.projects.supportsContractFiling().catch(e=>{
   const codes=[e?.code,e?.statusCode,e?.status].map(Number);
   if(e?.postInvalid||codes.some(code=>[401,1103000002].includes(code)))throw e;
   const rejected=codes.some(code=>[403,404].includes(code));
   if(retainTransientError&&!rejected&&(e?.retryable||codes.some(code=>code===-1||code===429||code>=500&&code<600))){
    throw new Error('暂时无法校验建档权限，请重试');
   }
   return false;
  });
  return supported===true;
 },
 canRefreshVisibleProjects(){
  const d=this.data;
  return this.__workspaceVisible&&d.workspaceView==='projects'&&!d.mode&&d.allowed&&!d.loading
    &&!d.creating&&!d.busy&&!this.__projectSearch;
 },
 async refreshOnline(next=false,quiet=false){ // API 态：工程列表在线（工程岗仅本人/财务线全量）；失败显示错误态，不回落本地演示数据
  this.syncWorkspaceScope?.();
  if(this.data.destination==='material-plan'&&!canPickMaterialProject()){
   this.setData({allowed:false,cards:[],visibleCards:[],loading:false,projectRequestPending:false,error:'请使用具备工程办理权限的岗位'});
   return;
  }
  if(quiet&&(!this.canRefreshVisibleProjects()||this.__projectFlight)||next&&this.__projectFlight&&!this.__projectFlight.quiet)return;
  const h=require('../../../api/http'),current=h.requestGuard('engineering-projects'),identity=scope();
  const loadGen=this.__projectLoadGen=(this.__projectLoadGen||0)+1;
  const alive=()=>current()&&loadGen===this.__projectLoadGen&&!this.__disposed&&!this.__inactive&&scope()===identity
    &&(!quiet||this.canRefreshVisibleProjects());
  this.__skipProjectTick=false;
  const flight={scope:identity,quiet,touch:this.__scrollTouch};this.__projectFlight=flight;if(!quiet)this.setData({projectRequestPending:true});
  try{
   const keyword=this.data.keyword.trim(),status=statuses[this.data.filter],query=JSON.stringify([status||'',keyword]);
   flight.query=query;
   // 失效属于已显示的列表，不属于某次请求。加载更多抢占静默刷新时，不能再试用旧前缀。
   const sameQuery=this.__projectQuery===query,append=next&&sameQuery&&!this.__projectStale;
   // Read only the saved filter's previous depth, including rows below
   // a page-end anchor so the native viewport cannot clamp the target.
   const resume=!sameQuery&&this.data.expandedProjects&&this.__workspaceScroll?.[this.workspaceKey()];
   const last=append?(this.__projectPage||1)+1:sameQuery?this.__projectPage||1:resume?.pages||1;
   const window=await readWindow(status,keyword,last,{
    append,rows:this.__platRows||[],probe:!append&&sameQuery&&!this.__projectStale&&this.data.allowed,revision:this.__projectRevision||'',more:this.data.hasMoreProjects
   },alive,()=>{this.__projectStale=true;});
   if(!alive()||!window)return;
   // 列表和合同建档共用错误条。只在相同任职、筛选重读成功后撤掉列表自己的提示。
   const priorError=this.__projectReadError;
   const recovered=priorError?.scope===identity&&priorError.query===query&&priorError.message===this.data.error;
   this.__projectReadError=null;
   if(quiet&&window.unchanged&&!recovered){this.__skipProjectTick=true;return;}
   const hasMoreProjects=window.more;
   this.__projectStale=false;this.__platRows=window.rows;this.__projectPage=window.page;this.__projectQuery=query;this.__projectRevision=window.revision;
   if(quiet){
    const moreChanged=hasMoreProjects!==this.data.hasMoreProjects;
    const changed=this.applyProjectFilters({hasMoreProjects,...(recovered?{error:''}:{})},flight.touch);
    this.__skipProjectTick=!changed&&!moreChanged;
    return;
   }
   const a=Access.context();
   // 页头只读导航字段：后端任职 → apiContext → navigation（utils/workbench-nav 同款用法）
   const post=(()=>{try{return P.online()?require('../../../api/auth').currentApiPost():null;}catch(e){return null;}})();
   const navCtx=post?Job.apiContext(post):null;
   const readOnly=navCtx?['boss','owner'].includes(navCtx.role):Access.isBoss(a);
   const tabKey=readOnly?'owner-engineering':this.data.destination==='materials'?'materials':'projects';
   const navigationIndex=((navCtx&&Job.roles[navCtx.role]?Job.navigation(navCtx):Job.navigation(a)).tabs.find(tab=>tab.key===tabKey)?.index)??8;
   this.applyProjectFilters({hasMoreProjects,allowed:true,readOnly,...(this.data.workspaceEnabled?{}:{navigationIndex}),incoming:[],tasks:[],taskCount:0,error:'',loading:false,platEng:true},flight.touch);
   const canCreate=this.data.destination==='material-plan'?false:await this.checkContractFiling(navCtx,this.data.mode==='filing'&&!this.data.creating);
   if(!alive())return;
   this.setData({canCreate});
   if(this.data.mode==='filing'&&!this.data.creating){
    if(canCreate)return this.openCreate();
    this.setData({mode:'',error:'当前工作身份无法按合同建档'});
   }
  }catch(e){
   if(!h.token()&&this.__workspaceScope===identity&&loadGen===this.__projectLoadGen&&!this.__disposed){this.syncWorkspaceScope();return;}
   if(!alive())return;
   const msg=P.errorText(e&&e.data?e.data:e);
   const unauthorized=denied(e);
   if(this.__projectStale&&!unauthorized){
    // 已明确旧列表过期（例如项目被移交），失败不可继续展示旧岗位数据。
    this.__platRows=[];this.__projectStale=false;this.__projectRevision='';this.__projectQuery='';this.__projectPage=0;
    this.__projectReadError={scope:identity,query:flight.query,message:msg};
    this.applyProjectFilters({hasMoreProjects:false,error:msg,loading:false},flight.touch);return;
   }
   if(quiet&&!unauthorized)return;
   this.__projectReadError=null;
   if(!unauthorized&&(next||this.data.allowed)){this.setData({error:msg,loading:false});return;}
   if(unauthorized){this.clearWorkspaceAccess();this.setData({error:msg});return;}
   this.__platRows=[];
   this.__projectPage=0;this.__projectQuery='';
   this.setData({error:msg,cards:[],visibleCards:[],incoming:[],tasks:[],allCount:0,hasMoreProjects:false,taskCount:0,loading:false});
   wx.showToast({title:msg,icon:'none'});
  }finally{
   if(this.__projectFlight===flight){
    if(this.__projectStale)this.__projectsVisited=false;
    this.__projectFlight=null;
    if(!quiet&&!this.__disposed&&scope()===identity)this.setData({projectRequestPending:false});
   }
  }
 },
 async submitCreateOnline(){ // API 态新建（查重 1_115_000_008 → 文案提示）
  if(this.data.busy||!this.data.creating)return;
  if(!this.data.canCreate){this.setData({error:'当前无法使用合同建档，请刷新后重试'});return;}
  const h=require('../../../api/http'),current=h.sessionGuard(),identity=scope(),accessGen=this.__workspaceAccessGen||0;
  const alive=()=>current()&&!this.__disposed&&scope()===identity&&accessGen===(this.__workspaceAccessGen||0);
  this.setData({busy:true});
  try{
   const f=this.data.createForm, selected=this.data.filingSelected;
   if(this.data.filingMode==='select'&&!selected)return this.setData({busy:false,error:'请先选择已签合同'});
   if(['idle','loading','error'].includes(this.data.filingMode))return this.setData({busy:false,error:'请先查询已签合同'});
   if(!['1','2','3','4','5'].includes(String(f.floors))){this.setData({busy:false,error:'请选择建筑层数，不能用默认值代替'});return;}
   const fields={name:f.name,city:f.city,floors:Number(f.floors),area:f.area?Number(f.area):undefined};
   const body=f.contractId?{...fields,contractId:f.contractId}:{...fields,customer:f.customer,phone:f.phone||undefined};
   const fingerprint=JSON.stringify(body);
   if(this.__filingCommand?.fingerprint!==fingerprint||this.__filingCommand?.identity!==identity) {
    this.__filingCommand={fingerprint,identity,key:'eng-file-'+Date.now()+'-'+Math.random().toString(36).slice(2)};
   }
   const created=selected?.projectId
    ? await P.api.projects.get(selected.projectId)
    : await P.api.projects.create(body,this.__filingCommand.key);
   if(!alive())return;
   if(!created||!created.id)throw Error('未收到工程编号，请刷新项目列表核对');
   if(selected?.projectId&&(String(created.id)!==selected.projectId||String(created.saleContractId)!==selected.contractId)) {
    throw Error('原工程合同关联已变化，请重新查询');
   }
   this.__filingCommand=null;
   this.setData({mode:'',creating:false,busy:false,filingRows:[],filingSelected:null});
   if(!this.__inactive)wx.showToast({title:created.reused||selected?.projectId?'已打开原工程':'项目已创建',icon:'success'});
   // A completed background submission must not pull the user away from another workspace tab.
   if(!this.__inactive&&this.data.workspaceView==='projects'&&!this.data.destination)navigate({url:Hub.url(String(created.id),created.status&&created.status!=='PENDING_START'?'overview':'opening',
     {focus:created.preparedAt?'start':''})});
   else{this.__homeVisited=false;this.__projectsVisited=false;}
  }catch(e){if(!alive())return;if(denied(e))this.clearWorkspaceAccess();this.setData({busy:false,error:P.errorText(e.data||e)});}
 },
 home(){if(!this.switchWorkspaceTab({key:'engineering',index:2}))require('../../../utils/page-navigation').home();}
};
