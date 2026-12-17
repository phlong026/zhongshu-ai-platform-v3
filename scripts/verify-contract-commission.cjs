const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const {render} = require('./role-page-runtime.cjs');

const base=path.resolve('miniprogram/pages/admin/commission');
const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
const event=(dataset,value)=>({currentTarget:{dataset},detail:{value}});
const input=(name,value)=>event({field:name},value);
const original='999999999999999999', employee='999999999999999990';
const target={org:'91',post:'123',contractId:original,ruleId:'700'};
function sample() {
  const bill=(id,eligible=true)=>({payableId:id,label:'业务提成 · 第'+id+'笔',amountCents:101,
    paidCents:10,eligible,reviewDue:!eligible,contractCommission:true});
  return {
    companyId:'91',postId:'123',
    staff:[{name:'小金',family:'BUSINESS',userId:employee},{name:'小郑',family:'ENGINEERING',userId:'212'}],
    contracts:[{contractId:original,name:'云溪项目',projectId:'6',signedCents:20100,netCents:10050,
      signedDate:'2026-11-11',expected:'a'.repeat(64),receipts:[{receiptId:'77',stageId:'31',amountCents:10050,valid:true}],
      stages:[{label:'签约',sequence:1,stageId:'31',expectedCents:10050,netCents:10050}]}],
    rows:[{contractId:original,ruleId:'700',title:'业务提成',assignee:'小金',family:'BUSINESS',
      expected:'b'.repeat(64),nextCents:101,totalCents:201,eligibleCents:101,releasedCents:0,rateBps:100,
      bills:[bill('1001'),bill('1002'),bill('1003',false)]}]
  };
}
function open(role, result=sample()) {
  const state={post:{roleCode:role,orgType:'store',orgId:'91',postId:'123'},writes:[],links:[],result};
  const wx={showToast(){},showModal(args){state.modal=args;args.success({confirm:state.accept!==false});}};
  const http={
    sessionGuard(){const post=state.post;return ()=>post===state.post;},currentPostId:()=>state.post.postId,
    get:async url=>{assert.equal(url,'/franchise/performance/commission/contracts');return state.result;},
    post:async (url,data,headers)=>{state.writes.push({url,data,headers});return true;}
  };
  const load=file=>vm.runInNewContext(fs.readFileSync(file,'utf8')+'\n;module.exports;',{
    module:{exports:{}},wx,Page:p=>state.page=p,
    require(name) {
      if(name==='./contracts') return load(path.resolve(base,'contracts.js'));
      if(name.endsWith('api/franchise/performance')) return load(path.resolve('miniprogram/api/franchise/performance.js'));
      if(name.endsWith('http')) return http;
      if(name.endsWith('api/finance')) return {uploadVoucher:async()=>'999'};
      if(name.endsWith('finance-voucher')) return {selectVoucher:async()=>({name:'依据.pdf',path:'local'})};
      if(name.endsWith('platform-performance')) return {apiPost:()=>state.post,online:()=>true,errorText:e=>e.message};
      if(name.endsWith('page-navigation')) return {open:path=>state.links.push(path)};
      if(name.endsWith('money')) return require('../miniprogram/utils/money');
      return {};
    }
  });
  load(path.resolve(base,'index.js'));
  const p=state.page;
  p.setData=patch=>{
    for(const [key,value] of Object.entries(patch)){
      const names=key.split('.'),leaf=names.pop();
      names.reduce((v,k)=>v[k],p.data)[leaf]=value;
    }
  };
  state.show=async options=>{p.onLoad(options);await p.onShow();};
  state.buttons=()=>flat(render(path.resolve(base,'index.wxml'),p.data)).filter(n=>n.tag==='button').map(n=>n.attrs);
  return state;
}

