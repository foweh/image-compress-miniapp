const test = require('node:test')
const assert = require('node:assert/strict')

const {
  formatBytes,
  getDisplayType,
  isSupportedImageType,
  buildCompressionSummary,
  buildBatchSummary
} = require('../utils/image-compress')
const { checkImageContent } = require('../utils/content-security')

let pageDefinition

global.Page = (definition) => {
  pageDefinition = definition
}
global.wx = {}

require('../pages/index/index.js')

let testId = 0

function createPage(wxMock, overrides = {}) {
  global.wx = wxMock
  const page = Object.create(pageDefinition)
  page.data = Object.assign(
    {},
    JSON.parse(JSON.stringify(pageDefinition.data)),
    overrides
  )
  page.setData = function setData(patch) {
    this.data = Object.assign({}, this.data, patch)
  }
  return page
}

function createWx(overrides = {}, securityPlan = {}) {
  const calls = []
  let uploadSeq = 0
  let submitSeq = 0
  const queryStatus = securityPlan.queryStatus || 'pass'
  const wxMock = {
    calls,
    login(options) {
      calls.push({ name: 'wx.login' })
      options.success({ code: 'test-login-code' })
    },
    uploadFile(options) {
      uploadSeq += 1
      calls.push({ name: 'wx.uploadFile', url: options.url, filePath: options.filePath, fieldName: options.name, header: options.header })
      if (securityPlan.failUpload) {
        options.fail({ errMsg: 'uploadFile:fail network error' })
        return
      }
      options.success({ statusCode: 200, data: JSON.stringify({ ok: true, fileToken: `file-${uploadSeq}` }) })
    },
    request(options) {
      calls.push({ name: 'wx.request', url: options.url, data: options.data, method: options.method, header: options.header })
      if (securityPlan.failRequest) {
        options.fail({ errMsg: 'request:fail network error' })
        return
      }
      if (options.url.endsWith('/session')) {
        options.success({ statusCode: 200, data: { ok: true, token: 'test-session-token', expiresIn: 7200 } })
        return
      }
      if (options.url.endsWith('/check/submit')) {
        submitSeq += 1
        if (securityPlan.failSubmit) {
          options.success({ statusCode: 502, data: { ok: false, code: 'SUBMIT_FAILED' } })
          return
        }
        options.success({ statusCode: 200, data: { ok: true, traceId: `trace-${submitSeq}` } })
        return
      }
      if (options.url.endsWith('/check/query')) {
        const status = typeof queryStatus === 'function'
          ? queryStatus(options.data.traceId)
          : queryStatus
        options.success({ statusCode: 200, data: { status } })
        return
      }
      options.fail({ errMsg: 'request:fail unknown path' })
    },
    chooseMedia(options) {
      calls.push({ name: 'chooseMedia', options })
      options.success({
        tempFiles: [{
          tempFilePath: 'wxfile://tmp/source.jpg',
          size: 2048,
          width: 1200,
          height: 800
        }]
      })
    },
    chooseMessageFile(options) {
      calls.push({ name: 'chooseMessageFile', options })
      options.success({
        tempFiles: [{
          path: 'wxfile://tmp/chat-photo.png',
          size: 4096,
          name: 'chat-photo.png',
          type: 'image',
          time: 1790000000
        }]
      })
    },
    getImageInfo(options) {
      calls.push({ name: 'getImageInfo', src: options.src })
      options.success({ width: 1200, height: 800, type: 'jpeg' })
    },
    getFileSystemManager() {
      return {
        stat(options) {
          calls.push({ name: 'stat', path: options.path })
          options.success({
            stats: { size: options.path.includes('result') ? 512 : 2048 }
          })
        }
      }
    },
    compressImage(options) {
      calls.push({ name: 'compressImage', src: options.src, quality: options.quality })
      options.success({ tempFilePath: 'wxfile://tmp/result.jpg' })
    },
    saveImageToPhotosAlbum(options) {
      calls.push({ name: 'saveImageToPhotosAlbum', filePath: options.filePath })
      options.success({ errMsg: 'saveImageToPhotosAlbum:ok' })
    },
    previewImage(options) {
      calls.push({ name: 'previewImage', current: options.current, urls: options.urls })
    },
    showToast(options) {
      calls.push({ name: 'showToast', title: options.title, icon: options.icon })
    },
    showModal(options) {
      calls.push({ name: 'showModal', modalOptions: options })
    },
    openSetting(options) {
      calls.push({ name: 'openSetting' })
      if (options && options.success) options.success({})
    }
  }
  return Object.assign(wxMock, overrides)
}

function makeItem(overrides = {}) {
  const size = overrides.size === undefined ? 2048 : overrides.size
  testId += 1
  return {
    id: `test-${testId}`,
    path: 'wxfile://tmp/source.jpg',
    width: 1200,
    height: 800,
    typeText: 'JPG',
    compressed: null,
    summary: null,
    status: 'idle',
    saved: false,
    error: '',
    safetyStatus: 'passed',
    safetyTraceId: `trace-test-${testId}`,
    ...overrides,
    size,
    sizeText: overrides.sizeText || formatBytes(size)
  }
}

function makeDone(overrides = {}) {
  const {
    compressedSize = 512,
    compressedPath = 'wxfile://tmp/result.jpg',
    ...rest
  } = overrides
  const size = rest.size === undefined ? 2048 : rest.size
  const item = makeItem({ ...rest, size })
  item.compressed = {
    path: compressedPath,
    size: compressedSize,
    sizeText: formatBytes(compressedSize)
  }
  item.summary = buildCompressionSummary(size, compressedSize)
  item.status = rest.status || 'done'
  return item
}

function workspacePage(wxMock, images, options = {}) {
  const page = createPage(wxMock)
  page.applyWorkspace(images, options)
  return page
}

