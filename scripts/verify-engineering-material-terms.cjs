const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const {createRequire}=require('node:module');
const MaterialFlow=require('../miniprogram/pages/build/material-flow/entry');
function harness(hooks={}){
 const calls=[],filename=path.resolve(__dirname,'../miniprogram/utils/platform-engineering.js'),module={exports:{}},real=createRequire(filename);
 const storage=Object.create(null);
 global.wx={getStorageSync:k=>storage[k]||'',setStorageSync:(k,v)=>{storage[k]=v;},removeStorageSync:k=>{delete storage[k];},getSystemInfoSync:()=>({})};
 const http=real('../api/http');http.saveSession({token:'TEST-ONLY-session',postId:'original-finance',tenantId:'1'});
 // Stub models the existing uploadVoucher contract: same session/file reuses completed asset.
 const api={materials:{adjust:async(id,quantity,reason,key)=>{
  calls.push({id,quantity,reason,key});
  if(hooks.adjust)await hooks.adjust({id,quantity,reason,key,http});
  return {projectId:'91',plans:[{materialPlanId:'92',lines:[{materialId:id,quantity}]}]};
 },termsReceipt:async(id,body,key)=>{
  calls.push({lookup:true,id,body,key});return hooks.lookup?hooks.lookup({id,body,key,http}):{recorded:true,supplyId:id};
 },arrival:async(id,body,key)=>{calls.push({arrival:true,id,body,key});return{id};},terms:async(id,body,key)=>{calls.push({id,body,key});if(hooks.terms)await hooks.terms({id,body,key,http});return{id};}},uploadVoucher:async(p,type)=>{calls.push({upload:p,type});if(hooks.upload)await hooks.upload(http);return'9007199254740999';}};
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module,require:n=>n==='../api/franchise/engineering'?api:real(n),wx:{getStorageSync:()=>'',getSystemInfoSync:()=>({})}});
 return{P:module.exports,calls,http,storage};
}
function bundle(){return{detail:{id:'91',nodes:[]},collections:{stages:[],records:[]},settle:{},materials:{plans:[{materialPlanId:'92',arrival:'待到货',lines:[{materialId:'93',supplyId:'94',name:'TEST ONLY 水泥',quantity:10,remaining:10,paidCents:0,totalCents:0,termsLocked:false}]}]},followups:[]};}

test('正式材料计划逐行进入原材料流转，有权查看的原单才出现入口',()=>{
 const {P}=harness(),data=bundle(),ctx={view:'material',planId:'92',writeRole:true,userId:'71'};
 data.detail.managerUserId='71';
 const line=data.materials.plans[0].lines[0];
 const old=P.recordView(data,ctx);MaterialFlow.apply(old,data);assert.equal(old.plan.lines[0].flowUrl, '');
 Object.assign(line,{availableQuantity:'0.000',consumedQuantity:'1.250',movements:[],pendingReships:[]});
 const view=P.recordView(data,ctx);MaterialFlow.apply(view,data);
 assert.equal(view.plan.lines[0].flowUrl,'/pages/build/material-flow/index?project=91&plan=92&material=93');
 assert.ok(view.fields.some(f=>f.key==='batchExpected'));
 assert.ok(view.fields.some(f=>f.key==='quality'));
});

