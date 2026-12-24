const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const dir=path.resolve(__dirname,'../miniprogram/pages/admin/finance-desk');
function harness(role='boss',orgType='store',id='9007199254740999',view='project'){
 let spec,gen=1,post={roleCode:role,orgType,orgName:'TEST ONLY'},postId='p1';const calls=[];
 const http={token:()=> 'TEST ONLY',currentPostId:()=>postId,sessionGeneration:()=>gen,requestGuard:()=>{const g=gen;return()=>g===gen;},get:async()=>({})};
 const api=new Proxy({projectLedger:async(...args)=>{calls.push(['projectLedger',...args]);return{summary:{receivedCents:48000000},entries:{list:[],total:0}};}},{get:(o,k)=>o[k]||(()=>{calls.push([k]);return Promise.resolve(k==='reconciliation'?{}:[]);})});
 const req=n=>n==='../accounting/model'?require('../miniprogram/pages/admin/accounting/model'):n.endsWith('/api-scope')?()=>JSON.stringify([gen,postId,post.roleCode,post.orgType]):n.endsWith('/api/http')?http:n.endsWith('/api/auth')?{currentApiPost:()=>post}:n.endsWith('/api/finance')?api:n.endsWith('/finance-keyboard')?{start(){},stop(){}}:n.endsWith('/platform-todos-page')?{...require('../miniprogram/utils/platform-todos-page'),refresh(){calls.push(['todos']);}}:n.endsWith('/work-reports-page')?{init(){},invalidate(){},load(){return Promise.resolve();}}:n.endsWith('/view-container')?{routeValue:v=>v||''}:n.endsWith('/finance-workbench-view')?require('../miniprogram/utils/finance-workbench-view'):n.endsWith('/finance-date')?require('../miniprogram/utils/finance-date'):n.endsWith('/platform-finance')?{...require('../miniprogram/utils/platform-finance'),metrics:()=>({}),shortcuts:()=>[],ledgerRows:()=>({rows:[]})}:n.endsWith('/access')?{context:()=>({})}:n.endsWith('/finance-desk')?{url:()=>''}:n==='./journey'?()=>{}:n==='./workbench'?p=>{p.loadWorkbench=()=>{};p.loadBookLedger=()=>{calls.push(['bookLedger']);};p.installWorkbenchActions=()=>{};}:n==='./platform-actions'?p=>{p.resumePayment=()=>{};p.openRegister=()=>calls.push(['openRegister']);}:n==='./design-finance'?attach:{};
 let attach;const mod={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(dir,'design-finance.js'),'utf8'),{module:mod,require:req,wx:{showToast(){}}});attach=mod.exports;
 vm.runInNewContext(fs.readFileSync(path.join(dir,'index.js'),'utf8'),{Page:p=>spec=p,require:req,wx:{showToast(){}},setInterval,clearInterval});
 const page={...spec,data:{...spec.data},setData(p,cb){Object.assign(this.data,p);if(cb)cb();}};page.onLoad({view,id});
 return{page,calls,api,async show(){page.onShow();await new Promise(r=>setImmediate(r));},switchPost(r='finance',org='store'){post={roleCode:r,orgType:org};postId='p2';gen++;}};
}
for(const role of ['boss','owner'])test(role+' loads only the same project ledger, with no registration attachment',async()=>{const h=harness(role);await h.show();assert.deepEqual(h.calls,[['projectLedger','9007199254740999',1,20]]);assert.equal(h.page.data.projectLedgerReadOnly,true);assert.equal(h.page.data.projectLedgerSummary.length,4);assert.equal(h.page.openRegister,undefined);});
test('non-store, missing/invalid id and non-project boss routes never load finance APIs',async()=>{for(const args of [['boss','headquarters'],['boss','store',''],['boss','store','0'],['boss','store','1/2'],['boss','store','123','flows']]){const h=harness(...args);await h.show();assert.deepEqual(h.calls,[]);}});
test('switching identity cannot paginate or reopen the old boss project',async()=>{const h=harness();await h.show();h.switchPost();await h.page.loadProjectLedger(true);await h.show();assert.equal(h.calls.length,1);assert.equal(h.page.data.projectLedgerEntries.length,0);assert.equal(h.page.data.projectLedgerSummary.length,0);});
test('switching from finance to boss cannot reuse the original route project',async()=>{const h=harness('finance');await h.show();const count=h.calls.length;h.switchPost('boss');await h.show();assert.equal(h.calls.length,count);assert.equal(h.page.data.platformApiMode,false);assert.equal(h.page.data.projectLedgerSummary.length,0);});
test('late ledger response from the previous identity never refills a cleared page',async()=>{const h=harness();let resolve;h.api.projectLedger=()=>new Promise(r=>{resolve=r;});await h.show();h.switchPost();await h.show();resolve({summary:{receivedCents:48000000},entries:{list:[],total:0}});await new Promise(r=>setImmediate(r));assert.equal(h.page.data.projectLedgerSummary.length,0);assert.equal(h.page.data.projectLedgerEntries.length,0);});
test('finance and lead retain full finance and project loading',async()=>{for(const role of ['finance','finance-lead']){const h=harness(role);await h.show();assert.equal(h.page.data.projectLedgerReadOnly,false);for(const kind of ['receipts','payments','refunds','designFees','bookLedger','todos'])assert.ok(h.calls.some(c=>c[0]===kind),kind);assert.equal(typeof h.page.openRegister,'function');}});
test('project write actions are guarded by the read-only parent, and no raw source references appear in ledger rows',()=>{
 const xml=fs.readFileSync(path.join(dir,'project-books.wxml'),'utf8');
 assert.ok(xml.includes('bookEntryReadOnly:true'));
 for(const view of ['payments','expenses'])assert.ok(xml.includes('data-view="'+view+'" bindtap="openLedgerBusiness"'));
 assert.ok(!xml.includes('>材料进度<'));
 assert.ok(!xml.includes('item.sourceRef'));assert.ok(!xml.includes('item.source_ref'));
});

