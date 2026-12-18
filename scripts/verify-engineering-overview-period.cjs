const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {render}=require('./role-page-runtime.cjs');
const modelHomePath=path.resolve('miniprogram/utils/home-metrics.js');
const resolution=require('node:module').createRequire(modelHomePath);
const base='miniprogram/pages/build/';
const endpoint='/franchise/home/engineering-period';
const scope=(storeId='100',postId='71')=>({orgId:storeId,postId,orgType:'store',roleCode:'engineer'});
const asOf='2026-03-01';
const ranges={day:asOf,month:asOf,week:'2026-02-23',year:'2026-01-01'};
const sample=(range='month',post=scope())=>({
 role:'engineering',storeId:post.orgId,postId:post.postId,range,asOf,today:asOf,
 startDate:ranges[range],endDateExclusive:'2026-03-02'
});
const board=(range='month',changes={},post=scope())=>({...sample(range,post),metrics:{
 nodes:{planned:2,completed:1,overdue:1},
 unreceived:{total:2,reviewCount:0,amountCents:'6800'},materialBudget:'NO_COMPARABLE_BUDGET',...changes
}});
const moneyRow=(id='9223372036854775807',changed={})=>({
 id,projectId:'9007199254740993',title:'合成项目',label:'合同阶段',dueOn:'2026-02-24',contractId:'8101',
 planVersion:2,stage:'STAGE_1',amountCents:'3400',...changed
});
const nodeRow=(id='9223372036854775727',changed={})=>({id,projectId:'9007199254740993',title:'合成项目',label:'基础施工',dueOn:'2026-02-25',
 milestone:'TOPPING',legacyPlan:false,status:'PENDING',overdue:true,completedOn:null,...changed});
const evt=(key,value)=>({currentTarget:{dataset:{[key]:value}}});
const flat=list=>list.flatMap(node=>[node,...flat(node.children)]);
const words=node=>(node.text||'')+node.children.map(words).join('');
const tick=async()=>{for(let i=0;i<3;i++)await new Promise(setImmediate);};

function setup(){
 const state={post:scope(),generation:1},pending=[],urls=[];
 const http={token:()=>state.post?'fixture':null,get(url,body){return new Promise((resolve,reject)=>{
   pending.push({url,body,resolve,reject});
 });}};
 const auth={currentApiPost:()=>state.post};
 const h={exports:{}};
 vm.runInNewContext(fs.readFileSync(modelHomePath,'utf8'),{module:h,require:n=>n==='../api/http'?http:n==='./account'
  ?{localDate:()=>asOf}:n==='./receivable-read-view'?{read:http.get}:resolution(n)});
 const model={exports:{}};
 vm.runInNewContext(fs.readFileSync(base+'engineering-period.js','utf8'),{module:model,require:n=>n.endsWith('/http')?http
  :n.endsWith('/auth')?auth:n.endsWith('api-scope')?()=>JSON.stringify([state.post,state.generation]):h.exports});
 const Period=model.exports;
 function make(file,type){
  let config;
  vm.runInNewContext(fs.readFileSync(base+file,'utf8'),{
   [type]:value=>{config=value;},require:n=>n.includes('engineering-period')?Period
    :n.includes('home-metrics')?h.exports:{open:url=>urls.push(url)}
  });
  const page={...config,...config.methods,properties:{active:true},data:JSON.parse(JSON.stringify(config.data)),
   setData(patch){Object.assign(this.data,patch);}};
  return [config,page];
 }
 const take=(url,last=false)=>{
  const possible=pending.filter(p=>p.url===url);
  const request=last?possible.at(-1):possible[0];
  assert.ok(request,'expect request '+url);pending.splice(pending.indexOf(request),1);return request;
 };
 return {state,Period,pending,urls,take,make};
}
const card=(c,key)=>c.data.metrics.find(item=>item.key===key);
const current=(post=scope())=>({role:'engineering',storeId:post.orgId,postId:post.postId,today:asOf,current:{building:2,preparing:0,receiving:1}});

