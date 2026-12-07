const http = require('../../../api/http');
const auth = require('../../../api/auth');
const apiScope = require('../../../utils/api-scope');
const nav = require('../../../utils/page-navigation');
const { currentPeriod } = require('../../../utils/home-metrics');
const sourceUrl = require('../../../utils/home-source-url');
const { day } = require('../../../utils/finance-date');
const { id, money } = require('../accounting/model');
const { validMonth, time } = require('../cash-ledger/model');

const types = { LEAD: '线索登记', VISIT: '实际接待', CONTRACT: '合同签署', RECEIPT: '合同实收', REFUND: '客户退款' };
const states = { LINKED: '已关联来源', UNLINKED: '待补关联', DUPLICATE: '重复线索关系', INVALID: '线索已作废' };
const empty = { groups: [], rows: [], total: null, more: false, lastSuccess: '', asOf: '' };
const pageSize = 30;
const denied = error => error?.postInvalid || [error?.code, error?.status, error?.statusCode].some(code => [401, 403, 1103000002].includes(Number(code)));
const count = value => value != null && /^\d+$/.test(String(value)) ? String(value) : '—';
const scope = () => {
  const post = auth.currentApiPost();
  return post?.orgType === 'store' && ['boss', 'owner'].includes(post.roleCode) && String(post.postId) === String(http.currentPostId()) ? apiScope() : '';
};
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
  return { key: row.sourceType + ':' + sourceId, type: types[row.type], sourceId, customerId, contractId,
    title: row.title || types[row.type], day: day(row.date), leadDate: day(row.leadDate), leadId: id(row.leadId), receiptId: id(row.receiptId),
    channel: row.channel || '渠道待补', status: states[row.linkState] || '关联待核', crossMonth: row.crossMonth === true,
    cash: ['RECEIPT', 'REFUND'].includes(row.type) ? money(row.netReceiptCents) : '', url, action };
}

Page({
  data: { ...empty, period: '', error: '', loading: false, stale: false },
  onLoad(options = {}) { this.setData({ period: validMonth(options.period) ? options.period : currentPeriod() }); },
  onShow() {
    this.visible = true;
    if (this.identity !== scope() || this.data.total == null) return this.load();
  },
  onHide() { this.visible = false; this.request = null; this.setData({ loading: false }); },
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
      const result = await http.get('/franchise/performance/dashboard/channel-journey', { period, pageNo, pageSize });
      if (!alive()) return;
      const total = Number(result?.total);
      if (result?.period !== period || result.total == null || !Number.isSafeInteger(total) || total < 0
        || !Array.isArray(result.groups) || !Array.isArray(result.list) || (!result.list.length && (pageNo - 1) * pageSize < total)) {
        throw Error('渠道响应与所选月或页码不符');
      }
      const groups = result.groups.map((row, index) => ({ key: index, channel: row.channel || '渠道待补',
        leads: count(row.leads), visits: count(row.visits), contracts: count(row.contracts), net: money(row.contractNetReceiptsCents),
        unlinked: count(row.unlinked), duplicates: count(row.duplicates), crossMonth: count(row.crossMonth) }));
      const nextRows = result.list.map(row => rowView(row, period));
      this.pageNo = pageNo;
      this.setData({ groups, rows: append ? this.data.rows.concat(nextRows) : nextRows, total, more: pageNo * pageSize < total,
        lastSuccess: time(Date.now()), asOf: day(result.asOf), loading: false, stale: false });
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
    this.setData({ ...empty, period, stale: false });
    return this.load();
  },
  more() { return this.load(true); },
  retry() { return this.load(this.failedAppend); },
  openOriginal(event) {
    if (!this.visible || scope() !== this.identity) return;
    const row = this.data.rows.find(item => item.key === event.currentTarget.dataset.key);
    if (row?.url) nav.open(row.url);
  }
});
