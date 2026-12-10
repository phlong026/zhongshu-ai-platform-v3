const { money, filteredRows } = require('../../../utils/finance-workbench-view');
const { toCents } = require('../../../utils/platform-finance');
const http = require('../../../api/http');

const companyCategories = ['房租物业', '水电网络', '工资社保', '办公用品', '差旅车辆', '营销推广', '业务招待', '财税服务', '手续费', '其他费用'];
const projectCategories = ['材料', '人工班组', '专业分包', '机械租赁', '运输装卸', '设计勘测', '现场杂费', '差旅', '项目提成', '售后返修', '其他费用'];
const earlyCategories = ['量房测绘', '设计委托', '量房差旅', '渠道及客户接待', '其他费用'];
const transfers = ['可退押金', '员工借支', '股东借款', '账户互转'];
const statuses = [{ id: 'paid', label: '已付清' }, { id: 'due', label: '先记欠款' }, { id: 'partial', label: '部分付款' }];
const event = type => ({ currentTarget: { dataset: { type } } });
const displayMoney = cents => cents < 0 ? '−¥' + money(-cents) : '¥' + money(cents);

function monthView(rows, month, truncated) {
  const entries = (rows || []).filter(row => String(row.date || '').startsWith(month + '-'));
  const sum = matches => entries.reduce((total, row) => matches(row) ? total + Number(row.amount_cents || 0) : total, 0);
  const incoming = sum(row => row.type === 'RECEIPT') + sum(row => row.type === 'EXPENSE_REFUND' && !row.isEmployee);
  const outgoing = sum(row => row.type === 'PAYMENT' && !row.isEmployee) + sum(row => row.type === 'REFUND');
  const incomplete = Boolean(truncated || (rows || []).some(row => !row.date));
  return {
    entries,
    incomplete,
    cost: incomplete ? '—' : money(sum(row => filteredRows([row], 'cost').length)),
    metrics: [
      { label: '实收', value: incomplete ? '—' : displayMoney(incoming) },
      { label: '实付', value: incomplete ? '—' : displayMoney(outgoing) },
      { label: '收支净额', value: incomplete ? '—' : displayMoney(incoming - outgoing) },
    ],
  };
}

function monthPatch(scope, rows, tab, month, truncated) {
  if (scope !== 'company') return { companyLedger: null };
  const period = /^\d{4}-(0[1-9]|1[0-2])$/.test(month || '') ? month : require('../../../utils/account').localDate().slice(0, 7);
  const companyLedger = monthView(rows, period, truncated);
  return { bookMonth: period, bookMonthLabel: period.replace('-', '年') + '月',
    companyLedger, bookEntries: filteredRows(companyLedger.entries, tab) };
}

function splitState(draft) {
  const total = Number(draft.source?.amount_cents || 0);
  const weights = draft.rows.map(row => toCents(row.value) || 0);
  const weight = weights.reduce((sum, value) => sum + value, 0);
  const assigned = draft.mode === 'amount' ? weight : Math.round(total * weight / 10000);
  return { ...draft, available: draft.projects.filter(p => !draft.rows.some(row => row.scope === p.scope)),
    assigned: money(assigned), retained: money(total - assigned),
    valid: total > 0 && weights.length > 0 && weights.every(Boolean) && assigned <= total &&
      (draft.mode === 'amount' || weight <= 10000) };
}

