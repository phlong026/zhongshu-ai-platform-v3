// One dispatched cash entry per account and post. Persist the exact body before sending it.
const pending = new Map();
const kinds = {
  payment: { label: '付款', source: 'payableId', result: 'paymentId', call: 'registerPayment', path: 'payments' },
  'payroll-payment': { label: '薪酬付款', source: 'payrollRecordId', result: 'id' },
  'fund-movement': { label: '资金往来', source: 'kind', result: 'id', path: 'workbench/fund-movements' },
  'workbench-entry': { label: '收支', result: 'id', path: 'workbench/entries' },
  'employee-recovery': { label: '员工归还', source: 'payableId', result: 'receiptId' },
  'stage-collection': { label: '合同收款', source: 'stageId', result: 'receiptId' },
  'receipt-correction': { label: '收款更正', source: 'receiptId', result: 'receiptId', call: 'correctContractReceipt' },
  refund: { label: '退款', source: 'receiptId', result: 'refundId', call: 'registerRefund', path: 'refunds' },
  'expense-refund': { label: '支出退回', source: 'paymentId', result: 'refundId', call: 'registerExpenseRefund', path: 'expense-refunds' }
};
const kind = entry => kinds[entry.type || 'payment']; // Existing saved payments have no type.
const payroll = entry => entry.type === 'payroll-payment';
const fund = entry => entry.type === 'fund-movement';
const workbench = entry => entry.type === 'workbench-entry';
const directoryReceipt = entry => workbench(entry) && entry.body?.type === 'receipt' && entry.body.receiptAccountId != null;
const employeeRecovery = entry => entry.type === 'employee-recovery';
const financeId = id => typeof id === 'string' && !!require('../accounting/model').id(id);
const stageCollection = entry => entry.type === 'stage-collection';
const cancelledMaterial = entry => (entry.type || 'payment') === 'payment' &&
  Object.prototype.hasOwnProperty.call(entry.body || {}, 'materialReviewId');
const workbenchForm = entry => payroll(entry) || workbench(entry) || stageCollection(entry) || employeeRecovery(entry);
const validSource = entry => workbench(entry)
  ? ['receipt', 'expense', 'payable'].includes(entry.body?.type) && /^(company|(project|book):[0-9]+)$/.test(entry.body?.scope || '')
  : employeeRecovery(entry) ? financeId(entry.body?.payableId) : !!entry.body?.[kind(entry).source];
const path = entry => employeeRecovery(entry) ? '/franchise/finance/workbench/reimbursements/' + encodeURIComponent(entry.body.payableId) + '/recover' :
  entry.type === 'receipt-correction' ? '/franchise/sales/receipts/' + encodeURIComponent(entry.body.receiptId) + '/correction' :
  stageCollection(entry) ? '/franchise/sales/stages/' + encodeURIComponent(entry.body.stageId) + '/collect' : payroll(entry) ? '/franchise/finance/payroll/records/' + encodeURIComponent(entry.body.payrollRecordId) + '/payments' :
  '/franchise/finance/' + kind(entry).path;

