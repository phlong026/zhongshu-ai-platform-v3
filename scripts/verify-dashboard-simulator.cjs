const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// FE-T8 对齐（2026-12）：本脚本原为微信开发者工具里的工作台走查（A.seed 演示身份 +
// 李女士/陈先生演示数据 + automator 真机事件），演示链已随切生产剔除批退役，无法离线复现。
// 改为钉住工作台的现行静态契约：五 Tab 顺序、创作入口路由映射、目标页存在、课程续学能力。
const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const app = JSON.parse(read('miniprogram/app.json'));

// 1. 五工作台 Tab 与顺序保持不变（原走查按 home/business/engineering/management/profile 切换）
assert.deepEqual((app.tabBar && app.tabBar.list || []).map(item => item.pagePath),
  ['pages/home/index', 'pages/business/index', 'pages/engineering/index', 'pages/management/index', 'pages/profile/index'],
  '工作台五 Tab 及顺序回归');

// 2. 创作入口路由映射（business 工作台 creation 卡 → 目标页），与原走查期望一致
const dashboard = read('miniprogram/utils/dashboard.js');
const routesBlock = dashboard.match(/const creationRoutes = \{([^}]*)\}/);
assert(routesBlock, 'dashboard 需保留 creationRoutes 路由映射');
const routes = Object.fromEntries([...routesBlock[1].matchAll(/([A-Za-z]+)\s*:\s*'([^']+)'/g)].map(row => [row[1], row[2]]));
assert.equal(routes.remix, '/pages/creation/index');
assert.equal(routes.digital, '/pages/studio/index?view=digital');
assert.equal(routes.video, '/pages/ai-video/index');
assert.equal(routes.works, '/pages/studio/index?view=works');
for (const route of Object.values(routes)) {
  const pagePath = route.split('?')[0].replace(/^\//, '');
  assert(fs.existsSync(path.join(root, 'miniprogram', pagePath + '.js')), '创作入口目标页存在：' + pagePath);
}

// 3. 业务工作台创作卡暴露 remix/digital/video 三个入口动作
const businessPage = read('miniprogram/pages/business/index.js');
for (const action of ['remix', 'digital', 'video']) assert(businessPage.includes("action: '" + action + "'"), '业务工作台创作卡缺入口：' + action);
assert(read('miniprogram/pages/business/index.wxml').includes('bindtap="openAction"'), '创作卡经 openAction 分发');

// 4. 管理与工程目标页仍存在（管理项目收支走 admin project 视图）
assert(fs.existsSync(path.join(root, 'miniprogram/pages/management/index.js')));
assert(fs.existsSync(path.join(root, 'miniprogram/pages/engineering/index.js')));
assert(fs.existsSync(path.join(root, 'miniprogram/pages/admin/index.js')));

// 5. 课程续学能力保持：account 页 continueCourse 处理器 + AI 视频课程目录非空（原走查断言 8 节）
assert(read('miniprogram/pages/account/index.js').includes('continueCourse'), '课程续学入口保留在 account 页');
const catalog = require(path.join(root, 'miniprogram/utils/learning-catalog.js'));
assert(Array.isArray(catalog.chapters && catalog.chapters['ai-video']) && catalog.chapters['ai-video'].length === 8, 'AI 视频课程目录保持 8 节');

console.log('PASS 工作台导航、创作入口路由与管理/课程目标页契约（dashboard 回归）');
