const { id, money } = require('../accounting/model');
const { day } = require('../../../utils/finance-date');
const { money: compactMoney } = require('../../../utils/home-metrics');
const sourceUrl = require('../../../utils/home-source-url');

const fields = [
  ['netCashCents', '净现金流'], ['netReceiptsCents', '净收款'], ['netPaymentsCents', '净付款'],
  ['contractNetReceiptsCents', '合同 / 工程净回款'], ['projectOtherNetReceiptsCents', '项目其他净收款'],
  ['unclaimedNetReceiptsCents', '待认领净收款']
];
const groupNames = { PROJECT: '工程项目', PRELIMINARY: '前期账本', COMPANY: '公司费用', UNASSIGNED: '待补归属' };
const classes = { CONTRACT: '合同 / 工程回款', PROJECT_OTHER: '项目其他收款', OTHER: '其他收付', UNCLAIMED: '待认领' };
const types = {
  RECEIPT: ['收款', 'received', 'receipt'], PAYMENT: ['付款', 'paid', 'payment'],
  REFUND: ['客户退款', 'clientRefund', 'refund'], EXPENSE_REFUND: ['支出退回', 'expenseRefund', 'refund']
};
const allocation = { PRELIMINARY_DEPOSIT: '前期定金已抵合同期款', DIRECT_CONTRACT: '合同期款', ENGINEERING: '工程收款原单' };
const validMonth = value => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const amount = value => {
  const text = money(value);
  return text === '—' ? '—' : '¥' + text;
};
const values = data => fields.map(([key, label]) => ({ key, label, value: amount(data?.[key]) }));
const monthValue = value => value == null || value === '' ? { value: '—', unit: '' } : compactMoney(value);
const monthLabel = period => period.slice(0, 4) + '年' + Number(period.slice(5, 7)) + '月';

function bucketTotal(groups) {
  const net = groups.map(group => group.netCents);
  if (net.some(cents => !/^-?\d+$/.test(String(cents ?? '')))) return '—';
  const total = net.reduce((sum, cents) => sum + BigInt(cents), BigInt(0));
  const { value, unit } = monthValue(total.toString());
  return (total > 0 ? '+' : '') + value + unit;
}

function time(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value) && !/(Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    return value.slice(0, 16).replace('T', ' ');
  }
  const stamp = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '';
}

function overview(data, period) {
  if (data?.period !== period || !Array.isArray(data.groups) || !data.month) throw Error('资金汇总响应不完整，请重新加载');
  const groups = data.groups.map(group => {
    const kind = groupNames[group.groupType] || '归属待核';
    return { key: group.groupKey, label: group.label || group.category || kind, kind, type: group.groupType,
      projectId: id(group.projectId), bookId: id(group.bookId), metrics: values(group), netCents: group.netCashCents };
  });
  const buckets = Object.entries(groupNames).map(([key, label]) => {
    const members = groups.filter(group => group.type === key);
    return { key, label, members, hasMembers: members.length > 0, net: bucketTotal(members) };
  });
  const unassigned = data.groups.find(group => group.groupKey === 'unassigned');
  const unassignedCount = Number(unassigned?.recordCount);
  const asOf = day(data.asOf);
  return {
    month: values(data.month), throughMonthEnd: data.throughMonthEnd ? values(data.throughMonthEnd) : null,
    throughToday: data.throughToday ? values(data.throughToday) : null, groups,
    buckets, hasGroups: groups.length > 0,
    unassignedCount: Number.isSafeInteger(unassignedCount) && unassignedCount >= 0 ? unassignedCount : 0,
    monthNet: monthValue(data.month.netCashCents), monthReceipts: monthValue(data.month.netReceiptsCents),
    monthPayments: monthValue(data.month.netPaymentsCents),
    groupTypes: Object.fromEntries(groups.map(group => [group.key, group.type])),
    undated: data.undated ? { metrics: values(data.undated), count: data.undated.recordCount } : null,
    revision:String(data.revision || ''), asOf, monthOpen: asOf.slice(0, 7) === period, generatedAt: time(data.generatedAt),
    bankBalance: amount(data.bankBalanceCents), companyProfit: amount(data.companyProfitCents),
    bankSource: data.missingSources?.bankBalance || '待补银行账户及对账数据',
    profitSource: data.missingSources?.companyProfit || '待补完整收入、成本、费用与会计口径'
  };
}

