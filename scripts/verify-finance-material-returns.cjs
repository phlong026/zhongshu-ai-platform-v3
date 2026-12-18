const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const file=path.resolve('miniprogram/pages/admin/purchases/return-settlement/index.js');
const id='9007199254740993',refundId='9007199254741062',paymentId='9007199254741064';
const snapshot='e'.repeat(64);
const fresh=(extra={})=>({movementId:id,projectId:'9007199254741000',projectName:'南山项目',materialName:'水泥',quantity:'8.000',
  supplier:'材料供应商',payableId:'9007199254741031',payableCents:800000,paidCents:800000,snapshot,version:0,state:'PENDING_SETTLE',
  canConfirmNone:false,canConfirmAdjustment:false,canReopen:false,reductionCents:200000,
  refundOptions:[{refundId,paymentId,amountCents:200000,date:'2026-12-13',txnTail:'退料B'}],history:[],...extra});
function harness(initial=fresh(),storage=new Map()){
  let page,modal,scope='store:one:finance',data=initial,post={orgId:'3',orgType:'store',roleCode:'finance'},postId='4',keys=0;
  const reads=[],posts=[],opened=[],uploads=[];
  const host={showModal:m=>modal=m,getStorageSync:k=>storage.get(k),
    setStorageSync:(k,v)=>storage.set(k,structuredClone(v)),removeStorageSync:k=>storage.delete(k)};
  const http={ get:async(url,args,opts)=>{reads.push({url,args,opts});return data;},
    tenantId:()=> '1',currentUserId:()=> '2',currentPostId:()=>postId,
    post:async(url,body,headers)=>{posts.push(JSON.parse(JSON.stringify({url,body,headers})));
      data=fresh({state:'SETTLED',snapshot:'f'.repeat(64),version:1,canReopen:true,refundOptions:[]});return {movementId:id,version:1};} };
  const commands={idemKey:action=>action==='material-return'?'same-return-key':'same-return-pay-key-'+(++keys),
    uploadVoucher:async(path,name)=>{uploads.push({path,name});return '9007199254741901';}};
  const imports={'../../../../api/http':http,'../../../../api/auth':{currentApiPost:()=>post},
    '../../../../utils/api-scope':()=>scope,'../../../../utils/page-navigation':{open:x=>opened.push(x)},
    '../../../../api/finance':commands,
    '../../../../utils/finance-voucher':{selectVoucher:async({alive})=>alive()?{path:'/test/receipt.pdf',name:'receipt.pdf'}:null}};
  const real=createRequire(file);
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{Page:p=>page=p,wx:host,require:n=>imports[n]||real(n)});
  page.setData=function(patch){Object.assign(this.data,structuredClone(patch));};
  page.onLoad({movementId:id});
  return {page,reads,posts,opened,http,storage,host,uploads,commands,changeScope:next=>scope=next,changePost:next=>post=next,changePostId:next=>postId=next,modal:()=>modal,setDetail:next=>data=next};
}
const event=(kind,id)=>({currentTarget:{dataset:{kind,id}}});
async function openChoice(h,kind='REFUND'){
  await h.page.onShow();
  h.page.choose(event(kind,refundId));
  h.page.edit({detail:{value:'根据原应付与退回凭证确认'}});
  h.page.submit();
}
test('退料结算只提交择定的长编号、摘要和依据，不调用付款或退款接口',async()=>{
 const h=harness();
 await openChoice(h);
 assert.equal(h.posts.length,0);
 assert.match(h.modal().content,/不付款、不退款/);
 await h.modal().success({confirm:true});
 assert.equal(h.posts.length,1);
 assert.equal(h.posts[0].url,'/franchise/finance/material-returns/'+id+'/confirm');
 assert.deepEqual(h.posts[0].body,{snapshot,expectedVersion:0,reason:'根据原应付与退回凭证确认',outcome:'REFUND',wholeReturnConfirmed:true,refundId});
 assert.equal(h.page.data.record.state,'SETTLED');
});
test('已付六千仍可仅冲未付款：确认与历史用同一中性文案且不调用资金登记',async()=>{
 const h=harness(fresh({quantity:'20.000',paidCents:600000,canConfirmAdjustment:true,refundOptions:[]}));
 await openChoice(h,'ADJUSTMENT');
 assert.equal(h.modal().title,'退料已冲减原应付');
 await h.modal().success({confirm:true});
 assert.equal(h.posts.length,1);
 assert.equal(h.posts[0].url,'/franchise/finance/material-returns/'+id+'/confirm');
 assert.equal(h.posts[0].body.outcome,'ADJUSTMENT');
 assert.ok(!h.posts[0].body.refundId);
 h.setDetail(fresh({paidCents:600000,state:'SETTLED',version:1,refundOptions:[],history:[{outcome:'ADJUSTMENT',settledCents:200000}]}));
 await h.page.refresh();
 assert.equal(h.page.data.record.history[0].label,'退料已冲减原应付');
});
test('旧服务没有退料确认入口时保留填写内容，不回退其他写接口',async()=>{
 const h=harness(),posts=[];
 h.http.post=async(url,body)=>{posts.push({url,body});throw {statusCode:404,code:500};};
 await openChoice(h);
 await h.modal().success({confirm:true});
 assert.equal(posts.length,1);
 assert.match(posts[0].url,/material-returns\/\d+\/confirm$/);
 assert.equal(h.page.data.reason,'根据原应付与退回凭证确认');
 assert.match(h.page.data.error,/没有登记款项/);
 assert.equal(h.page.data.requestPending,false);
});
test('退款证据和弱网请求按同一版本冻结，切换岗位后的旧确认不再执行',async()=>{
 const h=harness(), original=h.http.post,first=[];
 h.http.post=async(url,body,headers)=>{
  first.push(JSON.parse(JSON.stringify({url,body,headers})));
  if(first.length===1)throw {code:-1};
  return original(url,body,headers);
 };
 await openChoice(h);
 await h.modal().success({confirm:true});
 assert.equal(h.page.data.requestPending,true);
 h.page.edit({detail:{value:'这不是原依据'}});
 await h.page.retry();
 assert.deepEqual(first[0],first[1]);
 assert.equal(h.page.data.record.state,'SETTLED');
 const freshTab=harness();
 await openChoice(freshTab);
 freshTab.page.onHide();
 freshTab.changeScope('other-post');
 await freshTab.page.onShow();
 await freshTab.modal().success({confirm:true});
 assert.equal(freshTab.posts.length,0);
});
test('原单不匹配或来源未核实时不开放确认，也不能通过任意退款编号绕开',async()=>{
 const mismatch=harness(fresh({movementId:'9007199254740994'}));
 await mismatch.page.onShow();
 assert.equal(mismatch.page.data.record,null);
 assert.match(mismatch.page.data.error,/不一致/);
 const noSource=harness(fresh({state:'SOURCE_UNVERIFIED',snapshot:'',refundOptions:[]}));
 await openChoice(noSource);
 assert.equal(noSource.modal(),undefined);
 assert.equal(noSource.posts.length,0);
 const wrongRefund=harness();
 await wrongRefund.page.onShow();
 wrongRefund.page.choose(event('REFUND','9007199254741039'));
 assert.equal(wrongRefund.page.data.selection,'');
});
test('确认后的原退料可以显式重开，原始款项不改',async()=>{
 const h=harness(fresh({state:'SETTLED',canReopen:true,refundOptions:[]}));
 await openChoice(h,'REOPEN');
 await h.modal().success({confirm:true});
 assert.equal(h.posts.length,1);
 assert.match(h.posts[0].url,/material-returns\/\d+\/reopen$/);
 assert.deepEqual(h.posts[0].body,{snapshot,expectedVersion:0,reason:'根据原应付与退回凭证确认'});
});

