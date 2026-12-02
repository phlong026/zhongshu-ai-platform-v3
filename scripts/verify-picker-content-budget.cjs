const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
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
