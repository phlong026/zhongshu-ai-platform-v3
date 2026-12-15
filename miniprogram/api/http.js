/**
 * 后端 HTTP 访问层（M2.7 新增）：wx.request 的 Promise 封装。
 * 与离线模式并存——本文件不改动任何现有 utils，页面按模块逐步改调。
 * 认证：Authorization Bearer token；当前岗位：X-Post-Id 请求头；多租户：tenant-id 请求头（默认 1）。
 */
const TOKEN_KEY = 'zs-api-token-v1';
const POST_KEY = 'zs-api-post-v1';
const TENANT_KEY = 'zs-api-tenant-v1';
const RESUME_KEY = 'zs-api-resume-v1';
const USER_KEY = 'zs-api-user-v1';
// 基址单源 config/env.js（B 独立公网域名）；storage `zs-api-base` 仅在开发者工具作本地联调覆写。
// 未配置任何基址时显式失败，绝不静默回落 127.0.0.1 之类的本地地址。
const DEFAULT_BASE = require('../config/env').API_BASE;
const runtimeBase = require('./runtime-base');
const TIMEOUT = 15000;
// [审计 raw/05 补充，Codex 评审 D12] 上传（大文件/弱网）独立默认上限；opts.timeout 可调（120s 封顶）
const UPLOAD_TIMEOUT = 60000;
// M02-T01/I05：岗位失效错误码（后端 PlatformAuthzErrorCodes.POST_NOT_USABLE 1_103_000_002）
// ——token 仍有效而当前岗位被撤/组织停用，与账号失效（401）分属不同恢复路径
const POST_INVALID_CODE = 1103000002;
let unauthorizedHandler = null;
let postInvalidHandler = null;
let postInvalidRecovering = false; // 恢复流进行中：并发岗位失效去抖，恢复完成由 auth.recoverPostInvalid 复位
let sessionGen = 0; // 会话代次：saveSession/clearSession 时 +1；401 处理前校验，防旧请求 401 清掉新会话
let transientToken = null;
let transientResume = null;
let transientUserId = '';
let refreshFlight = null;
// 请求编号：网关（nginx）为每个请求生成并经响应头 X-Request-Id 回传，服务端的访问日志、异常日志、控制台日志都以它串联。
// 失败对象一律带 requestId；仅系统异常（5xx）在提示文案末尾显示短编号，业务校验类提示保持不变。用户报障时报编号即可定位到那一次请求。
const REQUEST_ID_HEADER = 'x-request-id';
const REQUEST_ID_DISPLAY_LENGTH = 12;
function requestIdOf(res) {
  const header = (res && res.header) || {};
  const name = Object.keys(header).find(key => key.toLowerCase() === REQUEST_ID_HEADER);
  const value = name && typeof header[name] === 'string' ? header[name].trim() : '';
  return /^[A-Za-z0-9._-]{1,64}$/.test(value) ? value : '';
}
function rejectWithRequestId(error, res, showInMessage) {
  const requestId = requestIdOf(res);
  if (requestId) {
    error.requestId = requestId;
    if (showInMessage) error.message += '（编号 ' + requestId.slice(0, REQUEST_ID_DISPLAY_LENGTH) + '）';
  }
  return error;
}

// 会话键的同步读取合并：getStorageSync 是同步跨线程调用，页面一次 onShow 里 token/岗位会被读几十次
// （每个请求 4~6 次、每次导航判断 2 次）。同一段同步代码内每个键只真正读一次，微任务结束即失效，
// 因此别处对 storage 的直接写入在下一段同步代码里一定可见；本模块内的写入一律同步写穿。
const storageMemo = { pending: false, values: Object.create(null) };
function scheduleMemoReset() {
  if (storageMemo.pending) return;
  storageMemo.pending = true;
  Promise.resolve().then(() => { storageMemo.pending = false; storageMemo.values = Object.create(null); });
}
function readStorage(key) {
  scheduleMemoReset();
  const values = storageMemo.values;
  if (!(key in values)) values[key] = wx.getStorageSync(key);
  // storage 每次读取都返回新反序列化的数组；这里保持同样语义，调用方拿到的仍是自己的副本。
  const value = values[key];
  return Array.isArray(value) ? value.slice() : value;
}
function writeStorage(key, value) {
  scheduleMemoReset();
  storageMemo.values[key] = value;
  wx.setStorageSync(key, value);
}
function removeStorage(key) {
  scheduleMemoReset();
  delete storageMemo.values[key];
  wx.removeStorageSync(key);
}

