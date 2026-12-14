const http = require('../../../api/http');
const auth = require('../../../api/auth');
const apiScope = require('../../../utils/api-scope');
const nav = require('../../../utils/page-navigation');
const { currentPeriod } = require('../../../utils/home-metrics');
const sourceUrl = require('../../../utils/home-source-url');
const { day } = require('../../../utils/finance-date');
const { id, money } = require('../accounting/model');
const { monthLabel, validMonth, time } = require('../cash-ledger/model');

const types = { LEAD: '线索登记', VISIT: '实际接待', CONTRACT: '合同签署', RECEIPT: '合同实收', REFUND: '客户退款' };
const shortTypes = { LEAD:'线索', VISIT:'接待', CONTRACT:'签约', RECEIPT:'收款', REFUND:'退款' };
const states = { LINKED: '已关联来源', UNLINKED: '待补关联', DUPLICATE: '重复线索关系', INVALID: '线索已作废' };
const channelPath = '/franchise/performance/dashboard/channel-journey';
const emptyDetail = { selected: null, showIds: false, sourceInfo: null, sourceLoading: false, sourceError: '' };
const empty = { ...emptyDetail, groups: [], rows: [], total: null, more: false, lastSuccess: '', asOf: '' };
const pageSize = 30;
const denied = error => error?.postInvalid || [error?.code, error?.status, error?.statusCode].some(code => [401, 403, 1103000002].includes(Number(code)));
const count = value => value != null && /^\d+$/.test(String(value)) ? String(value) : '—';
const scope = () => {
  const post = auth.currentApiPost();
  return post?.orgType === 'store' && ['boss', 'owner'].includes(post.roleCode) && String(post.postId) === String(http.currentPostId()) ? apiScope() : '';
};
function groupView(row, key) {
  const net = money(row.contractNetReceiptsCents);
  const warnings = [['unlinked','待关联'],['duplicates','重复线索'],['crossMonth','跨月']]
    .filter(([field]) => Number(row[field]) > 0)
    .map(([field,label]) => label+' '+row[field]).join('  ·  ');
  return {key, channel:row.channel || '渠道待补', leads:count(row.leads), visits:count(row.visits),
    contracts:count(row.contracts), net, amount:net.replace(/\.00$/, ''), negative:net.startsWith('-'), warnings};
}
function rowView(row, period) {
  const sourceId = id(row.sourceId), customerId = id(row.customerId), contractId = id(row.contractId);
  if (!sourceId || !types[row.type]) throw Error('渠道原单编号或类型无效，请重新加载');
  const customerUrl = customerId ? '/pages/workflow/index?view=customer&id=' + customerId : '';
  let url = customerUrl;
  let action = '查看关联客户';
  if (row.type === 'CONTRACT' && contractId) {
    url = '/pages/workflow/payment-plan/read?contractId=' + contractId;
    action = '查看原合同';
  } else if (['refund', 'receipt'].includes(row.sourceType)) {
    url = sourceUrl({ source_type: row.sourceType, source_id: sourceId }, 'owner', 'customerNet', period);
    action = '查看财务原单';
  } else if (row.sourceType === 'introduction' && customerId) {
    url = '/pages/customer-flow/index?step=INTRODUCTION&customerId=' + customerId;
    action = '查看接待记录';
  } else if (row.type === 'VISIT' && customerUrl) {
    url = customerUrl + '&tab=1';
    action = '查看客户跟进';
  }
  const date = day(row.date);
  const warning = {UNLINKED:'待关联', DUPLICATE:'重复线索', INVALID:'已作废'}[row.linkState] || (row.linkState==='LINKED' ? '' : '关联待核');
  const cash = ['RECEIPT', 'REFUND'].includes(row.type) ? money(row.netReceiptCents) : '';
  return { kind:row.type, shortType:shortTypes[row.type], dateLabel:date ? date.slice(5) : '日期待核', warning,
    amount:cash.replace(/\.00$/, ''), negative:cash.startsWith('-'), key: row.sourceType + ':' + sourceId, type: types[row.type], sourceType: row.sourceType, sourceId, customerId, contractId,
    hasOriginal: ['lead','visit','introduction'].includes(row.sourceType),
    title: row.title || types[row.type], day: date, leadDate: day(row.leadDate), leadId: id(row.leadId), receiptId: id(row.receiptId),
    channel: row.channel || '渠道待补', status: states[row.linkState] || '关联待核', crossMonth: row.crossMonth === true,
    cash, url, action };
}

