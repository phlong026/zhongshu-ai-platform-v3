// 只展示服务端完整口径；合同缺失不是零，当前待核也不从截断的原单明细反推。
function exact(value) {
  if (value == null || typeof value === 'number' && !Number.isSafeInteger(value) || !/^\d{1,19}$/.test(String(value))) return '—';
  const digits = String(value).padStart(3,'0');
  return digits.slice(0,-2).replace(/\B(?=(\d{3})+(?!\d))/g,',') + '.' + digits.slice(-2);
}
const count = n => /^\d+$/.test(String(n)) && Number.isSafeInteger(Number(n)) ? Number(n) : null;
function payableRows(source, accounting = false) {
  const value = key => source[accounting ? key : key.replace(/[A-Z]/g,c=>'_'+c.toLowerCase())];
  if (value('postedOutstandingCents') === undefined) return [];
  const pending = count(value('materialReviewCount')), other = count(value('otherHoldCount'));
  const rows = [{key:'payable',label:'已挂未付',value:exact(value('postedOutstandingCents')),
    notice:'余额不代表可直接付款，工资、提成等仍须核对原单。'}];
  const add = (key,label,cents) => rows.push({key,label,value:exact(value(cents))});
  if (pending !== 0 || exact(value('materialReviewCents')) !== '0.00')
    add('materialReview','其中取消待核 '+(pending ?? '—')+' 笔','materialReviewCents');
  if (other !== 0 || exact(value('otherHoldCents')) !== '0.00')
    add('otherHold','其中核价或退料待核 '+(other ?? '—')+' 笔','otherHoldCents');
  // 保留配对接口字段名。这里只扣了材料类待核，不替代工资、提成等原单办理条件。
  add('actionable','扣除材料待核后的余额','actionableOutstandingCents');
  add('unlinked','待挂账成本（另列）','unlinkedExpenseCents');
  return rows;
}
function receivable(s, account, scope) {
  const row = (label,amount) => ({key:'receivable',label,value:exact(amount)});
  if (String(scope).startsWith('book:') && !account && !s.contract_linked) return row('未关联工程');
  if (account && !account.contractId && account.contractRevenueCents == null) {
    if (account.engineeringAgreementNeedsReview) {
      const pending = count(account.agreementReviewCount);
      return pending ? row('工程约定已核小计 · 待核 '+pending+' 期',account.verifiedEngineeringAgreedReceivableCents)
        : row('工程约定待核');
    }
    return account.engineeringAgreedReceivableCents == null ? row('未关联正式合同') : row('工程约定待收',account.engineeringAgreedReceivableCents);
  }
  if (s.contract_linked === false || scope && !s.contract_linked && !account) return row('合同关联待核');
  return row('合同待收',s.receivable_cents);
}
const holdLabel = key => ({CANCELLED:'材料取消待核',REPRICE:'采购重核价',RETURN:'退料待核'})[key] || '';
module.exports = { payableRows, receivable, holdLabel };
