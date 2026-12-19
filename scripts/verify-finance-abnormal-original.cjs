const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {rowOf}=require('../miniprogram/utils/platform-todos');
const file=path.join(__dirname,'../miniprogram/pages/admin/finance-anomaly/index.js'),raw=fs.readFileSync(file,'utf8');
const a='9100000000000000021',b='9100000000000000022',r1='9100000000000000051',r2='9100000000000000052';
function harness(){
 let page,s='shop1-fin1',role='finance';const calls=[],fund={id:a,status:'已核待关联',fundDirection:'支出退回',amountCents:200000,reason:'供应商退回'};
 const target=i=>({id:i,type:'refund',sourceId:'9100000000000000011',date:'2026-09-07',amountCents:200000,counterparty:'测试供应商'});
 const ctrl={permissions:['franchise:fin:query','franchise:fin:register'],accepted:false,unavailable:false,loseResponse:false};
 const http={token:()=>true,currentPostId:()=>s,get:async(u,args)=>{calls.push(['get',u,args]);
   if(ctrl.get)return ctrl.get(u,args);
   if(ctrl.unavailable)throw Error('响应未知');
   if(u.endsWith('/candidates'))return {fundId:a,items:args.beforeId?[]:[target(r1),target(r2)],more:false};
   return ctrl.accepted?{...fund,status:'已关联',linkedType:'refund',linkedId:r2}:fund;},
   post:async(u,body)=>{calls.push(['post',u,body]);if(ctrl.onWrite)ctrl.onWrite();if(ctrl.loseResponse)throw Error('响应丢失');}};
 let modal;vm.runInNewContext(raw,{Page:p=>page=p,require:n=>n.endsWith('/http')?http:n.endsWith('/auth')?{currentApiPost:()=>({postId:s,roleCode:role,orgType:'store',permissions:ctrl.permissions})}:n.endsWith('api-scope')?()=>s:require('../miniprogram/pages/admin/payroll/model'),wx:{showModal:o=>modal=o}});
 page.setData=delta=>Object.assign(page.data,delta);
 return {page,calls,ctrl,open:async()=>{page.onLoad({id:a});await page.onShow()},choose:val=>page.choose({currentTarget:{dataset:{id:val}}}),modal:()=>modal,change:()=>{s='shop2-engineer';role='engineer'}};
}
test('equal-amount anomalies from a legacy or current backend open two different original identifiers',()=>{
 const generic='/pages/admin/finance-desk/index?view=flows&tab=ledger';
 for(const id of [a,b])for(const path of [generic,generic+'&abnormalId='+id]){const task=rowOf({key:'fr-fin:abnormal-link:'+id,actionable:true,title:'异常资金待关联',amountCents:200000,appPath:path});
   assert.equal(task.path,'/pages/admin/finance-anomaly/index?id='+id);}
});
test('two equal supplier returns are never preselected; an accepted write with a lost response recovers the chosen id',async()=>{
 const h=harness(),p=h.page;await h.open();assert.equal(p.data.record.id,a);assert.equal(p.data.candidates.length,2);
 assert.equal(p.data.selection,'');p.confirm();assert.equal(h.modal(),undefined);
 h.choose(r2);p.confirm();p.confirm();h.ctrl.loseResponse=true;h.ctrl.onWrite=()=>h.ctrl.accepted=true;await h.modal().success({confirm:true});
 const writes=h.calls.filter(x=>x[0]==='post');assert.equal(writes.length,1);assert.equal(writes[0][1],'/franchise/finance/abnormal-funds/'+a+'/link');assert.equal(writes[0][2].linkedType,'refund');assert.equal(writes[0][2].linkedId,r2);
 assert.equal(p.data.record.linkedId,r2);assert.match(p.data.error,/已核实/);assert.equal(p.data.uncertain,false);
});
test('unknown outcome can only read the same original; switching role drops data, and cannot submit',async()=>{
 const h=harness(),p=h.page;await h.open();h.choose(r2);p.confirm();h.ctrl.loseResponse=true;h.ctrl.onWrite=()=>h.ctrl.unavailable=true;
 await h.modal().success({confirm:true});assert.equal(p.data.uncertain,true);assert.equal(p.data.record,null);
 p.confirm();await p.load();assert.equal(h.calls.filter(x=>x[0]==='post').length,1);
 h.change();p.onHide();await p.onShow();assert.equal(p.data.record,null);assert.deepEqual(Array.from(p.data.candidates),[]);assert.equal(p.data.uncertain,false);
});

test('next page uses the exact string ID of the last shown candidate without auto-selecting it', async()=>{
 const h=harness(),p=h.page;h.ctrl.get=(u,args)=>{
  if(!u.endsWith('/candidates'))return {id:a,status:'已核待关联',fundDirection:'客户收款',amountCents:200000};
  const row=id=>({id,type:'receipt',sourceId:null,amountCents:200000});
  if(!args.beforeId)return {fundId:a,items:[row(r2)],more:true};
  assert.equal(args.beforeId,r2);return {fundId:a,items:[row(r1)],more:false};
 };
 await h.open();await p.moreRows();assert.deepEqual(Array.from(p.data.candidates,row=>row.id),[r2,r1]);assert.equal(p.data.selection,'');
});

