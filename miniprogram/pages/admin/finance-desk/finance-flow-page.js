const J = require('./finance-journey-view');
const V = require('../../../utils/finance-workbench-view');

const validId = value => /^[1-9]\d{0,18}$/.test(String(value || ''));
const prefix = kind => ({ receipt: 'r-', payment: 'p-', refund: 'f-' })[kind];
const summaryMoney = value => {
  const number = value === null || String(value).trim() === '' ? NaN : Number(value);
  if (!Number.isSafeInteger(number)) throw new Error('流水汇总无效，请刷新重试');
  return V.money(number);
};

function present(raw) {
  const id = String(raw?.id || '');
  if (!validId(id) || !prefix(raw.sourceKind)) throw new Error('流水原单编号无效，请刷新重试');
  const key = prefix(raw.sourceKind) + id;
  return J.presentFlow({ ...raw, id, key });
}

const platformRow = row => ({
  ...row, id: row.key, amountText: row.sign + '¥' + row.amount,
  dateText: row.date, category: row.category || (row.type === 'RECEIPT' ? '收款' : row.type === 'PAYMENT' ? '付款' : row.type === 'EXPENSE_REFUND' ? '支出退回' : '退款')
});
const summaryView = result => ({
  incoming: summaryMoney(result.incomingCents), outgoing: summaryMoney(result.outgoingCents), net: summaryMoney(result.netCents)
});
const errorText = error => error?.msg || error?.message || (Number(error?.status || error?.statusCode) === 409
  ? '流水已变化，请刷新后重试' : '流水暂时无法加载，请重试');
const denied = error => error?.postInvalid || [error?.code, error?.status, error?.statusCode]
  .some(value => [401, 403, 1103000002].includes(Number(value)));

