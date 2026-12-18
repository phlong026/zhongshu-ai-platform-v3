const test=require('node:test'),assert=require('node:assert/strict');
const http=require('../miniprogram/api/http'),auth=require('../miniprogram/api/auth'),api=require('../miniprogram/api/finance');
const scope=require('../miniprogram/utils/api-scope'),PF=require('../miniprogram/utils/platform-finance');
const dir='../miniprogram/pages/admin/finance-desk/';
const {recent,context}=require(dir+'receipt-options');
const path='/franchise/finance/workbench/receipt-accounts';
const event=(field,extra={})=>({currentTarget:{dataset:{field,...extra}}});
const tick=()=>new Promise(r=>setImmediate(r));
const listed=(def='23')=>({accounts:[{id:'23',name:'经营户'},{id:'24',name:'备用户'}],defaultId:def,canManage:true});
const fact=(extra={})=>({id:'88',status:'已登记',sourceType:'manual',sourceRef:null,category:'其他收款',name:'前期定金',
  counterparty:'李女士',registeredAt:'2026-12-17T07:31:00Z',tenantId:'1',companyId:'11',registrarUserId:'5',...extra});
function setup({read=async()=>listed(),postResult=async()=>({id:'99'}),rows=[]}={}) {
  const h={user:'5',post:'9',org:'11',tenant:'1',role:'finance',permissions:['franchise:fin:register'],epoch:1,token:'test',log:[],store:new Map()};
  global.wx={pageScrollTo(){},showToast(){},getStorageSync:k=>h.store.get(k),setStorageSync:(k,v)=>h.store.set(k,structuredClone(v)),
    removeStorageSync:k=>h.store.delete(k),showModal:o=>o.success({confirm:true,content:'经营户'}),showActionSheet:o=>h.sheet=o};
  Object.assign(http,{sessionGeneration:()=>h.epoch,currentUserId:()=>h.user,currentPostId:()=>h.post,tenantId:()=>h.tenant,token:()=>h.token,
    sessionGuard:()=>{const s=scope();return ()=>scope()===s;},
    get:async(route,...args)=>{h.log.push(['GET',route,...args]);return read(route,...args);},
    post:async(route,...args)=>{h.log.push(['POST',route,...args]);return postResult(route,...args);},
    put:async(route,...args)=>{h.log.push(['PUT',route,...args]);return true;}});
  auth.currentApiPost=()=>({orgId:h.org,userId:h.user,postId:h.post,orgType:'store',roleCode:h.role,permissions:h.permissions});
  let n=0;api.idemKey=()=> 'finance-test-'+(++n);
  const page=h.page={data:{journeyEnabled:true,view:'book',bookScope:'company',bookName:'公司账',platformFinance:{status:'ready'},
    workbenchBooks:[{scope:'company',name:'公司账'},{scope:'project:12',name:'项目甲'}],journeyAccounts:['手填历史户'],
    financialStages:[],journeyDeclarations:[],platformRegister:{payables:[],refundable:[],expenseRefundable:[]}},
    __financeFacts:{receipts:rows},__financeLoadedIdentity:scope(),__financeIdentity:scope(),options:{},
    setData(patch){for(const[k,v] of Object.entries(patch)){const keys=k.split('.');let o=this.data;for (const part of keys.slice(0,-1))o=o[part]||={};o[keys.at(-1)]=v;}},
    loadPlatformFinance(){},loadWorkbench(){},loadBookLedger(){},loadDesignFees(){},syncPlatformTasks(){},openBookEntry(){},refresh(){}};
  require(dir+'platform-actions')(page,api,PF);
  require(dir+'workbench')(page,api);page.installWorkbenchActions();
  require(dir+'journey')(page,api);
  page.loadPlatformFinance=page.loadWorkbench=page.loadBookLedger=()=>{};
  h.open=()=>page.openWorkbenchEntry(event(null,{type:'receipt'}));
  h.input=(field,value)=>page.wbInput({...event(field),detail:{value}});
  h.select=(field,index)=>page.journeyPick({...event(field),detail:{value:index}});
  h.choose=index=>{page.beginReceiptAccountPick();h.select('account',index);};
  return h;
}
test('实际页面只提供本店本人有效的其他收款；日期按登记时间、去重、各限六条，绝不自动带付款方',async()=>{
 const h=setup({rows:[
  fact({name:'旧',registeredAt:1000}),...Array.from({length:8},(_,i)=>fact({id:String(90+i),name:'理由'+i,counterparty:'单位'+i,registeredAt:2000+i})),
  fact({id:'77',name:'理由7',counterparty:'单位7',registeredAt:4000}),
  ...[{registrarUserId:'6'},{companyId:'12'},{status:'待登记'},{status:'已作废'},{deleted:true},{sourceType:'business'},{sourceRef:'employee-recovery:1'},{category:'合同回款'}].map(x=>fact({...x,name:'无效',registeredAt:9000}))
 ]});h.open();await tick();const p=h.page,d=p.data;
 assert.equal(d.hasReceiptReasons,true);assert.equal(d.hasReceiptPayers,true);
 assert.deepEqual(recent(p,context(p)).name,['理由7','理由6','理由5','理由4','理由3','理由2']);
 for (const k of ['name','counterparty','amount','transactionNo','voucherFileId'])assert.ok(!d.wbForm[k]);
 p.pickReceiptText(event('name'));h.sheet.success({tapIndex:1});assert.equal(d.wbForm.name,'理由6');
 p.pickReceiptText(event('counterparty'));const oldSheet=h.sheet;
 h.select('scope',1);oldSheet.success({tapIndex:0});assert.ok(!d.wbForm.counterparty);
 p.pickReceiptText(event('counterparty'));h.sheet.success({tapIndex:1});assert.equal(d.wbForm.counterparty,'单位6');
 assert.equal(h.log.filter(x=>x[0]!=='GET').length,0);
});
test('有原账户或清空过账户时迟到的默认不得覆盖，切换用户/门店/岗位或权限拒绝旧回调',async()=>{
 for(const change of ['typed','cleared','route','user','org','post','permissions','hide']){
  let resolve;const h=setup({read:()=>new Promise(r=>resolve=r),rows:[fact()]});h.open();await tick();
  const p=h.page;p.pickReceiptText(event('name'));const oldSheet=h.sheet;
  if(change==='typed'||change==='cleared')h.input('accountName',change==='typed'?'手录账户':'');
  else if(change==='route')p.setData({'wbForm.accountName':'原单账户'});
  else if(change==='permissions')h.permissions=[];else if(change==='hide')p.__financeHidden=true;else h[change]='555';
  resolve(listed());await tick();assert.equal(p.data.wbForm.accountName,change==='typed'?'手录账户':change==='route'?'原单账户':'');
  if(!['typed','cleared','route'].includes(change)){oldSheet.success({tapIndex:0});assert.ok(!p.data.wbForm.name);assert.equal(p.validReceiptAccount(),false);}
 }
});
test('同一选择器支持生效账户与历史文本；主动设置/清除默认和停用不修改历史单',async()=>{
 let state=listed(null);
 const h=setup({read:async()=>structuredClone(state),postResult:async(route)=>{if(route.endsWith('/23/disable'))state={...state,accounts:state.accounts.slice(1)};return true;}});
 h.open();await tick();const p=h.page,d=p.data;assert.equal(d.wbForm.accountName,'');
 h.choose(2);assert.equal(d.wbForm.accountName,'手填历史户');assert.equal(d.wbForm.receiptAccountId,null);
 p.manageReceiptAccounts();assert.equal(d.receiptDirectory.manage,true);
 h.choose(0);assert.equal(d.wbForm.receiptAccountId,'23');
 http.put=async(route,body,headers)=>{h.log.push(['PUT',route,body,headers]);state.defaultId=body.accountId;return true;};
 const set=op=>p.changeReceiptAccountSetting(event(null,{op}));await set('default');assert.equal(d.receiptDirectory.defaultName,'经营户');
 await set('clear');assert.equal(d.receiptDirectory.defaultName,'');assert.equal(d.wbForm.accountName,'经营户');
 await set('disable');assert.equal(d.wbForm.accountName,'');assert.equal(d.wbForm.receiptAccountId,null);
 const writes=h.log.filter(x=>x[0]!=='GET');assert.deepEqual(writes.map(x=>x[1]),[path+'/default',path+'/default',path+'/23/disable']);
 assert.ok(writes.every(x=>x[3]['Idempotency-Key']));assert.ok(!writes.find(x=>x[1].endsWith('/entries')));
});
test('已选目录 ID 随真实收款原正文登记；成功前不会产生常用字段，金额流水凭证不会带进下一单',async()=>{
 const h=setup(),p=h.page;h.open();await tick();
 h.input('name','本次事由');h.input('counterparty','张女士');h.input('amount','200');h.input('transactionNo','TEST_ONLY');
 assert.equal(p.data.wbForm.receiptAccountId,'23');await p.submitJourneyEntry();
 const writes=h.log.filter(x=>x[0]==='POST'&&x[1]===path+'/entries');assert.equal(writes.length,1);
 assert.equal(writes[0][2].receiptAccountId,'23');assert.equal(writes[0][2].accountName,'经营户');assert.equal(writes[0][2].scope,'company');
 assert.equal(p.data.journeyResult?.id,'99');p.__financeFacts.receipts=[fact({id:'99',name:'本次事由',counterparty:'张女士'})];
 h.open();await tick();assert.equal(p.data.hasReceiptReasons,true);
 for(const key of ['name','counterparty','amount','transactionNo','voucherFileId'])assert.ok(!p.data.wbForm[key]);
});
test('旧后端、网络失败、403、草稿与待核都不记录常用数据；历史手填仍可走原请求',async()=>{
 for (const code of [403,503]) {
  const h=setup({read:async()=>{throw {code:503};},postResult:async()=>{throw {code};}}),p=h.page;h.open();await tick();
  assert.equal(p.data.receiptDirectory.ready,false);assert.equal(p.data.wbForm.accountName,'');
  h.input('name','未确认记录');h.input('counterparty','待核付款方');h.input('accountName','线下账户');h.input('amount','40');
  await p.submitJourneyEntry();const w=h.log.find(x=>x[0]==='POST');assert.equal(w[2].accountName,'线下账户');
  assert.ok(!Object.hasOwn(w[2],'receiptAccountId'));assert.equal(!!p.data.hasReceiptReasons,false);assert.ok(!p.data.journeyResult);
  // New harnesses represent separate WeChat app processes; expire the shared pending request key.
  delete require.cache[require.resolve(dir+'payment-recovery')];
 }
});
test('切回合同收款不继承目录 ID；其它付款与合同期次绝不请求账户目录',async()=>{
 const h=setup(),p=h.page;h.open();await tick();p.changeReceiptMode(event(null,{mode:'contract'}));
 assert.equal(p.data.wbForm.accountName,'');assert.equal(p.data.wbForm.receiptAccountId,null);assert.equal(p.data.receiptDirectory,null);
 p.setData({'wbForm.category':'合同回款','wbForm.stageId':'11','wbForm.counterparty':'某甲方'});
 p.changeReceiptMode(event(null,{mode:'other'}));await tick();assert.equal(p.data.wbForm.category,'其他收款');assert.equal(p.data.wbForm.counterparty,'');
 h.page.setData({view:'desk'});const before=h.log.length;p.openWorkbenchEntry(event(null,{type:'expense'}));await tick();assert.equal(h.log.length,before);
});