test('到货可按供应凭据分别填本批应到与实到，并提交明确的质检结论',async()=>{
 const {P,calls}=harness(),body={supplyId:'94',actual:'2.500',batchExpected:'3',quality:'不合格',transaction:'F-1',file:{path:'/tmp/proof.jpg'}};
 await P.perform('arrival','91',body,null,'batch-1',MaterialFlow.expected(body.batchExpected));
 const arrival=calls.find(x=>x.arrival);
 assert.equal(arrival.body.expected,3);assert.equal(arrival.body.actual,2.5);assert.equal(arrival.body.quality,'REJECTED');
 assert.throws(()=>MaterialFlow.expected('3.0001'),e=>/应到/.test(e.msg));
});
test('actual unpaid supply exposes procurement only to finance terms role, not engineer/read-only',()=>{
 const{P}=harness();assert.equal(P.recordView(bundle(),{view:'material',planId:'92',financeRole:true}).canTerms,true);
 assert.equal(P.recordView(bundle(),{view:'material',planId:'92',writeRole:true}).canTerms,false);
 assert.equal(P.recordView(bundle(),{view:'material',planId:'92'}).canTerms,false);
 assert.equal(P.recordView(bundle(),{view:'material',planId:'92',financeRole:true,termsRole:false}).canTerms,false);
 assert.equal(P.recordView(bundle(),{view:'material',planId:'92',termsRole:true}).canTerms,true);
 const b=bundle();b.materials.plans[0].lines[0].termsLocked=true;
 assert.equal(P.recordView(b,{view:'material',planId:'92',financeRole:true}).canTerms,false);
});
test('active payment locks procurement after net-zero refund; missing lock projection fails closed; voided payment explicitly unlocks',()=>{
 const{P}=harness(),b=bundle(),line=b.materials.plans[0].lines[0],ctx={view:'material',planId:'92',financeRole:true};
 line.paidCents=0;line.termsLocked=true;
 assert.equal(P.recordView(b,ctx).canTerms,false);assert.equal(P.recordView(b,ctx).form.lines[0].termsLocked,true);
 delete line.termsLocked;assert.equal(P.recordView(b,ctx).canTerms,false);assert.equal(P.recordView(b,ctx).form.lines[0].termsLocked,true);
 line.termsLocked='false';assert.equal(P.recordView(b,ctx).canTerms,false);
 line.termsLocked=false;assert.equal(P.recordView(b,ctx).canTerms,true);assert.equal(P.recordView(b,ctx).form.lines[0].termsLocked,false);
 line.cancelled=true;assert.equal(P.recordView(b,ctx).canTerms,false);
 line.cancelled=false;delete line.supplyId;assert.equal(P.recordView(b,ctx).canTerms,false);
});
test('real HTTP session switch after first line stops the old invocation before its second write',async()=>{
 const committed=new Map();let switchAfterFirst=true;
 const{P,calls}=harness({terms:async({id,body,key,http})=>{
  if(committed.has(key))assert.deepEqual(body,committed.get(key));else committed.set(key,body);
  if(id==='94'&&switchAfterFirst){switchAfterFirst=false;http.saveSession({postId:'different-finance'});}
 }});
 const f={lines:[{id:'93',supplyId:'94',supplier:'TEST ONLY',unitPrice:'2'},{id:'95',supplyId:'96',supplier:'TEST ONLY',unitPrice:'3'}],file:{path:'/real.pdf',name:'TEST.pdf'}};
 await assert.rejects(P.perform('material-terms','91',f,null,'stable'),e=>/身份已切换/.test(e.msg||e.message));
 assert.deepEqual(calls.filter(c=>c.id).map(c=>c.id),['94']);assert.equal(committed.size,1);
});
test('same live session network retry preserves each body/key and does not duplicate a previously successful payable',async()=>{
 const committed=new Map();let failSecond=true;
 const{P,calls}=harness({terms:async({id,body,key})=>{
  if(id==='96'&&failSecond){failSecond=false;throw Error('TEST ONLY network failure');}
  if(committed.has(key))assert.deepEqual(body,committed.get(key));else committed.set(key,body);
 }});
 const f={lines:[{supplyId:'94',supplier:'TEST',unitPrice:'2'},{supplyId:'96',supplier:'TEST',unitPrice:'3'}],file:{path:'/real.pdf',name:'TEST.pdf'}};
 await assert.rejects(P.perform('material-terms','91',f,null,'stable'),/network failure/);assert.equal(committed.size,1);
 await P.perform('material-terms','91',f,null,'stable');assert.equal(committed.size,2,'stubbed backend models two idempotent payable effects');
 const rows=calls.filter(c=>c.id);assert.deepEqual(rows.map(r=>r.key),['stable-s94','stable-s96','stable-s94','stable-s96']);assert.deepEqual(rows[0].body,rows[2].body);assert.deepEqual(rows[1].body,rows[3].body);
});
test('post changed during upload, even without a session-generation increment, prevents all terms writes',async()=>{
 const{P,calls}=harness({upload:async()=>{global.wx.setStorageSync('zs-api-post-v1','different-finance');}});
 await assert.rejects(P.perform('material-terms','91',{lines:[{supplyId:'94',supplier:'TEST',unitPrice:'2'}],file:{path:'/real.pdf',name:'TEST.pdf'}},null,'stable'),e=>/身份已切换/.test(e.msg||e.message));
 assert.equal(calls.filter(c=>c.id).length,0);
});
test('relogin during upload rejects the old invocation even when its post ID stays unchanged',async()=>{
 const{P,calls}=harness({upload:async http=>{http.saveSession({token:'TEST-ONLY-new-login',postId:'original-finance'});}}),f={lines:[{supplyId:'94',supplier:'TEST',unitPrice:'2'}],file:{path:'/real.pdf',name:'TEST.pdf'}};
 await assert.rejects(P.perform('material-terms','91',f,null,'stable'),e=>/身份已切换/.test(e.msg||e.message));
 assert.equal(calls.filter(c=>c.id).length,0);assert.equal(calls.filter(c=>c.upload).length,1);
});
test('money edits change command fingerprint; refreshed line statistics do not; row retry keys fit eighty chars',async()=>{
 const{P,calls}=harness(),f={lines:[{id:'93',supplyId:'94',supplier:'TEST ONLY',unitPrice:'2',freight:'0'}],file:{path:'/real.pdf',name:'TEST.pdf'}};
 const fp=P.idemFingerprint('material-terms',f);
 assert.equal(P.idemFingerprint('material-terms',{...f,lines:[{...f.lines[0],received:3,remaining:7}]}),fp);
 assert.notEqual(P.idemFingerprint('material-terms',{...f,lines:[{...f.lines[0],unitPrice:'3'}]}),fp);
 await P.perform('material-terms','91',f,null,'k'.repeat(80));await P.perform('material-terms','91',f,null,'k'.repeat(80));
 const terms=calls.filter(c=>c.id);assert.equal(terms[0].key.length,80);assert.equal(terms[1].key,terms[0].key);assert.deepEqual(terms[1].body,terms[0].body);
});
test('line inputs preserve actual supply IDs and locked money; finance receives real line terms and stable per-supply key',async()=>{
 const{P,calls}=harness(),v=P.recordView(bundle(),{view:'material',planId:'92',financeRole:true});
 assert.equal(v.form.lines[0].supplyId,'94');
 await P.perform('material-terms','91',{lines:[{id:'93',supplyId:'94',supplier:'TEST ONLY 供应商',unitPrice:'12.50',freight:'3',locked:false}],file:{path:'/real-temp.pdf',name:'TEST ONLY.pdf'}},null,'stable');
 const term=calls.find(c=>c.id);assert.equal(term.id,'94');assert.equal(term.body.unitPrice,12.5);assert.equal(term.body.freight,3);assert.match(term.body.basis,/9007199254740999/);assert.equal(term.key,'stable-s94');assert.equal(calls[0].type,'FIN_VOUCHER');
});
test('invalid later line or missing real evidence prevents every procurement write',async()=>{
 const{P,calls}=harness();await assert.rejects(P.perform('material-terms','91',{lines:[{supplyId:'1',supplier:'TEST',unitPrice:'1'},{supplyId:'2',supplier:'',unitPrice:'2'}],file:{path:'/temp.pdf',name:'TEST.pdf'}},null,'k'));assert.equal(calls.length,0);
 await assert.rejects(P.perform('material-terms','91',{lines:[{supplyId:'1',supplier:'TEST',unitPrice:'1'}]},null,'k'));assert.equal(calls.length,0);
});

