const http=require('../../../../api/http');
const auth=require('../../../../api/auth');
const scope=require('../../../../utils/api-scope');
const nav=require('../../../../utils/page-navigation');
const finance=require('../../../../api/finance');
const {money}=require('../../payroll/model');
const makeSupplement=require('./supplement');
const {selectVoucher}=require('../../../../utils/finance-voucher');

const url='/franchise/finance/material-returns';
const route='/pages/admin/purchases/return-settlement/index';
const labels={NONE:'无账务变化',ADJUSTMENT:'未付款，应付已调减',REFUND:'退款与调减均已核对',REOPEN:'重新核实'};
const states={PENDING_SETTLE:'待结算',SETTLED:'已结算',SOURCE_UNVERIFIED:'原采购单待核对'};
const identifier=value=>typeof value==='string'&&/^[1-9]\d{0,18}$/.test(value)?value:'';
const allow=['finance','finance-lead','boss','owner'];
const writeRoles=['finance','finance-lead'];
const blankChoice={selection:'',reason:'',refundId:''};
const hasStatus=(error,...values)=>[error?.statusCode,error?.code].some(value=>values.includes(Number(value)));
const unavailable=error=>hasStatus(error,404,405);
function message(error){return unavailable(error)?'未找到本门店原退料单，或当前版本暂不支持结算。没有登记款项。':
  error?.message||error?.msg||'暂时无法核对退料原单，请重试';}
function canWrite(post=auth.currentApiPost()){
  return post?.orgType==='store'&&writeRoles.includes(post.roleCode)&&
    (!Array.isArray(post.permissions)||post.permissions.includes('franchise:fin:register'));
}
function allowed(row,kind,id){
  if(!row||!canWrite())return false;
  if(kind==='REOPEN')return row.state==='SETTLED'&&row.canReopen===true;
  if(row.state!=='PENDING_SETTLE')return false;
  if(kind==='NONE')return row.canConfirmNone===true;
  if(kind==='ADJUSTMENT')return row.canConfirmAdjustment===true;
  return kind==='REFUND'&&!!identifier(id)&&row.refundOptions.some(x=>x.refundId===id);
}

