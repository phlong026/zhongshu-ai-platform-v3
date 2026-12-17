const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, render } = require('./role-page-runtime.cjs');
const path = require('node:path');
const auth = require('../miniprogram/api/auth');
const eng = require('../miniprogram/api/franchise/engineering');
const route = '/pages/build/material-flow/index';
const project = '901', plan = '902', material = '90071992547409931', supply = '904', batch = '90071992547409935';
const prefix = '/franchise/engineering/';
const tick = () => new Promise(resolve => setImmediate(resolve));
const texts = nodes => nodes.map(n => (n.text || '') + texts(n.children || [])).join('');
const query = 'franchise:engineering:query', write = 'franchise:engineering:write';
async function open(role = 'engineer', permissions = [query,write], status = 'IN_PROGRESS') {
  const runtime = await connect({ lifecycles: true });
  const calls = [], post = { postId: '42', userId: '71', tenantId: '1', orgId: '31', orgType: 'store', roleCode: role, permissions };
  auth.saveLogin({ accessToken: 'TEST-ONLY-flow', userId: '71' }); auth.savePosts([post]); auth.switchPost('42');
  const row = { materialId: material, supplyId: supply, name: '水泥', unit: '吨', received: 2.5, availableQuantity: 1.25,
    consumedQuantity: 1, movements: [{ id: '801', kind: 'RETURN', quantity: 0.25, settlementStatus: 'PENDING_SETTLE',
      note: '退原供应商', occurredAt: '2026-11-25T10:00:00Z', authorUserId: '71' }],
    pendingReships: [{ id: batch, parentReceiptId: '700', expectedQuantity: 0.5 }],
    receipts: [{ id: '701', quality: 'REJECTED', qualified: false, actualQuantity: 0.25 }] };
  const state = { row, calls, fail: false, post };
  wx.request = request => {
    const url = new URL(request.url).pathname.replace('/admin-api', '');
    const write = request.method === 'POST';
    let data;
    if (write) { calls.push({ url, body: request.data, key: request.header['Idempotency-Key'] }); data = {}; }
    else if (url === prefix + project) data = { id: project, status, managerUserId: '71', ...state.assignment };
    else if (url.endsWith('/materials/summary')) data = { projectId: project, plans: [{ materialPlanId: plan, lines: [row] }] };
    else if (url.endsWith('/handlers')) data = [{ id: '71', name: '现场负责人' }];
    else if (url === '/platform/posts/mine') data = [post];
    else throw Error(url);
    setImmediate(() => write && state.fail ? request.fail({ errMsg: 'request:fail timeout' })
      : request.success({ statusCode: 200, data: { code: 0, data } }));
    return {};
  };
  state.reopen = async () => {
    await runtime.callWxMethod('navigateTo', { url: route + '?project=' + project + '&plan=' + plan + '&material=' + material });
    for (let i=0;i<9;i++) await tick();
    state.page = getCurrentPages().at(-1);
  };
  await state.reopen();
  state.text = () => texts(render(path.resolve(__dirname, '../miniprogram' + route + '.wxml'), state.page.data));
  return state;
}
const input = (page,key,value) => page.input({ currentTarget: { dataset: { key } }, detail: { value } });

test('离页重开保留已提交的原键，同人切岗后不能沿用原页面写入', async () => {
  const s=await open(),first=s.page;
  first.pickKind({ detail:{ value:'3' } }); input(first,'quantity','0.125');input(first,'note','现场余料结转');
  s.fail=true;await first.submitMovement();
  assert.equal(s.calls[0].body.kind,'SURPLUS_TRANSFER');
  await s.reopen(); const reopened=s.page;
  assert.equal(reopened.data.uncertain,true);s.fail=false;await reopened.retry();
  assert.equal(s.calls[0].key,s.calls[1].key);
  reopened.pickKind({detail:{value:'1'}}); input(reopened,'quantity','0.100');input(reopened,'note','破损');
  const other={...s.post,postId:'43',orgId:'32'};auth.savePosts([s.post,other]);auth.switchPost('43');
  await reopened.submitMovement();assert.equal(s.calls.length,2);
});