test('真实 HTTP 封装在 GET 第三个参数读取 404，旧后端不打开可办原单',async t=>{
 const h=harness(),http=require('../miniprogram/api/http');
 const previous=global.wx;
 global.wx={getStorageSync:()=>'',request:options=>options.success({statusCode:404,data:{code:500,msg:'mock gateway'}})};
 t.after(()=>{global.wx=previous;});
 h.http.get=http.get;
 await h.page.onShow();
 assert.match(h.page.data.error,/当前版本暂不支持结算/);
 assert.equal(h.page.data.record,null);
 assert.equal(h.posts.length,0);
});

for(const [code,feedback] of [[400,'依据尚未核清'],[403,'当前岗位不能确认']]){
 test('HTTP200 内明确的业务拒绝释放原命令而不冻结：'+code,async t=>{
  const h=harness(),http=require('../miniprogram/api/http');
  const previous=global.wx,requests=[];
  global.wx={getStorageSync:()=>'',request:options=>{
   requests.push(options);options.success({statusCode:200,data:{code,msg:feedback}});
  }};
  t.after(()=>{global.wx=previous;});
  h.http.post=http.post;
  await openChoice(h);await h.modal().success({confirm:true});
  assert.equal(requests.length,1);assert.equal(requests[0].data.refundId,refundId);
  assert.equal(h.page.data.requestPending,false);assert.equal(h.page.pending,null);
  assert.equal(h.page.data.error,feedback);
  h.page.edit({detail:{value:'依法修改本次依据'}});
  assert.equal(h.page.data.reason,'依法修改本次依据');
  assert.equal(h.reads[0].opts.includeHttpStatus,true);
 });
}