module.exports = function attachRecovery(page, api, http, auth, wx, PF) {
  const scope = () => {
    const post = auth.currentApiPost() || {};
    return ['finance-payment-v1', http.tenantId?.() || '1', post.orgId, post.userId, http.currentPostId()].join(':');
  };
  const current = (key, entry) => scope() === key && pending.get(key) === entry &&
    entry.page === page && !page.__disposed && !page.__financeHidden;
  const clearRevokedForm = (key, entry, error) => {
    const code = Number(error?.code);
    if (current(key, entry) && ((payroll(entry) && (error?.postInvalid || [401, 403, 404].includes(code))) ||
        (employeeRecovery(entry) && (error?.postInvalid || [401, 403].includes(code))))) {
      page.setData({ wbForm: null, journeyResult: null });
    }
  };
  const remove = key => { wx.removeStorageSync?.(key); pending.delete(key); };
  const display = (key, entry) => {
    if (current(key, entry)) page.setData({ registerBusy: true, paymentPending: true,
      paymentRetry: !entry.flight, paymentNotice: entry.notice || '正在核验原' + kind(entry).label + '登记结果' });
  };
  const confirm = (key, entry, result) => {
    const id = result?.[kind(entry).result];
    if (!id || !current(key, entry) || (employeeRecovery(entry) && !financeId(id))) return false;
    if (payroll(entry) && (String(result.payrollRecordId) !== entry.body.payrollRecordId || !require('../payroll/model').id(id))) return false;
    remove(key);
    page.registerIdem = null;
    page.setData({ registerType: '', registerForm: {}, registerBusy: false, paymentPending: false,
      paymentRetry: false, registerError: '', paymentNotice: kind(entry).label + '已登记，单号 ' + id });
    if (fund(entry)) page.setData({ ledgerFundsForm: null });
    if (workbenchForm(entry)) page.setData({ wbForm: null, wbError: '', expenseReview: null });
    if (entry.type === 'receipt-correction') page.setData({ revisionForm: null, revisionBusy: false });
    page.financeEntrySaved?.(employeeRecovery(entry) ? 'recovery' :
      workbench(entry) ? entry.body.type : stageCollection(entry) ? 'receipt' : payroll(entry) ? 'expense' : entry.type || 'payment', entry.form, result);
    page.loadPlatformFinance(true);
    page.loadWorkbench?.();
    page.loadDesignFees?.();
    page.refreshFinanceTasks?.();
    if ((fund(entry) || workbench(entry) || stageCollection(entry) || employeeRecovery(entry) || entry.type === 'receipt-correction')
        && page.data.view === 'book') page.loadBookLedger?.();
    return true;
  };
  const reject = (key, entry) => {
    if (!current(key, entry)) return;
    remove(key);
    page.registerIdem = null;
    if (entry.reviewCandidates && page.showExpenseReview) {
      page.setData({ registerBusy: false, paymentPending: false, paymentRetry: false, registerError: '', paymentNotice: '' });
      try { return page.showExpenseReview(entry.body, entry.idem, entry.form, entry.reviewCandidates); }
      catch (error) { return page.setData({ wbError: error.message }); }
    }
    page.setData({ ...(workbenchForm(entry) ? { wbError: entry.rejection } : {}), registerBusy: false, paymentPending: false, paymentRetry: false,
      registerError: entry.rejection, paymentNotice: entry.rejection });
    if (directoryReceipt(entry)) page.refreshRejectedReceiptAccount?.(entry.body.receiptAccountId);
  };
  const send = (key, entry) => {
    if (entry.flight) return entry.flight;
    entry.notice = kind(entry).label + '请求已发送，正在确认登记结果';
    const { payrollRecordId, stageId, ...payment } = entry.body;
    const { payableId, ...recoveryBody } = entry.body;
    const dispatch = cancelledMaterial(entry)
      ? http.post('/franchise/finance/payments/cancelled-material-supplements', entry.body,
          { 'Idempotency-Key': entry.idem }, { includeHttpStatus: true })
      : employeeRecovery(entry) ? http.post(path(entry), recoveryBody, { 'Idempotency-Key': entry.idem })
      : payroll(entry) || stageCollection(entry) ? http.post(path(entry), payment, { 'Idempotency-Key': entry.idem })
      : directoryReceipt(entry) ? http.post('/franchise/finance/workbench/receipt-accounts/entries', entry.body, { 'Idempotency-Key': entry.idem }, { includeHttpStatus:true })
      : workbench(entry) || fund(entry) ? http.post(path(entry), entry.body, { 'Idempotency-Key': entry.idem }) : api[kind(entry).call](entry.body, entry.idem);
    entry.flight = dispatch.then(result => {
      entry.result = result;
    }, err => {
      entry.error = err;
      clearRevokedForm(key, entry, err);
      // Financial business errors are terminal for this frozen request. A lookup
      // serialized with registration must still establish whether it committed.
      const code = Number(err.code);
      const supplementMissing = cancelledMaterial(entry) && [404, 405].includes(Number(err.statusCode ?? err.code));
      const directoryMissing = directoryReceipt(entry) && [404, 405].includes(Number(err.statusCode ?? err.code));
      if (directoryMissing || supplementMissing || (code >= 1000000000 && code < 2000000000) || code === 400 || code === 422 || payroll(entry) && code === 409) {
        entry.rejection = directoryMissing ? '当前服务不支持目录账户登记，未改用手填账户。请刷新核对。' : supplementMissing ? '后端暂不支持取消材料后的补记，请更新后从原单重试。没有改用普通付款登记。' : PF.errorMessage(err);
        if (workbench(entry) && code === 1102000051 && require('./expense-review').duplicate(err)) {
          entry.reviewCandidates = err.data.candidates;
        }
        wx.setStorageSync?.(key, { type: entry.type, body: entry.body, idem: entry.idem,
          form: entry.form, rejection: entry.rejection, reviewCandidates: entry.reviewCandidates });
      }
    }).finally(() => {
      entry.flight = null;
      if (entry.rejection && pending.get(key) === entry && !entry.page?.__disposed && !entry.page?.__financeHidden) {
        return entry.page?.resumePayment();
      }
      entry.page?.showPaymentState(key, entry);
    });
    display(key, entry);
    return entry.flight;
  };
  page.showPaymentState = (key, entry) => {
    if (!current(key, entry) || confirm(key, entry, entry.result)) return;
    if (entry.error) {
      entry.uncertain = true;
      entry.notice = kind(entry).label + '结果待确认，请核验原单';
    }
    display(key, entry);
  };
  page.resumePayment = async function (retry = false) {
    const key = scope();
    let entry = pending.get(key);
    if (!entry) {
      const saved = wx.getStorageSync?.(key);
      if (!saved?.idem || !kind(saved) || !validSource(saved)) return;
      entry = { ...saved, uncertain: true };
      pending.set(key, entry);
    }
    entry.page = page;
    if (confirm(key, entry, entry.result)) return;
    display(key, entry);
    const check = entry.check = {};
    try {
      const recovery = employeeRecovery(entry);
      const result = await http.get(
        recovery ? '/franchise/finance/workbench/entries/registration-result' : path(entry) + '/registration-result',
        recovery ? { key: entry.idem, reimbursementId: entry.body.payableId } : { key: entry.idem });
      if (!current(key, entry) || entry.check !== check) return;
      if (recovery) {
        const bound = result?.kind === 'EMPLOYEE_RECOVERY' && result.payableId === entry.body.payableId;
        const absent = result?.state === 'NOT_REGISTERED' && result?.receiptId == null && result?.id == null;
        if (!bound || (!absent && !(result.state === 'REGISTERED' && financeId(result.receiptId)))) {
          // The former generic reader can say only that it did not find an ordinary ledger entry.
          // It cannot confirm or rule out a recovery. Only an explicit retry with the frozen key is safe.
          const legacy = absent && result?.kind == null && result?.payableId == null;
          if (legacy && retry === true && !entry.rejection && !entry.flight) {
            entry.uncertain = true;
            entry.error = null;
            return send(key, entry);
          }
          entry.notice = legacy ? '当前服务无法核验员工归还回执；可按原单原请求核验并重试'
            : '员工归还原单与回执未核对，请联系财务核实；未自动重复登记';
          return display(key, entry);
        }
      }
      if (confirm(key, entry, result)) return;
      if (entry.rejection && result?.state === 'NOT_REGISTERED' && !entry.flight) return reject(key, entry);
      if (entry.rejection) {
        entry.notice = kind(entry).label + '被拒绝，仍需核验原单';
        return display(key, entry);
      }
      if (retry === true && !entry.flight) {
        entry.uncertain = true;
        entry.error = null;
        return send(key, entry);
      }
      entry.notice = entry.flight ? kind(entry).label + '请求处理中，正在等待原单回执' : '尚未查到原单，可用原凭据和原请求重试';
    } catch (error) {
      clearRevokedForm(key, entry, error);
      entry.notice = '未能查询' + kind(entry).label + '结果，请重试核验';
    }
    display(key, entry);
  };
  page.retryPendingPayment = () => page.resumePayment(true);
  page.dispatchPreparedPayment = (body, idem, form, type = 'payment') => {
    const key = scope();
    if (pending.has(key) || wx.getStorageSync?.(key)?.idem) return page.resumePayment();
    const { amount, name, payableIdLabel, receiptIdLabel, paymentIdLabel, reimbursement, fundingType, initialPayment, scope: book, scopeLabel } = form;
    const saved = { type, body: JSON.parse(JSON.stringify(body)), idem,
      form: { amount, name, payableIdLabel, receiptIdLabel, paymentIdLabel, reimbursement, fundingType, initialPayment, scope: book, scopeLabel } };
    wx.setStorageSync?.(key, saved);
    const entry = { ...saved, page };
    pending.set(key, entry);
    return send(key, entry);
  };
};
