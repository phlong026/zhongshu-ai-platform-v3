const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const CRM = require(path.join(ROOT, 'miniprogram/utils/platform-crm.js'));
const flush = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function loadPage(platformCrm = CRM, navigations = [], storage = new Map(), notices = []) {
  let definition;
  const source = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/workflow/index.js'), 'utf8');
  vm.runInNewContext(source, {
    Page(value) { definition = value; },
    require(id) {
      if (id === '../../utils/organization') return { roles: { sales: '业务员' } };
      if (id === '../../utils/view-container') return { routeValue: value => value || '', fail() {} };
      if (id === '../../utils/platform-crm') return platformCrm;
      if (id === '../../api/http') return { token: () => 'token' };
      if (id === '../../utils/page-navigation') return { open: url => navigations.push(url) };
      if (id === './declaration-recovery') return require('../miniprogram/pages/workflow/declaration-recovery');
      if (id === './views') return { titles: {} };
      throw new Error('unexpected require: ' + id);
    },
    wx: {
      showToast({title}) { notices.push(title); },
      getStorageSync: k => structuredClone(storage.get(k)),
      setStorageSync: (k,v) => storage.set(k,structuredClone(v)),
      removeStorageSync: k => storage.delete(k)
    },
    console,
    Promise,
    Date,
    setTimeout,
    clearTimeout
  }, { filename: 'miniprogram/pages/workflow/index.js' });
  return definition;
}

test('sales cash resubmission sends the selected original and does not turn a stale click into a fresh claim', async () => {
  const page = harness().page;
  const stageId = '101', first = '9007199254740993', second = '9007199254740997';
  const row = CRM.contractRow({contract:{id:'9',status:'SIGNED'},stages:[{id:stageId,stage:'SIGN_AFTER',amountCents:5000}],
    declarations:[first,second].map(id=>({id,stage_id:stageId,status:'RETURNED',amount_cents:5000,method:'cash',account_name:'公司现金',received_date:'2026-11-18'}))});
  page.setData({canCollect:true,salesContracts:[row]});
  const tap = (declarationId, stage = stageId) => page.platCollect({currentTarget:{dataset:{stageId:stage,declarationId}}});
  tap(second);
  assert.equal(page.data.collectReplacementId,second);
  assert.equal(page.data.collectForm.accountName,'公司现金');
  assert.equal(page.data.collectForm.method,'cash');
  const submitted = [];
  let failSecond = true, endpointUnavailable = false;
  page.__crmSales.stages = {
    collect: async (id, body, key) => { submitted.push({ id, body, key, kind:'new' }); return {stageStatus:'PENDING_CONFIRMATION',declarationId:'111'}; },
    declarationResult: async () => ({state:'NOT_REGISTERED'}),
    resubmitCollectionDeclaration: async (id, original, body, key) => {
      submitted.push({id,original,body,key,kind:'replacement'});
      if(original===second&&failSecond){failSecond=false;throw {code:-1};}
      if(endpointUnavailable)throw {code:500,statusCode:404};
      return { stageStatus:'PENDING_CONFIRMATION', declarationId:'111' };
    }
  };
  page.loadPlatformContract = () => {};
  page.platCollectInput({currentTarget:{dataset:{key:'accountName'}},detail:{value:' 公司备用金 '}});
  await page.platCollectSubmit();
  tap(first);
  await page.platCollectSubmit();
  tap(second);
  page.platCollectInput({currentTarget:{dataset:{key:'accountName'}},detail:{value:' 公司备用金 '}});
  await page.platCollectSubmit();
  assert.equal(submitted.length,3);
  assert.equal(submitted[0].id,stageId);
  assert.equal(submitted[0].original,second);
  assert.equal(submitted[1].original,first);
  assert.equal(submitted[2].original,second);
  assert.equal(submitted[0].key,submitted[2].key);
  assert.notEqual(submitted[0].key,submitted[1].key);
  assert.equal(submitted[2].body.accountName,'公司备用金');
  assert.equal(submitted[2].body.method,'cash');
  assert.equal(submitted[2].body.amountCents,5000);
  tap(second,'102');
  assert.equal(page.data.modal,'');
  assert.match(page.data.contractError,/已变动/);
  await page.platCollectSubmit();
  assert.equal(submitted.length,3);

  tap(undefined);
  assert.equal(page.data.collectReplacementId,'');
  assert.equal(page.data.collectForm.accountName,'');
  assert.equal(page.data.collectForm.method,'bank');
  page.platCollectInput({currentTarget:{dataset:{key:'transactionNo'}},detail:{value:'BANK-001'}});
  await page.platCollectSubmit();
  assert.equal(submitted[3].kind,'new');
  assert.equal(submitted[3].original,undefined);
  endpointUnavailable = true;
  tap(first);
  await page.platCollectSubmit();
  assert.equal(submitted.length,5,'接口未部署不能回落为新申报');
  assert.equal(submitted[4].kind,'replacement');
  assert.match(page.data.error,/暂无法按原单重新申报/);
});

