const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');

const fixture = JSON.parse(process.argv[2] || '{}');
const input = createInterface({ input: process.stdin });
const replies = input[Symbol.asyncIterator]();
global.wx = { getStorageSync: () => '', getSystemInfoSync: () => ({}) };

const http = require('../miniprogram/api/http');
const engineering = require('../miniprogram/utils/platform-engineering');
async function request(method, path, body, key) {
  process.stdout.write(JSON.stringify({ actor: 'engineer', method, path, body, key }) + '\n');
  const reply = await replies.next();
  assert.equal(reply.done, false, 'Backend closed the material plan bridge');
  const result = JSON.parse(reply.value);
  assert.equal(result.code, 0, result.msg);
  return result.data;
}
http.get = (path, params) => request('GET', params ? path + '?' + new URLSearchParams(params) : path);
http.post = (path, body, headers) => request('POST', path, body, headers['Idempotency-Key']);

async function verify() {
  const id = fixture.projectId;
  const summary = await engineering.api.materials.summary(id);
  assert.equal(summary.supportsUsageAreas, true);
  const form = { nodeId: fixture.nodeId, due: fixture.today, usageAreas: ['屋面', '外墙'], customUsageArea: '东侧挡土墙',
    lines: [{ name: '水泥', unit: '袋', quantity: '20' }, { name: '饰面砖', unit: '托盘', quantity: '2' }] };
  if (fixture.materialBudget) {
    await engineering.api.materials.saveBudget(id, {revision:0, action:'CONFIRM', reason:'',
      lines:form.lines.map(row=>({...row,spec:'',unitPrice:'25'}))},'paired-budget-'+id);
  }
  const submit = () => engineering.perform('material-plan', id, form, null, 'paired-material-' + id);
  const saved = await submit();
  assert.equal((await submit()).materialPlanId, saved.materialPlanId);
  const fresh = await engineering.api.materials.summary(id, saved.materialPlanId);
  const [materialPlan] = engineering.pageData({ detail: { id }, collections: { stages: [] }, materials: fresh }).plans;
  assert.equal(materialPlan.id, String(saved.materialPlanId));
  assert.equal(materialPlan.nodeId, fixture.nodeId);
  assert.equal(materialPlan.usageAreasText, '屋面、外墙、东侧挡土墙');
  assert.deepEqual(materialPlan.lines.map(line => line.unit).sort(), ['托盘', '袋']);
  process.stdout.write(JSON.stringify({ done: true, materialPlanId: materialPlan.id }) + '\n');
}

verify().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => { input.close(); process.stdin.destroy(); });
