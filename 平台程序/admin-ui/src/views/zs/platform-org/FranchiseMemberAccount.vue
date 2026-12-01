<template>
  <el-button type="primary" class="mb-12px" @click="open(false)">添加成员</el-button>
  <el-button type="primary" plain class="mb-12px" @click="open(true)">新增老板</el-button>
  <el-dialog
    v-model="visible"
    append-to-body
    :title="bossMode ? '新增加盟商老板' : '添加加盟商成员'"
    width="min(560px, 94vw)"
    :close-on-click-modal="false"
    :close-on-press-escape="!saving"
    :show-close="!saving"
    @close="clear"
  >
    <el-input
      v-if="result"
      :model-value="buildStaffCredentialCopyText(result, bossMode)"
      readonly
      type="textarea"
      :rows="7"
      :aria-label="bossMode ? '老板账号交付信息' : '员工账号交付信息'"
    />
    <el-form v-else label-position="top" :disabled="loading || saving" @submit.prevent>
      <el-form-item label="人员来源">
        <el-radio-group v-model="mode" @change="resetPerson">
          <el-radio value="existing">选择已有人员</el-radio>
          <el-radio value="new">新建人员</el-radio>
        </el-radio-group>
      </el-form-item>
      <template v-if="mode === 'existing'">
        <el-form-item label="查找人员">
          <el-input
            v-model.trim="candidateKeyword"
            placeholder="输入姓名、手机号或后台账号"
            maxlength="100"
            clearable
            @keyup.enter="searchCandidates"
          >
            <template #append>
              <el-button :loading="searching" @click="searchCandidates">查找</el-button>
            </template>
          </el-input>
        </el-form-item>
        <el-form-item v-if="candidates.length || candidateId" label="选择人员" required>
          <el-select
            :model-value="candidateId"
            placeholder="核对资料后选择人员"
            clearable
            class="w-full"
            @change="selectCandidate"
          >
            <el-option
              v-for="person in candidates"
              :key="person.userId"
              :value="person.userId"
              :label="[person.name, person.mobile, person.username].filter(Boolean).join(' · ')"
            />
          </el-select>
        </el-form-item>
        <p v-if="searched && !candidates.length" class="mb-12px">没有找到可添加的人员。</p>
        <el-form-item v-if="candidateId" label="此人在本组织的岗位">
          <el-table v-loading="appointmentLoading" :data="appointments" empty-text="暂无岗位">
            <el-table-column prop="roleName" label="业务岗位" />
            <el-table-column label="业务部门">
              <template #default="{ row }">{{ row.teamName || '—' }}</template>
            </el-table-column>
          </el-table>
          <el-button
            v-if="appointmentFailed"
            link
            type="primary"
            @click="selectCandidate(candidateId)"
          >
            重试读取岗位
          </el-button>
        </el-form-item>
      </template>
      <template v-else>
        <el-form-item label="姓名" required>
          <el-input v-model.trim="form.name" maxlength="20" />
        </el-form-item>
        <el-form-item label="手机号" required>
          <el-input v-model.trim="form.mobile" maxlength="11" />
        </el-form-item>
      </template>
      <el-alert
        v-if="bossMode"
        title="新增老板与原老板共享本门店经营管理权限，不变更主联系人或创建新门店。"
        type="info"
        :closable="false"
        class="mb-12px"
      />
      <el-form-item v-if="!bossMode" label="业务岗位" required>
        <el-select v-model="form.roleCode" placeholder="选择岗位" @change="form.teamId = undefined">
          <el-option
            v-for="role in roles"
            :key="role.roleCode"
            :label="role.roleName || roleLabel(role.roleCode)"
            :value="role.roleCode"
            :disabled="heldRoles.has(role.roleCode)"
          />
        </el-select>
      </el-form-item>
      <el-form-item v-if="!bossMode" label="业务部门">
        <el-select v-model="form.teamId" clearable placeholder="不选择部门">
          <el-option
            v-for="team in eligibleTeams"
            :key="team.deptId"
            :label="team.name"
            :value="team.deptId"
          />
        </el-select>
      </el-form-item>
    </el-form>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <template #footer>
      <el-button :disabled="saving" @click="visible = false">{{
        result ? '完成' : '取消'
      }}</el-button>
      <el-button v-if="result" type="primary" @click="copy">复制账号信息</el-button>
      <el-button v-else-if="optionsFailed" @click="loadOptions">重新加载岗位</el-button>
      <el-button v-else type="primary" :loading="saving" :disabled="!canSave" @click="save">
        {{ bossMode ? '开通老板' : '保存成员' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { StaffAccountResult, Team } from '@/api/platform/staff'
import {
  createFranchiseMember,
  createFranchiseBoss,
  getFranchiseMemberOptions,
  type MemberRoleOption
} from '@/api/zs/franchise-people'
import {
  getMemberAppointments,
  getMemberCandidates,
  type MemberAppointment,
  type MemberCandidate
} from '@/api/zs/member-appointments'
import { isCurrentGeneration, postGeneration, type PlatformId } from '@/utils/platformIdentity'
import { roleLabel } from '@/utils/platformRoles'
import { buildStaffCredentialCopyText } from '@/views/fr/org-staff/staffAccountDelivery'

const props = defineProps<{ orgId: PlatformId }>()
const emit = defineEmits<{ created: [] }>()
const visible = ref(false)
const bossMode = ref(false)
const loading = ref(false)
const optionsFailed = ref(false)
const saving = ref(false)
const error = ref('')
const result = ref<StaffAccountResult>()
const roles = ref<MemberRoleOption[]>([])
const teams = ref<Team[]>([])
const mode = ref<'existing' | 'new'>('existing')
const candidateKeyword = ref('')
const candidates = ref<MemberCandidate[]>([])
const candidateId = ref('')
const searching = ref(false)
const searched = ref(false)
const appointments = ref<MemberAppointment[]>([])
const appointmentLoading = ref(false)
const appointmentFailed = ref(false)
const form = reactive({
  name: '',
  mobile: '',
  roleCode: '',
  teamId: undefined as PlatformId | undefined
})
const eligibleTeams = computed(() => {
  const line = roles.value.find((role) => role.roleCode === form.roleCode)?.line
  return line ? teams.value.filter((team) => team.line === line || team.line === 'generic') : []
})
const heldRoles = computed(() => new Set(appointments.value.map((post) => post.roleCode)))
const canSave = computed(() => {
  if (loading.value || saving.value || optionsFailed.value || searching.value) return false
  if (bossMode.value) {
    if (heldRoles.value.has('boss')) return false
  } else {
    if (
      !roles.value.some((role) => role.roleCode === form.roleCode) ||
      heldRoles.value.has(form.roleCode)
    ) return false
    if (form.teamId && !eligibleTeams.value.some((team) => team.deptId === form.teamId)) return false
  }
  return mode.value === 'new'
    ? !!form.name && /^1\d{10}$/.test(form.mobile)
    : !!candidateId.value && !appointmentLoading.value && !appointmentFailed.value
})
let modalGeneration = 0
let searchGeneration = 0
let appointmentGeneration = 0
let identityGeneration = 0

function currentIdentity() {
  if (isCurrentGeneration(identityGeneration)) return true
  visible.value = false
  return false
}

function isCurrent(generation: number, orgId: PlatformId) {
  return (
    visible.value && generation === modalGeneration && orgId === props.orgId && currentIdentity()
  )
}

async function loadOptions() {
  if (loading.value || !currentIdentity()) return
  const orgId = props.orgId
  const generation = modalGeneration
  loading.value = true
  optionsFailed.value = false
  error.value = ''
  try {
    const options = await getFranchiseMemberOptions(orgId, identityGeneration)
    if (!isCurrent(generation, orgId)) return
    roles.value = options.roles
    teams.value = options.teams
    if (!bossMode.value && !roles.value.length) error.value = '该加盟商暂无可指派的员工岗位'
  } catch (e: any) {
    if (!isCurrent(generation, orgId)) return
    optionsFailed.value = true
    error.value = e?.msg || e?.message || '加载岗位失败'
  } finally {
    if (isCurrent(generation, orgId)) loading.value = false
  }
}

function resetCandidate() {
  appointmentGeneration++
  candidateId.value = ''
  appointments.value = []
  appointmentLoading.value = false
  appointmentFailed.value = false
}

function resetPerson() {
  searchGeneration++
  candidateKeyword.value = ''
  candidates.value = []
  searching.value = false
  searched.value = false
  resetCandidate()
  Object.assign(form, { name: '', mobile: '', roleCode: '', teamId: undefined })
  error.value = ''
}

function clear() {
  modalGeneration++
  if (result.value) result.value.initialPassword = null
  result.value = undefined
  roles.value = []
  teams.value = []
  loading.value = false
  optionsFailed.value = false
  saving.value = false
  mode.value = 'existing'
  resetPerson()
}

function open(asBoss: boolean) {
  clear()
  bossMode.value = asBoss
  identityGeneration = postGeneration()
  visible.value = true
  if (!asBoss) void loadOptions()
}

async function searchCandidates() {
  if (!visible.value || mode.value !== 'existing' || saving.value || !currentIdentity()) return
  const keyword = candidateKeyword.value.trim()
  const generation = ++searchGeneration
  const orgId = props.orgId
  const modal = modalGeneration
  const isLatest = () => generation === searchGeneration && isCurrent(modal, orgId)
  resetCandidate()
  candidates.value = []
  searched.value = false
  searching.value = keyword.length >= 2
  error.value = ''
  if (!searching.value) {
    error.value = '请输入至少 2 个字的查询内容'
    return
  }
  try {
    const people = await getMemberCandidates(orgId, keyword, identityGeneration)
    if (!isLatest()) return
    candidates.value = people
    searched.value = true
  } catch (e: any) {
    if (isLatest()) error.value = e?.msg || e?.message || '查找人员失败，请重试'
  } finally {
    if (isLatest()) searching.value = false
  }
}

async function selectCandidate(userId?: string) {
  if (!visible.value || mode.value !== 'existing' || saving.value || !currentIdentity()) return
  resetCandidate()
  if (!userId || !candidates.value.some((candidate) => candidate.userId === userId)) return
  candidateId.value = userId
  const generation = appointmentGeneration
  const orgId = props.orgId
  const modal = modalGeneration
  const isLatest = () => generation === appointmentGeneration && isCurrent(modal, orgId)
  appointmentLoading.value = true
  error.value = ''
  try {
    const posts = await getMemberAppointments(orgId, userId, identityGeneration)
    if (isLatest()) appointments.value = posts
  } catch (e: any) {
    if (!isLatest()) return
    appointmentFailed.value = true
    error.value = e?.msg || e?.message || '读取该人员的现有岗位失败，请重试'
  } finally {
    if (isLatest()) appointmentLoading.value = false
  }
}

async function save() {
  if (!visible.value || !currentIdentity() || !canSave.value) return
  const generation = modalGeneration
  const orgId = props.orgId
  const teamId = form.teamId
  const selection = { roleCode: form.roleCode, ...(teamId ? { teamId } : {}) }
  const data =
    mode.value === 'existing'
      ? { ...selection, userId: candidateId.value }
      : { ...selection, name: form.name, mobile: form.mobile, createNew: true as const }
  saving.value = true
  error.value = ''
  try {
    const account = bossMode.value
      ? await createFranchiseBoss(orgId,
          mode.value === 'existing' ? { userId: candidateId.value } : { name: form.name, mobile: form.mobile },
          identityGeneration)
      : await createFranchiseMember(orgId, data, identityGeneration)
    if (!isCurrent(generation, orgId)) {
      account.initialPassword = null
      return
    }
    result.value = account
    emit('created')
  } catch (e: any) {
    if (isCurrent(generation, orgId)) error.value = e?.msg || e?.message || '添加成员失败'
  } finally {
    if (isCurrent(generation, orgId)) saving.value = false
  }
}

async function copy() {
  if (!result.value || !currentIdentity()) return
  try {
    await navigator.clipboard.writeText(buildStaffCredentialCopyText(result.value, bossMode.value))
    ElMessage.success('账号信息已复制')
  } catch {
    error.value = '复制失败，请选中文字手动复制'
  }
}

function canNavigate() {
  if (!saving.value) return true
  ElMessage.warning('员工账号正在开通，请等待交付结果')
  return false
}

onBeforeRouteLeave(canNavigate)
onBeforeRouteUpdate(canNavigate)
onBeforeUnmount(clear)
</script>
