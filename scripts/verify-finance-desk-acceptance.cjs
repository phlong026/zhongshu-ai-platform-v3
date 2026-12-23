'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { requireCases } = require('./required-role-tests.cjs');

const { LEDGER_BUSINESS_PAIR: ledger, PROJECT_LEDGER_PAIR_FIXTURE: project,
  LEDGER_BUSINESS_BACKEND_SHA: sha } = process.env;
const paired = [ledger, project, sha].some(value => value !== undefined);
if (paired) {
  assert.ok(ledger && project && sha,
    '配对验收需同时提供 LEDGER_BUSINESS_PAIR、PROJECT_LEDGER_PAIR_FIXTURE 和 LEDGER_BUSINESS_BACKEND_SHA');
  assert.match(sha, /^[0-9a-f]{40}$/);
  for (const file of [ledger, project]) {
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).backendSha, sha, '账本数据与后端版本不一致');
  }
}

// 按用例名验证实际执行结果，避免文件级成功掩盖退役、跳过或改名。
requireCases('scripts/verify-finance-workbench-20261117.cjs', [
  '门店首页仅取办理摘要，点击办理后重新取原单，切岗和拒绝访问都阻止旧办理',
]);
requireCases('scripts/verify-finance-allocation-candidates.cjs', [
  'verified refunds reduce the available amount; fully refunded and over-stage amounts are excluded',
  'opening the real workbench form loads only current-contract candidates and keeps the exact receipt ID',
]);
requireCases('scripts/verify-finance-journey.cjs', [
  '流水按日期和原单数字顺序倒排，收付同号时只扣各自有效退款',
  '到账核实回执丢失后冻结原申报账户方式和键，只能原样重试',
  ...(paired ? ['回放 PostgreSQL 真实账本接口的配对数据'] : []),
]);
requireCases('scripts/verify-finance-project-readonly.cjs', [
  '项目负责人的账本金额可切换明细，撤权后清空对应款项',
  ...(paired ? ['真实后端款项明细在小程序保持同一项目、金额口径与授权范围'] : []),
]);
process.stdout.write(paired ? '财务本地验收和两项账本配对回放通过\n' : '财务本地验收通过。未提供配对数据，未执行账本配对回放。\n');
