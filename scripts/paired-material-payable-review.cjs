// O03 real PostgreSQL / Spring controller bridge: use production component, Page and WXML.
const assert=require('node:assert/strict');
const path=require('node:path');
const {createInterface}=require('node:readline');
const {setTimeout:wait}=require('node:timers/promises');
const {connect,render}=require('./role-page-runtime.cjs');
const auth=require('../miniprogram/api/auth'),http=require('../miniprogram/api/http');
const Home=require('../miniprogram/utils/home-metrics');
const f=JSON.parse(process.argv[2]||'{}');
assert.equal(f.liuyangPageAudit,true);
assert.match(f.payableId,/^[1-9]\d*$/);
assert.match(f.month,/^\d{4}-\d{2}$/);
const input=createInterface({input:process.stdin}),replies=input[Symbol.asyncIterator]();
const root=path.resolve(__dirname,'../miniprogram');
let actor='boss',generation=1,queue=Promise.resolve();
const checks=[];
const current=()=>getCurrentPages().at(-1);
const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);
const txt=nodes=>nodes.map(n=>(n.text||'')+txt(n.children||[])).join('');
function request(method,pathname,params){
  const selected=actor;
  const p=queue.then(async()=>{
    const query=params?pathname+(pathname.includes('?')?'&':'?')+new URLSearchParams(params):pathname;
    assert.ok(query.startsWith('/franchise/home'),'unexpected endpoint '+query);
    process.stdout.write(JSON.stringify({actor:selected,method,path:query})+'\n');
    const reply=await replies.next();assert.equal(reply.done,false);
    const result=JSON.parse(reply.value);assert.equal(typeof result.code,'number');
    if(result.code!==0)throw Object.assign(Error(query+' · '+result.msg),{code:result.code});
    return result.data;
  });
  queue=p.catch(()=>{});return p;
}
function guard(){const saved=generation;return ()=>saved===generation;}
async function until(fn,label){
  for(let i=0;i<200;i++){const r=fn();if(r)return r;await wait(30);}
  throw Error(label+' · '+JSON.stringify({route:current()?.route,error:current()?.data?.error}));
}
function component(role){
  const original=global.Component;let definition;
  const entry=require.resolve('../miniprogram/components/home-overview/index');
  try{global.Component=d=>{definition=d;};delete require.cache[entry];require(entry);}
  finally{global.Component=original;}
  assert.ok(definition);
  return {...definition.methods,properties:{role,period:f.month},data:structuredClone(definition.data),
    setData(patch){Object.assign(this.data,patch);},triggerEvent(){}};
}
async function audit(runtime,who,role){
  actor=who;generation++;
  const c=component(role);c.__attached=true;c.__hidden=false;c.setData({month:f.month});
  await c.load();
  assert.equal(c.data.error,'');assert.ok(c.data.lastSuccess);
  const metric=c.data.board.metrics.materialPayableReview;
  assert.equal(metric.known,true);
  const remaining=f.review?f.remainingCents:'0',count=f.review?1:0;
  assert.equal(metric.value,Home.money(remaining).value);
  assert.equal(metric.caption,count+' 笔待核实 · 未付余额');
  if(role==='finance'&&!count){
    const closed=render(path.join(root,'components/home-overview/index.wxml'),{...c.data,role});
    assert.ok(!flatten(closed).some(n=>n.attrs?.['data-key']==='materialPayableReview'));
    c.toggleDetails();
  }
  const nodes=render(path.join(root,'components/home-overview/index.wxml'),{...c.data,role});
  const card=flatten(nodes).find(n=>n.attrs?.['data-key']==='materialPayableReview');
  assert.ok(card,'missing actual overview metric card for '+role);
  assert.match(txt([card]),/材料取消待核实/);
  assert.ok(txt([card]).includes(count+(role==='finance'?' 笔 · 未付':' 笔待核实')));
  await runtime.mountFixture({file:path.join(root,'components/home-overview/index.wxml'),data:{...c.data,role},methods:c});
  c.metric({currentTarget:{dataset:{key:'materialPayableReview'}}});
  const detail=await until(()=>current()?.route==='pages/home-metrics/index'&&current().data.ready&&!current().data.loading&&current(),'O03 actual detail '+role);
  assert.equal(detail.data.error,'');assert.equal(detail.data.period,f.month);
  assert.equal(detail.data.rows.length,count);
  assert.equal(detail.data.metric.value,Home.money(remaining).value);
  if(f.review){
    const row=detail.data.rows[0];
    assert.equal(row.source_id,f.payableId);
    assert.equal(row.project_id,f.projectId);
    assert.equal(row.source_type,'payable');
    assert.equal(row.action,'查看原单');
    assert.equal(row.amountText,Home.money(f.remainingCents,false).value);
    assert.equal(row.url,'/pages/home-metrics/record?role='+role+'&metric=materialPayableReview&period='+f.month+'&type=payable&id='+f.payableId);
    const ui=await runtime.currentPage();
    await (await ui.$('button[bindtap="open"]')).tap();
    const record=await until(()=>current()?.route==='pages/home-metrics/record'&&current().data.row&&current(),'O03 actual original '+role);
    assert.equal(record.data.error,'');assert.equal(record.data.row.id,f.payableId);
    assert.equal(record.data.row.status,'待核实');
    assert.equal(record.data.row.original,Home.money(f.totalCents,false).value);
    assert.equal(record.data.row.metricAmount,Home.money(f.remainingCents,false).value);
    const view=render(path.join(root,record.route+'.wxml'),record.data);
    assert.match(txt(view),/待核实/);
    assert.ok(txt(view).includes(Home.money(f.remainingCents,false).value));
    assert.equal(flatten(view).filter(n=>n.tag==='button'&&n.attrs?.bindtap&&!['back','workbench','returnToOrigin'].includes(n.attrs.bindtap)).length,0,'owner/finance metric original has no write actions; navigation remains available');
  }
  checks.push(role+':actual home component/detail'+(f.review?'/read-only original':'/cleared'));
}
async function main(){
  const runtime=await connect({lifecycles:true});
  auth.currentApiPost=()=>f[actor];
  Object.assign(http,{token:()=> 'o03-paired',currentPostId:()=>f[actor].postId,currentUserId:()=>f[actor].userId,
    tenantId:()=>f[actor].tenantId,sessionGeneration:()=>generation,sessionGuard:guard,requestGuard:guard,
    get:(pathname,params)=>request('GET',pathname,params)});
  await audit(runtime,'boss','owner');await audit(runtime,'finance','finance');
  process.stdout.write(JSON.stringify({done:true,phase:f.phase,payableId:f.payableId,checks})+'\n');
  await runtime.disconnect();
}
main().catch(error=>{console.error('[O03_PAGE_AUDIT '+f.phase+']',error);process.stdout.write(JSON.stringify({done:true,phase:f.phase,failure:error.message})+'\n');process.exitCode=1;}).finally(()=>{input.close();process.stdin.destroy();});
