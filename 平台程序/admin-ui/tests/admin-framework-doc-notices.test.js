const assert = require('node:assert/strict')
const { readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')

test('后台各页面不再渲染框架文档提示', () => {
  const views = join(__dirname, '../src/views')
  const notices = readdirSync(views, { recursive: true })
    .filter((file) => file.endsWith('.vue'))
    .filter((file) => /<(?:doc-alert|DocAlert)\b/.test(readFileSync(join(views, file), 'utf8')))

  assert.deepEqual(notices, [])
})

test('演示模式仍提示写入限制，并移除框架教程', () => {
  const service = readFileSync(join(__dirname, '../src/config/axios/service.ts'), 'utf8')
  const start = service.indexOf('code === 901')
  const end = service.indexOf('} else if (', start)
  const errorHandler = service.slice(start, end)

  assert.match(errorHandler, /ElMessage\.error/)
  assert.match(errorHandler, /errMsg901/)
  assert.match(errorHandler, /Promise\.reject/)
  assert.doesNotMatch(errorHandler, /doc\.iocoder\.cn|搭建本地环境/)
})
