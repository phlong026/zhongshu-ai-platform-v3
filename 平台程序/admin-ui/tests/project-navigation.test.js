const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const pinia = require('pinia')
const vue = require('vue')
const { parse, compileScript } = require('vue/compiler-sfc')

function load(file, imports = {}, globals = {}) {
  const filename = path.join(__dirname, '../src', file)
  let source = fs.readFileSync(filename, 'utf8')
  if (file.endsWith('.vue'))
    source = compileScript(parse(source, { filename }).descriptor, { id: 'project-menu' }).content
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    ...globals,
    require(name) {
      if (name in imports) return imports[name]
      throw Error(`Unexpected import: ${name}`)
    }
  })
  return module.exports
}
const helpers = load('utils/projectNavigation.ts')
const business = load('router/modules/zs.ts', {
  '@/utils/routerHelper': { Layout: () => {} }
}).default
const base = [
  {
    path: '/',
    name: 'Home',
    meta: {},
    children: [{ path: 'index', meta: { title: '工作台', affix: true } }]
  }
]
const leaf = (path, title = path) => ({ path, name: title, meta: { title } })
const franchise = [
  {
    path: '/fr',
    meta: {},
    children: [
      leaf('identity', '工作身份'),
      // 批1 起逐路由授权：每个页面自带 meta.permission（不再统一套 platform:org:query）。
      { path: 'org/staff', meta: { title: '部门与员工', permission: 'platform:org:query' } },
      { path: 'customers', meta: { title: '客资', permission: 'franchise:lead:handle' } }
    ]
  }
]
const authorized = [
  { path: '/zs', meta: { title: '旧业务目录' }, children: [leaf('case'), leaf('review')] },
  ...['mall', 'crm', 'erp', 'bpm', 'mp', 'iot', 'mes', 'report', 'ai', 'pay', 'member'].map(
    (name) => ({ path: `/${name}`, meta: {}, children: [leaf('index')] })
  ),
  leaf('https://doc.iocoder.cn/', '开发文档'),
  {
    path: '/system',
    meta: { title: '系统管理' },
    children: [
      leaf('tenant'),
      leaf('user'),
      leaf('dept'),
      leaf('role'),
      leaf('menu'),
      leaf('dict'),
      { path: 'log', meta: { title: '日志' }, children: [leaf('login-log'), leaf('operate-log')] }
    ]
  },
  {
    path: '/infra',
    redirect: '/infra/codegen',
    meta: { title: '基础设施' },
    children: [
      leaf('codegen'),
      leaf('config'),
      { path: 'file', meta: { title: '文件' }, children: [leaf('file'), leaf('file-config')] },
      leaf('swagger')
    ]
  }
]
const menus = (can) => helpers.buildProjectMenus(base, business, authorized, can || (() => true))
const values = (routes, query) =>
  Array.from(helpers.searchProjectMenus(routes, query), (item) => item.value)

