'use strict';
// Read the unmodified controller fixture produced by FlexiblePaymentPlanIntegrationTest (Node 24).
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { performance } = require('node:perf_hooks');
const { contractRow } = require('../miniprogram/utils/platform-crm');
const read = raw => JSON.parse(raw, (key, value, ctx) =>
  typeof value === 'number' && !Number.isSafeInteger(value) ? ctx.source : value);
const fixture = read(readFileSync(process.argv[2], 'utf8'));
const id = fixture.path.match(/^\/franchise\/sales\/contracts\/(\d+)\/stage-summary$/)[1];
const render = body => contractRow({ contract: { id }, stages: read(body).data });
const body = JSON.stringify(fixture.roles.sales);
const expected = render(body);
assert.equal(new Set(expected.stages.map(row => row.id)).size, 20);
assert.equal(expected.stages[0].verifiedStageStatus, '退款待补收');
assert.equal(expected.stages[0].balanceText, '30.00');
assert.equal(expected.stages[10].owing, false);
assert.equal(expected.stages[19].verifiedBalanceText, '60.00');
for (const role of ['finance', 'boss']) assert.deepEqual(fixture.roles[role], fixture.roles.sales);
const times = [];
for (let i = -5; i < 31; i++) {
  const start = performance.now();
  const actual = render(body);
  if (i >= 0) times.push(performance.now() - start);
  assert.deepEqual(actual, expected);
}
times.sort((a, b) => a - b);
process.stdout.write(JSON.stringify({ path: fixture.path, bytes: Buffer.byteLength(body),
  n: times.length, p50Ms: times[15], p95Ms: times[29] }) + '\n');
