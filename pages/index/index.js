// pages/index/index.js
const {
  formatBytes,
  buildCompressionSummary,
  buildBatchSummary,
  getDisplayType,
  isSupportedImageType
} = require('../../utils/image-compress.js')
const { checkImageContent } = require('../../utils/content-security.js')

const MIN_QUALITY = 20
const MAX_QUALITY = 100
const QUALITY_STEP = 5
const MAX_IMAGES = 9
const SAFETY_CHECK_CONCURRENCY = 3

let imageIdSeed = 0

function normalizeQuality(value) {
  const quality = Number(value)
  if (!Number.isFinite(quality)) return 70
  const stepped = Math.round(quality / QUALITY_STEP) * QUALITY_STEP
  return Math.min(MAX_QUALITY, Math.max(MIN_QUALITY, stepped))
}

function nextImageId() {
  imageIdSeed += 1
  return `image-${Date.now()}-${imageIdSeed}`
}

function chooseImagesFromMedia(count) {
  return new Promise((resolve, reject) => {
    wx.chooseMedia({
      count,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['original'],
      success: (res) => {
        const files = res.tempFiles || []
        resolve(files.map((file) => ({
          tempFilePath: file.tempFilePath,
          size: file.size
        })))
      },
      fail: reject
    })
  })
}

function chooseImagesFromChat(count) {
  return new Promise((resolve, reject) => {
    if (typeof wx.chooseMessageFile !== 'function') {
      const error = new Error('chooseMessageFile:fail not supported')
      error.code = 'CHOOSE_MESSAGE_FILE_UNSUPPORTED'
      reject(error)
      return
    }

    wx.chooseMessageFile({
      count,
      type: 'image',
      success: (res) => {
        const files = res.tempFiles || []
        // chooseMessageFile 返回 path，和 chooseMedia 的 tempFilePath 字段不同；
        // 这里统一成 tempFilePath，后续读取图片信息与压缩的逻辑就可以共用。
        resolve(files.map((file) => ({
          tempFilePath: file.path || file.tempFilePath,
          size: file.size,
          name: file.name
        })))
      },
      fail: reject
    })
  })
}

function getImageInfo(src) {
  return new Promise((resolve, reject) => {
    wx.getImageInfo({ src, success: resolve, fail: reject })
  })
}

function getFileSize(filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().stat({
      path: filePath,
      success: (res) => resolve(res.stats.size),
      fail: reject
    })
  })
}

function compressImage(src, quality) {
  return new Promise((resolve, reject) => {
    wx.compressImage({
      src,
      quality,
      success: (res) => resolve(res.tempFilePath),
      fail: reject
    })
  })
}

function saveImageToAlbum(filePath) {
  return new Promise((resolve, reject) => {
    wx.saveImageToPhotosAlbum({ filePath, success: resolve, fail: reject })
  })
}

function isCancelError(error) {
  return /cancel/i.test((error && (error.errMsg || error.message)) || '')
}

function createImageItem(file, info, size) {
  return {
    id: nextImageId(),
    path: file.tempFilePath,
    size,
    sizeText: formatBytes(size),
    width: info.width,
    height: info.height,
    typeText: getDisplayType(info.type),
    compressed: null,
    summary: null,
    status: 'idle',
    saved: false,
    error: '',
    safetyStatus: 'pending',
    safetyTraceId: ''
  }
}