Page({
  ...makeSupplement({http,auth,finance,identifier,canWrite,selectVoucher,wx}),
  data:{supplementDraft:null,supplementNotice:'',supplementError:'',supplementBusy:false,supplementPending:false,supplementDateMax:'',record:null,items:[],more:false,loading:false,busy:false,requestPending:false,error:'',reason:'',selection:'',refundId:''},
  onLoad(options={}){
    this.movement=identifier(options.movementId);
    this.supply=identifier(options.supplyId);
    if(!!this.movement===!!this.supply){this.movement='';this.supply='';}
  },
  onShow(){
    const identity=scope(),actor=auth.currentApiPost();
    if(this.identity!==identity){
      this.invalidate();this.pending=null;this.invalidateSupplement(true);this.identity=identity;
      this.setData({record:null,items:[],busy:false,requestPending:false,selection:'',refundId:'',reason:''});
    }
    this.visible=true;
    if(!identity||actor?.orgType!=='store'||!allow.includes(actor.roleCode))return this.setData({error:'请切换到本门店财务岗位'});
    if(!this.movement&&!this.supply)return this.setData({error:'退料原单编号不完整'});
    this.restoreSupplement();
    return this.load(false);
  },
  onHide(){this.invalidate();},
  onUnload(){this.invalidate();this.pending=null;},
  invalidate(){this.visible=false;this.read=null;this.modal=null;this.invalidateSupplement();},
  live(identity=this.identity){return this.visible&&!!identity&&identity===this.identity&&identity===scope();},
  async load(append=false){
    if(!this.live()||this.data.loading&&append||this.data.busy&&!this.pending)return;
    const actor=this.identity,read=this.read={},endpoint=this.movement?url+'/'+this.movement:url+'/for-supply/'+this.supply;
    const page=append?this.page+1:1;
    this.setData({loading:true,error:''});
    try{
      const row=await http.get(endpoint,this.supply?{page}:undefined,{includeHttpStatus:true});
      if(!this.live(actor)||this.read!==read)return;
      if(this.supply){
        if(!Array.isArray(row?.items)||typeof row.more!=='boolean'||row.items.some(x=>!identifier(x.movementId)))throw Error('退料列表返回不完整');
        const rows=row.items.map(x=>({...x,stateText:x.pending?'待结算':'已结算'}));
        this.page=page;this.setData({items:[...(append?this.data.items:[]),...rows],more:row.more,loading:false});return;
      }
      if(row?.movementId!==this.movement||!Object.prototype.hasOwnProperty.call(states,row.state)
          ||!Number.isSafeInteger(row.version)||!Array.isArray(row.refundOptions)||!Array.isArray(row.history)
          ||row.refundOptions.some(x=>!identifier(x.refundId)||!identifier(x.paymentId)))throw Error('退料原单与返回资料不一致');
      const previous=this.data.record,writer=canWrite(),pending=row.state==='PENDING_SETTLE';
      const changed=previous&&(previous.snapshot!==row.snapshot||previous.version!==row.version);
      const record={...row,stateText:states[row.state],payableText:money(row.payableCents),paidText:money(row.paidCents),
        canSupplementPayment:this.supplementCapability(row),supplementRemainingText:money(row.supplementRemainingCents),
        reductionText:money(row.reductionCents),canConfirmNone:writer&&pending&&row.canConfirmNone===true,
        canConfirmAdjustment:writer&&pending&&row.canConfirmAdjustment===true,canReopen:writer&&row.state==='SETTLED'&&row.canReopen===true,
        refundOptions:writer&&pending?row.refundOptions.map(x=>({...x,amountText:money(x.amountCents)})):[],
        history:row.history.map(x=>({...x,label:labels[x.outcome]||x.outcome,amountText:money(x.settledCents)}))};
      const invalidChoice=this.data.selection&&!allowed(record,this.data.selection,this.data.refundId);
      this.setData({record,loading:false,busy:false,requestPending:!!this.pending,
        ...((changed||invalidChoice)&&!this.pending?blankChoice:{}),
        ...((changed||!record.canSupplementPayment)&&!this.data.supplementPending?{supplementDraft:null}:{})});
      return record;
    }catch(error){if(this.live(actor)&&this.read===read)this.setData({loading:false,busy:false,record:null,error:message(error)});}
  },
  refresh(){return this.load(false);},
  moreRows(){if(this.data.more)return this.load(true);},
  openRow(e){
    const id=identifier(e.currentTarget.dataset.id);
    if(this.live()&&id&&this.data.items.some(x=>x.movementId===id))return nav.open(route+'?movementId='+id);
  },
  choose(e){
    const {kind,id}=e.currentTarget.dataset,row=this.data.record;
    if(!this.live()||this.data.loading||this.data.busy||this.pending||!row||
        this.data.supplementPending||this.data.supplementBusy)return;
    if(allowed(row,kind,id)){this.modal=null;this.cancelSupplement();this.setData({selection:kind,refundId:kind==='REFUND'?id:'',error:''});}
  },
  edit(e){
    if(this.live()&&!this.data.busy&&!this.pending&&!this.data.supplementPending&&!this.data.supplementBusy){
      this.modal=null;this.setData({reason:e.detail.value,error:''});
    }
  },
  submit(){
    const row=this.data.record,{selection,refundId}=this.data,reason=this.data.reason.trim();
    if(!this.live()||this.data.loading||this.data.busy||this.pending||!row||this.data.supplementPending||this.data.supplementBusy||!/^[a-f0-9]{64}$/.test(row.snapshot||''))return;
    if(!selection||!reason||reason.length>300)return this.setData({error:'请选择核实结果并填写处理依据（不超过300字）'});
    if(!allowed(row,selection,refundId))return this.setData({...blankChoice,error:'原单办理选项或权限已变化，请刷新核对'});
    const body={snapshot:row.snapshot,expectedVersion:row.version,reason};
    const action=selection==='REOPEN'?'reopen':'confirm';
    if(action==='confirm'){body.outcome=selection;body.wholeReturnConfirmed=true;if(selection==='REFUND')body.refundId=refundId;}
    this.cancelSupplement();
    const actor=this.identity,modal=this.modal={};
    const sameChoice=()=>this.data.selection===selection&&this.data.refundId===refundId&&this.data.reason.trim()===reason;
    wx.showModal({title:labels[selection],content:action==='confirm'?'请确认整条退料均已核清。部分退款或仍待抵扣时不要结案。这里只记录结果，不付款、不退款。':'退回待结算，不改动已登记的任何款项。',success:async result=>{
      if(!result.confirm||!this.live(actor)||this.modal!==modal||this.data.loading||this.data.busy||this.pending||this.data.supplementPending||this.data.supplementBusy||
          this.data.record!==row||!sameChoice()||!allowed(row,selection,refundId))return;
      const current=await this.load(false);
      if(!this.live(actor)||this.modal!==modal||this.data.loading||this.data.busy||this.pending||this.data.supplementPending||this.data.supplementBusy)return;
      this.modal=null;
      if(!current)return; // Original could not be read again; no write was dispatched.
      const displayed=this.data.record;
      if(current.movementId!==this.movement||current.snapshot!==body.snapshot||current.version!==body.expectedVersion||
         displayed?.movementId!==current.movementId||displayed.snapshot!==current.snapshot||displayed.version!==current.version||
         !sameChoice()||!allowed(current,selection,refundId)||!allowed(displayed,selection,refundId)){
        return this.setData({...blankChoice,error:'原退料单、可选依据或办理权限已变化，未提交。请重新核对。'});
      }
      const request=this.pending={action,body,key:finance.idemKey('material-return')};
      return this.send(request);
    }});
  },
  retry(){if(this.live()&&this.pending&&!this.data.busy&&!this.data.supplementPending&&!this.data.supplementBusy)return this.send(this.pending);},
  async send(request){
    const actor=this.identity;this.setData({busy:true,requestPending:true,error:''});
    try{
      const result=await http.post(url+'/'+this.movement+'/'+request.action,request.body,
        {'Idempotency-Key':request.key},{includeHttpStatus:true});
      if(!this.live(actor)||this.pending!==request)return;
      if(result?.movementId!==this.movement||result.version!==request.body.expectedVersion+1)throw Error('核实回执待确认');
      this.pending=null;this.setData({requestPending:false,busy:false,selection:'',refundId:'',reason:''});
      return this.load(false);
    }catch(error){
      if(!this.live(actor)||this.pending!==request)return;
      const code=Number(error?.code);
      const definite=hasStatus(error,400,401,403,404,405,409,422)||(code>=1000000000&&code<2000000000);
      if(definite)this.pending=null;
      this.setData({busy:false,requestPending:!definite,error:definite?message(error):'处理结果待核验。请用原资料重试，不要重复登记款项。'});
      if(definite&&!unavailable(error)){const messageText=message(error);await this.load(false);
        if(this.live(actor))this.setData({error:messageText});}
    }
  }
});
