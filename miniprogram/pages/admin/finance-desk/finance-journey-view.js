const V=require('../../../utils/finance-workbench-view');
const {day}=require('../../../utils/finance-date');
const PF=require('../../../utils/platform-finance');
const stageName=s=>({SIGN_AFTER:'签约款',BASE_DONE:'基础完成款',CAP_DONE:'封顶款',tail:'交付尾款',performance:'项目回款提成',FULL:'设计费',FIRST:'设计首款',TAIL:'设计尾款',engineering:'材料采购',engineering_expense:'工程费用'}[s]||s||'其他费用');
const scopeOf=r=>r.projectId||r.project_id?'project:'+String(r.projectId||r.project_id):r.bookId||r.book_id?'book:'+String(r.bookId||r.book_id):'company';
function context(row,books,stages=[]){
 let scope=scopeOf(row);
 const contract=String(row.sourceRef||'').match(/^(?:sale(?:-allocation)?|perf-commission:contract):([^:]+)/);
 if(contract&&row.requires_method_confirmation===true&&!scope.startsWith('project:'))return {scope:'contract:'+contract[1],projectName:'原工程待核实'};
 const stage=contract&&stages.find(s=>String(s.contract_id)===contract[1]);
 if(contract&&!scope.startsWith('project:')){const matched=books.find(b=>String(b.sale_contract_id)===contract[1]);scope=matched?matched.scope:stage?.project_id?'project:'+stage.project_id:'contract:'+contract[1];}
 const book=books.find(b=>b.scope===scope);
 const projectName=scope.startsWith('project:')&&(row.project_name||row.projectName);
 const fallback=stage?stage.customer_name+' · 合同款':scope.startsWith('contract:')?'客户合同款':scope==='company'?'公司日常账':'待补充归属';
 return {scope,projectName:book?.name||projectName||fallback};
}
function payableRows(facts,books,stages,reimbursements=[],summary){
 const byId=new Map(reimbursements.map(row=>[String(row.id),row]));
 const rows=facts?PF.payableProgress(facts.payables||[],facts.payments||[],facts.refunds||[],facts.receipts):summary||[];
 return rows.map(q=>{
  const original=q.sourceType==='reimbursement'?byId.get(String(q.id)):null;
  const authoritative=original&&Number.isSafeInteger(Number(original.remaining));
  const remaining=authoritative?Math.max(0,Number(original.remaining)):q.remainingCents;
  return {
 ...q,id:String(q.id),...context(q,books,stages),name:q.name||stageName(q.stage),counterparty:q.recipient||'收款方待补充',
   totalText:V.money(q.totalCents),paidText:V.money(q.paidCents),remainingCents:remaining,remainingText:V.money(remaining),
   label:(q.name||stageName(q.stage))+' · '+(q.recipient||'')+' · '+(q.materialReturnHold===true?'退料待核实':'待付 ¥'+V.money(remaining)),
   canPay:q.materialReturnHold!==true&&(authoritative?q.status!=='已作废'&&remaining>0:q.canPay),
   canAdjust:!['design','reimbursement','performance'].includes(q.sourceType)&&!isFundMovement(q),allowEmployee:q.sourceType==='design',date:day(q.businessDate||q.dueDate)
  };
 });
}
const { isFundMovement } = PF;
// 同一天会比较大量原单。旧版小程序没有 Intl 时沿用系统排序。
const compareId=typeof Intl!=='undefined'&&typeof Intl.Collator==='function'
 ? new Intl.Collator(undefined,{numeric:true}).compare
 : (a,b)=>a.localeCompare(b,undefined,{numeric:true});
