const http = require('../../../api/http');
const auth = require('../../../api/auth');
const apiScope = require('../../../utils/api-scope');
const nav = require('../../../utils/page-navigation');
const { currentPeriod } = require('../../../utils/home-metrics');
const { downloadTicketFile } = require('../../../utils/b-asset-download');
const model = require('./model');

const base = '/franchise/finance/workbench';
const pageSize = 30;
const emptyRecord = { showIds: false, revisions: null, revisionError: '', revisionLoading: false, recordVerified: false };
const emptyEntries = { ...emptyRecord, rows: [], total: 0, rowsReady: false, more: false, rowError: '', rowsLoading: false, rowsLastSuccess: '', selected: null };
const empty = {
  ...emptyEntries, overview: null, overviewLoading: false, overviewError: '', lastSuccess: '',
  groupKey: 'ALL', selectedGroup: null, view: 'summary', expandedType: '', cumulative: false, showSources: false,
  pendingEntry: null, pendingError: false
};
const financeRole = () => ['finance', 'finance-lead'].includes(auth.currentApiPost()?.roleCode);
const denied = error => error?.postInvalid || [error?.code, error?.status, error?.statusCode].some(code => [401, 403, 1103000002].includes(Number(code)));
const access = () => {
  const post = auth.currentApiPost();
  return post?.orgType === 'store' && ['boss', 'owner', 'finance', 'finance-lead'].includes(post.roleCode)
    && String(post.postId) === String(http.currentPostId()) ? apiScope() : '';
};
const errorText = (error, fallback) => error?.msg || error?.message || fallback;

