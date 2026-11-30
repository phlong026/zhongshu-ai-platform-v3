<template>
  <div>
    <el-form :inline="true" @submit.prevent="search">
      <el-form-item label="客户或业主">
        <el-input v-model="keyword" maxlength="100" clearable placeholder="搜索姓名或手机号" />
      </el-form-item>
      <el-form-item>
        <el-button type="primary" native-type="submit" :loading="loading">查询</el-button>
      </el-form-item>
    </el-form>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <el-table v-loading="loading" :data="rows" row-key="id" empty-text="该加盟商暂无客户或业主档案">
      <el-table-column prop="name" label="姓名" min-width="110" />
      <el-table-column prop="phone" label="手机号" min-width="130" />
      <el-table-column prop="wechat" label="微信" min-width="120" show-overflow-tooltip />
      <el-table-column label="状态" width="100">
        <template #default="{ row }">{{ statusLabel(row.status) }}</template>
      </el-table-column>
      <el-table-column prop="summary" label="备注" min-width="150" show-overflow-tooltip />
      <el-table-column v-if="editable" label="操作" width="100">
        <template #default="{ row }">
          <el-button type="primary" link @click="openEdit(row)">编辑资料</el-button>
        </template>
      </el-table-column>
    </el-table>
    <el-pagination
      v-model:current-page="pageNo"
      :page-size="20"
      :total="total"
      layout="total, prev, pager, next"
      class="mt-16px justify-end"
      @current-change="load"
    />

    <el-dialog
      v-model="editing"
      append-to-body
      title="编辑客户资料"
      width="min(520px, 94vw)"
      :close-on-click-modal="false"
      :close-on-press-escape="!saving"
      :show-close="!saving"
      @closed="clearDraft"
    >
      <el-form label-position="top" :disabled="saving">
        <el-form-item label="姓名" required
          ><el-input v-model.trim="form.name" maxlength="64"
        /></el-form-item>
        <el-form-item label="微信"
          ><el-input v-model.trim="form.wechat" maxlength="64"
        /></el-form-item>
        <el-form-item label="备注">
          <el-input v-model.trim="form.summary" type="textarea" :rows="3" maxlength="500" />
        </el-form-item>
        <el-form-item label="修改原因" required>
          <el-select v-model="form.reason">
            <el-option label="资料更正" value="PROFILE_CORRECTION" />
            <el-option label="客户申请" value="CUSTOMER_REQUEST" />
          </el-select>
        </el-form-item>
      </el-form>
      <el-alert v-if="saveError" :title="saveError" type="error" :closable="false" />
      <template #footer>
        <el-button :disabled="saving" @click="editing = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!form.name" @click="save"
          >保存资料</el-button
        >
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  getFranchiseCustomers,
  updateFranchiseCustomer,
  type FranchiseCustomer,
  type FranchiseCustomerUpdate
} from '@/api/zs/franchise-people'
import type { PlatformId } from '@/utils/platformIdentity'

const props = defineProps<{ orgId: PlatformId; editable: boolean }>()
const keyword = ref('')
const pageNo = ref(1)
const total = ref(0)
const rows = ref<FranchiseCustomer[]>([])
const loading = ref(false)
const error = ref('')
const editing = ref(false)
const saving = ref(false)
const saveError = ref('')
const selected = ref<FranchiseCustomer>()
const form = reactive({
  name: '',
  wechat: '',
  summary: '',
  reason: 'PROFILE_CORRECTION' as FranchiseCustomerUpdate['reason']
})
let generation = 0
let active = true
let pending: FranchiseCustomerUpdate | undefined

const statusLabel = (status: string) =>
  ({ REGISTERED: '已登记', FOLLOWING: '跟进中' })[status] || status

async function load() {
  const requestId = ++generation
  loading.value = true
  error.value = ''
  try {
    const page = await getFranchiseCustomers(props.orgId, {
      keyword: keyword.value.trim(),
      pageNo: pageNo.value,
      pageSize: 20
    })
    if (!active || requestId !== generation) return
    rows.value = page.list
    total.value = page.total
  } catch (e: any) {
    if (!active || requestId !== generation) return
    rows.value = []
    total.value = 0
    error.value = e?.msg || e?.message || '客户档案加载失败，请重试'
  } finally {
    if (requestId === generation) loading.value = false
  }
}

function search() {
  pageNo.value = 1
  void load()
}

function clearDraft() {
  selected.value = undefined
  pending = undefined
  Object.assign(form, { name: '', wechat: '', summary: '', reason: 'PROFILE_CORRECTION' })
}

function openEdit(row: FranchiseCustomer) {
  clearDraft()
  selected.value = row
  Object.assign(form, { name: row.name, wechat: row.wechat || '', summary: row.summary || '' })
  saveError.value = ''
  editing.value = true
}

async function save() {
  const row = selected.value
  if (saving.value || !row || !form.name.trim() || !props.editable) return
  // 保留相同请求的键，让保存后丢失响应可以安全重试。
  if (
    !pending ||
    pending.name !== form.name ||
    pending.wechat !== form.wechat ||
    pending.summary !== form.summary ||
    pending.reason !== form.reason
  ) {
    pending = { ...form, revision: row.revision, requestKey: crypto.randomUUID() }
  }
  saving.value = true
  saveError.value = ''
  try {
    await updateFranchiseCustomer(props.orgId, row.id, pending)
    if (!active) return
    editing.value = false
    ElMessage.success('客户资料已保存')
    void load()
  } catch (e: any) {
    if (active) saveError.value = e?.msg || e?.message || '保存失败，请重试或重新查询'
  } finally {
    saving.value = false
  }
}

onMounted(load)
onBeforeUnmount(() => {
  active = false
  clearDraft()
})
</script>
