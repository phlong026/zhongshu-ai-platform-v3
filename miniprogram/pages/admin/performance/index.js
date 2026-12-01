const page = require('../owner-page')('performance');
const loadHistory = page.onLoad;
const showHistory = page.onShow;
page.onLoad = function(options = {}) {
  this.historyMode = options.history === '1';
  if (!this.historyMode) return wx.redirectTo({ url:'/pages/admin/tasks/index?view=team' });
  loadHistory.call(this, options);
};
page.onShow = function() { if (this.historyMode) showHistory.call(this); };
// [2026-12-01 清理，审计 raw/05 C-28] 原此处还有一个只含注释的死 onShow 包装（无任何逻辑），已移除。
// R3 P1-A 的降级判定在 refreshPlatView 内自动完成（platDegraded=local / 平台健康=api），不硬编码 mixed。
Page(page);
