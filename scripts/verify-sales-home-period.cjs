const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm'), path=require('node:path');
const Business=require('../miniprogram/utils/business-home-period');
const Home=require('../miniprogram/utils/home-metrics');
const sourceUrl=require('../miniprogram/utils/home-source-url');
const {render}=require('./role-page-runtime.cjs');
const api='/franchise/home/business-period';
const week={role:'business',range:'week',asOf:'2026-03-01',startDate:'2026-02-23',endDateExclusive:'2026-03-02'};
const month={...week,range:'month',startDate:'2026-03-01'};
const year={...week,range:'year',startDate:'2026-01-01'};
const day={...week,range:'day',startDate:'2026-03-01'};
const number=(total,cents=0)=>({total,centsExact:String(cents)});
const facts=(signed=65000000)=>({signed:number(1,signed),customerNet:number(2,19500000),newCustomers:number(1),visits:number(1),
 publications:number(0),followups:{...number(1),overdue_count:1},handover:number(0)});

function runtime(file,component=false){
 const state={now:Date.parse('2026-03-01T01:00:00Z'),post:{postId:'p1',userId:'u1',orgId:'one',tenantId:'tenant',roleCode:'sales',orgType:'store'},session:1};
 const calls=[], opened=[];
 const http={token:()=>state.post?'session':'',currentPostId:()=>state.post?.postId,sessionGeneration:()=>state.session,currentUserId:()=>state.post?.userId,
  tenantId:()=>state.post?.tenantId, requestGuard:()=>()=>true,
  get(url,params,opts){return new Promise((resolve,reject)=>calls.push({url,params,opts,resolve,reject}));}};
 const auth={currentApiPost:()=>state.post};
 const oldHome={...Home,currentPeriod:()=> '2026-03',
  load:(role,period)=>http.get('/franchise/home',{role,period}),
  details:(role,period,key,page)=>http.get('/franchise/home/metrics/'+key,{role,period,page})};
 const scope=()=>JSON.stringify([state.session,state.post]);
 let definition;
 const baseRequire=name=>{
  if(name.endsWith('/home-metrics'))return oldHome;
  if(name.endsWith('/business-home-period'))return Business;
  if(name.endsWith('/api-scope'))return scope;
  if(name.endsWith('/http'))return http;
  if(name.endsWith('/auth'))return auth;
  if(name.endsWith('/home-source-url'))return sourceUrl;
  if(name.endsWith('/page-navigation'))return {open:url=>opened.push(url)};
  if(name.endsWith('/finance-date'))return require('../miniprogram/utils/finance-date');
  if(name==='./owner-display')return require('../miniprogram/pages/home-metrics/owner-display');
  throw Error(name);
 };
 const define=d=>definition=d;
 class FixtureDate extends Date{constructor(...args){super(...(args.length?args:[state.now]));}static now(){return state.now;}}
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{Component:define,Page:define,require:baseRequire,Date:FixtureDate});
 const page={...(component?definition.methods:definition),data:JSON.parse(JSON.stringify(definition.data)),
  properties:component?{role:'business',businessPeriod:true}:{},setData(p){Object.assign(this.data,p);}};
 return{state,calls,opened,page,definition};
}
const open=(p,key)=>p.metric({currentTarget:{dataset:{key}}});
const select=(p,range)=>p.changeBusinessRange({detail:{value:range}});
const graph=nodes=>nodes.flatMap(n=>[n,...graph(n.children)]);
const txt=nodes=>graph(nodes).map(n=>n.text||'').join('');
const fixture=()=>runtime('miniprogram/components/home-overview/index.js',true);
function detail(key='customerNet',w=week){
 const f=runtime('miniprogram/pages/home-metrics/index.js');
 f.page.onLoad({role:'business',metric:key,period:'2026-03',range:w.range,asOf:w.asOf});
 return f;
}
const receipt=(id,date='2026-02-24')=>({id,source_id:id,source_type:'receipt',customer_id:'12',title:'收款 '+id,date,amount_cents:'200000'});
const payout={...receipt('601','2026-03-01'),source_type:'refund',title:'客户退款',amount_cents:'-5000'};
const rows=(key,w,entries,override={})=>({...w,key,monthly:!Business.currentKeys.includes(key),page:1,pageSize:30,
 ...number(entries.length,195000),rows:entries,note:'按各笔实际发生日核对',...override});
