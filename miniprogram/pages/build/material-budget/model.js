const { money, parseCents } = require('../../../utils/money');
const Hub = require('../project-home');
const labels = { EMPTY: '待建预算', DRAFT: '待确认', CONFIRMED: '已确认', PENDING: '变更待确认', LEGACY: '历史采购未建预算' };
const statuses = { PENDING_START: '待开工', IN_PROGRESS: '施工中', READY_DELIVER: '待交付', DELIVERED: '已交付', ARCHIVED: '已归档' };
const fields = ['name', 'spec', 'unit', 'quantity', 'unitPrice'];
const line = row => Object.fromEntries(fields.map(k => [k, String(row?.[k] || '').trim()]));
const identity = row => JSON.stringify(['name','spec','unit'].map(k => String(row[k] ?? '').trim()));
const cash = cents => money(cents, { cases: cents % 100 !== 0, na: '—' }).replace('¥ ', '¥');
const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + cash(Math.abs(n));

// Quote rows can repeat across sections. Never overwrite a manual row or import a customer price.
function importQuote(rows,existing) {
  const seen = new Set(existing.map(identity)), added = new Map(), notes = new Set();
  for (const row of rows) {
    const item = line(row), id = identity(item);
    if (seen.has(id)) {
      notes.add('已录材料保留原数量，请核对');
      continue;
    }
    if (!item.name || !item.unit || !/^\d{1,9}(\.\d{1,3})?$/.test(item.quantity) || +item.quantity<=0)
      throw Error('报价材料数量或单位不完整，请手动新增');
    const old = added.get(id);
    const units = Math.round(+item.quantity * 1000) + (old ? Math.round(+old.quantity * 1000) : 0);
    if (units>10000000000) throw Error('同规格材料合计数量过大，请核对原报价');
    if (old) notes.add('同名、同规格、同单位的数量已合并，请核对');
    added.set(id,{...item,quantity:String(units/1000),unitPrice:''});
  }
  return {added:[...added.values()], notice:[...notes].join('；')};
}

function subtotal(row) {
  const quantity = String(row.quantity || '').trim();
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(quantity) || +quantity <= 0 || +quantity > 10000000) return null;
  try {
    // Same HALF_UP rule as the service: thousandths × cents, rounded once per line.
    const product = Math.round(+quantity * 1000) * parseCents(row.unitPrice);
    return Number.isSafeInteger(product) ? Math.floor((product + 500) / 1000) : null;
  } catch (_) { return null; }
}
function editor(lines) {
  let total = 0, valid = !!lines.length;
  const rows = lines.map((row,index) => {
    const cents = subtotal(row);
    if (!cents) valid = false;
    else total += cents;
    return { ...row, key: row.key ?? index, subtotal: cash(cents) };
  });
  return { rows, totalText: valid ? money(total) : '—' };
}
function validate(lines, draft) {
  if (!lines.length || lines.length > 100) return '请填写 1 至 100 项材料';
  const keys = new Set();
  for (const [i, row] of lines.entries()) {
    const prefix = '第' + (i + 1) + '项：';
    if (!row.name) return prefix + '请填写材料名称';
    if (keys.has(identity(row))) return prefix + '同名、同规格、同单位的材料请合并';
    keys.add(identity(row));
    if (!draft && !row.unit) return prefix + '请填写单位';
    if (!draft && !subtotal(row)) return prefix + '请核对数量和预算单价，小计至少 1 分';
  }
  return '';
}

function snapshot(version) {
  const lines = version.lines.map(line);
  const total = Number(version.totalCents);
  if (validate(lines,false) || !Number.isSafeInteger(total) || total <= 0
      || lines.reduce((sum,row) => sum + subtotal(row),0) !== total) throw Error('原预算数据不完整，请刷新核对');
  return { ...version, lines, formatted: cash(total), total };
}

function detail(data, project) {
  const { state, projectStatus, canSeeCosts, revision } = data || {};
  if (String(data?.projectId) !== project || !Object.keys(labels).includes(state) || !Object.keys(statuses).includes(projectStatus)
      || !Number.isSafeInteger(Number(revision)) || Number(revision) < 0) throw Error('请从原项目重新查看材料预算');
  const versions = (data.versions || []).map(snapshot);
  const current = versions[versions.length - 1];
  if (!!current !== ['CONFIRMED','PENDING'].includes(state) || (state === 'PENDING') !== !!data.request)
    throw Error('预算版本不完整，请刷新核对');
  const base = { state, revision, label: labels[state], projectStatus: statuses[projectStatus], name: data.name,
    canSeeCosts: canSeeCosts===true, current: current || null, request: data.request ? snapshot(data.request) : null };
  if (!current) return base;
  const rows = current.lines.map(item => ({ ...item, budget: cash(subtotal(item)), actual: 0, hasCost: false }));
  const map = new Map(rows.map(row => [identity(row), row]));
  let actual = 0, unknown = !Array.isArray(data.costs);
  const costs = (canSeeCosts===true && Array.isArray(data.costs) ? data.costs : []).map(source => {
    const row = map.get(identity(source));
    const cents = Number(source.actualCents);
    const linked = [source.planId,source.materialId].every(id => /^[1-9]\d*$/.test(id));
    const issue = source.issue || (!linked || !source.receipts || !/^\d+$/.test(source.actualCents)
        || !Number.isSafeInteger(cents) ? '入库金额待核' : !row ? '材料、规格或单位与预算不符' : '');
    if (issue) {
      unknown = true;
      if (row) row.unknown = true;
    } else {
      row.actual += cents;
      row.hasCost = true;
      actual += cents;
      if (!Number.isSafeInteger(actual)) unknown = true;
    }
    return { ...source, issue, actualText: issue ? '待核' : cash(cents), gross: cash(source.grossCents),
      reduction: cash(source.reductionCents), url: linked
        ? Hub.url(project,'material',{planId:source.planId,materialId:source.materialId}) + '&history=1' : '' };
  });
  const complete = ['DELIVERED','ARCHIVED'].includes(projectStatus);
  const available = canSeeCosts===true && !unknown && costs.length > 0;
  const delta = actual - current.total;
  const rate = (Math.abs(delta) * 100 / current.total).toFixed(1) + '%';
  const shortage = !canSeeCosts ? '未授权' : unknown ? '待核' : '未入库';
  return { ...base, costs, unknown, original: versions[0], changed: signed(current.total - versions[0].total),
    actualText: available ? cash(actual) : shortage, over: available && delta > 0,
    deltaTitle: available && delta < 0 && !complete ? '预算剩余' : '预算差额',
    deltaText: !available ? '—' : delta < 0 && !complete ? cash(-delta) : signed(delta),
    rate: !available ? '—' : delta > 0 ? '超支 ' + rate : delta < 0 ? (complete ? '低于预算 ' + rate : '—') : '持平',
    items: rows.map(row => {
      const diff = row.actual - subtotal(row);
      return { ...row, actualText: row.unknown ? '待核' : row.hasCost ? cash(row.actual) : '—',
        over: row.hasCost && !row.unknown && diff > 0,
        deltaText: row.hasCost && !row.unknown ? signed(diff) : '—' };
    }),
    changes: (data.changes || []).map(change => ({ ...change, request:snapshot(change.request) })).reverse() };
}
module.exports = { labels, fields, line, identity, importQuote, editor, validate, detail };
