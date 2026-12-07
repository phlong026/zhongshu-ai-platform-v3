<template>
  <section class="zs-table-card cash-section" v-loading="loading">
    <h2>公司资金</h2>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <template v-if="overview">
      <div class="cash-summary">
        <div v-for="item in periods" :key="item.label">
          <div>{{ item.label }}</div>
          <strong>¥{{ cashYuan(item.cash.netCashCents) }}</strong>
          <div
            >净收 ¥{{ cashYuan(item.cash.netReceiptsCents) }} · 净付 ¥{{
              cashYuan(item.cash.netPaymentsCents)
            }}</div
          >
        </div>
      </div>
      <p class="cash-hint">数据于 {{ refreshedAt }} 查询，按有效实际发生日和当前原单归属统计。</p>
      <div class="cash-links">
        <el-button @click="openGroup('ALL', '全部当月资金')">查看同月原单</el-button>
        <el-button
          v-if="overview.undated.recordCount"
          @click="openGroup('UNDATED', '无发生日待核')"
        >
          无发生日待核（{{ overview.undated.recordCount }}）
        </el-button>
      </div>
      <el-table :data="overview.groups" empty-text="所选月份暂无有效现金记录">
        <el-table-column label="归属" min-width="170">
          <template #default="{ row }">
            <el-button link type="primary" @click="openGroup(row.groupKey, row.label)">{{
              row.label
            }}</el-button>
            <small>{{ groupLabels[row.groupType as CashGroup['groupType']] }}</small>
          </template>
        </el-table-column>
        <el-table-column
          v-for="column in columns"
          :key="column.key"
          :label="column.label"
          min-width="116"
          align="right"
        >
          <template #default="{ row }">{{ cashYuan(row[column.key]) }}</template>
        </el-table-column>
      </el-table>
      <p class="cash-hint">公司利润待补数据。{{ overview.missingSources.companyProfit }}。</p>
      <p class="cash-hint">银行余额待补数据。{{ overview.missingSources.bankBalance }}。</p>
    </template>
  </section>
  <el-drawer v-model="drawer" :title="groupTitle" size="min(960px, 95%)" destroy-on-close>
    <el-alert v-if="detailError" :title="detailError" type="error" :closable="false" />
    <el-table v-loading="entriesLoading" :data="entries" empty-text="没有可展示的资金原单">
      <el-table-column prop="date" label="实际发生日" width="124" />
      <el-table-column label="原单" min-width="180">
        <template #default="{ row }">
          <el-button link type="primary" @click="openRecord(row)">{{
            row.title || entryLabels[row.type as CashEntry['type']]
          }}</el-button>
        </template>
      </el-table-column>
      <el-table-column label="类型" width="116">
        <template #default="{ row }">{{ entryLabels[row.type as CashEntry['type']] }}</template>
      </el-table-column>
      <el-table-column label="现金影响（元）" width="145" align="right">
        <template #default="{ row }">{{ cashYuan(row.netCashCents) }}</template>
      </el-table-column>
      <el-table-column label="凭证" width="125">
        <template #default="{ row }">
          <el-button
            v-if="row.voucherFileId"
            link
            type="primary"
            @click="openVoucher(row.voucherFileId)"
            >查看凭证</el-button
          >
          <span v-else>待补凭证</span>
        </template>
      </el-table-column>
    </el-table>
    <el-pagination
      v-if="entryTotal > 30"
      v-model:current-page="page"
      :page-size="30"
      :total="entryTotal"
      layout="prev, pager, next, total"
      @current-change="loadEntries"
    />
    <section v-if="record" class="record-content">
      <h3>{{ record.row.title }}</h3>
      <p
        >资金原单 {{ record.row.id }} · {{ entryLabels[record.row.type] }} · ¥{{
          cashYuan(record.row.amountCents)
        }}</p
      >
      <p v-if="record.row.allocationKind === 'PRELIMINARY_DEPOSIT'"
        >已认领原定金，沿用原收款发生日</p
      >
      <p v-if="record.row.receiptId && record.row.type === 'REFUND'"
        >原收款 {{ record.row.receiptId }}</p
      >
      <p v-if="record.row.paymentId && record.row.type === 'EXPENSE_REFUND'"
        >原付款 {{ record.row.paymentId }}</p
      >
      <p v-if="record.row.payableId">原应付 {{ record.row.payableId }}</p>
      <p v-if="record.row.missingEvidence">凭证或流水号待补</p>
      <el-button
        v-if="record.row.contractId"
        link
        type="primary"
        @click="loadContract(record.row.contractId)"
        >查看合同付款计划</el-button
      >
      <el-button
        v-if="record.row.projectId"
        link
        type="primary"
        @click="openProject(record.row.projectId)"
        >查看当前项目账本</el-button
      >
      <el-table v-if="contractStages.length" :data="contractStages">
        <el-table-column prop="label" label="合同期次" />
        <el-table-column label="约定金额（元）">
          <template #default="{ row }">{{ cashYuan(row.amountCents) }}</template>
        </el-table-column>
      </el-table>
      <el-table v-if="record.receiptRevisions.length" :data="record.receiptRevisions">
        <el-table-column prop="version" label="收款修订版本" />
        <el-table-column prop="beforeDate" label="更正前发生日" />
        <el-table-column prop="afterDate" label="更正后发生日" />
        <el-table-column label="更正前后金额（元）">
          <template #default="{ row }"
            >{{ cashYuan(row.beforeAmountCents) }} → {{ cashYuan(row.afterAmountCents) }}</template
          >
        </el-table-column>
      </el-table>
    </section>
  </el-drawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import request from '@/config/axios'
