const { id, money } = require('../accounting/model');
const { day } = require('../../../utils/finance-date');

const types = { SUPPLY: '采购原单', ENGINEERING_EXPENSE: '工程费用原单', PAYABLE: '应付原单' };
const duplicate = error => Number(error?.code) === 1102000051 && error.data?.state === 'DUPLICATE_EXPENSE_REVIEW';
function signature({ voucherFileId, independentReason, ...draft }) {
  return JSON.stringify(draft);
}
function candidates(raw) {
  if (!Array.isArray(raw)) throw Error('原采购、费用核对结果无效，请重试');
  return raw.map(row => {
    const sourceId = id(row.id), projectId = id(row.projectId);
    const payableId = id(row.payableId) || (row.type === 'PAYABLE' ? sourceId : '');
    if (!sourceId || !Object.prototype.hasOwnProperty.call(types, row.type)) throw Error('原采购、费用编号无效，请重试');
    const project = projectId ? '/pages/build/record/index?id=' + projectId : '';
    const finance = '/pages/admin/finance-desk/index?view=flows&tab=payables&fromExpenseReview=1';
    return { key: row.type + ':' + sourceId, label: row.label || types[row.type], id: sourceId, type: types[row.type],
      date: day(row.date), amount: money(row.amountCents),
      sourceUrl: project && row.type === 'SUPPLY' ? project + '&view=material&homeSupply=' + sourceId
        : project && row.type === 'ENGINEERING_EXPENSE' ? project + '&view=expenses&expenseId=' + sourceId : '',
      payableUrl: !payableId ? '' : projectId ? finance + '&homePayable=' + payableId + '&projectId=' + projectId
        : finance + '&messageType=fin_payable&messageObject=' + payableId };
  });
}

function form(body, original) {
  return { ...body, ...(body.afterSaleReference ? {archivedAfterSale:true,separatePaymentDate:!!body.paymentDate} : {}), amount: original.amount, scopeLabel: original.scopeLabel,
    payerUserIdLabel: body.payerName || '', voucherName: body.voucherFileId ? '已保存原凭据' : '' };
}

module.exports = { duplicate, candidates, signature, form };
