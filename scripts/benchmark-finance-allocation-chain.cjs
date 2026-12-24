'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { performance } = require('node:perf_hooks');

assert(process.argv[2], '请指定 Java 基准生成的 fixture JSON');
const fixture = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const allocation = require('./allocation-candidates-oracle.cjs');
const samples = 31;
const timings = [];
let result;
for (let i = -5; i < samples; i += 1) {
  const start = performance.now();
  result = allocation.candidates(fixture);
  if (i >= 0) timings.push(performance.now() - start);
}
timings.sort((a, b) => a - b);
const percentile = p => Number(timings[Math.ceil(p * timings.length) - 1].toFixed(3));
const candidateIds = new Set(result.items.map(row => String(row.id)));
const serverIds = new Set((fixture.serverResult?.items || []).map(row => String(row.id)));
const visible = row => [String(row.id), row.name, row.originLabel, row.receivedDate,
  String(row.availableAmountCents), String(row.refundedAmountCents)];
assert.deepEqual(fixture.serverResult.items.map(visible), result.items.map(visible));
assert.equal(fixture.serverResult.hint, result.hint);
assert.equal(fixture.serverResult.blocked, result.blocked);
assert.equal(String(fixture.serverResult.remainingCents), String(result.remainingCents));

process.stdout.write(JSON.stringify({
  receiptRows: fixture.receipts.length,
  refundRows: fixture.refunds.length,
  receiptResponseBytes: fixture.receiptResponseBytes,
  refundResponseBytes: fixture.refundResponseBytes,
  totalResponseBytes: fixture.receiptResponseBytes + fixture.refundResponseBytes,
  clientCandidateRows: result.items.length,
  clientP50Ms: percentile(0.5),
  clientP95Ms: percentile(0.95),
  serverCandidateRows: serverIds.size,
  serverResponseBytes: fixture.serverResponseBytes,
  byteReductionPercent: Number((100 * (1 - fixture.serverResponseBytes /
    (fixture.receiptResponseBytes + fixture.refundResponseBytes))).toFixed(3)),
  candidateSetsEqual: candidateIds.size === serverIds.size && [...candidateIds].every(id => serverIds.has(id)),
  ordinaryCandidatePresent: candidateIds.has(fixture.ordinaryCandidateId),
  replacedRefundCandidatePresent: candidateIds.has(fixture.replacedRefundCandidateId),
  deletedRefundCandidatePresent: candidateIds.has(fixture.deletedRefundCandidateId)
}));
