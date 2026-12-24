const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { render } = require('./role-page-runtime.cjs');
const root = path.resolve(__dirname, '..'), clone = x => JSON.parse(JSON.stringify(x));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; };
const tap = action => ({ currentTarget: { dataset: { action } } });
const flatten = nodes => nodes.flatMap(n => [n, ...flatten(n.children || [])]);
function fixture() {
  const stages = [
    { id: '900719925474099991', key: 'STAGE_900719925474099991', label: '签约定金', sequence: 1, amountCents: 4000, ratioBps: 4000, trigger: 'ON_SIGN' },
    { id: '900719925474099992', key: 'STAGE_900719925474099992', label: '开工材料款', sequence: 2, amountCents: 3000, ratioBps: 3000, trigger: 'BEFORE_START' },
    { id: '900719925474099993', key: 'STAGE_900719925474099993', label: '验收尾款', sequence: 3, amountCents: 3000, ratioBps: 3000, trigger: 'ON_FINISH' }
  ];
  return { payment: { paymentPlan: { contractId: '900719925474099999', revision: 4, version: 3, totalCents: 10000, assetId: '123', stages },
    preparedVersion: 3, needsRefresh: false, contractChanged: false },
    bundle: { detail: { id: '100', managerUserId: '11', managerName: '项目负责人', status: 'PENDING_START', preparedAt: '2026-11-24', preparedNote: '已核对现场', preparedWorkers: '本公司班组',
      nodes: [{ id: '101', nodeIndex: 1, milestone: 'START', name: '开工', status: 'PENDING', startDate: '2026-11-25', endDate: '2026-11-25' },
        { id: '102', nodeIndex: 2, name: '基础工程', status: 'PENDING', startDate: '2026-11-26', endDate: '2026-12-05' }] },
      collections: { stages: stages.map((r,i) => ({ stage: r.key, stageId: r.id, label: r.label, trigger: r.trigger, planVersion: 3, expectedCents: r.amountCents,
        confirmedCents: i === 0 ? 4000 : 0, remainingCents: i === 0 ? 0 : r.amountCents, waitingForWork: i === 2, due: i === 1 ? '2026-11-25' : null })), records: [] },
      materials: { plans: [] }, settle: {}, followups: [] }
  };
}
function moduleAt(relative, mocks, wx) {
  const file = path.join(root, relative), module = { exports: {} }, real = createRequire(file);
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, require: name => name in mocks ? mocks[name] : real(name), wx }, { filename: file });
  return module.exports;
}
function harness(view = 'prepare', overrides = {}) {
  let generation = 1, postId = '7', definition;
  const f = fixture(), calls = [], reads = {}, h = { ...f, calls, overrides };
  let post = { postId, orgType: 'store', orgId: '9', userId: '11', roleCode: 'engineer' };
  const http = { token: () => 'token', currentPostId: () => postId, sessionGeneration: () => generation,
    sessionGuard: () => { const g = generation; return () => g === generation; },
    requestGuard: key => { const i = reads[key] = (reads[key] || 0) + 1, g = generation; return () => reads[key] === i && generation === g; },
    get: async url => { calls.push(['get', url]); return overrides.get ? overrides.get(url) : clone(h.payment); }
  };
  const api = { projects: {
    get: async () => overrides.project ? overrides.project() : clone(h.bundle.detail),
    supportsContractFiling: async () => {
      calls.push(['write-grant', postId]);
      return overrides.writeGrant ? overrides.writeGrant() : true;
    }
  }, materials: { summary: async () => clone(h.bundle.materials) },
    closure: { settleSummary: async () => clone(h.bundle.settle) }, cameras: { list: async () => [] },
    collections: { page: async () => clone(h.bundle.collections), followups: async () => clone(h.bundle.followups),
      dunning: async (...args) => { calls.push(['dunning', ...clone(args)]); return overrides.dunning ? overrides.dunning(...args) : { id: '201' }; },
      register: async (...args) => { calls.push(['collect', ...clone(args)]); return overrides.collect ? overrides.collect(...args) : { id: '301' }; }
    }, plan: {
      prepare: async (...args) => { calls.push(['prepare', ...clone(args)]); return overrides.prepare ? overrides.prepare(...args) : { id: '100' }; },
      save: async (...args) => { calls.push(['plan', ...clone(args)]); return { id: '100' }; },
      start: async (...args) => { calls.push(['start', ...clone(args)]); return overrides.start ? overrides.start(...args) : { id: '100' }; }
    },
    uploadVoucher: async (...args) => { calls.push(['upload', ...args]); return overrides.upload ? overrides.upload(...args) : '900719925474099995'; }
  };
  const wx = { redirectTo: ({url})=>calls.push(['redirect',url]), showToast: value => calls.push(['toast', value]), getStorageSync: () => '', getSystemInfoSync: () => ({}) };
  global.wx = wx;
  const P = moduleAt('miniprogram/utils/platform-engineering.js', { '../api/franchise/engineering': api, '../api/http': http }, wx);
  const Payments = moduleAt('miniprogram/pages/build/payment-plan.js', { '../../api/http': http, '../../api/franchise/engineering': api }, wx);
  const pageFile = path.join(root, 'miniprogram/pages/build/record/index.js'), real = createRequire(pageFile);
  const mocks = { '../payment-plan': Payments, '../../../utils/platform-engineering': P,
    '../../../api/http': http, '../../../api/auth': { currentApiPost: () => post }, '../../../api/franchise/engineering': api,
    '../../../utils/organization': { has: (role, desired) => role === desired || role === desired + '-lead' },
    '../../../utils/engineering-records': {}, '../../../utils/access': {}, '../../../utils/sample-files': {}, '../schedule-import': {},
    '../../../utils/page-navigation': { open: url => calls.push(['navigate', url]), back: () => {} },
    '../../../utils/account': { localDate: () => '2026-11-25' }
  };
  vm.runInNewContext(fs.readFileSync(pageFile, 'utf8'), { Page: p => definition = p, require: name => name in mocks ? mocks[name] : real(name), wx, console }, { filename: pageFile });
  const page = { ...definition, id: '100', stage: 'start', __identity: '7:1', data: { ...clone(definition.data), view },
    setData(patch) { for (const [key, value] of Object.entries(patch)) {
      const keys = key.replace(/\[(\d+)\]/g, '.$1').split('.'); let obj = this.data;
      for (const part of keys.slice(0,-1)) obj = obj[part] || (obj[part] = {});
      obj[keys.at(-1)] = value;
    } }
  };
  h.page = page; h.P = P; h.Payments = Payments; h.http = http;
  h.open = () => page.refreshOnline(true);
  h.updatePost = change => { post = { ...post, ...change }; };
  h.switchSession = (role = 'finance') => { generation++; postId = '8'; post = { ...post, postId, roleCode: role, userId: '22' }; };
  h.view = (v = view, opts = {}) => { const data = P.recordView(h.bundle, { view: v, stage: page.stage, writeRole: true, userId: '11', today: '2026-11-25', ...opts }); Payments.apply(data, h.bundle, h.payment, { view: v, reset: true }); return data; };
  h.nodes = () => flatten(render(pageFile.replace(/\.js$/, '.wxml'), page.data));
  return h;
}

