const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const vue = require('vue')
const { parse, compileScript } = require('vue/compiler-sfc')

const source = (name) => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8')
const filename = 'views/system/user/UserForm.vue'
const { descriptor } = parse(source(filename), { filename })
const script = compileScript(descriptor, { id: 'account-business-assignments' }).content
const { outputText } = ts.transpileModule(script, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
})

const permissions = ['system:user:query', 'platform:org:onboard']
const largeUserId = '9007199254740993001'
const assignment = {
  postId: '9007199254740993010',
  orgId: '9007199254740993002',
  orgName: '样例门店',
  orgType: 'store',
  roleCode: 'sales',
  roleName: '业务员',
  teamName: '业务一组'
}

function fixture({
  headquartersContext = true,
  allowedPermissions = permissions,
  getUserAssignments = async () => [assignment],
  getUser = async (id) => ({ id, nickname: '样例账号', postIds: [2] })
} = {}) {
  const calls = []
  const saves = []
  const modules = {
    vue,
    '@/utils/dict': {},
    '@/utils/constants': { CommonStatusEnum: { ENABLE: 0 } },
    '@/utils/tree': { handleTree: (value) => value },
    '@/utils/permission': {
      checkPermi: (requested) =>
        requested.some((permission) => allowedPermissions.includes(permission))
    },
    '@/api/system/post': { getSimplePostList: async () => [{ id: 2, name: '内部岗位' }] },
    '@/api/system/dept': { getSimpleDeptList: async () => [] },
    '@/api/system/user': {
      getUser,
      updateUser: async (data) => saves.push(JSON.parse(JSON.stringify(data)))
    },
    '@/api/zs/platform-org': {
      getUserAssignments(userId) {
        calls.push(userId)
        return getUserAssignments(userId)
      }
    }
  }
  const module = { exports: {} }
  vm.runInNewContext(outputText, {
    module,
    exports: module.exports,
    ref: vue.ref,
    computed: vue.computed,
    reactive: vue.reactive,
    useMessage: () => ({ success() {} }),
    useI18n: () => ({ t: (key) => key }),
    require(key) {
      if (Object.hasOwn(modules, key)) return modules[key]
      throw Error(`Unexpected import ${key}`)
    }
  })
  const state = module.exports.default.setup({ headquartersContext }, { emit() {}, expose() {} })
  state.formRef.value = { resetFields() {}, validate: async () => true }
  return { state, calls, saves }
}

test('总部账号编辑显示业务任职，仍然只保存账号资料和内部岗位', async () => {
  const { state, calls, saves } = fixture()
  await state.open('update', largeUserId)
  assert.equal(state.showBusinessAssignments.value, true)
  assert.deepEqual(calls, [largeUserId])
  assert.equal(state.businessAssignments.value[0].orgName, assignment.orgName)
  assert.equal(state.businessAssignments.value[0].roleName, assignment.roleName)
  await state.submitForm()
  assert.deepEqual(saves, [{ id: largeUserId, nickname: '样例账号', postIds: [2] }])
  assert.match(descriptor.template.content, /内部岗位/)
  assert.match(descriptor.template.content, /assignment\.orgName[\s\S]*assignment\.roleName/)
  assert.match(
    source('views/zs/platform-org/HeadquartersPeople.vue'),
    /<AccountManagement headquarters-context/
  )
  assert.match(source('views/system/user/index.vue'), /:headquarters-context="headquartersContext"/)
})

test('普通账号页面、新建账号和缺少任一权限时均不请求任职', async () => {
  for (const options of [
    { headquartersContext: false },
    { allowedPermissions: ['system:user:query'] },
    { allowedPermissions: ['platform:org:onboard'] }
  ]) {
    const { state, calls } = fixture(options)
    await state.open('update', largeUserId)
    assert.equal(state.showBusinessAssignments.value, false)
    assert.deepEqual(calls, [])
  }
  const { state, calls } = fixture()
  await state.open('create')
  assert.equal(state.showBusinessAssignments.value, false)
  assert.deepEqual(calls, [])
})

test('后打开的账号资料和任职覆盖当前弹窗，迟到响应不会串入', async () => {
  const responses = new Map()
  let respondFirstUser
  const { state } = fixture({
    getUserAssignments: (userId) => new Promise((resolve) => responses.set(userId, resolve)),
    getUser: (id) =>
      id === 'first'
        ? new Promise((resolve) => (respondFirstUser = resolve))
        : Promise.resolve({ id })
  })
  const first = state.open('update', 'first')
  state.dialogVisible.value = false
  await state.open('update', 'second')
  responses.get('second')([{ ...assignment, orgName: '第二家门店' }])
  await vue.nextTick()
  responses.get('first')([assignment])
  respondFirstUser({ id: 'first' })
  await first
  assert.equal(state.formData.value.id, 'second')
  assert.equal(state.businessAssignments.value[0].orgName, '第二家门店')
})

test('读取任职失败不会阻止保存账号资料', async () => {
  const { state, saves } = fixture({
    getUserAssignments: async () => {
      throw Error('请求失败')
    }
  })
  await state.open('update', largeUserId)
  assert.match(state.businessAssignmentsError.value, /业务任职加载失败/)
  await state.submitForm()
  assert.equal(saves.length, 1)
})
