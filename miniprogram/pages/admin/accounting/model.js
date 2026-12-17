const { day } = require('../../../utils/finance-date');
const Commitments = require('../../../utils/ledger-commitments');
const maxId = '9223372036854775807';
function id(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
  const text = String(value ?? '');
  return /^[1-9]\d{0,18}$/.test(text) && (text.length < 19 || text <= maxId) ? text : '';
}
function money(value) {
  if (value == null || typeof value === 'number' && !Number.isSafeInteger(value)) return '—';
  const raw = String(value); if (!/^-?\d{1,19}$/.test(raw)) return '—';
  const negative = raw.startsWith('-'), digits = raw.replace(/^-/, '').replace(/^0+(?=\d)/, '').padStart(3, '0');
  return (negative && /[1-9]/.test(digits) ? '-' : '') + digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + digits.slice(-2);
}
const costCategories = { LABOR: '劳务', TRAVEL: '差旅', OTHER: '其他' };
const costCategory = category => costCategories[category] || category;
const version = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : -1;
const hash = value => /^[0-9a-f]{64}$/.test(String(value || ''));
const definitions = [
  ['contractRevenueCents', '已签合同金额'], ['confirmedCostCents', '已确认项目费用'],
  ['projectCommissionCents', '已确认项目提成'], ['contractNetReceiptsCents', '合同 / 工程净回款'],
  ['netReceivedCents', '项目净收款'], ['companyNetPaidCents', '公司净付款'],
  ['receivableCents', '正式合同待收'], ['payableOutstandingCents', '正式应付待付']
];
function amounts(row) {
  if (!row || row.basisCode !== 'CONTRACT_CONFIRMED_COST_V1') throw Error('核算口径尚未确认，请重新加载');
  // Earlier V3 snapshots predate the contribution-profit fields; keep them readable as
  // zero project commission and contribution profit equal to the recorded gross profit.
  const commissionCents = row.projectCommissionCents == null ? '0' : row.projectCommissionCents;
  const contributionCents = row.projectContributionProfitCents == null ? row.grossProfitCents : row.projectContributionProfitCents;
  for (const value of [row.confirmedCostCents, commissionCents, row.netReceivedCents,
    row.companyNetPaidCents, row.cashNetCents, row.receivableCents]) {
    if (money(value) === '—') throw Error('项目核算金额无效，请重新加载');
  }
  for (const value of [row.contractRevenueCents, row.grossProfitCents, contributionCents]) {
    if (value != null && money(value) === '—') throw Error('项目核算金额无效，请重新加载');
  }
  const outstandingText = money(row.payableOutstandingCents);
  if (row.payableOutstandingCents !== undefined && (outstandingText === '—' || outstandingText.startsWith('-'))) throw Error('项目待付款金额无效，请重新加载');
  const commissionRows = (Array.isArray(row.projectCommissionLines) ? row.projectCommissionLines : []).map((line,index) => {
    const amountText = money(line?.amountCents);
    if (amountText === '—') throw Error('项目提成明细无效，请重新加载');
    const family = String(line?.jobFamily || '');
    return { key:String(line?.payrollRecordId || 'payroll') + ':' + index,
      userName:String(line?.userName || '员工'), month:String(line?.month || ''),
      stage:String(line?.stage || ''), basis:String(line?.basis || ''),
      jobFamilyLabel:family === 'BUSINESS' ? '业务提成' : family === 'ENGINEERING' ? '工程提成' : family || '项目提成',
      amountText };
  });
  return { cashText: money(row.cashNetCents), profitText: money(row.grossProfitCents),
    projectCommissionText: money(commissionCents), contributionProfitText: money(contributionCents),
    commissionRows, costText: money(row.confirmedCostCents), outstandingText, unlinkedText:money(row.unlinkedExpenseCents),
    costRows:Object.entries(row.costCategories || {}).map(([key, value]) => ({key, label:costCategory(key), value:money(value)})),
    metrics: definitions.map(([key, label]) => ({ key, label, value: money(key === 'projectCommissionCents' ? commissionCents : row[key]) })), basis: String(row.basisLabel || '') };
}
function snapshot(row, projectId) {
  if (!row || !id(row.id) || version(row.version) < 1 || !hash(row.sourceHash) || id(row.snapshot?.projectId) !== projectId
      || row.snapshot?.sourceHash !== row.sourceHash) throw Error('核算历史响应不匹配，请重新加载');
  return { id: id(row.id), version: version(row.version), date: day(row.confirmedAt), note: String(row.note || ''),
    sourceHash: row.sourceHash, ...amounts(row.snapshot) };
}
function view(row, projectId) {
  if (!row || id(row.projectId) !== projectId || version(row.version) < 0 || !hash(row.sourceHash)
      || !['UNCONFIRMED', 'CURRENT', 'STALE'].includes(row.state) || typeof row.ready !== 'boolean' || typeof row.canConfirm !== 'boolean')
    throw Error('项目核算响应不匹配，请重新加载');
  const latest = row.latestSnapshot == null ? null : snapshot(row.latestSnapshot, projectId);
  if ((row.state === 'UNCONFIRMED') !== (latest == null) || latest && latest.version !== version(row.version)) throw Error('核算版本不一致，请重新加载');
  const current = amounts(row);
  const split = Commitments.payableRows(row,true);
  if (split.length) {
    current.hasPayableSplit=true;
    current.balanceNotice=split[0].notice;
    current.holdRows=holdRows(row);
    current.outstandingText=split[0].value;
    // 旧端和历史验收保留原键、原口径；最新页面不把它当成含材料待核的已挂未付。
    current.metrics=current.metrics.map(item=>item.key==='payableOutstandingCents' ? {...item, superseded:true} : item).concat(split);
  }
  // 工程约定只读原账给出的余额。没有正式合同不等于已经结清，也不能用项目净收倒算。
  const contractUnlinked = !id(row.contractId) && row.contractRevenueCents == null;
  const needsReview = contractUnlinked && row.engineeringAgreementNeedsReview === true;
  const count = Number(row.agreementReviewCount);
  const partial = needsReview && Number.isSafeInteger(count) && count > 0;
  const amount = needsReview ? (partial ? row.verifiedEngineeringAgreedReceivableCents : null) : row.engineeringAgreedReceivableCents;
  const engineeringAgreedText = contractUnlinked ? money(amount) : '—';
  const engineeringAgreedLabel = partial && amount != null ? '工程约定待收（已核）' : '工程约定待收';
  const contractNotice = partial ? '未关联正式合同，' + (amount != null ? '仅列已核小计' : '暂无已核金额') + '，待核 ' + count + ' 期，请财务核对原收据。'
    : needsReview ? '未关联正式合同，收据归属或状态待核，请财务核对工程登记和原收据。'
    : engineeringAgreedText === '—' ? '未关联正式合同，工程约定待收暂无法核定。' : '未关联正式合同，工程约定单独列示。';
  if (contractUnlinked) {
    if (amount != null && (engineeringAgreedText === '—' || engineeringAgreedText.startsWith('-')))
      throw Error('工程约定待收金额无效，请重新加载');
    current.metrics = current.metrics.map(item => item.key === 'receivableCents'
      ? { key: 'engineeringAgreedReceivableCents', label: engineeringAgreedLabel, value: engineeringAgreedText } : item);
  }
  return { projectId, projectName: String(row.projectName || '项目核算'), sourceHash: row.sourceHash, version: version(row.version),
    state: row.state, stateText: { UNCONFIRMED: '尚未确认', CURRENT: '已确认', STALE: '账目有变化，待复核' }[row.state],
    ready: row.ready, canConfirm: row.canConfirm, latest, ...current, contractUnlinked, engineeringAgreedText, engineeringAgreedLabel, contractNotice: contractUnlinked ? contractNotice : '',
    ownerNotice: !id(row.contractId) ? contractNotice + '暂无法计算毛利。'
      : !row.engineeringSettled ? '工程未结算，当前为过程核算。'
      : row.state === 'STALE' ? '原账已变化，请复核。历史金额不变。'
      : row.state === 'UNCONFIRMED' ? '费用归集后由财务确认结项。' : '',
    notice: !id(row.contractId) ? contractNotice + '暂不能计算项目毛利或确认核算。'
      : !row.engineeringSettled ? '当前为过程核算，工程完成结算后可核对并保存确认版本。'
      : row.state === 'STALE' ? '原账、合同或归属已有变化。历史确认保留原金额，请核对当前记录后重新确认。'
      : row.state === 'UNCONFIRMED' ? '请核对项目费用是否完整归集，再保存结项核算版本。' : '已保存核算快照；后续补录或更正会提示再次复核。' };
}
function history(response, projectId, pageNo) {
  if (!response || !Array.isArray(response.list) || Number(response.pageNo) !== pageNo || !Number.isSafeInteger(Number(response.total)) || Number(response.total) < 0)
    throw Error('核算历史分页响应无效');
  return { rows: response.list.map(row => snapshot(row, projectId)), total: Number(response.total) };
}
function holdRows(split) {
  if (!split || !(Number(split.materialReviewCount) > 0 || Number(split.otherHoldCount) > 0)) return [];
  return Commitments.payableRows(split,true).filter(row => row.key !== 'unlinked');
}
module.exports = { id, money, holdRows, holdLabel: Commitments.holdLabel, costCategory, view, snapshot, history };
