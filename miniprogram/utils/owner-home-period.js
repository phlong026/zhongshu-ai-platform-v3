const Home=require('./home-metrics');
const Calendar=require('./business-home-period');
const base='/franchise/home/owner-period';
const labels={delivered:'工程交付',signed:'合同签约',customerNet:'合同与工程净回款',newCustomers:'新增客户',
 visits:'实际接待',videoPublications:'视频发布',projectDueAmount:'到期未收',materialDifference:'材料差额'};
const types={delivered:['project'],signed:['contract'],customerNet:['receipt','refund'],newCustomers:['customer'],
 visits:['customer'],videoPublications:['publication'],projectDueAmount:['receivable']};
const periodKeys=Object.keys(types).filter(key=>key!=='projectDueAmount'&&key!=='delivered');
const periodicKey=key=>key==='delivered'||periodKeys.includes(key);
const canRead=post=>post?.orgType==='store'&&['boss','owner'].includes(post.roleCode);
const count=value=>(typeof value==='number'||typeof value==='string'&&/^\d+$/.test(value))&&Number.isSafeInteger(Number(value))&&Number(value)>=0;
const cents=value=>typeof value==='string'&&/^-?\d+$/.test(value);
const request=(range,asOf=require('./account').localDate())=>({range,asOf});
const caption=(range,verified=false)=>{ const label=Calendar.ranges.find(item=>item.key===range)?.label||'期间'; return `所选${label}期间 · 工程状态截至今日 · ${verified?'已核实':'待核'}`; };
const query=({range,asOf})=>'&range='+encodeURIComponent(range)+'&asOf='+encodeURIComponent(asOf);
const financeParams=window=>({period:window.asOf.slice(0,7),...request(window.range,window.asOf)});
const canReadKey=key=>Object.hasOwn(types,key);
const windowOf=(data,{range,asOf})=>Calendar.windowOf(data,range,asOf,'owner');
const financeWindow=(data,selected)=>{
 const window=windowOf(data,selected);
 if(!window||data.period!==selected.asOf.slice(0,7))throw Error('资金响应不属于所选期间');
 return window;
};
function metric(key,raw,verified){
 const label=labels[key],empty={key,label,value:'—',unit:'',caption:'',known:false};
 if(!raw||raw.key!==key||!count(raw.total)||!cents(raw.centsExact)||raw.monthly!==periodicKey(key))return empty;
 if(key==='projectDueAmount'){
  if(!verified||raw.unit!=='元'||raw.centsExact.startsWith('-')||!count(raw.reviewCount)||
    (Number(raw.total)===0)!==/^0+$/.test(raw.centsExact))return empty;
  const reviewCount=Number(raw.reviewCount);
  const caption=reviewCount?'待核实 '+reviewCount+' 期':'';
  if(Number(raw.total)===0&&reviewCount)return {...empty,caption,reviewCount};
  const display=Home.money(raw.centsExact);
  return {...empty,...display,unit:display.unit==='万'?'万元':display.unit,known:true,
   amountText:Home.money(raw.centsExact,false).value,caption,reviewCount};
 }
 if(key==='videoPublications'){
  if(raw.unit!=='条'||!count(raw.unclassifiedCount))return empty;
  if(Number(raw.total)===0&&Number(raw.unclassifiedCount)>0)return {...empty,caption:'待核实'};
  return {...empty,value:String(raw.total),unit:'条',known:true,caption:Number(raw.unclassifiedCount)>0?'仅已核实':''};
 }
 if(key==='signed'&&(raw.centsExact.startsWith('-')||Number(raw.total)===0&&!/^0+$/.test(raw.centsExact)))return empty;
 return {...Home.metric(key,raw,'owner'),label};
}
function readOverview(data,selected){
 const window=windowOf(data,selected);
 if(!window||!data.metrics||!periodKeys.every(key=>Object.hasOwn(data.metrics,key)))throw Error('概览响应不属于所选期间');
 return {window,metrics:data.metrics,verified:Home.confirmsReceivableView(data)};
}
function readDetail(data,key,page,selected){
 const window=windowOf(data,selected),verified=Home.confirmsReceivableView(data),show=metric(key,data,verified);
 const checkId=Calendar.numberId,periodic=periodicKey(key);
 if(!window||data.key!==key||data.monthly!==periodic||data.page!==page||data.pageSize!==30||
  !(show.known||key==='videoPublications'&&show.caption==='待核实'||key==='projectDueAmount'&&show.reviewCount>0)||
  !Array.isArray(data.rows)||data.rows.length!==Math.max(0,Math.min(30,Number(data.total)-(page-1)*30))||
  !data.rows.every(row=>types[key]?.includes(row.source_type)&&checkId(row.id)&&checkId(row.source_id)&&
   (['publication','receivable'].includes(row.source_type)||row.id===row.source_id)&&
   (!periodic||Calendar.inside(row.date,window))&&
   (!['signed','newCustomers','visits'].includes(key)||checkId(row.customer_id))&&
   (row.source_type!=='project'||row.id===row.project_id)&&
   (row.source_type!=='customer'||row.id===row.customer_id)&&
   (row.source_type!=='receivable'||verified&&row.id===row.stage_id&&dueRef(row.source_id,row.plan_version,row.project_id)&&checkId(row.customer_id)&&
    Calendar.validAnchor(row.date)&&row.date<=require('./account').localDate()&&row.date_source==='CONTRACT_TRIGGER'&&
    typeof row.amount_cents==='string'&&/^[1-9][0-9]*$/.test(row.amount_cents))))
  throw Error('明细响应不属于所选期间或原单');
 return window;
}
function canReadRecord(key,type){
 return key==='customerNet'&&['receipt','refund'].includes(type)||key==='projectDueAmount'&&type==='receivable';
}
function dueRef(contractId,version,projectId) {
 const planVersion=typeof version==='string'&&/^[1-9][0-9]*$/.test(version)?Number(version):version;
 if(!Calendar.numberId(contractId)||!Number.isInteger(planVersion)||planVersion<1||planVersion>2147483647||
  projectId!=null&&!Calendar.numberId(projectId))return null;
 return {contractId,planVersion,...(projectId!=null?{projectId}:{})};
}
function dueQuery(row){
 const ref=dueRef(row.source_id,row.plan_version,row.project_id);
 return ref?'&contractId='+ref.contractId+'&planVersion='+ref.planVersion+
  (ref.projectId?'&projectId='+ref.projectId:''):'';
}
function readRecord(data,key,type,id,selected,ref){
 const window=windowOf(data,selected);
 if(!window||data.key!==key||data.type!==type||data.id!==id||
  (key==='customerNet'?!Calendar.inside(data.date,window):
   !ref||!Home.confirmsReceivableView(data)||data.contract_id!==ref.contractId||data.plan_version!==ref.planVersion||
   data.project_id!==(ref.projectId??null)||!Calendar.validAnchor(data.date)||data.date>require('./account').localDate()))
  throw Error('资金原单不属于所选期间、合同期次或计划版本');
 return data;
}
module.exports={ranges:Calendar.ranges,validRange:Calendar.validRange,validAnchor:Calendar.validAnchor,
 numberId:Calendar.numberId,inside:Calendar.inside,unavailable:Calendar.unavailable,denied:Calendar.denied,
 labels,periodKeys,periodicKey,caption,windowOf,canReadKey,canRead,canReadRecord,request,query,financeParams,financeWindow,metric,readOverview,readDetail,dueRef,dueQuery,readRecord,
 home:(http,selected,includeCurrent)=>http.get(base,{...selected,includeCurrent},{includeHttpStatus:true}),
 details:(http,key,page,selected)=>http.get(base+'/metrics/'+encodeURIComponent(key),{...selected,page},{includeHttpStatus:true}),
 record:(http,key,type,id,selected,ref)=>http.get(base+'/metrics/'+encodeURIComponent(key)+'/record',{...selected,type,id,...ref}),
 detailUrl:(key,window)=>Home.detailUrl('owner',key,window.asOf.slice(0,7))+query(window),
 ledgerUrl:(view,window)=>'/pages/admin/cash-ledger/index?period='+window.asOf.slice(0,7)+'&view='+view+query(window)};
