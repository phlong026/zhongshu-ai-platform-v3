// Pending request only, never a payment fact. One slot per identity, stage and return source.
// The body is kept only until an authoritative result; retries never reconstruct it from a changed form.
const messages = {
  PENDING: '已提交，待财务核实',
  CONFIRMED: '原申报已由财务核实',
  RETURNED: '原申报已退回，请查看原因',
  SUPERSEDED: '原申报已重新提交'
};

function slot(page, wx, stage, original) {
  const http = page.__http, post = page.platformSession();
  const user = http.currentUserId?.() || post?.userId, activePost = http.currentPostId?.();
  if (!post?.orgId || !user || !post.postId || !stage || page.__pageSession !== http.sessionGeneration() ||
      String(post.postId) !== page.__postKey || (activePost && String(activePost) !== page.__postKey) ||
      (post.userId && String(user) !== String(post.userId)) ||
      !['sales','sales-lead','boss'].includes(post.roleCode)) throw Error('session changed');
  const scope = ['sale-declaration-v1',http.base?.(),http.tenantId?.() || '1',post.orgId,user,post.postId,stage,original || 'new']
    .map(encodeURIComponent).join(':');
  const read = () => {
    const saved = wx.getStorageSync(scope);
    if (saved == null || saved === '') return null;
    if (saved.scope !== scope || !saved.key || !Number.isSafeInteger(saved.body?.amountCents) ||
        saved.body.amountCents <= 0 || !saved.body.receivedDate || !saved.body.method) throw Error('invalid pending claim');
    return saved;
  };
  const save = (key,body) => {
    const entry = {scope,key,body:JSON.parse(JSON.stringify(body))};
    wx.setStorageSync(scope,entry);
    const saved = read();
    if (saved?.key !== key || JSON.stringify(saved.body) !== JSON.stringify(entry.body)) throw Error('claim not saved');
    return saved;
  };
  const clear = key => {
    if (read()?.key === key) wx.removeStorageSync(scope);
  };
  return {read, save, clear};
}

function form({body}) {
  return {amount:(body.amountCents/100).toFixed(2),method:body.method,accountName:body.accountName||'',
    transactionNo:body.transactionNo||'',receivedDate:body.receivedDate};
}

function resultMessage(result) {
  const id = result?.declarationId;
  if (!(typeof id === 'string' && /^[1-9][0-9]{0,18}$/.test(id)) && !(Number.isSafeInteger(id) && id > 0)) return '';
  return Object.prototype.hasOwnProperty.call(messages,result.state) ? messages[result.state] : '';
}

function rejected(error) {
  const status = Number(error?.statusCode), code = Number(error?.code);
  if (status === 408 || status === 429 || status >= 500 || code === 1099000000) return false;
  // Only explicit denials can unlock editing. An unrecognized gateway or application error is not a receipt.
  return status === 404 || [400,403,404,409,422].includes(code) || code >= 1113000001 && code <= 1113000012;
}
module.exports = {slot, form, resultMessage, rejected};