test('confirmed original engineering costs preserve distinct source numbers without changing cash',async()=>{
 const h=harness(),numbers=['9007199254740993','9007199254740994'];h.api.projectLedger=async()=>({summary:{receivedCents:25000,paidCents:10000,refundedCents:0,expenseRefundedCents:0,payableCents:24000},entries:{list:numbers.map(originalId=>({id:Number('9007199254740992'),type:'CONFIRMED_ENGINEERING_COST',amountCents:12000,occurredOn:'2026-11-27',status:'已确认',originalExpenseId:originalId})),total:2}});
 await h.show();const rows=h.page.data.projectLedgerEntries;
 assert.equal(rows.map(row=>row.originalExpenseId).join(','),numbers.join(','));
 assert.equal(rows.map(row=>row.key).join(','),numbers.map(n=>'CONFIRMED_ENGINEERING_COST:'+n).join(','));
 for(const row of rows){assert.equal(row.typeLabel,'已确认工程费用（未挂应付）');assert.equal(row.sign,'');assert.equal(row.amountText,'120.00');}
 assert.ok(fs.readFileSync(path.join(dir,'project-books.wxml'),'utf8').includes('原费用单'));
 assert.equal(h.page.data.projectBookNet,'150.00');assert.equal(h.page.openRegister,undefined);
});

const { connect, render } = require('./role-page-runtime.cjs');
const realAuth = require('../miniprogram/api/auth');
const projectId = '9007199254740999', recordId = '9007199254740993', voucherId = '9007199254740995';
const ledgerRoute = '/franchise/finance/projects/' + projectId + '/ledger';
const tick = () => new Promise(resolve => setImmediate(resolve));
async function flush() { for (let i = 0; i < 8; i++) await tick(); }
const nodesText = nodes => nodes.map(node => (node.text || '') + nodesText(node.children || [])).join('');
function ledgerFixture() {
 const rows = [
  { type: 'RECEIVABLE', status: 'OPEN', details: {} },
  { type: 'PENDING_RECEIPT', status: '待登记', details: { name: '待核实合同回款', counterparty: '客户甲' } },
  { type: 'EMPLOYEE_REFUND', status: '已核实', details: { name: '交通退回员工', counterparty: '车队', voucherFileId: voucherId } },
  { type: 'PAYMENT', status: '已核实', details: { name: '运输费用', counterparty: '运输商', accountName: '公司银行', transactionNo: '原流水号', voucherFileId: voucherId, note: '已核对运输收据' }, canRefund: true, canRevise: true, canVoid: true, canCorrect: true }
 ];
 return { projectName: '甲工程', summary: { receivedCents: 100000, paidCents: 86000, refundedCents: 0, expenseRefundedCents: 0, receivableCents: 100000, payableCents: 86000 }, entries: { total: rows.length, list: rows.map(row => ({ id: Number(recordId), recordId, amountCents: 1000, occurredOn: '2026-11-28', sourceRef: 'private-source-ref', ...row })) } };
}
async function realLedger(role = 'boss', response = ledgerFixture(), id = projectId, handler = () => undefined, routeOptions = '', permissions) {
 const currentLedgerRoute = '/franchise/finance/projects/' + id + '/ledger';
 const runtime = await connect({ lifecycles: true });
 const env = { runtime, requests: [], downloads: [], opened: [], handler };
 const post = { postId: '42', userId: '701', tenantId: '1', orgId: '31', roleCode: role, orgType: 'store', orgName: '甲公司' };
 post.permissions = permissions ?? (['finance','finance-lead'].includes(role) ? ['franchise:fin:register'] : []);
 realAuth.saveLogin({ accessToken: 'ledger-token', userId: '701' }); realAuth.savePosts([post]); realAuth.switchPost('42');
 const respond = (request, data) => request.success({ statusCode: 200, data: { code: 0, data } });
 wx.request = request => {
  const route = new URL(request.url).pathname.replace('/admin-api', ''); env.requests.push({ route, request });
  if (env.handler(route, request)) return {};
  const data = route === currentLedgerRoute || route === currentLedgerRoute + '/manager' ? response : route.endsWith('/download-tickets')
   ? { downloadUrl: '/admin-api/franchise/assets/' + voucherId + '/content?token=test-ticket' }
   : route === '/platform/posts/mine' ? [post] : [];
  setImmediate(() => respond(request, data)); return {};
 };
 wx.getFileSystemManager = () => ({ statSync: () => ({ size: 20 }), readFileSync: () => '%PDF-1.4 test' });
 wx.downloadFile = request => { env.downloads.push(request); setImmediate(() => request.success({ statusCode: 200, tempFilePath: '/test/voucher.pdf' })); return { onHeadersReceived(callback) { callback({ header: { 'Content-Type': 'application/pdf' } }); } }; };
 wx.openDocument = options => env.opened.push(options);
 wx.previewImage = options => env.opened.push(options);
 env.respond = respond;
 env.switchPost = () => { realAuth.savePosts([post, { ...post, postId: '43', orgId: '32' }]); realAuth.switchPost('43'); };
 await runtime.callWxMethod('navigateTo', { url: '/pages/admin/finance-desk/index?view=project&id=' + id + routeOptions }); await flush();
 env.page = getCurrentPages().at(-1); env.ui = await runtime.currentPage();
 env.text = () => nodesText(render(path.join(dir, 'index.wxml'), env.page.data));
 return env;
}