test('开工原路由按后台工程写授权办理，地图空权限不影响合法负责人', async()=>{
  for(const [view, action] of [['overview',null],['prepare','prepare'],['project','plan'],['start','start']]) {
    const h=harness(view);
    h.updatePost({roleCode:'project-manager',permissions:[]});
    const beforeStart=h.bundle.collections.stages[1];
    beforeStart.confirmedCents=beforeStart.expectedCents;beforeStart.remainingCents=0;
    if(view==='overview') {
      h.bundle.detail.preparedAt=null; h.payment.preparedVersion=null; h.payment.needsRefresh=true;
    }
    await h.open();
    assert.equal(h.page.data.own,true,view);
    assert.deepEqual(h.calls.filter(c=>c[0]==='write-grant'),[['write-grant','7']]);
    if(view==='overview') {
      assert.equal(h.page.data.hub.action.title,'去完善开工准备');
      assert.match(h.page.data.hub.action.url,/view=opening/);
      continue;
    }
    assert.ok(h.page.data.actions.some(row=>row.action===action),view);
    assert.equal(h.page.acceptsWrite(action,h.page.data.form,h.page.data.node,{projectId:'100'}),true);
    if(view==='project') {
      h.page.nodeInput({currentTarget:{dataset:{index:0,key:'start'}},detail:{value:'2026-11-27'}});
      await h.page.perform(tap('plan'));
      assert.deepEqual(h.calls.find(row=>row[0]==='plan')[2].slice(0,1).map(row=>[row.startDate,row.endDate]),[['2026-11-27','2026-11-27']]);
    }
  }
});

test('无后台写授权、岗位范围不符或原权利已收回时阻断保存',async()=>{
  const checks=[
    {grant:false}, {grant:'true'}, {grant:undefined}, {denied:true},
    {post:{orgId:'other'},detail:{companyId:'9'}},
    {post:{roleCode:'finance'}}, {post:{orgId:''}}, {detail:{managerUserId:'22'}},
    {detail:{status:'DELIVERED'}}, {detail:{closure:{deliveredAt:'2026-12-08'}}}
  ];
  for(const check of checks) {
    const h=harness('prepare',{writeGrant:async()=>{
      if(check.denied)throw {code:403,msg:'无当前工程写授权'};
      return Object.hasOwn(check,'grant')?check.grant:true;
    }});
    h.updatePost({permissions:['franchise:engineering:write'],...check.post});
    Object.assign(h.bundle.detail,check.detail);
    await h.open();
    assert.equal(h.page.data.own,false,JSON.stringify(check));
    assert.equal(h.page.data.actions.length,0);
    assert.equal(h.page.acceptsWrite('prepare',h.page.data.form,h.page.data.node,{projectId:'100'}),false);
    assert.equal(h.calls.some(row=>['prepare','plan','start'].includes(row[0])),false);
  }
  let pending;
  const started=deferred();
  const h=harness('prepare',{writeGrant:async()=>{
    if(!pending)return true;
    started.resolve();
    return pending.promise;
  }});
  h.updatePost({roleCode:'project-manager',permissions:[]});
  await h.open();
  assert.equal(h.page.data.own,true);
  pending=deferred();
  const refresh=h.open();
  await started.promise;
  assert.equal(h.page.acceptsWrite('prepare',h.page.data.form,h.page.data.node,{projectId:'100'}),false);
  assert.equal(h.page.data.actions.length,0);
  h.switchSession('engineer');
  await h.open();
  assert.equal(h.page.data.own,false);
  pending.resolve(true);
  await refresh;
  assert.equal(h.page.data.own,false);
  assert.equal(h.page.data.actions.length,0);
});

test('正式付款计划保留长编号、全部自定义节点和比例，错序/重复/不安全编号不渲染', () => {
  const h = harness(), plan = h.Payments.parse(h.payment);
  assert.equal(plan.contractId, '900719925474099999'); assert.equal(plan.rows.length, 3);
  assert.equal(plan.rows[1].amountText, '30.00'); assert.equal(plan.rows[1].ratioText, '30.00%');
  h.payment.paymentPlan.contractId = Number.MAX_SAFE_INTEGER + 2;
  assert.throws(() => h.Payments.parse(h.payment), /不完整/);
  h.payment.paymentPlan.contractId = '91'; h.payment.paymentPlan.stages[1].key = h.payment.paymentPlan.stages[0].key;
  assert.throws(() => h.Payments.parse(h.payment), /不一致/);
});

test('工程准备只读继承正式节点，保存只提交版本/现场/班组/施工计划，不重填金额和合同文件', async () => {
  const h = harness(); await h.open();
  assert.equal(h.page.data.paymentPlan.rows.length, 3);
  assert.deepEqual(clone(h.page.data.fields.map(r => r.key)), ['workers', 'note']);
  assert.equal(h.page.data.form.note, '已核对现场'); assert.equal(h.page.data.form.workers, '本公司班组');
  assert.ok(['total','first','signAfter','baseDone','capDone','file'].every(k => !(k in h.page.data.form)));
  const keys = h.nodes().filter(n => ['input','textarea','picker'].includes(n.tag)).map(n => n.attrs?.['data-key']);
  assert.ok(!keys.includes('total') && !keys.includes('signAfter'));
  h.page.input({currentTarget:{dataset:{key:'workers'}},detail:{value:'木工班'}});
  await h.page.perform(tap('prepare'));
  const saved = h.calls.find(c => c[0] === 'prepare');
  assert.equal(saved[2].workers, '木工班');
  assert.deepEqual(Object.keys(saved[2]).sort(), ['nodes','note','paymentPlanVersion','workers']);
  assert.equal(saved[2].paymentPlanVersion, 3); assert.equal(saved[2].nodes[1].nodeIndex, 2);
  assert.equal(h.calls.filter(c => c[0] === 'get').length, 2);
});

test('按各个开工前节点净实收判断门槛，其他节点超收不能抵消，退款重新恢复欠款门槛', () => {
  const h = harness('start');
  h.bundle.collections.stages[0].confirmedCents = 10000;
  let data = h.view(); assert.equal(data.actions.length, 0); assert.match(data.next.url, /STAGE_900719925474099992/);
  h.bundle.collections.stages[1].confirmedCents = 3000;
  data = h.view(); assert.deepEqual(clone(data.actions.map(a => a.action)), ['start']); assert.equal(data.startBlocked, '');
  h.bundle.collections.stages[1].confirmedCents = 2999;
  data = h.view(); assert.equal(data.actions.length, 0); assert.match(data.startBlocked, /开工材料款/);
});

