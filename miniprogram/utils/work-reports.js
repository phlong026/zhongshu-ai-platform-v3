/** 三线工作报告（Phase 1：纯现有字段 + 确定性规则摘要，不含 AI / 不含补录说明）纯函数工具。 */
const Home = require('./home-metrics');
const sourceUrl = require('./home-source-url');

const TYPE_TABS = [
  { key: 'DAILY', label: '日报', summaryTag: '摘要', word: '日' },
  { key: 'WEEKLY', label: '周报', summaryTag: '周评', word: '周' },
  { key: 'MONTHLY', label: '月报', summaryTag: '月评', word: '月' }
];
const LINE_META = {
  BIZ: { key: 'BIZ', title: '业务工作报告', short: '业务', mark: '业', dailyAt: '18:00', role: 'business', action: '详情' },
  ENG: { key: 'ENG', title: '工程工作报告', short: '工程', mark: '工', dailyAt: '18:30', role: 'engineering', action: '催办' },
  FIN: { key: 'FIN', title: '财务工作报告', short: '财务', mark: '财', dailyAt: '19:00', role: 'finance', action: '催收' }
};
const HEALTH_META = {
  GREEN: { key: 'GREEN', label: '正常', tone: 'green' },
  AMBER: { key: 'AMBER', label: '预警', tone: 'amber' },
  RED: { key: 'RED', label: '关注', tone: 'red' },
  UNKNOWN: { key: 'UNKNOWN', label: '待核', tone: 'muted' }
};
const ALLOWED_ROLES = {
  BIZ: ['sales', 'sales-lead', 'boss', 'owner'],
  ENG: ['engineer', 'project-manager', 'boss', 'owner'],
  FIN: ['finance', 'finance-lead', 'boss', 'owner']
};
const isId = v => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
const validType = t => TYPE_TABS.some(x => x.key === t);
const validLine = l => Object.hasOwn(LINE_META, l);
const validDay = s => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s);
const validMonth = s => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const validWeek = s => typeof s === 'string' && /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(s);
const typeMeta = t => TYPE_TABS.find(x => x.key === t) || TYPE_TABS[0];
const healthMeta = h => HEALTH_META[h] || HEALTH_META.UNKNOWN;
const todayShanghai = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10);

function weekKeyOf(dayStr) {
  if (!validDay(dayStr)) return '';
  const d = new Date(dayStr + 'T00:00:00Z');
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return d.getUTCFullYear() + '-W' + String(week).padStart(2, '0');
}

function defaultPeriodKey(type, dayStr = todayShanghai()) {
  if (type === 'WEEKLY') return weekKeyOf(dayStr);
  if (type === 'MONTHLY') return dayStr.slice(0, 7);
  return dayStr;
}

function periodLabel(type, key) {
  if (!key) return '';
  if (type === 'MONTHLY' && validMonth(key)) return key.slice(0, 4) + '年' + Number(key.slice(5, 7)) + '月';
  if (type === 'WEEKLY' && validWeek(key)) return key.slice(0, 4) + '年 第' + Number(key.slice(6)) + '周';
  if (type === 'DAILY' && validDay(key)) return Number(key.slice(5, 7)) + '月' + Number(key.slice(8, 10)) + '日';
  return String(key);
}

// 同一岗位的团队和授权可以在会话期间调整，旧数据不可跨授权范围复用。
const postKeyOf = post => post ? JSON.stringify([
  post.userId, post.tenantId, post.orgId, post.orgType, post.postId, post.roleCode,
  post.teamId, post.lead, post.permissions
]) : '';
const canReadLine = (post, line) => !!post && validLine(line) && post.orgType === 'store' && ALLOWED_ROLES[line].includes(post.roleCode);
const canReadOverview = post => !!post && post.orgType === 'store' && ['boss', 'owner'].includes(post.roleCode);
const isDenied = err => !!err && (err.postInvalid || [err.code, err.status, err.statusCode].some(c => [401, 403, 1103000002].includes(Number(c))));
const isUnavailable = err => !!err && [err.code, err.status, err.statusCode].some(c => Number(c) === 404);
const isMoneyUnit = u => u === '元' || u === '万元' || u === '万';

