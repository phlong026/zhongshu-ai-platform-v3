const {finance:stageMoney}=require('../../../utils/contract-stage-money');
const BookView=require('../../../utils/finance-workbench-view');
const {day:financeDay}=require('../../../utils/finance-date');
const http = require('../../../api/http');
const auth = require('../../../api/auth');
const Money = require('../../../utils/platform-finance');
const date = () => require('../../../utils/account').localDate();
const yuan = n => (Number(n || 0) / 100).toFixed(2);
const base = '/franchise/finance/workbench';
const Accounting = require('../accounting/model');
const AllocationCandidates = require('./allocation-candidates');
function withinPayrollBalance(cents, unpaid) {
  const balance = Number(unpaid);
  return typeof unpaid === 'string' && /^\d+$/.test(unpaid) && Number.isSafeInteger(balance) &&
    balance > 0 && balance <= 1e12 && cents <= balance;
}
module.exports = function (page, api) {
  page.loadWorkbench = async function (round) {
    if(['book','linkbook'].includes(this.data.wbForm?.type)&&this.data.wbForm.sourceLoading&&this.__bookSourceEpoch!==this.__financeReadEpoch)this.searchBookSources();
    this.__messageWorkbenchReady=false;this.__homeStageWorkbenchFailed=false;
    const alive = this.financeReadGuard?this.financeReadGuard('fin-workbench'):http.requestGuard('fin-workbench');
    this.setData({ workbenchError: this.__homePayableRouteError ? this.data.workbenchError : '', bookEmployeeFactsLoading:true });
    try {
      const [books, reimbursements, staff, declarations, stages, receipts,commission] = await Promise.all([round?.books?.()||http.get(base + '/books'), http.get(base + '/reimbursements'), http.get(base + '/staff'),http.get('/franchise/sales/collection-declarations'),http.get('/franchise/sales/financial-stages'),round?.receipts?.()||api.receipts(),http.get('/franchise/performance/commission/rows',{includeContract:true}).catch(()=>null)]);
      if (!alive() || this.__disposed) return;
      const rows = reimbursements.map(r => ({ ...r, pay_date:financeDay(r.pay_date), id: r.payable_id, remaining: Number(r.eligible_cents) - Number(r.reimbursed_cents) + Number(r.recovered_cents||0),
        absoluteAmount:yuan(Math.abs(Number(r.eligible_cents)-Number(r.reimbursed_cents)+Number(r.recovered_cents||0))),amount: yuan(Number(r.eligible_cents) - Number(r.reimbursed_cents) + Number(r.recovered_cents||0)), paidText: yuan(r.reimbursed_cents) }));
      this.__rawReceivableStages=stages;
      this.setData({ allocationReceipts:this.data.wbForm?.type==='allocation'?(this.data.allocationReceipts||[]):[],financialStages: stages.map(r=>{
        const title=r.label||require("./finance-journey-view").stageName(r.stage);
        const {balance}=stageMoney(r);
        return {...r,stageLabel:title,label:(r.customer_name||"合同收款")+" · "+title+(balance==null?" · 待核":" · 待收 ¥"+BookView.money(balance))};
      }),workbenchBooks: books, reimbursementRows: rows, workbenchReady:true, bookEmployeeFactsLoading:false, ...BookView.employees(this.data.bookResult,rows), workbenchStaff: staff, collectionDeclarations: declarations.map(r=>({...r,amount:yuan(r.amount_cents)})),
        'deskHome.focus': rows.filter(r => r.remaining !== 0).map(r => ({ id: r.id, name: r.payer_name + ' · '+r.stage,
          amount: '¥' + BookView.money(r.remaining), status: r.remaining < 0 ? '员工应归还公司' : Number(r.reimbursed_cents) > 0 ? '部分报销' : '待报销', url: '/pages/admin/finance-desk/index?view=reimbursements' })) });
      this.__commissionStages=commission===null?null:commission.flatMap(r=>r.stages||[]);
      if(!this.data.wbBusy&&['book','linkbook'].includes(this.data.wbForm?.type))this.setData({wbForm:{...this.data.wbForm,...require('./book-source').projectChoices(this,this.data.wbForm)}});
      this.__messageWorkbenchReady=true;
      if(this.refreshJourney)this.refreshJourney();
      if(this.data.wbForm?.type==='allocation')this.loadAllocationCandidates(this.data.wbForm.stageId);
    } catch (e) { if (alive() && !this.__disposed){this.__homeStageWorkbenchFailed=true;const patch={workbenchError:e.message||e.msg||'账本及报销加载失败',bookEmployeeFactsLoading:false};if(this.financeReadError)this.financeReadError(e,patch);else this.setData(patch);this.openHomeStage?.();} }
  };
  page.returnCollectionDeclaration=function(e){
    const id=Accounting.id(e.currentTarget.dataset.id);
    if(!id)return;
    const source=String(this.data.journeyDeclaration?.id)===id?this.data.journeyDeclaration:
      this.data.collectionDeclarations?.find(row=>String(row.id)===id);
    const voided=source?.contract_voided===true;
    const requests=this.__collectionReturnRequests ||= new Map();
    const authorized=()=>requests===this.__collectionReturnRequests&&!this.__disposed&&['finance','finance-lead'].includes(auth.currentApiPost()?.roleCode);
    if(!authorized()||this.data.wbBusy||this.data.declarationPending)return;
    for(const [rowId,request] of requests)if(!request.alive())requests.delete(rowId);
    const run=async command=>{
      const alive=()=>authorized()&&command.alive()&&requests.get(id)===command;
      if(!alive()||command.running||this.data.wbBusy||this.data.declarationPending)return;
      command.running=true;
      this.setData({workbenchError:''});
      try{
        await http.post('/franchise/sales/collection-declarations/'+encodeURIComponent(id)+'/return',command.body,{'Idempotency-Key':command.key});
        if(!alive())return;
        requests.delete(id);
        if(String(this.data.journeyDeclaration?.id||'')===id&&this.closeFinanceEntry)this.closeFinanceEntry();
        this.loadWorkbench();if(this.refreshFinanceTasks)this.refreshFinanceTasks();wx.showToast({title:voided?'已退回原申报':'已退回补充'});
      }catch(error){
        if(!alive())return;
        const code=Number(error?.code??error?.status??error?.statusCode);
        const uncertain=!Number.isFinite(code)||code<=0||code===408||code===1099000000||code>=500&&code<600;
        if(!uncertain)requests.delete(id);
        const patch={workbenchError:uncertain?'退回结果待核对，请点原单的「退回补充」重试，无需重填原因。':error.message||error.msg||'退回失败'};
        if(this.financeReadError)this.financeReadError(error,patch);else this.setData(patch);
      }finally{command.running=false;}
    };
    if(requests.has(id))return run(requests.get(id));
    const alive=http.sessionGuard();
    wx.showModal({title:voided?'退回原申报':'退回补充到账资料',editable:true,placeholderText:voided?'请填写原单核对结果和退回原因':'填写需补充或更正的内容',success:result=>{
      if(!result.confirm||!alive()||!authorized()||requests.has(id)||this.data.wbBusy||this.data.declarationPending)return;
      const reason=(result.content||'').trim();
      if(!reason||reason.length>500)return this.setData({workbenchError:'请填写退回原因，不超过500字'});
      const command={alive,body:Object.freeze({reason}),key:api.idemKey('collection-return'),running:false};
      requests.set(id,command);
      return run(command);
    }});
  };
  page.declarationInput=function(e){
    if(this.data.wbBusy||this.data.declarationPending||!this.__declarationFormAlive?.())return;
    const field=e.currentTarget.dataset.field;if(!['accountName','method'].includes(field))return;
    const value=field==='method'?['bank','cash','other'][Number(e.detail.value)]:e.detail.value;
    this.setData({['declarationForm.'+field]:value,workbenchError:''});
  };
  page.confirmCollectionDeclaration = async function(e){
    const id=String(e.currentTarget.dataset.id);if(this.data.wbBusy||this.__disposed)return;
    if(!['finance','finance-lead'].includes(auth.currentApiPost()?.roleCode))return;
    if(!this.data.journeyDeclaration||String(this.data.journeyDeclaration.id)!==id)return;
    if(!this.__declarationFormAlive?.())return;
    if(this.data.journeyDeclaration.contract_voided)return this.setData({workbenchError:'原合同已作废，请核对原申报，不能直接确认到账。'});
    if(this.__collectionReturnRequests?.get(id)?.alive())return this.setData({workbenchError:'请先核对这笔退回结果，再确认到账'});
    let command=this.__declarationPending;
    if(command&&command.id!==id)return;
    if(!command){
      const form=this.data.declarationForm||{},accountName=String(form.accountName||'').trim(),method=form.method;
      if(!accountName||accountName.length>100||!['bank','cash','other'].includes(method))return this.setData({workbenchError:'请填写实际收款账户并选择收款方式'});
      command={id,body:Object.freeze({accountName,method}),key:api.idemKey('collect-confirm'),source:{...this.data.journeyDeclaration},alive:this.__declarationFormAlive};
      this.__declarationPending=command;
    }
    const alive=()=>command.alive()&&!this.__disposed&&this.__declarationPending===command;
    this.setData({wbBusy:true,declarationPending:true,declarationForm:{...command.body},workbenchError:''});
    try{
      const result=await http.post('/franchise/sales/collection-declarations/'+encodeURIComponent(command.id)+'/confirm',command.body,{'Idempotency-Key':command.key});
      if(!alive())return;
      if(!Accounting.id(result?.receiptId))throw Error('核实结果尚未确认，请按原资料重试');
      this.__declarationPending=null;
      this.setData({wbBusy:false,declarationPending:false,declarationForm:null});
      const d=command.source;
      if(this.financeEntrySaved&&this.data.journeyEnabled)this.financeEntrySaved('receipt',{name:d.name,amount:(d.amount_cents/100).toFixed(2),scope:d.scope,scopeLabel:d.projectName},result);
      else this.setData({journeyDeclaration:null});
      this.loadWorkbench();this.loadPlatformFinance(true);if(this.refreshFinanceTasks)this.refreshFinanceTasks();wx.showToast({title:'已核实到账'});
    }catch(error){
      if(!alive())return;
      const code=Number(error?.code??error?.status??error?.statusCode),uncertain=!Number.isFinite(code)||code===-1||code>=500&&code<600;
      if(!uncertain)this.__declarationPending=null;
      const patch={wbBusy:false,declarationPending:uncertain,workbenchError:uncertain?'核实结果尚未确认，请按原资料重试。':error.message||error.msg||'核实失败'};
      if(code===1113000014){
        patch.journeyDeclaration={...this.data.journeyDeclaration,contract_voided:true};
        patch.workbenchError='原合同已作废，请核对原申报，不能直接确认到账。';
      }
      if(this.financeReadError)this.financeReadError(error,patch);else this.setData(patch);
    }
  };
  page.loadFinanceProjects = async function (round) {
    const alive=this.financeReadGuard?this.financeReadGuard('finance-projects'):http.requestGuard('finance-projects');this.setData({financeProjectLoading:true,financeProjectError:'',canCreatePreBook:!!this.canCreatePreBookEntry?.()});
    try{const books=await (round?.books?.()||http.get(base+'/books'));if(!alive()||this.__disposed)return;
      this.__financeProjectBooks=books;
      this.filterFinanceBooks({financeProjectLoading:false,financeProjectReady:true});
    }catch(e){if(alive()&&!this.__disposed){const patch={financeProjectLoading:false,financeProjectError:e.message||'账本加载失败'};if(this.financeReadError)this.financeReadError(e,patch);else this.setData(patch);}}
  };
  page.filterFinanceBooks=function(patch={}){
    const keyword=String(patch.keyword??this.data.keyword??'');
    const rows=BookView.books(this.__financeProjectBooks,keyword,patch.bookListTab??this.data.bookListTab);
    this.setData({...patch,bookSearchActive:!!keyword.trim(),financeProjects:rows,financeProjectTotal:rows.length,financeListedCount:rows.filter(row=>row.scope!=='company').length});
  };
  page.changeBookListTab=function(e){this.filterFinanceBooks({bookListTab:e.currentTarget.dataset.tab});};
  page.bookContextActive = function () {
    return !this.__disposed && !this.__financeHidden && this.options?.bookScope === this.data.bookScope
      && !this.syncFinanceIdentity?.(require('../../../utils/api-scope')());
  };
  page.loadBookLedger = async function (request,round) {
    const quiet = request === true;
    if (request?.type === 'tap' && this.data.bookLoading) return;
    if(quiet&&(this.__bookBackgroundRead||!this.canRefreshVisibleBook()))return;
    const scope=this.options.bookScope,guard=this.financeReadGuard?this.financeReadGuard('finance-book-ledger'):http.requestGuard('finance-book-ledger');
    const selectedMonth=this.data.bookMonth;
    const alive=()=>guard()&&!this.__disposed&&scope===this.options.bookScope&&scope===this.data.bookScope
      &&(scope!=='company'||selectedMonth===this.data.bookMonth);
    if(scope!==this.data.bookScope)this.setData({
      companyLedger:null,ledgerFundReceivable:'',bookPendingPayables:[],bookDepositStage:'',
      bookResult:null,bookEntryRows:[],bookEntryDetail:null,bookEntries:[],bookSummary:[],bookEmployeeRows:[],bookName:'',bookNet:'—',bookCost:'—',bookAccounting:null,bookStatus:'',bookAfterSaleScope:'',ledgerFundRows:[],ledgerFundHistory:[],ledgerFundPending:[],ledgerFundLookup:'',ledgerFundLookupError:'',ledgerFundTruncated:false,ledgerFundError:'',bookAccountingUrl:'',bookCollectionUrl:'',bookExpensesUrl:'',bookPayablesUrl:''});
    if(!quiet)this.setData({bookLoading:true,bookError:'',bookScope:scope,canLinkBook:String(scope||'').startsWith('book:')});
    if(quiet)this.__bookBackgroundRead=true;
    try{
      const month = scope==='company' ? (selectedMonth || date().slice(0,7)) : '';
      const [result,books]=await Promise.all([http.get(base+'/ledger',month?{scope,month}:{scope}),quiet?this.data.workbenchBooks||[]:round?.books?.()||http.get(base+'/books')]);
      if(!alive()||quiet&&!this.canRefreshVisibleBook())return;
      if(result.scope!=null&&result.scope!==scope)throw Error('返回的账本与当前选择不一致，请重试');
      const s=result.summary,entryRows=this.data.journeyEnabled ? require('./ledger-ui').ledgerRows(result.entries) : BookView.bookRows(result.entries),book=result.book||books.find(b=>b.scope===scope);
      const projectId = String(scope).startsWith('project:') ? Accounting.id(String(scope).slice(8)) : Accounting.id(book?.project_id);
      const accounting = result.accounting && projectId ? Accounting.view(result.accounting,projectId) : null;
      const post = auth.currentApiPost();
      const projectStatus = books.find(row => row.scope === 'project:'+projectId)?.status || book?.status;
      const bookRegisterIssue = Money.registrationIssue(post);
      const canWriteProject = !!projectId && !bookRegisterIssue;
      const bookCanRegisterExpense = canWriteProject && projectStatus !== 'ARCHIVED';
      const bookAfterSaleScope = canWriteProject && projectStatus === 'ARCHIVED' && result.archivedAfterSaleEnabled === true ? 'project:'+projectId : '';
      const tab=this.data.bookFlowTab||'cash';
      const {bookEntries=BookView.filteredRows(entryRows,tab),...period}=this.data.journeyEnabled
        ? require('./ledger-ui').monthPatch(scope,entryRows,tab,month,result.truncated,result.monthSummary) : {};
      this.setData({bookLoading:false,bookError:'',bookResult:{...result,employeeScopeIncomplete:!Array.isArray(result.reimbursementIds)},
        bookRegisterIssue, ...(!quiet?{workbenchBooks:books,bookEntryDetail:null}:{}),bookName:book?book.name:'项目账本',bookEntryRows:period.companyLedger?.entries??entryRows,canLinkBook:String(scope).startsWith('book:')&&!projectId,
        bookFlowTab:tab,bookEntries,...BookView.employees(result,this.data.reimbursementRows),bookSummary:BookView.summary(s,result.accounting,scope),
        bookAccounting:accounting&&{...accounting,contractText:result.accounting.contractRevenueCents==null?'—':'¥'+Accounting.money(result.accounting.contractRevenueCents)},bookCanRegisterExpense,bookAfterSaleScope,bookStatus:BookView.status[projectStatus]||'',bookMaterialsUrl:projectId?'/pages/build/record/index?id='+encodeURIComponent(projectId)+'&view=materials':'',
        ...period,bookAccountingUrl:projectId?'/pages/admin/accounting/index?projectId='+encodeURIComponent(projectId):'',
        bookNet:BookView.money(Number(s.received_cents)+Number(s.expense_refunded_cents)-Number(s.paid_cents)-Number(s.refunded_cents)),bookCost:BookView.money(s.committed_cents),bookCollectionUrl:projectId?'/pages/build/record/index?id='+encodeURIComponent(projectId)+'&view=payments':'',bookPayablesUrl:projectId?'/pages/admin/finance-desk/index?view=project&id='+encodeURIComponent(projectId)+'&readOnly=1&section=payables&fromLedger=1':'',bookExpensesUrl:projectId?'/pages/build/record/index?id='+encodeURIComponent(projectId)+'&view=expenses':''});
      this.syncJourneyForm?.();
      if (scope==='company' && !quiet) this.loadLedgerFunds?.();
    }catch(e){
      if(!alive())return;
      const patch=quiet?null:{bookLoading:false,bookError:e.message||'账本加载失败'};
      if(this.financeReadError)this.financeReadError(e,patch);else if(patch)this.setData(patch);
    }finally{
      if(quiet)this.__bookBackgroundRead=false;
    }
  };
  page.retryBookEmployees=function(){
    if(this.data.bookLoading||this.data.bookEmployeeFactsLoading)return;
    return Promise.all([this.loadBookLedger(),this.loadWorkbench()]);
  };
  page.changeBookFlowTab=function(e){
    if(!this.bookContextActive())return;
    const bookFlowTab=e.currentTarget.dataset.tab;
    const d=this.data,rows=d.journeyEnabled&&d.bookScope==='company'?d.companyLedger?.entries:d.bookEntryRows;
    this.setData({bookFlowTab,bookEntries:BookView.filteredRows(rows,bookFlowTab)});
  };
  page.openBookEntry=function(e){
    if(!this.bookContextActive())return;
    const entry=(this.data.bookEntries||[]).find(row=>row.key===e.currentTarget.dataset.key);
    if(!entry)return;
    this.setData({bookEntryDetail:entry});
    return entry;
  };
  page.closeBookEntry=function(){this.setData({bookEntryDetail:null});};
  page.openBookVoucher=async function(e,isCurrent=()=>true){
    const fromDetail=!e?.voucher_file_id,entry=fromDetail?this.data.bookEntryDetail:e,session=http.sessionGuard();
    const alive=()=>session()&&!this.__disposed&&isCurrent()&&
      (!fromDetail||(this.data.bookEntryDetail===entry&&(this.data.view!=='book'||this.bookContextActive())));
    if(!entry||!entry.voucher_file_id||!alive())return;
    try{const ticket=await http.post('/franchise/assets/'+encodeURIComponent(entry.voucher_file_id)+'/download-tickets');
      if(!alive())return;
      const file=await require('../../../utils/b-asset-download').downloadTicketFile({http,downloadUrl:ticket.downloadUrl,alive,label:'凭据'});
      if(!alive())return;
      if(/^image\//i.test(file.contentType))wx.previewImage({urls:[file.tempFilePath]});
      else wx.openDocument({filePath:file.tempFilePath,fileType:'pdf',showMenu:true,fail:()=>{if(alive())wx.showToast({title:'凭据打开失败',icon:'none'});}});
    }catch(e){if(alive())wx.showToast({title:e.message||'凭据加载失败',icon:'none'});}
  };
  page.loadAllocationCandidates=async function(stageId){
    const target=String((typeof stageId==='string'||typeof stageId==='number')?stageId:this.data.wbForm?.stageId||'');
    if(!target||this.data.wbForm?.type!=='allocation'||String(this.data.wbForm.stageId)!==target)return;
    const session=http.sessionGuard(),epoch=this.__financeReadEpoch||0,request=this.__allocationCandidateRequest={};
    const alive=()=>session()&&!this.__disposed&&!this.__financeHidden&&(this.__financeReadEpoch||0)===epoch&&this.__allocationCandidateRequest===request&&this.data.wbForm?.type==='allocation'&&String(this.data.wbForm.stageId)===target;
    this.setData({allocationReceipts:[],allocationReceiptsLoading:true,allocationReceiptsError:'',allocationReceiptHint:''});
    try{
      const [receipts,refunds]=await Promise.all([api.receipts(),api.refunds()]);
      if(!alive())return;
      if(!Array.isArray(receipts)||!Array.isArray(refunds))throw Error('收款或退款记录返回异常，请刷新后重试');
      const result=AllocationCandidates.candidates({stageId:target,stages:this.data.financialStages||[],receipts,refunds,books:this.data.workbenchBooks||[]});
      const rows=result.items.map(row=>({...row,label:[row.originLabel,row.name||'原收款','可抵 ¥'+BookView.money(row.availableAmountCents),row.receivedDate].filter(Boolean).join(' · ')}));
      this.setData({allocationReceipts:rows,allocationReceiptsLoading:false,allocationReceiptsError:'',allocationReceiptHint:result.hint||''});
    }catch(error){
      if(alive())this.setData({allocationReceipts:[],allocationReceiptsLoading:false,allocationReceiptsError:error.message||error.msg||'可抵扣收款加载失败，请重试',allocationReceiptHint:''});
    }
  };
  page.openReceiptAllocation=function(e){
    const stageId=String(e&&e.currentTarget&&e.currentTarget.dataset&&e.currentTarget.dataset.id||'');
    const stage=(this.data.financialStages||[]).find(row=>String(row.id)===stageId);
    if(!stage)return this.setData({wbError:'合同期次信息已变化，请刷新后重试'});
    const {registration}=stageMoney(stage);
    if(!(registration>0))return this.setData({wbError:'该期款项已收齐或金额暂不可核对，请刷新后重试'});
    this.wbKey=api.idemKey('allocate');
    this.setData({wbForm:{type:'allocation',name:'前期定金抵合同款',stageId,stageLabel:stage.stageLabel||stage.label||'合同款',stageRemainingText:BookView.money(registration)},allocationReceipts:[],allocationReceiptsLoading:true,allocationReceiptsError:'',allocationReceiptHint:'',wbError:''});
    return this.loadAllocationCandidates(stageId);
  };
  page.openFinanceSupplement=function(e){this.setData({bookEntryDetail:null});this.wbKey=api.idemKey('supplement');this.setData({wbForm:{type:'supplement',sourceType:e.currentTarget.dataset.kind,sourceId:String(e.currentTarget.dataset.id).replace(/^[rpf]-/,''),name:'补充原收付资料'},wbError:''});};
  page.recoverEmployee=function(e){const row=(this.data.reimbursementRows||[]).find(r=>r.id===String(e.currentTarget.dataset.id));if(!row||row.remaining>=0)return;this.wbKey=api.idemKey('employee-recover');this.setData({wbForm:{type:'recovery',payableId:row.id,name:'员工归还 · '+row.payer_name,amount:yuan(-row.remaining),date:date(),accountName:''},wbError:''});};
  page.assignPayableBook=function(e){
    const id=String(e.currentTarget.dataset.id),source=(this.__financeFacts?.payables||[]).find(row=>String(row.id)===id)||(this.data.rows||[]).find(row=>String(row.id)===id);
    if(!Money.canAssignPayable(source))return this.setData({wbError:'仅无上游来源的手工费用可以补充或更正归属'});
    const projectId=String(source.projectId??source.project_id??''),bookId=String(source.bookId??source.book_id??'');
    const currentScope=projectId?'project:'+projectId:bookId?'book:'+bookId:'';
    const currentBook=(this.data.workbenchBooks||[]).find(row=>row.scope===currentScope);
    this.wbKey=api.idemKey('assign-book');
    this.setData({wbForm:{type:'assignbook',payableId:id,name:currentScope?'更正手工费用归属':'补充手工费用归属',
      scope:currentScope,scopeLabel:currentBook?.name||'',isCorrection:!!currentScope,originalScopeLabel:currentBook?.name||'未关联项目',expectedScope:projectId+':'+bookId},wbError:''});
  };
  page.openContractChange=function(e){
    if(this.data.wbBusy||this.data.busy||this.__disposed)return;
    const id=String(e.currentTarget.dataset.id);
    if(!(this.data.financialStages||[]).some(r=>String(r.contract_id)===id))return this.setData({wbError:'合同数据已变化，请刷新后重试'});
    require('../../../utils/page-navigation').open('/pages/workflow/payment-plan/index?contractId='+encodeURIComponent(id));
  };
  page.openPayableAdjustment = function (event) {
    this.wbKey = api.idemKey('payable-adjust');
    const materialReviewId = String(event.currentTarget.dataset.materialReview || '');
    this.setData({ wbForm: { type: 'payablechange', payableId: String(event.currentTarget.dataset.id),
      name: materialReviewId ? '核实取消材料的原应付' : '应付结算调整',
      ...(materialReviewId ? { materialReviewId } : {}), changeKind: 'ADJUST', effectiveDate: date(), termsLoading: true }, wbError: '' });
    return this.loadPayableTerms();
  };
  page.loadPayableTerms = async function () {
    const f = this.data.wbForm;
    if (f?.type !== 'payablechange') return;
    const guard = http.sessionGuard(), key = this.wbKey;
    const alive = () => guard() && !this.__disposed && this.wbKey === key && this.data.wbForm?.payableId === f.payableId;
    this.setData({ 'wbForm.termsLoading': true, wbError: '' });
    try {
      const terms = await http.get(base + '/payables/' + encodeURIComponent(f.payableId) + '/terms');
      if (!alive()) return;
      if (!terms?.originalDate || !Number.isSafeInteger(terms.version) || !Array.isArray(terms.history)) {
        throw Error('无法核实应付原单的版本');
      }
      if (f.materialReviewId && String(terms.materialReviewId || '') !== f.materialReviewId) {
        this.setData({ 'wbForm.terms': null });
        throw Error('这笔材料核实事项已变化，请关闭后刷新待付款列表');
      }
      const labels = { ORIGINAL: '初始版本', LEGACY: '可核历史起点', ADJUST: '后续业务调整', CORRECT: '更正原单' };
      const history = terms.history.map(row => ({ ...row, label: labels[row.kind], amount: yuan(row.totalCents) }));
      this.setData({ 'wbForm.terms': { ...terms, history }, 'wbForm.amount': f.materialReviewId ? '' : yuan(terms.totalCents),
        'wbForm.dueDate': terms.dueDate || '' });
    } catch (error) {
      if (alive()) this.setData({ wbError: error.message || '应付原单未加载，请重试' });
    } finally {
      if (alive()) this.setData({ 'wbForm.termsLoading': false });
    }
  };
  page.choosePayableChange = function (event) {
    const f = this.data.wbForm, kind = event.currentTarget.dataset.kind;
    if (f?.type !== 'payablechange' || f.materialReviewId || !f.terms || this.data.wbBusy || this.data.paymentPending
      || (kind !== 'ADJUST' && (kind !== 'CORRECT' || !f.terms.canCorrect)) || f.changeKind === kind) return;
    const original = f.terms.history.find(row => row.kind === 'CORRECT' || row.kind === 'ORIGINAL');
    const basis = kind === 'CORRECT' && original ? original : f.terms;
    this.setData({ 'wbForm.changeKind': kind, 'wbForm.amount': yuan(basis.totalCents), 'wbForm.dueDate': basis.dueDate || '',
      'wbForm.reason': '', 'wbForm.voucherFileId': null, 'wbForm.voucherPath': '', 'wbForm.voucherName': '', wbError: '' });
  };
  page.clearPayableDueDate = function () {
    if (!this.data.wbBusy && !this.data.paymentPending && this.data.wbForm?.type === 'payablechange') {
      this.setData({ 'wbForm.dueDate': '' });
    }
  };
  page.openChangeEvidence = function (event) {
    const id = String(event.currentTarget.dataset.id || '');
    if (!id || this.__financeHidden) return;
    const result = this.data.journeyResult;
    const isFund = result?.type === 'fund-movement';
    const movementId = result?.id, movementRead = this.__fundReceipt;
    const form = this.data.wbForm, formKey = this.wbKey, payableId = form?.payableId;
    const hasEvidence = () => {
      if (isFund) {
        const current = this.data.journeyResult, detail = current?.detail;
        return current?.type === 'fund-movement' && current.id === movementId && this.__fundReceipt === movementRead &&
          [detail?.outgoingVoucherId, detail?.incomingVoucherId, ...(detail?.corrections || []).map(row => row.evidenceFileId)]
            .some(value => String(value || '') === id);
      }
      const current = this.data.wbForm;
      return current?.type === 'payablechange' && current.payableId === payableId && this.wbKey === formKey &&
        (current.terms?.history || []).some(row => String(row.evidenceFileId || '') === id);
    };
    if (!hasEvidence()) return;
    const request = this.__changeEvidenceRequest = {}, epoch = this.__financeReadEpoch;
    return this.openBookVoucher({ voucher_file_id: id },
      () => this.__changeEvidenceRequest === request && !this.__financeHidden && this.__financeReadEpoch === epoch && hasEvidence());
  };
  page.linkFinanceBook=function(){return require('./book-source').open(this,http,api,true);};
  page.createFinanceBook = function () {
    if(this.canCreatePreBookEntry?.()===false)return this.setData({canCreatePreBook:false});
    return require('./book-source').open(this,http,api,false);
  };
  page.searchBookSources=function(){return require('./book-source').load(this,http);};
  page.pickBookSource=function(e){return require('./book-source').pick(this,e);};
  page.openWorkbenchEntry = function (e) {
    if(this.data.wbBusy||this.data.registerBusy||this.data.busy)return;
    const type = e.currentTarget.dataset.type;
    if (type === 'reimbursement') { this.setData({ view: 'reimbursements', title: '报销办理' }); return this.loadWorkbench(); }
    this.wbKey = api.idemKey(type); this.wbGeneration = (this.wbGeneration || 0) + 1;
    this._registerSeq=(this._registerSeq||0)+1;this.registerIdem=null;
    this.clearExpenseReview();
    this.setData({ registerType:'',registerForm:{},registerError:'',bookEntryDetail:null, wbForm: { type, scope: this.data.view === 'book' ? (this.data.bookScope || '') : '',scopeLabel:this.data.view==='book'?this.data.bookName:'', date: date(), category: type === 'receipt' ? '其他收款' : '其他费用', accountName: '' }, wbError: '' });
  };
  page.clearExpenseReview = function () {
    this.__expenseReview = null;
    if (this.data.expenseReview) this.setData({ expenseReview: null });
  };
  page.wbInput = function (e) {
    if (this.data.wbBusy || this.data.paymentPending) return;
    const field = e.currentTarget.dataset.field;
    if (field === 'fundingType' && this.data.ledgerSpending && this.data.ledgerSpendStatus === 'partial') return;
    this.clearExpenseReview();
    const value = field === 'fundingType' ? ['COMPANY', 'EMPLOYEE'][Number(e.detail.value)] : e.detail.value;
    if (field === 'accountName') this.touchReceiptAccount?.();
    const patch = { ['wbForm.' + field]: value };
    if (field === 'amount' && this.data.wbForm?.payrollRecordId) {
      const amount = Money.toCents(value);
      patch['wbForm.payrollExcess'] = !!amount && !withinPayrollBalance(amount, this.data.wbForm.payrollUnpaidCents);
    }
    this.setData(patch);
  };
  page.showExpenseReview = function (body, key, original, rows) {
    const review = require('./expense-review');
    const sources = review.candidates(rows);
    const keep = this.wbKey === key && this.data.wbForm?.type === body.type;
    this.wbKey = key;
    this.__expenseReview = { signature: review.signature(body), key };
    if (this.data.view === 'desk') {
      this.rememberEntryOrigin?.();
      this.setData({ view: 'flows', flowTab: 'ledger' });
    }
    this.setData({ wbForm: keep ? this.data.wbForm : review.form(body, original),
      expenseReview: { sources, reason: '' }, wbError: '' });
  };
  page.expenseReason = function (event) {
    if (this.data.expenseReview && !this.data.wbBusy && !this.data.paymentPending) {
      this.setData({ 'expenseReview.reason': event.detail.value, wbError: '' });
    }
  };
  page.openExpenseCandidate = function (event) {
    if (this.data.wbBusy || this.data.paymentPending || !this.data.wbForm || this.__financeHidden || !this.__expenseReview
      || (this.__financeIdentity && this.__financeIdentity !== require('../../../utils/api-scope')())) return;
    const { key, action } = event.currentTarget.dataset;
    const row = this.data.expenseReview?.sources.find(source => source.key === key);
    const url = action === 'payable' ? row?.payableUrl : row?.sourceUrl;
    if (url) require('../../../utils/page-navigation').open(url);
  };
  page.wbPick = function (e) {
    if(this.data.wbBusy||this.data.paymentPending)return;const field = e.currentTarget.dataset.field;
    this.clearExpenseReview();
    if(field==='receiptId'){
      if(this.data.allocationReceiptsLoading)return;
      const row=(this.data.allocationReceipts||[])[Number(e.detail.value)];
      if(row)this.setData({'wbForm.receiptId':row.id,'wbForm.receiptLabel':row.label,'wbForm.receiptAvailableAmountCents':row.availableAmountCents});
      return;
    }
    if(field==='stageId'){const row=(this.data.financialStages||[])[Number(e.detail.value)];if(row)this.setData({'wbForm.stageId':row.id,'wbForm.stageLabel':row.label});return;}
    const rows = field === 'scope' ? this.data.wbForm?.type==='linkbook'?this.data.wbForm.projectChoices:this.data.workbenchBooks : this.data.workbenchStaff;
    const row = (rows || [])[Number(e.detail.value)]; if (!row) return;
    this.setData({ ['wbForm.' + field]: field === 'scope' ? row.scope : row.id, ['wbForm.' + field + 'Label']: row.name });
  };
  page.cancelWorkbench = function () { if (this.data.wbBusy||this.data.paymentPending) return; this.wbGeneration = (this.wbGeneration || 0) + 1; this.clearExpenseReview(); this.setData({ wbForm: null, wbError: '' }); };
  page.wbVoucher = function () {
    if (this.data.wbBusy || this.data.paymentPending || !this.data.wbForm) return;
    const session = http.sessionGuard(), generation = this.wbGeneration;
    const selection = this.__voucherSelection = (this.__voucherSelection || 0) + 1;
    const context = () => { const f = this.data.wbForm || {}; return JSON.stringify([f.type,f.scope,f.id,f.recordId,f.sourceType,f.sourceId,f.payableId,f.stageId,f.receiptId]); };
    const original = context();
    const alive = () => session() && !this.__disposed && generation === this.wbGeneration && selection === this.__voucherSelection && context() === original;
    return require('../../../utils/finance-voucher').selectVoucher({ alive }).then(file => {
      if (file && alive()) this.setData({ 'wbForm.voucherPath': file.path, 'wbForm.voucherName': file.name, 'wbForm.voucherFileId': null, wbError: '' });
    }).catch(error => { if (alive()) this.setData({ wbError: error.message }); });
  };
  page.submitWorkbench = async function () {
    if (this.data.wbBusy || this.data.paymentPending || !this.data.wbForm) return;
    if(this.data.wbForm.proofOnly)return require('./cash-proof').save(this);
    const f = { ...this.data.wbForm }, aliveSession = http.sessionGuard(), generation = this.wbGeneration;
    if (f.type==='receipt'&&f.stageId&&!['finance','finance-lead'].includes(auth.currentApiPost()?.roleCode)) {
      return this.setData({wbError:'请由财务核实并登记实际收款'});
    }
    if (f.payrollRecordId) {
      const post = auth.currentApiPost(), route = this.options || {};
      if (String(post?.orgId) !== route.payrollCompany || String(post?.postId) !== route.payrollPost ||
          !['finance', 'finance-lead'].includes(post?.roleCode) || require('../../../utils/api-scope')() !== this.__ledgerRouteIdentity) {
        return this.setData({ wbForm: null, paymentNotice: '当前工作身份已变化，请重新核对薪酬原单' });
      }
    }
    const alive = () => aliveSession() && !this.__disposed && generation === this.wbGeneration;
    try {
      let body = { name: (f.name || '').trim() }, endpoint = '/books';
      if(['book','linkbook'].includes(f.type)){
        if(!this.__bookSourceAlive?.())throw Error('当前工作身份已变化，请重新打开账本来源');
        if(f.sourceLoading||f.sourceFailed)throw Error('请先加载并核对来源客户');
        if(!Accounting.id(f.customerId))throw Error('请选择前期账本的来源客户');
        body={...body,customerId:f.customerId,commissionId:f.commissionId||undefined};
      }
      if (f.archivedAfterSale && !String(f.afterSaleReference||'').trim()) throw Error('请填写原售后事项或工单号');
      if (!body.name) throw Error(f.type === 'book' ? '请填写账本名称' : '请填写名称或事项说明');
      if(['contractchange','payablechange','linkbook','assignbook','recovery','supplement','allocation'].includes(f.type)){
        if(f.type==='contractchange'){
          return this.openContractChange({currentTarget:{dataset:{id:f.contractId}}});
        }else if(f.type==='payablechange'){
          const total = /^0(?:\.0{1,2})?$/.test(String(f.amount)) ? 0 : Money.toCents(f.amount);
          if (!f.terms || f.termsLoading) throw Error('请先加载并核对原应付');
          if (total === null || !(f.reason || '').trim()) throw Error('请填写调整后结算总额和依据');
          const correct = f.changeKind === 'CORRECT';
          if (correct && (!f.terms.canCorrect || !f.voucherPath && !f.voucherFileId)) throw Error('更正原单需上传原始依据');
          if (!correct && (!f.effectiveDate || f.effectiveDate < f.terms.originalDate || f.effectiveDate > date())) {
            throw Error('生效日应在原单发生日与今天之间');
          }
          body = { totalCents: total, reason: f.reason.trim(), dueDate: f.dueDate || undefined, kind: f.changeKind,
            effectiveDate: correct ? undefined : f.effectiveDate, expectedVersion: f.terms.version,
            ...(f.materialReviewId ? { materialReviewId: f.materialReviewId } : {}) };
          endpoint = base + '/payables/' + encodeURIComponent(f.payableId) + '/adjust';
        }else if(f.type==='allocation'){
          if(!f.receiptId)throw Error('请选择原实际收款');
          const selected=(this.data.allocationReceipts||[]).find(row=>String(row.id)===String(f.receiptId)&&String(row.stageId)===String(f.stageId));
          if(!selected)throw Error('所选原收款已不符合当前合同归属，请重新加载候选款');
          body={};endpoint='/franchise/sales/stages/'+encodeURIComponent(f.stageId)+'/allocate-receipt/'+encodeURIComponent(f.receiptId);
        }else if(f.type==='supplement'){
          if(!f.voucherPath&&!(f.reason||'').trim())throw Error('请填写补充说明或凭据');body={type:f.sourceType,note:f.reason};endpoint=base+'/entries/'+encodeURIComponent(f.sourceId)+'/supplement';
        }else if(f.type==='recovery'){
          const amount=Money.toCents(f.amount);
          if(!Accounting.id(f.payableId)||!amount||!f.accountName||!f.date)throw Error('请核对原报销单、归还金额、账户及实际日期');
          body={amountCents:amount,date:f.date,accountName:f.accountName,transactionNo:f.transactionNo||undefined};endpoint=base+'/reimbursements/'+encodeURIComponent(f.payableId)+'/recover';
        }else if(f.type==='assignbook'){
          if(!f.scope||!f.reason)throw Error('请选择账本并填写依据');body={scope:f.scope,reason:f.reason,expectedScope:f.expectedScope};endpoint=base+'/payables/'+encodeURIComponent(f.payableId)+'/assign';
        }else{
          if(!(f.scope||'').startsWith('project:'))throw Error('请选择已有工程项目');
          body={customerId:f.customerId,commissionId:f.commissionId||undefined};endpoint=base+'/books/'+encodeURIComponent(f.bookId)+'/project/'+encodeURIComponent(f.scope.slice(8));
        }
      }else if (f.type !== 'book') {
        const amountCents = Money.toCents(f.amount);
        if (!amountCents || (!f.scope&&!f.stageId) || !f.date || f.date > date() || (f.type!=='payable'&&!String(f.accountName||'').trim())) throw Error('请填写归属、金额、实际日期及收付账户');
        if (f.payrollRecordId && !withinPayrollBalance(amountCents, f.payrollUnpaidCents)) {
          throw Error('不能超过未发余额，请返回薪酬核算核对付款原单');
        }
        if (f.type !== 'receipt' && !(f.counterparty || '').trim()) throw Error('请填写实际收款方');
        body = { scope: f.scope, type: f.type, name: f.name.trim(), amountCents, category: f.category, date: f.date,
          ...(f.archivedAfterSale ? {afterSaleReference:f.afterSaleReference.trim()} : {}),
          fundingType:f.fundingType||'COMPANY',payerUserId:f.fundingType==='EMPLOYEE'?f.payerUserId:undefined,
          payerName:f.fundingType==='EMPLOYEE'?f.payerUserIdLabel:undefined,counterparty: f.counterparty, accountName: f.accountName, transactionNo: f.transactionNo || undefined };
        if (f.archivedAfterSale && f.type==='expense' && f.separatePaymentDate) {
          if (!this.data.bookResult?.archivedAfterSalePaymentDateEnabled) throw Error('当前服务版本不能分别登记这两个日期');
          if (!f.paymentDate || f.paymentDate > date()) throw Error('请选择实际付款日，不能晚于今天');
          if (f.paymentDate !== f.date) body.paymentDate = f.paymentDate;
        }
        if (f.initialPayment && this.data.ledgerSpendStatus==='partial') {
          if (this.data.bookResult?.ledgerBusinessVersion !== 1) throw Error('当前后端版本尚未支持一次登记部分付款');
          if (f.fundingType==='EMPLOYEE') throw Error('部分付款由公司支付，请核对付款方');
          const initial = Money.toCents(f.initialPayment);
          if (!initial || initial >= amountCents || f.type!=='expense') throw Error('首付款须大于零且小于发生金额');
          body.initialPaymentCents = initial;
        }
        if (f.type === 'receipt' && f.receiptMode === 'other' && !f.stageId && f.receiptAccountId) {
          if (!this.validReceiptAccount?.()) throw Error('当前收款账户尚未核实，请重新选择');
          body.receiptAccountId = f.receiptAccountId;
        }
        endpoint = '/entries';
      }
      this.setData({ wbBusy: true, wbError: '' });
      if (endpoint === '/entries' && !f.payrollRecordId && ['expense', 'payable'].includes(f.type) && (this.data.journeyEnabled || this.data.expenseReview)) {
        const review = require('./expense-review'), signature = review.signature(body);
        const sameReview = this.__expenseReview?.signature === signature && this.__expenseReview.key === this.wbKey;
        if (sameReview && this.data.expenseReview) {
          const reason = String(this.data.expenseReview.reason || '').trim();
          if (!reason) throw Error('请先核对候选原单；确为独立费用时请填写依据');
          body.independentReason = reason;
        } else {
          this.__expenseReview = null;
          this.setData({ expenseReview: null });
          const requestKey = this.wbKey;
          const current = () => alive() && !this.__financeHidden && this.wbKey === requestKey;
          let result, previewUnavailable=false;
          try {
            result = await http.post(base + '/entries/candidates', body, undefined, { includeHttpStatus:true });
          } catch (error) {
            // An older backend may not offer the preview. The registration endpoint still decides whether to accept the original request.
            if (error?.statusCode !== 404 || error.postInvalid || [401,403].includes(Number(error.code))) throw error;
            if (!current()) return;
            const confirmed = await new Promise(resolve => wx.showModal({
              title:'无法自动核对原单',
              content:'请先确认这笔费用未在采购、工程费用或应付中登记。',
              confirmText:'继续登记',
              cancelText:'返回核对',
              success:result => resolve(result.confirm === true),
              fail:() => resolve(false)
            }));
            if (!confirmed || !current()) return;
            previewUnavailable=true;
          }
          if (!current()) return;
          if (!previewUnavailable && review.candidates(result?.candidates).length) {
            return this.showExpenseReview(body, this.wbKey, f, result.candidates);
          }
        }
      }
      if (f.voucherPath || f.voucherFileId) {
        const fileId = f.voucherFileId || await api.uploadVoucher(f.voucherPath, f.voucherName);
        body[f.type === 'payablechange' ? 'evidenceFileId' : 'voucherFileId'] = fileId;
        if (alive()) this.setData({ 'wbForm.voucherFileId': fileId });
      }
      if (!alive()) return;
      if (f.payrollRecordId) {
        return await this.dispatchPreparedPayment({ payrollRecordId: f.payrollRecordId, expectedRegistrationCount: f.payrollRegistrationCount,
          amountCents: body.amountCents, date: body.date, accountName: body.accountName, transactionNo: body.transactionNo,
          voucherFileId: body.voucherFileId }, this.wbKey, f, 'payroll-payment');
      }
      if (f.type==='receipt'&&f.stageId) {
        return await this.dispatchPreparedPayment({stageId:String(f.stageId),amountCents:body.amountCents,method:'other',
          transactionNo:body.transactionNo,receivedDate:body.date,voucherFileId:body.voucherFileId,accountName:body.accountName},
          this.wbKey,f,'stage-collection');
      }
      if (endpoint==='/entries') {
        if (body.receiptAccountId && !this.validReceiptAccount?.()) throw Error('工作身份或收款账户已变化，请重新核对');
        return await this.dispatchPreparedPayment(body,this.wbKey,f,'workbench-entry');
      }
      if (f.type==='recovery') return await this.dispatchPreparedPayment(
        {...body,payableId:String(f.payableId)},this.wbKey,f,'employee-recovery');
      const result=await http.post(endpoint.startsWith('/franchise/')?endpoint:base + endpoint, body, { 'Idempotency-Key': this.wbKey });
      if (!alive()) return;
      if(f.type==='linkbook')this.options={...this.options,bookScope:f.scope};
      if(this.financeEntrySaved)this.financeEntrySaved(f.type,f,result);
      this.setData({ wbForm: null });
      if(f.type==='assignbook'&&this.options?.fromCashLedger==='1'){
        wx.showToast({title:'归属已更新'});
        return require('../../../utils/page-navigation').back({skipLocal:true});
      }
      this.loadWorkbench(); this.loadPlatformFinance(true);
      if (this.data.view === 'book') this.loadBookLedger();if(this.data.view==='projects')this.loadFinanceProjects();
      wx.showToast({ title: ['payment','expense'].includes(f.type) ? '付款登记完成' : '已登记' });wx.pageScrollTo({scrollTop:0,duration:0});if(this.refreshFinanceTasks)this.refreshFinanceTasks();
    } catch (e) {
      if (alive()) this.setData({ wbError: f.type==='assignbook'&&Number(e.code)===1099000001
        ? '这笔费用的归属已变化，请关闭表单，刷新后核对原单再修改' : e.message || e.msg || '登记失败，请重试' });
    }
    finally { if (alive()) this.setData({ wbBusy: false }); }
  };
  page.reimburseEmployee = function (e) {
    const row = (this.data.reimbursementRows || []).find(r => r.id === String(e.currentTarget.dataset.id));
    if (!row || row.remaining <= 0) return;
    this.setData({ view: 'flows', flowTab: 'ledger' });
    this.openRegister({ currentTarget: { dataset: { type: 'payment' } } });
    this.setData({ 'registerForm.payableId': row.id, 'registerForm.payableIdLabel': row.payer_name + ' · '+row.stage, 'registerForm.amount': row.amount, 'registerForm.payDate': date(),'registerForm.allowEmployee':false });wx.pageScrollTo({scrollTop:0,duration:0});
  };
  page.installWorkbenchActions = function () {
    if (this.__wbActionsInstalled || !this.openRegister) return;
    const original = this.openRegister;
    this.openRegister = function (e) {
      const type = e.currentTarget.dataset.type;
      if (auth.currentApiPost()?.orgType !== 'headquarters' && ['receipt','payable','reimbursement'].includes(type)) return this.openWorkbenchEntry(e);
      return original.call(this, e);
    };
    this.__wbActionsInstalled = true;
  };
};