test('目录读取成功后若写入遇旧实例 404，先核对原键回执，绝不改用原手填接口',async()=>{
 const h=setup({read:async route=>route===path?listed():{state:'NOT_REGISTERED'},postResult:async()=>{throw {code:404,statusCode:404};}});
 const p=h.page;h.open();await tick();h.input('name','样例');h.input('amount','10');await p.submitJourneyEntry();
 assert.deepEqual(h.log.filter(x=>x[0]==='POST').map(x=>x[1]),[path+'/entries']);
 assert.equal(h.log.filter(x=>x[1].endsWith('/workbench/entries/registration-result')).length,1);
 assert.match(p.data.wbError,/不支持目录账户登记/);assert.ok(!p.data.journeyResult);
});

test('目录 403 清除旧窗口且绝不提交，重开时默认已取消则留空',async()=>{
 let mode='ok';const h=setup({read:async()=>{if(mode==='denied')throw {code:403};return listed(mode==='ok'?'23':null);}});
 const p=h.page;h.open();await tick();assert.equal(p.data.wbForm.receiptAccountId,'23');
 p.resetReceiptDirectory();assert.equal(p.data.wbForm.accountName,'');mode='cleared';p.syncJourneyForm();await tick();assert.equal(p.data.wbForm.accountName,'');
 mode='denied';p.resetReceiptDirectory();p.syncJourneyForm();await tick();assert.equal(p.data.wbForm,null);assert.equal(h.log.some(x=>x[0]!=='GET'),false);
});