test('工程原单可领用、退料、查看待结算和进入原收货质检，财务仅读', async () => {
  const s = await open(), p=s.page;
  assert.match(s.text(), /可分配/); assert.match(s.text(), /待财务结算/);
  assert.equal(p.data.editable, true); assert.equal(p.data.qualityRows[0].url,
    '/pages/build/issues/index?project=901&supply=904&receipt=701');
  input(p, 'quantity', '1.251'); input(p, 'note', '现场一层');
  await p.submitMovement(); assert.equal(s.calls.length, 0);
  input(p, 'quantity', '1.250'); s.fail=true;
  await p.submitMovement(); assert.equal(p.data.uncertain, true);
  input(p, 'quantity', '.100'); s.row.availableQuantity=0; s.fail=false;
  await p.retry();
  assert.equal(s.calls.length,2); assert.equal(s.calls[0].key,s.calls[1].key);
  assert.deepEqual(s.calls[1].body,s.calls[0].body);
  assert.equal(s.calls[0].url,prefix+project+'/movements');
  assert.equal(s.calls[0].body.materialId,material); assert.equal(Number(s.calls[0].body.quantity),1.25);
  assert.equal(s.calls[0].body.kind,'CONSUME');
  const read = await open('finance');
  assert.equal(read.page.data.editable,false);
  await read.page.submitMovement(); assert.equal(read.calls.length,0);
  read.row.availableQuantity=0;read.row.allocationShortfallQuantity=0.125;await read.page.load();
  assert.match(read.text(), /已登记去向超出合格实收 0\.125吨/);
});

test('工程退料只回显财务已核实状态，失效后重现待结，不推动登记', async () => {
  const state=await open(), row=state.row.movements[0];
  assert.match(state.text(), /待财务结算/);
  row.financeSettlementStatus='SETTLED';
  await state.page.load();
  assert.match(state.text(), /财务已结算/);
  assert.doesNotMatch(state.text(), /待财务结算/);
  delete row.financeSettlementStatus;
  await state.page.load();
  assert.match(state.text(), /待财务结算/);
  row.kind='CONSUME';row.settlementStatus='REGISTERED';row.financeSettlementStatus='SETTLED';
  await state.page.load();
  assert.doesNotMatch(state.text(), /财务已结算/);
  assert.equal(state.calls.length,0);
});

test('退料仅登记原材料去向，补发实收绑定待补原行及凭据', async () => {
  const s=await open(),p=s.page;
  p.pickKind({ detail: { value: '2' } }); input(p,'quantity','0.250'); input(p,'note','退供应商');
  await p.submitMovement();
  assert.equal(s.calls[0].body.kind,'RETURN'); assert.equal(s.calls[0].url,prefix+project+'/movements');
  const old=eng.uploadVoucher;
  try {
    eng.uploadVoucher=async(file,type)=>{assert.equal(type,'ENG_SITE_PHOTO');assert.equal(file,'/proof.jpg');return '905';};
    p.pickReship({ currentTarget:{ dataset:{ id:batch } } });
    input(p,'arrivalQuantity','0.500');input(p,'transaction','补发流水-1');p.setData({ photo:'/proof.jpg' });
    await p.submitReship();
    assert.equal(s.calls[1].url,prefix+'supplies/'+supply+'/arrival'); assert.equal(s.calls[1].body.parentReceiptId,batch);
    assert.equal(s.calls[1].body.fileAssetId,'905');assert.equal(Number(s.calls[1].body.actual),0.5);
  } finally {eng.uploadVoucher=old;}
});

test('仅 QUERY 或已归档的项目负责人可读原单，写入口不可见或执行', async () => {
  for (const [permissions,status] of [[[query],'IN_PROGRESS'],[[query,write],'ARCHIVED']]) {
    const s = await open('engineer',permissions,status), p = s.page;
    assert.match(s.text(), /待补发到场/);
    assert.doesNotMatch(s.text(), /保存材料去向|登记这批补发实收/);
    p.pickReship({currentTarget:{dataset:{id:batch}}});
    input(p,'quantity','0.25'); input(p,'note','测试领用');
    await p.submitMovement(); await p.submitReship(); await p.retry();
    assert.equal(p.data.selectedReship,'');
    assert.equal(s.calls.length,0);
  }
});

test('同任职撤销 WRITE 后中止在途凭据提交且不建立原请求', async () => {
  const s = await open(), p = s.page, original = eng.uploadVoucher;
  p.pickReship({currentTarget:{dataset:{id:batch}}});
  input(p,'arrivalQuantity','0.500'); input(p,'transaction','隔离补发流水');
  p.setData({photo:'/fixture.jpg'});
  let resolve;
  eng.uploadVoucher = () => new Promise(done => { resolve = done; });
  try {
    const save = p.submitReship();
    auth.savePosts([{...s.post,permissions:[query]}]);
    resolve('905'); await save;
    assert.equal(p.canWrite(),false);
    assert.equal(s.calls.length,0);
    assert.equal(p.ticket,null);
  } finally { eng.uploadVoucher = original; }
});

test('领用人按人员编号恢复，顺序变化不换人，调离后必须重新选择',async()=>{
 const s=await open('project-manager'),page=s.page;
 s.assignment={assignedEngineerUserId:'9007199254740998'};
 await page.load();
 page.pickReceiver({detail:{value:'2'}});
 input(page,'quantity','1');input(page,'note','主楼领用');
 s.assignment={managerUserId:'9007199254740998',assignedEngineerUserId:'71'};
 await page.load();
 assert.equal(page.data.receivers[page.data.receiverIndex].id,'9007199254740998');
 s.assignment={managerUserId:'9007199254740999',assignedEngineerUserId:'71'};
 await page.load();await page.load();
 await page.submitMovement();
 assert.equal(s.calls.length,0);
 assert.match(s.text(),/重新选择/);
 page.pickReceiver({detail:{value:'1'}});
 await page.submitMovement();
 assert.equal(s.calls[0].body.receiverUserId,'9007199254740999');
});

