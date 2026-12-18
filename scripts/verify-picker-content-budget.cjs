const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {render} = require('./role-page-runtime.cjs');
const root = path.join(__dirname, '../miniprogram/design-migration/pages/budget');

test('draft picker opens on the active draft even outside the first page and preserves the paging cursor', async () => {
  let page;
  const draft = id => ({draftId: String(id), name: '草稿' + id, version: 1, state: {optionIds: []}});
  const first = Array.from({length: 20}, (_, i) => draft(100 - i));
  const extra = draft(15);
  vm.runInNewContext(fs.readFileSync(path.join(root, 'quick.js'), 'utf8'), {
    require(id) {
      if (id.endsWith('/access')) return {protectedPage(config) { page = config; }};
      if (id.endsWith('/budget-draft')) return {id: String};
      if (id.endsWith('/api')) return {getBudgetDrafts: async cursor => {
        assert.equal(cursor, '81'); return [draft(70), extra];
      }};
      return {};
    }
  });
  Object.assign(page, {setData(patch) { Object.assign(this.data, patch); }, current: () => true,
    render() {}, loadCatalog() {}});
  page.applyRows(first, first.at(-1).draftId);
  page.acceptDraft(extra, false);
  assert.equal(page.data.draftNames[page.data.draftIndex], '草稿15 · 15');
  assert.equal(page.data.draftCursor, '81');
  await page.moreDrafts();
  assert.equal(page.data.draftNames[page.data.draftIndex], '草稿15 · 15');
  assert.equal(page.data.draftNames.filter(name => name === '草稿15 · 15').length, 1);
  assert.equal(page.data.draftCursor, null);
  let selected;
  page.openDraft = id => { selected = id; };
  page.switchDraft({detail: {value: page.data.draftIndex}});
  assert.equal(selected, '15');
  assert.match(fs.readFileSync(path.join(root, 'quick.wxml'), 'utf8'), /<picker[^>]*value="{{draftIndex}}"[^>]*bindchange="switchDraft"/);
});

for (const file of ['parameters', 'input']) {
  test(file + ' shares platform and personal budget regions and reports partial loading', async () => {
    const platform = [{code: 'CITY', name: '城区'}];
    const mine = [{code: 'MY_HOME', name: '自定义地区'}];
    let page, fail = false;
    const api = {getProject: async () => ({}), getBudgetInputs: async () => ({projectId: '1'}),
      getBudgetRegions: async () => platform, listMyRegions: async () => {
        if (fail) throw Error('暂不可用');
        return mine;
      }};
    const draftStore = {id: () => null, sessionScope: () => 'test', create: data => data, read: () => null, write() {}};
    vm.runInNewContext(fs.readFileSync(path.join(root, file + '.js'), 'utf8'), {
      require(id) {
        if (id.endsWith('/access')) return {protectedPage(config) { page = config; }};
        if (id.endsWith('/budget-draft')) return draftStore;
        if (id.endsWith('/api')) return api;
        if (id.endsWith('/budget-regions')) return require(path.join(root, id));
        return {};
      }
    });
    Object.assign(page, {_projectId: '1', _versionId: null, _sessionScope: 'test', renderDraft() {},
      setData(patch) { Object.assign(this.data, patch); }});
    for (fail of [false, true]) {
      page.load();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(page.data.error, '');
      assert.equal(page.data.regions[0].code, 'CITY');
      if (fail) assert.match(page.data.regionsError, /自定义地区.*重试/);
      else assert.equal(page.data.regions[1]?.code, 'MY_HOME');
    }
  });
}
test('independent budget shows when the saved region is unavailable and disables an empty list', () => {
  let page;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'quick.js'), 'utf8'), {
    require(id) {
      if (id.endsWith('/access')) return {protectedPage(config) { page = config; }};
      if (id.endsWith('/budget-draft')) return {values: () => ({regionCode:'OLD_REGION'})};
      return {};
    }
  });
  page.setData = patch => Object.assign(page.data, patch);
  page.data.draft = {state:{}};
  page.render();
  assert.match(page.data.regionName, /原地区已不可选/);
  assert.match(fs.readFileSync(path.join(root,'quick.wxml'),'utf8'), /bindchange="region" disabled="{{[^"]*!regions.length/);
});

