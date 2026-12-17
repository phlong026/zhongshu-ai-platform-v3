const Home=require('./home-metrics');
const Calendar=require('./business-home-period');
const base='/franchise/home/owner-period';
const labels={signed:'合同签约',customerNet:'合同与工程净回款',newCustomers:'新增客户',
 visits:'实际接待',videoPublications:'视频发布',projectDueAmount:'到期未收',materialDifference:'材料差额'};
const types={signed:['contract'],customerNet:['receipt','refund'],newCustomers:['customer'],
 visits:['customer'],videoPublications:['publication'],projectDueAmount:['receivable']};
const periodKeys=Object.keys(types).filter(key=>key!=='projectDueAmount');
const canRead=post=>post?.orgType==='store'&&['boss','owner'].includes(post.roleCode);
const count=value=>(typeof value==='number'||typeof value==='string'&&/^\d+$/.test(value))&&Number.isSafeInteger(Number(value))&&Number(value)>=0;
const cents=value=>typeof value==='string'&&/^-?\d+$/.test(value);
const request=(range,asOf=require('./account').localDate())=>({range,asOf});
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
 if(!raw||raw.key!==key||!count(raw.total)||!cents(raw.centsExact)||raw.monthly!==periodKeys.includes(key))return empty;
 if(key==='projectDueAmount'){
  if(!verified||raw.unit!=='元'||raw.centsExact.startsWith('-')||raw.agreementReviewCount!=null||
    (Number(raw.total)===0)!==/^0+$/.test(raw.centsExact))return empty;
  const display=Home.money(raw.centsExact);
  return {...empty,...display,unit:display.unit==='万'?'万元':display.unit,known:true,amountText:Home.money(raw.centsExact,false).value};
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
 const checkId=Calendar.numberId,periodic=periodKeys.includes(key);
 if(!window||data.key!==key||data.monthly!==periodic||data.page!==page||data.pageSize!==30||
  !(show.known||key==='videoPublications'&&show.caption==='待核实')||
  !Array.isArray(data.rows)||data.rows.length!==Math.max(0,Math.min(30,Number(data.total)-(page-1)*30))||
  !data.rows.every(row=>types[key]?.includes(row.source_type)&&checkId(row.id)&&checkId(row.source_id)&&
   (['publication','receivable'].includes(row.source_type)||row.id===row.source_id)&&
   (!periodic||Calendar.inside(row.date,window))&&
   (!['signed','newCustomers','visits'].includes(key)||checkId(row.customer_id))&&
   (row.source_type!=='customer'||row.id===row.customer_id)&&
   (row.source_type!=='receivable'||verified&&row.id===row.stage_id&&checkId(row.project_id)&&checkId(row.customer_id)&&
    Calendar.validAnchor(row.date)&&row.date<=require('./account').localDate()&&row.date_source==='FINANCE_REGISTERED'&&
    typeof row.amount_cents==='string'&&/^[1-9][0-9]*$/.test(row.amount_cents))))
  throw Error('明细响应不属于所选期间或原单');
 return window;
}
function canReadRecord(key,type){
 return key==='customerNet'&&['receipt','refund'].includes(type)||key==='projectDueAmount'&&type==='receivable';
}
function readRecord(data,key,type,id,selected){
 const window=windowOf(data,selected);
 if(!window||data.key!==key||data.type!==type||data.id!==id||
  (key==='customerNet'?!Calendar.inside(data.date,window):
   !Home.confirmsReceivableView(data)||!Calendar.numberId(data.project_id)||!Calendar.validAnchor(data.date)||
   data.date>require('./account').localDate()))
  throw Error('资金原单不属于所选期间或工程');
 return data;
}
module.exports={ranges:Calendar.ranges,validRange:Calendar.validRange,validAnchor:Calendar.validAnchor,
 numberId:Calendar.numberId,inside:Calendar.inside,unavailable:Calendar.unavailable,denied:Calendar.denied,
 labels,periodKeys,canReadKey,canRead,canReadRecord,request,query,financeParams,financeWindow,metric,readOverview,readDetail,readRecord,
 home:(http,selected,includeCurrent)=>http.get(base,{...selected,includeCurrent},{includeHttpStatus:true}),
 details:(http,key,page,selected)=>http.get(base+'/metrics/'+encodeURIComponent(key),{...selected,page},{includeHttpStatus:true}),
 record:(http,key,type,id,selected)=>http.get(base+'/metrics/'+encodeURIComponent(key)+'/record',{...selected,type,id}),
 detailUrl:(key,window)=>Home.detailUrl('owner',key,window.asOf.slice(0,7))+query(window),
 ledgerUrl:(view,window)=>'/pages/admin/cash-ledger/index?period='+window.asOf.slice(0,7)+'&view='+view+query(window)};
