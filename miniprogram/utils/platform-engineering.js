/**
 * 工程全周期纯函数层（阶段 2）：后端英文态→页面中文态映射、日期双形状归一、
 * 分→元文本、汇总派生、脱敏视图适配（record 页 data 形状适配层——wxml 不动）。
 * 后端契约见 api/franchise/engineering.js；离线或失败由页面展示错误态，不回落本地账簿。
 */
const api = require('../api/franchise/engineering');
const http = require('../api/http');
const epochMsOf = require('./epoch-ms').epochMsOf;

/**
 * 凭据类动作集合（M07-T04 批次#36：uploadVoucher 已接基-1 票据真传——ticket→bytes→complete），
 * 保留集合作为「哪些动作带凭据」的口径清单；真实 COS 渠道验收随批次 #40（E4）。
 */
const VOUCHER_ACTIONS = ['prepare', 'start', 'node', 'site', 'node-correct', 'site-correct', 'collect', 'arrival', 'deliver', 'settle', 'material-terms'];

/** 业务日期保留原年月日，JDBC 和归档事件的时间戳按北京时间取日。 */
function dateOf(v) {
  if (Array.isArray(v) && v.length >= 3) return v[0] + '-' + String(v[1]).padStart(2, '0') + '-' + String(v[2]).padStart(2, '0');
  if (typeof v === 'number' || /^\d+$/.test(v)) return /^\d{10}$|^\d{12,13}$/.test(v) ? timestampDate(v) : '';
  // Explicitly zoned timestamps represent instants; unzoned business dates stay local.
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}.*(?:[Zz]|[+-]\d{2}:?\d{2})$/.test(v)) return timestampDate(v);
  return v == null ? null : String(v).slice(0, 10);
}

/** 秒、毫秒时间戳或 ISO 时间 → 'YYYY-MM-DD'，非法值不显示。 */
function timestampDate(v) {
  const ms = /^\d{10}$/.test(v) ? Number(v) * 1000 : epochMsOf(v);
  const date = new Date(ms + 8 * 3600000);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
}

function crewText(value) {
  let names = value;
  if (typeof names === 'string' && names.trim().startsWith('[')) {
    try { names = JSON.parse(names); } catch (_) { return value; }
  }
  return Array.isArray(names) ? names.join('、') : String(names || '');
}

function actorName(...values) {
  return values.map(value => String(value || '').trim())
    .find(name => name && name !== '经办人未留存' && !/^(?:经办人\s*)?\d+$/.test(name)) || '';
}

/** 分→元展示文本（1_150_000_000 段金额一律 cents；null→'—'） */
function centsText(cents) {
  if (cents == null) return '—';
  return '¥ ' + (cents / 100).toLocaleString('en-US');
}

/** 工程状态映射（F2 派生态 → 页面中文态） */
const STATUS_VIEW = {
  PENDING_START: '待开工', IN_PROGRESS: '在建', READY_DELIVER: '待交付', DELIVERED: '已交付', ARCHIVED: '已归档'
};
function statusView(status) { return STATUS_VIEW[status] || status || ''; }
/** 列表过滤条件匹配（projects 页 filter=全部|在建|待交付…） */
function statusMatches(status, filter) {
  if (!filter || filter === '全部') return true;
  return statusView(status) === filter;
}

// 两个首页共用项目状态与顺序；未加载时用占位符，不能误报为零。
function homeStats(cards, available = true, summary) {
  return [
    ['IN_PROGRESS', '在建','active'], ['PENDING_START', '待开工','pending'],
    ['READY_DELIVER', '待交付','delivery'], ['', '全部项目','total']
  ].map(([status, label, key]) => ({
    label, value: !available ? '—' : summary ? summary[key] : status
      ? cards.filter(card => (card.statusKey ?? card.status) === status).length : cards.length,
    filter: status ? label : '全部'
  }));
}

/** 节点状态映射（PENDING/IN_PROGRESS/DONE → 蓝本中文三态） */
const NODE_VIEW = { PENDING: '待开工', IN_PROGRESS: '施工中', DONE: '已完成' };
function nodeStatusView(s) { return NODE_VIEW[s] || s || ''; }

/** Actual start needs its one planned date; later construction ranges may be filled when known. */
function startPlanReady(nodes) {
  const starts = (nodes || []).filter(node => node.milestone === 'start');
  return starts.length === 1 && !!starts[0].start && starts[0].start === starts[0].end;
}

/** 节点视图（含 TOPPING 里程碑标记与日期归一；record 页 nodeRows 形状） */
function activeNode(node) {
  return node.active !== false && node.enabled !== false && !node.cancelled && !node.deleted
    && ['PENDING','IN_PROGRESS','DONE'].includes(node.status);
}
function nodeRows(nodes) {
  return (nodes || []).map(n => ({
    id: String(n.id), active:activeNode(n), nodeIndex: n.nodeIndex, name: n.name,
    start: dateOf(n.startDate), end: dateOf(n.endDate),
    status: nodeStatusView(n.status), milestone: n.milestone === 'TOPPING' ? 'topping' : n.milestone === 'START' ? 'start' : '',
    baselineEnd:dateOf(n.baselineEndDate),deviationDays:n.deviationDays,delayReason:n.delayReason||'',delayOwnerUserId:String(n.delayOwnerUserId||''),delayOwnerName:n.delayOwnerUserId?n.delayOwnerName||'':'',recoveryDate:dateOf(n.recoveryDate),recoveryAction:n.recoveryAction||'',delayHistory:parseJsonList(n.delayHistory),
    pace:n.deviationDays==null?'':n.deviationDays>0?(n.status==='DONE'?'延期完成 ':'延期 ')+n.deviationDays+'天':n.status==='DONE'?(n.deviationDays<0?'提前 '+Math.abs(n.deviationDays)+'天':'按期完成'):'按计划',
    actualStartedAt: dateOf(n.actualStartedAt), baselineStart: dateOf(n.baselineStartDate),
    startPace: n.startDeviationDays == null ? '' : n.startDeviationDays > 0
      ? (n.actualStartedAt ? '晚开 ' : '开始已延后 ') + n.startDeviationDays + ' 天'
      : n.actualStartedAt ? (n.startDeviationDays < 0 ? '提前 ' + Math.abs(n.startDeviationDays) + ' 天开工' : '按期开始') : '',
    completedAt: dateOf(n.completedAt), corrections: n.corrections, reopenHistory: n.reopenHistory
  }));
}

/** 两期收款汇总视图（蓝本 installments 形状：stage/name/expected/confirmed/remaining/due/status/url）。
 * expected/confirmed/remaining 照离线分支口径输出分→元文本（wxml 直接渲染），Text 系键同源不另造实现；
 * url 经可选 urlOf(stage) 注入（settle 汇总复用本函数时不传）。 */
function stagesView(stages, urlOf) {
  // M07-T02：三期映射（SIGN_AFTER 签约后/BASE_DONE 基础完成后/CAP_DONE 封顶后；存量 START/TOPPING 兼容）
  const STAGE_NAME = { SIGN_AFTER: '签约后期款', BASE_DONE: '基础完成后期款', CAP_DONE: '封顶后期款',
    START: '开工款', TOPPING: '封顶款', tail:'交付尾款' };
  const STAGE_URL = { SIGN_AFTER: 'start', BASE_DONE: 'base', CAP_DONE: 'topping', START: 'start', TOPPING: 'topping', tail:'tail' };
  const cents=value=>(typeof value==='number' || typeof value==='string' && /^-?\d+$/.test(value))
    && Number.isSafeInteger(Number(value)) ? Number(value) : null;
  return (stages || []).map(s => {
    const agreement = !s.stageId && s.engineeringAgreement === true;
    const review = agreement && s.engineeringAgreementNeedsReview === true;
    const expectedCents = cents(review ? s.agreementExpectedCents ?? s.expectedCents : s.expectedCents);
    const confirmedCents = review ? null : cents(s.confirmedCents);
    const remainingCents = review ? null : cents(s.remainingCents);
    const expected = centsText(expectedCents), confirmed = centsText(confirmedCents), remaining = centsText(remainingCents);
    const pendingCents = expectedCents == null ? null : Number(s.pendingCents || 0);
    return {
      stage: STAGE_URL[s.stage] || String(s.stage || ''), key: String(s.stage || ''), trigger: s.trigger, waitingForWork: !!s.waitingForWork, stageId: s.stageId && (typeof s.stageId==='string' || Number.isSafeInteger(s.stageId)) ? String(s.stageId) : '', planVersion: s.planVersion,
      name: s.label || STAGE_NAME[s.stage] || s.stage,
      expected, confirmed, remaining, due: dateOf(s.due),
      expectedCents, confirmedCents, remainingCents, agreement, review,
      agreementTermId:agreement && typeof s.agreementTermId==='string' ? s.agreementTermId : '',
      legacyDeliveryPending:agreement ? s.legacyDeliveryPending : undefined,
      pendingCents, pendingText: pendingCents==null ? '—' : (pendingCents / 100).toFixed(2),
      afterDelivery: s.afterDelivery ?? (s.trigger === 'ON_FINISH'),
      expectedText: expected, confirmedText: confirmed, remainingText: remaining,
      settled: !review && expectedCents>0 && confirmedCents>=expectedCents,
      collectible: !review && expectedCents>0 && remainingCents>0,
      status: review ? '待财务核原单' : expectedCents==null ? '—' : expectedCents===0 ? '未约定收款'
        : remainingCents===0 ? '已收齐' : confirmedCents>0 ? '部分收款' : '待财务登记收款',
      url: urlOf ? urlOf(STAGE_URL[s.stage] || String(s.stage || '')) : ''
    };
  });
}