test('formatBytes 覆盖 B、KB、MB 和非法值', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(999), '999 B')
  assert.equal(formatBytes(1024), '1.0 KB')
  assert.equal(formatBytes(150 * 1024), '150 KB')
  assert.equal(formatBytes(2 * 1024 * 1024), '2.00 MB')
  assert.equal(formatBytes(12.5 * 1024 * 1024), '12.5 MB')
  assert.equal(formatBytes(-1), '--')
  assert.equal(formatBytes(undefined), '--')
})

test('图片格式判断与展示', () => {
  assert.equal(getDisplayType('jpeg'), 'JPG')
  assert.equal(getDisplayType('JPG'), 'JPG')
  assert.equal(getDisplayType('png'), 'PNG')
  assert.equal(getDisplayType(''), '图片')
  assert.equal(isSupportedImageType('jpeg'), true)
  assert.equal(isSupportedImageType('PNG'), true)
  assert.equal(isSupportedImageType('gif'), false)
})

test('压缩汇总在变小时计算节省比例', () => {
  const result = buildCompressionSummary(2048, 512)
  assert.equal(result.smaller, true)
  assert.equal(result.savedBytes, 1536)
  assert.equal(result.savedPercent, 75)
  assert.equal(result.savedText, '1.5 KB')
  assert.equal(result.originalText, '2.0 KB')
  assert.equal(result.compressedText, '512 B')
  assert.equal(result.summaryText, '体积减少 75%')
})

test('压缩汇总在不变小或变大时不显示虚假的节省', () => {
  const same = buildCompressionSummary(2048, 2048)
  assert.equal(same.smaller, false)
  assert.equal(same.savedBytes, 0)
  assert.equal(same.savedPercent, 0)
  assert.equal(same.savedText, '0 B')
  assert.match(same.summaryText, /未变小/)

  const bigger = buildCompressionSummary(2048, 4096)
  assert.equal(bigger.smaller, false)
  assert.equal(bigger.savedBytes, 0)
  assert.equal(bigger.savedPercent, 0)
})

test('批量汇总只统计已有压缩结果的图片', () => {
  const images = [
    makeDone({ size: 2048, compressedSize: 1024 }),
    makeDone({ size: 2048, compressedSize: 2048 }),
    makeItem({ size: 2048 })
  ]
  const batch = buildBatchSummary(images)
  assert.equal(batch.count, 3)
  assert.equal(batch.doneCount, 2)
  assert.equal(batch.pendingCount, 1)
  assert.equal(batch.smallerCount, 1)
  assert.equal(batch.noGainCount, 1)
  assert.equal(batch.originalText, '4.0 KB')
  assert.equal(batch.compressedText, '3.0 KB')
  assert.equal(batch.savedText, '1.0 KB')
  assert.equal(batch.savedPercent, 25)
  assert.equal(batch.compressButtonText, '压缩剩余 1 张')
  assert.equal(batch.title, '已压缩 2 张')
  assert.match(batch.subtitle, /还有 1 张待压缩/)

  const empty = buildBatchSummary([])
  assert.equal(empty.count, 0)
  assert.equal(empty.doneCount, 0)
  assert.equal(empty.allOriginalText, '0 B')
})

test('一次选择多张图片全部加入，展示第一张并统计总大小', async () => {
  const wxMock = createWx({
    chooseMedia(options) {
      wxMock.calls.push({ name: 'chooseMedia', options })
      options.success({
        tempFiles: [
          { tempFilePath: 'wxfile://tmp/first.jpg', size: 2048, width: 1200, height: 800 },
          { tempFilePath: 'wxfile://tmp/second.png', size: 4096, width: 800, height: 800 }
        ]
      })
    },
    getImageInfo(options) {
      wxMock.calls.push({ name: 'getImageInfo', src: options.src })
      if (options.src.endsWith('.png')) {
        options.success({ width: 800, height: 800, type: 'png' })
      } else {
        options.success({ width: 1200, height: 800, type: 'jpeg' })
      }
    }
  })
  const page = createPage(wxMock)

  await page.onChooseImage()

  assert.equal(page.data.images.length, 2)
  assert.equal(page.data.activeIndex, 0)
  assert.deepEqual(page.data.original, {
    path: 'wxfile://tmp/first.jpg',
    size: 2048,
    sizeText: '2.0 KB',
    width: 1200,
    height: 800,
    typeText: 'JPG'
  })
  assert.equal(page.data.images[1].path, 'wxfile://tmp/second.png')
  assert.equal(page.data.images[1].sizeText, '4.0 KB')
  assert.equal(page.data.images[1].typeText, 'PNG')
  assert.equal(page.data.compressed, null)
  assert.equal(page.data.summary, null)
  assert.equal(page.data.previewMode, 'original')
  assert.equal(page.data.batch.count, 2)
  assert.equal(page.data.batch.allOriginalText, '6.0 KB')
  assert.equal(page.data.choosing, false)
  assert.equal(page.data.choosingFrom, '')
  assert.equal(page.data.safetyChecking, false)
  assert.equal(page.data.images.every((item) => item.safetyStatus === 'passed'), true)
  assert.equal(page.data.images.every((item) => item.safetyTraceId.startsWith('trace-')), true)
  assert.equal(wxMock.calls.filter((call) => call.name === 'wx.uploadFile').length, 2)
  assert.equal(wxMock.calls.filter((call) => call.name === 'wx.request' && call.url.endsWith('/check/submit')).length, 2)

  const chooseCall = wxMock.calls.find((call) => call.name === 'chooseMedia')
  assert.equal(chooseCall.options.count, 9)
  assert.deepEqual(chooseCall.options.mediaType, ['image'])
  assert.deepEqual(chooseCall.options.sourceType, ['album', 'camera'])
  assert.deepEqual(chooseCall.options.sizeType, ['original'])
})

