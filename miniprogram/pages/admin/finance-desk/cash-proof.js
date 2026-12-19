const http=require('../../../api/http'),auth=require('../../../api/auth'),scope=require('../../../utils/api-scope');
const fileApi=require('../../../api/finance'),{money}=require('../../../utils/finance-workbench-view');
const names={receipt:'收款',payment:'付款',refund:'退款'};
const id=v=>typeof v==='string'&&/^[1-9]\d{0,18}$/.test(v);
function target(page){
 const o=page.options||{},type=o.evidenceType;
 return o.evidence==='1'&&['receipt','payment','refund'].includes(type)&&id(o.evidenceId)?{type,id:o.evidenceId}:null;
}
function authorized(page){
 const p=auth.currentApiPost(),identity=scope();
 return identity&&identity===page.__ledgerRouteIdentity&&p?.postId!=null&&String(p.postId)===String(http.currentPostId())&&p.orgType==='store'&&['finance','finance-lead'].includes(p.roleCode)
  &&(!Array.isArray(p.permissions)||['franchise:fin:query','franchise:fin:register'].every(c=>p.permissions.includes(c)));
}
const url=t=>'/franchise/finance/evidence/'+t.type+'/'+t.id;
const same=(page,t)=>target(page)?.id===t.id&&target(page)?.type===t.type;
function slot(t){
 const p=auth.currentApiPost();return ['fin-proof-v1',http.tenantId?.()||p.tenantId,p.orgId,p.userId,p.postId,t.type,t.id].join(':');
}
function frozen(page,k){return page.__proofCommand?.slot===k?page.__proofCommand:wx.getStorageSync?.(k);}
function forget(page,k){wx.removeStorageSync?.(k);page.__proofCommand=null;}
function accepted(page,k){forget(page,k);page.refreshFinanceTasks?.();}
function waitForm(page,t){
 page.setData({wbForm:{type:'supplement',proofOnly:true,proofWaiting:true,sourceType:t.type,sourceId:t.id,name:'核对上次补资料',proofLabel:'只按原请求核验，重试不会重新上传凭据'},wbBusy:false,wbError:'未确认原请求成功。不要另开原单重复提交。'});
}
async function read(page,force=false){
 const t=target(page);if(!t||page.__disposed||page.__financeHidden)return;
 if(!authorized(page)){page.__proofRead=null;page.setData({wbForm:null,wbBusy:false,paymentNotice:'请使用原门店财务身份核对这笔收付资料'});return;}
 if(!force&&(page.__proofRead||page.__proofOpened))return;
 const request=page.__proofRead={},session=http.sessionGuard();page.__proofOpened=true;
 const alive=()=>session()&&page.__proofRead===request&&!page.__disposed&&!page.__financeHidden&&same(page,t)&&authorized(page);
 const k=slot(t),sent=frozen(page,k);
 try {
  if(sent){
   const received=await http.get(url(t)+'/receipt',{key:sent.key});if(!alive())return;
   if(received!==true){waitForm(page,t);return;}
   accepted(page,k);
  }
  const row=await http.get(url(t));if(!alive())return;
  if(!row||row.id!==t.id||row.type!==t.type||!/^\d+$/.test(row.amountCents)||!Number.isSafeInteger(Number(row.amountCents))||
      typeof row.missingNumber!=='boolean'||typeof row.missingVoucher!=='boolean')throw Error('资料原单未核实');
  if(!row.missingVoucher&&!row.missingNumber){page.setData({wbForm:null,wbBusy:false,wbError:'',paymentNotice:'原单资料已齐，不需要再次提交'});return;}
  page.wbKey=fileApi.idemKey('proof');page.setData({wbBusy:false,wbError:'',paymentNotice:'',wbForm:{type:'supplement',proofOnly:true,name:row.name,
     sourceType:t.type,sourceId:t.id,missingNumber:row.missingNumber,missingVoucher:row.missingVoucher,
     proofLabel:names[t.type]+' · '+(row.date||'日期待核')+' · '+money(Number(row.amountCents))+'元'}});
 }catch(e){if(alive()){
   page.__proofOpened=false;
   if(sent&&![401,403,1103000002].includes(Number(e.code)))waitForm(page,t);
   else page.setData({wbForm:null,wbBusy:false,paymentNotice:[401,403,1103000002].includes(Number(e.code))?'当前身份不可查看这笔原单':'未能核实资料原单，请从待办重新打开；未自动提交任何资料。'});
 }}finally{if(page.__proofRead===request)page.__proofRead=null;}
}
async function save(page){
 const f=page.data.wbForm,t=target(page);
 if(!f?.proofOnly||!t||t.type!==f.sourceType||t.id!==f.sourceId||!authorized(page)){page.setData({wbForm:null,paymentNotice:'工作身份或原单已变化，请重新核对'});return;}
 const k=slot(t),key=page.wbKey,epoch=page.__financeReadEpoch,session=http.sessionGuard(),alive=()=>session()&&authorized(page)&&same(page,t)&&!page.__disposed&&!page.__financeHidden&&page.__financeReadEpoch===epoch&&page.wbKey===key&&page.data.wbForm?.proofOnly;
 let sent=frozen(page,k);
 if(!sent&&f.proofWaiting)return read(page,true);
 page.setData({wbBusy:true,wbError:''});
 try{
  if(sent){
   // Only an explicit press may retry. A time-out never changes the key, body or uploaded asset.
   const received=await http.get(url(t)+'/receipt',{key:sent.key});if(!alive())return;
   if(received===true){accepted(page,k);return await read(page,true);}
   if(received!==false)throw Error('暂未取得有效回执');
  }else{
   const txn=String(f.transactionNo||'').trim(),hasFile=f.voucherFileId||f.voucherPath;
   if(!txn&&!hasFile||txn&&!f.missingNumber||hasFile&&!f.missingVoucher){page.setData({wbError:'请填一项所缺资料；不必修改已有资料'});return;}
   const file=hasFile?(f.voucherFileId||await fileApi.uploadVoucher(f.voucherPath,f.voucherName)):null;if(!alive())return;
   sent={slot:k,key,body:{...(txn?{transactionNo:txn}:{}),...(file?{voucherFileId:file}:{})}};
   wx.setStorageSync?.(k,sent);page.__proofCommand=sent;
  }
  const result=await http.post(url(t),sent.body,{'Idempotency-Key':sent.key},{includeHttpStatus:true});if(!alive())return;
  if(result!==true)throw Error('没有收到有效回执');
  accepted(page,k);await read(page,true);
 }catch(e){if(alive()){
  if(sent){
   const code=Number(e.code);
   if([400,409,422].includes(code)||code>=1100000000&&code<1200000000&&![1103000002].includes(code)){
    // A known business rejection is not proof of success. Read the original; never overwrite a colleague's data.
    forget(page,k);await read(page,true);
    if(authorized(page)&&same(page,t))page.setData({wbError:e.message||'本次补资料未被接受，请核对原单',paymentNotice:e.message||'本次补资料未被接受，请核对原单'});
   }else await read(page,true);
  }else page.setData({wbBusy:false,wbError:e.message||'凭据上传未完成，请重试'});
 }}finally{if(alive())page.setData({wbBusy:false});}
}
module.exports={read,save};