function cashPage(storage, stages, notices = [], post = {}) {
  const h = harness({storage, notices});
  const page = h.page;
  const stageId = '900719925474099333';
  const row = CRM.contractRow({contract:{id:'9',status:'SIGNED'},
    stages:[{stageId,stage:'SIGN_AFTER',amountCents:20000,balanceCents:20000}]});
  Object.assign(page.__post,post);
  page.__postKey = page.__post.postId;
  page.setData({canCollect:true,salesContracts:[row]});
  page.loadPlatformContract = () => {};
  page.__crmSales.stages = stages;
  const open = () => page.platCollect({currentTarget:{dataset:{stageId}}});
  const input = value => {
    page.platCollectPick({detail:{value:1}});
    page.platCollectInput({currentTarget:{dataset:{key:'amount'}},detail:{value}});
  };
  open();
  return {...h,open,input,stageId};
}

for (const error of [{code:504},{code:408},{code:400,statusCode:502},{code:-1},{},null]) {
  test('cash lost reply '+JSON.stringify(error)+': on restart look up the original, no second write; same amount can be a new payment', async () => {
    const storage = new Map(), calls = [], notices = [];
    const api = {
      async collect(id,body,key) {
        calls.push(['post',id,key,body.amountCents]);
        if (calls.length===1) { if (error===null) return {}; throw error; }
        return {stageStatus:'PENDING_CONFIRMATION',declarationId:'125'};
      },
      async declarationResult(id,key) { calls.push(['get',id,key]); return {state:'PENDING',declarationId:'124'}; }
    };
    const first = cashPage(storage,api,notices);
    first.input('100');
    await first.page.platCollectSubmit();
    first.page.onUnload();
    const second = cashPage(storage,api,notices);
    second.input('100');
    await second.page.platCollectSubmit();
    assert.deepEqual(calls.map(c=>c[0]),['post','get']);
    assert.equal(calls[1][1],first.stageId);
    assert.equal(calls[1][2],calls[0][2]);
    assert.match(notices.at(-1),/待财务核实/);
    assert.equal(storage.size,0);
    second.open();
    second.input('100');
    await second.page.platCollectSubmit();
    assert.deepEqual(calls.map(c=>c[0]),['post','get','post']);
    assert.equal(calls[2][3],10000);
    assert.notEqual(calls[2][2],calls[0][2]);
  });
}

test('cash retry keeps exact body, ignores edits, fails closed on unknown lookup and only retries after NOT_REGISTERED', async () => {
  const storage = new Map(), writes = [], reads = [];
  const api = {
    async collect(stage,body,key) {
      writes.push({stage,body:JSON.stringify(body),key});
      if (writes.length===1) throw {statusCode:504};
      return {stageStatus:'PENDING_CONFIRMATION',declarationId:'900719925474099399'};
    },
    async declarationResult(stage,key) {
      reads.push(key);
      if (reads.length===1) throw {code:504};
      if (reads.length===2) return {state:'NOT_REGISTERED',declarationId:'122'};
      return {state:'NOT_REGISTERED'};
    }
  };
  const h = cashPage(storage,api);
  h.input('100');
  await h.page.platCollectSubmit();
  h.input('150');
  await h.page.platCollectSubmit();
  assert.equal(writes.length,1);
  const resumed = cashPage(storage,api);
  assert.equal(Number(resumed.page.data.collectForm.amount),100);
  assert.equal(resumed.page.data.collectForm.method,'cash');
  await resumed.page.platCollectSubmit();
  assert.equal(writes.length,1);
  await resumed.page.platCollectSubmit();
  assert.deepEqual(reads,[writes[0].key,writes[0].key,writes[0].key]);
  assert.deepEqual(writes,[writes[0],writes[0]]);
  assert.equal(storage.size,0);
});