test('工程首页使用单卡实际布局，日周月年、三项现时及两行四格；不移除其他功能',async()=>{
 const f=setup(),[config,c]=f.make('overview/index.js','Component');
 config.lifetimes.attached.call(c);
 config.pageLifetimes.show.call(c);
 assert.equal(f.pending.length,2);
 f.take(endpoint+'/current').resolve(current());
 f.take(endpoint).resolve(board());
 await tick();
 assert.equal(c.data.range,'month');
 assert.equal(c.data.dateLabel,'3月1日');
 assert.deepEqual(Array.from(c.data.current,t=>[t.label,t.value]),[['在建项目','2'],['待开工','0'],['待接收','1']]);
 assert.deepEqual(Array.from(c.data.metrics,t=>[t.label,t.value,t.caption]),[
  ['逾期节点','1',''],['节点完成率','50','1 / 2 个已完成'],['材料预算差额','—','暂无可比预算'],['未收款','68','本期到期未收']]);
 const nodes=flat(render(path.resolve(base+'overview/index.wxml'),c.data));
 const has=name=>nodes.filter(n=>n.attrs?.class?.split(' ').includes(name));
 assert.equal(has('eng-overview').length,1);
 assert.deepEqual(has('eng-range').map(words),['日','周','月','年']);
 assert.equal(has('selected')[0].attrs['data-range'],'month');
 assert.equal(has('eng-current').length,3);
 assert.equal(has('eng-fact').length,4);
 assert.equal(has('eng-fact')[2].attrs.disabled,true);
 assert.ok(!/近7天节点|待交付|待到货|本月交付/.test(words(has('eng-overview')[0])));
 const style=fs.readFileSync(base+'overview/index.wxss','utf8');
 for(const rule of ['\\.eng-ranges \\.eng-range','\\.eng-facts-grid \\.eng-fact','\\.eng-current-grid \\.eng-current'])
  assert.match(style,new RegExp(rule+'\\{[^}]*min-height:44px'));
 const entry=fs.readFileSync(base+'home/index.wxml','utf8');
 assert.doesNotMatch(entry,/按合同建档|eng-create-entry/);
 for(const item of ['engineering-overview','today-todos','常用功能','重点项目','custom-tab-bar'])
  assert.ok(entry.includes(item));
 c.openCurrent(evt('key','receiving'));
 assert.equal(f.urls.at(-1),'/pages/home-metrics/index?role=engineering&metric=receiving&period=2026-03');
 c.openPeriod(evt('key','materialBudget'));assert.equal(f.urls.length,1);
 c.openPeriod(evt('key','unreceived'));
 assert.match(f.urls.at(-1),/overview-detail\/index\?key=unreceived&range=month&asOf=2026-03-01&storeId=100&postId=71$/);
});

test('材料预算差额：日周月年无同期口径不推断项目未建，加载或失败也不显示假值',async()=>{
 const f=setup(),[config,c]=f.make('overview/index.js','Component');
 config.lifetimes.attached.call(c);
 f.take(endpoint+'/current').resolve(current());
 const budget=()=>flat(render(path.resolve(base+'overview/index.wxml'),c.data)).find(n=>n.attrs?.['data-key']==='materialBudget');
 for(const range of ['month','day','week','year']){
  if(range!=='month')c.select(evt('range',range));
  assert.equal(card(c,'materialBudget').caption,'');
  f.take(endpoint).resolve(board(range));await tick();
  const item=budget();
  assert.match(words(item),/暂无可比预算/);
  assert.doesNotMatch(words(item),/待建|未建|0%/);
  assert.equal(item.attrs.disabled,true);
  c.openPeriod(evt('key','materialBudget'));
 }
 c.select(evt('range','month'));
 f.take(endpoint).reject({statusCode:503});await tick();
 assert.equal(card(c,'materialBudget').caption,'');
 assert.equal(card(c,'materialBudget').value,'—');
 assert.deepEqual(f.urls,[]);
});

