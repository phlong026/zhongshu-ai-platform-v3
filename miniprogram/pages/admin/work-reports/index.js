const http = require('../../../api/http');
const reportsApi = require('../../../api/franchise/reports');
const WR = require('../../../utils/work-reports');
const nav = require('../../../utils/page-navigation');

const currentPost = () => { try { return http.token() ? require('../../../api/auth').currentApiPost() : null; } catch (_) { return null; } };
const scopeOf = post => [http.sessionGeneration(), post?.tenantId || '', post?.orgId || '', post?.postId || '', post?.roleCode || ''].join(':');

const pickerDateOf = (type, key) => type === 'MONTHLY'
  ? (WR.validMonth(key) ? key : WR.todayShanghai().slice(0, 7))
  : (WR.validDay(key) ? key : WR.todayShanghai());

Page({
  data: {
    tabs: WR.TYPE_TABS,
    line: 'BIZ',
    title: '业务工作报告',
    reportType: 'DAILY',
    periodKey: WR.defaultPeriodKey('DAILY'),
    pickerDate: WR.todayShanghai(),
    reportId: '',
    status: 'loading',
    detail: null,
    message: '',
    periods: [],
    periodIndex: 0,
    versionLabels: [],
    versionIndex: 0
  },
  onLoad(options = {}) {
    const line = WR.validLine(options.line) ? options.line : 'BIZ';
    const reportType = WR.validType(options.type) ? options.type : 'DAILY';
    const periodKey = options.period ? decodeURIComponent(options.period) : WR.defaultPeriodKey(reportType);
    const reportId = WR.isId(options.id) ? String(options.id) : '';
    this.setData({ line, title: WR.LINE_META[line].title, reportType, periodKey, pickerDate: pickerDateOf(reportType, periodKey), reportId });
  },
  onShow() {
    this.loadReport();
    this.loadPeriods();
  },
  onHide() {
    this.__gen = (this.__gen || 0) + 1;
  },
  onUnload() {
    this.__gen = (this.__gen || 0) + 1;
  },
  switchType(e) {
    const type = e.currentTarget.dataset.type;
    if (!WR.validType(type) || type === this.data.reportType) return;
    const periodKey = WR.defaultPeriodKey(type);
    this.__readId = '';
    this.setData({ reportType: type, periodKey, pickerDate: pickerDateOf(type, periodKey), reportId: '', detail: null, periods: [], periodIndex: 0, versionLabels: [], versionIndex: 0 });
    this.loadReport();
    this.loadPeriods();
  },
  pickPeriod(e) {
    const idx = Number(e.detail.value);
    const chosen = this.data.periods[idx];
    if (!chosen || chosen.key === this.data.periodKey) return;
    this.__readId = '';
    this.setData({ periodIndex: idx, periodKey: chosen.key, pickerDate: pickerDateOf(this.data.reportType, chosen.key), reportId: '', detail: null, versionLabels: [], versionIndex: 0 });
    this.loadReport();
  },
  pickDate(e) {
    const value = String(e.detail.value || '');
    if (!value) return;
    const key = this.data.reportType === 'MONTHLY' ? value.slice(0, 7) : this.data.reportType === 'WEEKLY' ? WR.weekKeyOf(value) : value;
    if (!key || key === this.data.periodKey) return;
    this.__readId = '';
    this.setData({ periodKey: key, pickerDate: pickerDateOf(this.data.reportType, value), reportId: '', detail: null, versionLabels: [], versionIndex: 0 });
    this.loadReport();
  },
  pickVersion(e) {
    const idx = Number(e.detail.value);
    const version = this.data.detail?.versions?.[idx];
    if (!version || version.id === this.data.reportId) return;
    this.setData({ versionIndex: idx, reportId: version.id });
    this.loadReport();
  },
  loadPeriods() {
    const post = currentPost();
    if (!WR.canReadLine(post, this.data.line)) return;
    const { line, reportType } = this.data, scope = scopeOf(post);
    reportsApi.periods(line, reportType, 12).then(rows => {
      if (scopeOf(currentPost()) !== scope || this.data.line !== line || this.data.reportType !== reportType) return;
      if (!Array.isArray(rows)) return;
      const periods = rows.filter(Boolean).map(item => {
        const key = typeof item === 'string' ? item : String(item.periodKey || '');
        return { key, label: WR.periodLabel(reportType, key) };
      }).filter(p => p.key);
      const periodIndex = Math.max(0, periods.findIndex(p => p.key === this.data.periodKey));
      this.setData({ periods, periodIndex });
    }).catch(() => {});
  },
  loadReport() {
    const post = currentPost();
    const { line, reportType, periodKey, reportId } = this.data;
    if (!WR.canReadLine(post, line)) {
      this.setData({ status: 'denied', detail: null, message: '当前身份无权查看该板块报告' });
      return;
    }
    const gen = this.__gen = (this.__gen || 0) + 1;
    const scope = scopeOf(post);
    this.setData({ status: 'loading', message: '' });
    const req = reportId ? reportsApi.getById(reportId) : reportsApi.detail(line, reportType, periodKey);
    req.then(raw => {
      if (this.__gen !== gen || scopeOf(currentPost()) !== scope) return;
      const detail = WR.normalizeDetail(raw, { line, reportType, periodKey, post });
      if (!detail) {
        this.setData({ status: 'empty', detail: null, message: '本周期报告尚未生成' });
        return;
      }
      const versionLabels = detail.versions.map(v => v.label + (v.generatedAt ? ' · ' + v.generatedAt : ''));
      const versionIndex = Math.max(0, detail.versions.findIndex(v => v.id === detail.id));
      this.setData({ status: 'ready', detail, periodKey: detail.periodKey || periodKey, pickerDate: pickerDateOf(reportType, detail.periodKey || periodKey), versionLabels, versionIndex });
      if (detail.id && WR.canReadOverview(post) && this.__readId !== detail.id) {
        this.__readId = detail.id;
        reportsApi.markRead(detail.id).catch(() => {});
      }
    }).catch(err => {
      if (this.__gen !== gen || scopeOf(currentPost()) !== scope) return;
      if (WR.isDenied(err)) {
        this.setData({ status: 'denied', detail: null, message: '当前身份无权查看该板块报告' });
      } else if (WR.isUnavailable(err)) {
        this.setData({ status: 'unavailable', detail: null, message: '报告服务暂未开通，将在后端接口上线后自动生成' });
      } else {
        this.setData({ status: 'error', message: '报告加载失败，请重试' });
      }
    });
  },
  retry() {
    this.loadReport();
  },
  openSource(e) {
    const url = e.currentTarget.dataset.url;
    if (url) nav.open(url);
  },
  goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack({ delta: 1 });
    else nav.home();
  }
});
