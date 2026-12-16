// Keep API identifiers intact for navigation. Only format the text shown to the owner.
const titles = {
  signed: '合同签约', customerNet: '合同与工程净回款', delivered: '已交付项目',
  rectifications: '待整改复验', commissions: '新发委托', designs: '办理中委托', building: '在建项目'
};
const stages = { SIGN_AFTER: '签约后收款', START: '开工款', BASE_DONE: '基础完成款', CAP_DONE: '封顶款', TOPPING: '封顶款', tail: '交付尾款' };
const handover = {
  EXTERNAL_PENDING: '等待外部成果', EXTERNAL_READY: '外部成果已登记', FEE_PENDING: '委托待审核',
  FEE_RETURNED: '委托待修改', DESIGNING: '设计中', DESIGN_COMPLETED: '设计完成', DISPATCHED: '成果已下发',
  HANDOVER_SUBMITTED: '待工程接收', HANDOVER_RETURNED: '移交待补充', ACCEPTED: '已移交工程',
  PENDING: '待接收', RETURNED: '已退回'
};
const finance = { OPEN: '未结清', REGISTERED: '已登记', VOIDED: '已作废', SIGNED: '已签署', CONFIRMED: '已确认', VERIFIED: '已核实', PENDING: '待处理',
  PAID: '已付款', PARTIAL: '部分结清', SETTLED: '已结清', CANCELLED: '已取消', VOID: '已作废' };
function label(type, raw) {
  const value = String(raw || '').trim();
  if (type === 'receivable' || type === 'project-receivable') {
    return /^STAGE_\d+$/.test(value) ? '' : stages[value] || value;
  }
  if (['commission', 'handover', 'customer_handover'].includes(type)) return handover[value] || value;
  return value;
}
function detail(row, key, title, dateSource, monthly) {
  const type = row.source_type;
  const subtitle = label(type, row.subtitle);
  const parts = [];
  if (subtitle && subtitle !== title && subtitle !== row.title) parts.push(subtitle);
  if (key === 'projectDueReview') parts.push('归属待核对');
  if (type === 'project-receivable') parts.push('工程原约定');
  if (type === 'receivable') parts.push('合同期次');
  if (dateSource) parts.push(dateSource);
  if (type === 'expense') parts.push('待挂账');
  else if (row.date) parts.push(row.date);
  else if (!dateSource) parts.push(monthly ? '实际日期待核' : '无约定日期');
  return parts.join(' · ');
}
function status(type, raw) {
  return type === 'receivable' ? label(type, raw) : finance[raw] || raw;
}
module.exports = { titles, detail, status };
