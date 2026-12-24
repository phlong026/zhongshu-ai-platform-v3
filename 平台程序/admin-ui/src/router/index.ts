import type { App } from 'vue'
import type { RouteRecordRaw } from 'vue-router'
import { createRouter, createWebHistory, START_LOCATION } from 'vue-router'
import remainingRouter from './modules/remaining'
import frRouter from './modules/fr'

// 创建路由实例
const router = createRouter({
  history: createWebHistory(import.meta.env.VITE_BASE_PATH), // createWebHashHistory URL带#，createWebHistory URL不带#
  strict: true,
  routes: [...remainingRouter, ...frRouter] as RouteRecordRaw[],
  scrollBehavior: () => {
    // 新开标签时、返回标签时，滚动条回到顶部，否则会保留上次标签的滚动位置。
    const scrollbarWrap = document.querySelector('.v-layout-content-scrollbar .el-scrollbar__wrap')
    if (scrollbarWrap) {
      // scrollbarWrap.scrollTo({ left: 0, top: 0, behavior: 'auto' })
      scrollbarWrap.scrollTop = 0
    }
    return { left: 0, top: 0 }
  }
})

// history.location 在首次路由守卫中也可用，且已剥离部署前缀。
const history = router.options.history
const isAppPath = (fullPath: string) => {
  const path = fullPath.split(/[?#]/, 1)[0]
  return (
    path.startsWith('/') &&
    !path.startsWith('//') &&
    !/[\\\r\n\t]/.test(path) &&
    !/\/(?:\.|%2e){1,2}(?:\/|$)/i.test(path)
  )
}

export const loginRecovery = (staff: boolean) => {
  const current = history.location
  const onLogin = /^\/(?:platform-)?login(?:[?#]|$)/.test(current)
  if (onLogin) return { onLogin, href: router.resolve(current).href }
  const target = staff
    ? '/platform-login'
    : { path: '/login', query: { redirect: isAppPath(current) ? current : '/' } }
  const initialAdmin = !staff && router.currentRoute.value === START_LOCATION
  return { onLogin, initialAdmin, href: router.resolve(target).href }
}

// 同一标签页和部署目录只自动重试一次。无法跨刷新保存标记时不自动重试。
const retryResource = (fullPath: string) => {
  if (!isAppPath(fullPath)) return
  const key = 'admin:resource-retry:' + history.base
  try {
    if (window.sessionStorage.getItem(key)) return
    window.sessionStorage.setItem(key, '1')
  } catch {
    return
  }
  if (fullPath === history.location) window.location.reload()
  else window.location.assign(router.resolve(fullPath).href)
}

// Vite 先发事件、再抛出导入错误。让路由优先恢复目标页，非路由资源才重载当前页。
let pendingPreload: unknown
window.addEventListener('vite:preloadError', (event) => {
  pendingPreload = event.payload
  setTimeout(() => {
    if (pendingPreload !== event.payload) return
    pendingPreload = undefined
    retryResource(history.location)
  }, 0)
})

router.onError((error, to) => {
  if (
    error === pendingPreload ||
    error.message?.includes('Failed to fetch dynamically imported module') ||
    error.message?.includes('Importing a module script failed')
  ) {
    pendingPreload = undefined
    retryResource(to.fullPath)
  }
})

export const resetRouter = (): void => {
  const resetWhiteNameList = ['Redirect', 'RedirectRoot', 'Login', 'NoFound', 'Home']
  router.getRoutes().forEach((route) => {
    const { name } = route
    if (name && !resetWhiteNameList.includes(name as string)) {
      router.hasRoute(name) && router.removeRoute(name)
    }
  })
}

export const setupRouter = (app: App<Element>) => {
  app.use(router)
}

export default router
