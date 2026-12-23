const {day:financeDay}=require('./finance-date');
// 纯函数；契约见 docs/backend-parity/03-finance-desk接入-需求与验收.md。
const FIN_ROLES = ['finance', 'finance-lead'];

// 只按当前岗位授权，不能以可读代替登记权限。
function registrationIssue(post) {
  if (post?.orgType !== 'store' || !FIN_ROLES.includes(post.roleCode)) return '请切换到门店财务岗位';
  if (!Array.isArray(post.permissions)) return '岗位权限未加载，请刷新';
  return post.permissions.includes('franchise:fin:register') ? '' : '当前岗位无收支登记权限';
}

function pageMode(post) {
  if (!post || !post.roleCode) return 'guest';
  return FIN_ROLES.includes(post.roleCode) ? 'finance' : 'non-finance';
}

function yuan(cents) {
  if (typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents <= 0) return '';
  return (cents / 100).toFixed(2);
}

function shortcuts(headquarters) {
  const ledger = { label: '收支流水', icon: '/assets/book.png', url: '/pages/admin/finance-desk/index?view=flows&tab=ledger' };
  const entry = (label, type) => ({ label, type, icon: headquarters ? '/assets/money.png' : '/pages/admin/assets/finance-' + (type==='cash'?'book':type) + '.png', url: '' });
  return headquarters
    ? [entry('确认到账', 'receipt'), entry('登记退款', 'refund'), ledger]
    : [entry('收款登记', 'receipt'), entry('付款登记', 'payment'), entry('资金归集', 'cash'),
      { label: '提成核算', icon: '/pages/admin/assets/finance-payroll.png', url: '/pages/admin/commission/index?from=finance-home' }];
}

// 元转分：正十进制，最多两位小数。
function toCents(input) {
  const s = String(input == null ? '' : input).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Number(Math.round(parseFloat(s) * 100));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 1000000000000) return null;
  return cents;
}

// 员工归还按原单标识，不按收款名称识别。
function isEmployeeRecovery(row) {
  return row?.employeeRecovery === true || String(row?.sourceRef || row?.source_ref || '').startsWith('employee-recovery:');
}
function isActiveRefund(row) {
  return row?.status === '已核实' && !row.deleted && row.replacedById == null && row.replaced_by_id == null;
}
// 收款和付款可能使用相同编号，两类原单必须分别累计。
function refundTotals(refunds) {
  const receipts = new Map(), payments = new Map();
  for (const refund of refunds || []) {
    if (!isActiveRefund(refund)) continue;
    const expense = refund.refundDirection === 'expense';
    const totals = expense ? payments : receipts;
    const id = String(expense ? refund.paymentId : refund.receiptId);
    totals.set(id, (totals.get(id) ?? 0) + Number(refund.amountCents));
  }
  return { receipts, payments };
}
function ledgerRows(receipts, payments, refunds, month) {
  const recoveries = new Set((receipts || []).filter(isEmployeeRecovery).map(r => String(r.id)));
  const monthOf = r => financeDay(r.receivedDate || r.payDate || r.date).slice(0, 7);
  const rows = [];
  for (const r of receipts || []) {
    if (r.status !== '已登记' || r.deleted) continue;
    const date = financeDay(r.receivedDate) || '待归月';
    rows.push({ key: 'r-' + r.id, type: '收款', sign: '+', name: r.name, amountCents: r.amountCents,
      date, pendingDate: !r.receivedDate, status: r.status, id: r.id,
      revisionVersion: r.revisionVersion, ...(isEmployeeRecovery(r) ? {employeeRecovery:true} : {}) });
  }
  for (const p of payments || []) {
    if (p.status !== '已核实') continue;
    const date = financeDay(p.payDate) || '待归月';
    rows.push({ key: 'p-' + p.id, type: p.fundingType === 'EMPLOYEE' ? '员工垫付' : '付款', sign: '−', name: '付款', amountCents: p.amountCents,
      date, pendingDate: !p.payDate, status: p.status, id: p.id });
  }
  for (const rf of refunds || []) {
    if (!isActiveRefund(rf)) continue;
    const expense = rf.refundDirection === 'expense';
    const recovery = !expense && recoveries.has(String(rf.receiptId));
    const date = financeDay(rf.date) || '待归月';
    rows.push({ key: 'f-' + rf.id, type: expense ? '支出退回' : '退款', sign: expense ? '+' : '−',
      name: expense ? (rf.fundingType==='EMPLOYEE'?'退回员工个人':'支出退回') : recovery ? '员工归还退款' : '客户退款', amountCents: rf.amountCents,
      ...(recovery ? {employeeRecoveryRefund:true} : {}),
      date, pendingDate: !rf.date, status: rf.status, id: rf.id });
  }
  const filtered = month ? rows.filter(r => monthOf(r) === month) : rows;
  return { rows: filtered, allCount: rows.length };
}

