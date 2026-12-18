const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {createRequire}=require('node:module'),{render}=require('./role-page-runtime.cjs');
const Finance=require('../miniprogram/utils/finance-home-period'),Home=require('../miniprogram/utils/home-metrics');
const api='/franchise/home/finance-period';
const asOf='2026-01-02',month={role:'finance',range:'month',asOf,period:'2026-01',startDate:'2026-01-01',endDateExclusive:'2026-01-03'};
const week={...month,range:'week',startDate:'2025-12-29'}, year={...month,range:'year'}, day={...month,range:'day',startDate:asOf};
const item=(total,cents)=>({total,centsExact:String(cents)});
const facts={received:item(1,2500),paid:item(0,0),net:item(2,2300),clientRefund:item(1,200),expenseRefund:item(0,0),
 receivable:item(1,12000),payable:item(1,4000)};
const payload=(window,metrics=facts)=>({...window,receivableView:'verified-v1',metrics});
const deepNodes=nodes=>nodes.flatMap(n=>[n,...deepNodes(n.children)]);
const text=nodes=>deepNodes(nodes).map(n=>n.text||'').join('');
const event=dataset=>({currentTarget:{dataset}});
function fixture(file,kind='Page'){
 const full=path.resolve(file),original=createRequire(full),calls=[],opened=[],emitted=[];
 const actor={post:{postId:'9',orgId:'37',tenantId:'3',userId:'2',roleCode:'finance',orgType:'store'}};
 const http={token:()=> 'fake',sessionGeneration:()=>1,currentPostId:()=>actor.post.postId,requestGuard:()=>()=>true,
  get(url,params){return new Promise((resolve,reject)=>calls.push({url,params,resolve,reject}));}};
 const apiRead=(url,params)=>http.get(url,{...params,receivableView:'verified-v1'});
 const scoped={...Finance,home:(selected,includeCurrent)=>apiRead(api,{...selected,includeCurrent}),
  details:(key,page,selected)=>apiRead(api+'/metrics/'+key,{...selected,page}),
  record:(key,type,id,selected)=>apiRead(api+'/metrics/'+key+'/record',{...selected,type,id})};
 let def;
 vm.runInNewContext(fs.readFileSync(full,'utf8'),{[kind]:d=>def=d,require(name){
  if(name.endsWith('/http'))return http;
  if(name.endsWith('/auth'))return {currentApiPost:()=>actor.post};
  if(name.endsWith('/api-scope'))return ()=>JSON.stringify(actor.post);
  if(name.endsWith('/page-navigation'))return {open:url=>opened.push(url)};
  if(name.endsWith('/finance-home-period'))return scoped;
  if(name.endsWith('/home-metrics'))return {...Home,currentPeriod:()=>month.period,details:(role,period,key,page)=>apiRead('/franchise/home/metrics/'+key,{role,period,page}),load:(role,period)=>apiRead('/franchise/home',{role,period})};
  return original(name);
 },console,wx:{pageScrollTo(){}}});
 const page={...(kind==='Component'?def.methods:def),data:structuredClone(def.data),
  properties:{role:'finance',financeSelection:{range:'month',asOf}},setData(patch){Object.assign(this.data,patch);},
  triggerEvent(name,detail){emitted.push([name,detail]);}};
 const draw=()=>render(full.replace(/\.js$/,'.wxml'),{...page.data,...(kind==='Component'?page.properties:{})});
 return {page,def,calls,opened,draw,actor,emitted};
}
function home(){return fixture('miniprogram/components/home-overview/index.js','Component');}
function range(f,range){f.page.properties.financeSelection={range,asOf};return f.page.load();}
test('财务真实 WXML 默认月、日周月年同一行；周跨年点击金额到同一统计期，未结仍是当前',async()=>{
 const f=home();let p=f.def.lifetimes.attached.call(f.page);
 assert.equal(f.calls[0].params.includeCurrent,true);assert.equal(f.calls[0].params.receivableView,'verified-v1');
 f.calls[0].resolve(payload(month));await p;
 assert.match(text(f.draw()),/收支概览/);
 const nodes=deepNodes(f.draw()),buttons=nodes.filter(n=>n.attrs?.class?.split(' ').includes('range-choice'));
 assert.deepEqual(buttons.map(n=>n.attrs['data-range']),['day','week','month','year']);
 assert.deepEqual(buttons.filter(n=>n.attrs['aria-pressed']).map(n=>n.attrs['data-range']),['month']);
 assert.equal(buttons[0].parent.parent.parent.attrs.class,'overview-heading');
 assert.equal(buttons[0].parent.parent.attrs['bind:change'],'changeFinanceRange');
 f.page.changeFinanceRange({detail:{value:buttons[1].attrs['data-range']}});
 assert.deepEqual(f.emitted.map(([a,b])=>[a,b.value]),[['rangechange','week']]);
 p=range(f,'week');
 assert.equal(f.calls[1].params.includeCurrent,false);
 assert.equal(f.page.data.board.metrics.received.value,'—');
 f.calls[1].resolve(payload(week,{...facts,received:item(2,8000),receivable:item(29,90000)}));await p;
 assert.match(text(f.draw()),/2025年12月29日–2026年1月2日/);
 assert.equal(f.page.data.board.metrics.received.value,'80');
 assert.equal(f.page.data.board.metrics.receivable.value,'120');
 f.page.metric(event({key:'received'}));f.page.metric(event({key:'receivable'}));
 assert.match(f.opened[0],/metric=received&period=2026-01&range=week&asOf=2026-01-02$/);
 assert.match(f.opened[1],/metric=receivable&period=2026-01$/);
});
test('切换期间不展开状态行、不增加虚构的退款行，失败能沿原选择重试',async()=>{
 const f=home();
 const status=()=>deepNodes(f.draw()).find(n=>n.attrs?.['aria-live']==='polite');
 const refunds=()=>deepNodes(f.draw()).filter(n=>n.attrs?.class==='refunds').length;
 const css=fs.readFileSync('miniprogram/components/home-overview/index.wxss','utf8');
 assert.match(css,/\.overview-status\.finance-period-status\{[^}]*height:44rpx/);
 for(const withRefund of [false,true]){
  const metrics={...facts,clientRefund:withRefund?item(1,200):item(0,0)};
  const p=f.def.lifetimes.attached.call(f.page);f.calls.at(-1).resolve(payload(month,metrics));await p;
  assert.match(status().attrs.class,/finance-period-status/);
  assert.equal(refunds(),Number(withRefund));
  const switchTo=range(f,'week');
  assert.equal(refunds(),Number(withRefund));
  assert.match(text([status()]),/正在更新数据/);assert.doesNotMatch(status().attrs.class,/active/);
  assert.equal(f.page.data.financeWindow,null);assert.equal(f.page.data.board.metrics.net.value,'—');
  f.calls.at(-1).reject({code:503});await switchTo;
  assert.equal(refunds(),Number(withRefund));
  const retry=deepNodes([status()]).find(n=>n.attrs?.bindtap==='load');
  assert.ok(retry);assert.match(text([status()]),/无法加载.*重新加载/);
  const again=f.page[retry.attrs.bindtap]();assert.equal(f.calls.at(-1).params.range,'week');
  f.calls.at(-1).resolve(payload(week,metrics));await again;
  assert.equal(f.page.data.board.metrics.net.value,'23');assert.match(text([status()]),/12月29日–2026年1月2日/);
  assert.doesNotMatch(text([status()]),/更新|重载|重新加载/);
  f.page.properties.financeSelection={range:'month',asOf};
 }
});
test('从当前未结待付余额点击到原明细才显示范围说明，邻近材料待核及待收不显示',async()=>{
 const f=home(),p=f.def.lifetimes.attached.call(f.page);
 f.calls[0].resolve(payload(month,{...facts,materialPayableReview:item(1,100)}));await p;
 f.page.toggleDetails();const nodes=deepNodes(f.draw()),note='待付已含报销款和已取消材料的未付款';
 assert.ok(!text(nodes).includes(note));
 for(const key of ['payable','materialPayableReview','receivable']){
  const ctl=nodes.find(n=>n.attrs?.['data-key']===key);assert.ok(ctl&&!ctl.attrs.disabled);
  f.page[ctl.attrs.bindtap](event({key}));
  const opened=new URL(f.opened.at(-1),'http://local');assert.equal(opened.searchParams.get('metric'),key);
  const d=fixture('miniprogram'+opened.pathname+'.js');d.page.onLoad(Object.fromEntries(opened.searchParams));
  const pending=d.page.load();d.calls[0].resolve({rows:[],total:0,cents:0,monthly:false,page:1,pageSize:20,period:month.period});await pending;
  assert.equal(d.page.data.ready,true);assert.equal(text(d.draw()).includes(note),key==='payable');
 }
});
test('快速切日/年丢弃迟到结果；换岗后不显示之前数据且未知金额不作零',async()=>{
 const f=home();let p=f.def.lifetimes.attached.call(f.page);
 f.calls[0].resolve(payload(month));await p;
 const slow=range(f,'day'), fast=range(f,'year');
 f.calls[2].resolve(payload(year));await fast;f.calls[1].resolve(payload(day,{...facts,received:item(2,99999)}));await slow;
 assert.equal(f.page.data.board.metrics.received.value,'25');
 p=f.page.load();f.actor.post={...f.actor.post,postId:'10',orgType:'headquarters'};
 f.calls[3].resolve(payload(year));await p;
 assert.equal(f.page.data.board.metrics.received.value,'—');
 f.page.metric(event({key:'received'}));assert.equal(f.opened.length,0);
});
test('旧后端只回显实时未结，月金额不冒充同周期金额',async()=>{
 const f=home(), p=f.def.lifetimes.attached.call(f.page);
 f.calls[0].reject({code:404});await new Promise(setImmediate);
 assert.equal(f.calls[1].url,'/franchise/home');
 f.calls[1].resolve({role:'finance',period:month.period,metrics:facts});await p;
 assert.equal(f.page.data.board.metrics.receivable.value,'120');
 assert.equal(f.page.data.board.metrics.received.value,'—');
 assert.match(text(f.draw()),/当前服务暂不支持日周月年统计/);
});
test('周跨年实收明细和客户退款、支出退回原单保留范围、符号与原编号',async()=>{
 const f=fixture('miniprogram/pages/home-metrics/index.js');
 const options={role:'finance',metric:'net',range:'week',asOf};
 f.page.onLoad(options);
 let p=f.page.load();
 const row={id:'35',source_id:'35',title:'退款',source_type:'refund',date:'2025-12-31',amount_cents:'-200'};
 f.calls[0].resolve({...week,key:'net',monthly:true,page:1,pageSize:30,...item(1,-200),rows:[row]});await p;
 assert.match(text(f.draw()),/2025年12月29日–2026年1月2日/);
 assert.equal(deepNodes(f.draw()).filter(n=>n.tag==='picker').length,0);
 assert.doesNotMatch(text(f.draw()),/当前/);
 await f.page.open(event({key:'refund:35'}));
 assert.match(f.opened[0],/metric=net&type=refund&id=35&range=week/);
 for(const [metric,delta,original] of [['net','-200','200'],['expenseRefund','100','100']]){
  const g=fixture('miniprogram/pages/home-metrics/record.js');
  g.page.onLoad({...options,metric,type:'refund',id:'35'});p=g.page.onShow();
  assert.equal(g.calls[0].params.range,'week');
  g.calls[0].resolve({...week,key:metric,type:'refund',id:'35',date:row.date,amount_cents:delta,original_cents:original});
  await p;assert.equal(g.page.data.row.metricAmount, Number(delta)/100+'');
 }
 p=f.page.load();f.calls[1].resolve({...week,key:'net',monthly:true,page:1,pageSize:30,...item(1,-200),
  rows:[{...row,date:'2025-12-28'}]});await p;
 assert.match(f.page.data.error,/所选期间/);
});
test('资金归集本周总览、明细与原单都传相同范围；老板旧入口不带 finance 范围',async()=>{
 const p=fixture('miniprogram/pages/admin/cash-ledger/index.js');
 p.page.onLoad({period:month.period,range:'week',asOf,rangeView:'finance'});
 const promise=p.page.onShow();
 assert.deepEqual(p.calls.map(c=>[c.url,c.params.rangeView,c.params.range,c.params.asOf]),[
  ['/franchise/finance/workbench/cash-overview','finance','week',asOf],
  ['/franchise/finance/workbench/cash-entries','finance','week',asOf]]);
 const row={id:'35',type:'EXPENSE_REFUND',date:'2025-12-31',groupKey:'company',title:'支出退回',amountCents:'100',netCashCents:'100'};
 p.calls[0].resolve({...week,revision:'r',month:{netCashCents:'100'},groups:[],asOf});
 p.calls[1].resolve({...week,groupKey:'ALL',pageNo:1,pageSize:30,total:1,list:[row],revision:'r'});
 await promise;
 assert.ok(deepNodes(p.draw()).some(n=>n.tag==='owner-header'&&n.attrs.title==='期间资金归集'));
 const entriesTab=deepNodes(p.draw()).find(n=>n.attrs?.bindtap==='group'&&n.attrs['data-key']==='ALL');
 assert.ok(entriesTab);p.page[entriesTab.attrs.bindtap](event({key:entriesTab.attrs['data-key']}));
 p.page.select(event({key:'EXPENSE_REFUND:35'}));
 const record=p.page.loadRevisions();
 assert.equal(p.calls[2].params.rangeView,'finance');assert.equal(p.calls[2].params.id,'35');
 p.calls[2].resolve({...week,row,receiptRevisions:[]});await record;
 assert.equal(p.page.data.recordVerified,true);
 p.page.openSource(event({action:'originalUrl'}));
 assert.match(p.opened[0],/metric=expenseRefund&type=refund&id=35&range=week/);
 const reconciliation=deepNodes(p.draw()).find(n=>n.attrs?.bindtap==='openLedger');
 assert.ok(reconciliation);assert.match(text([reconciliation]),/月度流水与对账/);
 p.page[reconciliation.attrs.bindtap]();
 assert.match(p.opened[1],/view=flows&tab=ledger&month=2026-01$/);
 const owner=fixture('miniprogram/pages/admin/cash-ledger/index.js');owner.actor.post.roleCode='boss';
 owner.page.onLoad({period:month.period,range:'week',asOf});
 const pending=owner.page.onShow();
 assert.equal(owner.calls[0].params.range,'week');assert.ok(!Object.hasOwn(owner.calls[0].params,'rangeView'));
 owner.calls.forEach(c=>c.reject(new Error('test finish')));await pending;
});
