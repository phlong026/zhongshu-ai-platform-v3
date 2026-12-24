const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function loadModule(file, requireStub, globals = {}) {
  const module = { exports: {} };
  vm.runInNewContext(read(file), {
    module, exports: module.exports, require: requireStub,
    console, setTimeout, clearTimeout, ...globals
  }, { filename: file });
  return module.exports;
}

function loadPage(file, requireStub) {
  let definition;
  loadModule(file, requireStub, { Page: value => { definition = value; } });
  return definition;
}

const scopedWxml = [
  'miniprogram/pages/build',
  'miniprogram/pages/workflow',
  'miniprogram/pages/external-entrust',
  'miniprogram/pages/external-handover',
  'miniprogram/pages/contract-documents',
  'miniprogram/pages/engineering'
];

function filesIn(dir) {
  const full = path.join(root, dir);
  return fs.readdirSync(full, { withFileTypes: true }).flatMap(entry => {
    const next = path.posix.join(dir, entry.name);
    return entry.isDirectory() ? filesIn(next) : entry.name.endsWith('.wxml') ? [next] : [];
  });
}

const pickerTags = scopedWxml.flatMap(filesIn).flatMap(file =>
  [...read(file).matchAll(/<picker\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)].map(match => ({ file, tag: match[0] }))
);

const fieldPicker=pickerTags.find(({tag})=>tag.includes('bindchange="setField"'));
assert(fieldPicker?.tag.includes('value="{{teamIndex}}"'),'现场人员选择器使用当前选择索引');
const previewPickers=pickerTags.filter(({file,tag})=>file==='miniprogram/pages/build/record/index.wxml' && /bindchange="pickReschedule(Node|Date)"/.test(tag));
assert.strictEqual(pickerTags.length-previewPickers.length,49,'既有项目办理范围内的 picker 数量变化后须重新核对');
assert.strictEqual(previewPickers.length,2,'整体改期预览仅选择从哪个已保存节点开始、拟开始日期');
const previewNode=previewPickers.find(({tag})=>tag.includes('bindchange="pickRescheduleNode"'));
const previewDate=previewPickers.find(({tag})=>tag.includes('bindchange="pickRescheduleDate"'));
assert(previewNode?.tag.includes('range="{{rescheduleNodes}}"')&&previewNode.tag.includes('range-key="name"')&&previewNode.tag.includes('value="{{reschedulePreview.index}}"'),'预览节点以已保存的候选节点及其当前索引为准');
assert(previewDate?.tag.includes('mode="date"')&&previewDate.tag.includes('value="{{reschedulePreview.date}}"'),'拟开始日期只绑定预览状态，不能覆盖施工计划原表单');

for (const { file, tag } of pickerTags) {
  if (!/mode="date"/.test(tag)) {
    assert(/\bvalue=/.test(tag), `${file} 的选项 picker 必须绑定真实当前索引：${tag}`);
  }
}
const collectionMethodPicker = pickerTags.find(({ tag }) => tag.includes('bindchange="pickCollectionMethod"'));
assert(collectionMethodPicker, '工程收款必须显式选择银行转账、现金或其他方式');
assert(collectionMethodPicker.tag.includes('value="{{collectionMethodIndex}}"'), '收款方式 picker 必须绑定当前选择索引');
const paymentPlanSource = read('miniprogram/pages/build/payment-plan.js');
assert(paymentPlanSource.includes("{ label: '请选择', value: '' }"), '收款方式不得默认银行转账');
assert(paymentPlanSource.includes("{ label: '现金', value: 'cash' }"), '收款方式必须支持现金');
assert(paymentPlanSource.includes("{ label: '其他', value: 'other' }"), '收款方式必须支持其他线下方式');

const workflowWxml = read('miniprogram/pages/workflow/index.wxml');
assert(workflowWxml.includes('value="{{fmt.index('), '报价参数、需求风格和客户来源须按当前值计算索引');
const format = require(path.join(root, 'miniprogram/pages/workflow/format.wxs'));
assert.strictEqual(format.index(['现代简约', '新中式'], '新中式'), 1);
assert.strictEqual(format.index(['现代简约', '新中式'], '已下线风格'), 0);

