const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(process.env.ZS_TEST_ROOT || path.join(__dirname, '..'));

function loadPlatformFinance() {
  const file = path.join(ROOT, 'miniprogram/utils/platform-finance.js');
  delete require.cache[require.resolve(file)];
  return require(file);
}

function setPath(target, key, value) {
  const parts = key.split('.');
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    cursor[parts[i]] = cursor[parts[i]] || {};
    cursor = cursor[parts[i]];
  }
  cursor[parts.at(-1)] = value;
}

function loadFinanceDesk({ profile = { nickname: '王财务' }, orgName = '武汉旗舰店', cashEntries = () => ({ total: 0 }) } = {}) {
  const source = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/admin/finance-desk/index.js'), 'utf8');
  const PF = loadPlatformFinance();
  const calls = [], opened=[];
  let page;
  const financeApi = {
    receipts: () => Promise.resolve([]),
    payments: () => Promise.resolve([]),
    refunds: () => Promise.resolve([]),
    bankFlows: () => Promise.resolve([]),
    payables: () => Promise.resolve([]),
    reconciliation: month => Promise.resolve({ month })
  };
  const http = {
    token: () => 'token',
    requestGuard: () => () => true,
    get: (url, params) => {
      calls.push(url);
      if (url.endsWith('/cash-entries')) return Promise.resolve(cashEntries(params));
      return profile instanceof Error ? Promise.reject(profile) : Promise.resolve(profile);
    }
  };
  const sandbox = {
    Page(definition) { page = definition; },
    require(request) {
      if (request === '../../../utils/finance-workbench-view') return require('../miniprogram/utils/finance-workbench-view');
      if (request === '../../../utils/finance-desk') return { url: (view, id, extra = {}) => '/pages/admin/finance-desk/index?view=' + view + (extra.tab ? '&tab=' + extra.tab : '') };
      if (request === '../../../api/auth') return { currentApiPost: () => ({ postId: '9', roleCode: 'finance', orgType: 'store', orgName }) };
      if (request === '../../../api/finance') return financeApi;
      if (request === '../../../api/http') return http;
      if (request === '../../../utils/api-scope') return () => 'finance-test-scope';
      if (request === '../../../utils/platform-finance') return PF;
      if (request === '../../../utils/access') return { context: () => ({}) };
      if (request === '../../../utils/page-navigation') return {open:url=>opened.push(url)};
      if(request==='../../../utils/account')return {localDate:()=> '2026-01-02'};
      if(request==='../../../utils/finance-home-period')return require('../miniprogram/utils/finance-home-period');
      if(request==='../../../utils/business-home-period')return require('../miniprogram/utils/business-home-period');
      if (request === '../../../utils/view-container') return { routeValue: value => value || '' };
      if (request.includes('platform-todos-page')) return { ...require('../miniprogram/utils/platform-todos-page'), refresh() {} };
      if (request.endsWith('/work-reports-page')) return { init() {}, invalidate() {}, load() { return Promise.resolve(); } };
      if (request.includes('franchise/performance')) return { operating: {} };
      if (request.includes('fr-web-link')) return {};
      throw new Error('unexpected require: ' + request);
    },
    console,
    Date,
    Promise
  };
  vm.runInNewContext(source, sandbox, { filename: 'finance-desk/index.js' });
  page.data = { ...page.data, view: 'desk' };
  page.setData = patch => {
    for (const [key, value] of Object.entries(patch)) setPath(page.data, key, value);
  };
  return { page, calls, financeApi, opened };
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
}

test('zero-value finance metrics render as 0.00 without changing generic money or positive amount validation', () => {
  const PF = loadPlatformFinance();
  assert.equal(PF.yuan(0), '');
  assert.deepEqual(PF.metrics([], [], [], '2026-11'), { received: '0.00', paid: '0.00', refunded: '0.00',expenseReturned:'0.00',net:'0.00' });
  assert.equal(PF.toCents('0'), null);
  assert.equal(PF.toCents('-1'), null);
  assert.equal(PF.toCents('0.01'), 1);
});

