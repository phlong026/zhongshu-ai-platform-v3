const nav = require('./workbench-nav');
const http = require('../api/http'), auth = require('../api/auth');
const current = () => getCurrentPages().slice(-1)[0];
const TAP_WINDOW = 72; // 毫秒。只合并底栏意图，不延迟其他交互。
let staged, flight;

function signature(tabs) {
  const p = auth.currentApiPost() || {};
  return JSON.stringify([http.sessionGeneration(), p.tenantId, p.orgId, p.postId,
    p.roleCode, p.orgType, tabs.map(t => [t.index, t.key, t.url, t.native])]);
}

function matches(page, tab) {
  const [route, query = ''] = tab.url.split('?');
  return route === '/' + page?.route && query.split('&').filter(Boolean).every(part => {
    const [key, value = ''] = part.split('=');
    return String(page.options?.[decodeURIComponent(key)] || '') === decodeURIComponent(value);
  });
}

function cancelTap() {
  if (staged) clearTimeout(staged.timer);
  staged = null;
}

function hide(bar) {
  bar.__workspaceHidden = true;
  bar.__workspacePage = null;
  if (staged?.bar === bar) cancelTap();
  if (flight?.bar === bar) flight.left = true;
  if (flight?.destination === bar) release(flight);
}

function show(bar) {
  bar.__workspaceHidden = false;
  const page = current();
  bar.__workspacePage = page;
  if (staged && staged.source === page && !staged.bar) staged.bar = bar;
  // 微信 complete 可能先于新页入栈。等可见页绑定底栏，不能在旧页重放点击。
  const request = flight;
  if (!request || !page) return;
  if (matches(page, request.tab)) {
    request.destination = bar;
    if (request.completed) finish(request);
  } else if (page !== request.source || request.left) release(request);
}

function release(request) {
  clearTimeout(request.expiry);
  request.state.workspaceNavigating = false;
  delete request.state.workspacePending;
  flight = null;
}

function finish(request, failed = false) {
  if (flight !== request) return;
  const page = current(), tabs = nav().tabs;
  if (!page || request.scope !== signature(tabs)) return release(request);
  const arrived = matches(page, request.tab);
  if (!failed && !arrived && page === request.source) {
    request.completed = true;
    return;
  }
  const pending = request.state.workspacePending;
  release(request);
  if (failed) {
    if (page !== request.source || request.bar?.__workspaceHidden) return;
    wx.showToast({ title: '页面切换失败，请重试', icon: 'none' });
  } else if (!arrived) return; // 返回、卸载或其他入口接管了页面。
  if (!pending || pending.index === request.tab.index) return;
  const next = tabs.find(t => t.index === pending.index);
  if (!next || (failed && pending.index === request.selected)) return;
  // 以实际落点决定路由，不能用上一个页面的 nested，也不能向旧底栏回写选中值。
  const nested = failed ? request.nested : !request.tab.native;
  stage({ tab: next, source: page, nested, scope: request.scope, state: request.state,
    bar: failed ? request.bar : request.destination,
    selected: failed ? request.selected : request.tab.index });
}

function openTab(request) {
  const { source, tab, nested, state } = request;
  // true 仅表示当前页已接管（也可能正在保存或无权限）。高亮只由页面的
  // active-index / active 或已提交的原生路由驱动，绝不根据点击提前写 selected。
  if (source.switchWorkspaceTab?.(tab)) return;
  if (matches(source, tab) && !source.hasWorkspaceSubpage?.()) return;
  flight = request;
  state.workspaceNavigating = true;
  // 极端情况下运行时没有回调，也只解除本次锁，不自动重放旧意图。
  request.expiry = setTimeout(() => { if (flight === request) release(request); }, 5000);
  const options = { url: tab.url, fail: () => finish(request, true), complete: () => finish(request) };
  try {
    if (tab.native) return wx.switchTab(options);
    if (nested) return wx.redirectTo(options);
    return wx.navigateTo(options);
  } catch (_) { finish(request, true); }
}

function select(index, nested, selected, bar) {
  const source = current();
  if (!source || bar?.__workspaceHidden || (bar?.__workspacePage && bar.__workspacePage !== source)) return;
  const tabs = nav().tabs, tab = tabs.find(t => t.index === index);
  if (!tab || bar?.data?.hidden) return;
  // 总部管理员和财务共用 21/22，但它们不是相同目的地。
  const rendered = bar?.data?.tabs;
  if (rendered?.length && !rendered.some(t => t.index === index && t.key === tab.key && t.url === tab.url)) return;
  const state = getApp().globalData, scope = signature(tabs);
  if (flight && (flight.scope !== scope || flight.state !== state ||
      (flight.source !== source && !matches(source, flight.tab)))) release(flight);
  if (flight) {
    state.workspacePending = { index };
    return;
  }
  stage({ tab, source, nested, selected, bar, state, scope });
}

// setData 会先改宿主页的数据，底栏属性 observer 可能晚一帧甚至数帧。
// 读同一份 WXML 绑定值辨别已提交视图；只用于判定意图，不反写底栏。
// 被保存锁/未就绪拦下的切换不会改页面数据，不能把 true 当作切换成功。
function committedIndex(page, tabs, fallback) {
  if (!page.switchWorkspaceTab || !page.data) return fallback;
  const { navigationIndex, activeIndex, area, view } = page.data;
  if (navigationIndex != null) return navigationIndex;
  if (activeIndex != null) return activeIndex;
  if (area) return tabs.find(t => t.key === 'owner-' + area)?.index ?? fallback;
  if (!view || !tabs.some(t => t.key === 'finance-home')) return fallback;
  const key = view === 'profile' ? 'profile' : ['desk', 'tasks'].includes(view) ? 'finance-home' : 'finance-books';
  return tabs.find(t => t.key === key)?.index ?? fallback;
}

function stage(request) {
  // 初次点按与微信在途积压的意图共用窗口；点回当前栏即取消未下发的跳转。
  cancelTap();
  const { tab, source, scope } = request;
  const selected = request.selected = committedIndex(source, nav().tabs, request.selected);
  if (tab.index === selected && !source.hasWorkspaceSubpage?.()) return;
  staged = request;
  request.timer = setTimeout(() => {
    if (staged !== request) return;
    staged = null;
    const bar = request.bar;
    const tabs = nav().tabs;
    if (source !== current() || scope !== signature(tabs) || bar?.__workspaceHidden || bar?.data?.hidden) return;
    if (committedIndex(source, tabs, bar?.data?.selected ?? selected) !== selected) return;
    openTab(request);
  }, TAP_WINDOW);
}

module.exports = { select, show, hide };