function expiryMillis(value) {
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  if (!value) return 0;
  const text = String(value).replace(' ', 'T');
  const parsed = Date.parse(/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(text) ? text + '+08:00' : text);
  return Number.isFinite(parsed) ? parsed : 0;
}

function resumeCredentials() {
  return transientToken !== null ? transientResume : readStorage(RESUME_KEY);
}

function base() {
  return (runtimeBase.devtoolsStorage('zs-api-base') || DEFAULT_BASE).replace(/\/$/, '');
}

function token() {
  return transientToken !== null ? transientToken : (readStorage(TOKEN_KEY) || '');
}

function currentPostId() {
  return readStorage(POST_KEY) || '';
}

/** 来自登录结果的账号标识；兼容已有自动登录凭据，不使用任职或昵称缓存推测。 */
function currentUserId() {
  if (!token()) return '';
  const saved = resumeCredentials();
  const id = transientToken !== null ? transientUserId : readStorage(USER_KEY) || (saved && saved.userId);
  return id == null ? '' : String(id);
}

function resetProfile(userId) {
  try { require('../utils/account').resetProfile(userId); } catch (_) { /* 读缓存时仍校验账号归属。 */ }
}

function tenantId() {
  return readStorage(TENANT_KEY) || '1';
}

function saveSession(next) {
  if (next.token) {
    // 真正重新登录不继承旧资料；续期和同账号切岗不走这一分支。
    const userId = next.userId == null ? '' : String(next.userId);
    resetProfile(userId);
    transientToken = null;
    transientResume = null;
    transientUserId = '';
    removeStorage(RESUME_KEY);
    removeStorage(USER_KEY);
    const credentials = next.refreshToken && next.userId !== undefined
      ? { refreshToken: next.refreshToken, userId: next.userId, expiresAt: expiryMillis(next.expiresTime) } : null;
    if (next.remember === false) {
      removeStorage(TOKEN_KEY);
      transientToken = next.token;
      transientResume = credentials;
      transientUserId = userId;
    } else {
      writeStorage(TOKEN_KEY, next.token);
      if (userId) writeStorage(USER_KEY, userId);
      if (credentials) writeStorage(RESUME_KEY, credentials);
    }
  }
  if (next.postId !== undefined) writeStorage(POST_KEY, next.postId);
  if (next.tenantId !== undefined) writeStorage(TENANT_KEY, String(next.tenantId));
  sessionGen += 1;
}

function clearSession() {
  try { require('../utils/design-case-images').clear(); } catch (_) { /* Cache cleanup is best effort. */ }
  transientToken = null;
  transientResume = null;
  transientUserId = '';
  removeStorage(TOKEN_KEY);
  removeStorage(RESUME_KEY);
  removeStorage(USER_KEY);
  removeStorage(POST_KEY);
  sessionGen += 1;
  resetProfile();
}

/** 当前会话代次（页面加载请求据此做有效性校验） */
function sessionGeneration() {
  return sessionGen;
}

/** 会话代次守卫（M02-T02/M11-T02 页面异步链通用）：发起时捕获，返回是否仍同会话的判定函数 */
function sessionGuard() {
  const gen = sessionGen;
  return () => gen === sessionGen;
}

const requestSeqs = {};
/** 请求序号守卫（Codex R1 P2：同会话内重叠刷新——后发起的请求链胜出，旧响应丢弃；
 * 分域避免消息/资料等不同域刷新互相使对方过期）。每次调用序号+1，返回 alive() 判定。 */
function sequenceGuard(domain) {
  const key = domain || 'default';
  const seq = (requestSeqs[key] = (requestSeqs[key] || 0) + 1);
  return () => seq === requestSeqs[key];
}

/** 组合守卫（Codex R2 P2：序号须与会话代次同时校验——换会话/退出后同域未发起新请求时，
 * 序号不变而旧响应仍有效；此守卫捕获双值，任一失配即丢弃）。页面异步链统一使用。 */
function requestGuard(domain) {
  const key = domain || 'default';
  const gen = sessionGen;
  const seq = (requestSeqs[key] = (requestSeqs[key] || 0) + 1);
  return () => gen === sessionGen && seq === requestSeqs[key];
}

/** 401 时的回调（登录页注册，用于引导重新登录）；不设置则只报错 */
function onUnauthorized(handler) {
  unauthorizedHandler = handler;
}

/** 岗位失效回调（M02-T01/I05：auth.recoverPostInvalid 注册；参数=失效的 postId） */
function onPostInvalid(handler) {
  postInvalidHandler = handler;
}

