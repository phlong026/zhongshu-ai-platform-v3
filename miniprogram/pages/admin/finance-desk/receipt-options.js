// Suggestions are views of confirmed receipts, not another copy of the ledger.
const http = require('../../../api/http');
const auth = require('../../../api/auth');
const apiScope = require('../../../utils/api-scope');
const { registrationIssue } = require('../../../utils/platform-finance');

const other = form => form?.type === 'receipt' && form.receiptMode === 'other' && !form.stageId && !form.archivedAfterSale;
const id = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) ? value :
  Number.isSafeInteger(value) && value > 0 ? String(value) : '';
function context(page) {
  if (!page.__financeIdentity || !page.data.journeyEnabled || !other(page.data.wbForm) || page.__financeHidden || page.__disposed) return null;
  const identity = apiScope(), post = auth.currentApiPost();
  if (!identity || page.__financeIdentity !== identity || registrationIssue(post) ||
      (post.tenantId != null && id(post.tenantId) !== id(http.tenantId())) ||
      !id(post.orgId) || !id(post.userId) || id(post.userId) !== id(http.currentUserId()) ||
      !id(post.postId) || id(post.postId) !== id(http.currentPostId())) return null;
  return {identity, store:id(post.orgId), user:id(post.userId), tenant:id(http.tenantId())};
}
const recentFields = ['name', 'counterparty'];
const stamp = value => typeof value === 'number' && Number.isFinite(value) ? value : Date.parse(value) || 0;
function recent(page, who) {
  const result = {name:[],counterparty:[]};
  if (!who || !who.tenant || page.__financeLoadedIdentity !== who.identity ||
      page.data.platformFinance?.status !== 'ready') return result;
  // Finance tables use a constant legacy tenant_id; the authorized companyId + current read identity isolate the ledger.
  const rows = (page.__financeFacts?.receipts || []).filter(r => r?.status === '已登记' && !r.deleted &&
    r.sourceType === 'manual' && !r.sourceRef && r.category === '其他收款' && id(r.id) &&
    id(r.companyId) === who.store && id(r.registrarUserId) === who.user);
  rows.sort((a,b) => stamp(b.registeredAt) - stamp(a.registeredAt));
  for (const row of rows) {
    for (const field of recentFields) {
      const value = typeof row[field] === 'string' ? row[field].trim() : '';
      if (value && result[field].length < 6 && !result[field].includes(value)) result[field].push(value);
    }
    if (recentFields.every(field => result[field].length === 6)) break;
  }
  return result;
}
function attach(page) {
  page.syncReceiptOptions = function () {
    const who = context(this), items = recent(this, who);
    const hasName = !!items.name.length, hasPayer = !!items.counterparty.length;
    if (hasName !== !!this.data.hasReceiptReasons || hasPayer !== !!this.data.hasReceiptPayers) {
      this.setData({hasReceiptReasons:hasName,hasReceiptPayers:hasPayer});
    }
  };
  page.pickReceiptText = function (event) {
    const field = event.currentTarget.dataset.field, who = context(this);
    if (!who || !recentFields.includes(field) || this.data.wbBusy || this.data.paymentPending) return;
    const items = recent(this, who)[field], key = this.wbKey, scope = this.data.wbForm.scope;
    if (!items.length) return;
    wx.showActionSheet({itemList:items, success: choice => {
      const now = context(this), value = items[choice.tapIndex];
      if (!now || who.identity !== now.identity || key !== this.wbKey || scope !== this.data.wbForm.scope ||
          this.data.wbBusy || this.data.paymentPending || !value || !recent(this, now)[field].includes(value)) return;
      this.setData({['wbForm.' + field]:value,journeyErrorField:'',wbError:''});
    }});
  };
}
module.exports = {attach,context,other,id,recent};