test('业务菜单按六组组装：户型最上、隐私在最后组末尾，工作台与系统/运维保留', () => {
  const before = JSON.stringify({ base, business, authorized })
  const result = menus()
  assert.deepEqual(
    Array.from(result, (route) => route.path),
    [
      '/',
      '/zs-content',
      '/zs-auth',
      '/zs-fund',
      '/zs-budget',
      '/zs-pricing',
      '/zs-ops',
      '/system',
      '/infra'
    ]
  )
  assert.deepEqual(Array.from(result, (route) => route.meta?.title).slice(1, 7), [
    '案例库',
    '客户与激活',
    '资金与点数',
    '预算与报价',
    '定价管理',
    '运营与合规'
  ])
  // 隐藏路由（详情/编辑/旧充值路由）不进菜单
  assert.deepEqual(
    Array.from(result[1].children, (child) => child.path),
    ['/zs/case', '/zs/review']
  )
  assert.deepEqual(
    Array.from(result[2].children, (child) => child.path),
    ['/zs/account', '/zs/access-code']
  )
  assert.deepEqual(
    Array.from(result[3].children, (child) => child.path),
    ['/zs/recharge', '/zs/point-ledger']
  )
  assert.deepEqual(
    Array.from(result[4].children, (child) => child.path),
    ['/zs/budget', '/zs/budget-estimates']
  )
  assert.deepEqual(
    Array.from(result[5].children, (child) => child.path),
    ['/zs/generation-pricing', '/zs/usage-pricing']
  )
  assert.deepEqual(
    Array.from(result[6].children, (child) => child.path),
    ['/zs/export', '/zs/audit', '/zs/announcement', '/zs/privacy']
  )
  assert.equal(JSON.stringify({ base, business, authorized }), before)
  // 授权用户/部门管理保留，菜单管理仍裁剪。
  assert.equal(
    result[7].children.some((c) => c.path === 'menu'),
    false
  )
  assert.equal(
    result[7].children.some((c) => c.path === 'user'),
    true
  )
  assert.equal(
    result[7].children.some((c) => c.path === 'dept'),
    true
  )
  assert.equal(result[7].children[0].name, 'user')
  assert.equal(result[8].redirect, '/infra/config')
})
test('保留全部业务入口且子项为绝对路径，可直接导航', () => {
  for (const target of [
    'case',
    'review',
    'access-code',
    'recharge',
    'budget',
    'budget-estimates',
    'point-ledger',
    'account',
    'export',
    'audit',
    'privacy',
    'announcement',
    'generation-pricing',
    'usage-pricing'
  ]) {
    assert.ok(values(menus(), `/zs/${target}`).includes(`/zs/${target}`), target)
  }
})

test('普通角色只展示已有权限对应业务组，空权限不补发业务菜单', () => {
  const limited = menus((permissions) => permissions.includes('design:budget:query'))
  assert.deepEqual(
    Array.from(
      limited.filter((route) => String(route.path).startsWith('/zs-')),
      (route) => route.path
    ),
    ['/zs-budget']
  )
  assert.deepEqual(
    Array.from(limited[1].children, (child) => child.path),
    ['/zs/budget', '/zs/budget-estimates']
  )
  assert.equal(
    menus(() => false).some((route) => String(route.path).startsWith('/zs-')),
    false
  )
  const noSupport = helpers.buildProjectMenus(base, business, [], () => false)
  assert.deepEqual(
    Array.from(noSupport, (route) => route.path),
    ['/']
  )
})

test('搜索不泄露无关模块、外链、隐藏详情和参数占位路由', () => {
  for (const query of [
    '商城',
    '/mall',
    '/crm',
    '/pay',
    '/system/tenant',
    'codegen',
    'http',
    ':budgetId',
    'quotes',
    'create',
    'detail',
    '开发文档',
    'zs-content'
  ]) {
    assert.equal(helpers.searchProjectMenus(menus(), query).length, 0, query)
  }
  assert.deepEqual(values(menus(), '  /ZS/BUDGET  '), ['/zs/budget', '/zs/budget-estimates'])
  assert.deepEqual(values(menus(), '充值'), ['/zs/recharge'])
  assert.equal(helpers.searchProjectMenus(menus(), ' ').length, 0)
})

test('隐藏父级及空目录不残留，绝对路径和默认子页可正确解析', () => {
  const result = helpers.buildProjectMenus(
    base,
    [],
    [
      { path: '/system', meta: { hidden: true }, children: [leaf('user')] },
      { path: '/infra', meta: {}, children: [leaf('codegen')] },
      { path: '/system/role', meta: {}, children: [leaf('', '角色管理')] }
    ],
    () => true
  )
  assert.deepEqual(values(result, '角色'), ['/system/role'])
  assert.equal(
    result.some((route) => route.path === '/infra'),
    false
  )
})

