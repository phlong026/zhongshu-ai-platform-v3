/**
 * 冷启动预下载。首页是所有登录用户的冷启动入口：先复核任职（/platform/posts/mine），再跳到分包里的工作台。
 * 这里用上次登录的岗位提前下载落地工作台所在分包，与任职复核并行，不再串行等待。
 * 缓存岗位只决定"预取哪个包"，不参与授权判断；预取错了只是多下载一次，不影响复核后的跳转结果。
 */
// 与 app.json subPackages.root 保持一致（verify-launch-experience.cjs 校验两者相等）。
const ROOTS = ['pages/design','pages/workflow','pages/contract-documents','pages/build','pages/account','pages/admin','pages/growth','pages/studio','pages/creation','pages/ai-video','pages/wallet','design-migration','pages/home-metrics','pages/customer-flow','pages/headquarters','pages/external-entrust','pages/external-handover'];
// 仅合并在途和已成功的预取；失败不自旋，下一次进入时可重试。
const started = new Map();

/** 页面路径所属分包 root；主包页面返回空串 */
function packageOf(url) {
  const file = String(url || '').split('?')[0].replace(/^\/+/, '');
  return ROOTS.filter(root => file === root || file.startsWith(root + '/')).sort((a, b) => b.length - a.length)[0] || '';
}

/** 上次登录岗位的落地工作台（导航第一项）所在分包；没有可用岗位时返回空串 */
function landingPackage(post) {
  const organization = require('./organization');
  const context = organization.apiContext(post);
  if (!context) return '';
  const landing = organization.navigation(context).tabs[0];
  return packageOf(landing && landing.url);
}

/** 发起预下载，返回本次实际发起的分包；环境不支持或已发起过的静默跳过 */
function preload(names) {
  if (typeof wx === 'undefined' || typeof wx.loadSubpackage !== 'function') return [];
  const launched = [];
  for (const name of names || []) {
    if (!name || started.has(name)) continue;
    const request = {};
    started.set(name, request);
    const fail = () => { if (started.get(name) === request) started.delete(name); };
    try {
      wx.loadSubpackage({ name, fail });
      launched.push(name);
    } catch (error) { fail(); }
  }
  return launched;
}

module.exports = { ROOTS, packageOf, landingPackage, preload };