test('non-empty records outside the current valid scope still render current-month totals as 0.00', () => {
  const PF = loadPlatformFinance();
  const metrics = PF.metrics(
    [
      { status: '已登记', receivedDate: '2026-10-31', amountCents: 10000 },
      { status: '已作废', receivedDate: '2026-11-01', amountCents: 20000 },
      { status: '已登记', receivedDate: '', amountCents: 30000 }
    ],
    [
      { status: '已核实', payDate: '2026-10-31', amountCents: 10000 },
      { status: '已作废', payDate: '2026-11-01', amountCents: 20000 }
    ],
    [
      { status: '已核实', date: '2026-10-31', amountCents: 10000 },
      { status: '已作废', date: '2026-11-01', amountCents: 20000 },
      { status: '已核实', refundDirection: 'expense', date: '2026-11-01', amountCents: 30000 }
    ],
    '2026-11'
  );
  assert.deepEqual(metrics, { received: '0.00', paid: '0.00', refunded: '0.00',expenseReturned:'300.00',net:'300.00' });
});

test('empty API desk keeps real registration shortcuts and loads the profile nickname', async () => {
  const { page, calls } = loadFinanceDesk();
  page.loadPlatformFinance();
  assert.ok(page.data.deskHome.shortcuts.length >= 3);
  assert.ok(page.data.deskHome.shortcuts.some(item => item.type === 'receipt'));
  assert.ok(page.data.deskHome.shortcuts.some(item => item.type === 'payment'));
  let openedType = '';
  page.openRegister = event => { openedType = event.currentTarget.dataset.type; };
  page.openFinanceShortcut({ currentTarget: { dataset: { type: 'receipt', url: '' } } });
  assert.equal(openedType, 'receipt');
  assert.equal(page.data.view, 'flows', '快捷登记应先进入包含登记表单的收支视图');
  assert.equal(page.data.flowTab, 'ledger');
  await flush();
  assert.deepEqual(page.data.platformFinance.metrics, { received: '0.00', paid: '0.00', refunded: '0.00',expenseReturned:'0.00',net:'0.00' });
  assert.equal(page.data.deskHome.name, '王财务');
  assert.deepEqual(calls, ['/franchise/finance/workbench/cash-entries', '/platform/profile/mine']);
});

test('门店财务范围、待补归属、实际快捷跳转同周，返回首页刷新且不接迟到月份', async () => {
  const requests = [];
  const { page,opened } = loadFinanceDesk({ cashEntries: params => new Promise(resolve => requests.push({params,resolve})) });
  const h={role:'finance',period:'2026-01',asOf:'2026-01-02',endDateExclusive:'2026-01-03',groupKey:'unassigned',pageNo:1,pageSize:1};
  const switchTo=range=>page.financeRange({detail:{value:range}});
  await page.loadPlatformFinance();
  const week=switchTo('week');
  const query=range=>({range,period:h.period,asOf:h.asOf,rangeView:'finance',groupKey:'unassigned',pageNo:1,pageSize:1,countOnly:true});
  assert.deepEqual({...requests[0].params},query('month'));
  assert.deepEqual({...requests[1].params},query('week'));
  requests[1].resolve({...h,range:'week',startDate:'2025-12-29',total:2});await week;
  requests[0].resolve({...h,range:'month',startDate:'2026-01-01',total:19});await flush();
  assert.equal(page.data.cashPendingCount,2);
  page.openFinanceShortcut({currentTarget:{dataset:{type:'cash'}}});
  assert.deepEqual(opened,['/pages/admin/cash-ledger/index?rangeView=finance&period=2026-01&range=week&asOf=2026-01-02']);
  page.data.view='projects';
  page.loadFinanceProjects=()=>{};
  page.renderPlatformShell();
  page.data.view='desk';
  page.renderPlatformShell();
  assert.deepEqual({...requests[2].params},query('week'));
  requests[2].resolve({...h,range:'week',startDate:'2025-12-29',total:3});await flush();
  assert.equal(page.data.cashPendingCount,3);
});

test('profile failure keeps a finance greeting without using the company as a person', async () => {
  const { page } = loadFinanceDesk({ profile: new Error('offline'), orgName: '武汉旗舰店' });
  page.loadPlatformFinance();
  await flush();
  assert.equal(page.data.deskHome.name, '财务同事');
});

test('failed finance requests preserve unknown metrics instead of turning them into zero',async()=>{
 const {page,financeApi}=loadFinanceDesk();financeApi.receipts=()=>Promise.reject(new Error('offline'));page.loadPlatformFinance();await flush();
 assert.equal(page.data.platformFinance.status,'degraded');assert.deepEqual(Array.from(page.data.deskHome.metrics.slice(0,3),r=>r.value),['—','—','—']);
});