function quickBudgetFixture({regionCode = 'CITY', failDrafts = false, failPlatform = false, failPersonal = false} = {}) {
  const calls = [], storage = new Map(), failures = {failDrafts,failPlatform,failPersonal};
  let page, scope = 'same-store-same-person', regionDelay, draftListDelay, createDelay;
  const globalData = {}, scopedCalls = [];
  let role='sales', generation=1;
  const entryScope=()=>JSON.stringify([scope,role,generation]);
  const draftId = '197', state = {inputOverrides:{regionCode,floorCount:2},optionIds:['31']};
  const draft = {draftId,name:'已保存的草稿',version:3,state};
  const api = {
    getBudgetDrafts:async () => {
      calls.push('list');
      if(draftListDelay) return draftListDelay;
      if(failures.emptyDraftList) return [];
      if(failures.failDrafts)throw Error('本人草稿列表暂不可用');
      return failures.badDraftList ? [{...draft,draftId:Number(draftId)}] : [draft];
    },
    getBudgetDraft:async id => {calls.push('draft:'+id);scopedCalls.push([scope,'draft',id]);return {...draft,draftId:id};},
    createBudgetDraft:async () => {calls.push('create');scopedCalls.push([scope,'create']);return createDelay || draft;},
    getBudgetRegions:async () => {calls.push('platform');if(regionDelay) return regionDelay;
      if(failures.failPlatform)throw Error('平台地区暂不可用');
      return failures.badPlatform ? [null] : [{code:'CITY',name:'城区'}];},
    listMyRegions:async () => {calls.push('personal');if(failures.failPersonal)throw Error('自定义地区暂不可用');
      return [{code:'MY_HOME',name:'我的城市'}];},
    getBudgetOptions:async code => {calls.push('catalog:'+code);return [];}
  };
  const drafts={id:v=>/^\d+$/.test(String(v))?String(v):null,sessionScope:()=>scope,values:d=>({...d.overrides})};
  vm.runInNewContext(fs.readFileSync(path.join(root,'quick.js'),'utf8'), {
    wx:{getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),removeStorageSync:k=>storage.delete(k)},
    require(id) {
      if(id.endsWith('/access')) return {protectedPage(definition){page=definition;}};
      if(id.endsWith('/api')) return api;
      if(id.endsWith('/budget-draft')) return drafts;
      if(id.endsWith('/context')) return {getApp:()=>({globalData})};
      if(id.endsWith('/page-navigation')) return {scope:entryScope};
      if(id.endsWith('/budget-free')) return async()=>calls.push('quote');
      if(id.endsWith('/budget-regions')) return require(path.join(root,id));
      if(id.endsWith('/budget-selection')) return {catalog:r=>r,reconcile:v=>v};
      if(id.endsWith('/budget-view')) return {errorText:e=>e.message};
      return {};
    }
  });
  page.setData = patch => Object.assign(page.data,patch);
  return {page,calls,scopedCalls,storage,failures,draftId,globalData,draft,entryScope,changeRole:()=>{role='sales-lead';},refreshSession:()=>{generation++;},
    changeScope:(next='new-account')=>{scope=next;},delayRegions:promise=>{regionDelay=promise;},
    delayDraftList:promise=>{draftListDelay=promise;},delayCreate:promise=>{createDelay=promise;}};
}

const quickTick = () => new Promise(resolve => setImmediate(resolve));
const flatten = rows => rows.flatMap(row=>[row,...flatten(row.children)]);
const quickNewButton = page => flatten(render(path.join(root,'quick.wxml'),{...page.data,accessReady:true}))
  .find(node=>node.tag==='button' && node.attrs.bindtap==='newDraft');


