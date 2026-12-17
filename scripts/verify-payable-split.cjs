const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { render } = require('./role-page-runtime.cjs');
const HQ = require('../miniprogram/pages/headquarters/model');
const Book = require('../miniprogram/utils/finance-workbench-view');
const Accounting = require('../miniprogram/pages/admin/accounting/model');
const Dash = require('../miniprogram/pages/admin/dashboard');
const Eng = require('../miniprogram/utils/platform-engineering');
const text = nodes => nodes.map(n => (n.text || '') + text(n.children || [])).join('');
const screen = (name, data) => text(render(path.resolve(__dirname,'../miniprogram/pages/'+name+'.wxml'), data));
const fixture = {
  scope:'project:123', truncated:true,
  summary:{received_cents:0,paid_cents:7000,committed_cents:16700,contract_linked:true,receivable_cents:0,outstanding_cents:2000,
    posted_outstanding_cents:'9000',material_review_count:2,material_review_cents:'7000',other_hold_count:0,other_hold_cents:'0',
    actionable_outstanding_cents:'2000',unlinked_expense_cents:'700'},
  accounting:{projectId:'123',basisCode:'CONTRACT_CONFIRMED_COST_V1',version:0,state:'UNCONFIRMED',sourceHash:'a'.repeat(64),
    canConfirm:false,ready:true,contractId:'15',contractRevenueCents:'20000',confirmedCostCents:'16700',contractNetReceiptsCents:'0',
    netReceivedCents:'0',companyNetPaidCents:'7000',cashNetCents:'-7000',receivableCents:'0',payableOutstandingCents:'2000',
    postedOutstandingCents:'9000',materialReviewCount:2,materialReviewCents:'7000',otherHoldCount:0,otherHoldCents:'0',
    actionableOutstandingCents:'2000',unlinkedExpenseCents:'700'},
  entries:[{id:'15',type:'PAYABLE',amount_cents:10000,status:'进行中',payable_hold:'CANCELLED'},
    {id:'16',type:'CONFIRMED_ENGINEERING_COST',amount_cents:700,status:'已确认'}]
};
function verifySplit(value) {
  const id=String(value.accounting.projectId);
  const owner=Accounting.view(value.accounting,id);
  const rows=Book.summary(value.summary,value.accounting,value.scope);
  assert.equal(rows.find(row=>row.key==='payable').value,'90.00');
  assert.equal(rows.find(row=>row.key==='actionable').value,'20.00');
  assert.match(rows.find(row=>row.key==='materialReview').label,/取消待核.*2 笔/);
  assert.equal(rows.find(row=>row.key==='materialReview').value,'70.00');
  assert.match(Book.bookRows(value.entries).find(row=>row.payable_hold).statusText,/取消待核/);
  const finance=screen('admin/finance-desk/index',{ready:true,view:'book',platformApiMode:true,journeyEnabled:true,
    journeyDeclaration:null,designReceiptForm:null,wbForm:null,registerType:'',bookAccountingUrl:'',bookStatus:'',
    bookScope:value.scope,bookAccounting:owner,bookFlowTab:'cost',bookSummary:rows,bookResult:value,
    bookEntries:Book.filteredRows(Book.bookRows(value.entries),'cost'),bookEmployeeRows:[],
    ledgerFundRows:[],ledgerFundHistory:[],ledgerFundPending:[],stats:[]}).replace(/\s+/g,' ');
  assert.match(finance,/已挂未付.*90\.00.*取消待核.*2 笔.*70\.00.*扣除材料待核后的余额.*20\.00.*待挂账.*7\.00/);
  assert.match(finance,/材料取消待核/);
  const ledger=HQ.ledger(value,value.scope);
  const hq=screen('headquarters/detail',{kind:'ledger',ready:true,ledger});
  assert.match(hq,/已确认成本\s*¥\s*167\.00/);
  assert.match(hq,/已挂未付\s*¥\s*90\.00/);
  assert.match(hq,/取消待核.*2 笔.*70\.00/);
  assert.match(hq,/扣除材料待核后的余额.*20\.00/);
  assert.match(hq,/不代表可直接付款/);
  assert.match(hq,/待挂账.*7\.00/);
  assert.doesNotMatch(hq,/应付总额|CONFIRMED_ENGINEERING_COST/);
  assert.match(ledger.entries.find(row=>row.kind==='payables'&&row.status.includes('取消待核')).status,/取消待核/);
  for (const ownerView of [true,false]) {
    const body=screen('admin/accounting/index',{ready:true,ownerView,row:owner,history:[]});
    assert.match(body,/已挂未付.*90\.00/);
    assert.match(body,/取消待核.*2 笔.*70\.00/);
    assert.match(body,/扣除材料待核后的余额.*20\.00/);
    assert.match(body,/不代表可直接付款/);
    assert.match(body,/待挂账.*7\.00/);
  }
}
test('老板、财务和总部共享后端分列，不从截断的明细倒算',()=>verifySplit(fixture));
if(process.env.A06_LEDGER_FIXTURE) test('真实 PG 原单投影到小程序',()=>verifySplit(JSON.parse(fs.readFileSync(process.env.A06_LEDGER_FIXTURE,'utf8')).ledger));

