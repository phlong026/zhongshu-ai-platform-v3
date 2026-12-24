const {day:financeDay}=require('../../../utils/finance-date');
const http = require('../../../api/http');
const Money = require('../../../utils/money');
const Finance = require('../../../utils/platform-finance');
const LedgerValue = require('../accounting/model');
const today = () => require('../../../utils/account').localDate();
const yuan = cents => ((Number(cents) || 0) / 100).toFixed(2);
const projectLedgerPath = id => '/franchise/finance/projects/' + encodeURIComponent(id) + '/ledger';
const managerSections = [
  { value: 'expenses', label: '项目费用' },
  { value: 'payments', label: '应付与付款' },
  { value: 'cost', label: '项目成本' },
  { value: 'profit', label: '项目毛利' }
];
const managerLedgerHeadings = {
  receipts: '合同收款明细', receivables: '剩余应收期次', payments: '公司付款明细',
  payables: '剩余应付款项', costs: '项目成本分类'
};
const managerLedgerGrants = { payments: 'payments', payables: 'payments', costs: 'cost' };
const ledgerCategories = { LABOR: '人工', TRAVEL: '差旅', OTHER: '其他' };
const ledgerLabels = { PAYABLE: '应付', ALLOCATED_COST: '分入费用', CONFIRMED_ENGINEERING_COST: '已确认工程费用（未挂应付）', PAYMENT: '付款',
  ADVANCE: '员工垫付', RECEIPT: '收款', REFUND: '客户退款', EXPENSE_REFUND: '支出退回公司',
  EMPLOYEE_REFUND: '垫付退回员工', RECEIVABLE: '合同应收', PENDING_RECEIPT: '待核实收款' };
const ledgerNames = { FULL: '设计费', FIRST: '设计首款', TAIL: '设计尾款', engineering: '材料采购', engineering_expense: '工程费用' };
function projectLedgerRow(row, index, projectId) {
  const originalExpenseId = LedgerValue.id(row.originalExpenseId);
  const id = LedgerValue.id(row.recordId) || (row.type === 'CONFIRMED_ENGINEERING_COST' ? originalExpenseId : '') || LedgerValue.id(row.id);
  const details = row.details || {};
  const holdLabel = LedgerValue.holdLabel(details.payableHold);
  const posted = details.postedRemainingCents ?? details.payableRemainingCents;
  const label = ledgerLabels[row.type] || '账目记录', amount = LedgerValue.money(row.amountCents), date = financeDay(row.occurredOn);
  const income = ['RECEIPT', 'EXPENSE_REFUND'].includes(row.type);
  const sign = income ? '+' : ['PAYMENT', 'REFUND', 'ADVANCE'].includes(row.type) ? '−' : '';
  const expenseSource = originalExpenseId ? '/pages/build/record/index?id=' + projectId + '&view=expenses&expenseId=' + originalExpenseId : '';
  const engineeringAmounts = [['工程原费用', details.engineeringAmountCents], ['有效应付', details.effectivePayableAmountCents],
    ['调整差异', details.revisionDifferenceCents]].filter(([, value]) => value != null).map(([label, value]) => ({ label, amount: LedgerValue.money(value) }));
  return { ...row, id, originalExpenseId, expenseSource, engineeringAmounts, key: row.type + ':' + (id || 'unresolved-' + index), label, typeLabel: label,
    name: ledgerNames[details.name] || details.name || label, amount, amountText: amount, date, dateText: date,
    payablePaidText: details.payablePaidCents == null ? '' : LedgerValue.money(details.payablePaidCents),
    holdLabel, payableRemainingText: posted == null ? '' : LedgerValue.money(posted),
    tone: row.type === 'EMPLOYEE_REFUND' ? '' : income ? 'income' : 'expense', sign, counterparty: details.counterparty || '',
    account_name: details.accountName || '', transaction_no: details.transactionNo || '',
    voucher_file_id: LedgerValue.id(details.voucherFileId), note: details.note || '',
    sourceLabel: ledgerCategories[details.category] || details.category || label,
    statusText: holdLabel || ({ PENDING: '待收款', OPEN: '待收款', PARTIAL: '部分到账', SETTLED: '已收齐' })[row.status] || row.status };
}