function formatMetric(raw) {
  if (!raw || typeof raw !== 'object') return { key: '', label: '—', value: '—', unit: '', known: false, caption: '', deltaText: '' };
  let value = '—', unit = String(raw.unit || '');
  // 金额缺失时 total 仍可能是笔数，不可附上金额单位。
  const money = isMoneyUnit(unit);
  const known = raw.known === true && (!money || typeof raw.centsExact === 'string' && /^-?\d+$/.test(raw.centsExact));
  if (known) {
    if (money) {
      const m = Home.money(raw.centsExact, true);
      value = m.value;
      unit = m.unit;
    } else if (raw.total != null && /^\d+$/.test(String(raw.total))) {
      value = String(raw.total);
    } else if (raw.value != null && raw.value !== '') {
      value = String(raw.value);
    }
  }
  const deltaText = known && typeof raw.deltaText === 'string' ? raw.deltaText : '';
  const deltaTone = deltaText.startsWith('↑') || deltaText.startsWith('+') ? 'up' : deltaText.startsWith('↓') || deltaText.startsWith('-') ? 'down' : '';
  return {
    key: String(raw.key || ''),
    label: String(raw.label || '—'),
    value,
    unit: known ? unit : '',
    known,
    caption: typeof raw.caption === 'string' && raw.caption ? raw.caption : known ? '' : '待核实',
    deltaText,
    deltaTone,
    tone: ['red', 'amber', 'green', 'brand'].includes(raw.tone) ? raw.tone : ''
  };
}

function formatHHMMShanghai(iso) {
  if (typeof iso !== 'string' || iso.length < 16) return '';
  if (/[Zz]|[+-]\d{2}:?\d{2}$/.test(iso)) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) return new Date(ms + 8 * 3600000).toISOString().slice(11, 16);
  }
  const t = iso.slice(11, 16);
  return /^\d{2}:\d{2}$/.test(t) ? t : '';
}

