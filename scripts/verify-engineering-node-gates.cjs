const test = require('node:test');
const assert = require('node:assert/strict');
const {connect} = require('./role-page-runtime.cjs');
const Hub = require('../miniprogram/pages/build/project-home');
const Closeout = require('../miniprogram/pages/build/record/closeout');

const project = '9007199254740993';
const nodeId = '9007199254740995';
const supplyId = '9007199254740997';

test('records actual start from the normal node page and retries the same command', async () => {
  const runtime = await connect({lifecycles:true});
  const auth = require('../miniprogram/api/auth');
  auth.saveLogin({accessToken:'node-start-fixture',userId:'7'});
  auth.savePosts([{postId:'91',userId:'7',orgId:'19',orgType:'store',roleCode:'engineer',
    permissions:['franchise:engineering:query','franchise:engineering:write']}]);
  auth.switchPost('91');
  const node = {id:nodeId,name:'主体施工',status:'IN_PROGRESS',startDate:'2026-12-01',endDate:'2026-12-05'};
  const detail = {id:project,name:'测试工程',status:'IN_PROGRESS',actualStartAt:'2026-11-30',managerUserId:'7',nodes:[node],closure:{}};
  const commands = [];
  wx.request = req => {
    const route = new URL(req.url).pathname;
    const send = data => setImmediate(() => req.success({statusCode:200,data:{code:0,data}}));
    if (route.endsWith('/nodes/'+nodeId+'/start') && req.method==='POST') {
      commands.push({data:req.data,key:req.header['Idempotency-Key']});
      node.actualStartedAt=req.data.date;
      node.startDeviationDays=2;
      if (commands.length===1) return setImmediate(() => req.fail({errMsg:'request:fail timeout'}));
      return send(detail);
    }
    if (route.endsWith('/'+project)) return send(detail);
    if (route.endsWith('/collections')) return send({stages:[],records:[]});
    if (route.endsWith('/materials/summary')) return send({plans:[]});
    return send([]);
  };
  const url = Hub.url(project,'node',{nodeId});
  const refresh = async () => {
    for (let i=0;i<12;i++) await new Promise(resolve=>setImmediate(resolve));
  };
  await runtime.callWxMethod('reLaunch',{url});
  await refresh();
  const page = getCurrentPages().at(-1);
  assert.equal(page.data.node.actualStartedAt,null);
  assert(page.data.actions.some(action=>action.action==='node-start'));
  const screen = await runtime.currentPage();
  const startButton = await screen.$('button[data-action="node-start"]');
  assert(startButton);
  page.setData({'form.nodeStartDate':'2026-12-03'});
  await startButton.tap();
  await startButton.tap();
  assert.equal(commands.length,2);
  assert.deepEqual(commands[0],commands[1]);
  assert(commands[0].key);
  assert.deepEqual(commands[0].data,{date:'2026-12-03'});
  assert.equal(page.data.node.actualStartedAt,'2026-12-03');
  assert.equal(page.data.node.startPace,'晚开 2 天');
  assert.equal(await screen.$('button[data-action="node-start"]'),null);
  Object.assign(node,{status:'DONE',completedAt:'2026-12-05',deviationDays:0});
  await page.refreshOnline(false);
  assert.equal(page.data.node.startPace,'晚开 2 天');
  assert.equal(page.data.node.pace,'按期完成');
});

test('server blockers preserve exact node, supply and installment links and amounts', () => {
  const gaps = Closeout.serverBlockers({code:1115000009,data:{blockers:[
    {kind:'node',nodeId,name:'主体施工'},
    {kind:'material',nodeId,materialPlanId:'92',materialId:'93',supplyId,name:'螺纹钢',spec:'HRB400',unit:'吨',requiredQuantity:10,qualifiedQuantity:4,shortfallQuantity:6},
    {kind:'installment',installmentId:'9007199254740999',name:'交付前款',expectedCents:1000,netReceivedCents:750,shortfallCents:250}
  ]}}, project);
  assert.deepEqual(gaps.map(gap=>Object.fromEntries(new URL(gap.url,'https://fixture.invalid').searchParams)),[
    {view:'node',id:project,nodeId},
    {view:'material',id:project,planId:'92',materialId:'93',homeSupply:supplyId},
    {view:'collection',id:project,installmentId:'9007199254740999'}
  ]);
  assert.match(gaps[1].text,/螺纹钢.*HRB400.*需用 10 吨.*合格实收 4 吨.*差量 6 吨/);
  assert.match(gaps[2].text,/交付前款.*10.*7\.5.*2\.5/);
});