test('切期间不重读待办或现时三项；乱序旧范围/旧店不会覆盖，失权清空',async()=>{
 const f=setup(),[config,c]=f.make('overview/index.js','Component');
 config.lifetimes.attached.call(c);
 const now=f.take(endpoint+'/current'),first=f.take(endpoint);
 const week=c.select(evt('range','week')),second=f.take(endpoint);
 const year=c.select(evt('range','year')),third=f.take(endpoint);
 assert.ok([first,second,third].every(p=>p.url===endpoint));
 assert.deepEqual([first.body.range,second.body.range,third.body.range],['month','week','year']);
 assert.equal(f.pending.length,0);
 third.resolve(board('year'));await year;
 second.resolve(board('week',{nodes:{planned:10,completed:0,overdue:10}}));await week;
 first.resolve(board());now.resolve(current());await tick();
 assert.equal(c.data.dateLabel,'2026年1月1日–3月1日');
 assert.equal(card(c,'overdueNodes').value,'1');
 assert.equal(c.data.current[0].value,'2');
 const old=c.select(evt('range','week')),reply=f.take(endpoint);
 f.state.post=scope('200','72');f.state.generation++;
 reply.resolve(board('week'));await old;
 assert.equal(c.data.range,'month');assert.equal(c.data.current[0].value,'—');assert.equal(card(c,'unreceived').value,'—');
 c.openPeriod(evt('key','unreceived'));assert.deepEqual(f.urls,[]);
 const latest=c.refresh();
 f.take(endpoint+'/current').resolve(current(f.state.post));
 f.take(endpoint).reject({statusCode:403});await latest;await tick();
 assert.deepEqual(Array.from(c.data.current,t=>t.value),['—','—','—']);
 assert.match(c.data.error,/岗位无法/);
});

test('旧后端仅保留原当前三个状态；未知日期/金额不显示零，真实空区间才显示零',async()=>{
 const f=setup(),[config,c]=f.make('overview/index.js','Component');
 config.lifetimes.attached.call(c);
 f.take(endpoint+'/current').reject({statusCode:404});
 f.take(endpoint).reject({statusCode:404});
 await tick();
 f.take('/franchise/home').resolve({role:'engineering',period:'2026-03',asOf,
  metrics:{building:{total:2},preparing:{total:1},receiving:{total:0},projectDue:{total:1,cents:270000}}});
 await tick();
 assert.equal(c.data.current[0].value,'2');assert.equal(card(c,'unreceived').value,'—');
 assert.match(c.data.error,/暂不支持/);
 assert.throws(()=>f.Period.periodResult({...board('week'),startDate:asOf},f.Period.context(),'week'),/日期不符/);
 assert.throws(()=>f.Period.periodResult(board('day',{unreceived:{total:1,reviewCount:0,amountCents:'0'}}),f.Period.context(),'day'),/不完整/);
 const empty=f.Period.periodResult(board('day',{nodes:{completed:0,planned:0,overdue:0},
  unreceived:{total:0,reviewCount:0,amountCents:'0'}}),f.Period.context(),'day');
 assert.equal(empty.tiles[1].value,'—');assert.equal(empty.tiles[1].caption,'无应完成节点');
 assert.equal(empty.tiles[3].value,'0');assert.equal(empty.tiles[3].unit,'元');
 const review=f.Period.periodResult(board('day',{unreceived:{total:0,reviewCount:2,amountCents:'0'}}),f.Period.context(),'day');
 assert.equal(review.tiles[3].value,'—');assert.equal(review.tiles[3].caption,'2 期待核');
});

test('回查精确工程、合同、期次版本及选定区间；失效或岗位切换不跳原单',async()=>{
 const f=setup(),[,p]=f.make('overview-detail/index.js','Page');
 p.onLoad({...sample('week'),key:'unreceived'});
 const first=p.onShow(),url=endpoint+'/metrics/unreceived';
 const row=moneyRow(),other=moneyRow('9223372036854775806');
 f.take(url).resolve({...sample('week'),key:'unreceived',page:1,pageSize:30,summary:{total:2,reviewCount:0,amountCents:'6800'},rows:[row,other]});
 await first;
 assert.equal(p.data.dateLabel,'2月23日–3月1日');
 const click=p.open(evt('id',other.id)),r=f.take(url+'/record');
 assert.equal(r.body.id,other.id);assert.equal(r.body.projectId,other.projectId);assert.equal(r.body.planVersion,2);assert.equal(r.body.asOf,asOf);
 r.resolve({...sample('week'),key:'unreceived',row:other});await click;
 assert.match(f.urls.at(-1),new RegExp('installmentId='+other.id+'&stage=STAGE_1&contractId=8101&installmentVersion=2&metricOriginal=1&metricStoreId=100&metricPostId=71$'));
 const swapped=p.open(evt('id',row.id));
 f.take(url+'/record').resolve({...sample('week'),key:'unreceived',row:other});await swapped;
 assert.equal(f.urls.length,1);assert.equal(p.data.rows.length,0);assert.match(p.data.error,/原单已变化/);
 const refetch=p.retry();
 f.take(url).resolve({...sample('week'),key:'unreceived',page:1,pageSize:30,summary:{total:2,reviewCount:0,amountCents:'6800'},rows:[row,other]});
 await refetch;
 const late=p.open(evt('id',row.id));f.state.post=scope('101','72');
 f.take(url+'/record').resolve({...sample('week'),key:'unreceived',row});
 await late;assert.equal(f.urls.length,1);assert.equal(p.data.rows.length,0);assert.match(p.data.error,/身份已变化/);
});

