const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../miniprogram/pages/customer-flow/model');

const root = path.join(__dirname,'..','miniprogram','pages','customer-flow');
const templates = ['index.wxml','quote.wxml','quote-dialog.wxml','status-sheet.wxml','visit-fields.wxml']
  .map(file=>fs.readFileSync(path.join(root,file),'utf8')).join('\n');
const pickers = [...templates.matchAll(/<picker\b[^>]*>/g)].map(match=>match[0]);

test('八步持久化选择器都绑定当前值，历史来源选择器保持命令语义',()=>{
  const actionHandlers=new Set(['previewReusedDesign','pickVisitSite']);
  for(const picker of pickers) {
    const handler=/bindchange="([^"]+)"/.exec(picker)?.[1];
    assert.ok(handler,'picker 缺少 bindchange: '+picker);
    if(actionHandlers.has(handler)) continue;
    assert.match(picker,/\bvalue="\{\{[^}]+\}\}"/,'picker 未绑定当前索引或日期: '+handler);
  }
  assert.equal(pickers.filter(picker=>/bindchange="previewReusedDesign"|bindchange="pickVisitSite"/.test(picker)&&!picker.includes(' value=')).length,2);
});

test('固定业务选项沿用真实枚举，接待人仍是可核实的文本而非虚构名单',()=>{
  assert.deepEqual(model.choices('INTRODUCTION','requirements'),['自住新建','改善居住','旧房重建',model.customChoice]);
  assert.deepEqual(model.choices('INTRODUCTION','feedback'),['想进一步了解','需要调整方案','稍后再联系',model.customChoice]);
  assert.deepEqual(model.choices('SITE_VISIT','feedback'),['认可施工质量','想再看其他工地','有问题需跟进',model.customChoice]);
  assert.deepEqual(model.QUOTE_CHOICES.scope,['主体施工','主体及装修','设计与施工',model.customChoice]);
  assert.deepEqual(model.QUOTE_CHOICES.result,['已发给客户','已向客户讲解','客户要求调整',model.customChoice]);
  assert.equal(model.definition('INTRODUCTION').fields.find(field=>field.key==='receptionist').type,'text');
});

test('对象型来源和正式报价明确使用展示字段，避免显示对象占位文本',()=>{
  for(const [handler,key] of [['pick','label'],['chooseQuote','label'],['previewReusedDesign','title'],['pickVisitSite','label']]) {
    const picker=pickers.find(tag=>tag.includes(`bindchange="${handler}"`));
    assert.ok(picker,handler);
    assert.match(picker,new RegExp(`range-key="${key}"`),handler);
  }
});