test('内容安全检测不通过：图片不会进入预览、压缩或保存流程', async () => {
  const wxMock = createWx({}, { queryStatus: 'blocked' })
  const page = createPage(wxMock)

  await page.onChooseImage()

  assert.equal(page.data.images.length, 0)
  assert.equal(page.data.original, null)
  assert.equal(page.data.compressed, null)
  assert.equal(page.data.choosing, false)
  assert.equal(page.data.safetyChecking, false)
  const modal = wxMock.calls.find((call) => call.name === 'showModal')
  assert.ok(modal)
  assert.equal(modal.modalOptions.title, '图片无法导入')
  assert.equal(modal.modalOptions.content, '图片含违规信息，无法处理。')

  await page.onCompress()
  await page.onSave()
  page.onPreviewImage()
  assert.equal(wxMock.calls.some((call) => call.name === 'compressImage'), false)
  assert.equal(wxMock.calls.some((call) => call.name === 'saveImageToPhotosAlbum'), false)
  assert.equal(wxMock.calls.some((call) => call.name === 'previewImage'), false)
})

test('多选图片部分违规：只加入通过检测的图片，并提示有图片含违规信息', async () => {
  const wxMock = createWx({
    chooseMedia(options) {
      wxMock.calls.push({ name: 'chooseMedia', options })
      options.success({
        tempFiles: [
          { tempFilePath: 'wxfile://tmp/pass.jpg', size: 2048 },
          { tempFilePath: 'wxfile://tmp/blocked.jpg', size: 2048 }
        ]
      })
    },
    getImageInfo(options) {
      wxMock.calls.push({ name: 'getImageInfo', src: options.src })
      options.success({ width: 1200, height: 800, type: 'jpeg' })
    }
  }, {
    queryStatus(traceId) {
      return traceId === 'trace-2' ? 'blocked' : 'pass'
    }
  })
  const page = createPage(wxMock)

  await page.onChooseImage()

  assert.equal(page.data.images.length, 1)
  assert.equal(page.data.original.path, 'wxfile://tmp/pass.jpg')
  assert.equal(page.data.images[0].safetyStatus, 'passed')
  const modal = wxMock.calls.find((call) => call.name === 'showModal')
  assert.ok(modal)
  assert.equal(modal.modalOptions.title, '部分图片无法导入')
  assert.match(modal.modalOptions.content, /违规信息/)
  assert.equal(page.data.safetyChecking, false)
})

test('内容安全检测服务出错时按未通过处理并提示稍后重试', async () => {
  const wxMock = createWx({}, { queryStatus: 'error' })
  const page = createPage(wxMock)

  await page.onChooseImage()

  assert.equal(page.data.images.length, 0)
  assert.equal(page.data.choosing, false)
  assert.equal(page.data.safetyChecking, false)
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '安全检测未完成，请稍后重试'
  ))
})

test('内容安全检测超时不会放行图片', async () => {
  global.wx = createWx({}, { queryStatus: 'pending' })
  await assert.rejects(
    () => checkImageContent('wxfile://tmp/slow.jpg', { pollIntervalMs: 1, timeoutMs: 12 }),
    (error) => error && error.code === 'CHECK_TIMEOUT'
  )
})

test('未通过内容安全检测的图片不能压缩、放大或保存', async () => {
  const wxMock = createWx()
  const pending = makeDone({ safetyStatus: 'pending' })
  const page = workspacePage(wxMock, [pending], { previewMode: 'compressed' })

  await page.onCompress()
  await page.onSave()
  page.onPreviewImage()

  assert.equal(wxMock.calls.some((call) => call.name === 'compressImage'), false)
  assert.equal(wxMock.calls.some((call) => call.name === 'saveImageToPhotosAlbum'), false)
  assert.equal(wxMock.calls.some((call) => call.name === 'previewImage'), false)
})

test('已有图片时继续添加：追加到列表，不覆盖原图与已验证的压缩结果', async () => {
  const wxMock = createWx({
    getImageInfo(options) {
      wxMock.calls.push({ name: 'getImageInfo', src: options.src })
      options.success({ width: 640, height: 480, type: 'png' })
    }
  })
  const existing = makeDone({ path: 'wxfile://tmp/first.jpg', size: 4096, compressedSize: 1024 })
  const page = workspacePage(wxMock, [existing], { previewMode: 'compressed' })

  await page.onChooseImage()

  assert.equal(page.data.images.length, 2)
  assert.equal(page.data.images[0].compressed.path, 'wxfile://tmp/result.jpg')
  assert.equal(page.data.images[0].summary.savedPercent, 75)
  assert.equal(page.data.images[1].path, 'wxfile://tmp/source.jpg')
  assert.equal(page.data.images[1].status, 'idle')
  assert.equal(page.data.activeIndex, 0)
  assert.equal(page.data.previewMode, 'compressed')
  assert.equal(page.data.batch.doneCount, 1)
  assert.equal(page.data.batch.pendingCount, 1)
  assert.equal(page.data.batch.compressButtonText, '压缩剩余 1 张')
  const chooseCall = wxMock.calls.find((call) => call.name === 'chooseMedia')
  assert.equal(chooseCall.options.count, 8)
})

test('最多选择 9 张图片，达到上限后不再调起选择器', async () => {
  const wxMock = createWx()
  const images = Array.from({ length: 9 }, (_, index) => makeItem({ path: `wxfile://tmp/image-${index}.jpg` }))
  const page = workspacePage(wxMock, images)

  await page.onChooseImage()
  await page.onChooseFromChat()

  assert.equal(wxMock.calls.some((call) => call.name === 'chooseMedia'), false)
  assert.equal(wxMock.calls.some((call) => call.name === 'chooseMessageFile'), false)
  const toast = wxMock.calls.find((call) => call.name === 'showToast')
  assert.equal(toast.title, '最多选择 9 张图片')
})