/** 恢复流结束复位（auth.recoverPostInvalid 在成功/失败两路都必须调用） */
function endPostInvalidRecovery() {
  postInvalidRecovering = false;
}

/** 会话已不可用通知（岗位失效无替代/恢复失败时由 auth 层调用，复用 401 的登录引导链） */
function notifySessionExpired() {
  if (unauthorizedHandler) unauthorizedHandler();
}

/** 账号失效统一处理（HTTP401 与 body401 同契约）：钱包域隔离、旧会话静默、当前会话清场+引导登录 */
function handleUnauthorized(requestSessionGen, opts, reject) {
  // 独立会话（如钱包 token）的 401 只报错，绝不动平台会话
  if (opts && opts.skipSessionGuard) {
    reject({ code: 401, message: '会话无效或已过期' });
    return;
  }
  // 仅当请求所属会话仍是当前会话时才清会话并通知；旧会话的 401 静默丢弃
  if (requestSessionGen === sessionGen) {
    clearSession();
    if (unauthorizedHandler) unauthorizedHandler();
    reject({ code: 401, message: '登录已过期，请重新登录' });
  } else {
    reject({ code: 401, silent: true, message: '旧会话请求已忽略' });
  }
}

// 复用后端已有的 30 天刷新凭据；正文表单传输，不把凭据放进 URL，也不保存密码。
function refreshSession(generation) {
  const credentials = resumeCredentials();
  if (generation !== sessionGen || !credentials || !credentials.refreshToken || !token()) {
    return Promise.reject({ code: 401, silent: true, message: '旧会话请求已忽略' });
  }
  if (refreshFlight && refreshFlight.generation === generation) return refreshFlight.promise;
  // 切岗会改变代次。同一刷新凭据的旧请求结束后再续期，避免两个服务端续期相互吊销令牌。
  if (refreshFlight && refreshFlight.refreshToken === credentials.refreshToken) {
    return refreshFlight.promise.catch(() => {}).then(() => refreshSession(generation));
  }
  const flight = { generation, refreshToken: credentials.refreshToken };
  flight.promise = new Promise((resolve, reject) => {
    wx.request({
      url: base() + '/system/auth/refresh-token',
      method: 'POST',
      data: 'refreshToken=' + encodeURIComponent(credentials.refreshToken),
      timeout: TIMEOUT,
      header: { 'content-type': 'application/x-www-form-urlencoded', 'tenant-id': tenantId() },
      success(res) {
        if (generation !== sessionGen) return reject({ code: 401, silent: true, message: '旧会话请求已忽略' });
        const body = res.data;
        const result = body && body.data;
        if (res.statusCode >= 200 && res.statusCode < 300 && body && body.code === 0
            && result && result.accessToken && result.refreshToken
            && String(result.userId) === String(credentials.userId)) {
          // 同一用户续期不改变岗位或会话代次；退出、切岗、换账号会使在途续期作废。
          const next = { refreshToken: result.refreshToken, userId: result.userId, expiresAt: expiryMillis(result.expiresTime) };
          if (transientToken !== null) { transientToken = result.accessToken; transientResume = next; }
          else { writeStorage(TOKEN_KEY, result.accessToken); writeStorage(RESUME_KEY, next); }
          resolve();
          return;
        }
        const code = body && body.code !== undefined ? body.code : res.statusCode;
        // [审计 raw/05 补充，Codex 评审 D12] 404 与 5xx/429 同类：多为后端滚动发布或网关缺路由，
        // 凭据本身大概率仍有效——保留会话进入可重试态；只有后端明确拒绝（当前 400/401 口径）
        // 才清会话。将来后端提供稳定的“凭据失效”错误码后在此收紧。
        const fault = res.statusCode >= 500 && res.statusCode < 600 || Number(code) >= 500 && Number(code) < 600;
        if (fault || res.statusCode >= 600 || res.statusCode === 429 || res.statusCode === 404) {
          const error = { code, message: '自动登录暂未完成，请稍后重试' };
          if (fault) {
            rejectWithRequestId(error, res, true);
            error.resumeId = error.requestId;
          }
          reject(error);
          return;
        }
        handleUnauthorized(generation, null, reject);
      },
      fail() { reject(generation === sessionGen ? { code: -1, message: '网络异常，请稍后重试' } : { code: 401, silent: true }); }
    });
  }).finally(() => { if (refreshFlight === flight) refreshFlight = null; });
  refreshFlight = flight;
  return flight.promise;
}