test('正式开工的款项说明、办理表单和首页入口同时核实版本、期次身份和净实收', async () => {
  const h = harness('start');
  h.bundle.detail.status = 'PENDING_START';
  const stage = h.bundle.collections.stages[1];
  const original = {...stage, confirmedCents:3000};
  // Review fixture: this same-key, fully paid row belongs to another installment.
  stage.confirmedCents = 3000;
  stage.stageId = '99999';
  await h.open();
  assert.match(h.page.data.startReadiness.payment,/暂无法核实/);
  assert.equal(h.page.data.actions.length,0);
  assert.equal(h.page.data.fields.length,0);
  assert.match(h.page.data.startReadiness.next.url,/view=payments$/);
  assert.equal(h.view('overview').next.title,'核对开工前款项');
  h.page.data.form.file = {path:'wxfile://synthetic.pdf'};
  await h.page.perform(tap('start'));
  assert.ok(!h.calls.some(([type])=>type==='upload'||type==='start'));

  for (const patch of [{stageId:null},{planVersion:null},{planVersion:2},{expectedCents:null},
    {confirmedCents:null},{confirmedCents:''},{confirmedCents:undefined}]) {
    Object.assign(stage,original,patch);
    const data = h.view();
    assert.match(data.startPayment,/暂无法核实/);
    assert.equal(data.actions.length,0);
    assert.doesNotMatch(h.view('overview').next.title,/记录实际开工|跟进/);
  }
  Object.assign(stage,original);
  h.payment.preparedVersion = 2;
  assert.match(h.view().startPayment,/暂无法核实/);
  assert.equal(h.view().actions.length,0);
  assert.equal(h.view('overview').next.title,'核对开工前款项');
  h.payment.preparedVersion = 3;
  h.bundle.collections.stages.push({...stage,stageId:'99999'});
  assert.match(h.view().startPayment,/暂无法核实/);
  assert.equal(h.view().actions.length,0);
  h.bundle.collections.stages.pop();

  stage.confirmedCents = 2999;
  assert.match(h.view().startPayment,/未满足.*开工材料款/);
  assert.equal(h.view().actions.length,0);
  assert.match(h.view('overview').next.url,/view=collection&stage=STAGE_900719925474099992/);
  stage.confirmedCents = 3000;
  await h.open();
  assert.match(h.page.data.startReadiness.payment,/各期款项已核实收齐/);
  assert.deepEqual(clone(h.page.data.actions.map(a=>a.action)),['start']);
  assert.equal(h.view('overview').next.title,'记录实际开工');
});

test('无关联合同的历史项目仍可查旧账，只读岗位无开工控件', async () => {
  const h = harness('start');
  h.bundle.detail.status = 'PENDING_START';
  h.payment.paymentPlan = null;
  h.bundle.collections.stages = [{stage:'SIGN_AFTER',expectedCents:4000,confirmedCents:4000,remainingCents:0,settled:true}];
  h.switchSession('finance');
  h.page.__identity = '8:2';
  await h.open();
  assert.match(h.page.data.startReadiness.payment,/暂无法核实/);
  assert.equal(h.page.data.startReadiness.next,null);
  assert.equal(h.page.data.actions.length,0);
  assert.equal(h.page.data.fields.length,0);
  assert.equal(h.view('payments',{writeRole:false}).installments[0].key,'SIGN_AFTER');
});

test('待开工说明区分缺项、无权和暂无法核实，按同一确认版本显示正式期次', async () => {
  const h = harness('start');
  h.bundle.detail.status = 'PENDING_START';
  const open = async () => { await h.open(); return h.page.data.startReadiness; };
  assert.match((await open()).payment, /未满足.*开工材料款/);
  h.bundle.collections.stages[1].confirmedCents = 3000;
  assert.match((await open()).payment, /各期款项已核实收齐/);
  delete h.bundle.collections.stages[1].confirmedCents;
  assert.match((await open()).payment, /暂无法核实/);
  assert.deepEqual(clone(h.page.data.actions), []);
  h.bundle.detail.preparedAt = null; h.bundle.detail.nodes[0].startDate = null; h.bundle.detail.nodes[0].endDate = null;
  let screen = await open();
  assert.match(screen.prepare,/尚未保存/); assert.match(screen.schedule,/尚未排期/);
  assert.equal(screen.next.label,'填写开工准备');
  h.switchSession('finance'); h.page.__identity='8:2';
  screen = await open();
  assert.equal(screen.next,null);
  assert.ok(h.nodes().some(node=>node.text?.includes('当前岗位无权办理')));
  const opaque = harness('start',{get:()=>Promise.reject({code:403,message:'拒绝'})});
  opaque.bundle.detail.status = 'PENDING_START';
  await opaque.open();
  assert.match(opaque.page.data.startReadiness.payment,/无权查看/);
  assert.equal(opaque.page.data.actions.length,0);
});

test('必要准备和开工计划就绪即可开工，远期日期可留空，旧 START 零号节点原样提交', async () => {
  for (const startIndex of [0, 1]) {
    const h = harness('prepare');
    h.bundle.detail.nodes[0].nodeIndex = startIndex;
    h.bundle.detail.nodes[1].startDate = null; h.bundle.detail.nodes[1].endDate = null;
    h.bundle.collections.stages[1].confirmedCents = 3000;
    await h.open();
    await h.page.perform(tap('prepare'));
    const saved = h.calls.find(c => c[0] === 'prepare');
    assert.ok(saved, h.page.data.error);
    assert.equal(saved[2].nodes[0].nodeIndex, startIndex);
    assert.equal(saved[2].nodes[1].startDate, null); assert.equal(saved[2].nodes[1].endDate, null);
    assert.deepEqual(clone(h.view('start').actions.map(row => row.action)), ['start']);
    h.bundle.detail.nodes[0].startDate = null; h.bundle.detail.nodes[0].endDate = null;
    const blocked = h.view('start');
    assert.equal(blocked.actions.length, 0); assert.match(blocked.startBlocked, /计划开工/);
  }
});

test('并行计划仍保留原节点编号，半对日期及倒置日期不得保存', async () => {
  const h = harness('prepare');
  h.bundle.detail.nodes[1].startDate = h.bundle.detail.nodes[0].startDate;
  await h.open();
  await h.page.perform(tap('prepare'));
  assert.equal(h.calls.filter(c => c[0] === 'prepare').length, 1);
  h.page.data.form.nodes[1].end = '';
  await h.page.perform(tap('prepare'));
  assert.equal(h.calls.filter(c => c[0] === 'prepare').length, 1); assert.match(h.page.data.error, /起止日期/);
  h.page.data.form.nodes[1].end = '2026-11-20';
  await h.page.perform(tap('prepare'));
  assert.equal(h.calls.filter(c => c[0] === 'prepare').length, 1); assert.match(h.page.data.error, /起止日期/);
});

test('未约定开工前期款不强造首款门槛，付款计划变更必须重新准备，混合版本不能提交', () => {
  const h = harness('start'); h.payment.paymentPlan.stages.forEach(r => r.trigger = 'ON_FINISH');
  assert.equal(h.view().actions[0].action, 'start');
  assert.match(h.view().startPayment, /没有“合同签约”或“开工前”付款节点/);
  h.payment.needsRefresh = true; h.payment.preparedVersion = 2;
  let data = h.view(); assert.equal(data.actions.length, 0); assert.match(data.next.url, /prepare$/);
  h.payment.needsRefresh = false; h.bundle.collections.stages[0].planVersion = 2;
  data = h.view('prepare'); assert.equal(data.paymentConflict, true); assert.equal(data.actions.length, 0);
  assert.match(data.paymentNotice, /重新加载/);
});