test('arrival UI has one quantity source connected to the selected supply',()=>{
 const source=fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages/build/record/index.wxml'),'utf8');
 assert.equal(source.includes('placeholder="本次实际合格到货数量，无到货留空"'),false,'unused line actual must not compete with selected supply actual');
});
test('normal split deliveries send batch expected equal to actual and keep exact supply',async()=>{
 const{P,calls}=harness();
 for(const actual of ['4','6','1.001'])await P.perform('arrival','91',{supplyId:'94',actual,transaction:'TEST ONLY '+actual,file:{path:'/actual.png'},date:'2026-11-15'},null,'arrive-'+actual);
 const rows=calls.filter(c=>c.arrival);assert.equal(rows.length,3);
 assert.deepEqual(rows.map(r=>[r.id,r.body.expected,r.body.actual]),[['94',4,4],['94',6,6],['94',1.001,1.001]]);
 assert.ok(rows.every(r=>r.body.fileAssetId==='9007199254740999'));
});
test('invalid arrival quantities and missing actual evidence stop before upload or write',async()=>{
 for(const actual of ['',undefined,'abc','NaN','Infinity','0','-1','0.0001','1e3']){
  const{P,calls}=harness();await assert.rejects(P.perform('arrival','91',{supplyId:'94',actual,transaction:'TEST ONLY',file:{path:'/actual.png'}},null,'bad'),e=>/数量/.test(e.msg||e.message));assert.equal(calls.length,0);
 }
 for(const form of [{supplyId:'94',actual:'4',file:{path:'/actual.png'}},{supplyId:'94',actual:'4',transaction:'TEST ONLY'}]){
  const{P,calls}=harness();await assert.rejects(P.perform('arrival','91',form,null,'missing'));assert.equal(calls.length,0);
 }
});