test('明细分页只接当前日期和岗位，不接受重复原号；真开工节点按原号进入原入口',async()=>{
 const f=setup(),[,p]=f.make('overview-detail/index.js','Page');
 p.onLoad({...sample('week'),key:'overdueNodes'});
 const url=endpoint+'/metrics/overdueNodes',prev=p.onShow();
 const summary={planned:31,overdue:31,completed:0};
 const page=(n,rows)=>({...sample('week'),key:'overdueNodes',page:n,pageSize:30,rows,summary});
 const rows=Array.from({length:30},(_,i)=>nodeRow(String(300+i),i===0?{milestone:'START'}:{}));
 f.take(url).resolve(page(1,rows));await prev;assert.equal(p.data.more,true);
 let next=p.more();
 assert.equal(f.pending[0].body.page,2);
 f.take(url).resolve(page(2,[nodeRow('330')]));await next;
 assert.equal(p.data.rows.length,31);assert.equal(p.data.more,false);
 const start=p.open(evt('id','300'));f.take(url+'/record').resolve({...sample('week'),key:'overdueNodes',row:rows[0]});await start;
 assert.match(f.urls.at(-1),/id=9007199254740993&view=start&nodeId=300&metricOriginal=1&metricStoreId=100&metricPostId=71$/);
 const refresh=p.retry();f.take(url).resolve(page(1,rows));await refresh;
 next=p.more();f.take(url).resolve(page(2,[rows[0]]));await next;
 assert.equal(p.data.rows.length,0);assert.match(p.data.error,/变化/);
});

test('原工程收款页验证收到的合同和期次版本，不选择其他阶段',()=>{
 const Hub=require('../miniprogram/pages/build/project-home');
 const stage={stage:'STAGE_1',stageId:'9223372036854775807',planVersion:2,expectedCents:8000,confirmedCents:0,remainingCents:8000};
 const bundle={detail:{saleContractId:'8101'},collections:{stages:[stage]}};
 const options={metricOriginal:'1',stage:'STAGE_1',contractId:'8101',installmentId:stage.stageId,installmentVersion:'2'};
 assert.equal(Hub.item(options,'collection',bundle).installmentId,stage.stageId);
 for(const changed of [{contractId:'8103'},{installmentVersion:'1'},{installmentId:'72'},{stage:'SIGN_AFTER'},{installmentVersion:''}])
  assert.throws(()=>Hub.item({...options,...changed},'collection',bundle),/期次/);
 assert.equal(Hub.item({stage:'STAGE_1'},'collection',bundle).installmentId,stage.stageId,'原入口不受影响');
});

test('工程期间加载及失败复用固定状态和四格附注槽，只显示有效期间原单',async()=>{
 const f=setup(),[config,c]=f.make('overview/index.js','Component');
 config.lifetimes.attached.call(c);
 f.take(endpoint+'/current').resolve(current());f.take(endpoint).resolve(board());await tick();
 const parts=()=>flat(render(path.resolve(base+'overview/index.wxml'),c.data));
 const count=k=>parts().filter(n=>n.attrs?.class?.split(' ').includes(k)).length;
 const shape=()=>[count('eng-current'),count('eng-fact'),count('eng-fact-note'),count('eng-metric-status')];
 assert.deepEqual(shape(),[3,4,4,1]);
 const wait=c.select(evt('range','week')),request=f.take(endpoint);
 assert.deepEqual(shape(),[3,4,4,1]);assert.equal(card(c,'unreceived').value,'—');
 c.openPeriod(evt('key','unreceived'));assert.equal(f.urls.length,0);
 request.reject({statusCode:503});await wait;
 assert.deepEqual(shape(),[3,4,4,1]);
 assert.match(parts().map(words).join(''),/工程指标暂不可用/);
});
