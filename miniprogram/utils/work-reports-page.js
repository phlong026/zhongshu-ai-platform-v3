/** 工作报告卡片并发防串台页面控制器（对齐 platform-todos-page.js 的 sessionGen+postKey+loadGen 守卫）。 */
const http = require('../api/http');
const reportsApi = require('../api/franchise/reports');
const WR = require('./work-reports');

const postKeyOf = post => post ? [post.tenantId || '', post.orgId || '', post.postId || '', post.roleCode || ''].join(':') : '';

function currentPost() {
  try { return http.token() ? require('../api/auth').currentApiPost() : null; }
  catch (_) { return null; }
}

function init(page, key, line, reportType = 'DAILY') {
  page.__wrGen = page.__wrGen || {};
  invalidate(page, key, line, reportType, true);
}

function invalidate(page, key, line, reportType = 'DAILY', reset = false, onChange) {
  page.__wrGen = page.__wrGen || {};
  page.__wrGen[key] = (page.__wrGen[key] || 0) + 1;
  if (reset) {
    const next = WR.initialState(line, reportType);
    page.setData({ [key]: next });
    if (onChange) onChange(next);
  }
}

function load(page, { key, line, mode = 'card', reportType, api = reportsApi, onChange }) {
  const emit = next => { page.setData({ [key]: next }); if (onChange) onChange(next); };
  const post = currentPost();
  const allowed = mode === 'overview' ? WR.canReadOverview(post) : WR.canReadLine(post, line);
  const state = page.data[key] || WR.initialState(line, reportType || 'DAILY');
  const nextType = WR.validType(reportType) ? reportType : (state.reportType || 'DAILY');
  if (!allowed) {
    invalidate(page, key, line, nextType, true, onChange);
    return Promise.resolve();
  }
  const sessionGen = http.sessionGeneration();
  const postKey = postKeyOf(post);
  const sameScope = state.sessionGen === sessionGen && state.postKey === postKey;
  const periodKey = WR.defaultPeriodKey(nextType);
  page.__wrGen = page.__wrGen || {};
  const loadGen = page.__wrGen[key] = (page.__wrGen[key] || 0) + 1;
  const samePeriod = sameScope && state.line === line && state.reportType === nextType && state.periodKey === periodKey;
  const preserve = samePeriod && (mode === 'overview' ? state.overview : state.card);
  emit({
    ...state,
    line,
    reportType: nextType,
    periodKey,
    sessionGen,
    postKey,
    status: preserve ? 'refreshing' : 'loading',
    message: '',
    ...(samePeriod ? {} : { card: null, overview: null })
  });
  const alive = () => page.__wrGen[key] === loadGen && http.sessionGeneration() === sessionGen && postKeyOf(currentPost()) === postKey;
  const req = mode === 'overview' ? api.overview(nextType, periodKey) : api.card(line, nextType, periodKey);
  return Promise.resolve(req).then(raw => {
    if (!alive()) return;
    if (mode === 'overview') {
      const overview = WR.normalizeOverview(raw, { reportType: nextType, periodKey });
      emit({
        ...page.data[key],
        status: overview ? 'ready' : 'empty',
        overview,
        message: overview ? '' : nextType === 'DAILY' ? '日报每日 19:05 汇总' : '本期报告尚未生成'
      });
    } else {
      const card = WR.normalizeCard(raw, { line, reportType: nextType, periodKey, post });
      const dailyAt = WR.LINE_META[line]?.dailyAt || '18:00';
      emit({
        ...page.data[key],
        status: card ? 'ready' : 'empty',
        card,
        message: card ? '' : nextType === 'DAILY' ? '日报每日 ' + dailyAt + ' 自动生成' : '本期报告尚未生成'
      });
    }
  }).catch(err => {
    if (!alive()) return;
    if (WR.isDenied(err)) {
      invalidate(page, key, line, nextType, true, onChange);
      return;
    }
    if (WR.isUnavailable(err)) {
      emit({
        ...page.data[key],
        status: 'unavailable',
        card: null,
        overview: null,
        message: '报告服务暂未开通，将在后端接口上线后自动生成'
      });
      return;
    }
    const prev = mode === 'overview' ? page.data[key]?.overview : page.data[key]?.card;
    emit({
      ...page.data[key],
      status: prev ? 'stale' : 'error',
      message: prev ? '更新失败，显示上次数据' : '报告加载失败，请重试'
    });
  });
}

module.exports = { init, invalidate, load, currentPost, postKeyOf };