test('取消选择不提示错误，也不覆盖当前图片', async () => {
  let wxMock
  wxMock = createWx({
    chooseMedia(options) {
      wxMock.calls.push({ name: 'chooseMedia' })
      options.fail({ errMsg: 'chooseMedia:fail cancel' })
    }
  })
  const page = workspacePage(wxMock, [makeDone()], { previewMode: 'compressed' })

  await page.onChooseImage()

  assert.equal(page.data.choosing, false)
  assert.equal(page.data.choosingFrom, '')
  assert.equal(page.data.original.path, 'wxfile://tmp/source.jpg')
  assert.equal(page.data.compressed.path, 'wxfile://tmp/result.jpg')
  assert.equal(wxMock.calls.some((call) => call.name === 'showToast'), false)
})

test('选择 GIF 时明确提示只支持 JPG 和 PNG', async () => {
  let wxMock
  wxMock = createWx({
    getImageInfo(options) {
      wxMock.calls.push({ name: 'getImageInfo' })
      options.success({ width: 320, height: 240, type: 'gif' })
    }
  })
  const page = createPage(wxMock)

  await page.onChooseImage()

  assert.equal(page.data.original, null)
  assert.equal(page.data.images.length, 0)
  assert.equal(page.data.choosing, false)
  const modal = wxMock.calls.find((call) => call.name === 'showModal')
  assert.ok(modal)
  assert.equal(modal.modalOptions.title, '暂不支持该图片')
  assert.match(modal.modalOptions.content, /JPG 或 PNG/)
})

test('多选时跳过不支持的格式，其余图片正常加入', async () => {
  const wxMock = createWx({
    chooseMedia(options) {
      wxMock.calls.push({ name: 'chooseMedia', options })
      options.success({
        tempFiles: [
          { tempFilePath: 'wxfile://tmp/good.jpg', size: 2048 },
          { tempFilePath: 'wxfile://tmp/bad.gif', size: 1024 }
        ]
      })
    },
    getImageInfo(options) {
      wxMock.calls.push({ name: 'getImageInfo', src: options.src })
      if (options.src.endsWith('.gif')) options.success({ width: 320, height: 240, type: 'gif' })
      else options.success({ width: 1200, height: 800, type: 'jpeg' })
    }
  })
  const page = createPage(wxMock)

  await page.onChooseImage()

  assert.equal(page.data.images.length, 1)
  assert.equal(page.data.original.path, 'wxfile://tmp/good.jpg')
  const modal = wxMock.calls.find((call) => call.name === 'showModal')
  assert.ok(modal)
  assert.equal(modal.modalOptions.title, '部分图片已跳过')
  assert.match(modal.modalOptions.content, /1 张/)
})

test('选择图片失败时提示重试并恢复按钮状态', async () => {
  let wxMock
  wxMock = createWx({
    chooseMedia(options) {
      wxMock.calls.push({ name: 'chooseMedia' })
      options.fail({ errMsg: 'chooseMedia:fail system error' })
    }
  })
  const page = createPage(wxMock)

  await page.onChooseImage()

  assert.equal(page.data.original, null)
  assert.equal(page.data.choosing, false)
  assert.equal(page.data.choosingFrom, '')
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '选择图片失败，请重试'
  ))
})

test('从微信聊天导入图片，并复用原图信息与压缩流程', async () => {
  const wxMock = createWx({
    getImageInfo(options) {
      wxMock.calls.push({ name: 'getImageInfo', src: options.src })
      options.success({ width: 1080, height: 1440, type: 'png' })
    }
  })
  const page = createPage(wxMock)

  await page.onChooseFromChat()

  const chatCall = wxMock.calls.find((call) => call.name === 'chooseMessageFile')
  assert.ok(chatCall)
  assert.equal(chatCall.options.count, 9)
  assert.equal(chatCall.options.type, 'image')
  assert.equal(wxMock.calls.some((call) => call.name === 'chooseMedia'), false)
  assert.deepEqual(page.data.original, {
    path: 'wxfile://tmp/chat-photo.png',
    size: 4096,
    sizeText: '4.0 KB',
    width: 1080,
    height: 1440,
    typeText: 'PNG'
  })
  assert.equal(page.data.images.length, 1)
  assert.equal(page.data.compressed, null)
  assert.equal(page.data.previewMode, 'original')
  assert.equal(page.data.choosing, false)
  assert.equal(page.data.choosingFrom, '')
})

test('从微信聊天导入时取消，不提示错误也不覆盖当前图片', async () => {
  let wxMock
  wxMock = createWx({
    chooseMessageFile(options) {
      wxMock.calls.push({ name: 'chooseMessageFile' })
      options.fail({ errMsg: 'chooseMessageFile:fail cancel' })
    }
  })
  const page = workspacePage(wxMock, [makeDone()], { previewMode: 'compressed' })

  await page.onChooseFromChat()

  assert.equal(page.data.choosing, false)
  assert.equal(page.data.choosingFrom, '')
  assert.equal(page.data.images.length, 1)
  assert.equal(page.data.original.path, 'wxfile://tmp/source.jpg')
  assert.equal(page.data.compressed.path, 'wxfile://tmp/result.jpg')
  assert.equal(wxMock.calls.some((call) => call.name === 'showToast'), false)
})

