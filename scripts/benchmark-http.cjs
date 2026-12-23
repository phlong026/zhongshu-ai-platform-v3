'use strict';
// PageReadBenchmark exchanges one GET or JSON payload per line. Never write diagnostics on stdout.
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');
const pending = [];
let bytes = 0;
const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
  const { resolve, reject } = pending.shift();
  try {
    bytes += Buffer.byteLength(line);
    const result = JSON.parse(line, (key, value, context) =>
      typeof value === 'number' && !Number.isSafeInteger(value) ? context.source : value);
    assert.equal(result.code, 0);
    resolve(result.data);
  } catch (error) {
    reject(error);
  }
});

function get(path, params) {
  return new Promise((resolve, reject) => {
    pending.push({ resolve, reject });
    process.stdout.write(JSON.stringify({ path, params }) + '\n');
  });
}
function run(main) {
  main().catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; })
    .finally(() => { lines.close(); process.stdin.destroy(); });
}
module.exports = { get, run, pending, bytes: () => bytes, reset: () => { bytes = 0; } };