test('财务项目账本留在当前页同步收据，保留筛选并暂停表单及后台刷新', async t => {
 t.mock.timers.enable({apis:['setInterval']});
 const scope='project:'+projectId,ledger='/franchise/finance/workbench/ledger';
 let received=0;
 const env=await realLedger('finance-lead',undefined,projectId,(route,request)=>{
  if(route!==ledger)return false;
  assert.equal(request.data.scope,scope);
  const summary={received_cents:received,paid_cents:0,refunded_cents:0,expense_refunded_cents:0,committed_cents:0,
   receivable_cents:1000-received,outstanding_cents:0};
  const entries=received?[{id:recordId,type:'RECEIPT',amount_cents:received,date:'2026-12-09',name:'测试收款'}]:[];
  setImmediate(()=>request.success({statusCode:200,data:{code:0,data:{summary,entries,book:{name:'甲工程'},reimbursementIds:[]}}}));
  return true;
 });
 const count=()=>env.requests.filter(row=>row.route===ledger).length;
 assert.equal(env.page.data.bookNet,'0.00');
 const initial=count();
 received=250;
 // onShow already performed the immediate read; the visible fallback must not fire before 30s.
 t.mock.timers.tick(6000);
 await flush();
 assert.equal(count(),initial);
 t.mock.timers.tick(24000);
 await flush();
 assert.equal(count(),initial+1);
 assert.equal(env.page.data.bookNet,'2.50');
 assert.equal(env.page.data.bookEntries[0].id,recordId);
 assert.equal(env.page.data.bookLoading,false);
 const draft={type:'receipt',amount:'9.00'};
 env.page.setData({wbForm:draft});
 // The next 30s interval must be suppressed while the ledger form is active.
 t.mock.timers.tick(30000);
 await flush();
 assert.equal(count(),initial+1);
 assert.deepEqual(env.page.data.wbForm,draft);
 env.page.onHide();
 // Hiding the page must clear the interval, so another 30s never requests.
 t.mock.timers.tick(30000);
 await flush();
 assert.equal(count(),initial+1);
});

test('真实老板及经营者项目账按原单类型打开详情与凭据，所有财务写入口均不出现', async () => {
 for (const role of ['boss', 'owner']) {
  const env = await realLedger(role), text = env.text();
  for (const label of ['合同应收', '待核实收款', '垫付退回员工', '付款']) assert.ok(text.includes(label), label);
  assert.ok(!text.includes('private-source-ref'));
  assert.equal(env.page.data.projectBookNet, '140.00');
  assert.equal(new Set(env.page.data.projectLedgerEntries.map(row => row.key)).size, 4);
  await (await env.ui.$('button[data-key="PAYMENT:' + recordId + '"]')).tap();
  for (const detail of [recordId, '运输商', '公司银行', '原流水号', '已核对运输收据']) assert.ok(env.text().includes(detail), detail);
  for (const handler of ['openRegister', 'refundBookEntry', 'openRevision', 'openPaymentVoid', 'openCorrection', 'openFinanceSupplement']) {
   assert.equal(await env.ui.$('[bindtap="' + handler + '"]'), null, handler);
   assert.equal(env.page[handler], undefined, handler);
  }
  await (await env.ui.$('[bindtap="openBookVoucher"]')).tap();
  const tickets = env.requests.filter(row => row.request.method === 'POST');
  assert.deepEqual(tickets.map(row => row.route), ['/franchise/assets/' + voucherId + '/download-tickets']);
  assert.equal(tickets[0].request.header['X-Post-Id'], '42');
  assert.equal(env.downloads[0].header['X-Post-Id'], '42');
  assert.equal(env.downloads[0].header['tenant-id'], '1');
  assert.equal(env.opened[0].filePath, '/test/voucher.pdf');
  await (await env.ui.$('[bindtap="closeBookEntry"]')).tap(); assert.equal(env.page.data.bookEntryDetail, null);
 }
});

