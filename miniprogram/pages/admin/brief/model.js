/**
 * 老板经营简报 · 纯函数整形（零 wx / Storage / 网络）。
 *
 * 数据源（端点已存在，本批只做小程序接线）：
 * - 当月=实时：GET /franchise/performance/operating/analytics?period=YYYY-MM（不落快照）
 * - 历史月可归档：POST /franchise/performance/operating/snapshot（服务端仅接受过去月，1_116_000_008）
 * - 快照列表：GET /franchise/performance/operating/snapshots?period=（version/supersedes/asOf/note）
 *
 * 口径：analytics 金额一律为「分」，展示统一换元（¥ 前缀两位小数），与 Web /fr/dashboard 一致；
 * 账龄六桶固定顺序与 Web AGING_ORDER 对齐（未知桶忽略），付费构成负值原样保留（支出退回=冲减）。
 */
const DASH = '—';
const receivables = require('../../../utils/operating-receivables');

const AGING_ORDER = ['notDue', 'd1_30', 'd31_60', 'd61_90', 'd90Plus', 'undated'];
const AGING_LABEL = {
  notDue: '未到期',
  d1_30: '逾期 1-30 天',
  d31_60: '逾期 31-60 天',
  d61_90: '逾期 61-90 天',
  d90Plus: '逾期 90 天以上',
  undated: '未约定'
};
const INCOME_KIND_LABEL = { manual: '手工登记', design: '设计款', business: '业务回款', intercompany: '集团往来' };
const PAID_KIND_LABEL = { payment: '付款', refund: '客户退款', 'expense-refund': '支出退回' };

/** 归档截止说明（快照卡常驻文案，产品契约） */
const CUTOFF_NOTE = '归档截止说明：仅可归档已结束月份（当月为实时简报，不生成快照）；快照数据截止日=该月最后一天（asOf）；同月数据修订后再次归档将生成新版本（version+1），并以 supersedes 指向上一版本。';

const validPeriod = period => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(period || ''));

function periodLabel(period) {
  const value = String(period || '');
  if (!validPeriod(value)) return value;
  return value.slice(0, 4) + '年' + Number(value.slice(5, 7)) + '月';
}

function exactCents(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^-?\d+$/.test(value))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function sumCents(values) {
  let sum = 0;
  for (const value of values) {
    const cents = exactCents(value);
    if (cents === null || !Number.isSafeInteger(sum + cents)) return null;
    sum += cents;
  }
  return sum;
}

/** 分 → 元文本（¥ 前缀、千分位、两位小数；null/非法 → 占位符，负值保留负号） */
function centsText(cents) {
  const n = exactCents(cents);
  if (n === null) return DASH;
  const abs = Math.abs(n);
  return (n < 0 ? '-' : '') + '¥' + Math.floor(abs / 100).toLocaleString('en-US') + '.' + String(abs % 100).padStart(2,'0');
}

// Number(' ')、Number(false)、Number([]) 都会变成 0，但不是实际经营值。
function finiteRatio(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value))) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 0~1 比率 → 百分比文本（一位小数） */
function percentText(rate) {
  const n = finiteRatio(rate);
  if (n === null || !Number.isFinite(n * 100)) return DASH;
  return (n * 100).toFixed(1) + '%';
}

/** 倍数文本（资金覆盖） */
function ratioText(value) {
  const n = finiteRatio(value);
  if (n === null) return DASH;
  return n.toFixed(2) + '×';
}

/** 仅过去月份可归档（与后端 PerfOperatingService.snapshot 的 008 校验同口径） */
function isArchiveable(period, currentPeriod) {
  if (!validPeriod(period) || !validPeriod(currentPeriod)) return false;
  return String(period) < String(currentPeriod);
}

/** 归档按钮状态：当月禁用（实时口径），过去月可用；已有快照提示生成新版本 */
function archivePlan(input) {
  const source = input || {};
  const period = String(source.period || '');
  const currentPeriod = String(source.currentPeriod || '');
  const archiveable = isArchiveable(period, currentPeriod);
  if (!validPeriod(period)) {
    return { visible: true, disabled: true, label: '归档月度快照', reason: '月份不合法，无法归档' };
  }
  if (!archiveable) {
    return {
      visible: true,
      disabled: true,
      label: '归档月度快照',
      reason: '当月为实时简报，仅过去月份可归档'
    };
  }
  if (source.snapshotsStatus !== 'ready') {
    return { visible:true, disabled:true, label:'归档月度快照', reason:'归档列表未核实，重新加载后才能创建快照。' };
  }
  return {
    visible: true,
    disabled: false,
    label: source.hasSnapshot ? '重新归档（生成新版本）' : '归档本月快照',
    reason: source.hasSnapshot ? '已有归档，数据有修订时才生成新版本，旧版本保留。' : ''
  };
}

