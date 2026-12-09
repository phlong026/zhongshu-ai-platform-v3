const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const root=path.join(__dirname,'../miniprogram');
function harness(role='boss',orgType='store'){
 let spec,gen=1,postId='original-post';const urls=[],notices=[];
 const http={token:()=> 'TEST ONLY',currentPostId:()=>postId,sessionGeneration:()=>gen,requestGuard:()=>()=>true,sessionGuard:()=>{const g=gen;return()=>g===gen;}};
 const post={roleCode:role,orgType,postId,userId:'701'};
 vm.runInNewContext(fs.readFileSync(path.join(root,'pages/build/record/index.js'),'utf8'),{
  Page:p=>{spec=p;},wx:{showToast:o=>notices.push(o)},getApp:()=>({globalData:{}}),
  require:n=>n==='../project-home'?require('../miniprogram/pages/build/project-home'):n==='../payment-plan'?{read:async()=>undefined,apply:()=>{}}:n.endsWith('/platform-engineering')?{online:()=>true,loadProject:async()=>({detail:{id:'9007199254740999',managerUserId:'701'}}),recordView:()=>({collections:[{id:'receipt-1',fileAssetId:'voucher-1',amountText:'¥ 100'}]}),errorText:e=>String(e)}:n.endsWith('/page-navigation')?{open:u=>urls.push(u)}:n.endsWith('/api/http')?http:n.endsWith('/api/auth')?{currentApiPost:()=>post}:n.endsWith('/view-container')?{makeFormHandlers:()=>({})}:n.endsWith('/organization')?{has:()=>false}:n.endsWith('/account')?{localDate:()=> '2026-11-17'}:{},
 });
 const page={...spec,id:'9007199254740999',__identity:'original-post:1',data:{...spec.data,p:{id:'9007199254740999',projectId:'9007199254740999'},view:'payments'},setData(p){Object.assign(this.data,p);}};
 // Dispatch the event through the actual rendered button's binding, not a fabricated route.
 const xml=fs.readFileSync(path.join(root,'pages/build/record/index.wxml'),'utf8');
 const match=xml.match(/<button[^>]*bindtap="(openProjectLedger)"[^>]*>项目账本[^<]*<\/button>/);
 assert.ok(match,'项目账本入口使用实际按钮事件');
 return{page,urls,notices,click:async()=>{await page.refreshOnline();page[match[1]]();},switchPost(){postId='new-post';gen++;},relogin(){gen++;}};
}
for(const role of ['boss','owner','finance','finance-lead'])test(role+' actual project ledger binding retains the current engineering project',async()=>{
 const h=harness(role);await h.click();assert.deepEqual(h.urls,['/pages/admin/finance-desk/index?view=project&id=9007199254740999']);
});
test('old session/post click and mismatched project never open a ledger',async()=>{
 for(const mutate of [h=>h.switchPost(),h=>h.relogin(),h=>{h.page.id='other-project';},h=>{h.page.data.p.projectId='different';},h=>{h.page.__inactive=true;}]){const h=harness();await h.page.refreshOnline();mutate(h);h.page.openProjectLedger();assert.equal(h.urls.length,0);assert.ok(h.notices.length);}
});
test('headquarters role does not gain a store project ledger shortcut',async()=>{
 const h=harness('boss','headquarters');await h.click();assert.ok(h.urls.every(u=>!u.includes('/finance-desk/')));
});

test('project managers and assigned project owners open the same ledger entry',async()=>{
 for(const role of ['project-manager','engineer']){const h=harness(role);await h.click();assert.deepEqual(h.urls,['/pages/admin/finance-desk/index?view=project&id=9007199254740999']);}
});
test('loaded receipt records retain amounts and only finance roles expose financial vouchers and the current project ledger',async()=>{for(const role of ['boss','owner','finance','finance-lead','engineer','project-manager']){const h=harness(role);await h.page.refreshOnline();assert.equal(h.page.data.error,'');const row=h.page.data.collections[0],allowed=['boss','owner','finance','finance-lead'].includes(role);assert.equal(row.amountText,'¥ 100');assert.equal(row.canPreviewFile,allowed);assert.equal(row.url,allowed?'/pages/admin/finance-desk/index?view=project&id=9007199254740999':'');}});