test('从微信聊天导入仅支持 JPG、PNG，其他格式保持原状态', async () => {
  const wxMock = createWx({
    chooseMessageFile(options) {
      wxMock.calls.push({ name: 'chooseMessageFile' })
      options.success({
        tempFiles: [{ path: 'wxfile://tmp/chat-animation.gif', size: 1024, name: 'chat-animation.gif' }]
      })
    },
    getImageInfo(options) {
      wxMock.calls.push({ name: 'getImageInfo' })
      options.success({ width: 320, height: 240, type: 'gif' })
    }
  })
  const page = workspacePage(wxMock, [makeDone()])

  await page.onChooseFromChat()

  assert.equal(page.data.choosing, false)
  assert.equal(page.data.choosingFrom, '')
  assert.equal(page.data.original.path, 'wxfile://tmp/source.jpg')
  assert.equal(page.data.images.length, 1)
  const modal = wxMock.calls.find((call) => call.name === 'showModal')
  assert.ok(modal)
  assert.equal(modal.modalOptions.title, '暂不支持该图片')
  assert.match(modal.modalOptions.content, /JPG 或 PNG/)
})

test('从微信聊天导入失败时提示重试；旧版微信不支持该接口时给出升级提示', async () => {
  let wxMock
  wxMock = createWx({
    chooseMessageFile(options) {
      wxMock.calls.push({ name: 'chooseMessageFile' })
      options.fail({ errMsg: 'chooseMessageFile:fail system error' })
    }
  })
  const failedPage = createPage(wxMock)
  await failedPage.onChooseFromChat()
  assert.equal(failedPage.data.choosing, false)
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '从微信聊天导入失败，请重试'
  ))

  const oldClientWx = createWx({ chooseMessageFile: undefined })
  const oldPage = createPage(oldClientWx)
  await oldPage.onChooseFromChat()
  assert.equal(oldPage.data.original, null)
  assert.equal(oldPage.data.choosing, false)
  assert.ok(oldClientWx.calls.some((call) =>
    call.name === 'showToast' && call.title === '当前微信版本不支持聊天导入'
  ))
})

test('调节质量会限制步进，最终变更后让所有旧压缩结果失效', () => {
  const wxMock = createWx()
  const first = makeDone({ path: 'wxfile://tmp/a.jpg', compressedPath: 'wxfile://tmp/a-result.jpg' })
  const second = makeDone({ path: 'wxfile://tmp/b.jpg', compressedPath: 'wxfile://tmp/b-result.jpg', saved: true })
  const page = workspacePage(wxMock, [first, second], { previewMode: 'compressed', activeIndex: 0 })

  page.onQualityChanging({ detail: { value: 57 } })
  assert.equal(page.data.quality, 55)
  assert.equal(page.data.compressed.path, 'wxfile://tmp/a-result.jpg')
  assert.equal(page.data.batch.doneCount, 2)

  page.onQualityChange({ detail: { value: 57 } })
  assert.equal(page.data.quality, 55)
  assert.equal(page.data.compressed, null)
  assert.equal(page.data.summary, null)
  assert.equal(page.data.previewMode, 'original')
  assert.equal(page.data.images.every((item) => item.compressed === null), true)
  assert.equal(page.data.images.every((item) => item.status === 'idle'), true)
  assert.equal(page.data.images.every((item) => item.saved === false), true)
  assert.equal(page.data.batch.doneCount, 0)
  assert.equal(page.data.batch.count, 2)

  page.onQualityChanging({ detail: { value: 1 } })
  assert.equal(page.data.quality, 20)
  page.onQualityChanging({ detail: { value: 200 } })
  assert.equal(page.data.quality, 100)
})

test('单张图片开始压缩会传入原图与质量，并展示压缩结果', async () => {
  const wxMock = createWx()
  const page = workspacePage(wxMock, [makeItem({ path: 'wxfile://tmp/source.jpg', size: 2048 })])

  assert.equal(page.data.batch.compressButtonText, '开始压缩')
  await page.onCompress()

  const compressCall = wxMock.calls.find((call) => call.name === 'compressImage')
  assert.equal(compressCall.src, 'wxfile://tmp/source.jpg')
  assert.equal(compressCall.quality, 70)
  assert.deepEqual(page.data.compressed, {
    path: 'wxfile://tmp/result.jpg',
    size: 512,
    sizeText: '512 B'
  })
  assert.equal(page.data.summary.savedPercent, 75)
  assert.equal(page.data.previewMode, 'compressed')
  assert.equal(page.data.compressing, false)
  assert.equal(page.data.images[0].status, 'done')
  assert.equal(page.data.images[0].saved, false)
  assert.equal(page.data.batch.doneCount, 1)
  assert.equal(page.data.batch.title, '压缩完成')
  assert.equal(page.data.batch.good, true)
  assert.equal(page.data.batch.compressButtonText, '按新质量重新压缩')
  assert.equal(page.data.batch.saveButtonText, '保存到相册')
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '已节省 75%' && call.icon === 'success'
  ))
})

