// Spring's paired regression runs this client and answers requests over stdin/stdout.
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');
const [commissionId, projectId, engineerId, receiveKey] = process.argv.slice(2);
const { normalize } = require('../miniprogram/pages/workflow/commission/presentation');
const replies = createInterface({input: process.stdin})[Symbol.asyncIterator]();
let actor = 'receiver';
let page;
global.Page = definition => { page = definition; };
global.wx = { getStorageSync: () => '', showToast() {}, pageScrollTo() {}, getSystemInfoSync: () => ({}) };
const http = require('../miniprogram/api/http');
http.sessionGuard = () => () => true;
http.post = async (path, body, headers) => {
  if (actor === 'receiver') {
    assert.equal(body.decisionToken, page.__commission.handover.decisionToken);
    assert.equal(body.reviewed, page.__commission.handover.decisionReview);
  }
  process.stdout.write(JSON.stringify({actor, path, body, key: headers['Idempotency-Key']}) + '\n');
  const response = await replies.next();
  assert.equal(response.done, false);
  const result = JSON.parse(response.value);
  if (result.code) throw Object.assign(new Error(result.msg), {code: result.code});
  return result.data;
};
require('../miniprogram/pages/workflow/commission/index');
const engineering = require('../miniprogram/utils/platform-engineering');

async function verify() {
  const commission = normalize(JSON.parse(process.env.FRANCHISE_COMMISSION_DETAIL));
  assert.equal(commission.commissionId, commissionId);
  assert.ok(commission.handover?.decisionToken);
  assert.equal(commission.handover.decisionReturnOnly, false);
  Object.assign(page, {
    __commission: commission, id: commissionId, view: 'receive', action: 'packet-receive', options: {}, initialized: true,
    post: () => ({ postId: 'receiver', userId: engineerId, orgType: 'store', roleCode: 'engineer' }),
    __identity: 'receiver:' + http.sessionGeneration(),
    actor: () => ({}), refresh() {}, cmdKey: () => receiveKey, dropCmdKey() {},
    setData(update) { Object.assign(this.data, update); }
  });
  page.data = {...page.data, platformStatus: 'ready', form: {checked: true}};
  await page.submit();
  assert.equal(page.view, 'receive');
  assert.match(page.data.error, /联系现负责人/);
  actor = 'owner';
  await engineering.perform('project', projectId, {engineerId, note: '同意合同工程转交'}, null, 'approve-' + receiveKey);
  actor = 'receiver';
  await page.submit();
  assert.equal(page.view, 'progress', page.data.error);
}
verify().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => process.stdin.destroy());