/** 1_116 归档错误码 → 中文文案（未识别透传 msg） */
function archiveErrorText(err) {
  const raw = err && (err.data || err);
  const code = raw && raw.code;
  const map = {
    1116000008: '只能归档过去月份：当月为实时简报，不生成快照',
    1116000002: '数据无修订，已有快照（未生成新版本）',
    1116000000: '当前岗位无权归档经营快照',
    1116000001: '归档内容不合法，请刷新后重试'
  };
  if (map[code]) return map[code];
  return (raw && raw.msg) || (err && err.message) || '归档失败，请稍后重试';
}

function trendRowText(row, maxCents) {
  const income = exactCents(row.incomeCents);
  const paid = exactCents(row.paidCents);
  const net = exactCents(row.netCents);
  const width = cents => (maxCents > 0 ? Math.max(0, Math.min(100, Math.round(Math.abs(cents) / maxCents * 100))) : 0);
  const month = validPeriod(row.period) ? Number(String(row.period).slice(5, 7)) + '月' : String(row.period || '');
  return {
    key: String(row.period || ''),
    period: String(row.period || ''),
    label: month,
    incomeText: centsText(income),
    paidText: centsText(paid),
    netText: centsText(net),
    incomeWidth: width(income),
    paidWidth: width(paid),
    netTone: net < 0 ? 'negative' : ''
  };
}

/** 收支构成（收入按合计占比；支出含负值，负项不参与占比只展示金额） */
function compositionBlock(rows, labels, withPercent) {
  const list = Array.isArray(rows) ? rows : [];
  const total = Array.isArray(rows) ? sumCents(list.map(row=>row.cents)) : null;
  return {
    rows: list.map((row, index) => {
      const cents = exactCents(row.cents);
      const kind = String(row.kind || '');
      return {
        key: kind + '-' + index,
        label: labels[kind] || kind || '未分类',
        valueText: centsText(cents),
        percentText: withPercent && total > 0 && cents >= 0 ? (cents / total * 100).toFixed(1) + '%' : '',
        negative: cents < 0
      };
    }),
    totalText: centsText(total),
    empty: list.length === 0
  };
}

function agingBlock(receivableAging, payableAging, note, receivableTotal, payableTotal) {
  const receivable = receivableAging || {};
  const payable = payableAging || {};
  const rows = AGING_ORDER.map(key => ({
    key,
    label: AGING_LABEL[key],
    receivableText: centsText(receivable[key]),
    payableText: centsText(payable[key])
  }));
  const sum = buckets => {
    const keys = AGING_ORDER.filter(key => Object.prototype.hasOwnProperty.call(buckets,key));
    return keys.length ? sumCents(keys.map(key => buckets[key])) : null;
  };
  const notes = note ? ['应收账龄仅含已核期次。' + note] : [];
  // 同源余额已留存时，只核对相同口径（包括已核小计）。旧版未留余额不凭空补桶。
  const totalText = (buckets, expected, label) => {
    const total = sum(buckets);
    const balance = exactCents(expected);
    if (total !== null && balance !== null && total !== balance) {
      notes.push(label + '账龄合计与余额不一致，待核。');
      return DASH;
    }
    return centsText(total);
  };
  const receivableTotalText = totalText(receivable, receivableTotal, '应收');
  const payableTotalText = totalText(payable, payableTotal, '应付');
  return { rows, note: notes.join(' '), receivableTotalText, payableTotalText };
}

/** 快照列表：版本倒序、supersedes 雪花 id 解析为版本号、asOf/备注/截止说明 */
function snapshotRows(list) {
  const rows = (Array.isArray(list) ? list.slice() : []).sort((a, b) => Number(b.version) - Number(a.version));
  const versionById = {};
  for (const row of rows) versionById[String(row.id)] = Number(row.version);
  return rows.map(row => {
    const supersedes = row.supersedes === null || row.supersedes === undefined ? '' : String(row.supersedes);
    return {
      key: 'snap-' + String(row.id),
      id: String(row.id),
      versionText: 'v' + (Number(row.version) || 0),
      asOfText: row.asOf ? String(row.asOf) : DASH,
      relationText: supersedes ? ('替代 ' + (versionById[supersedes] ? 'v' + versionById[supersedes] : '#' + supersedes)) : '首版',
      noteText: String(row.note || '').trim() || DASH
    };
  });
}

