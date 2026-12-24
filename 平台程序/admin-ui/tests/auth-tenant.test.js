const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const vueRouter = require('vue-router')
const pinia = require('pinia')

function evaluate(file, env, mocks, globals = {}) {
  const source = fs
    .readFileSync(path.join(__dirname, '../src', file), 'utf8')
    .replaceAll('import.meta.env', 'testEnv')
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    testEnv: env,
    console,
    ...globals,
    require(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name]
      throw new Error('Unmocked: ' + name)
    }
  })
  return module.exports
}
function auth(env, cachedTenant = 99) {
  return evaluate('utils/auth.ts', env, {
    '@/hooks/web/useCache': {
      useCache: () => ({ wsCache: { get: () => cachedTenant } }),
      CACHE_KEY: { TenantId: 'tenant' }
    }
  })
}
function navigation(env, pageHref, storage = new Map()) {
  const redirects = []
  const listeners = {}
  const page = new URL(pageHref)
  const window = {
    location: {
      href: pageHref,
      assign: (href) => redirects.push(href),
      replace: (href) => redirects.push(href),
      reload: () => redirects.push(page.pathname + page.search + page.hash)
    },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value)
    },
    addEventListener: (name, fn) => {
      listeners[name] = fn
    }
  }
  const history = vueRouter.createMemoryHistory(env.VITE_BASE_PATH)
  history.replace(page.pathname.slice(history.base.length) + page.search + page.hash)
  const router = evaluate(
    'router/index.ts',
    env,
    {
      'vue-router': { ...vueRouter, createWebHistory: () => history },
      './modules/remaining': {
        __esModule: true,
        default: [{ path: '/:pathMatch(.*)*', component: {} }]
      },
      './modules/fr': { __esModule: true, default: [] }
    },
    { window, setTimeout, clearTimeout }
  )
  return { redirects, listeners, window, router }
}

function transport(
  env,
  platform = { postId: '', generation: 0 },
  refreshToken = 'test-refresh',
  pageHref = 'https://app.example/fr/identity'
) {
  let request, response, responseError
  let identityClears = 0
  let tokenRemovals = 0
  const { redirects, router, window } = navigation(env, pageHref)
  if (!platform.initial) {
    router.default.currentRoute.value = router.default.resolve(
      router.default.options.history.location
    )
  }
  const messages = []
  let confirmations = 0
  const posts = []
  const replays = []
  const client = async (config) => {
    replays.push(config)
    return config
  }
  client.interceptors = {
    request: {
      use: (fn) => {
        request = fn
      }
    },
    response: {
      use: (fn, onError) => {
        response = fn
        responseError = onError
      }
    }
  }
  const axios = {
    create: () => client,
    defaults: { headers: { common: {} } },
    post: async (...args) => {
      posts.push(args)
      if (platform.refreshFailure) return { data: { code: 401, data: null } }
      return { data: { data: { accessToken: 'refreshed', refreshToken: 'refresh' } } }
    }
  }
  const credentials = {
    ...auth(env),
    getAccessToken: () => platform.token ?? 'test-token',
    getRefreshToken: () => refreshToken,
    getVisitTenantId: () => 88,
    removeToken: () => {
      tokenRemovals++
      platform.token = ''
      refreshToken = ''
    },
    setToken: (value) => {
      platform.token = value.accessToken
    }
  }
  const transportModule = evaluate(
    'config/axios/service.ts',
    env,
    {
      axios,
      'element-plus': {
        ElMessage: { error: (message) => messages.push(message) },
        ElNotification: { error() {} },
        ElMessageBox: {
          confirm: async () => {
            confirmations++
          }
        }
      },
      qs: {},
      '@/config/axios/config': { config: { base_url: '/admin-api', result_code: 0 } },
      '@/utils/auth': credentials,
      './errorCode': {},
      '@/router': router,
      '@/hooks/web/useCache': { deleteUserCache: () => platform.cache?.clear() },
      '@/utils/encrypt': { ApiEncrypt: { getEncryptHeader: () => 'x-encrypted' } },
      '@/utils/platformIdentity': {
        currentPostId: () => platform.postId,
        postGeneration: () => platform.generation,
        isCurrentGeneration: (value) => value === platform.generation,
        isPostScopedUrl: (url) => String(url).includes('/platform/org/'),
        clearPlatformIdentity: () => identityClears++,
        portalMode: () => platform.mode || 'admin',
        setPortalMode() {}
      }
    },
    {
      useI18n: () => ({ t: (value) => value }),
      window
    }
  )
  return {
    request,
    response,
    responseError,
    transportModule,
    router,
    credentials,
    replays,
    messages,
    posts,
    axios,
    redirects,
    confirmations: () => confirmations,
    identityClears: () => identityClears,
    tokenRemovals: () => tokenRemovals
  }
}