/** 材料计划单汇总视图（到货/付款派生态 → 蓝本中文） */
function cancelledMaterialPlan(plan) {
  return plan.cancelled===true || plan.arrival==='已取消';
}
function projectMaterials(summary, projectId) {
  const outer = summary?.projectId ?? summary?.project_id;
  if (outer != null && String(outer) !== String(projectId ?? '')) return [];
  return Array.isArray(summary?.plans) ? summary.plans : [];
}
function sameProject(row, projectId) {
  const owner = row.projectId ?? row.project_id;
  return !projectId || owner == null || String(owner)===String(projectId);
}
function plansView(summary, projectId = summary?.projectId ?? summary?.project_id) {
  const rows = (summary && summary.plans || []).map(planRow => {
    const lineTotal=(planRow.lines || []).reduce((sum,line)=>sum+Number(line.totalCents||0),0);
    const linePaid=(planRow.lines || []).reduce((sum,line)=>sum+Number(line.paidCents||0),0);
    // 旧计划合计仅回退到可唯一归属的原单。其他行只有占位记录时，不影响这笔；
    // 多笔有效行、其他行有金额（即使是外工程/取消）时，不能把计划合计猜给某个原单。
    const lines = planRow.lines || [];
    const active = lines.filter(row => sameProject(row, projectId) && !row.cancelled && row.materialReviewPending!==true);
    const moneyKeys = ['totalCents','paidCents','remainingCents'];
    const candidate = !cancelledMaterialPlan(planRow) && sameProject(planRow, projectId) && active.length===1
      && lines.every(row => row===active[0] || moneyKeys.every(key => row[key]==null || Number(row[key])===0)) ? active[0] : null;
    const amountReviewPending = !!candidate && moneyKeys.some(key => candidate[key]==null && planRow[key]!=null)
      && moneyKeys.some(key => candidate[key]!=null && planRow[key]!=null && Number(candidate[key])!==Number(planRow[key]));
    const fallback = amountReviewPending ? null : candidate;
    const lineRemaining=(planRow.lines || []).reduce((sum,line)=>sum+Number(line.remainingCents||0),0);
    return {
    id: String(planRow.materialPlanId), projectId: planRow.projectId ?? planRow.project_id,
    nodeId: String(planRow.nodeId || (planRow.lines || [])[0]?.nodeId || ''), due: '',
    usageAreasText: Array.isArray(planRow.usageAreas) ? planRow.usageAreas.join('、') : '',
    // R2 P1-3：供应事项 id（行级 lines[].supplyId 聚合——arrival 提交路径 /supplies/{supplyId}/arrival）
    supplyId: (planRow.lines || []).map(l => l.supplyId).filter(Boolean)[0] || null,
    arrival: planRow.arrival, cancelled:cancelledMaterialPlan(planRow), payment: paymentText(planRow),
    materialReviewCount: (planRow.lines || []).filter(l=>l.materialReviewPending===true).length,
    known: (planRow.lines || []).filter(l => !l.cancelled).every(l => l.totalCents > 0), complete: planRow.arrival === '已验收齐全',
    total: planRow.totalCents ?? lineTotal, paid: planRow.paidCents ?? linePaid,
    remaining: planRow.remainingCents ?? lineRemaining,
    amountReviewPending,
    totalText: centsText(amountReviewPending ? null : planRow.totalCents ?? lineTotal),
    paidText: centsText(amountReviewPending ? null : planRow.paidCents ?? linePaid),
    remainingText: centsText(amountReviewPending ? null : planRow.remainingCents ?? lineRemaining),
    lines: (planRow.lines || []).map(l => ({
      id: String(l.materialId), projectId: l.projectId ?? l.project_id, name: l.name, spec: l.spec || '', unit: l.unit,
      remainingQty: l.remaining,
      ordinaryArrivalLimit:l.ordinaryArrivalLimit ?? l.remaining,
      quantity: l.quantity, received: l.received, remaining: l.remaining,
      totalCents:Number(l.totalCents ?? (l===fallback ? planRow.totalCents : null) ?? 0),
      paidCents:Number(l.paidCents ?? (l===fallback ? planRow.paidCents : null) ?? 0),
      remainingAmountCents:l.remainingCents ?? (l===fallback ? planRow.remainingCents : undefined),
      requiredDate: dateOf(l.requiredDate), cancelled: !!l.cancelled,
      supplyId: l.supplyId ? String(l.supplyId) : '',
      termsVersion:l.termsVersion || '', materialState: l.materialState, termsMissing: l.termsMissing, termsLocked: l.termsLocked,
      termsReviewPending: l.termsReviewPending === true,
      materialReviewPending: typeof l.materialReviewPending==='boolean' ? l.materialReviewPending : null,
      returnReviewPending: (l.movements || []).some(m=>m.kind==='RETURN' && m.settlementStatus==='PENDING_SETTLE'
        && m.financeSettlementStatus!=='SETTLED'),
      expectedArrivalDate: dateOf(l.expectedArrivalDate),
      supplier: l.supplier || '', paymentStatus: l.paymentStatus || '',
      payableId: l.payableId ? String(l.payableId) : '',
      receipts: l.receipts || [],
      qualityPending: l.qualityPending ?? (l.receipts || []).some(row=>row.qualified===false),
      pendingReshipCount: Array.isArray(l.pendingReships) ? l.pendingReships.length : null,
      // 对照版按仍有效的付款事实锁定，退款净额为零不解锁；缺投影时关闭编辑。
      locked: !!l.cancelled || l.termsLocked !== false,
      termsEditable: l.termsLocked === false && !l.cancelled && !!l.supplyId
    }))
    };
  });
  return rows;
}
function paymentText(planRow) {
  if ((planRow.lines || []).some(line => line.materialReviewPending === true)) return '材料取消待核';
  if ((planRow.lines || []).some(line => !line.cancelled && line.termsReviewPending === true)) return '待财务重新确认采购金额';
  if (planRow.totalCents == null || planRow.totalCents === 0) return '待记录采购金额';
  const paid = planRow.paidCents || 0, total = planRow.totalCents;
  return paid >= total ? '已付清' : paid > 0 ? '部分已付' : '待付款';
}

function settleView(view) {
  const review = Array.isArray(view.expenseReviewRows) ? view.expenseReviewRows : [];
  return {
    hasPayables: [view.materialsTotalCents, view.materialsPaidCents, view.materialsRemainingCents,
      view.expensesTotalCents, view.expensesPaidCents, view.expensesRemainingCents].some(value => value != null),
    expenseReview: review.map(r => ({
      id: r.expenseId, name: r.name, revised: centsText(r.revisedCents), booked: centsText(r.bookedCents),
      paid: centsText(r.netPaidCents), above: r.netAboveRevisedCents > 0 ? centsText(r.netAboveRevisedCents) : ''
    })),
    materialsTotal: view.materialsTotalCents || 0, materialsPaid: view.materialsPaidCents || 0,
    materialsRemaining: view.materialsRemainingCents || 0, materialsNote: view.materialsNote || '',
    expensesTotal: view.expensesTotalCents || 0, expensesPaid: view.expensesPaidCents || 0,
    expensesRemaining: view.expensesRemainingCents || 0,
    materialsTotalText: centsText(view.materialsTotalCents), materialsPaidText: centsText(view.materialsPaidCents),
    materialsRemainingText: centsText(view.materialsRemainingCents),
    expensesTotalText: centsText(view.expensesTotalCents), expensesPaidText: centsText(view.expensesPaidCents),
    expensesRemainingText: centsText(view.expensesRemainingCents),
    expensesNote: view.expensesNote || '', installments: stagesView(view.collectionStages)
  };
}

function nodeFunds(rows,projectId) {
  const totals=fundsSummary(rows,[],projectId,true);
  return {...totals,known:rows.every(r=>r.known),plannedText:totals.payableText,
    committedText:totals.payableText,expenses:[]};
}
function fundsSummary(plans, installments, projectId, includeLegacy = false) {
  const inProject = row => sameProject(row, projectId);
  // 已付与原应付是原单事实。取消、重核价和待退料只影响扣除待核后的余额，不抹去历史付款。
  const payableAmounts = new Map(), pending = new Map(), holds = new Set(), unknown = new Set();
  for (const plan of plans.filter(inProject)) for (const line of plan.lines.filter(inProject)) {
    const payableId = String(line.payableId || (includeLegacy && !line.cancelled && line.totalCents ? 'legacy:'+plan.id+':'+line.id : ''));
    const identity = payableId || 'line:'+line.id;
    if (line.materialReviewPending === true) {
      pending.set(identity,line);
      holds.delete(identity);
    } else if ((line.cancelled || cancelledMaterialPlan(plan)) && line.materialReviewPending !== false) {
      // 旧端没有核对标志时，不把撤销的历史计划推断成有效应付。
      if (line.payableId) unknown.add(payableId);
      continue;
    } else if ((line.termsReviewPending || line.returnReviewPending) && !pending.has(identity)) {
      holds.add(identity);
    }
    const totalCents = Number(line.totalCents ?? 0), paidCents = Number(line.paidCents ?? 0);
    if (!payableId) continue;
    const remainingCents=Number(line.remainingCents ?? line.remainingAmountCents
      ?? Math.max(0, totalCents - paidCents));
    const signature=[totalCents,paidCents,remainingCents].join(':');
    if (!payableAmounts.has(payableId)) payableAmounts.set(payableId, new Map());
    const amounts=payableAmounts.get(payableId);
    if (!amounts.has(signature)) amounts.set(signature,{totalCents,paidCents,remainingCents});
  }
  const projectedPayables=[...payableAmounts].flatMap(([id,amounts])=>
    [...amounts.values()].map(row=>({...row,held:pending.has(id)||holds.has(id)})));
  const reviewText = fn => {
    const values=[...pending.values()].map(fn).map(Number);
    const total=values.reduce((n,amount)=>n+amount,0);
    return values.every(Number.isSafeInteger)&&Number.isSafeInteger(total)?centsText(total):'—';
  };
  const sum=key=>{
    if (!installments.length || !installments.every(row=>Number.isSafeInteger(row[key]))) return null;
    const total=installments.reduce((n,row)=>n+row[key],0);
    return Number.isSafeInteger(total) ? total : null;
  };
  const confirmedCents=sum('confirmedCents'), pendingCents=sum('pendingCents'), remainingCents=sum('remainingCents');
  const amountReviewPending = plans.some(plan => inProject(plan) && plan.amountReviewPending===true);
  const payableCents = amountReviewPending ? null : projectedPayables.reduce((total, payable) => total + payable.totalCents, 0);
  const paidCents = amountReviewPending ? null : projectedPayables.reduce((total, payable) => total + payable.paidCents, 0);
  const remainingAmountCents = amountReviewPending ? null
    : projectedPayables.reduce((total, payable) => total + (payable.held ? 0 : Math.max(0, payable.remainingCents)), 0);
  return {
    payableCents, paidCents, amountReviewPending,
    materialReviewCount:pending.size, termsReviewCount:holds.size, unknownReviewCount:unknown.size,
    materialReviewText:reviewText(line=>line.remainingCents ?? line.remainingAmountCents),
    reviewPaidText:reviewText(line=>line.paidCents),
    remainingAmountCents,
    payableText: centsText(payableCents),
    paidText: centsText(paidCents),
    remainingText: centsText(remainingAmountCents),
    agreement:installments.some(row=>row.agreement), reviewCount:installments.filter(row=>row.review).length,
    receivedCents:sum('expectedCents'), confirmedCents, pendingCents, remainingCents,
    netText:centsText(confirmedCents), pendingText:centsText(pendingCents), balanceText:centsText(remainingCents)
  };
}

const toppingReview = '封顶款未核清，请财务核对原单后再撤回';
const toppingPaid = '已登记封顶款，不能撤回主体封顶';
function toppingMessage(reason) {
  return reason === toppingReview || reason === toppingPaid ? reason : '';
}

// A retained collection is not proof of a live balance. Use a scoped server hint only to offer the action;
// the command always reads the original financial evidence again under the project lock.
function toppingReopenReason(collections, project, node, opts) {
  if (node.milestone !== 'topping' || !(collections?.records || []).some(c => ['CAP_DONE','TOPPING'].includes(c.stage))) return '';
  const hint = collections.toppingReopen;
  if (collections.receivableView !== 'verified-v1' || !hint || !opts.userId || !opts.postId ||
      hint.projectId !== project.id || hint.nodeId !== node.id ||
      hint.userId !== String(opts.userId) || hint.postId !== String(opts.postId)) return toppingReview;
  return hint.cleared === true && hint.reason === '' ? '' : toppingMessage(hint.reason) || toppingReview;
}

