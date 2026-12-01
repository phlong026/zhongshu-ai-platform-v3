const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const publicApiBase = 'https://platform.zszhj.com/admin-api';
const oldApiBase = 'https://api2.zszhj.com/admin-api';
const localApiBase = 'http://127.0.0.1:58081/admin-api';

function storage(values) {
  return key => values[key] || '';
}

function loadHttp(platform, values, legacy, fallbackPlatform) {
  global.wx = {
    getStorageSync: storage(values),
    ...(fallbackPlatform !== undefined
      ? {
          getDeviceInfo: () => ({ platform }),
          getSystemInfoSync: () => ({ platform: fallbackPlatform })
        }
      : platform === undefined
      ? {}
      : legacy
      ? { getSystemInfoSync: () => ({ platform }) }
      : { getDeviceInfo: () => ({ platform }) })
  };
  delete require.cache[require.resolve('../miniprogram/api/runtime-base')];
  delete require.cache[require.resolve('../miniprogram/api/http')];
  return require('../miniprogram/api/http');
}

// [2026-12-01] 原 loadWallet 探针随 api/wallet.js 退役删除（审计 raw/06 B-1）：
// 它断言的 walletBase() 对 zs-wallet-base 历史 A 覆写的忽略逻辑已随退役模块一起移除，
// 钱包域现统一走公司积分池（/franchise/company-points，公共基址由下方 8 组 http 断言覆盖）。

(async () => {
  assert.equal(loadHttp('ios', { 'zs-api-base': oldApiBase }).base(), publicApiBase,
    '真机不得读取指向 A 的历史 API 覆写');
  assert.equal(loadHttp('android', { 'zs-api-base': localApiBase }).base(), publicApiBase,
    '真机不得读取回环联调覆写');
  assert.equal(loadHttp('windows', { 'zs-api-base': oldApiBase }).base(), publicApiBase,
    '桌面微信不得读取历史 API 覆写');
  assert.equal(loadHttp('devtools', { 'zs-api-base': localApiBase }).base(), localApiBase,
    '开发者工具仍允许本地联调覆写');
  assert.equal(loadHttp('devtools', { 'zs-api-base': localApiBase }, true).base(), localApiBase,
    '旧基础库通过 getSystemInfoSync 仍可识别开发者工具');
  assert.equal(loadHttp('ios', { 'zs-api-base': localApiBase }, false, 'devtools').base(), publicApiBase,
    'getDeviceInfo 应优先于旧接口的平台结果');
  assert.equal(loadHttp(undefined, { 'zs-api-base': oldApiBase }).base(), publicApiBase,
    '平台能力缺失时应保守使用 B 默认域名');
  assert.equal(loadHttp('ios', {}).base(), publicApiBase,
    '未配置覆写时应继续使用 B 默认域名');

  console.log('公网基址隔离：8 组行为通过');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