test('单租户使用部署配置，不继承旧的其他租户缓存', () => {
  assert.equal(
    auth({ VITE_APP_TENANT_ENABLE: 'false', VITE_APP_TENANT_ID: '1' }).getTenantId(),
    '1'
  )
  assert.equal(
    auth({ VITE_APP_TENANT_ENABLE: 'false', VITE_APP_TENANT_ID: '42' }).getTenantId(),
    '42'
  )
  assert.equal(auth({ VITE_APP_TENANT_ENABLE: 'false' }).getTenantId(), '1')
})
test('多租户保持选择的租户，不被单租户配置覆盖', () => {
  assert.equal(auth({ VITE_APP_TENANT_ENABLE: 'true', VITE_APP_TENANT_ID: '1' }).getTenantId(), 99)
})
test('真实请求拦截器：单租户登录带租户，不带旧令牌或跨租户访问头', () => {
  const app = transport({ VITE_APP_TENANT_ENABLE: 'false', VITE_APP_TENANT_ID: '1' })
  const request = app.request({ url: '/system/auth/login', method: 'post', headers: {} })
  assert.equal(request.headers['tenant-id'], '1')
  assert.equal(request.headers.Authorization, undefined)
  assert.equal(request.headers['visit-tenant-id'], undefined)
})
test('真实请求拦截器：多租户受保护请求保留授权与访问租户', () => {
  const app = transport({ VITE_APP_TENANT_ENABLE: 'true', VITE_APP_TENANT_ID: '1' })
  const request = app.request({ url: '/design/v1/budget/regions', method: 'get', headers: {} })
  assert.equal(request.headers['tenant-id'], 99)
  assert.equal(request.headers['visit-tenant-id'], 88)
  assert.equal(request.headers.Authorization, 'Bearer test-token')
})
test('401刷新与原请求使用同一租户，且不污染全局 axios 默认头', async () => {
  const app = transport({ VITE_APP_TENANT_ENABLE: 'false', VITE_APP_TENANT_ID: '42' })
  await app.response({ data: { code: 401 }, config: { headers: {} }, headers: {}, request: {} })
  assert.equal(app.posts.length, 1)
  assert.equal(app.posts[0][2].headers['tenant-id'], '42')
  assert.equal(app.axios.defaults.headers.common['tenant-id'], undefined)
})
test('令牌失效重新登录时同步清除岗位上下文', async () => {
  const app = transport(
    { VITE_APP_TENANT_ENABLE: 'false', VITE_APP_TENANT_ID: '1' },
    { postId: '11', generation: 3 },
    ''
  )
  await assert.rejects(
    () => app.response({ data: { code: 401 }, config: { headers: {} }, headers: {}, request: {} }),
    /timeoutMessage/
  )
  await Promise.resolve()
  assert.equal(app.identityClears(), 1)
  assert.equal(app.tokenRemovals(), 1)
})
test('员工登录页加载岗位遇到401时清会话并保持拒绝，不把失败当成功', async () => {
  const app = transport(
    { VITE_APP_TENANT_ENABLE: 'false', VITE_APP_TENANT_ID: '1' },
    { postId: '11', generation: 3 },
    '',
    'https://app.example/platform-login'
  )
  await assert.rejects(
    () => app.response({ data: { code: 401 }, config: { headers: {} }, headers: {}, request: {} }),
    /timeoutMessage/
  )
  assert.equal(app.identityClears(), 1)
  assert.equal(app.tokenRemovals(), 1)
  assert.deepEqual(app.redirects, ['/platform-login'])
})
test('员工业务页会话过期后回到员工短信入口，不误入管理员登录', async () => {
  const app = transport(
    { VITE_APP_TENANT_ENABLE: 'false', VITE_APP_TENANT_ID: '1' },
    { postId: '11', generation: 3, mode: 'staff' },
    '',
    'https://app.example/fr/org/staff'
  )
  await assert.rejects(
    () => app.response({ data: { code: 401 }, config: { headers: {} }, headers: {}, request: {} }),
    /timeoutMessage/
  )
  await Promise.resolve()
  assert.equal(app.identityClears(), 1)
  assert.equal(app.tokenRemovals(), 1)
  assert.deepEqual(app.redirects, ['/platform-login'])
})
test('岗位请求固定原 X-Post-Id 和代次，切岗后的成功、失败与重放均被丢弃', async () => {
  const platform = { postId: '11', generation: 3 }
  const app = transport({ VITE_APP_TENANT_ENABLE: 'false', VITE_APP_TENANT_ID: '1' }, platform)
  const request = app.request({ url: '/platform/org/staff', method: 'get', headers: {} })
  assert.equal(request.headers['X-Post-Id'], '11')
  assert.equal(request.platformGeneration, 3)
  platform.postId = '22'
  platform.generation = 4
  await assert.rejects(
    () => app.response({ data: { code: 0, data: [] }, config: request, headers: {}, request: {} }),
    /STALE_POST_RESPONSE/
  )
  assert.throws(() => app.request(request), /STALE_POST_RESPONSE/)
})
test('切岗后旧请求在重放前被拒绝时不向用户展示内部错误标识', async () => {
  const platform = { postId: '11', generation: 3 }
  const app = transport({ VITE_APP_TENANT_ENABLE: 'false', VITE_APP_TENANT_ID: '1' }, platform)
  const request = app.request({ url: '/platform/org/staff', method: 'get', headers: {} })
  platform.postId = '22'
  platform.generation = 4
  let stale
  try {
    app.request(request)
  } catch (error) {
    stale = error
  }
  assert.ok(stale)
  await assert.rejects(() => app.responseError(stale), /STALE_POST_RESPONSE/)
  assert.deepEqual(app.messages, [])
})

