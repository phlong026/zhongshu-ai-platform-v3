const http = require('../../api/http');
const C = require('./message-center');
const Nav = require('../../utils/page-navigation');
const BASE='/platform/messages/center';
const TYPES={业务:'BUSINESS',学习:'LEARNING',系统:'SYSTEM'};
function target(m) {
  if(m.actionPath){
    if(!/^\/pages\/(workflow(?:\/commission)?|build\/(record|materials)|admin\/(finance-desk|tasks|commission|purchases\/return-settlement)|account(?:\/training)?|studio)\/index\?/.test(m.actionPath))throw Error('此消息的业务入口暂不可用');
    return m.actionPath;
  }
  throw Error('此事项当前无可办理入口，请查看消息详情');
}
async function sync(append=false){
  if(!http.token()){invalidateAction(this);this.__messagesSnapshot=null;this.__messagesGen=(this.__messagesGen||0)+1;this.apiMessages=[];this.apiUnread=0;this.setData({messageStatus:'error',messageError:'请先登录后查看消息',messageHasMore:false,messagePending:0,messageDetail:null});this.filter();return;}
  if(append&&(!this.__messagesCursor||!this.data.messageHasMore||this.data.messageStatus==='loading'))return;
  this.__messageRetryAppend=false;
  if(!append){
    invalidateAction(this);
    this.__messagesGen=(this.__messagesGen||0)+1;
    this.__messagesSnapshot=null;
    this.__messageOpenedIds=new Set();
  }
  const alive=http.requestGuard('messages'),gen=this.__messagesGen;
  const current=()=>alive()&&gen===this.__messagesGen;
  const readRevision=this.__messagesReadRevision;
  const query={limit:30,type:TYPES[this.data.messageTab]||'',module:this.data.messageModule||'',mode:this.data.messageMode||'ALL',keyword:this.data.messageKeyword||'',...(append?{beforeId:this.__messagesCursor}:{})};
  this.setData({messageStatus:'loading',messageError:'',messageModules:C.modules});
  try{
    const response=await http.get(BASE,query);if(!current())return;
    if(!response||!Array.isArray(response.items))throw Error('消息数据格式不正确');
    const incoming=response.items.map(C.row).filter(r=>r&&(query.mode!=='UNREAD'||(!r.read&&!this.__messageOpenedIds?.has(r.id)))),seen=new Set();
    this.apiMessages=[...(append?this.apiMessages||[]:[]),...incoming].filter(r=>!seen.has(r.id)&&seen.add(r.id));
    // An append may return a count captured before an overlapping open marked its item read.
    if(!append || this.__messagesReadRevision===readRevision) this.apiUnread=Number(response.unread)||0;
    this.__messagesCursor=response.nextCursor||'';
    if(!append)this.__messagesSnapshot=response.snapshotAt;
    this.setData({messageStatus:'ready',messageHasMore:!!response.hasMore&&!!this.__messagesCursor,messagePending:Number(response.pending)||0,messagePartial:response.failedDomains&&response.failedDomains.length?'部分业务待办暂未加载，请稍后重试':''});this.filter();
  }catch(e){if(current()&&!e.silent){this.__messageRetryAppend=append;this.setData({messageStatus:'error',messageError:e.message||e.msg||'消息加载失败，请重试'});}}
}
function invalidateAction(page,update=true){
  page.__messageAction=null;
  if(update&&page.data.messageBusy)page.setData({messageBusy:false});
}
function beginAction(page,domain){
  const alive=http.requestGuard(domain),gen=page.__messagesGen||0,op={};
  page.__messageAction=op;
  page.setData({messageBusy:true,messageError:''});
  return {
    current:()=>page.__messageAction===op&&alive()&&gen===(page.__messagesGen||0),
    finish:()=>{if(page.__messageAction===op)invalidateAction(page);}
  };
}
async function read(m,navigate=true){
  if(this.data.messageBusy)return;
  const {current,finish}=beginAction(this,'messages-read');
  try{
    const raw=await http.post(BASE+'/open',{id:String(m.id)});if(!current())return;
    const latest=C.row(raw);if(!latest||latest.id!==String(m.id))throw Error('消息数据格式不正确');
    this.apiMessages=(this.apiMessages||[]).map(r=>r.id===latest.id?latest:r);
    if(this.data.messageMode==='UNREAD'&&latest.read){
      this.__messageOpenedIds?.add(latest.id);
      this.apiMessages=this.apiMessages.filter(r=>r.id!==latest.id);
    }
    if(latest.read&&!m.read&&!String(m.id).startsWith('todo:')){
      this.__messagesReadRevision=(this.__messagesReadRevision||0)+1;
      this.apiUnread=Number.isSafeInteger(raw.unread) ? raw.unread : Math.max(0,(this.apiUnread||0)-1);
    }
    this.filter();
    if(navigate&&latest.actionPath){this.setData({messageDetail:null});Nav.open(target(latest));}
    else this.setData({messageDetail:latest});
  }catch(e){if(current()&&!e.silent)this.setData({messageError:e.message||e.msg||'事项状态已变化，请刷新消息后重试'});}
  finally{finish();}
}
async function readAll(){
  if(this.data.messageBusy||!http.token())return;
  if(!this.__messagesSnapshot){
    this.setData({messageError:'消息列表已过期，请刷新后重试'});
    return;
  }
  const {current,finish}=beginAction(this,'messages-read-all');
  try{
    await http.post(BASE+'/read-all',{through:this.__messagesSnapshot});
    if(current())await sync.call(this);
  }
  catch(e){
    if(current()&&!e.silent){
      if(Number(e.code)===1105000001)this.__messagesSnapshot=null;
      this.setData({messageError:e.message||e.msg||'已读状态保存失败，请重试'});
    }
  }
  finally{finish();}
}
function change(patch){if(Object.keys(patch).every(key=>this.data[key]===patch[key])&&this.data.messageStatus==='loading')return;this.apiMessages=[];this.setData({...patch,messageHasMore:false,messageDetail:null});this.filter();return sync.call(this);}
function details(e){const id=String(e.currentTarget.dataset.id),m=(this.apiMessages||[]).find(x=>x.id===id);if(m)return read.call(this,m,false);if(!http.token())return this.read(e);}
function action(e){
  // Opening an unread detail removes its card, not its permission-checked original-order entry.
  const id=String(e.currentTarget.dataset.id);
  const m=(this.apiMessages||[]).find(x=>x.id===id)||(this.data.messageDetail?.id===id?this.data.messageDetail:null);
  if(m)return read.call(this,m,true);
  if(!http.token())return this.read(e);
}
module.exports={invalidateAction,sync,read,readAll,target,change,details,action};