Page({
  data: { ...empty, period: '', error: '', loading: false, stale: false },
  onLoad(options = {}) {
    const period = validMonth(options.period) ? options.period : currentPeriod();
    this.setData({period, periodLabel:monthLabel(period), latest:currentPeriod()});
  },
  showDefinition() {
    if (this.identity !== scope()) return;
    wx.showModal({title:'渠道统计口径',showCancel:false,
      content:'线索、接待、签约和收退款按各自发生月统计，归属客户最初的来源渠道。同一客户同一天只计一次接待。合同净回款已扣除退款。'
        + (this.data.asOf ? '\n\n统计截至 '+this.data.asOf : '')});
  },
  toggleIds() { this.setData({showIds:!this.data.showIds}); },
  onShow() {
    this.visible = true;
    if (this.identity !== scope() || this.data.total == null) return this.load();
  },
  onHide() { this.visible = false; this.request = this.sourceRequest = null; this.setData({ loading:false, ...(this.data.sourceLoading ? emptyDetail : {}) }); },
  onUnload() { this.onHide(); },
  onPullDownRefresh() { return this.load().finally(() => wx.stopPullDownRefresh()); },
  async load(append = false) {
    if (!this.visible || append && (this.data.loading || !this.data.more)) return;
    const identity = scope(), period = this.data.period;
    if (this.identity !== identity) {
      this.identity = identity;
      this.pageNo = 0;
      this.setData({ ...empty, stale: false });
    }
    if (!identity) { this.setData({ ...empty, loading: false, stale: false, error: '请使用本公司老板岗位查看渠道明细' }); return; }
    const request = this.request = {}, pageNo = append ? this.pageNo + 1 : 1;
    const alive = () => {
      if (!this.visible || this.request !== request || period !== this.data.period) return false;
      if (scope() === identity) return true;
      this.setData({ ...empty, loading: false, stale: false, error: '工作身份已变化，请重新加载' });
      return false;
    };
    this.setData({ loading: true, error: '' });
    try {
      const result = await http.get(channelPath, { period, pageNo, pageSize });
      if (!alive()) return;
      const total = Number(result?.total);
      if (result?.period !== period || result.total == null || !Number.isSafeInteger(total) || total < 0
        || !Array.isArray(result.groups) || !Array.isArray(result.list) || (!result.list.length && (pageNo - 1) * pageSize < total)) {
        throw Error('渠道响应与所选月或页码不符');
      }
      const groups = result.groups.map(groupView);
      const nextRows = result.list.map(row => rowView(row, period));
      this.pageNo = pageNo;
      if (!append) this.sourceRequest = null;
      this.setData({ groups, rows: append ? this.data.rows.concat(nextRows) : nextRows, total, more: pageNo * pageSize < total,
        lastSuccess: time(Date.now()), asOf: day(result.asOf), loading: false, stale: false, ...(!append ? emptyDetail : {}) });
    } catch (error) {
      if (!alive()) return;
      this.failedAppend = append;
      this.setData({ loading: false, ...(denied(error) ? { ...empty, stale: false } : { stale: this.data.total != null && !append }),
        error: error.msg || error.message || '渠道数据加载失败' });
    }
  },
  month(event) {
    const period = event.detail.value;
    if (!validMonth(period) || period === this.data.period) return;
    this.pageNo = 0;
    this.sourceRequest = null;
    this.setData({ ...empty, period, periodLabel:monthLabel(period), stale: false });
    return this.load();
  },
  more() { return this.load(true); },
  retry() { return this.load(this.failedAppend); },
  openOriginal(event) {
    if (!this.visible || scope() !== this.identity) return;
    const row = this.data.rows.find(item => item.key === event.currentTarget.dataset.key);
    if (row?.url) nav.open(row.url);
  },
  async loadOriginal(event) {
    if (!this.visible || scope() !== this.identity) return;
    const row = this.data.rows.find(item => item.key === event.currentTarget.dataset.key);
    if (!row) return;
    this.sourceRequest = null;
    if (row.key === this.data.selected && !event.currentTarget.dataset.retry) return this.setData(emptyDetail);
    if (!row.hasOriginal) return this.setData({...emptyDetail,selected:row.key});
    const identity = this.identity, period = this.data.period, request = this.sourceRequest = {};
    this.setData({ ...emptyDetail, selected:row.key, sourceLoading:true });
    const alive = () => this.visible && this.sourceRequest === request && this.data.period === period && scope() === identity;
    try {
      const result = await http.get(channelPath + '/record', { period, sourceType: row.sourceType, sourceId: row.sourceId });
      if (!alive()) return;
      if (id(result?.row?.sourceId) !== row.sourceId || result.row.sourceType !== row.sourceType || !result.fact) throw Error('渠道原单响应不匹配');
      this.setData({ sourceLoading: false, sourceInfo: { note: result.fact.note || '', day: day(result.fact.occurredOn) || row.day, status: row.status } });
    } catch (error) {
      if (!alive()) return;
      if (denied(error)) return this.setData({ ...empty, error: '当前任职无法查看该渠道原单' });
      this.setData({ sourceLoading: false, sourceError: error.msg || error.message || '渠道原单读取失败' });
    }
  }
});