test('无法精确恢复的旧数字编号不猜测原单或凭据', async () => {
 const fixture = ledgerFixture(); delete fixture.entries.list[3].recordId;
 fixture.entries.list[3].details.voucherFileId = Number(voucherId);
 const env = await realLedger('boss', fixture), row = env.page.data.projectLedgerEntries[3];
 assert.equal(row.id, ''); assert.equal(row.voucher_file_id, '');
 await (await env.ui.$('button[data-key="' + row.key + '"]')).tap();
 assert.equal(env.page.data.bookEntryDetail, null);
 assert.equal(env.requests.filter(row => row.request.method === 'POST').length, 0);
});

test('切岗、隐藏页面或关闭原单使未完成的凭据请求失效', async () => {
 for (const stop of [env => env.switchPost(), env => env.page.onHide(), env => env.page.closeBookEntry()]) {
  const env = await realLedger();
  await (await env.ui.$('button[data-key="PAYMENT:' + recordId + '"]')).tap();
  let pending;
  env.handler = (route, request) => { if (route.endsWith('/download-tickets')) { pending = request; return true; } };
  const opening = env.page.openBookVoucher(); await flush(); assert.ok(pending);
  stop(env); env.respond(pending, { downloadUrl: '/admin-api/franchise/assets/' + voucherId + '/content?token=test-ticket' });
  await opening;
  assert.equal(env.downloads.length, 0); assert.equal(env.opened.length, 0);
 }
});

test('退给员工的款保持中性，只有公司收到的钱显示入账方向', async () => {
 const fixture = ledgerFixture();
 const common = { amountCents: 8000, occurredOn: '2026-11-28', status: '已核实' };
 const employee = fixture.entries.list.find(row => row.type === 'EMPLOYEE_REFUND');
 Object.assign(employee, common);
 const company = { ...common, type: 'EXPENSE_REFUND', recordId: '9007199254741001', details: { name: '退款退回公司' } };
 const recovery = { ...common, type: 'RECEIPT', recordId: '9007199254741002', details: { name: '员工归还公司' } };
 fixture.entries.list.push(company, recovery);
 fixture.entries.total += 2;
 fixture.summary.receivedCents += 8000;
 fixture.summary.expenseRefundedCents += 8000;
 const env = await realLedger('boss', fixture);
 const rows = env.page.data.projectLedgerEntries;
 const refund = rows.find(row => row.type === 'EMPLOYEE_REFUND');
 assert.equal(refund.typeLabel, '垫付退回员工');
 assert.equal(refund.amountText, '80.00');
 assert.equal(refund.sign, '');
 assert.equal(refund.tone, '');
 for (const row of rows.filter(row => ['RECEIPT', 'EXPENSE_REFUND'].includes(row.type))) {
  assert.equal(row.sign, '+');
  assert.equal(row.tone, 'income');
 }
 assert.equal(env.page.data.projectBookNet, '300.00', '公司汇总只反映公司实际收到的原款与退款');
 await (await env.ui.$('button[data-key="EMPLOYEE_REFUND:' + recordId + '"]')).tap();
 assert.equal(env.page.data.bookEntryDetail.id, recordId);
 assert.equal(env.page.data.bookEntryDetail.voucher_file_id, voucherId);
});