test('领用与补发各自清空，重复点原批次保留照片，弱网原票据重试只清成功表',async t=>{
  const s=await open(),p=s.page;
  const select=()=>p.pickReship({currentTarget:{dataset:{id:batch}}});
  select();input(p,'arrivalQuantity','0.5');input(p,'transaction','同批实收');
  p.setData({photo:'/arrival.jpg'});select();
  assert.equal(p.data.photo,'/arrival.jpg');
  input(p,'quantity','0.2');input(p,'note','主体施工');
  s.fail=true;await p.submitMovement();
  assert.equal(p.data.uncertain,true);
  assert.equal(p.data.transaction,'同批实收');
  s.fail=false;await p.retry();
  assert.equal(s.calls[0].key,s.calls[1].key);
  assert.equal(p.data.quantity,'');assert.equal(p.data.note,'');
  assert.equal(p.data.selectedReship,batch);assert.equal(p.data.arrivalQuantity,'0.5');
  assert.equal(p.data.transaction,'同批实收');assert.equal(p.data.photo,'/arrival.jpg');
  input(p,'quantity','0.25');input(p,'note','下一次领用');
  t.mock.method(eng,'uploadVoucher',async()=> '905');
  await p.submitReship();
  assert.equal(p.data.arrivalQuantity,'');assert.equal(p.data.photo,'');
  assert.equal(p.data.selectedReship,'');assert.equal(p.data.transaction,'');
  assert.equal(p.data.quantity,'0.25');assert.equal(p.data.note,'下一次领用');
});

test('只改补发到货日期也是草稿，换批次先确认且取消不丢日期',async t=>{
 const s=await open(),p=s.page,next='90071992547409936',manual='2026-11-05';
 s.row.pendingReships.push({id:next,parentReceiptId:'702',expectedQuantity:0.25});await p.load();
 const select=id=>p.pickReship({currentTarget:{dataset:{id}}});
 let modal;t.mock.method(wx,'showModal',opts=>{modal=opts;});
 select(batch);const initial=p.data.arrivalDate;assert.notEqual(manual,initial);
 input(p,'arrivalDate',manual);select(next);
 assert.match(modal?.title||'',/切换补发批次/);
 modal.success({confirm:false});assert.equal(p.data.selectedReship,batch);assert.equal(p.data.arrivalDate,manual);
 select(next);modal.success({confirm:true});
 assert.equal(p.data.selectedReship,next);assert.equal(p.data.arrivalDate,initial);
 assert.equal(s.calls.length,0);
});

test('补发拍照返回先于 onShow 或原单重读：只在同供货、同批次且可编辑时恢复',async t=>{
  const s=await open(),p=s.page;
  const select=()=>p.pickReship({currentTarget:{dataset:{id:batch}}});
  let picker;
  wx.chooseMedia=opts=>{picker=opts;};
  t.mock.method(require('../miniprogram/pages/build/material-flow/entry'),'validatePhoto',async()=> 'jpg');
  select();input(p,'arrivalQuantity','0.25');
  p.choosePhoto();p.onHide();
  await picker.success({tempFiles:[{tempFilePath:'/first.jpg'}]});
  assert.equal(p.data.photo,'');
  await p.onShow();
  assert.equal(p.data.photo,'/first.jpg');assert.equal(p.data.arrivalQuantity,'0.25');
  p.choosePhoto();p.onHide();const reload=p.onShow();
  await picker.success({tempFiles:[{tempFilePath:'/replacement.jpg'}]});
  await reload;
  assert.equal(p.data.photo,'/replacement.jpg');
  p.choosePhoto();p.onHide();
  s.row.supplyId='906';
  await picker.success({tempFiles:[{tempFilePath:'/wrong.jpg'}]});
  await p.onShow();
  assert.equal(p.data.selectedReship,'');assert.equal(p.data.photo,'');
  assert.equal(p.data.arrivalQuantity,'');assert.equal(s.calls.length,0);
});

test('B06 超过原批缺口时不上传、不写第二条收货记录',async t=>{
 const s=await open(),p=s.page;
 p.pickReship({currentTarget:{dataset:{id:batch}}});
 p.setData({arrivalQuantity:'0.501',transaction:'测试过量',photo:'demo.jpg'});
 let uploads=0;t.mock.method(eng,'uploadVoucher',async()=>{uploads++;return '91';});
 await p.submitReship();assert.equal(uploads,0);assert.equal(s.calls.length,0);assert.match(p.data.error,/原批/);
});
