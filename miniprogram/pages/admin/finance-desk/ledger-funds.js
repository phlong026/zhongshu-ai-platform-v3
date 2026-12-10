const http = require('../../../api/http');
const { localDate } = require('../../../utils/account');
const { money } = require('../../../utils/finance-workbench-view');
const { toCents } = require('../../../utils/platform-finance');

const API = '/franchise/finance/workbench';
const openings = { 可退押金: 'DEPOSIT_OUT', 员工借支: 'EMPLOYEE_OUT', 股东借款: 'LOAN_IN', 账户互转: 'TRANSFER' };
const closing = { DEPOSIT_OUT: 'DEPOSIT_BACK', EMPLOYEE_OUT: 'EMPLOYEE_BACK', LOAN_IN: 'LOAN_BACK' };
const labels = {
  DEPOSIT_OUT: '登记可退押金', DEPOSIT_BACK: '登记押金收回',
  EMPLOYEE_OUT: '登记员工借支', EMPLOYEE_BACK: '登记借支归还',
  LOAN_IN: '登记股东借款', LOAN_BACK: '登记偿还股东借款', TRANSFER: '登记账户互转'
};

function canReverse(row) {
  if (row?.reversalSupported !== true || row.voidedAt) return false;
  const post = require('../../../api/auth').currentApiPost();
  return post?.orgType === 'store' && post.roleCode === 'finance-lead'
    && (!Array.isArray(post.permissions) || post.permissions.includes('franchise:fin:payment-void'));
}

function movementDetail(row) {
  return { ...row, label: labels[row.kind], amount: money(row.amountCents), canReverse: canReverse(row) };
}