/** 后端错误文案（1_115 段十码 → 展示短句；未识别透传 msg） */
function errorText(err, action) {
  const code = err && err.code;
  const map = {
    1115000000: '当前身份无权办理本工程操作',
    1115000002: '施工计划不合法，请核对原节点及起止日期',
    1115000003: '节点操作前置不满足（撤回/更正条件）',
    1115000004: '材料操作不合法（调整越界或已付款锁定）',
    1115000005: '收货流水号已登记',
    1115000006: '本次金额超过本期尚未登记的应收金额',
    1115000007: '资金或材料门禁未满足',
    1115000008: '同名项目已存在',
    1115000009: '尾段顺序不正确（交付→结算→归档）',
    1115000010: '负责人不在岗，请重新选择',
    1115000013: '施工计划已更新，请核对最新节点后再保存'
  };
  if (Number(code) === 1115000003 && action === 'node-reopen') {
    return toppingMessage(err.msg || err.message) || map[code];
  }
  if (Number(code) === 1115000004) {
    const reason = String(err.msg || err.message || '').trim();
    if (reason && reason !== map[code]) return reason;
    if (action === 'arrival') return '本次到货超过剩余可收数量，请刷新后核对收货记录';
  }
  if (map[code]) return map[code];
  return (err && (err.msg || err.message)) || '操作失败，请稍后重试'; // api/http reject 形状 {code,message}（platform-crm 同款兜底）
}

/** API 态可用性：已登录平台身份（阶段 1.5 同款 http.token() 分流；无 token 走本地演示态） */
function online() { return !!http.token(); }

/** 详情聚合 → record 页 p 形状适配（脱敏字段缺省=不展示；completion 留痕/文档/尾段全量映射） */
function projectView(detail) {
  const closure = detail.closure || {};
  const nodes = nodeRows(detail.nodes);
  return {
    id: String(detail.id), projectId: String(detail.id),
    name: detail.name, customer: detail.customer || '', city: detail.city || '',
    phone: detail.phone || '', area: detail.area, floors: detail.floors,
    sourceType: detail.sourceType, parentProjectId: detail.parentProjectId==null?'':String(detail.parentProjectId), drawingVersion: detail.drawingVersion || '',
    managerId: detail.managerUserId, manager: detail.managerName || (detail.managerUserId ? '已指派工程人员' : '待指派'),
    archived: detail.status === 'ARCHIVED' || !!closure.archivedAt, delivery: closure.deliveredAt ? {
      date: dateOf(closure.deliveredAt), recipient: closure.recipient || '', note: closure.deliverNote || '',
      // M09-T02 批次#37：签收凭据真实可读——交付/业主签收 assetId（授权查看数据源）
      fileAssetId: closure.fileAssetId || null, ownerAssetId: closure.ownerAssetId || null
    } : null,
    settlement: closure.settledAt ? { date: dateOf(closure.settledAt), note: closure.settleNote || '', assetId: closure.settleAssetId || null } : null,
    contractTotal: detail.contractTotalCents != null ? detail.contractTotalCents / 100 : 0,
    recordFlow: {
      version: 1,
      contract: detail.contractTotalCents ? {
        total: detail.contractTotalCents, first: detail.firstCents,
        version: detail.contractVersion || 1, date: dateOf(detail.contractDate)
      } : null,
      prepared: detail.preparedAt ? { note: detail.preparedNote || '', workers: crewText(detail.preparedWorkers) } : null
    },
    actualStart: detail.actualStartAt ? { date: dateOf(detail.actualStartAt) } : null,
    plan: { version: 0, nodes: nodes.map(n => ({ ...n, id: n.id, start: n.start || '', end: n.end || '' })) },
    documents: (detail.documents || []).map(d => {
      let ref = {};
      try { const parsed = typeof d.fileRef === 'string' ? JSON.parse(d.fileRef) : d.fileRef; if (parsed && typeof parsed === 'object') ref = parsed; } catch (error) { /* 历史文本没有可授权字节。 */ }
      return {name:d.name, file:{name:ref.name || d.name, ...(ref.text ? {text:String(ref.text)} : {}), ...(ref.assetId ? {assetId:String(ref.assetId)} : {}),
        ...(ref.commissionId && ref.dispatchSeq && ref.slot ? {commissionId:String(ref.commissionId),dispatchSeq:Number(ref.dispatchSeq),slot:ref.slot} : {})}, date:''};
    }).concat(detail.contractAssetId ? [{name:'工程合同附件',file:{name:'工程合同附件',assetId:String(detail.contractAssetId)},date:dateOf(detail.contractDate)}] : []),
    status: statusView(detail.status), statusRaw: detail.status,
    stageText: statusView(detail.status)
  };
}

module.exports = {
  api, online, dateOf, timestampDate, actorName, centsText, statusView, statusMatches, homeStats, nodeRows, activeNode, nodeStatusView,
  stagesView, plansView, cancelledMaterialPlan, projectMaterials, settleView, errorText, projectView,
  uploadVoucher, loadProject, loadFollowups, followupRows, pageData, recordView, perform, listCards, VOUCHER_ACTIONS, threeStageSumError, startPlanReady, fundsSummary,
  idemFingerprint, materialPlanPayload, materialLineIssue, emptyArrival, lookupTermsReceipt
};

// ===================== 在线编排（record/projects/home 页 API 态；wx 依赖仅限上传 helper） =====================

/**
 * 凭据上传（基-1 票据链：ticket→字节→complete）。
 * M07-T04 批次#36：委托 api.uploadVoucher（基-1 票据真传——sha 幂等可重试；
 * 未 complete 的票据不产生有效资产引用，取消/超时不落业务记录）。
 */
function uploadVoucher(filePath, assetType, options) {
  return api.uploadVoucher(filePath, assetType, options);
}

async function loadFollowups(id) {
  try {
    const rows = await api.collections.followups(id);
    return Array.isArray(rows) && rows.every(row => row && typeof row.kind === 'string') ? rows : null;
  } catch (error) {
    if (error?.silent || error?.postInvalid || [401,403,404,1115000000].includes(Number(error?.code ?? error?.statusCode))) throw error;
    return null;
  }
}

function followupRows(followups, installments) {
  return {
    dunning: followups.filter(f => f.kind === 'COLLECTION').map(f => ({
      id: String(f.id == null ? '' : f.id), stage: String(f.stage || ''), label: installments.find(i=>i.key===f.stage)?.name || f.stage || '',
      date: timestampDate(f.createTime), // createTime 毫秒数字主形态（数字调 slice 曾整页崩）
      promiseDate: dateOf(f.promiseDate), note: f.note || ''
    })).reverse(),
    materialFollowups: followups.filter(f => f.kind === 'MATERIAL').map(f => ({
      id: String(f.id == null ? '' : f.id), planId: String(f.materialPlanId || ''), date: timestampDate(f.createTime),
      promiseDate: dateOf(f.promiseDate), note: f.note || ''
    })).reverse()
  };
}

async function loadProject(id, withSettlement = true, view = '') {
  // Only the dedicated photo/record entry skips financial and materials reads.
  // Node completion and reopening still require the original gate data.
  const siteOnly = view === 'site-record';
  const needsHistory = !view || view === 'collection' || view === 'material';
  const history = needsHistory ? loadFollowups(id) : [];
  const [detail, collections, materials, settle, followups] = await Promise.all([
    api.projects.get(id), siteOnly ? {} : api.collections.page(id), siteOnly ? {} : api.materials.summary(id),
    withSettlement ? api.closure.settleSummary(id) : {}, history
  ]);
  return { detail, collections, materials, settle, siteOnly,
    followupsUnavailable: !Array.isArray(followups), followups: Array.isArray(followups) ? followups : [] };
}

/** record 页 data 增量（p 形状适配+两期/计划单/结算/催办/收款列表；脱敏字段缺省即不展示） */
function pageData(bundle) {
  const d = bundle.detail, c = bundle.collections || {};
  const p = projectView(d);
  const installments = stagesView(c.stages).map(row=>{
    if (!c.oldReceivableView || row.stageId || !(row.expectedCents>0)) return row;
    // Retain original agreement for planning and pre-existing action guards, but not raw receipt amounts.
    return {...row,oldReceivableView:true,status:'暂缺核实口径',confirmed:'—',remaining:'—',
      confirmedText:'—',remainingText:'—',confirmedCents:null,remainingCents:null};
  });
  p.collections = (c.records || []).map(r => ({
    id: String(r.id), receiptStage: (r.stage || 'START').toLowerCase(),
    purpose: r.purpose || '', cents: r.amountCents || 0, date: dateOf(r.occurredAt),
    method: r.method || '', transactionNo: r.transactionNo || '', transaction: r.transactionNo || '', registrar: '',
    fileAssetId: r.fileAssetId || null, // R1 P1-5：授权查看数据源（downloadTicket→预览）
    amountText: centsText(r.amountCents), status: '', url: '' // wxml 行消费键（后端登记记录无中文状态流/原记录页跳转）
  }));
  return {
    p, installments, oldReceivableView:installments.some(row=>row.oldReceivableView),
    plans: plansView({...bundle.materials, plans: projectMaterials(bundle.materials, d.id)}, d.id),
    settle: settleView(bundle.settle || {}),
    ...followupRows(bundle.followups || [], installments)
  };
}

/** 元字符串→数字（表单金额字段转换；空/非法 throw） */
function yuan(form, key, label) {
  const raw = String(form[key] == null ? '' : form[key]).trim();
  const v = Number(raw);
  if (!raw || !Number.isFinite(v) || v <= 0) throw { code: 0, msg: (label || key) + '须为有效金额' };
  return v;
}

/** prepare 三期 Σ 前端校验（签约后>0；基础完成后/封顶后≥0；Σ=总额）——纯函数可测；null=通过。
 * 金额口径与后端对齐：字符串精确转分（最多两位小数，拒 1.005/2.001 类值——后端 longValueExact 会拒，
 * Math.round(v*100) 浮点口径会误放），不走 Number 浮点乘法。 */
function threeStageSumError(f) {
  const stageCents = (key, allowEmpty) => {
    const raw = String(f[key] == null ? '' : f[key]).trim();
    if (!raw) return allowEmpty ? 0 : NaN;
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN;
    const [yuan, frac = ''] = raw.split('.');
    return Number(yuan) * 100 + Number(((frac + '00').slice(0, 2)) || '0');
  };
  const totalCents = stageCents('total', false), signAfterCents = stageCents('signAfter', false);
  const baseDoneCents = stageCents('baseDone', true), capDoneCents = stageCents('capDone', true);
  if (!Number.isFinite(totalCents) || totalCents <= 0) return { code: 0, msg: '合同总额须为大于 0 的有效金额（最多两位小数）' };
  if (!Number.isFinite(signAfterCents) || signAfterCents <= 0) return { code: 0, msg: '签约后金额须为大于 0 的有效金额（最多两位小数）' };
  if (!Number.isFinite(baseDoneCents) || !Number.isFinite(capDoneCents)) return { code: 0, msg: '基础完成后/封顶后金额须为不小于 0 的数字（未约定填 0，最多两位小数）' };
  const sum = signAfterCents + baseDoneCents + capDoneCents;
  if (sum !== totalCents) {
    const gap = (Math.abs(totalCents - sum) / 100).toFixed(2);
    return { code: 0, msg: '三期金额之和须等于合同总额（当前差 ' + gap + ' 元）' };
  }
  return null;
}

