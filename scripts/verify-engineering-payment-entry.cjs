const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 工程材料付款入口契约（FE-T8 对齐 2026-12 现状）：
// 工程材料详情不再承载财务付款入口——platform-engineering.recordView 显式投影
// canPay:false（付款权归属财务桌面 payables 流）；材料行 payUrl 统一指向
// /pages/admin/finance-desk/index?view=flows&tab=payables；老板/门店财务保留
// 核对并记录采购金额（canTerms）。旧的“办理付款”直达 admin pay 页已退役。
const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

const engineering = read('miniprogram/utils/platform-engineering.js');
assert(engineering.includes('canPay: false, finance: financeRole'), '工程记录视图不得投影财务付款入口（canPay 恒 false，付款统一走财务桌面）');

const records = read('miniprogram/utils/engineering-records.js');
assert(records.includes("payUrl:q?'/pages/admin/finance-desk/index?view=flows&tab=payables':''"), '材料应付链接须指向财务桌面 payables 流');

const recordPage = read('miniprogram/pages/build/record/index.js');
assert(recordPage.includes("termsRole:!routeReadOnly&&!archived&&granted('terms')&&apiPost?.orgType==='store'&&(O.has(apiRole,'finance')||apiRole==='boss')"), '老板/门店财务保留核对并记录采购金额能力');
assert(!recordPage.includes("canPay=O.has(a.role,'finance')"), '记录页不得自行投影财务付款权');

const recordTemplate = read('miniprogram/pages/build/record/index.wxml');
assert(!recordTemplate.includes('办理付款'), '旧的“办理付款”直达按钮已退役');
assert(recordTemplate.includes('(canPay||item.canSupplement)&&item.payUrl'), '材料行付款入口仅保留补录/登记路径');

console.log('PASS 工程材料付款入口契约：记录页只读投影 canPay:false，付款统一走财务桌面 payables');
