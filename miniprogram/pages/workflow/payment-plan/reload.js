const model = require('./model');

function draftChange(before, after) {
  if (!after) return '原付款草案已不可用';
  if (!before) return '新增付款草案 V' + after;
  return before === after ? '付款草案已更新' : '付款草案已从 V' + before + ' 更新到 V' + after;
}

// 只比较本次选择的报价。保留各来源的值，回页和提交前用同一套判断。
function planSources({ contracts, quotes, draft, requirements }, quoteId, signing, previous) {
  const activeRows = contracts.filter(row => row.contract?.status !== 'VOIDED');
  const quote = quoteId ? quotes.find(row => model.id(row.id) === quoteId) : null;
  const basis = signing ? {
    customer: model.id(quote?.customerId), company: String(quote?.companyId ?? ''),
    price: String(quote?.priceVersion ?? ''), budget: String(quote?.budgetVersion ?? ''),
    total: model.money(quote?.totalCents), requirement: model.id(requirements?.[0]?.id),
    draftCustomer: model.id(draft?.customerId), revision: draft?.revision || 0, draftTotal: model.money(draft?.totalCents)
  } : null;
  const changes = [];
  if (previous && basis) {
    if (quoteId) {
      if (!quote || !basis.total || !Number(quote.totalCents) || previous.customer !== basis.customer || previous.company !== basis.company)
        changes.push('所选报价已不可用');
      else if (previous.total !== basis.total) changes.push('报价金额从 ¥' + previous.total + ' 变为 ¥' + basis.total);
      else if (previous.price !== basis.price || previous.budget !== basis.budget) changes.push('所选报价版本已更新');
    }
    if (previous.revision !== basis.revision || previous.draftTotal !== basis.draftTotal || previous.draftCustomer !== basis.draftCustomer)
      changes.push(previous.draftCustomer && basis.draftCustomer && previous.draftCustomer !== basis.draftCustomer
        ? '付款草案已不可用' : draftChange(previous.revision, basis.revision));
    if (previous.requirement !== basis.requirement) changes.push('建房需求已更新');
    if (activeRows.length > 1) changes.push('该客户已有多份合同');
    else if (activeRows.length) changes.push(activeRows[0].contract?.status === 'SIGNED' ? '该客户的合同已签约' : '该客户已有待签合同');
  }
  return { activeRows, quote, basis, changes };
}

// 草案没有正式节点编号，重复节点不能只按期次匹配。
const identity = row => (row.stageId || '') + '/' + row.trigger;
function uniqueRows(rows) {
  const map = new Map();
  rows.forEach((row, index) => {
    const id = identity(row);
    map.set(id, map.has(id) ? -1 : index);
  });
  return map;
}

function restoreEdits(base, local, latest) {
  const conflicts = new Set();
  function merge(before, mine, next, labels, prefix = '') {
    const result = { ...next };
    for (const [key, label] of Object.entries(labels)) {
      if (before[key] === mine[key] || next[key] === mine[key]) continue;
      if (before[key] !== next[key]) conflicts.add(prefix + label);
      else result[key] = mine[key];
    }
    return result;
  }
  const form = merge(base, local, latest, { total: '总额', reason: '说明', signedDate: '签约日期' });
  if (base.mode === latest.mode && JSON.stringify(base.rows) === JSON.stringify(latest.rows)) {
    form.mode = local.mode;
    form.rows = local.rows;
  } else {
    const fields = { label: '节点名称', dueDate: '到期日期', afterDelivery: '交付条件', nodeIndex: '工程节点' };
    if (base.mode === local.mode && base.mode === latest.mode) {
      if (local.mode === 'RATIO') fields.ratio = '付款比例';
      else fields.amount = '分期金额';
    } else if (local.mode !== base.mode || local.rows.some((row, i) =>
      row.ratio !== base.rows[i]?.ratio || row.amount !== base.rows[i]?.amount)) conflicts.add('分期方式');
    const keys = rows => rows.map(row => row.key + '/' + row.trigger).join(',');
    if (keys(base.rows) !== keys(local.rows)) conflicts.add('节点顺序或数量');
    form.rows = latest.rows.slice();
    const localRows = new Map(local.rows.map(row => [row.key, row]));
    const original = uniqueRows(base.rows), updated = uniqueRows(latest.rows);
    for (const before of base.rows) {
      const mine = localRows.get(before.key);
      if (!mine || JSON.stringify(mine) === JSON.stringify(before)) continue;
      const id = identity(before), index = updated.get(id);
      if (identity(mine) !== id || original.get(id) === -1 || index == null || index === -1) {
        conflicts.add('付款节点');
        continue;
      }
      form.rows[index] = merge(before, mine, latest.rows[index], fields, '第' + (index + 1) + '期');
    }
  }
  const kept = [];
  if (form.mode !== latest.mode || JSON.stringify(form.rows) !== JSON.stringify(latest.rows)) kept.push('分期');
  if (form.total !== latest.total) kept.push('总额');
  if (form.reason !== latest.reason) kept.push('说明');
  if (form.signedDate !== latest.signedDate) kept.push('签约日期');
  return { form, conflicts: [...conflicts], dirty: !!kept.length, kept };
}

module.exports = { planSources, draftChange, restoreEdits };