test('已关联合同作废或改绑不能回退手工三期；确无正式合同的旧项目继续显式原约定', () => {
  const h = harness(); h.payment.paymentPlan = null; h.payment.contractChanged = true;
  let data = h.view(); assert.equal(data.paymentConflict, true); assert.equal(data.fields.length, 0); assert.equal(data.actions.length, 0);
  h.payment.contractChanged = false;
  data = h.view(); assert.deepEqual(clone(data.fields.map(r => r.key)), ['total','signAfter','baseDone','capDone','file','note']);
  assert.equal(data.form.paymentPlanVersion, undefined); assert.match(data.paymentNotice, /手工项目/);
});

test('实际开工在两种付款入口据实登记三项，保留原日期、单份凭据和原重试键', async () => {
  for (const manual of [false, true]) {
    const h = harness('start', { start: () => { throw Error('未收到保存回执'); } });
    if (manual) {
      h.payment.paymentPlan = null;
      h.bundle.collections.stages = [{ stage: 'SIGN_AFTER', expectedCents: 4000, confirmedCents: 4000, remainingCents: 0, settled: true }];
    } else h.bundle.collections.stages[1].confirmedCents = 3000;
    await h.open();
    const page = h.page, keys = page.data.fields.map(field => field.key);
    assert.deepEqual(clone(keys), ['date', 'startSite', 'startOwner', 'startManager', 'note', 'file']);
    assert.ok(['startSite','startOwner','startManager'].every(key => !page.data.form[key]));
    const input = (key, value) => page.input({ currentTarget: { dataset: { key } }, detail: { value } });
    input('startSite', '进场道路可用，场地东侧待平整');
    input('startOwner', '业主未到场，约明日上午复核');
    input('startManager', '项目经理现场核对临电，等业主复核');
    input('note', '保留现场原备注');
    page.data.form.file = { path: 'wxfile://proof.pdf' };
    await page.perform(tap('start'));
    await page.retryStart();
    const writes = h.calls.filter(c => c[0] === 'start');
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0][2], { date: '2026-11-25',
      note: ['四通一平现场情况：进场道路可用，场地东侧待平整', '业主确认情况：业主未到场，约明日上午复核',
        '项目经理确认情况：项目经理现场核对临电，等业主复核', '现场备注：保留现场原备注'].join('\n'), fileAssetId: '900719925474099995' });
    assert.equal(writes[0][3], writes[1][3]);
    assert.equal(page.data.form.note, '保留现场原备注');
    input('startOwner', '业主仅核对通行道路');
    page.setFile('file', { path:'wxfile://other.pdf' });
    await page.perform(tap('start'));
    assert.equal(h.calls.filter(c => c[0] === 'start').length, 2);
    assert.equal(h.calls.filter(c => c[0] === 'upload').length, 1);
    assert.equal(page.data.form.startOwner, '业主未到场，约明日上午复核');
    assert.equal(page.data.form.file.path, 'wxfile://proof.pdf');
  }
});

test('开工选填兼容既有备注，组合 UTF-16 长度在上传前检查，付款与岗位门槛持续生效', async () => {
  const h = harness('start', { start: () => { throw {code:400, msg:'已拒绝的测试命令'}; } });
  await h.open();
  assert.equal(h.page.data.fields.length, 0);
  await h.page.perform(tap('start'));
  assert.equal(h.calls.filter(c => c[0] === 'upload').length, 0);
  h.bundle.collections.stages[1].confirmedCents = 3000;
  await h.open();
  let form = h.page.data.form;
  form.note = '只记原备注';
  form.file = { path: 'wxfile://old.pdf' };
  await h.page.perform(tap('start'));
  assert.equal(h.calls.find(c => c[0] === 'start')[2].note, form.note);
  form = h.page.data.form;
  form.note = '';
  const prefix = '业主确认情况：';
  form.startOwner = '水'.repeat(1000 - prefix.length - 2) + '😀';
  await h.page.perform(tap('start'));
  assert.equal(h.calls.filter(c => c[0] === 'start').at(-1)[2].note.length, 1000);
  form = h.page.data.form;
  form.startOwner += '水';
  await h.page.perform(tap('start'));
  assert.match(h.page.data.error, /1000/);
  assert.equal(h.calls.filter(c => c[0] === 'upload').length, 2);
  assert.equal(form.startOwner.length + prefix.length, 1001);
  form.startOwner = '';
  await h.page.perform(tap('start'));
  assert.equal(h.calls.filter(c => c[0] === 'start').at(-1)[2].note, '');
  h.payment.preparedVersion = 2; h.payment.needsRefresh = true;
  await h.open(); assert.equal(h.page.data.fields.length, 0);
  h.payment.needsRefresh = false; h.bundle.collections.stages[0].planVersion = 2;
  await h.open(); assert.equal(h.page.data.fields.length, 0);
  h.bundle.collections.stages[0].planVersion = 3; h.switchSession('finance'); await h.open();
  assert.equal(h.page.data.fields.length, 0);
});

test('开工回执在途切后台再返回仍锁定，确认有权后只重放原正文、原资产及原键', async () => {
  const answer = deferred(), h = harness('start', {start: () => answer.promise}), page = h.page;
  h.bundle.collections.stages[1].confirmedCents = 3000;
  await h.open();
  Object.assign(page.data.form, {startOwner:'业主未到场', file:{path:'wxfile://first.pdf'}});
  const sent = page.perform(tap('start'));
  await new Promise(resolve => setImmediate(resolve));
  const first = h.calls.find(row => row[0] === 'start');
  page.onHide(); page.onShow(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.startSaveState, 'sending'); assert.equal(page.data.busy, true);
  page.input({currentTarget:{dataset:{key:'startOwner'}},detail:{value:'业主已到场'}});
  page.setFile('file', {path:'wxfile://other.pdf'}); await page.perform(tap('start')); await page.retryStart();
  assert.equal(h.calls.filter(row => row[0] === 'start').length, 1);
  page.onHide(); answer.reject(Error('回执丢失')); await sent;
  const reread = deferred(); h.overrides.project = () => reread.promise;
  page.onShow(); await page.retryStart();
  assert.equal(page.data.p, null); assert.equal(page.data.startCanRetry, false);
  reread.resolve(clone(h.bundle.detail)); await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.startCanRetry, true);
  delete h.overrides.project;
  h.overrides.start = (_id, body) => {
    h.bundle.detail.actualStartAt = body.date;
    h.bundle.detail.siteRecords = [{id:'8',node_id:'101',occurred_at:body.date,note:body.note,completion:true,
      author_user_id:'11',file_asset_ids:JSON.stringify([body.fileAssetId])}];
    return clone(h.bundle.detail);
  };
  // Even if a temporary file or UI state changed, the business retry reads neither.
  page.data.form.startOwner = '过期控件'; page.data.form.file = {path:'wxfile://replaced.pdf'};
  await page.retryStart();
  const writes = h.calls.filter(row => row[0] === 'start');
  assert.deepEqual(writes, [first,first]); assert.equal(h.calls.filter(row => row[0] === 'upload').length, 1);
  assert.equal(page.data.startSaveState, ''); assert.equal(page.data.p.actualStart.note, '业主确认情况：业主未到场');
});

