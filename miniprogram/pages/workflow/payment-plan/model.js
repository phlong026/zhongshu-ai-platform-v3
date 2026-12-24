const { toCents } = require('../../../utils/platform-finance');
const { day } = require('../../../utils/finance-date');
const {contract:stageMoney} = require('../../../utils/contract-stage-money');
const MAX_CENTS = 1000000000000;
const { milestones, milestoneLabel, originalFinish } = require('../../../utils/payment-milestones');
const TRIGGERS = Object.entries(milestones).map(([value, label]) => ({ value, label }));
const OLD_TERMS = { BEFORE_START: '开工前', NODE_COMPLETED: '工程节点完成', DATE: '指定日期', MANUAL: '待约定' };
const LEGACY_TRIGGERS = { LEGACY_BASE_DONE: '基础完工（原约定）', LEGACY_TOPPING: '主体封顶（原约定）' };
const STATUS = { WAIT_SIGN: '待签订', SIGNED: '已签订', VOIDED: '已作废' };
function id(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
  const text = String(value == null ? '' : value);
  return /^[1-9]\d{0,18}$/.test(text) ? text : '';
}
function cents(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 && n <= MAX_CENTS ? n : null;
}
const money = value => cents(value) == null ? '' : (Number(value) / 100).toFixed(2);
function bps(value) {
  const s = String(value == null ? '' : value).trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const n = Math.round(Number(s) * 100);
  return n > 0 && n <= 10000 ? n : null;
}
// Splitting the quotient keeps the multiplication below MAX_SAFE_INTEGER at the API's amount ceiling.
const ratioAmount = (total, ratio) => Math.floor(total / 10000) * ratio + Math.floor(total % 10000 * ratio / 10000);
const triggerLabel = value => milestones[value] || OLD_TERMS[value] || LEGACY_TRIGGERS[value] || '待核对';
function emptyRow(key, trigger = 'ON_SIGN', ratio = '') {
  return { key, stageId: null, label: milestones[trigger], amount: '', ratio, dueDate: '', trigger,
    nodeIndex: '', afterDelivery: trigger === 'ON_FINISH', collectedCents: 0 };
}
function initial(totalCents, standard = false) {
  return { total: money(totalCents), mode: standard ? 'RATIO' : 'AMOUNT', signedDate: '', reason: '',
    rows: standard ? [emptyRow('new-1', 'ON_SIGN', '30'), emptyRow('new-2', 'ON_TOPPING', '40'),
      emptyRow('new-3', 'ON_FINISH', '30')] : [emptyRow('new-1')] };
}
function nextMilestone(rows) {
  return TRIGGERS.find(t => !rows.some(row => row.trigger === t.value));
}
function stage(row, index) {
  const stageId = id(row.stageId == null ? row.id : row.stageId);
  if (!stageId || cents(row.amountCents ?? row.amount_cents) == null) throw Error('付款节点数据不完整，请重新加载');
  return { key: stageId, stageId, label: String(row.label || row.stage || ''),
    amount: money(row.amountCents ?? row.amount_cents), ratio: row.ratioBps == null && row.ratio_bps == null ? '' : money(row.ratioBps ?? row.ratio_bps),
    dueDate: day(row.dueDate ?? row.due_date), trigger: row.trigger || row.trigger_type || '',
    legacyTrigger: LEGACY_TRIGGERS[row.trigger || row.trigger_type] ? row.trigger || row.trigger_type : '',
    nodeIndex: String(row.nodeIndex ?? row.trigger_node_index ?? ''), sequence: row.sequence ?? index + 1,
    afterDelivery: row.afterDelivery ?? row.after_delivery ?? ((row.trigger || row.trigger_type) === 'ON_FINISH'),
    ...stageMoney(row), collectedCents: cents(row.collectedCents) || 0, hasRecords: row.hasRecords === true || cents(row.grossCents) > 0,
    planVersion: row.planVersion ?? row.plan_version };
}
function detail(response, contractId, companyId) {
  const c = response?.contract;
  if (!c || id(c.id) !== contractId || id(c.companyId) !== companyId || !id(c.customerId)
      || cents(c.totalCents) == null || !Number.isSafeInteger(c.revision) || c.revision < 0
      || !Array.isArray(response.stages) || response.stages.length > 20) throw Error('合同付款计划响应不匹配，请重新加载');
  const rows = response.stages.map(stage).sort((a, b) => a.sequence - b.sequence);
  if (new Set(rows.map(r => r.stageId)).size !== rows.length) throw Error('付款节点编号重复，请重新加载');
  const form = { total: money(c.totalCents), mode: rows.length && rows.every(r => !!r.ratio) ? 'RATIO' : 'AMOUNT',
    signedDate: day(c.signedDate), reason: '', rows };
  return { contractId, customerId: id(c.customerId), customerName: String(response.customerName || ''), status: c.status,
    statusLabel: STATUS[c.status] || '待核对', revision: c.revision, planVersion: c.paymentPlanVersion,
    totalText: money(c.totalCents), assetId: id(c.assetId), canEdit: response.canEdit === true && c.status === 'WAIT_SIGN', form };
}
function draft(response, customerId) {
  if (!response || id(response.customerId) !== customerId || !Number.isSafeInteger(response.revision) || response.revision < 0
      || !Array.isArray(response.stages) || response.stages.length > 20
      || response.revision > 0 && (!response.stages.length || !cents(response.totalCents))) throw Error('客户付款草案响应不匹配，请重新加载');
  const rows = response.stages.map((row, index) => {
    if (row.stageId != null || row.id != null || cents(row.amountCents) == null) throw Error('付款草案节点无效，请重新加载');
    return { ...emptyRow('draft-' + index), label: String(row.label || ''), amount: money(row.amountCents),
      ratio: row.ratioBps == null ? '' : money(row.ratioBps), dueDate: day(row.dueDate), trigger: row.trigger || '',
      afterDelivery: row.afterDelivery ?? (row.trigger === 'ON_FINISH'),
      nodeIndex: String(row.nodeIndex ?? ''), sequence: row.sequence ?? index + 1 };
  }).sort((a, b) => a.sequence - b.sequence);
  const form = rows.length ? { total: money(response.totalCents), mode: rows.every(r => !!r.ratio) ? 'RATIO' : 'AMOUNT',
    signedDate: '', reason: String(response.note || ''), rows } : initial(null, true);
  return { draft: true, customerId, revision: response.revision, planVersion: response.revision,
    statusLabel: response.revision ? '已保存草案' : '待填写草案', totalText: money(response.totalCents), canEdit: true, form };
}
function preview(form) {
  const total = toCents(form.total), ratioMode = form.mode === 'RATIO', errors = [], rows = [];
  let firstIssue;
  const invalid = (field, message) => {
    if (!firstIssue) firstIssue = { field, message };
    errors.push(message);
  };
  if (!total) invalid('total', '请填写有效合同总额，最多两位小数');
  if (!['RATIO', 'AMOUNT'].includes(form.mode)) invalid('total', '请选择金额或比例方式');
  if (!Array.isArray(form.rows) || form.rows.length < 1 || form.rows.length > 20) invalid('total', '付款计划须包含1至20期');
  let sum = 0, sumBps = 0;
  for (const [index, row] of (form.rows || []).entries()) {
    const label = String(row.label || '').trim(), ratio = bps(row.ratio);
    const original = row.stageId && LEGACY_TRIGGERS[row.legacyTrigger] ? row.legacyTrigger : OLD_TERMS[row.trigger] ? row.trigger : '';
    const oldFinish = originalFinish(row);
    const retained = oldFinish ? { value: 'ON_FINISH', label: milestoneLabel(row), afterDelivery: false }
      : original ? { value: original, label: triggerLabel(original) } : null;
    const triggerChoices = retained ? [...TRIGGERS, retained] : TRIGGERS;
    let amount = ratioMode ? total && ratio ? ratioAmount(total, ratio) : null : toCents(row.amount);
    if (ratioMode && total && ratio && index === form.rows.length - 1 && sumBps + ratio === 10000) amount = total - sum;
    if (!label || label.length > 64 || /[\x00-\x1f\x7f]/.test(label)) invalid('label-' + index, '第' + (index + 1) + '期名称须为1至64字');
    if (ratioMode && !ratio) invalid('value-' + index, '第' + (index + 1) + '期比例须大于0且不超过100%，最多两位小数');
    if (!amount || amount < 0 || total && amount > total) invalid('value-' + index, '第' + (index + 1) + '期金额须大于0且不超过总额');
    if (amount != null && amount < Number(row.collectedCents || 0)) invalid('value-' + index, '第' + (index + 1) + '期金额不能低于已确认净收款');
    if (!triggerChoices.some(t => t.value === row.trigger)) invalid('trigger-' + index, '请选择第' + (index + 1) + '期到期条件');
    if (row.trigger === 'DATE' && !day(row.dueDate)) invalid('date-' + index, '请选择第' + (index + 1) + '期到期日期');
    if (row.trigger === 'NODE_COMPLETED' && (!/^\d{1,3}$/.test(String(row.nodeIndex)) || Number(row.nodeIndex) < 1 || Number(row.nodeIndex) > 100)) invalid('node-' + index, '第' + (index + 1) + '期工程节点序号须为1至100');
    if (row.dueDate && !day(row.dueDate)) invalid('date-' + index, '第' + (index + 1) + '期到期日期无效');
    sum += amount || 0; sumBps += ratio || 0;
    const canAfterDelivery = ['DATE', 'MANUAL'].includes(row.trigger);
    const afterDelivery = row.trigger === 'ON_FINISH' ? !oldFinish : canAfterDelivery && row.afterDelivery === true;
    rows.push({ ...row, number: index + 1, amountText: amount >= 0 ? money(amount) : '', collectedText: money(row.collectedCents || 0),
      customLabel: !milestones[row.trigger] || row.label !== milestones[row.trigger],
      triggerLabel: milestoneLabel(row) || triggerLabel(row.trigger), triggerChoices,
      triggerIndex: oldFinish ? triggerChoices.length - 1 : Math.max(0, triggerChoices.findIndex(t => t.value === row.trigger)),
      canAfterDelivery, afterDelivery,
      amountCents: amount, ratioBps: ratio, removable: form.rows.length > 1 && !row.hasRecords && !row.collectedCents });
  }
  if (ratioMode && sumBps !== 10000) invalid('value-' + (rows.length - 1), '付款比例之和须为100%');
  if (!ratioMode && total && sum !== total) invalid('value-' + (rows.length - 1), '各期金额之和须等于合同总额');
  const difference = ratioMode ? 10000 - sumBps : total == null ? 0 : total - sum;
  return { rows, simple: rows.length <= 4 && rows.every(row => !row.customLabel && !row.dueDate),
    valid: errors.length === 0, errors, firstIssue: firstIssue || null, next: nextMilestone(rows) || null, totalCents: total, totalText: money(total),
    allocatedText: (ratioMode ? (sumBps / 100).toFixed(2) + '%' : '¥' + money(sum)),
    balanceText: !total ? '请填写总额' : difference === 0 ? errors.length ? '待完善' : '已分配完整' : (difference > 0 ? '还差 ' : '超出 ') + (Math.abs(difference) / 100).toFixed(2) + (ratioMode ? '%' : ' 元') };
}
function payload(form, context) {
  const summary = preview(form);
  if (!summary.valid) throw Error(summary.errors[0]);
  const stages = summary.rows.map(row => ({ stageId: row.stageId || null, label: row.label.trim(),
    ...(form.mode === 'RATIO' ? { ratioBps: row.ratioBps } : { amountCents: row.amountCents }),
    dueDate: row.dueDate || null, trigger: row.trigger, nodeIndex: row.trigger === 'NODE_COMPLETED' ? Number(row.nodeIndex) : null,
    ...(row.afterDelivery || row.trigger === 'ON_FINISH' ? { afterDelivery: row.afterDelivery } : {}) }));
  if (stages.some(row => row.stageId && !id(row.stageId)) || new Set(stages.filter(r => r.stageId).map(r => r.stageId)).size !== stages.filter(r => r.stageId).length) throw Error('付款节点编号无效或重复，请重新加载');
  if (context.draft) {
    if (!id(context.customerId) || !Number.isSafeInteger(context.revision) || context.revision < 0) throw Error('付款草案版本无效，请重新加载');
    if (stages.some(row => row.stageId)) throw Error('付款草案不能引用正式收款节点');
    const note = String(form.reason || '').trim();
    if (!note || note.length > 500) throw Object.assign(Error('请填写付款草案说明，不超过500字'), { field: 'reason' });
    return { revision: context.revision, totalCents: summary.totalCents, stages, note };
  }
  if (context.contractId) {
    if (!Number.isSafeInteger(context.revision) || context.revision < 0) throw Error('合同版本无效，请重新加载');
    const reason = String(form.reason || '').trim();
    if (!reason || reason.length > 500) throw Object.assign(Error('请填写调整原因，不超过500字'), { field: 'reason' });
    return { totalCents: summary.totalCents, stages, revision: context.revision, reason };
  }
  if (!id(context.customerId)) throw Error('客户编号无效');
  return { customerId: context.customerId, totalCents: summary.totalCents,
    paymentStages: stages.map(row => ({ ...row, stageId: null })),
    ...(form.signedDate ? { signedDate: form.signedDate } : {}), ...(context.requirementId ? { requirementId: context.requirementId } : {}) };
}
// Older three-installment contracts may leave later stages at zero. An unchanged contract
// signs against its stored amounts and agreed due conditions, including the historical milestones.
function signedPlanIssue(form, original) {
  const rows = form.rows, summary = preview(form);
  if (original) {
    const total = toCents(form.total);
    if (!total || rows.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) !== total)
      return { field: 'total', message: '请核对合同金额与付款分期合计' };
  } else if (!summary.valid) {
    return summary.firstIssue;
  }
  const index = rows.findIndex(row => {
    if (original && Number(row.amount) === 0 || row.dueDate) return false;
    if (row.trigger === 'NODE_COMPLETED') return !Number.isInteger(Number(row.nodeIndex)) || Number(row.nodeIndex) < 1 || Number(row.nodeIndex) > 100;
    return !milestones[row.trigger] && row.trigger !== 'BEFORE_START' && !LEGACY_TRIGGERS[row.trigger];
  });
  return index >= 0 ? { field: 'trigger-' + index, message: '请为第' + (index + 1) + '期约定到期条件或日期', index } : null;
}
// 回执丢失时只接受与提交内容逐期一致的合同，金额以整数分核对。
function samePlan(form, saved) {
  if (toCents(form.total) !== toCents(saved.total) || form.rows.length !== saved.rows.length) return false;
  const rows = preview(form).rows;
  return rows.every((row, i) => {
    const actual = saved.rows[i];
    return (!row.stageId || row.stageId === actual.stageId) && row.label.trim() === actual.label
      && row.amountCents === Math.round(Number(actual.amount) * 100)
      && (form.mode !== 'RATIO' || row.ratioBps === bps(actual.ratio))
      && row.trigger === actual.trigger && row.dueDate === actual.dueDate
      && row.afterDelivery === actual.afterDelivery && String(row.nodeIndex) === actual.nodeIndex;
  });
}
function versions(value) {
  if (!Array.isArray(value)) throw Error('付款计划历史数据不完整');
  return value.map(v => ({ version: v.version, revision: v.contractRevision ?? v.contract_revision,
    totalText: money(v.totalCents ?? v.total_cents), reason: String(v.reason || ''), createdOn: day(v.createdAt ?? v.created_at),
    actorName: String(v.actorName || ''), rows: (Array.isArray(v.stages) ? v.stages : []).map((row, index) => ({ ...stage(row, index),
      amountText: money(row.amountCents ?? row.amount_cents), triggerLabel: milestoneLabel(row) || triggerLabel(row.trigger || row.trigger_type) })) }));
}
module.exports = { TRIGGERS, id, money, bps, ratioAmount, emptyRow, initial, detail, draft, preview, payload, signedPlanIssue, samePlan, versions };