function safeTargetUrl(raw, line, post) {
  if (!raw) return '';
  // 老板只走现有只读账务入口，不进入财务办理页。
  if (line === 'FIN' && canReadOverview(post)) {
    const month = todayShanghai().slice(0, 7);
    if (raw.sourceId === 'overdueDue') return Home.detailUrl('owner', 'dueReceipt', month) + '&overdue=1';
    if (raw.sourceId === 'reimbursements') return Home.detailUrl('owner', 'reimbursements', month);
    if (raw.sourceId === 'unassigned') return '/pages/admin/cash-ledger/index?period=' + month;
    return '';
  }
  // 旧快照风险条只在旧地址中保留项目编号，明细行则把节点编号放在 key。
  const oldProject = '/pages/build/project/index?id=';
  const legacy = raw.targetUrl || raw.url;
  if (line === 'ENG' && typeof legacy === 'string' && legacy.startsWith(oldProject)) {
    const project = legacy.slice(oldProject.length);
    const node = raw.sourceId || raw.key;
    if (!isId(project) || (raw.projectId && raw.projectId !== project) || !isId(node)) return '';
    return sourceUrl({ source_type: 'node', project_id: project, source_id: node }, 'engineering');
  }
  if (typeof raw.targetUrl === 'string' && /^\/pages\/[a-z0-9/_-]+(?:\?[^\s#]*)?$/i.test(raw.targetUrl) && !raw.targetUrl.includes('..')) return raw.targetUrl;
  if (raw.sourceType) {
    const role = LINE_META[line]?.role || 'business';
    return sourceUrl({
      source_type: raw.sourceType,
      source_id: raw.sourceId || raw.id || '',
      id: raw.id || raw.sourceId || '',
      customer_id: raw.customerId || '',
      project_id: raw.projectId || '',
      stage_id: raw.stageId || '',
      stage_code: raw.stageCode || ''
    }, role, raw.metricKey || '', raw.periodKey || '');
  }
  return '';
}

function detailUrl(line, reportType, periodKey, id) {
  const qs = ['line=' + encodeURIComponent(line), 'type=' + encodeURIComponent(reportType)];
  if (periodKey) qs.push('period=' + encodeURIComponent(periodKey));
  if (isId(id)) qs.push('id=' + encodeURIComponent(id));
  return '/pages/admin/work-reports/index?' + qs.join('&');
}

const isLive = raw => raw.status === 'LIVE' || raw.mode === 'LIVE' || raw.mode === 'LIVE_PERSONAL'
  || !isId(raw.reportId || raw.id);

function badgeOf(raw, line, reportType) {
  if (raw.status === 'ARCHIVED') return { text: '已归档 V' + (Number(raw.version) || 1), tone: 'green' };
  if (isLive(raw)) return { text: '实时预览', tone: 'soft' };
  const hhmm = formatHHMMShanghai(raw.generatedAt);
  if (hhmm) return { text: hhmm + ' 已生成', tone: 'green' };
  return { text: (reportType === 'DAILY' ? LINE_META[line]?.dailyAt || '' : '定期') + ' 已生成', tone: 'green' };
}

function normalizeCard(raw, expected = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const line = expected.line || raw.line;
  const reportType = expected.reportType || raw.reportType;
  if (!validLine(line) || !validType(reportType)) return null;
  if (raw.line && raw.line !== line || raw.reportType && raw.reportType !== reportType
      || raw.periodKey && expected.periodKey && raw.periodKey !== expected.periodKey) return null;
  if (!Array.isArray(raw.highlights)) return null;
  const meta = LINE_META[line], tm = typeMeta(reportType), health = healthMeta(raw.healthStatus);
  const top = raw.topAlert && typeof raw.topAlert === 'object' ? {
    severity: ['RED', 'AMBER', 'GREEN'].includes(raw.topAlert.severity) ? raw.topAlert.severity.toLowerCase() : health.tone,
    text: String(raw.topAlert.text || ''),
    url: safeTargetUrl(raw.topAlert, line, expected.post)
  } : null;
  const receipt = raw.pushReceipt && typeof raw.pushReceipt === 'object' ? {
    visible: raw.pushReceipt.visible === true,
    statusText: String(raw.pushReceipt.statusText || ''),
    bossRead: raw.pushReceipt.bossRead === true
  } : { visible: false, statusText: '系统自动汇总', bossRead: false };
  return {
    id: isId(raw.id) ? raw.id : '',
    line,
    title: meta.title,
    reportType,
    periodKey: String(raw.periodKey || expected.periodKey || defaultPeriodKey(reportType)),
    periodLabel: periodLabel(reportType, String(raw.periodKey || expected.periodKey || '')),
    version: Number(raw.version) > 0 ? Number(raw.version) : 1,
    mode: String(raw.mode || 'SNAPSHOT'),
    health,
    badge: badgeOf(raw, line, reportType),
    summaryTag: tm.summaryTag,
    summaryText: String(raw.summaryText || '暂无本周期汇总数据'),
    highlights: raw.highlights.slice(0, 3).map(formatMetric),
    topAlert: top && top.text ? top : null,
    pushReceipt: receipt,
    detailUrl: detailUrl(line, reportType, String(raw.periodKey || expected.periodKey || ''), isId(raw.id) ? raw.id : '')
  };
}

function normalizeOverview(raw, expected = {}) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.lines)) return null;
  const reportType = expected.reportType || raw.reportType;
  if (!validType(reportType) || raw.reportType && raw.reportType !== reportType
      || raw.periodKey && expected.periodKey && raw.periodKey !== expected.periodKey) return null;
  const order = ['BIZ', 'ENG', 'FIN'];
  const map = new Map(raw.lines.filter(Boolean).map(item => [item.line, item]));
  const lines = order.map(code => {
    const item = map.get(code), meta = LINE_META[code];
    if (!item || item.periodKey && item.periodKey !== (raw.periodKey || expected.periodKey)) {
      return {
        line: code, mark: meta.mark, title: meta.short + '报告', ready: false,
        health: HEALTH_META.UNKNOWN, metaText: reportType === 'DAILY' ? '预计 ' + meta.dailyAt + ' 生成' : '待生成',
        metrics: [], hasMetrics: false, alertText: '暂未生成本周期报告', actionLabel: '查看',
        cardTone: '', url: detailUrl(code, reportType, expected.periodKey || '')
      };
    }
    const health = healthMeta(item.healthStatus);
    const hhmm = formatHHMMShanghai(item.generatedAt);
    const live = isLive(item);
    return {
      line: code,
      id: isId(item.reportId || item.id) ? String(item.reportId || item.id) : '',
      mark: meta.mark,
      title: meta.short + '报告',
      ready: true, live,
      health,
      cardTone: health.key === 'RED' ? 'alert' : health.key === 'AMBER' ? 'warn' : '',
      metaText: live ? '实时预览 · 未归档' : [hhmm ? hhmm + ' 已生成' : '已生成', item.ownerName || ''].filter(Boolean).join(' · '),
      metrics: Array.isArray(item.metrics) ? item.metrics.slice(0, 3).map(formatMetric) : [],
      hasMetrics: Array.isArray(item.metrics) && item.metrics.length > 0,
      alertText: String(item.alertText || (health.key === 'GREEN' ? '当前运行正常' : '点击查看详情')),
      actionLabel: String(item.actionLabel || (health.key === 'GREEN' ? '详情' : meta.action)),
      url: detailUrl(code, reportType, String(item.periodKey || raw.periodKey || expected.periodKey || ''), isId(item.reportId || item.id) ? String(item.reportId || item.id) : '')
    };
  });
  const complete = raw.complete !== false && lines.every(l => l.ready && !l.live);
  const pending = lines.filter(l => !l.ready || l.live).map(l => LINE_META[l.line].short);
  return {
    reportType, complete,
    summaryNote: complete ? '三线报告已生成' : pending.length ? pending.join('、') + '待归档' : '三线报告待汇总',
    periodKey: String(raw.periodKey || expected.periodKey || defaultPeriodKey(reportType)),
    periodLabel: periodLabel(reportType, String(raw.periodKey || expected.periodKey || '')),
    mergedText: complete && typeof raw.mergedAt === 'string' && raw.mergedAt.length >= 16 ? raw.mergedAt.slice(5, 16).replace('T', ' ') : '',
    pills: lines.map(l => ({ line: l.line, text: LINE_META[l.line].short + ' · ' + (l.ready ? (l.health.key === 'GREEN' ? '正常' : l.health.label) : '待生成'), tone: l.ready ? l.health.tone : 'muted' })),
    lines
  };
}