test('返回原工程先读到实际开工时展示原单，已核实的记录不重复提交', async () => {
  for(const note of ['业主确认情况：待复核','他人记录的新事实']){
    const answer=deferred(), h=harness('start',{start:()=>answer.promise}), page=h.page;
    h.bundle.collections.stages[1].confirmedCents=3000;await h.open();
    Object.assign(page.data.form,{startOwner:'待复核',file:{path:'wxfile://fact.pdf'}});
    const sending=page.perform(tap('start'));await new Promise(resolve=>setImmediate(resolve));
    page.onHide();assert.deepEqual(clone(page.data.form),{});
    h.bundle.detail.actualStartAt='2026-11-25';
    h.bundle.detail.siteRecords=[{id:'9',node_id:'101',occurred_at:'2026-11-25',completion:true,note,author_user_id:'11',file_asset_ids:'["900719925474099995"]'}];
    page.onShow();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(page.data.p.actualStart.note,note);assert.equal(page.data.startSaveState,'');
    if(note==='他人记录的新事实')assert.match(page.data.error,/另一份开工记录/);
    answer.reject(Error('迟到回执'));await sending;await page.retryStart();await page.perform(tap('start'));
    assert.equal(h.calls.filter(row=>row[0]==='start').length,1);
  }
});

test('待核对的开工遇转交清页，切岗和换工程后的迟到回执不能显示或代为重试', async () => {
  for (const change of ['transfer','role','project']) {
    const delayed = deferred(), h = harness('start', {start: () => delayed.promise}), page = h.page;
    h.bundle.collections.stages[1].confirmedCents = 3000; await h.open();
    Object.assign(page.data.form, {startOwner:'旧业主情况',file:{path:'wxfile://old.pdf'}});
    const sending = page.perform(tap('start')); await new Promise(resolve => setImmediate(resolve));
    page.onHide();
    if (change === 'transfer') h.overrides.project = () => {throw {code:1115000000,msg:'工程已转交'};};
    if (change === 'role') h.switchSession('finance');
    if (change === 'project') { page.id='200';h.bundle.detail.id='200'; }
    page.onShow(); await new Promise(resolve => setImmediate(resolve));
    delayed.reject(Error('前工程的迟到回执')); await sending; await page.retryStart();
    assert.equal(h.calls.filter(row=>row[0]==='start').length,1);
    assert.equal(page.data.startCanRetry,false);assert.equal(page.data.startSaveState,'');assert.ok(!page.data.form.startOwner);
    assert.doesNotMatch(page.data.error,/迟到回执/);
    if(change==='transfer') assert.equal(page.data.p,null);
  }
});

test('开工传输确定被拒才能修改，切换工程期间完成上传不会发出旧工程开工', async () => {
  const pause=deferred(), h=harness('start',{upload:()=>pause.promise}), page=h.page;
  h.bundle.collections.stages[1].confirmedCents=3000;await h.open();
  Object.assign(page.data.form,{startOwner:'旧现场',file:{path:'wxfile://old.pdf'}});
  const sending=page.perform(tap('start'));page.onHide();page.id='200';h.bundle.detail.id='200';page.onShow();
  await new Promise(resolve=>setImmediate(resolve));pause.resolve('88');await sending;
  assert.equal(h.calls.filter(r=>r[0]==='start').length,0);
  assert.equal(page.data.startSaveState,'');assert.ok(!page.data.form.startOwner);
  delete h.overrides.upload;h.overrides.start=()=>{throw {code:400,msg:'已拒绝，未保存'};};
  Object.assign(page.data.form,{startOwner:'新现场待核对',file:{path:'wxfile://new.pdf'}});
  await page.perform(tap('start'));assert.equal(page.data.form.startOwner,'新现场待核对');assert.equal(page.data.error,'已拒绝，未保存');
  page.input({currentTarget:{dataset:{key:'startOwner'}},detail:{value:'经业主另行核对'}});
  await page.perform(tap('start'));
  const writes=h.calls.filter(r=>r[0]==='start');assert.equal(writes.length,2);assert.notEqual(writes[0][3],writes[1][3]);
  assert.match(writes[1][2].note,/经业主另行核对/);assert.equal(writes[1][1],'200');
});

test('已开工从真实 START 完成原单显示原文、办理人和精确凭据，旧项目不补造确认', async () => {
  const h = harness('start'), d = h.bundle.detail, original = '老开工本上原样记录\n仅查验用水';
  h.page.data.form.startOwner = '未提交的旧草稿';
  d.actualStartAt = '2026-11-25';
  d.timelineActors = { 'eng-start': '原经办周师傅' };
  d.siteRecords = [
    { id: '8', node_id: '102', occurred_at: '2026-11-25', completion: true, note: '其他工序', file_asset_ids: '["11"]' },
    { id: '7', node_id: '101', occurred_at: '2026-11-26', completion: true, note: '不同日期', file_asset_ids: '["12"]' },
    { id: '6', node_id: '101', occurred_at: '2026-11-25', completion: false, note: '当日普通巡场' },
    { id: '5', node_id: '101', occurred_at: '2026-11-25', completion: true, note: original,
      author_user_id: '900719925474099991', file_asset_ids: '[900719925474099995]' }
  ];
  await h.open();
  assert.equal(h.page.data.p.actualStart.note, original);
  assert.equal(h.page.data.form.startOwner, undefined);
  assert.equal(h.page.data.p.actualStart.actor, '原经办周师傅');
  assert.deepEqual(clone(h.page.data.p.actualStart.assetIds), ['900719925474099995']);
  assert.equal(h.page.data.fields.length, 0);
  assert.ok(h.nodes().some(n => n.attrs?.['data-asset-id'] === '900719925474099995' && n.attrs?.bindtap === 'previewAsset'));
  delete d.timelineActors;
  await h.open(); assert.equal(h.page.data.p.actualStart.actor, '');
  d.timelineActors = { 'eng-start': '经办人 900719925474099991' };
  d.siteRecords.at(-1).author_name = '周师傅';
  await h.open(); assert.equal(h.page.data.p.actualStart.actor, '周师傅');
  d.siteRecords.pop();
  await h.open();
  assert.equal(h.page.data.p.actualStart.date, '2026-11-25');
  assert.equal(h.page.data.p.actualStart.note, '');
  assert.deepEqual(clone(h.page.data.p.actualStart.assetIds), []);
  assert.equal(h.page.data.p.actualStart.actor, '');
});

test('节点条件引用必须对应本工程真实节点，缺日期/准备说明不能提交继承', async () => {
  const h = harness(); await h.open();
  h.page.data.paymentPlan.rows[1].trigger = 'NODE_COMPLETED'; h.page.data.paymentPlan.rows[1].nodeIndex = 99;
  await h.page.perform(tap('prepare')); assert.equal(h.calls.filter(c => c[0] === 'prepare').length, 0); assert.match(h.page.data.error, /不存在/);
  h.page.data.paymentPlan.rows[1].nodeIndex = 2; h.page.data.form.nodes[0].start = '';
  await h.page.perform(tap('prepare')); assert.match(h.page.data.error, /起止日期/);
});

