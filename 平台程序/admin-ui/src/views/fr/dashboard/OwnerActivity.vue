<template>
  <section class="zs-table-card activity-section" v-if="owner" v-loading="homeLoading">
    <h2>项目进度与待办</h2>
    <el-alert v-if="homeError" :title="homeError" type="warning" :closable="false" />
    <div v-if="home" class="activity-grid">
      <div
        >{{ period }} 交付 <strong>{{ home.metrics.delivered.total }}</strong></div
      >
      <div
        >截至 {{ home.asOf }} 在建 <strong>{{ home.metrics.building.total }}</strong></div
      >
      <div
        >逾期节点 <strong>{{ home.metrics.overdueNodes.total }}</strong></div
      >
      <div
        >近期需付 <strong>¥{{ cashYuan(home.metrics.soonPayable.centsExact) }}</strong></div
      >
      <div v-if="home.metrics.projectDueReview?.total">
        待确认项目归属 <strong>¥{{ cashYuan(home.metrics.projectDueReview.centsExact) }}</strong>
      </div>
      <el-button link type="primary" @click="openAttention"
        >需关注工程 {{ home.metrics.attention.total }}</el-button
      >
    </div>
  </section>
  <section class="zs-table-card activity-section" v-loading="journeyLoading">
    <h2>{{ period }} 渠道业务链</h2>
    <el-alert v-if="journeyError" :title="journeyError" type="warning" :closable="false" />
    <p>按各记录实际发生月统计。新增线索关联已有客户时保留线索，后续业务仍沿唯一来源线索归属。</p>
    <el-table
      :data="events"
      :empty-text="journeyError ? '渠道业务链待加载' : '所选月份暂无业务链记录'"
    >
      <el-table-column prop="date" label="发生日" width="125" />
      <el-table-column label="记录" min-width="180">
        <template #default="{ row }">
          <el-button link type="primary" @click="openEvent(row)"
            >{{ eventLabels[row.type as string] }} · {{ row.title }}</el-button
          >
        </template>
      </el-table-column>
      <el-table-column label="渠道" min-width="130">
        <template #default="{ row }">{{ row.channel || '待补关联' }}</template>
      </el-table-column>
      <el-table-column label="关联" min-width="145">
        <template #default="{ row }">
          {{ linkLabels[row.linkState as ChannelEvent['linkState']]
          }}{{ row.crossMonth ? ' · 跨月' : '' }}
        </template>
      </el-table-column>
      <el-table-column label="合同收付（元）" align="right" width="150">
        <template #default="{ row }">
          {{ ['RECEIPT', 'REFUND'].includes(row.type) ? cashYuan(row.netReceiptCents) : '—' }}
        </template>
      </el-table-column>
    </el-table>
    <el-pagination
      v-if="total > 30"
      v-model:current-page="page"
      :page-size="30"
      :total="total"
      layout="prev, pager, next, total"
      @current-change="loadJourney"
    />
  </section>
  <el-dialog v-model="detailOpen" :title="detailTitle">
    <el-alert v-if="detailError" :title="detailError" type="warning" :closable="false" />
    <div v-loading="detailLoading">
      <el-table
        v-if="attention !== undefined"
        :data="attention"
        :empty-text="detailError ? '工程明细待加载' : '当前无需关注的工程'"
      >
        <el-table-column label="项目">
          <template #default="{ row }">
            <el-button
              v-if="row.project_id"
              link
              type="primary"
              @click="openProject(row.project_id)"
              >{{ row.title }}</el-button
            >
            <span v-else>{{ row.title }}（原项目待补）</span>
          </template>
        </el-table-column>
        <el-table-column prop="subtitle" label="触发原因" />
      </el-table>
      <el-pagination
        v-if="attentionTotal > 30"
        v-model:current-page="attentionPage"
        :page-size="30"
        :total="attentionTotal"
        layout="prev, pager, next, total"
        @current-change="loadAttention"
      />
      <template v-if="event">
        <p>{{ event.date }} · {{ eventLabels[event.type] }} · {{ linkLabels[event.linkState] }}</p>
        <p>原单 {{ event.sourceId }}</p>
        <p v-if="event.leadId">来源线索 {{ event.leadId }} · 登记于 {{ event.leadDate }}</p>
        <p v-if="event.customerId">客户 {{ event.customerId }}</p>
        <p v-if="event.contractId">合同 {{ event.contractId }}</p>
        <p v-if="event.receiptId">原收款 {{ event.receiptId }}</p>
        <p v-if="originalText">{{ originalText }}</p>
      </template>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import request from '@/config/axios'
import { usePlatformIdentityStore } from '@/store/modules/platformIdentity'
import {
  getCashRecord,
  getChannelJourney,
  getChannelRecord,
  type ChannelEvent
} from '@/api/platform/franchiseDashboard'
import { cashYuan } from './cashFormat'