test('平台组织开通保留为全局授权菜单，员工工作区只读当前岗位权限', () => {
  const onboard = helpers.buildProjectMenus(
    base,
    [],
    [
      {
        path: '/platform-org',
        meta: { title: '组织管理' },
        children: [leaf('onboard', '组织开通')]
      }
    ],
    () => true
  )
  assert.deepEqual(values(onboard, '组织开通'), ['/platform-org/onboard'])
  assert.deepEqual(
    Array.from(helpers.buildStaffMenus(franchise, () => false)[0].children, (child) => child.path),
    ['identity']
  )
  assert.deepEqual(
    Array.from(
      helpers.buildStaffMenus(franchise, (permission) => permission === 'platform:org:query')[0]
        .children,
      (child) => child.path
    ),
    ['identity', 'org/staff']
  )
  // 逐路由授权：只持 lead:handle 的岗位只看到客资页，不因共用页而看到部门与员工。
  assert.deepEqual(
    Array.from(
      helpers.buildStaffMenus(franchise, (permission) => permission === 'franchise:lead:handle')[0]
        .children,
      (child) => child.path
    ),
    ['identity', 'customers']
  )
})

test('B权限store只注册本地运营及授权支持路由，A源码菜单函数仍可独立使用', async () => {
  const store = pinia.createPinia()
  pinia.setActivePinia(store)
  const loaded = load('store/modules/permission.ts', {
    pinia,
    '@/store': { store },
    'lodash-es': { cloneDeep: (value) => value },
    '@/router/modules/remaining': { __esModule: true, default: base },
    '@/router/modules/zs': { __esModule: true, default: business },
    '@/router/modules/fr': { __esModule: true, default: franchise },
    '@/utils/projectNavigation': helpers,
    '@/utils/permission': { checkPermi: () => true },
    '@/utils/routerHelper': {
      generateRoute: () => authorized,
      flatMultiLevelRoutes: (value) => value
    },
    '@/hooks/web/useCache': {
      CACHE_KEY: { ROLE_ROUTERS: 'routes' },
      useCache: () => ({ wsCache: { get: () => [] } })
    },
    '@/store/modules/platformIdentity': {
      usePlatformIdentityStoreWithOut: () => ({
        context: null,
        restoreContext: async () => null,
        clear() {},
        hasCurrentPostPermission: () => false
      })
    },
    '@/utils/platformIdentity': { portalMode: () => 'admin' },
    '@/utils/auth': { getAccessToken: () => 'admin-token' }
  })
  const state = loaded.usePermissionStore()
  await state.generateRoutes()
  assert.equal(
    state.getRouters.some((route) => route.path === '/mall'),
    false
  )
  assert.equal(
    state.getAddRouters.some((route) => route.path === '/mall'),
    false
  )
  assert.equal(values(state.getRouters, '/zs/budget').length, 0)
  assert.deepEqual(values(state.getRouters, '总部人员'), ['/platform-org/people'])
  assert.deepEqual(values(state.getRouters, '/system/user'), [])
  assert.ok(state.getAddRouters.find((route) => route.path === '/system')
    .children.some((route) => route.path === 'user'))
})

test('真实搜索组件随权限菜单变化而更新，不扫描全部路由，选择后正常导航', () => {
  const store = vue.reactive({ getRouters: menus() })
  const pushed = []
  const component = load(
    'components/RouterSearch/index.vue',
    {
      vue,
      '@/utils/propTypes': { propTypes: { string: { def: () => ({}) } } },
      '@/store/modules/permission': { usePermissionStore: () => store },
      '@/utils/projectNavigation': helpers
    },
    {
      ...vue,
      useRouter: () => ({ push: (route) => pushed.push(route) }),
      onMounted() {},
      onUnmounted() {}
    }
  ).default
  const state = component.setup({}, { expose() {} })
  state.remoteMethod('/zs/budget')
  assert.equal(state.options.value.length, 2)
  state.handleChange(state.options.value[0].value)
  assert.equal(pushed[0].path, '/zs/budget')
  store.getRouters = menus(() => false)
  assert.equal(state.options.value.length, 0)
})

