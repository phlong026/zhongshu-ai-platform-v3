'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

if (!process.argv[2]) throw new Error('请指定原版小程序仓库的本地目录');
const samples = 31;

function allocation(size, customers, linked) {
  const stage = { id: '1', contractId: '2', customerId: '0', amountCents: size * 200, collectedCents: 0 };
  const books = [];
  const receipts = [];
  for (let i = 0; i < size; i++) {
    const customerId = String(i % customers);
    const bookId = 'book-' + i;
    books.push({ scope: 'book:' + i, bookId, customerId, commissionId: 'free-' + i });
    books.push({
      scope: 'project:' + i, bookId: 'project-' + i, customerId,
      saleContractId: 'other-' + i, commissionId: 'used-' + i
    });
    receipts.push({
      id: String(i), status: '已登记', sourceType: 'manual', customerId, bookId,
      amountCents: 100, receivedDate: '2026-12-01'
    });
  }
  if (linked) Object.assign(books[1], { saleContractId: stage.contractId, commissionId: 'free-0' });
  const input = { stageId: stage.id, stages: [stage], receipts, refunds: [], books };
  const result = measure('miniprogram/pages/admin/finance-desk/allocation-candidates.js', 'candidates',
    [input], { receipts: size, books: books.length, customers, linked },
    'scripts/allocation-candidates-oracle.cjs');
  assert.equal(result.items.length, linked ? 1 : Math.ceil(size / customers));
}

function reimbursement(size, interval) {
  const bills = [], payments = [], refunds = [];
  for (let i = 0; i < size; i++) {
    const employee = i % interval === 0;
    const fundingType = employee ? 'EMPLOYEE' : 'COMPANY';
    bills.push({ id: 'bill-' + i, status: '进行中', totalCents: 1000,
      sourceType: employee ? 'reimbursement' : 'manual', sourceRef: employee ? String(i) : null });
    payments.push({ id: i, payableId: 'purchase-' + i, status: '已核实', amountCents: 1000, fundingType });
    refunds.push({ paymentId: i, status: '已核实', refundDirection: 'expense', amountCents: 100, fundingType });
  }
  const result = measure('miniprogram/utils/platform-finance.js', 'payableProgress',
    [bills, payments, refunds], { bills: size, refunds: size, reimbursements: Math.ceil(size / interval) });
  result.forEach((row, i) => assert.equal(row.remainingCents, i % interval === 0 ? 900 : 1000));
}

function measure(entry, method, input, dimensions, currentEntry = entry) {
  const before = require(path.resolve(process.argv[2], entry))[method];
  const after = require(path.resolve(__dirname, '..', currentEntry))[method];
  const expected = before(...input);
  assert.deepEqual(after(...input), expected);

  const timings = { before: [], after: [] };
  const runs = Object.entries({ before, after });
  for (let i = -5; i < samples; i++) {
    for (const [name, run] of runs.reverse()) {
      const start = performance.now();
      const result = run(...input);
      const ms = performance.now() - start;
      if (i >= 0) timings[name].push(ms);
      assert.deepEqual(result, expected);
    }
  }
  const stats = values => {
    values.sort((a, b) => a - b);
    const percentile = p => Number(values[Math.ceil(p * values.length) - 1].toFixed(3));
    return { p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
  };
  process.stdout.write(JSON.stringify({
    method, ...dimensions, samples,
    before: stats(timings.before), after: stats(timings.after)
  }) + '\n');
  return expected;
}

for (const size of [100, 1000, 3500]) reimbursement(size, 1);
reimbursement(3500, 20);
for (const size of [100, 1000, 3500]) allocation(size, 1, false);
allocation(3500, 100, false);
allocation(3500, 100, true);