test('sales recovery cannot cross tenant, company, user, post or stale lookup response', async () => {
  const storage = new Map(), query = deferred(), writes = [];
  const api = {
    async collect(id,body,key) { writes.push(key); throw {code:408}; },
    declarationResult: () => query.promise
  };
  const h = cashPage(storage,api); h.input('100');
  await h.page.platCollectSubmit();
  for (const change of [{orgId:'other'},{userId:'other'},{postId:'other'}]) {
    const peer = cashPage(storage,api,[],change);
    assert.equal(peer.page.data.collectForm.method,'bank');
    assert.equal(Number(peer.page.data.collectForm.amount),200);
  }
  const old = h.page.platCollectSubmit();
  h.switchPost();
  query.resolve({state:'NOT_REGISTERED'});
  await old;
  assert.equal(writes.length,1);
  assert.equal(storage.size,1);
});

test('sales claim persistence failure does not issue an unrecoverable cash request', async () => {
  const storage = new Map(), writes = [];
  storage.set = () => { throw Error('full'); };
  const h = cashPage(storage,{collect: async () => writes.push(1)});
  h.input('100');
  await h.page.platCollectSubmit();
  assert.equal(writes.length,0);
  assert.match(h.page.data.error,/保存/);
});

test('sales recovery route does not use the finance registration-result reader', async () => {
  const calls = [], mod = {exports:{}};
  vm.runInNewContext(fs.readFileSync(path.join(ROOT,'miniprogram/api/franchise/sales.js'),'utf8'),{
    module:mod, require:()=>({get:(...args)=>calls.push(args),post:(...args)=>calls.push(args)})
  });
  const stages = mod.exports.stages;
  await stages.collect('123',{},'original');
  assert.equal(calls[0][3]?.includeHttpStatus,true);
  await stages.declarationResult('123','original');
  assert.equal(calls[1][0],'/franchise/sales/stages/123/collection-declarations/registration-result');
  assert.equal(calls[1][1].key,'original');
});

test('background return during a cash POST does not invalidate its callback or unlock a second write', async () => {
  const storage = new Map(), post = deferred(), calls = [];
  const h = cashPage(storage,{collect: (id,body,key) => { calls.push(key); return post.promise; }});
  h.page.data.view='contract';
  h.page.loadPlatformContract = function () { this.__loadGen++; };
  h.input('100');
  const first = h.page.platCollectSubmit();
  h.page.onHide();
  h.page.onShow();
  await h.page.platCollectSubmit();
  post.reject({code:408});
  await first;
  assert.equal(calls.length,1);
  assert.equal(h.page.data.busy,false);
  assert.equal(h.page.data.collectPending,true);
  assert.equal(storage.size,1);
});

test('cash lookup rejects a mismatched receipt and a new tenant cannot resume it', async () => {
  const storage = new Map(), writes = [];
  const api = {
    collect: async (id,body,key) => { writes.push(key); throw {code:504}; },
    declarationResult: async () => ({state:'NOT_REGISTERED',receiptId:'999'})
  };
  const h = cashPage(storage,api);
  h.input('100');
  await h.page.platCollectSubmit();
  await h.page.platCollectSubmit();
  assert.equal(writes.length,1);
  h.page.__http.tenantId=()=> 'other';
  h.open();
  assert.equal(h.page.data.collectForm.method,'bank');
  assert.equal(h.page.data.collectPending,false);
});

test('sales explicit server rejection permits corrected data with a new key, unknown codes do not', async () => {
  const storage = new Map(), writes = [];
  const h = cashPage(storage,{collect: async (id,body,key) => {
    writes.push(key);
    if (writes.length===1) throw {code:1113000009};
    throw {code:1987654321};
  }});
  h.input('100');
  await h.page.platCollectSubmit();
  assert.equal(storage.size,0);
  assert.equal(h.page.data.collectPending,false);
  h.input('80');
  await h.page.platCollectSubmit();
  assert.equal(writes.length,2);
  assert.notEqual(writes[0],writes[1]);
  assert.equal(storage.size,1);
});

test('sales exact resubmission uses its own route with decimal string IDs and no fallback to legacy collection', async () => {
  const source = fs.readFileSync(path.join(ROOT,'miniprogram/api/franchise/sales.js'),'utf8');
  const calls = [], mod = {exports:{}};
  vm.runInNewContext(source,{
    module:mod, require(id) {
      if(id==='../http')return {post:async(...args)=>{calls.push(args);throw {code:404};}};
      throw Error('unexpected dependency '+id);
    }
  },{filename:'miniprogram/api/franchise/sales.js'});
  const stageId='9007199254740993',original='9007199254740997',body={amountCents:5000,method:'cash'};
  await assert.rejects(mod.exports.stages.resubmitCollectionDeclaration(stageId,original,body,'exact-retry'),{code:404});
  assert.equal(calls.length,1);
  assert.equal(calls[0][0],'/franchise/sales/stages/'+stageId+'/collection-declarations/'+original+'/resubmit');
  assert.equal(calls[0][1],body);
  assert.equal(calls[0][2]['Idempotency-Key'],'exact-retry');
  assert.equal(calls[0][3].includeHttpStatus,true);
});