test('页面权限与后端超级管理员规则一致，普通账号无预算权限仍拒绝', () => {
  const user = { roles: [], permissions: new Set() }
  const permission = evaluate(
    'directives/permission/hasPermi.ts',
    {},
    {
      '@/store/modules/user': { useUserStore: () => user }
    },
    { useI18n: () => ({ t: (value) => value }) }
  )
  assert.equal(permission.hasPermission(['design:budget:query']), false)
  user.roles = ['admin']
  assert.equal(permission.hasPermission(['design:budget:query']), false)
  user.permissions.add('design:budget:query')
  assert.equal(permission.hasPermission(['design:budget:query']), true)
  assert.equal(permission.hasPermission(['design:budget:configure']), false)
  user.permissions.clear()
  user.roles = ['super_admin']
  assert.equal(permission.hasPermission(['design:budget:query']), true)
  user.roles = []
  assert.equal(permission.hasPermission(['design:budget:query']), false)
  user.permissions.add('*:*:*')
  assert.equal(permission.hasPermission(['design:budget:query']), true)
})

const unauthorized = (app) =>
  assert.rejects(
    app.response({ data: { code: 401 }, config: { headers: {} }, headers: {}, request: {} }),
    /timeoutMessage/
  )

const importError = () => new Error('Failed to fetch dynamically imported module')

