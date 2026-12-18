const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect, render } = require('./role-page-runtime.cjs');
const auth = require('../miniprogram/api/auth');
const B = require('../miniprogram/pages/build/material-budget/model');

const projectId='1888000055555555777';
const line={name:'水泥',spec:'P.O42.5',quantity:'1000',unit:'袋',unitPrice:'25'};
const original={lines:[line],totalCents:'2500000',date:'2026-11-24 09:00'};
const source={projectId,name:'云溪自建房',projectStatus:'IN_PROGRESS',state:'CONFIRMED',
  revision:'1',canSeeCosts:true,canEdit:false,versions:[original]};
const cost={...line,planId:'1000000000000000311',materialId:'1000000000000000322',
  receipts:'1234',grossCents:'3000000',reductionCents:'0',actualCents:'3000000'};
const e=dataset=>({currentTarget:{dataset}});

test('材料预算表格避免使用微信编译器拒绝的通配子选择器', () => {
  const css = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/build/material-budget/index.wxss'), 'utf8');
  assert.equal(css.replaceAll(' ', '').includes('>*'), false);
});

test('项目累计不代替期间指标：未入库、缺证、未匹配、越权均不报 0% 或节省',()=>{
  const detail=(costs,patch={})=>B.detail({...source,costs,...patch},projectId);
  const missing=detail([]);
  assert.equal(missing.actualText,'未入库');
  assert.equal(missing.rate,'—');
  for (const patch of [{actualCents:null},{issue:'应付待核'},{spec:'不同规格'},{receipts:''},{unit:'吨'},{materialId:''}]) {
    const unknown=detail([cost,{...cost,...patch}]);
    assert.equal(unknown.actualText,'待核');
    assert.equal(unknown.deltaText,'—');
    assert.equal(unknown.rate,'—');
  }
  assert.equal(detail([cost],{canSeeCosts:false}).costs.length,0);
  const partial=detail([{...cost,grossCents:'800000',actualCents:'800000',pendingReturn:true}]);
  assert.equal(partial.deltaTitle,'预算剩余');
  assert.equal(partial.deltaText,'¥17,000');
  assert.equal(partial.rate,'—');
  const full=detail([cost]);
  assert.equal(full.rate,'超支 20.0%');
  assert.equal(full.deltaText,'+¥5,000');
  assert.match(full.costs[0].url,/view=material&id=1888000055555555777&planId=1000000000000000311&materialId=1000000000000000322&history=1$/);
  const reduced=detail([{...cost,reductionCents:'125000',actualCents:'2875000'}]);
  assert.equal(reduced.deltaText,'+¥3,750');
  const revised={...original,lines:[{...line,quantity:'1200'}],totalCents:'3000000'};
  const pending=detail([cost],{request:revised,state:'PENDING'});
  assert.equal(pending.current.total,2500000);
  assert.equal(pending.changed,'¥0');
  const approved=detail([cost],{versions:[original,revised]});
  assert.equal(approved.changed,'+¥5,000');
  assert.equal(approved.rate,'持平');
  assert.throws(()=>B.detail({...source,projectId:'99999'},projectId));
  assert.throws(()=>detail([cost],{versions:[{...original,totalCents:'0'}]}));
});

test('预算分项只舍入一次，不能猜价格或重复录入同一行',()=>{
  const rows=[{...line,quantity:'0.005',unitPrice:'1'}];
  assert.equal(B.editor(rows).totalText,'¥ 0.01');
  assert.equal(B.editor([{...line,unitPrice:''}]).totalText,'—');
  assert.equal(B.validate([{...line,unitPrice:''}],true),'');
  assert.match(B.validate([{...line,unitPrice:''}],false),/预算单价/);
  assert.match(B.validate([line,line],false),/合并/);
});

test('正式报价仅合并本次同规格同单位数量，采购价必须后补，已有预算不覆盖',()=>{
  const sales={...line,unitPrice:'9999'};
  const merged=B.importQuote([{...sales,quantity:'0.1'},{...sales,quantity:'0.2'},{...sales,spec:'P.O52.5'}],[]);
  assert.equal(merged.added.length,2);
  assert.deepEqual(merged.added[0],{...line,quantity:'0.3',unitPrice:''});
  assert.match(merged.notice,/合并/);
  const again=B.importQuote([sales], [line]);
  assert.deepEqual(again.added,[]);
  assert.match(again.notice,/保留原数量/);
  assert.throws(()=>B.importQuote([{...sales,quantity:'0.0001'}],[]));
});