function normalizeDetail(raw, expected = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const line = expected.line || raw.line;
  const reportType = expected.reportType || raw.reportType;
  if (!validLine(line) || !validType(reportType)) return null;
  if (raw.line && raw.line !== line || raw.reportType && raw.reportType !== reportType
      || raw.periodKey && expected.periodKey && raw.periodKey !== expected.periodKey) return null;
  const meta = LINE_META[line], tm = typeMeta(reportType), health = healthMeta(raw.healthStatus);
  const metrics = Array.isArray(raw.metrics) ? raw.metrics.map(formatMetric) : [];
  const alerts = Array.isArray(raw.alerts) ? raw.alerts.filter(Boolean).map((a, i) => ({
    key: String(a.sourceId || a.id || i),
    severity: ['RED', 'AMBER', 'GREEN'].includes(a.severity) ? a.severity.toLowerCase() : 'amber',
    title: String(a.title || a.text || ''),
    subtitle: [a.subtitle, line === 'FIN' && canReadOverview(expected.post)
      ? (a.sourceId === 'unassigned' ? '进入资金概况按月核对' : '查看当前待办明细') : ''].filter(Boolean).join(' · '),
    url: safeTargetUrl(a, line, expected.post)
  })) : [];
  const sections = Array.isArray(raw.sections) ? raw.sections.filter(Boolean).map((s, i) => {
    const rows = Array.isArray(s.rows) ? s.rows.map((r, j) => ({
      key: String(r.key || j),
      label: String(r.label || ''),
      value: String(r.value ?? '—'),
      secondary: String(r.secondary || ''),
      width: Math.max(0, Math.min(100, Number(r.width) || 0)),
      incomeWidth: Math.max(0, Math.min(100, Number(r.incomeWidth) || 0)),
      paidWidth: Math.max(0, Math.min(100, Number(r.paidWidth) || 0)),
      incomeText: String(r.incomeText || ''),
      paidText: String(r.paidText || ''),
      rate: String(r.rate || ''),
      url: safeTargetUrl(r, line, expected.post)
    })) : [];
    return {
      key: String(s.key || i),
      title: String(s.title || ''),
      kind: ['funnel', 'bars', 'table', 'list', 'grid'].includes(s.kind) ? s.kind : 'list',
      note: String(s.note || ''),
      rows,
      isEmpty: rows.length === 0
    };
  }) : [];
  const versions = Array.isArray(raw.versions) ? raw.versions.filter(v => v && isId(v.id)).map(v => ({
    id: String(v.id),
    label: 'V' + (Number(v.version) || 1) + (v.isLatest ? '（最新）' : ''),
    generatedAt: typeof v.generatedAt === 'string' ? v.generatedAt.slice(5, 16).replace('T', ' ') : ''
  })) : [];
  return {
    id: isId(raw.id) ? raw.id : '',
    line,
    title: meta.title,
    reportType,
    periodKey: String(raw.periodKey || expected.periodKey || ''),
    periodLabel: periodLabel(reportType, String(raw.periodKey || expected.periodKey || '')),
    version: Number(raw.version) > 0 ? Number(raw.version) : 1,
    statusText: isLive(raw) ? '实时预览 · 未归档' : raw.status === 'ARCHIVED' ? '已归档 V' + (Number(raw.version) || 1) : '自动快照 V' + (Number(raw.version) || 1),
    cutoffNote: String(raw.cutoffNote || '口径：系统现有字段自动聚合 · 北京时间'),
    health,
    summaryTag: tm.summaryTag,
    summaryText: String(raw.summaryText || ''),
    metrics,
    alerts,
    sections,
    versions
  };
}

function initialState(line, reportType = 'DAILY') {
  const meta = LINE_META[line] || LINE_META.BIZ;
  return {
    line: meta.key, title: meta.title, reportType, periodKey: defaultPeriodKey(reportType),
    status: 'idle', card: null, overview: null, message: '', sessionGen: 0, postKey: ''
  };
}

module.exports = {
  TYPE_TABS, LINE_META, HEALTH_META,
  isId, validType, validLine, validDay, validMonth, validWeek,
  todayShanghai, weekKeyOf, defaultPeriodKey, periodLabel, formatHHMMShanghai,
  postKeyOf, canReadLine, canReadOverview, isDenied, isUnavailable,
  formatMetric, normalizeCard, normalizeOverview, normalizeDetail,
  detailUrl, safeTargetUrl, initialState
};
