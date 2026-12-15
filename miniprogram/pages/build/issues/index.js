const api = require('../../../api/franchise/engineering');
const auth = require('../../../api/auth');
const http = require('../../../api/http');
const apiScope = require('../../../utils/api-scope');
const states = { OPEN:'待整改', REVIEW:'待复验', CLOSED:'已销项' };
const actions = { create:'登记整改', assign:'分派负责人及期限', submit:'提交复验', return:'退回整改', pass:'复验通过并销项' };
const formScope=({project,supply,receipt,issue,node})=>JSON.stringify([project,supply,receipt,issue,node]);
const emptyDraft={title:'',note:'',previousDraftNote:'',photo:'',ownerUserId:'',ownerIndex:-1,dueDate:'',editingAssignment:false};
const accessDenied=e=>e?.postInvalid===true||[401,403].includes(Number(e?.code));
function viewIssue(row) {
  const person = (name,id) => name || (id ? '人员 '+id : '');
  return {...row,status:states[row.state],ownerLabel:person(row.ownerName,row.ownerUserId),
    history:(row.history||[]).map(step=>({...step,label:actions[step.action]||step.action,
      actorLabel:person(step.actorName,step.actorUserId),ownerLabel:person(step.ownerName,step.ownerUserId)}))};
}
Page({
  data:{ownerView:false,showId:false,rows:[],selected:null,loading:true,saving:false,error:'',title:'',note:'',previousDraftNote:'',photo:'',quality:false,editable:false,
    handlers:[],ownerUserId:'',ownerIndex:-1,dueDate:'',editingAssignment:false,handlerError:''},
  onLoad(options){
    this.options=options;
    this.teamPath="/franchise/engineering/"+encodeURIComponent(options.project);
    this.path='/franchise/engineering/'+encodeURIComponent(options.project)+'/rectifications';
    this.setData({quality:!!options.supply});
  },
  onShow(){this.load();},
  onUnload(){this.closed=true;},
  async load(){
    const scope=formScope(this.options);
    if(this.pending?.valid()&&this.pending.scope===scope)return;
    this.pending=null;
    const identity=apiScope(),generation=this.generation=(this.generation||0)+1;
    const valid=()=>!!identity&&identity===apiScope();
    const alive=()=>!this.closed&&valid()&&generation===this.generation&&formScope(this.options)===scope;
    const {project,supply,receipt,issue}=this.options;
    // Keep the previously authorized draft separate from the current reload's write permission.
    const draftScope=JSON.stringify([identity,scope]);
    const keepDraft=!!identity&&this.draftScope===draftScope;
    if(!keepDraft){this.draftScope=null;this.signature='';this.key=null;}
    this.loadedSession=null;
    this.setData({showId:false,ownerView:false,projectName:'',loading:!!identity,saving:false,error:identity?'':'请先选择有效工作身份',selected:null,editable:false,manageTeam:false,teamChoices:[],rows:[],handlers:[],handlerError:'',
      ...(keepDraft?{}:emptyDraft)});
    if(!identity)return;
    try{
      const [p,rows]=await Promise.all([api.projects.get(project),supply?api.materials.summary(project):
        http.get(issue?this.path+'/'+encodeURIComponent(issue):this.path)]);
      if(!alive())return;
      const post=auth.currentApiPost()||{};
      // posts/mine returns map capabilities, not engineering write permissions.
      // The server still authorizes the handler lookup and every write.
      const editable=['engineer','project-manager'].includes(post.roleCode)&&[p.managerUserId,p.assignedEngineerUserId].some(id=>id&&String(id)===String(post.userId));
      if(supply){
        const line=rows.plans.flatMap(plan=>plan.lines).find(l=>String(l.supplyId)===supply);
        const r=line&&line.receipts.find(row=>String(row.id)===receipt);
        if(!r)throw Error('该收货批次已变更或当前岗位无权查看');
        this.setData({selected:{id:receipt,title:line.name,note:r.transactionNo,state:r.qualified?'CLOSED':'OPEN',status:r.qualified?'已验收':'待质检处置'}});
      }else{
        const selected=issue?viewIssue(rows):null;
        const manager=String(p.managerUserId)===String(post.userId);
        const manageTeam=editable&&manager&&p.canManageSite===true&&p.status!=='ARCHIVED';
        this.setData({manageTeam,fieldEngineer:p.fieldEngineerName||'',previousUserId:String(p.assignedEngineerUserId||'0'),
          reportOnly:!manager&&!selected,teamOpen:false,teamMessage:'',issueManager:manager});
        if(selected&&String(selected.id)!==String(issue))throw Error('原整改单已变更，请返回重新打开');
        this.setData({rows:issue?[]:rows.map(viewIssue),selected});
        const stateChanged=keepDraft&&this.draftState!==(selected?.state||'NEW');
        if(stateChanged){
          this.signature='';this.key=null;
          this.setData({previousDraftNote:this.data.note.trim()||this.data.previousDraftNote,note:'',editingAssignment:false});
        }
        if(editable&&(!selected||selected.state!=='CLOSED')){
          const ids=[...new Set([p.managerUserId,p.assignedEngineerUserId].filter(Boolean).map(String))];
          let names=[],handlerError='';
          try{names=await http.get(this.path+'/handlers');}
          catch(e){
            if(accessDenied(e))throw e;
            handlerError=e.msg||e.message||'负责人名单暂时无法读取';
          }
          if(!alive())return;
          const handlers=ids.filter(id=>names.some(row=>String(row.id)===id)).map(id=>({id,
            name:names.find(row=>String(row.id)===id).name||(id===String(p.managerUserId)&&p.managerName)||'人员 '+id}));
          const keepAssignment=keepDraft&&!stateChanged&&(!selected||this.data.editingAssignment);
          const ownerIndex=handlers.findIndex(h=>h.id===String(keepAssignment?this.data.ownerUserId:selected?.ownerUserId));
          // If the roster alone is offline, keep the old selection for retry, but don't let it submit.
          const pendingOwner=keepAssignment&&handlerError?this.data.ownerUserId:'';
          this.setData({handlers,handlerError,ownerIndex,ownerUserId:ownerIndex>=0?handlers[ownerIndex].id:pendingOwner,dueDate:keepAssignment?this.data.dueDate:selected?.dueDate||''});
        }
      }
      const canEdit=editable&&((!supply&&!!issue)||!['DELIVERED','ARCHIVED','SETTLED'].includes(p.status))&&
        this.data.selected?.state!=='CLOSED';
      this.loadedSession=valid;
      this.loadedScope=scope;
      this.draftScope=canEdit?draftScope:null;
      this.draftState=this.data.selected?.state||'NEW';
      this.setData({projectName:p.name,ownerView:['owner','boss'].includes(post.roleCode),loading:false,editable:canEdit,...(canEdit?{}:emptyDraft)});
    }catch(e){
      if(!alive())return;
      const denied=accessDenied(e);
      if(denied){this.draftScope=null;this.signature='';this.key=null;}
      this.setData({loading:false,error:e.msg||e.message||'读取失败',...(denied?emptyDraft:{})});
    }
  },
  async chooseField(){
    if(this.pending||!this.data.manageTeam||!this.loadedSession?.())return;
    const valid=this.loadedSession;
    try {
      const rows=await http.get(this.teamPath+'/manager-candidates');
      if(!valid()||this.closed||this.loadedSession!==valid)return;
      const teamChoices=rows.filter(p=>String(p.id)!==this.data.previousUserId);
      this.setData({teamOpen:true,teamIndex:-1,teamChoices,teamMessage:teamChoices.length?'':'暂无其他在岗工程人员'});
    } catch(e){if(valid()&&this.loadedSession===valid)this.setData({teamMessage:e.msg||'名单加载失败，请重试'});}
  },
  setField(e){
    const person=this.data.teamChoices[Number(e.detail.value)],valid=this.loadedSession;
    if(!person||!this.data.manageTeam||!valid?.()||this.pending)return;
    this.setData({teamIndex:Number(e.detail.value)});
    const previousUserId=this.data.previousUserId;
    wx.showModal({title:'指定现场人员',content:person.name+' 将参与本项目施工与交叉验收。原现场人员的待办须重新核对。',success:async res=>{
      if(!res.confirm||this.pending||this.closed||valid!==this.loadedSession||!valid())return;
      const request=this.pending={valid,scope:formScope(this.options)};
      this.setData({saving:true,teamMessage:''});
      try{
        await http.post(this.teamPath+'/field-engineer',{userId:String(person.id),previousUserId},{'Idempotency-Key':'team-'+Date.now()+'-'+Math.floor(Math.random()*1e8)});
        if(this.closed||!valid()||request!==this.pending)return;
        this.pending=null;
        await this.load();
      }catch(e){if(valid()&&this.pending===request)this.setData({teamMessage:e.msg||'请刷新后核对现场人员'});}
      finally{if(this.pending===request){this.pending=null;if(!this.closed&&valid())this.setData({saving:false});}}
    }});
  },
  toggleId(){
    if(this.data.selected&&this.loadedSession?.()&&this.data.ownerView)this.setData({showId:!this.data.showId});
  },
  open(e){if(this.pending)return;this.options.issue=String(e.currentTarget.dataset.id);return this.load();},
  showAssignment(){if(!this.pending)this.setData({editingAssignment:true,error:''});},
  cancelAssignment(){
    if(this.pending)return;
    const selected=this.data.selected,ownerIndex=this.data.handlers.findIndex(h=>h.id===String(selected.ownerUserId));
    this.setData({editingAssignment:false,error:'',ownerIndex,ownerUserId:ownerIndex>=0?this.data.handlers[ownerIndex].id:'',dueDate:selected.dueDate||''});
  },
  pickOwner(e){const chosen=this.data.handlers[Number(e.detail.value)];if(!this.pending&&chosen)this.setData({ownerIndex:Number(e.detail.value),ownerUserId:chosen.id});},
  pickDate(e){if(!this.pending)this.setData({dueDate:e.detail.value});},
  input(e){if(!this.pending)this.setData({[e.currentTarget.dataset.field]:e.detail.value});},
  photo(){
    if(this.pending||this.data.saving)return;
    const valid=this.loadedSession,scope=formScope(this.options);
    if(!valid?.()||!this.data.editable)return;
    const choice=this.photoChoice={};
    const current=()=>!this.closed&&valid()&&this.data.editable&&this.loadedSession?.()&&
      formScope(this.options)===scope&&!this.pending&&!this.data.saving&&this.photoChoice===choice;
    wx.chooseMedia({count:1,mediaType:['image'],success:r=>{
      const path=r.tempFiles?.[0]?.tempFilePath;
      if(path&&current())this.setData({photo:path,error:''});
    },fail:error=>{
      if(/cancel/i.test(error?.errMsg||'')||!current())return;
      const message='照片选择失败，请检查相册或相机权限后重试';
      this.setData({error:message});
      wx.showToast({title:message,icon:'none'});
    }});
  },
  async save(e){
    if(this.pending||this.data.saving||!this.data.editable)return;
    if(!this.loadedSession?.()){
      this.draftScope=null;this.signature='';this.key=null;
      this.setData({...emptyDraft,editable:false,error:'岗位已切换，请重新加载原单'});return;
    }
    const action=e.currentTarget.dataset.action,{note,title,photo,selected,quality}=this.data;
    if(!note.trim()||(action==='create'&&!title.trim())||(quality&&!photo)){this.setData({error:'请补全事项说明及所需凭据'});return;}
    const valid=this.loadedSession;
    const cmd={action,note:note.trim(),...(action==='create'?{title:title.trim(),nodeId:this.options.node||null}:{issueId:selected.id})};
    if(!quality&&selected){
      const allowed={assign:selected.canAssign,submit:selected.canSubmit,pass:selected.canReview,return:selected.canReview};
      if(allowed[action]!==true){this.setData({error:'请核对当前分工与进度'});return;}
      if(selected.eventId)cmd.expectedEventId=String(selected.eventId);
    }
    if(!quality&&(action==='create'&&!this.data.reportOnly||action==='assign')){
      if(!this.data.handlers.some(h=>h.id===this.data.ownerUserId)||!/^\d{4}-\d{2}-\d{2}$/.test(this.data.dueDate)){
        this.setData({error:'请选择本项目负责人并填写整改期限'});return;
      }
      cmd.ownerUserId=this.data.ownerUserId;
      cmd.dueDate=this.data.dueDate;
    }
    const signature=JSON.stringify([this.loadedScope,http.currentPostId(),cmd,photo]);
    if(signature!==this.signature){this.signature=signature;this.key='site-'+Date.now()+'-'+Math.floor(Math.random()*1e8);}
    const request={scope:formScope(this.options),valid,key:this.key};
    this.pending=request;
    const alive=()=>this.pending===request&&!this.closed&&valid()&&formScope(this.options)===request.scope;
    this.setData({saving:true,error:''});
    try{
      let savedIssue;
      if(quality){
        const fileAssetId=await api.uploadVoucher(photo,'ENG_SITE_PHOTO');
        if(!alive())return;
        await api.materials.arrival(this.options.supply,{qualityResolution:{receiptId:selected.id,note:cmd.note,fileAssetId}},request.key);
      }else{
        savedIssue=await http.post(this.path,cmd,{'Idempotency-Key':request.key});
      }
      if(!alive())return;
      this.pending=null;
      if(!quality)this.options.issue=String(savedIssue);
      const destination=formScope(this.options);
      this.signature='';this.draftScope=null;this.loadedScope=null;await this.load();
      if(valid()&&!this.closed&&formScope(this.options)===destination)wx.showToast({title:'已保存'});
    }catch(e){if(alive())this.setData({error:e.msg||e.message||'保存失败，可重试'});}
    finally{if(this.pending===request){this.pending=null;if(!this.closed&&valid())this.setData({saving:false});}}
  }
});