async function homeValue(f,cents){const promise=f.definition.lifetimes.attached.call(f.page);f.calls[0].resolve({...month,metrics:facts(cents)});await promise;}

test('业务新入口默认月，实际期间下两大三小与经营快照分开，保留下一块原待办及导航',async()=>{
 const f=fixture();await homeValue(f);
 assert.equal(f.calls[0].url,api);assert.equal(f.calls[0].params.range,'month');
 assert.equal(f.calls[0].params.includeCurrent,true);
 const view=render(path.resolve('miniprogram/components/home-overview/index.wxml'),{...f.page.data,...f.page.properties});
 assert.deepEqual(graph(view).filter(n=>n.attrs?.class?.split(' ').includes('range-choice')).map(n=>n.attrs['data-range']),['day','week','month','year']);
 assert.deepEqual(graph(view).filter(n=>n.attrs?.bindtap==='metric').map(n=>n.attrs['data-key']),
  ['signed','customerNet','newCustomers','visits','publications','followups','handover']);
 for(const part of ['业务概览','合同签约额','净回款','新增客户','实际接待','发布内容','1 单合同','财务已核实','逾期 1'])assert.ok(txt(view).includes(part),part);
 assert.doesNotMatch(txt(view),/待确认预算|设计办理中|跟进商机|3月1日/);
 assert.equal(f.page.data.board.metrics.publications.value,'0');
 assert.equal(f.page.data.board.metrics.signed.value,'65');
 open(f.page,'signed');
 assert.equal(f.opened.at(-1),'/pages/home-metrics/index?role=business&metric=signed&period=2026-03&range=month&asOf=2026-03-01');
 const src=fs.readFileSync('miniprogram/pages/business/index.wxml','utf8');
 assert.match(src,/role="business" business-period="\{\{true\}\}"/);
 assert.match(src,/template is="businessTodos"/);
 assert.match(src,/常用功能/);assert.match(src,/最近办理/);
});

test('日周年只换发生量，同范围快照和过时响应不串列',async()=>{
 const f=fixture();await homeValue(f);
 const last=select(f.page,'year'),weekLoad=select(f.page,'week');
 assert.equal(f.calls[1].params.includeCurrent,false);assert.equal(f.calls[2].params.includeCurrent,false);
 assert.equal(f.page.data.board.metrics.signed.value,'—');assert.equal(f.page.data.businessWindow,null);
 assert.equal(f.page.data.board.metrics.followups.value,'1');
 f.calls[2].resolve({...week,metrics:{...facts(130000000),followups:number(77)}});await weekLoad;
 f.calls[1].resolve({...year,metrics:facts(90000000)});await last;
 assert.equal(f.page.data.businessWindow.label,'2月23日–3月1日');
 assert.equal(f.page.data.board.metrics.signed.value,'130');
 assert.equal(f.page.data.board.metrics.followups.value,'1');
 const dayLoad=select(f.page,'day');f.calls[3].resolve({...day,metrics:facts(-5000)});await dayLoad;
 assert.equal(f.page.data.board.metrics.signed.value,'-50');
 open(f.page,'customerNet');assert.match(f.opened.at(-1),/range=day&asOf=2026-03-01$/);
});

test('跨店/换岗、后端旧版本、401/403均不能拿旧数据当所选业务量',async()=>{
 const f=fixture();await homeValue(f);
 const last=f.page.load();f.state.post={...f.state.post,orgId:'two',postId:'p2'};
 f.calls[1].resolve({...month,metrics:facts(77777777)});await last;
 assert.equal(f.page.data.board.metrics.signed.known,false);assert.equal(f.page.data.board.metrics.followups.known,false);
 const newer=f.page.load();f.calls[2].resolve({...month,metrics:facts()});await newer;
 const denied=f.page.load();f.calls[3].reject({code:1116000000});await denied;
 assert.equal(f.page.data.board.metrics.signed.known,false);assert.equal(f.page.data.businessWindow,null);
 assert.equal(f.calls.length,4);
 const lag=select(f.page,'week');f.calls[4].reject({statusCode:404,code:404});
 await new Promise(setImmediate);
 assert.equal(f.calls[5].url,'/franchise/home');assert.equal(f.calls[5].params.period,'2026-03');
 f.calls[5].resolve({role:'business',period:'2026-03',metrics:facts(999999999)});await lag;
 assert.equal(f.page.data.board.metrics.signed.value,'—');
 assert.equal(f.page.data.board.metrics.followups.value,'1');
 assert.match(f.page.data.error,/不支持日周月年/);
 open(f.page,'signed');assert.equal(f.opened.length,0);
 open(f.page,'followups');assert.match(f.opened.at(-1),/metric=followups&period=2026-03$/);
 const incompatible=f.page.load();f.calls[6].resolve({role:'business',period:'2026-03',metrics:facts()});await incompatible;
 assert.equal(f.page.data.board.metrics.signed.value,'—');
});

