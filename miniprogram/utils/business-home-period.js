const Home=require('./home-metrics');
const API='/franchise/home/business-period';
const ranges=[{key:'day',label:'日'},{key:'week',label:'周'},{key:'month',label:'月'},{key:'year',label:'年'}];
const labels={signed:'合同签约额',customerNet:'净回款',newCustomers:'新增客户',visits:'实际接待',publications:'发布内容'};
const periodKeys=Object.keys(labels), currentKeys=['followups','handover'];
const validRange=key=>ranges.some(r=>r.key===key);
const day=value=>{
 if(typeof value!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)||value.startsWith('0000'))return null;
 const d=new Date(value+'T00:00:00Z');
 return Number.isFinite(d.getTime())&&iso(d)===value?d:null;
};
const iso=date=>date.toISOString().slice(0,10);
const validAnchor=value=>!!day(value);
const numberId=value=>typeof value==='string'&&/^[1-9][0-9]{0,18}$/.test(value);
const denied=e=>e?.postInvalid||[e?.code,e?.statusCode,e?.status].some(code=>[401,403,1103000002,1116000000].includes(Number(code)));
const unavailable=e=>[e?.code,e?.statusCode].some(code=>Number(code)===404);
function windowOf(data,range,anchor,role="business"){
 const from=day(data?.startDate),to=day(data?.endDateExclusive),at=day(data?.asOf);
 if(!validRange(range)||data?.role!==role||data.range!==range||!from||!to||!at||anchor&&data.asOf!==anchor)return null;
 const expected=new Date(at),end=new Date(at);
 if(range==='week')expected.setUTCDate(at.getUTCDate()-(at.getUTCDay()+6)%7);
 if(range==='month')expected.setUTCDate(1);
 if(range==='year')expected.setUTCMonth(0,1);
 end.setUTCDate(at.getUTCDate()+1);
 if(expected.getTime()!==from.getTime()||end.getTime()!==to.getTime())return null;
 const dateText=d=>(d.getUTCMonth()+1)+'月'+d.getUTCDate()+'日';
 const start=range==='year'||from.getUTCFullYear()!==at.getUTCFullYear()?from.getUTCFullYear()+'年'+dateText(from):dateText(from);
 const last=from.getUTCFullYear()!==at.getUTCFullYear()?at.getUTCFullYear()+'年'+dateText(at):
  from.getUTCMonth()===at.getUTCMonth()?at.getUTCDate()+'日':dateText(at);
 return {range,asOf:data.asOf,startDate:data.startDate,endDateExclusive:data.endDateExclusive,
  label:from.getTime()===at.getTime()?start:start+'–'+last};
}
function anchorForMonth(month,entryDay){
 const last=day(entryDay);
 if(!last||!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)||month>entryDay.slice(0,7))return '';
 if(month===entryDay.slice(0,7))return entryDay;
 const start=day(month+'-01');
 if(!start)return '';
 start.setUTCMonth(start.getUTCMonth()+1,0);
 return iso(start);
}
const periodParams=window=>({range:window.range,asOf:window.asOf});
const query=window=>'&range='+encodeURIComponent(window.range)+'&asOf='+encodeURIComponent(window.asOf);
function board(period={},current={}){
 const metrics={};
 for(const key of [...periodKeys,...currentKeys]){
  metrics[key]=Home.metric(key,(currentKeys.includes(key)?current:period)[key],'business');
  if(labels[key])metrics[key].label=labels[key];
 }
 return {metrics,primary:[metrics.signed,metrics.customerNet],
  secondary:[metrics.newCustomers,metrics.visits,metrics.publications]};
}
function readOverview(data,range,includeCurrent,anchor){
 const window=windowOf(data,range,anchor);
 const keys=includeCurrent?[...periodKeys,...currentKeys]:periodKeys;
 if(!window||!keys.every(key=>Home.metric(key,data?.metrics?.[key],'business').known))
  throw Error('业务概览响应与所选期间不符');
 return {window,metrics:data.metrics};
}
const inside=(date,window)=>!!day(date)&&date>=window.startDate&&date<window.endDateExclusive;
const types={signed:['contract'],customerNet:['receipt','refund'],newCustomers:['customer'],visits:['customer'],
 publications:['publication'],followups:['customer'],handover:['customer_handover','commission']};
function readDetail(data,key,page,requested){
 const window=windowOf(data,requested.range,requested.asOf);
 const periodic=periodKeys.includes(key);
 if(!window||data.key!==key||data.monthly!==periodic||data.page!==page||data.pageSize!==30||
    !Array.isArray(data.rows)||!Home.metric(key,data,'business').known||
    data.rows.length!==Math.max(0,Math.min(data.pageSize,Number(data.total)-(page-1)*data.pageSize))||
    !data.rows.every(row=>types[key]?.includes(row.source_type)&&numberId(row.id)&&numberId(row.source_id)&&
     (row.source_type==='publication'||row.id===row.source_id)&&(!periodic||inside(row.date,window))&&
     (!['signed','newCustomers','visits','followups'].includes(key)||numberId(row.customer_id))&&
     (row.source_type!=='customer'||row.id===row.customer_id)))
  throw Error('明细响应与所选期间、原单或页码不符');
 return window;
}
function readCash(data,type,id,requested){
 const window=windowOf(data,requested.range,requested.asOf);
 if(!window||data.type!==type||data.id!==id||!inside(data.date,window))throw Error('资金原单与所选期间不符');
 return data;
}
module.exports={ranges,labels,currentKeys,periodKeys,validRange,validAnchor,numberId,denied,unavailable,anchorForMonth,
 board,readOverview,readDetail,readCash,windowOf,inside,
 canRead:post=>post?.orgType==='store'&&['sales','sales-lead'].includes(post.roleCode),
 home:(http,range,includeCurrent)=>http.get(API,{range,includeCurrent},{includeHttpStatus:true}),
 details:(http,key,page,window)=>http.get(API+'/metrics/'+encodeURIComponent(key),{...periodParams(window),page},{includeHttpStatus:true}),
 cash:(http,type,id,window)=>http.get(API+'/metrics/customerNet/record',{...periodParams(window),type,id},{includeHttpStatus:true}),
 detailUrl:(key,window)=>Home.detailUrl('business',key,window.asOf.slice(0,7))+query(window),
 cashUrl:(row,window)=>'/pages/home-metrics/record?role=business&metric=customerNet&type='+row.source_type+
  '&id='+encodeURIComponent(row.source_id)+query(window)};
