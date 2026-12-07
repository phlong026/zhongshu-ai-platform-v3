const http = require('../../../api/http');
const auth = require('../../../api/auth');
const apiScope = require('../../../utils/api-scope');
const nav = require('../../../utils/page-navigation');
const { currentPeriod } = require('../../../utils/home-metrics');
const { downloadTicketFile } = require('../../../utils/b-asset-download');
const model = require('./model');

const base = '/franchise/finance/workbench';
const pageSize = 30;
const emptyRecord = { revisions: null, revisionError: '', revisionLoading: false, recordVerified: false };
const emptyEntries = { ...emptyRecord, rows: [], total: 0, rowsReady: false, more: false, rowError: '', rowsLoading: false, rowsLastSuccess: '', selected: null };
const empty = { ...emptyEntries, overview: null, overviewLoading: false, overviewError: '', lastSuccess: '', groupKey: 'ALL' };
const denied = error => error?.postInvalid || [error?.code, error?.status, error?.statusCode].some(code => [401, 403, 1103000002].includes(Number(code)));
const access = () => {
  const post = auth.currentApiPost();
  return post?.orgType === 'store' && ['boss', 'owner', 'finance', 'finance-lead'].includes(post.roleCode)
    && String(post.postId) === String(http.currentPostId()) ? apiScope() : '';
};
const errorText = (error, fallback) => error?.msg || error?.message || fallback;

