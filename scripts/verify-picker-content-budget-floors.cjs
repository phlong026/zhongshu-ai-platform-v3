const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function loadParametersPage() {
  let page;
  const source = fs.readFileSync(path.join(root, 'miniprogram/design-migration/pages/budget/parameters.js'), 'utf8');
  vm.runInNewContext(source, {
    require(id) {
      if (id.endsWith('/access')) return { protectedPage(config) { page = config; } };
      if (id.endsWith('/context')) return { getApp() {} };
      if (id.endsWith('/budget-draft')) return {};
      return {};
    }
  });
  return page;
}

test('预算参数页提供后端允许的 1 至 20 层并保持索引映射', () => {
  const page = loadParametersPage();

  assert.deepEqual(Array.from(page.data.floorNames), Array.from({ length: 20 }, (_, index) => `${index + 1}层`));
  assert.match(page.renderDraft.toString(), /Number\(values\.floorCount\) - 1/);
  assert.match(page.onFloorChange.toString(), /Number\(event\.detail\.value\) \+ 1/);
});

test('预算草稿接受 1 至 20 层，并用同一范围提示越界值', () => {
  global.wx = {};
  const draftStore = require('../miniprogram/design-migration/utils/budget-draft');
  const makeDraft = floorCount => ({
    imported: { regionCode: 'WUHAN', footprintArea: '100', floorCount, roofArea: '100' },
    importedSources: {},
    overrides: {}
  });
  const regions = [{ code: 'WUHAN' }];

  assert.equal(draftStore.validate(makeDraft(1), regions).valid, true);
  assert.equal(draftStore.validate(makeDraft(20), regions).valid, true);
  assert.equal(draftStore.validate(makeDraft(21), regions).errors.floorCount, '请选择1至20层');
});