for (const base of ['/', '/admin/']) {
  const env = { VITE_BASE_PATH: base }
  const origin = 'https://app.example' + base
  for (const login of ['login', 'platform-login']) {
    test(base + login + ' 的 401 保留登录入口、查询和锚点，不重复重载空会话', async () => {
      const page = login + '?redirect=%2Fplatform-announcements&tag=x#section'
      const app = transport(env, {}, '', origin + page)
      await unauthorized(app)
      assert.equal(app.confirmations(), 0)
      assert.equal(app.identityClears(), 1)
      assert.equal(app.tokenRemovals(), 1)
      assert.deepEqual(app.redirects, [base + page])

      const empty = transport(env, { token: '' }, '', origin + page)
      await unauthorized(empty)
      await unauthorized(empty)
      assert.deepEqual(empty.redirects, [])
    })
  }

  test(base + ' 会话过期按原门户恢复，业务参数中的登录路径不能切换门户', async () => {
    const deepLink = 'platform-ops/orders?next=/platform-login&tag=a%2Bb#receipt'
    const admin = transport(env, { mode: 'admin' }, '', origin + deepLink)
    await unauthorized(admin)
    assert.equal(admin.confirmations(), 1)
    assert.equal(admin.redirects.length, 1)
    const login = new URL(admin.redirects[0], origin)
    assert.equal(login.origin, 'https://app.example')
    assert.equal(login.pathname, base + 'login')
    assert.equal(login.searchParams.get('redirect'), '/' + deepLink)
    const staff = transport(env, { mode: 'staff' }, '', origin + 'fr/finance')
    await unauthorized(staff)
    assert.equal(staff.confirmations(), 1)
    assert.deepEqual(staff.redirects, [base + 'platform-login'])
  })

  test(base + ' 旧异步资源只重试一次，保留目标深链而非发起页', async () => {
    const storage = new Map()
    const target = 'fr/finance?month=2026-11&view=a%2Bb#ledger'
    for (const [index, page] of ['index', target].entries()) {
      const app = navigation(env, origin + page, storage)
      app.router.default.beforeEach(() => {
        const error = importError()
        app.listeners['vite:preloadError']?.({ payload: error })
        throw error
      })
      await assert.rejects(app.router.default.push('/' + target), /Failed to fetch/)
      await new Promise((resolve) => setTimeout(resolve, 5))
      assert.deepEqual(app.redirects, index === 0 ? [base + target] : [])
    }
  })

  test(base + ' 非路由预加载失败也只重试一次，存储被禁用时不自动刷新', async () => {
    const storage = new Map()
    const page = 'index?view=4#tab'
    for (const attempt of [1, 2, 3]) {
      const app = navigation(env, origin + page, storage)
      if (attempt === 3) {
        app.window.sessionStorage.getItem = () => {
          throw Error('blocked')
        }
      }
      app.listeners['vite:preloadError']({ payload: importError() })
      await new Promise((resolve) => setTimeout(resolve, 5))
      assert.deepEqual(app.redirects, attempt === 1 ? [base + page] : [])
    }
  })

  test(base + ' 资源重试拒绝越过挂载目录的路径及普通业务异常', async () => {
    for (const target of ['/../elsewhere', '/%2e%2e/out', '/\\other.test', '/valid']) {
      const app = navigation(env, origin + 'index')
      app.router.default.beforeEach(() => {
        throw target === '/valid' ? new Error('business failure') : importError()
      })
      await assert.rejects(app.router.default.push(target))
      assert.deepEqual(app.redirects, [])
    }
  })
}

// 走真实首屏路由守卫、用户仓库和响应拦截器，字典与权限接口均由测试替身控制。
function startAdmin(base, { cached, refreshFailure, networkError } = {}) {
  const env = { VITE_BASE_PATH: base }
  const cache = new Map()
  if (cached)
    cache.set('user', { user: { id: 41 }, roles: ['old'], permissions: ['old'], menus: [] })
  const app = transport(
    env,
    { initial: true, cache, refreshFailure },
    refreshFailure ? 'expired' : '',
    'https://app.example' + base + 'index?filter=1#details'
  )
  const store = pinia.createPinia()
  const info = Promise.withResolvers()
  const dict = Promise.withResolvers()
  const userModule = evaluate('store/modules/user.ts', env, {
    pinia,
    '@/store': { store },
    '@/utils/auth': app.credentials,
    '@/hooks/web/useCache': {
      useCache: () => ({ wsCache: cache }),
      CACHE_KEY: { USER: 'user', ROLE_ROUTERS: 'menus' }
    },
    '@/api/login': { getInfo: () => info.promise },
    '@/store/modules/platformIdentity': {}
  })
  const noop = () => {}
  let menus = 0
  evaluate('permission.ts', env, {
    './router': app.router,
    '@/config/axios/service': app.transportModule,
    '@/utils/auth': app.credentials,
    '@/hooks/web/useTitle': { useTitle: noop },
    '@/hooks/web/useNProgress': { useNProgress: () => ({ start: noop, done: noop }) },
    '@/hooks/web/usePageLoading': { usePageLoading: () => ({ loadStart: noop, loadDone: noop }) },
    '@/store/modules/dict': {
      useDictStoreWithOut: () => ({ getIsSetDict: networkError, setDictMap: () => dict.promise })
    },
    '@/store/modules/user': userModule,
    '@/store/modules/permission': {
      usePermissionStoreWithOut: () => ({
        generateRoutes: async () => {
          menus++
        },
        getAddRouters: []
      })
    },
    '@/utils/routeParams': { parseRouteLocation: () => ({}) },
    '@/utils/platformIdentity': { portalMode: () => 'admin' },
    '@/store/modules/platformIdentity': {}
  })
  const router = app.router.default
  const navigation = router.push(router.options.history.location)
  const expire = (request) =>
    request.resolve(
      app.response({ data: { code: 401 }, config: { headers: {} }, headers: {}, request: {} })
    )
  return {
    ...app,
    cache,
    info,
    dict,
    expire,
    navigation,
    menus: () => menus,
    user: userModule.useUserStoreWithOut()
  }
}

