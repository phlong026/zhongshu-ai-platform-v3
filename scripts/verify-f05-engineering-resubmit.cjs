const assert=require('node:assert/strict');
const test=require('node:test');
const Payments=require('../miniprogram/pages/build/payment-plan');
const api=require('../miniprogram/api/franchise/engineering');
const http=require('../miniprogram/api/http');
const project='90071992547409933', stage='90071992547409934', first='90071992547409935', second='90071992547409936';
const entry={id:project,stage:'SIGN_AFTER',installmentId:stage,planVersion:'2',returnDeclarationId:first};
function render({route=entry,version=1,eligible=true,rowVersion=2,own=true,remaining=10000}={}){
 const term={stage:'SIGN_AFTER',stageId:stage,planVersion:2,remainingCents:remaining,expectedCents:20000}
 const data={own,form:{stage:'SIGN_AFTER',stageId:stage},installments:[{name:'首期款',key:'SIGN_AFTER',stageId:stage,collectible:true,remainingCents:remaining}],dunning:[],fields:[{key:'note'}],actions:[{action:'dunning'}]};
 const fixture={detail:{id:project},collections:{declarationResubmitVersion:version,stages:[term],declarations:[first,second].map(id=>({id,stage:'SIGN_AFTER',replacementStageId:stage,replacementPlanVersion:rowVersion,canResubmit:eligible,amountCents:10000,method:'cash',transactionNo:'',receivedDate:'2026-12-15',returnReason:'补充证据',status:'RETURNED'}))}};
 Payments.apply(data,fixture,undefined,{view:'collection',entry:route,reset:true});
 return data;
}
test('two equal returned declarations target only original and preserve big IDs',()=>{
 const data=render();assert.equal(data.collectionResubmit.id,first);assert.deepEqual(data.collectionDeclarations.map(r=>r.id),[first]);assert.equal(data.form.amount,'100.00');
 assert.deepEqual(data.actions,[{action:'declare',label:'补充并重新提交财务'}]);assert.ok(!data.fields.some(f=>f.key==='note'));
 const fresh=render({route:{id:project,stage:'SIGN_AFTER'}});
 assert.equal(fresh.collectionResubmitRequested,false);assert.equal(fresh.collectionDeclarations.length,2);
 assert.match(fresh.collectionDeclarations[1].resubmitUrl,new RegExp('returnDeclarationId='+second+'$'));
 assert.match(fresh.collectionDeclarations[1].resubmitUrl,/view=collection-resubmit/);
 const {view:releasedView}=require('../miniprogram/pages/build/project-home');
 assert.notEqual(releasedView({...entry,view:'collection-resubmit'}),'collection');

});
test('old GET, stale version, different project, invalid ID and read-only role never expose ordinary send',()=>{
 for(const overrides of [{version:0},{eligible:false},{own:false},{rowVersion:1},{route:{...entry,id:'123'}},
  {route:{...entry,installmentId:'99'}},{route:{...entry,returnDeclarationId:'garbage'}},{route:{...entry,planVersion:'0'}}]){
  const data=render(overrides);assert.equal(data.collectionResubmitRequested,true);assert.equal(data.collectionResubmit,null);
  assert.deepEqual(data.actions,[]);assert.deepEqual(data.fields,[]);assert.ok(data.collectionResubmitNotice);
 }
});
function page(){
 const data=render();
 const p={data,id:project,__identity:'17:4',setData:patch=>Object.assign(data,patch),refreshOnline:()=>{}};
 data.p={id:project};data.form.file={path:'/fake/known.pdf'};return p;
}
test('uncertain exact submission reuses idempotency key, immutable original, and proof; ordinary POST never runs',async t=>{
 t.mock.method(http,'currentPostId',()=>17);t.mock.method(http,'sessionGeneration',()=>4);
 t.mock.method(http,'sessionGuard',()=>()=>true);global.wx={showToast:()=>{}};
 const calls=[];let uploads=0;
 t.mock.method(api,'uploadVoucher',async()=>{uploads++; return '9002';});
 t.mock.method(api.collections,'register',()=>assert.fail('ordinary POST not permitted'));
 t.mock.method(api.collections,'resubmit',async(id,original,body,key)=>{
  calls.push({id,original,body,key});if(calls.length===1)throw {code:503,message:'lost response'};
  return {declarationId:'9004',replacementDeclarationId:first,stageStatus:'PENDING_CONFIRMATION'};
 });
 const p=page();await Payments.submit(p,'declare',p.data.form);assert.equal(p.data.paymentUncertain,true);
 assert.equal(p.__paymentPending.returnedId,first);p.data.form.amount='55';
 await Payments.retry(p);assert.equal(p.__paymentPending,null);assert.equal(uploads,1);
 assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0].original,first);assert.equal(calls[0].body.amount,'100.00');
});
test('old server 404 is shown without falling back',async t=>{
 t.mock.method(http,'currentPostId',()=>17);t.mock.method(http,'sessionGeneration',()=>4);
 t.mock.method(http,'sessionGuard',()=>()=>true);global.wx={showToast:()=>{}};
 t.mock.method(api,'uploadVoucher',async()=> '9002');
 t.mock.method(api.collections,'register',()=>assert.fail('ordinary POST not permitted'));
 t.mock.method(api.collections,'resubmit',async()=>{throw {statusCode:404};});
 const p=page();await Payments.submit(p,'declare',p.data.form);
 assert.equal(p.__paymentPending,null);assert.deepEqual(p.data.actions,[]);assert.match(p.data.collectionResubmitNotice,/当前服务暂无法按原单/);
});
