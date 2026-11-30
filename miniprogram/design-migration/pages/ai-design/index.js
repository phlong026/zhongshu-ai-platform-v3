'use strict';
// [2026-12-01 退役缩壳，审计 raw/06 B-4] AI 设计生成器已退役：utils/access.js 对本 route
// 无条件重定向 library（design-retirement.js 已封禁 flat/elevation 等生成 POST）。
// generating/result 两页保留以支持历史任务 resume 深链；本页仅剩守卫跳转壳。
const { protectedPage } = require('../../utils/access');
protectedPage({ data: {} });