function canResume(opts) {
  return !(opts && (opts.skipSessionGuard || opts.skipRefresh || opts.base)) && !!token() && !!resumeCredentials();
}

function resumeBeforeRequest(opts) {
  const saved = resumeCredentials();
  return canResume(opts) && !(opts && opts.resumed) && saved.expiresAt && saved.expiresAt <= Date.now() + 30000;
}

function retryUnauthorized(generation, sentToken, opts, retry, resolve, reject) {
  if (generation === sessionGen && canResume(opts) && !(opts && opts.resumed)) {
    const ready = sentToken !== token() ? Promise.resolve() : refreshSession(generation);
    ready.then(() => {
      if (generation !== sessionGen) throw { code: 401, silent: true, message: '旧会话请求已忽略' };
      return retry(Object.assign({}, opts, { resumed: true }));
    }).then(resolve, reject);
    return;
  }
  handleUnauthorized(generation, opts, reject);
}

function request(method, path, data, extraHeader, opts) {
  const requestSessionGen = sessionGen;
  // 登录与公开查询不依赖旧账号，也不能触发旧账号续登抢占新登录。
  if (/^\/platform\/auth\/(login-policy|account\/matches|account\/login|wechat-login|sms\/send|sms\/login)$/.test(path)
      || path === '/system/auth/refresh-token') opts = Object.assign({}, opts, { skipRefresh: true, skipSessionGuard: true, anonymous: true });
  const baseUrl = (opts && opts.base ? opts.base : base());
  if (!baseUrl) {
    return Promise.reject({ code: -1, message: 'API 基址未配置：请在 config/env.js 填入生产域名，或经 storage zs-api-base 覆写联调地址' });
  }
  if (resumeBeforeRequest(opts)) return refreshSession(requestSessionGen).then(() => {
    if (requestSessionGen !== sessionGen) throw { code: 401, silent: true, message: '旧会话请求已忽略' };
    return request(method, path, data, extraHeader, Object.assign({}, opts, { resumed: true }));
  });
  const sentToken = opts && opts.anonymous ? '' : token();
  // 同一次请求里 token/岗位/租户各只读一次 storage。
  const sentPostId = opts && opts.anonymous ? '' : currentPostId();
  const sentTenantId = tenantId();
  const unauthorized = (resolve, reject) => retryUnauthorized(requestSessionGen, sentToken, opts,
    next => request(method, path, data, extraHeader, next), resolve, reject);
  return new Promise((resolve, reject) => {
    wx.request({
      url: baseUrl + path,
      method,
      data,
      timeout: Math.max(TIMEOUT, Math.min(120000, Number(opts && opts.timeout) || TIMEOUT)),
      header: Object.assign(
        { 'content-type': 'application/json', 'tenant-id': sentTenantId },
        sentToken ? { Authorization: 'Bearer ' + sentToken } : {},
        sentPostId ? { 'X-Post-Id': sentPostId } : {},
        extraHeader || {}
      ),
      success(res) {
        if (res.statusCode === 401) {
          unauthorized(resolve, reject);
          return;
        }
        const body = res.data;
        // M02-T01/I02：后端认证入口以 HTTP200+body.code=401 返回认证失败（未设 HTTP 状态码）——与 HTTP401 同契约处理
        if (body && body.code === 401) {
          unauthorized(resolve, reject);
          return;
        }
        // M02-T01/I05：岗位失效（token 仍有效）——触发恢复流回调刷新任职；钱包域与旧会话不触发
        if (body && body.code === POST_INVALID_CODE) {
          if (!(opts && opts.skipSessionGuard) && requestSessionGen === sessionGen
              && postInvalidHandler && !postInvalidRecovering) {
            postInvalidRecovering = true;
            try {
              postInvalidHandler(currentPostId()); // 恢复流负责最终 endPostInvalidRecovery 复位
            } catch (e) {
              postInvalidRecovering = false; // handler 同步异常：复位去抖，后续失效可再触发（Codex R1 P2）
            }
          }
          reject({ code: body.code, postInvalid: true, message: (body && body.msg) || '工作身份无效或已被撤销，请重新选择' });
          return;
        }
        if (res.statusCode >= 200 && res.statusCode < 300 && body && body.code === 0) {
          resolve(body.data);
          return;
        }
        reject(rejectWithRequestId({
          code: body && body.code !== undefined ? body.code : res.statusCode,
          message: (body && body.msg) || ('请求失败（HTTP ' + res.statusCode + '）'),
          data: body && body.data,
          ...(opts?.includeHttpStatus ? {statusCode:res.statusCode} : {})
        }, res, res.statusCode >= 500 || (!!body && Number(body.code) === 500)));
      },
      fail(err) {
        reject({ code: -1, message: (err && err.errMsg) || '网络异常，请稍后重试' });
      }
    });
  });
}