test('未知保存结果冻结原版本、施工节点及幂等键，显式重试不创建新命令', async () => {
  const h = harness('prepare', { prepare: async () => { throw { code: -1, msg: 'timeout' }; } }); await h.open();
  await h.page.perform(tap('prepare')); assert.equal(h.page.data.paymentUncertain, true);
  h.page.input({ currentTarget: { dataset: { key: 'note' } }, detail: { value: '不应写入' } });
  h.page.nodeInput({ currentTarget: { dataset: { index: 1, key: 'name' } }, detail: { value: '不应改名' } });
  assert.equal(h.page.data.form.note, '已核对现场'); assert.equal(h.page.data.form.nodes[1].name, '基础工程');
  await h.page.perform(tap('prepare')); assert.equal(h.calls.filter(c => c[0] === 'prepare').length, 1);
  const before = h.calls.filter(c => c[0] === 'get').length; await h.page.refreshOnline(); assert.equal(h.calls.filter(c => c[0] === 'get').length, before);
  h.overrides.prepare = async () => ({ id: '100' }); await h.page.retryPayment();
  const saves = h.calls.filter(c => c[0] === 'prepare'); assert.deepEqual(saves[0].slice(1), saves[1].slice(1));
  assert.equal(h.page.data.paymentUncertain, false); assert.equal(h.page.__paymentPending, null);
});

test('版本冲突可保留现场填写后显式刷新新计划，不能自动以新版本重复提交', async () => {
  const h = harness('prepare', { prepare: async () => { throw { code: 1115000001, msg: '付款计划已更新，请刷新合同付款计划后重试' }; } }); await h.open();
  h.page.data.form.note = '尚未提交的现场情况'; await h.page.perform(tap('prepare'));
  assert.equal(h.page.data.paymentConflict, true); assert.equal(h.page.data.form.note, '尚未提交的现场情况');
  await h.page.perform(tap('prepare')); assert.equal(h.calls.filter(c => c[0] === 'prepare').length, 1);
  h.payment.paymentPlan.version = 4; h.payment.needsRefresh = true; h.bundle.collections.stages.forEach(r => r.planVersion = 4);
  await h.page.reloadPayment(); assert.equal(h.page.data.paymentConflict, false); assert.equal(h.page.data.form.paymentPlanVersion, 4);
  assert.equal(h.page.data.form.note, '尚未提交的现场情况'); assert.equal(h.calls.filter(c => c[0] === 'prepare').length, 1);
});

test('写前迟到GET不能覆盖成功保存或新版计划；切岗迟到写结果不回填旧项目', async () => {
  const h = harness(); await h.open(); const old = deferred(); h.overrides.get = () => old.promise;
  const loading = h.page.refreshOnline(); h.overrides.get = undefined;
  await h.page.perform(tap('prepare'));
  assert.equal(h.calls.some(row=>row[0]==='prepare'),false);
  await h.page.refreshOnline();
  await h.page.perform(tap('prepare'));
  assert.equal(h.calls.filter(row=>row[0]==='prepare').length,1);
  old.resolve({ paymentPlan: null, needsRefresh: false, contractChanged: false, preparedVersion: null }); await loading;
  assert.equal(h.page.data.paymentPlan.version, 3);
  const waiting = deferred(); h.overrides.prepare = () => waiting.promise;
  const saving = h.page.perform(tap('prepare')); h.switchSession(); h.page.onShow();
  waiting.resolve({ id: '100' }); await saving;
  assert.equal(h.page.__paymentPending, null); assert.equal(h.page.data.paymentUncertain, false);
  assert.equal(h.page.data.form.note || '', '');
});

test('撤权清除付款计划、草稿、本地凭据和历史，未知响应保持原请求可核对', async () => {
  const h = harness('prepare', { prepare: async () => { throw { code: 403, msg: '岗位已撤销' }; } }); await h.open();
  h.page.data.form.file = { path: '/private.pdf' }; h.page.data.docs = ['private'];
  await h.page.perform(tap('prepare')); assert.equal(h.page.data.p, null); assert.equal(h.page.data.paymentPlan, null);
  assert.deepEqual(clone(h.page.data.form), {}); assert.deepEqual(clone(h.page.data.docs), []); assert.equal(h.page.__paymentPending, null);
  const damaged = harness('prepare', { prepare: async () => ({ id: 'other-project' }) }); await damaged.open();
  await damaged.page.perform(tap('prepare')); assert.equal(damaged.page.data.paymentUncertain, true);
});

test('工程收款/催收保持真实稳定key及服务端名称，任意节点和尾款不落首款', async () => {
  const h = harness('collection'); h.page.stage = 'STAGE_900719925474099992'; await h.open();
  assert.equal(h.page.data.partLabel, '开工材料款'); assert.equal(h.page.data.form.stage, h.page.stage);
  assert.equal(h.page.data.actions[0].action, 'dunning');
  await h.page.perform(tap('dunning'));
  assert.equal(h.calls.find(c => c[0] === 'dunning')[2], 'STAGE_900719925474099992');
  const stages = h.P.stagesView([{ stage: 'STAGE_123', stageId: '123', label: '指定节点款', expectedCents: 100, confirmedCents: 0, remainingCents: 100 }]);
  assert.equal(stages[0].stage, 'STAGE_123'); assert.equal(stages[0].key, 'STAGE_123'); assert.equal(stages[0].name, '指定节点款');
  await h.P.perform('collect','100',{ stage:'STAGE_123',amount:'1',transaction:'receipt-1',file:{path:'/voucher.pdf'} },null,'collect-key');
  await h.P.perform('collect','100',{ stage:'tail',amount:'1',transaction:'receipt-2',file:{path:'/voucher.pdf'} },null,'tail-key');
  assert.deepEqual(h.calls.filter(c => c[0] === 'collect').map(c => c[2].stage), ['STAGE_123','tail']);
  await assert.rejects(h.P.perform('collect','100',{amount:'1'},null,'empty'), /付款节点/);
  h.page.stage = 'unknown'; h.page.initialized = false; await h.page.refreshOnline(true);
  assert.equal(h.page.data.actions.length, 0); assert.match(h.calls.find(c=>c[0]==='redirect')[1], /view=payments&id=100&notice=installment/);
});

test('未触发施工条件的节点不得催收，旧基础/封顶深链仍指向原期次', async () => {
  const h = harness('collection'); h.page.stage = 'STAGE_900719925474099993'; await h.open();
  assert.equal(h.page.data.actions.length, 0); assert.equal(h.page.data.installments[2].waitingForWork, true);
  const legacy = h.P.stagesView([{ stage:'BASE_DONE',label:'原基础期款',expectedCents:100,remainingCents:100 },{stage:'CAP_DONE',expectedCents:200,remainingCents:200}]);
  assert.deepEqual(clone(legacy.map(r=>[r.stage,r.key])), [['base','BASE_DONE'],['topping','CAP_DONE']]);
  h.bundle.collections.stages = [{ stage:'BASE_DONE',label:'原基础期款',expectedCents:100,confirmedCents:0,remainingCents:100 }];
  h.page.onLoad({id:'100',view:'collection',stage:'base'}); await h.page.refreshOnline(true); assert.equal(h.page.data.form.stage,'BASE_DONE');
  assert.equal(h.page.data.actions.length,0); await h.page.perform(tap('dunning')); assert.equal(h.calls.some(c=>c[0]==='dunning'),false);
});