function receiptBody(row, payment, form) {
  const amountCents = Money.parseCents(form.amount);
  if (amountCents <= 0 || amountCents > payment.receivableCents) throw Error('核收金额须大于0且不超过原付款剩余可核收额');
  if (!form.receivedDate || form.receivedDate > today()) throw Error('请填写有效实际到账日期');
  if (!String(form.transactionNo || '').trim()) throw Error('请填写实际银行流水号');
  return { sourceType: 'design', designCommissionId: String(row.commissionId), designStage: row.stage,
    originPaymentId: String(payment.paymentId), amountCents, receivedDate: form.receivedDate,
    method: 'bank', transactionNo: form.transactionNo.trim(), name: '设计费核收 ' + row.commissionId + ' ' + row.stage };
}

function attach(page, api) {
  page.loadFinanceSourceRows = async function (round) {
    const read = round || api;
    const tab = this.data.flowTab;
    if (!['payables', 'receivables'].includes(tab)) return;
    const alive = (this.financeReadGuard?this.financeReadGuard('finance-source-rows'):http.requestGuard('finance-source-rows'));
    this.setData({ platformNotice: '', error: '' });
    try {
      const [source, payments, refunds] = tab === 'payables'
        ? await Promise.all([read.payables(), read.payments(), read.refunds()])
        : [await (round ? round.pendingReceipts() : api.receipts('待登记')), [], []];
      if (!alive() || this.__disposed || this.data.flowTab !== tab) return;
      let receipts = [];
      if (tab === 'payables' && source.some(row => row.sourceType === 'reimbursement' && row.status !== '已作废')) {
        receipts = await read.receipts();
        if (!alive() || this.__disposed || this.data.flowTab !== tab) return;
        if (!Array.isArray(receipts)) throw new Error('员工归还记录不完整，请刷新重试');
      }
      const keyword = String(this.data.keyword || '').trim().toLowerCase();
      const progress = tab === 'payables' ? Finance.payableProgress(source, payments, refunds, receipts) : source;
      const rows = progress.filter(row => !keyword || [row.id, row.name, row.projectId, row.sourceRef].join(' ').toLowerCase().includes(keyword)).map(row => ({
        id: String(row.id), name: row.name || ('原单 ' + row.id), status: row.materialReturnHold===true?'退料待核实':row.status,
        amountText: '¥' + yuan(tab === 'payables' ? row.remainingCents : row.amountCents), subtitle: row.sourceRef || '',
        dateText: row.dueDate || row.businessDate || row.receivedDate || '日期待核', detail: tab === 'payables' ? '累计应付 ¥' + yuan(row.totalCents) + ' · 已付 ¥' + yuan(row.paidCents)
          + (row.recoveredCents ? ' · 净归还 ¥' + yuan(row.recoveredCents) : '') : '待登记原单',
        sourceType:row.sourceType,projectId:row.projectId,bookId:row.bookId,deleted:row.deleted,
        canAssign:tab==='payables'&&row.canAssign,
        canAdjust:!['design','reimbursement'].includes(row.sourceType),payableId: tab === 'payables' ? String(row.id) : '', canPay: tab === 'payables' && row.canPay }));
      this.setData({ rows, ready: true });
    } catch (e) { if (alive() && !this.__disposed && this.data.flowTab === tab){const patch={platformNotice:e.message||e.msg||'原单列表加载失败',rows:[]};if(this.financeReadError)this.financeReadError(e,patch);else this.setData(patch);} }
  };
  page.paySourceRow = function (e) {
    const row = (this.data.rows || []).find(r => r.id === String(e.currentTarget.dataset.id));
    if (!row || !row.canPay) return;
    this.openRegister({ currentTarget: { dataset: { type: 'payment' } } });
    this.setData({ flowTab: 'ledger', 'registerForm.payableId': row.payableId, 'registerForm.payableIdLabel': row.name, 'registerForm.payDate': today() });
  };
  page.loadFinanceProjects = async function (append = false) {
    const alive = http.requestGuard('finance-projects'), pageNo = append ? (this.financeProjectPage || 1) + 1 : 1;
    this.setData({ financeProjectError: '', financeProjectLoading: true });
    try {
      const result = await api.projects(pageNo, 20, this.data.keyword || '');
      if (!alive() || this.__disposed) return;
      this.financeProjectPage = pageNo;
      const rows = result.list.map(row => ({ ...row, id: String(row.projectId), url: '/pages/admin/finance-desk/index?view=project&id=' + encodeURIComponent(row.projectId) }));
      this.setData({ financeProjectLoading: false, financeProjects: append ? (this.data.financeProjects || []).concat(rows) : rows, financeProjectTotal: result.total });
    } catch (e) { if (alive() && !this.__disposed) this.setData({ financeProjectLoading: false, financeProjectError: e.message || e.msg || '项目列表加载失败' }); }
  };
  page.moreFinanceProjects = function () { if ((this.data.financeProjects || []).length < this.data.financeProjectTotal) this.loadFinanceProjects(true); };
  page.loadOriginalDesignFees = async function () {
    if(!this.canViewOriginalDesignFees()){
      this.setData({designFeeRows:[],designFeeOriginalAllowed:false,designFeeStatus:'error',designFeeError:'当前工作身份已变化，请返回原委托'});
      return;
    }
    const commissionId=String(this.options.commissionId),submissionVersion=String(this.options.submissionVersion);
    const alive=this.financeReadGuard('original-design-fees');
    this.setData({designFeeRows:[],designFeeError:'',designFeeStatus:'loading'});
    try{
      const result=await api.originalDesignFees(commissionId,submissionVersion);
      if(!alive()||!this.canViewOriginalDesignFees())return;
      if(!Array.isArray(result?.list)||result.list.some(row=>String(row.commissionId)!==commissionId||
          String(row.submissionVersion)!==submissionVersion||!['FULL','FIRST','TAIL'].includes(row.stage)))
        throw Error('返回内容与原委托版本不一致，请返回重试');
      const rows=result.list.map(row=>({ key:String(row.payableId),payableId:String(row.payableId),stageLabel:({FULL:'全额',FIRST:'首款',TAIL:'尾款'})[row.stage],
        expectedText:yuan(row.expectedCents),paidText:yuan(row.storePaidNetCents),receivedText:yuan(row.hqReceivedNetCents) }));
      this.setData({designFeeRows:rows,designFeeStatus:'ready'});
    }catch(e){if(alive())this.setData({designFeeRows:[],designFeeStatus:'error',designFeeError:e?.message||e?.msg||'原设计费用暂时无法查看，请重试'});}
  };
  page.loadDesignFees = async function (append = false) {
    append = append === true;
    const alive = (this.financeReadGuard?this.financeReadGuard('design-fees'):http.requestGuard('design-fees'));
    const pageNo = append ? (this.designFeePage || 1) + 1 : 1;
    this.setData({ designFeeStatus: 'loading', designFeeError: '' });
    try {
      let result = await api.designFees(pageNo, 20);
      const messageId=this.options?.messageType==='design_fee'?String(this.options.messageObject||''):'';
      if(messageId&&!append){
        let batch=result,n=pageNo,found=batch.list.find(r=>String(r.payableId)===messageId);
        while(!found&&n*20<batch.total){batch=await api.designFees(++n,20);if(!alive()||this.__disposed)return;found=batch.list.find(r=>String(r.payableId)===messageId);}
        result={list:found?[found]:[],total:found?1:0};
        if(!found)this.setData({designFeeError:'该设计款项已变更或当前岗位不可查看，请返回消息中心刷新'});
      }
      if (!alive() || this.__disposed) return;
      this.designFeePage = pageNo;
      const rows = result.list.map(row => ({ ...row, key: row.commissionId + ':' + row.submissionVersion + ':' + row.stage,
        stageLabel: ({FULL:'全额',FIRST:'首款',TAIL:'尾款'})[row.stage] || '设计费', expectedText: yuan(row.expectedCents), paidText: yuan(row.storePaidNetCents), receivedText: yuan(row.hqReceivedNetCents), exceptionText: row.originPaymentOverReceivedCents > 0 ? '原付款与平台核收金额不一致，请先核对来源并更正' : row.financialException ? '下发后发生退款或退回，当前净额不足，请核对' : '',
        canPay: row.allowedActions.includes('PAYMENT_REGISTER'),
        payments: row.payments.map(p => ({ ...p, receivableText: yuan(p.receivableCents), canReceive: row.allowedActions.includes('RECEIPT_REGISTER') && p.receivableCents > 0 })) }));
      this.setData({ designFeeStatus: 'ready', designFeeRows: append ? (this.data.designFeeRows || []).concat(rows) : rows, designFeeTotal: result.total });
    } catch (e) { if (alive() && !this.__disposed){const patch={designFeeStatus:'error',designFeeError:e.message||e.msg||'设计费用加载失败'};if(this.financeReadError)this.financeReadError(e,patch);else this.setData(patch);} }
  };
  page.moreDesignFees = function () { if ((this.data.designFeeRows || []).length < this.data.designFeeTotal) this.loadDesignFees(true); };
  page.openDesignPayment = function (e) {
    const row = (this.data.designFeeRows || []).find(r => r.key === e.currentTarget.dataset.key);
    if (!row || !row.canPay) return;
    this.openRegister({ currentTarget: { dataset: { type: 'payment' } } });
    this.setData({ view: 'flows', flowTab: 'ledger', 'registerForm.payableId': String(row.payableId),
      'registerForm.allowEmployee':true,'registerForm.payableIdLabel': '委托 ' + row.commissionId + ' V' + row.submissionVersion + ' ' + row.stage,
      'registerForm.amount': yuan(Math.max(0, row.expectedCents - row.storePaidNetCents)), 'registerForm.payDate': today() });
  };
  page.openDesignReceipt = function (e) {
    const row = (this.data.designFeeRows || []).find(r => r.key === e.currentTarget.dataset.key);
    const payment = row && row.payments.find(p => String(p.paymentId) === String(e.currentTarget.dataset.paymentId));
    if (!payment || !payment.canReceive) return;
    this.__designReceipt = { row, payment, idem: api.idemKey('design-receipt') };
    this.setData({ designReceiptForm: { amount: '', receivedDate: today(), transactionNo: '', voucherName: '', voucherPath: '' }, designReceiptError: '', designReceiptPaymentId: String(payment.paymentId) });
  };
  page.designReceiptInput = function (e) { this.setData({ ['designReceiptForm.' + e.currentTarget.dataset.field]: e.detail.value }); };
  page.cancelDesignReceipt = function () { this.__designReceipt = null; this.setData({ designReceiptForm: null, designReceiptBusy: false }); };
  page.designReceiptVoucher = function () {
    if (this.data.designReceiptBusy || !this.__designReceipt) return;
    const ctx = this.__designReceipt, session = http.sessionGuard();
    const selection = this.__voucherSelection = (this.__voucherSelection || 0) + 1;
    const alive = () => session() && ctx === this.__designReceipt && !this.__disposed && selection === this.__voucherSelection;
    return require('../../../utils/finance-voucher').selectVoucher({ alive }).then(file => {
      if (file && alive()) this.setData({ 'designReceiptForm.voucherPath': file.path, 'designReceiptForm.voucherName': file.name, designReceiptError: '' });
    }).catch(error => { if (alive()) this.setData({ designReceiptError: error.message }); });
  };
  page.submitDesignReceipt = async function () {
    if (this.data.designReceiptBusy || !this.__designReceipt) return;
    const ctx = this.__designReceipt, session = http.sessionGuard();
    const alive = () => session() && ctx === this.__designReceipt && !this.__disposed;
    const form = { ...this.data.designReceiptForm };
    this.setData({ designReceiptBusy: true, designReceiptError: '' });
    try {
      const body = receiptBody(ctx.row, ctx.payment, form);
      if (form.voucherPath) body.voucherFileId = await api.uploadVoucher(form.voucherPath, form.voucherName);
      if (!alive()) return;
      await api.registerReceipt(body, ctx.idem);
      if (!alive()) return;
      this.cancelDesignReceipt(); this.loadPlatformFinance(true); this.loadDesignFees();
      wx.showToast({ title: '设计款已核收', icon: 'success' });
    } catch (e) { if (alive()) this.setData({ designReceiptBusy: false, designReceiptError: e.message || e.msg || '核收失败，请重试' }); }
  };
  page.loadProjectLedger = async function (append = false) {
    if (this.canLoadProjectLedger && !this.canLoadProjectLedger()) return;
    if (append && this.data.ledgerProjectLoading) return;
    if (!this.id) return this.setData({ ledgerProjectError: '缺少工程项目编号' });
    const id = String(this.id), alive = http.requestGuard('project-ledger'), manager = this.data.projectLedgerManager;
    const pageNo = append ? (this.projectLedgerPage || 1) + 1 : 1;
    const section = manager ? this.data.managerLedgerSection || 'receipts' : this.data.projectLedgerSection || '';
    this.setData({id, ledgerProjectError:'', ledgerProjectLoading:true, ...(!append ? {bookEntryDetail:null} : {})});
    try {
      const ledger = manager
        ? http.get(projectLedgerPath(id) + '/manager', {pageNo, pageSize:20, section})
        : section ? http.get(projectLedgerPath(id), {pageNo, pageSize:20, section})
        : api.projectLedger(id, pageNo, 20);
      const accounting = this.data.projectLedgerOwner && !section && !append
        ? http.get('/franchise/finance/workbench/projects/' + encodeURIComponent(id) + '/accounting')
          .then(row => LedgerValue.view(row,id)).catch(() => null)
        : null;
      const [result, ownerAccounting] = await Promise.all([ledger, accounting]);
      if (!alive() || this.__disposed || this.__financeHidden || String(this.id) !== id || (this.canLoadProjectLedger && !this.canLoadProjectLedger())) return;
      this.projectLedgerPage = pageNo;
      const s=result.summary;
      if (manager) {
        const sections = result.sections || [];
        const metrics = [
          ['receipts', '净实收', s.receivedCents], ['receivables', '剩余应收', s.receivableCents],
          ['payments', '公司净付款', s.companyNetPaidCents], ['payables', '剩余待付', s.payableOutstandingCents],
          ['costs', '已确认项目成本', s.confirmedCostCents], ['profit', '当前测算毛利', s.grossProfitCents]
        ].filter(([key]) => key === 'profit' ? sections.includes('profit')
          : !managerLedgerGrants[key] || sections.includes(managerLedgerGrants[key]))
          .map(([key, label, value]) => ({key, label, value:LedgerValue.money(value)}));
        const payable = metrics.find(item => item.key === 'payables');
        if (payable) {
          payable.holdRows = LedgerValue.holdRows(s.payableSplit);
          if (Number(s.payableSplit?.materialReviewCount)>0) payable.label='待付（不含取消）';
        }
        const grant = managerLedgerGrants[section];
        const revoked = grant && !sections.includes(grant);
        const breakdown = revoked ? null : result.breakdown;
        const entries = (breakdown?.list || []).map(row => ({
          key:row.key, name:section === 'costs' ? LedgerValue.costCategory(row.name) : row.name,
          dateText:financeDay(row.date), amountText:LedgerValue.money(row.amountCents)
        }));
        const version = String(breakdown?.revision || '');
        const pageState = { id, section, version, total:breakdown?.total, metrics:JSON.stringify(metrics) };
        const previous = this.managerLedgerPageState;
        if (append && breakdown) {
          const before = new Set((this.data.projectLedgerEntries || []).map(row => row.key));
          const different = !previous || previous.id !== id || previous.section !== section
            || previous.version !== version || previous.total !== pageState.total || previous.metrics !== pageState.metrics;
          if (different || entries.some(row => before.has(row.key))) {
            // Keep the currently displayed snapshot until the same section is fully re-read.
            await this.loadProjectLedger();
            return;
          }
        }
        this.managerLedgerPageState = breakdown ? pageState : null;
        this.setData({ledgerProjectLoading:false, projectBookName:result.projectName, projectLedgerSummary:metrics,
          projectManagerSections:sections, projectManagerCanViewExpenses:sections.includes('expenses'),
          projectManagerCanViewPayments:sections.includes('payments'), projectManagerCanViewCosts:sections.includes('cost'),
          managerLedgerSection:revoked ? 'receipts' : section, managerLedgerHeading:managerLedgerHeadings[section],
          managerLedgerUnavailable:!breakdown, projectBookNet:'—', projectAccountingUrl:'',
          projectLedgerEntries:append && breakdown ? this.data.projectLedgerEntries.concat(entries) : entries,
          projectLedgerTotal:breakdown?.total || 0});
        if (revoked) return this.loadProjectLedger();
        return;
      }
      const entries = result.entries.list.map((row, index) => projectLedgerRow(row, (pageNo - 1) * 20 + index, id));
      const metrics = [
        {key:'received',label:'累计收款',value:LedgerValue.money(s.receivedCents)},
        {key:'paid',label:'累计公司付款',value:LedgerValue.money(s.paidCents)}
      ];
      if (s.refundedCents > 0 || s.expenseRefundedCents > 0) {
        metrics.push({key:'refunded',label:'收款退款',value:LedgerValue.money(s.refundedCents)},
          {key:'returned',label:'支出退回',value:LedgerValue.money(s.expenseRefundedCents)});
      }
      metrics.push({key:'contract',label:'合同期次约定',value:s.receivableCents > 0 ? LedgerValue.money(s.receivableCents) : '—'},
        {key:'cost',label:'已确认项目费用',value:LedgerValue.money(s.payableCents)});
      const cash = [s.receivedCents, s.expenseRefundedCents, s.paidCents, s.refundedCents];
      const [received, returned, paid, refunded] = cash.map(Number);
      const net = cash.every(value => LedgerValue.money(value) !== '—') && [received, returned, paid, refunded].every(Number.isSafeInteger)
        && Number.isSafeInteger(received + returned) && Number.isSafeInteger(paid + refunded) ? received + returned - (paid + refunded) : null;
      const version = String(result.revision || '');
      const pageState = { id, section, version, total:result.entries.total, metrics:JSON.stringify(metrics) };
      const previous = this.ordinaryLedgerPageState;
      const before = append ? this.data.projectLedgerEntries || [] : [];
      if (append) {
        const different = !previous || previous.id !== id || previous.section !== section
          || previous.version !== version || previous.total !== pageState.total || previous.metrics !== pageState.metrics;
        const seen = new Set(before.map(row => row.key));
        if (different || entries.some(row => seen.has(row.key))) {
          // The offset moved. Reload the same category without showing a mixed snapshot.
          await this.loadProjectLedger();
          return;
        }
      }
      this.ordinaryLedgerPageState = pageState;
      this.setData({
        ledgerProjectLoading:false, projectBookName:result.projectName||'项目账本',
        projectBookNet:LedgerValue.money(net),
        ...(!section && !append ? {projectOwnerAccounting:ownerAccounting} : {}),
        projectLedgerSummary:metrics, projectLedgerEntries:append ? before.concat(entries) : entries,
        projectLedgerTotal:result.entries.total,
        projectAccountingUrl:'/pages/admin/accounting/index?projectId='+encodeURIComponent(id)
      });
    } catch (e) {
      if (!alive() || this.__disposed || (this.canLoadProjectLedger && !this.canLoadProjectLedger())) return;
      const revoked = e.postInvalid || [401, 403, 404, 1102000018, 1103000002].includes(Number(e.code));
      if (manager) this.managerLedgerPageState = null;
      if (revoked) this.ordinaryLedgerPageState = null;
      this.setData({ ledgerProjectLoading: false, ledgerProjectError: e.message || e.msg || '项目账加载失败',
        ...(manager || revoked ? { projectBookName: '', projectBookNet: '—', projectLedgerEntries: [], projectLedgerSummary: [],
          projectLedgerTotal: 0, projectAccountingUrl: '', projectManagerSections:[], projectManagerCanViewExpenses:false,
          projectManagerCanViewPayments:false, projectManagerCanViewCosts:false, projectOwnerAccounting:null,
          projectLedgerAccess:null, bookEntryDetail: null } : {}) });
    }
  };
  page.projectLedgerTab = function (event) {
    if (this.data.projectLedgerManager || !this.canLoadProjectLedger?.()) return;
    const section = event.currentTarget.dataset.section || '';
    if (section === this.data.projectLedgerSection || !['','payables','payments'].includes(section)) return;
    this.setData({projectLedgerSection:section, projectLedgerEntries:[], projectLedgerTotal:0, bookEntryDetail:null});
    this.loadProjectLedger();
  };
  page.openManagerLedgerSection = function (event) {
    if (!this.data.projectLedgerManager || this.__financeHidden || !this.canLoadProjectLedger?.()) return;
    const section = event.currentTarget.dataset.section;
    const metric = this.data.projectLedgerSummary?.find(item => item.key === section);
    if (!metric) return;
    if (section === 'profit') {
      wx.showModal({ title:metric.label, content:'¥' + metric.value + '\n已签合同金额减已确认项目成本', showCancel:false });
      return;
    }
    if (section !== this.data.managerLedgerSection || this.data.managerLedgerUnavailable) {
      this.setData({managerLedgerSection:section, managerLedgerHeading:managerLedgerHeadings[section],
        managerLedgerUnavailable:false, projectLedgerEntries:[], projectLedgerTotal:0});
      this.loadProjectLedger();
    }
    wx.pageScrollTo?.({selector:'#manager-ledger-details'});
  };
  page.retryManagerLedger = function () { this.loadProjectLedger(); };
  page.openLedgerBusiness = function (event) {
    if (this.__financeHidden || this.data.ledgerProjectError || !this.canLoadProjectLedger?.()) return;
    const view = event.currentTarget.dataset.view;
    if (!['payments', 'expenses'].includes(view)) return;
    if (view === 'expenses' && this.data.projectLedgerManager && !this.data.projectManagerSections?.includes('expenses')) return;
    require('../../../utils/page-navigation').open('/pages/build/record/index?id=' + encodeURIComponent(String(this.id)) + '&view=' + view);
  };
  page.openLedgerPayable = function () {
    const entry = this.data.bookEntryDetail;
    if (!this.data.projectLedgerFinance || this.__financeHidden || this.data.ledgerProjectError || !this.canLoadProjectLedger?.()
        || entry?.type !== 'PAYABLE' || !entry.id) return;
    require('../../../utils/page-navigation').open('/pages/admin/finance-desk/index?view=flows&tab=payables&homePayable='
      + encodeURIComponent(entry.id) + '&projectId=' + encodeURIComponent(String(this.id)));
  };
  page.openManagerAccess = async function () {
    if (!this.data.projectLedgerOwner || !this.canLoadProjectLedger?.() || this.data.projectAccessBusy) return;
    const id = String(this.id), alive = http.requestGuard('project-ledger-access');
    this.setData({projectAccessBusy:true, projectAccessError:''});
    try {
      const access = await http.get(projectLedgerPath(id) + '/manager-access');
      if (!alive() || this.__financeHidden || !this.canLoadProjectLedger?.()) return;
      if (!access.managerUserId) throw Error('请先为本项目指定负责人');
      this.setData({projectLedgerAccess:{...access, options:managerSections.map(option =>
        ({...option, checked:access.sections.includes(option.value)}))}});
    } catch (e) {
      if (alive() && this.canLoadProjectLedger?.()) this.setData({projectAccessError:e.message || '权限读取失败'});
    } finally {
      if (alive() && this.canLoadProjectLedger?.()) this.setData({projectAccessBusy:false});
    }
  };
  page.changeManagerAccess = function (event) {
    if (this.data.projectLedgerAccess && !this.data.projectAccessBusy) this.setData({'projectLedgerAccess.sections':event.detail.value});
  };
  page.saveManagerAccess = async function () {
    const access = this.data.projectLedgerAccess, id = String(this.id);
    if (!access || !this.data.projectLedgerOwner || !this.canLoadProjectLedger?.() || this.data.projectAccessBusy) return;
    const alive = http.requestGuard('project-ledger-access');
    this.setData({projectAccessBusy:true, projectAccessError:''});
    try {
      await http.put(projectLedgerPath(id) + '/manager-access', {managerUserId:access.managerUserId, sections:access.sections});
      if (!alive() || this.__financeHidden || !this.canLoadProjectLedger?.()) return;
      this.setData({projectLedgerAccess:null});
      wx.showToast({title:'查看权限已保存', icon:'success'});
    } catch (e) {
      if (alive() && this.canLoadProjectLedger?.()) this.setData({projectAccessError:e.message || '权限保存失败'});
    } finally {
      if (alive() && this.canLoadProjectLedger?.()) this.setData({projectAccessBusy:false});
    }
  };
  page.cancelManagerAccess = function () {
    if (!this.data.projectAccessBusy) this.setData({projectLedgerAccess:null, projectAccessError:''});
  };
  page.moreProjectLedger = function () { if ((this.data.projectLedgerEntries || []).length < this.data.projectLedgerTotal) this.loadProjectLedger(true); };
  page.openProjectLedgerEntry = function (event) {
    if (!this.data.projectLedgerReadOnly || this.__financeHidden || this.data.ledgerProjectError || !this.canLoadProjectLedger?.()) return;
    const row = (this.data.projectLedgerEntries || []).find(entry => entry.key === event.currentTarget.dataset.key);
    if (row?.id) this.setData({ bookEntryDetail: row });
  };
  page.openProjectLedgerSource = function (event) {
    if (!this.data.projectLedgerReadOnly || this.data.projectLedgerManager || this.__financeHidden || this.data.ledgerProjectError || !this.canLoadProjectLedger?.()) return;
    const url = event.currentTarget.dataset.action === 'accounting' ? this.data.projectAccountingUrl : this.data.bookEntryDetail?.expenseSource;
    if (url) require('../../../utils/page-navigation').open(url);
  };
  // Boss pages attach only these read actions; finance workbench installs its own handlers later.
  page.closeBookEntry = function () { this.setData({ bookEntryDetail: null }); };
  page.openBookVoucher = async function () {
    const entry = this.data.bookEntryDetail;
    const alive = () => this.data.projectLedgerReadOnly && !this.data.projectLedgerManager && !this.__financeHidden && !this.data.ledgerProjectError
      && this.canLoadProjectLedger?.() && this.data.bookEntryDetail === entry
      && (this.data.projectLedgerEntries || []).some(row => row.key === entry?.key && row.voucher_file_id === entry.voucher_file_id);
    if (!entry?.voucher_file_id || !alive()) return;
    try {
      const ticket = await http.post('/franchise/assets/' + encodeURIComponent(entry.voucher_file_id) + '/download-tickets');
      if (!alive()) return;
      const file = await require('../../../utils/b-asset-download').downloadTicketFile({ http, downloadUrl: ticket.downloadUrl, alive, label: '凭据' });
      if (!alive()) return;
      if (/^image\//i.test(file.contentType)) wx.previewImage({ urls: [file.tempFilePath] });
      else wx.openDocument({ filePath: file.tempFilePath, fileType: 'pdf', showMenu: true, fail: () => { if (alive()) wx.showToast({ title: '凭据打开失败', icon: 'none' }); } });
    } catch (error) { if (alive()) wx.showToast({ title: error.message || '凭据加载失败', icon: 'none' }); }
  };
}
module.exports = attach;
module.exports.receiptBody = receiptBody;