function cashRows(facts,books,stages,role){
 const qs=new Map((facts.payables||[]).map(q=>[String(q.id),q]));
 const rs=new Map((facts.receipts||[]).map(r=>[String(r.id),r]));
 const ps=new Map((facts.payments||[]).map(p=>[String(p.id),p]));
 const totals=facts.refundTotals||PF.refundTotals(facts.refunds);
 const rows=[];
 const add=(raw,type,sourceKind,date,sign,name,source)=>{
  const q=source||{},key=({receipt:'r-',payment:'p-',refund:'f-'})[sourceKind]+raw.id;
  const refundDir=sourceKind==='refund'?(raw.refundDirection==='expense'?'expense':'client'):'';
  const recovery=sourceKind==='receipt'&&PF.isEmployeeRecovery(q);
  const employeeRecoveryRefund=refundDir==='client'&&PF.isEmployeeRecovery(q);
  const returned=(sourceKind==='receipt'?totals.receipts:totals.payments).get(String(raw.id))??0;
  const movement = sourceKind==='payment' && typeof raw.fundMovementLeg==='boolean' ? raw.fundMovementLeg : isFundMovement(q);
  const receiptRefund=recovery&&returned>0?'净归还 ¥'+V.money(Number(raw.amountCents)-returned):sourceKind==='receipt'&&returned>0
   ? (returned===Number(raw.amountCents)?'全额已退':'已退')+' ¥'+V.money(returned) : '';
  rows.push({...raw,...context(q,books,stages),id:String(raw.id),key,type,sourceKind,label:employeeRecoveryRefund?'员工归还退款':type==='RECEIPT'?'收款':type==='PAYMENT'?'付款':refundDir==='expense'?'支出退回':'客户退款',
   date:day(date),sign,tone:sign==='+'?'income':'expense',name,amount:V.money(raw.amountCents),amount_cents:raw.amountCents,
   counterparty:q.recipient||q.counterparty||'',source_type:q.sourceType,
   sourceLabel:q.category||(q.stage?stageName(q.stage):q.sourceType==='business'?'合同回款':type==='RECEIPT'?'其他收款':refundDir==='client'?'客户退款':'其他费用'),
   account_name:raw.accountName||'',transaction_no:raw.transactionNo||'',voucher_file_id:raw.voucherFileId,statusText:receiptRefund||'已登记',funding_type:raw.fundingType||'COMPANY',
   employeeRecovery:recovery,employeeRecoveryRefund,fundMovement:movement,internalTransfer:sourceKind!=='refund' && movement && q.category==='账户互转',canRefund:!recovery&&!isFundMovement(q)&&['receipt','payment'].includes(sourceKind)&&Number(raw.amountCents)>returned,refundableCents:Math.max(0,Number(raw.amountCents)-returned),
   canRevise:!recovery&&!isFundMovement(q)&&sourceKind==='receipt'&&['finance','finance-lead'].includes(role)&&['manual','business'].includes(q.sourceType),canVoid:!movement&&PF.canVoidPayment(role,sourceKind,raw.status),canCorrect:sourceKind==='refund'&&role==='finance-lead',category:type==='RECEIPT'?'收款':type==='PAYMENT'?'付款':refundDir==='expense'?'支出退回':'退款'});
 };
 for(const r of facts.receipts||[])if(r.status==='已登记'&&!r.deleted)add(r,'RECEIPT','receipt',r.receivedDate,'+',r.name||'收款',r);
 for(const p of facts.payments||[])if(p.status==='已核实'&&p.fundingType!=='EMPLOYEE'){
  const q=qs.get(String(p.payableId))||p;add(p,'PAYMENT','payment',p.payDate,'−',q.name||stageName(q.stage)||'付款',q);
 }
 for(const f of facts.refunds||[])if(PF.isActiveRefund(f)&&!(f.refundDirection==='expense'&&f.fundingType==='EMPLOYEE')){
  const expense=f.refundDirection==='expense',origin=expense?ps.get(String(f.paymentId)):rs.get(String(f.receiptId));
  const q=expense?(qs.get(String(origin&&origin.payableId))||origin):origin;
  add(f,expense?'EXPENSE_REFUND':'REFUND','refund',f.date,expense?'+':'−',(expense?'支出退回 · ':PF.isEmployeeRecovery(q)?'员工归还退款 · ':'客户退款 · ')+(q&&q.name||q&&stageName(q.stage)||origin&&origin.name||'原收付款'),q||f);
 }
 return rows.sort((a,b)=>b.date.localeCompare(a.date)||compareId(b.id,a.id));
}
function presentFlow(raw){
 const amount=Number(raw.amountCents),refundable=raw.refundableCents==null?amount:Number(raw.refundableCents);
 if(!Number.isSafeInteger(amount)||!Number.isSafeInteger(refundable))throw new Error('流水金额无效，请刷新重试');
 const returned=Math.max(0,amount-refundable),receipt=raw.sourceKind==='receipt';
 const statusText=raw.statusText||(receipt&&raw.employeeRecovery&&returned>0?'净归还 ¥'+V.money(refundable)
  :receipt&&returned>0?(returned===amount?'全额已退':'已退')+' ¥'+V.money(returned):'已登记');
 const label=raw.label||(raw.employeeRecoveryRefund?'员工归还退款':raw.type==='RECEIPT'?'收款':raw.type==='PAYMENT'?'付款':raw.type==='EXPENSE_REFUND'?'支出退回':'客户退款');
 const category=raw.category||(raw.type==='RECEIPT'?'收款':raw.type==='PAYMENT'?'付款':raw.type==='EXPENSE_REFUND'?'支出退回':'退款');
 return {...raw,id:String(raw.id),amountCents:amount,amount_cents:amount,refundableCents:refundable,
  date:day(raw.date||raw.businessDate),label,category,statusText,tone:raw.sign==='+'?'income':'expense',amount:V.money(amount),
  account_name:raw.accountName||'',transaction_no:raw.transactionNo||'',voucher_file_id:raw.voucherFileId,
  source_type:raw.sourceType,funding_type:raw.fundingType||'COMPANY',payable_id:raw.payableId==null?'':String(raw.payableId)};
}
function filterCash(rows,{month='',keyword='',direction='all',scope=''}={}){const word=keyword.trim().toLowerCase();return rows.filter(r=>(!month||r.date.slice(0,7)===month)&&(!scope||r.scope===scope)&&(direction==='all'||(direction==='in'?r.sign==='+':r.sign!=='+' ))&&(!word||[r.name,r.projectName,r.counterparty,r.transaction_no].join(' ').toLowerCase().includes(word)));}
function refundOptions(sources,cashRows,sourceKind) {
 const byId=new Map(cashRows.filter(row=>row.sourceKind===sourceKind).map(row=>[row.id,row]));
 const labels=new Map(),suffixes=new Map();
 const options=sources.filter(source=>source.refundableCents>0&&!isFundMovement(source)&&!byId.get(String(source.id))?.fundMovement&&!(sourceKind==='receipt'&&(PF.isEmployeeRecovery(source)||PF.isEmployeeRecovery(byId.get(String(source.id)))))).map(source=>{
  const row=byId.get(String(source.id));
  const label=row?[row.projectName,row.name,'可退 ¥'+V.money(source.refundableCents)].join(' · '):source.label;
  const transaction=String(row?.transaction_no||source.transactionNo||'').trim();
  const suffix=transaction.slice(-8);
  labels.set(label,(labels.get(label)||0)+1);
  suffixes.set(label+'|'+suffix,(suffixes.get(label+'|'+suffix)||0)+1);
  return {...source,label,sourceName:row?.name||source.label,transaction,suffix};
 });
 return options.map(option=>{
  const {transaction,suffix,...source}=option;
  let label=source.label;
  if(labels.get(label)>1) {
   const ref=suffix&&suffixes.get(label+'|'+suffix)===1?'流水尾号 '+suffix:'原单 '+source.id;
   label=ref+' · '+label;
  }
  return {...source,label,referenceLabel:transaction?'原流水号':'原单号',reference:transaction||String(source.id)};
 });
}
// Presentation only: retain original IDs and net balances; an unavailable balance is not a settled record.
function reimbursementPresentation(records){
 const groups=['待报销','待归还','已结清','待核实'].map(state=>({state,rows:[]}));
 for(const record of records){
  const remaining=record.remaining;
  const group=groups[!Number.isSafeInteger(remaining)?3:remaining>0?0:remaining<0?1:2];
  group.rows.push({...record,state:group.state});
 }
 return {rows:groups.flatMap(group=>group.rows),counts:groups
  .filter((group,index)=>index<3||group.rows.length)
  .map(group=>({state:group.state,count:group.rows.length}))};
}
module.exports={isFundMovement,stageName,scopeOf,context,payableRows,cashRows,presentFlow,filterCash,refundOptions,reimbursementPresentation};