function harness(options = {}) {
  const platformCrm = options.platformCrm || CRM;
  const navigations = [];
  const definition = loadPage(platformCrm, navigations, options.storage, options.notices);
  let sessionGeneration = 1;
  const detailCalls = [];
  const requirementListCalls = [];
  const requirementCreates = [];
  const quoteCreates = [];
  const contractCreates = [];
  const detailResponse = options.detailResponse || Promise.resolve({
    customer: {
      id: 'customer-9', name: '王先生', phone: '13800138000', city: '武汉市',
      summary: '两层自住', status: 'FOLLOWING', ownerUserId: '145', revision: 3
    },
    follows: [],
    schemes: [{ id: 'scheme-1', kind: 'PLAN', version: 1, width: 12, depth: 15, floors: 2 }]
  });
  const page = {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch) {
      for (const [key, value] of Object.entries(patch)) {
        const parts = key.split('.');
        let target = this.data;
        while (parts.length > 1) {
          const part = parts.shift();
          target = target[part] || (target[part] = {});
        }
        target[parts[0]] = value;
      }
    }
  };
  const http = {
    token: () => 'token', tenantId: () => '1', base: () => 'https://isolated.test',
    sessionGeneration: () => sessionGeneration,
    clearSession() { sessionGeneration += 1; }
  };
  const sales = {
    requirements: {
      list() {
        requirementListCalls.push('list');
        if (typeof options.requirementsResponse === 'function') return options.requirementsResponse();
        return options.requirementsResponse || Promise.resolve(options.requirements || []);
      },
      create(body) { requirementCreates.push(body); return Promise.resolve({ version: 1 }); }
    },
    quotes: {
      list: () => Promise.resolve([]),
      create(body) { quoteCreates.push(body); return Promise.resolve({}); }
    },
    contracts: {
      list: () => Promise.resolve(options.contracts || []),
      create(body) { contractCreates.push(body); return Promise.resolve({}); }
    },
    deliveries: { get: id => typeof options.deliveryGet === 'function' ? options.deliveryGet(id) : Promise.resolve(options.delivery || {}) }
  };
  Object.assign(page, {
    id: 'customer-9',
    __post: { postId: 'post-1', orgId:'store-1', userId:'user-1', orgType:'store', roleCode: 'sales' },
    __postKey: 'post-1',
    __pageSession: sessionGeneration,
    platformSession() { return this.__post; },
    __http: http,
    __pf: platformCrm,
    __crmSales: sales,
    __crmApi: {
      leads: { capture: () => Promise.resolve(options.leadCapture || { result: 'CREATED', customerId: 'customer-9' }) },
      customers: {
        page: async () => ({list:[],total:0}),
        get(id) {
          detailCalls.push(id);
          if (typeof options.customerGet === 'function') return options.customerGet(id);
          return typeof detailResponse === 'function' ? detailResponse() : detailResponse;
        }
      }
    }
  });
  return {
    page, detailCalls, requirementListCalls, requirementCreates, quoteCreates, contractCreates, navigations,
    currentSessionGeneration: () => sessionGeneration,
    switchPost() { sessionGeneration += 1; page.__postKey = 'post-2'; page.__post = { postId: 'post-2', roleCode: 'sales' }; }
  };
}

for (const view of ['requirement', 'budget', 'contract']) {
  test(view + ' loads the real CRM customer context before rendering the trade page', async () => {
    const h = harness({ requirements: view === 'budget' ? [{ width: 12, depth: 15, floors: 2 }] : [] });
    if (view === 'requirement') h.page.prepareRequirement();
    if (view === 'budget') h.page.loadPlatformBudget();
    if (view === 'contract') h.page.loadPlatformContract();
    await flush(); await flush();
    assert.deepEqual(h.detailCalls, ['customer-9']);
    assert.equal(h.page.data.customer.id, 'customer-9');
    assert.equal(h.page.data.customer.name, '王先生');
    assert.equal(h.page.data.customerInitial, '王');
    assert.equal(h.page.data.platformStatus, 'ready');
  });
}

test('customer detail initializes saleWrite and refreshes it after a role switch', async () => {
  const h = harness();
  h.page.loadPlatformDetail('customer');
  await flush(); await flush();
  assert.equal(h.page.data.saleWrite, true);

  h.page.__post = { postId: 'post-owner', roleCode: 'owner' };
  h.page.__postKey = 'post-owner';
  h.page.loadPlatformDetail('customer');
  await flush(); await flush();
  assert.equal(h.page.data.saleWrite, false);
});