Page({
  data: {
    quality: 70,
    images: [],
    activeIndex: 0,
    maxImages: MAX_IMAGES,
    original: null,
    compressed: null,
    previewMode: 'original',
    compareOptions: [
      { label: '原图', value: 'original' },
      { label: '压缩后', value: 'compressed' }
    ],
    summary: null,
    batch: buildBatchSummary([], {}),
    choosing: false,
    choosingFrom: '',
    safetyChecking: false,
    compressing: false,
    saving: false
  },

  /**
   * 把 images / activeIndex 同步成页面直接使用的 original、compressed、summary、batch。
   * 旧版单图字段仍然保留，单图时使用体验与旧版一致。
   */
  applyWorkspace(images, options = {}) {
    const rawIndex = options.activeIndex !== undefined ? options.activeIndex : this.data.activeIndex
    const activeIndex = images.length
      ? Math.min(Math.max(Number(rawIndex) || 0, 0), images.length - 1)
      : 0
    const compressing = options.compressing !== undefined ? options.compressing : this.data.compressing
    const saving = options.saving !== undefined ? options.saving : this.data.saving
    const active = images[activeIndex] || null
    const compressed = active && active.compressed ? active.compressed : null
    let previewMode = options.previewMode !== undefined ? options.previewMode : this.data.previewMode
    if (previewMode !== 'compressed' || !compressed) previewMode = 'original'
    const batch = buildBatchSummary(images, { compressing, saving })

    this.setData({
      images,
      activeIndex,
      original: active ? {
        path: active.path,
        size: active.size,
        sizeText: active.sizeText,
        width: active.width,
        height: active.height,
        typeText: active.typeText
      } : null,
      compressed: compressed || null,
      summary: active ? active.summary || null : null,
      previewMode,
      compressing,
      saving,
      batch
    })

    return batch
  },

  async pickImages(chooser, source, failTitle) {
    if (this.data.choosing || this.data.compressing || this.data.saving) return

    const remaining = MAX_IMAGES - this.data.images.length
    if (remaining <= 0) {
      wx.showToast({ title: `最多选择 ${MAX_IMAGES} 张图片`, icon: 'none' })
      return
    }

    this.setData({ choosing: true, choosingFrom: source })

    try {
      const files = await chooser(remaining)
      if (!Array.isArray(files) || !files.length) throw new Error(`${source}:fail empty file`)

      const accepted = []
      let unsupported = 0
      let unreadable = 0

      for (const file of files) {
        if (!file || !file.tempFilePath) {
          unreadable += 1
          continue
        }

        let info
        try {
          info = await getImageInfo(file.tempFilePath)
        } catch (error) {
          unreadable += 1
          continue
        }

        if (!isSupportedImageType(info.type)) {
          unsupported += 1
          continue
        }

        let size = Number(file.size) || 0
        if (!size) {
          try {
            size = await getFileSize(file.tempFilePath)
          } catch (error) {
            unreadable += 1
            continue
          }
        }

        accepted.push({
          item: createImageItem(file, info, size),
          extension: info.type === 'png' ? 'png' : 'jpg'
        })
      }

      if (!accepted.length) {
        if (unsupported > 0 && unreadable === 0) {
          wx.showModal({
            title: '暂不支持该图片',
            content: '请选择 JPG 或 PNG 格式的图片。',
            showCancel: false
          })
          return
        }
        throw new Error(`${source}:fail read image failed`)
      }

      // 内容安全：用户选中的图片必须先通过微信媒体内容安全检测，才能进入预览/压缩/保存。
      this.setData({ safetyChecking: true })
      const checkResults = new Array(accepted.length)
      let cursor = 0
      const worker = async () => {
        while (cursor < accepted.length) {
          const index = cursor
          cursor += 1
          try {
            checkResults[index] = await checkImageContent(accepted[index].item.path, {
              extension: accepted[index].extension
            })
          } catch (error) {
            checkResults[index] = {
              status: 'error',
              code: (error && error.code) || 'CHECK_FAILED'
            }
          }
        }
      }
      const workerCount = Math.min(SAFETY_CHECK_CONCURRENCY, accepted.length)
      await Promise.all(Array.from({ length: workerCount }, () => worker()))

      const passed = []
      let blocked = 0
      let checkErrors = 0
      accepted.forEach((entry, index) => {
        const result = checkResults[index]
        if (result && result.status === 'pass') {
          passed.push({
            ...entry.item,
            safetyStatus: 'passed',
            safetyTraceId: result.traceId || ''
          })
        } else if (result && result.status === 'blocked') {
          blocked += 1
        } else {
          checkErrors += 1
        }
      })

      const hadExisting = this.data.images.length > 0
      if (passed.length) {
        const images = this.data.images.concat(passed)
        this.applyWorkspace(images, {
          activeIndex: hadExisting ? this.data.activeIndex : 0,
          previewMode: hadExisting ? this.data.previewMode : 'original'
        })
      }

      if (unsupported + unreadable > 0) {
        wx.showModal({
          title: '部分图片已跳过',
          content: `有 ${unsupported + unreadable} 张图片无法读取或不是 JPG / PNG 格式，已自动跳过。`,
          showCancel: false
        })
      }

      if (blocked > 0) {
        wx.showModal({
          title: passed.length ? '部分图片无法导入' : '图片无法导入',
          content: checkErrors > 0
            ? `图片含违规信息，无法处理。另有 ${checkErrors} 张图片安全检测未完成，请稍后重试。`
            : '图片含违规信息，无法处理。',
          showCancel: false,
          confirmText: '我知道了'
        })
      } else if (checkErrors > 0) {
        wx.showToast({ title: '安全检测未完成，请稍后重试', icon: 'none' })
      }
    } catch (error) {
      if (!isCancelError(error)) {
        const notSupported = error && error.code === 'CHOOSE_MESSAGE_FILE_UNSUPPORTED'
        wx.showToast({
          title: notSupported ? '当前微信版本不支持聊天导入' : failTitle,
          icon: 'none'
        })
      }
    } finally {
      this.setData({ choosing: false, choosingFrom: '', safetyChecking: false })
    }
  },

  async onChooseImage() {
    return this.pickImages(chooseImagesFromMedia, 'media', '选择图片失败，请重试')
  },

  async onChooseFromChat() {
    return this.pickImages(chooseImagesFromChat, 'chat', '从微信聊天导入失败，请重试')
  },

  onSelectImage(e) {
    if (this.data.choosing || this.data.compressing || this.data.saving) return
    const index = Number(e.currentTarget.dataset.index)
    if (!Number.isInteger(index) || index < 0 || index >= this.data.images.length) return
    if (index === this.data.activeIndex) return

    const item = this.data.images[index]
    this.applyWorkspace(this.data.images, {
      activeIndex: index,
      previewMode: item.compressed ? 'compressed' : 'original'
    })
  },

  onRemoveImage(e) {
    if (this.data.choosing || this.data.compressing || this.data.saving) return
    const index = Number(e.currentTarget.dataset.index)
    if (!Number.isInteger(index) || index < 0 || index >= this.data.images.length) return

    const images = this.data.images.slice()
    images.splice(index, 1)

    let activeIndex = this.data.activeIndex
    let previewMode = this.data.previewMode
    if (!images.length) {
      activeIndex = 0
      previewMode = 'original'
    } else if (index < activeIndex) {
      activeIndex -= 1
    } else if (index === activeIndex) {
      activeIndex = Math.min(index, images.length - 1)
      previewMode = images[activeIndex].compressed ? 'compressed' : 'original'
    }

    this.applyWorkspace(images, { activeIndex, previewMode })
  },

  onClearImages() {
    if (this.data.choosing || this.data.compressing || this.data.saving) return
    this.applyWorkspace([], { activeIndex: 0, previewMode: 'original' })
  },

  onQualityChanging(e) {
    this.setData({ quality: normalizeQuality(e.detail.value) })
  },

  onQualityChange(e) {
    const quality = normalizeQuality(e.detail.value)
    const images = this.data.images.map((item) => ({
      ...item,
      compressed: null,
      summary: null,
      status: 'idle',
      saved: false,
      error: ''
    }))

    this.setData({ quality })
    this.applyWorkspace(images, { previewMode: 'original' })
  },

  async onCompress() {
    if (!this.data.images.length || this.data.compressing || this.data.choosing || this.data.saving) return
    if (this.data.images.some((item) => item.safetyStatus !== 'passed')) return

    const quality = normalizeQuality(this.data.quality)
    const allHaveResult = this.data.images.every((item) => item.compressed)
    let images = this.data.images.map((item) => ({ ...item }))
    // 优先只压缩还没有结果的图片（包括新添加的、失败的）；全部都有结果时，按当前质量重新压缩全部。
    const targets = images
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => (allHaveResult ? true : !item.compressed))
      .map(({ index }) => index)

    for (const index of targets) {
      images[index] = { ...images[index], status: 'compressing', error: '' }
    }
    this.applyWorkspace(images, { compressing: true })

    try {
      for (const index of targets) {
        const item = this.data.images[index]
        try {
          const outputPath = await compressImage(item.path, quality)
          if (!outputPath) throw new Error('compressImage:fail empty file path')

          const size = await getFileSize(outputPath)
          const summary = buildCompressionSummary(item.size, size)
          const next = this.data.images.map((current, currentIndex) => (
            currentIndex === index
              ? {
                  ...current,
                  compressed: {
                    path: outputPath,
                    size,
                    sizeText: formatBytes(size)
                  },
                  summary,
                  status: 'done',
                  saved: false,
                  error: ''
                }
              : current
          ))
          const active = next[this.data.activeIndex]
          this.applyWorkspace(next, {
            compressing: true,
            previewMode: active && active.compressed ? 'compressed' : this.data.previewMode
          })
        } catch (error) {
          const next = this.data.images.map((current, currentIndex) => (
            currentIndex === index
              ? {
                  ...current,
                  compressed: null,
                  summary: null,
                  status: 'error',
                  saved: false,
                  error: (error && (error.errMsg || error.message)) || '压缩失败'
                }
              : current
          ))
          this.applyWorkspace(next, { compressing: true })
        }
      }
    } finally {
      const finalImages = this.data.images
      const active = finalImages[this.data.activeIndex]
      const batch = this.applyWorkspace(finalImages, {
        compressing: false,
        previewMode: active && active.compressed ? 'compressed' : 'original'
      })

      if (batch.doneCount === 0) {
        wx.showToast({ title: '压缩失败，请重试', icon: 'none' })
      } else if (finalImages.length === 1 && batch.errorCount === 0) {
        const summary = finalImages[0].summary
        wx.showToast({
          title: summary.smaller ? `已节省 ${summary.savedPercent}%` : '压缩完成',
          icon: summary.smaller ? 'success' : 'none',
          duration: 1800
        })
      } else if (batch.errorCount > 0) {
        wx.showToast({
          title: `已压缩 ${batch.doneCount} 张，${batch.errorCount} 张失败`,
          icon: 'none',
          duration: 1800
        })
      } else {
        wx.showToast({
          title: `已压缩 ${batch.doneCount} 张`,
          icon: 'success',
          duration: 1800
        })
      }
    }
  },

  onPreviewMode(e) {
    if (!this.data.compressed) return
    // t-segmented 通过 detail.value 回传；同时兼容 data-mode 的旧写法。
    const value = e && e.detail && e.detail.value !== undefined
      ? e.detail.value
      : e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.mode
    const mode = value === 'compressed' ? 'compressed' : 'original'
    this.setData({ previewMode: mode })
  },

  onPreviewImage() {
    const { original, compressed, previewMode } = this.data
    if (!original) return
    if (this.data.images.some((item) => item.safetyStatus !== 'passed')) return

    const urls = [original.path]
    if (compressed) urls.push(compressed.path)

    wx.previewImage({
      current: previewMode === 'compressed' && compressed ? compressed.path : original.path,
      urls
    })
  },

  async onSave() {
    if (this.data.saving || this.data.compressing || this.data.choosing) return

    const targets = this.data.images
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.safetyStatus === 'passed' && item.compressed && !item.saved)
    if (!targets.length) return

    this.applyWorkspace(this.data.images, { saving: true })

    let savedNow = 0
    let failed = 0
    let needPermission = false

    try {
      for (const target of targets) {
        const current = this.data.images[target.index]
        if (!current || !current.compressed || current.saved) continue

        try {
          await saveImageToAlbum(current.compressed.path)
          const next = this.data.images.map((item, index) => (
            index === target.index ? { ...item, saved: true } : item
          ))
          this.applyWorkspace(next, { saving: true })
          savedNow += 1
        } catch (error) {
          const message = (error && (error.errMsg || error.message)) || ''
          if (/auth|permission|deny|cancel/i.test(message)) {
            needPermission = true
            wx.showModal({
              title: '需要相册权限',
              content: '请在设置中允许“添加到相册”，然后再次点击保存。',
              confirmText: '去设置',
              cancelText: '暂不',
              success: (res) => {
                if (res.confirm) wx.openSetting({})
              }
            })
            break
          }
          failed += 1
        }
      }
    } finally {
      this.applyWorkspace(this.data.images, { saving: false })
    }

    if (needPermission) return

    if (savedNow > 0 && failed === 0) {
      wx.showToast({
        title: targets.length > 1 ? `已保存 ${savedNow} 张` : '已保存到相册',
        icon: 'success'
      })
    } else if (savedNow > 0) {
      wx.showToast({ title: `已保存 ${savedNow} 张，${failed} 张失败`, icon: 'none' })
    } else if (failed > 0) {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    }
  }
})
