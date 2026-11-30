/**
 * 窗口信息单源：头部组件在首帧就拿到真实状态栏高度。
 * 组件 data 里的默认值会先渲染一帧，再被 attached 里的 setData 改掉——页面每次进入时头部都会跳一下。
 */
let cached = null;
function windowInfo() {
  if (cached) return cached;
  try {
    const app = typeof getApp === 'function' ? getApp() : null;
    cached = (app && app.globalData && app.globalData.windowInfo) || null;
  } catch (error) { cached = null; }
  if (!cached) {
    try { cached = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync(); } catch (error) { cached = null; }
  }
  return cached;
}
/** 状态栏高度（px）；取不到时与历史默认值保持一致 */
function statusBarHeight() {
  const info = windowInfo();
  return (info && info.statusBarHeight) || 20;
}
module.exports = { windowInfo, statusBarHeight };
