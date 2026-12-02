const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('采购项目重新打开时定位当前选择，并覆盖空列表', () => {
  const wxml = read('miniprogram/pages/account/index.wxml');
  const js = read('miniprogram/pages/account/index.js');

  assert.match(wxml, /range="{{projects}}"[^>]*value="{{selectedProjectIndex}}"[^>]*disabled="{{!projects\.length}}"/);
  assert.match(wxml, /{{selectedProjectName\|\|'暂无可关联项目'}}/);
  assert.match(js, /selectedProjectIndex:/);
  assert.match(js, /selectedProjectIndex:index/);
  assert.match(wxml, /range="{{apiRoleOptionsForAdd}}"[^>]*value="{{form\.roleIndex}}"/);
});

test('薪酬核算员工、工程和付款节点使用真实对象索引回显', () => {
  const wxml = read('miniprogram/pages/admin/payroll/index.wxml');
  const js = read('miniprogram/pages/admin/payroll/index.js');

  assert.match(wxml, /range="{{staff}}"[^>]*value="{{staffIndex}}"[^>]*disabled="{{busy\|\|uncertain\|\|conflict\|\|formLoading\|\|!staff\.length}}"/);
  assert.match(wxml, /range="{{context\.projects}}"[^>]*value="{{item\.projectIndex}}"[^>]*disabled="{{busy\|\|uncertain\|\|conflict\|\|formLoading\|\|!context\.projects\.length}}"/);
  assert.match(wxml, /range="{{item\.stages}}"[^>]*value="{{item\.stageIndex}}"[^>]*disabled="{{busy\|\|uncertain\|\|conflict\|\|formLoading\|\|item\.stagesLoading\|\|!item\.stages\.length}}"/);
  assert.match(js, /staffIndex: index/);
  assert.match(js, /projectIndex:/);
  assert.match(js, /stageIndex:/);
});

test('财务枚举 picker 重新打开时定位当前保存值', () => {
  const register = read('miniprogram/pages/admin/finance-desk/index.wxml');
  const workbench = read('miniprogram/pages/admin/finance-desk/workbench.wxml');

  assert.match(register, /range="{{\['bank','cash','other'\]}}"[^>]*value="{{registerForm\.method==='cash'\?1:registerForm\.method==='other'\?2:0}}"/);
  assert.match(register, /range="{{\['公司支付','业务个人垫付设计费'\]}}"[^>]*value="{{registerForm\.fundingType==='EMPLOYEE'\?1:0}}"/);
  assert.match(register, /value="{{registerForm\.refundFundingType==='COMPANY'\?1:registerForm\.refundFundingType==='EMPLOYEE'\?2:0}}"[^>]*data-field="refundFundingType"/);
  assert.match(workbench, /range="{{\['公司支付','员工垫付'\]}}"[^>]*value="{{wbForm\.fundingType==='EMPLOYEE'\?1:0}}"/);
});
