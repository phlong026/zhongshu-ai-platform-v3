const api = require('./api');
const direct = require('./direct-model');
const { id } = require('./model');
const auth = require('../../api/auth');
const http = require('../../api/http');
const scope = require('../../utils/api-scope');
const nav = require('../../utils/page-navigation');
const { commandKey } = require('../../utils/platform-crm');
const denied = error => error?.postInvalid || [401,403,404,1099000002,1110000000,1110000001,1112000000].includes(Number(error?.code));
const message = error => String(error?.msg||error?.message||'未能读取工程移交，请重试');
const emptyForm = () => ({directNote:'',directConfirmed:false,directReceiverIndex:-1,directReceiverId:'',dirty:false});
// A deep native stack can replace the handover page while the salesperson completes a missing item.
const DRAFT_KEY='zs-direct-handover-draft-v1';
let supplementDraft=null;
function saveSupplementDraft(draft){
  supplementDraft=draft;
  try{if(typeof wx!=='undefined'&&wx.setStorageSync)wx.setStorageSync(DRAFT_KEY,draft);}catch(_){/* storage optional in tests */}
}
function readSupplementDraft(){
  if(supplementDraft)return supplementDraft;
  try{return typeof wx!=='undefined'&&wx.getStorageSync?wx.getStorageSync(DRAFT_KEY)||null:null;}catch(_){return null;}
}
function clearSupplementDraft(){
  supplementDraft=null;
  try{if(typeof wx!=='undefined'&&wx.removeStorageSync)wx.removeStorageSync(DRAFT_KEY);}catch(_){/* storage optional in tests */}
}
function viewState(context, tab='current', version=0) {
  const record = tab==='history' ? context.packets.find(row=>row.version===version)||context.packets[0] : null;
  const groups=(record||context).businessMaterials?.sections||[];
  const directVersionIndex=record?Math.max(0,context.packets.findIndex(row=>row.version===record.version)):0;
  return {directTab:tab, directRecord:record||null, directVersion:record?.version||0, directVersionIndex, directGroups:groups};
}
module.exports={
  clearDirect(error='') {
    this._directCommand=null;this._directRead=null;this._directPreview=null;this._directMaterialVersion=null;
    this._directSupersededMaterials=null;
    if (error && readSupplementDraft()?.customerId===this.directId) clearSupplementDraft();
    this.setData({...emptyForm(),ready:false,loading:false,direct:null,directRecord:null,directVersionIndex:0,directGroups:[],
      directReceivers:[],directReceiverOptions:[],receiverError:'',directPreviewing:false,busy:false,uncertain:false,conflict:false,error});
  },
  async lookupOriginalHandover(post) {
    try {
      return direct.originalCommission(await api.source(this.directId),this.directId,id(post.orgId));
    } catch(error) {
      if (denied(error) && !error.postInvalid && Number(error.code)!==401)
        throw {code:error.code,msg:'当前岗位无法核对原移交，请从有权查看的客户委托入口核对'};
      throw error;
    }
  },
  openOriginalHandover(commissionId) {
    this.clearDirect('正在打开已有移交记录');
    return nav.open('/pages/workflow/commission/index?view=handover&id='+encodeURIComponent(commissionId)
      +'&handoverCustomerId='+encodeURIComponent(this.directId),{replace:true});
  },
  async loadDirect(options={}) {
    if (!this._visible||this._disposed) return;
    const post=auth.currentApiPost(), savedScope=scope();
    if (!this.alive(savedScope)) return this.clearDirect('请先登录并选择工作身份');
    const savedDraft=readSupplementDraft();
    if (savedDraft && (savedDraft.scope!==savedScope || savedDraft.customerId!==this.directId)) clearSupplementDraft();
    if (savedScope!==this._scope) {this.clearDirect();this._scope=savedScope;}
    if (this.data.busy||this.data.uncertain) return;
    const previous=this.data.direct, token=this._directRead={};this._directPreview=null;
    const active=()=>this._visible && this.alive(savedScope) && token===this._directRead;
    this.setData({loading:true,error:'',directPreviewing:false});
    try {
      const value=await api.directGet(this.directId);if (!active()) return;
      const context=direct.detail(value,this.directId,post);
      if (context.legacyCommissionId) return this.openOriginalHandover(context.legacyCommissionId);
      if (context.status==='READY') {
        if (context.current || context.packets.length) throw Error('原移交版本待核对，请重新读取');
        const original=await this.lookupOriginalHandover(post);
        if(!active())return;
        if(original)return this.openOriginalHandover(original);
      }
      const materialVersion=context.businessMaterials?.versionToken;
      const samePreparation=context.canPrepare && previous?.canPrepare;
      const sameRevision=samePreparation && context.revision===previous.revision;
      // The materials token has no ordering. Remember snapshots replaced within the same handover revision.
      const staleMaterials=sameRevision && this._directSupersededMaterials?.has(materialVersion);
      if(previous && (context.revision<previous.revision || staleMaterials)) throw Error('未获取到最新移交资料，请重新读取');
      let receivers=[],receiverError='';
      if (context.canPrepare) {
        try {receivers=direct.receivers(await api.directReceivers(this.directId),id(post.userId));}
        catch(error) {if(denied(error))throw error;receiverError=message(error);}
        if(!active())return;
      }
      const draft=(!options.replace && context.canPrepare && (this._resumeDirect||this._supplementing))?readSupplementDraft():null;
      this._supplementing=false;this._resumeDirect=false;clearSupplementDraft();
      const sameAction=samePreparation || context.canDecide && previous?.canDecide;
      const keep=!options.replace && this.data.dirty && sameAction;
      const keepNote=!!samePreparation && this.data.dirty;
      const previousReceiver=context.canPrepare && previous?.canPrepare ? this.data.directReceiverId : '';
      const selected = draft?.receiverId || previousReceiver
        || (context.status==='RETURNED' ? context.current?.managerUserId : '');
      let receiverIndex=receivers.findIndex(person=>person.userId===selected);
      // Only suggest the sole receiver on first selection. Refreshing must not replace a known recipient.
      if (!selected && receiverIndex<0 && receivers.length===1 && !context.canReplaceReceiver) receiverIndex=0;
      const receiverUnavailable=!!selected && receiverIndex<0 && !receiverError;
      const changed=draft ? draft.revision!==context.revision : !!keep &&
        (this._directRevision!==context.revision || this._directMaterialVersion!==materialVersion);
      // A background refresh, or a retry without a usable directory, cannot finish the review.
      const conflict=(!options.replace || !!receiverError) && (changed || !!(sameAction && this.data.conflict));
      if(!conflict){this._directRevision=context.revision;this._directMaterialVersion=materialVersion;}
      if(!sameRevision)this._directSupersededMaterials=null;
      else if(previous.businessMaterials.versionToken!==materialVersion)
        (this._directSupersededMaterials??=new Set()).add(previous.businessMaterials.versionToken);
      const tab=this.data.directTab==='history' && context.packets.length?'history':this.data.directTab==='materials'?'materials':'current';
      const note=keepNote?this.data.directNote:context.status==='RETURNED'||context.canReplaceReceiver?context.current?.note||'':'';
      this.setData({...(keep?{}:{...emptyForm(),directNote:note,dirty:keepNote}),
        ...(draft?{dirty:draft.dirty,directNote:draft.note}:{}),
        ready:true,loading:false,direct:context,directReceivers:receivers,directReceiverOptions:['请选择',...receivers.map(person=>person.name)],
        directReceiverId:receivers[receiverIndex]?.userId || selected || '',
        directReceiverIndex:receiverIndex,receiverError,conflict,error:receiverUnavailable?'原工程对接人已不在可选名单，请重新选择':'',
        ...viewState(context,tab,this.data.directVersion)});
    } catch(error) {
      if(!active())return;
      if(denied(error))return this.clearDirect(message(error));
      this.setData({loading:false,conflict:!!previous,error:message(error)});
    }
  },
  directTabChange(event) {
    const tab=event.currentTarget.dataset.tab;
    if (!this.data.direct || !this.alive() || this.data.busy || this.data.uncertain || !['current','history','materials'].includes(tab))return;
    if (tab===this.data.directTab || tab==='history'&&!this.data.direct.packets.length) return;
    this._directPreview=null;
    this.setData({...viewState(this.data.direct,tab),directPreviewing:false});
  },
  directPickVersion(event) {
    const selected=this.data.direct?.packets[Number(event.detail.value)];
    if (!selected || !this.alive() || this.data.directTab!=='history' || this.data.busy || this.data.uncertain) return;
    this._directPreview=null;
    this.setData({...viewState(this.data.direct,'history',selected.version),directPreviewing:false});
  },
  async directPreview(event) {
    const {source,groupKey,assetId}=event.currentTarget.dataset;
    const asset=id(assetId);
    if(!asset || !this.alive() || this.data.directPreviewing || !this.data.direct || !['designFiles','quoteFiles','group'].includes(source))return;
    const context=this.data.direct, record=this.data.directRecord || (context.canPrepare?null:context.current);
    const version=record?.version||0, group=source==='group'?this.data.directGroups.find(row=>row.key===groupKey):null;
    if(source==='group' && (!group || !version&&!group.workflowSource))return;
    const files=group?group.files:(record||context)[source];
    const item=files.find(file=>file.assetId===asset);
    if(!item)return;
    const step=group?group.code:item.stepCode;
    const materialVersion=context.businessMaterials?.versionToken;
    const ticketToken=this._directPreview={},userScope=this._scope;
    const alive=()=>this._visible && this.alive(userScope) && this._directPreview===ticketToken;
    this.setData({directPreviewing:true,error:''});
    try {
      const ticket=version?await api.directDownload(this.directId,version,step,asset):await api.workflowDownload(this.directId,step,asset);
      if(!alive())return;
      const doc=await require('../../utils/b-asset-download').downloadTicketFile({http,downloadUrl:ticket.downloadUrl,alive,label:'工程移交原件',timeout:120000});
      if(!alive())return;
      const latest=await api.directGet(this.directId); if(!alive())return;
      const fresh=direct.detail(latest,this.directId,auth.currentApiPost());
      const allowed=version?fresh.packets.find(row=>row.version===version)
        :fresh.businessMaterials?.versionToken===materialVersion?fresh:null;
      const files=source==='group'?allowed?.businessMaterials?.sections.find(row=>row.key===group.key)?.files:allowed?.[source];
      if(!files?.some(file=>file.assetId===asset && (source==='group'||file.stepCode===step)))throw {code:403,msg:'该版本的原件访问权限已更新'};
      require('../../utils/business-document').openFile(wx, {filePath:doc.tempFilePath, title:item.title,
        contentType:doc.contentType, alive, failed:error=>this.setData({error})});
    }catch(error){
      if(!alive())return;
      if(denied(error))return this.clearDirect(message(error));
      this.setData({error:message(error)});
    }finally{if(alive())this.setData({directPreviewing:false});}
  },
  directSupplement(event) {
    if (!this.data.direct?.canPrepare || !this.directWritable() || this.data.directTab!=='current') return;
    const item=this.data.direct.missingItems.find(row=>row.key===Number(event.currentTarget.dataset.key));
    if (!item?.step) return;
    const customer=encodeURIComponent(this.directId);
    const destination=item.step==='CONTRACT'?'/pages/workflow/payment-plan/index?customerId='+customer+'&mode=sign'
      +(item.code==='PAYMENT_PLAN'?'&focus=paymentPlan':'')
      :'/pages/customer-flow/index?customerId='+customer+'&step='+item.step;
    saveSupplementDraft({scope:this._scope,customerId:this.directId,revision:this._directRevision,
      receiverId:this.data.directReceiverId,note:this.data.directNote,dirty:this.data.dirty});
    this._supplementing=true;
    nav.open(destination+'&fromHandover='+customer);
  },
  directProject() {
    if(this.alive()&&this.data.direct?.canOpenProject&&this.data.direct.status==='ACCEPTED')
      nav.open('/pages/build/record/index?id='+encodeURIComponent(this.data.direct.projectId)+'&view=overview');
  },
  directWritable() {
    return this.alive()&&this.data.ready&&!this.data.loading&&!this.data.busy&&!this.data.uncertain&&!this.data.conflict;
  },
  directPickReceiver(event) {
    const index=Number(event.detail.value)-(event.currentTarget?.dataset?.placeholder?1:0);
    if(this.directWritable()&&this.data.direct.canPrepare&&this.data.directReceivers[index])
      this.setData({directReceiverIndex:index,directReceiverId:this.data.directReceivers[index].userId,dirty:true,error:''});
  },
  directInput(event) {
    if(this.directWritable()&&(this.data.direct.canPrepare||this.data.direct.canDecide))
      this.setData({directNote:String(event.detail.value||''),dirty:true,error:''});
  },
  directCheck() {
    if(this.directWritable()&&this.data.direct.canDecide)
      this.setData({directConfirmed:!this.data.directConfirmed,dirty:true,error:''});
  },
  async directSubmit(event) {
    const context=this.data.direct,action=event.currentTarget.dataset.action;
    if(!this.directWritable()||this._directCommand||!context)return;
    const note=this.data.directNote.trim();
    let body;
    if (action==='submit' && context.canSubmit) {
      const manager=this.data.directReceivers[this.data.directReceiverIndex];
      if(!manager || context.missing.length || !this._directMaterialVersion)return this.setData({error:'请补齐移交文件并选择工程接收人'});
      body={revision:this._directRevision,checkedMaterialsVersion:this._directMaterialVersion,managerUserId:manager.userId,note};
    } else if (['return','receive'].includes(action)&&context.canDecide&&context.current) {
      if(action==='return'&&!note)return this.setData({error:'请填写退回原因'});
      if(action==='receive'&&!this.data.directConfirmed)return this.setData({error:'请先核对本版移交资料'});
      body={revision:this._directRevision,handoverVersion:context.current.version,confirmed:action==='receive',reason:note};
    } else return;
    if (action==='submit' && context.status==='READY') {
      const savedScope=this._scope, token=this._directRead={};
      const active=()=>this._visible && this.alive(savedScope) && this._directRead===token;
      this.setData({loading:true,error:''});
      try {
        const original=await this.lookupOriginalHandover(auth.currentApiPost());
        if(!active())return;
        if(original)return this.openOriginalHandover(original);
        this.setData({loading:false});
      } catch(error) {
        if(!active())return;
        if(denied(error))return this.clearDirect(message(error));
        return this.setData({loading:false,conflict:true,error:message(error)});
      }
    }
    this._directCommand={scope:this._scope,customerId:this.directId,action,body,key:commandKey('customer-handover')};
    return this.directRetry();
  },
  async directRetry() {
    const cmd=this._directCommand;
    if(!cmd||this.data.busy||cmd.customerId!==this.directId||!this.alive(cmd.scope))return;
    this._directRead=null;this._directPreview=null;
    this.setData({busy:true,uncertain:false,error:'',directPreviewing:false});
    try {
      const response=await api.directAction(cmd.customerId,cmd.action,cmd.body,cmd.key);
      if(!this.alive(cmd.scope)||this._directCommand!==cmd)return;
      const fresh=direct.detail(response,this.directId,auth.currentApiPost());
      if(fresh.revision<=cmd.body.revision)throw Error('移交回执待核对');
      this._directCommand=null;this._directRevision=fresh.revision;
      this._directSupersededMaterials=null;
      this.setData({...emptyForm(),ready:true,busy:false,direct:fresh,...viewState(fresh)});
      if(fresh.status==='RETURNED' && fresh.canPrepare) await this.loadDirect({replace:true});
      if(this._visible && this.alive(cmd.scope) && this.data.direct)
        wx.showToast({title:this.data.direct.statusLabel,icon:'none'});
    }catch(error){
      if(!this.alive(cmd.scope)||this._directCommand!==cmd)return;
      if(denied(error))return this.clearDirect(message(error));
      const code=Number(error?.code),uncertain=!Number.isFinite(code)||code<=0||code===1099000000||code>=500&&code<600;
      if(!uncertain)this._directCommand=null;
      this.setData({busy:false,uncertain,conflict:code===409||code===1099000001,error:uncertain?'提交回执待核对':message(error)});
    }
  },
  directReload() {
    if(this.data.loading)return;
    if(!this.data.conflict)return this.loadDirect();
    if(!this.data.dirty)return this.loadDirect({replace:true});
    const savedScope=this._scope;
    const content=this.data.direct?.canPrepare?'将保留交底说明，请核对最新资料和工程对接人后再提交。':'重新读取后会替换当前填写。';
    wx.showModal({title:'核对最新资料',content,success:r=>{
      if(r.confirm&&this.alive(savedScope)&&this.data.conflict&&!this.data.loading)this.loadDirect({replace:true});
    }});
  },
  leaveDirect() {
    if(this.data.busy||this.data.uncertain)return wx.showToast({title:'请先核对移交回执',icon:'none'});
    const go=()=>nav.back({skipLocal:true,fallback:'/pages/business/index'});
    if(!this.data.dirty)return go();
    wx.showModal({title:'离开工程移交',content:'当前填写尚未保存。',confirmText:'离开',success:r=>{if(r.confirm)go();}});
  }
};