const props = defineProps<{ period: string; refresh: number; owner: boolean }>()
const router = useRouter()
const identity = usePlatformIdentityStore()
interface OwnerHome {
  asOf: string
  metrics: Record<
    'delivered' | 'building' | 'overdueNodes' | 'attention' | 'soonPayable',
    { total: number; centsExact: string }
  > & { projectDueReview?: { total: number; centsExact: string } }
}
const home = ref<OwnerHome>()
const homeLoading = ref(false)
const homeError = ref('')
const events = ref<ChannelEvent[]>([])
const page = ref(1)
const total = ref(0)
const journeyLoading = ref(false)
const journeyError = ref('')
const detailOpen = ref(false)
const detailTitle = ref('')
const detailError = ref('')
const detailLoading = ref(false)
const attention = ref<{ title: string; subtitle: string; project_id?: string }[]>()
const attentionPage = ref(1)
const attentionTotal = ref(0)
const event = ref<ChannelEvent>()
const originalText = ref('')
let homeRequest = 0
let journeyRequest = 0
let detailRequest = 0
const eventLabels: Record<string, string> = {
  LEAD: '线索',
  VISIT: '接待',
  CONTRACT: '签约',
  RECEIPT: '合同收款',
  REFUND: '客户退款'
}
const linkLabels = {
  LINKED: '已关联',
  UNLINKED: '待关联',
  DUPLICATE: '重复链接',
  INVALID: '已作废'
}

watch(
  () => [props.period, props.refresh],
  () => {
    detailRequest++
    detailOpen.value = false
    page.value = 1
    void loadJourney()
    if (props.owner) void loadHome()
  },
  { immediate: true }
)

async function loadHome() {
  const sequence = ++homeRequest
  home.value = undefined
  homeError.value = ''
  homeLoading.value = true
  try {
    const result = await request.get<OwnerHome>({
      url: '/franchise/home',
      params: { role: 'owner', period: props.period }
    })
    if (sequence === homeRequest) home.value = result
  } catch {
    if (sequence === homeRequest) homeError.value = '项目进度和待办加载失败'
  } finally {
    if (sequence === homeRequest) homeLoading.value = false
  }
}

async function loadJourney() {
  const sequence = ++journeyRequest
  events.value = []
  journeyError.value = ''
  journeyLoading.value = true
  try {
    const result = await getChannelJourney(props.period, page.value)
    if (sequence !== journeyRequest) return
    events.value = result.list
    total.value = result.total
  } catch {
    if (sequence === journeyRequest) {
      total.value = 0
      journeyError.value = '渠道业务链加载失败'
    }
  } finally {
    if (sequence === journeyRequest) journeyLoading.value = false
  }
}

function openAttention() {
  detailTitle.value = '截至 ' + home.value?.asOf + ' 的需关注工程'
  event.value = undefined
  attentionPage.value = 1
  detailOpen.value = true
  void loadAttention()
}

function openProject(projectId: string) {
  void router.push({ name: 'FranchiseFinance', query: { scope: 'project:' + projectId } })
}

async function loadAttention() {
  const sequence = ++detailRequest
  detailError.value = ''
  detailLoading.value = true
  attention.value = []
  try {
    const result = await request.get({
      url: '/franchise/home/metrics/attention',
      params: { role: 'owner', period: props.period, page: attentionPage.value }
    })
    if (sequence !== detailRequest) return
    attention.value = result.rows
    attentionTotal.value = result.total
  } catch {
    if (sequence === detailRequest) detailError.value = '关注工程明细加载失败'
  } finally {
    if (sequence === detailRequest) detailLoading.value = false
  }
}

async function openEvent(row: ChannelEvent) {
  const sequence = ++detailRequest
  event.value = row
  attention.value = undefined
  attentionTotal.value = 0
  detailTitle.value = row.title
  detailError.value = ''
  originalText.value = ''
  detailOpen.value = true
  detailLoading.value = true
  try {
    let text = ''
    if (row.type === 'RECEIPT' || row.type === 'REFUND') {
      const { row: original } = await getCashRecord(props.period, row.type, row.sourceId, false)
      text = original.title + ' · ¥' + cashYuan(original.amountCents)
    } else if (row.type === 'CONTRACT') {
      const result = await request.get({
        url: '/franchise/sales/contracts/' + row.sourceId + '/payment-plan'
      })
      text = '合同金额 ¥' + cashYuan(result.contract.totalCents)
    } else if (row.type === 'VISIT' || row.type === 'LEAD') {
      if (!props.owner || !identity.can('franchise:customer:query')) {
        detailError.value = '当前任职无客户原单读取权限'
        return
      }
      const { fact } = await getChannelRecord(props.period, row.sourceType, row.sourceId)
      text =
        row.type === 'VISIT'
          ? [fact.occurredOn, fact.note || '接待记录未填写备注'].filter(Boolean).join(' · ')
          : [fact.source || '待补来源', linkLabels[row.linkState], fact.note]
              .filter(Boolean)
              .join(' · ')
    }
    if (sequence === detailRequest) originalText.value = text
  } catch {
    if (sequence === detailRequest) detailError.value = '原单不可读取，请检查当前任职权限'
  } finally {
    if (sequence === detailRequest) detailLoading.value = false
  }
}
</script>

<style scoped>
.activity-section {
  margin-bottom: 16px;
  padding: 16px;
}
.activity-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 16px 32px;
  align-items: center;
}
</style>