Page({
  data: { period: '', latestPeriod: '', accessError: '', ...empty },
  onLoad(options = {}) {
    const latestPeriod = currentPeriod();
    this.options = { period: model.validMonth(options.period) && options.period <= latestPeriod ? options.period : latestPeriod };
    this.setData({ ...this.options, latestPeriod });
  },
  onShow() {
    this.visible = true;
    const scope = access();
    if (!scope) return this.clear('请使用本公司老板或财务岗位查看月度资金');
    if (scope !== this.scope) { this.clear(); this.scope = scope; }
    const refresh = this.refreshOnResume;
    this.refreshOnResume = false;
    if (refresh || !this.data.rowsReady || !this.data.overview) return this.reload();
  },
  onHide() {
    this.visible = false;
    this.overviewRequest = this.entriesRequest = this.recordRequest = null;
    this.setData({ overviewLoading: false, rowsLoading: false, revisionLoading: false });
  },
  onUnload() { this.onHide(); },
  onPullDownRefresh() { return this.reload().finally(() => wx.stopPullDownRefresh()); },
  clear(error = '') {
    this.scope = '';
    this.overviewRequest = this.entriesRequest = this.recordRequest = null;
    this.pageNo = 0;
    this.setData({ ...empty, accessError: error });
  },
  active() {
    if (!this.visible) return false;
    if (this.scope && this.scope === access()) return true;
    this.clear('工作身份已变化，请重新进入');
    return false;
  },
  current(field, request) {
    return this[field] === request && this.active();
  },
  reload() {
    if (!this.scope && this.visible) return Promise.resolve(this.onShow());
    return Promise.all([this.loadOverview(), this.loadEntries()]);
  },
  async loadOverview() {
    if (!this.active()) return;
    const request = this.overviewRequest = {}, period = this.data.period;
    this.setData({ overviewLoading: true, overviewError: '' });
    try {
      const data = await http.get(base + '/cash-overview', { period });
      if (!this.current('overviewRequest', request)) return;
      const overview = model.overview(data, period);
      this.setData({ overview, overviewLoading: false, lastSuccess: overview.generatedAt || model.time(Date.now()) });
    } catch (error) {
      if (!this.current('overviewRequest', request)) return;
      if (denied(error)) return this.clear('当前岗位无法查看月度资金');
      this.setData({ overviewLoading: false, overviewError: errorText(error, '资金汇总加载失败') });
    }
  },
  async loadEntries(append = false) {
    if (!this.active() || (append && (this.data.rowsLoading || !this.data.more))) return;
    const request = this.entriesRequest = {}, { period, groupKey } = this.data;
    const pageNo = append ? this.pageNo + 1 : 1;
    this.setData({ rowsLoading: true, rowError: '' });
    try {
      const data = await http.get(base + '/cash-entries', { period, groupKey, pageNo, pageSize });
      if (!this.current('entriesRequest', request)) return;
      const total = Number(data?.total);
      if (data?.total == null || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data.list) || (!data.list.length && pageNo === 1 && total > 0)) {
        throw Error('同月明细响应不完整，请重新加载');
      }
      if (!data.list.length && append && (pageNo - 1) * pageSize < total) throw Error('明细已变化，请下拉重新加载');
      const role = auth.currentApiPost().roleCode;
      const fresh = data.list.map(row => {
        const entry = model.entry(row, period, role);
        if (!entry.id) throw Error('同月明细原单编号无效，请重新加载');
        return entry;
      });
      const rows = append ? this.data.rows.concat(fresh) : fresh;
      this.pageNo = pageNo;
      if (!append) this.recordRequest = null;
      this.setData({ rows, total, more: pageNo * pageSize < total, rowsReady: true, rowsLoading: false, rowsLastSuccess: model.time(Date.now()),
        ...(!append ? { selected: null, ...emptyRecord } : {}) });
    } catch (error) {
      if (!this.current('entriesRequest', request)) return;
      if (denied(error)) return this.clear('当前岗位无法查看同月明细');
      this.failedAppend = append;
      this.setData({ rowsLoading: false, rowError: errorText(error, '同月明细加载失败') });
    }
  },
  month(event) {
    const period = event.detail.value;
    if (!model.validMonth(period) || period > this.data.latestPeriod || period === this.data.period || !this.active()) return;
    this.options = { period };
    this.pageNo = 0;
    this.recordRequest = null;
    this.setData({ ...empty, period });
    return this.reload();
  },
  group(event) {
    const groupKey = event.currentTarget.dataset.key;
    if (!this.active() || groupKey === this.data.groupKey) return;
    if (groupKey === 'UNDATED' ? !this.data.overview?.undated : groupKey !== 'ALL' && !this.data.overview?.groups.some(group => group.key === groupKey)) return;
    this.pageNo = 0;
    this.recordRequest = null;
    this.setData({ ...emptyEntries, groupKey });
    wx.pageScrollTo({ selector: '#cash-entries', duration: 150 });
    return this.loadEntries();
  },
  more() { return this.loadEntries(true); },
  retryRows() { return this.loadEntries(this.failedAppend); },
  select(event) {
    if (!this.active()) return;
    const row = this.data.rows.find(item => item.key === event.currentTarget.dataset.key);
    if (row) {
      this.recordRequest = null;
      this.setData({ ...emptyRecord, selected: this.data.selected?.key === row.key ? null : row });
    }
  },
  async loadRevisions() {
    const row = this.data.selected;
    if (!row || !this.active() || this.data.revisionLoading) return;
    const request = this.recordRequest = {};
    this.setData({ revisionLoading: true, revisionError: '' });
    try {
      const result = await http.get(base + '/cash-record', { period: this.data.period, type: row.type, id: row.id,
        ...(this.data.groupKey === 'UNDATED' ? { undated: true } : {}) });
      if (!this.current('recordRequest', request)) return;
      const revisions = model.revisions(result, row);
      const current = model.entry(result.row, this.data.period, auth.currentApiPost().roleCode);
      const index = this.data.rows.findIndex(item => item.key === row.key);
      if (index < 0) return this.setData({ revisionLoading: false });
      this.setData({ [`rows[${index}]`]: current, selected: current, revisions, revisionLoading: false, recordVerified: true });
    } catch (error) {
      if (!this.current('recordRequest', request)) return;
      if (denied(error)) return this.clear('当前岗位无法查看同月原单');
      this.setData({ revisionLoading: false, revisionError: errorText(error, '收款修订读取失败') });
    }
  },
  openProject(event) {
    if (!this.active()) return;
    const project = this.data.overview?.groups.find(group => group.key === event.currentTarget.dataset.key)?.projectId;
    if (!project) return;
    const path = event.currentTarget.dataset.action === 'accounting' ? '/pages/admin/accounting/index?projectId='
      : event.currentTarget.dataset.action === 'ledger' ? '/pages/admin/finance-desk/index?view=project&readOnly=1&id=' : '/pages/build/record/index?id=';
    nav.open(path + project);
  },
  openSource(event) {
    if (!this.active() || !this.data.selected) return;
    const { originalUrl, collectionUrl, contractUrl, assignmentUrl } = this.data.selected;
    const action = event.currentTarget.dataset.action;
    const url = { originalUrl, collectionUrl, contractUrl, assignmentUrl }[action];
    if (action === 'assignmentUrl' && url) this.refreshOnResume = true;
    if (url) nav.open(url);
  },
  async voucher() {
    const row = this.data.selected, scope = this.scope, voucherId = row?.voucherId;
    const alive = () => this.visible && scope === this.scope && this.active() && this.data.selected?.key === row?.key;
    if (!voucherId || !alive()) return;
    try {
      const ticket = await http.post('/franchise/assets/' + encodeURIComponent(voucherId) + '/download-tickets');
      if (!alive()) return;
      const file = await downloadTicketFile({ http, downloadUrl: ticket.downloadUrl, alive, label: '凭据' });
      if (!alive()) return;
      if (/^image\//i.test(file.contentType)) wx.previewImage({ urls: [file.tempFilePath] });
      else wx.openDocument({ filePath: file.tempFilePath, fileType: 'pdf', showMenu: true });
    } catch (error) {
      if (alive()) wx.showToast({ title: errorText(error, '凭据加载失败'), icon: 'none' });
    }
  }
});