/**
 * 幂等命令指纹（Codex R4-R6）：同目标同内容=同一命令（失败重试复用键）；改用户输入=新命令。
 * 按 action 投影实际提交字段——排除服务端回流/展示字段（supplyOptions/supplyLabel/行余量统计），
 * 但保留行内用户输入：material-adjust 的 {id,adjust}、material-plan 的提交行、plan 的节点输入。
 * 纯函数导出供 verify-idem-fingerprint.cjs 行为级验证（响应丢失→刷新回流变化→同内容重试指纹必须稳定）。
 */
function idemFingerprint(action, form) {
  if (action === 'material-plan') return JSON.stringify(materialPlanPayload(form || {}));
  if (action === 'node-start') return JSON.stringify([form?.nodeStartDate]);
  if (action === 'deliver') return JSON.stringify([form?.date, form?.recipient, form?.note, form?.file?.path]);
  if (action === 'settle') return JSON.stringify([form?.date, form?.note, form?.file?.path]);
  if (action === 'archive') return '{}';
  const FP_LINES = {
    'material-adjust': l => ({ id: l.id, adjust: l.adjust }),
    'material-terms': l => ({ id: l.id, supplyId: l.supplyId, termsVersion:l.termsVersion, quantity:l.quantity, supplier: l.supplier, unitPrice: l.unitPrice, freight: l.freight, expectedArrivalDate: l.expectedArrivalDate })
  };
  const FP_NODES = n => ({ nodeIndex: n.nodeIndex ?? n.index, name: n.name, startDate: n.start, endDate: n.end });
  return JSON.stringify(form || {}, (k, v) => {
    if (k === 'supplyOptions' || k === 'supplyLabel') return undefined; // 展示选项/标签（服务端回流）
    if (k === 'lines') {
      const project = FP_LINES[action];
      if (!project) return undefined; // 其余 action 的 lines 为服务端回流行（余量统计）——不入指纹
       return { rows: (v || []).map(project).filter(r => r.id != null || r.adjust != null) };
    }
    // 计划表仅 plan 动作入指纹（内部键改名 ns——避免 replacer 对返回值内同名键递归命中自身死循环）
    if (k === 'nodes') return (action === 'plan' || action === 'prepare') ? { ns: (v || []).map(FP_NODES) } : undefined;
    return v;
  });
}

function emptyArrival(date) {
  return { actual:'', batchExpected:'', quality:'合格', transaction:'', note:'', file:null, date, supplyReview:'' };
}