for (const [name,params,warning,region] of [
  ['自定义地区异常不挡平台地区', {failPersonal:true}, /自定义地区.*重试/, 'CITY'],
  ['平台地区异常不挡已核自定义地区', {failPlatform:true,regionCode:'MY_HOME'}, /平台地区.*重试/, 'MY_HOME']
]) {
  test(name + '，本人草稿正常恢复', async () => {
    const {page,draftId,calls} = quickBudgetFixture(params);
    await page.load(); await quickTick();
    assert.equal(page.data.draft?.draftId,draftId);
    assert.equal(page.data.error,'');
    assert.match(page.data.regionsError,warning);
    assert.deepEqual(Array.from(page.data.regions,r=>r.code),[region]);
    assert.equal(page.data.catalogReady,true);
    assert.equal(calls.filter(c=>c==='catalog:'+region).length,1);
    assert.equal(calls.includes('create'),false);
  });
}

test('选中地区暂时无法核实不删除原草稿或原配置；只重试地区后恢复', async () => {
  const {page,calls,storage,failures,draftId} = quickBudgetFixture({failPersonal:true,regionCode:'MY_HOME'});
  storage.set('zs_ind_budget_v1:same-store-same-person:'+draftId,
    {version:3,dirty:true,state:{inputOverrides:{regionCode:'MY_HOME',faceWidth:'12'},optionIds:['31']}});
  await page.load(); await quickTick();
  assert.equal(page.data.draft?.draftId,draftId);
  assert.equal(page.data.dirty,true);
  assert.equal(page.data.values.faceWidth,'12');
  assert.equal(page.data.values.regionCode,'MY_HOME');
  assert.match(page.data.regionName,/待核/);
  assert.deepEqual(Array.from(page.data.draft.state.optionIds),['31']);
  assert.equal(calls.some(c=>c.startsWith('catalog:')),false);
  assert.equal(page.data.catalogReady,false);
  await page.generate();
  assert.equal(calls.includes('quote'),false);
  failures.failPersonal=false;
  await page.loadRegions(); await quickTick();
  assert.equal(page.data.catalogReady,true);
  assert.equal(page.data.regionName,'我的城市');
  assert.equal(page.data.values.faceWidth,'12');
  assert.equal(page.data.dirty,true);
  assert.equal(calls.filter(c=>c==='list').length,1);
  assert.equal(calls.filter(c=>c==='draft:'+draftId).length,1);
  assert.deepEqual(calls.filter(c=>c.startsWith('catalog:')),['catalog:MY_HOME']);
});

test('草稿列表不可用时已知原草稿可直接恢复；无明确原单不自动新建', async () => {
  const known=quickBudgetFixture({failDrafts:true});
  known.page.onLoad({draftId:known.draftId}); await quickTick();
  assert.equal(known.page.data.draft?.draftId,known.draftId);
  assert.match(known.page.data.draftListError,/草稿列表/);
  assert.equal(known.page.data.catalogReady,true);
  const unknown=quickBudgetFixture({failDrafts:true});
  await unknown.page.load();await quickTick();
  assert.equal(unknown.page.data.draft,null);
  assert.equal(unknown.calls.includes('create'),false);
  assert.match(unknown.page.data.draftListError,/草稿列表/);
  assert.equal(quickNewButton(unknown.page),undefined);
  unknown.failures.failDrafts=false;
  await unknown.page.loadDraftList();await quickTick();
  assert.equal(unknown.page.data.draft?.draftId,unknown.draftId);
  assert.equal(unknown.page.data.draftListError,'');
});

test('先返回的本人草稿可继续编辑，换账号后的迟到地区响应不显示', async () => {
  const f=quickBudgetFixture();
  let resolveRegions;
  f.delayRegions(new Promise(r=>{resolveRegions=r;}));
  const flight=f.page.load(); await quickTick();
  assert.equal(f.page.data.draft?.draftId,f.draftId);
  assert.equal(f.page.data.loading,false);
  assert.equal(f.page.data.catalogReady,false);
  f.changeScope();
  resolveRegions([{code:'CITY',name:'旧账号地区'}]);
  await flight;await quickTick();
  assert.equal(f.page.data.regions.length,0);
  assert.equal(f.page.data.draft,null);
  assert.equal(f.calls.some(c=>c.startsWith('catalog:')),false);
});

