const pendingCollectionNotice='本期余款已申报，待财务核实。';
const PlanTemplate=require('../../../utils/engineering-plan-template'),X=require('../../../utils/access'),O=require('../../../utils/organization'),Files=require('../../../utils/sample-files'),SI=require('../schedule-import');
const Hub=require('../project-home');
const Payments=require('../payment-plan');
const MaterialFlow=require('../material-flow/entry');
const P=require('../../../utils/platform-engineering'); // 工程域纯函数+在线编排（阶段 2）
const EH=require('../external-handover');
const Nav=require('../../../utils/page-navigation');
const ManagerTransfer=require('./manager-transfer');
const Delay=require('./delay');
const Reschedule=require('./reschedule-preview');
const StartRecord=require('./start-record');
const SiteRecord=require('./site-record');
const Closeout=require('./closeout');
const {makeFormHandlers}=require('../../../utils/view-container');
const {localDate}=require('../../../utils/account');
const baseHandlers=makeFormHandlers();
// Reopening this page in the same login and post must not turn an uncertain cost into a new command.
let expenseScope;
function currentExpenseScope(http) {
 const identity=String(http.currentPostId())+':'+http.sessionGeneration();
 if(expenseScope?.identity!==identity)expenseScope={identity,tickets:new Map()};
 return expenseScope;
}
// Reusing an otherwise readable project in another appointment is not the original metric handoff.
function sameMetricOrigin(entry,http,post){
 if(entry?.metricOriginal!=='1')return true;
 const selected=http.currentPostId();
 return !!entry.metricStoreId&&!!entry.metricPostId&&post?.orgType==='store'
  &&['engineer','project-manager'].includes(post.roleCode)
  &&String(post.orgId)===entry.metricStoreId&&String(post.postId)===entry.metricPostId
  &&(!selected||String(selected)===entry.metricPostId);
}
const expenseLabel=form=>String(form.expenseName||'费用')+' · '+String(form.expenseAmount||'')+'元';
const materialAreaOptions=['基础','地下室','主体一层','主体二层','主体三层','屋面','外墙','内墙','地面','楼梯','阳台','厨卫','门窗','给排水','电气','室外'];
const materialUnits=['包','袋','件','个','块','片','根','张','卷','套','箱','桶','米','平方米','立方米','千克','吨','升','自定义单位'];
const titles={cameras:'工地实景',delay:'进度偏差处理',overview:'工程项目',prepare:'开工准备',start:'正式开工记录',collection:'工程收款',project:'项目与施工计划',materials:'材料计划',material:'材料计划详情',node:'施工节点记录',funding:'节点资金计划',payments:'项目款项',expenses:'项目费用',documents:'项目资料',closure:'交付、结算与归档'};
const field=(key,label,type='text')=>({key,label,type});
function planDateError(node){
 if(node.status==='已完成'||(!node.start&&!node.end))return '';
 if(!node.start||!node.end)return '请补齐开始日期和结束日期';
 if(node.end<node.start)return '结束日期 '+node.end+' 早于开始日期 '+node.start;
 if(node.milestone==='start'&&node.start!==node.end)return '计划开工的开始和结束日期须为同一天';
 return '';
}
function planSummary(nodes){
 const active=nodes.map((node,index)=>({node,index})).filter(row=>row.node.active!==false);
 const starts=active.filter(row=>row.node.milestone==='start');
 const planStartIndex=starts.length===1?starts[0].index:-1;
 const other=active.filter(row=>row.index!==planStartIndex);
 return {
  planStartIndex,planTotal:active.length,planPreviewLast:other[2]?.index??nodes.length-1,
  planHasMore:other.length>3,planScheduled:active.filter(({node})=>node.start&&node.end&&!planDateError(node)).length
 };
}
Page({
 ...baseHandlers,
 ...ManagerTransfer.handlers,
 // M07-T02：在线 prepare 三期金额输入即校验（四项金额齐后 Σ≠总额即时报差额；无保存入口也保持口径提示可达——R2 P2）
 input(e){if(this.data.busy||(this.data.view==='start'&&this.data.startSaveState)||(this.data.view==='delay'&&Delay.held(this))||this.data.paymentUncertain||this.__expenseSave)return;baseHandlers.input.call(this,e);
  const key=e.currentTarget.dataset.key;
  if(key==='note'||key==='workers'){
   const draft=this.openingPrepareDraft(true);
   if(draft){
    if(key==='workers'&&Payments.sameCrew(e.detail.value,this.data.form.workersAtLoad))delete draft.fields.workers;
    else draft.fields[key]=e.detail.value;
   }
  }
  if(this.data.view==='prepare'&&this.data.platEng&&!this.data.paymentPlan&&['total','signAfter','baseDone','capDone'].every(k=>String(this.data.form[k]==null?'':this.data.form[k]).trim()!=='')){const err=P.threeStageSumError(this.data.form);if(err)this.setData({error:err.msg});}},
 data:{view:'overview',title:'工程项目',startSaveState:'',startCanRetry:false,siteSaveState:'',siteCanRetry:false,p:null,form:{},fields:[],actions:[],pending:[],waiting:[],plans:[],delayOwnerIndex:0,supplyIndex:0,qualityIndex:0,purposeIndex:0,collectionMethodIndex:0,error:'',busy:false,showPlan:false,expanded:{},inspectionHistoryId:'',planEditorId:'',samplePreview:null,expenseMode:'register',expenseSaveState:'',expenseSaveLabel:'',externalHandoverUrl:'',externalHandoverVersion:0,materialAreaOptions,materialUnits},
 onLoad(o={}){
  // Released clients do not recognize collection-resubmit and fall back to project overview, never normal declaration.
  if(o.view==='collection-resubmit')o={...o,view:'collection',returnDeclarationId:o.returnDeclarationId||''};
  this.entry=o;
  this.nodeFocus=o.focus||(o.view==='site'?'record':o.view==='inspection'?'inspection':'');
  this.__writeTarget=null;
  this.installmentId=o.installmentId||'';
  this.id=o.id||o.projectId||'';
  if(this.id&&!/^[1-9]\d*$/.test(this.id))this.id='';
  this.planId=o.planId||'';this.homeSupply=o.homeSupply||'';this.nodeId=o.nodeId||'';this.stage=String(o.stage||'');
  this.filter=o.filter||'';this.tag=o.tag||'';
  const target=Hub.view(o);
  const missingKind=o.view==='material'&&target==='materials'?'material':o.view==='collection'&&target==='payments'?'installment':'';
  const notice=Object.prototype.hasOwnProperty.call(Hub.notices,o.notice)?o.notice:missingKind;
  const view=Object.prototype.hasOwnProperty.call(titles,target)?target:'overview';
  const opening=['prepare','start'].includes(view);
  this.setData({view,opening,missingProject:!this.id,hub:null,
    showPlan:view==='prepare',
    title:opening?'开工办理':view==='node'&&this.nodeFocus ? (this.nodeFocus==='inspection'?'验收记录':'施工记录') : titles[view],
    siteExpanded:{},sitePhotoIndex:null,sitePhotoZoomed:false,
    routeNotice:Hub.notices[notice]||'',projectHomeUrl:Hub.url(this.id,'overview',{tag:o.tag,filter:o.filter})});
 },
 hasWorkspaceSubpage(){return this.data.view==='overview';},
 onShow(){this.__disposed=false;this.__inactive=false;this.__previewClosed=false;const h=require('../../../api/http'),identity=String(h.currentPostId())+':'+h.sessionGeneration();MaterialFlow.materialTickets(this.recordScope());if(this.__identity!==identity||this.__recordScope!==this.recordScope()){this.__recordScope=this.recordScope();this.__accessEpoch=(this.__accessEpoch||0)+1;this.__externalPreview=null;this.__openingPrepareDraft=null;this.__toggledSiteDraft=null;this.__identity=identity;this.__materialJournals=null;this.initialized=false;this.__idemKeys={};ManagerTransfer.clear(this);this.detachExpense();currentExpenseScope(h);this.__paymentPending=null;this.__paymentRead=0;this.setData({hub:null,reschedulePreview:null,rescheduleNodes:[],closure:null,closureHistory:null,closureOpen:'',engineeringTabs:false,playbackUrl:'',playingCameraId:'',cameras:[],cameraFormOpen:false,expanded:{},siteExpanded:{},sitePhotoIndex:null,sitePhotoZoomed:false,inspectionHistoryId:'',planEditorId:'',startSaveState:'',startCanRetry:false,siteSaveState:'',siteCanRetry:false,p:null,form:{},fields:[],actions:[],canTransferManager:false,materialPlanPending:'',materialPlanPendingNodeId:'',materialPlanPendingNodeName:'',materialPlanReview:[],canStartMaterialPlan:false,materialPlanReceiptUrl:'',paymentPlan:null,paymentNotice:'',paymentUncertain:false,paymentConflict:false,expenseSaveState:'',expenseSaveLabel:'',docs:[],fileNames:{},materialsView:null,samplePreview:null,externalHandoverUrl:'',externalHandoverVersion:0,busy:false,error:''});}if(this.id){this.restoreExpense();if(!this.showExpenseResult())this.refresh();}
  },
 openReschedule(){Reschedule.open(this);},
 closeReschedule(){Reschedule.clear(this);},
 pickRescheduleNode(e){Reschedule.change(this,e,'index');},
 pickRescheduleDate(e){Reschedule.change(this,e,'date');},
 previewReschedule(){return Reschedule.read(this);},
 recordScope(){
  const h=require('../../../api/http'),post=h.token()?require('../../../api/auth').currentApiPost():null;
  return JSON.stringify([h.sessionGeneration(),h.currentUserId?.(),h.tenantId?.(),post?.postId,post?.userId,post?.orgId,post?.tenantId,post?.roleCode,post?.orgType,post?.permissions]);
 },
 refresh(reset=false){if(!this.id)return;if(P.online())return this.refreshOnline(reset);this.setData({p:null,error:'请先登录后端账号'});}, // 本地数据分支已下线：在线走 API，离线只留登录提示与空态
 togglePlan(){this.setData({showPlan:!this.data.showPlan});},
 switchOpening(e){
  const view=e.currentTarget.dataset.view;
  if(!['prepare','start'].includes(view)||view===this.data.view||!this.data.opening||this.data.busy
     ||this.data.paymentUncertain||this.__paymentPending||this.data.startSaveState)return;
  return this.showOpening(view);
 },
 openOpeningInstallment(e){
  if(!this.data.opening||this.data.busy||this.data.paymentUncertain||this.__paymentPending||this.data.startSaveState)return;
  const key=e.currentTarget.dataset.key;
  const original=this.data.openingFunds?.find(row=>row.key===key&&row.url);
  const period=original&&this.data.installments.find(row=>row.key===key&&row.url===original.url);
  if(period)return this.showOpening('collection',period);
 },
 showOpening(view,period){
  this.stage=period?.key||'';
  this.installmentId=period?.stageId||'';
  this.initialized=false;
  this.__writeTarget=null;
  this.__fileSelectionGeneration=(this.__fileSelectionGeneration||0)+1;
  this.setData({view,showPlan:view==='prepare',planEditorId:'',form:{},fields:[],actions:[],fileNames:{},
   busy:false,error:'',paymentConflict:false,startReadiness:null});
  wx.pageScrollTo?.({scrollTop:0,duration:0});
  return this.refreshOnline(true);
 },
 openingPrepareDraft(create=false){
  const scope=this.recordScope(),project=String(this.id);
  let draft=this.__openingPrepareDraft;
  if(draft&&(draft.scope!==scope||draft.project!==project))draft=this.__openingPrepareDraft=null;
  if(!create)return draft;
  if(!this.data.opening||this.data.view!=='prepare'||scope!==this.__recordScope
     ||String(this.data.p?.id)!==project||!this.data.actions.some(row=>row.action==='prepare'))return;
  if(!draft)draft=this.__openingPrepareDraft={scope,project,fields:{},dates:new Map()};
  return draft;
 },
 restoreOpeningPrepareDraft(data){
  const draft=this.openingPrepareDraft();
  if(!this.data.opening||!draft||!data.actions.some(row=>row.action==='prepare'))return;
  // 试填后撤回或别处已保存同一个值时，草稿不应在下一次刷新覆盖更新的班组。
  if(Payments.sameCrew(draft.fields.workers,data.form.workersAtLoad))delete draft.fields.workers;
  for(const field of data.fields){
   if(Object.prototype.hasOwnProperty.call(draft.fields,field.key))data.form[field.key]=draft.fields[field.key];
  }
  if(draft.dates.size)data.form.constructionPlanToken=draft.token;
  data.form.nodes=(data.form.nodes||[]).map(node=>{
   const dates=draft.dates.get(String(node.id));
   return dates&&node.active!==false&&node.status!=='已完成'?{...node,...dates}:node;
  });
 },
 clearOpeningPrepareDraft(){this.__openingPrepareDraft=null;},
 afterPreparationSaved(){
  this.clearOpeningPrepareDraft();
  if(this.data.opening&&this.data.view==='prepare')return this.showOpening('start');
  return this.refreshOnline(true);
 },
 toggleCloseout(e){
  const key=e.currentTarget.dataset.step;
  if(this.data.busy||this.__closeoutConfirm||!this.data.closure?.steps.some(step=>step.key===key&&!step.locked))return;
  this.setData({closureOpen:this.data.closureOpen===key?'':key});
 },
 async readCloseoutHistory(){
  const history=this.data.closureHistory;
  if(this.data.view!=='closure'||!this.data.p?.archived||this.__inactive||this.__disposed||history?.loading)return;
  if(history?.rows){
   this.setData({'closureHistory.open':!history.open});
   return;
  }
  const scope=this.recordScope(),id=this.id,epoch=this.__accessEpoch;
  if(scope!==this.__recordScope||String(this.data.p.id)!==String(id))return;
  const alive=()=>!this.__disposed&&this.id===id&&this.recordScope()===scope&&this.__accessEpoch===epoch;
  this.setData({closureHistory:{loading:true,open:true,error:'',rows:null}});
  try{
   const rows=await require('../../../api/franchise/engineering').plan.history(id);
   if(alive())this.setData({closureHistory:{loading:false,open:true,error:'',rows:Closeout.history(rows)}});
  }catch(error){
   if(alive())this.setData({closureHistory:{loading:false,open:true,error:P.errorText(error),rows:null}});
  }
 },
 confirmCloseout(e){
  const control=e.currentTarget.dataset, action=control.action, form={...this.data.form};
  if(this.data.closureOpen!==this.data.closure?.stage||this.data.busy||this.__closeoutConfirm
    ||!this.acceptsWrite(action,form,null,control))return;
  const error=Closeout.validate(action,form,this.data.p,require('../../../utils/account').localDate());
  if(error)return this.fail(error);
  const target=this.__writeTarget;
  this.__closeoutConfirm=true;
  wx.showModal({
   title:this.data.actions[0].label,
   content:action==='archive'?'确认后按档案查阅项目资料和办理记录。':'请核对本次记录后确认。',
   success:({confirm})=>{
    this.__closeoutConfirm=false;
    if(confirm&&this.__writeTarget===target&&P.idemFingerprint(action,form)===P.idemFingerprint(action,this.data.form)){
     return this.performOnline(action,form,null,control);
    }
   },
   fail:()=>{this.__closeoutConfirm=false;}
  });
 },
 jumpToTerms(){
  if(this.data.canTerms&&this.data.view==='material'){
   const status=wx.getWindowInfo?.().statusBarHeight||24;
   wx.pageScrollTo({selector:'#material-terms',offsetTop:-status-60,duration:180});
  }
 },
 toggleSection(e){const key=e.currentTarget.dataset.section;if(!['plan','progress','events','arrivals','collections','declarations','dunning','followups','site','inspections','nodeProgress','delay','expenses','adjust','terms','nodeEdit','help','materialAreas'].includes(key))return;this.setData({['expanded.'+key]:!this.data.expanded[key]});},
 togglePlanNode(e){const id=String(e.currentTarget.dataset.id);this.setData({planEditorId:this.data.planEditorId===id?'':id});},
 renamePlanNode(e){
  const {index}=e.currentTarget.dataset;
  const {view,form,planEditable,busy,paymentUncertain}=this.data;
  const node=form.nodes?.[index];
  if(view!=='project'||!planEditable||busy||paymentUncertain||!node||node.milestone==='start'||node.status==='已完成')return;
  const epoch=this.__accessEpoch;
  wx.showModal({title:'修改节点名称',editable:true,content:node.name,placeholderText:'输入节点名称',
   success:({confirm,content})=>{
    const value=content?.trim();
    if(!confirm||!value||this.__disposed||this.__accessEpoch!==epoch||this.data.view!=='project'||this.data.form.nodes?.[index]?.id!==node.id)return;
    this.nodeInput({currentTarget:{dataset:{index,key:'name'}},detail:{value}});
   }
  });
 },
 toggle(e){const key=e.currentTarget.dataset.key;this.setData({['form.'+key]:!this.data.form[key]});},
 termsJournal(planId=this.data.form.planId){
  return this.__materialJournals?.get(JSON.stringify([this.recordScope(),String(this.id),planId,'material-terms']));
 },
 reconcileMaterialRows(form){
  // The page may have been hidden when the response was lost. A subsequent payment can lock
  // editing, but same-actor receipt lookup must remain available without a second order.
  const terms=this.termsJournal(form.planId);
  const adjust=this.__materialJournals?.get(JSON.stringify([this.recordScope(),String(this.id),form.planId,'material-adjust']));
  form.termsPending=!!terms&&Array.from(terms.values()).some(row=>row.unknown);
  for(const line of form.lines||[]){
   line.termsResult=this.materialRowResult(terms?.get(String(line.supplyId)),true);
   line.adjustResult=this.materialRowResult(adjust?.get(String(line.id)),false);
  }
 },
 materialRowResult(mark,terms){
  if(!mark)return '';
  if(mark.saved)return '已保存，不重复提交';
  if(mark.unknown)return terms?'回执待核，请核对上次提交':'回执待核，请原样重试';
  return '未保存，修正后重试';
 },
 async verifyTermsReceipt(){
  const journal=this.termsJournal(),scope=this.recordScope();
  if(this.data.busy||!journal||this.__inactive||this.__disposed)return;
  const alive=()=>!this.__disposed&&!this.__inactive&&this.recordScope()===scope&&this.termsJournal()===journal;
  this.setData({busy:true,error:''});
  try{
   const result=await P.lookupTermsReceipt(journal);
   if(alive())this.applyTermsReceipt(result.supplyId);
  }catch(err){
   if(alive())this.setData({error:err?.msg||'原回执仍待核，请稍后重试',
    'form.termsPending':Array.from(journal.values()).some(row=>row.unknown)});
  }finally{if(alive())this.setData({busy:false});}
 },
 applyTermsReceipt(supplyId){
  const i=this.data.form.lines.findIndex(line=>String(line.supplyId)===supplyId);
  const patch={'form.termsPending':false,error:'上次采购金额已保存，未提交本次修改'};
  if(i>=0)patch['form.lines['+i+'].termsResult']='已保存，不重复提交';
  this.setData(patch);
 },
 editVerifiedTerms(e){
  const i=e.currentTarget.dataset.index,line=this.data.form.lines?.[i],journal=this.termsJournal();
  if(this.data.busy||!line||line.termsLocked||!journal?.get(String(line.supplyId))?.saved)return;
  journal.delete(String(line.supplyId));
  for(const id of Object.keys(this.__idemKeys||{}))if(id.startsWith('material-terms'))delete this.__idemKeys[id];
  this.setData({['form.lines['+i+'].termsResult']:'',['form.lines['+i+'].reviewQuantity']:!!line.termsVersion,
   ['form.lines['+i+'].previousQuantity']:line.previousQuantity??line.quantity,error:''});
  return this.refreshOnline(false);
 },
 reviewMaterialQuantity(e){
  const {index,version}=e.currentTarget.dataset,line=this.data.form.lines?.[index];
  if(this.data.busy||!line?.reviewQuantity||!version||version!==line.termsVersion||line.termsLocked)return;
  this.setData({['form.lines['+index+'].reviewQuantity']:false,['form.lines['+index+'].previousQuantity']:null,error:''});
 },
 lineInput(e){
  if(this.data.busy)return;
  const d=e.currentTarget.dataset;
  this.setData({['form.lines['+d.index+'].'+d.key]:e.detail.value,error:'',
   ...(this.data.materialLineIssue?.index===Number(d.index)?{materialLineIssue:null}:{})});
 },
  clearMaterialDate(e){
   if(this.data.busy)return;
   const index=e.currentTarget.dataset.index;
   this.setData(index==null?{'form.materialFollowupDate':''}:{['form.lines['+index+'].expectedArrivalDate']:''});
  },
 nodeInput(e){
   const {busy,paymentUncertain,own,p,form}=this.data;
   const {index,key}=e.currentTarget.dataset;
   const node=form.nodes?.[index];
   if(busy||paymentUncertain||!own||p?.delivery||p?.archived||!node||node.status==='已完成')return;
   const prefix='form.nodes['+index+'].';
   const patch={[prefix+key]:e.detail.value,error:''};
   if(key==='start'&&node.milestone==='start')patch[prefix+'end']=e.detail.value;
   if(key==='start'||key==='end'){
    const draft=this.openingPrepareDraft(true);
    if(draft){
     const id=String(node.id),dates={...draft.dates.get(id),[key]:e.detail.value};
     if(key==='start'&&node.milestone==='start')dates.end=e.detail.value;
     if(!draft.dates.size)draft.token=form.constructionPlanToken;
     draft.dates.set(id,dates);
    }
   }
   if(this.data.view==='project'){
    const nodes=form.nodes.slice();
    nodes[index]={...node,[key]:e.detail.value};
    if(key==='start'&&node.milestone==='start')nodes[index].end=e.detail.value;
    patch.planScheduled=planSummary(nodes).planScheduled;
    if(key==='start'||key==='end'){
     const message=planDateError(nodes[index]);
     patch.planDateIssue=message?{id:node.id,message}:null;
    }
   }
   this.setData(patch);
 },
 pickEngineer(e){const s=this.data.engineers[Number(e.detail.value)];if(s)this.setData({'form.engineerId':s.id,engineerIndex:Number(e.detail.value)});},
 pickNode(e){if(this.nodeId||this.data.routeNotice)return;const nodeIndex=Number(e.detail.value),n=(this.data.materialNodes||this.data.p.plan.nodes)[nodeIndex];if(n)this.setData({'form.nodeId':n.id,nodeIndex});},
  toggleSiteEntry(){
   if(this.data.nodeScreen!=='site'||this.data.busy||this.data.siteCanRetry||(!this.data.siteEntry&&!this.data.canAddSite))return;
   if(this.__recordScope!==this.recordScope())return this.onShow();
   if(this.data.siteEntry&&this.data.own&&!this.data.siteSaveState){
     const {date,note,file,files,siteNodeId}=this.data.form;
     this.__toggledSiteDraft={scope:this.recordScope(),project:this.id,node:this.data.node?.id,form:{date,note,file,files,siteNodeId}};
   }
   this.nodeFocus=this.data.siteEntry?'site':'record';
   this.__fileSelectionGeneration=(this.__fileSelectionGeneration||0)+1;
   wx.pageScrollTo?.({scrollTop:0,duration:0});
   return this.refreshOnline(false);
  },
  pickSiteNode(e){
    const option=this.data.siteNodeOptions?.[Number(e.detail.value)];
    if(option&&this.data.siteEntry&&!this.data.busy&&!this.data.siteSaveState){
      this.setData({'form.siteNodeId':option.id,siteNodeIndex:Number(e.detail.value),error:''});
    }
  },
  toggleSiteRecord(e){
    const id=String(e.currentTarget.dataset.id);
    const row=this.data.constructionRecords?.find(item=>item.id===id);
    if(!row||this.data.nodeScreen!=='site'||this.__inactive||this.__disposed)return;
    const open=!this.data.siteExpanded?.[id];
    this.setData({['siteExpanded.'+id]:open});
    if(open)this.loadSitePhotos(row.files);
  },
  openSitePhoto(e){
    const index=Number(e.currentTarget.dataset.index);
    if(this.data.siteEntry&&!this.data.busy&&this.data.form.files?.[index]){
      this.setData({sitePhotoIndex:index,sitePhotoZoomed:false});
    }
  },
  slideSitePhoto(e){this.setData({sitePhotoIndex:e.detail.current,sitePhotoZoomed:false});},
  scaleSitePhoto(e){
    const zoomed=e.detail.scale>1.01;
    if(Number(e.currentTarget.dataset.index)===this.data.sitePhotoIndex&&zoomed!==this.data.sitePhotoZoomed){
      this.setData({sitePhotoZoomed:zoomed});
    }
  },
  closeSitePhoto(){this.setData({sitePhotoIndex:null,sitePhotoZoomed:false});},
  deleteSitePhoto(){
    const index=this.data.sitePhotoIndex,files=this.data.form.files||[],photo=files[index];
    if(this.data.busy||!this.data.siteEntry||!photo)return;
    const alive=this.fileSelectionGuard();
    wx.showModal({title:'删除此照片？',confirmText:'删除',confirmColor:'#b3402a',success:result=>{
      if(!result.confirm||!alive()||this.data.busy||!this.data.siteEntry||this.data.form.files?.[index]?.path!==photo.path)return;
      const remaining=this.data.form.files.filter((_,position)=>position!==index);
      this.setNodeEvidence(remaining,{sitePhotoIndex:remaining.length?Math.min(index,remaining.length-1):null,sitePhotoZoomed:false});
    }});
  },
  toggleMaterialPlan(){
   if(this.data.view!=='materials'||!this.data.canAddMaterial||this.data.busy)return;
   if(this.__recordScope!==this.recordScope())return this.onShow();
   if(!this.data.expanded.materialPlan&&!this.data.canStartMaterialPlan)return this.showMaterialPending();
   const candidates=this.data.materialNodes||[];
   const tickets=MaterialFlow.materialTickets(this.recordScope());
   const next=candidates.findIndex(node=>(!this.nodeId||this.nodeId===node.id)&&!tickets.has(MaterialFlow.materialTicketKey(this.id,node.id)));
   if(!this.data.expanded.materialPlan&&next>=0&&tickets.has(MaterialFlow.materialTicketKey(this.id,this.data.form.nodeId))){
    this.setData({'form.nodeId':candidates[next].id,nodeIndex:next});
   }
   this.__materialPlanReceipt=null;
   this.setData({materialPlanReceiptUrl:''});
   this.__fileSelectionGeneration=(this.__fileSelectionGeneration||0)+1;
   this.setData({'expanded.materialPlan':!this.data.expanded.materialPlan,error:''},()=>wx.pageScrollTo?.({scrollTop:0,duration:0}));
  },
  pickMaterialAreas(e){
   if(this.data.busy)return;
   const selected=e.detail.value;
   this.setData({'form.usageAreas':selected,
     'form.usageAreaChecked':Object.fromEntries(selected.map(area=>[area,true])),error:''});
  },
  pickMaterialUnit(e){
   if(this.data.busy)return;
   const index=e.currentTarget.dataset.index;
   const line=this.data.form.lines?.[index], unitIndex=Number(e.detail.value), choice=materialUnits[unitIndex];
   if(!line||!choice)return;
   const customUnit=choice==='自定义单位';
   const unit=customUnit?(line.customUnit?line.unit:''):choice;
   this.setData({['form.lines['+index+']']:{...line,unit,unitIndex,customUnit},materialLineIssue:null,error:''});
  },
 pickTemplate(e){const i=Number(e.detail.value);if(this.data.templates[i])this.setData({templateIndex:i,selectedTemplateId:this.data.templates[i].id});},
 applyTemplate(e){try{const nodes=PlanTemplate.applyTemplate(this.data.p,this.data.templates[this.data.templateIndex]);this.setData({'form.nodes':nodes,error:''});wx.showToast({title:'已恢复标准节点清单，请逐项填写日期',icon:'none',duration:2500});}catch(err){this.fail(err.message);}},
 importPlan(){
  const project=this.data.view==='project',current=this.fileSelectionGuard();
  const canImport=()=>current()&&!this.data.busy&&(!project||this.data.planEditable);
  if(!canImport())return;
  if(typeof wx.chooseMessageFile!=='function')return this.fail('请在手机微信中选择 Excel 文件');
  const selection=this.__fileSelectionGeneration=(this.__fileSelectionGeneration||0)+1;
  const alive=()=>canImport()&&selection===this.__fileSelectionGeneration;
  wx.chooseMessageFile({
   count:1,type:'file',extension:['xlsx'],
   success:({tempFiles})=>{
    const file=tempFiles?.[0];
    if(!alive()||!file)return;
    if(Number(file.size)>SI.MAX_FILE_BYTES)return this.fail('进度表文件不能超过2MB');
    try{
     const bytes=wx.getFileSystemManager().readFileSync(file.path);
     const result=project?SI.importProjectDates(bytes,this.data.form.nodes):SI.importNodes(bytes);
     const patch={'form.nodes':result.nodes,error:''};
     if(project)Object.assign(patch,planSummary(result.nodes),{'expanded.plan':true,planDateIssue:null});
     this.setData(patch);
     wx.showToast({title:result.notice||'已导入'+(result.count??result.nodes.length)+'个节点，请核对日期',icon:'none',duration:2500});
    }catch(error){this.fail(error.message||'读取进度表失败，请重试');}
   },
   fail:error=>{if(alive()&&!/cancel/i.test(String(error?.errMsg||'')))this.fail('选择进度表失败，请重试');}
  });
 },
 exportPlan(){
  if(this.data.view!=='project'||!this.data.planEditable||this.data.busy)return;
  const alive=this.fileSelectionGuard();
  if(!alive())return;
  const canOpen=typeof wx.openDocument==='function',canShare=typeof wx.shareFileMessage==='function';
  if(!canOpen&&!canShare)return this.fail('请在手机微信中导出 Excel 模板');
  try{
   const filePath=wx.env.USER_DATA_PATH+'/施工计划模板.xlsx';
   wx.getFileSystemManager().writeFileSync(filePath,SI.exportProjectTemplate(this.data.form.nodes));
   const share=()=>{
    if(!alive())return;
    if(!canShare)return this.fail('无法打开 Excel 模板，请重试');
    wx.shareFileMessage({filePath,fileName:'施工计划模板.xlsx',fail:error=>{
     if(alive()&&!/cancel/i.test(String(error?.errMsg||'')))this.fail('无法分享 Excel 模板，请重试');
    }});
   };
   if(canOpen)wx.openDocument({filePath,fileType:'xlsx',showMenu:true,fail:share});
   else share();
  }catch(error){this.fail(error.message||'导出 Excel 模板失败，请重试');}
 },
 addLine(){this.setData({'form.lines':this.data.form.lines.concat({name:'',spec:'',quantity:'',unit:'包'})});},
 fileSelectionGuard(){const http=require('../../../api/http'),current=http.sessionGuard(),post=http.currentPostId(),id=this.id,view=this.data.view;return()=>current()&&!this.__disposed&&!(view==='start'&&this.data.startSaveState)&&id===this.id&&view===this.data.view&&String(http.currentPostId())===String(post);},
  selectNodeReplacement(e){
   if(this.data.busy)return;const index=Number(e.detail.value),selected=(this.data.nodeEvidenceOptions||[])[index];if(!selected)return;
   this.__fileSelectionGeneration=(this.__fileSelectionGeneration||0)+1;
   this.setData({nodeEvidenceIndex:index,'form.nodeRecordId':selected.recordId,'form.nodeReplaceAssetId':selected.assetId,'form.nodeFile':null,'fileNames.nodeFile':'',error:''});
  },
  toggleInspectionHistory(e){const id=String(e.currentTarget.dataset.id);this.setData({inspectionHistoryId:this.data.inspectionHistoryId===id?'':id});},
  upload(e){
   if(this.data.view==='start'&&this.data.startSaveState)return;
   const generation=this.__fileSelectionGeneration=(this.__fileSelectionGeneration||0)+1,current=this.fileSelectionGuard(),alive=()=>current()&&generation===this.__fileSelectionGeneration;
   const key=e.currentTarget.dataset.key||'file',view=this.data.view;
   const materialPhotos=view==='materials'&&key==='file'&&this.data.expanded.materialPlan&&this.data.canAddMaterial&&this.data.supportsMaterialPlanPhotos;
   if(view==='materials'&&!materialPhotos)return;
   const multi=key==='file'&&(view==='node'||materialPhotos),arrival=view==='material'&&key==='file';
   const photosOnly=arrival||materialPhotos||view==='node'&&this.data.siteEntry&&key==='file';
   // 选择器尺寸只用于控制并发；签票仍使用文件原始字节数，未知尺寸按单路处理。
   const siteSize=file=>view==='node'&&photosOnly&&Number.isSafeInteger(file.size)&&file.size>0?{size:file.size}:{};
   const demo=!photosOnly&&!Files.release()&&X.context().demo,itemList=['拍照或从相册选择','选择聊天文件'];
   const remaining=multi?9-(this.data.form.files||[]).length:1;
   if(remaining<=0)return;
   const selectionFailure=message=>error=>{
    if(alive()&&!/cancel/i.test(error?.errMsg||''))this.fail(message);
   };
   const saveArrival=async (path,name)=>{
    try{const extension=await MaterialFlow.validatePhoto(path,name);name=name||'现场照片.'+extension;}
    catch(error){if(alive())this.fail(error.message||error.msg||'无法读取到货凭据');return;}
    if(!alive())return;
    wx.saveFile({tempFilePath:path,success:res=>{if(alive())this.setFile(key,{name,path:res.savedFilePath});},
     fail:()=>{if(alive())this.fail('凭据保存失败，请重新选择');}});
   };
  if(demo)itemList.push('使用参考凭据');
  wx.showActionSheet({itemList,success:r=>{
   if(!alive())return;
   if(r.tapIndex===2)return this.useSampleFile({currentTarget:{dataset:{sampleKey:key}}});
   if(r.tapIndex===0)return wx.chooseMedia({count:remaining,mediaType:['image'],sourceType:['album','camera'],success:r=>{
    if(!alive())return;
    if(arrival){const path=r.tempFiles[0]?.tempFilePath;if(path)return saveArrival(path);return;}
    const files=r.tempFiles.map((f,i)=>({name:'现场照片-'+(i+1)+'.jpg',path:f.tempFilePath,...siteSize(f)}));let saved=0;
    if(photosOnly)return this.setPhotos(key,files,multi);
    files.forEach(f=>wx.saveFile({tempFilePath:f.path,success:res=>{if(!alive())return;f.path=res.savedFilePath;if(++saved===files.length)this.setPhotos(key,files,multi);},fail:()=>{if(alive())this.fail('照片保存失败，请重新选择');}}));
   },fail:selectionFailure('照片选择失败，请检查相册或相机权限后重试')});
   wx.chooseMessageFile({count:1,type:photosOnly?'file':'all',...(photosOnly?{extension:['jpg','jpeg','png']}:{}),success:r=>{
    if(!alive())return;
    const f=r.tempFiles[0];if(!f)return;
    if(arrival)return saveArrival(f.path,f.name);
    if(photosOnly)return this.setFile(key,{name:f.name,path:f.path,...siteSize(f)});
    wx.saveFile({tempFilePath:f.path,success:r=>{if(alive())this.setFile(key,{name:f.name,path:r.savedFilePath});},fail:()=>{if(alive())this.fail('凭据保存失败，请重新选择');}});
   },
    fail:selectionFailure('聊天文件选择失败，请从微信聊天重新选择')});
  },fail:selectionFailure('未能打开凭据选取，请重试')});
 },
 useSampleFile(e){try{const key=e.currentTarget.dataset.sampleKey||e.currentTarget.dataset.key||'file',p=this.data.p,form=this.data.form,node=this.data.node,plan=this.data.plan,purpose={termsFile:'实际采购凭据',nodeFile:'节点验收更正凭据',siteFile:'现场记录更正凭据'}[key]||({prepare:'双方已签工程合同',start:'实际开工凭据',collection:'实际收款凭据',material:'实际到货凭据',node:'现场及验收凭据',delivery:'业主签收凭据',settlement:'结算确认凭据'}[this.data.view]||titles[this.data.view]+'办理凭据'),details=['工程阶段：'+titles[this.data.view],node?'施工节点：'+node.name+'（'+node.id+'）':'',form.date?'记录日期：'+form.date:'',form.total?'合同总额：'+form.total+'元':'',form.first?'开工款：'+form.first+'元':'',form.amount?'本次金额：'+form.amount+'元':'',form.transaction?'流水编号：'+form.transaction:'',form.receiver?'实际收款方：'+form.receiver:'',form.recipient?'签收人：'+form.recipient:'',plan?'材料计划：'+plan.id+' · '+plan.lines.map(line=>line.name).join('、'):'',form.note?'记录说明：'+form.note:''].filter(Boolean),sourceParty=form.receiver||form.recipient||X.context().name,confirmationParty=this.data.view==='delivery'?form.recipient:'',flowVersion=p.recordFlow?.version||1,version=['prepare','start','collection'].includes(this.data.view)?'工程合同V'+(p.recordFlow?.contract?.version||flowVersion):plan?'材料计划 '+plan.id:node?'施工计划V'+(p.plan?.version||flowVersion)+' · 节点'+node.id:p.drawingVersion||'工程资料V'+flowVersion;this.setFile(key,Files.reference({scope:'project',name:purpose+'参考凭据.pdf',customer:p.customer,customerId:p.sourceCustomerId,project:p.name,projectId:p.projectId||p.id,version,sourceParty,confirmationParty,purpose,details}));}catch(error){this.fail(error.message);}},
 setFile(key,file){if(this.data.view==='start'&&this.data.startSaveState)return;if(['node','materials'].includes(this.data.view)&&key==='file')return this.appendNodeEvidence([file]);this.setData({['form.'+key]:file,['fileNames.'+key]:Files.displayFile(file).name,error:''});},
 setPhotos(key,files,multi){if(!files.length)return;if(multi)return this.appendNodeEvidence(files);this.setFile(key,files[0]);},
 appendNodeEvidence(files){
   if(!['node','materials'].includes(this.data.view)||this.data.busy)return;
   const next=[...(this.data.form.files||[])];
   for(const file of files)if(!file.path||!next.some(existing=>existing.path===file.path))next.push(file);
   if(next.length>9)return this.fail('最多可选9份凭据，请先移除不需要的文件');
   this.setNodeEvidence(next);
 },
 setNodeEvidence(files,patch={}){
   const selected=files.map(file=>({...file,isImage:/\.(jpe?g|png)$/i.test(file.name||'')}));
   this.setData({'form.files':selected,'form.file':selected[0]||null,'fileNames.file':'',error:'',...patch});
 },
 removeNodeEvidence(e){
   if(!['node','materials'].includes(this.data.view)||this.data.busy)return;
   const index=Number(e.currentTarget.dataset.index),files=this.data.form.files||[];
   if(Number.isInteger(index)&&index>=0&&index<files.length)this.setNodeEvidence(files.filter((_,i)=>i!==index));
 },
 preview(e){const raw=e.currentTarget.dataset.file;if(raw&&raw.text&&!raw.assetId){this.setData({samplePreview:{name:raw.name||'项目资料',text:raw.text}});return;}if(raw&&raw.assetId)return this.previewAsset({currentTarget:{dataset:raw}});const f=Files.displayFile(raw);if(!f)return;if(f.path){if(/\.(png|jpe?g|webp|gif)$/i.test(f.name||''))return wx.previewImage({urls:[f.path]});wx.openDocument({filePath:f.path,showMenu:true,fail:()=>this.fail('文件暂时无法打开')});}else if(P.online())this.fail('资料尚未关联有效文件，请联系业务人员补充');else this.setData({samplePreview:f.previewKind?{...f,previewImage:({result:'/pages/build/assets/commission-result.jpg',drawing:'/pages/build/assets/commission-plan.jpg'})[f.previewKind]||'',projectName:this.data.p?.name||'',projectId:this.data.p?.projectId||''}:f});},
 zoomSampleImage(){const image=this.data.samplePreview?.previewImage;if(image)wx.previewImage({current:image,urls:[image]});},
 async loadNodeThumbnails(data,current){
  if(typeof wx.downloadFile!=='function')return;
  const assets=data.nodeScreen==='site'
   ?data.constructionRecords.filter(row=>this.data.siteExpanded?.[row.id]).flatMap(row=>row.files)
   :data.nodeScreen==='inspection'?data.inspections[0]?.files.slice(0,1):[];
  return this.loadSitePhotos(assets,current);
 },
 async loadSitePhotos(assets,current=()=>true){
  if(!assets?.length||typeof wx.downloadFile!=='function')return;
  const http=require('../../../api/http'),download=require('../../../utils/b-asset-download').downloadTicketFile;
  const safe=http.sessionGuard(),scope=this.recordScope(),generation=this.__paymentRead;
  const project=this.id,epoch=this.__accessEpoch;
  const alive=()=>current()&&safe()&&!this.__inactive&&!this.__disposed&&!this.__previewClosed
   &&scope===this.recordScope()&&generation===this.__paymentRead&&project===this.id&&epoch===this.__accessEpoch;
  const key=JSON.stringify([scope,project,generation,epoch]);
  let queue=this.__sitePhotoQueue;
  if(!queue||queue.key!==key)queue=this.__sitePhotoQueue={key,ids:new Set()};
  const valid=()=>this.__sitePhotoQueue===queue&&alive();
  for(const {assetId} of assets){
   if(assetId!=null&&!this.data.nodeThumbnails?.[assetId])queue.ids.add(String(assetId));
  }
  if(queue.drain)return queue.drain;
  const drain=async()=>{
   while(valid()&&queue.ids.size){
    const batch=Array.from(queue.ids).slice(0,3),patch={};
    await Promise.all(batch.map(async id=>{
     try{
      const ticket=await require('../../../api/franchise/engineering').assets.downloadTicket(id);
      if(!valid())return;
      const file=await download({http,downloadUrl:ticket?.downloadUrl,alive:valid,label:'现场凭据'});
      if(/^image\//i.test(file.contentType))patch['nodeThumbnails.'+id]=file.tempFilePath;
     }catch(_){ /* 预览失败可重新展开或点击原凭据。 */ }
    }));
    batch.forEach(id=>queue.ids.delete(id));
    if(valid()&&Object.keys(patch).length)this.setData(patch);
   }
  };
  try{queue.drain=drain();await queue.drain;}
  finally{if(this.__sitePhotoQueue===queue)this.__sitePhotoQueue=null;}
 },
 async previewAsset(e){
  const d=e.currentTarget.dataset,id=d.assetId,settlement=!!d.settlementProof,project=this.id;
  if(settlement&&(this.data.view!=='closure'||String(this.data.p?.id)!==String(project)||String(this.data.p?.settlement?.assetId)!==String(id)))return;
  if(this.data.view==='node'&&this.data.nodeThumbnails?.[id]&&!this.__inactive&&!this.__disposed
    &&this.__recordScope===this.recordScope()){
   const record=d.recordId&&this.data.constructionRecords?.find(row=>row.id===String(d.recordId));
   const urls=record?record.files.map(file=>this.data.nodeThumbnails[file.assetId]).filter(Boolean):[];
   return wx.previewImage({current:this.data.nodeThumbnails[id],urls:urls.length?urls:[this.data.nodeThumbnails[id]]});
  }
  if(!settlement&&(d.externalHandover||d.externalVersion||(this.data.docs||[]).some(row=>row.file?.externalHandover&&row.file.assetId===id)))return EH.preview(this,d);if(!id)return;
  const http=require('../../../api/http'),sessionAlive=http.sessionGuard(),postId=http.currentPostId(),epoch=this.__accessEpoch||0;
  // 返回同页会重置 __previewClosed，旧结算请求仍须失效。
  const settlementEpoch=this.__closeoutVisibilityEpoch;
  const alive=()=>!this.__previewClosed&&sessionAlive()&&String(http.currentPostId())===String(postId)&&(this.__accessEpoch||0)===epoch
    &&(!settlement||(this.__closeoutVisibilityEpoch===settlementEpoch&&this.id===project&&String(this.data.p?.settlement?.assetId)===String(id)));
  try{
   const t=settlement
    ?await http.post('/franchise/engineering/'+encodeURIComponent(project)+'/documents/'+encodeURIComponent(id)+'/download-tickets')
    :d.commissionId&&d.dispatchSeq&&d.slot
    ?await http.post('/franchise/commissions/'+encodeURIComponent(d.commissionId)+'/dispatches/'+encodeURIComponent(d.dispatchSeq)+'/files/'+encodeURIComponent(d.slot)+'/download-tickets')
    :await require('../../../api/franchise/engineering').assets.downloadTicket(id);
   if(!alive())return;
   const file=await require('../../../utils/b-asset-download').downloadTicketFile({http,downloadUrl:t&&t.downloadUrl,alive,label:'工程资料'});
   if(!alive())return;
   if(/^image\//i.test(file.contentType))return wx.previewImage({urls:[file.tempFilePath]});
   wx.openDocument({filePath:file.tempFilePath,...(/application\/pdf/i.test(file.contentType)?{fileType:'pdf'}:{}),showMenu:true,fail:()=>{if(alive())this.fail('文档打开失败');}});
  }catch(err){if(alive())this.fail((err&&err.msg)||(err&&err.message)||'授权查看失败，请重试');}
 },
 onHide(){
  if(this.data.reschedulePreview)Reschedule.clear(this);
  this.__sitePhotoQueue=null;
  this.__closeoutVisibilityEpoch=(this.__closeoutVisibilityEpoch||0)+1;
  this.__inactive=true;const http=require('../../../api/http');if(this.data.view==='start')StartRecord.hide(this,http);if(this.data.view==='node')SiteRecord.hide(this,http);this.__previewClosed=true;this.__externalPreview=null;this.setData({playbackUrl:'',playingCameraId:'',nodeThumbnails:{},sitePhotoIndex:null,sitePhotoZoomed:false});
 },
 onUnload(){this.__disposed=true;if(this.data.reschedulePreview)Reschedule.clear(this);this.__toggledSiteDraft=null;const http=require('../../../api/http');if(this.data.view==='start')StartRecord.hide(this,http);if(this.data.view==='node')SiteRecord.hide(this,http);this.__previewClosed=true;this.__externalPreview=null;this.__managerRead=null;this.__managerChoice=null;this.__managerCommand=null;this.detachExpense();},
 previewProjectDocument(e){return require('./documents').preview(this,e);},
 closeSamplePreview(){this.setData({samplePreview:null});},
  reloadConstructionPlan(){
   const {view,planConflict,busy,paymentUncertain}=this.data;
   if(!planConflict||busy||paymentUncertain||!['project','prepare'].includes(view))return;
   const scope=this.recordScope(),id=this.id,epoch=this.__accessEpoch;
   wx.showModal({title:'加载最新施工计划？',content:'将替换未保存的节点名称和日期，保留开工说明及班组信息。',confirmText:'加载最新',
    success:({confirm})=>{
     if(confirm&&!this.__disposed&&!this.__inactive&&this.__accessEpoch===epoch&&scope===this.recordScope()
       &&this.id===id&&this.data.view===view&&this.data.planConflict&&!this.data.busy)return this.refreshOnline(false,true);
    }});
  },
  clearMetricOrigin(){
   this.__writeTarget=null;this.__paymentRead=(this.__paymentRead||0)+1;
   this.setData({p:null,node:null,hub:null,form:{},fields:[],actions:[],busy:false,
     paymentPlan:null,paymentUncertain:false,paymentConflict:false,installments:[],docs:[],fileNames:{},
     siteSaveState:'',siteCanRetry:false,siteCanSetAside:false,error:'工作身份已变化，请返回工程明细重新查看'});
  },
  async refreshOnline(reset,reloadPlan=false){
   if(this.data.recoveryUrl||this.data.paymentUncertain||this.__paymentPending||this.__expenseSave)return;
   const paymentRead=this.__paymentRead=(this.__paymentRead||0)+1; // API 态：详情聚合+recordView 同构视图（fields/actions/form/各区块键）；失败只显示错误态
   const http=require('../../../api/http'),current=http.requestGuard('engineering-record:'+this.id+':'+this.data.view),id=this.id,view=this.data.view,post=http.currentPostId(),epoch=this.__accessEpoch||0;
   const scope=this.recordScope(),readPost=()=>http.token()?require('../../../api/auth').currentApiPost():null;
   const origin=()=>this.entry?.metricOriginal!=='1'||sameMetricOrigin(this.entry,http,readPost());
   if(!origin()){this.clearMetricOrigin();return;}
   const alive=()=>{
    if(this.__disposed||this.__inactive||id!==this.id||view!==this.data.view||paymentRead!==this.__paymentRead||(this.__accessEpoch||0)!==epoch)return false;
    if(!origin()){this.clearMetricOrigin();return false;}
    return scope===this.recordScope()&&current()&&String(http.currentPostId())===String(post);
   };
   this.__externalPreview=null;
   this.__writeTarget=null;
   if(this.data.own&&['prepare','project','start','closure'].includes(view))this.setData({own:false,fields:[],actions:[]});
   if(view==='start')StartRecord.enter(this,http);
   if(view==='node'){
     if(!this.__toggledSiteDraft&&this.__recordScope===scope&&this.nodeFocus==='record'&&this.data.siteEntry
         &&this.data.own&&this.data.node?.id&&!this.data.busy&&!this.data.siteSaveState&&!this.data.siteCanRetry){
       // SiteRecord.enter may clear the form before the project read finishes.
       // Only the matching, reauthorized view can restore this page-local draft.
       const {date,note,file,files,siteNodeId}=this.data.form;
       this.__toggledSiteDraft={scope,project:id,node:this.data.node.id,form:{date,note,file,files,siteNodeId}};
     }
     SiteRecord.enter(this,http);
   }
   try{
    // 费用视图并行预拉清单（失败不阻断详情渲染，清单区显示空）
    const expenseId=view==='expenses'&&String(this.entry?.expenseId||''), receiptId=view==='payments'&&String(this.entry?.receiptId||'');
    const expensePull=this.data.view==='expenses'
      ? require('../../../api/franchise/engineering').materials.expenseList(this.id)
      : null;
    const api=require('../../../api/franchise/engineering');
    const cameraPull=view==='cameras'?api.cameras.list(id).then(rows=>({rows})).catch(e=>({rows:[],error:P.errorText(e)})):Promise.resolve({rows:[]});
    const handlersPull=view==='delay'?api.progress.handlers(id):Promise.resolve([]);
    // 仅结算页消费结算汇总；现场留照不依赖几个跨模块的金额接口。
    const withSettlement=view==='closure';
    const readView=view==='node'&&['record','site'].includes(this.nodeFocus)?'site-record':view;
    const [bundle,cameraData,handlers,payment,expenses]=await Promise.all([
      P.loadProject(this.id,withSettlement,readView),cameraPull,handlersPull,Payments.read(this.id,view),expensePull]);
    if(!alive())return;
    if(!bundle.detail || String(bundle.detail.id)!==String(id))throw Error('当前工程不存在或无权查看');
    // 读取由后端按请求岗位授权。缓存岗位只用于已有操作入口。
    const cachedPost=readPost();
    const apiPost=!post||String(cachedPost?.postId)===String(post)?cachedPost:null;
    const apiRole=apiPost&&apiPost.roleCode||'';
    const userId=apiPost?.userId||http.currentUserId?.();
    const granted=key=>!Array.isArray(apiPost?.permissions)||apiPost.permissions.includes('franchise:engineering:'+key);
    if(this.entry?.metricOriginal==='1'&&(!userId||!sameMetricOrigin(this.entry,http,apiPost)
      ||bundle.detail.companyId!=null&&String(bundle.detail.companyId)!==this.entry.metricStoreId
      ||![bundle.detail.managerUserId,bundle.detail.assignedEngineerUserId].some(person=>String(person)===String(userId)))){
     throw Error('当前岗位已不能查看该工程原单');
    }
    const route={...this.entry};
    if(this.nodeId)route.nodeId=this.nodeId;
    if(this.stage)route.stage=this.stage;
    if(this.installmentId)route.installmentId=this.installmentId;
    if(this.planId)route.planId=this.planId;
    if(this.homeSupply)route.homeSupply=this.homeSupply;
    const selected=Hub.item(route,view,bundle);
    if(selected.nodeId)this.nodeId=selected.nodeId;
    this.planId=selected.planId||this.planId;this.stage=selected.stage||this.stage;
    if(selected.installmentId)this.installmentId=selected.installmentId;
    const previousNotice=this.data.routeNotice===pendingCollectionNotice?'':this.data.routeNotice;
    const routeReadOnly=!!(previousNotice||selected.readOnly||expenseId||receiptId);
    const {status,closure,companyId,managerUserId,assignedEngineerUserId}=bundle.detail;
    const archived=status==='ARCHIVED'||!!closure?.archivedAt;
    const engineering=['engineer','project-manager'].includes(apiRole);
    const writeCandidate=!routeReadOnly && apiPost?.orgType==='store' && engineering && !!userId && (!archived || view==='expenses');
    let writeRole=writeCandidate&&granted('write');
    const closeout=view==='closure'||view==='overview'&&(status==='READY_DELIVER'||status==='DELIVERED'||!!closure?.deliveredAt);
    const construction=['node','materials','material'].includes(view);
    const openingOrConstructionHome=view==='overview'&&['PENDING_START','IN_PROGRESS'].includes(status);
    if(closeout||['prepare','project','start'].includes(view)||openingOrConstructionHome||construction&&!writeRole){
      const inCompany=!!post&&!!apiPost?.orgId&&(companyId==null||String(companyId)===String(apiPost.orgId));
      const assigned=!!apiPost?.userId&&[managerUserId,assignedEngineerUserId].some(owner=>String(owner)===String(apiPost.userId));
      const phase=closeout||view==='overview'||(status!=='DELIVERED'&&!closure?.deliveredAt
        &&(status==='PENDING_START'||(view==='project'||construction)&&['IN_PROGRESS','READY_DELIVER'].includes(status)));
      // The capability GET uses the same server WRITE check as site records and material plans.
      // The detail read already checks tenant and company. The assignee check is still required.
      writeRole=writeCandidate&&inCompany&&assigned&&phase&&await api.projects.supportsContractFiling().then(result=>result===true,error=>{
        if(error?.postInvalid||Number(error?.code)===401)throw error;
        return false;
      });
      if(!alive())return;
    }
    if((closeout||view==='project')&&bundle.detail.canManageSite===false)writeRole=false;
    const siteEntry=view==='node'&&this.nodeFocus==='record';
    const data=P.recordView(bundle,{view:this.data.view,stage:this.stage,planId:this.planId,nodeId:this.nodeId,siteEntry,
      filter:this.filter,tag:this.tag,arrivalSupplyId:selected.supplyId||this.homeSupply,
      form:this.data.form,initialized:this.initialized&&!reset,userId,postId:post,
      cameras:cameraData.rows,cameraError:cameraData.error||'',handlers,
      today:localDate(),
      writeRole,
      expenseWrite:view==='expenses'&&!routeReadOnly&&!require('../../../utils/platform-finance').registrationIssue(apiPost),
      financeRole:O.has(apiRole,'finance')&&granted('collect')&&(view!=='collection'||(!archived&&!routeReadOnly&&apiPost.orgType==='store')),
      termsRole:!routeReadOnly&&!archived&&granted('terms')&&apiPost?.orgType==='store'&&(O.has(apiRole,'finance')||apiRole==='boss'),
      expenses:expenses||undefined,expenseMode:this.data.expenseMode||'register'}); // 856 write 口径（后端另校验负责人本人）+collect 岗（批次#36）
    if(Array.isArray(expenses)&&!expenseId){
      const active=expenses.filter(row=>row.status==='REGISTERED');
      const money=require('../../../utils/money').money;
      const total=rows=>money(rows.reduce((sum,row)=>sum+Number(row.amountCents),0));
      const unlinked=active.filter(row=>!row.hasPayable&&!row.payableId);
      data.expenseSummary={registered:total(active),unlinked:total(unlinked)};
      data.unlinkedExpensesOnly=this.entry?.unlinked==='1';
      if(data.unlinkedExpensesOnly){
        const ids=new Set(unlinked.map(row=>String(row.expenseId)));
        data.expenseRows=data.expenseRows.filter(row=>ids.has(row.id));
      }
    }else data.expenseSummary=null;
    const ledgerRole=apiPost?.orgType==='store'&&['boss','owner','finance','finance-lead'].includes(apiRole);
    data.materialFinanceVisible=ledgerRole;
    const budgetState=bundle.detail.materialBudgetState;
    data.materialBudgetLabel=!routeReadOnly && ['prepare','project','materials'].includes(view)
      ? require('../material-budget/model').labels[budgetState] || '' : '';
    data.materialBudgetDue=['EMPTY','DRAFT'].includes(budgetState) && !data.p.delivery && !data.p.archived;
    data.materialBudgetUrl='/pages/build/material-budget/index?id='+encodeURIComponent(String(id));
    data.projectLedgerUrl=(ledgerRole||apiPost?.orgType==='store'&&engineering&&!!userId&&String(managerUserId)===String(userId))
      ? '/pages/admin/finance-desk/index?view=project&id='+encodeURIComponent(String(this.id)) : '';
    data.expenseFinanceUrl=['finance','finance-lead'].includes(apiRole) ? data.projectLedgerUrl+'&readOnly=1&section=payables&fromLedger=1' : '';
    if(view==='materials'||view==='material')data.materialBuckets=MaterialFlow.materialPlanBuckets(data.plans);
    if(view==='material'){
      MaterialFlow.apply(data,bundle,selected.materialId);
      data.canMaterialFollowup=data.own&&!data.p.delivery&&!data.plan?.cancelled
        &&data.plan?.lines.some(line=>!line.cancelled&&Number(line.remainingQty)>0);
    }
    Payments.apply(data,bundle,payment,{view,entry:this.entry,reset:!this.initialized||reset});
    if(view==='prepare')this.restoreOpeningPrepareDraft(data);
    data.planConflict=false;
    if(view==='prepare'||view==='project'){
      const token=bundle.detail.constructionPlanToken??null;
      // 刷新不能把新版标识贴在旧日期上；用户明确接受后才整体换入本次读取的节点。
      if(reloadPlan&&token&&data.own){
        data.form.nodes=data.p.plan.nodes.map(node=>({...node}));
        data.form.constructionPlanToken=token;
        if(view==='prepare')this.openingPrepareDraft()?.dates.clear();
        data.planEditorId='';
      }
      data.planConflict=(data.form.constructionPlanToken??null)!==token;
    }
    if(view==='start'||view==='overview'){
      data.startReadiness=data.p.statusRaw==='PENDING_START'&&!data.p.actualStart
        ? StartRecord.readiness(data,bundle.detail) : null;
      if(data.startReadiness&&data.oldReceivableView&&!data.paymentPlan)
        data.startReadiness.payment='暂缺核实数据，请核对原收据';
    }
    this.__externalProject=['EXTERNAL','CUSTOMER_DIRECT'].includes(bundle.detail?.handoverMode);
    let accepted;
    try {
      // 仅资料和开工页面需要移交原件。账目等独立视图既不请求也不保留移交附件。
      if(this.__externalProject && !['documents','prepare','start'].includes(view)){
        data.docs=[];data.p.documents=[];data.externalHandoverUrl='';data.externalHandoverVersion=0;
      }
      else if(this.__externalProject){accepted=await EH.bind(bundle.detail,data,alive);if(!alive())return;}
      else{data.externalHandoverUrl='';data.externalHandoverVersion=0;}
      if(view==='documents'){
        data.materialsView=await require('./documents').build(bundle.detail,data,accepted,apiPost,id);
        if(!alive())return;
      }
    } catch(error) {
      if(view==='documents' && alive()){
        require('./documents').warn('read',id,error);
        if(EH.revoked(error)){EH.clear(this,P.errorText(error));return;}
      }
      throw error;
    }
    if(view==='material'&&(this.entry?.materialId||this.homeSupply)){
      this.__materialTarget={planId:this.planId,materialId:this.entry?.materialId||selected.materialId,supplyId:this.homeSupply||selected.supplyId};
      // An arrival opened from a todo must never default to an unrelated supply.
      const options=(data.form.supplyOptions||[]).filter(row=>row.id===(selected.supplyId||this.homeSupply));
      data.form.supplyOptions=options;
      if(!options.length){data.fields=[];data.actions=data.actions.filter(row=>row.action!=='arrival');}
    }
    if(!this.initialized&&(view==='prepare'||view==='project'&&this.entry?.focus==='start-plan')){
      const starts=data.form.nodes.filter(node=>node.active!==false&&node.milestone==='start');
      if(starts.length===1)data.planEditorId=starts[0].id;
    }
    if(view==='prepare')data.prepareFunds=Payments.prepareFunds(data.paymentPlan,bundle.collections?.stages);
    if(this.data.opening)data.openingFunds=Payments.openingFunds(data.paymentPlan,bundle.collections?.stages,data.installments);
    this.initialized=true;
    data.collections=(data.collections||[]).map(r=>({...r,
      methodLabel:({bank:'银行转账',cash:'现金',other:'其他'})[r.method]||'',
      canPreviewFile:ledgerRole,url:ledgerRole?'/pages/admin/finance-desk/index?view=project&id='+encodeURIComponent(String(this.id)):''}));
    if(expenseId){
      data.expenseRows=data.expenseRows.filter(row=>row.id===expenseId);
      data.routeNotice=data.expenseRows.length?'工程费用原单 '+expenseId:'原工程费用无法核对，请返回上一页';
    }
    if(receiptId){
      data.collections=data.collections.filter(row=>row.id===receiptId);
      data.routeNotice=data.collections.length?'工程收款原单 '+receiptId:'原工程收款无法核对，请返回上一页';
    }
    // 展示层只控制密度；完整记录、表单和命令仍使用原始数据。
    const rows=data.nodeRows||[],firstOpen=rows.findIndex(n=>n.status!=='已完成'),from=firstOpen<0?Math.max(0,rows.length-3):Math.min(firstOpen,Math.max(0,rows.length-3));
    data.nodeRows=rows.map((n,i)=>({...n,preview:i>=from&&i<from+3}));
    data.progressPercent=rows.length?Math.round((data.paceDone||0)*100/rows.length):0;
    data.events=[...(data.events||[])].reverse();
    data.delayHistory=[...(data.delayHistory||[])].reverse();
    data.nodeGateBlockers=[];
    if(view==='closure'){
      Closeout.apply(data,bundle.detail,this.data,reset,require('../../../utils/account').localDate(),bundle.settle);
      data.closureLedger=!!data.projectLedgerUrl;
    }
    if(view==='materials'){
       const {city,area,floors}=data.p;
       data.materialProjectMeta=[city,area&&area+'㎡',floors&&floors+'层'].filter(Boolean).join(' · ');
       data.supportsMaterialUsageAreas=bundle.materials?.supportsUsageAreas===true;
      data.supportsMaterialPlanPhotos=bundle.materials?.supportsPlanPhotos===true;
      data.plans=data.plans.map(plan=>({...plan,lines:plan.lines.filter(line=>!line.cancelled).map(line=>({
        ...line,...MaterialFlow.materialLine(id,plan.id,line)
      }))}));
      const valid=data.materialNodes.find(n=>n.id===(this.nodeId||data.form.nodeId));
      if(!valid&&(this.nodeId||data.materialNodes.length)){data.actions=[];data.fields=[];}
      else if(valid)data.form.nodeId=valid.id;
      data.canAddMaterial=data.actions.some(row=>row.action==='material-plan')&&!routeReadOnly;
      Object.assign(data,this.materialPendingView(data,id,scope,routeReadOnly));
      const receipt=this.__materialPlanReceipt;
      if(!data.canAddMaterial||receipt?.scope!==scope||receipt?.project!==String(id))this.__materialPlanReceipt=null;
      data.materialPlanReceiptUrl=this.__materialPlanReceipt?.planId
        ? Hub.url(id,'material',{planId:this.__materialPlanReceipt.planId}) : '';
    }
    if(view==='material'&&selected.materialId){
      const lines=data.plan.lines;
      const receipts=new Set(lines.flatMap(line=>line.receipts.map(receipt=>String(receipt.id))));
      data.form.lines=data.form.lines.filter(line=>line.id===selected.materialId);
      data.arrivals=data.arrivals.filter(receipt=>receipts.has(receipt.id));
      data.canAdjust=data.canAdjust&&lines.some(line=>!line.locked);
      data.canTerms=data.canTerms&&lines.some(line=>line.termsEditable);
    }
    if(view==='collection'&&selected.installmentId){
      data.form.stageId=selected.installmentId;
      data.form.planVersion=data.installments.find(row=>row.stageId===selected.installmentId).planVersion;
    }
    if(this.data.routeNotice===pendingCollectionNotice)data.routeNotice='';
    if(routeReadOnly){
      if(selected.readOnly)data.routeNotice=view==='material'?'材料计划历史，仅供查阅。'
        :selected.covered?pendingCollectionNotice:selected.originalAgreement?'工程原约定，仅供查阅。':route.todoReadOnly==='1'?'本期原单仅供查阅。':'该历史期次没有可核对的具体编号，仅供查阅。';
      data.canMaterialFollowup=false;
      data.fields=[];data.actions=[];
      if(this.data.routeNotice&&!selected.nodeId){data.node=null;data.form.nodeId='';}
    }
    if(view==='project'){
      Object.assign(data,planSummary(data.form.nodes));
      data.planEditable=data.actions.some(action=>action.action==='plan');
      data.planDateIssue=null;
      this.__rescheduleRead=null;data.reschedulePreview=null;data.rescheduleNodes=data.planEditable?Reschedule.options(data.p):[];
    }
    this.__writeTarget={...selected,project:id,scope,view,readOnly:routeReadOnly};
    data.writeObject=String(selected.installmentId||selected.supplyId||selected.materialId||selected.planId||selected.nodeId||'');
    if(view==='overview'){
      data.hub=Hub.summary(data,payment);data.engineeringTabs=engineering;
    }
    data.siteNodeOptional=view==='node'&&!!bundle.detail.siteNodeOptional;
    if(data.siteNodeOptional&&data.own&&data.node&&data.p.actualStart&&!data.p.delivery&&!routeReadOnly){
      if(siteEntry){
        data.fields=[
          {key:'date',label:'记录日期',type:'date'},
          {key:'note',label:'记录事项',type:'textarea'},
          {key:'file',label:'现场照片（必填）',type:'file'}
        ];
        data.actions=[{action:'site',label:'保存现场记录'}];
      }else if(!data.actions.some(row=>row.action==='site')){
        data.actions.push({action:'site',label:'新增施工记录'});
      }
    }
    data.siteEntry=siteEntry&&data.actions.some(row=>row.action==='site');
    if(data.siteEntry){
      data.actions=data.actions.filter(row=>row.action==='site').map(row=>({...row,label:'保存现场记录'}));
      data.fields=data.fields.map(row=>({...row,label:({date:'记录日期',note:'记录事项',file:'现场照片（必填）'})[row.key]||row.label}));
    }
    if(view==='material')this.reconcileMaterialRows(data.form);
    if(view==='material'&&data.form.supplyReview)this.__fileSelectionGeneration=(this.__fileSelectionGeneration||0)+1;
    data.error='';data.busy=false;
    if(view==='start')StartRecord.reconcile(this,data,bundle.detail,http);
    const refreshSiteReceipt=view==='node'&&SiteRecord.reconcile(this,data,bundle.detail,http);
    if(view==='node'&&this.__toggledSiteDraft){
      const draft=this.__toggledSiteDraft;
      if(draft.scope!==scope||draft.project!==id||draft.node!==data.node?.id||!data.own||!data.actions.some(row=>row.action==='site')||data.siteSaveState){
        this.__toggledSiteDraft=null;
      }else if(data.siteEntry){
        data.form={...data.form,...draft.form};
        this.__toggledSiteDraft=null;
      }
    }
    if(view==='delay')Delay.apply(this,data,handlers);
    const form=data.form||{};
    data.delayOwnerIndex=Math.max(0,(handlers||[]).findIndex(row=>String(row.id)===String(form.delayOwnerUserId||'')));
    data.supplyIndex=Math.max(0,(form.supplyOptions||[]).findIndex(row=>String(row.id)===String(form.supplyId||'')));
    data.qualityIndex=form.quality==='不合格'?1:0;
    data.purposeIndex=Math.max(0,(data.purposes||[]).findIndex(row=>row.code===form.purposeCode));
    const collectionMethodOptions=(data.fields||[]).find(row=>row.key==='method')?.options||[];
    data.collectionMethodIndex=Math.max(0,collectionMethodOptions.findIndex(row=>row.value===form.method));
    let title=titles[view];
    if(view==='node'){
      data.nodeScreen=this.nodeFocus==='inspection'?'inspection':['site','record'].includes(this.nodeFocus)?'site':'summary';
      data.canStartNode=data.actions.some(row=>row.action==='node-start');
      data.canAddSite=data.actions.some(row=>row.action==='site');
      data.canSubmitInspection=data.nodeScreen==='inspection'&&data.actions.some(row=>row.action==='node');
      const nodeNames=new Map(data.p.plan.nodes.map(row=>[row.id,row.name]));
      data.constructionRecords=data.siteRecords.filter(row=>!row.completion
        &&(data.nodeScreen==='site'||row.nodeId===data.node?.id)).map(row=>({
          ...row, nodeLabel:nodeNames.get(row.nodeId)||(row.nodeId?'原施工节点':'未关联节点'),
          summary:row.note?.trim().replace(/\s+/g,' ')||'现场照片记录'
        })).sort((left,right)=>right.date.localeCompare(left.date));
      if(data.siteEntry){
        data.siteNodeOptions=[{id:'',label:'不关联节点'}].concat(data.p.plan.nodes
          .filter(row=>row.active).map(row=>({id:row.id,label:row.name})));
        if(typeof form.siteNodeId!=='string'){
          form.siteNodeId=!this.entry?.nodeId?'':data.node?.id||'';
        }
        data.siteNodeIndex=Math.max(0,data.siteNodeOptions.findIndex(option=>option.id===form.siteNodeId));
        if(!data.siteNodeIndex)form.siteNodeId='';
      }
      const nodeIndex=data.p.plan.nodes.findIndex(row=>row.id===data.node?.id);
      const nextNode=data.p.plan.nodes.slice(nodeIndex+1).find(row=>row.active);
      data.nextNodeUrl=nextNode&&nextNode.status!=='已完成'?Hub.url(id,'node',{nodeId:nextNode.id}):'';
      data.nodeThumbnails={};
      if(!data.actions.some(row=>row.action==='node-correct')){
        data.canCorrectNode=false;
        data.canReopen=false;
      }
      if(data.nodeScreen==='site')title='施工记录';
      if(data.nodeScreen==='inspection')title=data.node?.milestone==='start'?'开工记录':(data.canSubmitInspection?'登记验收':'验收记录');
    }
    const focusExpense=view==='expenses'&&this.entry?.focus==='expense-register'&&data.fields.length&&!this.__focusedExpenseForm;
    const focusMaterial=view==='materials'&&this.entry?.focus==='new-material-plan'&&!this.__focusedMaterialForm;
    this.setData({...data,title,nodeId:this.nodeId,platEng:true},()=>{
      if(!alive())return;
      if(view==='node')this.loadNodeThumbnails(data,alive);
      if(focusExpense){
        this.__focusedExpenseForm=true;
        wx.pageScrollTo?.({selector:'.fields-expenses',duration:0});
      }
    });
    if(focusMaterial&&alive()){
      this.__focusedMaterialForm=true;
      if(data.canStartMaterialPlan&&!this.data.expanded.materialPlan)this.toggleMaterialPlan();
    }
    if(refreshSiteReceipt&&alive())return this.refreshOnline(false);
   }catch(e){
    if(!alive())return;
    this.__writeTarget=null;
    if(e.parent&&Hub.notices[e.kind]&&this.entry?.metricOriginal!=='1'){
      const url=Hub.fallbackUrl(id,e,this.entry||{});
      this.setData({p:null,hub:null,form:{},fields:[],actions:[],error:e.message,recoveryUrl:url});
      wx.redirectTo({url,fail:()=>{if(alive())this.setData({error:e.message+' 请点击下方清单继续。'});}});
      return;
    }
    const code=Number(e?.code??e?.statusCode);
    if(reloadPlan&&(!Number.isFinite(code)||code===-1||code>=500&&code<600)){
      this.setData({error:'加载失败，原施工计划草稿已保留，请重试。',planConflict:true});
      return;
    }
    const denied=code===403&&['payments','collection','materials','material','expenses'].includes(view);
    const message=P.errorText(e);
    const msg=denied&&message==='无权访问该资源'
      ? '当前岗位无权查看'+titles[view]+'，请核对门店和岗位' : message;
    if(view==='materials'){
      if(!MaterialFlow.materialTemporary(e)){
        MaterialFlow.clearMaterialTickets(scope,id);
        this.__materialPlanReceipt=null;
      }
      this.setData({materialPlanPending:'',materialPlanReview:[],canStartMaterialPlan:false,materialPlanReceiptUrl:''});
    }
    if(view==='start')StartRecord.readFailed(this,http,e);
    if(view==='node')SiteRecord.readFailed(this,http,e);
    if(view==='node'&&(e?.postInvalid||!(code===-1||code>=500&&code<600)))this.__toggledSiteDraft=null;
    this.setData({hub:null});
    if(this.__externalProject||view==='documents')EH.clear(this,msg);else this.setData({p:null,node:null,delayHistory:[],handlers:[],delayUrl:'',form:{},fields:[],actions:[],paymentPlan:null,paymentNotice:'',paymentUncertain:false,paymentConflict:false,docs:[],fileNames:{},busy:false,error:msg});
    if(!denied)wx.showToast({title:msg,icon:'none'});
   }finally{
    if(!this.__disposed&&!this.__inactive&&paymentRead===this.__paymentRead&&scope!==this.recordScope()&&this.__recordScope===scope)this.onShow();
   }
  },
  async performOnline(action,f,node,control){
   if(this.data.routeNotice||this.data.recoveryUrl||this.data.missingProject||(!this.data.p&&this.data.error))return;
   if((action==='plan'||action==='prepare')&&this.data.planConflict)return this.fail('施工计划已更新，请先加载最新计划并核对');
   if(!this.acceptsWrite(action,f||this.data.form,node||this.data.node,control))return;
   if(this.__expenseSave||this.data.busy||this.data.paymentUncertain||this.data.managerTransferPending)return;
   if(this.data.view==='closure'){
    const error=Closeout.validate(action,f||this.data.form,this.data.p,require('../../../utils/account').localDate());
    if(error)return this.fail(error);
   }
   if(action==='plan'){
    const nodes=(f||this.data.form).nodes||[];
    const invalid=nodes.find(row=>row.active!==false&&planDateError(row));
    if(invalid){
     const message=planDateError(invalid);
     const start=invalid.milestone==='start';
     this.setData({
      planDateIssue:{id:invalid.id,message},
      planEditorId:start?'':invalid.id,
      'expanded.plan':true,
      error:'「'+invalid.name+'」'+message
     },()=>wx.pageScrollTo?.({
      selector:start?'#plan-start-date':'#plan-node-'+invalid.id,offsetTop:-120,duration:200
     }));
     return;
    }
   }
   if(action==='start')return StartRecord.begin(this,require('../../../api/http'),require('../../../api/franchise/engineering'),f||this.data.form);
  const originalWriteScope=typeof SiteRecord.writeScope==="function"&&SiteRecord.writeScope(this,require('../../../api/http'),node||this.data.node);
  if(action==='site')return SiteRecord.begin(this,require('../../../api/http'),require('../../../api/franchise/engineering'),f||this.data.form,node||this.data.node,originalWriteScope);
   if(action==='delay')return Delay.save(this,f||this.data.form,node||this.data.node);
   if(action==='expense-register')return this.saveExpense(f||this.data.form);
   if(action==='material-plan'){
    if(this.data.materialBudgetDue && !this.data.materialPlanPending){
     wx.pageScrollTo?.({selector:'#budget-entry',offsetTop:-110,duration:100});
     return this.fail('请先确认本项目材料预算，再提交首张材料计划。');
    }
    const issue=P.materialLineIssue((f||this.data.form).lines);
    this.setData({materialLineIssue:issue});
    if(issue){
     this.setData({'expanded.materialPlan':true,error:issue.message},()=>
      wx.pageScrollTo?.({selector:'#material-line-'+issue.index,offsetTop:-100,duration:0}));
     return;
    }
   }
   if(action==='material-plan'&&MaterialFlow.materialTickets(this.recordScope())
       .has(MaterialFlow.materialTicketKey(this.id,(f||this.data.form).nodeId))){
    this.showMaterialPending();
    return this.fail('该施工节点有一份未确认的材料计划，请先核对原提交。');
   }
   if(action==='declare'||action==='dunning'||action==='prepare'&&this.data.paymentPlan)return Payments.submit(this,action,f||this.data.form);
   this.__paymentRead=(this.__paymentRead||0)+1;
   const http=require('../../../api/http'),current=http.sessionGuard(),id=this.id,view=this.data.view,post=http.currentPostId(),epoch=this.__accessEpoch||0;
   const closeoutScope=view==='closure'&&this.recordScope(),visibility=this.__closeoutVisibilityEpoch;
   const alive=()=>current()&&!this.__disposed&&!this.__inactive&&id===this.id&&view===this.data.view&&String(http.currentPostId())===String(post)&&(this.__accessEpoch||0)===epoch
     &&(!closeoutScope||closeoutScope===this.recordScope()&&visibility===this.__closeoutVisibilityEpoch);
   // Once saving starts, the previous preview cannot vouch for the saved plan, even if the write fails.
   if(action==='plan')Reschedule.invalidate(this);
   this.setData({busy:true,error:'',nodeGateBlockers:[]});
   // 幂等键复合（Codex R1 P1-2/R2 P1/R3 P1/R4 P1）：按 action 显式选目标字段——节点系（含 material-plan）
   // 绑表单 nodeId、期次系绑 stage、对象系绑各自 ID；未列动作（交付/结算/归档等）一律项目级，不回落活动节点。
   // 键复用判定加命令指纹（R4 P1-2）：同目标同内容=失败重试复用同键（后端幂等回放原命令）；
   // 同目标改内容=新命令新键（响应丢失后改填新费用再提交不得复用旧键——防回放旧命令吞掉新登记）
   const IDEM={'expense-terms':'expenseId','expense-revise':'expenseId','expense-cancel':'expenseId',
    'arrival':'supplyId','material-terms':'supplyId','material-followup':'planId','arrival-correct':'correctId','site-correct':'siteId',
    'delay':'nodeId','camera-save':'cameraId','node-start':'nodeId','node':'nodeId','site':'nodeId','node-correct':'nodeId','node-reopen':'nodeId','material-plan':'nodeId',
    'collect':'stage','dunning':'stage'};
   const f0=f||this.data.form,tk=IDEM[action],tv=tk?String(f0[tk]||''):'';
   const idemId=action+(tv?'-'+tk+tv:'');
   // 命令指纹（Codex R4-R6）：按 action 投影实际提交字段（platform-engineering.idemFingerprint 纯函数）——
   // 排除服务端回流（余量行/展示标签），保留行内用户输入（adjust/材料行/节点输入）
   const lineBatch=action==='material-adjust'||action==='material-terms';
   const batchScope=JSON.stringify([this.recordScope(),String(id),f0.planId,action]);
   if(lineBatch&&!this.__materialJournals)this.__materialJournals=new Map();
   const journal=lineBatch?(this.__materialJournals.get(batchScope)||new Map()):null;
   if(journal)this.__materialJournals.set(batchScope,journal);
   const fp=P.idemFingerprint(action,f0)+(action==='material-plan'?JSON.stringify((f0.files||[]).map(file=>file.path)):'');
   if(!this.__idemKeys)this.__idemKeys={};
   let cached=this.__idemKeys[idemId];
   if(!cached||cached.fp!==fp){ // 无缓存或内容变了→新键；同目标同内容失败重试复用
    cached={key:'eng-'+idemId+'-'+Date.now()+'-'+Math.floor(Math.random()*1e8),fp};
    this.__idemKeys[idemId]=cached;
   }
   try{
    const batch=action==='arrival'?MaterialFlow.expected(f0.batchExpected):undefined;
    const result=action==='material-followup'
     ? await MaterialFlow.followup(String(id),f0,cached.key)
     : action==='material-plan' ? await MaterialFlow.submitPlan(String(id),f0,node||this.data.node,cached.key,alive,
        (project,body,key)=>{
         // 从首次发送起，待核对票据持有原键，跨页重试也通过这张票据。
         if(this.__idemKeys[idemId]===cached)delete this.__idemKeys[idemId];
         return this.sendMaterialTicket({project,body,key,scope:this.recordScope()},alive);
        })
     : await P.perform(action,String(id),f0,node||this.data.node,cached.key,batch,journal);
    if(result?.verifiedReceipt){if(alive())this.applyTermsReceipt(result.supplyId);return;}
    if(journal)this.__materialJournals?.delete(batchScope);
    if(!alive())return;
    delete this.__idemKeys[idemId]; // 成功后释放；失败保留，同目标同内容重试复用同键（指纹匹配时）
    if(action==='node')this.nodeFocus='inspection';
    wx.showToast({title:action==='node'?'验收已提交':result&&result.stageStatus==='PENDING_CONFIRMATION'?'已提交，待财务核实':'已在线保存',icon:result&&result.stageStatus==='PENDING_CONFIRMATION'?'none':'success'});
    if(action==='camera-save')this.setData({cameraFormOpen:false,playbackUrl:'',playingCameraId:''});
    if(action==='material-plan')this.setData({'expanded.materialPlan':false,'expanded.materialAreas':false});
    if(action==='prepare')await this.afterPreparationSaved();
    else await this.refreshOnline(true);
   }catch(e){if(!alive())return;
    const blockers=Closeout.serverBlockers(e,id);
    const cause=e?.data?.data||e?.data||e;
    const message={deliver:'请先处理交付缺项',archive:'请先处理待整改和待复验事项，再归档',node:'请先处理节点材料缺项'};
    const msg=(blockers.length && message[action]) || P.errorText(cause,action);
    if(action==='material-terms'&&String(e?.msg||cause?.msg||'').includes('复核采购数量'))await this.refreshOnline(false);
    if(view==='closure'&&[1115000007,1115000009,1115000012].includes(Number(e?.code ?? e?.data?.code ?? cause?.code)))await this.refreshOnline(false);
    if(!alive())return;
    const patch={error:msg};
    if(journal?.size){
     const terms=action==='material-terms',rows=f0.lines||[];
     const marks=rows.map(l=>journal.get(String(terms?l.supplyId:l.id)));
     if(terms)patch['form.termsPending']=Array.from(journal.values()).some(row=>row.unknown);
     const saved=marks.filter(mark=>mark?.saved).length,failed=marks.findIndex(mark=>mark&&!mark.saved);
     if(failed>=0)patch.error='已保存 '+saved+' 行，第'+(failed+1)+'行'+(marks[failed].unknown?'回执待核':'未保存')+'：'+msg;
     marks.forEach((mark,i)=>{
      if(mark)patch['form.lines['+i+'].'+(terms?'termsResult':'adjustResult')]=this.materialRowResult(mark,terms);
     });
    }
    if((action==='plan'||action==='prepare')&&Number(e?.code??cause?.code)===1115000013)patch.planConflict=true;
    if(action==='deliver'&&blockers.length&&this.data.own&&this.data.closure?.stage==='delivery'&&String(this.data.p?.id)===String(id)) {
     patch['closure.blockers']=blockers;
    }
    if(action==='archive'&&blockers.length&&this.data.own&&this.data.closure?.stage==='archive') {
     patch['closure.archiveBlockers']=blockers;patch['closure.action']='';patch.actions=[];
    }
    if(action==='node'&&this.data.own)patch.nodeGateBlockers=blockers;
    this.setData(patch);wx.showToast({title:msg,icon:'none'});}
   finally{if(alive())this.setData({busy:false});}
  },
  materialPendingView(data,project,scope,routeReadOnly){
   const tickets=MaterialFlow.materialTickets(scope);
   let pending=MaterialFlow.projectMaterialTickets(scope,project);
   if(!data.own&&!routeReadOnly){
    MaterialFlow.clearMaterialTickets(scope,project);
    pending=[];
   }
   if(routeReadOnly||!data.own)return {materialPlanPending:'',materialPlanPendingNodeId:'',materialPlanPendingNodeName:'',materialPlanReview:[],canStartMaterialPlan:false};
   const viewNodes=new Set((data.materialNodes||[]).filter(node=>!this.nodeId||this.nodeId===node.id).map(node=>node.id));
   for(const ticket of pending.filter(ticket=>ticket.state==='saved'&&(!this.nodeId||this.nodeId===ticket.body.nodeId))){
    this.__materialPlanReceipt={scope,project:String(project),planId:ticket.planId};
    tickets.delete(MaterialFlow.materialTicketKey(project,ticket.body.nodeId));
   }
   pending=pending.filter(ticket=>ticket.state!=='saved');
   const retry=data.canAddMaterial&&pending.find(ticket=>viewNodes.has(ticket.body.nodeId));
   const unavailable=pending.filter(ticket=>(!this.nodeId||this.nodeId===ticket.body.nodeId)
      &&!(data.materialNodes||[]).some(node=>node.id===ticket.body.nodeId));
   const materialPlanReview=unavailable.map(ticket=>({
    id:ticket.body.nodeId,
    name:data.p?.plan?.nodes?.find(node=>node.id===ticket.body.nodeId)?.name||'原施工节点',
    plans:(data.plans||[]).filter(plan=>plan.nodeId===ticket.body.nodeId)
      .map(plan=>({id:plan.id,due:plan.due,names:plan.lines.map(line=>line.name).join('、')}))
   }));
   return {materialPlanPending:retry?retry.state:'',materialPlanPendingNodeId:retry?.body?.nodeId||'',
    materialPlanPendingNodeName:data.materialNodes?.find(node=>node.id===retry?.body?.nodeId)?.name||'',materialPlanReview,
    canStartMaterialPlan:data.canAddMaterial&&[...viewNodes].some(node=>!tickets.has(MaterialFlow.materialTicketKey(project,node)))};
  },
  showMaterialPending(){
   const scope=this.recordScope();
   const state=this.materialPendingView(this.data,this.id,scope,!!this.__writeTarget?.readOnly);
   if(MaterialFlow.materialTickets(scope).has(MaterialFlow.materialTicketKey(this.id,this.data.form?.nodeId))){
    state['expanded.materialPlan']=false;
   }
   this.setData(state);
  },
  async sendMaterialTicket(ticket,alive){
   const tickets=MaterialFlow.materialTickets(ticket.scope), api=require('../../../api/franchise/engineering');
   ticket.state='sending';
   const slot=MaterialFlow.materialTicketKey(ticket.project,ticket.body.nodeId);
   tickets.set(slot,ticket);
   try{
    const result=await api.materials.submit(ticket.project,ticket.body,ticket.key);
    if(tickets.get(slot)===ticket){
     if(alive())tickets.delete(slot);
     else{
      ticket.state='saved';
      ticket.planId=String(result?.materialPlanId??result??'');
      if(!/^[1-9]\d*$/.test(ticket.planId))ticket.planId='';
     }
    }
    return result;
   }catch(error){
    if(tickets.get(slot)===ticket){
     if(MaterialFlow.materialTemporary(error)){
      ticket.state='unknown';
      if(alive())this.showMaterialPending();
     }else tickets.delete(slot);
    }
    throw error;
   }
  },
  async retryMaterialPlan(event){
   const scope=this.recordScope(),project=String(this.id),tickets=MaterialFlow.materialTickets(scope);
   const node=event?.currentTarget?.dataset?.nodeId||this.data.materialPlanPendingNodeId;
   const ticket=tickets.get(MaterialFlow.materialTicketKey(project,node));
   const alive=()=>!this.__inactive&&!this.__disposed&&scope===this.recordScope()
    &&String(this.id)===project&&this.data.view==='materials';
   if(!ticket||!alive())return;
   if(!this.acceptsWrite('material-plan',ticket.body,this.data.node)){
    this.showMaterialPending();
    return this.fail('原节点当前不能重试，请刷新并在原节点清单核对。');
   }
   if(ticket.state!=='unknown'||this.data.busy)return;
   this.setData({busy:true,error:'',materialPlanPending:'sending'});
   try{
    const result=await this.sendMaterialTicket(ticket,alive);
    if(!alive())return;
    const planId=String(result?.materialPlanId??result??'');
    this.__materialPlanReceipt={scope,project,planId:/^[1-9]\d*$/.test(planId)?planId:''};
    this.setData({materialPlanPending:''});
    wx.showToast({title:'已核对原材料计划',icon:'success'});
    await this.refreshOnline(true);
   }catch(error){
    if(!alive())return;
    this.showMaterialPending();
    this.setData({materialPlanReceiptUrl:''});
    this.fail(P.errorText(error));
    if(error?.postInvalid||[error?.code,error?.statusCode].some(code=>[401,403,404].includes(Number(code))))await this.refreshOnline(false);
   }finally{if(alive())this.setData({busy:false});}
  },
  attachExpense(ticket){
   this.__expenseSave=ticket;
   this.__paymentRead=(this.__paymentRead||0)+1;
   ticket.owner=this;
  },
  detachExpense(){
   const ticket=this.__expenseSave;
   if(ticket?.owner===this)ticket.owner=null;
   this.__expenseSave=null;
   this.__resumedExpense=null;
  },
  discardExpense(){
   const scope=currentExpenseScope(require('../../../api/http')),ticket=scope.tickets.get(String(this.id));
   if(ticket){
    scope.tickets.delete(ticket.id);
    const owner=ticket.owner;
    if(owner&&owner!==this&&owner.__expenseSave===ticket){
     owner.detachExpense();
     owner.setData({expenseSaveState:'',expenseSaveLabel:''});
    }
   }
   this.detachExpense();
  },
  restoreExpense(){
   if(this.data.view!=='expenses')return;
   const scope=currentExpenseScope(require('../../../api/http')),ticket=scope.tickets.get(String(this.id));
   if(ticket&&ticket!==this.__expenseSave){this.attachExpense(ticket);this.__resumedExpense=ticket;}
   else if(ticket)ticket.owner=this;
  },
  saveExpense(f){
   if(this.__inactive||this.__disposed||!this.id)return;
   const http=require('../../../api/http'),scope=currentExpenseScope(http),id=String(this.id),view=this.data.view;
   const previous=scope.tickets.get(id);
   if(previous){this.attachExpense(previous);return this.showExpenseResult();}
   if(this.__expenseSave)return;
   const form={expenseName:f.expenseName,expenseAmount:f.expenseAmount,purposeCode:f.purposeCode,note:f.note};
   const session=http.sessionGuard();
   const ticket={form,id,view,scope,key:'eng-expense-'+Date.now()+'-'+Math.floor(Math.random()*1e8),
    valid:()=>session()&&currentExpenseScope(http)===scope&&scope.tickets.get(id)===ticket,state:'sending'};
   scope.tickets.set(id,ticket);
   this.attachExpense(ticket);
   return this.sendExpense(ticket);
  },
  async sendExpense(ticket){
   if(this.__expenseSave!==ticket||ticket.owner!==this||!ticket.valid())return;
   this.setData({expenseSaveState:'sending',expenseSaveLabel:expenseLabel(ticket.form),error:''});
   ticket.state='sending';
   try{
    await P.perform('expense-register',ticket.id,ticket.form,null,ticket.key);
    if(!ticket.valid())return;
    ticket.state='saved';
   }catch(e){
    if(!ticket.valid())return;
    const code=Number(e?.code);
    ticket.state=!Number.isFinite(code)||code===-1||code>=500&&code<600||code===1099000000?'unknown':'failed';
    ticket.error=P.errorText(e?.data?.data||e?.data||e);
   }
   const owner=ticket.owner;
   if(owner&&!owner.__inactive&&!owner.__disposed)return owner.showExpenseResult();
  },
  showExpenseResult(){
   const ticket=this.__expenseSave;
   if(!ticket)return false;
   if(ticket.owner!==this||!ticket.valid()||String(this.id)!==ticket.id||this.data.view!==ticket.view){
    this.detachExpense();this.setData({expenseSaveState:'',expenseSaveLabel:''});return false;
   }
   if(ticket.state==='sending'||ticket.state==='unknown'){
    this.setData({expenseSaveState:ticket.state,expenseSaveLabel:expenseLabel(ticket.form)});return true;
   }
   const resumed=this.__resumedExpense===ticket;
   ticket.scope.tickets.delete(ticket.id);
   this.detachExpense();
   this.setData({expenseSaveState:'',expenseSaveLabel:'',
    ...(ticket.state==='saved'?{'form.expenseName':'','form.expenseAmount':'','form.note':''}:{error:ticket.error})});
   if(ticket.state==='saved'){
    wx.showToast({title:'费用已保存',icon:'success'});
    return this.refreshOnline(true);
   }
   wx.showToast({title:ticket.error,icon:'none'});
   if(!resumed||this.data.p)return true;
   // A reopened page may not have loaded the project yet. Load first, then offer the old draft for editing.
   const http=require('../../../api/http'),epoch=this.__accessEpoch||0;
   return Promise.resolve(this.refreshOnline()).then(()=>{
    if((this.__accessEpoch||0)!==epoch||this.__disposed||this.__inactive||this.__expenseSave||this.data.view!==ticket.view||String(this.id)!==ticket.id
      ||currentExpenseScope(http)!==ticket.scope||!this.data.p||!this.data.own)return;
    const restored={error:ticket.error};
    for(const key of ['expenseName','expenseAmount','purposeCode','note'])restored['form.'+key]=ticket.form[key]??'';
    const index=(this.data.purposes||[]).findIndex(item=>item.code===ticket.form.purposeCode);
    if(index>=0){restored.purposeIndex=index;restored.purposeLabel=this.data.purposes[index].label;}
    this.setData(restored);
   });
  },
  retryExpense(){
   const ticket=this.__expenseSave;
   if(this.__inactive||!ticket?.valid()||ticket.state!=='unknown')return;
   return this.sendExpense(ticket);
  },
  retryStart(){return StartRecord.retry(this,require('../../../api/http'),require('../../../api/franchise/engineering'));},
 retrySite(){return SiteRecord.retry(this,require('../../../api/http'),require('../../../api/franchise/engineering'));},
 setAsideSiteReceipt(){return SiteRecord.setAside(this,require('../../../api/http'));},
  retryPayment(){return Payments.retry(this);},
  reloadPayment(){if(!this.data.busy&&!this.data.paymentUncertain)return this.refreshOnline(false);},
  perform(e){if(this.__expenseSave||this.data.busy||this.data.paymentUncertain||this.data.paymentConflict||this.data.managerTransferPending)return; // 本地 R.run 分支已下线：无条件在线；离线态 fields/actions 为空天然禁用
  const action=e.currentTarget.dataset.action,f={...this.data.form};
   if(action==='arrival'&&f.supplyReview)return this.fail(f.supplyReview);
   if(action==='material-plan'&&f.files?.length&&!this.data.supportsMaterialPlanPhotos){
    return this.fail('当前服务暂时无法保存材料图片，请重新加载工程后再试');
   }
   if(action==='material-plan'&&!this.data.supportsMaterialUsageAreas&&(f.usageAreas?.length||String(f.customUsageArea||'').trim())){
    return this.fail('当前服务暂时无法保存使用部位，请重新加载工程后再试');
   }
 if(action==='node'&&this.data.canSubmitInspection&&(!f.date||!String(f.note||'').trim()||!f.files?.length)){
    return this.fail('请填写完成日期、验收说明并上传凭据');
   }
   if(['node-start','node','site','node-correct','node-reopen'].includes(action))f.nodeId=this.data.node&&this.data.node.id;
   if(action==='material-terms')f.file=f.termsFile;
   if(action==='material-followup')return this.performOnline(action,{planId:f.planId,note:f.materialFollowupNote,promiseDate:f.materialFollowupDate},this.data.node,e.currentTarget.dataset);
   if(action==='material-adjust')Object.assign(f,{reason:f.adjustReason,date:undefined});
   if(action==='arrival-correct')Object.assign(f,{receiptId:f.correctId,actual:f.correctActual,reason:f.correctReason,date:undefined});
   if(action==='site-correct')Object.assign(f,{recordId:f.siteId,note:f.siteNote,file:f.siteFile,reason:f.siteReason,date:undefined});
   if(action==='node-correct')Object.assign(f,{date:f.nodeDate,note:f.nodeNote,file:f.nodeFile,reason:f.nodeReason});
   if(action==='node-reopen')Object.assign(f,{reason:f.nodeReason,date:undefined});
   return this.performOnline(action,f,this.data.node,e.currentTarget.dataset);},
 acceptsWrite(action,form,node,control){
  const views={prepare:['prepare'],project:['plan'],start:['start'],funding:[],node:['node-start','node','site','node-correct','node-reopen','site-correct'],delay:['delay'],materials:['material-plan'],
    material:['arrival','material-adjust','material-terms','material-followup','arrival-correct'],collection:['collect','declare','dunning'],
    closure:['deliver','settle','archive'],expenses:['expense-register','expense-terms','expense-revise','expense-cancel']};
  if(views[this.data.view]&&!views[this.data.view].includes(action))return false;
  const required=Object.keys(views).find(view=>views[view].includes(action));
  if(!required)return true;
  const target=this.__writeTarget,data=this.data;
  if(!target||target.readOnly||this.__inactive||this.__disposed||target.scope!==this.recordScope()
    ||required!==target.view||data.view!==target.view||target.project!==this.id||String(data.p?.id)!==String(target.project))return false;
  if(control?.projectId && String(control.projectId)!==String(target.project))return false;
  if(control?.objectId && String(control.objectId)!==String(data.writeObject||form.nodeId))return false;
  if(required==='closure'&&action!==data.closure?.action)return false;
  if(required==='material'){
    if(!target.planId||target.planId!==data.plan?.id||target.planId!==form.planId||data.plan.cancelled)return false;
    if(action==='material-followup')return data.canMaterialFollowup;
    if(target.materialId && !form.lines.every(line=>line.id===target.materialId && String(line.supplyId||'')===target.supplyId))return false;
    if(action==='material-adjust'||action==='material-terms'){
      const terms=action==='material-terms';
      if(!(terms?data.canTerms:data.canAdjust))return false;
      const lines=new Map(data.plan.lines.map(line=>[line.id,line]));
      return form.lines.every(line=>{
        const original=lines.get(line.id);
        if(!original||original.supplyId!==line.supplyId)return false;
        if(terms)return !line.unitPrice||original.termsEditable;
        return !String(line.adjust??'').trim()||!original.locked;
      });
    }
    if(action==='arrival-correct')return data.arrivals.some(row=>row.canCorrect&&row.id===form.correctId);
    if(target.supplyId&&form.supplyId!==target.supplyId)return false;
    if(!data.form.supplyOptions.some(row=>row.id===form.supplyId))return false;
  }
  if(required==='node'||required==='delay'){
    if(!target.nodeId||node?.id!==target.nodeId||data.node?.id!==target.nodeId)return false;
    if(action==='node-start'&&form.nodeId!==target.nodeId)return false;
    if(action==='site'&&data.siteNodeOptional&&form.siteNodeId
      &&!data.siteNodeOptions?.some(row=>row.id===form.siteNodeId))return false;
    if(action==='site-correct')return data.siteRecords.some(row=>row.canCorrect&&row.id===form.siteId);
  }
  if(required==='materials'&&(!data.materialNodes.some(row=>row.id===form.nodeId)||target.nodeId&&form.nodeId!==target.nodeId))return false;
  if(required==='collection'&&(!target.installmentId||form.stageId!==target.installmentId||form.stage!==target.stage
    ||!data.installments.some(row=>row.stageId===target.installmentId&&row.key===target.stage)))return false;
  return data.actions.some(row=>row.action===action);
 },
 pickArrival(e){const r=this.data.arrivals.find(r=>r.id===e.currentTarget.dataset.id);if(r)this.setData({'form.correctId':r.id,'form.correctActual':String(r.actual),'form.correctReason':''});},
 pickArrivalQuality(e){if(!this.data.busy){const qualityIndex=Number(e.detail.value);this.setData({'form.quality':qualityIndex===1?'不合格':'合格',qualityIndex});}},
 supplyPick(e){ // R4 P1-2/R5：到货供应事项显式选定（picker index→id+label 预计算——WXML 只读字段）
  const idx=Number(e.detail.value),opts=(this.data.form&&this.data.form.supplyOptions)||[];
  if(!opts[idx]||this.data.busy)return;
  const f=this.data.form;
  if(f.supplyId===opts[idx].id)return;
  const patch={'form.supplyId':opts[idx].id,'form.supplyLabel':opts[idx].label,supplyIndex:idx};
  if(f.supplyId||f.supplyReview){
   this.__fileSelectionGeneration=(this.__fileSelectionGeneration||0)+1;
   for(const [key,value] of Object.entries(P.emptyArrival(localDate())))patch['form.'+key]=value;
   Object.assign(patch,{'fileNames.file':'',qualityIndex:0,error:''});
  }
  this.setData(patch);
 },
 pickPurpose(e){if(this.__expenseSave)return; // 费用用途枚举 picker（LABOR/TRAVEL/OTHER——Codex R2 P2：code 与显示 label 同步更新）
  const i=Number(e.detail.value),p=(this.data.purposes||[])[i];
  if(p)this.setData({'form.purposeCode':p.code,purposeLabel:p.label,purposeIndex:i});
 },
 pickCollectionMethod(e){
  if(this.data.busy||this.data.view!=='collection')return;
  const index=Number(e.detail.value);
  const options=(this.data.fields||[]).find(row=>row.key==='method')?.options||[];
  const option=options[index];
  if(option)this.setData({'form.method':option.value,'form.methodLabel':option.label,collectionMethodIndex:index,error:''});
 },
 expensePayable(e){
  if(this.__expenseSave||this.data.busy||this.data.view!=='expenses'||!this.data.expenseFinanceUrl
      ||this.__recordScope!==this.recordScope())return;
  const row=this.data.expenseRows.find(item=>item.id===String(e.currentTarget.dataset.id));
  if(!row?.payableId)return;
  Nav.open('/pages/admin/finance-desk/index?view=flows&tab=payables&homePayable='
    +encodeURIComponent(row.payableId)+'&projectId='+encodeURIComponent(String(this.id)));
 },
 expenseMode(e){
  if(this.__expenseSave||this.data.busy||this.data.view!=='expenses')return;
  const {id,mode='register'}=e.currentTarget.dataset;
  const row=(this.data.expenseRows||[]).find(item=>item.id===id);
  const permission={terms:'canTerms',revise:'canRevise',cancel:'canCancel'}[mode];
  if(mode==='register' ? !this.data.own && this.data.expenseMode==='register' : !permission||!row?.[permission]) return;
  this.setData({expenseMode:mode,error:'','form.expenseId':row?row.id:'','form.expenseName':row?row.name:'',
   'form.supplier':'','form.basis':'','form.newAmount':'','form.note':'','form.cancelReason':''});
  this.refreshOnline(false); // 不重置 form（保留目标 expenseId），仅按新 mode 重建 fields/actions
 },
 pickSite(e){
   const r=this.data.siteRecords.find(row=>row.canCorrect&&row.id===e.currentTarget.dataset.id);
   if(r)this.setData({'form.siteId':r.id,'form.siteNote':r.note,'form.siteFile':null,'form.siteReason':'','fileNames.siteFile':'',error:''});
 },
 cancelCorrection(){this.setData({'form.correctId':'','form.siteId':''});},
 go(e){
  if(this.__recordScope!==undefined&&this.__recordScope!==this.recordScope()){this.onShow();return;}
  const d=e.detail&&e.detail.item||e.currentTarget.dataset;if(d.url)Nav.open(d.url);
 },
 openProjectLedger(){
  const http=require('../../../api/http'), post=require('../../../api/auth').currentApiPost();
  const identity=String(http.currentPostId())+':'+http.sessionGeneration(), project=this.data.p;
  if(this.__disposed||this.__inactive||this.__identity!==identity||!project
     ||String(project.id)!==String(this.id)||String(project.projectId)!==String(this.id))
   return this.fail('项目或身份已更新，请刷新后重新进入项目账本');
  if(post?.orgType==='store'&&this.data.projectLedgerUrl)Nav.open(this.data.projectLedgerUrl);
 },
 pickDelayOwner(e){if(this.data.busy||(this.data.view==='delay'&&Delay.held(this)))return;const delayOwnerIndex=Number(e.detail.value),p=(this.data.handlers||[])[delayOwnerIndex];if(p)this.setData({'form.delayOwnerUserId':String(p.id),'form.delayOwnerName':p.name,delayOwnerIndex});},
 editCamera(e){if(!this.data.canManageCameras)return;const c=this.data.cameras.find(c=>String(c.id)===String(e.currentTarget.dataset.id));this.setData({cameraFormOpen:true,playbackUrl:'',playingCameraId:'','form.cameraId':c?.id||'','form.cameraName':c?.name||'','form.cameraLocation':c?.location||'','form.cameraUrl':'','form.cameraEnabled':c?c.enabled:true});},
 closeCameraForm(){this.setData({cameraFormOpen:false,'form.cameraUrl':''});},
 toggleCameraEnabled(){this.setData({'form.cameraEnabled':!this.data.form.cameraEnabled});},
 async playCamera(e){
  const cameraId=String(e.currentTarget.dataset.id),http=require('../../../api/http'),guard=http.requestGuard('camera-playback'),post=http.currentPostId(),id=this.id;
  const alive=()=>guard()&&!this.__disposed&&!this.__inactive&&id===this.id&&String(http.currentPostId())===String(post);
  this.setData({playingCameraId:cameraId,playbackUrl:'',playbackError:'',playbackLoading:true});
  try{const r=await require('../../../api/franchise/engineering').cameras.playback(id,cameraId);if(alive())this.setData({playbackUrl:r.url,playbackLoading:false});}
  catch(e){if(alive())this.setData({playbackLoading:false,playbackError:P.errorText(e)||'暂时无法加载画面'});}
 },
 cameraVideoError(){this.setData({playbackError:'画面暂时不可用，请核对摄像头网络或更新播放地址',playbackLoading:false});},
 cameraVideoReady(){this.setData({playbackError:'',playbackLoading:false});},
 reloadCameras(){this.refreshOnline(false);},
 async reloadFollowups(){
   if(!this.data.followupsUnavailable||this.__historyReload||this.data.busy||this.__inactive||this.__disposed)return;
   if(!['collection','material'].includes(this.data.view))return;
   const target=this.__writeTarget, {view,form,plan}=this.data, id=this.id;
   if(!target||target.scope!==this.recordScope()||target.view!==view||target.project!==id)return;
   const read=this.__paymentRead;
   const current=()=>!this.__disposed&&!this.__inactive&&!this.data.busy&&read===this.__paymentRead
     &&target===this.__writeTarget&&target.scope===this.recordScope()&&id===this.id&&view===this.data.view
     &&form.stage===this.data.form.stage&&plan?.id===this.data.plan?.id;
   this.__historyReload=true;
   try{
     // Retry history only: rebuilding recordView would clear unsaved adjustments.
     const rows=await P.loadFollowups(id);
     if(!current())return;
     if(!rows){wx.showToast({title:'记录暂未载入，请重试',icon:'none'});return;}
     const {dunning,materialFollowups}=P.followupRows(rows,this.data.installments);
     const stage=this.data.installments.find(row=>row.key===form.stage)?.key;
     this.setData({followupsUnavailable:false,...(view==='collection'
       ? {dunning:dunning.filter(row=>row.stage===stage)}
       : {materialFollowups:materialFollowups.filter(row=>row.planId===plan?.id)})});
   }catch(error){
     if(!current())return;
     // Permission or project loss: revoke the old write target instead of restoring its draft.
     this.__writeTarget=null;
     this.setData({p:null,hub:null,form:{},fields:[],actions:[],dunning:[],materialFollowups:[],error:P.errorText(error)});
   }finally{this.__historyReload=false;}
 },
 reloadProject(){this.__previewClosed=false;return this.refreshOnline(true);},
 home(){Nav.open('/pages/build/home/index');},back(){Nav.back();},
 fail(error){this.setData({error});wx.showToast({title:error,icon:'none'});}
});
