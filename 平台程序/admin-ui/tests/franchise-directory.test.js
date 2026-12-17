const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const vue = require('vue')
const { parse, compileScript } = require('vue/compiler-sfc')

const root = path.resolve(__dirname, '..')
const plain = (value) => JSON.parse(JSON.stringify(value))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
function moduleFrom(source, imports = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    File,
    FormData,
    require: (name) => {
      if (Object.hasOwn(imports, name)) return imports[name]
      throw new Error(`Unexpected import: ${name}`)
    }
  })
  return module.exports
}
function loadView(name, api = {}, props = {}, options = {}) {
  const filename = path.join(root, 'src/views/zs/platform-org', name)
  const descriptor = parse(fs.readFileSync(filename, 'utf8'), { filename }).descriptor
  const source = compileScript(descriptor, { id: name }).content
  const hooks = {},
    messages = [],
    events = [],
    timers = new Map()
  let timerId = 0
  const imports = {
    vue: {
      ...vue,
      onMounted: (fn) => {
        hooks.mounted = fn
      },
      onActivated: (fn) => {
        hooks.activated = fn
      },
      onBeforeUnmount: (fn) => {
        hooks.unmount = fn
      },
      onDeactivated: (fn) => {
        hooks.deactivated = fn
      }
    },
    'element-plus': {
      ElMessage: {
        success: (text) => messages.push(['success', text]),
        error: (text) => messages.push(['error', text])
      }
    },
    '@/api/zs/franchise-directory': {
      getFranchiseDirectory: async () => ({ list: [], total: 0 }),
      getDirectoryRegions: async () => [],
      getDirectoryCandidates: async () => [],
      ...api
    },
    '@/api/zs/platform-org': { previewFranchise: async () => ({}), ...api },
    '@/api/zs/brand-management': api,
    './FranchiseBrandSelect.vue': {},
    './franchiseAccountForm': moduleFrom(
      fs.readFileSync(path.join(root, 'src/views/zs/platform-org/franchiseAccountForm.ts'), 'utf8')
    )
  }
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    File,
    FormData,
    navigator: { clipboard: { writeText: options.writeClipboard || (async () => {}) } },
    setTimeout: (fn) => {
      const id = ++timerId
      timers.set(id, fn)
      return id
    },
    clearTimeout: (id) => timers.delete(id),
    require: (name) => {
      if (Object.hasOwn(imports, name)) return imports[name]
      throw new Error(`Unexpected import: ${name}`)
    }
  })
  const state = module.exports.default.setup(props, {
    expose() {},
    emit: (...event) => events.push(event)
  })
  return {
    state,
    hooks,
    messages,
    events,
    async flushTimers() {
      const jobs = [...timers.values()]
      timers.clear()
      await Promise.all(jobs.map((fn) => fn()))
      await vue.nextTick()
    }
  }
}

const result = { total: 2, created: 0, updated: 0, skipped: 0, failed: 0, unresolved: 1, rows: [] }
const file = (name) =>
  new File(['test workbook bytes'], name, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  })
const eventFile = (value) => ({ target: { files: value ? [value] : [] } })
test('brand picker keeps selected and required brands across pages and discards slow earlier search', async () => {
  const earlier = deferred()
  const primary = { id: '100', name: '主品牌' }
  const selected = { id: '101', name: '已选品牌' }
  const later = { id: '102', name: '后续品牌' }
  const { state, events } = loadView('FranchiseBrandSelect.vue', {
    getFranchiseBrands: ({ keyword, pageNo }) =>
      keyword === '先查'
        ? earlier.promise
        : Promise.resolve({
            list: pageNo === 1 ? [{ id: '103', name: '匹配品牌' }] : [later],
            total: 31
          })
  }, { modelValue: [selected], requiredBrand: primary })
  const previousSearch = state.searchBrands('先查')
  await state.searchBrands('新查')
  await state.loadMore()
  earlier.resolve({ list: [{ id: '404', name: '过时结果' }], total: 1 })
  await previousSearch
  assert.deepEqual(plain(state.options.value.map((brand) => brand.id)), ['100', '101', '103', '102'])
  assert.equal(state.hasMore.value, false)
  state.selectBrands([selected.id, later.id])
  assert.deepEqual(plain(events), [['update:modelValue', [primary, selected, later]]])
})

