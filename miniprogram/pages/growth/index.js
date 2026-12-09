const Job=require('../../utils/organization');
const G=require('../../utils/growth');
const P=require('../../utils/platform-content');       // 内容域纯函数层（阶段 1.5：降级文案）
const contentApi=require('../../api/franchise/content');
const crm=require('../../api/franchise/crm');
const http=require('../../api/http');
const {makeFormHandlers}=require('../../utils/view-container');
const DIRECT_SOURCE='直接来访／转介绍';
const MANAGERS=['sales-lead','boss','owner'];
const pendingAccessLost=error=>error?.postInvalid||[401,403,1103000002].includes(Number(error?.code));
const currentPost=()=>{try{return http.token()?require('../../api/auth').currentApiPost():null;}catch(e){return null;}};
const displayContent=content=>content?{...content,status:content.status==='演示已发布'?'已登记发布':content.status}:content;
const validId=id=>typeof id==='number'?Number.isSafeInteger(id)&&id>0:typeof id==='string'&&/^[1-9]\d*$/.test(id);
function count(value){
  if(typeof value!=='number'&&!(typeof value==='string'&&/^\d+$/.test(value)))return '—';
  const n=Number(value);
  return Number.isSafeInteger(n)&&n>=0?n:'—';
}
function cohort(row){
  return {consultations:count(row.consultations),linkedCustomers:count(row.linkedCustomers),
    signedCustomers:count(row.signedCustomers),netPaidCustomers:count(row.netPaidCustomers)};
}
Page({...makeFormHandlers(),data:{view:'home',title:'内容与客资',contents:[],leads:[],form:{source:'直接来访'},error:'',primary:'',id:'',staff:[],published:[],directSourceChosen:false,pendingLeads:[],linkedReceipt:false},
onLoad(o){
this.__captureUnloaded=false;this.id=o.id||'';
const view=['content','capture','lead'].includes(o.view)?o.view:'home';
this.__publicationEntry=view==='capture'?String(o.publicationId||o.contentId||''):'';
this.setData({view});
},onShow(){this.refresh();},
onUnload(){this.__captureUnloaded=true;this.__captureSeq=(this.__captureSeq||0)+1;this.resetPendingState(false);},
refresh(){const post=currentPost();if(!(post&&post.orgType==='store'&&['sales',...MANAGERS].includes(post.roleCode))){
this.__growthIdentity='';this.__captureSeq=(this.__captureSeq||0)+1;this.__captureKey='';this.__linkedCustomerRetry=null;
this.resetPendingState(true);
this.setData({canManage:false,canCapture:false,form:{},contents:[],leads:[],lead:null,content:null,existingCustomer:null,
  published:[],publishedNames:[DIRECT_SOURCE],publishedIndex:0,directSourceChosen:false,growthStats:null,linkedReceipt:false});
return wx.redirectTo({url:'/pages/account/index?view=access&content='+encodeURIComponent('加盟商内容与线索')});
}const a={active:true,orgType:'store',role:post.roleCode,staffId:'',name:post.name||''};const s=G.load(),v=this.data.view,c=s.contents.find(c=>c.id===this.id),l=s.leads.find(l=>l.id===this.id);let primary='',action='';if(v==='content'&&c){if(Job.has(a.role,'sales')&&c.authorId===a.staffId&&c.status!=='演示已发布'){primary='回填发布链接';action='publish';}}if(v==='capture'){if(!Job.has(a.role,'sales'))return wx.redirectTo({url:'/pages/account/index?view=access'});primary='登记客资';action='capture';}if(v==='lead'&&l){if(l.status==='跟进中'&&l.ownerId===a.staffId){primary='保存跟进';action='follow';}}
const identity=http.sessionGeneration()+':'+post.postId;
if(this.__growthIdentity!==identity){
  this.__captureSeq=(this.__captureSeq||0)+1;
  this.__captureKey='';this.__linkedCustomerRetry=null;this.resetPendingState(true);
  const publicationId=this.__growthIdentity?'':this.__publicationEntry;
  this.__growthIdentity=identity;this.__publicationEntry='';
  this.setData({form:{source:'直接来访',contentId:publicationId},published:[],publishedNames:[DIRECT_SOURCE],
    publishedIndex:0,directSourceChosen:false,publicationError:'',pendingLeads:[],growthStats:null,error:'',linkedReceipt:false});
}
const existing=l&&G.existingCustomer(l);this.setData({existingCustomer:existing?{id:existing.id,name:existing.name,owner:existing.owner}:null,title:v==='content'?'内容与发布':v==='capture'?'登记客资':v==='lead'?'客资跟进':'内容与客资',actorRole:a.role,canHandleLead:!!l&&Job.has(a.role,'sales')&&l.ownerId===a.staffId,canEditContent:!!c&&Job.has(a.role,'sales')&&c.authorId===a.staffId,canCapture:Job.has(a.role,'sales'),canManage:MANAGERS.includes(a.role),contents:s.contents.map(displayContent),leads:s.leads,content:displayContent(c)||null,lead:l||null,missing:['content','lead'].includes(v)&&!(c||l),primary,action});if(http.token()){this.syncGrowth();if(this.data.canManage)this.loadPendingLeads();}},
syncGrowth(){
const request=http.requestGuard('growth-summary'),identity=this.__growthIdentity;
const current=()=>!this.__captureUnloaded&&request()&&identity===this.__growthIdentity;
return contentApi.growth.summary().then(summary=>{
if(!current())return;
if(!summary||!Array.isArray(summary.perPublication))throw Error('发布作品读取失败');
const rows=summary.perPublication.filter(row=>row&&validId(row.publicationId??row.id)).map(row=>{
  const publicationId=String(row.publicationId??row.id);
  return {id:publicationId,publicationId,workId:validId(row.workId)?String(row.workId):'',publishedUrl:String(row.publishedUrl||''),title:String(row.title||row.workTitle||('发布作品 '+publicationId)),
    ...cohort(row)};
});
const selected=this.data.form.contentId;
const index=selected?rows.findIndex(row=>row.id===selected)+1:0;
const statuses=summary.publications;
const publishedCount=summary.publishedCount??(statuses&&typeof statuses==='object'&&!Array.isArray(statuses)?statuses.published??0:null);
this.setData({growthStats:{publishedCount:count(publishedCount),...cohort(summary)},
  published:rows,publishedNames:[DIRECT_SOURCE,...rows.map(row=>row.title)],publishedIndex:index,
  publicationError:selected&&!index?'原发布作品当前不可用，请重新选择客资来源。':''});
}).catch(()=>{
  if(current())this.setData({growthStats:null,published:[],publishedNames:[DIRECT_SOURCE],publishedIndex:0,
    publicationError:'发布作品与获客统计暂时无法读取，请重试。'});
});
},
open(e){wx.navigateTo({url:'/pages/growth/index?view='+e.currentTarget.dataset.view+(e.currentTarget.dataset.id?'&id='+encodeURIComponent(e.currentTarget.dataset.id):'')});},
registerConsultation(){const c=this.data.content;if(this.data.canCapture&&c?.publishedUrl)wx.navigateTo({url:'/pages/growth/index?view=capture&contentId='+encodeURIComponent(c.id)});},
chooseDirectSource(){this.setData({'form.contentId':'',publishedIndex:0,directSourceChosen:true});},
pick(e){const key=e.currentTarget.dataset.key,n=Number(e.detail.value);if(key==='contentId'){if(n===0)return this.chooseDirectSource();const row=this.data.published[n-1];if(row)this.setData({'form.contentId':row.id,publishedIndex:n,directSourceChosen:false,publicationError:''});}if(key==='reviewResult')this.setData({'form.reviewResult':['通过','退回修改'][n]});},
perform(e){const action=e?.currentTarget?.dataset?.action||this.data.action,f=this.data.form;if(action==='capture'&&http.token())return this.captureOnline(f);try{if(action==='capture'){const res=G.capture(f);wx.showToast({title:res.customer.linked?'已关联原客户，来源已保留':'客资已登记为本人客户',icon:'none'});this.setData({view:'home',form:{source:'直接来访'}});return wx.navigateTo({url:'/pages/workflow/index?view=customer&id='+encodeURIComponent(res.customer.id)});}else if(action==='publish'){return this.editContent();}else if(action==='link-existing'){const c=G.linkExisting(this.id,this.data.lead.revision);return wx.navigateTo({url:'/pages/workflow/index?view=customer&id='+encodeURIComponent(c.id)});}else if(action==='convert'){const c=G.convert(this.id,f,this.data.lead.revision);return wx.navigateTo({url:'/pages/workflow/index?view=customer&id='+encodeURIComponent(c.id)});}else{G.change(this.id,action,f,this.data.lead.revision);}this.setData({'form.note':'',error:''});this.refresh();}catch(e){if(action==='convert'&&/已有该客户/.test(e.message))this.setData({requestExistingLink:true});this.fail(e.message);}},
/** 在线登记客资：走 /franchise/leads capture；选中的来源为平台发布时 source=内容发布:{publicationId} */
captureOnline(f){
if(this.__linkedCustomerRetry||this.__captureUnloaded)return;
const name=String(f.name||'').trim(),phone=String(f.phone||'').trim(),need=String(f.need||'').trim();
if(!name)return this.fail('请填写称呼、有效手机号及咨询需求');
if(!/^1\d{10}$/.test(phone))return this.fail('请填写称呼、有效手机号及咨询需求');
if(!need)return this.fail('请填写称呼、有效手机号及咨询需求');
const context=this.captureContext();
if(!context || (this.__growthIdentity && this.__growthIdentity!==context.sessionGeneration+':'+context.postId))
  return this.fail('当前岗位已变化，请重新进入登记页');
const alive=()=>this.captureAlive(context);
const selected=(this.data.published||[]).find(row=>row.id===f.contentId);
if(f.contentId&&!selected)return this.fail('请先核对发布作品，或重新选择客资来源');
if(!selected&&!this.data.directSourceChosen)return this.fail('请选择发布作品，或点选「直接来访／转介绍」');
const source=selected&&selected.publicationId?'内容发布:'+selected.publicationId:(String(f.source||'').trim()||'直接来访');
if(!this.__captureKey)this.__captureKey='crm-capture-'+Date.now()+'-'+Math.floor(Math.random()*1e8); // 幂等键失败保留重试复用
crm.leads.capture({name,phone,need,source},this.__captureKey).then(res=>{
if(!alive())return;
const result=res&&res.result,customerId=res&&res.customerId!=null?String(res.customerId):'';
if(result==='LINK_REQUIRED'){ // M04-T03：待负责人关联原客户——保存 leadId 供负责人在线处置
  this.__captureKey='';
  this.setData({pendingLead:{leadId:res.leadId||res.id||'',name:name,phone:phone,revision:res.revision||1}});
  wx.showToast({title:'已登记，待负责人关联原客户',icon:'none'});
  this.setData({view:'home',form:{source:'直接来访'}});
  return this.refresh();
}
if(result==='CREATED'&&customerId){
  this.__captureKey='';
  wx.showToast({title:'客资已登记',icon:'none'});
  this.setData({view:'home',form:{source:'直接来访'}});
  return wx.navigateTo({url:'/pages/workflow/index?view=customer&id='+encodeURIComponent(customerId)});
}
if(result==='LINKED'&&customerId){
  this.__linkedCustomerRetry={customerId,sessionGeneration:context.sessionGeneration,postId:context.postId};
  this.setData({linkedReceipt:true,error:''});
  return this.inspectLinkedCustomer(context,customerId);
}
this.__captureKey='';
this.fail('客资状态已变化，请刷新');
}).catch(error=>{if(alive())this.fail(P.degradeMessage(error));});
},
captureContext(){
const post=currentPost(),postId=String(post&&post.postId||'');
if(!(postId&&post.orgType==='store'&&['sales','sales-lead','boss','owner'].includes(post.roleCode)))return null;
return{seq:this.__captureSeq=(this.__captureSeq||0)+1,sessionGeneration:http.sessionGeneration(),postId};
},
captureAlive(context){
const post=currentPost();
return!this.__captureUnloaded&&context.seq===this.__captureSeq&&context.sessionGeneration===http.sessionGeneration()&&!!post&&String(post.postId)===context.postId;
},
retryLinkedCustomer(){
const pending=this.__linkedCustomerRetry,post=currentPost();
if(!pending||this.__captureUnloaded)return;
if(!post||pending.sessionGeneration!==http.sessionGeneration()||pending.postId!==String(post.postId)){
  this.__linkedCustomerRetry=null;this.__captureKey='';this.setData({form:{source:'直接来访'},linkedReceipt:false,publishedIndex:0,directSourceChosen:false,publicationError:''});
  return this.fail('工作身份已变化，请重新登记');
}
const context=this.captureContext();
if(!context)return this.fail('当前岗位已变化，请重新进入登记页');
return this.inspectLinkedCustomer(context,pending.customerId);
},
startNextCapture(){
const pending=this.__linkedCustomerRetry;
if(!pending||this.__captureUnloaded)return;
if(!this.captureAlive({...pending,seq:this.__captureSeq}))return this.refresh();
this.__captureSeq=(this.__captureSeq||0)+1; // 忽略上一位客户迟到的详情
this.__linkedCustomerRetry=null;this.__captureKey='';
this.setData({form:{source:'直接来访'},linkedReceipt:false,publishedIndex:0,directSourceChosen:false,
  publicationError:this.data.growthStats===null?this.data.publicationError:'',error:''});
},
inspectLinkedCustomer(context,customerId){
const alive=()=>this.captureAlive(context);
return crm.customers.get(customerId).then(()=>{
  if(!alive())return;
  this.__linkedCustomerRetry=null;this.__captureKey='';
  wx.showToast({title:'已关联原客户，来源已保留',icon:'none'});
  this.setData({view:'home',form:{source:'直接来访'},linkedReceipt:false,error:''});
  wx.navigateTo({url:'/pages/workflow/index?view=customer&id='+encodeURIComponent(customerId)});
}).catch(error=>{
  if(!alive())return;
  if(error&&(error.code===1110000000||error.code===403)){
    this.__linkedCustomerRetry=null;this.__captureKey='';this.setData({view:'home',form:{source:'直接来访'},linkedReceipt:false});
    return this.fail('该客户由同事负责，已关联到其名下，请联系负责人查看');
  }
  this.fail('暂时无法查看客户详情，可以重试查看或登记下一位');
});
},
editContent(){const c=this.data.content;if(c)wx.navigateTo({url:'/pages/studio/index?view=publish&work='+encodeURIComponent(c.workId)});},
goCustomer(){if(this.data.lead?.customerId)wx.navigateTo({url:'/pages/workflow/index?view=customer&id='+encodeURIComponent(this.data.lead.customerId)});},
resetPendingState(render){
  this.__pendingSeq=(this.__pendingSeq||0)+1;
  this.__pendingOperations=new Map();
  if(render)this.setData({pendingLeads:[],pendingLead:null,pendingError:''});
},
pendingScope(){
  const post=currentPost();
  if(!post||post.orgType!=='store'||!MANAGERS.includes(post.roleCode))return '';
  const identity=http.sessionGeneration()+':'+post.postId;
  return identity===this.__growthIdentity?identity:'';
},
onlineLinkLead(e){return this.mutatePendingLead(e,'link');},
onlineInvalidateLead(e){return this.mutatePendingLead(e,'invalidate');},
async mutatePendingLead(e,action){
  const scope=this.pendingScope();
  if(!scope||this.__captureUnloaded)return;
  const id=String(e.currentTarget.dataset.leadId||'');
  const row=(this.data.pendingLeads||[]).find(r=>r.leadId===id);
  if(!row)return this.fail('该笔客资已变化，请刷新名单');
  const operations=this.__pendingOperations||(this.__pendingOperations=new Map());
  if(operations.get(id)?.busy)return;
  const old=operations.get(id);
  const command=old&&old.action===action&&old.revision===row.revision?old:{
    action,revision:row.revision,key:'crm-'+action+'-'+id+'-'+Date.now()
  };
  command.busy=true;operations.set(id,command);
  const alive=()=>!this.__captureUnloaded&&scope===this.pendingScope()&&this.__pendingOperations===operations;
  this.setData({pendingError:'',pendingLeads:this.data.pendingLeads.map(r=>r.leadId===id?{...r,busy:true}:r)});
  try{
    if(action==='link')await crm.leads.link(id,command.revision,command.key);
    else await crm.leads.invalidate(id,'负责人作废',command.revision,command.key);
    if(!alive())return;
    operations.delete(id);
    this.__pendingSeq=(this.__pendingSeq||0)+1;
    this.setData({pendingLeads:this.data.pendingLeads.filter(r=>r.leadId!==id)});
    wx.showToast({title:action==='link'?'已关联原客户':'已作废',icon:'none'});
    return this.loadPendingLeads();
  }catch(error){
    if(!alive())return;
    command.busy=false;
    if(pendingAccessLost(error))this.resetPendingState(true);
    else this.setData({pendingLeads:this.data.pendingLeads.map(r=>r.leadId===id?{...r,busy:false}:r)});
    this.fail(P.degradeMessage(error));
  }
},
async loadPendingLeads(){
  const scope=this.pendingScope();
  if(!scope||this.__captureUnloaded)return;
  const seq=this.__pendingSeq=(this.__pendingSeq||0)+1;
  const alive=()=>!this.__captureUnloaded&&seq===this.__pendingSeq&&scope===this.pendingScope();
  try{
    const rows=await crm.leads.pending();
    if(!alive())return;
    if(!Array.isArray(rows))throw Error('待关联客资读取失败');
    const items=rows.filter(r=>r.status==='LINK_REQUIRED').map(r=>{
      const leadId=String(r.id);
      return {leadId,name:r.name,phone:r.phone,revision:r.revision||1,source:r.source||'',
        busy:!!this.__pendingOperations?.get(leadId)?.busy};
    });
    this.setData({pendingLeads:items,pendingError:''});
  }catch(error){
    if(!alive())return;
    if(pendingAccessLost(error))this.resetPendingState(true);
    this.setData({pendingError:P.degradeMessage(error)});
  }
},
home(){wx.switchTab({url:'/pages/business/index'});},fail(error){this.setData({error});wx.showToast({title:error,icon:'none'});}
});