// 无业务日期的流水只列待归月，不按录入时间归月。客户退款流出，支出退回流入。
function metrics(receipts, payments, refunds, month, payables = []) {
  const transfers = new Set((payables || []).filter(isInternalTransfer).map(row => String(row.id)));
  const inMonth = (r, field) => !!month && financeDay(r[field]).slice(0, 7) === month;
  const received = (receipts || []).filter(r => r.status === '已登记' && !r.deleted && !isInternalTransfer(r) && inMonth(r, 'receivedDate'))
    .reduce((a, r) => a + (r.amountCents || 0), 0);
  const paid = (payments || []).filter(p => p.status === '已核实' && p.fundingType !== 'EMPLOYEE' && !isInternalTransfer(p) && (p.fundMovementLeg === false || !transfers.has(String(p.payableId))) && inMonth(p, 'payDate'))
    .reduce((a, p) => a + (p.amountCents || 0), 0);
  const refunded = (refunds || []).filter(r => isActiveRefund(r) && r.refundDirection !== 'expense' && inMonth(r, 'date'))
    .reduce((a, r) => a + (r.amountCents || 0), 0);
  const expenseReturned = (refunds || []).filter(r => isActiveRefund(r) && r.refundDirection === 'expense' && r.fundingType !== 'EMPLOYEE' && inMonth(r, 'date')).reduce((a,r)=>a+(r.amountCents||0),0);
  const metricYuan = cents => (cents / 100).toFixed(2);
  return {
    received: metricYuan(received),
    paid: metricYuan(paid),
    refunded: metricYuan(refunded), expenseReturned: metricYuan(expenseReturned), net: metricYuan(received + expenseReturned - paid - refunded)
  };
}

function canAssignPayable(payable) {
  const sourceType = payable && (payable.sourceType ?? payable.source_type);
  const sourceRef = payable && (payable.sourceRef ?? payable.source_ref);
  const status = payable && payable.status;
  // 仅手工应付允许重新分配。
  return !!payable && sourceType === 'manual' && (sourceRef == null || sourceRef === '')
    && status !== '已作废' && !payable.deleted;
}

// 付款先扣待关联；退款先冲未关联额。报销还需加回净归还。
function payableProgress(payables, payments, refunds, receipts = []) {
  if (!Array.isArray(payables)) throw new Error('应付数据不完整，请刷新重试');
  if (!Array.isArray(payments)) throw new Error('付款数据不完整，请刷新重试');
  if (!Array.isArray(refunds)) throw new Error('退款数据不完整，请刷新重试');
  const cents = (value, label, allowZero) => {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 0 || (!allowZero && number === 0)) {
      throw new Error(label + '金额无效，请刷新重试');
    }
    return number;
  };
  const paymentsById = new Map();
  const paidByPayable = new Map();
  for (const payment of payments) {
    if (!payment || payment.id == null) throw new Error('付款数据缺少编号，请刷新重试');
    const paymentId = String(payment.id);
    if (paymentsById.has(paymentId)) throw new Error('付款数据重复，请刷新重试');
    // 退回引用已作废付款时跳过，原付款缺失时仍须阻止登记。
    if (payment.status !== '已核实' || payment.deleted) {
      paymentsById.set(paymentId, null);
      continue;
    }
    if (payment.payableId == null) throw new Error('付款数据缺少应付编号，请刷新重试');
    const amount = cents(payment.amountCents, '付款', false);
    const pending = payment.pendingLinkCents == null ? 0 : cents(payment.pendingLinkCents, '待关联', true);
    if (pending > amount) throw new Error('付款待关联金额超过付款金额，请刷新重试');
    const payableId = String(payment.payableId);
    paymentsById.set(paymentId, { payableId, pendingRemaining: pending,
      employeeCents: payment.fundingType === 'EMPLOYEE' ? amount : null });
    paidByPayable.set(payableId, (paidByPayable.get(payableId) || 0) + amount - pending);
  }
  const returnedByReceipt = new Map();
  for (const refund of refunds) {
    if (!isActiveRefund(refund)) continue;
    if (refund.refundDirection !== 'expense') {
      const key = String(refund.receiptId);
      if (refund.receiptId != null) returnedByReceipt.set(key, (returnedByReceipt.get(key) || 0) + cents(refund.amountCents,'退款',false));
      continue;
    }
    if (refund.paymentId == null) throw new Error('支出退回缺少付款编号，请刷新重试');
    const payment = paymentsById.get(String(refund.paymentId));
    if (payment === undefined) throw new Error('支出退回对应付款不存在，请刷新重试');
    if (!payment) continue;
    const amount = cents(refund.amountCents, '支出退回', false);
    if (payment.employeeCents != null && refund.fundingType === 'EMPLOYEE') payment.employeeCents -= amount;
    const returnedUnallocated=Math.min(amount,payment.pendingRemaining);
    payment.pendingRemaining-=returnedUnallocated;
    paidByPayable.set(payment.payableId, (paidByPayable.get(payment.payableId) || 0) - (amount-returnedUnallocated));
  }
  const recoveries = new Map();
  for (const receipt of receipts || []) {
    if (!isEmployeeRecovery(receipt) || receipt.status !== '已登记' || receipt.deleted) continue;
    const bill = String(receipt.sourceRef || receipt.source_ref).slice('employee-recovery:'.length);
    const net = cents(receipt.amountCents,'员工归还',false) - (returnedByReceipt.get(String(receipt.id)) || 0);
    recoveries.set(bill, (recoveries.get(bill) || 0) + net);
  }
  return payables.map(payable => {
    if (!payable || payable.id == null) throw new Error('应付数据缺少编号，请刷新重试');
    let totalCents = cents(payable.totalCents, '应付', true);
    const reimbursement = payable.sourceType === 'reimbursement';
    let recoveredCents = 0;
    if (reimbursement) {
      const advance = paymentsById.get(String(payable.sourceRef))?.employeeCents;
      const valid = advance != null && !payable.deleted && payable.status !== '已作废';
      totalCents = valid ? advance : 0;
      if (valid) recoveredCents = recoveries.get(String(payable.id)) || 0;
    }
    const paidCents = paidByPayable.get(String(payable.id)) || 0;
    const materialReview = typeof payable.materialReviewId === 'string' && !!payable.materialReviewId;
    const remainingCents = materialReview ? 0 : Math.max(0, totalCents - paidCents + recoveredCents);
    return { ...payable, totalCents, paidCents, remainingCents, ...(reimbursement ? {recoveredCents} : {}), ...(materialReview ? { materialReview: true } : {}),
      canPay: !materialReview && payable.materialReturnHold !== true && payable.status === '进行中' && remainingCents > 0, canAssign: canAssignPayable(payable) };
  });
}

