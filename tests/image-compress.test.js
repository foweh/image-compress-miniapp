const test = require('node:test')
const assert = require('node:assert/strict')

const {
  formatBytes,
  getDisplayType,
  isSupportedImageType,
  buildCompressionSummary
} = require('../utils/image-compress')

let pageDefinition

global.Page = (definition) => {
  pageDefinition = definition
}
global.wx = {}

require('../pages/index/index.js')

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

function createWx(overrides = {}) {
  const calls = []
  const wxMock = {
    calls,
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
      if (options.success) options.success({})
    }
  }
  return Object.assign(wxMock, overrides)
}

function compressedPage(wxMock, overrides = {}) {
  return createPage(wxMock, Object.assign({
    original: {
      path: 'wxfile://tmp/source.jpg',
      size: 2048,
      sizeText: '2.0 KB',
      width: 1200,
      height: 800,
      typeText: 'JPG'
    },
    compressed: {
      path: 'wxfile://tmp/result.jpg',
      size: 512,
      sizeText: '512 B'
    },
    summary: buildCompressionSummary(2048, 512),
    previewMode: 'compressed'
  }, overrides))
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

test('选择图片后展示原图信息并清空旧结果', async () => {
  const wxMock = createWx()
  const page = compressedPage(wxMock)

  await page.onChooseImage()

  assert.equal(page.data.choosing, false)
  assert.deepEqual(page.data.original, {
    path: 'wxfile://tmp/source.jpg',
    size: 2048,
    sizeText: '2.0 KB',
    width: 1200,
    height: 800,
    typeText: 'JPG'
  })
  assert.equal(page.data.compressed, null)
  assert.equal(page.data.previewMode, 'original')
  assert.equal(page.data.summary, null)

  const chooseCall = wxMock.calls.find((call) => call.name === 'chooseMedia')
  assert.equal(chooseCall.options.count, 1)
  assert.deepEqual(chooseCall.options.mediaType, ['image'])
  assert.deepEqual(chooseCall.options.sourceType, ['album', 'camera'])
  assert.deepEqual(chooseCall.options.sizeType, ['original'])
})

test('取消选择不提示错误，也不覆盖当前图片', async () => {
  let wxMock
  wxMock = createWx({
    chooseMedia(options) {
      wxMock.calls.push({ name: 'chooseMedia' })
      options.fail({ errMsg: 'chooseMedia:fail cancel' })
    }
  })
  const page = compressedPage(wxMock)

  await page.onChooseImage()

  assert.equal(page.data.choosing, false)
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
  assert.equal(page.data.choosing, false)
  const modal = wxMock.calls.find((call) => call.name === 'showModal')
  assert.ok(modal)
  assert.equal(modal.modalOptions.title, '暂不支持该图片')
  assert.match(modal.modalOptions.content, /JPG 或 PNG/)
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
  assert.equal(chatCall.options.count, 1)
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
  const page = compressedPage(wxMock)

  await page.onChooseFromChat()

  assert.equal(page.data.choosing, false)
  assert.equal(page.data.choosingFrom, '')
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
  const page = compressedPage(wxMock)

  await page.onChooseFromChat()

  assert.equal(page.data.choosing, false)
  assert.equal(page.data.choosingFrom, '')
  assert.equal(page.data.original.path, 'wxfile://tmp/source.jpg')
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

test('调节质量会限制步进，最终变更后让旧压缩结果失效', () => {
  const wxMock = createWx()
  const page = compressedPage(wxMock, { quality: 70 })

  page.onQualityChanging({ detail: { value: 57 } })
  assert.equal(page.data.quality, 55)
  assert.ok(page.data.compressed)

  page.onQualityChange({ detail: { value: 57 } })
  assert.equal(page.data.quality, 55)
  assert.equal(page.data.compressed, null)
  assert.equal(page.data.previewMode, 'original')
  assert.equal(page.data.summary, null)

  page.onQualityChanging({ detail: { value: 1 } })
  assert.equal(page.data.quality, 20)
  page.onQualityChanging({ detail: { value: 200 } })
  assert.equal(page.data.quality, 100)
})

test('开始压缩会传入原图与质量，并展示压缩结果', async () => {
  const wxMock = createWx()
  const page = compressedPage(wxMock, {
    quality: 70,
    compressed: null,
    summary: null,
    previewMode: 'original'
  })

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
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '已节省 75%' && call.icon === 'success'
  ))
})

test('压缩失败时提示重试并恢复按钮状态', async () => {
  let wxMock
  wxMock = createWx({
    compressImage(options) {
      wxMock.calls.push({ name: 'compressImage' })
      options.fail({ errMsg: 'compressImage:fail' })
    }
  })
  const page = compressedPage(wxMock, { compressed: null, summary: null })

  await page.onCompress()

  assert.equal(page.data.compressed, null)
  assert.equal(page.data.compressing, false)
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '压缩失败，请重试'
  ))
})

test('压缩结果未变小时仍可保存，但给出明确说明', async () => {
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
  const page = compressedPage(wxMock, {
    compressed: null,
    summary: null,
    previewMode: 'original'
  })

  await page.onCompress()

  assert.equal(page.data.summary.smaller, false)
  assert.equal(page.data.summary.savedPercent, 0)
  assert.equal(page.data.compressed.path, 'wxfile://tmp/result.jpg')
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '压缩完成' && call.icon === 'none'
  ))
})

test('原图与压缩后切换以及放大预览', () => {
  const wxMock = createWx()
  const page = compressedPage(wxMock)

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
  const page = compressedPage(wxMock)

  page.onPreviewMode({ detail: { value: 'original' } })
  assert.equal(page.data.previewMode, 'original')

  page.onPreviewMode({ detail: { value: 'compressed' } })
  assert.equal(page.data.previewMode, 'compressed')

  page.onPreviewMode({ detail: { value: 'unknown' } })
  assert.equal(page.data.previewMode, 'original')
})

test('保存压缩结果到相册', async () => {
  const wxMock = createWx()
  const page = compressedPage(wxMock)

  await page.onSave()

  const saveCall = wxMock.calls.find((call) => call.name === 'saveImageToPhotosAlbum')
  assert.equal(saveCall.filePath, 'wxfile://tmp/result.jpg')
  assert.equal(page.data.saving, false)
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
  const page = compressedPage(wxMock)

  await page.onSave()

  const modalCall = wxMock.calls.find((call) => call.name === 'showModal')
  assert.ok(modalCall)
  assert.equal(modalCall.modalOptions.title, '需要相册权限')
  assert.equal(modalCall.modalOptions.confirmText, '去设置')
  assert.equal(page.data.saving, false)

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
  const page = compressedPage(wxMock)

  await page.onSave()

  assert.equal(page.data.saving, false)
  assert.ok(wxMock.calls.some((call) =>
    call.name === 'showToast' && call.title === '保存失败，请重试'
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
  const page = compressedPage(wxMock)

  await page.onSave()

  const modalCall = wxMock.calls.find((call) => call.name === 'showModal')
  assert.ok(modalCall)
  assert.equal(modalCall.modalOptions.title, '需要相册权限')
})
