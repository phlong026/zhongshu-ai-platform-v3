const {money:displayFinanceMoney}=require('../../../utils/finance-workbench-view');
const D=require('../../../utils/finance-desk'),X=require('../../../utils/access'),N=require('../../../utils/page-navigation');
const auth=require('../../../api/auth');
const financeApi=require('../../../api/finance');
const apiScope=require('../../../utils/api-scope');
const httpApi=require('../../../api/http'); // M08-T02：loadPlatformFinance 乱序守卫用
const isStoreManager=post=>post?.orgType==='store'&&['engineer','project-manager'].includes(post.roleCode);
const isStoreOwner=post=>post?.orgType==='store'&&['boss','owner'].includes(post.roleCode);
const FinancePeriod=()=>require('../../../utils/finance-home-period');
const isStoreFinance=post=>post?.orgType==='store'&&['finance','finance-lead'].includes(post.roleCode);
const financeDenied=e=>e&&(e.postInvalid||[e.code,e.status,e.statusCode].some(value=>[401,403,1103000002].includes(Number(value))));
const PAGE_SIZE=100; // M5 F3：台账本地分页（指标/选择器仍全量——口径无损）
const PF=require('../../../utils/platform-finance');
const WRPage=require('../../../utils/work-reports-page');
function syncFinReport(page,next){
 if(page.data.deskHome)page.setData({'deskHome.finReport':next});
}
function resetFinReport(page,reportType=page.data.finReport?.reportType){
 const report=page.data.finReport;
 if(!report||report.status==='idle'&&report.reportType===reportType)return;
 WRPage.invalidate(page,'finReport','FIN',reportType,true,next=>syncFinReport(page,next));
}
function financeDetails(receipts,payments,refunds,payables){
 const refundTotals=PF.refundTotals(refunds);
 const payableById=new Map((payables||[]).map(q=>[String(q.id),q]));
 const refundable=(receipts||[]).filter(r=>r.status==='已登记'&&!r.deleted&&!PF.isFundMovement(r)&&!PF.isEmployeeRecovery(r)).map(r=>({id:r.id,label:r.name+' ¥'+PF.yuan(r.amountCents),amountCents:r.amountCents,date:r.receivedDate,refundableCents:r.amountCents-(refundTotals.receipts.get(String(r.id))??0)}));
 const expenseRefundable=(payments||[]).filter(p=>p.status==='已核实'&&!PF.isFundMovement(payableById.get(String(p.payableId)))).map(p=>({id:p.id,label:'付款#'+p.id+' ¥'+PF.yuan(p.amountCents)+(p.payDate?' · '+p.payDate:'')+(p.transactionNo?' · '+p.transactionNo:''),amountCents:p.amountCents,date:p.payDate,refundableCents:p.amountCents-(refundTotals.payments.get(String(p.id))??0)}));
 const payableOptions=PF.payableProgress(payables,payments,refunds,receipts).filter(p=>p.canPay).map(p=>({id:p.id,sourceType:p.sourceType,label:(p.name||({FULL:'设计费',FIRST:'设计首款',TAIL:'设计尾款',engineering:'材料采购'}[p.stage])||p.stage||p.recipient||'费用付款')+' 未付 ¥'+(PF.yuan(p.remainingCents)||'0.00'),totalCents:p.totalCents,paidCents:p.paidCents,remainingCents:p.remainingCents}));
 return {facts:{receipts,payments,refunds,payables,refundTotals},register:{payables:payableOptions,refundable,expenseRefundable}};
}
function bankMatchRows(flows, receipts){
 const candidatesByAmount=new Map();
 const sameScope=(a,b)=>['companyId','tenantId'].every(k=>a[k]==null||b[k]==null||String(a[k])===String(b[k]));
 for(const r of receipts||[]){
  if(r.deleted||r.status!=='待登记'||r.sourceType==='design'||!Number.isSafeInteger(r.amountCents))continue;
  const group=candidatesByAmount.get(r.amountCents)||[];
  group.push({id:String(r.id),companyId:r.companyId,tenantId:r.tenantId,label:[r.name+' ¥'+PF.yuan(r.amountCents),'原单 '+r.id,r.projectName||(r.projectId?'工程 '+r.projectId:r.customerName),r.receivedDate].filter(Boolean).join(' · ')});
  candidatesByAmount.set(r.amountCents,group);
 }
 return (flows||[]).filter(f=>f.status==='待匹配'&&!f.deleted).map(f=>{
  const candidates=(candidatesByAmount.get(f.amountCents)||[]).filter(r=>sameScope(f,r)).map(({id,label})=>({id,label}));
  return {...f,id:String(f.id),candidates,choices:[{id:'',label:'请选择对应待登记收款'},...candidates]};
 });
}
const todoViews=new Set(['desk','tasks','progress']);
const TODO_REFRESH_MS=30000;
// Batch A：项目账本仅在可见页低频兜底刷新；写后事件与 onShow 仍负责即时一致性。
const BOOK_REFRESH_MS=30000;
const PTPage=require('../../../utils/platform-todos-page'); // M+：API 态 tasks 视图/工作台待办接平台待办
const perfApi=require('../../../api/franchise/performance'); // M+：月末对账改走平台 operating.reconcile
function financeWebLink(){
 try{return FrLink.buildFromContext(wx.getStorageSync(FrLink.STORAGE_KEY),'/fr/finance');}
 catch(error){return '';}
}
const FrLink=require('../../../utils/fr-web-link'); // P1 §5.4：/fr Web 协同链接（复制不携凭据）
const views={'design-fees':'原设计费用',desk:'财务工作台',flows:'收支',profile:'我的',projects:'项目账本',book:'项目账本',reimbursements:'报销办理',progress:'正在办理',partners:'加盟商往来',project:'项目账本',partner:'加盟商往来',statement:'设计款到账进度',tasks:'财务办理'};
const accountingNoticeId=row=>row?.clickable===false&&/^fr-project-accounting-review:hold:([1-9]\d{0,18})$/.exec(row.key)?.[1]||'';
const clean=()=>({accountingNotices:[],rows:[],detail:null,partner:null,statement:null,tasks:[],filters:[],stats:[],ready:false,error:''});
const displayMetricValue=value=>value==='—'?'—':displayFinanceMoney(Math.round(Number(value||0)*100));
const platformMetricCards=(m,taskCount=0)=>[{label:'已登记收款',value:displayMetricValue(m.received),url:D.url('flows','',{tab:'ledger'})},{label:'已登记付款',value:displayMetricValue(m.paid),url:D.url('flows','',{tab:'ledger'})},{label:'收支净额',value:displayMetricValue(m.net),url:D.url('flows','',{tab:'ledger'})},{label:'待办事项',value:taskCount,taskMetric:true,url:D.url('tasks')}];
// P1 批6：台账行来源前缀（r-=收款 p-=付款 f-=退款）→ 撤销动作按来源判定
const sourceKindOf=key=>key&&key.indexOf('r-')===0?'receipt':(key&&key.indexOf('p-')===0?'payment':'refund');
const {routeValue}=require('../../../utils/view-container');
const closingMoney=cents=>{
 const digits=String(Math.abs(cents)).padStart(3,'0');
 return (cents<0?'-':'')+digits.slice(0,-2).replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+digits.slice(-2);
};
const closingRow=(label,amountCents,count)=>({
 label,amountCents,value:Number.isSafeInteger(amountCents)?closingMoney(amountCents):'待核',count
});
function cancelMonthClosingExport(page){
 if(!page.__monthClosingExport)return;
 page.__monthClosingExport=null;
 if(!page.__disposed)page.setData({monthClosingExportBusy:false});
}
const closingRows=s=>!s?[]:s.legacy?[
 closingRow('原确认收款',s.incomeCents,s.receiptCount),
 closingRow('原确认净流出',s.paidCents,s.paymentCount),
 closingRow('原确认结余',s.netCents)
]:[
 ['已登记收款','grossReceipts'],
 ...(Number.isSafeInteger(s.employeeRecoveryCents)&&s.employeeRecoveryCents>0&&Number.isSafeInteger(s.employeeRecoveryCount)&&s.employeeRecoveryCount>0?[['其中：员工归还多领报销','employeeRecovery']]:[]),
 [s.employeeRecoveryRefundCents>0?'退款流出':'客户退款','clientRefunds'],
 ...(s.employeeRecoveryRefundCents>0&&Number.isSafeInteger(s.employeeNetRecoveryCents)?[['其中：员工归还退款','employeeRecoveryRefund'],['当月员工净归还','employeeNetRecovery']]:[]),
 ['净实收','netReceived'],
 ['公司实付（含报销）','companyPaid'],['支出退回公司','companyReturned'],['公司净支出','netCompanyPaid'],
 ['收支结余','net'],['员工垫付','employeeAdvance'],['垫付退回员工','employeeReturned']
].map(([label,key])=>closingRow(label,s[key+'Cents'],s[key+'Count']));
const closingTime=value=>{if(!value)return '';const [time]=confirmationTime(value);return Number.isFinite(time)?new Date(time+8*3600000).toISOString().slice(0,16).replace('T',' '):String(value);};
const confirmationTime=value=>{const text=String(value||''),fraction=text.match(/\.(\d+)/),time=Date.parse(text.replace(/\.(\d+)/,(_,digits)=>'.'+digits.padEnd(3,'0').slice(0,3)));return [time,((fraction&&fraction[1])||'').padEnd(9,'0').slice(3,9)];};
const isNewerConfirmation=(left,right)=>{if(!left)return false;const [a,af]=confirmationTime(left.updateTime),[b,bf]=confirmationTime(right.updateTime);return a>b||(a===b&&af>bf);};
Page({
 data:{receivableCards:[],canCreatePreBook:false,bookSearchActive:false,financeProfileIdentityPending:false,headquartersFinanceTabs:false,workbenchReady:false,workbenchError:'',bookEmployeeFactsLoading:false,reimbursementRows:[],journeyReimbursements:[],journeyReimbursementCounts:[],reimbursementPanel:null,homeStageNotice:'',homeStageRetry:false,financeTodoState:{loading:true},projectLedgerSection:'',financeRefreshing:false,monthClosingExportBusy:false,platformNotice:'',voidNotice:'',ledgerError:'',bankReceiptIds:{},...clean(),view:'flows',title:'收支',keyword:'',filter:'all',category:'全部类别',statusFilter:'全部状态',due:'',flowTab:'receivables',flowScope:'period',sort:'到期优先',statusOptions:['全部状态'],categoryOptions:['全部类别']},
 onLoad(o={}){PTPage.init(this);WRPage.init(this,'finReport','FIN');this.__ledgerRouteIdentity=apiScope();const bankFlowId=/^[1-9]\d{0,18}$/.test(String(o.bankFlowId||''))?String(o.bankFlowId):'';this.options={...o,bankFlowId,bookScope:routeValue(o.bookScope)};this.id=routeValue(o.id);if(['payables','payments'].includes(o.section))this.setData({projectLedgerSection:o.section});const post=httpApi.token()?auth.currentApiPost():null,actor=post?{role:post.roleCode,orgType:post.orgType}:X.context(),financeRole=['finance','finance-lead'].includes(actor.role);this.setData({bankFlowId,financeProfileIdentityPending:isStoreFinance(post)&&o.view==='profile',headquartersFinanceTabs:!!post&&financeRole&&actor.orgType==='headquarters',selectedMonth:/^\d{4}-(0[1-9]|1[0-2])$/.test(o.month||'')?o.month:'',view:views[o.view]?o.view:(financeRole?'desk':'flows'),flowTab:bankFlowId?(actor.orgType==='headquarters'?'ledger':'receivables'):['receivables','payables','ledger','reconcile'].includes(o.tab)?o.tab:actor.orgType==='headquarters'?'payables':'receivables',flowScope:['all','current'].includes(o.scope)?o.scope:'period',filter:routeValue(o.filter)||'all',category:routeValue(o.category)||'全部类别',due:o.due||'',taskType:o.taskType||'',stage:o.stage==='first'?'first':'tail',version:o.version||''});},
 beginFinanceBusy(){
  if(this.data.busy)return null;
  const token={};this.__financeBusyOwner=token;this.setData({busy:true});return token;
 },
 ownsFinanceBusy(token){return !!token&&this.__financeBusyOwner===token;},
 finishFinanceBusy(token,patch={}){
  if(!this.ownsFinanceBusy(token))return false;
  this.__financeBusyOwner=null;this.setData({busy:false,...patch});return true;
 },
 syncFinanceIdentity(financeIdentity){
  if(this.__financeIdentity===financeIdentity)return false;
  resetFinReport(this,'DAILY');
  const resetFlowScroll=this.__financeIdentity&&this.data.journeyEnabled&&this.data.view==='flows'&&!this.__financeHidden;
  this.__flowOffsets=null;this.__flowTabChange=null;
  this.__rawReceivableStages=null;this.__receivableViewScope=null;this.__receivableCollapsed=null;
  this.__financeReadEpoch=(this.__financeReadEpoch||0)+1;this.clearFinanceSnapshot();this.__financeIdentity=financeIdentity;this.__messageSourceOpened=false;this.__homeStageOpened=false;this.__homeStageLedgerState='';this.__homeStageWorkbenchFailed=false;this.__homePayableOpened=false;this.__homePayableRouteError=false;this.__designReceipt=null;this.__financeLoadedIdentity='';this.__workbenchLoadedIdentity='';this.__journeyProgress=null;PTPage.invalidate(this,true);this.setData({bankReceiptIds:{},homeStageNotice:'',homeStageRetry:false,financeTodoState:{loading:true},financeSelection:null,cashPendingCount:null});
  this.__financeProjectBooks=null;this.setData({receivableCards:[],canCreatePreBook:false,bookSearchActive:false,workbenchReady:false,materialProjects:[],materialScope:'',financeProjectReady:false,cashAssignmentNotice:''});
  // 身份变化使旧锁owner与登记代次同时失效；旧Promise只能清自己的token，不能覆盖新岗位状态。
  this.__financeBusyOwner=null;this.bankConfirmIdem=null;this.bankConfirmIdemCtx=null;this.__bankConfirmRetry=null;this.setData({bankConfirmRetry:false});this.__reconcileRequest=null;this.__monthClosingSeq=(this.__monthClosingSeq||0)+1;this.setData({monthClosing:null});
  this.__declarationPending=null;this.__declarationFormAlive=null;this.__collectionReturnRequests=null;this.setData({declarationForm:null,declarationPending:false});
  this.__allocationCandidateRequest=null;
  this.__deskDetailRequest=null;
  this.clearExpenseReview?.();
  this.wbGeneration=(this.wbGeneration||0)+1;this.setData({wbForm:null,wbBusy:false,workbenchBooks:[],reimbursementRows:[],workbenchStaff:[],collectionDeclarations:[],financialStages:[],bookResult:null,bookEntryRows:[],bookEntryDetail:null,bookEntries:[],bookSummary:[],bookEmployeeRows:[],bookScope:'',bookName:'',bookNet:'—',bookCost:'—',bookAccounting:null,bookAccountingUrl:'',bookLoading:false,bookError:'',canLinkBook:false,bookCollectionUrl:'',bookExpensesUrl:'',bookPayablesUrl:'',allocationReceipts:[],allocationReceiptsLoading:false,allocationReceiptsError:'',allocationReceiptHint:''});this.registerIdem=null;this._registerSeq=(this._registerSeq||0)+1;this._correctionCtx=null;
  this.__financeFacts=null;this.__journeyCash=null;this.__commissionStages=null;this.__messageWorkbenchReady=false;this.__entryOrigin=null;this.__entryOptions=null;this.setData({
   companyLedger:null,bookMonthLabel:'',bookPendingPayables:[],bookDepositStage:'',ledgerFundError:'',
   ledgerSplit:null,ledgerFundsForm:null,ledgerFundRows:[],ledgerFundHistory:[],ledgerFundPending:[],ledgerFundLookup:'',ledgerFundLookupError:'',ledgerFundTruncated:false,bookAfterSaleScope:'',ledgerFundReceivable:'',ledgerSpending:false,ledgerCategoryOpen:false,bookMonth:'',financeListedCount:0,journeyEnabled:false,journeyResult:null,journeyChoice:null,journeyCashRows:[],journeyCashTotal:0,journeyPayables:[],journeyPayableCount:0,journeyDeclarations:[],journeyReimbursements:[],journeyReimbursementCounts:[],reimbursementPanel:null,journeyProgress:[],journeyAccounts:[],receiptDirectory:null,hasReceiptReasons:false,hasReceiptPayers:false,journeyTotals:null,journeyDeclaration:null,platformFinance:null,platformRegister:null,reconciliation:null,deskHome:null,busy:false,designFeeRows:[],designReceiptForm:null,designReceiptBusy:false,financeProjects:[],financeProjectTotal:0,financeProjectLoading:false,financeProjectError:'',projectBookName:'',projectBookNet:'—',projectLedgerEntries:[],projectLedgerSummary:[],projectLedgerTotal:0,ledgerProjectLoading:false,registerType:'',registerForm:{},registerBusy:false,paymentPending:false,paymentRetry:false,paymentNotice:''});
  if(resetFlowScroll){this.__navigationScrollTop=0;wx.pageScrollTo({scrollTop:0,duration:0});}
  return true;
 },
 onShow(){
  this.__disposed=false;this.__financeHidden=false;if(!this.__designFinance){require('./design-finance')(this,financeApi);this.__designFinance=true;}
  require('../../../utils/finance-keyboard').start(this);
  const financeIdentity=apiScope();this.syncFinanceIdentity(financeIdentity);
  const activePost=auth.currentApiPost();this.setData({hq:!!activePost&&activePost.orgType==='headquarters',headquartersFinanceTabs:activePost?.orgType==='headquarters'&&['finance','finance-lead'].includes(activePost.roleCode),company:activePost&&activePost.orgName||'',financeStatusBar:wx.getWindowInfo?.()?.statusBarHeight||20});
  clearInterval(this.__bookRefreshTimer);
  this.__bookRefreshTimer=setInterval(()=>{
   if(this.data.view!=='book'||this.syncFinanceIdentity(apiScope()))return;
   if(this.canRefreshVisibleBook())return this.loadBookLedger(true);
  },BOOK_REFRESH_MS);
  this.__bookRefreshTimer?.unref?.();
  clearInterval(this.__financeTodoTimer);
  this.__financeTodoTimer=setInterval(()=>{if(this.data.platformApiMode&&todoViews.has(this.data.view))this.loadFinanceTasks(false);},TODO_REFRESH_MS);
  this.__financeTodoTimer?.unref?.();
  this.setData({ sourceReturn: this.options?.fromExpenseReview === '1' || this.options?.fromCashLedger === '1' });
  if(this.data.view==='design-fees'){
   const commission=String(this.options.commissionId??''),version=String(this.options.submissionVersion??'');
   const allowed=this.canViewOriginalDesignFees();
   this.setData({ready:true,title:views['design-fees'],designFeeRows:[],designFeeError:allowed?'':'当前岗位无权查看或原委托信息不完整，请返回原委托',designFeeStatus:allowed?'loading':'error',designFeeOriginalAllowed:!!allowed,
       designFeeOriginalLabel:allowed?'委托 '+commission+' · V'+version:''});
   if(allowed)this.loadOriginalDesignFees();
   return;
  }
  if(this.data.view==='profile'&&((this.data.loggedIn===null&&this.__profileRecovery)||['finance','finance-lead'].includes(activePost?.roleCode)))return this.showFinanceProfile();
  const boss=activePost&&['boss','owner'].includes(activePost.roleCode);
  const financeAudit=this.options?.readOnly==='1'&&['finance','finance-lead'].includes(activePost?.roleCode);
  const manager=isStoreManager(activePost) && this.data.view==='project';
  if(boss||manager||financeAudit||this.__readOnlyLedgerIdentity){
   if(!this.__readOnlyLedgerIdentity)this.__readOnlyLedgerIdentity=this.__ledgerRouteIdentity;
   const allowed=(boss||manager||financeAudit)&&activePost.orgType==='store'&&this.data.view==='project'&&/^[1-9]\d*$/.test(this.id)&&this.__readOnlyLedgerIdentity===financeIdentity;
   this.setData({...clean(),projectLedgerReadOnly:true,projectLedgerManager:manager,projectLedgerOwner:isStoreOwner(activePost),
    projectLedgerFinance:isStoreFinance(activePost)&&this.options?.fromLedger==='1',projectLedgerAccess:null,projectOwnerAccounting:null,projectAccessBusy:false,projectAccessError:'',
    platformApiMode:allowed,platformFinance:null,platformRegister:null,reconciliation:null,refundVoidable:false,ready:allowed,title:views.project,error:allowed?'':'当前岗位或项目入口无访问权限',platformNotice:''});
   if(allowed)this.loadProjectLedger();
   return;
  }
  this.setData({projectLedgerReadOnly:false});
  if(this.data.view==='project'&&activePost&&['finance','finance-lead'].includes(activePost.roleCode)){this.options={...this.options,view:'book',bookScope:'project:'+this.id};this.setData({view:'book'});}
  if(!this.__platformActions)require('./platform-actions')(this,financeApi,PF),this.__platformActions=true;if(!this.__workbench){require('./workbench')(this,financeApi);this.__workbench=true;}this.installWorkbenchActions();if(!this.__journey){require('./journey')(this,financeApi);this.__journey=true;}if(!this.__financeFlowAttached){const flowPage=require('./finance-flow-page');if(flowPage?.attach){flowPage.attach(this,financeApi,{pageSize:PAGE_SIZE});this.__financeFlowAttached=true;}}this.setData({canCopyFrLink:!!financeWebLink(),journeyEnabled:activePost&&activePost.orgType==='store'&&['finance','finance-lead'].includes(activePost.roleCode)&&this.options.messageType!=='design_fee'});
  this.resumePayment();
  if(this.options?.payrollRecord)this.openPayrollExpense();
  if(!this.__ptSyncHook){const rawSetData=this.setData.bind(this);this.setData=(obj,cb)=>{rawSetData(obj,()=>{if(obj&&obj.platformTodos)this.syncPlatformTasks();if(cb)cb();});};this.__ptSyncHook=true;} // 平台待办到达后同步 tasks 视图行与工作台预览
  // 仅限同一岗位、同一次显示。无条件收款和待登记收款是两个不同的查询。
  const once=read=>{
   let flight;
   return ()=>!financeIdentity||financeIdentity!==apiScope()?read():(flight||(flight=read()));
  };
  const round={
   receipts:once(()=>financeApi.receipts()),
   pendingReceipts:once(()=>financeApi.receipts('待登记')),
   payments:once(()=>financeApi.payments()),
   refunds:once(()=>financeApi.refunds()),
   payables:once(()=>financeApi.payables()),
   books:once(()=>httpApi.get('/franchise/finance/workbench/books'))
  };
  this.loadWorkbench(round);
  this.loadPlatformFinance(false,round); // M+：先置 platformApiMode，本地分支按态跳过（财务岗不再触达本地账簿）
  this.openHomeStage?.();
  if(this.data.platformApiMode)this.loadDesignFees();
  if(this.data.platformApiMode&&this.data.view==='project')this.loadProjectLedger();
  if(this.data.platformApiMode&&this.data.view==='projects')this.loadFinanceProjects(round);
  if(this.data.platformApiMode&&['project','projects','statement'].includes(this.data.view))this.setData({platformNotice:''});
  if(this.data.platformApiMode&&this.data.view==='flows')this.loadFinanceSourceRows(round);
  if(!this.data.platformApiMode)this.refresh();
  if(this.data.platformApiMode&&this.data.view==='book')this.loadBookLedger(false,round);
  this.refreshFinanceTasks();this.syncPlatformTasks();
  if(this.data.view==='desk'&&isStoreFinance(auth.currentApiPost()))this.loadFinReport();
  else resetFinReport(this);
  const change=this.__flowTabChange;
  if(change?.offset!==undefined&&this.isCurrentFlowTabChange(change))this.setData({},()=>this.restoreFlowTabScroll(change));
  },
 onHide(){
  this.cancelFinanceFlowSearch?.();
  this.__deskDetailRequest=null;
  if(this.__proofRead||this.data.wbForm?.proofOnly&&this.data.wbBusy){this.__proofRead=null;this.__proofOpened=false;this.setData({wbBusy:false,wbForm:null});}
  cancelMonthClosingExport(this);
  clearInterval(this.__bookRefreshTimer);clearInterval(this.__financeTodoTimer);PTPage.invalidate(this);resetFinReport(this);
  const change=this.__flowTabChange;
  this.__flowTabChange=change?.offset!==undefined&&this.isCurrentFlowTabChange(change)?{...change}:null;
  this.__financeReadEpoch=(this.__financeReadEpoch||0)+1;this.__monthClosingFlight=null;this.__financeFlight=null;this.setData({financeRefreshing:false});require('../../profile/profile-page')(4).onHide.call(this);this.__financeHidden=true;this.resetReceiptDirectory?.();this.__registerValidation=null;this._registerSeq=(this._registerSeq||0)+1;if(this.data.registerBusy&&!this.data.paymentPending)this.setData({registerBusy:false});require('../../../utils/finance-keyboard').stop(this);
 },
 onUnload(){this.cancelFinanceFlowSearch?.();cancelMonthClosingExport(this);clearInterval(this.__bookRefreshTimer);clearInterval(this.__financeTodoTimer);PTPage.invalidate(this);resetFinReport(this);this.__flowOffsets=null;this.__flowTabChange=null;this.__financeReadEpoch=(this.__financeReadEpoch||0)+1;this.__monthClosingFlight=null;this.__financeFlight=null;this.setData({financeRefreshing:false});require('../../profile/profile-page')(4).onUnload.call(this);this.__disposed=true;require('../../../utils/finance-keyboard').stop(this);},
 canRefreshVisibleBook(){
  const d=this.data;
  return !this.__disposed&&!this.__financeHidden&&d.view==='book'&&d.platformApiMode&&!!httpApi.token()
   &&d.bookResult&&d.bookScope===this.options?.bookScope&&!d.bookLoading&&!d.bookEntryDetail
   &&!d.wbForm&&!d.registerType&&!d.busy&&!d.paymentPending;
 },
 showFinanceProfile(patch={}){
  const store=isStoreFinance(auth.currentApiPost()), key=store?apiScope():'';
  const pending=store&&this.data.loggedIn!==null&&(!key||key!==this.__financeProfileIdentity||!this.data.loggedIn||!this.data.identityRole);
  this.setData({...patch,view:'profile',ready:true,title:'我的',platformApiMode:true,error:'',financeProfileIdentityPending:pending});
  if(store&&!key)return;
  const read=require('../../profile/profile-page')(4).onShow.call(this);
  // Profile seeds the authenticated role synchronously; unread count and courses must not hold the identity placeholder open.
  const hasIdentity=key&&apiScope()===key&&this.data.loggedIn&&this.data.identityRole;
  if(hasIdentity)this.__financeProfileIdentity=key;
  // A shared Profile authorization recovery takes precedence over the first-frame placeholder.
  if(pending&&(hasIdentity||this.data.loggedIn===null))this.setData({financeProfileIdentityPending:false});
  return read;
 },
 open(e){
  const {view,loggedIn,financeProfileIdentityPending}=this.data;
  if(view!=='profile'||(loggedIn===null?e.currentTarget?.dataset?.action!=='retryProfileWorkspace':financeProfileIdentityPending))return;
  return require('../../profile/profile-page')(4).open.call(this,e);
 },
 logout(){
  const {view,loggedIn,profileLoading,financeProfileIdentityPending}=this.data;
  if(view!=='profile'||(loggedIn===null?profileLoading:financeProfileIdentityPending))return;
  return require('../../profile/profile-page')(4).logout.call(this);
 },
 canViewOriginalDesignFees(){
   const post=auth.currentApiPost();
   return !this.__disposed&&!this.__financeHidden&&this.data.view==='design-fees'&&!!httpApi.token()
    &&post?.orgType==='store'&&['finance','finance-lead'].includes(post.roleCode)&&!!this.__ledgerRouteIdentity
    &&apiScope()===this.__ledgerRouteIdentity&&/^[1-9]\d{0,18}$/.test(String(this.options?.commissionId??''))
    &&/^[1-9]\d{0,9}$/.test(String(this.options?.submissionVersion??''));
 },
 canLoadProjectLedger(){
  const post=auth.currentApiPost(),identity=apiScope();
  if(!httpApi.token()||!post||this.__disposed||this.data.view!=='project'||!/^[1-9]\d*$/.test(this.id)||identity!==this.__financeIdentity)return false;
  if(this.__readOnlyLedgerIdentity)return identity===this.__readOnlyLedgerIdentity&&(isStoreOwner(post)||isStoreManager(post)||this.options?.readOnly==='1'&&isStoreFinance(post));
  return ['finance','finance-lead'].includes(post.roleCode);
 },
 openAccountingNotice(e){
  const key=e.currentTarget.dataset.key,st=this.data.platformTodos,post=auth.currentApiPost();
  const row=(st?.rows||[]).find(item=>item.key===key),id=accountingNoticeId(row);
  if(!id||this.__financeHidden||this.__disposed||!this.data.platformApiMode||this.__financeIdentity!==apiScope()||
     post?.orgType!=='store'||!['finance','finance-lead'].includes(post.roleCode))return;
  return N.open('/pages/admin/accounting/index?projectId='+id+'&reviewNotice=1');
 },
 syncPlatformTasks(){ // M+：API 态待办渲染——tasks 视图行与工作台预览均来自平台待办，不读本地任务表
  if(!this.data.platformApiMode)return;
  const view=this.data.view;
  if(!todoViews.has(view))return;
  const st=this.data.platformTodos||{rows:[]};
  if(this.syncFinanceProgress)this.syncFinanceProgress();
  const source=st.rows||[],accountingNotices=source.filter(r=>accountingNoticeId(r));
  const rows=source.filter(r=>!accountingNoticeId(r)).map(r=>({key:r.key,name:r.title,clickable:r.clickable,amount:String(r.amount||'').replace(/\B(?=(\d{3})+(?!\d))/g,','),status:r.status||r.actionHint||'',label:r.clickable?'去办理':'查看',actionLabel:r.key?.startsWith('fr-sale-finance:')?'去核实':undefined,url:r.path||'',icon:'/assets/management-receipt.jpg',...(this.presentFinanceTask?this.presentFinanceTask(r):null)}));
  const problem=[st.warning,st.refreshError,st.status==='degraded'?(st.message||'待办暂时无法加载'):''].filter(Boolean).join('；');
  const loading=!st.status||['idle','loading'].includes(st.status)||(st.refreshing&&!rows.length);
  const financeTodoState={loading,problem,empty:st.status==='ready'&&!loading&&!problem&&!rows.length,complete:st.status==='ready'&&!loading&&!problem};
  if(view==='tasks')return this.setData({ready:true,error:'',title:views.tasks,rows,tasks:rows,allCount:rows.length,taskCount:rows.length,financeTodoState,accountingNotices});
  if(view==='desk'&&this.data.deskHome)this.setData({financeTodoState,'deskHome.accountingNotices':accountingNotices,'deskHome.todoState':financeTodoState,'deskHome.tasks':rows,'deskHome.previewTasks':rows.slice(0,3),'deskHome.taskCount':rows.length,'deskHome.metrics[3].value':financeTodoState.complete?rows.length:'—'});
 },
 canCreatePreBookEntry(){
  const post=auth.currentApiPost(),scope=apiScope();
  return !!(this.data.platformApiMode&&this.data.view==='projects'&&this.options?.readOnly!=='1'&&!this.__readOnlyLedgerIdentity&&
   !this.__financeHidden&&scope&&scope===this.__financeIdentity&&post?.postId!=null&&String(post.postId)===String(httpApi.currentPostId())&&!PF.registrationIssue(post));
 },
 renderPlatformShell(){ // M+：平台 API 态渲染——本地账簿/项目/加盟商分支全部跳过；无平台接口的视图显示空态提示
  const view=this.data.view;
  if(view==='book'){this.setData({...clean(),ready:true,title:views.book});return this.loadBookLedger();}
  if(view==='reimbursements'||view==='progress'){this.setData({...clean(),ready:true,title:views[view]});return this.loadWorkbench();}

  if(view==='desk')this.refreshFinancePeriod();
  if(todoViews.has(view))this.loadFinanceTasks(false);
  if(view==='tasks')return this.syncPlatformTasks();
  if(view==='project'){this.setData({...clean(),ready:true,title:views.project,platformNotice:''});this.loadProjectLedger();return;}
  if(view==='projects'){this.setData({...clean(),ready:true,title:views.projects,platformNotice:''});this.loadFinanceProjects();return;}
  if(this.data.journeyEnabled&&view==='flows'){this.setData({...clean(),ready:true,title:views.flows});return this.refreshJourney();}
  if(view==='flows'&&['payables','receivables'].includes(this.data.flowTab)){this.setData({...clean(),ready:true,title:views.flows,platformNotice:''});this.loadFinanceSourceRows();return;}
  const notice={projects:'项目收支暂无平台视图，请前往「收支 · 对账」查看',project:'项目账目暂无平台视图，请前往「收支 · 对账」查看',partners:'加盟商往来即将上线',partner:'加盟商往来即将上线',statement:'设计款到账进度即将上线'}[view]||(view==='flows'&&!['ledger','reconcile'].includes(this.data.flowTab)?'该列表暂无平台数据，登记与台账请使用「流水」与登记入口':'');
  this.setData({...clean(),ready:true,error:'',title:views[view],platformNotice:notice});
 },
 clearFinanceSnapshot(){
  this.cancelFinanceFlowSearch?.();
  cancelMonthClosingExport(this);
  this.__monthClosingFlight=null;this.__monthClosingScope='';this.__financeFlight=null;this.__financeSnapshotKey='';this.__financeFacts=null;this.ledgerSource=[];this._refundRows=[];
  this.__financeFlowTabs=null;this.__financeFlowToken=null;this.__financeFlowTarget=null;this.__financeFlowLoading=null;this.__financeFlowSignature='';this.__financeFlowPage=0;this.__financeFlowRevision='';this.__financeFlowSummaryRevision='';this.__journeyCash=[];
  this.__deskPayables=null;this.__paymentAccounts=null;
  this.__monthClosingSeq=(this.__monthClosingSeq||0)+1;
  this.setData({platformFinance:null,platformRegister:null,reconciliation:null,monthClosing:null,deskHome:null,accountingNotices:[],platformLedger:[],ledgerAllCount:0,ledgerPage:1,ledgerLoading:false,ledgerMoreLoading:false,ledgerListStale:false,rows:[],journeyCashRows:[],journeyCashTotal:0,journeyTotals:null,journeyPeriod:'',journeyPayables:[],journeyPaymentOptions:[],journeyPayment:null,journeyAccounts:[],journeyPayableLanes:null,financeRefreshing:false});
 },
 financeReadGuard(domain){
  const scope=apiScope();if(this.__financeIdentity!==scope)this.syncFinanceIdentity(scope);
  const identity=this.__financeIdentity,epoch=this.__financeReadEpoch,guard=httpApi.requestGuard(domain);
  return()=>{
   if(this.__disposed||this.__financeHidden||epoch!==this.__financeReadEpoch||identity!==this.__financeIdentity)return false;
   if(apiScope()!==identity){this.syncFinanceIdentity(apiScope());return false;}
   return guard();
  };
 },
 financeReadError(error,patch){if(financeDenied(error))this.invalidateFinanceAccess(error);else if(patch)this.setData(patch);},
 invalidateFinanceAccess(error){
  const period=this.data.selectedMonth,message=PF.errorMessage(error);this.syncFinanceIdentity('');
  this.setData({ready:true,platformApiMode:true,bookError:message,financeProjectError:message,platformFinance:{status:'degraded',message},reconciliation:{status:'degraded',message},monthClosing:{status:'degraded',period,currentRows:[],confirmedRows:[],message}});
  this.openHomeStage?.();
 },
 async loadPaymentOptions(open){
  const {view,flowTab}=this.data;
  if(this.__deskDetailRequest||this.__financeIdentity!==apiScope()||this.data.financeRefreshing||
     this.data.paymentPending||this.data.registerBusy||!isStoreFinance(auth.currentApiPost()))return;
  const current=this.financeReadGuard('desk-details'),ticket=this.__deskDetailRequest={payment:true};
  const alive=()=>current()&&this.__deskDetailRequest===ticket&&this.data.view===view&&this.data.flowTab===flowTab&&
   !this.data.registerType&&!this.data.wbForm&&!this.data.paymentPending;
  try{
   const result=await httpApi.get('/franchise/finance/workbench/payment-options');
   if(!alive())return;
   if(!Array.isArray(result?.accounts)||!Array.isArray(result.payables)||result.payables.some(q=>
    !q?.id||q.canPay!==true||(q.stage==='engineering'&&q.materialReturnHold!==false)||
    !Number.isSafeInteger(q.remainingCents)||q.remainingCents<=0||
    !Number.isSafeInteger(q.totalCents)||!Number.isSafeInteger(q.paidCents)||q.totalCents-q.paidCents!==q.remainingCents))
    throw Error('付款信息不完整，请刷新重试');
   this.__deskPayables=result.payables;
   this.__paymentAccounts=result.accounts;
   this.refreshJourney?.();
  }catch(error){
   if(alive()){
    if(financeDenied(error))this.invalidateFinanceAccess(error);
    else wx.showToast({title:PF.errorMessage(error),icon:'none'});
   }
   return;
  }finally{
   if(this.__deskDetailRequest===ticket)this.__deskDetailRequest=null;
  }
  return open();
 },
 async loadDeskDetails(open){
  if(this.__deskDetailRequest||this.__financeIdentity!==apiScope())return;
  const {view,flowTab}=this.data;
  const alive=this.financeReadGuard('desk-details'),ticket=this.__deskDetailRequest={};
  try{
   await this.loadPlatformFinance(false,undefined,true);
   if(!alive()||this.__deskDetailRequest!==ticket||this.data.view!==view||this.data.flowTab!==flowTab||!this.__financeFacts||
      this.data.platformFinance?.status!=='ready'||this.data.financeRefreshing)return;
   this.__deskDetailRequest=null;
   return open();
  }finally{
   if(this.__deskDetailRequest===ticket)this.__deskDetailRequest=null;
  }
 },
 loadPlatformFinance(force=false,round,details=false){
  if(this.__disposed||this.__financeHidden)return;
  const post=auth.currentApiPost(),scope=apiScope();
  if(this.__financeIdentity!==scope)this.syncFinanceIdentity(scope);
  if(!scope||!post||!['finance','finance-lead'].includes(post.roleCode)){this.clearFinanceSnapshot();this.setData({platformApiMode:false,registerType:'',refundVoidable:false,voidNotice:'',ledgerError:''});return;}
  const month=this.data.selectedMonth||new Date().getFullYear()+'-'+('0'+(new Date().getMonth()+1)).slice(-2),view=this.data.view;
  const summary=!details&&view==='desk'&&this.data.journeyEnabled&&isStoreFinance(post)&&
   !this.options?.messageType&&!this.options?.payrollRecord&&!this.options?.homeStage&&!this.options?.homePayable&&
   !this.data.paymentPending&&!this.data.wbForm&&!this.data.registerType;
  const pagedLedger=!details&&view==='flows'&&this.data.flowTab==='ledger'&&this.data.journeyEnabled&&typeof this.loadFinanceFlows==='function';
  const key=JSON.stringify([scope,month,view,this.data.flowTab,this.data.flowScope,summary,details]);
  if(!force&&this.__financeFlight&&this.__financeFlight.key===key)return this.__financeFlight.promise;
  if(this.__deskDetailRequest?.payment)this.__deskDetailRequest=null;
  const retain=this.__financeSnapshotKey===key||(details||this.data.registerType==='payment')&&this.__deskPayables!=null;
  if(!retain)this.clearFinanceSnapshot();
  this.__financeFlowTabs=pagedLedger?{pending:0,errors:{}}:null;
  if(retain&&pagedLedger){
   this.__financeFacts=null;
   this.setData({journeyPayables:[],journeyPayableLanes:null,journeyPayableCount:0,
    'platformFinance.bankFlows':[],'platformFinance.bankFocusMissing':false,
    ...(!this.data.registerType?{platformRegister:null}:{})});
  }
  const flight=this.__financeFlight={key};this.__homeStageLedgerState='loading';this.__financeSnapshotKey=key;this.__financeLoadedIdentity=this.__financeIdentity;
  const hq=post.orgType==='headquarters',emptyMetrics=PF.metrics([],[],[],month);
  if(!retain)this.setData({platformApiMode:true,financeRefreshing:true,refundVoidable:['finance-lead','boss','owner'].includes(post.roleCode),platformFinance:{status:'loading',month,metrics:emptyMetrics,ledger:{rows:[],allCount:0},bankFlows:[]},platformRegister:null,reconciliation:{status:'loading'}, // M+：平台态自带渲染态——不再依赖本地 refresh 提供 ready/title/deskHome
  ...clean(),ready:true,title:views[view]||views.desk,platformNotice:{projects:'项目收支暂无平台视图，请前往「收支 · 对账」查看',project:'项目账目暂无平台视图，请前往「收支 · 对账」查看',partners:'加盟商往来即将上线',partner:'加盟商往来即将上线',statement:'设计款到账进度即将上线'}[view]||(view==='flows'&&!['ledger','reconcile'].includes(this.data.flowTab)?'该列表暂无平台数据，登记与台账请使用「流水」与登记入口':''),deskHome:{allowed:true,hq,lead:post.lead===true,name:post.nickname||post.userName||'财务同事',title:'财务工作台',company:post.orgName||'',date:'',sample:false,period:month,periodText:month,metrics:platformMetricCards(emptyMetrics),tasks:[],previewTasks:this.data.deskHome&&this.data.deskHome.previewTasks||[],taskCount:this.data.deskHome&&this.data.deskHome.taskCount||0,tasksUrl:D.url('tasks'),shortcuts:PF.shortcuts(hq),focus:this.data.deskHome&&this.data.deskHome.focus||[],focusUrl:D.url(hq?'partners':'progress'),finReport:this.data.finReport||null}});
  else this.setData({financeRefreshing:true,...(this.data.platformFinance?.message?{'platformFinance.message':''}:{}),...(this.data.reconciliation?.message?{'reconciliation.message':''}:{})});
  this.syncPlatformTasks();
  if(view==='desk'&&(!details||!retain))this.refreshFinancePeriod();
  const guard=httpApi.requestGuard('platformFinance');
  const pgAlive=()=>{
   if(this.__disposed||this.__financeHidden||this.__financeFlight!==flight)return false;
   if(apiScope()!==scope){this.syncFinanceIdentity(apiScope());return false;}
   return guard()&&(!this.data.selectedMonth||this.data.selectedMonth===month);
  };
  const fail=(error,target)=>{
   if(!pgAlive())return;const message=PF.errorMessage(error);
   if(financeDenied(error)){this.invalidateFinanceAccess(error);return;}
   if(target==='reconciliation'){this.setData({reconciliation:this.data.reconciliation?.status==='ready'?{...this.data.reconciliation,message}:{status:'degraded',message}});return;}
   this.setData(this.data.platformFinance?.status==='ready'?{platformFinance:{...this.data.platformFinance,message}}:{platformFinance:{status:'degraded',message},'deskHome.metrics':platformMetricCards({received:'—',paid:'—',refunded:'—',net:'—'},this.data.deskHome?.taskCount||0),ledgerAllCount:0,ledgerPage:1});
  };
  const profileRead=details&&retain?null:httpApi.get('/platform/profile/mine').then(profile=>{if(pgAlive()&&profile&&profile.nickname)this.setData({'deskHome.name':profile.nickname});}).catch(error=>{if(pgAlive()&&financeDenied(error))this.setData({'deskHome.name':'财务同事'});});
  const read=round||financeApi;
  const ledgerRead=(summary?httpApi.get('/franchise/finance/workbench/desk').then(result=>{
   if(!pgAlive())return;
   if(!Array.isArray(result?.payables)||!Array.isArray(result?.corrections))throw Error('办理摘要不完整，请刷新重试');
   this.__deskPayables=result.payables;this.__paymentAccounts=null;
   const refundCorrections=this.pendingRefundCorrections?.(result.corrections,post.roleCode,[])||[];
   this.setData({platformFinance:{status:'ready',month,refundCorrections},reconciliation:null});
   this.__homeStageLedgerState='ready';
   this.refreshJourney?.();
   this.syncPlatformTasks();
  }):pagedLedger?this.loadFinanceFlows({reset:true,withSummary:true}):Promise.all([read.receipts(),read.payments(),read.refunds(),financeApi.bankFlows(),read.payables(),round?round.pendingReceipts():financeApi.receipts('待登记')]).then(([receipts,payments,refunds,flows,payables,pendingReceipts])=>{
   if(!pgAlive())return;
   const m=PF.metrics(receipts,payments,refunds,month,payables);
   const led=PF.ledgerRows(receipts,payments,refunds,this.data.flowScope==='all'?'':month);
   const {facts,register}=financeDetails(receipts,payments,refunds,payables);
   const flowRows=(led.rows||[]).map(r=>{const sourceKind=sourceKindOf(r.key);return{id:r.key,name:r.name,category:r.type,sign:r.sign,amountCents:r.amountCents,amountText:(r.sign==='+'?'':'-')+'¥'+PF.yuan(r.amountCents),status:r.status,date:r.date,dateText:r.date,detail:r.type,detailText:r.type+' '+r.status,tone:r.sign==='+'?'':'negative',revisionVersion:r.revisionVersion,sourceKind,employeeRecovery:!!r.employeeRecovery,employeeRecoveryRefund:!!r.employeeRecoveryRefund,canVoid:PF.canVoidPayment(post.roleCode,sourceKind,r.status)}});
   this.__paymentAccounts=null;this.__financeFacts=facts;
   const ledgerPage=Math.min(Math.max(1,this.data.ledgerPage||1),Math.max(1,Math.ceil(flowRows.length/PAGE_SIZE)));
   this.ledgerSource=flowRows;this._refundRows=refunds||[];
   this.setData({platformFinance:{status:'ready',month,metrics:m,ledger:led,refundCorrections:this.pendingRefundCorrections?.(refunds,post.roleCode,receipts)||[],bankFlows:bankMatchRows(flows,pendingReceipts),bankFocusMissing:!!this.data.bankFlowId&&!(flows||[]).some(f=>String(f.id)===this.data.bankFlowId&&f.status==='待匹配'&&!f.deleted)},platformRegister:{...register,pendingReceipts:(pendingReceipts||[]).map(r=>({id:r.id,label:[r.name+' ¥'+PF.yuan(r.amountCents),'原单 '+r.id,r.projectName||(r.projectId?'工程 '+r.projectId:r.customerName),r.receivedDate].filter(Boolean).join(' · '),amountCents:r.amountCents||0}))},platformLedger:flowRows.slice(0,ledgerPage*PAGE_SIZE),ledgerAllCount:flowRows.length,ledgerPage,'deskHome.metrics':platformMetricCards(m,this.data.deskHome&&this.data.deskHome.taskCount||0)});
   this.__homeStageLedgerState='ready';if(this.refreshJourney)this.refreshJourney();this.syncPlatformTasks();
  })).catch(error=>{if(pgAlive()){this.__homeStageLedgerState='failed';fail(error,'ledger');this.openHomeStage?.();}});
  const reconciliationRead=summary?null:financeApi.reconciliation(month).then(rec=>{if(!pgAlive())return;const fx=c=>displayFinanceMoney(c);this.setData({reconciliation:{status:'ready',month:rec.month,grossText:fx(rec.grossReceiptsCents),refundsText:fx(rec.clientRefundsCents),netText:fx(rec.netReceivedCents),abnormalCents:rec.abnormalPendingCents||0,abnormalText:fx(rec.abnormalPendingCents),abnormalCount:rec.abnormalPendingCount||0,datePendingText:fx(rec.abnormalDatePendingCents),datePendingCount:rec.abnormalDatePendingCount||0}});}).catch(error=>fail(error,'reconciliation'));
  const closingRead=!summary&&this.data.flowTab==='reconcile'?this.loadMonthClosing(month):null;
  return flight.promise=Promise.all([profileRead,ledgerRead,reconciliationRead,closingRead]).finally(()=>{if(this.__financeFlight===flight){this.__financeFlight=null;this.setData({financeRefreshing:!!this.__financeFlowTabs?.pending});}});
 },
 refreshFinancePeriod(range=this.data.financeSelection?.range||'month'){
  if(this.data.view!=='desk'||!isStoreFinance(auth.currentApiPost()))return;
  const asOf=require('../../../utils/account').localDate(),old=this.data.financeSelection;
  const selected=old?.range===range&&old.asOf===asOf?old:{range,asOf};
  if(selected!==old)this.setData({financeSelection:selected,cashPendingCount:null,'deskHome.cashPendingCount':null});
  if(this.data.deskHome?.financeSelection!==selected)this.setData({'deskHome.financeSelection':selected});
  return this.loadCashPendingCount(selected);
 },
 financeRange(e){const range=e.detail.value;if(require('../../../utils/business-home-period').validRange(range)&&range!==this.data.financeSelection?.range)
  return this.refreshFinancePeriod(range);},
 async loadCashPendingCount(selected){
  const current=this.financeReadGuard('finance-cash-pending'),request=this.__cashPendingRequest={};
  const alive=()=>current()&&this.__cashPendingRequest===request&&this.data.view==='desk'&&
   this.data.financeSelection?.range===selected.range&&this.data.financeSelection?.asOf===selected.asOf;
  try{
   const data=await FinancePeriod().cashEntries(httpApi,selected);
   const count=Number(data?.total);
   if(!alive())return;
   FinancePeriod().windowOf(data,selected);
   const cashPendingCount=data.groupKey==='unassigned'&&data.pageNo===1&&data.pageSize===1&&
    data.total!=null&&Number.isSafeInteger(count)&&count>=0?count:null;
   this.setData({cashPendingCount,'deskHome.cashPendingCount':cashPendingCount});
  }catch{
   if(alive())this.setData({cashPendingCount:null,'deskHome.cashPendingCount':null});
  }
 },
 loadFinanceTasks(force){
  if(this.__disposed||this.__financeHidden||this.data.projectLedgerReadOnly||!httpApi.token())return;
  const post=auth.currentApiPost();
  if(!['finance','finance-lead'].includes(post?.roleCode)||['profile','design-fees'].includes(this.data.view))return;
  // Only the store desk renders project notices; keep the original headquarters reader.
  return PTPage.refresh(this,force,isStoreFinance(post)?()=>httpApi.get('/platform/todos',{accountingNotices:'1'}):undefined);
 },
 refreshFinanceTasks(){return this.loadFinanceTasks(true);},
 loadFinReport(type){
  if(this.__disposed||this.__financeHidden||this.data.view!=='desk'||!this.__financeIdentity)return;
  if(this.syncFinanceIdentity(apiScope())||!isStoreFinance(auth.currentApiPost()))return;
  return WRPage.load(this,{key:'finReport',line:'FIN',reportType:type||this.data.finReport?.reportType,onChange:next=>{
   if(!this.syncFinanceIdentity(apiScope()))syncFinReport(this,next);
  }});
 },
 switchFinReportType(e){this.loadFinReport(e.detail?.type);},
 retryFinReport(){this.loadFinReport();},
 retryPlatformFinance(){
  if(this.data.workbenchError&&this.loadWorkbench)this.loadWorkbench();
  if(this.__financeFlowTabs?.errors[this.data.flowTab]&&this.data.platformFinance?.status!=='degraded')return this.loadFinanceTab(this.data.flowTab);
  return this.loadPlatformFinance(true);
 },
 openFinanceShortcut(e){const type=e.currentTarget.dataset.type;if(type==='cash'){
  const selected=this.data.financeSelection;
  if(selected&&isStoreFinance(auth.currentApiPost())&&apiScope()===this.__financeIdentity)return N.open(FinancePeriod().ledgerUrl(selected));
  return;
 }
 if(!type||!this.openRegister)return this.go(e);
 const open=()=>{
  this.rememberEntryOrigin?.();
  this.setData({view:'flows',title:views.flows,flowTab:'ledger'});
  const paymentReady=type==='payment'&&(this.__deskPayables!=null||!!this.__financeFacts);
  return this.openRegister(e,paymentReady);
 };
 if(this.data.view==='desk'&&this.data.journeyEnabled&&!this.__financeFacts){
  if(type==='payment'&&isStoreFinance(auth.currentApiPost()))return this.loadPaymentOptions(open);
  return this.loadDeskDetails(open);
 }
 return open();
 },
 dismissVoidNotice(){this.setData({voidNotice:'',ledgerError:''});},
 copyFrLink(){ // P1 §5.4：复制 /fr/finance 站内链接（主机=config/env.js FR_HOST 或 storage 覆写；不含任何 token）
  const link=financeWebLink();
  if(!link)return wx.showToast({title:FrLink.NOT_CONFIGURED,icon:'none'});
  wx.setClipboardData({data:link,success:()=>wx.showToast({title:'链接已复制，请在 PC 浏览器登录后打开',icon:'none'}),fail:()=>wx.showToast({title:'复制失败，请重试',icon:'none'})});
 },
 loadMoreLedger(){ // M5 F3：滚动追加下一页（本地切片）
   if(this.data.journeyEnabled&&this.data.view==='flows'&&this.data.flowTab==='ledger'&&this.__financeFlowRevision&&this.loadFinanceFlows)
    return this.loadFinanceFlows({reset:false,withSummary:false});
   const all=this.data.platformLedger||[];const page=(this.data.ledgerPage||1)+1;
   const src=this.ledgerSource||[];const next=src.slice(0,page*PAGE_SIZE);
   if(next.length<=all.length)return;
   this.setData({platformLedger:next,ledgerPage:page});
 },
 bankReceiptOptions(flowId){return (this.data.platformFinance?.bankFlows||[]).find(f=>String(f.id)===String(flowId))?.candidates||[];},
 dismissBankFocus(){this.options={...this.options,bankFlowId:''};this.setData({bankFlowId:''});},
 confirmBankSubmit(e){if(!this.confirmBankSubmitInner)return;this.confirmBankSubmitInner(e);},
 restoreNavigationState(){this.refresh();},
 hasWorkspaceSubpage(){return !!this.data.journeyEnabled&&(!!this.data.wbForm||!!this.data.registerType||!!this.data.journeyResult||!!this.data.journeyDeclaration||['book','flows','reimbursements','progress'].includes(this.data.view));},
 onPageScroll(e){if(!this.isCurrentFlowTabChange(this.__flowTabChange))this.__navigationScrollTop=e.scrollTop;},
 flowScrollKey(tab=this.data.flowTab){
  const d=this.data;
  if(!d.journeyEnabled||d.view!=='flows'||d.wbForm||d.registerType||d.journeyResult||d.journeyDeclaration||d.designReceiptForm||d.bookEntryDetail)return '';
  const month=d.selectedMonth||d.platformFinance?.month||d.journeyPeriod||'';
  if(tab==='ledger')return JSON.stringify([tab,d.flowScope,d.flowScope==='all'?'':month,d.keyword,d.journeyDirection||'all']);
  return tab==='reconcile'?JSON.stringify([tab,month]):tab;
 },
 isCurrentFlowTabChange(change){
  return !!change&&this.__flowTabChange===change&&!this.__disposed&&!this.__financeHidden
   &&change.key===this.flowScrollKey()&&change.scope===apiScope();
 },
 readFlowViewport(done){
  const fallback=Math.max(0,this.__navigationScrollTop||0);
  if(!wx.createSelectorQuery)return done(fallback,0);
  const query=wx.createSelectorQuery();
  query.selectViewport().scrollOffset();
  query.select('.journey').boundingClientRect();
  query.select('.journey-flow-tabs').boundingClientRect();
  return query.exec(([viewport,body,tabs])=>{
   const top=Number.isFinite(viewport?.scrollTop)?Math.max(0,viewport.scrollTop):fallback;
   // 首次切入从标签区开始，吸顶时保持标签条在视口的位置。
   const anchor=body&&tabs?Math.max(0,Math.min(top,top+body.top-tabs.top)):0;
   return done(top,anchor);
  });
 },
 restoreFlowTabScroll(change){
  if(!this.isCurrentFlowTabChange(change))return;
  this.__navigationScrollTop=change.offset;
  wx.pageScrollTo({scrollTop:change.offset,duration:0,complete:()=>{
   if(!this.isCurrentFlowTabChange(change))return;
   this.readFlowViewport(top=>{
    if(!this.isCurrentFlowTabChange(change))return;
    this.__navigationScrollTop=top;this.__flowTabChange=null;
   });
  }});
 },
 // 分页流水不含待付明细和银行待匹配。同一轮加载按签复用，不能覆盖流水分页或汇总。
 loadFinanceTab(tab){
  const tabs=this.__financeFlowTabs;
  if(!tabs||!['payables','receivables'].includes(tab))return;
  if(tabs[tab])return tabs[tab];
  const current=this.financeReadGuard('finance-flow-'+tab);
  const alive=()=>this.__financeFlowTabs===tabs&&this.data.view==='flows'&&current();
  tabs.pending++;
  this.setData({financeRefreshing:true});
  const read=tab==='payables'
   ?Promise.all([financeApi.receipts(),financeApi.payments(),financeApi.refunds(),financeApi.payables()])
   :Promise.all([financeApi.bankFlows(),financeApi.receipts('待登记')]);
  return tabs[tab]=read.then(results=>{
   if(!alive())return;
   if(!results.every(Array.isArray))throw Error('收支明细不完整，请重试');
   if(tab==='payables'){
    const {facts,register}=financeDetails(...results);
    this.__financeFacts=facts;
    this.setData({platformRegister:{...this.data.platformRegister,...register}});
    this.refreshJourney();
   }else{
    const [flows,pending]=results,bankFlows=bankMatchRows(flows,pending);
    this.setData({'platformFinance.bankFlows':bankFlows,'platformFinance.bankFocusMissing':
     !!this.data.bankFlowId&&!bankFlows.some(row=>String(row.id)===this.data.bankFlowId)});
   }
   delete tabs.errors[tab];
   if(this.data.flowTab===tab&&this.data.platformFinance?.status!=='degraded')this.setData({'platformFinance.message':''});
  }).catch(error=>{
   delete tabs[tab];
   if(!alive())return;
   tabs.errors[tab]=PF.errorMessage(error);
   this.financeReadError(error,this.data.flowTab===tab?{'platformFinance.message':tabs.errors[tab]}:null);
  }).finally(()=>{
   tabs.pending--;
   if(alive()&&!tabs.pending&&!this.__financeFlight)this.setData({financeRefreshing:false});
  });
 },
 switchFlowTab(tab){
  const key=this.flowScrollKey(),scope=apiScope(),source=this.data.flowTab;
  if(!key||!scope||scope!==this.__financeIdentity||this.__disposed||this.__financeHidden)return;
  const previous=this.__flowTabChange;
  const pending=this.isCurrentFlowTabChange(previous);
  if(pending&&previous.offset===undefined){
   if(tab===source)this.__flowTabChange=null;
   else previous.tab=tab;
   return;
  }
  if(tab===source)return;
  const change=this.__flowTabChange={key,scope,tab};
  const offsets=this.__flowOffsets||(this.__flowOffsets={});
  const apply=(top,anchor)=>{
   if(!this.isCurrentFlowTabChange(change))return;
   // 切换还在恢复时，视口可能还停在上一签的位置。
   if(!pending)offsets[source]={key,top};
   change.key=this.flowScrollKey(change.tab);change.anchor=anchor;
   change.offset=offsets[change.tab]?.key===change.key?offsets[change.tab].top:anchor;
   if(change.tab!=='reconcile')cancelMonthClosingExport(this);
   this.__financeFlowTarget=null;
   if(this.__financeFlowTabs&&this.__financeFlowSearchTimer){
    this.__financeFlowTabs.resumeSearch=true;
    this.cancelFinanceFlowSearch();
   }
   const tabs=this.__financeFlowTabs;
   const message=tabs&&this.data.platformFinance?.status!=='degraded'?{'platformFinance.message':tabs.errors[change.tab]||''}:{};
   this.setData({flowTab:change.tab,...message},()=>this.restoreFlowTabScroll(change));
   if(change.tab==='ledger'&&this.__financeFlowTabs?.resumeSearch){
    this.__financeFlowTabs.resumeSearch=false;
    return this.loadFinanceFlows({reset:true,withSummary:false});
   }
   if(tabs&&change.tab==='ledger'&&['fin_receipt','fin_payment','fin_refund'].includes(this.options?.messageType))this.openMessageSource?.();
   this.loadFinanceTab(change.tab);
   const closing=this.data.monthClosing;
   if(change.tab==='reconcile'&&(!closing||closing.status==='loading'))return this.loadMonthClosing();
  };
  return pending?apply(previous.offset,previous.anchor):this.readFlowViewport(apply);
 },
 refresh(){if(this.data.platformApiMode){if(this.data.view==='flows'&&this.data.flowTab==='reconcile')this.loadMonthClosing();return this.renderPlatformShell();} // M+：平台 API 态跳过全部本地数据分支
  // 切生产收口：本地账簿渲染体（M.load/D.flows/D.projectRows 本地链）已下线——非平台态统一错误态
  return this.setData({...clean(),error:auth.currentApiPost()?'当前岗位无财务权限，请从财务岗进入':'请先登录后端账号'});
 },
 openProjectAccounting(){if(!this.data.projectLedgerManager&&this.canLoadProjectLedger&&this.canLoadProjectLedger())N.open('/pages/admin/accounting/index?projectId='+encodeURIComponent(String(this.id)));},
 go(e){
  if(this.data.projectLedgerReadOnly)return;
  let url=e.currentTarget.dataset.url;if(!url)return;
  if(/[?&]view=flows(?:&|$)/.test(url)){
   const months=url.match(/[?&]month=[^&]*/g);
   if(months&&(months.length!==1||!/^[?&]month=\d{4}-(0[1-9]|1[0-2])$/.test(months[0])))return wx.showToast({title:'账期无效，请刷新',icon:'none'});
   if(!months&&this.data.selectedMonth)url+='&month='+this.data.selectedMonth;
  }
  N.open(url);
 },
 search(e){const keyword=e.detail.value;if(this.data.journeyEnabled&&this.data.view==='projects')return this.filterFinanceBooks({keyword});this.setData({keyword});if(this.data.journeyEnabled&&this.data.view==='flows')return this.data.flowTab==='ledger'&&this.queueFinanceFlowSearch?this.queueFinanceFlowSearch():this.refreshJourney();this.refresh();},
 clear(){this.cancelFinanceFlowSearch?.();if(this.data.journeyEnabled&&this.data.view==='projects')return this.filterFinanceBooks({keyword:''});this.setData({keyword:'',filter:'all',statusFilter:'全部状态',category:['all','current'].includes(this.data.flowScope)?'实收':'全部类别',due:''});if(this.data.journeyEnabled&&this.data.view==='flows'&&this.data.flowTab==='ledger'&&this.loadFinanceFlows)return this.loadFinanceFlows({reset:true,withSummary:false});this.refresh();},
 segment(e){const tab=e.currentTarget.dataset.tab;
  if(tab!==this.data.flowTab&&(!this.__financeFlowTabs||tab==='books'||this.data.view!=='flows'))this.cancelFinanceFlowSearch?.();
  if(tab==='books'||this.data.view!=='flows'){this.__flowTabChange=null;cancelMonthClosingExport(this);}
  if(tab==='books'){const next=X.context().orgType==='headquarters'?'partners':'projects';this.tabStates=this.tabStates||{};if(this.data.view==='flows')this.tabStates.flows={keyword:this.data.keyword,filter:this.data.filter,flowTab:this.data.flowTab,flowScope:this.data.flowScope,category:this.data.category,statusFilter:this.data.statusFilter};const saved=this.tabStates[next]||{};this.options={view:next};this.id='';this.setData({...clean(),view:next,filter:'all',statusFilter:'全部状态',due:'',...saved});this.refresh();wx.pageScrollTo({scrollTop:0,duration:0});return;}if(this.data.view!=='flows'){this.tabStates=this.tabStates||{};this.tabStates[this.data.view]={keyword:this.data.keyword,filter:this.data.filter};const saved=this.tabStates.flows||{};this.options={view:'flows'};this.id='';this.setData({...clean(),view:'flows',filter:'all',statusFilter:'全部状态',due:'',...saved,flowTab:tab});this.refresh();wx.pageScrollTo({scrollTop:0,duration:0});return;}
  if(!['ledger','receivables','payables','reconcile'].includes(tab))return;
  if(this.data.journeyEnabled)return this.switchFlowTab(tab);
  if(tab===this.data.flowTab)return;
  this.setData({flowTab:tab,flowScope:'period',keyword:'',category:'全部类别',statusFilter:'全部状态',filter:'all',due:''});this.refresh();
 },
 filter(e){this.setData({filter:e.currentTarget.dataset.filter});this.refresh();},
 pick(e){const type=e.currentTarget.dataset.type,choices=type==='sort'?['到期优先','金额优先','最新优先']:type==='category'?this.data.categoryOptions:this.data.statusOptions;this.setData({[type==='status'?'statusFilter':type]:choices[Number(e.detail.value)]});this.refresh();},
 month(e){if(this.data.platformApiMode){const value=e&&e.detail&&e.detail.value;if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(value||''))return;if(value!==this.data.selectedMonth)cancelMonthClosingExport(this);this.setData({selectedMonth:value,period:value,periodText:value});return this.loadPlatformFinance();} // M+：平台态账期固定当月，不写本地月份偏好
  // 切生产收口：本地月份偏好写入（D.setPeriod 写 storage）下线
  wx.showToast({title:'请先登录财务岗位后操作',icon:'none'});},financeMonth(e){this.month(e);},
 loadMonthClosing(month,force=false){
  if(this.__disposed||this.__financeHidden)return;
  const post=auth.currentApiPost(),scope=apiScope();
  if(this.__financeIdentity!==scope)this.syncFinanceIdentity(scope);
  if(!scope||!post||!['finance','finance-lead'].includes(post.roleCode)){this.clearFinanceSnapshot();return;}
  month=month||this.data.selectedMonth||(this.data.platformFinance&&this.data.platformFinance.month)||new Date().getFullYear()+'-'+('0'+(new Date().getMonth()+1)).slice(-2);
  const key=JSON.stringify([scope,month]);
  if(!force&&this.__monthClosingFlight?.key===key)return this.__monthClosingFlight.promise;
  const flight=this.__monthClosingFlight={key},sequence=this.__monthClosingSeq=(this.__monthClosingSeq||0)+1,guard=httpApi.requestGuard('monthClosing');
  const previous=this.__monthClosingScope===scope&&this.data.monthClosing?.period===month?this.data.monthClosing:{};
  const retained={current:previous.current||null,currentRows:previous.currentRows||[],confirmed:previous.confirmed||null,confirmedRows:previous.confirmedRows||[],confirmedAt:previous.confirmedAt||'',needsReview:!!previous.needsReview};
  this.__monthClosingScope=scope;this.setData({monthClosing:{status:'loading',period:month,...retained}});
  const alive=()=>{
   if(this.__disposed||this.__financeHidden||this.__monthClosingFlight!==flight||sequence!==this.__monthClosingSeq)return false;
   if(apiScope()!==scope){this.syncFinanceIdentity(apiScope());return false;}
   return guard()&&(!this.data.selectedMonth||this.data.selectedMonth===month);
  };
  return flight.promise=Promise.resolve().then(()=>perfApi.operating.reconciliation(month)).then(result=>{
   if(!alive())return;
   if(!result||result.period!==month||!result.current||!result.current.sourceSignature)throw new Error('对账数据暂时无法加载，请重试');
   const currentRows=closingRows(result.current);
   if(result.current.legacy||currentRows.some(({amountCents,count})=>!Number.isSafeInteger(amountCents)||(count!==undefined&&(!Number.isSafeInteger(count)||count<0))))throw Error('对账汇总金额或笔数不完整，请重新读取');
   const exportCode=isStoreFinance(post)&&this.data.journeyEnabled?require('./month-reconciliation-export').storeCode(httpApi.tenantId(),post.orgId):'';
   this.setData({monthClosing:{status:'ready',period:month,exportCode,current:result.current,currentRows,confirmed:result.confirmed||null,confirmedRows:closingRows(result.confirmed),confirmedAt:closingTime(result.confirmed&&result.confirmed.updateTime),needsReview:!!result.needsReview}});
   return true;
  }).catch(error=>{
   if(!alive())return;
   if(financeDenied(error))return this.invalidateFinanceAccess(error);
   this.setData({monthClosing:{status:'degraded',period:month,...retained,message:PF.errorMessage(error)}});
  }).finally(()=>{if(this.__monthClosingFlight===flight)this.__monthClosingFlight=null;});
 },
 retryMonthClosing(){return this.loadMonthClosing(undefined,true);},
 async exportMonthClosing(){
  const seen=this.data.monthClosing,period=seen?.period,scope=apiScope();
  const inView=()=>this.data.journeyEnabled&&this.data.platformApiMode&&!this.data.projectLedgerReadOnly
   &&this.data.view==='flows'&&this.data.flowTab==='reconcile'&&(!this.data.selectedMonth||this.data.selectedMonth===period)
   &&isStoreFinance(auth.currentApiPost());
  if(this.__monthClosingExport||this.data.busy||this.__disposed||this.__financeHidden
   ||!inView()||!scope||scope!==this.__financeIdentity||scope!==this.__monthClosingScope
   ||seen?.status!=='ready'||!seen.current?.sourceSignature)return;
  const {csv,fileOutput}=require('./month-reconciliation-export');
  const show=title=>wx.showToast({title,icon:'none'});
  const readGuard=this.financeReadGuard('monthClosingExport'),ticket={};
  const alive=()=>this.__monthClosingExport===ticket&&readGuard()&&inView();
  this.__monthClosingExport=ticket;this.setData({monthClosingExportBusy:true});
  try{
   const send=fileOutput(wx,seen.exportCode);
   if(!send)return show('当前微信不支持导出，请更新微信');
   const preview=csv(period,seen.currentRows,seen.exportCode);
   // Fresh authorization of the same store and period; retained rows after failure may not be exported.
   const ok=await this.loadMonthClosing(period,true);
   if(!alive())return;
   const latest=this.data.monthClosing;
   if(!ok||latest?.period!==period||latest?.status!=='ready')return show('对账数据未更新，请重试');
   const current=csv(period,latest.currentRows,latest.exportCode);
   if(latest.current.sourceSignature!==seen.current.sourceSignature||current!==preview)return show('账有变化，请核对后重新导出');
   if(!this.data.busy)await send(period,current,()=>alive()&&this.data.monthClosing?.status==='ready'&&this.data.monthClosing.period===period);
  }catch(error){
   if(alive())show(error?.message||'导出未完成，请重试');
  }finally{
   if(this.__monthClosingExport===ticket)cancelMonthClosingExport(this);
  }
 },
 reconcileBook(){
  const closing=this.data.monthClosing;
  if(this.data.busy||this.__monthClosingExport||!closing||closing.status!=='ready'||(closing.confirmed&&!closing.needsReview)||!closing.current||!closing.current.sourceSignature)return;
  const scope=apiScope();if(scope!==this.__financeIdentity){this.syncFinanceIdentity(scope);return;}
  const period=closing.period,signature=closing.current.sourceSignature;
  let request=this.__reconcileRequest;
  if(!request||request.period!==period||request.signature!==signature){request={period,signature,key:financeApi.idemKey('month-reconcile')};this.__reconcileRequest=request;}
  const busyToken=this.beginFinanceBusy();if(!busyToken)return;
  return perfApi.operating.reconcile(request.period,request.key,request.signature).then(saved=>{
   if(!this.ownsFinanceBusy(busyToken))return;
   if(apiScope()!==scope){this.syncFinanceIdentity(apiScope());return;}
   if(!saved||saved.period!==period||saved.sourceSignature!==signature)throw new Error('对账结果未确认，请沿用本次请求重试');
   this.__reconcileRequest=null;
   if(this.__disposed||this.__financeHidden||!this.data.monthClosing||this.data.monthClosing.period!==period)return;
   const latest=this.data.monthClosing;
   const confirmed=isNewerConfirmation(latest.confirmed,saved)?latest.confirmed:saved,current=latest.current||closing.current;
   this.setData({monthClosing:{...latest,current,confirmed,confirmedRows:closingRows(confirmed),confirmedAt:closingTime(confirmed.updateTime),needsReview:current.sourceSignature!==confirmed.sourceSignature}});
   wx.showToast({title:'本月对账已完成并留痕',icon:'none'});
   this.loadMonthClosing(period,true);
  }).catch(error=>{
   if(!this.ownsFinanceBusy(busyToken)||this.__disposed||this.__financeHidden||!this.data.monthClosing||this.data.monthClosing.period!==period)return;
   wx.showToast({title:(error&&(error.message||error.msg))||'对账未确认，请重试',icon:'none'});
   if(Number(error&&error.code)===1116000001){this.__reconcileRequest=null;this.loadMonthClosing(period,true);}
  }).finally(()=>this.finishFinanceBusy(busyToken));
 },
 switchWorkspaceTab(tab){if(!['finance-home','finance-books','profile'].includes(tab.key))return false;
  this.cancelFinanceFlowSearch?.();
  const post=auth.currentApiPost();if(!post||!['finance','finance-lead'].includes(post.roleCode))return false;if(this.data.wbBusy||this.data.registerBusy||this.data.busy||this.data.declarationPending)return true;
  this.syncFinanceIdentity(apiScope());
  if(tab.key!=='finance-home')resetFinReport(this);
  this.__flowTabChange=null;cancelMonthClosingExport(this);if(this.data.view==='profile'&&tab.key!=='profile')require('../../profile/profile-page')(4).onHide.call(this);this.wbGeneration=(this.wbGeneration||0)+1;this._registerSeq=(this._registerSeq||0)+1;this.__entryOrigin=null;this.__entryOptions=null;this.setData({wbForm:null,registerType:'',journeyResult:null,journeyDeclaration:null,bookEntryDetail:null,ledgerSpending:false,ledgerCategoryOpen:false,ledgerSplit:null,ledgerFundsForm:null});const next=tab.key==='profile'?'profile':tab.key==='finance-home'?'desk':post.orgType==='headquarters'?'flows':'projects';this.tabStates=this.tabStates||{};this.tabStates[this.data.view]={keyword:this.data.keyword,filter:this.data.filter,flowTab:this.data.flowTab,flowScope:this.data.view==='flows'?this.data.flowScope:'period',category:this.data.category,statusFilter:this.data.statusFilter};const saved=this.tabStates[next]||{};this.options={view:next};this.id='';const patch={...clean(),ready:true,view:next,keyword:'',filter:'all',category:'全部类别',statusFilter:'全部状态',due:'',...saved,flowScope:next==='flows'?(saved.flowScope||'period'):'period',...(next==='flows'?{flowTab:saved.flowTab||'ledger'}:{}),bankFlowId:''};if(next==='profile')this.showFinanceProfile(patch);else{this.setData(patch);if(!this.__platformActions||this.__financeLoadedIdentity!==this.__financeIdentity)this.onShow();else{if(next==='desk'){this.refreshFinanceTasks();if(isStoreFinance(post))this.loadFinReport();}this.refresh();}}wx.pageScrollTo({scrollTop:0,duration:0});return true;},
 back(){N.back({skipLocal:true,fallback:D.url(this.data.hq?'partners':'projects')});},home(){N.home();}


});

