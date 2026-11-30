<template>
  <el-dialog
    v-model="visible"
    append-to-body
    :title="`业务任职 · ${member.name}`"
    width="min(700px, 94vw)"
    :close-on-click-modal="false"
    :close-on-press-escape="!saving"
    :show-close="!saving"
    @close="close"
    @closed="$emit('closed')"
  >
    <el-alert
      v-if="error"
      :title="error"
      :type="committedNeedsReview ? 'warning' : 'error'"
      :closable="false"
      class="mb-16px"
    />

    <template v-if="result">
      <p>本组织任职已撤销，交接结果如下。</p>
      <el-table :data="result.items" empty-text="无须转移的个人在办事项">
        <el-table-column prop="label" label="业务域" />
        <el-table-column prop="transferred" label="已转移" width="85" />
        <el-table-column label="结果">
          <template #default="{ row }">{{ handoverStatus[row.status] || row.status }}</template>
        </el-table-column>
      </el-table>
    </template>

    <template v-else-if="handoverOpen">
      <p v-if="previewLoading">正在读取在办事项…</p>
      <el-alert v-else-if="previewError" :title="previewError" type="error" :closable="false">
        <el-button type="primary" link @click="loadPreview">重试读取</el-button>
      </el-alert>
      <el-form v-else-if="preview" label-position="top" :disabled="saving" @submit.prevent>
        <p v-if="handoverRequirements.length">
          请为各类在办事项分别选择接收人，可以由不同员工承接。
        </p>
        <p v-else>已确认没有需要选择接收人的个人在办事项，可直接完成离职撤权。</p>
        <el-form-item
          v-for="item in handoverRequirements"
          :key="item.domain"
          :label="`${item.label}（${item.inFlight} 项）`"
          required
        >
          <el-select
            v-model="receivers[item.domain]"
            :disabled="!receiversFor(item.domain).length"
            placeholder="请选择接收人"
            class="w-full"
          >
            <el-option
              v-for="person in receiversFor(item.domain)"
              :key="person.userId"
              :value="person.userId"
              :label="receiverLabel(item.domain, person)"
            />
          </el-select>
          <p v-if="!receiversFor(item.domain).length">
            暂无符合岗位要求的在岗员工，暂时无法交接该类事项。
          </p>
        </el-form-item>
      </el-form>
    </template>

    <template v-else>
      <el-alert v-if="loadFailed" title="任职列表加载失败，请重试。" type="error" :closable="false">
        <el-button type="primary" link @click="loadAppointments">重试读取</el-button>
      </el-alert>
      <el-table v-loading="loading" :data="appointments" empty-text="当前无有效任职">
        <el-table-column prop="roleName" label="业务岗位" />
        <el-table-column label="业务部门">
          <template #default="{ row }">{{ row.teamName || '—' }}</template>
        </el-table-column>
        <el-table-column label="操作" min-width="170">
          <template #default="{ row }">
            <template v-if="row.manageable && !isRestrictedOwnerRole(row.roleCode)">
              <el-button
                type="primary"
                link
                :disabled="loading || optionsLoading || optionsFailed || saving"
                @click="openEdit(row)"
                >调整岗位</el-button
              >
              <el-button type="danger" link :disabled="loading || saving" @click="revoke(row)">
                撤销岗位
              </el-button>
            </template>
            <span v-else>受保护</span>
          </template>
        </el-table-column>
      </el-table>
      <el-alert
        v-if="optionsFailed"
        title="岗位选项加载失败，请重试。"
        type="error"
        :closable="false"
      >
        <el-button type="primary" link @click="loadOptions">重试加载岗位</el-button>
      </el-alert>
      <el-alert
        v-if="protectedMember"
        title="该成员持有老板或门店负责人岗位。老板交接请前往组织概览，门店负责人由总部维护。"
        type="info"
        :closable="false"
        class="mt-12px"
      >
        <el-button type="primary" link :disabled="saving" @click="$emit('manage-reserved')">
          前往组织概览
        </el-button>
      </el-alert>
      <el-form
        v-if="editing"
        label-position="top"
        class="mt-16px"
        :disabled="saving"
        @submit.prevent="saveEdit"
      >
        <el-form-item :label="`调整「${editing.roleName}」任职`" required>
          <el-select v-model="editForm.roleCode" @change="editForm.teamId = undefined">
            <el-option
              v-for="role in roles"
              :key="role.roleCode"
              :value="role.roleCode"
              :label="role.roleName || roleLabel(role.roleCode)"
              :disabled="occupiedRoles.has(role.roleCode)"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="业务部门">
          <el-select v-model="editForm.teamId" clearable placeholder="不选择部门">
            <el-option
              v-for="team in eligibleTeams"
              :key="team.deptId"
              :value="team.deptId"
              :label="team.name"
            />
          </el-select>
        </el-form-item>
        <el-button @click="editing = null">取消调整</el-button>
        <el-button type="primary" :loading="saving" :disabled="!canSaveEdit" @click="saveEdit">
          保存调整
        </el-button>
      </el-form>
    </template>

    <template #footer>
      <el-button v-if="handoverOpen && !result" :disabled="saving" @click="resetHandover">
        返回任职
      </el-button>
      <el-button :disabled="saving" @click="visible = false">关闭</el-button>
      <el-button
        v-if="handoverOpen && !result"
        type="danger"
        :loading="saving"
        :disabled="!canSubmitHandover"
        @click="saveHandover"
        >确认交接并撤权</el-button
      >
      <el-button v-else-if="canStartHandover" type="warning" plain @click="startHandover">
        办理离职交接
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { HandoverItem, HandoverResult, Team } from '@/api/platform/staff'
import { getFranchiseMemberOptions, type MemberRoleOption } from '@/api/zs/franchise-people'
import {
  getMemberAppointments,
  getMemberHandoverPreview,
  handoverMember,
  revokeMemberAppointment,
  updateMemberAppointment,
  type MemberAppointment,
  type MemberHandoverCandidate,
  type MemberHandoverPreview
} from '@/api/zs/member-appointments'
import { isCurrentGeneration, postGeneration, type PlatformId } from '@/utils/platformIdentity'
import { roleLabel } from '@/utils/platformRoles'
import { isRestrictedOwnerRole } from '@/views/fr/org-staff/staffAccountDelivery'

