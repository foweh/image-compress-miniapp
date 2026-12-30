// pages/index/index.js
const {
  formatBytes,
  buildCompressionSummary,
  getDisplayType,
  isSupportedImageType
} = require('../../utils/image-compress.js')

const MIN_QUALITY = 20
const MAX_QUALITY = 100
const QUALITY_STEP = 5

function normalizeQuality(value) {
  const quality = Number(value)
  if (!Number.isFinite(quality)) return 70
  const stepped = Math.round(quality / QUALITY_STEP) * QUALITY_STEP
  return Math.min(MAX_QUALITY, Math.max(MIN_QUALITY, stepped))
}

function chooseOneImage() {
  return new Promise((resolve, reject) => {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['original'],
      success: (res) => resolve(res.tempFiles && res.tempFiles[0]),
      fail: reject
    })
  })
}

function chooseImageFromChat() {
  return new Promise((resolve, reject) => {
    if (typeof wx.chooseMessageFile !== 'function') {
      const error = new Error('chooseMessageFile:fail not supported')
      error.code = 'CHOOSE_MESSAGE_FILE_UNSUPPORTED'
      reject(error)
      return
    }

    wx.chooseMessageFile({
      count: 1,
      type: 'image',
      success: (res) => {
        const file = res.tempFiles && res.tempFiles[0]
        // chooseMessageFile 返回 path，和 chooseMedia 的 tempFilePath 字段不同；
        // 这里统一成 tempFilePath，后续读取图片信息与压缩的逻辑就可以共用。
        resolve(file && {
          tempFilePath: file.path || file.tempFilePath,
          size: file.size,
          name: file.name
        })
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

Page({
  data: {
    quality: 70,
    original: null,
    compressed: null,
    previewMode: 'original',
    compareOptions: [
      { label: '原图', value: 'original' },
      { label: '压缩后', value: 'compressed' }
    ],
    summary: null,
    choosing: false,
    choosingFrom: '',
    compressing: false,
    saving: false
  },

  async pickImage(chooser, source, failTitle) {
    if (this.data.choosing || this.data.compressing) return

    this.setData({ choosing: true, choosingFrom: source })

    try {
      const file = await chooser()
      if (!file || !file.tempFilePath) throw new Error('chooseMedia:fail empty file')

      const info = await getImageInfo(file.tempFilePath)
      if (!isSupportedImageType(info.type)) {
        wx.showModal({
          title: '暂不支持该图片',
          content: '请选择 JPG 或 PNG 格式的图片。',
          showCancel: false
        })
        return
      }

      let size = Number(file.size) || 0
      if (!size) size = await getFileSize(file.tempFilePath)

      this.setData({
        original: {
          path: file.tempFilePath,
          size,
          sizeText: formatBytes(size),
          width: info.width,
          height: info.height,
          typeText: getDisplayType(info.type)
        },
        compressed: null,
        previewMode: 'original',
        summary: null
      })
    } catch (error) {
      if (!isCancelError(error)) {
        const unsupported = error && error.code === 'CHOOSE_MESSAGE_FILE_UNSUPPORTED'
        wx.showToast({
          title: unsupported ? '当前微信版本不支持聊天导入' : failTitle,
          icon: 'none'
        })
      }
    } finally {
      this.setData({ choosing: false, choosingFrom: '' })
    }
  },

  async onChooseImage() {
    return this.pickImage(chooseOneImage, 'media', '选择图片失败，请重试')
  },

  async onChooseFromChat() {
    return this.pickImage(chooseImageFromChat, 'chat', '从微信聊天导入失败，请重试')
  },

  onQualityChanging(e) {
    this.setData({ quality: normalizeQuality(e.detail.value) })
  },

  onQualityChange(e) {
    this.setData({
      quality: normalizeQuality(e.detail.value),
      compressed: null,
      previewMode: 'original',
      summary: null
    })
  },

  async onCompress() {
    if (!this.data.original || this.data.compressing || this.data.choosing) return

    const original = this.data.original
    const quality = normalizeQuality(this.data.quality)

    this.setData({ compressing: true })

    try {
      const outputPath = await compressImage(original.path, quality)
      if (!outputPath) throw new Error('compressImage:fail empty file path')

      const size = await getFileSize(outputPath)
      const summary = buildCompressionSummary(original.size, size)

      this.setData({
        compressed: {
          path: outputPath,
          size,
          sizeText: formatBytes(size)
        },
        summary,
        previewMode: 'compressed'
      })

      wx.showToast({
        title: summary.smaller ? `已节省 ${summary.savedPercent}%` : '压缩完成',
        icon: summary.smaller ? 'success' : 'none',
        duration: 1800
      })
    } catch (error) {
      wx.showToast({ title: '压缩失败，请重试', icon: 'none' })
    } finally {
      this.setData({ compressing: false })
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

    const urls = [original.path]
    if (compressed) urls.push(compressed.path)

    wx.previewImage({
      current: previewMode === 'compressed' && compressed ? compressed.path : original.path,
      urls
    })
  },

  async onSave() {
    const { compressed, saving } = this.data
    if (!compressed || saving) return

    this.setData({ saving: true })

    try {
      await saveImageToAlbum(compressed.path)
      wx.showToast({ title: '已保存到相册', icon: 'success' })
    } catch (error) {
      const message = (error && (error.errMsg || error.message)) || ''
      if (/auth|permission|deny|cancel/i.test(message)) {
        wx.showModal({
          title: '需要相册权限',
          content: '请在设置中允许“添加到相册”，然后再次点击保存。',
          confirmText: '去设置',
          cancelText: '暂不',
          success: (res) => {
            if (res.confirm) wx.openSetting({})
          }
        })
      } else {
        wx.showToast({ title: '保存失败，请重试', icon: 'none' })
      }
    } finally {
      this.setData({ saving: false })
    }
  }
})