/**
 * 文件上传（基-1 通道）：wx.uploadFile 的 Promise 封装，契约与 request 对齐。
 * 后端：POST /infra/file/upload（multipart，字段 file；formData.directory 可选），data 返回 URL 字符串。
 * 401/body401/岗位失效与 request 同契约处理；响应体为 JSON 字符串须显式解析。
 * [审计 raw/05 补充，Codex 评审 D12] 令牌/岗位单次快照；预续期重试保留原 opts；
 * 大文件独立默认超时（60s，120s 封顶）；网络层失败标记可重试。
 */
function upload(path, filePath, formData, opts) {
  const requestSessionGen = sessionGen;
  if (!base()) {
    return Promise.reject({ code: -1, message: 'API 基址未配置：请在 config/env.js 填入生产域名，或经 storage zs-api-base 覆写联调地址' });
  }
  if (resumeBeforeRequest(opts)) return refreshSession(requestSessionGen).then(() => {
    if (requestSessionGen !== sessionGen) throw { code: 401, silent: true, message: '旧会话请求已忽略' };
    return upload(path, filePath, formData, Object.assign({}, opts, { resumed: true }));
  });
  const sentToken = token();
  const sentPostId = currentPostId();
  const unauthorized = (resolve, reject) => retryUnauthorized(requestSessionGen, sentToken, opts,
    next => upload(path, filePath, formData, next), resolve, reject);
  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url: base() + path,
      filePath,
      name: 'file',
      formData,
      timeout: Math.max(UPLOAD_TIMEOUT, Math.min(120000, Number(opts && opts.timeout) || UPLOAD_TIMEOUT)),
      header: Object.assign(
        { 'tenant-id': tenantId() },
        sentToken ? { Authorization: 'Bearer ' + sentToken } : {},
        sentPostId ? { 'X-Post-Id': sentPostId } : {}
      ),
      success(res) {
        if (res.statusCode === 401) {
          unauthorized(resolve, reject);
          return;
        }
        let body = null;
        try { body = typeof res.data === 'string' ? JSON.parse(res.data) : res.data; } catch (e) { body = null; }
        if (body && body.code === 401) {
          unauthorized(resolve, reject);
          return;
        }
        // [D12-3] 岗位失效（token 仍有效）→ 触发恢复流，与 request 同契约
        if (body && body.code === POST_INVALID_CODE && requestSessionGen === sessionGen
            && postInvalidHandler && !postInvalidRecovering) {
          postInvalidRecovering = true;
          try {
            postInvalidHandler(currentPostId());
          } catch (e) {
            postInvalidRecovering = false;
          }
        }
        if (res.statusCode >= 200 && res.statusCode < 300 && body && body.code === 0) {
          resolve(body.data);
          return;
        }
        reject(rejectWithRequestId({
          code: body && body.code !== undefined ? body.code : res.statusCode,
          postInvalid: !!(body && body.code === POST_INVALID_CODE),
          message: (body && body.msg) || ('上传失败（HTTP ' + res.statusCode + '）')
        }, res, res.statusCode >= 500 || (!!body && Number(body.code) === 500)));
      },
      fail(err) {
        reject({ code: -1, retryable: true, message: (err && err.errMsg) || '网络异常，请稍后重试' });
      }
    });
  });
}

module.exports = {
  TOKEN_KEY,
  POST_KEY,
  base,
  token,
  currentPostId,
  currentUserId,
  tenantId,
  // 会话键的统一读写口（auth.js 的任职缓存同样走这里），与上面的同步读取合并保持一致。
  readStorage,
  writeStorage,
  removeStorage,
  sessionGeneration,
  sessionGuard,
  sequenceGuard,
  requestGuard,
  saveSession,
  clearSession,
  onUnauthorized,
  onPostInvalid,
  endPostInvalidRecovery,
  notifySessionExpired,
  request,
  upload,
  get: (path, params, opts) => request('GET', path, params, undefined, opts),
  post: (path, data, extraHeader, opts) => request('POST', path, data, extraHeader, opts),
  put: (path, data, extraHeader) => request('PUT', path, data, extraHeader),
  del: (path, data, extraHeader) => request('DELETE', path, data, extraHeader)
};