test('项目负责人的账本金额可切换明细，撤权后清空对应款项', async () => {
 const breakdown = (name, amountCents) => ({total:1, list:[{key:name, name, amountCents}]});
 const summaries = {receivedCents:'100000', receivableCents:'80000', companyNetPaidCents:'10000',
  payableOutstandingCents:'20000', confirmedCostCents:'30000'};
 const authorized = {projectName:'甲工程', sections:['payments','cost','expenses'], summary:summaries, entries:{total:0,list:[]}};
 const lines = {receipts:breakdown('首期到账','100000'),receivables:breakdown('待收尾款','80000'),
  payments:breakdown('基础劳务实付','10000'),payables:breakdown('基础劳务待付','20000'),costs:breakdown('LABOR','30000')};
 const env = await realLedger('project-manager', {...authorized, breakdown:lines.receipts});
 const route = ledgerRoute + '/manager';
 const sections = () => env.requests.filter(row=>row.route.includes('/ledger')).map(row=>[row.route,row.request.data.section]);
 assert.deepEqual(sections(), [[route,'receipts']]);
 assert.ok(env.text().includes('首期到账'));
 assert.ok(env.text().includes('公司净付款'));
 assert.ok(env.text().includes('已确认项目成本'));
 assert.ok(!env.text().includes('材料进度'));
 assert.ok(!env.text().includes('负责人查看权限'));
 assert.equal(env.page.openRegister, undefined);
 let granted = true;
 env.handler = (path, request) => {
  if (path !== route) return false;
  const section = request.data?.section;
  env.respond(request, granted ? {...authorized,breakdown:lines[section]}
   : {...authorized, sections:[], breakdown:section==='receipts'?lines.receipts:null});
  return true;
 };
 for (const [section, name] of [['receivables','待收尾款'],['payments','基础劳务实付'],
   ['payables','基础劳务待付'],['costs','劳务']]) {
  await (await env.ui.$('.manager-ledger-metric[data-section="'+section+'"]')).tap();
  await flush();
  assert.equal(sections().at(-1)[1],section);
  assert.ok(env.text().includes(name));
  assert.ok(!env.text().includes('首期到账'));
 }
 assert.ok(await env.ui.$('[data-view="expenses"]'));
 granted = false;
 await env.page.loadProjectLedger();
 assert.ok(!env.text().includes('公司净付款'));
 assert.ok(!env.text().includes('项目费用'));
 assert.ok(!env.text().includes('已确认项目成本'));
 assert.ok(env.text().includes('首期到账'));
});

test('负责人翻页遇到新增款或同笔数更正时，重读当前分类，不拼两份明细', async () => {
 const route=ledgerRoute+'/manager';
 const row=(i, amount=100)=>({key:'receipt:'+i,name:'收款 '+i,date:'2026-11-'+String(i).padStart(2,'0'),amountCents:String(amount)});
 let lines=Array.from({length:21},(_,i)=>row(21-i)), revision='a'.repeat(32);
 const pages=[];
 const env=await realLedger('project-manager', null, projectId, (path, request)=>{
  if (path!==route) return false;
  const {pageNo,pageSize,section}=request.data;
  pages.push([pageNo,section]);
  const offset=(pageNo-1)*pageSize;
  setImmediate(()=>request.success({statusCode:200,data:{code:0,data:{projectName:'同一测试工程',sections:[],
   summary:{receivedCents:String(lines.reduce((total,item)=>total+Number(item.amountCents),0))},
   breakdown:{revision,total:lines.length,list:lines.slice(offset,offset+pageSize)}}}}));
  return true;
 });
 const entries=()=>env.page.data.projectLedgerEntries;
 const total=()=>env.page.data.projectLedgerSummary.find(item=>item.key==='receipts').value;
 const more=async()=>{env.page.moreProjectLedger();await flush();};
 await more();
 assert.equal(new Set(entries().map(r=>r.key)).size,21);
 assert.deepEqual(pages.splice(0),[[1,'receipts'],[2,'receipts']]);
 await env.page.loadProjectLedger();
 lines=[row(22,200),...lines];revision='b'.repeat(32);
 await more();
 assert.deepEqual(pages.splice(0),[[1,'receipts'],[2,'receipts'],[1,'receipts']]);
 assert.equal(entries()[0].key,'receipt:22');
 assert.equal(entries().length,20);
 assert.equal(total(),'23.00');
 await more();
 assert.equal(new Set(entries().map(r=>r.key)).size,22);
 assert.equal(entries().reduce((sum,item)=>sum+Number(item.amountText),0),23);
 await env.page.loadProjectLedger();
 pages.splice(0);
 // Same total, same amounts and same keys: only the date in the first page was corrected.
 lines=lines.map(item=>item.key==='receipt:22'?{...item,date:'2026-11-23'}:item);
 revision='c'.repeat(32);
 await more();
 assert.deepEqual(pages,[[2,'receipts'],[1,'receipts']]);
 assert.equal(entries()[0].dateText,'2026-11-23');
 assert.equal(total(),'23.00');
});