test('地区刷新期间迟到的选择事件不替换原地区或清空原配置', async () => {
  const f=quickBudgetFixture();
  await f.page.load();await quickTick();
  let resolveRegions;
  f.delayRegions(new Promise(r=>{resolveRegions=r;}));
  const retry=f.page.loadRegions();
  assert.equal(f.page.data.regionsLoading,true);
  f.page.region({detail:{value:1}});
  assert.equal(f.page.data.values.regionCode,'CITY');
  assert.deepEqual(Array.from(f.page.data.draft.state.optionIds),['31']);
  resolveRegions([{code:'CITY',name:'城区'}]);
  await retry;await quickTick();
  assert.equal(f.page.data.values.regionCode,'CITY');
  assert.equal(f.calls.includes('catalog:MY_HOME'),false);
});

test('草稿列表结构不完整也不当空表，不新建，并让可用地区继续显示', async () => {
  const f=quickBudgetFixture();
  f.failures.badDraftList=true;
  await f.page.load();await quickTick();
  assert.equal(f.page.data.draft,null);
  assert.equal(f.calls.includes('create'),false);
  assert.match(f.page.data.draftListError,/草稿列表/);
  assert.deepEqual(Array.from(f.page.data.regions,r=>r.code),['CITY','MY_HOME']);
});

test('地区数据坏记录不隐藏本人草稿和另一来源，不能拿坏记录做测算', async () => {
  const f=quickBudgetFixture({regionCode:'MY_HOME'});
  f.failures.badPlatform=true;
  await f.page.load();await quickTick();
  assert.equal(f.page.data.draft?.draftId,f.draftId);
  assert.deepEqual(Array.from(f.page.data.regions,r=>r.code),['MY_HOME']);
  assert.match(f.page.data.regionsError,/地区配置不完整/);
  assert.equal(f.page.data.catalogReady,true);
});

test('案例进入保留同身份原参数；在首轮草稿回包前换岗位不得新建或带入旧户型', async () => {
  const caseEntry={title:'合成测试户型',values:{faceWidth:'15',regionCode:'CITY'}};
  const same=quickBudgetFixture();
  same.globalData.budgetCaseEntry={...caseEntry,sourceScope:same.entryScope()};
  same.page.onLoad({fromCase:'1',customerId:'41'}); await quickTick();
  assert.deepEqual(same.scopedCalls,[['same-store-same-person','create']]);
  assert.equal(same.page.data.values.faceWidth,'15');
  assert.match(same.page.data.notice,/已带入户型参数/);
  assert.equal(same.page._sourceCustomer,'41');
  assert.equal(same.globalData.budgetCaseEntry,null);
  const changed=quickBudgetFixture();
  let updateOldList;
  changed.delayDraftList(new Promise(r=>{updateOldList=r;}));
  changed.globalData.budgetCaseEntry={...caseEntry,sourceScope:changed.entryScope()};
  changed.page.onLoad({fromCase:'1',customerId:'41'}); await quickTick();
  changed.changeScope('new-org-same-account-another-role');
  changed.delayDraftList(null);
  changed.failures.emptyDraftList=true;
  changed.page.onShow(); await quickTick();
  updateOldList([changed.draft]); await quickTick();
  assert.deepEqual(changed.scopedCalls,[]);
  assert.equal(changed.page.data.draft,null);
  assert.equal(changed.page._sourceCustomer,'');
  assert.equal(changed.page._caseEntry,null);
  const create=quickNewButton(changed.page);
  assert.ok(create,'已核实为空时，真实页面需要可点击的新建入口');
  await changed.page[create.attrs.bindtap]();
  assert.deepEqual(changed.scopedCalls,[['new-org-same-account-another-role','create']]);
  assert.equal(changed.page.data.values.faceWidth,undefined);
  assert.doesNotMatch(changed.page.data.notice,/已带入户型参数/);
});

