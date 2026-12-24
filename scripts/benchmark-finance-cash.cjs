'use strict';
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { cashRows } = require('../miniprogram/pages/admin/finance-desk/finance-journey-view');
const date = '2026-12-01';
const records = (n, extra) => Array.from({ length: n }, (_, i) => ({ id: String(10001 + i), amountCents: 10000, ...extra }));
const facts = {
  receipts: records(1000, { status: '已登记', receivedDate: date }),
  payments: records(504, { status: '已核实', payDate: date }),
  refunds: records(1000, { status: '已核实', amountCents: 100, date }).map((row, i) => ({
    ...row, id: String(i + 100000), receiptId: String(10001 + (i % 500)),
    ...(i < 500 ? {} : { refundDirection: 'expense', paymentId: String(10001 + (i % 500)), amountCents: 200 })
  }))
};
const samples = [];
for (let i = -5; i < 31; i++) {
  const start = performance.now();
  const rows = cashRows(facts, [], [], 'finance-lead');
  if (i >= 0) samples.push(performance.now() - start);
  assert.equal(rows.length, 2504);
  assert.equal(rows[0].id, '100999');
  for (const row of rows) {
    if (row.sourceKind === 'refund') continue;
    const returned = +row.id >= 10501 ? 0 : row.sourceKind === 'receipt' ? 100 : 200;
    assert.equal(row.refundableCents, 10000 - returned);
  }
}
samples.sort((a, b) => a - b);
process.stdout.write(JSON.stringify({ rows: 2504, n: samples.length, p50Ms: +samples[15].toFixed(3),
  p95Ms: +samples[29].toFixed(3) }) + '\n');