for (const [role, section, type] of [['boss', '', 'RECEIPT'], ['finance', 'payables', 'PAYABLE']]) {
 test(role+' 普通账本翻页不会混入另一版的原单', async () => {
  const row = (i, amountCents = 100) => ({
   recordId: String(9007199254740999n + BigInt(i)), type, amountCents, occurredOn:'2026-11-'+String(i).padStart(2,'0'),
   status:type==='PAYABLE'?'未付款':'已登记', details:{name:'原单 '+i,payableRemainingCents:type==='PAYABLE'?String(amountCents):null}
  });
  let rows = Array.from({length:21},(_,i)=>row(21-i)), revision='a'.repeat(32), denied=false;
  const pages=[];
  const env = await realLedger(role, undefined, projectId, (route, request) => {
   if (route !== ledgerRoute) return false;
   const {pageNo,pageSize,section:actual=''} = request.data;
   assert.equal(actual,section);
   pages.push(pageNo);
   if (denied) {
    setImmediate(()=>request.success({statusCode:200,data:{code:403,msg:'无权限'}}));
    return true;
   }
   const amount=rows.reduce((n,i)=>n+i.amountCents,0);
   const base={projectName:'测试项目', summary:{receivedCents:type==='RECEIPT'?amount:0,paidCents:0,
    refundedCents:0,expenseRefundedCents:0,receivableCents:0,payableCents:type==='PAYABLE'?amount:0},
    entries:{total:rows.length,list:rows.slice((pageNo-1)*pageSize,pageNo*pageSize)}};
   setImmediate(()=>request.success({statusCode:200,data:{code:0,data:revision ? {...base,revision} : base}}));
   return true;
  }, section ? '&readOnly=1&fromLedger=1&section='+section : '');
  const entries=()=>env.page.data.projectLedgerEntries;
  const more=async()=>{env.page.moreProjectLedger();await flush();};
  await more();
  assert.equal(new Set(entries().map(i=>i.key)).size,21);
  assert.deepEqual(pages.splice(0),[1,2]);

  await env.page.loadProjectLedger();
  rows=[row(22,200),...rows];revision='b'.repeat(32);
  await more();
  assert.deepEqual(pages.splice(0),[1,2,1]);
  assert.equal(entries()[0].id,row(22).recordId);
  assert.equal(entries().length,20);
  await more();
  assert.equal(new Set(entries().map(i=>i.key)).size,22);
  assert.equal(entries().reduce((sum,i)=>sum+Number(i.amountText),0),23);
  if (section) {
   env.page.openProjectLedgerEntry({currentTarget:{dataset:{key:type+':'+row(22).recordId}}});
   assert.equal(String(env.page.data.bookEntryDetail.id),row(22).recordId);
  }

  await env.page.loadProjectLedger();
  pages.splice(0);
  rows=rows.map((item,i)=>i===0?{...item,occurredOn:'2026-11-23'}:item);
  revision='c'.repeat(32);
  await more();
  assert.deepEqual(pages.splice(0),[2,1]); // totals and page-2 IDs are unchanged, but page 1 was corrected.
  assert.equal(entries()[0].dateText,'2026-11-23');

  revision=null; // The old server has no revision; reject a detected offset shift nonetheless.
  await env.page.loadProjectLedger();
  rows=[{...row(23,100),occurredOn:'2026-11-24'},...rows];
  pages.splice(0);
  await more();
  assert.deepEqual(pages.splice(0),[2,1]);
  assert.equal(entries()[0].id,row(23).recordId);

  denied=true;
  await more();
  assert.equal(entries().length,0);
  assert.equal(env.page.data.bookEntryDetail,null);
  assert.equal(env.page.ordinaryLedgerPageState,null);
 });
}

const pairedLedgerFixture = process.env.PROJECT_LEDGER_PAIR_FIXTURE;
test('真实后端款项明细在小程序保持同一项目、金额口径与授权范围', {skip: !pairedLedgerFixture}, async () => {
 const fixture = JSON.parse(fs.readFileSync(pairedLedgerFixture, 'utf8'));
 assert.match(fixture.backendSha,/^[a-f0-9]{40}$/);
 const [initial, granted, revoked] = fixture.http;
 assert.deepEqual([initial.phase, granted.phase, revoked.phase], ['default','granted','revoked']);
 const bySection = Object.fromEntries(fixture.breakdown.map(exchange=>[exchange.phase,exchange.body.data]));
 const route = '/franchise/finance/projects/' + fixture.projectId + '/ledger/manager';
 const env = await realLedger('project-manager', bySection.receipts, fixture.projectId);
 assert.ok(env.text().includes('客户退款'));
 assert.ok(env.text().includes('350.00'));
 assert.equal(await env.ui.$('.manager-ledger-metric[data-section="payments"]'),null);
 let isGranted = true;
 env.handler = (path, request) => {
  if (path !== route) return false;
  const section = request.data?.section;
  const selected = bySection[section];
  env.respond(request, isGranted ? {...selected, sections:granted.body.data.sections, summary:granted.body.data.summary}
   : section==='receipts'?bySection.receipts:bySection.revoked);
  return true;
 };
 await (await env.ui.$('.manager-ledger-metric[data-section="receivables"]')).tap();
 await flush();
 assert.ok(env.text().includes('开工首款'));
 assert.ok(env.text().includes('650.00'));
 await env.page.loadProjectLedger();
 for (const [section, amount] of [['payments','150.00'],['payables','150.00'],['costs','300.00']]) {
  await (await env.ui.$('.manager-ledger-metric[data-section="'+section+'"]')).tap();
  await flush();
  assert.ok(env.text().includes(amount));
  assert.equal(env.requests.at(-1).request.data.section,section);
 }
 assert.ok(!env.text().includes('private-reference'));
 isGranted = false;
 await env.page.loadProjectLedger();
 assert.ok(!env.text().includes('已确认项目成本'));
 assert.ok(!env.text().includes('公司净付款'));
 assert.ok(env.text().includes('客户退款'));
 assert.equal(env.page.openRegister,undefined);
 console.log('Paired backend '+fixture.backendSha);
});