test('点击品牌按品牌 ID 查询，从第一页开始，清除后恢复全部名录', async () => {
  const params = []
  const { state } = loadView('FranchiseDirectoryPanel.vue', {
    getFranchiseDirectory: async (value) => {
      params.push(value)
      return { list: [], total: 0 }
    }
  })
  state.pageNo.value = 3
  state.filterByBrand({ brandId: '9007199254740993', brandName: '示例品牌' })
  await vue.nextTick()
  assert.equal(params[0].brandId, '9007199254740993')
  assert.equal(params[0].pageNo, 1)
  state.filterByBrand(null)
  await vue.nextTick()
  assert.equal(params[1].brandId, undefined)
})

const region = {
  code: '420116',
  level: 'district',
  name: '黄陂区',
  provinceCode: '420000',
  provinceName: '湖北省',
  cityCode: '420100',
  cityName: '武汉市'
}
const entry = {
  id: 'record-test',
  name: '测试登记资料',
  brandName: '测试品牌',
  brand: '测试品牌',
  recordType: 'COVERAGE',
  originalRegionText: '湖北省武汉市黄陂区',
  matchStatus: 'RESOLVED',
  regionCodes: ['420116'],
  linkedOrgId: null,
  version: 7
}

test('saving a name while the region catalog loads cannot clear confirmed city coverage', async () => {
  const catalog = deferred()
  const writes = []
  const city = { ...region, code: '420100', level: 'city', name: '武汉市' }
  const existing = { ...entry, originalRegionText: '武汉市', regionCodes: [city.code], wholeAreaCoverage: true }
  const { state, hooks } = loadView('FranchiseDirectoryPanel.vue', {
    getDirectoryRegions: () => catalog.promise,
    updateDirectoryRecord: async (id, payload) => { writes.push({ id, payload }) }
  })
  hooks.mounted()
  state.openEditor(existing)
  state.draft.name = '测试修改名称'
  await state.saveRecord()
  assert.equal(writes.length, 0)
  catalog.resolve([city])
  await catalog.promise
  await vue.nextTick()
  await state.saveRecord()
  assert.equal(writes.length, 1)
  assert.equal(writes[0].payload.wholeAreaCoverage, true)
  state.openEditor(existing)
  state.draft.wholeAreaCoverage = false
  await state.saveRecord()
  assert.equal(writes[1].payload.wholeAreaCoverage, false)
})

test('public map display saves an independently authorized address without sending internal account fields', async () => {
  const writes = []
  const item = { ...entry, recordType: 'FRANCHISE', linkedOrgId: '998', publicName: '原公开店名',
    publicAddress: '武汉市黄陂区旧地址', publicAddressAuthorized: true }
  const env = loadView('FranchiseDirectoryPanel.vue', {
    updateDirectoryMapDisplay: async (id, payload) => { writes.push({ id, payload }); return item }
  })
  env.state.openMapEditor(item)
  assert.equal(env.state.mapEditVisible.value, true)
  assert.equal(env.state.mapPublicAddress.value, item.publicAddress)
  assert.equal(env.state.mapPublicAddressAuthorized.value, true)
  env.state.mapPublicName.value = ' 测试品牌 · 武汉门店 '
  env.state.editMapPublicAddress(' 武汉市黄陂区前川街道公开门店路88号 ')
  assert.equal(env.state.mapPublicAddressAuthorized.value, false)
  await env.state.saveMapDisplay()
  assert.equal(writes.length, 0)
  assert.match(env.state.mapEditError.value, /授权/)
  env.state.togglePublicAddressAuthorization(true)
  env.state.editMapPublicAddress('武汉市黄陂区前川街道公开门店路89号')
  await env.state.saveMapDisplay()
  assert.equal(writes.length, 0, 'further edits invalidate a fresh confirmation too')
  env.state.togglePublicAddressAuthorization(true)
  await env.state.saveMapDisplay()
  assert.deepEqual(plain(writes), [{
    id: item.id,
    payload: {
      publicName: '测试品牌 · 武汉门店',
      publicAddress: '武汉市黄陂区前川街道公开门店路89号',
      publicAddressAuthorized: true,
      publicAddressConfirmed: true,
      expectedVersion: 7
    }
  }])
  assert.equal(item.name, entry.name)
  assert.equal(env.state.mapEditVisible.value, false)
})