for (const base of ['/', '/admin/']) {
  for (const cached of [true, false]) {
    for (const refreshFailure of [true, false]) {
      test(
        base +
          ' 总部首屏并发 401 只清理、跳转一次，旧缓存=' +
          cached +
          '，刷新失败=' +
          refreshFailure,
        async () => {
          const app = startAdmin(base, { cached, refreshFailure })
          await new Promise(setImmediate)
          const first = cached ? app.info : app.dict
          const second = cached ? app.dict : app.info
          app.expire(first)
          app.expire(second)
          await app.navigation
          assert.equal(app.redirects.length, 1)
          const login = new URL(app.redirects[0], 'https://app.example')
          assert.equal(login.pathname, base + 'login')
          assert.equal(login.searchParams.get('redirect'), '/index?filter=1#details')
          assert.equal(app.confirmations(), 0)
          assert.equal(app.tokenRemovals(), 1)
          assert.equal(app.identityClears(), 1)
          assert.equal(app.posts.length, refreshFailure ? 1 : 0)
          assert.equal(app.replays.length, 0)
          assert.equal(app.cache.size, 0)
          assert.equal(app.user.getIsSetUser, false)
          assert.equal(app.menus(), 0)
        }
      )
    }
  }
}

test('总部首屏字典已失效时，迟到的用户资料不会恢复旧权限或重建菜单', async () => {
  const app = startAdmin('/admin/', { cached: true })
  await new Promise(setImmediate)
  app.expire(app.dict)
  await new Promise(setImmediate)
  app.info.resolve({ user: { id: 12 }, roles: ['old'], permissions: ['old'], menus: [] })
  await app.navigation
  assert.equal(app.redirects.length, 1)
  assert.equal(app.cache.size, 0)
  assert.equal(app.menus(), 0)
  assert.equal(app.user.getIsSetUser, false)
})

test('总部首屏网络失败仍使用已有缓存，无缓存时保持原错误，不触发会话恢复', async () => {
  for (const cached of [true, false]) {
    const app = startAdmin('/admin/', { cached, networkError: true })
    await new Promise(setImmediate)
    app.info.reject(new Error('offline'))
    if (cached) {
      await app.navigation
      assert.equal(app.user.getUser.id, 41)
      assert.equal(app.menus(), 1)
    } else {
      await assert.rejects(app.navigation, /offline/)
    }
    assert.equal(app.redirects.length, 0)
    assert.equal(app.tokenRemovals(), 0)
  }
})

test('并发 401 刷新成功时仅刷新一次，两个请求均以新令牌回放', async () => {
  const app = transport({ VITE_BASE_PATH: '/admin/' }, { initial: true })
  const request = (url) =>
    app.response({ data: { code: 401 }, config: { url, headers: {} }, headers: {}, request: {} })
  const responses = await Promise.all([
    request('/system/dict-data/simple-list'),
    request('/system/auth/get-permission-info')
  ])
  assert.equal(app.posts.length, 1)
  assert.equal(app.replays.length, 2)
  for (const response of responses) assert.equal(response.headers.Authorization, 'Bearer refreshed')
  assert.equal(app.redirects.length, 0)
  assert.equal(app.tokenRemovals(), 0)
})