test('周跨月净回款明细及退款原单同一锚点，历史月明细保持同样的范围校验',async()=>{
 const f=detail();let pending=f.page.load();
 assert.equal(f.calls[0].url,api+'/metrics/customerNet');
 assert.equal(f.calls[0].params.range,'week');assert.equal(f.calls[0].params.asOf,'2026-03-01');
 f.calls[0].resolve(rows('customerNet',week,[payout,receipt('501'),receipt('502')]));await pending;
 assert.equal(f.page.data.intervalLabel,'2月23日–3月1日');
 assert.equal(f.page.data.rows[1].amountText,f.page.data.rows[2].amountText);
 await f.page.open({currentTarget:{dataset:{key:'receipt:502'}}});
 assert.equal(f.opened.at(-1),'/pages/home-metrics/record?role=business&metric=customerNet&type=receipt&id=502&range=week&asOf=2026-03-01');
 await f.page.open({currentTarget:{dataset:{key:'refund:601'}}});
 assert.match(f.opened.at(-1),/type=refund&id=601&range=week/);
 pending=f.page.month({detail:{value:'2026-02'}});
 assert.equal(f.calls[1].params.asOf,'2026-02-28');assert.equal(f.calls[1].params.range,'month');
 assert.equal(f.page.data.rows.length,0);
 f.calls[1].resolve(rows('customerNet',{...month,asOf:'2026-02-28',startDate:'2026-02-01',endDateExclusive:'2026-03-01'},[receipt('501')]));await pending;
 assert.equal(f.page.data.intervalLabel,'2月1日–28日');
 assert.equal(f.page.data.historicalLimit,'2026-03');
 assert.match(f.page.data.rows[0].url,/range=month&asOf=2026-02-28$/);
 f.page.month({detail:{value:'2026-04'}});assert.equal(f.calls.length,2);
});

test('内容发布走发布记录编号而非作品，实际接待明细续办原客户',async()=>{
 const f=detail('publications');let pending=f.page.load();
 f.calls[0].resolve(rows('publications',week,[{id:'801',source_id:'902',source_type:'publication',date:'2026-02-23'}]));await pending;
 assert.equal(f.page.data.rows[0].url,'/pages/studio/index?view=detail&record=801');
 const visit=detail('visits');pending=visit.page.load();
 visit.calls[0].resolve(rows('visits',week,[{id:'16',source_id:'16',source_type:'customer',customer_id:'16',date:'2026-03-01'}]));await pending;
 assert.equal(visit.page.data.rows[0].url,'/pages/workflow/index?view=customer&id=16');
 visit.page.collectVisit();assert.equal(visit.opened.pop(),'/pages/customers/index');
});

test('明细页拒绝错期、重页、跨范围日期，以及切身份期间迟到的真实形状回执',async()=>{
 const f=detail();const entries=Array.from({length:30},(_,i)=>receipt(String(501+i)));
 let pending=f.page.load();
 f.calls[0].resolve(rows('customerNet',week,entries,{total:31}));await pending;
 assert.equal(f.page.data.more,true);assert.equal(f.page.data.rows.length,30);
 pending=f.page.more();assert.equal(f.calls[1].params.page,2);
 f.calls[1].resolve(rows('customerNet',week,[receipt('500')],{total:31,page:2}));await pending;
 assert.equal(f.page.data.rows.length,31);
 pending=f.page.load();f.calls[2].resolve(rows('customerNet',week,entries,{total:31}));await pending;
 pending=f.page.more();f.calls[3].resolve(rows('customerNet',week,[entries[0]],{total:31,page:2}));await pending;
 assert.equal(f.page.data.rows.length,0);assert.match(f.page.data.error,/已变化/);
 pending=f.page.retry();f.calls[4].resolve(rows('customerNet',month,[receipt('501','2026-03-01')]));await pending;
 assert.equal(f.page.data.rows.length,0);assert.match(f.page.data.error,/所选期间/);
 pending=f.page.load();f.calls[5].resolve(rows('customerNet',week,[receipt('501','2026-03-02')]));await pending;
 assert.equal(f.page.data.rows.length,0);assert.match(f.page.data.error,/所选期间/);
 pending=f.page.load();f.state.post={...f.state.post,orgId:'two',postId:'p2'};
 f.calls[6].resolve(rows('customerNet',week,[receipt('501')]));await pending;
 assert.equal(f.page.data.rows.length,0);assert.match(f.page.data.error,/身份已变化/);
});

