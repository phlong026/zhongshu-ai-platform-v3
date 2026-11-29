<template>
  <el-button type="primary" class="mb-12px" @click="open">添加成员</el-button>
  <el-dialog
    v-model="visible"
    append-to-body
    title="添加加盟商成员"
    width="min(520px, 94vw)"
    :close-on-click-modal="false"
    :close-on-press-escape="!saving"
    :show-close="!saving"
    @closed="clear"
  >
    <div v-if="result">
      <el-input
        :model-value="buildStaffCredentialCopyText(result)"
        readonly
        type="textarea"
        :rows="7"
        aria-label="员工账号交付信息"
      />
    </div>
    <el-form v-else label-position="top" :disabled="loading || saving">
      <el-form-item label="姓名" required>
        <el-input v-model.trim="form.name" maxlength="20" />
      </el-form-item>
      <el-form-item label="手机号" required>
        <el-input v-model.trim="form.mobile" maxlength="11" />
      </el-form-item>
      <el-form-item label="岗位" required>
        <el-select v-model="form.roleCode" placeholder="选择岗位" @change="form.teamId = undefined">
          <el-option
            v-for="role in roles"
            :key="role.roleCode"
            :label="roleLabel(role.roleCode)"
            :value="role.roleCode"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="部门">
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
      <el-button
        v-else
        type="primary"
        :loading="saving"
        :disabled="loading || !form.name || !form.mobile || !form.roleCode"
        @click="save"
        >保存成员</el-button
      >
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { PostTemplate, StaffAccountResult, Team } from '@/api/platform/staff'
import { createFranchiseMember, getFranchiseMemberOptions } from '@/api/zs/franchise-people'
import type { PlatformId } from '@/utils/platformIdentity'
import { roleLabel } from '@/utils/platformRoles'
import { buildStaffCredentialCopyText } from '@/views/fr/org-staff/staffAccountDelivery'

const props = defineProps<{ orgId: PlatformId }>()
const emit = defineEmits<{ created: [] }>()
const visible = ref(false)
const loading = ref(false)
const optionsFailed = ref(false)
const saving = ref(false)
const error = ref('')
const result = ref<StaffAccountResult>()
const roles = ref<PostTemplate[]>([])
const teams = ref<Team[]>([])
const form = reactive({
  name: '',
  mobile: '',
  roleCode: '',
  teamId: undefined as PlatformId | undefined
})
const eligibleTeams = computed(() => {
  const line = roles.value.find((role) => role.roleCode === form.roleCode)?.line
  return teams.value.filter((team) => team.line === line || team.line === 'generic')
})
let active = true

async function loadOptions() {
  if (loading.value) return
  loading.value = true
  optionsFailed.value = false
  error.value = ''
  try {
    const options = await getFranchiseMemberOptions(props.orgId)
    roles.value = options.roles
    teams.value = options.teams
    if (!roles.value.length) error.value = '该加盟商暂无可指派的员工岗位'
  } catch (e: any) {
    optionsFailed.value = true
    error.value = e?.msg || e?.message || '加载岗位失败'
  } finally {
    loading.value = false
  }
}

function clear() {
  if (result.value) result.value.initialPassword = null
  result.value = undefined
  Object.assign(form, { name: '', mobile: '', roleCode: '', teamId: undefined })
}

function open() {
  clear()
  visible.value = true
  void loadOptions()
}

async function save() {
  if (saving.value || loading.value) return
  if (!form.name || !/^1\d{10}$/.test(form.mobile) || !form.roleCode) {
    error.value = '请填写姓名、11位手机号并选择岗位'
    return
  }
  saving.value = true
  error.value = ''
  try {
    const account = await createFranchiseMember(props.orgId, { ...form })
    if (!active) {
      account.initialPassword = null
      return
    }
    result.value = account
    emit('created')
  } catch (e: any) {
    error.value = e?.msg || e?.message || '添加成员失败'
  } finally {
    saving.value = false
  }
}

async function copy() {
  if (!result.value) return
  try {
    await navigator.clipboard.writeText(buildStaffCredentialCopyText(result.value))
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
onBeforeUnmount(() => {
  active = false
  clear()
})
</script>