const recordWxml = read('miniprogram/pages/build/record/index.wxml');
const collectionFieldsTemplate = [...recordWxml.matchAll(/<template\b(?:[^>"']|"[^"]*"|'[^']*')*\/?>/g)]
  .map(match => match[0])
  .find(tag => tag.includes('is="record-fields"') && tag.includes("view==='collection'&&actions.length"));
assert(collectionFieldsTemplate, '工程收款表单必须使用实际的 record-fields 模板');
assert(collectionFieldsTemplate.includes('collectionMethodIndex:collectionMethodIndex'),
  '工程收款表单必须将当前收款方式索引传入模板，而不是仅在其他模板中绑定');
const recordFieldsWxml = read('miniprogram/pages/build/record/record-fields.wxml');
for (const value of ['delayOwnerIndex', 'supplyIndex', 'qualityIndex', 'purposeIndex', 'managerTransferIndex']) {
  const binding = `value="{{${value}}}"`;
  assert(recordWxml.includes(binding) || recordFieldsWxml.includes(binding), `工程记录选择器缺少 ${value}`);
}
const nodeWxml = read('miniprogram/pages/build/record/node-record.wxml');
assert(/range="{{siteNodeOptions}}"\s+range-key="label"\s+value="{{siteNodeIndex}}"\s+bindchange="pickSiteNode"/.test(nodeWxml),
  '现场记录关联节点须绑定当前选项');
assert(/mode="date"\s+value="{{form\.date}}"\s+data-key="date"\s+bindchange="input"/.test(nodeWxml),
  '登记验收使用独立实际完成日期');
assert(/mode="date"\s+value="{{form\.nodeStartDate}}"\s+data-key="nodeStartDate"/.test(nodeWxml),
  '节点实际开始须绑定独立日期，避免覆盖节点完成日期');
assert(/mode="date"\s+value="{{form\.nodes\[planStartIndex\]\.start}}"\s+data-index="{{planStartIndex}}"\s+data-key="start"\s+bindchange="nodeInput"/.test(recordWxml),
  '计划首页的日期选择器须绑定原开工节点');
assert(/mode="date"\s+value="{{item\.expectedArrivalDate}}"[^>]*data-key="expectedArrivalDate"\s+bindchange="lineInput"/.test(recordWxml),
  '采购预计到货日须更新当前材料行');
assert(/mode="date"\s+value="{{form\.materialFollowupDate}}"\s+data-key="materialFollowupDate"\s+bindchange="input"/.test(recordWxml),
  '催到货日期须绑定计划单催办日期');
assert(/range="{{materialUnits}}"\s+value="{{item\.unitIndex\|\|0}}"\s+data-index="{{index}}"\s+bindchange="pickMaterialUnit"/.test(recordWxml),
  '材料单位须绑定每一行的选项索引');
const recordJs = read('miniprogram/pages/build/record/index.js');
for (const value of ['delayOwnerIndex', 'supplyIndex', 'qualityIndex', 'purposeIndex']) {
  assert(recordJs.includes(value), `工程记录未同步 ${value}`);
}
const transferJs = read('miniprogram/pages/build/record/manager-transfer.js');
assert(transferJs.includes('managerTransferIndex'), '工程转交未同步当前名单索引');

const recordPage = loadPage('miniprogram/pages/build/record/index.js', request => {
  if (request.endsWith('view-container')) return { makeFormHandlers: () => ({}) };
  if (request === './manager-transfer') return { handlers: {}, clear() {} };
  if (request === './delay') return { held: () => null };
  return {};
});
let patch;
const recordContext = {
  data: {
    busy: false, view: 'material', form: { supplyOptions: [{ id: '7', label: '钢筋' }] },
    purposes: [{ code: 'LABOR', label: '劳务' }, { code: 'TRAVEL', label: '差旅' }],
    handlers: [{ id: '11', name: '甲' }, { id: '12', name: '乙' }]
  },
  setData(value) { patch = value; }
};
recordPage.supplyPick.call(recordContext, { detail: { value: '0' } });
assert.deepStrictEqual(plain(patch), { 'form.supplyId': '7', 'form.supplyLabel': '钢筋', supplyIndex: 0 });
recordPage.pickPurpose.call(recordContext, { detail: { value: '1' } });
assert.deepStrictEqual(plain(patch), { 'form.purposeCode': 'TRAVEL', purposeLabel: '差旅', purposeIndex: 1 });
recordPage.pickDelayOwner.call(recordContext, { detail: { value: '1' } });
assert.deepStrictEqual(plain(patch), { 'form.delayOwnerUserId': '12', 'form.delayOwnerName': '乙', delayOwnerIndex: 1 });

const commissionWxml = read('miniprogram/pages/workflow/commission/index.wxml');
assert(commissionWxml.includes('value="{{managerIndex}}"'), '业务移交接收人未绑定当前索引');
const commissionJs = read('miniprogram/pages/workflow/commission/index.js');
assert(commissionJs.includes('managerIndex'), '业务移交接收人未同步当前索引');
const commissionPage = loadPage('miniprogram/pages/workflow/commission/index.js', request => {
  if (request.endsWith('view-container')) return { makeFormHandlers: () => ({}) };
  return {};
});
patch = null;
commissionPage.chooseManager.call({
  data: { managerOptions: [{ id: '21', label: '工程甲' }, { id: '22', label: '工程乙' }] },
  setData(value) { patch = value; }
}, { detail: { value: '1' } });
assert.deepStrictEqual(plain(patch), { 'form.managerUserId': '22', 'form.managerName': '工程乙', managerIndex: 1 });
assert(commissionWxml.includes('disabled="{{busy||!managerOptions.length}}"'), '工程接收人空名单时不得打开空选择器');
assert(commissionJs.includes("error: managerError"), '工程接收人读取失败须保留错误提示');

const directWxml = read('miniprogram/pages/external-handover/direct.wxml');
assert(directWxml.includes('value="{{directVersionIndex}}"'), '历史移交版本未绑定当前索引');
assert(read('miniprogram/pages/external-handover/index.wxml').includes('directVersionIndex'), '历史版本索引未传入模板');
assert(read('miniprogram/pages/external-handover/direct.js').includes('directVersionIndex'), '历史移交版本未同步当前索引');
const directMethods = loadModule('miniprogram/pages/external-handover/direct.js', () => ({}));
patch = null;
directMethods.directPickVersion.call({
  data: {
    direct: { packets: [
      { version: 1, label: 'V1', businessMaterials: { sections: [] } },
      { version: 2, label: 'V2', businessMaterials: { sections: [] } }
    ] },
    directTab: 'history', busy: false, uncertain: false
  },
  alive: () => true,
  setData(value) { patch = value; }
}, { detail: { value: '1' } });
assert.strictEqual(patch.directVersion, 2);
assert.strictEqual(patch.directVersionIndex, 1);

const paymentWxml = read('miniprogram/pages/workflow/payment-plan/index.wxml');
assert(/range="{{summary\.rows}}"[^>]*range-key="label"[^>]*value="{{stageIndex}}"/.test(paymentWxml), '分期阶段须使用真实行索引');
assert(/range="{{item\.triggerChoices}}"[^>]*range-key="label"[^>]*value="{{item\.triggerIndex}}"/.test(paymentWxml), '分期触发条件须使用真实选项索引');

const materialWxml = read('miniprogram/pages/build/material-flow/index.wxml');
assert(/range="{{receivers}}"[^>]*range-key="name"[^>]*value="{{receiverIndex}}"/.test(materialWxml), '材料接收人须按真实名单索引回显');
assert(read('miniprogram/pages/build/material-flow/index.js').includes("{ id: '', name: '未指定' }"), '选填接收人必须保留明确的未指定选项');

console.log(`picker-content-project: ok (${pickerTags.length} pickers)`);
