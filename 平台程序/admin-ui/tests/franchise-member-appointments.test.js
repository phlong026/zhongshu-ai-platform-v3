const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const vue = require('vue')
const { parse, compileScript } = require('vue/compiler-sfc')

const roles = [
  { roleCode: 'sales', roleName: '业务员', line: 'sales', lead: false },
  { roleCode: 'engineer', roleName: '工程人员', line: 'engineering', lead: false }
]
const teams = [
  { deptId: '71', orgId: '21', name: '业务部', line: 'sales' },
  { deptId: '72', orgId: '21', name: '工程部', line: 'engineering' }
]
const member = {
  userId: '100000000000000003',
  name: '员工甲',
  mobile: '18000000001',
  username: 'employee'
}
const ordinary = {
  postId: '100000000000000009',
  userId: member.userId,
  roleCode: 'sales',
  roleName: '业务员',
  teamId: '71',
  teamName: '业务部',
  manageable: true
}
const reserved = {
  ...ordinary,
  postId: '100000000000000010',
  roleCode: 'boss',
  roleName: '老板',
  teamId: null,
  teamName: null,
  manageable: false
}

function load(file, api = {}) {
  const filename = path.join(__dirname, '../src/views/zs/platform-org', file)
  const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename })
  const code = ts.transpileModule(compileScript(descriptor, { id: 'members' }).content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const events = []
  const hooks = {}
  let identityGeneration = 1
  hooks.switchIdentity = () => ++identityGeneration
  const service = {
    getFranchiseMemberOptions: async () => ({ roles, teams }),
    getMemberCandidates: async () => [member],
    getMemberAppointments: async () => [ordinary],
    ...api
  }
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require(name) {
      const imports = {
        vue: {
          ...vue,
          onMounted() {},
          onBeforeUnmount: (callback) => {
            hooks.unmount = callback
          }
        },
        'vue-router': { onBeforeRouteLeave() {}, onBeforeRouteUpdate() {} },
        'element-plus': {
          ElMessage: { success() {}, warning() {} },
          ElMessageBox: { confirm: async () => {} }
        },
        '@/api/zs/franchise-people': service,
        '@/api/zs/member-appointments': service,
        '@/utils/platformIdentity': {
          postGeneration: () => identityGeneration,
          isCurrentGeneration: (generation) => generation === identityGeneration
        },
        '@/utils/platformRoles': { roleLabel: (code) => code },
        '@/views/fr/org-staff/staffAccountDelivery': {
          buildStaffCredentialCopyText: () => '',
          isRestrictedOwnerRole: (roleCode) => ['boss', 'owner'].includes(roleCode)
        }
      }
      if (Object.hasOwn(imports, name)) return imports[name]
      throw new Error(name)
    }
  })
  const state = module.exports.default.setup(
    { orgId: '21', member },
    { emit: (name, ...args) => events.push([name, ...args]), expose() {} }
  )
  return { state, events, hooks }
}

test('添加默认复用人员，必须先选择账号，按原样提交长 userId', async () => {
  const calls = []
  const { state, events } = load('FranchiseMemberAccount.vue', {
    createFranchiseMember: async (orgId, data) => {
      calls.push([orgId, { ...data }])
      return { initialPassword: null }
    }
  })
  state.open()
  await vue.nextTick()
  assert.equal(state.mode.value, 'existing')
  state.form.roleCode = 'sales'
  await state.save()
  assert.equal(calls.length, 0)
  state.candidateKeyword.value = member.name
  await state.searchCandidates()
  await state.selectCandidate(member.userId)
  assert.equal(state.appointments.value[0].postId, ordinary.postId)
  state.form.roleCode = 'engineer'
  state.form.teamId = '72'
  await state.save()
  assert.deepEqual(calls, [['21', { userId: member.userId, roleCode: 'engineer', teamId: '72' }]])
  assert.deepEqual(events, [['created']])
})

test('新建人员显式请求创建账号，已有手机号交由服务端提示选择原账号', async () => {
  const calls = []
  const { state } = load('FranchiseMemberAccount.vue', {
    createFranchiseMember: async (orgId, data) => {
      calls.push([orgId, { ...data }])
      throw { msg: '该手机号已有人员，请切换到选择已有人员' }
    }
  })
  state.open()
  state.mode.value = 'new'
  state.resetPerson()
  await state.loadOptions()
  state.form.name = member.name
  state.form.mobile = member.mobile
  state.form.roleCode = 'sales'
  await state.save()
  assert.deepEqual(calls, [
    ['21', { roleCode: 'sales', name: member.name, mobile: member.mobile, createNew: true }]
  ])
  assert.match(state.error.value, /选择已有人员/)
})