test('材料到货只核对所选行剩余，超收在上传凭据前提示，已付款也可如实补齐',async()=>{
 const {P,calls}=harness(),data=bundle();
 data.detail.managerUserId='71';
 data.materials.plans[0].lines.push({materialId:'95',supplyId:'96',name:'钢材',unit:'吨',quantity:'30.125',received:'10.500',remaining:'19.625',termsLocked:true,paidCents:5000});
 const view=P.recordView(data,{view:'material',planId:'92',writeRole:true,userId:'71'});
 const form={...view.form,supplyId:'96',actual:'20',transaction:'cljh-222',file:{path:'/receipt.png'}};
 assert.equal(form.supplyOptions[1].limitText,'本次最多可收 19.625 吨');
 await assert.rejects(P.perform('arrival','91',form,null,'excess'),error=>error.msg.includes('19.625 吨'));
 assert.equal(calls.length,0);
 await P.perform('arrival','91',{...form,actual:'19.625'},null,'exact');
 assert.equal(calls.length,2);
 assert.equal(calls[1].id,'96');
 assert.equal(calls[1].body.actual,19.625);
});

test('到货提示优先显示服务端实际原因，旧服务的通用报错不能误报付款锁定',()=>{
 const {P}=harness();
 const msg='累计到货超过计划数量，剩余可收 3 袋';
 for(const detail of [{msg},{message:msg}])assert.equal(P.errorText({code:1115000004,...detail},'arrival'),msg);
 const old={code:1115000004,message:'材料操作不合法（调整越界或已付款锁定）'};
 assert.match(P.errorText(old,'arrival'),/可收|剩余/);
 assert.doesNotMatch(P.errorText(old,'arrival'),/付款/);
 assert.equal(P.errorText(old,'material-adjust'),old.message);
});

test('到货表单在实际数量旁提示所选材料当前上限',()=>{
 const fields=fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages/build/record/record-fields.wxml'),'utf8');
 assert.ok(fields.includes('form.supplyOptions[supplyIndex].limitText'));
});

test('待定价、部分定价和已取消的原计划分别展示，付款只关联有应付编号的材料行',()=>{
 const make=(lines,finance=true)=>{
  const data={plan:{id:'91',lines},materialFinanceVisible:finance,fields:[]};
  MaterialFlow.apply(data,{detail:{id:'9007199254740999'},materials:{plans:[]}});
  return data.plan;
 };
 const first={id:'1',supplyId:'101',termsMissing:['SUPPLIER','UNIT_PRICE','BASIS']};
 const second={id:'2',supplyId:'102',payableId:'9223372036854775807'};
 const unknown=make([first,{id:'3',cancelled:true}]);
 assert.equal(unknown.unpriced,1);assert.equal(unknown.hasPayables,false);
 assert.equal(unknown.lines[0].financeUrl,'');
 const partial=make([first,second]);
 assert.equal(partial.unpriced,1);assert.equal(partial.hasPayables,true);
 assert.equal(partial.lines[1].financeUrl,'/pages/admin/finance-desk/index?view=flows&tab=payables&homePayable=9223372036854775807&projectId=9007199254740999');
 assert.equal(make([second],false).lines[0].financeRoleVisible,false);
 const canceled=make([{...second,cancelled:true}]);
 assert.equal(canceled.unpriced,0);assert.equal(canceled.hasPayables,true);
});

