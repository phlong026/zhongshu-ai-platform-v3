<template>
  <div class="zs-page">
    <div class="zs-page-header">
      <div>
        <h1 class="zs-page-title">品牌管理</h1>
        <p class="mb-0 text-[var(--el-text-color-secondary)]">众墅之家旗下品牌</p>
      </div>
      <el-button type="primary" @click="openCreate">新建品牌</el-button>
    </div>

    <div class="zs-table-card">
      <el-form :inline="true" @submit.prevent="search">
        <el-form-item label="品牌名称">
          <el-input v-model="keyword" clearable maxlength="40" placeholder="搜索品牌名称" />
        </el-form-item>
        <el-form-item>
          <el-button type="primary" native-type="submit" :loading="loading">查询</el-button>
        </el-form-item>
      </el-form>
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <el-table v-loading="loading" :data="rows" row-key="id" empty-text="暂无品牌">
        <el-table-column prop="name" label="品牌名称" min-width="180" show-overflow-tooltip />
        <el-table-column label="操作" width="140">
          <template #default="{ row }">
            <el-button type="primary" link @click="openBrand(row.id)">管理加盟商</el-button>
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
    </div>

    <el-dialog
      v-model="creating"
      title="新建品牌"
      width="min(460px, 94vw)"
      :close-on-click-modal="false"
      :close-on-press-escape="!saving"
      :show-close="!saving"
    >
      <el-form label-position="top" :disabled="saving" @submit.prevent="save">
        <el-form-item label="品牌名称" required>
          <el-input v-model.trim="name" maxlength="40" placeholder="请输入品牌全称" />
        </el-form-item>
        <el-alert v-if="createError" :title="createError" type="error" :closable="false" />
        <div class="flex justify-end gap-8px">
          <el-button :disabled="saving" @click="creating = false">取消</el-button>
          <el-button type="primary" native-type="submit" :loading="saving" :disabled="!name">
            创建并进入品牌
          </el-button>
        </div>
      </el-form>
    </el-dialog>
  </div>
</template>

<script lang="ts" setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  createFranchiseBrand,
  getFranchiseBrands,
  type FranchiseBrand
} from '@/api/zs/brand-management'

const router = useRouter()
const keyword = ref('')
const pageNo = ref(1)
const rows = ref<FranchiseBrand[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')
const creating = ref(false)
const name = ref('')
const createError = ref('')
const saving = ref(false)
let generation = 0

async function load() {
  const requestId = ++generation
  loading.value = true
  error.value = ''
  try {
    const page = await getFranchiseBrands({
      keyword: keyword.value.trim(),
      pageNo: pageNo.value,
      pageSize: 20
    })
    if (requestId !== generation) return
    rows.value = page.list
    total.value = page.total
  } catch (e: any) {
    if (requestId !== generation) return
    rows.value = []
    total.value = 0
    error.value = e?.msg || e?.message || '品牌加载失败，请重新查询'
  } finally {
    if (requestId === generation) loading.value = false
  }
}

function search() {
  pageNo.value = 1
  void load()
}

function openBrand(brandId: string) {
  return router.push({ name: 'PlatformOrgBrandDetail', params: { brandId } })
}

function openCreate() {
  name.value = ''
  createError.value = ''
  creating.value = true
}

async function save() {
  if (saving.value || !name.value.trim()) return
  saving.value = true
  createError.value = ''
  try {
    const brand = await createFranchiseBrand(name.value.trim())
    creating.value = false
    await openBrand(brand.id)
  } catch (e: any) {
    createError.value = e?.msg || e?.message || '创建品牌失败，请重试'
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>
