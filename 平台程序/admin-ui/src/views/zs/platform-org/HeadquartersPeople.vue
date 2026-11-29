<template>
  <div class="zs-page">
    <div class="zs-page-header">
      <h1 class="zs-page-title">总部人员</h1>
    </div>

    <el-tabs v-if="activeSection" :model-value="activeSection" @update:model-value="selectSection">
      <el-tab-pane
        v-if="visibleSections.includes('accounts')"
        label="后台账号"
        name="accounts"
        lazy
      >
        <AccountManagement headquarters-context />
      </el-tab-pane>
      <el-tab-pane
        v-if="visibleSections.includes('assignments')"
        label="业务任职"
        name="assignments"
        lazy
      >
        <OrgDirectory org-type="headquarters" members-only />
      </el-tab-pane>
      <el-tab-pane
        v-if="visibleSections.includes('departments')"
        label="内部部门"
        name="departments"
        lazy
      >
        <DepartmentManagement />
      </el-tab-pane>
    </el-tabs>
    <el-empty v-else description="当前账号没有可用的总部人员权限" />
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

const sectionOrder = ['accounts', 'assignments', 'departments'] as const
type Section = (typeof sectionOrder)[number]

const props = defineProps<{ sections: Section[] }>()
const AccountManagement = defineAsyncComponent(() => import('@/views/system/user/index.vue'))
const OrgDirectory = defineAsyncComponent(() => import('./OrgDirectory.vue'))
const DepartmentManagement = defineAsyncComponent(() => import('@/views/system/dept/index.vue'))
const route = useRoute()
const selectedSection = ref<Section>()
const visibleSections = computed(() =>
  sectionOrder.filter((section) => props.sections.includes(section))
)
const activeSection = computed(
  () =>
    visibleSections.value.find(
      (section) => section === (selectedSection.value ?? route.query.tab)
    ) ?? visibleSections.value[0]
)

watch(
  () => route.query.tab,
  () => {
    selectedSection.value = undefined
  }
)

function selectSection(value: string | number) {
  const section = visibleSections.value.find((item) => item === value)
  if (section) selectedSection.value = section
}
</script>