test('同一工程的老板看成本毛利，财务看未挂应付和剩余待付', async () => {
 const fixture = {projectId,projectName:'甲工程',basisCode:'CONTRACT_CONFIRMED_COST_V1',
  state:'UNCONFIRMED',sourceHash:'a'.repeat(64),version:0,ready:false,canConfirm:false,contractId:'99',
  contractRevenueCents:'73000',grossProfitCents:'43000',confirmedCostCents:'30000',unlinkedExpenseCents:'18000',
  netReceivedCents:'0',companyNetPaidCents:'0',cashNetCents:'0',receivableCents:'73000',payableOutstandingCents:'41000'};
 const answer = (request,data) => {request.success({statusCode:200,data:{code:0,data}});return true;};
 const boss = await realLedger('boss', undefined, projectId, (route,request) =>
  route.endsWith('/accounting') && answer(request,fixture));
 assert.match(boss.text(),/已确认成本\s*¥\s*300\.00/);
 for (const label of ['工程收款','项目费用','应付与付款','项目成本','负责人查看权限']) assert.ok(boss.text().includes(label));
 const accountingModelSource=fs.readFileSync(path.join(dir,'../accounting/model.js'),'utf8');
 const accountingWxmlSource=fs.readFileSync(path.join(dir,'../accounting/index.wxml'),'utf8');
 assert.ok(accountingModelSource.includes('projectCommissionLines'));
 for (const label of ['工程毛利','项目提成明细','项目贡献利润']) assert.ok(accountingWxmlSource.includes(label));
 assert.ok(accountingWxmlSource.includes('row.commissionRows'));
 assert.ok(!boss.text().includes('登记费用'));
 const finance = await realLedger('finance', undefined, projectId, (route,request) =>
  route.endsWith('/workbench/ledger') && answer(request,{
   summary:{received_cents:0,paid_cents:0,refunded_cents:0,expense_refunded_cents:0,committed_cents:30000},
   entries:[],book:{name:'甲工程'},accounting:fixture,reimbursementIds:[]}));
 assert.match(finance.text(),/未挂应付\s*¥\s*180\.00\s*剩余待付\s*¥\s*410\.00/);
 for (const label of ['合同回款','项目费用','应付与付款','项目核算','登记费用']) assert.ok(finance.text().includes(label));
 assert.ok(!finance.text().includes('负责人查看权限'));
});

function financeBook(role, permissions, status = 'IN_PROGRESS', afterSale = false) {
 return realLedger(role, undefined, projectId, (route, request) => {
  if (!route.endsWith('/workbench/ledger')) return;
  request.success({statusCode:200,data:{code:0,data:{
   summary:{received_cents:11286000,paid_cents:0,refunded_cents:0,expense_refunded_cents:0,committed_cents:0},
   entries:[],book:{name:'在建账本',status},archivedAfterSaleEnabled:afterSale,reimbursementIds:[]
  }}});
  return true;
 }, '', permissions);
}

test('在建账本无已确认成本也能记支出，财务和财务负责人均按任职授权开单', async () => {
 for (const role of ['finance','finance-lead']) {
  const env = await financeBook(role, ['franchise:fin:register']);
  assert.match(env.text(),/112,860\.00/);
  assert.match(env.text(),/记支出/);
  assert.match(env.text(),/记收款/);
  assert.equal(env.page.data.bookCanRegisterExpense,true);
  await (await env.ui.$('[bindtap="openLedgerSpending"]')).tap();
  assert.equal(env.page.data.wbForm.type,'expense');
  assert.equal(env.page.data.wbForm.scope,'project:'+projectId);
  assert.equal(env.page.data.ledgerSpendStatus,'paid');
  assert.ok(!env.requests.some(r => r.route.endsWith('/entries')));
 }
});

test('只读财务隐藏登记按钮，旧权限刷新后可直接打开原项目收款表单', async () => {
 const env = await financeBook('finance', []);
 assert.match(env.text(),/当前岗位无收支登记权限/);
 assert.doesNotMatch(env.text(),/记支出|记收款|登记费用/);
 assert.equal(env.page.data.bookCanRegisterExpense,false);
 const handler=env.handler, post=realAuth.currentApiPost();
 env.handler=(route,request)=>{
  if (route !== '/platform/posts/mine') return handler(route,request);
  env.respond(request,[{...post, permissions:['franchise:fin:register']}]);
  return true;
 };
 await (await env.ui.$('[bindtap="refreshBookPermissions"]')).tap();
 await flush();
 assert.doesNotMatch(env.text(),/刷新权限/);
 await (await env.ui.$('[bindtap="openLedgerReceipt"]')).tap();
 assert.equal(env.page.data.wbForm.type,'receipt');
 assert.equal(env.page.data.wbForm.scope,'project:'+projectId);
});