test('生效的零待收才显示零，前期账、无合同、工程约定与待核期次不混用',()=>{
  const early={summary:{receivable_cents:0,outstanding_cents:0},entries:[]};
  const earlyRow=Book.summary(early.summary,null,'book:19')[2];
  assert.equal(earlyRow.value,'—');assert.match(earlyRow.label,/未关联工程/);
  assert.match(JSON.stringify(HQ.ledger(early,'book:19').summary),/未关联工程/);
  assert.equal(Book.summary(fixture.summary,fixture.accounting,fixture.scope)[2].value,'0.00');
  const old=Book.summary({outstanding_cents:23,receivable_cents:0},null,'project:123');
  assert.equal(old[2].value,'—');assert.equal(old[3].value,'0.23');
  assert.equal(old.some(r=>r.key==='materialReview'),false);
  for(const [patch,amount,label] of [[{},'—',/未关联/],[{engineeringAgreedReceivableCents:'4000'},'40.00',/工程约定/],
    [{engineeringAgreementNeedsReview:true},'—',/待核/],
    [{engineeringAgreementNeedsReview:true,agreementReviewCount:1,verifiedEngineeringAgreedReceivableCents:'1300'},'13.00',/待核 1 期/]]){
    const value={...fixture,summary:{...fixture.summary,contract_linked:false},accounting:{...fixture.accounting,contractId:null,contractRevenueCents:null,...patch}};
    const row=Book.summary(value.summary,value.accounting,value.scope)[2];
    assert.equal(row.value,amount);assert.match(row.label,label);
    const projected=HQ.ledger(value,value.scope).summary.find(item=>label.test(item.label));
    assert.ok(projected);assert.equal(projected.value,amount==='—'?'—':'¥ '+amount);
  }
});

test('材料取消全付后零余额仍保留待核笔数，已核实旧取消与旧服务不能混用',()=>{
  const owner=Dash.metrics({metrics:{materialPayableReview:{total:1,centsExact:'0'},payable:{total:0,centsExact:'0'}}},'2026-12');
  assert.match(owner.balances[1].reviewText,/取消待核.*1 笔/);
  const raw={id:'1',companyId:'2',readOnly:true,status:'已结清',materialReviewPending:true,amountCents:800};
  assert.match(HQ.card('payables',raw).status,/取消待核/);
  assert.match(HQ.finance('payables',raw).status,/取消待核/);
  assert.equal(HQ.card('payments',raw).status,'已结清');
  assert.equal(HQ.card('payables',{...raw,materialReviewPending:false}).status,'已结清');
  const base={nodeId:'3',name:'材料',quantity:1,received:0,remaining:1,paidCents:0,totalCents:10000,remainingCents:10000};
  const lines=[{...base,materialId:'10',payableId:'30'},
    {...base,materialId:'11',payableId:'31',totalCents:20000,remainingCents:17000,paidCents:3000,cancelled:true,materialReviewPending:true},
    {...base,materialId:'12',payableId:'32',paidCents:10000,remainingCents:0,cancelled:true,materialReviewPending:true},
    {...base,materialId:'13',payableId:'33',termsReviewPending:true}];
  const bundle={detail:{id:'4',nodes:[{id:'3',name:'基础',status:'IN_PROGRESS'}]},materials:{plans:[{materialPlanId:'20',nodeId:'3',lines}]},collections:{stages:[],records:[]},settle:{},followups:[]};
  const {nodeMoney,materialSummary}=Eng.recordView(bundle,{view:'funding',nodeId:'3',termsRole:true});
  assert.equal(nodeMoney.remainingText,Eng.centsText(10000));
  assert.equal(materialSummary.remainingAmountCents,10000);
  assert.equal(nodeMoney.materialReviewCount,2);
  assert.equal(nodeMoney.materialReviewText,Eng.centsText(17000));
  assert.equal(nodeMoney.reviewPaidText,Eng.centsText(13000));
  assert.equal(nodeMoney.termsReviewCount,1);
  const resolved={...lines[1],materialReviewPending:false};
  const reviewed=Eng.fundsSummary([{lines:[resolved],arrival:'已取消'}],[],'4');
  assert.equal(reviewed.remainingAmountCents,17000);
  assert.equal(reviewed.materialReviewCount,0);
});