test('单项供货的金额、状态与数量不混入同一计划的其他行，缺原始金额不借用全单合计',()=>{
 const lines=[{id:'1',supplyId:'101'},{id:'2',supplyId:'102',payableId:'55'}];
 const view=(id,source)=>{
   const data={plan:{id:'91',totalText:'¥ 900',lines},materialFinanceVisible:true,fields:[]};
   MaterialFlow.apply(data,{detail:{id:'5'},materials:{plans:[{materialPlanId:'91',lines:[source]}]}},id);
   return data.plan;
 };
 const priced=view('2',{materialId:'2',totalCents:30300,paidCents:10100,remainingCents:20200});
 assert.equal(priced.unpriced,0);assert.equal(priced.totalText,'¥ 303');assert.equal(priced.paidText,'¥ 101');
 assert.equal(priced.remainingText,'¥ 202');assert.equal(priced.lines.length,1);assert.equal(priced.singleLine,true);
 const pending=view('1',{materialId:'1'});assert.equal(pending.unpriced,1);assert.equal(pending.hasPayables,false);
 assert.equal(pending.totalText,'—');assert.equal(view('2',{materialId:'1',totalCents:15300}).totalText,'—');
});

test('B04 采购半填先报具体行，预填供应方或预计日未编辑时不强迫整批定价',async()=>{
 const {P,calls}=harness();
 const ok={id:'93',supplyId:'94',supplier:'实际供应方',unitPrice:'2'};
 for(const input of [{supplier:'未填单价'},{freight:'7'},{expectedArrivalDate:'2026-12-17'}]){
  await assert.rejects(P.perform('material-terms','91',{lines:[ok,{id:'95',supplyId:'96',...input}],file:{path:'/real.pdf'}},null,'key'),
   e=>/第2行/.test(e.msg||e.message));
 }
 assert.equal(calls.length,0);
 const b=bundle(),rows=b.materials.plans[0].lines;
 rows.push({...rows[0],materialId:'95',supplyId:'96',supplier:'原供应方',expectedArrivalDate:'2026-12-18'});
 const form=P.recordView(b,{view:'material',planId:'92',financeRole:true}).form;
 Object.assign(form.lines[0],ok);form.file={path:'/real.pdf'};
 await P.perform('material-terms','91',form,null,'one');
 assert.deepEqual(calls.filter(x=>x.id).map(x=>x.id),['94']);
});
test('B04 两行调整，A已办、B被退回：修正B仅补B；回执丢失只允许用原键补查',async()=>{
 const {P,calls}=harness({adjust:({quantity})=>{
  if(quantity===13)throw{code:1115000004,msg:'原单限制'};
  if(quantity===12&&calls.filter(r=>r.quantity===12).length===1)throw Error('network');
 }});
 const form={planId:'92',adjustReason:'现场复核',lines:[{id:'93',adjust:'11'},{id:'95',adjust:'13'}]};
 const journal=new Map();
 const run=key=>P.perform('material-adjust','91',form,null,key,null,journal);
 await assert.rejects(run('first'));
 assert.equal(journal.get('93')?.receipt?.projectId,'91');
 form.lines[1].adjust='12';await assert.rejects(run('second'));
 form.lines[1].adjust='14';await assert.rejects(run('third'),e=>/原|回执/.test(e.msg||e.message));
 form.lines[1].adjust='12';await run('fourth');
 assert.deepEqual(calls.map(row=>[row.id,row.quantity]),[['93',11],['95',13],['95',12],['95',12]]);
 assert.equal(calls[2].key,calls[3].key);assert.notEqual(calls[1].key,calls[2].key);
});
test('B04 数量整批校验、换岗终止旧批次',async()=>{
 const {P,calls}=harness({adjust:({http})=>http.saveSession({postId:'other'})});
 const form={adjustReason:'用量复核',lines:[{id:'93',adjust:'3'},{id:'95',adjust:'1.6666'}]};
 await assert.rejects(P.perform('material-adjust','91',form,null,'bad'),e=>/第2行/.test(e.msg||e.message));
 assert.equal(calls.length,0);form.lines[1].adjust='2';
 await assert.rejects(P.perform('material-adjust','91',form,null,'good'),e=>/身份已切换/.test(e.msg||e.message));
 assert.equal(calls.length,1);
});