const props = defineProps<{ orgId: PlatformId; member: { userId: string; name: string } }>()
const emit = defineEmits<{ updated: []; closed: []; 'manage-reserved': [] }>()
const visible = ref(false)
const saving = ref(false)
const loading = ref(false)
const loadFailed = ref(false)
const optionsLoading = ref(false)
const optionsFailed = ref(false)
const error = ref('')
const committedNeedsReview = ref(false)
const appointments = ref<MemberAppointment[]>([])
const roles = ref<MemberRoleOption[]>([])
const teams = ref<Team[]>([])
const editing = ref<MemberAppointment | null>(null)
const editForm = reactive({ roleCode: '', teamId: undefined as PlatformId | undefined })
const handoverOpen = ref(false)
const previewLoading = ref(false)
const previewError = ref('')
const preview = ref<MemberHandoverPreview | null>(null)
const receivers = ref<Record<string, string>>({})
const result = ref<HandoverResult | null>(null)
const handoverStatus: Record<HandoverItem['status'], string> = {
  HANDED_OVER: '已交接',
  NONE: '无须交接',
  ORGANIZATION_SHARED: '组织共享，保留原归属',
  PENDING_UNASSIGNED: '待分配',
  NOT_INTEGRATED: '尚未接入',
  SCAN_FAILED: '待核对'
}

