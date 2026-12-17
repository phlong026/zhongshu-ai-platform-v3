const http=require('../api/http');
const {read,confirmsReceivableView}=require('./receivable-read-view');
const labels={signed:'本月合同签约',customerNet:'本月净回款',newCustomers:'本月新增',visits:'实际接待',publications:'发布内容',opportunities:'跟进商机',budgets:'待确认预算',designs:'设计办理中',followups:'待跟进',handover:'待移交',building:'在建项目',preparing:'待开工',receiving:'待接收',nextNodes:'近7天节点',toDeliver:'待交付',delivered:'本月交付',overdueNodes:'逾期节点',materials:'待到货材料',rectifications:'待整改',projectDue:'到期款未收',net:'收支净额',received:'已登记收款',paid:'已登记付款',clientRefund:'客户退款',expenseRefund:'支出退回',receivable:'待收余额',payable:'待付余额',verify:'待核实',reimbursements:'待报销',incomplete:'待完善',commissions:'设计委托',attention:'需关注工程',dueReceipt:'到期待收',soonPayable:'近期需付'};
Object.assign(labels,{unpostedExpense:'待挂账费用',projectDueReview:'项目归属待核',undatedReceipt:'待收无到期日',undatedPayable:'待付无到期日',materialPayableReview:'材料取消待核实'});
const moneyKeys=['signed','customerNet','net','received','paid','clientRefund','expenseRefund','receivable','payable','unpostedExpense','dueReceipt','soonPayable','reimbursements','projectDueReview','undatedReceipt','undatedPayable','materialPayableReview'];
const groups={business:{primary:['signed','customerNet'],secondary:['newCustomers','visits','publications','opportunities','budgets','designs'],alerts:['followups','handover']},engineering:{primary:['building','preparing','receiving'],secondary:['nextNodes','toDeliver','delivered'],alerts:['overdueNodes','materials','projectDue']},owner:{primary:['signed','customerNet'],secondary:['newCustomers','commissions','paid'],engineering:['building','delivered','attention'],funds:['dueReceipt','soonPayable','projectDue','projectDueReview','undatedReceipt','undatedPayable','materialPayableReview']},finance:{primary:['received','paid','net'],balances:['receivable','payable'],secondary:['verify','reimbursements']}};
const currentPeriod=()=>require('./account').localDate().slice(0,7);
const validCents=value=>typeof value==='string'?/^-?\d+$/.test(value):typeof value==='number'&&Number.isSafeInteger(value);
const validCount=value=>(typeof value==='number'||typeof value==='string'&&/^\d+$/.test(value))&&Number.isSafeInteger(Number(value))&&Number(value)>=0;
function metricMoney(value){
 if(!validCents(value))return '—';
 const m=money(value);return m.value==='—'?'—':m.value+m.unit;
}
function money(cents,compact=true){
 const n=Number(cents);
 if(!Number.isSafeInteger(n)||!compact&&typeof cents==='string'){
  if(typeof cents!=='string'||!/^[-]?\d+$/.test(cents))return {value:'—',unit:'元'};
  const digits=cents.replace(/^-/,'').padStart(3,'0'),whole=digits.slice(0,-2).replace(/\B(?=(\d{3})+(?!\d))/g,','),decimal=digits.slice(-2).replace(/0+$/,'');
  return {value:(cents.startsWith('-')?'-':'')+whole+(decimal?'.'+decimal:''),unit:'元'};
 }
 if(compact&&Math.abs(n)>=1000000)return {value:(n/1000000).toFixed(2).replace(/\.?0+$/,''),unit:'万'};
 return {value:(n/100).toLocaleString('en-US',{maximumFractionDigits:2}),unit:'元'};
}
const agreementMetric=key=>['receivable','undatedReceipt','projectDue'].includes(key);
function metric(key,raw,role,oldReceivableView){
 const isMoney=moneyKeys.includes(key);
 const partial=agreementMetric(key)&&raw?.agreementReviewCount!=null;
 const cents=partial?raw.verifiedCentsExact:raw?.centsExact??raw?.cents;
 const known=!!raw&&validCount(raw.total)&&validCents(cents);
 const out={key,label:labels[key],value:'—',unit:isMoney?'元':({newCustomers:'人',visits:'人',publications:'条',designs:'单',commissions:'单',followups:'人',materials:'单',opportunities:'项',budgets:'项',handover:'项',rectifications:'项',verify:'笔',incomplete:'笔'}[key]||'个'),known:!!known,caption:''};
 if(role==='owner'&&key==='customerNet')out.label='所选月合同 / 工程净回款';
 if(role==='owner'&&key==='net')out.label='所选月公司净现金';
 if(role==='owner'&&key==='commissions')out.label='所选月发起设计委托';
 if(role==='owner'&&key==='designs')out.label='当前有效委托办理中';
 if(role==='owner'&&key==='delivered')out.label='所选月已交付';
 if(role==='owner'&&key==='projectDue')out.label='工程到期待收';
 if(role==='owner'&&key==='newCustomers')out.label='新增客户';
 if(role==='owner'&&key==='building')out.label='当前在建';
 if(raw&&oldReceivableView&&agreementMetric(key)){
  out.oldReceivableView=true;out.known=true;
  out.reviewText=out.caption='服务暂不支持原单核实，金额暂不显示';
  return out;
 }
 if(partial){
  const n=raw.agreementReviewCount;
  if(!validCount(n)||Number(n)<1||!validCount(raw.total))return out;
  if(raw.hasVerifiedTerms===true&&known){
   Object.assign(out,isMoney?money(cents):{value:String(raw.total)});
   out.amountText=money(cents,false).value;
  }else if(raw.hasVerifiedTerms!==false||Number(raw.total)!==0)return out;
  out.known=true;out.reviewCount=n;
  const basis=known?'已核实小计':'暂无已核金额';
  out.reviewText=out.caption=basis+(known&&!isMoney?' '+money(cents).value+money(cents).unit:'')+' · 待核 '+n+' 期';
  return out;
 }
 if(!known)return out;
 Object.assign(out,isMoney?money(cents):{value:String(raw.total),unit:out.unit});
 if(key==='signed')out.caption=raw.total+' 单合同';
 if(key==='customerNet')out.caption='财务已核实';
 if(key==='commissions')out.caption='首次登记或提交';
 if(key==='overdueNodes'&&Number(raw.total)>0&&raw.first_date){const date=typeof raw.first_date==='number'?new Date(raw.first_date+8*3600000).toISOString().slice(0,10):Array.isArray(raw.first_date)?raw.first_date.map((n,i)=>i?String(n).padStart(2,'0'):n).join('-'):String(raw.first_date).slice(0,10);const days=Math.floor((Date.parse(require('./account').localDate())-Date.parse(date))/86400000);if(Number.isFinite(days))out.caption='最长'+Math.max(0,days)+'天';}
 if(key==='projectDue')out.caption='工程推算及约定待收 '+money(cents).value+money(cents).unit;
 if(['projectDueReview','undatedReceipt','undatedPayable'].includes(key))out.caption=raw.total+' 笔未结';
 if(key==='materialPayableReview'){out.caption=raw.total+' 笔待核实 · 未付余额';out.empty=Number(raw.total)===0&&Number(cents)===0;}
 out.overdueCount=Number(raw.overdue_count||0);
 out.amountText=money(cents,false).value;
 return out;
}
function view(role,result){const raw=result&&result.metrics||{},mapped={};Object.keys(labels).forEach(key=>mapped[key]=metric(key,raw[key],role,result?.oldReceivableView));
 const overdueCents=raw.dueReceipt?.overdueCentsExact??raw.dueReceipt?.overdue_cents;
 const overdue=metricMoney(overdueCents);
 if(mapped.receivable.known&&!mapped.receivable.reviewCount&&!mapped.receivable.oldReceivableView&&mapped.dueReceipt.known)mapped.receivable.caption='到期 '+mapped.dueReceipt.value+mapped.dueReceipt.unit+' · 逾期 '+overdue;
 if(mapped.payable.known&&mapped.soonPayable.known)mapped.payable.caption='近期需付 '+mapped.soonPayable.value+mapped.soonPayable.unit;
 if(mapped.dueReceipt.known)mapped.dueReceipt.caption='其中逾期 '+overdue;
 mapped.soonPayable.caption='已逾期及未来7天';
 const out={metrics:mapped};
 Object.entries(groups[role]||{}).forEach(([k,keys])=>out[k]=keys.map(key=>mapped[key]));
 if(role==='finance'&&result?.metrics){
  out.hasDetails=true;
  // 已知没有金额且没有记录才折叠。取消的材料可能还有零余额原单等财务核实。
  const needsRow=key=>!mapped[key].known||Number(raw[key].total)>0||
   (moneyKeys.includes(key)&&Number(raw[key].centsExact??raw[key].cents)!==0);
  out.showClientRefund=needsRow('clientRefund');
  out.showExpenseRefund=needsRow('expenseRefund');
  out.showIncomplete=needsRow('incomplete');
  out.showDue=needsRow('dueReceipt')||needsRow('soonPayable')||!validCents(overdueCents)||Number(overdueCents)!==0;
  out.overdue=overdue;
  out.showPending=needsRow('verify')||needsRow('reimbursements');
  out.showMaterial=needsRow('materialPayableReview');
  out.materialCount=mapped.materialPayableReview.known?raw.materialPayableReview.total:'—';
 }
 return out;
}
function detailUrl(role,key,period){return '/pages/home-metrics/index?role='+encodeURIComponent(role)+'&metric='+encodeURIComponent(key)+'&period='+encodeURIComponent(period);}
function teamFocus(area, period, page = 1) {
  return http.get('/franchise/home/team/focus', {area, period, page});
}
// dueReceipt is sorted by date descending. Skip whole pages due today without
// losing the one overdue row that may straddle the preview's page boundary.
async function overduePage(period,page,alive,preview=false){
 const read=async n=>{
  const r=await module.exports.details('owner',period,'dueReceipt',n);
  if(!alive())return null;
  if(r?.period!==period||!Array.isArray(r.rows)||Number(r.page)!==n||!validCount(r.total)
    ||!validCount(r.overdue_count)||Number(r.overdue_count)>Number(r.total)||!(Number(r.pageSize)>0))throw Error('逾期明细不完整');
  return r;
 };
 let r=await read(page);
 if(!r)return null;
 if(page===1&&Number(r.overdue_count)>0){
  const first=1+Math.floor((Number(r.total)-Number(r.overdue_count))/Number(r.pageSize));
  if(first>1){page=first;r=await read(page);if(!r)return null;}
 }
 const today=require('./account').localDate(),overdue=row=>row.date&&row.date<today;
 const rows=r.rows.filter(overdue),more=page*r.pageSize<Number(r.total);
 if(preview&&more&&rows.length<2&&Number(r.overdue_count)>rows.length){
  const next=await read(page+1);if(!next)return null;
  rows.push(...next.rows.filter(overdue));
 }
 return {...r,rows:preview?rows.slice(0,2):rows,page,more:more&&Number(r.overdue_count)>0,
  total:r.overdue_count,centsExact:r.overdueCentsExact??r.overdue_cents,cents:null,
  note:'仅统计约定到期日早于今天的施工合同未收款。'};
}
module.exports={overduePage,labels,groups,money,metric,view,currentPeriod,detailUrl,teamFocus,agreementMetric,confirmsReceivableView,
 load:(role,period,department)=>(role==='business'?http.get:read)('/franchise/home',{role,period,...(role==='owner'&&department?{department}:{})}),
 details:(role,period,key,page)=>(agreementMetric(key)?read:http.get)('/franchise/home/metrics/'+encodeURIComponent(key),{role,period,page})};