test('资金原单用实际原编号、方向、发生日与统计期；不按同额替换',async()=>{
 const f=runtime('miniprogram/pages/home-metrics/record.js');
 const options={role:'business',metric:'customerNet',type:'receipt',id:'502',range:'week',asOf:'2026-03-01'};
 f.page.onLoad(options);
 let pending=f.page.onShow();assert.equal(f.calls[0].url,api+'/metrics/customerNet/record');assert.equal(f.calls[0].params.id,'502');
 f.calls[0].resolve({...week,id:'501',type:'receipt',date:'2026-02-24',original_cents:200000});await pending;
 assert.equal(f.page.data.row,null);assert.match(f.page.data.error,/不符/);
 pending=f.page.onShow();f.calls[1].resolve({...week,id:'502',type:'receipt',date:'2026-02-24',original_cents:200000});await pending;
 assert.equal(f.page.data.title,'收款原单');assert.equal(f.page.data.row.original,'2,000');
 pending=f.page.onShow();f.state.post={...f.state.post,orgId:'two',postId:'p2'};
 f.calls[2].resolve({...week,id:'502',type:'receipt',date:'2026-02-24',original_cents:200000});await pending;
 assert.equal(f.page.data.row,null);
 f.page.onLoad({...options,asOf:'2026-02-29'});await f.page.onShow();assert.equal(f.calls.length,3);assert.match(f.page.data.error,/期间无效/);
});

test('客户端仅核验服务返回的真实日期，日周年不是滚动7/30，未知范围不会落成0',()=>{
 assert.equal(Business.readOverview({...week,metrics:facts()},'week',true).window.startDate,'2026-02-23');
 assert.throws(()=>Business.readOverview({...week,startDate:'2026-02-24',metrics:facts()},'week',true),/不符/);
 assert.throws(()=>Business.readOverview({...month,endDateExclusive:'2026-04-01',metrics:facts()},'month',true),/不符/);
 assert.equal(Business.anchorForMonth('2024-02','2026-03-01'),'2024-02-29');
 assert.equal(Business.anchorForMonth('2026-04','2026-03-01'),'');
 assert.equal(Business.board().metrics.signed.value,'—');
});

test('换期间只更新业务卡，不插入推开概览与下方内容的状态行',async()=>{
 const f=fixture();await homeValue(f);
 const packageView=()=>graph(render(path.resolve('miniprogram/components/home-overview/index.wxml'),{...f.page.data,...f.page.properties}));
 const status=()=>packageView().find(n=>n.attrs?.class?.split(' ').includes('overview-status'));
 const slots=()=>packageView().filter(n=>n.attrs?.class?.split(' ').includes('metric-caption')).length;
 const idle=status().attrs.class.trim().split(/\s+/)[0],count=slots();
 const wait=select(f.page,'week');
 assert.equal(status().attrs.class.trim().split(/\s+/)[0],idle);
 assert.equal(slots(),count);
 assert.equal(f.page.data.board.metrics.signed.known,false);assert.equal(f.page.data.businessWindow,null);
 open(f.page,'signed');assert.equal(f.opened.length,0);
 f.calls[1].reject({statusCode:503});await wait;
 assert.equal(status().attrs.class.trim().split(/\s+/)[0],idle);assert.equal(slots(),count);
 assert.match(txt([status()]),/概览暂时无法加载/);
 const css=fs.readFileSync('miniprogram/components/home-overview/index.wxss','utf8');
 assert.match(css,/\.business-period-card \.overview-status,\.business-period-card \.overview-status\.active\{[^}]*min-height:/);
});