function attach(page, api, options = {}) {
  const pageSize = options.pageSize || 100;
  const searchDelay = options.searchDelay || 250;
  page.loadFinanceFlows = async function ({ reset = true, withSummary = reset } = {}) {
    if (this.__financeFlowLoading && !reset) return this.__financeFlowLoading;
    const month = this.data.flowScope === 'all' ? '' : this.data.selectedMonth || this.data.platformFinance?.month || '';
    const query = { month, keyword: this.data.keyword || '', direction: this.data.journeyDirection || 'all' };
    const signature = JSON.stringify(query);
    if (!reset && (this.__financeFlowSearchTimer || this.__financeFlowSignature !== signature)) return;
    if (reset) {
      // The independently checked message source has its own lifecycle, not a filter's.
      if (!this.__financeFlowTarget?.alive?.() || this.__financeFlowTarget.failed) this.__financeFlowTarget = null;
      this.__financeFlowToken = {};
      this.__financeFlowSignature = '';
    }
    const token = this.__financeFlowToken;
    const pageNo = reset ? 1 : (this.__financeFlowPage || 1) + 1;
    const revision = reset ? '' : this.__financeFlowRevision;
    if (!reset && (!revision || this.data.journeyCashRows.length >= this.data.journeyCashTotal)) return;
    const aliveGuard = this.financeReadGuard ? this.financeReadGuard('finance-flows') : () => true;
    const alive = () => aliveGuard() && this.__financeFlowToken === token;
    const params = { pageNo, pageSize, month, keyword: query.keyword, direction: query.direction };
    if (!month) delete params.month;
    if (revision) params.revision = revision;
    if (reset) this.setData({ ledgerLoading: true, ledgerMoreLoading: false, ledgerListStale: true, ledgerError: '' });
    else this.setData({ ledgerMoreLoading: true, ledgerError: '' });
    const read = retried => Promise.all([
      api.flows(params),
      withSummary || retried ? api.flowSummary(month ? { month } : {}) : null
    ]).then(async ([result, summary]) => {
      if (!alive()) return;
      if (!result || result.pageNo !== pageNo || result.pageSize !== pageSize || !Array.isArray(result.list) ||
          result.list.length > pageSize || result.total == null || !Number.isSafeInteger(Number(result.total)) ||
          Number(result.total) < result.list.length || !result.revision) {
        throw new Error('流水分页数据不完整，请刷新重试');
      }
      if (revision && result.revision !== revision) throw { status: 409, msg: '流水已变化，请刷新后重试' };
      if (reset && !summary && this.__financeFlowSummaryRevision !== result.revision) {
        summary = await api.flowSummary(month ? { month } : {});
        if (!alive()) return;
      }
      if (summary && (!summary.revision || summary.revision !== result.revision)) {
        if (reset && !retried && alive()) return read(true);
        throw { status: 409, msg: '流水已变化，请刷新后重试' };
      }
      if (reset && !summary && this.__financeFlowSummaryRevision !== result.revision) {
        throw new Error('流水汇总缺失，请刷新重试');
      }
      const totals = summary && summaryView(summary);
      const rows = result.list.map(present);
      const current = reset ? [] : this.data.journeyCashRows || [];
      const known = new Map(current.map(row => [row.key, row]));
      const added = [];
      for (const row of rows) {
        const existing = known.get(row.key);
        if (existing && JSON.stringify(existing) !== JSON.stringify(row)) {
          throw new Error('同一流水的分页数据不一致，请刷新重试');
        }
        if (existing) continue;
        known.set(row.key, row);
        added.push(row);
      }
      const merged = current.concat(added);
      this.__journeyCash = merged;
      const platform = added.map(platformRow);
      const refunds = added.filter(row => row.sourceKind === 'refund');
      this.ledgerSource = reset ? platform : this.ledgerSource.concat(platform);
      this._refundRows = reset ? refunds : this._refundRows.concat(refunds);
      this.__financeFlowSignature = signature;
      this.__financeFlowPage = pageNo;
      this.__financeFlowRevision = result.revision;
      if (summary) this.__financeFlowSummaryRevision = summary.revision;
      const patch = {
        journeyCashTotal: Number(result.total), ledgerAllCount: Number(result.total), ledgerPage: pageNo,
        ledgerLoading: false, ledgerMoreLoading: false,
        ledgerListStale: false, ledgerError: '', journeyPeriod: month || '全部月份'
      };
      if (reset) {
        // 首屏也可能被筛选取代，只有当前请求可以更新页面状态。
        this.__homeStageLedgerState = 'ready';
        patch.platformFinance = { ...this.data.platformFinance, status: 'ready',
          message: this.__financeFlowTabs?.errors[this.data.flowTab] || '' };
        patch.journeyCashRows = merged;
        patch.platformLedger = this.ledgerSource;
      } else {
        added.forEach((row, index) => {
          const position = current.length + index;
          patch['journeyCashRows[' + position + ']'] = row;
          patch['platformLedger[' + position + ']'] = this.ledgerSource[position];
        });
      }
      if (totals) patch.journeyTotals = totals;
      this.setData(patch);
      if (reset) this.syncPlatformTasks?.();
      this.openMessageSource?.();
      return result;
    });
    const loading = read(false).catch(error => {
      if (!alive()) return;
      if (denied(error) && this.financeReadError) {
        this.setData({ ledgerLoading: false, ledgerMoreLoading: false });
        return this.financeReadError(error);
      }
      const message = errorText(error);
      const patch = { ledgerLoading: false, ledgerMoreLoading: false, ledgerError: message };
      // A new revision cannot be appended to an old page. Keep the filter and let the user reload once.
      if (!reset && [error?.code, error?.status, error?.statusCode].some(value => Number(value) === 409)) {
        this.__financeFlowSignature = '';
        patch.ledgerListStale = true;
      }
      if (reset && this.data.platformFinance?.status !== 'ready') {
        this.__homeStageLedgerState = 'failed';
        patch.platformFinance = { ...this.data.platformFinance, status: 'degraded', message };
      }
      this.setData(patch);
    }).finally(() => {
      if (this.__financeFlowLoading === loading) this.__financeFlowLoading = null;
    });
    this.__financeFlowLoading = loading;
    return loading;
  };

  page.retryLedgerList = function () {
    if (this.data.ledgerListStale && this.data.ledgerError && !this.data.ledgerLoading)
      return this.loadFinanceFlows({ reset: true, withSummary: false });
  };

  page.cancelFinanceFlowSearch = function () {
    if (this.__financeFlowSearchTimer) clearTimeout(this.__financeFlowSearchTimer);
    this.__financeFlowSearchTimer = null;
    this.__financeFlowSearchToken = null;
    this.__financeFlowToken = {};
  };
  page.queueFinanceFlowSearch = function () {
    this.cancelFinanceFlowSearch();
    this.setData({ ledgerListStale: true, ledgerLoading: true, ledgerError: '' });
    const token = this.__financeFlowSearchToken = {};
    this.__financeFlowSearchTimer = setTimeout(() => {
      if (this.__financeFlowSearchToken !== token || this.__disposed || this.__financeHidden ||
          this.data.view !== 'flows' || this.data.flowTab !== 'ledger') return;
      this.__financeFlowSearchTimer = null;
      this.loadFinanceFlows({ reset: true, withSummary: false });
    }, searchDelay);
  };

  if (typeof page.loadMoreLedger !== 'function') page.loadMoreLedger = function () {
    return this.loadFinanceFlows({ reset: false, withSummary: false });
  };

  // 消息原单独立于可见列表，不能改变分页数量或覆盖列表中的权限。
  page.financeMessageRow = function (key, action) {
    const target = this.__financeFlowTarget;
    const row = target?.row;
    if (!row || row.key !== key || !target.alive() || (action && row[action] !== true)) return;
    return action && row.sourceKind !== 'refund' ? platformRow(row) : row;
  };
  page.loadFinanceFlowTarget = async function (sourceKind, sourceId) {
    if (!prefix(sourceKind) || !validId(sourceId)) return;
    const token = this.__financeFlowTarget = {};
    const { view, flowTab } = this.data;
    const aliveGuard = this.financeReadGuard ? this.financeReadGuard('finance-flow-target') : () => true;
    const alive = () => aliveGuard() && this.__financeFlowTarget === token &&
      this.data.view === view && this.data.flowTab === flowTab;
    token.alive = alive;
    try {
      const result = await api.flows({ pageNo: 1, pageSize: 1, sourceKind, sourceId: String(sourceId) });
      if (!alive()) return;
      if (!Array.isArray(result?.list) || result.list.length !== 1 || result.list[0]?.sourceKind !== sourceKind ||
          String(result.list[0].id) !== String(sourceId)) {
        const message = '未找到可查看的原始流水，请核对当前工作身份';
        this.setData({ workbenchError: message, ledgerError: message });
        return;
      }
      const target = present(result.list[0]);
      token.row = target;
      this.__messageSourceOpened = true;
      this.openJourneyCash?.({ currentTarget: { dataset: { key: target.key } } }, false, true);
      return target;
    } catch (error) {
      if (alive() && denied(error) && this.financeReadError) this.financeReadError(error);
      else if (alive()) this.setData({ ledgerError: errorText(error) });
    } finally {
      if (alive() && !token.row) token.failed = true;
    }
  };
}

module.exports = { attach, present };