function entry(row, period, roleCode, ranged=false, financeWindow=null) {
  const recordId = id(row.id), projectId = id(row.projectId), contractId = id(row.contractId), stageId = id(row.stageId);
  const payableId = id(row.payableId), bookId = id(row.bookId), sourceId = id(row.sourceId);
  const [title, metric, type] = types[row.type] || ['账目记录'];
  const role = ['boss', 'owner'].includes(roleCode) ? 'owner' : 'finance';
  const date = day(row.date);
  const originalUrl = recordId && type && date ? (financeWindow
    ?require('../../../utils/finance-home-period').original(metric,type,recordId,financeWindow)
    :!ranged?sourceUrl({source_type: type, source_id: recordId}, role, metric, period, roleCode):'') : '';
  const receiptId = id(row.receiptId), paymentId = id(row.paymentId);
  const engineeringCollectionId = id(row.engineeringCollectionId) || (row.sourceType === 'engineering_collection' ? sourceId : '');
  const refundOrigin = ['REFUND', 'EXPENSE_REFUND'].includes(row.type) ? receiptId || paymentId : '';
  return {
    key: row.type + ':' + recordId, id: recordId, type: row.type, title, name: row.title || '',
    category: classes[row.cashClass] || '用途待核', expenseCategory: row.category || '', missingEvidence: row.missingEvidence === true,
    date, amount: amount(row.amountCents), cash: amount(row.netCashCents),
    groupKey: row.groupKey, unassigned: !row.groupKey || row.cashClass === 'UNCLAIMED',
    projectId, contractId, stageId, payableId, bookId, sourceId, refundOrigin,
    refundOriginLabel: receiptId ? '原收款单' : '原付款单',
    voucherId: id(row.voucherFileId), originalUrl, allocationText: allocation[row.allocationKind] || '',
    assignmentUrl: ['finance', 'finance-lead'].includes(roleCode) && payableId && row.groupKey === 'unassigned'
      && ['PAYMENT', 'EXPENSE_REFUND'].includes(row.type) && !row.sourceRef
      ? '/pages/admin/finance-desk/index?view=flows&tab=payables&fromCashLedger=1&assign=1&messageType=fin_payable&messageObject=' + payableId + '&month=' + period : '',
    revisionVersion: Number.isSafeInteger(Number(row.receiptRevisionVersion)) && Number(row.receiptRevisionVersion) > 0 ? String(row.receiptRevisionVersion) : '',
    collectionUrl: projectId && engineeringCollectionId
      ? '/pages/build/record/index?id=' + projectId + '&view=payments&receiptId=' + engineeringCollectionId : '',
    contractUrl: contractId ? '/pages/workflow/payment-plan/read?contractId=' + contractId + (stageId ? '&stageId=' + stageId : '') : ''
  };
}

function revisions(result, original) {
  if (id(result?.row?.id) !== original.id || result.row.type !== original.type || !Array.isArray(result.receiptRevisions)) {
    throw Error('原收款修订响应不匹配，请重新加载');
  }
  return result.receiptRevisions.map(row => ({ version: String(row.version), changedAt: time(row.changedAt),
    beforeDate: day(row.beforeDate), afterDate: day(row.afterDate), beforeAmount: amount(row.beforeAmountCents),
    afterAmount: amount(row.afterAmountCents), beforeStage: id(row.beforeStageId), afterStage: id(row.afterStageId) }));
}

module.exports = { validMonth, monthLabel, time, overview, entry, revisions };
