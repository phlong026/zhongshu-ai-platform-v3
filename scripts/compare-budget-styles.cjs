'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

if (!process.argv[2]) throw new Error('请指定原版小程序仓库的本地目录');
const baseline = path.resolve(process.argv[2], 'miniprogram');
const current = path.resolve(__dirname, '../miniprogram');

function pages(root) {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  return app.subPackages.find(pkg => pkg.root === 'design-migration').pages
    .filter(page => page.startsWith('pages/budget/'));
}

function expanded(root, file, parents = []) {
  assert.ok(!parents.includes(file), '样式循环引用 ' + file);
  const css = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  return css.replace(/@import\s+["']([^"']+)["'];/g, (_, ref) => {
    const target = ref.startsWith('/') ? path.join(root, ref) : path.resolve(path.dirname(file), ref);
    return expanded(root, target, [...parents, file]);
  });
}

const routes = pages(baseline);
assert.ok(routes.length);
assert.deepEqual(pages(current), routes);
for (const page of routes) {
  const file = 'design-migration/' + page + '.wxss';
  assert.equal(expanded(current, path.join(current, file)), expanded(baseline, path.join(baseline, file)), page);
}
process.stdout.write(routes.length + ' 个预算页面展开导入后均与基线一致\n');