test('旧收款链接缺少期次时打开原款项列表，明确期次保持原链接', () => {
  const h = harness('collection'); h.page.refresh = () => {};
  h.page.onLoad({id:'100',view:'collection'});
  assert.equal(h.page.data.view,'payments'); assert.equal(h.page.stage,'');
  h.page.onLoad({id:'100',view:'collection',stage:'CAP_DONE'});
  assert.equal(h.page.data.view,'collection'); assert.equal(h.page.stage,'CAP_DONE');
  h.page.onLoad({id:'100',view:'collection',stage:'STAGE_900719925474099992'});
  assert.equal(h.page.stage,'STAGE_900719925474099992');
});

test('期次失效或缺失不能沿用旧表单首款，刷新后只允许原节点重选', () => {
  const h = harness('collection');
  h.bundle.collections.stages = [{stage:'SIGN_AFTER',expectedCents:100,confirmedCents:0,remainingCents:100}];
  for (const stage of ['', 'STAGE_RETIRED']) {
    const data = h.view('collection',{stage,initialized:true,form:{stage:'SIGN_AFTER',nodes:[]}});
    assert.equal(data.form.stage,stage); assert.equal(data.actions.length,0); assert.equal(data.fields.length,0);
    assert.match(data.partLabel,/不存在.*刷新/);
  }
});

test('工程负责人按期申报部分到账，回执丢失时沿用同一原件、请求及业务键', async () => {
  let tries = 0;
  const h = harness('collection', { collect: async () => {
    if (++tries === 1) throw Error('未收到回执');
    return { stageStatus: 'PENDING_CONFIRMATION', declarationId: '900719925474009999' };
  } });
  h.bundle.detail.managerUserId = '82';
  h.bundle.detail.assignedEngineerUserId = '11';
  h.bundle.collections.declarations = [];
  const target = h.bundle.collections.stages[1]; h.page.stage = target.stage; await h.open();
  assert.deepEqual(clone(h.page.data.actions.map(action => action.action)), ['dunning', 'declare']);
  Object.assign(h.page.data.form, { method: 'cash', amount: '5.25', date: '2026-11-25', transaction: '', file: { path: '/orig.pdf' } });
  await h.page.perform(tap('declare'));
  assert.equal(h.page.data.paymentUncertain, true);
  h.page.data.form.amount = '0.01';
  await h.page.retryPayment();
  const attempts = h.calls.filter(([kind]) => kind === 'collect');
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(attempts[0][2].amount, '5.25'); assert.equal(attempts[0][2].method, 'cash'); assert.equal(attempts[0][2].transactionNo, null);
  assert.equal(attempts[0][2].planVersion, target.planVersion);
  assert.equal(attempts[0][2].stageId, target.stageId); assert.ok(attempts[0][2].fileAssetId);
  assert.equal(h.calls.filter(([kind]) => kind === 'upload').length, 1);
  assert.equal(h.page.data.paymentUncertain, false);
  h.bundle.detail.assignedEngineerUserId = '83';
  await h.page.refreshOnline(true);
  assert.ok(!h.page.data.actions.some(action => action.action === 'declare'));
});

test('稳定CAP_DONE深链仍保留原封顶收款门槛，不因URL改为key绕过原界面条件', () => {
  const h = harness('collection');
  h.bundle.collections.stages = [{ stage: 'CAP_DONE', label: '原封顶约定', expectedCents: 100, confirmedCents: 0, remainingCents: 100 }];
  let data = h.P.recordView(h.bundle, { view: 'collection', stage: 'CAP_DONE', financeRole: true, today: '2026-11-25' });
  assert.equal(data.actions.length, 0); assert.equal(data.partLabel, '原封顶约定');
  Object.assign(h.bundle.detail.nodes[1], { milestone: 'TOPPING', status: 'DONE' });
  data = h.P.recordView(h.bundle, { view: 'collection', stage: 'CAP_DONE', financeRole: true, today: '2026-11-25' });
  assert.equal(data.actions[0].action, 'collect'); assert.equal(data.form.stage, 'CAP_DONE');
});

test('财务从具体期次登记时，控件、上传和收款正文均核对同一工程及期次', async () => {
  const h=harness('collection'), target=h.bundle.collections.stages[1];
  h.switchSession('finance');
  h.page.onLoad({id:'100',view:'collection',installmentId:target.stageId,stage:target.stage});
  await h.open();
  const save=h.nodes().find(node=>node.attrs?.['data-action']==='collect');
  assert.equal(save.attrs['data-project-id'],'100');assert.equal(save.attrs['data-object-id'],target.stageId);
  Object.assign(h.page.data.form,{amount:'1',file:{path:'/proof.pdf'},transaction:'同一期收款'});
  const submit=(projectId,objectId)=>h.page.perform({currentTarget:{dataset:{action:'collect',projectId,objectId}}});
  await submit('100',h.bundle.collections.stages[0].stageId);await submit('99',target.stageId);
  assert.ok(!h.calls.some(c=>['upload','collect'].includes(c[0])));
  await submit('100',target.stageId);
  const calls=h.calls.filter(c=>c[0]==='collect');
  assert.equal(calls.length,1);assert.equal(calls[0][1],'100');assert.equal(calls[0][2].stageId,target.stageId);
  assert.equal(calls[0][2].stage,target.stage);assert.equal(calls[0][2].planVersion,target.planVersion);
});

test('开工准备款项卡优先未结开工期次，不用封顶或交付尾款补位', async()=>{
  const h=harness('prepare');
  await h.open();
  const unavailable={expected:'—',net:'—',balance:'—'};
  assert.deepEqual(clone(h.page.data.prepareFunds),{expected:'¥ 30',net:'¥ 0',balance:'¥ 30'});
  h.bundle.collections.stages[1].stageId='900';
  await h.open();
  assert.deepEqual(clone(h.page.data.prepareFunds),unavailable);
  h.payment.paymentPlan.stages=h.payment.paymentPlan.stages.slice(2);
  h.payment.paymentPlan.totalCents=3000;
  h.bundle.collections.stages=h.bundle.collections.stages.slice(2);
  await h.open();
  assert.deepEqual(clone(h.page.data.prepareFunds),unavailable);
});

