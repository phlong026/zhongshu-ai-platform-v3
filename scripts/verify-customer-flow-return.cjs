const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('返回同一客户最近的原始移交页，页面栈满时替换为同客补件回程', () => {
  const pages = [
    {route:'pages/external-handover/index',directId:'5'},
    {route:'pages/external-handover/index',directId:'6'}, {route:'pages/workflow/index'}, {route:'pages/customer-flow/index'}
  ];
  const calls = [], mod = {exports:{}};
  const file = path.join(__dirname,'../miniprogram/utils/customer-journey-return.js');
  vm.runInNewContext(fs.readFileSync(file,'utf8'), {
    module:mod, getCurrentPages:()=>pages, wx:{navigateBack:opts=>calls.push(opts.delta)},
    require:()=>({open:(url,opts)=>calls.push([url,opts.replace])})
  });
  mod.exports.returnToHandover('6'); mod.exports.returnToHandover('7'); mod.exports.returnToCustomer('8');
  mod.exports.returnToCustomer('bad-id');
  assert.deepEqual(calls,[2,['/pages/external-handover/index?customerId=7&resumeHandover=7',true],
    ['/pages/workflow/index?view=customer&id=8&tab=1',true]]);
});