test('多张图片按统一质量依次压缩，并给出批量汇总', async () => {
  const outputs = {
    'wxfile://tmp/a.jpg': { path: 'wxfile://tmp/a-done.jpg', size: 1024 },
    'wxfile://tmp/b.jpg': { path: 'wxfile://tmp/b-done.jpg', size: 6144 }
  }
  const wxMock = createWx({
    compressImage(options) {
      wxMock.calls.push({ name: 'compressImage', src: options.src, quality: options.quality })
      options.success({ tempFilePath: outputs[options.src].path })
    },
    getFileSystemManager() {
      return {
        stat(options) {
          wxMock.calls.push({ name: 'stat', path: options.path })
          const found = Object.values(outputs).find((item) => item.path === options.path)
          options.success({ stats: { size: found ? found.size : 2048 } })
        }
      }
    }
  })
  const page = workspacePage(wxMock, [
    makeItem({ path: 'wxfile://tmp/a.jpg', size: 4096, sizeText: '4.0 KB' }),
    makeItem({ path: 'wxfile://tmp/b.jpg', size: 8192, sizeText: '8.0 KB' })
  ])
  page.setData({ quality: 65 })

  assert.equal(page.data.batch.compressButtonText, '开始压缩 2 张')
  await page.onCompress()

  const compressCalls = wxMock.calls.filter((call) => call.name === 'compressImage')
  assert.deepEqual(compressCalls.map((call) => call.src), ['wxfile://tmp/a.jpg', 'wxfile://tmp/b.jpg'])
  assert.equal(compressCalls.every((call) => call.quality === 65), true)
  assert.equal(page.data.images[0].compressed.path, 'wxfile://tmp/a-done.jpg')
  assert.equal(page.data.images[0].summary.savedPercent, 75)
  assert.equal(page.data.images[1].compressed.path, 'wxfile://tmp/b-done.jpg')
  assert.equal(page.data.images[1].summary.savedPercent, 25)
  assert.equal(page.data.images.every((item) => item.status === 'done'), true)

  assert.equal(page.data.batch.doneCount, 2)
  assert.equal(page.data.batch.smallerCount, 2)
  assert.equal(page.data.batch.originalText, '12.0 KB')
  assert.equal(page.data.batch.compressedText, '7.0 KB')
  assert.equal(page.data.batch.savedText, '5.0 KB')
  assert.equal(page.data.batch.savedPercent, 42)
  assert.equal(page.data.batch.title, '批量压缩完成')
  assert.equal(page.data.batch.subtitle, '共处理 2 张，2 张变小')
  assert.equal(page.data.batch.good, true)
  assert.equal(page.data.batch.compressButtonText, '按新质量重新压缩')
  assert.equal(page.data.batch.saveButtonText, '保存全部到相册（2 张）')
  assert.equal(page.data.activeIndex, 0)
  assert.equal(page.data.previewMode, 'compressed')
  assert.equal(page.data.original.path, 'wxfile://tmp/a.jpg')
  assert.equal(page.data.compressed.path, 'wxfile://tmp/a-done.jpg')
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '已压缩 2 张' && call.icon === 'success'
  ))
})

test('批量压缩中单张失败不阻塞其余图片，再次压缩只重试失败的图片', async () => {
  let failSecond = true
  const wxMock = createWx({
    compressImage(options) {
      wxMock.calls.push({ name: 'compressImage', src: options.src, quality: options.quality })
      if (options.src === 'wxfile://tmp/b.jpg' && failSecond) {
        options.fail({ errMsg: 'compressImage:fail system error' })
      } else {
        options.success({ tempFilePath: `${options.src}-done.jpg` })
      }
    },
    getFileSystemManager() {
      return {
        stat(options) {
          wxMock.calls.push({ name: 'stat', path: options.path })
          options.success({ stats: { size: options.path.includes('b.jpg') ? 1024 : 512 } })
        }
      }
    }
  })
  const page = workspacePage(wxMock, [
    makeItem({ path: 'wxfile://tmp/a.jpg', size: 2048 }),
    makeItem({ path: 'wxfile://tmp/b.jpg', size: 2048 })
  ])

  await page.onCompress()

  assert.equal(page.data.images[0].status, 'done')
  assert.equal(page.data.images[1].status, 'error')
  assert.equal(page.data.images[1].compressed, null)
  assert.equal(page.data.batch.doneCount, 1)
  assert.equal(page.data.batch.errorCount, 1)
  assert.match(page.data.batch.title, /1 张失败/)
  assert.match(page.data.batch.warningText, /1 张图片压缩失败/)
  assert.equal(page.data.batch.compressButtonText, '压缩剩余 1 张')
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '已压缩 1 张，1 张失败'
  ))

  failSecond = false
  const callsBeforeRetry = wxMock.calls.filter((call) => call.name === 'compressImage').length
  await page.onCompress()

  const compressCalls = wxMock.calls.filter((call) => call.name === 'compressImage')
  assert.equal(compressCalls.length, callsBeforeRetry + 1)
  assert.equal(compressCalls[compressCalls.length - 1].src, 'wxfile://tmp/b.jpg')
  assert.equal(page.data.images[1].status, 'done')
  assert.equal(page.data.batch.doneCount, 2)
  assert.equal(page.data.batch.errorCount, 0)
  assert.equal(page.data.batch.title, '批量压缩完成')
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '已压缩 2 张'
  ))
})

test('全部图片都有结果时再次压缩会重新压缩全部图片', async () => {
  const wxMock = createWx()
  const page = workspacePage(wxMock, [makeDone()], { previewMode: 'compressed' })

  assert.equal(page.data.batch.compressButtonText, '按新质量重新压缩')
  await page.onCompress()

  assert.equal(wxMock.calls.filter((call) => call.name === 'compressImage').length, 1)
  assert.equal(page.data.compressing, false)
  assert.equal(page.data.images[0].status, 'done')
})

test('压缩失败时提示重试并恢复按钮状态', async () => {
  let wxMock
  wxMock = createWx({
    compressImage(options) {
      wxMock.calls.push({ name: 'compressImage' })
      options.fail({ errMsg: 'compressImage:fail' })
    }
  })
  const page = workspacePage(wxMock, [makeItem()])

  await page.onCompress()

  assert.equal(page.data.compressed, null)
  assert.equal(page.data.summary, null)
  assert.equal(page.data.compressing, false)
  assert.equal(page.data.images[0].status, 'error')
  assert.equal(page.data.batch.doneCount, 0)
  assert.equal(page.data.batch.errorCount, 1)
  assert.equal(page.data.previewMode, 'original')
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '压缩失败，请重试'
  ))
})