const SEALED = ['verify', 'correction', 'correction-request', 'correction-approve', 'correction-request-supplement',
  'receipt-supplement', 'payment-supplement', 'payment-review', 'payment-return', 'receipt-return',
  'reconcile', 'finance-transfer', 'cross-evidence', 'cross-query', 'cross-reply', 'cross-attach',
  'refund-request', 'refund-approve', 'refund-reject', 'refund-request-supplement', 'refund-review',
  'refund-return', 'refund-execute', 'performance-appeal-resolve', 'cost-confirm', 'project-close'];
function filterSealedEntries(entries) {
  return (entries || []).filter(e => !SEALED.includes(e && e.action) && !SEALED.includes(e && e.view));
}

function errorMessage(err) {
  const code = err && err.code;
  const map = {
    1102000005: '超过剩余可退金额，请刷新余额',
    1102000001: '流水号已登记过，请核对原记录',
    1102000009: '流水号已被其他记录占用',
    1102000010: '累计付款超出应付金额',
    1102000006: '仅已登记的收款可以登记退款',
    1102000011: '付款必须关联应付记录',
    1102000013: '应付记录不存在，请刷新选择',
    1102000003: '数据已变化，请刷新后重试',
    1102000016: '流水金额与应收金额不一致',
    1102000017: '应收状态已变化，请刷新后重试',
    1102000018: '没有该操作权限',
    1102000012: '付款记录不存在，请刷新列表',
    1102000030: '支出退回关联付款单不存在，请刷新选择',
    1102000031: '支出退回金额超过该笔付款的剩余可退回金额，请刷新余额',
    1102000032: '仅已核实的付款可以登记支出退回',
    1102000037: '该付款存在有效支出退回，请先作废退回记录'
  };
  if (code && map[code]) return map[code];
  if (code === 403) return '没有该操作权限';
  return (err && err.message) || '操作失败，请重试';
}

// 当前岗位不回传该权限码；仅财务负责人可作废付款（V20261101.852）。
const PAYMENT_VOID_ROLE = 'finance-lead';
const VOID_REASON_MAX = 200;

function isFundMovement(row) {
 const primary = row?.fundMovementLeg ?? row?.fund_movement_leg;
 return typeof primary === 'boolean' ? primary : String(row?.sourceRef || row?.source_ref || '').startsWith('fund-movement:');
}
function isInternalTransfer(row) {
  return isFundMovement(row) && row.category === '账户互转';
}
function canVoidPayment(roleCode, sourceKind, status) {
  return roleCode === PAYMENT_VOID_ROLE && sourceKind === 'payment' && status === '已核实';
}

// 后端只留痕，前端校验长度。
function voidReasonError(reason) {
  const value = String(reason == null ? '' : reason).trim();
  if (!value) return '请填写撤销原因';
  if (value.length > VOID_REASON_MAX) return '撤销原因请控制在 ' + VOID_REASON_MAX + ' 字以内';
  return '';
}

function voidNoticeText(row) {
  const cents = row && Number(row.amountCents);
  const amount = Number.isFinite(cents) && cents > 0 ? '¥' + (cents / 100).toFixed(2) : '';
  return '付款已撤销' + (amount ? '（' + amount + '）' : '') + '：该笔作废留痕、不再计入实付，对应应付未付余额同步恢复；台账已刷新。';
}

module.exports = {
  pageMode, registrationIssue, yuan, toCents, ledgerRows, metrics, payableProgress, canAssignPayable, shortcuts, filterSealedEntries, errorMessage,
  PAYMENT_VOID_ROLE, VOID_REASON_MAX, isFundMovement, isInternalTransfer, isEmployeeRecovery, isActiveRefund, refundTotals, canVoidPayment, voidReasonError, voidNoticeText,
  SEALED
};