test('岗位权限加载异常时只允许重试，开单前再次检查当前授权', async () => {
 const missing=await financeBook('finance','unknown');
 assert.match(missing.text(),/岗位权限未加载/);
 assert.doesNotMatch(missing.text(),/记支出|记收款|登记费用/);
 const env=await financeBook('finance',['franchise:fin:register']);
 realAuth.savePosts([{...realAuth.currentApiPost(),permissions:[]}]);
 env.page.openLedgerSpending();
 env.page.openLedgerReceipt();
 assert.ok(!env.page.data.wbForm);
 assert.ok(!env.page.data.ledgerSpending);
});

test('刷新权限期间切岗时丢弃旧响应，归档项目不会出现普通支出', async () => {
 const env=await financeBook('finance-lead',['franchise:fin:query']);
 let pending;
 env.handler=(route,request)=>{if(route==='/platform/posts/mine'){pending=request;return true;}};
 const post=realAuth.currentApiPost(), refresh=env.page.refreshBookPermissions();
 await flush();
 env.switchPost();
 env.respond(pending,[{...post,permissions:['franchise:fin:register']}]);
 await refresh;
 assert.equal(realAuth.currentApiPost().postId,'43');
 assert.deepEqual(realAuth.currentApiPost().permissions,['franchise:fin:query']);
 for(const enabled of [false,true]){
  const archived=await financeBook('finance',['franchise:fin:register'],'ARCHIVED',enabled);
  assert.equal(archived.text().includes('登记归档后售后费用'),enabled);
  assert.doesNotMatch(archived.text(),/记支出|登记费用/);
  assert.match(archived.text(),/记收款/);
 }
});

test('收支原单与流水只共享同次显示的相同请求，重进和刷新重新读取', async t=>{
 const env=await realLedger('finance');
 t.after(()=>env.page.onHide());
 for(const tab of ['payables','receivables']){
  env.page.onLoad({view:'flows',tab});
  env.requests.length=0;
  for(const n of [1,2]){
   env.page.onShow();await flush();
   const count=(name,status)=>env.requests.filter(({route,request})=>route==='/franchise/finance/'+name&&request.data?.status===status).length;
   for(const name of ['payables','payments','refunds','receipts'])assert.equal(count(name),n,name);
   assert.equal(count('receipts','待登记'),n);
  }
 }
});

test('runtime-16: 工作台与账本仅同轮共读，无条件收款不吞待登记、刷新和换岗另读',async()=>{
 const env=await realLedger('finance',undefined,projectId);
 const reads=()=>env.requests.filter(x=>x.route==='/franchise/finance/receipts');
 const books=()=>env.requests.filter(x=>x.route==='/franchise/finance/workbench/books');
 const verify=n=>{
   assert.equal(reads().filter(x=>!x.request.data?.status).length,n,'同轮收款只取一次');
   assert.equal(reads().filter(x=>x.request.data?.status==='待登记').length,n);
   assert.equal(books().length,n,'同轮账本只取一次');
 };
 verify(1);
 env.page.onShow();await flush();verify(2);
 await env.page.loadPlatformFinance(true);await flush();
 assert.equal(reads().length,6,'写后强制刷新不能复用之前的事实');
 env.switchPost();env.page.onShow();await flush();
 assert.equal(reads().length,8,'岗位变更再读');
 assert.equal(books().length,3);
 env.page.onHide();
});

test('负责人只在付款授权内见取消待核和扣除后的余额；未挂成本不可由付款授权推出', async () => {
  const payableSplit={postedOutstandingCents:'9000',materialReviewCents:'7000',materialReviewCount:'2',
    otherHoldCount:'0',otherHoldCents:'0',actionableOutstandingCents:'2000'};
  const ledger={projectName:'甲工程',summary:{receivedCents:'0',receivableCents:null,payableOutstandingCents:'2000',
    companyNetPaidCents:'7000',payableSplit},breakdown:{total:0,list:[]}};
  const restricted=await realLedger('project-manager',{...ledger,sections:[]});
  assert.doesNotMatch(restricted.text(),/取消待核|扣除材料待核后的余额|已挂未付/);
  const allowed=await realLedger('project-manager',{...ledger,sections:['payments']});
  assert.match(allowed.text(),/取消待核.*2 笔.*70\.00/);
  assert.match(allowed.text(),/不代表可直接付款/);
  assert.match(allowed.text(),/扣除材料待核后的余额.*20\.00/);
  assert.doesNotMatch(allowed.text(),/待挂账成本/);
});
