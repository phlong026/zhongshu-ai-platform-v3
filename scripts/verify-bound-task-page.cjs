const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../miniprogram/utils/platform-performance');
let page;
global.Page = config => { page = config; };
require('../miniprogram/pages/admin/tasks/index');
const video = { id:'auto:verifiedVideoPublications', label:'已核视频发布', unit:'条', department:'business' };
function fixture() {
  return { ...page, manageTasks: () => true, data: { ...page.data, period:'2026-11', rows:[], catalog:[video],
    types:[...P.TYPES, video], staff:[{id:'1',dept:'business'}], form:{type:'manual',title:'乡墅宣传'} },
    setData(patch) { for(const [key,value] of Object.entries(patch)) {
      if (key.startsWith('form.')) this.data.form[key.slice(5)] = value;
      else this.data[key] = value;
    }} };
}
test('真实任务页选择受控来源，编辑自定义标题不解除绑定', () => {
  const view = fixture();
  view.selectSource({detail:{value:'1'}});
  view.inputTask({detail:{value:'项目推广短视频'}});
  assert.equal(view.data.form.type, video.id);
  assert.equal(view.data.form.title, '项目推广短视频');
  assert.equal(view.data.types[view.data.typeIndex].unit,'条');
});
test('同一视频数据适配器区别全未知、部分待核和全已核', () => {
  const base = {type:video.id, unit:video.unit, sourceLabel:video.label, targetCents:300};
  assert.equal(P.taskView({...base, pendingCount:2,collected:null}).collectedText,'待核实 2条');
  assert.equal(P.taskView({...base, pendingCount:2,collected:100}).collectedText,'已核实 1条 · 待核实 2条');
  assert.equal(P.taskView({...base, pendingCount:0,collected:0}).collectedText,'0条');
});
