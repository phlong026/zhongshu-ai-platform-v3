const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../miniprogram/pages/admin/finance-desk/index.js'),'utf8');
const {render}=require('./role-page-runtime.cjs');
const reconcileTemplate=path.join(__dirname,'../miniprogram/pages/admin/finance-desk/month-reconciliation.wxml');
const controls=nodes=>nodes.flatMap(node=>[node,...controls(node.children)]).filter(node=>node.tag==='button');
const button=(p,label)=>controls(render(reconcileTemplate,p.data)).find(node=>text(node.children).trim()===label);
const tap=(p,label)=>{const node=button(p,label);assert(node,`缺少可见入口：${label}`);assert(!node.attrs.disabled,`入口被禁用：${label}`);return p[node.attrs.bindtap]();};
const text=nodes=>nodes.map(n=>(n.text||'')+text(n.children)).join('');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
function facts(overrides={}){return{grossReceiptsCents:100000,grossReceiptsCount:1,clientRefundsCents:0,clientRefundsCount:0,netReceivedCents:100000,companyPaidCents:20000,companyPaidCount:1,companyReturnedCents:0,companyReturnedCount:0,netCompanyPaidCents:20000,netCents:80000,employeeAdvanceCents:30000,employeeAdvanceCount:1,employeeReturnedCents:0,employeeReturnedCount:0,sourceSignature:'v1',...overrides};}
function harness({strictDate=false,orgId='81549321'}={}){
 let page,session=1,post={roleCode:'finance',orgType:'store',orgName:'测试门店',orgId,postId:'post-1'},sequence=0;
 const calls={reads:[],writes:[],routes:[],toasts:[],files:[],shared:[],saved:[],cleared:[]};
 const state={read:async period=>({period,current:facts(),confirmed:null,needsReview:false}),write:async(period,key,signature)=>({...facts(),period,sourceSignature:signature,byName:'财务甲',updateTime:'2026-11-23T03:00:00Z'})};
 const http={token:()=>true,currentUserId:()=> 'user-1',tenantId:()=> '68015551',currentPostId:()=>post.postId,sessionGeneration:()=>session,requestGuard:()=>{const old=session;return()=>old===session;}};
 const scopeModule={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/utils/api-scope.js'),'utf8'),{module:scopeModule,require:n=>n.endsWith('/http')?http:{currentApiPost:()=>post}});
 const scope=scopeModule.exports;
 const files=new Map();
 const wx={showToast:options=>calls.toasts.push(options.title),pageScrollTo:o=>o.complete?.(),env:{USER_DATA_PATH:'/test'},getDeviceInfo:()=>({platform:'ios'}),
  getFileSystemManager:()=>({
   writeFileSync(file,data,encoding){
    if(state.fileError)throw new Error('磁盘已满');
    files.set(file,Buffer.from(data,encoding));calls.files.push(file);
   },
   unlinkSync(file){files.delete(file);calls.cleared.push(file);}
  }),
  shareFileMessage(o){calls.shared.push({filePath:o.filePath,fileName:o.fileName,bytes:files.get(o.filePath),parameters:Object.keys(o)});if(state.share)return state.share(o);o.success();},
  saveFileToDisk(o){calls.saved.push({filePath:o.filePath,bytes:files.get(o.filePath)});o.success();}
 };
 vm.runInNewContext(source,{Page:definition=>{page=definition;},require(request){
  if(request.endsWith('/page-navigation'))return {open:url=>calls.routes.push(url)};
  if(request.endsWith('/finance-workbench-view'))return require('../miniprogram/utils/finance-workbench-view');
  if(request.endsWith('/finance-desk'))return {url:()=>''};
  if(request.endsWith('/access'))return {context:()=>({})};
  if(request.endsWith('/auth'))return {currentApiPost:()=>post};
  if(request.endsWith('/api/finance'))return {idemKey:()=>`test-${++sequence}`};
  if(request.endsWith('/api/http'))return http;
  if(request.endsWith('/api-scope'))return scope;
  if(request.endsWith('/profile/profile-page'))return()=>({onHide(){},onUnload(){}});
  if(request.endsWith('/finance-keyboard'))return{stop(){}};
  if(request.endsWith('/platform-todos-page'))return require('../miniprogram/utils/platform-todos-page');
  if(request.endsWith('/work-reports-page'))return{init(){},invalidate(){},load(){return Promise.resolve();}};
  if(request==='./month-reconciliation-export')return require('../miniprogram/pages/admin/finance-desk/month-reconciliation-export');
 if(request.endsWith('/platform-finance'))return {errorMessage:error=>error.message||'读取失败'};
  if(request.endsWith('/franchise/performance'))return {operating:{reconciliation:period=>{calls.reads.push(period);return state.read(period);},reconcile:(...args)=>{calls.writes.push(args);return state.write(...args);}}};
  if(request.endsWith('/view-container'))return {routeValue:value=>value||''};
  return {};
 },wx,console,Date:strictDate?class extends Date{static parse(value){return /\.\d{4,}/.test(value)?NaN:Date.parse(value);}}:Date,Promise,setInterval,clearInterval});
 page.data={...page.data,view:'flows',flowTab:'reconcile',selectedMonth:'2026-11',platformApiMode:true,journeyEnabled:true};
 page.setData=patch=>{for(const[key,value]of Object.entries(patch)){const keys=key.split('.');let target=page.data;for(const part of keys.slice(0,-1))target=target[part]||(target[part]={});target[keys.at(-1)]=value;}};
 page.syncFinanceIdentity(scope());page.setData({journeyEnabled:true});
 return{page,calls,state,files,wx,changePost(patch){post={...post,...patch};},switchIdentity(){session++;post={...post,postId:'post-2'};page.syncFinanceIdentity(scope());}};
}

test('a monthly task opens just its confirmed month, never the dashboard filter', async()=>{
 const h=harness(), to=url=>h.page.go({currentTarget:{dataset:{url}}});
 const base='/pages/admin/finance-desk/index?view=flows&tab=reconcile',target=base+'&month=2025-11';
 h.page.setData({selectedMonth:'2026-12'});
 to(target);
 assert.deepEqual(h.calls.routes,[target]);
 const options=Object.fromEntries(new URL(h.calls.routes[0],'https://app.test').searchParams);
 h.page.onLoad(options); await h.page.loadMonthClosing();
 assert.deepEqual(h.calls.reads,['2025-11']);
 h.page.setData({selectedMonth:'2026-12'});
 to(base);
 assert.equal(h.calls.routes.at(-1),base+'&month=2026-12');
 to('/pages/admin/finance-desk/index?view=projects');assert.equal(h.calls.routes.at(-1),'/pages/admin/finance-desk/index?view=projects');
 for(const suffix of ['&month=2025-13','&month=','&month=2025-11&month=2026-12'])to(base+suffix);
 assert.equal(h.calls.routes.length,3,'malformed or ambiguous month cannot silently open a different reconciliation');
 h.page.setData({projectLedgerReadOnly:true});to(target);
 assert.equal(h.calls.routes.length,3);
});

test('company cash and employee advances are shown with matching counts; confirmation stays readable after reopening',async()=>{
 const h=harness();await h.page.loadMonthClosing();
 const rows=h.page.data.monthClosing.currentRows;
 assert.equal(rows.find(row=>row.label==='公司实付（含报销）').value,'200.00');
 assert.equal(rows.find(row=>row.label==='公司实付（含报销）').count,1);
 assert.equal(rows.find(row=>row.label==='员工垫付').value,'300.00');
 let saved;
 h.state.write=async(period,key,signature)=>(saved={...facts(),period,sourceSignature:signature,byName:'财务甲',updateTime:'2026-11-23T03:00:00Z'});
 h.state.read=async period=>({period,current:facts(),confirmed:saved||null,needsReview:false});
 await h.page.reconcileBook();await tick();
 assert.equal(h.calls.writes.length,1);assert.deepEqual(h.calls.writes[0],['2026-11','test-1','v1']);
 assert.equal(h.page.data.monthClosing.confirmed.byName,'财务甲');
 assert.equal(h.page.data.monthClosing.confirmedAt,'2026-11-23 11:00');
 const reopened=harness();reopened.state.read=h.state.read;await reopened.page.loadMonthClosing();
 assert.equal(reopened.page.data.monthClosing.confirmedRows.find(row=>row.label==='公司实付（含报销）').value,'200.00');
 await reopened.page.reconcileBook();assert.equal(reopened.calls.writes.length,0,'unchanged confirmed cash does not create a second confirmation');
});

test('monthly employee refunds are a subset of cash out, not a second deduction',async()=>{
 const h=harness(),base=facts({employeeRecoveryCents:50000,employeeRecoveryCount:1,clientRefundsCents:10000,clientRefundsCount:1});
 h.state.read=async period=>({period,current:{...base,employeeRecoveryRefundCents:10000,employeeRecoveryRefundCount:1,employeeNetRecoveryCents:40000},confirmed:base,needsReview:true});
 await h.page.loadMonthClosing();
 const closing=h.page.data.monthClosing;
 assert.equal(closing.currentRows.find(r=>r.label==='其中：员工归还退款').value,'100.00');
 assert.equal(closing.currentRows.find(r=>r.label==='当月员工净归还').value,'400.00');
 assert(!closing.confirmedRows.some(r=>r.label==='当月员工净归还'));
});
test('employee reimbursement recovery is shown as part of receipts without backfilling prior confirmations',async()=>{
 const h=harness(),base=facts({grossReceiptsCents:1020000,grossReceiptsCount:2,netReceivedCents:1020000,netCents:1000000});
 const detailed={...base,employeeRecoveryCents:20000,employeeRecoveryCount:1};
 let saved=base;
 h.state.read=async period=>({period,current:detailed,confirmed:saved,needsReview:false});
 await h.page.loadMonthClosing();
 const label='其中：员工归还多领报销',closing=h.page.data.monthClosing;
 assert.equal(closing.currentRows[0].label,'已登记收款');
 assert.equal(closing.currentRows[0].value,'10,200.00');
 assert.equal(closing.currentRows[0].count,2);
 assert.equal(closing.currentRows[1].label,label);
 assert.equal(closing.currentRows[1].value,'200.00');
 assert.equal(closing.currentRows[1].count,1);
 assert(!closing.confirmedRows.some(row=>row.label===label));
 const template=path.join(__dirname,'../miniprogram/pages/admin/finance-desk/month-reconciliation.wxml');
 let html=text(render(template,h.page.data));
 assert(html.includes(label+' · 1笔')&&html.includes('¥200.00'));
 assert.equal(html.split(label).length-1,1);
 saved=detailed;await h.page.loadMonthClosing();
 html=text(render(template,h.page.data));
 assert.equal(html.split(label).length-1,2);
 assert.equal(h.calls.writes.length,0);
});

test('later postings show new totals and a review marker without replacing the original confirmation',async()=>{
 const h=harness(),saved={...facts(),period:'2026-11',byName:'财务甲',updateTime:'2026-11-23T03:00:00Z'};
 h.state.read=async period=>({period,current:facts({companyPaidCents:40000,companyPaidCount:2,netCents:60000,sourceSignature:'v2'}),confirmed:saved,needsReview:true});
 await h.page.loadMonthClosing();
 assert.equal(h.page.data.monthClosing.needsReview,true);
 assert.equal(h.page.data.monthClosing.currentRows.find(row=>row.label==='公司实付（含报销）').value,'400.00');
 assert.equal(h.page.data.monthClosing.confirmedRows.find(row=>row.label==='公司实付（含报销）').value,'200.00');
 h.state.read=async()=>{throw new Error('读取超时');};await h.page.loadMonthClosing();
 assert.equal(h.page.data.monthClosing.status,'degraded');assert.equal(h.page.data.monthClosing.confirmed.byName,'财务甲');
 await h.page.reconcileBook();assert.equal(h.calls.writes.length,0);
});

test('failed reads block confirmation and retry the selected month without inventing zero amounts',async()=>{
 const h=harness();h.page.data.selectedMonth='2026-10';h.state.read=async()=>{throw new Error('网络断开');};
 await h.page.loadMonthClosing();await h.page.reconcileBook();
 assert.equal(h.calls.writes.length,0);assert.equal(h.page.data.monthClosing.status,'degraded');
 h.state.read=async period=>({period,current:facts(),confirmed:null,needsReview:false});
 await h.page.retryMonthClosing();assert.deepEqual(h.calls.reads,['2026-10','2026-10']);
 assert.equal(h.page.data.monthClosing.status,'ready');
});

test('uncertain confirmation retries the same reviewed signature and idempotency key',async()=>{
 const h=harness();await h.page.loadMonthClosing();
 h.state.write=async()=>{throw new Error('回执超时');};
 await h.page.reconcileBook();await h.page.reconcileBook();
 assert.equal(h.calls.writes.length,2);assert.deepEqual(h.calls.writes[0],h.calls.writes[1]);
 assert.equal(h.page.data.monthClosing.current.sourceSignature,'v1');
 assert.equal(h.page.data.busy,false);
});

test('month changes, account changes and disposed pages reject late read results',async()=>{
 const h=harness(),a=deferred(),b=deferred();h.state.read=period=>period==='2026-10'?a.promise:b.promise;
 h.page.data.selectedMonth='2026-10';const old=h.page.loadMonthClosing();
 h.page.data.selectedMonth='2026-11';const next=h.page.loadMonthClosing();await tick();
 b.resolve({period:'2026-11',current:facts(),confirmed:null});await next;
 a.resolve({period:'2026-10',current:facts({sourceSignature:'older'}),confirmed:null});await old;
 assert.equal(h.page.data.monthClosing.period,'2026-11');
 const account=deferred();h.state.read=()=>account.promise;const pending=h.page.loadMonthClosing();await tick();h.switchIdentity();
 account.resolve({period:'2026-11',current:facts(),confirmed:null});await pending;
 assert.equal(h.page.data.monthClosing,null);
 const closed=deferred();h.state.read=()=>closed.promise;const beforeClose=h.page.loadMonthClosing();await tick();h.page.__disposed=true;
 closed.resolve({period:'2026-11',current:facts(),confirmed:null});await beforeClose;assert.equal(h.page.data.monthClosing.status,'loading');
});

test('confirmation completed after switching identity cannot overwrite the new page or release its busy owner',async()=>{
 const h=harness(),write=deferred();await h.page.loadMonthClosing();h.state.write=()=>write.promise;
 const pending=h.page.reconcileBook();h.switchIdentity();const newer=h.page.beginFinanceBusy();
 write.resolve({...facts(),period:'2026-11',byName:'旧财务'});await pending;
 assert.equal(h.page.data.monthClosing,null);assert.equal(h.page.ownsFinanceBusy(newer),true);assert.equal(h.calls.toasts.length,0);
});

test('preview conflict refreshes current facts and asks for another explicit confirmation',async()=>{
 const h=harness();await h.page.loadMonthClosing();h.state.write=async()=>{throw{code:1116000001,message:'账有变化，请刷新核对后再确认'};};
 h.state.read=async period=>({period,current:facts({sourceSignature:'v2'}),confirmed:null,needsReview:false});
 await h.page.reconcileBook();await tick();
 assert.equal(h.calls.writes.length,1);assert.equal(h.page.data.monthClosing.current.sourceSignature,'v2');
 assert.equal(h.page.__reconcileRequest,null);
});

test('legacy confirmation amounts are not presented as new detailed company cash counts',async()=>{
 const h=harness();h.state.read=async period=>({period,current:facts(),confirmed:{period,legacy:true,incomeCents:100000,paidCents:20000,netCents:80000,receiptCount:1,paymentCount:2,byName:'原财务',updateTime:'2026-11-22T03:00:00Z'},needsReview:true});
 await h.page.loadMonthClosing();assert.equal(h.page.data.monthClosing.confirmedRows[1].label,'原确认净流出');
 assert.equal(h.page.data.monthClosing.confirmedRows[1].count,2);assert.equal(h.page.data.monthClosing.needsReview,true);
});

for(const newerConfirmation of [false,true])test(`late confirmation cannot overwrite a newer read or its review state (${newerConfirmation?'new confirmation':'new cash'})`,async()=>{
 const h=harness(),write=deferred();await h.page.loadMonthClosing();h.state.write=()=>write.promise;
 const pending=h.page.reconcileBook();
 const original={...facts(),period:'2026-11',byName:'财务甲',updateTime:'2026-11-23T03:00:00Z'};
 const newer={...facts({sourceSignature:'v2',netCents:60000}),period:'2026-11',byName:'财务乙',updateTime:'2026-11-23T04:00:00Z'};
 h.state.read=async period=>({period,current:facts({sourceSignature:'v2',netCents:60000}),confirmed:newerConfirmation?newer:original,needsReview:!newerConfirmation});
 await h.page.loadMonthClosing();
 h.state.read=async()=>{throw new Error('刷新超时');};
 write.resolve(original);await pending;await tick();
 assert.equal(h.page.data.monthClosing.status,'degraded');
 assert.equal(h.page.data.monthClosing.needsReview,!newerConfirmation);
 assert.equal(h.page.data.monthClosing.confirmed.byName,newerConfirmation?'财务乙':'财务甲');
 assert.equal(h.page.data.monthClosing.confirmed.sourceSignature,newerConfirmation?'v2':'v1');
});

test('an in-flight refresh cannot hide the newly confirmed receipt behind an older retained confirmation',async()=>{
 const h=harness(),write=deferred(),read=deferred();
 const old={...facts({sourceSignature:'v0'}),period:'2026-11',byName:'旧财务',updateTime:'2026-11-22T03:00:00Z'};
 h.state.read=async period=>({period,current:facts(),confirmed:old,needsReview:true});await h.page.loadMonthClosing();
 h.state.write=()=>write.promise;const pending=h.page.reconcileBook();
 h.state.read=()=>read.promise;const refresh=h.page.loadMonthClosing();await tick();
 h.state.read=async()=>{throw new Error('刷新超时');};
 write.resolve({...facts(),period:'2026-11',byName:'本次财务',updateTime:'2026-11-23T03:00:00Z'});await pending;await tick();
 assert.equal(h.page.data.monthClosing.status,'degraded');assert.equal(h.page.data.monthClosing.confirmed.sourceSignature,'v1');
 assert.equal(h.page.data.monthClosing.confirmed.byName,'本次财务');assert.equal(h.page.data.monthClosing.needsReview,false);
 read.resolve({period:'2026-11',current:facts(),confirmed:old,needsReview:true});await refresh;
 assert.equal(h.page.data.monthClosing.confirmed.byName,'本次财务');
});

test('server confirmation order keeps microseconds even on engines accepting only three ISO fraction digits',async()=>{
 const h=harness({strictDate:true}),write=deferred();await h.page.loadMonthClosing();h.state.write=()=>write.promise;const pending=h.page.reconcileBook();
 h.state.read=async period=>({period,current:facts({sourceSignature:'v2'}),confirmed:{...facts({sourceSignature:'v2'}),period,byName:'较新财务',updateTime:'2026-11-23T03:00:00.123900Z'},needsReview:false});
 await h.page.loadMonthClosing();h.state.read=async()=>{throw new Error('刷新超时');};
 write.resolve({...facts(),period:'2026-11',byName:'较旧财务',updateTime:'2026-11-23T03:00:00.123100Z'});await pending;await tick();
 assert.equal(h.page.data.monthClosing.confirmed.byName,'较新财务');assert.equal(h.page.data.monthClosing.needsReview,false);
});


test('month closing keeps confirmed and current amounts mounted through a coalesced refresh and ordinary read failure',async()=>{
 const h=harness(),saved={...facts(),period:'2026-11',byName:'财务甲',updateTime:'2026-11-23T03:00:00Z'};
 h.state.read=async period=>({period,current:facts(),confirmed:saved,needsReview:true});await h.page.loadMonthClosing();
 const before=JSON.stringify([h.page.data.monthClosing.currentRows,h.page.data.monthClosing.confirmedRows]),pending=deferred();h.state.read=()=>pending.promise;
 const first=h.page.loadMonthClosing(),second=h.page.loadMonthClosing();await tick();assert.equal(h.calls.reads.length,2,'same query shares its pending month read');
 const html=text(render(path.join(__dirname,'../miniprogram/pages/admin/finance-desk/month-reconciliation.wxml'),h.page.data));
 assert(html.includes('员工垫付')&&html.includes('¥300.00'));assert(html.includes('更新中'));assert.equal(h.page.data.monthClosing.status,'loading');await h.page.reconcileBook();assert.equal(h.calls.writes.length,0);
 pending.reject({status:500,message:'offline'});await Promise.all([first,second]);assert.equal(JSON.stringify([h.page.data.monthClosing.currentRows,h.page.data.monthClosing.confirmedRows]),before);
 assert(text(render(path.join(__dirname,'../miniprogram/pages/admin/finance-desk/month-reconciliation.wxml'),h.page.data)).includes('更新失败'));await h.page.reconcileBook();assert.equal(h.calls.writes.length,0);
});
test('month closing clears both snapshots for each explicit denial representation',async()=>{
 for(const error of [{code:401},{code:403},{status:401},{status:403},{statusCode:401},{statusCode:403},{code:1103000002},{postInvalid:true}]){
  const h=harness();h.state.read=async period=>({period,current:facts(),confirmed:{...facts(),byName:'财务甲'},needsReview:true});await h.page.loadMonthClosing();
  h.state.read=async()=>{throw error;};await h.page.loadMonthClosing();const result=h.page.data.monthClosing;
  assert(!result.current&&!result.confirmed,error);assert.equal((result.currentRows||[]).length,0);assert.equal((result.confirmedRows||[]).length,0);assert.equal(h.page.data.platformRegister,null);
 }
});
test('a same-post permission change invalidates existing and late month amounts without a new onShow',async()=>{
 for(const change of [{roleCode:'finance-lead'},{orgType:'headquarters'},{permissions:['changed:scope']}]){
  const h=harness();await h.page.loadMonthClosing();const pending=deferred();h.state.read=()=>pending.promise;const read=h.page.loadMonthClosing();await tick();h.changePost(change);
  pending.resolve({period:'2026-11',current:facts({sourceSignature:'old-scope'}),confirmed:null});await read;assert.equal(h.page.data.monthClosing,null);
 }
});
test('returning after hide starts a new month read and rejects an older denial',async()=>{
 const h=harness();await h.page.loadMonthClosing();const old=deferred(),next=deferred();h.state.read=()=>old.promise;const first=h.page.loadMonthClosing();await tick();h.page.onHide();h.page.__financeHidden=false;
 h.state.read=()=>next.promise;const second=h.page.loadMonthClosing();await tick();assert.equal(h.calls.reads.length,3);
 next.resolve({period:'2026-11',current:facts({sourceSignature:'new'}),confirmed:null});await second;old.reject({statusCode:403});await first;assert.equal(h.page.data.monthClosing.current.sourceSignature,'new');
});

test('month closing never treats an unread or mismatched pending-funds count as confirmed',async()=>{
 const h=harness();await h.page.loadMonthClosing();
 const template=path.join(__dirname,'../miniprogram/pages/admin/finance-desk/month-reconciliation.wxml');
 const display=(reconciliation,financeRefreshing=false)=>text(render(template,{...h.page.data,reconciliation,financeRefreshing}));
 const stale={status:'ready',month:'2026-10',abnormalCount:5};
 const loading=display(stale,true);
 assert(!loading.includes('5笔资金待关联'));
 assert(loading.includes('正在核对待关联资金'));
 assert(loading.includes('仅确认已入账收支'));
 const failed=display({status:'ready',month:'2026-11',abnormalCount:5,message:'读取失败'});
 assert(!failed.includes('5笔资金待关联'));
 assert(failed.includes('待关联资金尚未核对'));
 const ready=display({status:'ready',month:'2026-11',abnormalCount:2});
 assert(ready.includes('全公司还有 2 笔资金待关联'));
 assert(!ready.includes('还没核对'));
 const zero=display({status:'ready',month:'2026-11',abnormalCount:0});
 assert(!zero.includes('还没核对'));
});


test('同月同名两家授权门店的导出标识可核对，手机和桌面文件可区分、不暴露内部标识',async()=>{
 const names=[];
 for(const orgId of ['81549321','81549322']){
  const h=harness({orgId});
  h.state.read=async period=>({period,current:facts({
    grossReceiptsCents:3200,companyPaidCents:12000,netReceivedCents:3200,netCompanyPaidCents:12000,netCents:-8800,
    internalTransferCents:1000000,sourceSignature:'secret-proof'
  })});
  await h.page.loadMonthClosing();await tap(h.page,'导出表格');
  const file=h.calls.shared[0];names.push(file.fileName);
  const label=file.fileName.match(/2026-11-([0-9A-F]{12})\.csv$/)?.[1];
  assert.ok(label,'同月缺少门店导出标识');
  assert(text(render(reconcileTemplate,h.page.data)).includes(label));
  const csv=file.bytes.toString('utf8');
  assert(csv.includes(label));assert(csv.includes('"收支结余",-88.00,'));
  for(const forbidden of ['10000.00','测试门店',orgId,'68015551','post-1','user-1','secret-proof'])assert(!(csv+file.fileName).includes(forbidden));
  h.wx.getDeviceInfo=()=>({platform:'windows'});
  await tap(h.page,'导出表格');assert(h.calls.saved[0].filePath.includes(label));
  assert.deepEqual(h.calls.saved[0].bytes,file.bytes);assert.equal(h.calls.writes.length,0);
 }
 assert.notEqual(names[0],names[1]);
});

test('无法核实当前门店时只拦导出，不向表格补猜测的门店名或编号',async()=>{
 const h=harness({orgId:null});
 await h.page.loadMonthClosing();assert.equal(h.page.data.monthClosing.status,'ready');
 await h.page.exportMonthClosing();
 assert.equal(h.calls.shared.length,0);assert.equal(h.calls.files.length,0);assert.equal(h.calls.writes.length,0);
 assert(h.calls.toasts.some(t=>t.includes('门店')));
});

test('store month close keeps its confirmation button and exports only the freshly read summary with all original rows',async()=>{
 const h=harness(),current=facts({grossReceiptsCents:125050,grossReceiptsCount:2,employeeRecoveryCents:25000,employeeRecoveryCount:1,clientRefundsCents:35020,
    clientRefundsCount:2,employeeRecoveryRefundCents:5000,employeeRecoveryRefundCount:1,employeeNetRecoveryCents:20000,netReceivedCents:90030,
    companyPaidCents:95540,companyReturnedCents:1080,companyReturnedCount:1,netCompanyPaidCents:94460,netCents:-4430,employeeReturnedCents:3500,
    employeeReturnedCount:1,privateDetail:'测试电话-12345',sourceSignature:'verified-snapshot'});
 h.state.read=async period=>({period,current,confirmed:{...facts(),byName:'测试确认人',byUserId:'test-user'},needsReview:true});
 await h.page.loadMonthClosing();
 assert(!button(h.page,'在电脑端核对'));
 assert(button(h.page,'复核已入账收支'));
 await tap(h.page,'导出表格');
 assert.deepEqual(h.calls.reads,['2026-11','2026-11'],'only reread the requested month');
 assert.equal(h.calls.writes.length,0,'export must not send a reconciliation command');
 const {bytes,fileName,parameters}=h.calls.shared[0];
 assert.match(fileName,/^月末对账-2026-11-[0-9A-F]{12}\.csv$/);
 assert.deepEqual(parameters.sort(),['fail','fileName','filePath','success'],'native selector does not contain recipients');
 assert.deepEqual([...bytes.subarray(0,3)],[239,187,191],'Excel-compatible UTF-8 BOM');
 const csv=bytes.toString('utf8');
 assert(csv.includes('导出不代表确认对账'));
 assert(csv.includes('2026-11')&&csv.includes('当前门店'));
 const rows=csv.trimEnd().split('\r\n').slice(5);
 assert.deepEqual(rows,[
   '"已登记收款",1250.50,2','"其中：员工归还多领报销",250.00,1','"退款流出",350.20,2','"其中：员工归还退款",50.00,1',
   '"当月员工净归还",200.00,','"净实收",900.30,','"公司实付（含报销）",955.40,1','"支出退回公司",10.80,1','"公司净支出",944.60,',
   '"收支结余",-44.30,','"员工垫付",300.00,1','"垫付退回员工",35.00,1'
 ]);
 for(const omitted of ['测试门店','测试确认人','test-user','支付凭证','verified-snapshot','测试电话-12345','待关联资金'])assert(!csv.includes(omitted),omitted);
 assert.equal(h.files.size,0,'remove the file after the native handoff');
 assert(!h.page.data.monthClosingExportBusy);
 assert.equal(h.page.data.monthClosing.confirmed.byName,'测试确认人');
});

test('clicking confirmation still sends only its existing signed command and never exports',async()=>{
 const h=harness();await h.page.loadMonthClosing();
 await tap(h.page,'仅确认已入账收支');await tick();
 assert.deepEqual(h.calls.writes,[['2026-11','test-1','v1']]);
 assert.equal(h.calls.shared.length,0);assert.equal(h.calls.files.length,0);
});

test('spreadsheet has literal escaped text and exact signed cents rather than rounded or calculated values',()=>{
 const output=require('../miniprogram/pages/admin/finance-desk/month-reconciliation-export');
 const csv=output.csv('2026-01',[
  {label:'测试,含"引号"\n第二行',amountCents:0,count:0},
  {label:' =1+1',amountCents:-Number.MAX_SAFE_INTEGER},
  {label:'正常',amountCents:100001,count:1}
 ]);
 assert(csv.includes('"测试,含""引号""\n第二行",0.00,0'));
 assert(csv.includes("\"' =1+1\",-90071992547409.91,"));
 assert(csv.includes('"正常",1000.01,1'));
 for(const bad of [undefined,null,NaN,'10',Number.MAX_SAFE_INTEGER+1])assert.throws(()=>output.csv('2026-01',[{label:'测试',amountCents:bad}]),/不完整/);
 assert.throws(()=>output.csv('2026-13',[{label:'测试',amountCents:0}]),/不完整/);
});

test('an unverified amount is never shown as zero, exported, or confirmed',async()=>{
 const h=harness();
 h.state.read=async period=>({period,current:facts({grossReceiptsCents:undefined}),confirmed:null});
 await h.page.loadMonthClosing();
 assert.equal(h.page.data.monthClosing.status,'degraded');
 assert(!text(render(reconcileTemplate,h.page.data)).includes('¥0.00'));
 assert(button(h.page,'导出表格').attrs.disabled&&button(h.page,'仅确认已入账收支').attrs.disabled);
 await h.page.exportMonthClosing();await h.page.reconcileBook();
 assert.equal(h.calls.files.length,0);assert.equal(h.calls.writes.length,0);
});

for(const changedSignature of [false,true])test(`new finance facts require deliberate re-export (signature changed: ${changedSignature})`,async()=>{
 const h=harness();
 await h.page.loadMonthClosing();
 h.state.read=async period=>({period,current:facts({employeeRecoveryCents:20000,employeeRecoveryCount:1,sourceSignature:changedSignature?'new-v2':'v1'})});
 await tap(h.page,'导出表格');
 assert.equal(h.calls.shared.length,0);assert.equal(h.calls.files.length,0);
 assert(h.calls.toasts.some(value=>value.includes('核对后重新导出')));
 assert(h.page.data.monthClosing.currentRows.some(row=>row.label==='其中：员工归还多领报销'));
 await tap(h.page,'导出表格');
 assert(h.calls.shared[0].bytes.toString('utf8').includes('其中：员工归还多领报销'));
});

test('duplicate taps share one attempt; weak-network failure blocks the retained figures and can retry a new read',async()=>{
 const h=harness();await h.page.loadMonthClosing();const pending=deferred();h.state.read=()=>pending.promise;
 const first=tap(h.page,'导出表格');await tick();
 await h.page.exportMonthClosing();await h.page.reconcileBook();
 assert.equal(h.calls.reads.length,2);assert.equal(h.calls.writes.length,0);
 pending.reject({status:500,message:'网络超时'});await first;
 assert.equal(h.calls.files.length,0);assert.equal(h.page.data.monthClosing.status,'degraded');
 assert(button(h.page,'导出表格').attrs.disabled);
 h.state.read=async period=>({period,current:facts()});
 await h.page.retryMonthClosing();await tap(h.page,'导出表格');
 assert.equal(h.calls.shared.length,1);
});

test('an authorization rejection clears the prior month and cannot export a new or retained file',async()=>{
 const h=harness();await h.page.loadMonthClosing();h.state.read=async()=>{throw{statusCode:403,message:'岗位无权读取'};};
 await tap(h.page,'导出表格');
 assert.equal(h.page.data.monthClosing.status,'degraded');
 assert.deepEqual(Array.from(h.page.data.monthClosing.currentRows),[]);
 assert.equal(h.calls.files.length,0);assert.equal(h.calls.writes.length,0);
 assert(!h.page.data.monthClosingExportBusy);
});

for(const change of ['换月后切回','切到另一门店','切到总部','离开对账再切回','隐藏再恢复'])test(`export drops the old asynchronous intent: ${change}`,async()=>{
 const h=harness();await h.page.loadMonthClosing();const pending=deferred();h.state.read=()=>pending.promise;
 const first=tap(h.page,'导出表格');await tick();
 if(change.includes('换月')){
  const oldMonth=h.page.data.selectedMonth;
  h.page.loadPlatformFinance=()=>h.page.loadMonthClosing();
  h.state.read=async period=>({period,current:facts()});
  await h.page.month({detail:{value:'2026-10'}});await h.page.month({detail:{value:oldMonth}});
 }else if(change==='切到另一门店'){h.changePost({orgId:42});h.switchIdentity();}
 else if(change==='切到总部')h.changePost({orgType:'headquarters'});
 else if(change==='离开对账再切回'){h.page.switchFlowTab('ledger');h.page.switchFlowTab('reconcile');}
 else{h.page.onHide();h.page.__financeHidden=false;}
 pending.resolve({period:'2026-11',current:facts()});await first;
 assert.equal(h.calls.files.length,0);assert.equal(h.calls.shared.length,0);assert.equal(h.calls.writes.length,0);
 assert(!h.page.data.monthClosingExportBusy);
});

test('headquarters and other roles cannot use the store export even with retained finance rows',async()=>{
 for(const identity of [{orgType:'headquarters'},{roleCode:'boss'},{roleCode:'sales'},{orgType:'platform'}]){
  const h=harness();await h.page.loadMonthClosing();h.changePost(identity);
  await h.page.exportMonthClosing();assert.equal(h.calls.reads.length,1);assert.equal(h.calls.files.length,0);
  assert(!button({...h.page,data:{...h.page.data,journeyEnabled:false,hq:identity.orgType==='headquarters'}},'导出表格'));
 }
});

test('mobile picker failures and cancellations clean up the generated files; desktop uses Save As only',async()=>{
 const h=harness();await h.page.loadMonthClosing();h.state.share=o=>o.fail({errMsg:'shareFileMessage:fail cancel'});
 await tap(h.page,'导出表格');assert.equal(h.files.size,0);assert.equal(h.calls.toasts.length,0);
 h.state.share=o=>o.fail({errMsg:'shareFileMessage:fail no delivery'});
 await tap(h.page,'导出表格');assert(h.calls.toasts.at(-1).includes('未完成'));assert.equal(h.files.size,0);
 h.state.fileError=true;await tap(h.page,'导出表格');assert(h.calls.toasts.at(-1).includes('写入'));assert.equal(h.calls.shared.length,2);
 h.state.fileError=false;h.wx.getDeviceInfo=()=>({platform:'windows'});
 await tap(h.page,'导出表格');assert.equal(h.calls.saved.length,1);assert.equal(h.calls.shared.length,2);assert.equal(h.files.size,0);
});

test('unsupported WeChat gives a clear prompt, no fake success, no new read and no local file',async()=>{
 const h=harness();await h.page.loadMonthClosing();delete h.wx.shareFileMessage;
 await tap(h.page,'导出表格');
 assert(h.calls.toasts.at(-1).includes('不支持导出'));
 assert.equal(h.calls.files.length,0);assert.equal(h.calls.reads.length,1);
});


test('export remains read-independent when the current month is already confirmed and has zero activity',async()=>{
 const h=harness(),zero=facts({grossReceiptsCents:0,grossReceiptsCount:0,netReceivedCents:0,companyPaidCents:0,
    companyPaidCount:0,netCompanyPaidCents:0,netCents:0,employeeAdvanceCents:0,employeeAdvanceCount:0});
 h.state.read=async period=>({period,current:zero,confirmed:zero,needsReview:false});
 await h.page.loadMonthClosing();
 assert(button(h.page,'已入账收支已确认').attrs.disabled);
 await tap(h.page,'导出表格');
 assert(h.calls.shared[0].bytes.toString('utf8').includes('"已登记收款",0.00,0'));
 assert.equal(h.calls.writes.length,0);
});

test('after native picker hides the page, stale callbacks do not display an error or release the new export',async()=>{
 const h=harness();await h.page.loadMonthClosing();let original;h.state.share=o=>{original=o;};
 const first=tap(h.page,'导出表格');await tick();assert(original);h.page.onHide();h.page.__financeHidden=false;
 let newer;h.state.share=o=>{newer=o;};
 const second=tap(h.page,'导出表格');await tick();assert(newer);
 original.fail({errMsg:'native old failure'});await first;
 assert.equal(h.calls.toasts.length,0);assert(h.page.data.monthClosingExportBusy);assert.equal(h.files.size,1);
 newer.fail({errMsg:'cancel'});await second;
 assert(!h.page.data.monthClosingExportBusy);assert.equal(h.files.size,0);
});