import { postGeneration } from '@/utils/platformIdentity'
import {
  getCashOverview,
  getCashEntries,
  getCashRecord,
  type CashOverview,
  type CashEntry,
  type CashGroup,
  type CashTotals
} from '@/api/platform/franchiseDashboard'
import { cashYuan } from './cashFormat'

const props = defineProps<{ period: string; refresh: number }>()
const router = useRouter()
const overview = ref<CashOverview>()
const loading = ref(false)
const error = ref('')
const drawer = ref(false)
const groupTitle = ref('')
const groupKey = ref('ALL')
const page = ref(1)
const entries = ref<CashEntry[]>([])
const entryTotal = ref(0)
const entriesLoading = ref(false)
const record = ref<Awaited<ReturnType<typeof getCashRecord>>>()
const contractStages = ref<{ label: string; amountCents: string }[]>([])
const detailError = ref('')
let overviewRequest = 0
let drawerRequest = 0
let recordRequest = 0
const groupLabels: Record<CashGroup['groupType'], string> = {
  PROJECT: '项目',
  PRELIMINARY: '前期账',
  COMPANY: '公司日常',
  UNASSIGNED: '待补归属'
}
const entryLabels: Record<CashEntry['type'], string> = {
  RECEIPT: '收款',
  PAYMENT: '公司付款',
  REFUND: '客户退款',
  EXPENSE_REFUND: '支出退回'
}
const columns: { key: keyof CashTotals; label: string }[] = [
  { key: 'contractNetReceiptsCents', label: '合同净回款' },
  { key: 'projectOtherNetReceiptsCents', label: '项目其他净收' },
  { key: 'unclaimedNetReceiptsCents', label: '待认领净收' },
  { key: 'netReceiptsCents', label: '全部净收' },
  { key: 'netPaymentsCents', label: '公司净付' },
  { key: 'netCashCents', label: '现金净流入' }
]
const periods = computed(() =>
  overview.value
    ? [
        { label: props.period + ' 实际发生', cash: overview.value.month },
        { label: '截至所选月末（当月截至今日）', cash: overview.value.throughMonthEnd },
        { label: '截至 ' + overview.value.asOf, cash: overview.value.throughToday }
      ]
    : []
)
const refreshedAt = computed(
  () =>
    overview.value &&
    new Date(overview.value.generatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
)

watch(
  () => [props.period, props.refresh],
  async () => {
    const sequence = ++overviewRequest
    drawerRequest++
    recordRequest++
    drawer.value = false
    overview.value = undefined
    error.value = ''
    loading.value = true
    try {
      const result = await getCashOverview(props.period)
      if (sequence === overviewRequest) overview.value = result
    } catch {
      if (sequence === overviewRequest) error.value = '所选月份资金加载失败，请刷新重试'
    } finally {
      if (sequence === overviewRequest) loading.value = false
    }
  },
  { immediate: true }
)

function openGroup(key: string, title: string) {
  groupKey.value = key
  groupTitle.value = key === 'UNDATED' ? title : props.period + ' ' + title
  page.value = 1
  drawer.value = true
  void loadEntries()
}

async function loadEntries() {
  const sequence = ++drawerRequest
  recordRequest++
  record.value = undefined
  detailError.value = ''
  entries.value = []
  entryTotal.value = 0
  entriesLoading.value = true
  try {
    const result = await getCashEntries(props.period, groupKey.value, page.value)
    if (sequence !== drawerRequest) return
    entries.value = result.list
    entryTotal.value = result.total
  } catch {
    if (sequence === drawerRequest) detailError.value = '资金原单加载失败，请重试'
  } finally {
    if (sequence === drawerRequest) entriesLoading.value = false
  }
}

async function openRecord(row: CashEntry) {
  const sequence = ++recordRequest
  record.value = undefined
  contractStages.value = []
  detailError.value = ''
  try {
    const result = await getCashRecord(props.period, row.type, row.id, groupKey.value === 'UNDATED')
    if (sequence === recordRequest) record.value = result
  } catch {
    if (sequence === recordRequest) detailError.value = '当前月份原单加载失败，请重新查询资金明细'
  }
}

async function loadContract(id: string) {
  const sequence = recordRequest
  try {
    const result = await request.get({ url: '/franchise/sales/contracts/' + id + '/payment-plan' })
    if (sequence === recordRequest) contractStages.value = result.stages
  } catch {
    if (sequence === recordRequest) detailError.value = '合同付款计划不可读取，请检查当前任职权限'
  }
}

function openProject(id: string) {
  void router.push({ name: 'FranchiseFinance', query: { scope: 'project:' + id } })
}

async function openVoucher(id: string) {
  const generation = postGeneration()
  detailError.value = ''
  try {
    const ticket = await request.post<{ downloadUrl: string }>({
      url: '/franchise/assets/' + id + '/download-tickets',
      platformGeneration: generation
    })
    if (postGeneration() !== generation) return
    const path = '/admin-api/franchise/assets/' + id + '/content?token='
    if (ticket.downloadUrl.startsWith(path)) {
      const blob = await request.download<Blob>({
        url: ticket.downloadUrl.slice('/admin-api'.length),
        platformGeneration: generation
      })
      if (postGeneration() !== generation) return
      const url = URL.createObjectURL(blob)
      window.open(url, '_blank', 'noopener,noreferrer')
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    } else if (/^https:\/\//i.test(ticket.downloadUrl)) {
      window.open(ticket.downloadUrl, '_blank', 'noopener,noreferrer')
    }
  } catch {
    if (postGeneration() === generation)
      detailError.value = '凭证不可读取，请检查原单和当前任职权限'
  }
}
</script>

<style scoped>
.cash-section {
  margin-bottom: 16px;
  padding: 16px;
}
.cash-summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 16px;
  margin-block: 16px;
}
.cash-summary strong {
  font-size: 1.5em;
}
.cash-hint,
small {
  color: var(--el-text-color-secondary);
}
.cash-links {
  display: flex;
  gap: 8px;
  margin-block: 12px;
}
.record-content {
  margin-top: 18px;
}
</style>
