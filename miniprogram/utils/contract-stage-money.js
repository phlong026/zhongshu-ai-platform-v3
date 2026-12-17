// The accounting cutoff is for reading. Never use it for recording a new receipt.
const own = (row,k) => Object.prototype.hasOwnProperty.call(row,k);
const cents = v => /^\d+$/.test(String(v)) && Number.isSafeInteger(Number(v)) ? Number(v) : null;
const remaining = (amount, paid) => amount == null || paid == null ? null : Math.max(0,amount-paid);
function finance(row={}) {
  const amount=cents(row.amount_cents ?? row.amountCents);
  const legacy=cents(row.collected_cents ?? row.collectedCents);
  const registration=remaining(amount,own(row,'registration_collected_cents')?cents(row.registration_collected_cents):legacy);
  const dated=own(row,'verified_balance_cents');
  const balance=dated?cents(row.verified_balance_cents):remaining(amount,legacy);
  return { balance, registration, difference:dated && balance!=null && registration!=null && balance!==registration };
}
function contract(row) {
  const asOf=/^\d{4}-\d{2}-\d{2}$/.test(String(row.verifiedAsOf))?row.verifiedAsOf:'';
  const amount=cents(row.verifiedCollectedCents), balance=cents(row.verifiedBalanceCents);
  if (!asOf || amount==null || balance==null) return {};
  return { verifiedAsOf:asOf, verifiedCollectedText:(amount/100).toFixed(2), verifiedBalanceText:(balance/100).toFixed(2),
    verifiedStageStatus:balance===0?'已收齐':cents(row.verifiedRefundedCents)>0?'退款待补收':amount>0?'部分已收':'待回款' };
}
module.exports={ finance, contract };
