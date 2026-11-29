<template>
  <section class="headquarters-account">
    <el-button type="primary" @click="openForm">开通总部员工账号</el-button>
    <el-dialog
      v-model="formOpen"
      :title="delivery ? '总部账号已开通' : '开通总部员工账号'"
      width="min(480px, 94vw)"
      append-to-body
      :close-on-click-modal="false"
      :close-on-press-escape="!saving"
      :show-close="!saving"
      @close="clear"
    >
      <template v-if="delivery">
        <el-descriptions :column="1" border>
          <el-descriptions-item label="所属组织">{{ delivery.orgName }}</el-descriptions-item>
          <el-descriptions-item label="员工"
            >{{ delivery.name }} · {{ delivery.roleName }}</el-descriptions-item
          >
          <el-descriptions-item label="登录账号">{{ delivery.loginName }}</el-descriptions-item>
          <el-descriptions-item v-if="delivery.initialPassword" label="初始密码">
            {{ delivery.initialPassword }}
          </el-descriptions-item>
        </el-descriptions>
        <el-alert
          class="delivery-notice"
          :title="
            delivery.initialPassword
              ? '初始密码仅显示一次，请交付给账号本人。请在 48 小时内首次登录并修改密码。'
              : '本次未返回初始密码，请核对账号交付状态。'
          "
          type="info"
          :closable="false"
        />
        <el-button @click="clear">完成</el-button>
      </template>
      <el-form v-else label-position="top" :disabled="saving" @submit.prevent="submit">
        <el-form-item label="姓名" required>
          <el-input v-model.trim="form.name" maxlength="20" />
        </el-form-item>
        <el-form-item label="员工手机号" required>
          <el-input v-model.trim="form.mobile" maxlength="11" inputmode="numeric" />
        </el-form-item>
        <el-form-item label="总部岗位" required>
          <el-select v-model="form.roleCode" placeholder="请选择岗位">
            <el-option label="总部管理员" value="hq-admin" />
            <el-option label="总部财务" value="finance" />
          </el-select>
        </el-form-item>
        <el-alert
          v-if="error"
          class="delivery-notice"
          :title="error"
          type="error"
          :closable="false"
        />
        <el-button :disabled="saving" @click="clear">取消</el-button>
        <el-button type="primary" native-type="submit" :loading="saving" :disabled="!valid">
          开通账号
        </el-button>
      </el-form>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onDeactivated, reactive, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { createHeadquartersStaffAccount, type HeadquartersStaffRole } from '@/api/platform/staff'
import type { PlatformId } from '@/utils/platformIdentity'

const props = defineProps<{ orgId: PlatformId }>()
const emit = defineEmits<{ created: [] }>()
const formOpen = ref(false)
const saving = ref(false)
const error = ref('')
const delivery = ref<Awaited<ReturnType<typeof createHeadquartersStaffAccount>> | null>(null)
const form = reactive({ name: '', mobile: '', roleCode: '' as HeadquartersStaffRole | '' })
const valid = computed(
  () =>
    !!form.name.trim() &&
    /^1\d{10}$/.test(form.mobile.trim()) &&
    (form.roleCode === 'hq-admin' || form.roleCode === 'finance')
)
let active = true

function clear() {
  formOpen.value = false
  delivery.value = null
  error.value = ''
  Object.assign(form, { name: '', mobile: '', roleCode: '' })
}

function openForm() {
  if (saving.value) return
  clear()
  formOpen.value = true
}

async function submit() {
  const roleCode = form.roleCode
  if (!active || !formOpen.value || saving.value || !valid.value || !roleCode) return
  saving.value = true
  error.value = ''
  try {
    const result = await createHeadquartersStaffAccount({
      orgId: props.orgId,
      name: form.name.trim(),
      mobile: form.mobile.trim(),
      roleCode
    })
    if (!active || !formOpen.value) return
    delivery.value = result
    emit('created')
  } catch (cause) {
    if (active && formOpen.value)
      error.value =
        cause instanceof Error && cause.message
          ? cause.message
          : '开通结果未确认，请核对成员列表后重试。'
  } finally {
    if (active) saving.value = false
  }
}

onBeforeUnmount(() => {
  active = false
  clear()
})
onDeactivated(clear)
onBeforeRouteLeave(() => {
  if (saving.value) return false
  clear()
  return true
})
</script>

<style scoped>
.headquarters-account,
.delivery-notice {
  margin-bottom: 16px;
}
</style>