test('已保存准备遇到读款失败仍保留原事实；临时失败原地核实，403 不指向催收', async()=>{
  for(const code of [503,403]){
    let failed=true;
    const overview=harness('overview',{get:async()=>{if(failed)throw {code,msg:'合成付款读取失败'};return clone(overview.payment);}});
    await overview.open();
    assert.equal(overview.page.data.hub.heading,'开工准备已记录');
    assert.match(overview.page.data.hub.action.url,/view=opening.*focus=start/);
    failed=false;overview.payment.needsRefresh=true;
    await overview.open();
    assert.equal(overview.page.data.hub.heading,'开工准备待重新确认');
    assert.match(overview.page.data.hub.action.url,/view=opening/);
    failed=true;
    const start=harness('start',{get:async()=>{if(failed)throw {code,msg:'合成付款读取失败'};return clone(start.payment);}});
    const term=start.bundle.collections.stages[1];term.confirmedCents=term.expectedCents;term.remainingCents=0;
    await start.open();
    assert.equal(start.page.data.startReadiness.prepare,'已保存');
    assert.equal(start.page.data.startReadiness.next,null);
    assert.equal(start.page.data.startReadiness.retryPayment,code===503);
    assert.equal(start.nodes().some(node=>node.attrs?.bindtap==='reloadPayment'),code===503);
    assert.equal(start.page.data.actions.length,0);
    if(code===503){
      start.page.setData({'form.note':'本次原现场说明'});
      failed=false;await start.page.reloadPayment();
      assert.equal(start.page.data.form.note,'本次原现场说明');
      assert.ok(start.page.data.actions.some(row=>row.action==='start'));
    } else assert.match(start.page.data.startReadiness.payment,/无权查看/);
  }
});

test('B03 仅改备注不回传旧班组，重读后也不覆盖另一人的新班组', async () => {
  for (const refresh of [false,true]) {
    const h = harness();
    h.bundle.detail.preparedWorkers = '["木工班", "钢筋班"]';
    await h.open();
    assert.equal(h.page.data.form.workers, '木工班、钢筋班');
    h.page.input({currentTarget:{dataset:{key:'note'}},detail:{value:'只改开工说明'}});
    h.bundle.detail.preparedWorkers = ['瓦工班'];
    if (refresh) await h.page.refreshOnline();
    await h.page.perform(tap('prepare'));
    const body = h.calls.find(c => c[0] === 'prepare')[2];
    assert.equal(body.note, '只改开工说明');
    assert.equal('workers' in body, false);
    assert.equal('clearWorkers' in body, false);
  }
});

test('B03 只有真正删空才明确清空，丢回执时原键和载荷不变', async () => {
  const h = harness('prepare', { prepare: async () => { throw { code: -1, msg: 'timeout' }; } });
  h.bundle.detail.preparedWorkers = ['木工班', '钢筋班'];
  await h.open();
  assert.equal(h.page.data.form.workers, '木工班、钢筋班');
  h.page.input({currentTarget:{dataset:{key:'workers'}},detail:{value:''}});
  await h.page.perform(tap('prepare'));
  assert.equal(h.page.data.paymentUncertain, true);
  h.overrides.prepare = async () => ({id:'100'});
  await h.page.retryPayment();
  const saves = h.calls.filter(c => c[0] === 'prepare');
  assert.equal(saves.length, 2);
  assert.equal(saves[0][2].workers, '');
  assert.equal(saves[0][2].clearWorkers, true);
  assert.deepEqual(saves[0].slice(1), saves[1].slice(1));
});

test('B03 只有分隔符或空白不是清空，不能提交',async () => {
  for (const value of ['、，,', '　 、 ', '   ']) {
    const h = harness(); await h.open();
    h.page.input({currentTarget:{dataset:{key:'workers'}},detail:{value}});
    await h.page.perform(tap('prepare'));
    assert.equal(h.calls.some(c => c[0] === 'prepare'), false);
    assert.match(h.page.data.error, /班组/);
  }
});

test('B03 历史三期页面不展示班组，不写回隐藏的旧值',async () => {
  const h = harness();
  h.payment.paymentPlan = null;
  await h.open();
  assert.equal(h.page.data.fields.some(field => field.key === 'workers'), false);
  Object.assign(h.page.data.form, {total:'100',signAfter:'50',baseDone:'30',capDone:'20',
    file:{path:'wxfile://contract.pdf'},note:'更新现场备注',workers:'不应写回'});
  await h.page.perform(tap('prepare'));
  const body = h.calls.find(c => c[0] === 'prepare')[2];
  assert.equal(body.note, '更新现场备注');
  assert.equal('workers' in body || 'clearWorkers' in body, false);
});

test('B03 开工办理撤回试填后不恢复旧草稿，也不清除或覆盖别人刚填的班组', async () => {
  for (const [original, restored] of [['',''],['木工班','木工班'],['木工班',' 木工班  '],['木工班、瓦工班','木工班，瓦工班']]) {
    const h = harness();
    h.bundle.detail.preparedWorkers = original ? [original] : [];
    h.page.data.opening = true;
    h.page.__recordScope = h.page.recordScope();
    await h.open();
    const input = (key,value) => h.page.input({currentTarget:{dataset:{key}},detail:{value}});
    input('workers','试填');
    input('workers',restored);
    input('note','只改备注');
    h.bundle.detail.preparedWorkers = ['新班'];
    await h.page.refreshOnline();
    assert.equal(h.page.data.form.workers, '新班');
    await h.page.perform(tap('prepare'));
    const body = h.calls.find(c => c[0] === 'prepare')[2];
    assert.equal(body.note, '只改备注');
    assert.equal('workers' in body || 'clearWorkers' in body, false);
  }
});

test('B03 开工办理仍保留实际改动，恢复到新原值或同值已写入后不再保留陈旧草稿', async () => {
  for (const restored of [true,false]) {
    const h = harness();
    h.page.data.opening = true;
    h.page.__recordScope = h.page.recordScope();
    await h.open();
    const input = value => h.page.input({currentTarget:{dataset:{key:'workers'}},detail:{value}});
    input('试填');
    h.bundle.detail.preparedWorkers = [restored ? '新班' : '试填'];
    await h.page.refreshOnline();
    assert.equal(h.page.data.form.workers, '试填');
    if (restored) input('新班');
    h.bundle.detail.preparedWorkers = ['最新班'];
    await h.page.refreshOnline();
    assert.equal(h.page.data.form.workers, '最新班');
    await h.page.perform(tap('prepare'));
    const body = h.calls.find(c => c[0] === 'prepare')[2];
    assert.equal('workers' in body || 'clearWorkers' in body, false);
  }
});

test('工程端继承四个付款节点的统一名称', () => {
  const h = harness();
  for (const [trigger, name] of Object.entries({ ON_SIGN: '合同签约', ON_START: '工程开工', ON_TOPPING: '主体封顶', ON_FINISH: '整房交付' })) {
    h.payment.paymentPlan.stages[0].trigger = trigger;
    assert.equal(h.Payments.parse(h.payment).rows[0].condition, name);
  }
});

test('工程端按原合同区分工程完工和整房交付', () => {
  const h=harness(), tail=h.payment.paymentPlan.stages[2];
  tail.afterDelivery=false;
  assert.equal(h.Payments.parse(h.payment).rows[2].condition,'工程完工（原约定）');
  tail.afterDelivery=true;
  assert.equal(h.Payments.parse(h.payment).rows[2].condition,'整房交付');
});
