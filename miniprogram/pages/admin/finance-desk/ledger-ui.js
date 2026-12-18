const { finance:stageMoney } = require('../../../utils/contract-stage-money');
const { money, filteredRows } = require('../../../utils/finance-workbench-view');
const { toCents, isInternalTransfer, registrationIssue } = require('../../../utils/platform-finance');
const http = require('../../../api/http');
const auth = require('../../../api/auth');

const companyCategories = ['房租物业', '水电网络', '工资社保', '办公用品', '差旅车辆', '营销推广', '业务招待', '财税服务', '手续费', '其他费用'];
const projectCategories = ['材料', '人工班组', '专业分包', '机械租赁', '运输装卸', '设计勘测', '现场杂费', '差旅', '项目提成', '售后返修', '保险', '其他费用'];
const earlyCategories = ['量房测绘', '设计委托', '量房差旅', '渠道及客户接待', '其他费用'];
const transfers = ['可退押金', '员工借支', '股东借款', '账户互转'];
const statuses = [{ id: 'paid', label: '已付清' }, { id: 'due', label: '先记欠款' }, { id: 'partial', label: '部分付款' }];
const event = type => ({ currentTarget: { dataset: { type } } });
const displayMoney = cents => cents < 0 ? '−¥' + money(-cents) : '¥' + money(cents);

function ledgerRows(entries) {
  const rows = (entries || []).map(row => row.type === 'ALLOCATED_COST' ? { ...row, type: 'CONFIRMED_ENGINEERING_COST' } : row);
  return require('../../../utils/finance-workbench-view').bookRows(rows).map((row, index) => {
    const original = entries[index];
    if (original.type === 'ALLOCATED_COST') return { ...row, label: '分入费用', sourceLabel: row.category || '分摊', payable_id: original.source_ref };
    if (original.retained_cost_cents != null && Number(original.retained_cost_cents) !== Number(original.amount_cents))
      return { ...row, retainedText: money(original.retained_cost_cents) };
    return row;
  });
}