test('editing only the display name does not send or restamp the existing address consent', async () => {
  const writes = []
  const item = { ...entry, recordType: 'FRANCHISE', publicName: '旧名称',
    publicAddress: '合成已授权营业地址', publicAddressAuthorized: true }
  const env = loadView('FranchiseDirectoryPanel.vue', {
    updateDirectoryMapDisplay: async (id, payload) => { writes.push(plain(payload)); return item }
  })
  env.state.openMapEditor(item)
  env.state.editMapPublicAddress('  合成已授权营业地址  ')
  env.state.mapPublicName.value = '新地图名称'
  await env.state.saveMapDisplay()
  assert.deepEqual(writes, [{ publicName: '新地图名称', expectedVersion: 7 }])
})

test('revoking public address authorization clears the address from the next map projection', async () => {
  const writes = []
  const item = { ...entry, recordType: 'FRANCHISE', publicAddress: '原公开地址', publicAddressAuthorized: true }
  const env = loadView('FranchiseDirectoryPanel.vue', {
    updateDirectoryMapDisplay: async (id, payload) => { writes.push({ id, payload }); return item }
  })
  env.state.openMapEditor(item)
  env.state.togglePublicAddressAuthorization(false)
  assert.equal(env.state.mapPublicAddress.value, '')
  assert.equal(env.state.mapPublicAddressAuthorized.value, false)
  await env.state.saveMapDisplay()
  assert.deepEqual(plain(writes[0].payload), {
    publicName: '',
    publicAddress: '',
    publicAddressAuthorized: false,
    expectedVersion: 7
  })
})

test('public map name save cannot repopulate a deactivated directory or display a late success', async () => {
  const pending = deferred()
  const env = loadView('FranchiseDirectoryPanel.vue', { updateDirectoryMapDisplay: () => pending.promise })
  env.state.openMapEditor(entry)
  env.state.mapPublicName.value = '公开名称'
  const saving = env.state.saveMapDisplay()
  env.hooks.deactivated()
  pending.resolve(entry)
  await saving
  assert.equal(env.state.mapEditVisible.value, false)
  assert.equal(env.state.mapEditing.value, null)
  assert.equal(env.state.mapPublicName.value, '')
  assert.deepEqual(env.messages, [])
})

test('public map name conflict keeps the typed name and does not retry a stale revision', async () => {
  let writes = 0
  const env = loadView('FranchiseDirectoryPanel.vue', { updateDirectoryMapDisplay: async () => { writes++; throw { code: 409, msg: '名录资料已变化，请重新载入' } } })
  env.state.openMapEditor(entry)
  env.state.mapPublicName.value = '我的草稿'
  await env.state.saveMapDisplay()
  assert.equal(writes, 1)
  assert.equal(env.state.mapEditVisible.value, true)
  assert.equal(env.state.mapPublicName.value, '我的草稿')
  assert.match(env.state.mapEditError.value, /已变化/)
})

test('XLSX precheck and commit send the original file as multipart and use the unwrapped result', async () => {
  const calls = []
  const api = moduleFrom(
    fs.readFileSync(path.join(root, 'src/api/zs/franchise-directory.ts'), 'utf8'),
    {
      '@/config/axios': {
        post: async (request) => {
          calls.push(request)
          return result
        }
      }
    }
  )
  const workbook = file('directory.xlsx')
  assert.equal(await api.precheckDirectoryImport(workbook), result)
  assert.equal(await api.submitDirectoryImport(workbook), result)
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      '/platform/org/franchise-directory/import/precheck',
      '/platform/org/franchise-directory/import'
    ]
  )
  for (const call of calls) {
    assert.equal(call.data.get('file'), workbook)
    assert.equal(call.headersType, 'multipart/form-data')
  }
})

test('a different workbook invalidates the previous precheck before any commit', async () => {
  let commits = 0
  const { state } = loadView('FranchiseDirectoryPanel.vue', {
    precheckDirectoryImport: async () => result,
    submitDirectoryImport: async () => {
      commits++
      return result
    }
  })
  state.selectFile(eventFile(file('first.xlsx')))
  await state.precheck()
  assert.equal(state.canImport.value, true)
  state.selectFile(eventFile(file('second.xlsx')))
  assert.equal(state.importResult.value, null)
  assert.equal(state.canImport.value, false)
  await state.submitImport()
  assert.equal(commits, 0)
})