test('顶部移除模板入口，保留账号资料、锁屏、退出、菜单搜索与全屏', () => {
  const header = fs.readFileSync(
    path.join(__dirname, '../src/layout/components/ToolHeader.vue'),
    'utf8'
  )
  const user = fs.readFileSync(
    path.join(__dirname, '../src/layout/components/UserInfo/src/UserInfo.vue'),
    'utf8'
  )
  const layout = fs.readFileSync(path.join(__dirname, '../src/layout/Layout.vue'), 'utf8')
  assert.doesNotMatch(
    header,
    /TenantVisit|goToChat|ImHome|<Message|<LocaleDropdown|<SizeDropdown|openSetting/
  )
  assert.match(header, /<RouterSearch/)
  assert.match(header, /<Screenfull/)
  assert.doesNotMatch(layout, /<Setting/)
  assert.doesNotMatch(user, /doc\.iocoder\.cn|toDocument/)
  for (const action of ['toProfile', 'lockScreen', 'loginOut']) assert.ok(user.includes(action))
})

test('用户和部门仅来自后端授权路由，菜单管理始终不进入展示菜单', () => {
  const result = helpers.buildProjectMenus(
    base,
    business,
    [{ path: '/system', meta: {}, children: [leaf('role'), leaf('menu')] }],
    () => true
  )
  for (const target of ['/system/user', '/system/dept', '/system/menu']) {
    assert.equal(values(result, target).length, 0)
  }
  assert.deepEqual(values(menus(), '/system/user'), ['/system/user'])
  assert.deepEqual(values(menus(), '/system/dept'), ['/system/dept'])
})

test('组织与权限统一入口，总部人员聚合三项，系统设置保留技术配置', () => {
  const onboard = { ...leaf('onboard', '组织管理'), component: () => {} }
  const input = [
    { path: '/platform-org', meta: {}, children: [onboard] },
    { path: '/system', meta: {}, children: [leaf('user'), leaf('role'), leaf('dept')] },
    {
      path: '/training',
      meta: {},
      children: [leaf('courses', '课程管理'), leaf('materials', '资料库')]
    },
    { path: '/infra', meta: {}, children: [leaf('config', '配置管理')] }
  ]
  const can = ([permission]) =>
    ['platform:org:onboard', 'system:user:query', 'system:dept:query',
      'platform:operations:query', 'platform:org-point:price:query'].includes(permission)
  const registered = helpers.buildPlatformMenus([], input, can)
  const routes = registered.find((route) => route.path === '/platform-org').children
  assert.deepEqual(
    Array.from(routes, (route) => [route.path, route.props?.organizationView]),
    [
      ['onboard', undefined],
      ['headquarters', 'headquarters'],
      ['brands', undefined],
      ['franchises', 'franchises'],
      ['brands/:brandId', undefined]
    ]
  )
  assert.equal(routes[0].component, onboard.component)
  assert.equal(routes[2].meta.title, '品牌管理')
  assert.equal(routes[4].meta.hidden, true)
  assert.equal(routes[4].meta.activeMenu, '/platform-org/brands')
  assert.ok(routes.every((route) => route.meta.noCache))
  const systemRoutes = registered.find((route) => route.path === '/system').children
  const people = systemRoutes.find((route) => route.path === '/platform-org/people')
  assert.equal(typeof people?.component, 'function')
  assert.deepEqual(Array.from(people.props.sections), ['accounts', 'assignments', 'departments'])
  assert.ok(systemRoutes.some((route) => route.path === 'user'))
  assert.ok(systemRoutes.some((route) => route.path === 'dept'))
  assert.equal(systemRoutes.find((route) => route.path === 'role').meta.title, '角色权限')
  const grouped = helpers.groupPlatformNavigation(helpers.buildPlatformMenus(base, registered, can))
  assert.deepEqual(
    Array.from(grouped, (route) => route.meta.title),
    ['工作台', '组织与权限', '课程培训', '运营与积分', '定价与套餐', '系统设置']
  )
  assert.deepEqual(
    Array.from(grouped[1].children, (route) => [route.path, route.meta.title]),
    [
      ['/platform-org/brands', '品牌管理'],
      ['/platform-org/franchises', '加盟商管理'],
      ['/platform-org/people', '总部人员'],
      ['/system/role', '角色权限']
    ]
  )
  assert.deepEqual(
    Array.from(grouped[5].children, (route) => [route.path, route.meta.title]),
    [['/infra/config', '配置管理']]
  )
  assert.ok(
    grouped.every(
      (route) =>
        !route.children ||
        route.children.every((child) => child.path.startsWith('/') && !child.children)
    )
  )
  assert.deepEqual(values(grouped, '品牌'), ['/platform-org/brands'])
  assert.deepEqual(values(grouped, '/system/user'), [])
  assert.deepEqual(values(grouped, '/system/dept'), [])
  assert.deepEqual(values(grouped, '角色权限'), ['/system/role'])
  assert.deepEqual(values(grouped, '资料库'), ['/training/materials'])
  assert.deepEqual(values(grouped, '/platform-org/headquarters'), [])
  assert.deepEqual(values(grouped, '/platform-org/onboard'), [])
  assert.deepEqual(Array.from(input[0].children, (route) => route.path), ['onboard'])
})