const protectedMember = computed(() =>
  appointments.value.some((post) => isRestrictedOwnerRole(post.roleCode))
)
const canStartHandover = computed(
  () =>
    !loading.value &&
    !saving.value &&
    !loadFailed.value &&
    !protectedMember.value &&
    appointments.value.length > 0 &&
    appointments.value.every((post) => post.manageable)
)
const occupiedRoles = computed(
  () =>
    new Set(
      appointments.value
        .filter((post) => post.postId !== editing.value?.postId)
        .map((post) => post.roleCode)
    )
)
const eligibleTeams = computed(() => {
  const line = roles.value.find((role) => role.roleCode === editForm.roleCode)?.line
  return line ? teams.value.filter((team) => team.line === line || team.line === 'generic') : []
})
const canSaveEdit = computed(
  () =>
    !!editing.value &&
    !saving.value &&
    !optionsLoading.value &&
    !optionsFailed.value &&
    roles.value.some((role) => role.roleCode === editForm.roleCode) &&
    !occupiedRoles.value.has(editForm.roleCode) &&
    (!editForm.teamId || eligibleTeams.value.some((team) => team.deptId === editForm.teamId)) &&
    (editForm.roleCode !== editing.value.roleCode ||
      (editForm.teamId ?? null) !== editing.value.teamId)
)
const handoverRequirements = computed(
  () => preview.value?.items.filter((item) => item.inFlight > 0) ?? []
)
const canSubmitHandover = computed(
  () =>
    handoverOpen.value &&
    canStartHandover.value &&
    !previewLoading.value &&
    !!preview.value &&
    handoverRequirements.value.every((item) =>
      receiversFor(item.domain).some((person) => person.userId === receivers.value[item.domain])
    )
)

let generation = 0
let previewGeneration = 0
let identityGeneration = 0

function currentScope() {
  const {
    orgId,
    member: { userId }
  } = props
  const opened = generation
  const platformGeneration = identityGeneration
  return {
    orgId,
    userId,
    platformGeneration,
    current: () => {
      if (
        !visible.value ||
        opened !== generation ||
        orgId !== props.orgId ||
        userId !== props.member.userId
      )
        return false
      if (isCurrentGeneration(platformGeneration)) return true
      visible.value = false
      return false
    }
  }
}

function resetHandover() {
  previewGeneration++
  handoverOpen.value = false
  previewLoading.value = false
  previewError.value = ''
  preview.value = null
  receivers.value = {}
}

function close() {
  generation++
  resetHandover()
}

async function open() {
  identityGeneration = postGeneration()
  visible.value = true
  await Promise.all([loadAppointments(), loadOptions()])
}

async function loadAppointments() {
  const scope = currentScope()
  if (!scope.current() || loading.value) return
  loading.value = true
  loadFailed.value = false
  try {
    const posts = await getMemberAppointments(scope.orgId, scope.userId, scope.platformGeneration)
    if (scope.current()) appointments.value = posts
  } catch {
    if (!scope.current()) return
    appointments.value = []
    editing.value = null
    loadFailed.value = true
  } finally {
    if (scope.current()) loading.value = false
  }
}

async function loadOptions() {
  const scope = currentScope()
  if (!scope.current() || optionsLoading.value) return
  optionsLoading.value = true
  optionsFailed.value = false
  try {
    const options = await getFranchiseMemberOptions(scope.orgId, scope.platformGeneration)
    if (!scope.current()) return
    roles.value = options.roles
    teams.value = options.teams
  } catch {
    if (scope.current()) optionsFailed.value = true
  } finally {
    if (scope.current()) optionsLoading.value = false
  }
}

function getManageablePost(postId: string) {
  if (loading.value || loadFailed.value || !currentScope().current()) return
  return appointments.value.find(
    (post) => post.postId === postId && post.manageable && !isRestrictedOwnerRole(post.roleCode)
  )
}

function openEdit(post: MemberAppointment) {
  const target = getManageablePost(post.postId)
  if (!target || saving.value || optionsLoading.value || optionsFailed.value) return
  error.value = ''
  editing.value = target
  editForm.roleCode = target.roleCode
  editForm.teamId = target.teamId ?? undefined
}

async function saveEdit() {
  if (!editing.value || !canSaveEdit.value) return
  const target = getManageablePost(editing.value.postId)
  if (!target) return
  const scope = currentScope()
  const data = { roleCode: editForm.roleCode, teamId: editForm.teamId || null }
  await mutate(
    scope,
    async () => {
      await updateMemberAppointment(scope.orgId, target.postId, data, scope.platformGeneration)
      return '岗位已调整'
    },
    '调整岗位失败，请核对后重试'
  )
}

