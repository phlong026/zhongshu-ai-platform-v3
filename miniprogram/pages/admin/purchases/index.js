const http=require('../../../api/http');
const auth=require('../../../api/auth');
const scope=require('../../../utils/api-scope');
const nav=require('../../../utils/page-navigation');
const finance=require('../../../api/finance');
const {selectVoucher}=require('../../../utils/finance-voucher');
const {money,cents,id}=require('../payroll/model');
const url='/franchise/finance/purchases';
const labels={TODO:'待办',PRICE:'待核价',DIFF:'有差异',OPEN:'履约中',MATCH:'待提交',REVIEW:'待复核',RETURNED:'已退回',DONE:'已对账',ALL:'全部'};
const empty={selected:null,entries:[],checks:[],note:'',parts:[],supplier:'',account:'',date:'',txn:'',amount:'',voucher:null,allocated:'0.00',error:''};
function display(row){
  if(!id(row.supplyId)||!id(row.projectId)||!id(row.materialId)||!row.snapshot||!labels[row.state])throw Error('原单不完整，请刷新');
  const price=row.state==='PRICE';
  const plan='/pages/build/record/index?view=material&id='+row.projectId+'&planId='+encodeURIComponent(row.planId||'')+'&homeSupply='+row.supplyId+'&materialId='+row.materialId;
  return {...row,plan,qty:String(Number(row.quantity)),receivedText:String(Number(row.received)),
    stateText:['OPEN','PRICE','DIFF'].includes(row.state)?row.result:labels[row.state],
    due:price||!row.dueCents?'—':money(row.dueCents),paid:money(row.paidCents),balance:price||!row.dueCents?'—':money(row.balanceCents),
    price:money(row.priceCents),freight:money(row.freightCents),pending:money(row.pendingCents),
    payable:id(row.payableId)?'/pages/admin/finance-desk/index?view=flows&tab=payables&homePayable='+row.payableId+'&projectId='+row.projectId:''};
}
function fresh(){return {...empty,parts:[],entries:[],checks:[]};}
Page({
  data:{...empty,rows:[],tabs:Object.keys(labels).map(key=>({key,label:labels[key]})),state:'TODO',query:'',busy:false,loading:false,more:false},
  onShow(){return this.reload();},
  onHide(){this.reset();},
  onUnload(){this.reset();},
  reset(){
    this.identity=null;this.read=null;this.history=null;this.voucherRequest=null;this.voucherUpload=null;
    this.setData({...fresh(),rows:[],more:false,loading:false,canWrite:false,busy:false,query:''});
  },
  alive(){return !!this.identity&&scope()===this.identity;},
  async reload(event){
    if(this.data.busy)return;
    const actor=auth.currentApiPost(),identity=scope();
    if(!identity||actor?.orgType!=='store'||!['finance','finance-lead','boss','owner'].includes(actor.roleCode)){
      this.reset();this.setData({error:'请切换到本门店财务或经营管理岗位'});return;
    }
    if(identity!==this.identity){this.reset();this.identity=identity;}
    const append=event===true,page=append?this.page+1:1;
    const read=this.read={};
    if(!append)this.history=null;
    this.setData({loading:true,error:'',...(append?{}:{selected:null,rows:[],more:false,note:''})});
    try{
      const result=await http.get(url,{query:this.data.query.trim(),state:this.data.state,page});
      if(!this.alive()||this.read!==read)return;
      if(result.page!==page||!Array.isArray(result.rows))throw Error('对账清单不完整');
      const items=result.rows.map(display),rows=append?this.data.rows.concat(items):items;
      const seen=new Set(rows.map(r=>r.supplyId));
      if(seen.size!==rows.length)throw Error('清单有变化，请刷新');
      this.page=page;
      this.setData({rows,loading:false,more:rows.length<Number(result.count)&&items.length>0,canWrite:result.canWrite===true});
    }catch(e){if(this.alive()&&this.read===read)this.setData({loading:false,error:e.msg||e.message||'查询失败'});}
  },
  more(){if(!this.data.loading&&this.data.more)return this.reload(true);},
  filter(e){if(!this.data.busy){this.setData({state:e.currentTarget.dataset.key});return this.reload();}},
  input(e){
    const k=e.currentTarget.dataset.key;
    if(!this.data.busy&&['note','query','account','date','txn','amount'].includes(k))this.setData({[k]:e.detail.value});
  },
  async open(e){
    if(!this.alive()||this.data.busy||this.data.loading)return;
    const selected=this.data.rows.find(x=>x.supplyId===String(e.currentTarget.dataset.id));
    if(!selected)return;
    const request=this.history={};
    this.setData({selected:this.data.selected?.supplyId===selected.supplyId?null:selected,entries:[],checks:[],note:'',historyLoading:true,historyError:'',error:''});
    if(!this.data.selected)return;
    try{
      const r=await http.get(url+'/'+selected.supplyId);
      if(this.history!==request||!this.alive())return;
      const entries=r.entries.map(m=>({...m,sum:money(m.amount),refund:money(m.refunded),source:'/pages/admin/finance-desk/index?view=flows&tab=ledger&scope=all&messageType=fin_payment&messageObject='+m.id,batch:m.batchTotal?money(m.batchTotal):''}));
      const checks=r.checks.map(c=>({...c,label:({SUBMIT:'提交',APPROVE:'通过',RETURN:'退回'})[c.action]}));
      this.setData({entries,checks,historyLoading:false});
    }catch(e){if(this.history===request&&this.alive())this.setData({historyLoading:false,historyError:e.msg||'请收起后重新加载明细'});}
  },
  go(e){if(!this.data.busy&&this.alive()&&e.currentTarget.dataset.url)nav.open(e.currentTarget.dataset.url);},
  async submit(e){
    const action=e.currentTarget.dataset.action;
    const {selected:r,note,busy,historyLoading,historyError}=this.data;
    if(!this.alive()||!r||busy||historyLoading||historyError||!(action==='SUBMIT'?r.canSubmit:r.canReview))return;
    if(!note.trim())return this.setData({error:'请填写核对依据或退回原因'});
    return this.post(url+'/'+r.supplyId+'/check',{snapshot:r.snapshot,revision:r.revision,action,note:note.trim()});
  },
  parts(parts){
    const sum=parts.reduce((s,p)=>s+(cents(p.value)||0),0);
    this.setData({parts,supplier:parts[0]?.supplier||'',allocated:money(String(sum)),error:''});
  },
  add(){
    const {selected:r,parts}=this.data;
    if(!this.alive()||this.data.busy||!r?.canPay)return;
    if(parts.some(p=>p.supplyId===r.supplyId))return this.setData({error:'已在分配清单中'});
    if(parts.length>=20||parts.some(p=>p.projectId!==r.projectId||p.supplier!==r.supplier))return this.setData({error:'同一项目和供应商最多合并 20 项'});
    this.parts([...parts,{...r,value:(Number(r.balanceCents)/100).toFixed(2)}]);
    this.setData({selected:null});
  },
  remove(e){if(!this.data.busy)this.parts(this.data.parts.filter(x=>x.supplyId!==e.currentTarget.dataset.id));},
  allocate(e){if(!this.data.busy)this.parts(this.data.parts.map(p=>p.supplyId===e.currentTarget.dataset.id?{...p,value:e.detail.value}:p));},
  async chooseVoucher(){
    if(!this.alive()||!this.data.canWrite||this.data.busy||this.data.parts.length<2)return;
    const saved=this.identity,request=this.voucherRequest={};
    const alive=()=>this.voucherRequest===request&&saved===this.identity&&this.alive()&&!this.data.busy;
    try{
      const file=await selectVoucher({alive});
      if(file&&alive())this.setData({voucher:file,error:''});
    }catch(e){if(alive())this.setData({error:e.msg||e.message||'无法读取回单'});}
  },
  removeVoucher(){
    if(!this.alive()||this.data.busy)return;
    this.voucherRequest=null;
    this.setData({voucher:null});
  },
  async postAllocation(body,voucher){
    if(!this.alive()||this.data.busy)return;
    if(!voucher)return this.post(url+'/allocate',body);
    const saved=this.identity,request=this.voucherUpload={};
    const alive=()=>this.voucherUpload===request&&saved===this.identity&&this.alive()&&this.data.voucher?.path===voucher.path;
    this.setData({busy:true,error:''});
    try{
      const voucherFileId=voucher.fileId||id(await finance.uploadVoucher(voucher.path,voucher.name));
      if(!alive())return;
      if(!voucherFileId)throw Error('未收到有效回单编号');
      this.setData({voucher:{...voucher,fileId:voucherFileId},busy:false});
      return this.post(url+'/allocate',{...body,voucherFileId});
    }catch(e){if(alive())this.setData({busy:false,error:e.msg||e.message||'回单上传失败，请重试'});}
  },
  confirm(){
    const {parts,account,date,txn,amount,voucher}=this.data;
    if(!this.alive()||this.data.busy||!this.data.canWrite)return;
    const lines=parts.map(p=>({supplyId:p.supplyId,snapshot:p.snapshot,amountCents:cents(p.value)}));
    const totalCents=cents(amount);
    if(parts.length<2||!account.trim()||!date||!txn.trim()||!totalCents||lines.some((r,i)=>!r.amountCents||r.amountCents>Number(parts[i].balanceCents))
       ||lines.reduce((sum,r)=>sum+r.amountCents,0)!==totalCents)return this.setData({error:'请核对实付、账户、流水与各项分配金额'});
    const body={account:account.trim(),date,transactionNo:txn.trim(),totalCents,lines};
    const identity=this.identity;
    wx.showModal({title:'登记已完成的转账',content:this.data.supplier+' · '+parts.length+' 项，实付 ¥'+money(String(totalCents))+'。仅记账，不发起转账。',success:r=>{
      if(r.confirm&&identity===this.identity&&this.alive()&&!this.data.busy&&this.data.voucher?.path===voucher?.path)this.postAllocation(body,voucher);
    }});
  },
  async post(path,body){
    const saved=this.identity;
    if(!this.alive()||this.data.busy)return;
    const signature=JSON.stringify([saved,path,body]);
    if(this.signature!==signature){this.signature=signature;this.key='purchase-'+Date.now()+'-'+Math.random().toString(36).slice(2);}
    this.setData({busy:true,error:''});
    try{
      await http.post(path,body,{'Idempotency-Key':this.key});
      if(saved!==this.identity||!this.alive())return;
      this.signature=null;
      this.setData({...fresh(),busy:false});
      wx.showToast({title:'已登记'});
      await this.reload();
    }catch(e){
      if(this.identity===saved&&this.alive())this.setData({busy:false,error:e.msg||e.message||'结果待核对，请刷新原单'});
    }
  }
});