test('真实 WXML 的两个建议及三个账户操作都只在其他收款出现，并共用一个原账户选择器',async()=>{
 const h=setup({rows:[fact()]});h.open();await tick();h.page.manageReceiptAccounts();
 const {render}=require('./role-page-runtime.cjs'),file=require('node:path').resolve('miniprogram/pages/admin/finance-desk/journey-forms.wxml');
 const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]),nodes=flat(render(file,h.page.data));
 const words=nodes.map(n=>n.text||'').join('');
 for(const word of ['常用事由','常用付款方','新增别名','清除默认','停用所选账户'])assert.ok(words.includes(word),word);
 assert.equal(nodes.filter(n=>n.tag==='picker'&&n.attrs['data-field']==='account').length,1);
 h.page.changeReceiptMode(event(null,{mode:'contract'}));const other=flat(render(file,h.page.data)).map(n=>n.text||'').join('');
 assert.ok(!other.includes('常用事由'));assert.ok(!other.includes('管理收款账户'));
});

test('展开时的正式目录账户即使与历史重名，被停用后也不能静默按手填选择',async()=>{
 let state=listed(null);
 const h=setup({read:async()=>structuredClone(state)}),p=h.page;
 p.data.journeyAccounts=['经营户','手填历史户'];h.open();await tick();p.beginReceiptAccountPick();
 // Another financial user disabled the account while the native picker remained open.
 state={...state,accounts:[]};p.setData({'wbForm.receiptAccountId':'23','wbForm.accountName':'经营户'});
 await p.refreshRejectedReceiptAccount('23');assert.ok(!p.data.wbForm.accountName);
 assert.deepEqual(p.data.receiptDirectory.labels,['经营户（手填）','手填历史户（手填）']);
 h.select('account',0);assert.ok(!p.data.wbForm.accountName);assert.match(p.data.wbError,/重新打开/);
 h.choose(0);assert.equal(p.data.wbForm.accountName,'经营户');assert.equal(p.data.wbForm.receiptAccountId,null);
});

test('停用确认明确门店范围、不可加同名及历史保留，区分只清除个人默认',async()=>{
 const h=setup(),p=h.page;h.open();await tick();p.manageReceiptAccounts();
 let modal;wx.showModal=o=>{modal=o;};
 const disable=()=>p.changeReceiptAccountSetting(event(null,{op:'disable'}));
 const cancelled=disable();
 assert.match(modal.content,/停用「经营户」后，本门店所有人都无法再选此目录账户/);
 assert.match(modal.content,/同名也不能重新添加/);
 assert.match(modal.content,/历史收款不变/);
 assert.match(modal.content,/只想取消自己的默认，请选「清除默认」/);
 assert.equal(h.log.filter(x=>x[0]!=='GET').length,0);
 modal.success({confirm:false});await cancelled;
 assert.equal(h.log.filter(x=>x[0]!=='GET').length,0);
 const confirmed=disable();modal.success({confirm:true});await confirmed;
 assert.deepEqual(h.log.filter(x=>x[0]!=='GET').map(x=>x.slice(0,2)),[['POST',path+'/23/disable']]);
});
