const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const vue = require('vue')
const { parse, compileScript } = require('vue/compiler-sfc')
const { renderToString } = require('vue/server-renderer')

function loadView(name, stubs, inlineTemplate = false) {
  const filename = path.join(__dirname, '../src/views/zs/platform-org', name)
  const { descriptor } = parse(fs.readFileSync(filename, 'utf8'), { filename })
  const compiled = compileScript(descriptor, { id: name, inlineTemplate })
  const { outputText } = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  })
  const module = { exports: {} }
  vm.runInNewContext(outputText, {
    module,
    exports: module.exports,
    require(key) {
      if (Object.hasOwn(stubs, key)) return stubs[key]
      if (key === 'vue') return vue
      throw Error(`Unexpected import: ${key}`)
    }
  })
  return { component: module.exports.default, template: descriptor.template.content }
}

function fixture(sections, query = {}, inlineTemplate = false) {
  const route = vue.reactive({ query })
  const replacements = []
  const loaded = []
  const componentStub = (label) => ({
    __esModule: true,
    get default() {
      loaded.push(label)
      return { setup: () => () => vue.h('div', { 'data-view': label }) }
    }
  })
  const { component } = loadView(
    'HeadquartersPeople.vue',
    {
      'vue-router': {
        useRoute: () => route,
        useRouter: () => ({
          async replace({ query }) {
            replacements.push({ ...query })
            route.query = query
          }
        })
      },
      '@/views/system/user/index.vue': componentStub('accounts'),
      './OrgDirectory.vue': componentStub('assignments'),
      '@/views/system/dept/index.vue': componentStub('departments')
    },
    inlineTemplate
  )
  return { component, route, replacements, loaded, props: { sections } }
}

test('页签切换使用同一工作台标签，直达链接仅恢复获授权的页签', async () => {
  const { component, props, route, replacements, loaded } = fixture(['departments', 'accounts'], {
    tab: 'assignments',
    filter: 'recent'
  })
  const state = component.setup(props, { expose() {} })
  assert.equal(state.activeSection.value, 'accounts')
  state.selectSection('assignments')
  assert.equal(replacements.length, 0)
  state.selectSection('departments')
  assert.equal(replacements.length, 0)
  assert.deepEqual({ ...route.query }, { tab: 'assignments', filter: 'recent' })
  assert.equal(state.activeSection.value, 'departments')
  route.query.tab = ['departments', 'accounts']
  await vue.nextTick()
  assert.equal(state.activeSection.value, 'accounts')
  assert.deepEqual(loaded, [])
})

test('总部人员仅显示授权页签且首次只加载所选视图', async () => {
  const { component, props, loaded } = fixture(
    ['departments', 'accounts'],
    { tab: 'departments' },
    true
  )
  const app = vue.createSSRApp(component, props)
  app.component('ElEmpty', { setup: () => () => vue.h('span') })
  app.component('ElTabs', {
    props: ['modelValue'],
    setup(props, { slots }) {
      vue.provide('active-test-pane', () => props.modelValue)
      return () => vue.h('section', slots.default())
    }
  })
  app.component('ElTabPane', {
    props: { label: String, name: String, lazy: Boolean },
    setup(props, { slots }) {
      const active = vue.inject('active-test-pane')
      return () =>
        vue.h('section', [
          props.label,
          !props.lazy || active() === props.name ? slots.default() : null
        ])
    }
  })
  const html = await renderToString(app)
  assert.match(html, /总部人员/)
  assert.match(html, /后台账号[\s\S]*内部部门/)
  assert.doesNotMatch(html, /业务任职|data-view="accounts"/)
  assert.match(html, /data-view="departments"/)
  assert.deepEqual(loaded, ['departments'])
})

test('总部任职目录仅查询总部并直接打开成员与岗位', async () => {
  const calls = []
  const hooks = {}
  const { component, template } = loadView('OrgDirectory.vue', {
    vue: { ...vue, onMounted: (handler) => (hooks.mount = handler) },
    'vue-router': { useRoute: () => ({ query: { orgId: '136' } }) },
    './OrgDetail.vue': {},
    './franchiseAccountForm': {},
    '@/api/zs/platform-org': {
      async getOrganizationPage(query) {
        calls.push(['page', query.orgType])
        return { list: [], total: 0 }
      },
      async getOrganizationDetail(orgId) {
        calls.push(['detail', orgId])
        return { organization: { orgId, orgType: 'headquarters' } }
      }
    }
  })
  const directory = component.setup({ orgType: 'headquarters', membersOnly: true }, { expose() {} })
  hooks.mount()
  assert.deepEqual(calls, [['page', 'headquarters']])
  await directory.openDetail('1')
  assert.deepEqual(calls, [
    ['page', 'headquarters'],
    ['detail', '1']
  ])
  assert.equal(directory.detailTab.value, 'members')
  assert.equal(directory.detail.value.organization.orgId, '1')
  assert.match(template, /v-if="!membersOnly" @click="\$emit\('create'\)"/)
  assert.equal(template.match(/membersOnly \? '成员与岗位' : '成员'/g).length, 2)
})
