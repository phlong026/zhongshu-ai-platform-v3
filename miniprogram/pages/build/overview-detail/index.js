const Period=require('../engineering-period');
const Nav=require('../../../utils/page-navigation');
const empty={rows:[],more:false,metric:null,dateLabel:''};
Page({
 data:{title:'工程明细',definition:'',...empty,loading:false,opening:false,error:''},
 onLoad(o={}){
  if(Period.detailKey(o.key)&&Period.validRange(o.range)&&Period.calendar(o.asOf)
     &&Period.id(o.storeId)&&Period.id(o.postId)){
   this.entry={key:o.key,range:o.range,asOf:o.asOf,storeId:o.storeId,postId:o.postId};
   this.setData({title:Period.labels[o.key],definition:Period.details[o.key]});
  }
 },
 onShow(){this.__visible=true;return this.load();},
 onHide(){this.__visible=false;this.invalidate();},
 onUnload(){this.__visible=false;this.invalidate();},
 onPullDownRefresh(){return this.load().finally(()=>wx.stopPullDownRefresh());},
 invalidate(){this.__revision=(this.__revision||0)+1;this.__open=null;},
 scope(){
  const ctx=Period.context(),entry=this.entry;
  return entry&&ctx?.storeId===entry.storeId&&ctx?.postId===entry.postId?ctx:null;
 },
 fail(error){
  this.invalidate();this.__page=0;this.__total=null;
  this.setData({...empty,loading:false,opening:false,error});
 },
 async load(append=false){
  if(!this.__visible||append&&(this.data.loading||this.data.opening||!this.data.more))return;
  const ctx=this.scope();
  if(!ctx)return this.fail(this.entry?'工作身份已变化，请返回工程工作台':'缺少原统计日期，请返回工程工作台');
  const {key,range,asOf}=this.entry,old=this.data.rows,prior=this.data.metric,page=append?this.__page+1:1;
  this.invalidate();const revision=this.__revision;
  const alive=()=>{
   if(!this.__visible||revision!==this.__revision)return false;
   if(ctx.key===this.scope()?.key)return true;
   this.fail('工作身份已变化，请返回工程工作台');
   return false;
  };
  this.setData({...(append?{}:empty),loading:true,opening:false,error:''});
  try{
   const raw=await Period.detail(key,range,asOf,page);if(!alive())return;
   const {window,metric,rows,total,more}=Period.parseDetail(raw,ctx,key,range,asOf,page);
   if(append&&(this.__identity!==ctx.key||total!==this.__total||JSON.stringify(prior)!==JSON.stringify(metric)
      ||rows.some(row=>old.some(item=>row.id===item.id))))throw Error('明细已有变化，请重新加载');
   this.__identity=ctx.key;this.__page=page;this.__total=total;
   this.setData({rows:append?[...old,...rows]:rows,metric,more,dateLabel:Period.dateLabel(window),loading:false});
  }catch(e){if(alive())this.fail(Period.denied(e)?'当前岗位无法查看工程数据':Period.unavailable(e)?'当前服务暂不支持期间明细':e.message||'工程明细加载失败');}
 },
 more(){return this.load(true);},
 retry(){return this.load();},
 async open(e){
  const ctx=this.scope();
  if(!this.__visible||this.data.loading||this.data.opening)return;
  if(!ctx||ctx.key!==this.__identity)return this.fail('工作身份已变化，请返回工程工作台');
  const expected=this.data.rows.find(row=>row.id===e.currentTarget.dataset.id);
  if(!expected)return;
  const read={};this.__open=read;this.setData({opening:true,error:''});
  const {key,range,asOf}=this.entry;
  try{
   const raw=await Period.record(key,range,asOf,expected);
   if(this.__open!==read||!this.__visible)return;
   if(ctx.key!==this.scope()?.key)return this.fail('工作身份已变化，请返回工程工作台');
   const row=Period.original(raw,ctx,key,range,asOf,expected);
   Nav.open(Period.projectUrl(row,key,ctx));
  }catch(e){if(this.__open===read&&this.__visible){
   if(ctx.key!==this.scope()?.key||Period.denied(e))this.fail('工作身份或权限已变化，请重新进入');
   else this.fail(e.message||'原单已变化，请重新加载');
  }}finally{if(this.__open===read){this.__open=null;this.setData({opening:false});}}
 }
});