for (const view of ['progress', 'delivery']) {
  test(view + ' fresh deep link loads the real CRM customer context', async () => {
    const h = harness();
    if (view === 'progress') h.page.loadPlatformProgress();
    else h.page.loadPlatformDelivery();
    await flush(); await flush();
    assert.deepEqual(h.detailCalls, ['customer-9']);
    assert.equal(h.page.data.customer.id, 'customer-9');
    assert.equal(h.page.data.customer.name, '王先生');
    assert.equal(h.page.data.platformStatus, 'ready');
  });

  test(view + ' customer failure is visible and never fabricates context', async () => {
    const h = harness({ customerGet: () => Promise.reject({ message: '客户资料加载失败' }) });
    if (view === 'progress') h.page.loadPlatformProgress();
    else h.page.loadPlatformDelivery();
    await flush(); await flush();
    assert.equal(h.page.data.customer, null);
    assert.equal(h.page.data.platformStatus, 'degraded');
    assert.match(h.page.data.error, /客户/);
  });

  test(view + ' ignores customer context arriving after a post switch', async () => {
    const pending = deferred();
    const h = harness({ customerGet: () => pending.promise });
    if (view === 'progress') h.page.loadPlatformProgress();
    else h.page.loadPlatformDelivery();
    h.switchPost();
    pending.resolve({ customer: { id: 'customer-9', name: '旧岗位客户', status: 'FOLLOWING' }, follows: [], schemes: [] });
    await flush(); await flush();
    assert.deepEqual(h.detailCalls, ['customer-9']);
    assert.equal(h.page.data.customer, null);
  });
}

test('customer context failure is visible and never injects a placeholder customer', async () => {
  const h = harness({ detailResponse: () => Promise.reject({ code: 1110000001, message: '客户不存在或无权访问' }) });
  h.page.prepareRequirement();
  await flush(); await flush();
  assert.equal(h.page.data.customer, null);
  assert.equal(h.page.data.platformStatus, 'degraded');
  assert.match(h.page.data.error, /客户/);
});

test('customer detail arriving after a post switch cannot refill the page', async () => {
  const pending = deferred();
  const h = harness({ detailResponse: pending.promise });
  h.page.loadPlatformBudget();
  h.switchPost();
  pending.resolve({ customer: { id: 'customer-9', name: '旧岗位客户', status: 'REGISTERED' }, follows: [], schemes: [] });
  await flush(); await flush();
  assert.equal(h.page.data.customer, null);
});

test('late customer success preserves an earlier requirement loading error', async () => {
  const pending = deferred();
  const h = harness({
    detailResponse: pending.promise,
    requirementsResponse: () => Promise.reject({ message: '需求接口不可用' })
  });
  h.page.prepareRequirement();
  await flush(); await flush();
  assert.match(h.page.data.error, /需求加载失败/);

  pending.resolve({ customer: { id: 'customer-9', name: '王先生', status: 'FOLLOWING' }, follows: [], schemes: [] });
  await flush(); await flush();
  assert.equal(h.page.data.customer.name, '王先生');
  assert.match(h.page.data.error, /需求加载失败/);
});

for (const view of ['requirement', 'budget']) {
  test(view + ' does not overwrite user edits when the latest requirement arrives late', async () => {
    const pending = deferred();
    const h = harness({ requirementsResponse: pending.promise });
    if (view === 'requirement') h.page.prepareRequirement();
    else h.page.loadPlatformBudget();
    await flush();
    h.page.input({ currentTarget: { dataset: { key: 'width' } }, detail: { value: '18' } });
    pending.resolve([{ width: 12, depth: 15, floors: 2, style: '新中式' }]);
    await flush(); await flush();
    assert.equal(h.page.data.form.width, '18');
  });
}

