const http=require('../../api/http');
const auth=require('../../api/auth');
const apiScope=require('../../utils/api-scope');
const Home=require('../../utils/home-metrics');
const root='/franchise/home/engineering-period';
const choices=[{key:'day',label:'日'},{key:'week',label:'周'},{key:'month',label:'月'},{key:'year',label:'年'}];
const currentKeys=['building','preparing','receiving'];
const labels={building:'在建项目',preparing:'待开工',receiving:'待接收',overdueNodes:'逾期节点',nodeCompletion:'节点完成率',materialBudget:'材料预算差额',unreceived:'未收款'};
const details={
 overdueNodes:'按所选期间的原计划完成日统计，到今天仍未完成且已过计划日才计入。旧计划没有原基线时使用已登记的结束日。',
 nodeCompletion:'已实际完成的节点 ÷ 本期应完成的有效节点。逾期后已完成也计入；重新打开、完成日期待核或晚于今天的节点不计入已完成。没有应完成节点时不显示比例。',
 unreceived:'只统计所选期间内有明确到期证据、截至今天仍未收齐的正式合同期次。只扣已核实的原单净实收，客户有效退款冲回，不纳入待核申报或工程计划估算。'
};
const detailKey=key=>Object.prototype.hasOwnProperty.call(details,key);
const validRange=key=>choices.some(c=>c.key===key);
const id=value=>typeof value==='string'&&/^[1-9][0-9]{0,18}$/.test(value);
const count=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
const cents=value=>typeof value==='string'&&/^(?:0|[1-9][0-9]*)$/.test(value);
const iso=date=>date.toISOString().slice(0,10);
function calendar(value) {
 if(typeof value!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)||value<'1900-01-01')return null;
 const date=new Date(value+'T00:00:00Z');
 return Number.isFinite(+date)&&iso(date)===value?date:null;
}
function span(range, asOf) {
 const last=calendar(asOf);
 if(!last||!validRange(range))return null;
 const start=new Date(last),next=new Date(last);
 if(range==='week')start.setUTCDate(last.getUTCDate()-((last.getUTCDay()+6)%7));
 if(range==='month')start.setUTCDate(1);
 if(range==='year')start.setUTCMonth(0,1);
 next.setUTCDate(next.getUTCDate()+1);
 return {startDate:iso(start),endDateExclusive:iso(next)};
}
const format=value=>Number(value.slice(5,7))+'月'+Number(value.slice(8,10))+'日';
function dateLabel(w) {
 if(w.startDate===w.asOf)return (w.range==='year'?w.asOf.slice(0,4)+'年':'')+format(w.asOf);
 if(w.startDate.slice(0,4)!==w.asOf.slice(0,4))return w.startDate.slice(0,4)+'年'+format(w.startDate)+'–'+w.asOf.slice(0,4)+'年'+format(w.asOf);
 if(w.range==='year')return w.startDate.slice(0,4)+'年'+format(w.startDate)+'–'+format(w.asOf);
 return format(w.startDate)+'–'+(w.startDate.slice(0,7)===w.asOf.slice(0,7)?Number(w.asOf.slice(8,10))+'日':format(w.asOf));
}
const context=()=>{
 const post=http.token()&&auth.currentApiPost();
 if(!post||post.orgType!=='store'||!['engineer','project-manager'].includes(post.roleCode))return null;
 const storeId=String(post.orgId||''),postId=String(post.postId||'');
 const selected=http.currentPostId?.();
 if(selected&&String(selected)!==postId)return null;
 const key=apiScope();
 return key&&id(storeId)&&id(postId)?{key,storeId,postId}:null;
};
const sameScope=(raw,ctx)=>raw?.role==='engineering'&&raw.storeId===ctx.storeId&&raw.postId===ctx.postId;
function confirmWindow(raw,ctx,range,anchor) {
 const expected=span(range,raw?.asOf);
 if(!sameScope(raw,ctx)||raw.range!==range||!expected||!calendar(raw.today)||raw.asOf>raw.today
    ||raw.startDate!==expected.startDate||raw.endDateExclusive!==expected.endDateExclusive
    ||raw.asOf!==(anchor||raw.today))throw Error('工程统计响应与当前岗位或日期不符');
 return {range,asOf:raw.asOf,today:raw.today,...expected};
}
const tile=(key,value='—',unit='',caption='',enabled=false)=>({key,label:labels[key],value,unit,caption,enabled});
function currentTiles(raw) {
 return currentKeys.map(key=>tile(key,count(raw?.[key])?String(raw[key]):'—',count(raw?.[key])?'个':'','',count(raw?.[key])));
}
function currentResult(raw,ctx) {
 if(!sameScope(raw,ctx)||!calendar(raw.today)||!currentKeys.every(key=>count(raw.current?.[key])))throw Error('工程当前状态响应不完整');
 return {today:raw.today,tiles:currentTiles(raw.current)};
}
function nodeFacts(raw) {
 if(!count(raw?.planned)||!count(raw.completed)||!count(raw.overdue)||raw.completed+raw.overdue>raw.planned)
   throw Error('节点统计响应不完整');
 return raw;
}
function cashFacts(raw) {
 if(!count(raw?.total)||!count(raw.reviewCount)||!cents(raw.amountCents)||((raw.amountCents==='0')!==(raw.total===0)))
   throw Error('未收款统计响应不完整');
 return raw;
}
function tileFor(key,raw,exact=false){
 if(key==='overdueNodes')return tile(key,String(nodeFacts(raw).overdue),'个','',true);
 if(key==='nodeCompletion'){
  const {planned,completed}=nodeFacts(raw);
  const value=planned?String(Math.round(completed*1000/planned)/10):'—';
  return tile(key,value,planned?'%':'',planned?completed+' / '+planned+' 个已完成':'无应完成节点',planned>0);
 }
 const {total,reviewCount,amountCents}=cashFacts(raw);
 const money=reviewCount>0&&!total?{value:'—',unit:''}:Home.money(amountCents,!exact);
 return tile(key,money.value,money.unit,reviewCount?(total?'已核小计 · ':'')+reviewCount+' 期待核':'本期到期未收',!!(total||reviewCount));
}
const icons={overdueNodes:'/assets/studio-clock.png',nodeCompletion:'/pages/engineering/assets/tasks.png',materialBudget:'/assets/money.png',unreceived:'/assets/contract.png'};
const withIcon=item=>({...item,icon:icons[item.key]});
const unknownTiles=()=>[tile('overdueNodes'),tile('nodeCompletion'),tile('materialBudget','—','','待建预算'),tile('unreceived')].map(withIcon);
function periodResult(raw,ctx,range){
 const window=confirmWindow(raw,ctx,range);
 if(raw.metrics?.materialBudget!=='NO_COMPARABLE_BUDGET')throw Error('材料预算口径未核实');
 const {nodes,unreceived}=raw.metrics;
 return {window,tiles:[tileFor('overdueNodes',nodes),tileFor('nodeCompletion',nodes),
  tile('materialBudget','—','','待建预算'),tileFor('unreceived',unreceived)].map(withIcon)};
}
function validRow(raw,key,window){
 if(!id(raw?.id)||!id(raw.projectId)||typeof raw.title!=='string'||typeof raw.label!=='string'||!calendar(raw.dueOn)
  ||raw.dueOn<window.startDate||raw.dueOn>=window.endDateExclusive)throw Error('明细原单不完整');
 if(key==='unreceived'){
  if(!id(raw.contractId)||!count(raw.planVersion)||!raw.planVersion||!/^(SIGN_AFTER|BASE_DONE|CAP_DONE|first|tail|STAGE_[0-9]+)$/.test(raw.stage)
   ||!cents(raw.amountCents)||raw.amountCents==='0')throw Error('收款期次无法核实');
  return {...raw,amountText:'¥'+Home.money(raw.amountCents,false).value,caption:'到期 '+raw.dueOn};
 }
 const unfinished=['PENDING','IN_PROGRESS'].includes(raw.status);
 if(!unfinished&&raw.status!=='DONE'||typeof raw.legacyPlan!=='boolean'||typeof raw.overdue!=='boolean'
  ||raw.overdue!==(unfinished&&raw.dueOn<window.today)||key==='overdueNodes'&&!raw.overdue
  ||raw.completedOn!=null&&(unfinished||!calendar(raw.completedOn)||raw.completedOn>window.today))throw Error('节点状态无法核实');
 return {...raw,caption:(raw.legacyPlan?'旧计划结束日 ':'原计划完成日 ')+raw.dueOn,
  statusText:raw.completedOn?'实际完成 '+raw.completedOn:raw.overdue?'仍未完成 · 已逾期':unfinished?'尚未完成':'完成日期待核'};
}
function parseDetail(raw,ctx,key,range,asOf,page) {
 const window=confirmWindow(raw,ctx,range,asOf);
 if(raw.key!==key||raw.page!==page||raw.pageSize!==30||!Array.isArray(raw.rows))throw Error('明细响应与请求不符');
 const metric=tileFor(key,raw.summary,true);
 const total=key==='unreceived'?raw.summary.total:key==='overdueNodes'?raw.summary.overdue:raw.summary.planned;
 const rows=raw.rows.map(row=>validRow(row,key,window));
 if(rows.length!==Math.max(0,Math.min(30,total-(page-1)*30))||new Set(rows.map(row=>row.id)).size!==rows.length)
  throw Error('明细已变化，请刷新');
 return {window,metric,rows,total,more:page*30<total};
}
function original(raw,ctx,key,range,asOf,expected) {
 const window=confirmWindow(raw,ctx,range,asOf);
 if(raw.key!==key)throw Error('原单与指标不符');
 const row=validRow(raw.row,key,window);
 if(row.id!==expected.id||row.projectId!==expected.projectId||row.dueOn!==expected.dueOn
   ||(key==='unreceived'?(row.contractId!==expected.contractId||row.planVersion!==expected.planVersion
        ||row.stage!==expected.stage||row.amountCents!==expected.amountCents)
        :(row.milestone!==expected.milestone||row.status!==expected.status||row.completedOn!==expected.completedOn
        ||row.legacyPlan!==expected.legacyPlan)))throw Error('原单已变化，请刷新');
 return row;
}
const denied=e=>e?.postInvalid||[e?.code,e?.statusCode,e?.status].some(c=>[401,403,1103000002,1116000000].includes(Number(c)));
const unavailable=e=>[e?.code,e?.statusCode,e?.status].some(c=>Number(c)===404);
const qs=args=>Object.entries(args).map(([key,value])=>key+'='+encodeURIComponent(value)).join('&');
const detailPath=key=>root+'/metrics/'+encodeURIComponent(key);
module.exports={choices,labels,details,detailKey,validRange,id,calendar,context,dateLabel,denied,unavailable,currentTiles,currentResult,unknownTiles,
 periodResult,parseDetail,original,
 current:()=>http.get(root+'/current'),
 load:range=>http.get(root,{range}),
 detail:(key,range,asOf,page)=>http.get(detailPath(key),{range,asOf,page}),
 record:(key,range,asOf,row)=>http.get(detailPath(key)+'/record',{range,asOf,id:row.id,projectId:row.projectId,
  ...(key==='unreceived'?{contractId:row.contractId,planVersion:row.planVersion}:{})}),
 detailUrl:(ctx,key,w)=>'/pages/build/overview-detail/index?'+qs({key,range:w.range,asOf:w.asOf,storeId:ctx.storeId,postId:ctx.postId}),
 projectUrl:(row,key,ctx)=>'/pages/build/record/index?'+qs({
  id:row.projectId,...(key==='unreceived'?
   {view:'collection',installmentId:row.id,stage:row.stage,contractId:row.contractId,installmentVersion:row.planVersion}:
   {view:row.milestone==='START'?'start':'node',nodeId:row.id}),
  metricOriginal:'1',metricStoreId:ctx.storeId,metricPostId:ctx.postId})
};