function managerHarness({eligible=true,candidates,send}={}) {
 let session=0;
 const calls=[], modals=[], module={exports:{}};
 const http={currentPostId:()=> 'original',sessionGeneration:()=>session,sessionGuard:()=>{const captured=session;return ()=>captured===session;}};
 const projects={managerCandidates:id=>{calls.push(['read',id]);return candidates?.()||Promise.resolve([{id:'9007199254741111',name:'张工（编号 1111）'},{id:'9007199254742222',name:'张工（编号 2222）'}]);},
  changeManager:(...args)=>{calls.push(['send',...args]);return send?.(...args)||Promise.resolve({id:args[0]});}};
 vm.runInNewContext(fs.readFileSync(path.join(root,'pages/build/record/manager-transfer.js'),'utf8'),{module,
  wx:{showModal:o=>modals.push(o),showToast(){}},
  require:n=>n.endsWith('/http')?http:n.endsWith('/engineering')?{projects}:{commandKey:()=> 'original-confirmed-command'}});
 const page={...module.exports.handlers,__identity:'original:0',id:'9007199254740999',data:{view:'project',busy:false,canTransferManager:eligible},
  setData(patch){Object.assign(this.data,patch);},refresh(){}};
 const wxml=fs.readFileSync(path.join(root,'pages/build/record/index.wxml'),'utf8');
 for(const handler of ['openManagerTransfer','pickManagerTransfer','confirmManagerTransfer','retryManagerTransfer'])assert(wxml.includes('="'+handler+'"'));
 return {page,calls,modals,switchIdentity(){session++;module.exports.clear(page);}};
}
test('转交不默认选择同名工程师，取消不写入，确认按原长编号办理',async()=>{
 const h=managerHarness();
 await h.page.openManagerTransfer();
 h.page.confirmManagerTransfer();assert.equal(h.modals.length,0);
 h.page.pickManagerTransfer({detail:{value:'1'}});
 h.page.confirmManagerTransfer();h.modals[0].success({confirm:false});
 assert.equal(h.calls.length,1);
 h.page.confirmManagerTransfer();h.modals[1].success({confirm:true});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(h.calls[1],['send','9007199254740999','9007199254742222','','original-confirmed-command']);
 assert.equal(h.page.data.canTransferManager,false);
});
test('弱网保留同一次转交供核对，重试时不能改人或新发请求',async()=>{
 let attempts=0;const h=managerHarness({send:async id=>{if(!attempts++)throw {code:-1};return {id};}});
 await h.page.openManagerTransfer();h.page.pickManagerTransfer({detail:{value:'0'}});
 h.page.confirmManagerTransfer();h.modals[0].success({confirm:true});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.page.data.managerTransferPending,true);
 h.page.pickManagerTransfer({detail:{value:'1'}});h.page.confirmManagerTransfer();assert.equal(h.modals.length,1);
 await h.page.retryManagerTransfer();assert.deepEqual(h.calls[1],h.calls[2]);assert.equal(h.page.data.managerTransferPending,false);
});
test('换岗或非原负责人不提交转交',async()=>{
 const denied=managerHarness({eligible:false});await denied.page.openManagerTransfer();assert.equal(denied.calls.length,0);
 const stale=managerHarness();await stale.page.openManagerTransfer();stale.page.pickManagerTransfer({detail:{value:'0'}});
 stale.page.confirmManagerTransfer();stale.switchIdentity();stale.modals[0].success({confirm:true});assert.equal(stale.calls.length,1);
});

test('cancelled material does not tell staff a linked payable was cancelled',()=>{
 const {render}=require('./role-page-runtime.cjs'),file=path.join(root,'pages/build/record/index.wxml');
 const visible=(line)=>{
  const data={p:{id:'p',delivery:false},view:'material',node:{name:'基础'},
    plan:{lines:[{id:'a',name:'水泥',paymentStatus:'待付款',...line}]},actions:[],expanded:{}};
  const textOf=n=>[n.text||'',...(n.children||[]).flatMap(textOf)];
  const tree=render(file,data);
  return (Array.isArray(tree)?tree.flatMap(textOf):textOf(tree)).join(' ');
 };
 assert.match(visible({cancelled:true,payableId:'payable-a'}),/用料已取消；原应付请财务核对/);
 assert.match(visible({cancelled:true,payableId:''}),/用料已取消/);
 assert.doesNotMatch(visible({cancelled:true,payableId:''}),/原应付请财务核对/);
 assert.doesNotMatch(visible({cancelled:false,payableId:'payable-a'}),/用料已取消/);
});

