const {day}=require('./finance-date');
const Commitments=require('./ledger-commitments');
const money=value=>{const cents=Number(value||0);return Number.isFinite(cents)?(cents/100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g,','):'0.00';};
const status={PENDING_START:'待开工',IN_PROGRESS:'在建',READY_DELIVER:'待交付',DELIVERED:'已交付',ARCHIVED:'已归档'};
const typeLabel={RECEIPT:'收款',PAYMENT:'付款',ADVANCE:'员工垫付',PAYABLE:'费用应付',CONFIRMED_ENGINEERING_COST:'已确认工程费用',REFUND:'退款',EXPENSE_REFUND:'支出退回',RECEIVABLE:'合同应收'};
const sourceName=row=>row.type==='REFUND'?'客户退款':row.type==='EXPENSE_REFUND'?'支出退回':({performance:'项目回款提成',FULL:'设计费',FIRST:'设计首款',TAIL:'设计尾款',engineering:'材料采购',engineering_expense:'工程费用'}[row.name]||row.name||typeLabel[row.type]||'其他费用');
function bookRows(entries){return (entries||[]).map(r=>({...r,key:r.type+':'+r.id,amount:money(r.amount_cents),date:day(r.date),label:typeLabel[r.type]||'其他',note:r.note||(['REFUND','EXPENSE_REFUND'].includes(r.type)?r.name:''),name:sourceName(r),tone:['RECEIPT','EXPENSE_REFUND'].includes(r.type)?'income':'expense',sign:['RECEIPT','EXPENSE_REFUND'].includes(r.type)?'+':['PAYABLE','CONFIRMED_ENGINEERING_COST'].includes(r.type)?'':'−',statusText:Commitments.holdLabel(r.payable_hold)||(r.status==='已核实'||r.status==='已登记'?'已登记':r.status==='进行中'?'费用依据':r.status),sourceLabel:r.source_type==='design'?'设计委托':r.source_type==='reimbursement'?'员工报销':r.name==='engineering'?'工程采购':r.category||(r.type==='CONFIRMED_ENGINEERING_COST'?'工程费用':'其他'),isEmployee:r.type==='ADVANCE'||r.funding_type==='EMPLOYEE'}));}
function filteredRows(rows, tab) {
  return (rows || []).filter(row => {
    if (tab === 'cost') return row.type === 'CONFIRMED_ENGINEERING_COST' ||
      (row.type === 'PAYABLE' && row.source_type !== 'reimbursement' && row.status !== '已作废');
    if (tab === 'employee') return row.isEmployee || row.source_type === 'reimbursement' || row.category === '员工往来';
    return ['RECEIPT', 'PAYMENT', 'REFUND', 'EXPENSE_REFUND'].includes(row.type) && !row.isEmployee;
  });
}
function employees(book, reimbursements) {
  // The 500 displayed ledger entries are not the employee balance scope.
  const ids = new Set(Array.isArray(book?.reimbursementIds) ? book.reimbursementIds.map(String) : []);
  const rows = (reimbursements || []).filter(row => ids.has(String(row.id)));
  const bookEmployeeDetailsMissing = new Set(rows.map(row => String(row.id))).size !== ids.size;
  return {
    bookEmployeeDetailsMissing,
    bookEmployeeRows: bookEmployeeDetailsMissing ? [] : rows.map(row => ({
      ...row, eligibleText: money(row.eligible_cents), paidText: money(row.reimbursed_cents),
      recoveredText: money(row.recovered_cents),
      remainingText: money(Math.abs(row.remaining))
    }))
  };
}
function summary(s, accounting, scope) {
  const payables=Commitments.payableRows(s);
  return [{key:'received',label:'累计收款',value:money(s.received_cents)},
    {key:'paid',label:'累计付款',value:money(s.paid_cents)},
    Commitments.receivable(s,accounting,scope),
    ...(payables.length ? payables : [{key:'payable',label:'项目待付',value:s.outstanding_cents==null?'—':money(s.outstanding_cents)}])];
}
function books(rows, keyword='', tab='all') {
  const term = keyword.trim().toLowerCase();
  return (rows || []).filter(row => {
    const type = row.scope === 'company' ? 'company' : row.scope.split(':')[0];
    return ['company', 'project', 'book'].includes(type) && (type !== 'book' || !row.project_id) &&
      (tab === 'all' || type === tab) && (!term || (row.name+' '+(row.location||row.address||'')).toLowerCase().includes(term));
  }).map(row => {
    const kind = row.scope === 'company' ? '公司日常账' : row.scope.startsWith('book:') ? '前期客户款项' : '项目账本';
    return { ...row, id: row.scope, statusText: row.scope.startsWith('project:') ? status[row.status] || row.status : '',
      kind, url: '/pages/admin/finance-desk/index?view=book&bookScope=' + encodeURIComponent(row.scope) };
  });
}
module.exports={money,bookRows,filteredRows,employees,summary,books,status};