test('requirement loading and failure block writes until an explicit retry succeeds', async () => {
  const first = deferred();
  let calls = 0;
  const h = harness({ requirementsResponse: () => ++calls === 1 ? first.promise : Promise.resolve([]) });
  h.page.prepareRequirement();
  await flush();
  assert.equal(h.page.data.requirementsStatus, 'loading');
  h.page.data.form = { width: '12', depth: '15', floors: '2', style: '现代简约', prompt: '', note: '' };
  h.page.platformSubmitRequirement();
  h.page.data.form = { width: '12', depth: '15', floors: '2', footprint: '180', area: '360', roofArea: '198', budgetChecked: true };
  h.page.platformSubmitQuote();
  h.page.data.contractForm = { total: '100', signAfter: '100', baseDone: '0', capDone: '0', signedDate: '' };
  h.page.platformSubmitContract();
  assert.equal(h.requirementCreates.length, 0);
  assert.equal(h.quoteCreates.length, 0);
  assert.equal(h.contractCreates.length, 0);
  assert.match(h.page.data.error, /加载/);

  first.reject({ message: '需求接口不可用' });
  await flush(); await flush();
  assert.equal(h.page.data.requirementsStatus, 'error');
  h.page.platformSubmitRequirement();
  h.page.platformSubmitQuote();
  h.page.platformSubmitContract();
  assert.equal(h.requirementCreates.length, 0);
  assert.equal(h.quoteCreates.length, 0);
  assert.equal(h.contractCreates.length, 0);
  assert.match(h.page.data.error, /重试/);

  h.page.retryRequirements();
  await flush(); await flush();
  assert.equal(h.page.data.requirementsStatus, 'ready');
  assert.equal(calls, 2);
});

test('owner deep links neither load trade APIs nor submit requirement, quote, or contract writes', async () => {
  const h = harness();
  h.page.__post = { postId: 'post-owner', roleCode: 'owner' };
  h.page.__postKey = 'post-owner';
  h.page.prepareRequirement();
  await flush(); await flush();
  assert.equal(h.page.data.saleWrite, false);
  assert.equal(h.page.data.requirementsStatus, 'blocked');
  assert.equal(h.requirementListCalls.length, 0);

  h.page.data.form = { width: '12', depth: '15', floors: '2', footprint: '180', area: '360', roofArea: '198', style: '现代简约', prompt: '', note: '', budgetChecked: true };
  h.page.platformSubmitRequirement();
  h.page.platformSubmitQuote();
  h.page.data.contractForm = { total: '100', signAfter: '100', baseDone: '0', capDone: '0', signedDate: '' };
  h.page.platformSubmitContract();
  assert.equal(h.requirementCreates.length, 0);
  assert.equal(h.quoteCreates.length, 0);
  assert.equal(h.contractCreates.length, 0);
  assert.match(h.page.data.error + h.page.data.contractError, /权限/);
});

test('a LINKED customer probe arriving after a post switch cannot navigate', async () => {
  const pending = deferred();
  const h = harness({
    leadCapture: { result: 'LINKED', customerId: 'linked-8' },
    customerGet: id => id === 'linked-8' ? pending.promise : Promise.resolve({ customer: { id }, follows: [], schemes: [] })
  });
  const navigations = [];
  h.page.openView = (...args) => navigations.push(args);
  h.page.data.form = { name: '王先生', phone: '13800138000', source: '到店咨询', summary: '两层自住', province:'湖北省',city:'武汉市',district:'江岸区',town:'大智街道',village:'保成社区',regionCode:'420102002003' };
  h.page.platformSubmitRegister();
  await flush();
  h.switchPost();
  pending.resolve({ customer: { id: 'linked-8' }, follows: [], schemes: [] });
  await flush(); await flush();
  assert.equal(navigations.length, 0);
});

test('a current-session 401 from the LINKED customer probe clears the session and never navigates', async () => {
  const h = harness({
    leadCapture: { result: 'LINKED', customerId: 'linked-8' },
    customerGet: () => Promise.reject({ code: 401 })
  });
  const navigations = [];
  h.page.openView = (...args) => navigations.push(args);
  h.page.data.form = { name: '王先生', phone: '13800138000', source: '到店咨询', summary: '两层自住', province:'湖北省',city:'武汉市',district:'江岸区',town:'大智街道',village:'保成社区',regionCode:'420102002003' };
  h.page.platformSubmitRegister();
  await flush(); await flush();
  assert.equal(h.currentSessionGeneration(), 2);
  assert.equal(h.page.data.platformStatus, 'degraded');
  assert.equal(navigations.length, 0);
});

test('trade views expose loading, retry, and saleWrite button gates', () => {
  const wxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/workflow/index.wxml'), 'utf8');
  assert.match(wxml, /requirementsStatus==='loading'/);
  assert.match(wxml, /bindtap="retryRequirements"/);
  assert.match(wxml, /wx:if="\{\{saleWrite\}\}"[^>]*bindtap="submit">登记需求/);
  assert.match(wxml, /wx:if="\{\{saleWrite\}\}"[^>]*bindtap="submit">开始测算/);
  assert.match(wxml, /saleWrite&&requirementsStatus==='ready'&&!contractsHasActive/);
  assert.match(wxml, /bindtap="openContractForm">新建合同/);
  assert.doesNotMatch(wxml, /contractForm\.(signAfter|baseDone|capDone)/, '固定三期表单由独立付款计划页面替代');
});

