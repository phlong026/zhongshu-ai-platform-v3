const test = require('node:test');
const assert = require('node:assert/strict');
const { render } = require('./role-page-runtime.cjs');
const CRM = require('../miniprogram/utils/platform-crm');
const HQ = require('../miniprogram/pages/headquarters/model');

const customer = {
  id: '42', companyId: '7', name: '王先生', phone: '13812345678',
  wechat: 'legacy_customer_wx', province: '湖北省', city: '武汉市',
  source: '到店咨询', summary: '新建住宅', revision: 3
};

test('客户列表保留手机号和地区搜索、脱敏展示与拨号，缺少电话时不回退到微信号', () => {
  const row = CRM.customerRow(customer);
  assert.equal(row.phoneText, '138****5678');
  assert.equal(row.dial, customer.phone);
  assert.equal(row.hasPhone, true);
  assert.equal(row.searchText, '王先生 13812345678 湖北省 武汉市');
  const noPhone = CRM.customerRow({ ...customer, phone: '' });
  assert.equal(noPhone.phoneText, '暂无联系方式');
  assert.equal(noPhone.hasPhone, false);
  assert.equal(noPhone.dial, '');
  assert.doesNotMatch(JSON.stringify(noPhone), /legacy_customer_wx/);
});

test('总部只读客户详情保留电话和需求，忽略历史微信号', () => {
  const detail = HQ.customer({ ...customer, readOnly: true });
  assert.ok(detail.fields.some(field => field.label === '电话' && field.value === customer.phone));
  assert.ok(detail.fields.some(field => field.label === '客户需求' && field.value === customer.summary));
  assert.doesNotMatch(JSON.stringify(detail), /微信|legacy_customer_wx/);
});

test('客户详情和编辑表单不展示微信号，保存和重读保留正常资料', async () => {
  let page;
  global.Page = definition => { page = definition; };
  global.wx = { showToast() {} };
  require('../miniprogram/pages/workflow/index');
  page.setData = patch => Object.assign(page.data, patch);
  page.data.view = 'customer';
  page.id = customer.id;
  page.__postKey = 'sales';
  page.__pageSession = 1;
  page.__http = { sessionGeneration: () => 1 };
  page.platformSession = () => ({ postId: 'sales' });
  const template = require.resolve('../miniprogram/pages/workflow/index.wxml');
  page.applyDetail({ customer: { ...customer, phone: '' } });
  assert.equal(page.data.phone, '暂无联系方式');
  assert.doesNotMatch(JSON.stringify(page.data.customer), /wechat|legacy_customer_wx/);
  const renderPage = () => JSON.stringify(render(template, page.data), (key, value) => key === 'parent' ? undefined : value);
  assert.match(renderPage(), /暂无联系方式/);
  assert.doesNotMatch(renderPage(), /legacy_customer_wx/);
  page.applyDetail({ customer });
  page.openModal('edit');
  assert.equal(page.data.phone, '138****5678');
  assert.equal(page.data.form.phone, customer.phone);
  assert.equal(Object.hasOwn(page.data.form, 'wechat'), false);
  const screen = renderPage();
  assert.doesNotMatch(screen, /微信号|customer-wechat-field|legacy_customer_wx/);
  assert.match(screen, /138\*\*\*\*5678/);
  assert.match(screen, /手机号不可修改/);

  let payload;
  page.__crmApi = { customers: { update: async (id, body) => {
    assert.equal(id, customer.id);
    payload = body;
    return { customer: { ...customer, ...body, revision: 4 } };
  } } };
  // 模拟旧表单残留，不能影响校验或进入请求。
  Object.assign(page.data.form, { name: ' 王女士 ', wechat: 'x'.repeat(65) });
  await page.platformSubmitEdit();
  assert.deepEqual(payload, {
    name: '王女士', province: '湖北省', city: '武汉市', district: '', town: '',
    village: '', regionCode: '', addressDetail: '', summary: '新建住宅', revision: 3
  });
  assert.equal(page.data.customer.name, '王女士');
  assert.equal(page.data.customer.revision, 4);
  assert.equal(page.data.customer.phone, customer.phone);
  assert.equal(Object.hasOwn(page.data.customer, 'wechat'), false);
  assert.equal(Object.hasOwn(CRM.capturePayload(customer), 'wechat'), false);
});
