const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../miniprogram/utils/platform-performance');
let page;
global.wx={showToast:()=>{}};
global.Page = config => { page = config; };
require('../miniprogram/pages/admin/tasks/index');
const video = { id:'auto:verifiedVideoPublications', label:'已核视频发布', unit:'条', department:'business' };
function fixture() {
  return { ...page, manageTasks: () => true, data: { ...page.data, period:'2026-11', rows:[], catalog:[video],
    types:[...P.TYPES, video], staff:[{id:'1',dept:'business',roleCode:'sales'}, {id:'2',dept:'engineering',roleCode:'engineer'}], form:{presetId:'custom',type:'manual',title:'乡墅宣传'} },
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

test('标准指标锁住名称与数据源，并且只列对应岗位成员', () => {
  const view = fixture();
  const contracts = {id:'auto:signedContracts',label:'新增合同签约',unit:'单',department:'business'};
  view.data.catalog.push(contracts);
  view.data.types.push(contracts);
  view.data.taskOptions = [{id:'type:'+contracts.id, type:contracts.id, label:contracts.label}];
  view.selectTaskOption({currentTarget:{dataset:{id:'type:'+contracts.id}}});
  view.selectSource({detail:{value:'1'}});
  view.inputTask({detail:{value:'回款金额'}});
  assert.equal(view.data.form.type, contracts.id);
  assert.equal(view.data.form.title, contracts.label);
  assert.deepEqual(view.data.candidateStaff.map(x=>x.id), ['1']);
  assert.equal(P.taskPayload('create', {...view.data.form,target:'12'}).targetCents, 1200);
  assert.equal(P.taskView({type:contracts.id,unit:'单',targetCents:1200}).targetText, '12单');
});

test('金额按小数位精确转分，不把高位的尾数变成下一分钱', () => {
  assert.equal(P.toTargetCents('auto:collectionsAmount','90071992547409.90'),9007199254740990);
  assert.equal(P.toTargetCents('auto:collectionsAmount','90071992547409.92'),null);
  assert.equal(P.toTargetCents('auto:collectionsAmount','99.999'),null);
  assert.equal(P.toTargetCents('auto:signedContracts','12.5'),null);
});

test('历史金额按真实分格式化，带入后不会跳一分钱', () => {
  const view = fixture();
  const amounts = {id:'auto:collectionsAmount',label:'回款金额',unit:'元',department:'business'};
  view.data.catalog.push(amounts);view.data.types.push(amounts);
  for(const [scale, digits] of [[7036874417766401,'70368744177664.01'],[100,'1'],[0,'0'],[2,'0.02']]) {
    const previous=P.taskView({id:'16',type:amounts.id,title:amounts.label,unit:'元',
      assigneeUserId:'1',due:'2026-10-31',collected:scale,targetCents:scale});
    assert.equal(previous.targetText,digits+'元');
    assert.equal(previous.collectedText,digits+'元');
    view.data.reusableTasks=[previous];
    view.useReusableTask({currentTarget:{dataset:{id:previous.id}}});
    assert.equal(view.data.form.target,digits);
    assert.equal(P.taskPayload('create', view.data.form).targetCents,scale||null);
  }
});