test('real contract stages map and render without shadowing the tone WXS module', async () => {
  const contract = {
    contract: { id: 'contract-1', customerId: 'customer-9', totalCents: 48492000, status: 'SIGNED', revision: 2 },
    stages: [
      { stageId: 'stage-1', stage: 'SIGN_AFTER', label: '签约后', amountCents: 48492000, collectedCents: 0, balanceCents: 48492000, status: 'PENDING' },
      { stageId: 'stage-2', stage: 'BASE_DONE', label: '基础完成后', amountCents: 0, collectedCents: 0, balanceCents: 0, status: 'PENDING' },
      { stageId: 'stage-3', stage: 'CAP_DONE', label: '封顶后', amountCents: 0, collectedCents: 0, balanceCents: 0, status: 'PENDING' }
    ]
  };
  const h = harness({ contracts: [contract] });
  h.page.loadPlatformContract();
  await flush(); await flush();
  assert.equal(h.page.data.salesContracts[0].totalText, '484920.00');
  assert.deepEqual(
    h.page.data.salesContracts[0].stages.map(row => [row.stageText, row.statusText, row.amountText]),
    [['签约后', '待回款', '484920.00'], ['基础完成后', '待回款', '0.00'], ['封顶后', '待回款', '0.00']]
  );

  const wxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/workflow/index.wxml'), 'utf8');
  assert.doesNotMatch(wxml, /wx:for-item="st"/);
  assert.match(wxml, /wx:for-item="stageRow"[\s\S]{0,300}\{\{stageRow\.stageText\}\}/);
});

test('budget never derives roof area from the requirement width', async () => {
  const h = harness({ requirements: [{ width: 12, depth: 15, floors: 2 }] });
  h.page.loadPlatformBudget();
  await flush(); await flush();
  assert.equal(h.page.data.form.roofArea, '');
  assert.equal(h.page.data.form.budgetChecked, false);

  const entered = harness({ requirements: [{ width: 12, depth: 15, floors: 2 }] });
  entered.page.data.form = { roofArea: '220', budgetChecked: true };
  entered.page.loadPlatformBudget();
  await flush(); await flush();
  assert.equal(entered.page.data.form.roofArea, '220');
  assert.equal(entered.page.data.form.budgetChecked, true);
});

test('quote requires footprint and building area before compilation or API write', () => {
  let compiled = 0;
  const platformCrm = Object.assign({}, CRM, { compileQuoteItems() { compiled += 1; return { items: {} }; } });
  const h = harness({ platformCrm });
  h.page.data.requirementsStatus = 'ready';
  h.page.data.form = {
    width: '12', depth: '15', floors: '2', footprint: '', area: '', roofArea: '198',
    foundation: '独立基础', structure: '框架结构', roof: '坡屋顶', budgetChecked: true
  };
  h.page.platformSubmitQuote();
  assert.match(h.page.data.error, /占地面积/);
  assert.equal(compiled, 0);
  assert.equal(h.quoteCreates.length, 0);

  h.page.data.form.footprint = '180';
  h.page.platformSubmitQuote();
  assert.match(h.page.data.error, /建筑面积/);
  assert.equal(compiled, 0);
  assert.equal(h.quoteCreates.length, 0);
});

test('new contract routes without choosing an estimate; only the explicit quote action supplies its ID', () => {
  const h = harness(), page = h.page;
  page.setData({ view: 'contract', requirementsStatus: 'ready', salesQuotes: [
    { id: '22', totalText: '520000.00', date: '2026-11-25' },
    { id: '21', totalText: '480000.00', date: '2026-11-24' }
  ] });
  page.openContractForm();
  assert.equal(h.navigations.at(-1), '/pages/workflow/payment-plan/index?customerId=customer-9&mode=sign');
  assert.equal(page.data.contractForm, undefined, '金额仅在独立付款编辑器录入，入口不创建默认表单');
  assert.equal(h.contractCreates.length, 0);
  page.useContractQuote({ currentTarget: { dataset: { quoteId: '21' } } });
  assert.equal(h.navigations.at(-1), '/pages/workflow/payment-plan/index?customerId=customer-9&quoteId=21&mode=sign');
  assert.equal(h.navigations.length, 2);
  page.useContractQuote({ currentTarget: { dataset: { quoteId: 'unknown' } } });
  assert.equal(h.navigations.length, 2); assert.equal(h.contractCreates.length, 0);
  for (const blocked of [{ busy: true }, { contractsHasActive: true }]) {
    page.setData({ busy: false, contractsHasActive: false, ...blocked });
    page.openContractForm(); page.useContractQuote({ currentTarget: { dataset: { quoteId: '21' } } });
    assert.equal(h.navigations.length, 2);
  }
});

