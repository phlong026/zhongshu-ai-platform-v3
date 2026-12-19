const http=require('../../../api/http'), auth=require('../../../api/auth'), scope=require('../../../utils/api-scope');
const {money}=require('../payroll/model');
const id=value=>typeof value==='string'&&/^[1-9]\d{0,18}$/.test(value)?value:'';
const targetLabel={'客户收款':'收款单','客户退款':'客户退款单','支出退回':'支出退款单'};
const blank=()=>({record:null,candidates:[],selection:'',more:false});
function authorized(){
 const p=auth.currentApiPost();
 return !!http.token() && ['finance','finance-lead'].includes(p?.roleCode) && String(p.postId)===String(http.currentPostId()) &&
  (!Array.isArray(p.permissions)||['franchise:fin:query','franchise:fin:register'].every(code=>p.permissions.includes(code)));
}
Page({
 data:{...blank(),loading:false,busy:false,uncertain:false,error:''},
 onLoad(options={}){this.id=id(options.id);this.initialScope=scope();},
 onShow(){this.visible=true;return this.load();},
 onHide(){this.visible=false;this.request=null;this.setData({...blank(),busy:false,loading:false,error:'',uncertain:!!this.pending});},
 onUnload(){this.onHide();this.pending=null;},
 alive(){return this.visible&&this.initialScope&&this.initialScope===scope()&&authorized();},
 base(){return '/franchise/finance/abnormal-funds/'+this.id;},
 async load(){
  if(!this.visible||this.data.busy)return;
  if(!this.id||!this.alive()){this.request=null;this.pending=null;return this.setData({...blank(),error:'请以原财务身份从待办重新进入',loading:false,uncertain:false});}
  const req=this.request={};this.setData({...blank(),loading:true,error:'',uncertain:!!this.pending});
  const current=()=>this.request===req&&this.alive();
  try{
   const r=await http.get(this.base());if(!current())return;
   if(id(r?.id)!==this.id||!targetLabel[r.fundDirection]||!['已核待关联','已关联','已作废'].includes(r.status)||!Number.isSafeInteger(r.amountCents)||r.amountCents<=0)throw Error('异常原单信息不完整');
   const record={...r,amountText:money(r.amountCents),targetLabel:targetLabel[r.fundDirection],linkedLabel:r.linkedType==='payment'?'历史付款单':targetLabel[r.fundDirection]};
   if(r.status==='已关联'&&(!id(r.linkedId)||!['receipt','refund','payment'].includes(r.linkedType)))throw Error('关联结果暂不可核实');
   const pending=this.pending;this.pending=null;
   this.setData({record,uncertain:false,error:pending?(r.status==='已关联'&&r.linkedId===pending.id&&r.linkedType===pending.type?'已核实：所选原单已关联':r.status==='已核待关联'?'尚未核实到该次关联。请核对原单后再手动选择。':'原单已发生变化，请核对当前记录'):''});
   if(r.status==='已核待关联'){
    try{await this.readCandidates(0,req);}catch(error){
     if(!current())return;
     if([401,403,1103000002].includes(Number(error?.code))||error?.postInvalid)throw error;
     this.setData({candidates:[],more:false,selection:'',error:'暂不能读取可关联原单，仅显示本笔资料；请刷新后再办理。'});
    }
   }
  }catch(error){if(current())this.setData({...blank(),uncertain:!!this.pending,error:this.pending?'关联结果暂未核实，请重新核对本笔原单，不要重复提交。':[401,403,1103000002].includes(Number(error?.code))||error?.postInvalid?'当前身份无权读取本笔原单，请从原财务岗位重新进入。':Number(error?.code)===404?'无法找到本笔原单。请核对门店、原单以及小程序与服务版本。':error.message||'无法读取本门店原单，请刷新。'});}
  finally{if(current())this.setData({loading:false});}
 },
 async readCandidates(offset,req){
  const cursor=offset?{beforeId:this.data.candidates[offset-1].id}:{};
  const page=await http.get(this.base()+'/candidates',cursor);if(this.request!==req||!this.alive())return;
  if(id(page?.fundId)!==this.id||!Array.isArray(page.items)||typeof page.more!=='boolean')throw Error('候选原单不可用');
  const r=this.data.record,expected=r.fundDirection==='客户收款'?'receipt':'refund';
  const rows=page.items.map(row=>{
   if(!id(row?.id)||row.type!==expected||row.amountCents!==r.amountCents||row.sourceId!=null&&!id(row.sourceId))throw Error('候选原单信息不完整');
   return {...row,amountText:money(row.amountCents)};
  });
  const all=offset?this.data.candidates.concat(rows):rows;
  if(new Set(all.map(row=>row.id)).size!==all.length)throw Error('候选原单已变化，请刷新。');
  this.setData({candidates:all,more:page.more});
 },
 async moreRows(){
  if(!this.alive()||this.data.loading||this.data.busy||!this.data.more||this.pending)return;
  const req=this.request={};this.setData({loading:true,error:'',selection:''});
  try{await this.readCandidates(this.data.candidates.length,req);}
  catch(e){if(this.request===req&&this.alive())this.setData({candidates:[],more:false,error:e.message||'候选已变化，请刷新。'});}
  finally{if(this.request===req&&this.alive())this.setData({loading:false});}
 },
 choose(e){if(!this.alive()||this.data.busy||this.data.loading||this.pending)return;
  const chosen=id(e.currentTarget.dataset.id);this.setData({selection:this.data.candidates.some(row=>row.id===chosen)?chosen:''});},
 confirm(){
  if(!this.alive()||this.data.busy||this.data.loading||this.pending||this.data.record?.status!=='已核待关联')return;
  const row=this.data.candidates.find(r=>r.id===this.data.selection);if(!row)return;
  const req=this.request;this.setData({busy:true});
  wx.showModal({title:'确认关联原单？',content:(row.counterparty||'对方待核')+' · '+row.amountText+'元\n原单 '+row.id+'。仅作标注，不会记账。',success:async result=>{
   if(req!==this.request||!this.alive())return;
   if(!result.confirm){this.setData({busy:false});return;}
   this.pending={type:row.type,id:row.id};this.setData({uncertain:true});
   try{await http.post(this.base()+'/link',{linkedType:row.type,linkedId:row.id});}catch(_){/* Always recover the exact original rather than replay the write. */}
   if(req===this.request&&this.alive()){this.setData({busy:false});await this.load();}
  },fail:()=>{if(req===this.request&&this.alive())this.setData({busy:false});}});
 }
});
