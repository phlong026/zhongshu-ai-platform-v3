const Calendar=require('./business-home-period');
const {read}=require('./receivable-read-view');
const API='/franchise/home/finance-period';
const cash='/franchise/finance/workbench';
const types={received:'receipt',paid:'payment',net:null,clientRefund:'refund',expenseRefund:'refund'};
const periodic=key=>Object.hasOwn(types,key);
const query=({range,asOf})=>'&range='+range+'&asOf='+asOf;
const params=({range,asOf})=>({range,asOf,period:asOf.slice(0,7),rangeView:'finance'});
const windowOf=(data,{range,asOf})=>{
 const dates=Calendar.windowOf(data,range,asOf,'finance');
 if(!dates||data.period!==asOf.slice(0,7))throw Error('财务数据与所选期间不符');
 return dates;
};
const original=(key,type,id,window)=>'/pages/home-metrics/record?role=finance&metric='+key+'&type='+type+'&id='+id+query(window);
module.exports={
 periodic,windowOf,params,query,original,
 canRead:post=>post?.orgType==='store'&&['finance','finance-lead'].includes(post.roleCode),
 canReadRecord:(key,type)=>periodic(key)&&(types[key]===type||key==='net'&&['receipt','payment','refund'].includes(type)),
 ledgerUrl:window=>'/pages/admin/cash-ledger/index?rangeView=finance&period='+window.asOf.slice(0,7)+query(window),
 home:(selected,includeCurrent)=>read(API,{...selected,includeCurrent},{includeHttpStatus:true}),
 details:(key,page,selected)=>read(API+'/metrics/'+key,{...selected,page}),
 record:(key,type,id,selected)=>read(API+'/metrics/'+key+'/record',{...selected,type,id}),
 cashEntries:(http,window)=>http.get(cash+'/cash-entries',{...params(window),groupKey:'unassigned',pageNo:1,pageSize:1,countOnly:true})
};
