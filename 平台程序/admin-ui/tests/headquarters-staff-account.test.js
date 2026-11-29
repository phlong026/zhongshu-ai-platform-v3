const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const vue = require('vue')
const { parse, compileScript } = require('vue/compiler-sfc')

const source = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8')
const directory = 'views/zs/platform-org/'

function fixture(createHeadquartersStaffAccount) {
  const filename = directory + 'HeadquartersStaffAccount.vue'
  const { descriptor } = parse(source(filename), { filename })
  const script = compileScript(descriptor, { id: 'headquarters-staff-account' }).content
  const code = ts.transpileModule(script, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const module = { exports: {} }
  const hooks = []
  let beforeLeave
  const events = []
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require(key) {
      if (key === 'vue')
        return { ...vue, onBeforeUnmount: (hook) => hooks.push(hook), onDeactivated() {} }
      if (key === 'vue-router')
        return {
          onBeforeRouteLeave: (hook) => {
            beforeLeave = hook
          }
        }
      if (key === '@/api/platform/staff') return { createHeadquartersStaffAccount }
      throw Error(`Unexpected import ${key}`)
    }
  })
  const state = module.exports.default.setup(
    { orgId: '135' },
    {
      expose() {},
      emit: (name) => events.push(name)
    }
  )
  return {
    state,
    events,
    canLeave: () => beforeLeave(),
    unmount: () => hooks.forEach((hook) => hook())
  }
}

const account = {
  name: '邱思远',
  roleName: '总部管理员',
  loginName: 'example-account',
  initialPassword: 'Fixture-Password-9',
  orgName: '众墅之家总部'
}
const completeForm = (state) => {
  state.openForm()
  Object.assign(state.form, { name: ' 邱思远 ', mobile: ' 10000000000 ', roleCode: 'hq-admin' })
}

test('总部开户随当前组织，凭据只在成功后留在组件并可清除', async () => {
  const calls = []
  const { state, events, canLeave } = fixture(async (data) => {
    calls.push(JSON.parse(JSON.stringify(data)))
    return account
  })
  completeForm(state)
  await state.submit()
  assert.deepEqual(calls, [
    { orgId: '135', name: '邱思远', mobile: '10000000000', roleCode: 'hq-admin' }
  ])
  assert.equal(state.delivery.value.initialPassword, account.initialPassword)
  assert.deepEqual(events, ['created'])
  assert.equal(canLeave(), true)
  assert.equal(state.delivery.value, null)
  assert.equal(state.form.mobile, '')
})

test('阻止越界岗位和重复点击，离页后丢弃迟到密码', async () => {
  let calls = 0
  let respond
  const { state, events, canLeave, unmount } = fixture(() => {
    calls++
    return new Promise((resolve) => {
      respond = resolve
    })
  })
  completeForm(state)
  state.form.roleCode = 'super_admin'
  await state.submit()
  assert.equal(calls, 0)
  state.form.roleCode = 'finance'
  const pending = state.submit()
  await state.submit()
  assert.equal(calls, 1)
  assert.equal(canLeave(), false)
  unmount()
  respond(account)
  await pending
  assert.equal(state.delivery.value, null)
  assert.deepEqual(events, [])
})

test('入口只挂在可管理的有效总部成员页', () => {
  const orgDetail = source(directory + 'OrgDetail.vue')
  assert.match(orgDetail, /v-if="tab === 'members' && canOpenHeadquartersAccount"/)
  assert.match(
    orgDetail,
    /const canOpenHeadquartersAccount = computed\([\s\S]*?canManage\.value[\s\S]*?orgType === 'headquarters'[\s\S]*?status === 'ACTIVE'[\s\S]*?platform:org:onboard/
  )
  assert.match(orgDetail, /const canManage = computed\([^\n]*super_admin/)
  assert.match(source('api/platform/staff.ts'), /headquarters-staff-accounts/)
})