test('同摘要的候选能力被撤销，刷新清旧选项，禁止再提交',async()=>{
 const h=harness(fresh({canConfirmNone:true}));
 await h.page.onShow();
 h.page.choose(event('NONE'));h.page.edit({detail:{value:'已核实'}});
 h.setDetail(fresh({canConfirmNone:false}));
 await h.page.refresh();
 assert.equal(h.page.data.record.snapshot,snapshot);
 assert.equal(h.page.data.selection,'');
 h.page.submit();assert.equal(h.modal(),undefined);
 assert.equal(h.posts.length,0);
});

test('对话框确认后最新原单失去所选能力或退款依据，不发写请求',async()=>{
 for(const [kind,initial,latest] of [
  ['NONE',fresh({canConfirmNone:true}),fresh({canConfirmNone:false})],
  ['REFUND',fresh(),fresh({refundOptions:[{...fresh().refundOptions[0],refundId:'9007199254741099'}]})]
 ]){
  const h=harness(initial);await openChoice(h,kind);
  h.setDetail(latest);
  await h.modal().success({confirm:true});
  assert.equal(h.reads.length,2);
  assert.equal(h.posts.length,0);
  assert.equal(h.page.data.selection,'');
  assert.match(h.page.data.error,/未提交/);
 }
});

test('只读财务收到意外的肯定能力，也不会显示写选项或开始确认',async()=>{
 const h=harness(fresh({canConfirmNone:true}));
 h.changePost({orgType:'store',roleCode:'finance',permissions:['franchise:fin:query']});
 await h.page.onShow();
 assert.equal(h.page.data.record.canConfirmNone,false);
 assert.equal(h.page.data.record.refundOptions.length,0);
 h.page.choose(event('NONE'));h.page.submit();
 assert.equal(h.modal(),undefined);assert.equal(h.posts.length,0);
});

test('确认前原单刷新在途切换岗位，迟到原单不能恢复确认',async()=>{
 const h=harness();await openChoice(h);
 let resolve;
 h.http.get=()=>new Promise(done=>{resolve=done;});
 const check=h.modal().success({confirm:true});
 h.page.onHide();h.changeScope('another-company-post');
 resolve(fresh());await check;
 assert.equal(h.posts.length,0);
});

const paymentEndpoint='/franchise/finance/payments/material-return-supplements';
const supplementFresh=(other={})=>fresh({
 canSupplementPayment:true,supplementRemainingCents:120000,paidCents:680000,...other
});
const paymentEdit=(page,field,value)=>page.editSupplement({currentTarget:{dataset:{field}},detail:{value}});
const paymentSetup=async(h,{amount='800.01',date='2026-06-15',account='本店总公司账户',transaction='XX20260615',voucher=false}={})=>{
 await h.page.onShow();h.page.beginSupplement();
 for(const [field,value] of [['amount',amount],['payDate',date],['accountName',account],['transactionNo',transaction]])paymentEdit(h.page,field,value);
 if(voucher)await h.page.chooseSupplementVoucher();
 h.page.submitSupplement();
};
const paymentOverride=(h,respond)=>{const writes=[];
 h.http.post=async(url,body,headers,opts)=>{
  writes.push(structuredClone({url,body,headers,opts}));
  return respond(writes);
 };
 return writes;
};