function snapshotSection(input) {
  const source = input || {};
  const status = source.snapshotsStatus || 'idle';
  const rows = snapshotRows(source.snapshots);
  return {
    status,
    message: status === 'error' ? '快照列表加载失败，可下拉重试' : (status === 'loading' ? '快照加载中…' : ''),
    rows,
    empty: status === 'ready' && rows.length === 0,
    countText: status === 'ready' ? '共 ' + rows.length + ' 个版本' : '',
    cutoffNote: CUTOFF_NOTE
  };
}

/** 指标卡六项（与 Web /fr/dashboard 同字段，金额按元展示） */
function metricCards(operating, period) {
  const trend = Array.isArray(operating.trend) ? operating.trend : [];
  const current = trend.find(row => String(row.period) === String(period)) || {};
  const totals = operating.totals || {};
  const due = receivables(operating);
  const prefix = operating.asOf ? '当前' : '期末';
  return [
    { key: 'net', label: '所选月公司净现金', value: centsText(current.netCents), sub: '实际收付和退款' },
    { key: 'receivable', label: due.note ? '已核待收' : prefix + '待收余额', value: centsText(due.amount), sub: due.note || '合同及旧工程约定未收' },
    { key: 'payable', label: prefix + '应付余额', value: centsText(totals.payableOutstandingCents), sub: totals.payableHistoryUnverifiedCount ? '已核余额 · ' + totals.payableHistoryUnverifiedCount + ' 笔历史口径待核' : '未付应付' },
    { key: 'collection', label: prefix + '回款率', value: percentText(due.rate), sub: due.note ? '有待核期次，暂不计算' : '期次净实收 ÷ 期次约定总额' },
    { key: 'coverage', label: '资金覆盖', value: ratioText(totals.coverage), sub: '近6月净流入 ÷ 未付应付' },
    { key: 'net6', label: '近 6 月净流入', value: centsText(totals.net6MonthsCents), sub: '趋势合计' }
  ];
}

/**
 * 简报视图模型。
 * input: { period, currentPeriod, operating, snapshots, snapshotsStatus }
 * operating=null 表示 analytics 拉取失败（降级态：不伪造指标，保留月份/归档规则/快照说明）。
 */
function briefView(input) {
  const source = input || {};
  const period = String(source.period || '');
  const currentPeriod = String(source.currentPeriod || '');
  const operating = validPeriod(period) && validPeriod(currentPeriod) && period <= currentPeriod ? source.operating || null : null;
  const mode = period === currentPeriod ? 'live' : (isArchiveable(period, currentPeriod) ? 'archive' : 'future');
  const snapshots = snapshotSection(source);
  const view = {
    period,
    periodLabel: periodLabel(period),
    mode,
    cutoffText: operating?.asOf ? '截至 ' + operating.asOf : mode === 'live' ? '当月实时' : '截至所选月末',
    modeText: mode === 'live' ? '当月 · 实时简报' : (mode === 'archive' ? '历史月 · 实时查询' : '未开始月份'),
    modeNote: mode === 'live'
      ? '当月为实时口径：直读经营分析，不生成快照。'
      : (mode === 'archive'
        ? '按目前已核实记录重算所选月，非已归档金额。可在下方分别查看各版本。'
        : '该月份尚未开始，暂无经营数据。'),
    degraded: !operating,
    degradedText: operating ? '' : '经营数据加载失败，请稍后重试',
    metrics: [],
    trend: [],
    income: compositionBlock([], INCOME_KIND_LABEL, true),
    paid: compositionBlock([], PAID_KIND_LABEL, false),
    aging: agingBlock({}, {}),
    archive: archivePlan({ period, currentPeriod, snapshotsStatus:source.archiveListVerified===false?'error':snapshots.status, hasSnapshot:snapshots.rows.length > 0 }),
    snapshots
  };
  if (!operating) return view;

  const trend = Array.isArray(operating.trend) ? operating.trend : [];
  const maxCents = trend.reduce((max, row) => Math.max(max, Math.abs(Number(row.incomeCents) || 0), Math.abs(Number(row.paidCents) || 0)), 0);
  view.metrics = metricCards(operating, period);
  view.trend = trend.map(row => trendRowText(row, maxCents));
  view.income = compositionBlock(operating.incomeComposition, INCOME_KIND_LABEL, true);
  view.paid = compositionBlock(operating.paidComposition, PAID_KIND_LABEL, false);
  const due = receivables(operating);
  view.aging = agingBlock(due.aging, operating.payableAging, due.note, due.amount, operating.totals?.payableOutstandingCents);
  return view;
}