test('B05 核价使用编辑时的数量和版本，刷新遇到数量变化只保留草稿不自动改价',async()=>{
 const {P,calls}=harness(),b=bundle(),line=b.materials.plans[0].lines[0],ctx={view:'material',planId:'92',financeRole:true};
 line.termsVersion='v10';
 const form=P.recordView(b,ctx).form;
 Object.assign(form.lines[0],{supplier:'供应方',unitPrice:'2'});form.file={path:'/real.pdf'};
 await P.perform('material-terms','91',form,null,'t1');
 assert.equal(calls[1].body.expectedQuantity,10);assert.equal(calls[1].body.termsVersion,'v10');
 Object.assign(line,{quantity:12,termsVersion:'v12'});
 const fresh=P.recordView(b,{...ctx,initialized:true,form}).form;
 assert.equal(fresh.lines[0].unitPrice,'2');
 await assert.rejects(P.perform('material-terms','91',fresh,null,'t2'),e=>/复核/.test(e.msg||e.message));
 assert.equal(calls.length,2);
});

test('B06 已为原批保留的到货不能再次按新批登记，补发和换货都可回到原单处理',()=>{
 const {P}=harness(),data=bundle(),ctx={view:'material',planId:'92',writeRole:true,userId:'71'};
 data.detail.managerUserId='71';
 const line=data.materials.plans[0].lines[0];
 Object.assign(line,{availableQuantity:7,consumedQuantity:0,remaining:3,ordinaryArrivalLimit:0,movements:[],
   pendingReships:[{id:'001',expectedQuantity:3,parentReceiptId:'99'}]});
 for(const qualityPending of [false,true]){
   if(qualityPending)Object.assign(line,{remaining:10,qualityPending,pendingReships:[],receipts:[{id:'98',quality:'REJECTED',qualified:false,actualQuantity:10}]});
   const view=P.recordView(data,ctx);MaterialFlow.apply(view,data);
   assert.ok(view.plan.lines[0].flowUrl);assert.equal(view.actions.some(a=>a.action==='arrival'),false);
 }
 Object.assign(line,{remaining:10,ordinaryArrivalLimit:3});
 assert.equal(Number(P.recordView(data,ctx).form.supplyOptions[0].remaining),3);
});

test('B04/05 采购已记账但回包丢失，刷新后只查原键和凭据，下一次主动核价使用独立版本',async()=>{
 let writes=0;
 const {P,calls}=harness({terms:()=>{if(++writes===1)throw Error('响应丢失');}});
 const b=bundle(),line=b.materials.plans[0].lines[0],ctx={view:'material',planId:'92',financeRole:true};
 line.termsVersion='v10';
 const form=P.recordView(b,ctx).form,journal=new Map();
 Object.assign(form.lines[0],{supplier:'供货方',unitPrice:'2'});form.file={path:'/original.pdf'};
 await assert.rejects(P.perform('material-terms','91',form,null,'first',null,journal));
 Object.assign(line,{quantity:12,termsVersion:'v12'});
 const fresh=P.recordView(b,{...ctx,initialized:true,form}).form;
 fresh.file={path:'/new.pdf'};fresh.lines[0].unitPrice='3';
 assert.equal(calls.length,2);
 const seen=await P.perform('material-terms','91',fresh,null,'updated',null,journal);
 assert.equal(seen.verifiedReceipt,true);
 assert.equal(calls.length,3);
 assert.equal(calls[2].lookup,true);assert.equal(calls[2].key,calls[1].key);
 assert.deepEqual(calls[2].body,calls[1].body);
 assert.equal(calls[2].body.termsVersion,'v10');
 assert.equal(calls[2].body.expectedQuantity,10);
 assert.equal(calls[2].body.unitPrice,2);
 assert.equal(journal.get('94').saved,true);
 fresh.lines[0].reviewQuantity=false;
 await P.perform('material-terms','91',fresh,null,'new-operation',null,new Map());
 assert.equal(writes,2);assert.notEqual(calls[4].key,calls[2].key);
 assert.equal(calls[4].body.termsVersion,'v12');assert.equal(calls[4].body.unitPrice,3);
});