test('老板从我的进入：岗位与在岗人联动、按比例预览、凭据及二次确认，不给固定三段',async()=>{
  const data=sample();data.rows=[];
  const s=open('boss',data),p=s.page;
  await s.show({from:'owner-profile'});
  assert.equal(p.data.returnLabel,'返回我的');
  assert.ok(s.buttons().some(b=>b['data-action']==='rule'));
  assert.ok(!s.buttons().some(b=>b['data-action']==='commission-policy'));
  p.selectFamily(event({family:'ENGINEERING'}));
  assert.equal(p.data.availableStaff[0].userId,'212');
  p.selectMember(event({},'0'));
  p.selectFamily(event({family:'BUSINESS'}));
  assert.equal(p.data.contractForm.person,null);
  p.selectMember(event({},'0'));
  p.changeContractField(input('percent','1'));
  assert.equal(p.data.contractForm.preview,'¥ 2.01');
  p.changeContractField(input('note','已核实'));
  const save=()=>p.submitContract(event({action:'rule'}));
  await save();assert.equal(s.writes.length,0);
  await p.contractVoucher();p.confirmContractFields();
  s.accept=false;await save();assert.equal(s.writes.length,0);
  s.accept=true;await save();
  assert.equal(s.writes.length,1);
  const {data:cmd,url,headers}=s.writes[0];
  assert.equal(url,'/franchise/performance/commission/contracts/rule');
  assert.equal(cmd.rateBps,'100');assert.equal(cmd.evidenceId,'999');
  assert.equal(cmd.contractId,original);assert.equal(cmd.assigneeUserId,employee);
  assert.equal(cmd.expected,'a'.repeat(64));assert.ok(headers['Idempotency-Key'].length<=80);
  assert.ok(!('totalCents' in cmd));
});

test('财务按待办核算，不自动打款；付款待办只允许其原应付',async()=>{
  const s=open('finance'),p=s.page;
  await s.show(target);
  assert.ok(!s.buttons().some(b=>b['data-action']==='rule'));
  assert.ok(s.buttons().some(b=>b['data-action']==='release'));
  p.toggleContractFacts();
  assert.equal(p.data.currentContract.stages[0].receipts[0].receiptId,'77');
  await p.submitContract(event({rule:'700',action:'release'}));
  assert.equal(s.writes[0].url,'/franchise/performance/commission/contracts/release');
  assert.equal(s.writes[0].data.ruleId,'700');
  assert.equal(s.links.length,0);
  const q=open('finance-lead');
  await q.show({...target,payableId:'1002'});
  assert.ok(!q.buttons().some(b=>b['data-action']==='release'));
  q.page.payContract(event({payable:'1001'}));
  assert.equal(q.links.length,0);
  q.page.payContract(event({payable:'1002'}));
  assert.deepEqual(q.links,['/pages/admin/finance-desk/index?view=flows&tab=payables&messageType=fin_payable&messageObject=1002&from=commission']);
});

test('收付变动暂停原单、单人财务凭据核对，不能由老板代付',async()=>{
  const data=sample(),r=data.rows[0];r.nextCents=0;r.reviewDue=true;r.bills=r.bills.slice(2);
  const s=open('finance',data),p=s.page;
  await s.show(target);
  assert.ok(!s.buttons().some(b=>b.bindtap==='payContract'));
  p.toggleContractReview(event({rule:'700'}));
  p.changeContractField(input('note','退款变动已复核'));
  await p.contractVoucher();p.confirmContractFields();
  await p.submitContract(event({rule:'700',action:'review'}));
  assert.equal(s.writes[0].url,'/franchise/performance/commission/contracts/review');
  const owner=open('owner',data);
  await owner.show({});
  assert.ok(!owner.buttons().some(b=>['release','review','rule'].includes(b['data-action'])));
});

test('错店、错原单、失效原应付与迟到响应不选替代合同，换岗清除可办状态',async()=>{
  for(const change of [{post:'9'},{org:'9'},{contractId:'9'},{ruleId:'9'},{ruleId:''},{payableId:'9'}]) {
    const s=open('finance');await s.show({...target,...change});
    assert.equal(s.page.data.currentContract,null);
    assert.match(s.page.data.error,/原单|身份/);
  }
  let resolve;
  const s=open('finance',new Promise(ok=>resolve=ok));
  const loading=s.show(target);s.post={...s.post,postId:'124'};resolve(sample());
  await loading;assert.equal(s.page.data.currentContract,null);
  const active=open('finance');await active.show(target);
  active.post={...active.post,postId:'125'};
  await active.page.submitContract(event({rule:'700',action:'release'}));
  assert.equal(active.writes.length,0);
  await active.page.onShow();
  assert.equal(active.page.data.currentContract,null);
});