test('工资、提成原单可能另需复核，不能把扣除材料待核后的余额当付款许可',()=>{
  const account={...fixture.accounting,contractId:null,contractRevenueCents:null,engineeringAgreementNeedsReview:true,
    agreementReviewCount:1,verifiedEngineeringAgreedReceivableCents:'1300'};
  const source={...fixture.summary,contract_linked:false};
  const payroll={id:'881',type:'PAYABLE',name:'工资待复核',source_type:'payroll',amount_cents:2000,status:'进行中'};
  const summary=Book.summary(source,account,fixture.scope);
  // 单发 A06 时模拟配对服务；合入 A03 时使用真实核算适配结果。
  const raw=Accounting.view(account,'123');
  const accounting=raw.engineeringAgreedLabel?raw:{...raw,engineeringAgreedLabel:'工程约定待收（已核）',
    engineeringAgreedText:'13.00',contractNotice:'未关联正式合同，仅列已核小计，待核 1 期。'};
  const page=screen('admin/finance-desk/index',{ready:true,view:'book',platformApiMode:true,journeyEnabled:true,
    journeyDeclaration:null,designReceiptForm:null,wbForm:null,registerType:'',bookAccountingUrl:'',bookStatus:'',
    bookScope:fixture.scope,bookAccounting:accounting,bookFlowTab:'cost',bookSummary:summary,bookResult:fixture,
    bookEntries:Book.filteredRows(Book.bookRows([payroll]),'cost'),bookEmployeeRows:[],
    ledgerFundRows:[],ledgerFundHistory:[],ledgerFundPending:[],stats:[]}).replace(/\s+/g,' ');
  assert.match(page,/工资待复核/);
  assert.match(page,/扣除材料待核后的余额.*20\.00/);
  assert.match(page,/不代表可直接付款.*工资.*提成.*原单/);
  assert.match(page,/工程约定待收.*13\.00.*未关联正式合同.*待核\s*1\s*期/);
  assert.doesNotMatch(page,/可办理小计|合同待收\s*¥0/);
});

test('重核价、退料与取消待核不可抹掉材料实付：同一应付原单按项目去重',()=>{
  const due={nodeId:'3',name:'材料',materialId:'10',payableId:'30',quantity:1,totalCents:10000,paidCents:3000,remainingCents:7000};
  for(const flags of [{termsReviewPending:true},{movements:[{kind:'RETURN',settlementStatus:'PENDING_SETTLE'}]},
    {cancelled:true,materialReviewPending:true}]) {
    const line={...due,...flags};
    const bundle={detail:{id:'4',nodes:[{id:'3',name:'基础',status:'IN_PROGRESS'}]},
      materials:{plans:[{materialPlanId:'20',nodeId:'3',lines:[line,{...line,materialId:'11'}]}]},
      collections:{stages:[],records:[]},settle:{},followups:[]};
    const view=Eng.recordView(bundle,{view:'funding',nodeId:'3',termsRole:true});
    const html=screen('build/record/index',{...view,view:'funding',materialFinanceVisible:true}).replace(/\s+/g,' ');
    assert.match(html,/已付\s*¥?\s*30(?:\.00)?/);
    assert.equal(view.nodeMoney.paidCents,3000);
    assert.equal(view.materialSummary.paidCents,3000);
    assert.equal(view.materialSummary.remainingAmountCents,0);
    assert.equal(view.nodeMoney.termsReviewCount + view.nodeMoney.materialReviewCount,1);
    assert.match(html,/待核.*1 笔/);
    assert.doesNotMatch(html,/可办理小计/);
  }
});