test('重新查询或切换模式后，旧成员查询不能覆盖当前结果', async () => {
  let resolveFirst
  const { state } = load('FranchiseMemberAccount.vue', {
    getMemberCandidates: async (_orgId, keyword) =>
      keyword === '员工甲'
        ? new Promise((resolve) => {
            resolveFirst = resolve
          })
        : []
  })
  state.open()
  state.candidateKeyword.value = '员工甲'
  const first = state.searchCandidates()
  state.candidateKeyword.value = '员工乙'
  await state.searchCandidates()
  resolveFirst([member])
  await first
  assert.equal(state.candidates.value.length, 0)
})

test('老板岗位只读，可调整同一个人的普通岗位，整人交接保持禁用', async () => {
  const changes = []
  const { state, events } = load('FranchiseMemberAppointments.vue', {
    getMemberAppointments: async () => [ordinary, reserved],
    updateMemberAppointment: async (orgId, postId, data) =>
      changes.push([orgId, postId, { ...data }])
  })
  await state.open()
  assert.equal(state.protectedMember.value, true)
  assert.equal(state.canStartHandover.value, false)
  state.openEdit(reserved)
  assert.equal(state.editing.value, null)
  state.openEdit(ordinary)
  state.editForm.roleCode = 'engineer'
  state.editForm.teamId = '72'
  await state.saveEdit()
  assert.deepEqual(changes, [['21', ordinary.postId, { roleCode: 'engineer', teamId: '72' }]])
  assert.deepEqual(events, [['updated']])
})

test('离职交接按业务域核对接收岗位，无合格接收人时禁止提交', async () => {
  const submissions = []
  const { state } = load('FranchiseMemberAppointments.vue', {
    getMemberHandoverPreview: async () => ({
      items: [
        { domain: 'franchise-crm', label: '客户', inFlight: 3, transferred: 0, status: 'NONE' }
      ],
      candidatesByDomain: {
        'franchise-crm': [
          {
            userId: '57',
            name: '员工丙',
            roleCode: 'sales-lead',
            roleName: '现行角色名',
            teamId: '71',
            teamName: '甲组'
          }
        ],
        'franchise-engineering': [
          { userId: '54', name: '员工乙', roleCode: 'engineer', roleName: '工程人员', teamId: null }
        ]
      }
    }),
    handoverMember: async (orgId, data) => {
      submissions.push([orgId, data.fromUserId, { ...data.receivers }])
      return { items: [] }
    }
  })
  await state.open()
  await state.startHandover()
  const [candidate] = state.receiversFor('franchise-crm')
  assert.equal(state.receiverLabel('franchise-crm', candidate), '员工丙 · 现行角色名 · 甲组')
  assert.equal(
    state.receiverLabel('franchise-crm', { ...candidate, teamId: null, teamName: null }),
    '员工丙 · 现行角色名 · 全店（不分组）'
  )
  assert.equal(
    state.receiverLabel('franchise-crm', { ...candidate, teamName: null }),
    '员工丙 · 现行角色名 · 分组名称待核对'
  )
  assert.equal(state.canSubmitHandover.value, false)
  state.receivers.value['franchise-crm'] = '54'
  await state.saveHandover()
  assert.equal(submissions.length, 0)
  state.receivers.value['franchise-crm'] = '57'
  await state.saveHandover()
  assert.deepEqual(submissions, [['21', member.userId, { 'franchise-crm': '57' }]])
})

test('岗位调整已提交但在途复核未完成时刷新任职，不再提交旧表单', async () => {
  let reads = 0
  let writes = 0
  const changed = { ...ordinary, postId: '12', roleCode: 'engineer', teamId: '72' }
  const { state, events } = load('FranchiseMemberAppointments.vue', {
    getMemberAppointments: async () => (++reads === 1 ? [ordinary] : [changed]),
    updateMemberAppointment: async () => {
      writes++
      throw Object.assign(new Error('岗位已调整，但在途复核未完成'), { code: 1101000030 })
    }
  })
  await state.open()
  state.openEdit(ordinary)
  state.editForm.roleCode = 'engineer'
  state.editForm.teamId = '72'
  await state.saveEdit()
  await state.saveEdit()
  assert.equal(writes, 1)
  assert.equal(state.committedNeedsReview.value, true)
  assert.match(state.error.value, /岗位已调整/)
  assert.equal(state.editing.value, null)
  assert.equal(state.appointments.value[0].postId, changed.postId)
  assert.deepEqual(events, [['updated']])
})

test('身份切换后关闭旧任职弹窗，拒绝使用旧身份打开的调整表单', async () => {
  let writes = 0
  const { state, hooks, events } = load('FranchiseMemberAppointments.vue', {
    updateMemberAppointment: async () => writes++
  })
  await state.open()
  state.openEdit(ordinary)
  state.editForm.teamId = undefined
  hooks.switchIdentity()
  await state.saveEdit()
  assert.equal(writes, 0)
  assert.equal(state.visible.value, false)
  assert.deepEqual(events, [])
})