test('业务金额冷切换显示等高加载块，热切换只复用同岗同日近20秒的精确期间',async()=>{
 const f=fixture();await homeValue(f,6100000);
 const source=path.resolve('miniprogram/components/home-overview/index.wxml');
 const draw=()=>graph(render(source,{...f.page.data,...f.page.properties}));
 let p=select(f.page,'week');
 const cold=draw();
 assert.equal(cold.filter(n=>n.attrs?.class==='metric-pending').length,5);
 assert.equal(cold.filter(n=>n.attrs?.class==='metric-unit').length,0);
 open(f.page,'signed');assert.equal(f.opened.length,0);
 f.calls.at(-1).resolve({...week,metrics:facts(-1200)});await p;
 assert.equal(f.page.data.board.metrics.signed.value,'-12');
 await select(f.page,'month');
 assert.equal(f.calls.length,2);
 assert.equal(f.page.data.board.metrics.signed.value,'6.1');
 open(f.page,'signed');assert.match(f.opened.at(-1),/range=month&asOf=2026-03-01$/);
 await select(f.page,'week');assert.equal(f.page.data.board.metrics.signed.value,'-12');
 f.state.now+=20001;
 p=select(f.page,'month');assert.equal(f.calls.length,3);
 f.calls.at(-1).resolve({...month,metrics:facts(6230000)});await p;
 f.state.post={...f.state.post,permissions:['changed']};
 p=select(f.page,'week');assert.equal(f.calls.at(-1).params.includeCurrent,true);
 assert.equal(f.page.data.businessWindow,null);
 f.calls.at(-1).reject({statusCode:403});await p;
 assert.equal(f.page.data.board.metrics.signed.known,false);
 f.state.now+=86400000;
 p=select(f.page,'month');assert.equal(f.calls.length,5);
 assert.equal(f.page.data.businessWindow,null);
 f.calls.at(-1).resolve({...month,asOf:'2026-03-02',endDateExclusive:'2026-03-03',metrics:facts(0)});await p;
 assert.equal(f.page.data.board.metrics.signed.value,'0');
});

test('晚到的同任职拒绝清掉回点复用的指标与明细，热切未发新请求不能当授权',async()=>{
 const f=fixture();await homeValue(f);
 const weekRead=select(f.page,'week');
 await select(f.page,'month');assert.equal(f.calls.length,2);
 assert.equal(f.page.data.board.metrics.signed.known,true);
 f.calls[1].reject({statusCode:403});await weekRead;
 assert.equal(f.page.data.board.metrics.signed.known,false);
 assert.equal(f.page.data.board.metrics.followups.known,false);
 assert.equal(f.page.data.businessWindow,null);
 assert.match(f.page.data.error,/当前身份无法/);
 open(f.page,'signed');open(f.page,'followups');assert.equal(f.opened.length,0);
 const retry=f.page.load();assert.equal(f.calls[2].params.includeCurrent,true);
 f.calls[2].resolve({...month,metrics:facts()});await retry;
 assert.equal(f.page.data.board.metrics.signed.known,true);
});

test('晚到旧任职拒绝不清新任职，新精确验证的日期读也不被更早的拒绝覆盖',async()=>{
 for(const changePost of [false,true]){
  const f=fixture();await homeValue(f);
  const stale=select(f.page,'week');
  if(changePost)f.state.post={...f.state.post,postId:'new-post',orgId:'new-org'};
  const current=select(f.page,'day');
  f.calls[2].resolve({...day,metrics:facts(8700000)});await current;
  f.calls[1].reject({statusCode:403});await stale;
  assert.equal(f.page.data.businessWindow.range,'day');
  assert.equal(f.page.data.board.metrics.signed.value,'8.7');
  open(f.page,'signed');assert.match(f.opened.at(-1),/range=day&asOf=2026-03-01$/);
 }
});

test('北京时间已经跨日：形状完整的旧日回包不上板不进原单，同日期重试才显示',async()=>{
 const f=fixture();f.state.now=Date.parse('2026-03-01T16:01:00Z');
 const boot=f.definition.lifetimes.attached.call(f.page);
 f.calls[0].resolve({...month,metrics:facts(7200000)});await boot;
 assert.equal(f.page.data.businessWindow,null);
 assert.equal(f.page.data.board.metrics.signed.known,false);
 assert.match(f.page.data.error,/概览暂时无法加载/);
 open(f.page,'signed');assert.equal(f.opened.length,0);
 const retry=f.page.load();
 f.calls[1].resolve({...month,asOf:'2026-03-02',endDateExclusive:'2026-03-03',metrics:facts(7200000)});await retry;
 assert.equal(f.page.data.board.metrics.signed.value,'7.2');
 open(f.page,'signed');assert.match(f.opened.at(-1),/range=month&asOf=2026-03-02$/);
});