test('工程收款期次能展开并收起第四笔原到账申报，不影响原收款记录',()=>{
 const {render}=require('./role-page-runtime.cjs'),file=path.join(root,'pages/build/record/index.wxml');
 const {page}=harness('engineer');
 page.data={...page.data,view:'collection',expanded:{},installments:[],actions:[],dunning:[],
  collectionDeclarations:Array.from({length:4},(_,i)=>({id:'decl-'+i,amountText:'125.00',status:'待财务核实',date:'2026-11-29',transactionNo:'QA-DECL-'+i})),
  collections:Array.from({length:4},(_,i)=>({id:'receipt-'+i,amountText:'100.00',date:'2026-11-29',transaction:'QA-RECEIPT-'+i}))};
 // Match mini-program setData's nested-key semantics for the actual Page event.
 page.setData=function(patch){
  for(const [key,value] of Object.entries(patch)){
   const [parent,child]=key.split('.');
   if(child)this.data[parent][child]=value;else this.data[key]=value;
  }
 };
 const nodes=()=>{const flat=rows=>rows.flatMap(n=>[n,...flat(n.children||[])]);const tree=render(file,page.data);return flat(Array.isArray(tree)?tree:[tree]);};
 // This lightweight renderer evaluates wx:if before wx:for; evaluate the actual
 // template expressions per row to match WeChat's loop scope.
 const xml=fs.readFileSync(file,'utf8');
 const visible=(rows,key)=>{
  const opening=xml.match(new RegExp('<view wx:for="{{'+key+'}}"[^>]*wx:if="{{([^"]+)}}"'));
  assert.ok(opening,'template condition for '+key);
  return rows.filter((_,index)=>vm.runInNewContext(opening[1],{expanded:page.data.expanded,index}));
 };
 const declarations=()=>visible(page.data.collectionDeclarations,'collectionDeclarations');
 const receipts=()=>visible(page.data.collections,'collections');
 const click=section=>{
  const button=nodes().find(n=>n.tag==='button'&&n.attrs['data-section']===section);
  assert.ok(button,'实际模板提供展开按钮: '+section);
  return page[button.attrs.bindtap]({currentTarget:{dataset:{section:button.attrs['data-section']}}});
 };
 assert.equal(declarations().length,3);
 assert.equal(receipts().length,3);
 click('declarations');
 assert.equal(declarations().length,4);
 assert.equal(declarations()[3].transactionNo,'QA-DECL-3');
 assert.equal(receipts().length,3);
 click('declarations');
 assert.equal(declarations().length,3);
 click('collections');
 assert.equal(receipts().length,4);
 assert.equal(declarations().length,3);
});

test('施工节点与旧资金链接只向财务岗位展示材料待付，项目负责人通过账本查看授权内容',()=>{
 const {render}=require('./role-page-runtime.cjs'),file=path.join(root,'pages/build/record/index.wxml');
 const data={p:{id:'p'},node:{id:'n',name:'基础'},nodePlans:[],inspections:[],actions:[],expanded:{},constructionRecords:[],nodeScreen:'summary',
  nodeFundingUrl:'/pages/build/record/index?id=p&view=funding&nodeId=n',
  nodeMoney:{known:true,remainingText:'¥ 246.80',committedText:'¥ 246.80',paidText:'¥ 0',expenses:[]},
  projectLedgerUrl:'/pages/admin/finance-desk/index?view=project&id=p'};
 const textOf=n=>[n.text||'',...(n.children||[]).flatMap(textOf)];
 for(const view of ['node','funding']){
  const visible=materialFinanceVisible=>{
   const tree=render(file,{...data,view,materialFinanceVisible});
   return (Array.isArray(tree)?tree.flatMap(textOf):textOf(tree)).join(' ');
  };
  assert.match(visible(true),/246\.80/);
  assert.match(visible(false),/项目账本/);
  assert.doesNotMatch(visible(false),/246\.80/);
 }
});