test('B04/05 原键未命中或核对掉线均不自动补写应付',async()=>{
 let lookups=0;
 const {P,calls}=harness({terms:()=>{throw Error('网络中断');},lookup:({id})=>{
   if(++lookups===1)throw Error('核对掉线');
   return {recorded:false,supplyId:id};
 }});
 const form={planId:'92',file:{path:'/asset.pdf'},lines:[{id:'93',supplyId:'94',quantity:10,termsVersion:'v10',supplier:'甲',unitPrice:'5'}]};
 const journal=new Map(),run=()=>P.perform('material-terms','91',form,null,'same',null,journal);
 await assert.rejects(run);await assert.rejects(run);
 assert.equal(journal.get('94').unknown,true);
 await assert.rejects(run,e=>/未查到/.test(e.msg));
 assert.equal(journal.get('94').unknown,false);
 assert.equal(calls.filter(x=>x.id&&!x.lookup).length,1);
 assert.equal(calls.filter(x=>x.upload).length,1);
});

test('B04/05 真页面隐藏后丢回执，回来时已付款也可只读核对，不切给其他岗位',async()=>{
 let lose,loading,writes=0;
 const {P,calls,http}=harness({terms:()=>{writes++;return new Promise((_ok,reject)=>{lose=reject;});}});
 const b=bundle(),line=b.materials.plans[0].lines[0];
 Object.assign(b.detail,{companyId:'1',status:'IN_PROGRESS',closure:{}});
 Object.assign(line,{termsVersion:'v10'});
 const filename=path.resolve(__dirname,'../miniprogram/pages/build/record/index.js'),real=createRequire(filename);
 let page;
 const post=()=>({orgType:'store',roleCode:'finance',userId:'101',orgId:'1',postId:http.currentPostId()});
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{
  Page:s=>{page=s;},getApp:()=>({globalData:{}}),wx:{...global.wx,showToast(){},pageScrollTo(){}},
  require:n=>n.endsWith('/platform-engineering')?{...P,loadProject:async()=>b}
   :n.endsWith('/api/auth')?{currentApiPost:post}
   :n==='../payment-plan'?{read:async()=>undefined,apply(){}}
   :real(n)
 });
 page.setData=function(patch,cb){for(const [k,v] of Object.entries(patch)){
  let obj=this.data;const parts=k.replace(/\[(\d+)\]/g,'.$1').split('.');const leaf=parts.pop();
  for(const name of parts)obj=obj[name];
  obj[leaf]=v;
 }if(cb)cb();};
 page.refresh=function(){loading=this.refreshOnline();};
 page.id='91'; page.entry={planId:'92'};page.planId='92';page.data.view='material';
 page.onShow();await loading;
 assert.equal(page.data.canTerms,true,page.data.error);
 const form=page.data.form;
 Object.assign(form.lines[0],{supplier:'供货方',unitPrice:'2'});form.file={path:'/original.pdf'};
 const saving=page.performOnline('material-terms',form,null,{projectId:'91',objectId:page.data.writeObject});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(writes,1,page.data.error);
 page.onHide();lose(Error('响应丢失'));await saving;
 Object.assign(line,{termsVersion:'v12',termsLocked:true,paidCents:2000,totalCents:2000});
 page.onShow();await loading;
 assert.equal(page.data.canTerms,false,page.data.error);
 assert.equal(page.data.form.termsPending,true,'已锁价也要保留只读核对入口');
 await page.verifyTermsReceipt();
 assert.equal(page.data.form.termsPending,false);
 assert.equal(page.data.form.lines[0].termsResult,'已保存，不重复提交');
 assert.equal(calls.at(-1).lookup,true);assert.equal(calls.at(-1).key,calls[1].key);
 assert.equal(calls.at(-1).body.termsVersion,'v10');assert.equal(writes,1);
 http.saveSession({token:'TEST-ONLY-new',postId:'other-finance',tenantId:'1'});
 page.onShow();await loading;
 assert.notEqual(page.data.form.lines[0].termsResult,'已保存，不重复提交');
 assert.equal(!!page.data.form.termsPending,false);
});
