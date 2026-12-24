const http = require('../../../api/http');
const reportsApi = require('../../../api/franchise/reports');
const WR = require('../../../utils/work-reports');
const nav = require('../../../utils/page-navigation');

const currentPost = () => { try { return http.token() ? require('../../../api/auth').currentApiPost() : null; } catch (_) { return null; } };
const scopeOf = post => http.sessionGeneration() + ':' + WR.postKeyOf(post);

function pickerDateOf(type, key) {
  if (type === 'MONTHLY') return WR.validMonth(key) ? key : WR.todayShanghai().slice(0, 7);
  if (WR.validDay(key)) return key;
  const today = WR.todayShanghai();
  if (type !== 'WEEKLY' || !WR.validWeek(key) || key === WR.weekKeyOf(today)) return today;
  // 历史链接只有周号。ISO 第一周包含 1 月 4 日，以该周周一为起点。
  const monday = new Date(key.slice(0, 4) + '-01-04T00:00:00Z');
  monday.setUTCDate(4 - (monday.getUTCDay() + 6) % 7 + (Number(key.slice(6)) - 1) * 7);
  const day = monday.toISOString().slice(0, 10);
  return WR.weekKeyOf(day) === key ? day : today;
}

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
    receiptError: '',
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
    const scope = scopeOf(currentPost());
    if (this.__scope && this.__scope !== scope) {
      this.__readId = '';
      this.setData({ reportId: '', detail: null, periods: [], periodIndex: 0, versionLabels: [], versionIndex: 0 });
    }
    this.__scope = scope;
    this.loadReport();
    this.loadPeriods();
  },
  onHide() {
    this.__periodRequest = null;
    this.__gen = (this.__gen || 0) + 1;
  },
  onUnload() {
    this.__periodRequest = null;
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
    if (!key) return;
    if (key === this.data.periodKey) {
      if (this.data.reportType === 'WEEKLY') this.setData({ pickerDate: value });
      return;
    }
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
    const request = this.__periodRequest = {};
    const current = () => this.__periodRequest === request && scopeOf(currentPost()) === scope
      && this.data.line === line && this.data.reportType === reportType;
    reportsApi.periods(line, reportType, 12).then(rows => {
      if (!current() || !Array.isArray(rows)) return;
      // 主管接口只列出归档快照，补入当前实时周期和深链选中的历史周期。
      const keys = rows.map(item => typeof item === 'string' ? item : item?.periodKey).filter(Boolean);
      if (!keys.length) {
        this.setData({ periods: [], periodIndex: 0 });
        return;
      }
      const periods = Array.from(new Set([WR.defaultPeriodKey(reportType), ...keys, this.data.periodKey]))
        .sort().reverse().map(key => ({ key, label: WR.periodLabel(reportType, key) }));
      const periodIndex = periods.findIndex(p => p.key === this.data.periodKey);
      this.setData({ periods, periodIndex });
    }).catch(() => {
      // 列表不可用时回退到原生日历，仍按服务端校验所选日期。
      if (current()) this.setData({ periods: [], periodIndex: 0 });
    });
  },
  loadReport() {
    const post = currentPost();
    const { line, reportType, periodKey, reportId } = this.data;
    if (!WR.canReadLine(post, line)) {
      this.__periodRequest = null;
      this.setData({ status: 'denied', detail: null, periods: [], periodIndex: 0, versionLabels: [], message: '当前身份无权查看该板块报告' });
      return;
    }
    const gen = this.__gen = (this.__gen || 0) + 1;
    const scope = scopeOf(post);
    this.setData({ status: 'loading', message: '', receiptError: '' });
    const req = reportId ? reportsApi.getById(reportId) : reportsApi.detail(line, reportType, periodKey);
    req.then(raw => {
      if (this.__gen !== gen || scopeOf(currentPost()) !== scope) return;
      const detail = WR.normalizeDetail(raw, { line, reportType, periodKey, post });
      if (!detail || reportId && detail.id !== reportId) {
        this.setData({ status: 'empty', detail: null, message: '本周期报告尚未生成' });
        return;
      }
      const versionLabels = detail.versions.map(v => v.label + (v.generatedAt ? ' · ' + v.generatedAt : ''));
      const versionIndex = Math.max(0, detail.versions.findIndex(v => v.id === detail.id));
      this.setData({ status: 'ready', detail, versionLabels, versionIndex });
      if (detail.id && WR.canReadOverview(post) && this.__readId !== detail.id) {
        const current = () => this.__gen === gen && scopeOf(currentPost()) === scope;
        reportsApi.markRead(detail.id).then(() => {
          if (current()) this.__readId = detail.id;
        }).catch(() => {
          if (current()) this.setData({ receiptError: '已读回执未同步，刷新报告重试' });
        });
      }
    }).catch(err => {
      if (this.__gen !== gen || scopeOf(currentPost()) !== scope) return;
      if (WR.isDenied(err)) {
        this.__periodRequest = null;
        this.setData({ status: 'denied', detail: null, periods: [], periodIndex: 0, versionLabels: [], message: '当前身份无权查看该板块报告' });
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
