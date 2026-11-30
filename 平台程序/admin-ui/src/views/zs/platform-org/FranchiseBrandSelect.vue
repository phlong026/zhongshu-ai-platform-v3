<template>
  <div class="brand-picker">
    <el-select
      :model-value="selectedIds"
      multiple
      filterable
      remote
      :multiple-limit="100"
      :remote-method="searchBrands"
      :disabled="disabled"
      :loading="loading"
      placeholder="选择所属品牌，可多选"
      class="brand-picker-select"
      @visible-change="openDropdown"
      @update:model-value="selectBrands"
    >
      <el-option
        v-for="brand in options"
        :key="brand.id"
        :value="brand.id"
        :label="brand.name"
        :disabled="brand.id === requiredBrand?.id"
      />
      <template #footer>
        <el-button
          v-if="hasMore && !error"
          link
          type="primary"
          :loading="loading"
          @click.stop="loadMore"
        >
          加载更多品牌
        </el-button>
      </template>
    </el-select>
    <div v-if="hint" class="brand-picker-help">{{ hint }}</div>
    <div v-if="error" class="brand-picker-error">
      {{ error }}
      <el-button link type="primary" :disabled="disabled || loading" @click="loadMore">
        重试
      </el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { getFranchiseBrands, type FranchiseBrand } from '@/api/zs/brand-management'
import { orderedFranchiseBrands } from './franchiseAccountForm'

const props = defineProps<{
  modelValue: FranchiseBrand[]
  requiredBrand?: FranchiseBrand
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: FranchiseBrand[]] }>()

const pageSize = 30
const keyword = ref('')
const pageNo = ref(0)
const total = ref(0)
const results = ref<FranchiseBrand[]>([])
const loading = ref(false)
const error = ref('')
let requestGeneration = 0

const selected = computed(() => orderedFranchiseBrands(props.modelValue, props.requiredBrand))
const selectedIds = computed(() => selected.value.map((brand) => brand.id))
const options = computed(() => orderedFranchiseBrands([...selected.value, ...results.value]))
const hasMore = computed(() => pageNo.value * pageSize < total.value)
const hint = computed(() => {
  if (props.requiredBrand) return `主品牌为「${props.requiredBrand.name}」，可继续添加其他品牌。`
  return selected.value[0] ? `主品牌「${selected.value[0].name}」用于账号命名。` : ''
})

async function loadPage(next: number) {
  const generation = ++requestGeneration
  loading.value = true
  error.value = ''
  try {
    const response = await getFranchiseBrands({ keyword: keyword.value, pageNo: next, pageSize })
    if (generation !== requestGeneration) return
    results.value = next === 1 ? response.list : [...results.value, ...response.list]
    total.value = response.total
    pageNo.value = next
  } catch {
    if (generation === requestGeneration) error.value = '品牌加载失败'
  } finally {
    if (generation === requestGeneration) loading.value = false
  }
}

function searchBrands(query = '') {
  keyword.value = query.trim()
  results.value = []
  pageNo.value = 0
  total.value = 0
  return loadPage(1)
}

function loadMore() {
  if (!loading.value) return loadPage(pageNo.value + 1)
}

function openDropdown(visible: boolean) {
  if (visible && !pageNo.value && !loading.value) void searchBrands()
}

function selectBrands(ids: string[]) {
  const byId = new Map(options.value.map((brand) => [brand.id, brand]))
  const brands = ids.flatMap((id) => {
    const brand = byId.get(id)
    return brand ? [brand] : []
  })
  emit('update:modelValue', orderedFranchiseBrands(brands, props.requiredBrand))
}
</script>

<style scoped>
.brand-picker,
.brand-picker-select {
  width: 100%;
}

.brand-picker-help,
.brand-picker-error {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.5;
}

.brand-picker-help {
  color: var(--el-text-color-secondary);
}

.brand-picker-error {
  color: var(--el-color-danger);
}
</style>
