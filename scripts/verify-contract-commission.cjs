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
const version=(version,businessBps,engineeringBps,effectiveDate)=>({version,businessBps,engineeringBps,effectiveDate});
const rateSnapshot=(current,pending=null)=>({
  companyId:'91',postId:'123',policyMode:'NEXT_SHANGHAI_DAY',version:(pending||current)?.version||0,
  businessBps:(pending||current)?.businessBps??null,engineeringBps:(pending||current)?.engineeringBps??null,current,pending
});
function open(role, result=sample()) {
  const state={post:{roleCode:role,orgType:'store',orgId:'91',postId:'123'},writes:[],links:[],toasts:[],result,rates:rateSnapshot(version(4,125,200,'2026-12-18'))};
  const wx={showToast(args){state.toasts.push(args);},showModal(args){state.modal=args;args.success({confirm:state.accept!==false});}};
  const http={
    sessionGuard(){const post=state.post;return ()=>post===state.post;},currentPostId:()=>state.post.postId,
    get:async url=>{if(url.endsWith('/store-rates')) return state.rates;assert.equal(url,'/franchise/performance/commission/contracts');return state.result;},
    post:async (url,data,headers)=>{
      state.writes.push({url,data,headers});
      if (!url.endsWith('/store-rates')) return true;
      if (state.saveRateResponse) return state.saveRateResponse(data,headers);
      return rateSnapshot(state.rates.current,version(5,data.businessBps,data.engineeringBps,'2026-12-19'));
    }
  };
  const load=file=>vm.runInNewContext(fs.readFileSync(file,'utf8')+'\n;module.exports;',{
    module:{exports:{}},wx,Page:p=>state.page=p,
    require(name) {
      if(['./contracts','./store-rates'].includes(name)) return load(path.resolve(base,name+'.js'));
      if(name.endsWith('api/franchise/performance')) return load(path.resolve('miniprogram/api/franchise/performance.js'));
      if(name.endsWith('http')) return http;
      if(name.endsWith('api/finance')) return {uploadVoucher:async()=>'999'};
      if(name.endsWith('finance-voucher')) return {selectVoucher:async()=>({name:'依据.pdf',path:'local'})};
      if(name.endsWith('platform-performance')) return {apiPost:()=>state.post,online:()=>true,errorText:e=>e.msg||e.message};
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
  state.nodes=()=>flat(render(path.resolve(base,'index.wxml'),p.data));
  state.buttons=()=>state.nodes().filter(n=>n.tag==='button').map(n=>n.attrs);
  return state;
}

test('老板只设置两类比例：不选择合同或人员，不上传凭据',async()=>{
  const s=open('boss'),p=s.page;
  await s.show({from:'owner-profile'});
  assert.equal(p.data.returnLabel,'返回我的');
  assert.equal(p.data.businessRate,'1.25');
  assert.equal(p.data.engineeringRate,'2');
  assert.equal(p.data.ratesCurrent,'业务 1.25% · 工程 2%');
  assert.equal(p.data.ratesPending,'');
  assert.equal(s.nodes().filter(n=>n.tag==='input').length,2);
  assert.deepEqual(s.buttons().map(b=>b.bindtap),['saveStoreRates']);
  assert.ok(!s.nodes().some(n=>['picker','textarea'].includes(n.tag)));
  p.inputStoreRate(input('business','1.123'));await p.saveStoreRates();
  assert.match(p.data.error,/两位/);assert.equal(s.writes.length,0);
  p.inputStoreRate(input('business','0.20'));await p.saveStoreRates();
  assert.equal(s.writes.length,1);
  const {data:cmd,url,headers}=s.writes[0];
  assert.equal(url,'/franchise/performance/commission/store-rates');
  assert.deepEqual(Object.keys(cmd).sort(),['businessBps','engineeringBps','expectedVersion']);
  assert.equal(cmd.businessBps,20);assert.equal(cmd.engineeringBps,200);
  assert.equal(cmd.expectedVersion,4);assert.ok(headers['Idempotency-Key'].length<=80);
  assert.equal(p.data.ratesCurrent,'业务 1.25% · 工程 2%');
  assert.equal(p.data.ratesPending,'业务 0.2% · 工程 2%');
  assert.equal(p.data.ratesEffectiveDate,'2026-12-19');
  assert.equal(s.toasts.at(-1).title,'提成比例已保存');
  const denied=open('finance');await denied.show({from:'owner-profile'});
  assert.equal(denied.page.data.ratesReady,false);
  assert.match(denied.page.data.error,/老板/);
});

test('老板弱网同键重试：不同标准化比例仅提示最新值，同值仍提示已保存',async()=>{
  for(const superseded of [false,true]) {
    const s=open('boss'),p=s.page;
    await s.show({from:'owner-profile'});
    p.inputStoreRate(input('business','1.00'));
    p.inputStoreRate(input('engineering','2.0'));
    s.saveRateResponse=()=>{
      if (s.writes.length===1) throw Error('网络中断，响应丢失');
      const stored=superseded?version(6,120,250,'2026-12-19'):version(5,100,200,'2026-12-19');
      return rateSnapshot(stored); // Same successful request replayed after Shanghai midnight.
    };
    await p.saveStoreRates();
    assert.match(p.data.error,/响应丢失/);
    await p.saveStoreRates();
    assert.equal(s.writes.length,2);
    assert.deepEqual(s.writes[0].data,s.writes[1].data);
    assert.equal(s.writes[0].headers['Idempotency-Key'],s.writes[1].headers['Idempotency-Key']);
    assert.equal(p.data.businessRate,superseded?'1.2':'1');
    assert.equal(p.data.engineeringRate,superseded?'2.5':'2');
    assert.equal(p.data.ratesPending,'');
    assert.equal(s.toasts.at(-1).title,superseded?'设置已有更新，已显示最新比例':'提成比例已保存');
  }
});

test('同值高版本不是重试确认：他人改回相同比例但新生效日仍说明已更新',async()=>{
  const s=open('boss'),p=s.page;
  await s.show({from:'owner-profile'});
  p.inputStoreRate(input('business','1.00'));
  p.inputStoreRate(input('engineering','2.00'));
  s.saveRateResponse=()=>{
    if (s.writes.length===1) throw Error('已保存但响应丢失');
    return rateSnapshot(version(6,120,250,'2026-12-19'),version(7,100,200,'2026-12-20'));
  };
  await p.saveStoreRates();
  await p.saveStoreRates();
  assert.equal(s.writes.length,2);
  assert.equal(s.writes[0].headers['Idempotency-Key'],s.writes[1].headers['Idempotency-Key']);
  assert.deepEqual(s.writes[0].data,s.writes[1].data);
  assert.equal(p.data.ratesEffectiveDate,'2026-12-20');
  assert.equal(p.data.businessRate,'1');
  assert.equal(p.data.engineeringRate,'2');
  assert.equal(s.toasts.at(-1).title,'设置已有更新，已显示最新比例');
});

test('相同值未修改版本的正常保存仍可确认显示',async()=>{
  const s=open('boss'),p=s.page;
  await s.show({from:'owner-profile'});
  s.saveRateResponse=()=>s.rates;
  await p.saveStoreRates();
  assert.equal(s.writes.length,1);
  assert.equal(s.toasts.at(-1).title,'提成比例已保存');
  assert.equal(p.data.ratesPending,'');
});

test('旧服务不开放次日比例设置；切换岗位后不消费旧保存回调',async()=>{
  const old=open('boss');
  delete old.rates.policyMode;
  await old.show({from:'owner-profile'});
  assert.equal(old.page.data.ratesReady,false);
  assert.match(old.page.data.error,/次日生效/);
  await old.page.saveStoreRates();
  assert.equal(old.writes.length,0);

  const s=open('boss'),p=s.page;
  await s.show({from:'owner-profile'});
  let done;
  s.saveRateResponse=()=>new Promise(resolve=>done=resolve);
  p.inputStoreRate(input('business','1'));
  const saved=p.saveStoreRates();
  s.post={...s.post,orgId:'999',roleCode:'finance'};
  done(rateSnapshot(version(5,119,450,'2026-12-19')));
  await saved;
  assert.equal(s.toasts.length,0);
  assert.equal(p.data.businessRate,'1');
  await p.onShow();
  assert.equal(p.data.ratesReady,false);
  assert.equal(p.data.ratesCurrent,'');
  await p.saveStoreRates();
  assert.equal(s.writes.length,1);
});

test('财务的逐笔待办只办理对应到账原单',async()=>{
  const data=sample(),r=data.rows[0];r.nextCents=0;r.ruleId='store:'+original+':BUSINESS';
  r.due=[{key:'receipt:77',label:'到账原单 77',amountCents:100,receiptId:'77'},
    {key:'receipt:78',label:'到账原单 78',amountCents:20,receiptId:'78'}];
  const s=open('finance',data),p=s.page;
  await s.show({...target,ruleId:r.ruleId,commissionFact:'receipt:78'});
  assert.deepEqual(s.buttons().filter(b=>b['data-action']==='release-fact').map(b=>b['data-fact']),['receipt:78']);
  await p.submitContract(event({rule:r.ruleId,action:'release-fact',fact:'receipt:77'}));
  assert.equal(s.writes.length,0);
  await p.submitContract(event({rule:r.ruleId,action:'release-fact',fact:'receipt:78'}));
  assert.equal(s.writes.length,1);
  assert.equal(s.writes[0].data.factKey,'receipt:78');
  assert.equal(s.links.length,0);
});

test('退款差异按原单单独确认，不影响另一笔核算',async()=>{
  const data=sample(),r=data.rows[0];r.nextCents=0;r.ruleId='store:'+original+':BUSINESS';
  r.due=[{key:'receipt:78',label:'到账原单 78',amountCents:20,receiptId:'78'}];
  r.differences=[{factKey:'receipt:77',label:'到账原单 77',receiptId:'77',payableId:'1001',refundRefs:'51:200',
    confirmedCents:31,effectiveCents:12,paidCents:31,reviewDue:true}];
  const s=open('finance',data),p=s.page;
  await s.show({...target,ruleId:r.ruleId,commissionFact:'receipt:77'});
  assert.ok(!s.buttons().some(b=>b['data-action']==='release-fact'));
  assert.equal(p.data.currentContract.rules[0].differences[0].payableId,'1001');
  p.toggleContractReview(event({rule:r.ruleId,fact:'receipt:77'}));
  p.changeContractField(input('note','核对到账及退款依据，保留已有款记录'));
  await p.contractVoucher();p.confirmContractFields();
  await p.submitContract(event({rule:r.ruleId,action:'review-fact',fact:'receipt:77'}));
  assert.equal(s.writes[0].url,'/franchise/performance/commission/contracts/review');
  assert.equal(s.writes[0].data.factKey,'receipt:77');
  assert.match(s.modal.content,/不自动冲账/);
  assert.equal(s.links.length,0);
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