function monthEnd(period) {
  return new Date(Date.UTC(Number(period.slice(0,4)), Number(period.slice(5)), 0)).toISOString().slice(0,10);
}

// 历史接口未必有顶层月份。趋势可乱序、缺月，但其中最大月份必须是所选月，不能仅按“包含”认领总额。
function matchesPeriod(report, period) {
  if (!validPeriod(period) || !Array.isArray(report?.trend)) return false;
  if (report.period != null && report.period !== period) return false;
  if (report.asOf != null && (typeof report.asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(report.asOf)
      || report.asOf < period + '-01' || report.asOf > monthEnd(period))) return false;
  const months = new Set();
  for (const row of report.trend) {
    const month = row?.period;
    if (typeof month !== 'string' || !validPeriod(month) || month > period || months.has(month)) return false;
    months.add(month);
  }
  return months.has(period);
}

// Omitted fields in old snapshots stay unknown. A supplied, malformed amount corrupts this version only.
function readableAmounts(report) {
  const object = row => row && typeof row === 'object' && !Array.isArray(row);
  const supplied = (row, keys) => keys.every(key => !Object.prototype.hasOwnProperty.call(row,key) || exactCents(row[key]) !== null);
  if (!object(report?.totals) || !Array.isArray(report?.trend) || !supplied(report.totals, Object.keys(report.totals).filter(key => key.endsWith('Cents')))) return false;
  const totals = report.totals;
  for (const key of ['agreementReviewCount', 'payableHistoryUnverifiedCount']) {
    if (Object.hasOwn(totals,key)) {
      const count = exactCents(totals[key]);
      if (count===null || count<0) return false;
    }
  }
  if (Object.hasOwn(totals,'hasVerifiedTerms') && typeof totals.hasVerifiedTerms!=='boolean') return false;
  if (exactCents(totals.agreementReviewCount)>0 && (
    Object.hasOwn(totals,'receivableCents') ||
    totals.hasVerifiedTerms===true && (exactCents(totals.verifiedReceivableCents)===null || exactCents(totals.verifiedReceivableCents)<0)
  )) return false;
  if (!report.trend.every(r => object(r) && supplied(r,['incomeCents','paidCents','netCents']))) return false;
  for (const key of ['incomeComposition','paidComposition']) {
    const rows = report[key];
    if (rows != null && (!Array.isArray(rows) || !rows.every(object) || sumCents(rows.map(row=>row.cents)) === null)) return false;
  }
  for (const key of ['receivableAging','verifiedReceivableAging','payableAging']) {
    const buckets = report[key];
    if (buckets != null && (!object(buckets) || !supplied(buckets,AGING_ORDER))) return false;
  }
  return true;
}

function snapshotMatchesMonth(row, period) {
  return !!row && validPeriod(period) && row.asOf === monthEnd(period) && (row.period == null || row.period === period);
}

/** 已归档数据来自所选记录自身，绝不与实时数拼接。JSON 字符串为旧后端合同。 */
function archivedBrief(input,row) {
  let report = row.report;
  if (typeof report === 'string') {
    try { report = JSON.parse(report); } catch (_) { report = null; }
  }
  const period = input.period;
  const end = monthEnd(period);
  const valid = snapshotMatchesMonth(row, period) && exactCents(row.version) > 0
    && matchesPeriod(report, period) && (report.asOf == null || report.asOf === end) && readableAmounts(report);
  const result = briefView({...input, operating:valid ? {...report,asOf:undefined} : null});
  result.mode = 'frozen';
  result.modeText = '已归档 · v' + row.version;
  result.modeNote = valid ? '仅显示归档时保存的金额，不含归档后修订。' : '此版本不可读取，请核对原快照。';
  result.cutoffText = '归档截至 ' + end;
  result.degradedText = valid ? '' : '原快照缺失、月份不符或金额待核，不展示实时金额';
  result.archive = { disabled:true, label:'查看归档中' };
  return result;
}
module.exports = {
  matchesPeriod,
  readableAmounts,
  archivedBrief,
  DASH,
  AGING_ORDER,
  AGING_LABEL,
  CUTOFF_NOTE,
  validPeriod,
  periodLabel,
  centsText,
  percentText,
  ratioText,
  isArchiveable,
  archivePlan,
  archiveErrorText,
  snapshotRows,
  snapshotMatchesMonth,
  briefView
};