const route='/pages/build/material-budget/index';
const text=nodes=>nodes.map(n=>(n.text||'')+text(n.children||[])).join('');
async function open(data) {
  const runtime=await connect({lifecycles:true});
  const state={data,calls:[],runtime,quote:[]};
  const post={postId:'42',userId:'71',tenantId:'1',orgId:'31',orgType:'store',roleCode:'engineer',
    permissions:['franchise:engineering:query','franchise:engineering:write']};
  auth.saveLogin({accessToken:'TEST-ONLY-budget',userId:post.userId});
  auth.savePosts([post,{...post,postId:'43',orgId:'32'}]);
  auth.switchPost('42');
  wx.showModal=({success})=>success({confirm:true});
  wx.request=req=>{
    const url=new URL(req.url).pathname.replace('/admin-api','');
    const prefix='/franchise/engineering/'+projectId+'/material-budget';
    const write=req.method==='POST';
    let result;
    if(write) {
      assert.equal(url,prefix);
      state.calls.push({key:req.header['Idempotency-Key'],body:req.data});
      result=Number(req.data.revision)+1;
    } else if(url===prefix) result=state.data;
    else if(url===prefix+'/quote') result=state.quote;
    else if(url==='/platform/posts/mine') result=[post];
    else throw Error(url);
    setImmediate(()=>write&&state.timeout?req.fail({errMsg:'request:fail timeout'})
      :req.success({statusCode:200,data:{code:0,data:result}}));
    return {};
  };
  await runtime.callWxMethod('navigateTo',{url:route+'?id='+projectId});
  for(let i=0;i<9;i++) await new Promise(resolve=>setImmediate(resolve));
  state.page=getCurrentPages().at(-1);
  state.text=()=>text(render(path.resolve(__dirname,'../miniprogram'+route+'.wxml'),state.page.data));
  return state;
}

test('原项目预算页不复制对客价，超时重放同一确认；切公司后不能写旧预算',async t=>{
  const s=await open({...source,state:'EMPTY',revision:'0',canEdit:true,versions:[]});
  t.after(()=>s.runtime.disconnect());
  const p=s.page;
  assert.equal(p.data.editing,true);
  assert.match(s.text(),/从正式报价带出/);
  await p.quote();
  assert.match(s.text(),/手动新增/);
  assert.equal(p.data.rows.length,0);
  s.quote=[{...line,unitPrice:'9999'}];
  await p.quote();
  assert.equal(p.data.rows[0].unitPrice,'');
  await p.submit(e({action:'CONFIRM'}));
  assert.equal(s.calls.length,0);
  p.input({...e({field:'unitPrice',key:0}),detail:{value:'25'}});
  s.timeout=true;
  await p.submit(e({action:'CONFIRM'}));
  assert.equal(p.data.uncertain,true);
  p.remove(e({key:0}));
  assert.equal(p.data.rows.length,1);
  assert.deepEqual(s.calls[0].body.lines,[line]);
  p.onHide();
  await p.onShow();
  assert.equal(p.data.uncertain,true);
  assert.equal(p.data.rows[0].unitPrice,'25');
  await p.submit(e({action:'CONFIRM'}));
  assert.equal(s.calls.length,1);
  s.timeout=false;
  s.data={...source,canEdit:true,canSeeCosts:false};
  await p.retry();
  assert.ok(s.calls[0].key);
  assert.deepEqual(s.calls[0],s.calls[1]);
  assert.equal(p.data.budget.state,'CONFIRMED');
  p.change();
  assert.equal(p.data.rows.length,1);
  auth.switchPost('43');
  await p.submit(e({action:'REQUEST'}));
  assert.equal(s.calls.length,2);
});

test('切换页面发现版本已更新，核对真实预算而不重发旧指令',async t=>{
  const s=await open({...source,state:'DRAFT',revision:'1',canEdit:true,draft:[line],versions:[]});
  t.after(()=>s.runtime.disconnect());
  s.timeout=true;
  await s.page.submit(e({action:'CONFIRM'}));
  assert.equal(s.page.data.uncertain,true);
  s.page.onHide();
  s.data={...source,state:'CONFIRMED',revision:'2',canEdit:true};
  await s.page.onShow();
  assert.equal(s.page.data.uncertain,false);
  assert.equal(s.page.data.budget.current.total,2500000);
  await s.page.retry();
  assert.equal(s.calls.length,1);
});

test('项目工程员可提变更，但只有有权负责人能对锁定申请确认或退回',async t=>{
  const request={...original,reason:'项目增项',totalCents:'3000000',lines:[{...line,quantity:'1200'}]};
  const s=await open({...source,canEdit:true,canSeeCosts:false,canReview:false,state:'PENDING',request});
  t.after(()=>s.runtime.disconnect());
  const p=s.page;
  assert.doesNotMatch(s.text(),/退回变更/);
  await p.submit(e({action:'APPROVE'}));
  assert.equal(s.calls.length,0);
  s.data.canReview=true;
  await p.load();
  assert.match(s.text(),/确认变更/);
  await p.submit(e({action:'REJECT'}));
  assert.equal(s.calls.length,0);
  await p.submit(e({action:'APPROVE'}));
  assert.deepEqual(s.calls[0].body.lines,[]);
  assert.equal(s.calls[0].body.action,'APPROVE');
});
