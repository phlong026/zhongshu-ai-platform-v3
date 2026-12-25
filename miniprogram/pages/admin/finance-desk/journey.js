const ReceivableView=require('./contract-receivable-view');
const {finance:stageMoney}=require('../../../utils/contract-stage-money');
const J=require('./finance-journey-view');
const Q=require('./finance-queue-view');
const V=require('../../../utils/finance-workbench-view');
const PF=require('../../../utils/platform-finance');
const {day}=require('../../../utils/finance-date');
const auth=require('../../../api/auth');
const http=require('../../../api/http');
const apiScope=require('../../../utils/api-scope');
const today=()=>require('../../../utils/account').localDate();
const event=(type,extra={})=>({currentTarget:{dataset:{type,...extra}}});
const stageId=value=>(typeof value==='string'||Number.isSafeInteger(value))&&/^[1-9]\d{0,18}$/.test(String(value))?String(value):'';
const receivablePrefix='fr-fin-workbench:receivable:';
const contractStageName=(row,stages=[])=>row.stageLabel||row.stage_label||stages.find(s=>String(s.id)===String(row.stage_id||row.stageId))?.stageLabel||J.stageName(row.stage);
module.exports=function(page,api){
 require('./receipt-options').attach(page);
 require('./receipt-directory').attach(page);
 page.openPayrollExpense=async function(){
  const route=this.options||{},post=auth.currentApiPost();
  if(!route.payrollRecord||this.__payrollOpened||!this.data.journeyEnabled||this.data.wbForm||this.data.registerBusy||this.data.paymentPending)return;
  const model=require('../payroll/model'),recordId=model.id(route.payrollRecord);
  if(!recordId||model.id(post?.orgId)!==route.payrollCompany||model.id(post?.postId)!==route.payrollPost||this.__ledgerRouteIdentity!==this.__financeIdentity)return;
  const session=http.sessionGuard(),generation=this.wbGeneration,epoch=this.__financeReadEpoch,request=this.__payrollRead={};
  const alive=()=>session()&&!this.__disposed&&!this.__financeHidden&&this.__payrollRead===request&&generation===this.wbGeneration&&epoch===this.__financeReadEpoch&&this.options?.payrollRecord===recordId;
  try{
   const response=await http.get('/franchise/finance/payroll/records/'+recordId);
   if(!alive()||this.data.wbForm||this.data.registerBusy||this.data.paymentPending||this.data.journeyResult)return;
   const row=model.record(response,route.payrollCompany),settlement=model.settlement(response.settlement);
   if(row.id!==recordId||settlement.currentRecordId!==recordId)throw Error('核算版本已有更正，请返回核算记录重新核对');
   if(row.assessment&&response.review?.status!=='APPROVED')throw Error('该版本尚未复核通过');
   if(!settlement.canRegister)throw Error('已无可登记的未发余额，请返回薪酬核算核对原单');
   this.openWorkbenchEntry(event('expense'));
   if(this.data.wbForm?.type!=='expense')return;
   this.__payrollOpened=true;
   this.setData({'wbForm.payrollRecordId':recordId,'wbForm.payrollRegistrationCount':settlement.registrationCount,
    'wbForm.scope':'company','wbForm.scopeLabel':'公司日常账','wbForm.category':'绩效薪酬','wbForm.fundingType':'COMPANY',
    'wbForm.counterparty':row.userName,'wbForm.name':row.month+' 绩效薪酬','wbForm.payrollFamily':model.FAMILIES.find(r=>r.key===row.family).label,
    'wbForm.payrollPaid':settlement.paidText,'wbForm.payrollUnpaidCents':response.settlement.unpaidCents,'wbForm.payrollRemaining':settlement.unpaidText,
    journeyReturnLabel:'返回薪酬核算'});
  }catch(error){if(alive())this.setData({paymentNotice:error.msg||error.message||'薪酬原单暂不可用，请返回核算记录重新核对'});}
 };
 page.openMessageSource=function(){
  if(this.options?.evidence==='1')return require('./cash-proof').read(this);
  const o=this.options||{},id=String(o.messageObject||''),type=o.messageType;if(!/^\d+$/.test(id)||!type||!this.data.journeyEnabled||!this.__messageWorkbenchReady||this.data.platformFinance?.status!=='ready'||this.__messageSourceOpened)return;
  const event={currentTarget:{dataset:{id}}};
  if(type==='sale_collection_declaration'){
   const rows=(this.data.journeyDeclarations||[]).filter(r=>String(r.id)===id);
   this.__messageSourceOpened=true;
   if(rows.length!==1||stageId(rows[0].id)!==id)
    return this.setData({workbenchError:'这笔申报已处理或当前岗位不可查看，请从关联合同核对最新收款记录'});
   if(Object.prototype.hasOwnProperty.call(o,'projectId')){
    const project=stageId(o.projectId),scope=homeStageScope(this);
    if(!project||project!==stageId(rows[0].project_id)||!scope||scope!==this.__financeIdentity||this.data.projectLedgerReadOnly)
     return this.setData({workbenchError:'原申报工程或工作身份已变化，请核对最新收款记录'});
   }
   return this.openJourneyDeclaration(event);
  }
  if(type==='fin_payable'){
   this.__messageSourceOpened=true;
   if(o.fromCashLedger==='1'&&o.assign==='1'){
    const original=(this.data.journeyPayables||[]).find(row=>row.id===id&&row.canAssign&&
     !(row.projectId||row.project_id||row.bookId||row.book_id));
    if(original)return this.assignPayableBook(event);
    const message='当前原单没有补归属操作。请核对最新归属，工程费用和采购请从上游原单办理。';
    return this.setData({cashAssignmentNotice:message,workbenchError:message});
   }
   const employee=(this.data.journeyReimbursements||[]).find(r=>String(r.id)===id);
   if(employee&&employee.remaining!==0)return employee.remaining<0?this.recoverEmployee(event):this.reimburseEmployee(event);
   const payable=(this.data.journeyPayables||[]).find(r=>String(r.id)===id);
   if(payable?.canPay)return this.payJourneyRow(event);
   this.setData({flowTab:'payables',keyword:payable?.name||'',workbenchError:payable?'该应付单当前无需付款，可在列表核对最新状态':'原单已变更或当前岗位不可查看'});return;
  }
  const kind={fin_receipt:'receipt',fin_payment:'payment',fin_refund:'refund'}[type];
  if(!kind||this.__financeFlowTarget||(this.__financeFlowTabs&&this.data.flowTab!=='ledger'))return;
  if(!this.loadFinanceFlowTarget&&!this.__financeFacts)return;
  const cash=this.data.ledgerListStale?null:(this.__journeyCash||[]).find(r=>r.id===id&&r.sourceKind===kind);
  // 在途查询由原单请求标记去重。只有真正打开后才消费消息，切签中断可继续。
  if(!cash&&this.loadFinanceFlowTarget)return this.loadFinanceFlowTarget(kind,id);
  this.__messageSourceOpened=true;
  if(cash)return this.openJourneyCash({currentTarget:{dataset:{key:cash.key}}});
  this.setData({workbenchError:'未找到可查看的原始流水，请核对当前工作身份'});
 };
 page.financeTaskTarget=function(key){
  const match=String(key||'').match(/^(fr-design-fin:|fr-fin-workbench:payable:|payable:|fr-fin-workbench:reimburse:|employee:|fr-sale-finance:|declaration:)(\d+)$/);if(!match)return null;
  const kind=/reimburse|employee/.test(match[1])?'employee':/fr-sale-finance|declaration/.test(match[1])?'declaration':'payable';
  const rows=kind==='employee'?this.data.journeyReimbursements:kind==='declaration'?this.data.journeyDeclarations:this.data.journeyPayables;
  const row=(rows||[]).find(r=>String(r.id)===match[2]);return row?{kind,row}:null;
 };
 // A generic payment card may only reuse cached form data when it still agrees with the latest task.
 const legacyPayable=key=>/^fr-fin-workbench:payable:[1-9]\d{0,18}$/.test(key);
 const designPayable=key=>/^fr-design-fin:[1-9]\d{0,18}$/.test(key);
 const matchesPayable=(task,row)=>['待付款','部分付款'].includes(task.status)&&task.amountCents>0&&
  row?.canPay&&row.remainingCents===task.amountCents&&!row.materialReview&&!row.commissionHold;
 page.presentFinanceTask=function(task){
  if(!this.data.journeyEnabled)return null;const target=this.financeTaskTarget(task.key);
  if(task.clickable===false)return null;
  if(task.key?.startsWith(receivablePrefix)&&task.clickable)return {status:task.status||'待确认收款',actionLabel:'去确认'};
  if(legacyPayable(task.key)&&task.status&&!matchesPayable(task,target?.row))return {actionLabel:'重新核对'};
  if(designPayable(task.key)&&task.status)return {actionLabel:'核对设计款项'};
  if(task.key?.startsWith('fr-fin-material:'))return {actionLabel:'去核实'};
  if(!target)return null;
  const {kind,row}=target;
  const name=kind==='employee'?row.payer_name+' · '+row.stage:row.projectName+' · '+row.name;
  // Authoritative status/金额 stay intact; local descriptions are supplementary.
  if(task.status)return null;
  return {name,amount:'¥'+(kind==='declaration'?row.amountText:row.remainingText),status:kind==='declaration'?(row.contract_voided?'原合同已作废 · 待核对':'核实到账'):kind==='employee'?row.state:row.holdReason||(row.paidCents>0?'部分付款':'待付款'),clickable:kind!=='payable'||row.canPay};
 };
 page.openFinanceTask=function(e){
  const d=e.detail?.item||e.currentTarget.dataset,key=d.key||d.id;
  const task=(this.data.platformTodos?.rows||[]).find(row=>row.key===key);
  const fromToday=!!e.detail?.item||String(d.task)==='1'||!!task;
  const refresh=()=>{this.loadWorkbench();this.loadPlatformFinance(true);this.refreshFinanceTasks?.();};
  const go=url=>this.go({currentTarget:{dataset:{url}}});
  if(fromToday&&!task){wx.showToast({title:'原待办已变化，请刷新核对',icon:'none'});this.refreshFinanceTasks?.();return;}
  if(task&&!task.clickable)return;
  if(this.data.wbBusy||this.data.registerBusy||this.data.busy||this.data.declarationPending)return;
  if(typeof key==='string'&&key.startsWith(receivablePrefix)){
   if(this.__disposed||this.__financeHidden||this.data.projectLedgerReadOnly||this.data.paymentPending)return;
   const id=stageId(key.slice(receivablePrefix.length)),path=typeof task?.path==='string'?task.path:'';
   const base='/pages/admin/finance-desk/index?view=flows&tab=receivables&homeStage='+id;
   const project=base+'&projectId=',version=base+'&homeStageVersion=';
   const versioned=path.startsWith(version)&&stageId(path.slice(version.length));
   const legacy=path===base||path.startsWith(project)&&stageId(path.slice(project.length));
   if(!id||!task?.clickable||(d.url!==undefined&&d.url!==path)||(!legacy&&!versioned)){
    wx.showToast({title:'待办已变化，请刷新后重试',icon:'none'});this.refreshFinanceTasks?.();return;
   }
   // 首页和列表只跳转到当前待办的原路径。进入收支页后再核实版本、权限和余额。
   const scope=apiScope(),post=auth.currentApiPost();
   if(!scope||post?.orgType!=='store'||!['finance','finance-lead'].includes(post.roleCode)||
      (this.__financeIdentity&&scope!==this.__financeIdentity)||(legacy&&(!this.data.journeyEnabled||!this.__financeIdentity)))return;
   return go(path);
  }
  if(task&&designPayable(key)&&task.status){
   return go('/pages/admin/finance-desk/index?view=flows&tab=ledger&messageType=design_fee&messageObject='+key.slice(key.lastIndexOf(':')+1));
  }
  if(!this.data.journeyEnabled)return go(task?.path||d.url);
  if(this.data.view==='desk'&&!this.__financeFacts&&this.loadDeskDetails&&
     (legacyPayable(key)||this.financeTaskTarget(key)))return this.loadDeskDetails(()=>this.openFinanceTask(e));
  const target=this.financeTaskTarget(key);
  if(task&&legacyPayable(key)&&(!matchesPayable(task,target?.row)||this.data.financeRefreshing||this.data.platformTodos.refreshing||this.data.platformTodos.refreshError)){
   // Never pass a stale amount/state to payment or silently fall through to a generic payment picker.
   wx.showToast({title:target?.row?.holdReason||'原单金额或状态已变化，正在重新核对',icon:'none'});
   refresh();return;
  }
  if(task&&/^fr-sale-finance:[1-9]\d{0,18}$/.test(key)&&(!target||Number(target.row.amount_cents)!==task.amountCents||this.data.financeRefreshing)){
   return go('/pages/admin/finance-desk/index?view=flows&tab=receivables&messageType=sale_collection_declaration&messageObject='+key.slice(key.lastIndexOf(':')+1));
  }
  if(!target){
   if(task?.path)return go(task.path);
   return this.go(e);
  }
  if(target.kind==='payable'&&!target.row.canPay||target.kind==='employee'&&target.row.remaining===0){wx.showToast({title:target.row.holdReason||'该事项已办结',icon:'none'});refresh();return;}
  this.rememberEntryOrigin();if(this.data.view==='desk')this.setData({view:'flows',flowTab:target.kind==='declaration'?'receivables':'payables'});
  const event={currentTarget:{dataset:{id:target.row.id}}};
  if(target.kind==='employee')return target.row.remaining<0?this.recoverEmployee(event):this.reimburseEmployee(event);
  if(target.kind==='declaration')return this.openJourneyDeclaration(event);
  return this.payJourneyRow(event);
 };
 page.syncFinanceProgress=function(){
  if(!this.data.journeyEnabled||!this.__journeyProgress)return;
  const actionKeys=new Set((this.data.platformTodos?.rows||[]).filter(row=>row.clickable).flatMap(row=>{
   let match=/^fr-fin-workbench:(payable|reimburse):([1-9]\d{0,18})$/.exec(row.key);
   if(match)return [(match[1]==='reimburse'?'employee':'payable')+':'+match[2]];
   match=/^(fr-sale-finance|fr-design-fin):([1-9]\d{0,18})$/.exec(row.key);
   if(match)return [(match[1]==='fr-sale-finance'?'declaration':'payable')+':'+match[2]];
   match=/^fr-fin-material:cancel:([1-9]\d{0,18}):[1-9]\d{0,18}$/.exec(row.key);
   return match?['payable:'+match[1]]:[];
  }));
  const progress=this.__journeyProgress.filter(r=>!actionKeys.has(r.id));
  this.setData({journeyProgress:progress,...(this.data.deskHome?{'deskHome.focus':progress.slice(0,3),'deskHome.focusUrl':'/pages/admin/finance-desk/index?view=progress'}:{})});
 };
 page.setData({journeyEntryTitles:{receipt:'登记收款',payment:'登记付款',expense:'补记其他支出',payable:'登记待付费用',refund:'登记退款','expense-refund':'登记退款（支出退回）',revision:'修订收款记录',book:'新建账本',contractchange:'合同金额变更',payablechange:'结算调整',allocation:'抵扣定金',linkbook:'关联工程',assignbook:'账本归属',supplement:'补充资料',recovery:'登记员工归还'}});
 page.rememberEntryOrigin=function(){if(!this.__entryOrigin){this.__entryOptions={...this.options};this.__entryScroll=this.__navigationScrollTop||0;this.__entryOrigin={view:this.data.view,title:this.data.title,flowTab:this.data.flowTab,bookScope:this.data.bookScope,bookFlowTab:this.data.bookFlowTab,keyword:this.data.keyword};this.setData({journeyReturnLabel:this.data.view==='book'?'返回项目账本':this.data.view==='desk'?'返回财务首页':this.data.view==='reimbursements'?'返回报销列表':this.data.view==='tasks'?'返回待办列表':'返回上一页'});}};
 page.changeReimbursementTab=function(e){
  const active=e.currentTarget.dataset.state,panel=this.data.reimbursementPanel;
  if(!this.data.journeyEnabled||this.data.view!=='reimbursements'||!panel||active===panel.active||!panel.tabs.some(tab=>tab.state===active))return;
  this.setData({reimbursementPanel:Q.reimbursementPanel(this.data.journeyReimbursements,active)});
 };
 page.refreshJourney=function(){
  if(!this.data.journeyEnabled)return;
  const books=this.data.workbenchBooks||[],exact=!!homeStageRoute(this);
  const originals=(this.data.financialStages||[]).filter(s=>!exact||stageId(s.id));
  // 普通列表沿用首条归属。指定期次只接受唯一有效工程，冲突时不自动选中。
  const projects=new Map();
  for(const book of books){
   const contract=exact?stageId(book.sale_contract_id):String(book.sale_contract_id);
   const project=exact?stageId(book.project_id):book.project_id;
   if(exact&&(!contract||!project))continue;
   if(!projects.has(contract))projects.set(contract,project);
   else if(exact&&projects.get(contract)!==project)projects.set(contract,undefined);
  }
  const stages=originals.map(s=>({...s,project_id:s.project_id||
   projects.get(exact?stageId(s.contract_id):String(s.contract_id))})),facts=this.__financeFacts;
  const payables=J.payableRows(facts,books,stages,this.data.reimbursementRows,this.__deskPayables).map(q=>{if(q.sourceType!=='performance'&&q.stage!=='performance'&&!String(q.agreementRef||'').startsWith('perf-commission:'))return q;const stage=(this.__commissionStages||[]).find(s=>String(s.payableId)===q.id),hold=!stage||stage.reviewDue||!stage.eligible;return {...q,sourceType:'performance',name:stage?.label||'项目回款提成',label:(stage?.label||'项目回款提成')+' · '+q.counterparty+' · 待付 ¥'+q.remainingText,canPay:q.canPay&&!hold,canAdjust:false,contractCommission:stage?.contractCommission===true||String(q.agreementRef||'').startsWith('perf-commission:contract:'),commissionHold:hold&&q.remainingCents>0,holdReason:hold&&q.remainingCents>0?(!stage?'提成状态未能核实，请刷新重试':stage.contractCommission?stage.holdReason||'原单待核对':stage.reviewDue?'回款已变化，请由老板核对提成':'阶段回款尚未达到付款条件'):''};});
  const serverPaged=this.data.view==='flows'&&!!(this.__financeFlowTabs||this.data.flowTab==='ledger'&&this.__financeFlowRevision);
  const cash=serverPaged?(this.__journeyCash||[]):facts?J.cashRows(facts,books,stages,auth.currentApiPost()?.roleCode):[];
  if(!serverPaged)this.__journeyCash=cash;
  const month=this.data.flowScope==='all'?'':this.data.selectedMonth||this.data.platformFinance?.month||today().slice(0,7);
  const filtered=serverPaged?cash:J.filterCash(cash,{month,keyword:this.data.keyword||'',direction:this.data.journeyDirection||'all'});
  const period=serverPaged?[]:J.filterCash(cash,{month}).filter(row=>!row.internalTransfer);
  const incoming=period.filter(r=>r.sign==='+').reduce((n,r)=>n+Number(r.amount_cents),0),outgoing=period.filter(r=>r.sign!=='+').reduce((n,r)=>n+Number(r.amount_cents),0);
  const {rows:reimbursements,counts:reimbursementCounts}=J.reimbursementPresentation((this.data.reimbursementRows||[]).map(r=>({...r,...J.context(r,books,stages),
   eligibleText:V.money(r.eligible_cents),paidText:V.money(r.reimbursed_cents),remainingText:V.money(Math.abs(r.remaining)),recoveredText:V.money(r.recovered_cents)})));
  const declarations=(this.data.collectionDeclarations||[]).map(r=>({...r,...J.context({...r,sourceRef:'sale:'+r.contract_id},books,stages),name:(r.customer_name||'业主')+' · '+contractStageName(r,stages),amountText:V.money(r.amount_cents),date:day(r.received_date)}));
  const progress=[...reimbursements.filter(r=>r.state==='待报销'||r.state==='待归还').map(r=>({id:'employee:'+r.id,name:r.payer_name+' · '+r.stage,projectName:r.projectName,amount:'¥'+r.remainingText,status:r.remaining<0?'待员工归还':Number(r.reimbursed_cents)>0?'部分报销':'待报销',url:'/pages/admin/finance-desk/index?view=reimbursements'})),...payables.filter(r=>r.canPay&&!r.contractCommission&&r.sourceType!=='reimbursement'&&r.paidCents>0).map(r=>({id:'payable:'+r.id,name:r.name,projectName:r.projectName,amount:'¥'+r.remainingText,status:'部分付款',url:'/pages/admin/finance-desk/index?view=flows&tab=payables'})),...declarations.map(r=>({id:'declaration:'+r.id,name:r.name,projectName:r.projectName,amount:'¥'+r.amountText,status:r.contract_voided?'原合同已作废 · 待核对':'待核实到账',url:'/pages/admin/finance-desk/index?view=flows&tab=receivables'}))];
  this.__journeyProgress=progress;
  const accounts=this.__paymentAccounts||[...new Set([...(facts?.payments||[]),...(facts?.receipts||[])].map(r=>r.accountName).filter(Boolean))];
  const stageViews=stages.map(s=>{
   const {balance,registration}=stageMoney(s);
   return {...s,hasRemaining:registration>0,stageName:s.stageLabel||J.stageName(s.stage),remainingText:balance==null?'':V.money(balance)};
  });
  const scope=this.__financeIdentity?apiScope():'';
  if(this.__receivableViewScope!==scope){this.__receivableViewScope=scope;this.__receivableCollapsed=new Set();}
  const post=auth.currentApiPost(),rawProjects=this.__rawReceivableStages&&new Map(this.__rawReceivableStages.map(row=>[stageId(row.id),row.project_id]));
  const receivableCards=scope&&scope===this.__financeIdentity?
   ReceivableView.cards(stageViews.map((row,index)=>({...row,project_id:rawProjects?rawProjects.get(stageId(row.id)):originals[index].project_id})),books,post,!PF.registrationIssue(post),this.__receivableCollapsed):[];
  this.setData({
   receivableCards,
   ...(serverPaged?{}:{journeyCashRows:filtered,journeyCashTotal:filtered.length,journeyTotals:{incoming:V.money(incoming),outgoing:V.money(outgoing),net:V.money(incoming-outgoing)},journeyPeriod:month||'全部月份'}),
   journeyPayables:payables,journeyPayableLanes:facts?Q.payableLanes(payables,facts.payables||[],facts.payments||[],reimbursements):null,
   journeyPayableCount:payables.filter(r=>r.canPay||r.commissionHold||r.materialReview||r.materialReturnHold===true).length,
   journeyReimbursements:reimbursements,journeyReimbursementCounts:reimbursementCounts,reimbursementPanel:this.data.workbenchReady?Q.reimbursementPanel(reimbursements,this.data.reimbursementPanel?.active):null,
   journeyDeclarations:declarations,journeyAccounts:[...new Set([...accounts,'公司银行账户','公司微信','现金'])],journeyCategories:['材料','人工','运输','设计','差旅','办公','其他费用'],
   financialStages:stageViews
  });
  this.syncFinanceProgress();
  // Existing correction/void handlers operate on the same original IDs and permission flags.
  if(!serverPaged)this.ledgerSource=cash.map(r=>({...r,id:r.key,amountText:r.sign+'¥'+r.amount}));
  this.syncJourneyForm();
  if(this.syncPlatformTasks)this.syncPlatformTasks();
  this.openMessageSource();
  this.openHomeStage();
  this.openHomePayable();
 };
 // Today and message links share the same source gate; a readable stage is not write permission.
 const homeStageRoute=page=>page.data.view==='flows'&&page.data.flowTab==='receivables'&&
  Object.prototype.hasOwnProperty.call(page.options||{},'homeStage')?page.options:null;
 const homeStageScope=page=>{
  const scope=apiScope(),post=auth.currentApiPost();
  return scope&&scope===page.__ledgerRouteIdentity&&post?.orgType==='store'&&
   ['finance','finance-lead'].includes(post.roleCode)?scope:'';
 };
 const homeStageNotice=(page,notice,retry=false)=>{
  if(page.data.homeStageNotice!==notice||page.data.homeStageRetry!==retry)
   page.setData({homeStageNotice:notice,homeStageRetry:retry});
 };
 page.openHomeStage=function(){
  if(this.__disposed||this.__financeHidden)return;
  const route=homeStageRoute(this);
  if(!route||this.__homeStageOpened)return homeStageNotice(this,'');
  const id=stageId(route.homeStage),project=stageId(route.projectId);
  const versioned=Object.prototype.hasOwnProperty.call(route,'homeStageVersion'),required=stageId(route.homeStageVersion);
  if(!id||route.projectId&&!project||versioned&&!required)return homeStageNotice(this,'原期次链接不完整或原单已变化，请从最新待办核对');
  const scope=homeStageScope(this);
  if(!scope)return homeStageNotice(this,'原期次暂未核实，请切回打开此待办的门店财务岗位');
  if(this.data.projectLedgerReadOnly)return homeStageNotice(this,'当前账本为只读，不能登记收款');
  if(PF.registrationIssue(auth.currentApiPost()))return homeStageNotice(this,'原期次暂未核实，当前岗位收款权限未确认',true);
  if(scope!==this.__financeIdentity)return homeStageNotice(this,'原期次暂未核实',true);
  if(this.__homeStageLedgerState==='failed'||this.__homeStageWorkbenchFailed)return homeStageNotice(this,'原期次暂未核实',true);
  if(this.__homeStageLedgerState==='loading'||this.data.bookEmployeeFactsLoading)return homeStageNotice(this,'正在核对原期次…');
  // Old successful data retained after an unrelated failure is never a fresh gate.
  if(!this.data.journeyEnabled||this.__homeStageLedgerState!=='ready'||!this.__messageWorkbenchReady||!this.__financeFacts||
     this.data.platformFinance?.status!=='ready'||this.data.platformFinance.message)
   return homeStageNotice(this,'原期次暂未核实',true);
  const matches=(this.data.financialStages||[]).filter(row=>stageId(row.id)===id);
  const stage=matches.length===1?matches[0]:null,version=stageId(stage?.plan_version);
  const rawProject=stage?.project_id??stage?.projectId,originalProject=stageId(rawProject),contract=stageId(stage?.contract_id);
  if(!stage||!version||!contract||rawProject&&!originalProject||project&&originalProject!==project)
   return homeStageNotice(this,'原期次暂未核实',true);
  if(versioned&&version!==required)return homeStageNotice(this,'收款计划版本已变化，请从最新待办核对原期次');
  // The position profile only advertises fin:register. The scoped server response
  // must independently confirm the permission used by the actual collection command.
  if(stage.can_collect!==true)return homeStageNotice(this,'原期次暂未核实，当前岗位收款权限未确认',true);
  const {registration}=stageMoney(stage);
  if(registration==null)return homeStageNotice(this,'原期次暂未核实',true);
  if(registration===0)return homeStageNotice(this,'该期款项已收齐，请核对最新记录');
  if(this.data.wbForm||this.data.registerType||this.data.journeyResult||this.data.journeyDeclaration||this.data.wbBusy||
     this.data.registerBusy||this.data.busy||this.data.paymentPending||this.data.declarationPending)return;
  const declarations=this.data.journeyDeclarations||[],pending=declarations.filter(row=>stageId(row.stage_id)===id);
  if(pending.length>1)return homeStageNotice(this,'该期已有多笔到账申报，请在待核实到账中逐笔核对');
  if(pending.length===1){
   const row=pending[0];
   if(!stageId(row.id)||declarations.filter(r=>String(r.id)===String(row.id)).length!==1||
      row.contract_id&&stageId(row.contract_id)!==contract||
      row.project_id&&stageId(row.project_id)!==originalProject)return homeStageNotice(this,'原期次暂未核实',true);
   this.openJourneyDeclaration(event('',{id:row.id}));
   if(this.data.journeyDeclaration?.id===row.id){
    this.__homeStageOpened=true;
    homeStageNotice(this,'');
   }
   return;
  }
  this.__homeStageOpening=true;
  try{this.collectJourneyStage({currentTarget:{dataset:{id}}});}
  finally{this.__homeStageOpening=false;}
  if(this.data.wbForm?.type==='receipt'&&this.data.wbForm.stageId===id){
   this.__homeStageOpened=true;
   homeStageNotice(this,'');
  }
 };
 page.retryHomeStage=function(){
  if(this.__disposed||this.__financeHidden||this.__homeStageOpened||!this.data.homeStageRetry||!homeStageRoute(this)||!homeStageScope(this))return;
  homeStageNotice(this,'正在核对原期次…');
  if(this.__financeIdentity!==apiScope()||!this.data.journeyEnabled)return this.onShow();
  return Promise.allSettled([this.loadWorkbench(),this.loadPlatformFinance(true)]);
 };
 page.openHomePayable=function(){
  const o=this.options||{},homePayable=String(o.homePayable||''),projectId=String(o.projectId||'');
  if(!homePayable||!projectId||this.__homePayableOpened||!this.__messageWorkbenchReady||!this.__financeFacts)return;
  this.__homePayableOpened=true;
  this.__homePayableRouteError=false;
  const payable=(this.data.journeyPayables||[]).find(r=>String(r.id)===homePayable&&String(r.projectId||r.project_id||'')===projectId);
  if(!payable){this.__homePayableRouteError=true;return this.setData({workbenchError:'原应付单已变化或当前岗位不可查看，请在项目应付列表核对'});}
  if(Object.prototype.hasOwnProperty.call(o,'materialReviewId')){
   const reviewId=String(o.materialReviewId||'');
   if(/^[1-9]\d{0,18}$/.test(reviewId)&&payable.materialReview&&payable.materialReviewId===reviewId){
    this.rememberEntryOrigin();
    return this.openPayableAdjustment({currentTarget:{dataset:{id:homePayable,materialReview:reviewId}}});
   }
   this.__homePayableRouteError=true;
   return this.setData({workbenchError:'材料核实事项已变化，请在待付事项核对原应付'});
  }
  if(payable.materialReturnHold===true){
   this.__homePayableRouteError=true;
   return this.setData({flowTab:'payables',workbenchError:'原应付有退料待核实，普通付款已暂停。请从对应的退料待办核对。'});
  }
  if(payable.canPay)return this.payJourneyRow({currentTarget:{dataset:{id:homePayable}}});
  const cash=(this.__journeyCash||[]).find(r=>r.sourceKind==='payment'&&String(r.payableId)===homePayable);
  if(cash)return this.openJourneyCash({currentTarget:{dataset:{key:cash.key}}},true);
  this.__homePayableRouteError=true;
  this.setData({flowTab:'payables',workbenchError:'该应付单当前无需付款，且当前岗位没有原单查阅权限'});
 };
 page.syncJourneyForm=function(){
  if(!this.data.journeyEnabled)return;
  this.syncReceiptOptions();this.syncReceiptDirectory();
  const f=this.data.wbForm,books=this.data.workbenchBooks||[],stages=this.data.financialStages||[];
  if(f&&['receipt','expense','payable'].includes(f.type)){
   const contract=f.type==='receipt'&&f.receiptMode!=='other';
   const scopes=contract?books.filter(b=>b.scope.startsWith('project:')):[...books];
   if(contract)for(const s of stages)if(!s.project_id&&!scopes.some(b=>b.scope==='contract:'+s.contract_id))scopes.push({scope:'contract:'+s.contract_id,name:s.customer_name+' · 合同款'});
   const choices=stages.filter(s=>f.scope==='project:'+s.project_id||f.scope==='contract:'+s.contract_id);
   const stage=stages.find(s=>String(s.id)===String(f.stageId));
   const pending=(this.data.journeyDeclarations||[]).filter(d=>String(d.stage_id)===String(f.stageId));
   const cash=stage?stageMoney(stage):null;
   this.setData({journeyScopes:scopes,journeyStages:choices,journeyStage:stage?{...stage,remainingText:cash.balance==null?'':V.money(cash.balance),
    registrationText:stage.can_collect===true&&cash.difference?V.money(cash.registration):''}:null,journeyReceiptPending:pending,journeyFormTitle:f.type==='receipt'?'登记收款':f.type==='payable'?'登记待付费用':'补记其他支出'});
  }
  const form=this.data.registerForm||{},q=(this.data.journeyPayables||[]).find(r=>r.id===String(form.payableId));
  const scope=this.__entryOrigin?.view==='book'?this.data.bookScope:'';
  const options=(this.data.journeyPayables||[]).filter(r=>r.canPay&&r.sourceType!=='reimbursement'&&(!scope||r.scope===scope));
  const raw=this.data.platformRegister||{},refund=this.data.registerType==='expense-refund';
  const refunds=(refund?raw.expenseRefundable:raw.refundable)||[];
  const refundOptions=J.refundOptions(refunds,this.__journeyCash||[],refund?'payment':'receipt');
  const selected=refundOptions.find(r=>String(r.id)===String(refund?form.paymentId:form.receiptId));
  // Only authorized project books have material plans. Preserve the string id, including ids above 2^53.
  const materialProjects=books.filter(b=>/^project:[1-9]\d*$/.test(b.scope)&&(!scope||b.scope===scope))
    .map(b=>({scope:b.scope,label:[b.name,b.location||b.address].filter(Boolean).join(' · ')}));
  this.setData({materialProjects,journeyPaymentOptions:options,journeyPayment:q||null,journeyRefundOptions:refundOptions,journeyRefund:selected?{...selected,originalText:V.money(selected.amountCents),remainingText:V.money(selected.refundableCents)}:null,journeyRegisterTitle:form.reimbursement?'办理报销':this.data.registerType==='payment'?'登记付款':refund?'登记退款（支出退回）':'登记退款'});
 };
 const open=page.openRegister;
 page.openRegister=function(e,paymentReady=false){
  if(this.data.declarationPending)return;
  if(!this.data.journeyEnabled)return open.call(this,e);
  if(this.data.registerBusy||this.data.wbBusy||this.data.busy)return;
  const type=e.currentTarget.dataset.type;
  if(type==='payment'&&this.data.view==='flows'&&this.data.flowTab==='ledger'&&!this.__financeFacts&&!paymentReady){
   if(this.loadPaymentOptions)return this.loadPaymentOptions(()=>this.openRegister(e,true));
   if(this.loadDeskDetails)return this.loadDeskDetails(()=>this.openRegister(e,true));
  }
  const refundField=type==='refund'?'refundable':type==='expense-refund'?'expenseRefundable':'';
  if(refundField&&!this.__financeFacts&&!this.data.platformRegister?.[refundField]?.length&&!paymentReady)return this.loadDeskDetails(()=>this.openRegister(e,true));
  this.rememberEntryOrigin();this.setData({journeyResult:null,journeyDeclaration:null,journeyErrorField:'',...(this.options?.from==='commission'?{journeyReturnLabel:'返回项目提成'}:{})});
  const result=open.call(this,e);this.syncJourneyForm();wx.pageScrollTo({scrollTop:0,duration:0});return result;
 };
 const entry=page.openWorkbenchEntry;
 page.openWorkbenchEntry=function(e){
  if(this.data.declarationPending)return;
  if(!this.data.journeyEnabled)return entry.call(this,e);
  if(this.data.registerBusy||this.data.wbBusy||this.data.busy)return;
  this.rememberEntryOrigin();this.setData({journeyResult:null,journeyDeclaration:null,journeyErrorField:''});entry.call(this,e);
  if(e.currentTarget.dataset.type==='reimbursement'){this.__entryOrigin=null;this.__entryOptions=null;return;}
  const f=this.data.wbForm;if(f&&f.type==='receipt')this.setData({'wbForm.receiptMode':f.scope&& !f.scope.startsWith('project:')?'other':'contract'});
  this.syncJourneyForm();wx.pageScrollTo({scrollTop:0,duration:0});
 };
 const cancelRegister=page.cancelRegister,cancelWorkbench=page.cancelWorkbench;
 page.returnFinanceEntry=function(){if(this.data.designReceiptBusy||this.data.revisionBusy)return;if(this.data.designReceiptForm)return this.cancelDesignReceipt();return this.closeFinanceEntry();};
 page.closeFinanceEntry=function(){
  if(this.data.registerBusy||this.data.wbBusy||this.data.revisionBusy||this.data.busy||this.data.declarationPending)return;
  require('../../../utils/finance-keyboard').dismiss(this,wx);
  cancelRegister.call(this);cancelWorkbench.call(this);
  const origin=this.__entryOrigin,scroll=this.__entryScroll||0;if(this.__entryOptions)this.options={...this.__entryOptions};this.__entryOrigin=null;this.__entryOptions=null;
  this.__declarationFormAlive=null;
  this.setData({...(origin||{}),ledgerSpending:false,ledgerCategoryOpen:false,ledgerSplit:null,ledgerFundsForm:null,journeyResult:null,journeyDeclaration:null,declarationForm:null,bookEntryDetail:null,journeyErrorField:''});
  if(this.options?.from==='commission')return require('../../../utils/page-navigation').back({skipLocal:true,fallback:'/pages/admin/commission/index'});
  if(this.options?.payrollRecord)return require('../../../utils/page-navigation').back({skipLocal:true,fallback:'/pages/admin/payroll/index'});
  if(this.options?.fromExpenseReview==='1'||this.options?.fromCashLedger==='1')return require('../../../utils/page-navigation').back({skipLocal:true});
  this.refresh();if(this.data.view==='desk'){this.refreshFinanceTasks?.();this.syncPlatformTasks();}wx.pageScrollTo({scrollTop:scroll,duration:0});
 };
 page.changeReceiptMode=function(e){const mode=e.currentTarget.dataset.mode;if(this.data.wbBusy||this.data.paymentPending)return;const f=this.data.wbForm||{};if(f.receiptMode===mode)return;this.resetReceiptDirectory();const keep=mode==='other'?!String(f.scope||'').startsWith('contract:'):String(f.scope||'').startsWith('project:')||String(f.scope||'').startsWith('contract:');this.setData({'wbForm.receiptMode':mode,'wbForm.category':mode==='other'?'其他收款':'合同回款','wbForm.counterparty':'',...(f.receiptAccountId?{'wbForm.accountName':'','wbForm.receiptAccountId':null}:{}),'wbForm.stageId':'','wbForm.stageLabel':'','wbForm.name':'','wbForm.scope':keep?f.scope:'','wbForm.scopeLabel':keep?f.scopeLabel:'',wbError:'',journeyErrorField:''});this.syncJourneyForm();};
 page.journeyPick=function(e){
  if(this.data.paymentPending||this.data.wbBusy||this.data.declarationPending||this.data.journeyDeclaration&&!this.__declarationFormAlive?.())return;
  this.clearExpenseReview?.();
  const field=e.currentTarget.dataset.field,i=Number(e.detail.value),f=this.data.wbForm||{};
  if(field==='scope'){const r=this.data.journeyScopes[i];if(r)this.setData({...(f.receiptMode==='other'&&f.scope!==r.scope?{'wbForm.counterparty':''}:{}),'wbForm.scope':r.scope,'wbForm.scopeLabel':r.name,'wbForm.stageId':'','wbForm.stageLabel':''});}
  if(field==='stageId'){const r=this.data.journeyStages[i];if(r)this.setData({'wbForm.stageId':String(r.id),'wbForm.stageLabel':(r.stageLabel||J.stageName(r.stage)),'wbForm.name':(r.stageLabel||J.stageName(r.stage)),'wbForm.counterparty':r.customer_name,'wbForm.category':'合同回款'});}
  if(field==='category')this.setData({'wbForm.category':this.data.journeyCategories[i],...(i===0?{'wbForm.fundingType':'COMPANY'}:{})});
  if(field==='account'&&f.type==='receipt'&&f.receiptMode==='other'&&this.data.receiptDirectory){if(!this.pickReceiptAccount(i))return;}
  else if(field==='account')this.setData({[this.data.journeyDeclaration?'declarationForm.accountName':f.type?'wbForm.accountName':'registerForm.accountName']:this.data.journeyAccounts[i]});
  this.setData({journeyErrorField:'',wbError:'',registerError:''});this.syncJourneyForm();
 };
 page.openMaterialProject=function(e){
  const d=this.data,post=auth.currentApiPost(),row=d.materialProjects?.[Number(e.detail.value)];
  if(!row||!d.journeyEnabled||!d.workbenchReady||d.bookEmployeeFactsLoading||d.workbenchError||
    d.registerBusy||d.paymentPending||d.registerForm?.cancelledMaterialPayment||d.registerForm?.reimbursement||
    post?.orgType!=='store'||!['finance','finance-lead'].includes(post.roleCode))return;
  if(!/^project:[1-9]\d*$/.test(row.scope)||!(d.workbenchBooks||[]).some(b=>b.scope===row.scope)||
    (this.__entryOrigin?.view==='book'&&row.scope!==d.bookScope))return;
  this.setData({materialScope:row.scope});
  require('../../../utils/page-navigation').open('/pages/build/record/index?id='+row.scope.slice(8)+'&view=materials');
 };
 page.journeyChoosePayable=function(e){if(this.data.registerForm?.cancelledMaterialPayment)return;const q=this.data.journeyPaymentOptions[Number(e.detail.value)];if(q)this.selectJourneyPayable(q);};
 page.selectJourneyPayable=function(q){this.setData({'registerForm.payableId':q.id,'registerForm.payableIdLabel':q.name,'registerForm.amount':(q.remainingCents/100).toFixed(2),'registerForm.allowEmployee':q.allowEmployee,'registerForm.fundingType':'COMPANY','registerForm.reimbursement':q.sourceType==='reimbursement','registerForm.scope':q.scope,'registerForm.scopeLabel':q.projectName,'registerForm.name':q.name,journeyErrorField:'',registerError:''});this.syncJourneyForm();};
 page.payJourneyRow=function(e){const q=(this.data.journeyPayables||[]).find(r=>r.id===String(e.currentTarget.dataset.id));if(!q||!q.canPay)return;if(q.sourceType==='reimbursement')return this.reimburseEmployee(e);this.openRegister(event('payment'));this.selectJourneyPayable(q);};
 page.recordCancelledMaterialPayment=function(e){
  const q=(this.data.journeyPayables||[]).find(r=>r.id===String(e.currentTarget.dataset.id));
  const reviewId=q?.materialReviewId;
  if(!q?.materialReview||typeof reviewId!=='string'||!/^[1-9]\d*$/.test(reviewId)||
      this.data.declarationPending||this.data.paymentPending||this.data.registerBusy||this.data.wbBusy||this.data.busy)return;
  this.openRegister(event('payment'));
  this.selectJourneyPayable(q);
  // A payment may already have happened offline. Do not suggest the original payable amount or today's date.
  this.setData({'registerForm.amount':'','registerForm.payDate':'','registerForm.cancelledMaterialPayment':true,'registerForm.materialReviewId':reviewId,journeyRegisterTitle:'补记已实际付款'});
 };
 const reimburse=page.reimburseEmployee;
 page.reimburseEmployee=function(e){
  if(!this.data.journeyEnabled)return reimburse.call(this,e);
  const r=(this.data.journeyReimbursements||[]).find(r=>String(r.id)===String(e.currentTarget.dataset.id));if(!r||r.remaining<=0)return;
  this.openRegister(event('payment'));const q=(this.data.journeyPayables||[]).find(q=>q.id===String(r.id));
  if(q)this.selectJourneyPayable({...q,remainingCents:r.remaining});
  this.setData({'registerForm.reimbursement':true,'registerForm.allowEmployee':false,'registerForm.payableId':String(r.id),'registerForm.payableIdLabel':r.payer_name+' · '+r.stage,'registerForm.amount':(r.remaining/100).toFixed(2),'registerForm.scope':r.scope,'registerForm.scopeLabel':r.projectName,'registerForm.name':r.stage,journeyReimbursement:r});this.syncJourneyForm();
 };
 const paySource=page.paySourceRow;
 page.openEmployeeAdvance=async function(e){
  const employee=(this.data.journeyReimbursements||[]).find(r=>String(r.id)===String(e.currentTarget.dataset.id));
  const payment=(this.__financeFacts?.payments||[]).find(r=>String(r.id)===String(employee?.origin_payment_id));
  if(!employee||!payment)return;
  const refundable=(this.data.platformRegister?.expenseRefundable||[]).find(r=>String(r.id)===String(payment.id));
  const row=V.bookRows([{id:String(payment.id),type:'ADVANCE',name:employee.stage,amount_cents:payment.amountCents,date:payment.payDate,status:payment.status,account_name:payment.accountName,transaction_no:payment.transactionNo,counterparty:employee.payer_name,source_type:'design',funding_type:'EMPLOYEE'}])[0];
  const detail={...row,scope:employee.scope,projectName:employee.projectName,canRefund:Number(refundable?.refundableCents)>0};
  this.setData({bookEntryDetail:detail});
  const alive=http.requestGuard('journey-entry-detail');
  try{const result=await http.get('/franchise/finance/workbench/ledger',{scope:employee.scope});if(!alive()||this.__disposed||this.data.bookEntryDetail?.key!==detail.key)return;const original=(result.entries||[]).find(r=>r.type==='ADVANCE'&&String(r.id)===String(payment.id));if(original)this.setData({bookEntryDetail:{...detail,...V.bookRows([original])[0]}});}catch(error){if(alive()&&this.data.bookEntryDetail?.key===detail.key)wx.showToast({title:'补充资料暂未加载，可稍后重试',icon:'none'});}
 };
 page.paySourceRow=function(e){return this.data.journeyEnabled?this.payJourneyRow(e):paySource.call(this,e);};
 page.journeyChooseRefund=function(e){const r=this.data.journeyRefundOptions[Number(e.detail.value)];if(!r)return;const field=this.data.registerType==='expense-refund'?'paymentId':'receiptId';this.selectRefundSource(field,r.id,r.sourceName);this.syncJourneyForm();};
 page.toggleReceivableGroup=function(e){
  const key=e.currentTarget.dataset.key,scope=apiScope();
  if(!scope||scope!==this.__financeIdentity||scope!==this.__receivableViewScope||this.data.view!=='flows'||this.data.flowTab!=='receivables')return;
  const index=this.data.receivableCards.findIndex(row=>row.grouped&&row.key===key);
  if(index<0)return;
  const collapsed=this.__receivableCollapsed,fold=!collapsed.has(key);
  if(fold)collapsed.add(key);else collapsed.delete(key);
  this.setData({['receivableCards['+index+'].collapsed']:fold});
 };
 page.changeCashDirection=function(e){this.setData({journeyDirection:e.currentTarget.dataset.direction});return this.data.view==='flows'&&this.data.flowTab==='ledger'&&this.loadFinanceFlows?this.loadFinanceFlows({reset:true,withSummary:false}):this.refreshJourney();};
 page.openJourneyCash=async function(e,readOnly=false,messageSource=false){
  // A message can open a separately verified source even while the visible list is stale.
  if(e.currentTarget.dataset.ledgerList&&this.data.ledgerListStale)return;
  const key=e.currentTarget.dataset.key,r=messageSource?this.financeMessageRow?.(key):((this.__journeyCash||[]).find(r=>r.key===key)||this.financeMessageRow?.(key));if(!r)return;
  const entry=messageSource?{...r,financeMessageSource:true}:r;
  const alive=http.requestGuard('journey-entry-detail');this.setData({bookEntryDetail:entry,homeBookEntryReadOnly:!!readOnly});if(r.scope.startsWith('contract:'))return;try{const result=await http.get('/franchise/finance/workbench/ledger',{scope:r.scope});if(!alive()||this.__disposed||this.data.bookEntryDetail?.key!==r.key)return;const detail=(result.entries||[]).find(x=>String(x.id)===r.id&&x.type===r.type);if(detail)this.setData({bookEntryDetail:{...entry,note:detail.note,voucher_file_id:detail.voucher_file_id||r.voucher_file_id,fundMovement:r.fundMovement||J.isFundMovement(detail)}});}catch(e){if(alive()&&this.data.bookEntryDetail?.key===r.key)wx.showToast({title:'补充资料暂未加载，可稍后重试',icon:'none'});}};
 const bookEntry=page.openBookEntry;
 page.openBookEntry=function(e){
  const r=bookEntry.call(this,e);if(!r||!this.data.journeyEnabled)return;
  const scope=this.data.bookScope;
  const cash=(this.__journeyCash||[]).find(c=>c.id===String(r.id)&&c.type===r.type&&
   (scope!=='company'||(c.scope===scope&&c.date===r.date&&Number(c.amount_cents)===Number(r.amount_cents))));
  this.setData({bookEntryDetail:{...r,...cash,scope,projectName:this.data.bookName,fundMovement:cash?.fundMovement||J.isFundMovement(r)}});
 };
 page.refundBookEntry=function(){const detail=this.data.bookEntryDetail,r=detail?.financeMessageSource?this.financeMessageRow?.(detail.key):detail;if(!r||(detail?.financeMessageSource&&r.canRefund!==true)||r.fundMovement||J.isFundMovement(r)||PF.isEmployeeRecovery(r))return;const type=r.type==='RECEIPT'?'refund':'expense-refund',id=String(r.id),field=type==='refund'?'refundable':'expenseRefundable';const source={id,label:r.name+' ¥'+V.money(r.amountCents),amountCents:r.amountCents,date:r.date,refundableCents:r.refundableCents};if(r.canRefund&&Number(r.refundableCents)>0)this.setData({platformRegister:{...(this.data.platformRegister||{}),[field]:[source]}});this.openRegister(event(type));this.setData({['registerForm.'+(type==='refund'?'receiptId':'paymentId')]:id,['registerForm.'+(type==='refund'?'receiptIdLabel':'paymentIdLabel')]:r.name,'registerForm.scope':r.scope||this.data.bookScope,'registerForm.scopeLabel':r.projectName||this.data.bookName});this.syncJourneyForm();};
 page.openJourneyDeclaration=function(e){
  if(this.data.wbBusy||this.data.registerBusy||this.data.busy||this.data.declarationPending)return;
  const id=String(e.currentTarget.dataset.id),row=(this.data.journeyDeclarations||[]).find(r=>String(r.id)===id)
    ||(this.data.collectionDeclarations||[]).find(r=>String(r.id)===id);
  if(!row)return;
  this.rememberEntryOrigin();this.__declarationFormAlive=http.sessionGuard();
  this.setData({journeyDeclaration:{...row,name:row.name||(row.customer_name||'业主')+' · '+contractStageName(row,this.data.financialStages),amountText:row.amountText||V.money(row.amount_cents),date:row.date||day(row.received_date)},
    declarationForm:{accountName:row.account_name||'',method:row.requires_method_confirmation===false?(row.method||''):''},declarationPending:false,workbenchError:'',registerType:'',wbForm:null,journeyResult:null});
  wx.pageScrollTo({scrollTop:0,duration:0});
 };
 page.collectJourneyStage=function(e){
  const selected=e.currentTarget.dataset.id,original=stageId(homeStageRoute(this)?.homeStage);
  if(original&&stageId(selected)===original&&!this.__homeStageOpening){
   // 关闭表单后不自动重开。手动再点原期次仍应重新核对权限和申报。
   this.__homeStageOpened=false;
   return this.openHomeStage();
  }
  const r=(this.data.financialStages||[]).find(s=>original&&stageId(selected)===original?stageId(s.id)===original:String(s.id)===String(selected));if(!r)return;this.openWorkbenchEntry(event('receipt'));const scope=r.project_id?'project:'+r.project_id:'contract:'+r.contract_id;const book=(this.data.workbenchBooks||[]).find(b=>b.scope===scope);this.setData({'wbForm.scope':scope,'wbForm.scopeLabel':book?.name||r.customer_name+' · 合同款','wbForm.stageId':String(r.id),'wbForm.stageLabel':(r.stageLabel||J.stageName(r.stage)),'wbForm.name':(r.stageLabel||J.stageName(r.stage)),'wbForm.counterparty':r.customer_name,'wbForm.category':'合同回款'});this.syncJourneyForm();};
 page.openJourneyVoucher=async function(){const row=this.data.journeyDeclaration;if(row?.voucher_file_id)await this.openBookVoucher({voucher_file_id:row.voucher_file_id});};
 page.financeEntrySaved=function(type,form,result){
  if(!this.data.journeyEnabled)return;
  const id=typeof result==='object'&&result?(result.receiptId||result.paymentId||result.refundId||result.id):result;
  const labels={'fund-movement':'资金往来已登记',payable:'应付已登记',receipt:'收款已登记',payment:form.reimbursement?'报销已登记':'付款登记完成',expense:'付款登记完成',refund:'退款登记完成','expense-refund':'退款登记完成',recovery:'归还已登记'};
  if(!labels[type]){this.__entryOrigin=null;this.__entryOptions=null;return;}
  this.setData({journeyDeclaration:null,journeyResult:{type,title:labels[type],amount:V.money(PF.toCents(form.initialPayment||form.amount)),name:form.name||form.payableIdLabel||form.receiptIdLabel||form.paymentIdLabel||'',scope:form.scope||'',scopeLabel:form.scopeLabel||'公司收支流水',id:id?String(id):'',key:type==='fund-movement'?null:(type==='receipt'||type==='recovery'?'r-':type==='payment'||type==='expense'?'p-':'f-')+id,employee:form.fundingType==='EMPLOYEE'}});
 };
 page.viewJourneyResult=function(){const r=this.data.journeyResult;if(!r)return;if(r.type==='fund-movement')return this.viewFundReceipt();const row=(this.__journeyCash||[]).find(x=>x.key===r.key);if(row){this.setData({bookEntryDetail:row});return;}if(r.scope&&!r.scope.startsWith('contract:')){this.options={...this.options,bookScope:r.scope};this.__entryOrigin=null;this.setData({journeyResult:null,view:'book',bookScope:r.scope,title:'项目账本'});return this.loadBookLedger();}this.setData({journeyResult:null,view:'flows',flowTab:'ledger',title:'收支流水'});this.refreshJourney();};
 page.showBookCalculation=function(){wx.showModal({title:'账目口径',content:'现金结余＝累计收款＋退回公司支出－累计付款－客户退款。费用取有效应付及已确认、尚未挂应付的工程费用。实际报销计入公司付款，员工往来单列。',showCancel:false});};
 const submit=page.submitRegister,submitEntry=page.submitWorkbench;
 page.journeyInvalid=function(field,message,manual){this.setData({journeyErrorField:field,[manual?'wbError':'registerError']:message});wx.pageScrollTo({selector:'#jf-'+field,duration:200});};
 page.submitJourneyRegister=async function(){
  if(this.data.registerBusy||this.data.busy||!this.data.registerType)return;
  const type=this.data.registerType, f={...this.data.registerForm};
  const session=http.sessionGuard(), generation=this.wbGeneration, sequence=this._registerSeq;
  const post=http.currentPostId(), attempt=this.__registerValidation={};
  const alive=()=>this.__registerValidation===attempt && session() && http.currentPostId()===post &&
    !this.__disposed && this.wbGeneration===generation && this._registerSeq===sequence &&
    this.data.registerType===type && JSON.stringify(this.data.registerForm)===JSON.stringify(f);
  if(type==='payment'&&!f.payableId)return this.journeyInvalid('source','请选择待付款事项');
  const amount=PF.toCents(f.amount);if(!amount)return this.journeyInvalid('amount','请输入大于0的金额，最多两位小数');
  const cancelledMaterialPayment=type==='payment'&&f.cancelledMaterialPayment===true;
  const payable=this.data.journeyPayment;
  if(type==='payment'&&!cancelledMaterialPayment&&payable?.materialReturnHold===true)
   return this.journeyInvalid('source','原应付有退料待核实，不能登记普通付款');
  if(cancelledMaterialPayment&&(!payable?.materialReview||String(payable.id)!==String(f.payableId)||f.reimbursement||
     typeof f.materialReviewId!=='string'||f.materialReviewId!==payable.materialReviewId))
   return this.journeyInvalid('source','原材料核实事项已变化，请返回重新核对');
  // Supplemental registration records cash already paid offline. The ordinary
  // unpaid projection is intentionally zero while its original payable is reviewed.
  const remaining=f.reimbursement?this.data.journeyReimbursement?.remaining:payable?.remainingCents;
  if(type==='payment'&&!cancelledMaterialPayment&&remaining!=null&&amount>remaining)
   return this.journeyInvalid('amount','本次金额超过待付余额');
  if(type==='payment'&&!String(f.accountName||'').trim())return this.journeyInvalid('account','请选择或填写实际付款账户');
  if(type==='payment'&&this.data.journeyPayment?.sourceType==='performance'){
   try{const rows=await http.get('/franchise/performance/commission/rows',{includeContract:true}),stage=rows.flatMap(r=>r.stages||[]).find(s=>String(s.payableId)===String(f.payableId));if(!alive())return;if(!stage||stage.reviewDue||!stage.eligible)return this.journeyInvalid('source',stage?.holdReason||(stage&&!stage.contractCommission?'回款或提成状态已变化，请返回由老板核对':'回款或提成状态已变化，请返回项目提成核对'));}catch(e){if(alive())return this.journeyInvalid('source','提成状态未能核实，请重试');return;}
  }
  const date=type==='payment'?f.payDate:f.date;if(!date||date>today())return this.journeyInvalid('date','请选择实际发生日期，不能晚于今天');
  // A newer server explicitly projects an engineering hold. Recheck after the
  // form has been filled so a return filed meanwhile cannot become a stale payment.
  if(type==='payment'&&!cancelledMaterialPayment&&payable?.stage==='engineering'&&payable.materialReturnHold===false){
   try{
    const id=String(f.payableId);
    const fresh=await http.get('/franchise/finance/workbench/payables/'+encodeURIComponent(id)+'/terms');
    if(!alive())return;
    if(fresh?.payableId!==id||typeof fresh.materialReturnHold!=='boolean')
     return this.journeyInvalid('source','无法核对原应付状态，请刷新后再登记');
    if(fresh.materialReturnHold||fresh.materialReviewId)
     return this.journeyInvalid('source','原应付待核实，不能登记普通付款');
   }catch(error){if(alive())return this.journeyInvalid('source','未能核对原应付状态，请重试');return;}
  }
  if(type!=='payment'&&this.data.journeyRefund?.date&&date<this.data.journeyRefund.date)
   return this.journeyInvalid('date',type==='expense-refund'?'退回日期不能早于原付款日期':'退款日期不能早于原收款日期');
  if(type!=='payment'&&!String(f.reason||'').trim())return this.journeyInvalid('reason','请填写退回原因');
  this.setData({journeyErrorField:'',registerError:''});return submit.call(this,{type,form:f});
 };
 page.submitJourneyEntry=function(){
  if(this.data.wbBusy||this.data.registerBusy||this.data.paymentPending)return;
  const f=this.data.wbForm||{},contract=f.type==='receipt'&&f.receiptMode!=='other';
  if(!f.scope)return this.journeyInvalid('scope','请选择项目或账本',true);
  if(contract&&!f.stageId)return this.journeyInvalid('stage','请选择本次收到的合同款项',true);
  if(!contract&&!String(f.name||'').trim())return this.journeyInvalid('name','请填写这笔收支的用途',true);
  const amount=PF.toCents(f.amount);if(!amount)return this.journeyInvalid('amount','请输入大于0的金额，最多两位小数',true);
  if(contract&&(this.data.journeyReceiptPending||[]).some(r=>Number(r.amount_cents)===amount&&r.date===f.date))return this.journeyInvalid('amount','已有同日同金额的到账申报，请先核实该笔收款',true);
  if(f.type!=='receipt'&&!String(f.counterparty||'').trim())return this.journeyInvalid('counterparty','请填写收款方',true);
  if(f.type!=='payable'&&!String(f.accountName||'').trim())return this.journeyInvalid('account','请选择或填写实际收付账户',true);
  if(!f.date||f.date>today())return this.journeyInvalid('date','请选择实际发生日期，不能晚于今天',true);
  if(!this.validReceiptAccount())return this.journeyInvalid('account','当前收款账户尚未核实，请重选后再登记',true);
  this.setData({journeyErrorField:'',wbError:''});return submitEntry.call(this);
 };
 // Every secondary form keeps the same return target as the primary entry points.
 for(const name of ['createFinanceBook','linkFinanceBook','openReceiptAllocation','openFinanceSupplement','recoverEmployee','assignPayableBook','openPayableAdjustment','openRevision']){
  const original=page[name];page[name]=function(e){const messageSource=name==='openRevision'&&this.data.bookEntryDetail?.financeMessageSource&&this.data.bookEntryDetail.key===e?.currentTarget?.dataset?.id;if(name==='createFinanceBook'&&this.canCreatePreBookEntry?.()===false)return this.setData({canCreatePreBook:false});if(this.data.declarationPending)return;if(this.data.journeyEnabled){if(this.data.wbBusy||this.data.registerBusy||this.data.busy)return;this.rememberEntryOrigin();this.setData({journeyResult:null,journeyDeclaration:null,registerType:'',wbForm:null,bookEntryDetail:null});}const result=original.call(this,e,messageSource);if(this.data.journeyEnabled){this.syncJourneyForm();wx.pageScrollTo({scrollTop:0,duration:0});}return result;};
 }
 require('./ledger-ui')(page, api);
 page.cancelRegister=function(){return this.data.journeyEnabled?this.closeFinanceEntry():cancelRegister.call(this);};
 page.cancelWorkbench=function(){return this.data.journeyEnabled?this.closeFinanceEntry():cancelWorkbench.call(this);};
};