module.exports = function attachFundMovement(page, api) {
  page.findFundMovement = function (event) {
    const id = String(event.currentTarget.dataset.id || this.data.ledgerFundLookup || '').trim();
    if (this.data.bookScope !== 'company' || !/^[1-9]\d{0,18}$/.test(id)) {
      return this.setData({ ledgerFundLookupError: '请填写有效的往来单号' });
    }
    this.rememberEntryOrigin?.();
    this.setData({ journeyResult: { type: 'fund-movement', id, lookup: true }, ledgerFundLookupError: '' });
    return this.viewFundReceipt();
  };
  page.editFundLookup = function (event) {
    this.setData({ ledgerFundLookup: event.detail.value, ledgerFundLookupError: '' });
  };
  page.editFundReverseReason = function (event) {
    const result = this.data.journeyResult;
    if (result?.detail?.canReverse && !result.reversalKey) this.setData({ 'journeyResult.reversalReason': event.detail.value });
  };
  page.reverseFundMovement = async function () {
    const result = this.data.journeyResult;
    if (result?.type !== 'fund-movement' || result.loading || !canReverse(result.detail)) return;
    const reason = String(result.reversalReason || '').trim();
    if (!reason || reason.length > 200) return this.setData({ 'journeyResult.error': '请填写 200 字以内的撤销原因' });
    const key = result.reversalKey || api.idemKey('fund-reverse');
    const guard = http.sessionGuard();
    const alive = () => guard() && !this.__disposed && this.data.journeyResult?.id === result.id
      && this.data.journeyResult.reversalKey === key;
    this.setData({ 'journeyResult.loading': true, 'journeyResult.reversalKey': key, 'journeyResult.error': '' });
    try {
      const saved = await http.post(API + '/fund-movements/' + encodeURIComponent(result.id) + '/reverse',
        { reason }, { 'Idempotency-Key': key }, { includeHttpStatus: true });
      if (!alive()) return;
      if (String(saved.id) !== result.id || !saved.voidedAt) throw Error('回执不完整，请核对原单');
      this.setData({ 'journeyResult.detail': movementDetail(saved), 'journeyResult.loading': false, 'journeyResult.reversalKey': '' });
      if (this.data.view === 'book' && !this.__financeHidden) await this.loadBookLedger();
    } catch (error) {
      if (!alive()) return;
      const code = Number(error.code);
      const rejected = [400,404,409,422].includes(Number(error.statusCode)) || [400,404,409,422].includes(code)
        || (code >= 1000000000 && code < 2000000000);
      const patch = { 'journeyResult.loading': false, 'journeyResult.reversalKey': rejected ? '' : key,
        'journeyResult.error': rejected ? error.message || '本笔往来暂不能撤销' : '结果待确认，请重试核对同一次撤销' };
      if (this.financeReadError) this.financeReadError(error, patch); else this.setData(patch);
    }
  };
  page.viewFundReceipt = async function () {
    const result = this.data.journeyResult;
    if (!result?.id || result.type !== 'fund-movement' || result.loading) return;
    const guard = http.sessionGuard(), token = this.__fundReceipt = {};
    const alive = () => guard() && !this.__disposed && this.__fundReceipt === token &&
      this.data.journeyResult?.type === 'fund-movement' && this.data.journeyResult.id === result.id;
    this.setData({ 'journeyResult.loading': true, 'journeyResult.error': '' });
    try {
      const row = await http.get(API + '/fund-movements/' + encodeURIComponent(result.id));
      if (!alive()) return;
      if (String(row.id) !== result.id) throw Error('往来单号不符，请重试');
      this.setData({ 'journeyResult.detail': movementDetail(row) });
    } catch (error) {
      if (alive()) {
        const patch = {'journeyResult.error':error.message || '无法读取本笔往来，请重试'};
        if (this.financeReadError) this.financeReadError(error,patch); else this.setData(patch);
      }
    } finally {
      if (alive()) this.setData({ 'journeyResult.loading': false });
    }
  };

  page.loadLedgerFunds = async function () {
    const { bookScope, bookMonth, bookResult } = this.data;
    if (bookScope !== 'company' || bookResult?.ledgerBusinessVersion !== 1) return;
    const alive = this.financeReadGuard ? this.financeReadGuard('company-funds') : http.requestGuard('company-funds');
    try {
      const data = await http.get(API + '/fund-movements', { month: bookMonth });
      if (!alive() || this.data.bookScope !== bookScope || this.data.bookMonth !== bookMonth) return;
      const rows = data.openItems.map(row => ({ ...row, label: labels[row.kind].replace('登记', ''),
        remainingText: money(row.remainingCents), action: labels[closing[row.kind]] }));
      const total = rows.reduce((n, row) => row.kind === 'DEPOSIT_OUT' || row.kind === 'EMPLOYEE_OUT' ? n + Number(row.remainingCents) : n, 0);
      this.setData({ ledgerFundRows: rows, ledgerFundReceivable: money(total), ledgerFundError: '',
        ledgerFundHistory:(data.entries||[]).map(row=>({id:row.id,label:labels[row.kind].replace('登记',''),amount:money(row.amountCents),date:row.businessDate,voided:!!row.voidedAt})),
        ledgerFundTruncated:!!data.truncated });
    } catch (error) {
      if (alive() && this.data.bookScope === bookScope && this.data.bookMonth === bookMonth) {
        const patch = {ledgerFundRows:[],ledgerFundHistory:[],ledgerFundTruncated:false,ledgerFundReceivable:'',ledgerFundError:error.message || '资金往来读取失败'};
        if (this.financeReadError) this.financeReadError(error,patch); else this.setData(patch);
      }
    }
  };

  page.openLedgerFund = function (e) {
    if (this.data.ledgerSplit?.saving || this.data.ledgerSplit?.locked) return;
    if (this.data.paymentPending || this.data.wbBusy || this.data.registerBusy) return;
    if (this.data.bookScope !== 'company' || this.data.bookResult?.ledgerBusinessVersion !== 1) {
      return wx.showModal({ title: '资金往来', content: '当前服务版本暂未提供资金往来登记。', showCancel: false });
    }
    const { value, id } = e.currentTarget.dataset;
    const original = id && (this.data.ledgerFundRows || []).find(row => row.id === String(id));
    const kind = original ? closing[original.kind] : openings[value];
    if (!kind) return;
    this.rememberEntryOrigin();
    this.__fundKey = api.idemKey('fund-movement');
    this.setData({
      ledgerFundsForm: {
        kind, title: labels[kind], originId: original?.id, counterparty: original?.counterparty || '',
        amount: original ? (Number(original.remainingCents) / 100).toFixed(2) : '',
        remainingCents: original?.remainingCents,
        outgoing: ['DEPOSIT_OUT', 'EMPLOYEE_OUT', 'LOAN_BACK', 'TRANSFER'].includes(kind),
        incoming: ['DEPOSIT_BACK', 'EMPLOYEE_BACK', 'LOAN_IN', 'TRANSFER'].includes(kind), date: localDate(),
        fromAccount: '', toAccount: '', outgoingReference: '', incomingReference: '', note: ''
      },
      ledgerCategoryOpen: false, ledgerSpending: false, wbForm: null, registerType: '', registerError: ''
    });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  };

  page.chooseLedgerFundKind = function () {
    const names = Object.keys(openings);
    const guard = http.sessionGuard();
    wx.showActionSheet({ itemList: names, success: ({ tapIndex }) => {
      if (guard() && !this.__disposed && this.data.bookScope === 'company' && names[tapIndex])
        this.openLedgerFund({ currentTarget: { dataset: { value: names[tapIndex] } } });
    } });
  };

  page.ledgerFundInput = function (e) {
    if (this.data.registerBusy || this.data.paymentPending) return;
    const field = e.currentTarget.dataset.field;
    const edits = ['amount', 'counterparty', 'fromAccount', 'toAccount', 'date', 'outgoingReference', 'incomingReference', 'note'];
    if (edits.includes(field)) this.setData({ ['ledgerFundsForm.' + field]: e.detail.value, registerError: '' });
  };

  page.ledgerFundVoucher = async function () {
    if (this.data.registerBusy || this.data.paymentPending) return;
    const key = this.__fundKey, valid = http.sessionGuard();
    const alive = () => valid() && this.__fundKey === key && !this.__disposed && !this.__financeHidden && !!this.data.ledgerFundsForm;
    try {
      const file = await require('../../../utils/finance-voucher').selectVoucher({ alive });
      if (file && alive()) this.setData({ 'ledgerFundsForm.voucherPath': file.path, 'ledgerFundsForm.voucherName': file.name });
    } catch (error) {
      if (alive()) this.setData({ registerError: error.message });
    }
  };

  page.submitLedgerFund = async function () {
    const f = this.data.ledgerFundsForm;
    if (!f || this.data.registerBusy || this.data.paymentPending) return;
    const amountCents = toCents(f.amount);
    const invalid = !amountCents || f.remainingCents != null && amountCents > f.remainingCents ||
      !f.date || f.date > localDate() || f.outgoing && !f.fromAccount.trim() || f.incoming && !f.toAccount.trim() ||
      f.kind !== 'TRANSFER' && !f.counterparty.trim() || f.kind === 'TRANSFER' && f.fromAccount.trim() === f.toAccount.trim();
    if (invalid) return this.setData({ registerError: '请核对金额、对方、发生日期和资金账户。归还金额不得超过原单余额。' });
    const key = this.__fundKey, valid = http.sessionGuard();
    const alive = () => valid() && this.__fundKey === key && !this.__disposed && !this.__financeHidden && !!this.data.ledgerFundsForm;
    this.setData({ registerBusy: true, registerError: '' });
    try {
      const voucherFileId = f.voucherPath ? await api.uploadVoucher(f.voucherPath, f.voucherName) : undefined;
      if (!alive()) return;
      const { kind, originId, date, counterparty, fromAccount, toAccount, outgoingReference, incomingReference, note } = f;
      return await this.dispatchPreparedPayment({ kind, originId, amountCents, date, counterparty, fromAccount, toAccount,
        outgoingReference, incomingReference, voucherFileId, note }, key,
      { name: f.title, amount: f.amount, scope: 'company', scopeLabel: '公司日常账' }, 'fund-movement');
    } catch (error) {
      if (alive()) this.setData({ registerError: error.message || '资金往来暂未登记' });
    } finally {
      if (alive() && !this.data.paymentPending) this.setData({ registerBusy: false });
    }
  };
};