test('公司历史月收支页不能把当前已挂未付误读成所选月末待付',()=>{
  const page=screen('admin/finance-desk/index',{ready:true,view:'book',platformApiMode:true,journeyEnabled:true,
    journeyDeclaration:null,designReceiptForm:null,wbForm:null,registerType:'',bookAccountingUrl:'',bookStatus:'',
    bookScope:'company',bookMonth:'2026-10',bookFlowTab:'cash',companyLedger:{metrics:[],entries:[]},
    bookSummary:Book.summary(fixture.summary,null,'company'),bookResult:fixture,bookEntries:[],bookEmployeeRows:[],
    ledgerFundRows:[],ledgerFundHistory:[],ledgerFundPending:[],stats:[]}).replace(/\s+/g,' ');
  assert.match(page,/当前已挂未付\s*¥90\.00/);
  assert.match(page,/不代表可直接付款/);
});

test('核算保留原应付余额指标键及旧值，新页面只展示正确的分列口径',()=>{
  const row=Accounting.view(fixture.accounting,fixture.accounting.projectId);
  // ¥20 为旧接口未付，¥90 为含取消待核的新口径，不得用同一个键表达两个金额。
  assert.equal(row.metrics.find(item=>item.key==='payableOutstandingCents')?.value,'20.00');
  for(const ownerView of [false,true]){
    const body=screen('admin/accounting/index',{ready:true,ownerView,row,history:[]}).replace(/\s+/g,' ');
    assert.match(body,/已挂未付\s*¥\s*90\.00/);
    assert.match(body,/扣除材料待核后的余额\s*¥\s*20\.00/);
    assert.doesNotMatch(body,/(应付余额|正式应付待付)\s*¥\s*20\.00/);
  }
});

test('旧材料计划合计不可分配给多笔原应付或混有其他金额来源的计划',()=>{
  const projectId='4';
  const one={nodeId:'3',name:'材料1',materialId:'10',payableId:'30',quantity:1};
  const two={...one,name:'材料2',materialId:'11',payableId:'31'};
  const three={...one,name:'材料3',materialId:'12',payableId:'32'};
  const totals={totalCents:10000,paidCents:3000,remainingCents:7000};
  const view=lines=>Eng.recordView({detail:{id:projectId,nodes:[{id:'3',name:'基础',status:'IN_PROGRESS'}]},
    materials:{projectId,plans:[{...totals,materialPlanId:'20',nodeId:'3',lines}]},collections:{stages:[]},settle:{},followups:[]},
    {view:'funding',nodeId:'3',termsRole:true});
  const amounts=({payableCents,paidCents,remainingAmountCents})=>[payableCents,paidCents,remainingAmountCents];
  assert.deepEqual(amounts(view([one,{...two,projectId:'5'},{...three,cancelled:true}]).materialSummary),[10000,3000,7000]);
  assert.deepEqual(amounts(view([one,two]).materialSummary),[0,0,0]);
  assert.deepEqual(amounts(view([one,{...two,project_id:'5',...totals}]).materialSummary),[0,0,0]);
  assert.deepEqual(amounts(view([one,{...two,cancelled:true,materialReviewPending:true,...totals}]).materialSummary),[10000,3000,0]);
  assert.deepEqual(amounts(view([{...one,...totals},two]).materialSummary),[10000,3000,7000]);
});

test('只回部分字段的旧材料与父合计冲突时不拼接出新金额',()=>{
  const projectId='4';
  const line={nodeId:'3',name:'材料1',materialId:'10',payableId:'30',quantity:1};
  const view=totalCents=>Eng.recordView({detail:{id:projectId,nodes:[{id:'3',name:'基础',status:'IN_PROGRESS'}]},
    materials:{projectId,plans:[{totalCents:10000,paidCents:3000,remainingCents:7000,materialPlanId:'20',nodeId:'3',
      lines:[{...line,totalCents}]}]},collections:{stages:[]},settle:{},followups:[]},
    {view:'funding',nodeId:'3',termsRole:true});
  const conflict=view(8000);
  const {materialSummary,nodeMoney}=conflict;
  for(const row of [materialSummary,nodeMoney]){
    assert.equal(row.payableCents,null);
    assert.equal(row.paidCents,null);
    assert.equal(row.remainingAmountCents,null);
  }
  const html=screen('build/record/index',{...conflict,view:'funding',materialFinanceVisible:true}).replace(/\s+/g,' ');
  assert.match(html,/材料应付\s*—.*已付\s*—.*扣除待核后余额\s*—.*旧材料金额不一致.*核对原应付/);
  const accepted=view(10000).materialSummary;
  assert.deepEqual([accepted.payableCents,accepted.paidCents,accepted.remainingAmountCents],[10000,3000,7000]);
});