Page({
  data: { period: '', periodLabel: '', latestPeriod: '', accessError: '', canOpenLedger: false, ...empty },
  onLoad(options = {}) {
    this.openEntries = options.view === 'entries';
    const latestPeriod = currentPeriod();
    this.financeRange=options.rangeView==='finance';
    this.ownerRangeRequested=this.financeRange||options.range!==undefined||options.asOf!==undefined;
    this.financePeriod=this.financeRange?require('../../../utils/finance-home-period'):null;
    const OwnerPeriod=this.ownerPeriod=this.ownerRangeRequested?require('../../../utils/owner-home-period'):null;
    this.ownerWindow=this.ownerRangeRequested&&OwnerPeriod.validRange(options.range)&&OwnerPeriod.validAnchor(options.asOf)
      &&options.asOf.slice(0,7)===options.period?{range:options.range,asOf:options.asOf}:null;
    this.options = { period: model.validMonth(options.period) && options.period <= latestPeriod ? options.period : latestPeriod };
    this.setData({ ...this.options, periodLabel: model.monthLabel(this.options.period), latestPeriod, ownerRangeMode:this.ownerRangeRequested });
  },
  onShow() {
    this.visible = true;
    const scope = access();
    if (!scope) return this.clear('请使用本公司老板或财务岗位查看资金');
    if(this.ownerRangeRequested&&(!this.ownerWindow||!(this.financePeriod||this.ownerPeriod).canRead(auth.currentApiPost())))
      return this.clear('当前身份或所选期间无效，请从原工作台重新进入');
    if (scope !== this.scope) { this.clear(); this.scope = scope; }
    this.setData({ canOpenLedger: financeRole()&&!this.financeRange, ...(this.openEntries ? {view:'entries'} : {}) });
    this.openEntries = false;
    const refresh = this.refreshOnResume;
    this.refreshOnResume = false;
    if (refresh || !this.data.rowsReady || !this.data.overview) return this.reload();
  },
  onHide() {
    this.visible = false;
    this.overviewRequest = this.entriesRequest = this.recordRequest = this.pendingRequest = null;
    this.setData({ overviewLoading: false, rowsLoading: false, revisionLoading: false });
  },
  onUnload() { this.onHide(); },
  onPullDownRefresh() { return this.reload().finally(() => wx.stopPullDownRefresh()); },
  clear(error = '') {
    this.scope = '';
    this.overviewRequest = this.entriesRequest = this.recordRequest = this.pendingRequest = null;
    this.pageNo = 0;
    this.setData({ ...empty, accessError: error, canOpenLedger: false });
  },
  active() {
    if (!this.visible) return false;
    if(this.scope&&this.scope===access()&&(!this.ownerRangeRequested||this.ownerWindow&&(this.financePeriod||this.ownerPeriod).canRead(auth.currentApiPost())))return true;
    this.clear('工作身份已变化，请重新进入');
    return false;
  },
  current(field, request) {
    return this[field] === request && this.active();
  },
  readWindow(data) {
    return this.ownerWindow?(this.financeRange?this.financePeriod.windowOf(data,this.ownerWindow):
      this.ownerPeriod.financeWindow(data,this.ownerWindow)):null;
  },
  periodParams() {
    return this.ownerWindow?(this.financeRange?this.financePeriod.params(this.ownerWindow):
      this.ownerPeriod.financeParams(this.ownerWindow)):{period:this.data.period};
  },
  periodRow(row,window,undated) {
    return !window||(undated?row?.date==null:this.ownerPeriod.inside(row?.date,window));
  },
  periodEntry(row,period,role,window) {
    return model.entry(row,period,role,!!window,this.financeRange?window:null);
  },
  async reload(retry = true) {
    if (!this.scope && this.visible) return this.onShow();
    const overview = this.loadOverview(), entries = this.loadEntries(false, true);
    const overviewRequest = this.overviewRequest, entriesRequest = this.entriesRequest;
    const [summaryRevision, detailRevision] = await Promise.all([overview, entries]);
    if (!this.current('overviewRequest', overviewRequest) || !this.current('entriesRequest', entriesRequest) ||
        !summaryRevision || !detailRevision || summaryRevision === detailRevision) return;
    this.setData({ ...emptyEntries, overview:null });
    if (retry) return this.reload(false);
    this.setData({ overviewError:'资金正在更新，请重新加载汇总和明细' });
  },
  async loadOverview() {
    if (!this.active()) return;
    const request = this.overviewRequest = {}, period = this.data.period;
    this.setData({ overviewLoading: true, overviewError: '' });
    try {
      const data = await http.get(base + '/cash-overview', this.periodParams());
      if (!this.current('overviewRequest', request)) return;
      const window=this.readWindow(data),overview=model.overview(data,period);
      const selectedGroup = overview.groups.find(group => group.key === this.data.groupKey) || null;
      this.setData({ overview, selectedGroup, ...(window?{periodLabel:window.label}:{}), overviewLoading:false, lastSuccess:overview.generatedAt || model.time(Date.now()) });
      this.loadPending();
      return overview.revision;
    } catch (error) {
      if (!this.current('overviewRequest', request)) return;
      if (denied(error)) return this.clear('当前岗位无法查看资金');
      this.setData({ overviewLoading: false, overviewError: errorText(error, '资金汇总加载失败') });
    }
  },
  async loadPending() {
    if (!this.active()) return;
    const request = this.pendingRequest = {}, { overview, period } = this.data;
    this.setData({ pendingEntry: null, pendingError: false });
    if (!overview?.unassignedCount) return;
    try {
      const response = await http.get(base + '/cash-entries', { ...this.periodParams(), groupKey: 'unassigned', pageNo: 1, pageSize: 1 });
      if (!this.current('pendingRequest', request)) return;
      const window=this.readWindow(response), row=response?.list?.[0];
      if(window&&(response.groupKey!=='unassigned'||response.pageNo!==1||response.pageSize!==1||!this.periodRow(row,window,false)))
        throw Error('待补归属不在所选期间');
      if (!row || row.groupKey !== 'unassigned') return;
      const entry=this.periodEntry(row,period,auth.currentApiPost().roleCode,window);
      if(!entry.id||!window&&entry.date.slice(0,7)!==period)return;
      const isPayment = ['PAYMENT', 'EXPENSE_REFUND'].includes(entry.type);
      this.setData({pendingEntry:{...entry,postedTo:'已计入'+(window?'所选期间':'本月')+(isPayment?'净付款':'净收款')}});
    } catch (error) {
      if (!this.current('pendingRequest', request)) return;
      if (denied(error)) return this.clear('当前岗位无法查看明细');
      this.setData({ pendingError: true });
    }
  },
  async loadEntries(append = false, paired = false) {
    if (!this.active() || (append && (this.data.rowsLoading || !this.data.more))) return;
    const request = this.entriesRequest = {}, { period, groupKey } = this.data;
    const pageNo = append ? this.pageNo + 1 : 1;
    this.setData({ rowsLoading: true, rowError: '' });
    try {
      const data = await http.get(base + '/cash-entries', { ...this.periodParams(), groupKey, pageNo, pageSize });
      if (!this.current('entriesRequest', request)) return;
      const window=this.readWindow(data), total=Number(data?.total);
      if (data?.total == null || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data.list) || (!data.list.length && pageNo === 1 && total > 0)) {
        throw Error('收支明细响应不完整，请重新加载');
      }
      const revision = String(data.revision || '');
      if(window&&(!revision||data.groupKey!==groupKey||data.pageNo!==pageNo||data.pageSize!==pageSize||
        data.list.length!==Math.max(0,Math.min(pageSize,total-(pageNo-1)*pageSize))||
        !data.list.every(row=>this.periodRow(row,window,groupKey==='UNDATED'))))
        throw Error('资金明细不属于所选期间或页码');
      const changed = append && (revision !== this.entriesRevision || total !== this.data.total);
      const unlikeSummary = revision && this.data.overview?.revision && revision !== this.data.overview.revision;
      if (!paired && (changed || unlikeSummary)) {
        this.setData({ ...emptyEntries, overview:null });
        return this.reload();
      }
      if (!data.list.length && append && (pageNo - 1) * pageSize < total) throw Error('明细已变化，请下拉重新加载');
      const role = auth.currentApiPost().roleCode;
      const fresh = data.list.map(row => {
        const entry = this.periodEntry(row,period,role,window);
        if (!entry.id) throw Error('收支明细原单编号无效，请重新加载');
        return entry;
      });
      if (append && fresh.some(row => this.data.rows.some(previous => previous.key === row.key))) {
        this.setData({ ...emptyEntries, overview:null });
        return this.reload();
      }
      const rows = append ? this.data.rows.concat(fresh) : fresh;
      this.entriesRevision = revision;
      this.pageNo = pageNo;
      if (!append) this.recordRequest = null;
      this.setData({ rows, total, more: pageNo * pageSize < total, rowsReady: true, rowsLoading: false, rowsLastSuccess: model.time(Date.now()),
        ...(!append ? { selected:null, ...emptyRecord } : {}) });
      return revision;
    } catch (error) {
      if (!this.current('entriesRequest', request)) return;
      if (denied(error)) return this.clear('当前岗位无法查看明细');
      this.failedAppend = append;
      this.setData({ rowsLoading: false, rowError: errorText(error, this.ownerRangeRequested?'所选期间明细加载失败':'同月明细加载失败') });
    }
  },
  month(event) {
    const period = event.detail.value;
    if (this.ownerRangeRequested||!model.validMonth(period) || period > this.data.latestPeriod || period === this.data.period || !this.active()) return;
    this.options = { period };
    this.pageNo = 0;
    this.recordRequest = this.pendingRequest = null;
    this.setData({ ...empty, period, periodLabel: model.monthLabel(period) });
    return this.reload();
  },
  toggleCumulative() {
    if (!this.ownerRangeRequested&&this.active()) this.setData({ cumulative: !this.data.cumulative });
  },
  toggleSources() {
    if (this.active() && this.data.cumulative) this.setData({ showSources: !this.data.showSources });
  },
  toggleIds() {
    if (this.active() && this.data.selected) this.setData({ showIds: !this.data.showIds });
  },
  showSummary() {
    if (this.active()) this.setData({ view: 'summary' });
  },
  openLedger() {
    if (this.active() && financeRole() && !this.financeRange) nav.open('/pages/admin/finance-desk/index?view=flows&tab=ledger&month=' + this.data.period);
  },
  toggleBucket(event) {
    if (!this.active()) return;
    const bucket = this.data.overview?.buckets.find(item => item.key === event.currentTarget.dataset.key);
    if (!bucket?.members.length) return;
    if (bucket.members.length === 1) return this.showEntries(bucket.members[0].key);
    this.setData({ expandedType: this.data.expandedType === bucket.key ? '' : bucket.key });
  },
  group(event) {
    return this.showEntries(event.currentTarget.dataset.key, true);
  },
  showEntries(groupKey, scroll = false) {
    if (!this.active()) return;
    const selectedGroup = this.data.overview?.groups.find(group => group.key === groupKey) || null;
    if (groupKey === 'UNDATED' ? !this.data.overview?.undated : groupKey !== 'ALL' && !selectedGroup) return;
    if (scroll) wx.pageScrollTo({ selector: '#cash-tabs', duration: 150 });
    if (groupKey === this.data.groupKey && (this.data.rowsReady || this.data.rowsLoading)) {
      return this.setData({ view: 'entries' });
    }
    this.pageNo = 0;
    this.recordRequest = null;
    this.setData({ ...emptyEntries, groupKey, selectedGroup, view: 'entries' });
    return this.loadEntries();
  },
  more() { return this.loadEntries(true); },
  retryOverview() { return this.reload(); },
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
      const result = await http.get(base + '/cash-record', { ...this.periodParams(), type: row.type, id: row.id,
        ...(this.data.groupKey === 'UNDATED' ? { undated: true } : {}) });
      if (!this.current('recordRequest', request)) return;
      const window=this.readWindow(result);
      if(!this.periodRow(result?.row,window,this.data.groupKey==='UNDATED'))throw Error('财务原单不在所选期间');
      const revisions = model.revisions(result, row);
      const current = this.periodEntry(result.row,this.data.period,auth.currentApiPost().roleCode,window);
      const index = this.data.rows.findIndex(item => item.key === row.key);
      if (index < 0) return this.setData({ revisionLoading: false });
      // The original record is a separate read; it cannot update a row in an older monthly snapshot.
      if (JSON.stringify(current) !== JSON.stringify(this.data.rows[index])) {
        this.recordRequest = this.pendingRequest = null;
        this.setData({ ...emptyEntries, overview: null, selectedGroup: null, pendingEntry: null, pendingError: false });
        return this.reload();
      }
      this.setData({ selected: current, revisions, revisionLoading: false, recordVerified: true });
    } catch (error) {
      if (!this.current('recordRequest', request)) return;
      if (denied(error)) return this.clear('当前岗位无法查看原单');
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
    if (!this.active()) return;
    const { action, preview } = event.currentTarget.dataset;
    const row = preview ? this.data.pendingEntry : this.data.selected;
    if (!row) return;
    const { originalUrl, collectionUrl, contractUrl, assignmentUrl } = row;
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
