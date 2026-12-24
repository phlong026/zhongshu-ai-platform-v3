const { day } = require('./finance-date');
const id = value => typeof value === 'number' && !Number.isSafeInteger(value) ? '' : /^[1-9]\d{0,18}$/.test(String(value || ''))
  && (String(value).length < 19 || String(value) <= '9223372036854775807') ? String(value) : '';
const positive = value => Number.isSafeInteger(value) && value > 0;
const { milestoneLabel } = require('./payment-milestones');
const triggers = { BEFORE_START: '开工前', NODE_COMPLETED: '工程节点完成', DATE: '约定日期', MANUAL: '手动登记', LEGACY_BASE_DONE: '原基础完工', LEGACY_TOPPING: '原封顶' };
function plan(value, customerId, companyId) {
  if (value == null) return { source: 'NONE', sourceLabel: '尚未约定', rows: [], totalText: '', version: '' };
  if (id(value.customerId) !== customerId || id(value.companyId) !== companyId || !['DRAFT', 'CONTRACT'].includes(value.source)
      || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.stages) || !value.stages.length || value.stages.length > 20
      || value.source === 'CONTRACT' && (!id(value.contractId) || !positive(value.contractPlanVersion))) throw Error('随包付款约定所属客户或版本不匹配');
  const total = Number(value.totalCents); if (!Number.isSafeInteger(total) || total <= 0) throw Error('随包付款约定金额无效');
  let sum = 0;
  const rows = value.stages.map((row, index) => {
    const cents = Number(row.amountCents); if (!Number.isSafeInteger(cents) || cents < 0) throw Error('付款节点金额无效'); sum += cents;
    const paid = row.collectedCents == null ? null : Number(row.collectedCents);
    if (paid != null && (!Number.isSafeInteger(paid) || paid < 0 || paid > cents || value.source !== 'CONTRACT')) throw Error('合同分期已收金额无效');
    return { ...(paid == null ? {} : { paidText: (paid / 100).toFixed(2), remainingText: ((cents - paid) / 100).toFixed(2) }), label: String(row.label || '第' + (index + 1) + '期'), sequence: row.sequence ?? index + 1, amountText: (cents / 100).toFixed(2),
      condition: (milestoneLabel(row) || triggers[row.trigger] || '待核对条件') + (row.trigger === 'NODE_COMPLETED' && row.nodeIndex != null ? ' · 节点 ' + row.nodeIndex : ''),
      dueDate: day(row.dueDate), ratioText: row.ratioBps == null ? '' : (Number(row.ratioBps) / 100).toFixed(2).replace(/\.00$/, '') + '%' };
  });
  if (!Number.isSafeInteger(sum) || sum !== total) throw Error('付款节点合计与总额不一致');
  return { source: value.source, sourceLabel: value.source === 'CONTRACT' ? '正式合同快照' : '客户付款草案', rows,
    totalText: (total / 100).toFixed(2), version: value.source === 'CONTRACT' ? value.contractPlanVersion : value.revision };
}
module.exports = { id, positive, plan };
