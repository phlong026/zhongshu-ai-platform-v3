const { assets, unavailable } = require('./creation');
const studio = require('./studio');
const P=require('./platform-content');       // 内容域纯函数层（阶段 1.5）
const http=require('../api/http');
const linkDraft=require('./creation-link-draft');
const keyboard=require('./creation-keyboard');
const textResize = require('./creation-text-resize');
// 用户离开本次提取，只结束前端等待。后台已受理的任务和幂等记录保留。
function leaveExtraction(page) {
  page.__linkRevision=(page.__linkRevision||0)+1;
  page.__parsePoll?.cancel?.();
  page.__parsePoll=null;
  if(page.data.extracting)page.setData({extracting:false,extractStage:'',parseProgress:0});
}
// 切回同一链接后用户主动重试，若上一笔提交仍未返回，复用原请求而不是再发一次。
function submitOnce(page, key, submit) {
  const pending=page.__linkSubmissions||(page.__linkSubmissions=new Map());
  if(pending.has(key))return pending.get(key);
  const flight=Promise.resolve(submit()).finally(()=>pending.delete(key));
  pending.set(key,flight);
  return flight;
}
module.exports=()=>({
...textResize.handlers,
data: {
link: '', sheet: '', editorText: '', draft: null, assets,
extracting: false, extractStage: '', parseProgress: 0, extractError: '',
modes:[{id:'remix',title:'爆款二创',subtitle:'参考视频改写',icon:'video-filled'},{id:'digital',title:'数字人口播',subtitle:'文案生成口播',icon:'person-filled'},{id:'ai',title:'AI视频',subtitle:'文字图片成片',icon:'home-video-icon'}],
shortcuts: [
{ key: 'characters', title: '人物库', icon: 'works', iconPath: '/assets/person-filled.png' },
{ key: 'library', title: '素材库', icon: 'folder' },
{ key: 'works', title: '我的作品', icon: 'works' },
{ key: 'tasks', title: '任务中心', icon: 'tasks' }
],
recent: []
},
onLoad(options) {
if(!studio.guard())return;this.__closed=false;this.actorScope=studio.scope();this.actorSessionGeneration=http.sessionGeneration();
this.setData({ link:linkDraft.read(this.actorScope,this.actorSessionGeneration),draft: wx.getStorageSync(studio.scopedKey(require('./storage-keys').creationDraft)) || null });
if (options.section === 'works') wx.redirectTo({ url: '/pages/studio/index?view=works' });
if (options.section === 'digital') wx.redirectTo({ url: '/pages/studio/index?view=digital' });
this.applyEntryIntent(options);
},
applyEntryIntent(options={}) { if (options.editor === '1') this.openEditor(); },
onShow() {if(!studio.guard())return;this.__closed=false;if(this.actorScope!==studio.scope()||this.actorSessionGeneration!==http.sessionGeneration()){leaveExtraction(this);this.__extractAttempt=null;this.actorScope=studio.scope();this.actorSessionGeneration=http.sessionGeneration();this.setData({link:linkDraft.read(this.actorScope,this.actorSessionGeneration),sheet:"",editorText:"",extracting:false,extractError:''});}
const draft = wx.getStorageSync(studio.scopedKey(require('./storage-keys').creationDraft)) || null;
const recent = studio.recentItems(studio.read()).slice(0, 2).map(item=>({...item,updatedText:item.updatedAt?studio.formatTime(item.updatedAt):''}));
this.setData({ draft, recent });
if(this.data.sheet==='editor')keyboard.open(this);
},
onHide() { keyboard.stop(this);this.__closed=true;leaveExtraction(this); },
onUnload() {
  keyboard.stop(this);this.__closed=true;
  if(this.__parsePoll&&this.__parsePoll.cancel)this.__parsePoll.cancel();
  this.__linkRevision=(this.__linkRevision||0)+1;
},
inputLink(e) {
  // 同岗原生页热切可保留本地输入，但不可用旧身份修改其他店员的链接。
  if((this.__closed&&!this.__nativeVisible)||this.actorSessionGeneration!==http.sessionGeneration()||this.actorScope!==studio.scope())return;
  const link=linkDraft.write(this.actorScope,this.actorSessionGeneration,e.detail.value);
  if(link!==this.data.link)leaveExtraction(this);
  this.setData({link,extractError:''});
},
chooseMode(e){const mode=e.currentTarget.dataset.mode;if(mode==='digital')wx.navigateTo({url:'/pages/studio/index?view=digital'});else if(mode==='ai')this.startVideo();},
paste() {
const scope=this.actorScope,generation=this.actorSessionGeneration,revision=this.__linkRevision;
const current=()=>!this.__closed&&revision===this.__linkRevision&&scope===studio.scope()&&generation===http.sessionGeneration();
wx.getClipboardData({
success: ({ data }) => {if(current())this.inputLink({detail:{value:data}});},
fail: () => {if(current())wx.showToast({ title: '未能读取剪贴板，请手动粘贴', icon: 'none' });}
});
},
extract() {
if(this.data.extracting)return;
const invalid=P.validateShareLink(this.data.link);
if(invalid){wx.showToast({title:invalid,icon:'none'});return;}
if(!http.token())return wx.showToast({title:'请先登录后再提取文案',icon:'none'}); // 无 token：提示登录，不回落内置文案
return this.extractOnline(); // 在线：后端链接解析（任务化轮询）
},
/** 先解析媒体再转写口播；解析结果的 text 是发布简介，不能作为视频完整文案。重试复用同一请求键。 */
async extractOnline() {
const link=this.data.link,url=P.shareLinkUrl(link),scope=this.actorScope;
const revision=this.__linkRevision,generation=this.actorSessionGeneration;
const sameActor=()=>scope===studio.scope()&&generation===http.sessionGeneration();
if(!url||this.__closed||this.__nativeVisible===false||!sameActor())return;
const requestAlive=http.requestGuard('creation-extract');
const alive=()=>!this.__closed&&this.__nativeVisible!==false&&revision===this.__linkRevision&&
  this.data.link===link&&requestAlive()&&sameActor();
let attempt;
this.setData({extracting:true,extractStage:'解析链接中',parseProgress:0,extractError:''});
const wait=async (res,phase)=>{
// 迟到的受理号也仅归属于原账号、原尝试；不得据此自行续跑。
if(res?.taskId&&sameActor()&&!attempt.taskIds[phase])linkDraft.remember(scope,generation,attempt,phase,res.taskId);
if(!alive())throw {cancelled:true};
if(!res||!res.taskId)throw Error('解析任务创建失败，请稍后重试');
const poll=this.__parsePoll=P.pollTask(String(res.taskId),{onTick:task=>{if(alive())this.setData({parseProgress:P.progressOf(task.status)});}});
const task=await poll;
if(this.__parsePoll===poll)this.__parsePoll=null;
if(!alive())throw {cancelled:true};
const view=P.taskView(task.status);
if(view==='failed'&&P.saveFailure(task))throw Error('转写已完成，文案保存失败。点击重试仅恢复保存，不会再次转写或扣积分。');
if(view==='failed')linkDraft.failed(scope,this.actorSessionGeneration,attempt,phase,()=>'extract-'+Date.now()+'-'+Math.floor(Math.random()*1e8));
if(view!=='completed')throw Error(view==='failed'?'文案提取失败：'+(task.failedReason||'请稍后重试'):'任务结果待核实，请在任务中心查看，勿重复提交');
return task;
};
try{
const post=require('../api/auth').currentApiPost();
const identity=post&&[http.tenantId(),post.orgId,post.userId,post.postId];
if(!identity||identity.some(v=>v==null||String(v)===''))throw Error('账号和组织信息未确认，请重新登录后继续');
attempt=this.__extractAttempt=linkDraft.attempt(scope,this.actorSessionGeneration,url,
 ()=>'extract-'+Date.now()+'-'+Math.floor(Math.random()*1e8),identity.map(String).join(':'));
let submitted,media={};
if(attempt.taskIds.asr){
 this.setData({extractStage:'正在读取原转写任务'});
 const original=await P.api.tasks.get(attempt.taskIds.asr);
 if(!alive())throw {cancelled:true};
 if(P.saveFailure(original)){
  this.setData({extractStage:'正在恢复文案保存'});
  await submitOnce(this,generation+':'+attempt.asrKey+':retry-save',()=>P.api.tasks.retrySave(attempt.taskIds.asr));
 }
 submitted={taskId:attempt.taskIds.asr};
}else{
 const receipt=attempt.taskIds.parse?{taskId:attempt.taskIds.parse}:
   await submitOnce(this,generation+':'+attempt.parseKey,()=>P.api.links.parse(url,attempt.parseKey));
 const parsed=await wait(receipt,'parse');
 if(!alive())return;
 media=parsed.result||{};
 const sourceUrl=[media.audioUrl,media.videoUrl].map(value=>String(value||'').trim()).find(value=>/^https?:\/\//i.test(value));
 if(!sourceUrl)throw Error('未解析到可转写的音视频，请重新复制链接或手动填写文案');
 this.setData({extractStage:'提取文案中',parseProgress:0});
 const payload={sourceUrl};
 if(Number(media.durationMs)>0)payload.durationSec=Number(media.durationMs)/1000;
 if(!alive())return;
 submitted=await submitOnce(this,generation+':'+attempt.asrKey,()=>P.api.scripts.extract(payload,attempt.asrKey));
}
const task=await wait(submitted,'asr');
if(!alive())return;
const text=String((task.result&&(task.result.text||task.result.script))||'').trim();
if(!text)throw Error('未提取到口播文案，可手动填写');
const state=studio.read();
state.title=text.split('\n')[0].slice(0,28);
state.original=text;state.script='';state.originalAi=false;state.scriptAi=false;state.scriptAiEdited=false;state.rewriteHistory=[];state.copyOptimizations=[];
state.extraction={online:true,taskId:String(task.id||''),sourceTitle:String(media.title||url),sourceUrl:url,extractedAt:Date.now()};
delete state.editorBuffer;
if(!alive())return;
studio.write(state);
if(alive())wx.navigateTo({url:'/pages/studio/index?view=remix'});
}catch(error){
if(!alive()||(error&&error.cancelled))return;
const message=P.degradeMessage(error);
this.setData({extractError:message});
wx.showToast({title:message,icon:'none'});
}finally{if(alive())this.setData({extracting:false});}
},
openEditor() {
leaveExtraction(this);
const draft = this.data.draft;
const stored = wx.getStorageSync(studio.scopedKey(require('./storage-keys').creationDraft)) || draft;
this.getTabBar?.()?.setData({hidden:true});
this.setData({ sheet: 'editor', sheetTitle: '手动写文案', editorText: stored ? (typeof stored.workingText === 'string' ? stored.workingText : stored.text || '') : '' });
keyboard.open(this);
},
editorKeyboardChange(e) { keyboard.update(this,e); },
editRecent(e) {
const item = this.data.recent.find(row => row.id === e.currentTarget.dataset.id);
if (!item) return;
if (item.id === 'draft') { if (studio.restoreManualDraft()) wx.navigateTo({ url: '/pages/studio/index?view=remix' }); else this.openEditor(); }
else if (item.id === 'video-draft') this.startVideo();
else if (item.editTask) wx.navigateTo({ url: '/pages/ai-video/index?task=' + encodeURIComponent(item.editTask) });
else wx.navigateTo({ url: '/pages/studio/index?view=result&task=' + encodeURIComponent(item.taskId) });
},
inputEditor(e) {
this.setData({ editorText: e.detail.value });
const draft = wx.getStorageSync(studio.scopedKey(require('./storage-keys').creationDraft)) || {};
wx.setStorageSync(studio.scopedKey(require('./storage-keys').creationDraft), Object.assign({}, draft, { workingText: e.detail.value, updatedAt: Date.now() }));
},
saveDraft() {
const text = this.data.editorText.trim();
if (!text) { wx.showToast({ title: '请先填写文案', icon: 'none' }); return; }
const previous = wx.getStorageSync(studio.scopedKey(require('./storage-keys').creationDraft)) || {};
const rewrittenText = previous.text === text ? previous.rewrittenText || '' : '';
const draft = { text, rewrittenText, scriptAi: !!rewrittenText && previous.scriptAi === true, scriptAiEdited: !!rewrittenText && previous.scriptAiEdited === true, updatedAt: Date.now() };
wx.setStorageSync(studio.scopedKey(require('./storage-keys').creationDraft), draft);
this.setData({ draft, sheet: '' });
keyboard.close(this);this.getTabBar?.()?.setData({hidden:false});
const state = studio.read(); delete state.editorBuffer;
state.original = text; state.originalAi = false; state.script = draft.rewrittenText; state.scriptAi = draft.scriptAi; state.scriptAiEdited = draft.scriptAi && draft.scriptAiEdited; state.title = text.split('\n')[0].slice(0, 28); delete state.extraction;state.rewriteHistory=[];studio.write(state);
wx.navigateTo({ url: '/pages/studio/index?view=remix' });
},
startVideo() { wx.navigateTo({ url: '/pages/ai-video/index' }); },
openShortcut(e) {
const item = this.data.shortcuts.find(item => item.key === e.currentTarget.dataset.key);
if (item) wx.navigateTo({ url: item.key==='characters'?'/pages/studio/characters/index':'/pages/studio/index?view=' + item.key });
},
allRecent() { wx.navigateTo({ url: '/pages/studio/index?view=recent' }); },
previewAsset(e) { wx.previewImage({ current: e.currentTarget.dataset.path, urls: assets.map(asset => asset.path) }); },
closeSheet() { keyboard.close(this);this.getTabBar?.()?.setData({hidden:false});this.setData({ sheet: '' }); this.onShow(); },
noop() {}
});