test('the real home todo component opens the selected anomaly Page and renders its own WXML original',async()=>{
 const mini=path.join(__dirname,'../miniprogram'),deskFile=path.join(mini,'pages/admin/finance-desk/index.js'),sfc=path.join(mini,'components/todo-preview/index.js');
 const {createRequire}=require('node:module'),realRequire=createRequire(deskFile);
 let desk,component,event;
 const dest=harness();
 const nav={open:url=>{const parsed=new URL(url,'https://example.test');
  assert.equal(parsed.pathname,'/pages/admin/finance-anomaly/index');dest.page.onLoad(Object.fromEntries(parsed.searchParams));}};
 vm.runInNewContext(fs.readFileSync(deskFile,'utf8'),{Page:p=>desk=p,require:n=>n.endsWith('page-navigation')?nav:realRequire(n)});
 desk.setData=patch=>Object.assign(desk.data,patch);realRequire('./journey')(desk,{});
 vm.runInNewContext(fs.readFileSync(sfc,'utf8'),{Component:c=>component=c});
 const generic='/pages/admin/finance-desk/index?view=flows&tab=ledger';
 const rows=[b,a].map(i=>rowOf({key:'fr-fin:abnormal-link:'+i,actionable:true,title:'异常资金待关联',amountCents:200000,appPath:generic}));
 Object.assign(desk.data,{journeyEnabled:true,platformTodos:{rows},selectedMonth:'2026-12'});
 const {render}=require('./role-page-runtime.cjs');
 const nodes=(list)=>list.flatMap(n=>[n,...nodes(n.children)]);
 const homeRows=nodes(render(path.join(mini,'pages/admin/finance-desk/index.wxml'),{...desk.data,view:'desk',ready:true,deskHome:{tasks:rows,hq:false,focus:[]},platformFinance:{},platformTodos:{},financeRefreshing:false,workbenchReady:true,bookEmployeeFactsLoading:false,workbenchError:''}));
 const preview=homeRows.find(node=>node.tag==='todo-preview');assert.equal(preview.attrs['bind:activate'],'openFinanceTask');
 component.methods.activate.call({data:{rows},triggerEvent:(name,detail)=>{assert.equal(name,'activate');event=detail;desk[preview.attrs['bind:'+name]]({detail,currentTarget:{dataset:{}}});}},{currentTarget:{dataset:{index:1}}});
 assert.equal(event.item.key,'fr-fin:abnormal-link:'+a);await dest.page.onShow();
 assert.equal(dest.calls[0][1],'/franchise/finance/abnormal-funds/'+a);
 const visible=nodes(render(path.join(mini,'pages/admin/finance-anomaly/index.wxml'),dest.page.data));
 assert(visible.some(n=>n.text&&n.text.includes(a)));assert.equal(visible.find(n=>n.attrs?.bindtap==='confirm').attrs.disabled,true);
});

test('an in-flight original does not populate a newly selected store; both explicit permissions are required',async()=>{
 const h=harness(),p=h.page;let release;h.ctrl.get=()=>new Promise(resolve=>release=resolve);
 const reading=h.open();h.change();p.onHide();await p.onShow();
 release({id:a,status:'已核待关联',fundDirection:'支出退回',amountCents:200000});await reading;
 assert.equal(p.data.record,null);assert.equal(h.calls.length,1);assert.equal(p.data.candidates.length,0);
 for(const only of ['franchise:fin:query','franchise:fin:register']){
  const x=harness();x.ctrl.permissions=[only];await x.open();assert.equal(x.calls.length,0);assert.equal(x.page.data.record,null);
 }
});

test('an older backend without the candidate endpoint exposes only the original, with no fallback write',async()=>{
 const h=harness(),p=h.page;h.ctrl.get=(u)=>{
  if(u.endsWith('/candidates'))throw Object.assign(Error('接口暂无'),{code:404});
  return {id:a,status:'已核待关联',fundDirection:'支出退回',amountCents:200000};
 };
 await h.open();assert.equal(p.data.record.id,a);assert.equal(p.data.candidates.length,0);assert.match(p.data.error,/仅显示本笔/);
 p.confirm();assert.equal(h.calls.filter(c=>c[0]==='post').length,0);
});

test('发布门槛：旧后端没有单笔读取、F10只有原单、新版有候选；均不默认或回退提交',async()=>{
 for(const stage of ['before-f10','f10','b06','forbidden','signed-out']){
  const h=harness(),p=h.page;
  if(stage!=='b06')h.ctrl.get=url=>{
   if(stage==='forbidden'||stage==='signed-out')throw Object.assign(Error('原身份不可用'),{code:stage==='forbidden'?403:401});
   if(stage==='before-f10'||url.endsWith('/candidates'))throw Object.assign(Error('Not Found'),{code:404});
   return {id:a,status:'已核待关联',fundDirection:'支出退回',amountCents:200000};
  };
  await h.open();assert.equal(p.data.selection,'');p.confirm();
  if(stage==='before-f10'){assert.equal(p.data.record,null);assert.match(p.data.error,/核对门店、原单以及小程序与服务版本/);}
  if(['forbidden','signed-out'].includes(stage)){assert.equal(p.data.record,null);assert.match(p.data.error,/身份无权/);assert.doesNotMatch(p.data.error,/版本/);}
  if(stage==='f10'){assert.equal(p.data.record.id,a);assert.equal(p.data.candidates.length,0);assert.match(p.data.error,/仅显示本笔/);}
  if(stage==='b06'){assert.equal(p.data.record.id,a);assert.equal(p.data.candidates.length,2);}
  assert.equal(h.calls.filter(c=>c[0]==='post').length,0);
 }
});
