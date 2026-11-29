const session = require('./session');
const api = require('./api');
const http = require('../../api/http');
const apiScope = require('../../utils/api-scope');
const { day } = require('../../utils/finance-date');
const { formatTime } = require('../../utils/platform-messages');

const tools = [
  ['AI_VIDEO', 'AI 视频', '/assets/home-video-icon.png'],
  ['AI_COPY', 'AI 文案', '/assets/icons/profile-file-text.svg'],
  ['INSPIRATION', '灵感库', '/assets/studio-image.png'],
  ['QUICK_BUDGET', '快速预算', '/assets/account-chart.jpg']
];
const unavailable = '—';
const count = value => Number.isSafeInteger(value) && value >= 0 ? String(value) : unavailable;

function checkedMonth(month, latest) {
  if (typeof month !== 'string' || month.length !== 7 || !day(month + '-01') || month < '1900-01' || month > latest)
    throw Error('请选择有效的统计月份');
  return month;
}

// Contract aggregates are integer-cent strings and may exceed the safe range of Number.
function signedAmount(cents) {
  if (typeof cents !== 'string' || !/^-?\d+$/.test(cents)) throw Error('签约金额格式有误，请重试');
  const digits = cents.replace(/^-/, '').padStart(3, '0');
  return (cents.startsWith('-') ? '-' : '') + digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + digits.slice(-2);
}

function trendPoints(rows) {
  if (!Array.isArray(rows) || rows.length !== 6) throw Error('趋势数据不完整，请重试');
  const values = rows.map(p => count(p.value) === unavailable ? null : p.value);
  const max = Math.max(1, ...values.filter(v => v != null));
  return rows.map((p, i) => {
    const value = values[i], next = values[i + 1];
    // The chart's height is 30% of its width. The six points span 90% horizontally.
    const y = value === null ? null : 90 - 75 * value / max;
    const delta = next == null || value == null ? null : -75 * (next - value) / max;
    return { period: p.period, month: Number(p.period.slice(5)) + '月', value: count(value), x: 5 + i * 18, y,
      angle: delta == null ? null : Math.atan(delta * 0.30 / 18) * 180 / Math.PI };
  });
}

function viewOf(data, companyId, brandId, period) {
  const row = data?.franchise?.metrics, area = data?.franchise?.region;
  if (data?.readOnly !== true || !row || api.id(row.companyId) !== companyId ||
      data.scope?.period !== period || (data.scope.brandId ?? null) !== brandId ||
      (brandId && row.brandId !== brandId)) throw Error('门店或统计范围不匹配，请重试');
  if (!area || !data.engineering || !data.dataQuality || !Array.isArray(row.services))
    throw Error('门店概况数据不完整，请重试');
  const region = [...new Set([area.provinceName, area.cityName, area.districtName].filter(Boolean))].join(' · ');
  const growth = row.newCustomersMoM;
  const engineering = data.engineering;
  const services = tools.map(([key, name, icon]) => {
    const usage = row.services.find(item => item.serviceCode === key);
    if (!usage) throw Error('工具使用记录不完整，请重试');
    return { key, name, icon, value: usage.count == null ? '暂无记录' : count(usage.count) + ' 次',
      last: formatTime(usage.lastUsedAt) };
  });
  return { name: row.name, brand: row.brandState === 'RESOLVED' ? row.brandName : (row.brandState === 'AMBIGUOUS' ? '品牌待核对' : '未关联品牌'),
    region: region || '地区待核对', customers: count(row.newCustomers), contracts: count(row.signedContracts),
    growth: Number.isFinite(growth) ? (growth > 0 ? '+' : '') + growth + '%' : unavailable,
    amount: signedAmount(row.signedAmountCents), services, trend: trendPoints(data.newCustomerTrend),
    engineering: [['当前在建', engineering.building], ['本期开工', engineering.started], ['本期完工', engineering.completed]]
      .map(([label, value]) => ({ label, value: count(value) })),
    incompleteEngineering: data.dataQuality.unverifiedStartFacts > 0 || data.dataQuality.unverifiedCompletionFacts > 0,
    usageObservedOnly: data.dataQuality.usageCountsAreObservedOnly === true };
}

Page({
  data: { detail: null, period: '', latestMonth: '', loading: false, ready: false, error: '' },
  onLoad(options = {}) {
    this._route = options;
    this._routeScope = apiScope();
    const latestMonth = day(Date.now()).slice(0, 7);
    this.setData({ latestMonth, period: options.period || latestMonth });
  },
  onShow() { return this.reload(); },
  onHide() { session.hide(this); },
  onUnload() { session.hide(this); },
  clearPrivate() { this.setData({ detail: null, ready: false, loading: false, error: '' }); },
  async reload() {
    this.clearPrivate();
    const ticket = session.start(this), post = session.current();
    if (post?.roleCode !== 'hq-admin' || this._routeScope !== ticket.scope)
      return this.setData({ error: '请使用总部管理员身份，从工作台重新打开门店' });
    this.setData({ loading: true });
    try {
      const period = checkedMonth(this.data.period, this.data.latestMonth);
      const companyId = api.id(this._route.companyId);
      const brandId = this._route.brandId ? api.id(this._route.brandId) : null;
      const context = await api.context();
      if (!session.context(this, ticket, context)) return;
      if (!context.companies?.some(c => String(c.id) === companyId && (!brandId || String(c.brandId) === brandId)))
        throw { code: 403, message: '门店不在当前总部的查询范围' };
      const result = await http.get(api.PREFIX + '/franchises/' + companyId, { period, ...(brandId ? { brandId } : {}) });
      if (!session.alive(this, ticket)) return;
      this.setData({ detail: viewOf(result, companyId, brandId, period), ready: true, loading: false });
    } catch (error) { session.fail(this, ticket, error); }
  },
  changeMonth(event) {
    const period = event.detail.value;
    if (period === this.data.period) return;
    this.setData({ period });
    return this.reload();
  }
});