test('压缩结果未变小时给出警告且仍可保存', async () => {
  const wxMock = createWx({
    getFileSystemManager() {
      return {
        stat(options) {
          wxMock.calls.push({ name: 'stat', path: options.path })
          options.success({ stats: { size: 4096 } })
        }
      }
    }
  })
  const page = workspacePage(wxMock, [makeItem({ size: 2048 })])

  await page.onCompress()

  assert.equal(page.data.summary.smaller, false)
  assert.equal(page.data.summary.savedPercent, 0)
  assert.equal(page.data.compressed.path, 'wxfile://tmp/result.jpg')
  assert.equal(page.data.batch.good, false)
  assert.equal(page.data.batch.title, '文件没有变小')
  assert.match(page.data.batch.warningText, /这张图片可能已经压缩过/)
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '压缩完成' && call.icon === 'none'
  ))
})

test('多张中只有部分变小：总体仍变小，但提示未变小的数量', () => {
  const wxMock = createWx()
  const page = workspacePage(wxMock, [
    makeDone({ size: 4096, compressedSize: 2048 }),
    makeDone({ size: 2048, compressedSize: 2048 })
  ], { previewMode: 'compressed' })

  assert.equal(page.data.batch.good, true)
  assert.equal(page.data.batch.title, '批量压缩完成')
  assert.equal(page.data.batch.subtitle, '共处理 2 张，1 张变小，1 张未变小')
  assert.match(page.data.batch.warningText, /1 张图片压缩后没有变小/)
  assert.equal(page.data.batch.savedPercent, 33)
})

test('切换缩略图后，预览与结果字段同步为当前图片', () => {
  const wxMock = createWx()
  const first = makeDone({
    path: 'wxfile://tmp/a.jpg',
    compressedPath: 'wxfile://tmp/a-done.jpg',
    size: 2048,
    compressedSize: 1024
  })
  const second = makeDone({
    path: 'wxfile://tmp/b.jpg',
    compressedPath: 'wxfile://tmp/b-done.jpg',
    size: 4096,
    compressedSize: 1024
  })
  const page = workspacePage(wxMock, [first, second], { previewMode: 'original' })

  page.onSelectImage({ currentTarget: { dataset: { index: 1 } } })

  assert.equal(page.data.activeIndex, 1)
  assert.equal(page.data.original.path, 'wxfile://tmp/b.jpg')
  assert.equal(page.data.compressed.path, 'wxfile://tmp/b-done.jpg')
  assert.equal(page.data.summary.savedPercent, 75)
  assert.equal(page.data.previewMode, 'compressed')
  assert.equal(page.data.batch.doneCount, 2)

  page.onSelectImage({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(page.data.original.path, 'wxfile://tmp/a.jpg')
  assert.equal(page.data.summary.savedPercent, 50)
})

test('原图与压缩后切换以及放大预览', () => {
  const wxMock = createWx()
  const page = workspacePage(wxMock, [makeDone()], { previewMode: 'compressed' })

  page.onPreviewMode({ currentTarget: { dataset: { mode: 'original' } } })
  assert.equal(page.data.previewMode, 'original')
  page.onPreviewMode({ currentTarget: { dataset: { mode: 'compressed' } } })
  assert.equal(page.data.previewMode, 'compressed')

  page.onPreviewImage()
  const previewCall = wxMock.calls.find((call) => call.name === 'previewImage')
  assert.equal(previewCall.current, 'wxfile://tmp/result.jpg')
  assert.deepEqual(previewCall.urls, [
    'wxfile://tmp/source.jpg',
    'wxfile://tmp/result.jpg'
  ])
})

test('t-segmented 的 change 事件同样可以切换预览模式', () => {
  const wxMock = createWx()
  const page = workspacePage(wxMock, [makeDone()], { previewMode: 'compressed' })

  page.onPreviewMode({ detail: { value: 'original' } })
  assert.equal(page.data.previewMode, 'original')

  page.onPreviewMode({ detail: { value: 'compressed' } })
  assert.equal(page.data.previewMode, 'compressed')

  page.onPreviewMode({ detail: { value: 'unknown' } })
  assert.equal(page.data.previewMode, 'original')
})

test('移除单张与清空全部后，缩略图、预览字段和汇总保持同步', () => {
  const wxMock = createWx()
  const first = makeDone({ path: 'wxfile://tmp/a.jpg', compressedPath: 'wxfile://tmp/a-done.jpg' })
  const second = makeItem({ path: 'wxfile://tmp/b.jpg' })
  const third = makeItem({ path: 'wxfile://tmp/c.jpg' })
  const page = workspacePage(wxMock, [first, second, third], { activeIndex: 1 })

  page.onRemoveImage({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(page.data.images.length, 2)
  assert.equal(page.data.activeIndex, 0)
  assert.equal(page.data.original.path, 'wxfile://tmp/b.jpg')
  assert.equal(page.data.compressed, null)
  assert.equal(page.data.batch.doneCount, 0)
  assert.equal(page.data.batch.count, 2)

  page.onRemoveImage({ currentTarget: { dataset: { index: 1 } } })
  assert.equal(page.data.images.length, 1)
  assert.equal(page.data.original.path, 'wxfile://tmp/b.jpg')

  page.onRemoveImage({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(page.data.images.length, 0)
  assert.equal(page.data.original, null)
  assert.equal(page.data.compressed, null)
  assert.equal(page.data.summary, null)
  assert.equal(page.data.activeIndex, 0)
  assert.equal(page.data.previewMode, 'original')
  assert.equal(page.data.batch.count, 0)

  const donePage = workspacePage(wxMock, [first, second], { activeIndex: 0, previewMode: 'compressed' })
  donePage.onClearImages()
  assert.equal(donePage.data.images.length, 0)
  assert.equal(donePage.data.original, null)
  assert.equal(donePage.data.compressed, null)
  assert.equal(donePage.data.batch.doneCount, 0)
  assert.equal(donePage.data.previewMode, 'original')
})

test('保存全部成功：逐张保存并标记已保存，重复点击不会重复写入', async () => {
  const paths = []
  const wxMock = createWx({
    saveImageToPhotosAlbum(options) {
      wxMock.calls.push({ name: 'saveImageToPhotosAlbum', filePath: options.filePath })
      paths.push(options.filePath)
      options.success({ errMsg: 'saveImageToPhotosAlbum:ok' })
    }
  })
  const page = workspacePage(wxMock, [
    makeDone({ compressedPath: 'wxfile://tmp/a-done.jpg' }),
    makeDone({ compressedPath: 'wxfile://tmp/b-done.jpg' })
  ], { previewMode: 'compressed' })

  assert.equal(page.data.batch.saveButtonText, '保存全部到相册（2 张）')
  await page.onSave()

  assert.deepEqual(paths, ['wxfile://tmp/a-done.jpg', 'wxfile://tmp/b-done.jpg'])
  assert.equal(page.data.images.every((item) => item.saved === true), true)
  assert.equal(page.data.saving, false)
  assert.equal(page.data.batch.unsavedCount, 0)
  assert.equal(page.data.batch.savedCount, 2)
  assert.equal(page.data.batch.saveButtonText, '已保存到相册')
  assert.equal(page.data.batch.saveTip, '共 2 张，已全部保存')
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '已保存 2 张' && call.icon === 'success'
  ))

  await page.onSave()
  assert.equal(paths.length, 2)
})

test('批量保存时某张失败会继续保存其余图片，并汇报各自数量', async () => {
  const savedPaths = []
  const wxMock = createWx({
    saveImageToPhotosAlbum(options) {
      wxMock.calls.push({ name: 'saveImageToPhotosAlbum', filePath: options.filePath })
      if (options.filePath.includes('a-done')) {
        options.fail({ errMsg: 'saveImageToPhotosAlbum:fail file not found' })
      } else {
        savedPaths.push(options.filePath)
        options.success({ errMsg: 'saveImageToPhotosAlbum:ok' })
      }
    }
  })
  const page = workspacePage(wxMock, [
    makeDone({ compressedPath: 'wxfile://tmp/a-done.jpg' }),
    makeDone({ compressedPath: 'wxfile://tmp/b-done.jpg' })
  ], { previewMode: 'compressed' })

  await page.onSave()

  assert.deepEqual(savedPaths, ['wxfile://tmp/b-done.jpg'])
  assert.equal(page.data.images[0].saved, false)
  assert.equal(page.data.images[1].saved, true)
  assert.equal(page.data.saving, false)
  assert.equal(page.data.batch.unsavedCount, 1)
  assert.equal(page.data.batch.saveButtonText, '保存全部到相册（1 张）')
  assert.equal(page.data.batch.saveTip, '已保存 1 张，还有 1 张待保存')
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '已保存 1 张，1 张失败' && call.icon === 'none'
  ))
})

test('保存压缩结果到相册', async () => {
  const wxMock = createWx()
  const page = workspacePage(wxMock, [makeDone()], { previewMode: 'compressed' })

  await page.onSave()

  const saveCall = wxMock.calls.find((call) => call.name === 'saveImageToPhotosAlbum')
  assert.equal(saveCall.filePath, 'wxfile://tmp/result.jpg')
  assert.equal(page.data.saving, false)
  assert.equal(page.data.images[0].saved, true)
  assert.equal(page.data.batch.saveButtonText, '已保存到相册')
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '已保存到相册' && call.icon === 'success'
  ))
})

