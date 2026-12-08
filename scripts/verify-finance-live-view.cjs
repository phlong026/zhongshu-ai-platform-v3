const test=require('node:test'),assert=require('node:assert/strict'),PF=require('../miniprogram/utils/platform-finance'),V=require('../miniprogram/utils/finance-workbench-view'),{day}=require('../miniprogram/utils/finance-date');
test('actual HTTP date formats share the Shanghai accounting day across month boundaries',()=>{
 for(const date of ['2026-11-17',[2026,11,17],1794844800000])assert.equal(day(date),'2026-11-17');
 assert.equal(day(Date.UTC(2026,9,31,16)),'2026-11-01');assert.equal(day(null),'');assert.equal(day([2026,2,30]),'');
 const rows=[{id:'r',status:'已登记',receivedDate:1794844800000,amountCents:10000000}];const paid=[{id:'p',status:'已核实',payDate:[2026,11,17],amountCents:1100000}];
 assert.equal(PF.metrics(rows,paid,[],'2026-11').net,'89000.00');assert.equal(PF.metrics(rows,paid,[],'2026-10').received,'0.00');assert.equal(PF.ledgerRows(rows,paid,[],'2026-11').rows.length,2);
});
test('ledger money uses separators and never exposes technical source fields as titles',()=>{
 assert.equal(V.money(60000000),'600,000.00');assert.equal(V.money(-123456),'-1,234.56');
 const rows=V.bookRows([{id:'1',type:'PAYMENT',date:[2026,11,17],amount_cents:600000,name:'engineering',source_ref:'1118:1:FULL',status:'已核实'},{id:'2',type:'PAYABLE',amount_cents:240000,name:'FULL',source_type:'design'},{id:'3',type:'PAYABLE',amount_cents:240000,name:'设计费报销',source_type:'reimbursement',category:'员工往来'},{id:'4',type:'ADVANCE',amount_cents:240000,name:'FULL'}]);
 assert.equal(rows[0].name,'材料采购');assert.equal(rows[0].date,'2026-11-17');assert.equal(V.filteredRows(rows,'cost').length,1);assert.equal(V.filteredRows(rows,'cash').length,1);assert.equal(V.filteredRows(rows,'employee').length,2);
});
test('book search and scope filters keep company/project/early books distinct',()=>{
 const books=[{scope:'company',name:'公司日常账',status:'公司日常'},{scope:'project:1',name:'张先生乡墅',status:'PENDING_START'},{scope:'book:2',name:'李先生前期',status:'前期账本'}];
 assert.equal(V.books(books,'张','all')[0].statusText,'待开工');assert.equal(V.books(books,'张','company').length,0);assert.equal(V.books(books,'','book').length,1);
});
test('现金、费用和员工结算根据各自原单分类，已接续的前期账不再列为前期',()=>{
 const entries=V.bookRows([
  {type:'RECEIPT',id:'71',amount_cents:8100},
  {type:'PAYABLE',id:'72',amount_cents:2700,status:'进行中',category:'运输'},
  {type:'PAYMENT',id:'73',payable_id:'72',amount_cents:1100,funding_type:'COMPANY'},
  {type:'CONFIRMED_ENGINEERING_COST',id:'74',amount_cents:2500,status:'已确认'},
  {type:'PAYABLE',id:'75',amount_cents:3300,status:'已作废'},
  {type:'ADVANCE',id:'76',payable_id:'72',amount_cents:1600,funding_type:'EMPLOYEE'},
  {type:'PAYABLE',id:'77',amount_cents:1600,source_type:'reimbursement',source_ref:'76'},
  {type:'PAYMENT',id:'78',payable_id:'77',amount_cents:700,source_type:'reimbursement',funding_type:'COMPANY'},
  {type:'EXPENSE_REFUND',id:'79',amount_cents:200,funding_type:'EMPLOYEE'}
 ]);
 const cash=V.filteredRows(entries,'cash'),cost=V.filteredRows(entries,'cost'),employee=V.filteredRows(entries,'employee');
 assert.deepEqual(cash.map(row=>row.id),['71','73','78']);
 assert.deepEqual(cost.map(row=>row.id),['72','74']);
 assert.equal(cash.find(row=>row.id==='73').payable_id,cost[0].id);
 assert.equal(employee.find(row=>row.id==='77').source_ref,employee.find(row=>row.type==='ADVANCE').id);
 assert.equal(cash.find(row=>row.id==='78').payable_id,employee.find(row=>row.id==='77').id);
 const rows=V.books([
  {scope:'project:82',name:'合成工程',book_id:'81'},
  {scope:'book:81',name:'合成原前期账',project_id:'82'},
  {scope:'book:83',name:'合成待接续账'},
  {scope:'company',name:'公司日常账'}
 ]);
 assert.deepEqual(rows.map(row=>row.scope),['project:82','book:83','company']);
});

test('original design fee route reads only exact version and cannot consume a late response after a post change', async () => {
  const vm=require('node:vm'), fs=require('node:fs');
  const attach=(p,api)=>{
    const module={exports:{}};
    vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/design-finance.js','utf8'),{module,require:()=>({})});
    module.exports(p,api);
  };
  const financeWxml=fs.readFileSync('miniprogram/pages/admin/finance-desk/index.wxml','utf8');
  assert.match(financeWxml, /<brand-header back hide-home fixed account-font title="原设计费用"\/>/,
    'the historical fee subpage must provide a back button without a redundant workbench button');
  const id='9007199254740993', sent=[], page={
    data:{view:'design-fees',designFeeOriginalAllowed:true}, options:{commissionId:id,submissionVersion:'2'},
    canViewOriginalDesignFees(){return this.allowed;}, allowed:true,
    financeReadGuard(){return ()=>this.allowed;},setData(p){Object.assign(this.data,p);}
  };
  let response={list:[{commissionId:id,submissionVersion:2,stage:'FIRST',payableId:'9007199254740995',expectedCents:10000}]};
  attach(page,{async originalDesignFees(...args){sent.push(args);return await response;}});
  await page.loadOriginalDesignFees();
  assert.deepEqual(sent[0],[id,'2']);
  assert.equal(page.data.designFeeRows.length,1);
  assert.equal(page.data.designFeeRows[0].payableId,'9007199254740995');
  assert.equal(page.data.designFeeRows[0].stageLabel,'首款');
  response={list:[{commissionId:id,submissionVersion:1,stage:'FIRST',payableId:'9007199254740995'}]};
  await page.loadOriginalDesignFees();
  assert.equal(page.data.designFeeStatus,'error');
  assert.equal(page.data.designFeeRows.length,0);
  response={list:[]};
  await page.loadOriginalDesignFees();
  assert.equal(page.data.designFeeStatus,'ready');
  assert.equal(page.data.designFeeRows.length,0);
  let resolve;
  response=new Promise(r=>{resolve=r;});
  const stale=page.loadOriginalDesignFees();
  page.allowed=false;
  resolve({list:[{commissionId:id,submissionVersion:2,stage:'TAIL',payableId:'99'}]});
  await stale;
  assert.equal(page.data.designFeeRows.length,0);
  const count=sent.length;
  await page.loadOriginalDesignFees();
  assert.equal(sent.length,count);
  assert.equal(page.data.designFeeOriginalAllowed,false);
});