test('precheck describes planned changes and only a successful import describes saved changes', async () => {
  const { state } = loadView('FranchiseDirectoryPanel.vue', {
    precheckDirectoryImport: async () => ({ ...result, dryRun: true, created: 1, updated: 1 }),
    submitDirectoryImport: async () => ({ ...result, dryRun: false, created: 1, updated: 1 })
  })
  state.selectFile(eventFile(file('directory.xlsx')))
  await state.precheck()
  assert.equal(state.importStatusLabel('CREATED'), '将新增')
  assert.equal(state.importStatusLabel('UPDATED'), '将更新')
  assert.equal(state.importStatusLabel('FAILED'), '检查未通过')
  await state.submitImport()
  assert.equal(state.importStatusLabel('CREATED'), '已新增')
  assert.equal(state.importStatusLabel('UPDATED'), '已更新')
  assert.equal(state.importStatusLabel('FAILED'), '导入失败')
})

test('precheck is read-only and commit is single-flight; errors require a fresh precheck', async () => {
  const pending = deferred()
  let commits = 0
  const { state } = loadView('FranchiseDirectoryPanel.vue', {
    precheckDirectoryImport: async () => result,
    submitDirectoryImport: () => {
      commits++
      return pending.promise
    }
  })
  state.selectFile(eventFile(file('directory.xlsx')))
  await state.precheck()
  assert.equal(commits, 0)
  const first = state.submitImport()
  await state.submitImport()
  assert.equal(commits, 1)
  assert.equal(state.busy.value, true)
  pending.reject(new Error('network interrupted'))
  await first
  assert.equal(state.canImport.value, false)
  assert.equal(state.importResult.value, null)
  assert.match(state.importError.value, /network interrupted/)
})

test('an all-invalid or empty workbook cannot be committed', async () => {
  const { state } = loadView('FranchiseDirectoryPanel.vue', {
    precheckDirectoryImport: async () => ({ ...result, total: 2, failed: 2 })
  })
  state.selectFile(eventFile(file('directory.xlsx')))
  await state.precheck()
  assert.equal(state.canImport.value, false)
  state.selectFile(eventFile(new File([], 'empty.xlsx')))
  assert.equal(state.importFile.value, null)
  assert.ok(state.importError.value)
})

test('late directory search responses cannot replace a newer filter result', async () => {
  const old = deferred(),
    next = deferred()
  const { state } = loadView('FranchiseDirectoryPanel.vue', {
    getFranchiseDirectory: (query) => (query.keyword === 'old' ? old.promise : next.promise)
  })
  state.keyword.value = 'old'
  const first = state.loadList()
  state.keyword.value = 'new'
  const second = state.loadList()
  next.resolve({ list: [{ ...entry, id: 'new' }], total: 1 })
  await second
  old.resolve({ list: [{ ...entry, id: 'old' }], total: 10 })
  await first
  assert.equal(state.rows.value[0].id, 'new')
  assert.equal(state.total.value, 1)
})

test('unmount discards a pending import preview and the source file', async () => {
  const pending = deferred()
  const { state, hooks } = loadView('FranchiseDirectoryPanel.vue', {
    precheckDirectoryImport: () => pending.promise
  })
  state.selectFile(eventFile(file('directory.xlsx')))
  const checking = state.precheck()
  hooks.unmount()
  pending.resolve(result)
  await checking
  assert.equal(state.importFile.value, null)
  assert.equal(state.importResult.value, null)
})

const onboardEntry = { ...entry, brandId: '9007199254740993', recordType: 'FRANCHISE' }

test('ambiguous city data cannot open an account by choosing an unrelated district', async () => {
  const { state, hooks } = loadView(
    'DirectoryAccountForm.vue',
    {
      getDirectoryRegions: async () => [region]
    },
    { initialRecord: { ...onboardEntry, regionCodes: ['420100'], matchStatus: 'PARTIAL' } }
  )
  await hooks.mounted()
  state.districtCode.value = '420116'
  state.preview.value = { orgName: 'invalid', loginName: 'invalid' }
  state.adminMobile.value = '13800000000'
  assert.equal(state.eligible.value, false)
  assert.equal(state.canSubmit.value, false)
})