async function revoke(post: MemberAppointment) {
  const target = getManageablePost(post.postId)
  if (!target || saving.value) return
  const scope = currentScope()
  await mutate(
    scope,
    async () => {
      try {
        await ElMessageBox.confirm(`仅撤销「${target.roleName}」任职？`, '撤销岗位', {
          type: 'warning'
        })
      } catch (e) {
        if (e === 'cancel' || e === 'close') return
        throw e
      }
      if (!scope.current()) return
      await revokeMemberAppointment(scope.orgId, target.postId, scope.platformGeneration)
      return '岗位已撤销'
    },
    '撤销岗位失败，请核对任职与在办事项'
  )
}

function receiversFor(domain: string) {
  return preview.value?.candidatesByDomain[domain] ?? []
}

function receiverLabel(domain: string, person: MemberHandoverCandidate) {
  const label = `${person.name} · ${person.roleName || roleLabel(person.roleCode)}`
  if (domain !== 'franchise-crm') return label
  const group = person.teamName || (person.teamId ? '分组名称待核对' : '全店（不分组）')
  return `${label} · ${group}`
}

async function startHandover() {
  if (!canStartHandover.value) return
  error.value = ''
  editing.value = null
  handoverOpen.value = true
  await loadPreview()
}

async function loadPreview() {
  if (!handoverOpen.value || !canStartHandover.value) return
  const scope = currentScope()
  if (!scope.current()) return
  const requested = ++previewGeneration
  const isCurrent = () => scope.current() && handoverOpen.value && requested === previewGeneration
  previewLoading.value = true
  previewError.value = ''
  preview.value = null
  receivers.value = {}
  try {
    const data = await getMemberHandoverPreview(scope.orgId, scope.userId, scope.platformGeneration)
    if (!isCurrent()) return
    if (
      !Array.isArray(data.items) ||
      !data.candidatesByDomain ||
      data.items.some(
        (item) => item.inFlight < 0 || ['SCAN_FAILED', 'NOT_INTEGRATED'].includes(item.status)
      )
    ) {
      throw new Error('在办事项暂时无法核对，请重试读取后再交接。')
    }
    preview.value = data
  } catch (e: any) {
    if (isCurrent())
      previewError.value = e?.msg || e?.message || '在办事项暂时没加载，请重试读取后再交接。'
  } finally {
    if (isCurrent()) previewLoading.value = false
  }
}

async function saveHandover() {
  if (!canSubmitHandover.value) return
  const scope = currentScope()
  const chosen = Object.fromEntries(
    handoverRequirements.value.map((item) => [item.domain, receivers.value[item.domain]])
  )
  await mutate(
    scope,
    async () => {
      const completed = await handoverMember(
        scope.orgId,
        { fromUserId: scope.userId, receivers: chosen },
        scope.platformGeneration
      )
      if (!scope.current()) return
      result.value = completed
      return '离职交接已完成'
    },
    '交接结果尚未确认，请重新读取在办事项后再办理'
  )
}

async function mutate(
  scope: ReturnType<typeof currentScope>,
  change: () => Promise<string | undefined>,
  fallback: string
) {
  if (saving.value || !scope.current()) return
  saving.value = true
  error.value = ''
  committedNeedsReview.value = false
  try {
    const message = await change()
    if (!message || !scope.current()) return
    editing.value = null
    ElMessage.success(message)
    emit('updated')
    await loadAppointments()
  } catch (e: any) {
    if (!scope.current()) return
    const message = e?.msg || e?.message || ''
    committedNeedsReview.value =
      String(e?.code) === '1101000030' ||
      /岗位已(?:调整|撤销|提交|完成)|交接已(?:提交|完成)/.test(message)
    if (committedNeedsReview.value) {
      editing.value = null
      resetHandover()
      error.value = message || '操作已提交，在途事项复核尚未完成，请核对待分配清单。'
    } else if (handoverOpen.value) {
      preview.value = null
      previewError.value = '请重新读取在办事项后再办理。'
    }
    if (!committedNeedsReview.value) error.value = message || fallback
    emit('updated')
    await loadAppointments()
  } finally {
    if (scope.current()) saving.value = false
  }
}

onMounted(() => void open())
onBeforeUnmount(close)
</script>