function monthView(rows, month, truncated) {
  const entries = (rows || []).filter(row => String(row.date || '').startsWith(month + '-'));
  const sum = matches => entries.reduce((total, row) => matches(row) ? total + Number(row.amount_cents || 0) : total, 0);
  const incoming = sum(row => row.type === 'RECEIPT' && !isInternalTransfer(row)) + sum(row => row.type === 'EXPENSE_REFUND' && !row.isEmployee);
  const outgoing = sum(row => row.type === 'PAYMENT' && !row.isEmployee && !isInternalTransfer(row)) + sum(row => row.type === 'REFUND');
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

function monthPatch(scope, rows, tab, month, truncated, server) {
  if (scope !== 'company') return { companyLedger: null };
  const period = /^\d{4}-(0[1-9]|1[0-2])$/.test(month || '') ? month : require('../../../utils/account').localDate().slice(0, 7);
  const companyLedger = monthView(rows, period, truncated);
  if (server) {
    const incoming = Number(server.incomingCents), outgoing = Number(server.outgoingCents), cost = Number(server.costCents);
    if ([incoming, outgoing, cost].every(Number.isSafeInteger)) {
      companyLedger.cost = money(cost);
      if (server.externalTransfersExcluded === true) {
        [incoming, outgoing, incoming - outgoing].forEach((amount, index) => { companyLedger.metrics[index].value = displayMoney(amount); });
      }
      companyLedger.incomplete = Boolean(truncated);
    }
  }
  return { bookMonth: period, bookMonthLabel: period.replace('-', '年') + '月',
    companyLedger, bookEntries: filteredRows(companyLedger.entries, tab) };
}

function allocatePercent(total, weights) {
  // Split integer cents and assign the remainder by descending fractional share.
  const quotient = Math.floor(total / 10000), residue = total % 10000;
  const parts = weights.map((weight, index) => ({
    index, cents: weight * quotient + Math.floor(weight * residue / 10000), remainder: weight * residue % 10000
  }));
  const rounding = Math.round(parts.reduce((sum, part) => sum + part.remainder, 0) / 10000);
  parts.slice().sort((left, right) => right.remainder - left.remainder || left.index - right.index)
    .slice(0, rounding).forEach(part => { part.cents += 1; });
  return parts.map(part => part.cents);
}

function splitState(draft) {
  const total = Number(draft.source?.amount_cents || 0);
  const weights = draft.rows.map(row => toCents(row.value) || 0);
  const weight = weights.reduce((sum, value) => sum + value, 0);
  const portions = draft.mode === 'amount' ? weights : allocatePercent(total, weights);
  const assigned = portions.reduce((sum, cents) => sum + cents, 0);
  return { ...draft, available: draft.projects.filter(p => !draft.rows.some(row => row.scope === p.scope)),
    hasArchived: draft.rows.some(row => row.archived), portions, assigned: money(assigned), retained: money(total - assigned),
    valid: total > 0 && weights.length > 0 && portions.every(cents => cents > 0) && assigned <= total &&
      (draft.mode === 'amount' || weight <= 10000) };
}

module.exports = function attachLedgerUi(page, api) {
  require('./ledger-funds')(page, api);
  const sync = page.syncJourneyForm;
  page.syncJourneyForm = function () {
    sync.call(this);
    const f = this.data.wbForm;
    if (this.data.view === 'book') {
      const scope = this.data.bookScope;
      this.setData({
        bookPendingPayables: scope === 'company' ? (this.data.journeyPayables || []).filter(row => row.scope === scope && row.canPay) : [],
        bookDepositStage: (this.data.financialStages || []).find(row => scope === 'project:' + row.project_id && stageMoney(row).registration > 0)?.id || '',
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
      const remaining = (stageMoney(stage).registration ?? NaN) - Number(original?.availableAmountCents);
      this.setData({ ledgerDeposit: { project: project?.name, date: original?.receivedDate, name: original ? original.name || '原收款' : '',
        amount: original ? displayMoney(original.availableAmountCents) : '', remaining: Number.isFinite(remaining) && remaining >= 0 ? displayMoney(remaining) : '' } });
    }
  };

  page.refreshBookPermissions = async function () {
    if (this.__refreshingPermissions || this.data.view !== 'book' || !this.data.journeyEnabled) return;
    const current = auth.currentApiPost();
    if (!current?.postId || !this.data.bookRegisterIssue) return;
    const alive = this.financeReadGuard('finance-book-permissions');
    this.__refreshingPermissions = true;
    try {
      const posts = await auth.myPosts();
      if (!alive() || this.data.view !== 'book' || this.data.wbForm || this.data.registerType) return;
      const selected = Array.isArray(posts) && posts.find(post => post &&
        ['postId','userId','tenantId','orgId','orgType','roleCode'].every(key => String(post[key]) === String(current[key])));
      if (!selected || !Array.isArray(selected.permissions)) {
        return wx.showToast({ title: '请重新选择有效的财务岗位', icon: 'none' });
      }
      auth.savePosts(posts);
      const issue = registrationIssue(selected);
      if (issue) wx.showToast({ title: issue, icon: 'none' });
      // 权限属于页面身份的一部分，变更后通过原有生命周期清理旧草稿并重载。
      this.onShow();
    } catch (error) {
      if (alive() && !error?.silent) wx.showToast({ title: '权限刷新失败，请重试', icon: 'none' });
    } finally {
      this.__refreshingPermissions = false;
    }
  };

  function canRegister(page) {
    const d = page.data;
    if (d.wbBusy || d.registerBusy || d.paymentPending || d.busy || d.declarationPending) return false;
    const issue = registrationIssue(auth.currentApiPost()) || d.bookRegisterIssue;
    if (issue) {
      wx.showToast({ title: issue, icon: 'none' });
      return false;
    }
    if (page.__financeIdentity && page.__financeIdentity !== require('../../../utils/api-scope')()) {
      wx.showToast({ title: '岗位已变化，请重新进入账本', icon: 'none' });
      return false;
    }
    return true;
  }

  page.openLedgerReceipt = function () {
    if (canRegister(this)) this.openWorkbenchEntry(event('receipt'));
  };

  page.openProjectExpense = function (e) {
    if (canRegister(this) && this.data.bookCanRegisterExpense) this.go(e);
  };

  page.openLedgerSpending = function () {
    if (!canRegister(this)) return;
    if (this.data.bookStatus === '已归档' && !this.data.bookAfterSaleScope) {
      return wx.showToast({ title: '项目已归档，暂不能登记售后费用', icon: 'none' });
    }
    this.setData({ ledgerSpending: true, ledgerSpendStatus: 'paid', ledgerStatuses: statuses, ledgerPaymentDetails: false });
    this.openWorkbenchEntry(event('expense'));
    if (this.data.bookAfterSaleScope && this.data.wbForm) this.setData({
      'wbForm.archivedAfterSale':true, 'wbForm.afterSaleReference':'', 'wbForm.category':'售后返修', 'wbForm.scope':this.data.bookAfterSaleScope
    });
  };

  page.toggleAfterSalePaymentDate = function () {
    if (!this.data.wbForm?.archivedAfterSale || this.data.wbBusy || this.data.paymentPending) return;
    this.clearExpenseReview();
    this.setData({ 'wbForm.separatePaymentDate':!this.data.wbForm.separatePaymentDate,'wbForm.paymentDate':'',wbError:'' });
  };

  page.changeLedgerSpending = function (e) {
    if (this.data.wbBusy || this.data.registerBusy || this.data.paymentPending) return;
    if (this.data.wbForm?.archivedAfterSale) return;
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
    this.setData({ ledgerSpendStatus: status, 'wbForm.type': status === 'due' ? 'payable' : 'expense',
      ...(status === 'partial' ? {} : { 'wbForm.initialPayment': '' }),
      ...(status === 'paid' ? {} : { 'wbForm.fundingType': 'COMPANY', 'wbForm.payerUserId': '', 'wbForm.payerUserIdLabel': '' }), wbError: '' });
    this.syncJourneyForm();
  };

  page.ledgerExpenseInput = function (e) { this.wbInput(e); this.syncJourneyForm(); };
  page.ledgerPaymentInput = function (e) { this.registerInput(e); this.syncJourneyForm(); };
  page.ledgerOptionalInput = function (e) { return this.data.wbForm ? this.wbInput(e) : this.registerInput(e); };
  page.returnLedgerSubpage = function () {
    if (this.data.wbBusy || this.data.registerBusy || this.data.paymentPending) return;
    if (this.data.ledgerFundsForm) return this.closeFinanceEntry();
    if (this.data.ledgerCategoryOpen) return this.setData({ ledgerCategoryOpen: false });
    if (this.data.ledgerSplit?.saving || this.data.ledgerSplit?.locked) return;
    if (this.data.ledgerSplit) {
      this.__splitRequest = null;
      this.__splitRead = null;
      this.__splitSources = null;
      return this.setData({ ledgerSplit: null });
    }
    return this.returnFinanceEntry();
  };
  page.toggleLedgerPaymentDetails = function () { this.setData({ ledgerPaymentDetails: !this.data.ledgerPaymentDetails }); };

  page.submitLedgerExpense = function () {
    if (this.data.wbBusy || this.data.registerBusy || this.data.paymentPending) return;
    const f = this.data.wbForm;
    if (this.data.ledgerSpendStatus === 'partial') {
      if (this.data.bookResult?.ledgerBusinessVersion !== 1)
        return this.journeyInvalid('partial', '当前后端版本尚未支持一次登记部分付款', true);
      if (f.fundingType === 'EMPLOYEE') return this.journeyInvalid('partial', '部分付款由公司支付，请核对付款方', true);
      const paid = toCents(f.initialPayment);
      const total = toCents(f.amount);
      if (!paid || !total || paid >= total) return this.journeyInvalid('partial', '本次实付须大于零且小于发生金额', true);
      if (!String(f.accountName || '').trim()) return this.journeyInvalid('account', '请选择或填写付款账户', true);
    }
    return this.submitJourneyEntry();
  };

  page.viewLedgerDeposit = function () {
    const row = (this.data.allocationReceipts || []).find(r => String(r.id) === String(this.data.wbForm?.receiptId));
    if (!row) return;
    const voucher = row.voucherFileId || row.voucher_file_id;
    if (voucher) return this.openBookVoucher({ voucher_file_id: voucher });
    wx.showModal({ title: row.name || '原收款', content: '原单号 ' + row.id + '\n实收日期 ' + (row.receivedDate || '待核'), showCancel: false });
  };
  page.changeLedgerMonth = function (e) {
    const month=e.detail.value;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > require('../../../utils/account').localDate().slice(0,7)) return;
    if (this.data.bookScope !== 'company' || !this.bookContextActive()) return;
    if (month === this.data.bookMonth && this.data.bookLoading) return;
    // 跨月先撤下整份月账（包括能从旧点击重新打开的原单），不能只清当前 Tab。
    if (month !== this.data.bookMonth) this.setData({
      bookMonth: month, bookMonthLabel: month.replace('-', '年') + '月', bookLoading: true, bookError: '',
      bookResult: null, companyLedger: null, bookEntryRows: [], bookEntries: [], bookEntryDetail: null,
      bookSummary: [], bookNet: '—', bookCost: '—', bookEmployeeRows: [], bookEmployeeDetailsMissing: false,
      ledgerFundRows: [], ledgerFundReceivable: '', ledgerFundHistory: [], ledgerFundPending: [],
      ledgerFundLookup: '', ledgerFundLookupError: '', ledgerFundTruncated: false, ledgerFundError: ''
    });
    return this.loadBookLedger();
  };

  page.openLedgerCategory = function () {
    if (!this.data.wbForm || this.data.wbForm.archivedAfterSale || this.data.wbBusy || this.data.paymentPending) return;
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

  page.openSplitPreview = function () {
    const projects = (this.data.workbenchBooks || []).filter(row => row.scope.startsWith('project:') && row.status !== 'ARCHIVED');
    const paged = this.data.bookResult?.allocationSourcesPaged === true;
    const sources = paged ? [] : filteredRows(this.data.companyLedger?.entries, 'cost')
      .filter(row => row.type === 'PAYABLE' && row.source_type === 'manual' && !row.source_ref && row.amount_cents > 0)
      .map(row => ({ ...row, label: row.name + ' · ¥' + row.amount }));
    this.__splitRequest = null;
    this.__splitSources = null;
    this.setData({ ledgerSplit: splitState({ projects, sources, rows: [], mode: 'amount', reason: '',
      capable: paged, source: null, sourcePage: 0, hasMoreSources: paged, month: this.data.bookMonth }) }, () => {
      if (this.data.ledgerSplit) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    });
    if (paged) return this.loadSplitSources();
    if (sources.length === 1) return this.chooseSplitSource({ detail: { value: 0 } });
  };

  page.loadSplitSources = async function () {
    const draft = this.data.ledgerSplit;
    if (!draft?.hasMoreSources || draft.sourcesLoading || draft.saving || this.__splitRequest || draft.sourceReview?.state === 'reading') return;
    const token = this.__splitSources = {}, guard = http.sessionGuard();
    const alive = () => guard() && this.__splitSources === token && this.data.ledgerSplit?.month === draft.month && !this.__disposed;
    this.setData({ 'ledgerSplit.sourcesLoading': true, 'ledgerSplit.sourceError': '' });
    try {
      let pageNo = draft.sourcePage + 1;
      const load = pageNo => http.get('/franchise/finance/workbench/allocation-sources', { month: draft.month, pageNo, pageSize: 30 });
      let result = await load(pageNo);
      if (!alive()) return;
      const priorIds = new Set(draft.sources.map(row => row.id));
      const changed = pageNo > 1 && ((result.revision || '') !== (draft.sourceRevision || '')
        || result.list.some(row => priorIds.has(row.id)));
      if (changed) {
        // Only refresh the source picker; the chosen original and unsaved allocation stay intact.
        pageNo = 1;
        result = await load(pageNo);
        if (!alive()) return;
      }
      const sources = new Map((changed ? [] : draft.sources).map(item => [item.id, item]));
      for (const row of result.list) {
        const amount = money(row.amount_cents);
        sources.set(row.id, { ...row, amount, label: row.name + ' · ¥' + amount + ' · ' + row.date + ' · ' + row.id });
      }
      const picked = this.data.ledgerSplit.source;
      const latest = picked && sources.get(picked.id);
      const review = this.data.ledgerSplit.sourceReview;
      if (latest && Number(latest.amount_cents) !== Number(picked.amount_cents)
          && review?.state !== 'version' && (!review || Number(latest.amount_cents) !== review.amount)) {
        this.setData({ 'ledgerSplit.sourceReview': { state: 'needed', amount: Number(latest.amount_cents), text: latest.amount } });
      }
      this.setData({ 'ledgerSplit.sources': [...sources.values()], 'ledgerSplit.sourcePage': pageNo,
        'ledgerSplit.sourceRevision': result.revision || '', 'ledgerSplit.hasMoreSources': result.hasMore, 'ledgerSplit.sourcesLoading': false });
      if (changed && picked && !latest && !review) return this.recheckSplitSource();
      if (!changed && pageNo === 1 && !this.data.ledgerSplit.source && sources.size === 1 && !result.hasMore)
        await this.chooseSplitSource({ detail: { value: 0 } });
    } catch (error) {
      if (alive()) this.setData({ 'ledgerSplit.sourcesLoading': false, 'ledgerSplit.sourceError': error.message || '费用原单读取失败' });
    }
  };

  page.chooseSplitSource = async function (e) {
    const draft = this.data.ledgerSplit;
    if (!draft || draft.saving || this.__splitRequest) return;
    const source = draft.sources[Number(e.detail.value)];
    if (!source) return;
    if (draft.capable && source.id === draft.source?.id && Number.isSafeInteger(draft.version)) return this.recheckSplitSource();
    const token = this.__splitRead = {}, guard = http.sessionGuard();
    const alive = () => guard() && this.__splitRead === token && this.data.ledgerSplit?.source?.id === source.id && !this.__disposed;
    this.setData({ ledgerSplit: splitState({ ...draft, source, rows: [], reason: '', priorShares: 0, version: null, sourceReview: null, error: '', loading: draft.capable }) });
    if (!draft.capable) return;
    try {
      const result = await http.get('/franchise/finance/workbench/payables/' + encodeURIComponent(source.id) + '/allocations');
      if (!alive()) return;
      const amount = Number(result.source.total_cents);
      const rows = result.shares.map(share => ({ scope: 'project:' + share.projectId, name: share.name, archived: share.status === 'ARCHIVED', basis: share.basis || '', value: (Number(share.amountCents) / 100).toFixed(2) }));
      this.setData({ ledgerSplit: splitState({ ...this.data.ledgerSplit, rows, priorShares: rows.length, version: Number(result.version),
        mode: 'amount', source: { ...source, amount_cents: amount, amount: money(amount) }, history: result.history, loading: false }) });
    } catch (error) {
      if (alive()) this.setData({ 'ledgerSplit.loading': false, 'ledgerSplit.error': error.message || '无法读取分摊原单，重新选择后重试' });
    }
  };

  page.recheckSplitSource = async function () {
    const draft = this.data.ledgerSplit;
    if (!draft?.source || !draft.capable || draft.loading || draft.saving || this.__splitRequest
        || draft.sourcesLoading || draft.sourceReview?.state === 'reading' || !Number.isSafeInteger(draft.version)) return;
    const token = this.__splitRead = {}, guard = http.sessionGuard(), id = draft.source.id;
    const alive = () => guard() && this.__splitRead === token && this.data.ledgerSplit?.source?.id === id
      && this.data.ledgerSplit?.month === draft.month && !this.__disposed;
    this.setData({ 'ledgerSplit.sourceReview': { ...draft.sourceReview, state: 'reading' }, 'ledgerSplit.error': '' });
    try {
      const result = await http.get('/franchise/finance/workbench/payables/' + encodeURIComponent(id) + '/allocations');
      if (!alive()) return;
      const amount = Number(result.source?.total_cents), version = Number(result.version);
      const returnedId = result.source?.id;
      if (returnedId != null && String(returnedId) !== String(id) || !Number.isSafeInteger(amount) || amount <= 0
          || !Number.isSafeInteger(version) || version < 0) throw Error('费用原单核对失败，请重新读取');
      const state = version !== draft.version ? 'version' : amount !== Number(draft.source.amount_cents) ? 'confirm' : '';
      this.setData({ 'ledgerSplit.sourceReview': state ? { state, amount, text: money(amount), version } : null });
    } catch (error) {
      if (alive()) this.setData({
        'ledgerSplit.sourceReview': { ...draft.sourceReview, state:Number(error.code)===1102000022?'unavailable':'needed' },
        'ledgerSplit.error': error.message || '费用原单核对失败，请重试'
      });
    }
  };
  page.confirmSplitSourceAmount = function () {
    const draft = this.data.ledgerSplit, review = draft?.sourceReview;
    if (!draft?.source || !draft.capable || draft.saving || draft.sourcesLoading || this.__splitRequest || review?.state !== 'confirm'
        || review.version !== draft.version) return;
    this.setData({ ledgerSplit: splitState({ ...draft, sourceReview: null, error: '',
      source: { ...draft.source, amount_cents: review.amount, amount: review.text } }) });
  };

  page.editSplitReason = function (e) {
    if (!this.__splitRequest) this.setData({ 'ledgerSplit.reason': e.detail.value });
  };

  page.changeSplitMode = function (e) {
    const draft = this.data.ledgerSplit;
    if (!draft || draft.loading || draft.saving || this.__splitRequest) return;
    const mode = e.currentTarget.dataset.mode;
    if (draft.rows.some(row => row.archived)) return;
    if (mode !== draft.mode) this.setData({ ledgerSplit: splitState({ ...draft, mode, rows: draft.rows.map(row => ({ ...row, value: '' })) }) });
  };
  page.addSplitProject = function (e) {
    const draft = this.data.ledgerSplit;
    if (!draft || draft.loading || draft.saving || this.__splitRequest) return;
    const project = draft.available[Number(e.detail.value)];
    if (project) this.setData({ ledgerSplit: splitState({ ...draft, rows: [...draft.rows, { scope: project.scope, name: project.name, value: '' }] }) });
  };
  page.editSplitValue = function (e) {
    const draft = this.data.ledgerSplit;
    if (!draft || draft.loading || draft.saving || this.__splitRequest) return;
    const { field, index } = e.currentTarget.dataset;
    if (draft.rows[Number(index)]?.archived) return;
    const key = field === 'basis' ? 'basis' : 'value';
    this.setData({ ledgerSplit: splitState({ ...draft, rows: draft.rows.map((row, i) => i === Number(index) ? { ...row, [key]: e.detail.value } : row) }) });
  };
  page.removeSplitProject = function (e) {
    const draft = this.data.ledgerSplit;
    if (!draft || draft.loading || draft.saving || this.__splitRequest) return;
    if (draft.rows[Number(e.currentTarget.dataset.index)]?.archived) return;
    this.setData({ ledgerSplit: splitState({ ...draft, rows: draft.rows.filter((row, i) => i !== Number(e.currentTarget.dataset.index)) }) });
  };
  page.showSplitPreview = async function () {
    const draft = this.data.ledgerSplit;
    if (!draft || draft.loading || draft.saving || draft.sourcesLoading || draft.sourceReview || !(draft.valid || !draft.rows.length && draft.priorShares > 0)) return;
    if (!draft.capable) {
      wx.showModal({ title: '费用分摊试算', content: '项目分入 ¥' + draft.assigned + '，公司留存 ¥' + draft.retained, showCancel: false });
      return;
    }
    const reason = draft.reason.trim();
    if (!Number.isSafeInteger(draft.version) || !reason) {
      return this.setData({ 'ledgerSplit.error': '请核对原单并填写分摊依据' });
    }
    const payload = {
      expectedVersion: draft.version, expectedSourceCents: Number(draft.source.amount_cents), reason,
      shares: draft.rows.map((row, index) => ({ projectId: row.scope.slice(8), amountCents: draft.portions[index],
        basis: (row.basis || '').trim() }))
    };
    const request = this.__splitRequest ||= { key: api.idemKey('cost-allocation'), payload };
    const guard = http.sessionGuard();
    const alive = () => guard() && this.__splitRequest === request && this.data.ledgerSplit?.source?.id === draft.source.id && !this.__disposed;
    this.setData({ 'ledgerSplit.saving': true, 'ledgerSplit.error': '' });
    try {
      await http.post('/franchise/finance/workbench/payables/' + encodeURIComponent(draft.source.id) + '/allocations',
        request.payload, { 'Idempotency-Key': request.key });
      if (!alive()) return;
      this.__splitRequest = null;
      this.setData({ ledgerSplit: null });
      this.loadBookLedger();
      wx.showToast({ title: '分摊已登记' });
    } catch (error) {
      if (!alive()) return;
      const code = Number(error.code);
      const rejected = code >= 1000000000 && code < 2000000000 || [400,401,403,409,422].includes(code);
      if (rejected) this.__splitRequest = null;
      this.setData({ 'ledgerSplit.saving': false, 'ledgerSplit.locked': !rejected,
        ...(code === 1102000022 ? { 'ledgerSplit.sourceReview':{ state:'unavailable' } }
          : code === 409 || code === 1099000001 ? { 'ledgerSplit.sourceReview':{ state:'needed' } } : {}),
        'ledgerSplit.error': rejected ? error.message || '分摊未保存，请重新核对原单' : '结果待确认。再次提交将核验同一次分摊。' });
    }
  };
  page.pickLedgerDeposit = function (e) { this.wbPick(e); this.syncJourneyForm(); };
};

module.exports.splitState = splitState;


module.exports.monthPatch = monthPatch;
module.exports.ledgerRows = ledgerRows;