test('换组织后不拿旧 URL 草稿号请求新身份接口；返回旧身份也不复活入口意图', async () => {
  const f=quickBudgetFixture();
  let updateOldList;
  f.delayDraftList(new Promise(r=>{updateOldList=r;}));
  f.page.onLoad({draftId:'191',customerId:'41'}); await quickTick();
  f.changeScope('new-org-same-account');
  updateOldList([f.draft]); await quickTick();
  assert.equal(f.page.data.draft,null);
  f.delayDraftList(null);
  f.page.onShow(); await quickTick();
  assert.deepEqual(f.scopedCalls,[['new-org-same-account','draft','197']]);
  assert.equal(f.page.data.draft?.draftId,'197');
  assert.equal(f.page._requestedId,null);
  assert.equal(f.page._sourceCustomer,'');
  f.changeScope('same-store-same-person');
  f.page.onShow(); await quickTick();
  assert.deepEqual(f.scopedCalls,[['new-org-same-account','draft','197'],['same-store-same-person','draft','197']]);
});

test('旧身份已发出的建稿回包不能污染新身份的表单或缓存', async () => {
  const f=quickBudgetFixture();
  let updateOldCreate;
  f.delayCreate(new Promise(r=>{updateOldCreate=r;}));
  f.globalData.budgetCaseEntry={sourceScope:f.entryScope(),title:'合成迟到回包',values:{faceWidth:'19'}};
  f.page.onLoad({fromCase:'1'}); await quickTick();
  assert.deepEqual(f.scopedCalls,[['same-store-same-person','create']]);
  f.changeScope('new-account');
  f.page.onShow(); await quickTick();
  updateOldCreate({...f.draft,draftId:'196'}); await quickTick();
  assert.deepEqual(f.scopedCalls,[['same-store-same-person','create'],['new-account','draft','197']]);
  assert.equal(f.page.data.draft?.draftId,'197');
  assert.equal(f.page.data.values.faceWidth,undefined);
  assert.equal(Array.from(f.storage.keys()).some(key=>key.startsWith('zs_ind_budget_v1:new-account:196')),false);
});

test('同一个岗位编号内角色或登录会话改变，也不会重放预算 URL 意图', async () => {
  for(const change of ['changeRole','refreshSession']){
    const f=quickBudgetFixture();
    let updateOldList;
    f.delayDraftList(new Promise(r=>{updateOldList=r;}));
    f.page.onLoad({draftId:'191',customerId:'41'});await quickTick();
    f[change]();
    f.delayDraftList(null);
    f.page.onShow(); await quickTick();
    updateOldList([f.draft]);await quickTick();
    assert.deepEqual(f.scopedCalls,[['same-store-same-person','draft','197']],change);
    assert.equal(f.page._sourceCustomer,'');
    assert.equal(f.page._requestedId,null);
  }
});

test('从案例真实点击传出的带角色入口，目标页消费前换角色不会带入旧参数', async () => {
  const f=quickBudgetFixture();
  let detail, target;
  vm.runInNewContext(fs.readFileSync(path.join(root,'../library/detail.js'),'utf8'),{
    require(id) {
      if(id.endsWith('/access')) return {protectedPage(value){detail=value;}};
      if(id.endsWith('/context')) return {getApp:()=>({globalData:f.globalData})};
      if(id.endsWith('/page-navigation')) return {scope:f.entryScope};
      if(id.endsWith('/case-entry')) return {parameters:()=>({faceWidth:'16'})};
      return {};
    },
    wx:{navigateTo:({url})=>{target=url;}}
  });
  Object.assign(detail,{current:()=>true});
  detail.data.caseDetail={id:'331',title:'案例页导航测试'};
  detail.quickBudget();
  assert.equal(target,'/design-migration/pages/budget/quick?fromCase=1');
  assert.equal(f.globalData.budgetCaseEntry.sourceScope,f.entryScope());
  f.changeRole();
  f.page.onLoad({fromCase:'1'});await quickTick();
  assert.deepEqual(f.scopedCalls,[['same-store-same-person','draft','197']]);
  assert.equal(f.page.data.values.faceWidth,undefined);
  assert.equal(f.globalData.budgetCaseEntry,null);
});
