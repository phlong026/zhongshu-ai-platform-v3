// Partial and complete balances are deliberately different wire fields. An old or
// incomplete response must never turn a pending term into a known zero or a rate.
module.exports = function receivables(report) {
  const totals = report?.totals || {};
  const count = Number(totals.agreementReviewCount);
  if (!(count > 0)) return {
    amount: totals.receivableCents, aging: report?.receivableAging, rate: totals.collectionRate, note: ''
  };
  const cents = totals.verifiedReceivableCents;
  const verified = totals.hasVerifiedTerms === true && /^\d+$/.test(String(cents)) && Number.isSafeInteger(Number(cents));
  return {
    amount: verified ? cents : null, aging: verified ? report.verifiedReceivableAging : null, rate: null,
    note: (verified ? '已核小计' : '暂无已核金额') + ' · 待核 ' + count + ' 期'
  };
};