test('opening from a resolved record carries its stable ID/version and does not create a second registry row', async () => {
  const pending = deferred(),
    calls = [],
    previews = []
  const { state, hooks, flushTimers } = loadView(
    'DirectoryAccountForm.vue',
    {
      getDirectoryRegions: async () => [region],
      getDirectoryCandidates: async () => [onboardEntry],
      previewFranchise: async (payload) => {
        previews.push(payload)
        return { orgName: '测试开户名称', loginName: 'test-login', aliases: [] }
      },
      onboardFromDirectory: (payload) => {
        calls.push(payload)
        return pending.promise
      }
    },
    { initialRecord: onboardEntry }
  )
  await hooks.mounted()
  state.selectedBrands.value = [{ id: '9007199254740994', name: '附加品牌' }]
  state.adminName.value = '测试人'
  state.adminMobile.value = '13800000000'
  await vue.nextTick()
  await flushTimers()
  assert.equal(previews.at(-1).brandId, onboardEntry.brandId)
  assert.equal(previews.at(-1).customOrgName, onboardEntry.name)
  assert.deepEqual(plain(previews.at(-1).brandIds), [onboardEntry.brandId, '9007199254740994'])
  assert.equal(state.canSubmit.value, true)
  const first = state.submit()
  await state.submit()
  assert.equal(calls.length, 1)
  assert.deepEqual(plain(calls[0]), {
    recordId: 'record-test',
    expectedVersion: 7,
    brandIds: [onboardEntry.brandId, '9007199254740994'],
    districtCode: '420116',
    adminName: '测试人',
    adminMobile: '13800000000'
  })
  pending.resolve({
    orgId: '90071992547409931',
    loginName: 'test-login',
    initialPassword: 'test-only-password',
    orgName: '测试开户名称',
    aliases: []
  })
  await first
  assert.equal(state.record.value.linkedOrgId, '90071992547409931')
  assert.equal(state.canSubmit.value, false)
  hooks.unmount()
  assert.equal(state.result.value, null)
  assert.equal(state.copyFallback.value, '')
})

test('a delayed clipboard failure cannot restore credentials after leaving the page', async () => {
  const pending = deferred()
  const { state, hooks } = loadView(
    'DirectoryAccountForm.vue',
    {},
    {},
    { writeClipboard: () => pending.promise }
  )
  state.result.value = {
    orgName: '测试名称',
    loginName: 'test-login',
    initialPassword: 'test-secret',
    aliases: []
  }
  const copying = state.copyCredentials()
  hooks.deactivated()
  hooks.activated()
  pending.reject(new Error('clipboard denied'))
  await copying
  assert.equal(state.result.value, null)
  assert.equal(state.copyFallback.value, '')
})

test('reactivating a cached page reloads candidates without retaining a prior selection or phone', async () => {
  let calls = 0
  const { state, hooks } = loadView(
    'DirectoryAccountForm.vue',
    {
      getDirectoryCandidates: async () => {
        calls++
        return [onboardEntry]
      },
      getDirectoryRegions: async () => [region]
    },
    { initialRecord: onboardEntry }
  )
  await hooks.mounted()
  state.adminMobile.value = '13800000000'
  hooks.deactivated()
  assert.equal(state.record.value, null)
  assert.equal(state.adminMobile.value, '')
  hooks.activated()
  await new Promise(setImmediate)
  await vue.nextTick()
  assert.equal(calls, 2)
  assert.equal(state.candidates.value.length, 1)
  assert.equal(state.selectedId.value, '')
})

test('onboarding search labels opened stores, excludes coverage, and clears contact and extra brands when selecting another store', async () => {
  const other = { ...onboardEntry, id: 'other', brandId: '80', linkedOrgId: '998' }
  const { state, hooks } = loadView('DirectoryAccountForm.vue', {
    getDirectoryRegions: async () => [region],
    getDirectoryCandidates: async () => [entry, onboardEntry, other]
  }, { initialRecord: onboardEntry })
  await hooks.mounted()
  assert.deepEqual(plain(state.candidates.value.map((r) => r.id)), [onboardEntry.id, other.id])
  assert.match(state.candidateLabel(other), /已开户/)
  state.adminName.value = '测试人'
  state.adminMobile.value = '13800000000'
  state.selectedBrands.value = [{ id: '70', name: '附加品牌' }]
  state.selectRecord(other.id)
  assert.equal(state.adminName.value, '')
  assert.equal(state.adminMobile.value, '')
  assert.deepEqual(plain(state.selectedOnboardBrands.value.map((brand) => brand.id)), ['80'])
  assert.equal(state.eligible.value, false)
})