test('只用独立补记 API，提交前重读准确原应付，凭据使用真实大编号，退料不结案',async()=>{
 const h=harness(supplementFresh());
 const writes=paymentOverride(h,()=>{h.setDetail(supplementFresh({canSupplementPayment:false}));return {paymentId};});
 await paymentSetup(h,{transaction:'',voucher:true});
 assert.equal(writes.length,0);assert.equal(h.uploads.length,0);
 assert.match(h.modal().content,/不会转账，也不会把退料标为结算/);
 await h.modal().success({confirm:true});
 assert.equal(writes.length,1);
 assert.equal(writes[0].url,paymentEndpoint);
 assert.deepEqual(writes[0].body,{payableId:fresh().payableId,movementId:id,snapshot,expectedVersion:0,
  amountCents:80001,payDate:'2026-06-15',accountName:'本店总公司账户',voucherFileId:'9007199254741901'});
 assert.ok(writes[0].headers['Idempotency-Key']);
 assert.equal(h.uploads.length,1);assert.equal(h.reads.length,4);
 assert.equal(h.storage.size,0);
 assert.equal(h.page.data.record.state,'PENDING_SETTLE');
 assert.match(h.page.data.supplementNotice,/退料仍需单独核实/);
});

test('旧后端未提供补记授权、来源不全和只读岗位均不开放此入口',async()=>{
 for(const [row,post] of [[fresh(),null],[supplementFresh({payableId:'bad'}),null],
    [supplementFresh({state:'SETTLED'}),null],[supplementFresh(),{orgId:'3',orgType:'store',roleCode:'finance',permissions:['franchise:fin:query']}]]){
  const h=harness(row);
  if(post)h.changePost(post);
  await h.page.onShow();
  assert.equal(h.page.data.record.canSupplementPayment,false);
  h.page.beginSupplement();assert.equal(h.page.data.supplementDraft,null);
  h.page.submitSupplement();assert.equal(h.modal(),undefined);assert.equal(h.posts.length,0);
 }
});

test('没有真实流水或原始凭证、超余额、未来日期都不能发出补记请求',async()=>{
 for(const [input,feedback] of [[{transaction:''},/请填写实际付款流水/],[{amount:'1300'},/超过原单可登记余额/],[{date:'9999-12-31'},/不能晚于今天/]]){
  const h=harness(supplementFresh());await paymentSetup(h,input);
  assert.equal(h.modal(),undefined);
  assert.match(h.page.data.supplementError,feedback);
  assert.equal(h.posts.length,0);
 }
});

test('补记弹窗确认后，即使摘要不变，余额下降、原应付变更、撤权也必须停止',async()=>{
 for(const delta of [{supplementRemainingCents:100000},{payableId:'9007199254741999'},{canSupplementPayment:false}]){
  const h=harness(supplementFresh());
  await paymentSetup(h);
  h.setDetail(supplementFresh(delta));
  await h.modal().success({confirm:true});
  assert.equal(h.reads.length,2);
  assert.equal(h.posts.length,0);
  assert.match(h.page.data.supplementError,/没有提交/);
  assert.equal(h.page.data.supplementDraft,null);
 }
});

test('凭证上传期间付款权限变化或页面隐藏，不提交旧草稿',async()=>{
 for(const change of [(h)=>h.setDetail(supplementFresh({canSupplementPayment:false})),(h)=>h.page.onHide()]){
  const h=harness(supplementFresh());await paymentSetup(h,{voucher:true});
  let uploadReady;
  h.commands.uploadVoucher=()=>new Promise(resolve=>{uploadReady=resolve;});
  const result=h.modal().success({confirm:true});
  for(let i=0;i<5&&!uploadReady;i++)await Promise.resolve();
  assert.ok(uploadReady);
  change(h);uploadReady('9007199254741901');await result;
  assert.equal(h.posts.length,0);
  await h.page.onShow();
  assert.equal(h.page.data.supplementBusy,false);
 }
});