test('组织分入口同时依赖后台下发的组织路由和组织开通权限', () => {
  const authorized = [
    { path: '/platform-org', meta: {}, children: [leaf('onboard')] },
    { path: '/system', meta: {}, children: [leaf('role')] }
  ]
  const denied = helpers.buildPlatformMenus(base, authorized, () => false)
  assert.deepEqual(Array.from(denied[1].children, (route) => route.path), ['onboard'])
  const grouped = helpers.groupPlatformNavigation(denied)
  assert.deepEqual(Array.from(grouped, (route) => route.meta.title), ['工作台', '组织与权限'])
  assert.deepEqual(Array.from(grouped[1].children, (route) => route.path), ['/system/role'])
  const noRoute = helpers.buildPlatformMenus(base, [], (permissions) =>
    permissions.includes('platform:org:onboard')
  )
  assert.deepEqual(Array.from(noRoute, (route) => route.path), ['/'])
})

test('总部人员只加载同时具备原菜单和查询权限的页签', () => {
  const system = [{ path: '/system', meta: {}, children: [leaf('user'), leaf('dept')] }]
  const departmentsOnly = ([permission]) =>
    ['system:dept:query', 'platform:org:onboard'].includes(permission)
  const registered = helpers.buildPlatformMenus([], system, departmentsOnly)
  const people = registered[0].children.find((route) => route.path === '/platform-org/people')
  assert.deepEqual(Array.from(people.props.sections), ['departments'])
  const menu = helpers.groupPlatformNavigation(helpers.buildPlatformMenus(base, registered, departmentsOnly))
  assert.deepEqual(values(menu, '总部人员'), ['/platform-org/people'])

  const noTabs = helpers.buildPlatformMenus(base, system, ([permission]) =>
    permission === 'platform:org:onboard'
  )
  const withoutPeople = helpers.groupPlatformNavigation(noTabs)
  assert.deepEqual(values(withoutPeople, '总部人员'), [])

  const onlyOrganization = [
    { path: '/platform-org', meta: {}, children: [leaf('onboard')] }
  ]
  const businessOnly = helpers.buildPlatformMenus([], onlyOrganization, departmentsOnly)
  const assignments = businessOnly[0].children.find((route) => route.path === '/platform-org/people')
  assert.deepEqual(Array.from(assignments.props.sections), ['assignments'])
})

test('无权限的分组不补造菜单，未来授权页面仍保留入口', () => {
  const grouped = helpers.groupPlatformNavigation([base[0], leaf('/future/page', '未来模块')])
  assert.deepEqual(Array.from(grouped, r => r.meta.title), ['工作台', '其他功能'])
  assert.equal(grouped[1].children[0].path, '/future/page')
})
