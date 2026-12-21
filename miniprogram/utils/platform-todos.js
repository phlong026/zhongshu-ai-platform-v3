/** 平台待办视图模型（纯函数）。 */
const LABELS = {
  'first-follow': '待首次跟进',
  'visit': '约定跟进到期',
  'reconsult': '流失客户再次咨询', 'stale': '超期未跟进',
  'lead-link': '客资待关联',
  'fee-approve': '委托费用待审批',
  'fee-pending': '委托费用审批中',
  'fee-returned': '委托费用已退回',
  'design-complete': '设计完成待下发',
  'design-dispatch': '设计下发',
  'tail-follow': '尾款跟进',
  'handover-prepare': '成果收图移交',
  'handover-returned': '移交退回',
  'handover-review': '移交核查',
  'handover-waiting': '移交核查中',
  'customer-handover': '工程资料待接收',
  'external-entrust': '外部委托待办',
  'legacy-convert': '旧委托待转换',
  'historical-settlement': '历史设计费复核',
  'delay': '施工节点延期',
  'returned': '退回待补充',
  'abnormal-link': '异常资金待关联',
  'bank-confirm': '到账待确认'
};

function initialState() {
  return { status: 'idle', rows: [], count: 0, anomaly: 0, warning: '', message: '', postKey: '', refreshing: false, refreshError: '' };
}

function postKeyOf(post) {
  return post ? [post.tenantId || '1', post.orgId, post.postId, post.orgType, post.roleCode].join(':') : '';
}

/** 触发决策：reset（回 idle）/ skip（自动合并）/ load（发起请求并携带三重有效性上下文） */
function planLoad(state, post, ctx) {
  if (!post) return { action: 'reset' };
  const postKey = postKeyOf(post);
  const sessionGen = ctx.sessionGen();
  const merged = !ctx.manual && (state.status === 'loading' || state.refreshing)
    && state.postKey === postKey && state.sessionGen === sessionGen;
  if (merged) return { action: 'skip' };
  return { action: 'load', postKey, loadGen: ctx.nextLoadGen(), sessionGen };
}

/** 同会话同岗位的成功快照可原位刷新；身份变化或首次加载必须清空旧内容。 */
function canRetain(state, ctx) {
  return ['ready', 'partial', 'partial-empty'].includes(state.status)
    && state.postKey === ctx.postKey && state.sessionGen === ctx.sessionGen;
}

function loadingState(state, ctx) {
  return canRetain(state, ctx)
    ? { ...state, refreshing: true, refreshError: '' }
    : { ...initialState(), status: 'loading', postKey: ctx.postKey, sessionGen: ctx.sessionGen };
}

/** 请求成功：三重上下文（loadGen/sessionGen/postKey）与当前一致才写入，否则丢弃 */
function applyResponse(state, res, ctx, now) {
  if (!valid(ctx, now)) return { state, changed: false };
  if (!res || typeof res !== 'object' || !Array.isArray(res.items)) {
    return { state: degrade(state, '待办暂时无法加载', ctx), changed: true };
  }
  let anomaly = 0;
  const failedDomains = Array.isArray(res.failedDomains)
    ? res.failedDomains.filter(d => typeof d === 'string' ? true : (anomaly += 1, false))
    : (anomaly += 1, []);
  const serverCount = Number.isSafeInteger(res.actionableCount) && res.actionableCount >= 0
    ? res.actionableCount : (anomaly += 1, 0);
  const seen = new Set();
  const rows = [];
  let count = 0;
  for (const item of res.items) {
    const row = rowOf(item);
    if (!row) { anomaly += 1; continue; }
    if (seen.has(row.key)) continue; // 去重保留首条
    seen.add(row.key);
    rows.push(row);
    if (item.actionable) count += 1;
  }
  const partial = failedDomains.length > 0;
  const status = partial ? (rows.length ? 'partial' : 'partial-empty') : 'ready';
  const warning = partial ? '部分待办暂时无法加载（' + failedDomains.join('、') + '）' : '';
  const mismatch = anomaly || count !== serverCount ? '部分待办数据异常，未能完整加载' : '';
  return {
    changed: true,
    state: {
      status, rows, count, postKey: ctx.postKey, sessionGen: ctx.sessionGen,
      anomaly: state.anomaly + anomaly,
      warning: [warning, mismatch].filter(Boolean).join('；'),
      message: '', refreshing: false, refreshError: ''
    }
  };
}

/** 刷新失败保留同 scope 快照；权限失效清空，首载失败仍为 degraded。 */
function applyFailure(state, err, ctx, now) {
  if (!valid(ctx, now)) return { state, changed: false };
  const revoked = err && ([401, 403, 1103000002].includes(Number(err.code)) || err.postInvalid);
  return { changed: true, state: degrade(state, (err && err.message) || '待办暂时无法加载', ctx, !revoked) };
}

function valid(ctx, now) {
  return ctx.loadGen === now.loadGen && ctx.sessionGen === now.sessionGen && ctx.postKey === now.postKey;
}

function degrade(state, message, ctx, retain = true) {
  return retain && canRetain(state, ctx)
    ? { ...state, refreshing: false, refreshError: message }
    : { ...initialState(), status: 'degraded', postKey: ctx.postKey, sessionGen: ctx.sessionGen, message };
}

/** 条目清洗：非法返回 null（调用方计 anomaly） */
function rowOf(item) {
  if (!item || typeof item !== 'object') return null;
  if (typeof item.key !== 'string' || !item.key) return null;
  if (typeof item.title !== 'string') return null;
  if (typeof item.actionable !== 'boolean') return null;
  let path = typeof item.appPath === 'string' ? item.appPath : '';
  const abnormal=/^fr-fin:abnormal-link:([1-9]\d{0,18})$/.exec(item.key);
  if(abnormal)path='/pages/admin/finance-anomaly/index?id='+abnormal[1];
  // Reuse the server's stable stage ID even when the contract link is from an older backend.
  const salesStage = /^fr-sale:stage-pending:([1-9][0-9]{0,18})$/.exec(item.key);
  if (salesStage && /^\/pages\/workflow\/index\?view=contract&id=[1-9][0-9]{0,18}$/.test(path)) {
    path += '&todoStageId=' + salesStage[1];
  }
  const clickable=item.actionable||item.key.startsWith('eng-collect:')&&path.endsWith('&todoReadOnly=1');
  return {
    key: item.key,
    title: item.title,
    status: typeof item.status === 'string' ? item.status : '',
    amountCents: Number.isSafeInteger(item.amountCents) ? item.amountCents : null,
    typeLabel:typeLabelOf(item.key,item.actionable),
    actionHint: item.actionable ? '可办理' : '等待他人办理',
    amount: formatAmount(item.amountCents),
    clickable,
    path: clickable ? path : '',
    hint: item.actionable && !path ? '暂不支持小程序内办理，请到工作台查看' : ''
  };
}

/** key 形如 franchise:fee-approve:{id}，取第二段映射事项标签 */
function typeLabelOf(key, actionable) {
  const prefix = String(key).split(':')[1] || '';
  return LABELS[prefix] || (actionable ? '待办理' : '进行中');
}

function formatAmount(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) return '';
  return '¥' + (cents / 100).toFixed(2);
}

module.exports = { initialState, postKeyOf, planLoad, loadingState, applyResponse, applyFailure, rowOf, typeLabelOf, formatAmount, LABELS };
