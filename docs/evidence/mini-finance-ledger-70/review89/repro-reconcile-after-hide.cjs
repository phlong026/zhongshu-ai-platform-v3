const {createRequire}=require('node:module');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const repo=process.argv[2], mode=process.argv[3];
const sourcePath=path.join(repo,'scripts','verify-finance-workbench-20261117.cjs');
const base=fs.readFileSync(sourcePath,'utf8').split("\ntest(")[0];
const stub=base.replace("n.endsWith('/api-scope')?", "n.endsWith('/api/franchise/performance')?{operating:{reconciliation:month=>state.closing(month)}}:n.endsWith('/api-scope')?");
process.chdir(repo);
const localRequire=createRequire(sourcePath);
const {refreshHarness,tick}=new Function('require',stub+'\nreturn {refreshHarness,tick};')(localRequire);
const {page,state}=refreshHarness();
state.post.orgType='store'; page.refreshJourney=()=>{};
const months=[];
let resolveOld;
const ready=period=>({period,current:{sourceSignature:'review-fixture',legacy:true,incomeCents:1000,paidCents:300,netCents:700}});
state.closing=month=>{
  months.push(month);
  return months.length===1?new Promise(resolve=>{resolveOld=resolve;}):Promise.resolve(ready(month));
};
const click=tab=>page.segment({currentTarget:{dataset:{tab}}});
const observation=label=>({label,flowTab:page.data.flowTab,status:page.data.monthClosing?.status??null,requests:[...months],activeFlight:!!page.__monthClosingFlight});
(async()=>{
  page.onShow();await tick();
  click('reconcile');await tick();
  const first=observation('first tab click before delayed response');
  assert.equal(first.status,'loading');
  click('ledger');page.onHide();
  resolveOld(ready('2026-11'));await tick();
  page.onShow();await tick();
  const returned=observation('return to ledger after old request invalidated');
  click('reconcile');await tick();
  const reopened=observation('second tab click');
  if(mode==='candidate'){
    assert.equal(reopened.status,'loading');assert.equal(reopened.activeFlight,false);assert.equal(reopened.requests.length,1);
    await page.retryMonthClosing();await tick();
    assert.equal(page.data.monthClosing.status,'ready');
  }else{
    assert.equal(reopened.status,'ready');assert.equal(reopened.requests.length,2);
  }
  const final=observation('after explicit retry if needed');
  console.log(JSON.stringify({mode,first,returned,reopened,final},null,2));
})().catch(err=>{console.error(err);process.exitCode=1;});