test('C04 scoped lookup sends the exact brand, rejects stale/foreign records and does not unlock manual on offline/error', async () => {
  const calls = []
  const foreign = { ...onboardEntry, id: 'other', brandId: '9007199254740994' }
  const { state, hooks, events } = loadView('DirectoryAccountForm.vue', {
    getDirectoryRegions: async () => [region],
    getDirectoryCandidates: async (keyword, brand) => {
      calls.push([keyword, brand])
      if (keyword === 'offline') throw new Error('offline')
      return [entry, foreign, onboardEntry]
    }
  }, { initialRecord: foreign, brandId: onboardEntry.brandId })
  await hooks.mounted()
  assert.equal(state.record.value, null)
  assert.deepEqual(calls[0], ['', onboardEntry.brandId])
  assert.deepEqual(plain(state.candidates.value.map(r => r.id)), [onboardEntry.id])
  await state.searchCandidates('武汉')
  assert.deepEqual(plain(events.at(-1)), ['searched', true])
  await state.searchCandidates('offline')
  assert.deepEqual(plain(events.at(-1)), ['searched', false])
  assert.match(state.searchError.value,/offline/)
  state.selectRecord('other')
  assert.equal(state.eligible.value, false)
})

test('长原档不截断，不使用超长名称预览，确认开户简称后仍提交原档 ID 和版本',async()=>{
  const original='精'.repeat(128)
  const item={...onboardEntry,name:original}
  const previews=[],writes=[]
  const {state,hooks,flushTimers}=loadView('DirectoryAccountForm.vue',{
    getDirectoryRegions:async()=>[region],
    getDirectoryCandidates:async()=>[item],
    previewFranchise:async payload=>{previews.push(payload);return {orgName:payload.customOrgName,loginName:'test-login'}},
    onboardFromDirectory:async payload=>{writes.push(payload);return {orgId:'9',aliases:[]}}
  },{initialRecord:item})
  await hooks.mounted()
  state.adminName.value='测试人'
  state.adminMobile.value='13800000000'
  await vue.nextTick();await flushTimers()
  assert.equal(previews.length,0)
  assert.equal(state.canSubmit.value,false)
  assert.equal(state.record.value.name,original)
  state.accountDisplayName.value='测试品牌-武汉旗舰店'
  await vue.nextTick();await flushTimers()
  assert.equal(previews.at(-1).customOrgName,'测试品牌-武汉旗舰店')
  await state.submit()
  assert.equal(writes.length,1)
  assert.equal(writes[0].recordId,item.id)
  assert.equal(writes[0].expectedVersion,7)
  assert.equal(writes[0].accountDisplayName,'测试品牌-武汉旗舰店')
  assert.equal(state.record.value.name,original)
})

test('不同品牌同名，预览提示后可指定可区分的开户名，切换原档清空上一次简称',async()=>{
  const other={...onboardEntry,id:'other-record',name:'新店'}
  const previews=[]
  const {state,hooks,flushTimers}=loadView('DirectoryAccountForm.vue',{
    getDirectoryRegions:async()=>[region],
    getDirectoryCandidates:async()=>[onboardEntry,other],
    previewFranchise:async payload=>{
      previews.push(payload.customOrgName)
      if(payload.customOrgName===onboardEntry.name)throw new Error('加盟商不属于当前品牌')
      return {orgName:payload.customOrgName,loginName:'test-login'}
    }
  },{initialRecord:onboardEntry})
  await hooks.mounted()
  state.adminName.value='测试人'
  state.adminMobile.value='13800000000'
  await vue.nextTick();await flushTimers()
  assert.equal(state.canSubmit.value,false)
  assert.match(state.previewError.value,/开户名/)
  state.accountDisplayName.value='乙品牌-旗舰店'
  await vue.nextTick();await flushTimers()
  assert.equal(state.canSubmit.value,true)
  assert.equal(previews.at(-1),'乙品牌-旗舰店')
  state.accountDisplayName.value='更正后的开户名'
  assert.equal(state.canSubmit.value,false,'改名后不沿用上一份预览，即便监听尚未执行')
  state.selectRecord(other.id)
  assert.equal(state.accountDisplayName.value,'新店')
  assert.equal(state.canSubmit.value,false)
})