test('a contract with no quote opens the same editor for explicit manual totals and installments', () => {
  const h = harness(), page = h.page;
  page.setData({ view: 'contract', requirementsStatus: 'ready', salesQuotes: [] });
  page.openContractForm();
  assert.equal(h.navigations.at(-1), '/pages/workflow/payment-plan/index?customerId=customer-9&mode=sign');
  assert.equal(h.contractCreates.length, 0);
  // The editor behavior and exact manual payload are exercised by verify-payment-plan-page.cjs.
});


test('legacy delivery and progress display only historical facts and keep the original customer route', async () => {
  const {render}=require('./role-page-runtime.cjs');
  const delivered=Date.parse('2026-11-20T01:00:00Z');
  const h=harness({contracts:[{contract:{id:'contract-original',status:'SIGNED'},stages:[]}],
    delivery:{id:'delivery-original',contractId:'contract-original',designDeliveredAt:delivered,designConfirmedAt:delivered}});
  h.page.loadPlatformDelivery();
  await flush();await flush();
  assert.equal(h.page.data.title,'历史交付记录');
  assert.equal(h.page.data.delivery.nodes.filter(row=>row.done).length,2);
  assert.equal(h.page.data.delivery.nodes[2].at,null);
  assert.equal(typeof h.page.platformCreateDelivery,'undefined');
  assert.equal(typeof h.page.platformAdvanceDelivery,'undefined');
  const file=path.join(ROOT,'miniprogram/pages/workflow/index.wxml');
  const snapshot=()=>JSON.stringify(render(file,h.page.data),(key,value)=>key==='parent'?undefined:value);
  const historical=snapshot();
  assert.ok(historical.includes('历史交付记录（只读）'));
  assert.ok(historical.includes('11-20 09:00'));
  for(const retired of ['platformCreateDelivery','platformAdvanceDelivery','登记即事实','登记施工交付'])assert.ok(!historical.includes(retired),retired);
  h.page.openCustomerFlow();
  assert.deepEqual(h.navigations,['/pages/customer-flow/index?customerId=customer-9']);
  h.page.loadPlatformProgress();
  await flush();await flush();
  assert.ok(snapshot().includes('施工进度与交付以原工程记录为准'));
  assert.ok(!snapshot().includes('交付已完成'));
});

test('an explicit old contract link reads that original history and cannot fall through to another signed contract',async()=>{
  const calls=[];
  const h=harness({contracts:[{contract:{id:'new-contract',status:'SIGNED'},stages:[]},{contract:{id:'old-contract',status:'VOIDED'},stages:[]}],
    deliveryGet:id=>{calls.push(id);return Promise.resolve({id:'old-delivery',contractId:id});}});
  h.page.homeContract='old-contract';
  h.page.loadPlatformDelivery();await flush();await flush();
  assert.deepEqual(calls,['old-contract']);
  assert.equal(h.page.data.signedContractId,'old-contract');
  h.page.homeContract='not-this-customer';
  h.page.loadPlatformDelivery();await flush();await flush();
  assert.deepEqual(calls,['old-contract']);
  assert.equal(h.page.data.noSignedContract,true);
  assert.equal(h.page.data.delivery,null);
});

test('pending declaration prevents the sales contract void dialog and stale server refusals remain actionable', () => {
  const file = path.join(ROOT,'miniprogram/pages/workflow/index.js');
  const modals = [];
  let page;
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{
    Page: value => { page = value; },
    require: require('node:module').createRequire(file),
    wx: {showModal: config => modals.push(config)}
  });
  page.setData = patch => Object.assign(page.data,patch);
  const card = CRM.contractRow({contract:{id:'11',status:'SIGNED',revision:7},declarations:[
    {id:'333',status:'PENDING',stage_id:'101',amount_cents:10000,method:'cash'}]});
  page.setData({salesContracts:[card]});
  page.platformContractVoid({currentTarget:{dataset:{id:'11'}}});
  assert.equal(modals.length,0);
  assert.match(page.data.contractError,/请财务核对原单/);
  card.declarations[0].status='RETURNED';
  page.platformContractVoid({currentTarget:{dataset:{id:'11'}}});
  assert.equal(modals.length,1);
  assert.match(CRM.errorMessageSales({code:1113000013}),/请财务核对原单/);
});
