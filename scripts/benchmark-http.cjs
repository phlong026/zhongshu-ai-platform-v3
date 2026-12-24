'use strict';
// PageReadBenchmark exchanges one GET or JSON payload per line. Never write diagnostics on stdout.
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');
const pending = [];
let bytes = 0;
const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
  const { resolve, reject, measured } = pending.shift();
  try {
    if (measured) bytes += Buffer.byteLength(line);
    const result = JSON.parse(line, (key, value, context) =>
      typeof value === 'number' && !Number.isSafeInteger(value) ? context.source : value);
    if (result.code === 409) throw Object.assign(new Error(result.msg), { status: result.code });
    assert.equal(result.code, 0);
    resolve(result.data);
  } catch (error) {
    reject(error);
  }
});

function send(query) {
  return new Promise((resolve, reject) => {
    pending.push({ resolve, reject, measured: query.path !== '/franchise/benchmark/gate' });
    process.stdout.write(JSON.stringify(query) + '\n');
  });
}
const get = (path, params) => send({ path, params });
const pay = (path, payment, key) => send({ path, payment, key });
function run(main) {
  main().catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; })
    .finally(() => { lines.close(); process.stdin.destroy(); });
}
module.exports = { get, pay, run, pending, bytes: () => bytes, reset: () => { bytes = 0; } };