test('相册权限被拒绝时引导打开设置', async () => {
  let wxMock
  wxMock = createWx({
    saveImageToPhotosAlbum(options) {
      wxMock.calls.push({ name: 'saveImageToPhotosAlbum' })
      options.fail({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' })
    }
  })
  const page = workspacePage(wxMock, [makeDone()], { previewMode: 'compressed' })

  await page.onSave()

  const modalCall = wxMock.calls.find((call) => call.name === 'showModal')
  assert.ok(modalCall)
  assert.equal(modalCall.modalOptions.title, '需要相册权限')
  assert.equal(modalCall.modalOptions.confirmText, '去设置')
  assert.equal(page.data.saving, false)
  assert.equal(page.data.images[0].saved, false)
  assert.equal(page.data.batch.unsavedCount, 1)

  modalCall.modalOptions.success({ confirm: true })
  assert.ok(wxMock.calls.some((call) => call.name === 'openSetting'))
})

test('保存出现其他错误时提示重试', async () => {
  let wxMock
  wxMock = createWx({
    saveImageToPhotosAlbum(options) {
      wxMock.calls.push({ name: 'saveImageToPhotosAlbum' })
      options.fail({ errMsg: 'saveImageToPhotosAlbum:fail file not found' })
    }
  })
  const page = workspacePage(wxMock, [makeDone()], { previewMode: 'compressed' })

  await page.onSave()

  assert.equal(page.data.saving, false)
  assert.equal(page.data.images[0].saved, false)
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '保存失败，请重试' && call.icon === 'none'
  ))
})

test('相册授权以取消文案返回时同样引导打开设置', async () => {
  let wxMock
  wxMock = createWx({
    saveImageToPhotosAlbum(options) {
      wxMock.calls.push({ name: 'saveImageToPhotosAlbum' })
      options.fail({ errMsg: 'saveImageToPhotosAlbum:fail cancel' })
    }
  })
  const page = workspacePage(wxMock, [makeDone()], { previewMode: 'compressed' })

  await page.onSave()

  const modalCall = wxMock.calls.find((call) => call.name === 'showModal')
  assert.ok(modalCall)
  assert.equal(modalCall.modalOptions.title, '需要相册权限')
})