function materialLineIssue(lines = []) {
  for (const [index, row] of lines.entries()) {
    const name = String(row.name ?? '').trim(), unit = String(row.unit ?? '').trim();
    const quantity = String(row.quantity ?? '').trim();
    if (!name && !quantity && !String(row.spec ?? '').trim() && !row.customUnit && (!unit || unit === '包')) continue;
    const reason = !name ? '请填写材料名称' : !unit || [...unit].length > 16 ? '请填写16字以内的单位'
      : !/^\d+(?:\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0 || Number(quantity) > 10000000
        ? '请填写大于0且不超过10000000的数量，最多三位小数' : '';
    if (reason) return { index, message: '第' + (index + 1) + '行：' + reason };
  }
  return null;
}

function materialPlanPayload(form, node) {
  const issue = materialLineIssue(form.lines);
  if (issue) throw Error(issue.message);
  const lines = (form.lines || []).filter(line => String(line.name || '').trim());
  const usageAreas = [...new Set([...(form.usageAreas || []), form.customUsageArea]
    .map(area => String(area || '').trim()).filter(Boolean))];
  return {
    nodeId: form.nodeId || node?.id, due: form.due, note: String(form.note || '').trim(),
    lines: lines.map(line => ({ name: line.name, spec: line.spec || '', unit: String(line.unit || '').trim(), quantity: Number(line.quantity) })),
    ...(usageAreas.length ? { usageAreas } : {})
  };
}

function materialIdentity() {
  const current = http.sessionGuard(), post = http.currentPostId(), tenant = http.tenantId(), token = http.token();
  return () => {
    if (!current() || http.currentPostId() !== post || http.tenantId() !== tenant || http.token() !== token)
      throw { code: 0, msg: '身份已切换，请切回原岗位核对采购记录后重试' };
  };
}

// 只在当前项目、计划、身份和操作的页内批次复用。回执未知不能用新键覆盖原请求。
// A lost response must never turn into a fresh purchase after onShow refreshes the supply version.
// The read-only route accepts only the original immutable command and its scoped operation key.
async function lookupTermsReceipt(journal, alive = materialIdentity()) {
  const pending = journal && Array.from(journal).find(([,row])=>row.unknown);
  if (!pending) throw {code:0,msg:'未找到待核回执，请核对原应付'};
  const [id,row] = pending;
  alive();
  const receipt = await api.materials.termsReceipt(id,row.body,row.key);
  alive();
  if (String(receipt?.supplyId)!==id || typeof receipt.recorded!=='boolean' || journal.get(id)!==row)
    throw {code:0,msg:'原单回执待核，请稍后重试'};
  row.unknown=false;
  if (!receipt.recorded) throw {code:0,msg:'未查到原回执，请核对数量和原应付，再主动保存'};
  Object.assign(row,{receipt,saved:true});
  return {verifiedReceipt:true,supplyId:id};
}

async function materialRow(journal, id, key, body, send, alive) {
  alive();
  const previous = journal?.get(id);
  if (previous?.saved) return previous.receipt;
  const fp = JSON.stringify(body);
  if (previous?.unknown && previous.fp !== fp)
    throw {code:0,msg:'上次回执未确认，请恢复原行内容重试或核对原单'};
  const row = {key:previous?.fp === fp ? previous.key : key, fp, body:Object.freeze({...body}), unknown:true};
  journal?.set(id,row);
  try {
    const receipt = await send(row.key);
    if (receipt == null || receipt === false) throw Error('原单回执缺失，请重试核对');
    Object.assign(row,{receipt,saved:true,unknown:false});
    alive();
    return receipt;
  } catch (err) {
    const code = Number(err?.code);
    if (code > 0 && (code < 500 || code >= 600)) row.unknown = false;
    throw err;
  }
}

/**
 * 工程记录操作映射。
 * key 为调用方一次性 Idempotency-Key（重试同一动作复用）；返回 Promise；错误抛 {code,msg} 由页面 errorText 展示。
 */
async function perform(action, id, form, node, key, batchExpected, journal) {
  const f = form || {};
  // M07-T02：prepare 三期 Σ 校验（金额填错即时报差额）——批次#36 凭据门禁已摘（真传通道开放）
  if (action === 'prepare') { const sumErr = threeStageSumError(f); if (sumErr) throw sumErr; }
  const dateStr = f.date || null;
  switch (action) {
    case 'prepare': {
      // M07-T02：三期约定（签约后>0；基础完成后/封顶后≥0 允许 0=未约定，未填默认 0；
      // Σ须=总额，后端并与统一合同对齐校验）——R1 P2-8：0 值不被 yuan() 的 >0 校验拒绝
      const stageAmount = (label) => {
        const raw = String(f[label] == null ? '' : f[label]).trim();
        if (!raw) return 0;
        const v = Number(raw);
        if (!Number.isFinite(v) || v < 0) throw { code: 0, msg: label + '金额须为不小于 0 的数字' };
        return v;
      };
      return api.plan.prepare(id, {
        total: yuan(f, 'total', '合同总额'),
        signAfter: yuan(f, 'signAfter', '签约后'),
        baseDone: stageAmount('baseDone'),
        capDone: stageAmount('capDone'),
        contractAssetId: await uploadVoucher(f.file && f.file.path, 'ENG_DRAWING'),
        note: f.note, // 历史三期没有班组输入框，不提交隐藏的旧值。
        ...(f.constructionPlanToken != null ? {expectedPlanToken: f.constructionPlanToken} : {}),
        nodes: (f.nodes || []).map(n => ({nodeIndex:Number(n.nodeIndex ?? n.index),name:n.name,startDate:dateOf(n.start),endDate:dateOf(n.end)}))
      }, key);
    }
    case 'delay':
      if(!f.delayOwnerUserId)throw Error('请选择处理责任人');
      if(node?.status!=='已完成'&&!f.recoveryDate)throw Error('请选择预计完成日期');
      return api.progress.save(id,node.id,{reason:f.delayReason,ownerUserId:f.delayOwnerUserId,recoveryDate:node.status==='已完成'?null:f.recoveryDate,action:f.recoveryAction},key);
    case 'camera-save':
      return api.cameras.save(id,{cameraId:f.cameraId||null,name:f.cameraName,location:f.cameraLocation,url:f.cameraUrl||'',enabled:f.cameraEnabled!==false},key);
    case 'start':
      return api.plan.start(id, { date: dateStr, note: f.note || '',
        fileAssetId: await uploadVoucher(f.file && f.file.path, 'ENG_DRAWING') }, key);
    case 'node-start':
      if (!f.nodeStartDate) throw new Error('请选择节点实际开始日期');
      return api.plan.startNode(id, node.id, f.nodeStartDate, key);
    case 'node': {
      const files = f.files && f.files.length ? f.files : f.file ? [f.file] : [];
      if (!files.length || files.length > 9) throw new Error('请选择1至9份现场验收凭据');
      const assetIds = [];
      for (const file of files) assetIds.push(await uploadVoucher(file.path, 'ENG_SITE_PHOTO', { nodeEvidence: true }));
      return api.plan.complete(id, node.id, {
        date: dateStr, note: f.note, fileAssetIds: assetIds
      }, key);
    }
    case 'node-reopen':
      return api.plan.reopen(id, node.id, f.nodeReason || f.reason, key);
    case 'node-correct': {
      const completedAt = f.nodeDate || dateStr, reason = String(f.nodeReason || f.reason || '').trim();
      if (!completedAt || !reason) throw new Error('请填写完成日期和更正原因');
      const body = { completedAt, reason }, note = String(f.nodeNote || f.note || '').trim();
      if (note) body.note = note;
      const file = f.nodeFile || f.file;
      if (f.nodeRecordId || f.nodeReplaceAssetId || file) {
        if (!f.nodeRecordId || !f.nodeReplaceAssetId || !file || !file.path) throw new Error('请选择要替换的原凭据和新凭据');
        body.replacementRecordId = String(f.nodeRecordId);
        body.replaceFileAssetId = String(f.nodeReplaceAssetId);
        body.fileAssetId = await uploadVoucher(file.path, 'ENG_SITE_PHOTO', { nodeEvidence: true });
      }
      return api.plan.correct(id, node.id, body, key);
    }
    case 'site': {
      const files = f.files && f.files.length ? f.files : f.file ? [f.file] : [];
      const assetIds = [];
      for (const file of files) assetIds.push(await uploadVoucher(file.path, 'ENG_SITE_PHOTO'));
      return api.site.create(id, node.id, f.note, assetIds, dateStr, key);
    }
    case 'site-correct':
      return api.site.correct(f.siteId || f.recordId, f.siteNote || f.note,
        f.siteFile ? [await uploadVoucher(f.siteFile.path, 'ENG_SITE_PHOTO')] : [],
        f.siteReason || f.reason, key);
    case 'collect':
      if (!f.stage) throw new Error('请选择付款节点');
      return api.collections.register(id, {
        stage: ({start:'SIGN_AFTER',base:'BASE_DONE',topping:'CAP_DONE'})[f.stage] || f.stage,
        amount: yuan(f, 'amount', '收款金额'),
        ...(f.stageId?{stageId:f.stageId,planVersion:f.planVersion}:{}),
        transactionNo: String(f.transaction || '').trim(), occurredAt: dateStr,
        // R2 P1-2：收款凭据走 FIN_VOUCHER 通道（finance 岗在 FIN 白名单内；ENG 类通道签票即 403）
        fileAssetId: await uploadVoucher(f.file && f.file.path, 'FIN_VOUCHER')
      }, key);
    case 'dunning':
      if (!f.stage) throw new Error('请选择付款节点');
      return api.collections.dunning(id, ({start:'SIGN_AFTER',base:'BASE_DONE',topping:'CAP_DONE'})[f.stage] || f.stage,
        f.promiseDate || null, String(f.note || '').trim(), key);
    case 'material-plan':
      return api.materials.submit(id, materialPlanPayload(f, node), key);
    case 'material-terms': {
      const requireAlive = materialIdentity();
      if (journal && Array.from(journal.values()).some(row=>row.unknown))
        return lookupTermsReceipt(journal,requireAlive);
      const rows = (f.lines || []).filter((l,index) => {
        if (journal?.get(String(l.supplyId))?.saved || l.cancelled || l.locked || l.termsLocked) return false;
        const typed = String(l.unitPrice ?? '').trim();
        if (l.reviewQuantity && typed) throw {code:0,msg:'第'+(index+1)+'行数量或采购条款已变化，请复核后再保存'};
        const supplier = String(l.supplier || '').trim();
        const edited = supplier !== (l.initialSupplier || '') || String(l.freight ?? '').trim()
          || (l.expectedArrivalDate || '') !== (l.initialArrivalDate || '');
        if ((typed || edited) && (!typed || !supplier))
          throw {code:0,msg:'第'+(index+1)+'行：请补齐'+(!supplier?'供应方':'实际单价')};
        return !!typed;
      });
      if (!rows.length) throw { code: 0, msg: '请填写至少一项实际采购金额' };
      if (!f.file || !f.file.path) throw { code: 0, msg: '请选择真实采购凭据' };
      // 在任何写请求前校验整批；部分成功后用同一行幂等键重放，不重复创建应付。
      const commands = rows.map(l => {
        const supplier = String(l.supplier || '').trim(), raw = String(l.freight == null || l.freight === '' ? '0' : l.freight).trim();
        if (!l.supplyId || !supplier || !/^\d+(\.\d{1,2})?$/.test(String(l.unitPrice).trim()) || !/^\d+(\.\d{1,2})?$/.test(raw))
          throw { code: 0, msg: '请填写实际供应方和有效采购金额（最多两位小数）' };
        return { supplyId: String(l.supplyId), supplier, unitPrice: yuan(l, 'unitPrice', '单价'), freight: Number(raw),
          promiseDate: l.expectedArrivalDate || null,
          ...(l.termsVersion?{termsVersion:l.termsVersion,expectedQuantity:l.quantity}:{}) };
      });
      requireAlive();
      const assetId = await uploadVoucher(f.file.path, 'FIN_VOUCHER');
      requireAlive();
      const basis = JSON.stringify({ assetId: String(assetId), name: f.file.name || '采购凭据' });
      const results = [];
      for (const c of commands) {
        // 页面回包守卫无法阻止后续循环使用新岗位发送；每次 await 两侧都锁定入口身份。
        requireAlive();
        const suffix = '-s' + c.supplyId;
        const body = {supplier:c.supplier,unitPrice:c.unitPrice,freight:c.freight,promiseDate:c.promiseDate,basis,
          ...(c.termsVersion ? {termsVersion:c.termsVersion,expectedQuantity:c.expectedQuantity} : {})};
        results.push(await materialRow(journal, c.supplyId, String(key).slice(-(80 - suffix.length))+suffix, body,
          rowKey=>api.materials.terms(c.supplyId,body,rowKey),requireAlive));
        requireAlive();
      }
      return results;
    }
    case 'arrival': {
      if (!f.supplyId) throw { code: 0, msg: '请选择确认到货的供应事项' };
      // 沿用开发版数量精度；校验先于上传，避免空值或 NaN 进入到货命令。
      const raw = String(f.actual == null ? '' : f.actual).trim(), actual = Number(raw);
      if (!/^\d+(\.\d{1,3})?$/.test(raw) || !Number.isFinite(actual) || actual <= 0)
        throw { code: 0, msg: '请填写大于0、最多三位小数的本次实际到货数量' };
      const selected = f.supplyOptions?.find(row => row.id === f.supplyId);
      if (batchExpected != null && batchExpected < actual) throw { code:0,msg:'本批应到数量不能小于实到数量，请核对原批' };
      if (selected && Math.max(actual, batchExpected ?? actual) > Number(selected.remaining)) {
        throw { code: 0, msg: selected.limitText + '，请核对实际到货数量' };
      }
      if (!String(f.transaction || '').trim() || !f.file?.path)
        throw { code: 0, msg: '请填写收货流水并选择到货凭据' };
      return api.materials.arrival(f.supplyId, {
        expected: batchExpected ?? actual, actual, quality: f.quality === '不合格' ? 'REJECTED' : 'OK',
        transactionNo: String(f.transaction).trim(), occurredAt: dateStr,
        fileAssetId: await uploadVoucher(f.file.path, 'ENG_SITE_PHOTO'), note: f.note || ''
      }, key);
    }
    case 'material-adjust': {
      // 后端为单材料维度（PUT /materials/{id}）；页面表单按计划单逐行填调整量，此处逐行提交
      // Codex R2 遗留：每行派生独立幂等子键（同键=同命令去重，共用一键多行会被后端去重丢更新；部分成功后整单重试时已成功行同子键幂等返回原结果）
      const rows = (f.lines || []).filter(l => String(l.adjust == null ? '' : l.adjust).trim() !== '');
      if (!rows.length) throw { code: 0, msg: '请填写要调整的需用数量' };
      const reason = String(f.adjustReason || f.reason || '').trim(), requireAlive = materialIdentity();
      if (!reason) throw {code:0,msg:'请填写调整原因'};
      for (const l of rows) {
        const raw = String(l.adjust).trim();
        if (!l.id || l.locked || !/^\d+(?:\.\d{1,3})?$/.test(raw) || Number(raw)>10000000 || Number(raw)<Number(l.received || 0))
          throw {code:0,msg:'第'+(f.lines.indexOf(l)+1)+'行：请核对需用数量，不能小于已收数量，最多三位小数'};
      }
      for (const l of rows) {
        const suffix = '-m'+l.id, quantity = Number(String(l.adjust).trim());
        await materialRow(journal, String(l.id), String(key).slice(-(80-suffix.length))+suffix, {quantity,reason},
          rowKey=>api.materials.adjust(l.id,quantity,reason,rowKey),requireAlive);
      }
      return { adjusted: rows.length };
    }
    case 'arrival-correct':
      return api.materials.arrivalCorrection(f.receiptId, Number(f.correctActual), f.correctReason, key);
    // 直接项目费用四动作（M07-T07/M09-T04 + 批次#38 收尾：cancel 前端接线——此前四 API 函数无消费方）
    case 'expense-register':
      return api.materials.expenseRegister(id, {
        name: String(f.expenseName || '').trim(), purpose: f.purposeCode,
        amount: yuan(f, 'expenseAmount', '费用金额'), note: f.note
      }, key);
    case 'expense-terms':
      return api.materials.expenseTerms(f.expenseId, {
        supplier: String(f.supplier || '').trim(), basis: String(f.basis || '').trim() || '费用凭据'
      }, key);
    case 'expense-revise':
      return api.materials.expenseRevise(f.expenseId, {
        newAmount: yuan(f, 'newAmount', '正确费用金额'), note: f.note
      }, key);
    case 'expense-cancel':
      return api.materials.expenseCancel(f.expenseId, String(f.cancelReason || '').trim(), key);
    case 'deliver': {
      // M07-T04 批次#36：同一凭据文件上传一次，交付/业主签收两引用同 assetId（省一次上传）
      const deliverAssetId = await uploadVoucher(f.file && f.file.path, 'ENG_DRAWING');
      return api.closure.deliver(id, {
        date: dateStr, recipient: f.recipient,
        ownerAssetId: deliverAssetId,
        fileAssetId: deliverAssetId, note: f.note || ''
      }, key);
    }
    case 'settle': {
      const assetId = f.file?.path ? await uploadVoucher(f.file.path, 'ENG_DRAWING') : null;
      return api.closure.settle(id, { date: dateStr, note: f.note, assetId }, key);
    }
    case 'archive':
      return api.closure.archive(id, key);
    case 'project':
      return api.projects.changeManager(id, String(f.engineerId), f.note || '', key);
    case 'plan': {
      const nodes = (f.nodes || []).map(n => ({
        nodeIndex: Number(n.nodeIndex || n.index || 0), name: n.name,
        startDate: dateOf(n.start), endDate: dateOf(n.end)
      }));
      return api.plan.save(id, nodes, key, f.constructionPlanToken);
    }
    default:
      throw { code: 0, msg: '该操作暂未开通在线办理' };
  }
}

/** projects 页列表视图（卡片形状适配现有 wxml：W.card 兼容字段）。
 * 列表行无节点数据：进度按状态粗粒度派生（在建/待交付未知 → null，wxml 护栏隐藏进度条），
 * next/pace 按离线卡片（workbench.card）同分支口径降级。 */
function listCards(rows) {
  return (rows || []).map(r => {
    const status = statusView(r.status);
    const done = status === '已交付' || status === '已归档';
    const started = !!r.actualStartAt;
    return {
      id: String(r.id), name: r.name, city: r.city || '', customer: r.customer || '',
      status, statusText: status, statusKey: r.status, statusRaw: r.status,
      stage: status, title: status, engineer: '', actualStart: dateOf(r.actualStartAt),
      contractTotal: r.contractTotalCents != null ? r.contractTotalCents / 100 : null,
      image: '/pages/build/assets/house.jpg', area: r.area == null ? '' : r.area, floors: r.floors == null ? '' : r.floors,
      date: '', pace: '',
      progress: Number(r.totalNodes)>0 ? Math.round(Number(r.completedNodes||0)*100/Number(r.totalNodes)) : done ? 100 : (status === '待开工' ? 0 : -1),
      next: !started ? '核查开工条件' : done ? '交付资料与款项收尾' : '现场检查与节点验收',
      canFunds: false,
      url: '/pages/build/record/index?id=' + encodeURIComponent(String(r.id)) + '&view=overview'
    };
  });
}

/** 页面 field 构造（record 页同款形状，纯函数内联） */
const viewField = (key, label, type) => ({ key, label: ({
  '已签工程合同总额（元）':'合同总额（元）','签约后（元，大于 0）':'签约后款（元）',
  '基础完成后（元，≥0，未约定填 0）':'基础完成款（元）','封顶后（元，≥0，未约定填 0）':'封顶款（元）',
  '收款流水或凭据编号':'收款凭据编号',
  '催收情况说明（选填）':'催收备注（选填）','确认到货的供应事项':'到货材料',
  '结算说明（收付款与成本核对情况）':'结算核对记录',
  '交付凭据（jpg/png/pdf，业主签收同文件）':'交付凭据（含业主签收）'
})[label] || label.replace('（jpg/png/pdf）',''), type,
  placeholder: ({signAfter:'金额须大于 0',baseDone:'未约定填 0',capDone:'未约定填 0'})[key] || '' });
const parseJsonList = raw => { try { const value=typeof raw==='string'?JSON.parse(raw):raw;return Array.isArray(value)?value:[]; } catch (_) { return []; } };

/**
 * record 页全量视图构造（A1：在线数据源按离线 wxml 同构出 fields/actions/form 与各区块键）。
 * 输入：loadProject 聚合 + 页面上下文（view/stage/planId/nodeId/现 form/是否已初始化/今天/是否可写身份）。
 * 输出：setData 增量（纯函数不触 wx）。凭据类动作默认不进 fields/actions（COS 批开放前在线仅读，防填完表单才失败）；
 * **M07-T02 例外=prepare**：三期表单可见可填（Σ 前端校验即时报差额），但提交入口同样随 COS 批（#36）恢复——
 * 在线当前不出保存按钮（R1 P1：不设必失败入口）；可写身份=engineer/project-manager（856 write 口径，后端另校验负责人/指定工程师本人）。
 */
function recordView(bundle, ctx) {
  const opts = ctx || {};
  const data = pageData(bundle);
  const d = bundle.detail;
  const actor = key => actorName(d.timelineActors?.[key]) || '经办人未留存';
  const view = opts.view || 'overview';
  // M07-T02 三期：base（基础完成后期款）随 BASE_DONE 收款入口进入
  const stage = opts.stage || '';
  const today = opts.today || '';
  const base = '/pages/build/record/index?id=' + encodeURIComponent(String(d.id)) + '&view=';
  const p = data.p;
  const nodes = p.plan.nodes;
  const materialNodes = nodes.filter(n => n.active && n.milestone!=='start' && n.status!=='已完成');
  const materialNodeId = data.plans.find(r => r.id === String(opts.planId || ''))?.nodeId;
  const node = ((opts.nodeId || materialNodeId) && nodes.find(n => n.id === String(opts.nodeId || materialNodeId)))
    || (view === 'start' && nodes.find(n => n.milestone === 'start'))
    || nodes.find(n => n.active && n.status !== '已完成') || nodes[nodes.length - 1] || null;
  if(opts.nodeId&&['node','delay'].includes(view)&&node?.id!==String(opts.nodeId))throw Error('原施工节点已变化，请返回刷新');
  if(node?.delayOwnerUserId&&!node.delayOwnerName)
    node.delayOwnerName=(opts.handlers||[]).find(h=>String(h.id)===node.delayOwnerUserId)?.name||node.delayOwnerUserId;
  const inspections = (d.siteRecords || []).filter(r => r.completion && String(r.node_id) === node?.id).map(r => ({
    id: String(r.id), date: dateOf(r.occurred_at), result: r.note || '已完成', passed: r.result==='PASS',
    person: actorName(r.operator_name, r.author_name) || '姓名未留存',
    file: { assetId: parseJsonList(r.file_asset_ids)[0] }, files: parseJsonList(r.file_asset_ids).map(assetId => ({ assetId: String(assetId) })),
    corrections: parseJsonList(r.corrections).map((c, index) => ({
      id: String(index), date: dateOf(c.occurredAt), note: c.note || '', reason: c.reason || '', correctedAt: dateOf(c.date),
      files: parseJsonList(c.fileAssetIds).map(assetId => ({ assetId: String(assetId) }))
    }))
  }));
  const nodeEvidenceOptions = [{ recordId: '', assetId: '', label: '保留全部凭据' },
    ...inspections.flatMap((record, recordIndex) => record.files.map((file, index) => ({
      recordId: record.id, assetId: file.assetId,
      label: (inspections.length > 1 ? '验收记录' + (recordIndex + 1) + ' · ' : '') + '替换凭据' + (index + 1)
    })))];
  const own = !!opts.writeRole && (!opts.userId || [String(d.managerUserId),String(d.assignedEngineerUserId)].includes(String(opts.userId)));
  const expenseWrite = !!opts.expenseWrite;
  const financeRole = !!opts.financeRole; // M07-T04 批次#36：在线收款登记（856 collect 码=finance 系）
  const delivery = p.delivery, settlement = p.settlement, archived = p.archived;
  const effectiveOwn = archived ? false : own;
  let reopenReason = '';
  const expenseTermsAllowed = row => !!row && row.status === 'REGISTERED' && !row.payableId
    && (!archived || row.canCompleteTerms === true);
  const toppingReached = nodes.some(n => n.milestone === 'topping' && n.status === '已完成');
  const part = data.installments.find(i => i.stage === stage || i.key === stage);

  // 计划单行补 url/due（后端汇总行无计划级 due，取首行需用日期派生）
  const plans = data.plans.map(r => ({
    ...r,
    due: r.due || (r.lines && r.lines[0] && r.lines[0].requiredDate) || '',
    url: base + 'material&planId=' + encodeURIComponent(r.id)
  }));
  const activePlans = plans.filter(plan => !plan.cancelled);
  const visiblePlans = view === 'materials' && opts.nodeId ? activePlans.filter(r=>r.nodeId===String(opts.nodeId)) : activePlans;
  const materialHistory = plans.filter(row => (!opts.nodeId || row.nodeId === String(opts.nodeId))
    && (row.cancelled || row.lines.some(line => line.cancelled)));
  const plan = plans.find(r => r.id === opts.planId) || null;
  const installments = data.installments.map(i => ({ ...i, url: i.stage === 'tail' && financeRole && view !== 'closure'
    ? '/pages/admin/finance-desk/index?view=flows' + (i.stageId ? '&homeStage=' + encodeURIComponent(i.stageId) : '')
    : base + 'collection&stage=' + encodeURIComponent(i.key || i.stage) + (i.stageId ? '&installmentId=' + encodeURIComponent(i.stageId) : '') }));

  // 表单沿用页面字段名；未初始化时给全量缺省（file 类键在线不可上传，占位 null）
  let form = { ...(opts.form || {}) };
  if (!opts.initialized || !form.nodes) {
    form = {
      ...form,
      supplyOptions: [], supplyId: null, supplyLabel: '',
      date: form.date || today, note: '', file: null, files: [],
      nodeId: (view==='materials' && !opts.nodeId ? materialNodes[0] : node)?.id, nodes: nodes.map(n => ({ ...n })),
      ...(['prepare','project'].includes(view) ? {constructionPlanToken: d.constructionPlanToken ?? null} : {}),
      lines: [{ name: '', spec: '', quantity: '', unit: '包' }], due: form.due || today,
      ...(view==='materials'?{usageAreas:[],usageAreaChecked:{},customUsageArea:''}:{}),
      stage, transaction: '', amount: '', total: '', first: '', receiver: '', recipient: '',
      adjustReason: '', correctId: '', correctActual: '', correctReason: '',
      siteId: '', siteNote: '', siteFile: null, siteReason: '',
      nodeStartDate: today,
      nodeDate: (node && node.completedAt) || today, nodeNote: '', nodeFile: null, nodeReason: '', nodeRecordId: '', nodeReplaceAssetId: '',
      delayReason:node?.delayReason||'',delayOwnerUserId:node?.delayOwnerUserId||'',delayOwnerName:node?.delayOwnerName||'',recoveryDate:node?.recoveryDate||'',recoveryAction:node?.recoveryAction||'',
      promiseDate: '', materialFollowupDate:'', materialFollowupNote:''
    };
    if (view === 'prepare') {
      form.note = d.preparedNote || '';
      form.total = d.contractTotalCents ? String(d.contractTotalCents / 100) : '';
      for (const [key,stageCode] of [['signAfter','SIGN_AFTER'],['baseDone','BASE_DONE'],['capDone','CAP_DONE']]) {
        const cents=data.installments.find(row=>row.key===stageCode)?.expectedCents;
        form[key]=cents==null ? '' : String(cents/100);
      }
      // Receipt uncertainty never changes a known agreement; do not invent a hidden amount.
      if (!form.total && data.installments.every(row=>Number.isSafeInteger(row.expectedCents))) {
        const total=data.installments.reduce((sum,row)=>sum+row.expectedCents,0);
        if (Number.isSafeInteger(total) && total>0) form.total=String(total/100);
      }
    }
  }

  form.stage = part ? part.key : stage;
  let fields = [], actions = [];
  if (view === 'collection') {
    // M07-T04 批次#36/R1 P1-4：在线收款登记恢复（finance 系岗——856 collect 码；封顶门禁后端裁决）
    if (financeRole && part && !part.agreement && part.collectible && (part.stage !== 'topping' || toppingReached)) {
      fields = [viewField('amount', '本次收款金额（元）', 'digit'), viewField('date', '收款日期', 'date'),
        viewField('transaction', '收款流水或凭据编号'), viewField('file', '收款凭据（jpg/png/pdf）', 'file')];
      actions = [{ action: 'collect', label: '登记实际收款' }];
    } else if (own && part && !part.agreement && part.collectible && !part.waitingForWork && (part.stage !== 'topping' || toppingReached)) {
      fields = [viewField('promiseDate', '业主承诺付款日（选填）', 'date'), viewField('note', '催收情况说明（选填）', 'textarea')];
      actions = [{ action: 'dunning', label: '登记已催收' }];
    }
  } else if (view === 'prepare') {
    // M07-T02：在线三期 prepare 表单（签约后/基础完成后/封顶后，Σ=总额；Σ 前端校验即时报差额）。
    // R1 P1：提交入口随凭据通道开放——当前 COS 门禁未摘（VOUCHER_ACTIONS），在线不出保存按钮，
    // 避免「填完表单必失败」；#36 摘除门禁恢复 actions 时须带状态门禁 own && !archived && !p.actualStart
    //（与本地分支一致——后端拒绝开工后修改）+ uploadVoucher 实装。
    fields = [
      viewField('total', '已签工程合同总额（元）', 'digit'),
      viewField('signAfter', '签约后（元，大于 0）', 'digit'),
      viewField('baseDone', '基础完成后（元，≥0，未约定填 0）', 'digit'),
      viewField('capDone', '封顶后（元，≥0，未约定填 0）', 'digit'),
      viewField('file', '双方已签合同', 'file'),
      viewField('note', '开工准备记录', 'textarea')
    ];
    // M07-T04 批次#36：凭据门禁已摘——恢复在线提交入口（状态门禁与本地分支一致：own+未归档+未开工；后端拒绝开工后修改）
    if (own && !archived && !p.actualStart) actions = [{ action: 'prepare', label: '提交开工准备' }]; // R1 P2-7：适配字段名（projectView 映射为 actualStart 对象）
    else fields = [];
  } else if (view === 'start') {
    // R1 P1-4：实际开工记录恢复（own；开工后后端拒绝修改）
    if (own && !archived && !p.actualStart && d.preparedAt && startPlanReady(nodes) && data.installments.some(i=>i.stage==='start'&&i.settled)) {
      fields = [viewField('date', '实际开工日期', 'date'), viewField('note', '现场情况', 'textarea'),
        viewField('file', '开工凭据（jpg/png/pdf）', 'file')];
      actions = [{ action: 'start', label: '记录实际开工' }];
    }
  } else if (view === 'delay' && node) {
    if(own && !archived && !delivery && node.deviationDays>0){
      fields=[viewField('delayReason','延期原因','textarea'),viewField('delayOwnerUserId','处理责任人','handler')];
      if (node.status!=='已完成') fields.push(viewField('recoveryDate','预计完成日期','date'));
      fields.push(viewField('recoveryAction',node.status==='已完成'?'处理措施及复盘说明':'处理措施','textarea'));
      actions=[{action:'delay',label:'保存处理记录'}];
    }
  } else if (view === 'node' && node && node.milestone !== 'start') {
    // R1 P1-4：节点完成/更正/重开恢复（own；完成态切换表单）
    if (effectiveOwn && !delivery && p.actualStart && node.status !== '已完成' && nodes.find(n=>n.active && n.status!=='已完成')?.id===node.id) {
      fields = [viewField('date', '节点完成日期', 'date'), viewField('note', '节点完成情况', 'textarea'),
        viewField('file', '节点完成凭据（jpg/png/pdf）', 'file')];
      // R2 P1-4：现场记录创建恢复（多张照片，perform site→api.site.create）
      if (view === 'node' && opts.siteEntry && !archived) {
        fields = [viewField('date', '记录日期', 'date'), viewField('note', '现场说明', 'textarea'),
          viewField('file', '现场凭据（jpg/png）', 'file')];
        actions = [{ action: 'site', label: '保存现场记录' }];
      } else {
        actions = [{ action: 'node', label: '标记节点完成' }, { action: 'site', label: '留存现场照片' }];
        if (!node.actualStartedAt) actions.push({action:'node-start',label:'登记实际开始'});
      }
    } else if (effectiveOwn && !delivery && node.status === '已完成') {
      // 完成态只使用明确保留/替换原凭据的更正表单，不能再展示无目标的通用上传控件。
      actions = [{ action: 'node-correct', label: '更正节点记录' }];
      const index = nodes.findIndex(n => n.id === node.id);
      const nextId = nodes[index + 1]?.id;
      if (!bundle.siteOnly && !nodes.slice(index + 1).some(n => n.status === '已完成')
        && !nodes[index + 1]?.actualStartedAt && !(d.siteRecords || []).some(r => String(r.node_id) === nextId)) {
        reopenReason = toppingReopenReason(bundle.collections, p, node, opts);
        if (!reopenReason) actions.push({ action: 'node-reopen', label: '撤回节点完成' });
      }
    }
  } else if (view === 'project') {
    if (own && !delivery && !archived) actions = [{ action: 'plan', label: '保存施工计划' }];
  } else if (view === 'materials') {
    const hasEligibleNode = opts.nodeId ? materialNodes.some(n => n.id === String(opts.nodeId)) : materialNodes.length > 0;
    if (effectiveOwn && !delivery && hasEligibleNode) {
      fields = [viewField('due', '需到场日期', 'date'), viewField('note', '材料说明（选填）', 'textarea')];
      actions = [{ action: 'material-plan', label: '提交材料计划' }];
    }
  } else if (view === 'material' && plan) {
    form.planId = plan.id;
    const previousLines = form.lines || [];
    form.lines = plan.lines.filter(l=>!l.cancelled).map(l => {
      const old = previousLines.find(row=>row.id===l.id && row.supplyId===l.supplyId);
      const editing = old && (old.unitPrice || old.freight || old.supplier!==old.initialSupplier || old.expectedArrivalDate!==old.initialArrivalDate);
      const changed = !!editing && (old.reviewQuantity || old.termsVersion!==l.termsVersion || Number(old.quantity)!==Number(l.quantity));
      return {...(old||{}),id:l.id,supplyId:l.supplyId,name:l.name,spec:l.spec||'',unit:l.unit,termsVersion:l.termsVersion,
        quantity:l.quantity,received:l.received,remaining:l.remaining,cancelled:!!l.cancelled,
        reviewQuantity:changed,previousQuantity:changed?(old.previousQuantity??old.quantity):null,
        initialSupplier:String(l.supplier||'').trim(),initialArrivalDate:l.expectedArrivalDate||'',
        locked:l.locked,termsLocked:!l.termsEditable,termsReviewPending:l.termsReviewPending===true,
        supplier:editing?old.supplier:l.supplier||'',
        expectedArrivalDate:editing?old.expectedArrivalDate:l.expectedArrivalDate||'',actual:'',adjust:old?.adjust||''};
    });
    // 余量可变，草稿只归属于原项目、计划、材料、供货四元组。
    const old = form.supplyOptions?.find(o => o.id === form.supplyId);
    if (!opts.initialized) Object.assign(form, emptyArrival(today));
    const receivable = own && !delivery && plan.arrival !== '已验收齐全' && !plan.cancelled;
    form.supplyOptions = !receivable ? [] : plan.lines.filter(l => !l.cancelled && l.supplyId && Number(l.ordinaryArrivalLimit) > 0
      && (!opts.arrivalSupplyId || String(l.supplyId) === String(opts.arrivalSupplyId)))
      .map(l => ({ id:String(l.supplyId), target:JSON.stringify([String(d.id),plan.id,l.id,String(l.supplyId)]),
        label:l.name + ' · 余 ' + l.ordinaryArrivalLimit + (l.unit || ''), remaining:l.ordinaryArrivalLimit,
        limitText:('本次最多可收 ' + l.ordinaryArrivalLimit + ' ' + (l.unit || '')).trim() }));
    const current = old && form.supplyOptions.find(o => o.target === old.target);
    if (form.supplyId && !current) {
      Object.assign(form, emptyArrival(today), {supplyReview:'原供货项已收齐或变更，请核对后重新选择，原凭据不会转记。'});
    }
    const selected = current || (!form.supplyReview && form.supplyOptions[0]);
    form.supplyId = selected?.id || '';
    form.supplyLabel = selected?.label || '';
    if (receivable) {
      if (form.supplyOptions.length) {
        fields = [viewField('supplyId', '确认到货的供应事项', 'supply'),
          viewField('actual', '实际到货数量', 'digit'), viewField('date', '到货日期', 'date'),
          viewField('transaction', '收货流水号'), viewField('file', '到货凭据（JPG/PNG）', 'file'),
          viewField('note', '到货说明（选填）', 'textarea')];
        actions = [{ action: 'arrival', label: '确认本次到货' }];
      } else fields = [];
    } else fields = [];
  } else if (view === 'expenses') {
    // 直接项目费用四动作（登记即计成本/挂应付/修订/取消）——费用清单由 record 页预拉（opts.expenses）
    form.purposeCode = form.purposeCode || 'LABOR';
    const mode = opts.expenseMode || 'register';
    const target = (opts.expenses || []).find(row => String(row.expenseId) === String(form.expenseId || ''));
    if (expenseWrite && (mode === 'terms' ? expenseTermsAllowed(target) : !archived)) {
      if (mode === 'terms') {
        fields = [viewField('supplier', '收款方（供应商）'), viewField('basis', '费用凭据（名称或编号）')];
        actions = [{ action: 'expense-terms', label: '挂接应付' }];
      } else if (mode === 'revise') {
        fields = [viewField('newAmount', '正确费用金额（元）', 'digit'), viewField('note', '变更说明', 'textarea')];
        actions = [{ action: 'expense-revise', label: '确认费用变更' }];
      } else if (mode === 'cancel') {
        fields = [viewField('cancelReason', '取消原因', 'textarea')];
        actions = [{ action: 'expense-cancel', label: '取消费用' }];
      } else {
        fields = [viewField('expenseName', '费用名称'), viewField('purposeCode', '费用用途', 'purpose'),
          viewField('expenseAmount', '费用金额（元）', 'digit'), viewField('note', '费用说明（选填）', 'textarea')];
        actions = [{ action: 'expense-register', label: '登记费用（确认即计成本）' }];
      }
    }
  }
  const siteSaveState = opts.form?.siteSaveState || '';

  const current = nodes.find(n => n.active && n.status !== '已完成');
  const fundsContext = {nodeId: opts.nodeId || '', filter: opts.filter, tag: opts.tag};
  const fundsQuery = ['', fundsContext.nodeId && '&nodeId=' + encodeURIComponent(fundsContext.nodeId), fundsContext.filter && '&filter=' + encodeURIComponent(fundsContext.filter),
    fundsContext.tag && '&tag=' + encodeURIComponent(fundsContext.tag)].filter(part => part !== '').join('');
  const links = [['项目记录与计划', 'project'], ['项目资料', 'documents'], ['材料计划', 'materials'], ['项目收付款', 'payments'],
    ['交付与归档', delivery ? 'archive' : 'delivery'], ...(delivery ? [['项目结算', 'settlement']] : [])]
    .map(([label, v]) => ({ label, url: ['materials', 'payments'].includes(v)
      ? base + v + fundsQuery : base + v }));
  const next = archived ? null
    : !d.preparedAt ? { title: '填写开工准备与施工计划', url: base + 'prepare' }
    : !p.actualStart && !startPlanReady(nodes) ? {title:'填写计划开工日期',url:base+'project'}
    : !p.actualStart && data.installments.some(i=>i.stage==='start'&&!i.settled) ? {title:'跟进签约后期款',url:base+'collection&stage=start'}
    : !p.actualStart ? {title:'记录实际开工',url:base+'start'}
    : !delivery && current ? { title: current.name + '待记录', url: base + 'node&nodeId=' + encodeURIComponent(current.id) }
    : !delivery ? {title:'核对工程交付',url:base+'delivery'}
    : delivery && !settlement ? { title: '确认项目结算', url: base + 'settlement' }
    : settlement && !archived ? { title: '归档项目资料', url: base + 'archive' } : null;
  const materialGate = (() => {
    const missing = plans.filter(planRow => planRow.nodeId === node?.id)
      .flatMap(planRow => planRow.lines.filter(line => !line.cancelled && Number(line.remainingQty) > 0)
        .map(line => ({ supplyId:String(line.supplyId || ''), label:line.name + ' · 尚缺 ' + line.remainingQty + line.unit,
          url:'/pages/build/record/index?id=' + encodeURIComponent(String(d.id)) + '&view=material&planId='
            + encodeURIComponent(planRow.id) + (line.supplyId ? '&homeSupply=' + encodeURIComponent(String(line.supplyId)) : '') })));
    return { ready:!missing.length, missing, url:missing[0]?.url || '' };
  })();
  return {
    p, form, fields, actions, fileNames: {}, siteSaveState, oldReceivableView:data.oldReceivableView,
    // M07-T02：期次行补 collection 跳转（BASE_DONE 收款入口；stage 已是 STAGE_URL 归一值 start/base/topping）
    installments: data.installments.map(i => {
      const tailFinanceUrl = view !== 'closure' && i.stage === 'tail' && financeRole && i.stageId
        ? '/pages/admin/finance-desk/index?view=flows&homeStage=' + encodeURIComponent(i.stageId)
          + '&projectId=' + encodeURIComponent(String(d.id)) : '';
      const context = tailFinanceUrl
        ? {url:tailFinanceUrl, detailUrl:tailFinanceUrl}
        : {url:base + 'collection&stage=' + encodeURIComponent(i.key || i.stage), stageId:i.stageId, stage:i.key};
      if (view === 'closure') context.url = installments.find(row => row.key === i.key)?.url || context.url;
      if(i.agreementTermId)context.url+='&agreementTermId='+encodeURIComponent(i.agreementTermId);
      return {...i, ...context, netCents:i.confirmedCents, balanceCents:i.remainingCents,
        detailUrl:i.agreementTermId ? context.url : tailFinanceUrl || (base + 'collection&stage=' + encodeURIComponent(i.key || i.stage) + (i.stageId ? '&installmentId=' + encodeURIComponent(i.stageId) : ''))};
    }),
    materialSummary:fundsSummary(data.plans, data.installments, d.id),
    materialHistory,
    plans: visiblePlans, settle: data.settle,
    // R2 P1-4：现场记录透出（后端 detail.siteRecords——JSONB 文本解析；site-correct 更正入口数据源）
    siteRecords: (d.siteRecords || []).filter(r => (view === 'node' && d.siteNodeOptional && !r.completion)
      || String(r.node_id) === String((node && node.id) || '')).map(r => {
      const files = parseJsonList(r.file_asset_ids).map(assetId => ({ assetId }));
      const corrections = parseJsonList(r.corrections).map((correction, index) => ({
        id:String(index), date:dateOf(correction.occurredAt), note:correction.note || '',
        reason:correction.reason || '', files:parseJsonList(correction.fileAssetIds).map(assetId => ({assetId:String(assetId)}))
      }));
      return { id: String(r.id), nodeId: String(r.node_id ?? ''), note: r.note || '',
        date: dateOf(r.occurred_at), completion: !!r.completion,
        files, corrections, canCorrect: effectiveOwn && !delivery && !r.completion };
    }),
    followupsUnavailable: !!bundle.followupsUnavailable,
    dunning: data.dunning, materialFollowups: data.materialFollowups.filter(row => row.planId === plan?.id), collections: p.collections,
    // 直接项目费用清单（行内 label/操作位预计算——WXML 禁方法调用）
    expenseRows:(opts.expenses||[]).map(e=>({
      id:String(e.expenseId),name:e.name||'',
      purposeText:({LABOR:'劳务',TRAVEL:'差旅',OTHER:'其它'})[e.purpose]||e.purpose||'',
      amountText:e.amountCents==null?'—':(e.amountCents/100).toFixed(2),
      statusText:e.status==='CANCELLED'?'已取消':(e.hasPayable||e.payableId?'已挂应付':'未挂应付'),
      occurredOn:dateOf(e.occurredOn)||'', payableId:e.payableId||'',
      canTerms:expenseWrite&&expenseTermsAllowed(e),
      canRevise:expenseWrite&&!archived&&e.status!=='CANCELLED',
      canCancel:expenseWrite&&!archived&&e.status!=='CANCELLED'&&!e.payableId
    })),
    expenseMode:opts.expenseMode||'register',
    expenseTarget:form.expenseName||'',
    purposes:[{code:'LABOR',label:'劳务'},{code:'TRAVEL',label:'差旅'},{code:'OTHER',label:'其它'}],
    purposeLabel:({LABOR:'劳务',TRAVEL:'差旅',OTHER:'其它'})[form.purposeCode]||'劳务',
    docs:p.documents,events:[
      ...(d.sourceCommissionId?[{id:'handover',title:'业务移交建档 · 委托 '+d.sourceCommissionId,time:d.drawingVersion||'',by:actor('eng-project-from-handover')}]:[]),
      ...(d.preparedAt?[{id:'prepare',title:'开工准备已保存',time:dateOf(d.preparedAt),by:actor('eng-prepare')}]:[]),
      ...(p.actualStart?[{id:'start',title:'实际开工已记录',time:p.actualStart.date,by:actor('eng-start')}]:[]),
      ...nodes.filter(n=>n.status==='已完成').map(n=>({id:'node-'+n.id,title:n.name+'已完成',time:n.completedAt,by:actor(n.milestone==='start'?'eng-start':'eng-node-complete:'+n.id)})),
      ...(delivery?[{id:'deliver',title:'工程已交付 · '+delivery.recipient,time:delivery.date,by:actor('eng-deliver')}]:[]),
      ...(settlement?[{id:'settle',title:'项目已确认结算',time:settlement.date,by:actor('eng-settle')}]:[]),
      ...(archived?[{id:'archive',title:'项目资料已归档',time:dateOf(d.closure?.archivedAt),by:actor('eng-archive')}]:[])
    ],
    nodeRows:nodes.map(n=>({...n,url:base+(n.milestone==='start'?'start':'node&nodeId='+encodeURIComponent(n.id)),delayUrl:base+'delay&nodeId='+encodeURIComponent(n.id)})),
    cameraUrl:base+'cameras',delayUrl:node?base+'delay&nodeId='+encodeURIComponent(node.id):'',
    startBlocked:!p.actualStart&&!actions.length&&view==='start'?(next?.title||'请先确认签约后期款'):'',
    startPrerequisiteUrl:next?.url&&next.url!==base+'start'?next.url:base+'collection&stage=start',
    canManageCameras:own&&!archived&&!delivery,
    canTransferManager:view==='project'&&own&&!archived&&!!opts.userId
      &&String(opts.userId)===String(d.managerUserId),
    handlers:opts.handlers||[],cameras:opts.cameras||[],cameraError:opts.cameraError||'',
    delayHistory:(node?.delayHistory||[]).map((r,i)=>({...r,id:String(i),recordedAt:timestampDate(r.recordedAt),recoveryDate:dateOf(r.recoveryDate),ownerName:r.ownerName||(opts.handlers||[]).find(h=>String(h.id)===String(r.ownerUserId))?.name||'原责任人'})),
    nodePlans:plans.filter(r=>r.nodeId===node?.id),
    materialGate,
    nodeMoney:node?nodeFunds(plans.filter(r=>r.nodeId===node.id),d.id):null,
    inspections,nodeEvidenceOptions,
    nodeEvidenceIndex:Math.max(0,nodeEvidenceOptions.findIndex(option=>option.recordId===(form.nodeRecordId||'')&&option.assetId===(form.nodeReplaceAssetId||''))),
    arrivals:(plan?.lines||[]).flatMap(l=>(l.receipts||[]).map(r=>({id:String(r.id),materialName:l.name,unit:l.unit,date:dateOf(r.occurredAt),actual:r.actualQuantity,note:r.transactionNo||'',qualityText:r.qualified?'合格实收':'实收待质检处理',file:r.fileAssetId?{assetId:String(r.fileAssetId)}:null,corrections:parseJsonList(r.corrections),canCorrect:own&&!delivery&&!plan.cancelled&&!l.cancelled&&!!r.id}))),
    pending:own&&!archived?[
      ...(!delivery?nodes.filter(n=>n.status!=='已完成'&&n.deviationDays>0).map(n=>({id:'delay-'+n.id,title:n.name+'延期'+n.deviationDays+'天',status:n.delayOwnerName,url:base+'delay&nodeId='+encodeURIComponent(n.id)})):[]),
      ...(next?[{id:'next',title:next.title,url:next.url}]:[]),
      ...(!delivery?plans.filter(r=>r.lines.some(l=>Number(l.remainingQty)>0)).map(r=>({
        id:'material-'+r.id,title:'材料到货待核对',status:nodes.find(n=>n.id===r.nodeId)?.name||'',url:r.url
      })):[])
    ]:[],waiting:[],engineers:[],engineerIndex:0,templates:[],templateIndex:0,
    links, next,
    node: node || null, plan: plan || null,
    materialNodes,
    nodeIndex: Math.max(0, (view==='materials'?materialNodes:nodes).findIndex(n => n.id === (form.nodeId || (node && node.id)))),
    nodeMaterialUrl: node ? base + 'materials&nodeId=' + encodeURIComponent(node.id) : '',
    nodeFundingUrl: node ? base + 'funding&nodeId=' + encodeURIComponent(node.id) : '',
    nodeRecordUrl: node ? base + 'node&nodeId=' + encodeURIComponent(node.id) : '',
    nodeUrl: current ? base + (current.milestone==='start'?'start':'node&nodeId='+encodeURIComponent(current.id)) : base + (delivery ? 'archive' : 'delivery'),
    paceDone: nodes.filter(n => n.status === '已完成').length, paceTotal: nodes.length,
    paceOverdue: nodes.filter(n => n.status !== '已完成' && n.deviationDays>0).length,
    stage, stageText: p.stageText, partLabel: part?.name || (stage === 'base' ? '基础完成后期款'
      : stage === 'topping' ? '封顶后期款' : stage === 'tail' ? '交付尾款' : '签约后期款'),
    canPay: false, finance: financeRole,
    canAdjust: own && !delivery && !!plan && !plan.cancelled && plan.lines.some(line=>!line.locked),
    canTerms: (opts.termsRole == null ? financeRole : !!opts.termsRole) && !archived && !!plan && !plan.cancelled && plan.lines.some(l => l.termsEditable),
    own: view === 'expenses' ? expenseWrite && !archived || actions.some(action => action.action === 'expense-terms') : effectiveOwn,
    termsLocked: !!plan && !plan.lines.some(l => l.termsEditable),
    canCorrectNode: actions.some(action => action.action === 'node-correct'),
    reopenReason, canReopen: actions.some(action => action.action === 'node-reopen'),
    demo: false
  };
}

