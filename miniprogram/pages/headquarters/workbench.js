const http = require('../../api/http');
const api = require('./api');
const { context: catalog } = require('./model');
const S = require('./session');
const { dashboard } = require('./workbench-model');
const { draw } = require('./workbench-trend');
const { validPeriod } = require('./period');
const navigation = require('../../utils/page-navigation');
const metricQuery = {
  all: {}, used: { usageStatus: 'USED' }, signed: { signedStatus: 'SIGNED' },
  customers: { sort: 'NEW_CUSTOMERS' }, contracts: { sort: 'SIGNED_CONTRACTS' }, amount: { sort: 'SIGNED_AMOUNT' }
};
const empty = () => ({ brands: [], brandName: '全部品牌', brandIndex: 0, view: null, loading: false, ready: false,
  error: '', monthSheetOpen: false, trend: 'newCustomers', points: [], chartVisible: false });
Page({
  data: empty(),
  clearPrivate() {
    this.setData(empty());
  },
  onHide() { S.hide(this); },
  onUnload() { S.hide(this); },
  onShow() {
    const previous = this.__visibleFlight;
    if (previous && S.alive(this, previous.ticket)) return previous.promise;
    const request = this.reload();
    const flight = this.__visibleFlight = { ticket: S.ticket(this) };
    return flight.promise = request.finally(() => {
      if (this.__visibleFlight === flight) this.__visibleFlight = null;
    });
  },
  async reload() {
    this.clearPrivate();
    const ticket = S.start(this);
    if (S.current()?.roleCode !== 'hq-admin') return this.setData({ error: '请使用有效的总部管理员身份进入' });
    if (this._filterScope !== ticket.scope) this._filters = {};
    this._filterScope = ticket.scope;
    this.setData({ loading: true });
    try {
      const ctx = await api.context();
      if (!S.context(this, ticket, ctx)) return;
      const brands = [{ id: '', name: '全部品牌' }, ...catalog(ctx).brands];
      const brandIndex = brands.findIndex(b => b.id === (this._filters.brandId || ''));
      if (brandIndex < 0) { delete this._filters.brandId; }
      const index = Math.max(0, brandIndex);
      this.setData({ brands, brandIndex: index, brandName: brands[index].name, ready: true });
      await this.loadDashboard();
    } catch (error) { S.fail(this, ticket, error); }
  },
  async loadDashboard() {
    const ticket = S.ticket(this);
    if (!this._hqContext || !S.alive(this, ticket)) return;
    const request = this._request = (this._request || 0) + 1;
    const filters = { ...this._filters };
    this.setData({ view: null, points: [], chartVisible: false, loading: true, error: '' });
    try {
      const result = await http.get(api.PREFIX + '/dashboard', filters);
      if (!S.alive(this, ticket) || this._request !== request) return;
      const view = dashboard(result, filters);
      this.setData({ view, loading: false, points: view.trends[this.data.trend] }, () => this.renderTrend());
    } catch (error) {
      if (request === this._request || error?.postInvalid || [401, 403].includes(Number(error?.code))) S.fail(this, ticket, error);
    }
  },
  selectBrand(event) {
    const index = Number(event.detail.value), brand = this.data.brands[index];
    if (!brand || !S.alive(this, S.ticket(this))) return;
    if (brand.id) this._filters.brandId = brand.id; else delete this._filters.brandId;
    this.setData({ brandIndex: index, brandName: brand.name });
    return this.loadDashboard();
  },
  selectPeriod(event) {
    const period = event.detail.value;
    if (!this.data.view || !S.alive(this, S.ticket(this)) || !validPeriod(period, this.data.view.endMonth) || period === this.data.view.period) return;
    this._filters.period = period;
    return this.loadDashboard();
  },
  selectTrend(event) {
    const key = event.currentTarget.dataset.key;
    if (!this.data.view || !S.alive(this, S.ticket(this)) || !['newCustomers', 'usedFranchises'].includes(key)) return;
    this.setData({ trend: key, points: this.data.view.trends[key], chartVisible: false }, () => this.renderTrend());
  },
  toggleMonthSheet(event) {
    const monthSheetOpen = event.detail.visible;
    this.setData({ monthSheetOpen, chartVisible: false }, () => {
      if (!monthSheetOpen) this.renderTrend();
    });
  },
  renderTrend() {
    const ticket = S.ticket(this), points = this.data.points;
    if (this.data.monthSheetOpen || !points.length || !wx.createSelectorQuery) return;
    wx.createSelectorQuery().in(this).select('#operating-trend').fields({ node: true, size: true }).exec(values => {
      if (this.data.monthSheetOpen || !S.alive(this, ticket) || this.data.points !== points) return;
      if (values?.[0]?.node && draw(values[0], points)) this.setData({ chartVisible: true });
    });
  },
  onResize() { this.renderTrend(); },
  openList(event) {
    const key = event.currentTarget.dataset.key || 'all';
    if (Object.prototype.hasOwnProperty.call(metricQuery, key)) this.open('franchises', metricQuery[key]);
  },
  openStore(event) {
    const row = this.data.view?.stores[Number(event.currentTarget.dataset.index)];
    if (row) this.open('franchise-detail', { companyId: row.id });
  },
  open(page, options) {
    if (!this.data.view || !S.alive(this, S.ticket(this))) return;
    const params = { ...this._filters, period: this.data.view.period, ...options };
    const query = Object.entries(params).map(([key, value]) => key + '=' + encodeURIComponent(value)).join('&');
    navigation.open('/pages/headquarters/' + page + '?' + query);
  }
});
