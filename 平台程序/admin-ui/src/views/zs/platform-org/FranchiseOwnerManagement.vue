<template>
  <section class="franchise-owner-management" v-loading="loading">
    <div class="section-heading">
      <div>
        <h3>老板账号管理</h3>
        <p>一个加盟商可有多位老板；主联系人变更不影响其他共同老板。</p>
      </div>
      <el-button :loading="loading" @click="load">刷新</el-button>
    </div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" class="mb-12px" />
    <el-table :data="accounts" row-key="userId" empty-text="暂无老板账号">
      <el-table-column prop="name" label="姓名" min-width="100" />
      <el-table-column label="身份" width="110">
        <template #default="{ row }">
          <el-tag v-if="row.primary" type="success">主联系人</el-tag>
          <span v-else>共同老板</span>
        </template>
      </el-table-column>
      <el-table-column prop="loginName" label="登录账号" min-width="150" show-overflow-tooltip />
      <el-table-column prop="mobile" label="手机号" min-width="125" />
      <el-table-column label="老板权限" width="110">
        <template #default="{ row }">
          <el-tag :type="row.active ? 'success' : 'info'">{{ row.active ? '正常' : '已停用' }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="个人账号" width="110">
        <template #default="{ row }">
          <span>{{ row.userActive ? '正常' : '全局已停用' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="操作" min-width="190" fixed="right">
        <template #default="{ row }">
          <el-button type="primary" link :disabled="!row.userActive" @click="openReset(row)">
            重置密码
          </el-button>
          <el-button
            v-if="row.active && !row.primary"
            type="danger"
            link
            :disabled="!row.userActive"
            @click="openStatus(row, false)"
          >停用</el-button>
          <el-button
            v-else-if="!row.active"
            type="success"
            link
            :disabled="!row.userActive"
            @click="openStatus(row, true)"
          >恢复</el-button>
          <el-tooltip v-else-if="row.primary" content="主联系人需先办理老板交接">
            <span class="primary-protected">主联系人</span>
          </el-tooltip>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="statusVisible" :title="statusActive ? '恢复老板身份' : '停用老板身份'"
      width="min(480px, 94vw)" append-to-body :close-on-click-modal="false"
      :show-close="!saving" :close-on-press-escape="!saving" @closed="clearStatus">
      <p>{{ statusTarget?.name }} · {{ statusTarget?.loginName }}</p>
      <el-alert
        :title="statusActive
          ? '恢复后，该账号重新获得本门店老板工作台权限。原账号密码和微信绑定不变。'
          : '仅撤销该人员在本门店的老板身份，不停用个人账号，不影响其其他组织任职和本门店其他岗位。系统会阻止停用最后一位有效老板。'"
        :type="statusActive ? 'info' : 'warning'" :closable="false" />
      <el-form label-position="top" :disabled="saving" class="dialog-form">
        <el-form-item label="操作原因" required>
          <el-input v-model="statusReason" type="textarea" :rows="3" maxlength="500" />
        </el-form-item>
      </el-form>
      <el-alert v-if="statusError" :title="statusError" type="error" :closable="false" />
      <template #footer>
        <el-button :disabled="saving" @click="statusVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!statusReason.trim()" @click="saveStatus">
          确认{{ statusActive ? '恢复' : '停用' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="resetVisible" title="重置老板登录密码" width="min(520px, 94vw)"
      append-to-body :close-on-click-modal="false" :show-close="!saving"
      :close-on-press-escape="!saving" @closed="clearReset">
      <p>{{ resetTarget?.name }} · {{ resetAccount?.loginName }}</p>
      <el-alert v-if="resetAccount && !resetAccount.resetAllowed"
        :title="resetAccount.blockedReason" type="warning" :closable="false" />
      <template v-else>
        <el-alert :title="resetImpact" type="warning" :closable="false" />
        <el-form label-position="top" :disabled="saving" class="dialog-form" autocomplete="off">
          <el-form-item label="新密码" required>
            <el-input v-model="password" type="password" show-password autocomplete="new-password"
              maxlength="32" placeholder="8至32位，包含字母和数字" />
          </el-form-item>
          <el-form-item label="确认新密码" required>
            <el-input v-model="confirmation" type="password" show-password autocomplete="new-password" maxlength="32" />
          </el-form-item>
          <el-form-item label="输入完整组织名称确认" required>
            <el-input v-model="confirmedName" />
          </el-form-item>
          <el-form-item label="重置原因" required>
            <el-input v-model="resetReason" type="textarea" :rows="2" maxlength="500" />
          </el-form-item>
        </el-form>
        <el-alert v-if="resetError" :title="resetError" type="error" :closable="false" />
      </template>
      <template #footer>
        <el-button :disabled="saving" @click="resetVisible = false">关闭</el-button>
        <el-button v-if="resetAccount?.resetAllowed" type="primary" :loading="saving"
          :disabled="!validReset" @click="saveReset">确认重置</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { PlatformId } from '@/utils/platformIdentity'
import type { OrganizationAccount } from '@/api/zs/platform-org'
import {
  getFranchiseBossAccounts,
  getFranchiseBossAccount,
  resetFranchiseBossPassword,
  setFranchiseBossStatus,
  type FranchiseBossAccount
} from '@/api/zs/franchise-owners'

const props = defineProps<{ orgId: PlatformId; orgName: string }>()
const emit = defineEmits<{ updated: [] }>()
const accounts = ref<FranchiseBossAccount[]>([])
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const statusVisible = ref(false)
const statusTarget = ref<FranchiseBossAccount | null>(null)
const statusActive = ref(false)
const statusReason = ref('')
const statusError = ref('')
const statusRequestKey = ref('')
const resetVisible = ref(false)
const resetTarget = ref<FranchiseBossAccount | null>(null)
const resetAccount = ref<OrganizationAccount | null>(null)
const password = ref('')
const confirmation = ref('')
const confirmedName = ref('')
const resetReason = ref('')
const resetError = ref('')
const resetRequestKey = ref('')
const validReset = computed(() =>
  /^[\x21-\x7e]{8,32}$/.test(password.value) &&
  /[A-Za-z]/.test(password.value) &&
  /[0-9]/.test(password.value) &&
  password.value === confirmation.value &&
  confirmedName.value === props.orgName &&
  !!resetReason.value.trim()
)
const resetImpact = computed(() => resetAccount.value && resetAccount.value.relatedOrganizations.length > 1
  ? '该用户还关联' + (resetAccount.value.relatedOrganizations.length - 1) +
    '个其他组织。密码属于个人账号，重置后其所有组织登录均需重新登录。'
  : '重置后该个人账号的现有登录会退出，微信绑定保留。请将新密码交给账号本人。')
const message = (e: any) => e?.msg || e?.message || '操作失败，请核对后重试'

async function load() {
  loading.value = true
  error.value = ''
  try {
    accounts.value = await getFranchiseBossAccounts(props.orgId)
  } catch (e) {
    error.value = message(e)
  } finally {
    loading.value = false
  }
}
function openStatus(row: FranchiseBossAccount, active: boolean) {
  statusTarget.value = row
  statusActive.value = active
  statusReason.value = ''
  statusError.value = ''
  statusRequestKey.value = crypto.randomUUID()
  statusVisible.value = true
}
function clearStatus() {
  if (saving.value) return
  statusTarget.value = null
  statusReason.value = ''
  statusError.value = ''
  statusRequestKey.value = ''
}
async function saveStatus() {
  const target = statusTarget.value
  if (!target || saving.value || !statusReason.value.trim()) return
  saving.value = true
  statusError.value = ''
  try {
    await setFranchiseBossStatus(props.orgId, target.userId, {
      active: statusActive.value,
      reason: statusReason.value.trim(),
      requestKey: statusRequestKey.value
    })
    statusVisible.value = false
    await load()
    emit('updated')
    ElMessage.success(statusActive.value ? '老板身份已恢复' : '老板身份已停用')
  } catch (e) {
    statusError.value = message(e)
  } finally {
    saving.value = false
  }
}
async function openReset(row: FranchiseBossAccount) {
  resetTarget.value = row
  resetError.value = ''
  resetAccount.value = null
  try {
    resetAccount.value = await getFranchiseBossAccount(props.orgId, row.userId)
    password.value = ''
    confirmation.value = ''
    confirmedName.value = ''
    resetReason.value = ''
    resetRequestKey.value = crypto.randomUUID()
    resetVisible.value = true
  } catch (e) {
    ElMessage.error(message(e))
  }
}
function clearReset() {
  if (saving.value) return
  resetTarget.value = null
  resetAccount.value = null
  password.value = ''
  confirmation.value = ''
  confirmedName.value = ''
  resetReason.value = ''
  resetError.value = ''
  resetRequestKey.value = ''
}
async function saveReset() {
  const target = resetTarget.value
  if (!target || !validReset.value || saving.value) return
  saving.value = true
  resetError.value = ''
  try {
    await resetFranchiseBossPassword(props.orgId, target.userId, {
      password: password.value,
      confirmedName: confirmedName.value,
      reason: resetReason.value.trim(),
      requestKey: resetRequestKey.value
    })
    resetVisible.value = false
    await load()
    emit('updated')
    ElMessage.success('老板登录密码已重置，原登录已退出')
  } catch (e) {
    resetError.value = message(e)
  } finally {
    saving.value = false
  }
}
onMounted(() => { void load() })
</script>

<style scoped>
.franchise-owner-management { margin-bottom: 18px; }
.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.section-heading h3 { margin: 0; font-size: 15px; font-weight: 600; }
.section-heading p { margin: 4px 0 0; color: var(--el-text-color-secondary); font-size: 12px; }
.dialog-form { margin-top: 18px; }
.primary-protected { color: var(--el-text-color-secondary); font-size: 12px; }
:deep(.el-alert) { margin-bottom: 12px; }
</style>
