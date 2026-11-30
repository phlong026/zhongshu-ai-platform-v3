const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const vue = require('vue')
const { parse, compileScript } = require('vue/compiler-sfc')

const filename = join(__dirname, '../src/views/zs/platform-org/OrgDetail.vue')
const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename })
const script = compileScript(descriptor, { id: 'member-mobile' }).content
const { outputText } = ts.transpileModule(script, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
})
const orgId = '100000000000000001'
const row = {
  id: '100000000000000003',
  name: '员工甲',
  mobile: '18000000001',
  is_franchise_owner: false
}
const newMobile = '18000000002'

function fixture({ allowed = true, status = 'ACTIVE', save = async () => true, latestMobile = newMobile } = {}) {
  const writes = []
  const reads = []
  const notices = []
  let unmount
  const organization = { orgId, orgName: '样例门店', orgType: 'store', status }
  const module = { exports: {} }
  vm.runInNewContext(outputText, {
    module,
    exports: module.exports,
    require(name) {
      const imports = {
        vue: {
          ...vue,
          onMounted() {},
          onBeforeUnmount(callback) {
            unmount = callback
          }
        },
        '@vueuse/core': { useMediaQuery: () => vue.ref(false) },
        'element-plus': { ElMessage: { success: (message) => notices.push(message) } },
        '@/store/modules/user': {
          useUserStore: () => ({
            getRoles: ['super_admin'],
            getPermissions: new Set(['platform:org:onboard'])
          })
        },
        '@/utils/permission': {
          checkPermi: (permissions) => allowed && permissions.includes('system:user:update')
        },
        '@/api/zs/franchise-people': {
          updateFranchiseMemberMobile(...args) {
            writes.push(args)
            return save(...args)
          }
        },
        '@/api/zs/platform-org': {
          async getOrganizationSection(...args) {
            reads.push(args)
            return { list: [{ ...row, mobile: latestMobile }], total: 60 }
          }
        }
      }
      return imports[name] ?? {}
    }
  })
  const state = module.exports.default.setup(
    { detail: { organization, aliases: [] }, initialTab: 'members' },
    { emit() {}, expose() {} }
  )
  return { state, writes, reads, notices, unmount }
}

test('改号入口仅向具备账号权限的启用门店成员开放，老板入口保持独立', () => {
  const { state } = fixture()
  assert.equal(state.canEditMemberMobile(row), true)
  assert.equal(state.canEditMemberMobile({ ...row, is_franchise_owner: true }), false)
  assert.equal(state.canEditMemberMobile({ ...row, is_franchise_owner: undefined }), false)
  assert.equal(fixture({ allowed: false }).state.canEditMemberMobile(row), false)
  assert.equal(fixture({ status: 'DISABLED' }).state.canEditMemberMobile(row), false)
  assert.match(descriptor.template.content, /v-if="canEditMemberMobile\(row\)"[\s\S]*?修改手机号/)
})

test('手机号只写入所选账号，保存期间阻止重复提交，成功后刷新当前页', async () => {
  let resolveSave
  const { state, writes, reads } = fixture({
    save: () => new Promise((resolve) => (resolveSave = resolve))
  })
  state.page.value = 3
  state.openMemberMobile(row)
  assert.equal(state.memberMobile.value, row.mobile)
  state.memberMobile.value = newMobile
  const submission = state.saveMemberMobile()
  await state.saveMemberMobile()
  assert.deepEqual(writes, [[orgId, row.id, newMobile, row.mobile]])
  resolveSave(true)
  await submission
  assert.equal(state.editingMemberMobile.value, null)
  assert.equal(state.page.value, 3)
  assert.deepEqual(reads, [[orgId, 'members', 3]])
  assert.equal(state.tableRows.value[0].mobile, newMobile)
})

test('相同或无效的号码无法提交，服务端拒绝时保留当前员工及输入', async () => {
  const { state, writes } = fixture({
    save: async () => {
      throw { msg: '该手机号已被其他账号使用' }
    }
  })
  state.openMemberMobile(row)
  await state.saveMemberMobile()
  state.memberMobile.value = '20000000002'
  await state.saveMemberMobile()
  assert.equal(writes.length, 0)
  state.memberMobile.value = newMobile
  await state.saveMemberMobile()
  assert.equal(state.editingMemberMobile.value.id, row.id)
  assert.equal(state.memberMobile.value, newMobile)
  assert.match(state.memberMobileError.value, /已被其他账号使用/)
  assert.equal(state.memberMobileSaving.value, false)
})

test('离开组织详情后，迟到的保存响应不再刷新页面或弹出成功反馈', async () => {
  let resolveSave
  const { state, reads, notices, unmount } = fixture({
    save: () => new Promise((resolve) => (resolveSave = resolve))
  })
  state.openMemberMobile(row)
  state.memberMobile.value = newMobile
  const submission = state.saveMemberMobile()
  unmount()
  resolveSave(true)
  await submission
  assert.deepEqual(reads, [])
  assert.deepEqual(notices, [])
})

test('旧窗口保存被拒绝后保留输入，刷新只读，同一员工核对后才可再次保存', async () => {
  let first = true
  const latestMobile = '18000000003'
  const { state, writes, reads } = fixture({
    latestMobile,
    save: async () => {
      if (first) {
        first = false
        throw { code: 412, msg: '该员工的手机号已变更' }
      }
      return true
    }
  })
  state.openMemberMobile(row)
  state.memberMobile.value = newMobile
  await state.saveMemberMobile()
  assert.equal(state.memberMobileConflict.value, true)
  assert.equal(state.memberMobile.value, newMobile)
  await state.saveMemberMobile()
  assert.equal(writes.length, 1)
  assert.equal(reads.length, 0)
  await state.refreshMemberMobile()
  assert.equal(writes.length, 1)
  assert.equal(reads.length, 1)
  assert.equal(state.editingMemberMobile.value.mobile, latestMobile)
  assert.equal(state.memberMobile.value, newMobile)
  await state.saveMemberMobile()
  assert.deepEqual(writes, [
    [orgId, row.id, newMobile, row.mobile],
    [orgId, row.id, newMobile, latestMobile]
  ])
})
