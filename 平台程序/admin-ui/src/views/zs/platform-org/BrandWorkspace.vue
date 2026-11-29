<template>
  <OrgWorkspace v-if="brand" organization-view="franchises" :brand="brand" />
  <div v-else class="zs-page" v-loading="loading">
    <div class="zs-table-card">
      <el-alert v-if="error" type="error" :title="error" :closable="false" />
      <el-button v-if="error" link type="primary" class="mt-12px" @click="load">重试</el-button>
      <el-button link @click="$router.push('/platform-org/brands')">返回品牌管理</el-button>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { getFranchiseBrand, type FranchiseBrand } from '@/api/zs/brand-management'
import OrgWorkspace from './index.vue'

const route = useRoute()
const brandId = String(route.params.brandId)
const brand = ref<FranchiseBrand>()
const loading = ref(false)
const error = ref('')

async function load() {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    brand.value = await getFranchiseBrand(brandId)
  } catch (e: any) {
    error.value = e?.msg || e?.message || '品牌加载失败'
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>