test('弱网后重开仍只允许同一请求重试，即使该款已登记使补记按钮隐藏',async()=>{
 const h=harness(supplementFresh());
 const original=paymentOverride(h,()=>{throw {code:-1};});
 await paymentSetup(h,{voucher:true});await h.modal().success({confirm:true});
 assert.equal(h.page.data.supplementPending,true);
 assert.equal(h.uploads.length,1);
 assert.equal(h.storage.size,1);
 h.page.onUnload();
 const retry=harness(supplementFresh({canSupplementPayment:false}),h.storage);
 const attempt=paymentOverride(retry,writes=>{if(writes.length===1)throw {code:403,statusCode:200};return {paymentId};});
 await retry.page.onShow();
 assert.equal(retry.page.data.supplementPending,true);
 assert.equal(retry.page.data.record.canSupplementPayment,false);
 await retry.page.retrySupplement();
 assert.equal(retry.page.data.supplementPending,true); // A late rejection cannot disprove the first uncertain confirmation.
 await retry.page.retrySupplement();
 assert.deepEqual(original[0],attempt[0]);assert.deepEqual(attempt[0],attempt[1]);
 assert.equal(retry.uploads.length,0);
 assert.equal(retry.storage.size,0);assert.match(retry.page.data.supplementNotice,/已补记原付款/);
});

test('同门店换岗或另一门店不能替旧权限恢复补记写入',async()=>{
 const prior=harness(supplementFresh());
 paymentOverride(prior,()=>{throw {code:-1};});
 await paymentSetup(prior);await prior.modal().success({confirm:true});
 const other=harness(supplementFresh(),prior.storage);
 other.changePost({orgId:'6',orgType:'store',roleCode:'finance'});other.changePostId('7');other.changeScope('new');
 await other.page.onShow();
 assert.equal(other.page.data.supplementPending,false);
 await other.page.retrySupplement();assert.equal(other.posts.length,0);
 assert.equal(prior.storage.size,1);
});

test('旧服务 404 后无普通付款降级，原草稿保留但不造付款',async()=>{
 const h=harness(supplementFresh()),http=require('../miniprogram/api/http'),before=global.wx,requests=[];
 global.wx={getStorageSync:()=>'',request:opts=>{requests.push(opts);opts.success({statusCode:404,data:{code:500,msg:'old'}});}};
 try{
  h.http.post=http.post;await paymentSetup(h);await h.modal().success({confirm:true});
  assert.equal(requests.length,1);assert.ok(requests[0].url.endsWith(paymentEndpoint));
  assert.equal(h.page.data.supplementPending,false);assert.equal(h.storage.size,0);
  assert.match(h.page.data.supplementError,/没有改用普通付款入口/);
  assert.equal(h.page.data.supplementDraft.amount,'800.01');
 }finally{global.wx=before;}
});

test('如果无法持久保存确切请求，绝不提交补记',async()=>{
 const h=harness(supplementFresh());h.host.setStorageSync=()=>{throw Error('存储失败');};
 await paymentSetup(h);await h.modal().success({confirm:true});
 assert.equal(h.posts.length,0);assert.equal(h.storage.size,0);assert.equal(h.page.data.supplementPending,false);
 assert.match(h.page.data.supplementError,/存储失败/);
});

test('65位流水不截成另一笔且不入账，可以改用合格凭证',async()=>{
 const h=harness(supplementFresh()),overlong='A'.repeat(65);
 await paymentSetup(h,{transaction:overlong});
 assert.equal(h.modal(),undefined);assert.equal(h.page.data.supplementDraft.transactionNo,overlong);
 assert.match(h.page.data.supplementError,/最多 64 个字符/);
 assert.equal(h.posts.length,0);
 paymentEdit(h.page,'transactionNo','');
 await h.page.chooseSupplementVoucher();
 h.page.submitSupplement();
 assert.equal(typeof h.modal()?.success,'function');assert.equal(h.posts.length,0);
});