module.exports = function attachLedgerUi(page) {
  const sync = page.syncJourneyForm;
  page.syncJourneyForm = function () {
    sync.call(this);
    const f = this.data.wbForm;
    if (this.data.view === 'book') {
      const scope = this.data.bookScope;
      this.setData({
        bookPendingPayables: scope === 'company' ? (this.data.journeyPayables || []).filter(row => row.scope === scope && row.canPay) : [],
        bookDepositStage: (this.data.financialStages || []).find(row => scope === 'project:' + row.project_id && Number(row.amount_cents) > Number(row.collected_cents))?.id || '',
      });
    }
    if (this.data.ledgerSpending) {
      const remaining = f
        ? (toCents(f.amount) || 0) - (toCents(f.initialPayment) || 0)
        : this.data.journeyPayment?.remainingCents - (toCents(this.data.registerForm?.amount) || 0);
      this.setData({ ledgerRemaining: Number.isFinite(remaining) && remaining >= 0 ? displayMoney(remaining) : '—' });
    }
    if (f?.type === 'allocation') {
      const original = (this.data.allocationReceipts || []).find(r => String(r.id) === String(f.receiptId));
      const stage = (this.data.financialStages || []).find(r => String(r.id) === String(f.stageId));
      const project = (this.data.workbenchBooks || []).find(r => r.scope === 'project:' + stage?.project_id);
      const remaining = Number(stage?.amount_cents) - Number(stage?.collected_cents) - Number(original?.availableAmountCents);
      this.setData({ ledgerDeposit: { project: project?.name, date: original?.receivedDate, name: original ? original.name || '原收款' : '',
        amount: original ? displayMoney(original.availableAmountCents) : '', remaining: Number.isFinite(remaining) && remaining >= 0 ? displayMoney(remaining) : '' } });
    }
  };

  page.openLedgerSpending = function () {
    if (this.data.wbBusy || this.data.registerBusy || this.data.paymentPending || this.data.busy) return;
    if (!this.data.journeyEnabled) return this.openRegister(event('payment'));
    const post = require('../../../api/auth').currentApiPost();
    if (this.data.bookStatus === '已归档' || Array.isArray(post?.permissions) && !post.permissions.includes('franchise:fin:register')) {
      return wx.showToast({ title: '当前账本暂不能登记支出', icon: 'none' });
    }
    this.setData({ ledgerSpending: true, ledgerSpendStatus: 'paid', ledgerStatuses: statuses, ledgerPaymentDetails: false });
    return this.openWorkbenchEntry(event('expense'));
  };

  page.changeLedgerSpending = function (e) {
    if (this.data.wbBusy || this.data.registerBusy || this.data.paymentPending) return;
    const direct = e.currentTarget.dataset.tab === 'direct';
    if (direct === Boolean(this.data.wbForm)) return;
    this.setData({ ledgerSpendStatus: 'paid', ledgerPaymentDetails: false, registerType: '', registerForm: {}, wbForm: null, wbError: '', registerError: '' });
    if (direct) return this.openWorkbenchEntry(event('expense'));
    return this.openRegister(event('payment'));
  };

  page.selectLedgerSpendStatus = function (e) {
    if (this.data.wbBusy || this.data.paymentPending) return;
    const status = e.currentTarget.dataset.value;
    if (!statuses.some(row => row.id === status)) return;
    this.clearExpenseReview();
    this.setData({ ledgerSpendStatus: status, 'wbForm.type': status === 'paid' ? 'expense' : 'payable',
      ...(status === 'partial' ? {} : { 'wbForm.initialPayment': '' }),
      ...(status === 'paid' ? {} : { 'wbForm.fundingType': 'COMPANY' }), wbError: '' });
    this.syncJourneyForm();
  };

  page.ledgerExpenseInput = function (e) { this.wbInput(e); this.syncJourneyForm(); };
  page.ledgerPaymentInput = function (e) { this.registerInput(e); this.syncJourneyForm(); };
  page.ledgerOptionalInput = function (e) { return this.data.wbForm ? this.wbInput(e) : this.registerInput(e); };
  page.returnLedgerSubpage = function () {
    if (this.data.wbBusy || this.data.registerBusy || this.data.paymentPending) return;
    if (this.data.ledgerCategoryOpen) return this.setData({ ledgerCategoryOpen: false });
    if (this.data.ledgerSplit) return this.setData({ ledgerSplit: null });
    return this.returnFinanceEntry();
  };
  page.toggleLedgerPaymentDetails = function () { this.setData({ ledgerPaymentDetails: !this.data.ledgerPaymentDetails }); };

  page.submitLedgerExpense = function () {
    if (this.data.wbBusy || this.data.registerBusy || this.data.paymentPending) return;
    const f = this.data.wbForm;
    if (this.data.ledgerSpendStatus === 'partial') {
      const paid = toCents(f.initialPayment);
      const total = toCents(f.amount);
      if (!paid || !total || paid >= total) return this.journeyInvalid('partial', '本次实付须大于零且小于发生金额', true);
      if (!String(f.accountName || '').trim()) return this.journeyInvalid('account', '请选择或填写付款账户', true);
    }
    return this.submitJourneyEntry();
  };

  page.continueLedgerPayment = async function () {
    const draft = this.data.journeyResult?.continuePayment;
    if (!draft || this.data.registerBusy || this.data.wbBusy || this.data.paymentPending || this.data.ledgerContinuing) return;
    const alive = http.sessionGuard();
    this.setData({ ledgerContinuing: true });
    try {
      let payable = (this.data.journeyPayables || []).find(row => row.id === draft.id && row.scope === draft.scope && row.canPay);
      if (!payable) {
        await Promise.all([this.loadWorkbench(), this.loadPlatformFinance(true)]);
        if (!alive() || this.data.journeyResult?.continuePayment?.id !== draft.id) return;
        payable = (this.data.journeyPayables || []).find(row => row.id === draft.id && row.scope === draft.scope && row.canPay);
      }
      if (!payable || toCents(draft.amount) > payable.remainingCents) {
        wx.showToast({ title: '待付款余额已变化，请刷新原单', icon: 'none' });
        return;
      }
      this.setData({ ledgerSpending: true, ledgerPaymentDetails: false });
      this.payJourneyRow({ currentTarget: { dataset: { id: payable.id } } });
      this.setData({
        'registerForm.amount': draft.amount, 'registerForm.payDate': draft.date, 'registerForm.accountName': draft.accountName,
        'registerForm.transactionNo': draft.transactionNo || '',
        'registerForm.voucherPath': draft.voucherPath || '', 'registerForm.voucherName': draft.voucherName || '',
      });
      this.syncJourneyForm();
    } finally {
      if (alive() && !this.__disposed) this.setData({ ledgerContinuing: false });
    }
  };

  page.viewLedgerDeposit = function () {
    const row = (this.data.allocationReceipts || []).find(r => String(r.id) === String(this.data.wbForm?.receiptId));
    if (!row) return;
    const voucher = row.voucherFileId || row.voucher_file_id;
    if (voucher) return this.openBookVoucher({ voucher_file_id: voucher });
    wx.showModal({ title: row.name || '原收款', content: '原单号 ' + row.id + '\n实收日期 ' + (row.receivedDate || '待核'), showCancel: false });
  };
  page.changeLedgerMonth = function (e) {
    this.setData(monthPatch(this.data.bookScope, this.data.bookEntryRows, this.data.bookFlowTab, e.detail.value, this.data.bookResult?.truncated));
  };

  page.openLedgerCategory = function () {
    if (!this.data.wbForm || this.data.wbBusy || this.data.paymentPending) return;
    const f = this.data.wbForm;
    this.setData({ ledgerCategoryOpen: true, ledgerCategoryDraft: f.category, ledgerCategoryScope: f.scope });
    this.searchLedgerCategory({ detail: { value: '' } });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  };
  page.searchLedgerCategory = function (e) {
    const query = e.detail.value;
    const scope = this.data.ledgerCategoryScope;
    const list = scope === 'company' ? companyCategories : String(scope || '').startsWith('book:') ? earlyCategories : projectCategories;
    this.setData({ ledgerCategoryQuery: query, ledgerCategories: list.filter(item => item.includes(query.trim())),
      ledgerTransfers: scope === 'company' ? transfers.filter(item => item.includes(query.trim())) : [] });
  };
  page.chooseLedgerCategory = function (e) { this.setData({ ledgerCategoryDraft: e.currentTarget.dataset.value }); };
  page.saveLedgerCategory = function () {
    if (!this.data.wbForm || !this.data.ledgerCategoryDraft || this.data.wbBusy || this.data.paymentPending) return;
    const category = this.data.ledgerCategoryDraft;
    this.clearExpenseReview();
    this.setData({ 'wbForm.category': category, ledgerCategoryOpen: false,
      ...(['材料', '人工班组'].includes(category) ? { 'wbForm.fundingType': 'COMPANY' } : {}) });
  };
  page.explainLedgerTransfer = function () {
    wx.showModal({ title: '资金往来', content: '该类目需要往来余额接口，当前登记表单支持经营费用。', showCancel: false });
  };

  page.openSplitPreview = function () {
    const projects = (this.data.workbenchBooks || []).filter(row => row.scope.startsWith('project:') && row.status !== 'ARCHIVED');
    const sources = filteredRows(this.data.companyLedger?.entries, 'cost').filter(row => row.type === 'PAYABLE')
      .map(row => ({ ...row, label: row.name + ' · ¥' + row.amount }));
    this.setData({ ledgerSplit: splitState({ projects, sources, rows: [], mode: 'amount', source: sources.length === 1 ? sources[0] : null }) });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  };
  page.chooseSplitSource = function (e) {
    const draft = this.data.ledgerSplit;
    if (!draft) return;
    this.setData({ ledgerSplit: splitState({ ...draft, source: draft.sources[Number(e.detail.value)], rows: [] }) });
  };
  page.changeSplitMode = function (e) {
    const draft = this.data.ledgerSplit;
    const mode = e.currentTarget.dataset.mode;
    if (mode !== draft.mode) this.setData({ ledgerSplit: splitState({ ...draft, mode, rows: draft.rows.map(row => ({ ...row, value: '' })) }) });
  };
  page.addSplitProject = function (e) {
    const draft = this.data.ledgerSplit;
    const project = draft.available[Number(e.detail.value)];
    if (project) this.setData({ ledgerSplit: splitState({ ...draft, rows: [...draft.rows, { scope: project.scope, name: project.name, value: '' }] }) });
  };
  page.editSplitValue = function (e) {
    const draft = this.data.ledgerSplit;
    const { field, index } = e.currentTarget.dataset;
    const key = field === 'basis' ? 'basis' : 'value';
    this.setData({ ledgerSplit: splitState({ ...draft, rows: draft.rows.map((row, i) => i === Number(index) ? { ...row, [key]: e.detail.value } : row) }) });
  };
  page.removeSplitProject = function (e) {
    const draft = this.data.ledgerSplit;
    this.setData({ ledgerSplit: splitState({ ...draft, rows: draft.rows.filter((row, i) => i !== Number(e.currentTarget.dataset.index)) }) });
  };
  page.showSplitPreview = function () {
    const draft = this.data.ledgerSplit;
    if (draft?.valid) wx.showModal({ title: '费用分摊试算', content: '项目分入 ¥' + draft.assigned + '，公司留存 ¥' + draft.retained, showCancel: false });
  };
  page.pickLedgerDeposit = function (e) { this.wbPick(e); this.syncJourneyForm(); };
};

module.exports.splitState = splitState;


module.exports.monthPatch = monthPatch;
