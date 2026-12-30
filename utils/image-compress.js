function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return '--'
  if (value < 1024) return `${Math.round(value)} B`

  if (value < 1024 * 1024) {
    const kb = value / 1024
    return `${kb < 100 ? kb.toFixed(1) : Math.round(kb)} KB`
  }

  const mb = value / (1024 * 1024)
  return `${mb.toFixed(mb < 10 ? 2 : 1)} MB`
}

function getDisplayType(type) {
  const normalized = String(type || '').toLowerCase()
  if (normalized === 'jpg' || normalized === 'jpeg') return 'JPG'
  return normalized ? normalized.toUpperCase() : '图片'
}

function isSupportedImageType(type) {
  return ['jpg', 'jpeg', 'png'].includes(String(type || '').toLowerCase())
}

function buildCompressionSummary(originalSize, compressedSize) {
  const original = Number(originalSize) || 0
  const compressed = Number(compressedSize) || 0
  const rawSavedBytes = original - compressed
  const smaller = rawSavedBytes > 0 && original > 0
  const rawPercent = smaller ? (rawSavedBytes / original) * 100 : 0
  const savedPercent = rawPercent >= 10
    ? Math.round(rawPercent)
    : Math.round(rawPercent * 10) / 10

  return {
    originalText: formatBytes(original),
    compressedText: formatBytes(compressed),
    savedText: formatBytes(smaller ? rawSavedBytes : 0),
    savedBytes: smaller ? rawSavedBytes : 0,
    savedPercent,
    smaller,
    summaryText: smaller
      ? `体积减少 ${savedPercent}%`
      : '压缩后未变小，可降低质量后重试'
  }
}

function buildBatchSummary(images, options = {}) {
  const list = Array.isArray(images) ? images : []
  const compressing = Boolean(options.compressing)
  const saving = Boolean(options.saving)
  const count = list.length
  const done = list.filter((item) => item && item.compressed && item.summary && item.status !== 'compressing')
  const doneCount = done.length
  const errorCount = list.filter((item) => item && item.status === 'error').length
  const pendingCount = Math.max(0, count - doneCount - errorCount)
  const smallerCount = done.filter((item) => item.summary.smaller).length
  const noGainCount = doneCount - smallerCount
  const savedCount = done.filter((item) => item.saved).length
  const unsavedCount = doneCount - savedCount

  const doneOriginalBytes = done.reduce((sum, item) => sum + (Number(item.size) || 0), 0)
  const doneCompressedBytes = done.reduce((sum, item) => sum + (Number(item.compressed.size) || 0), 0)
  const total = buildCompressionSummary(doneOriginalBytes, doneCompressedBytes)
  const allOriginalBytes = list.reduce((sum, item) => sum + (Number(item && item.size) || 0), 0)
  const todoCount = count - doneCount

  const batch = {
    count,
    doneCount,
    errorCount,
    pendingCount,
    smallerCount,
    noGainCount,
    savedCount,
    unsavedCount,
    originalText: total.originalText,
    compressedText: total.compressedText,
    savedText: total.savedText,
    savedBytes: total.savedBytes,
    savedPercent: total.savedPercent,
    smaller: total.smaller,
    allOriginalText: formatBytes(allOriginalBytes),
    originalLabel: count > 1 ? '原图总计' : '原图大小',
    compressedLabel: count > 1 ? '压缩后总计' : '压缩后',
    savedLabel: count > 1 ? '共节省' : '节省体积',
    title: '',
    subtitle: '',
    warningText: '',
    good: false,
    compressButtonText: '',
    saveButtonText: '保存到相册',
    saveTip: '保存后可在手机系统相册中查看'
  }

  if (compressing) {
    batch.title = '正在压缩…'
    batch.subtitle = count > 1 ? `已完成 ${doneCount} / ${count} 张` : ''
  } else if (doneCount === 0) {
    batch.title = ''
    batch.subtitle = ''
  } else if (pendingCount > 0) {
    batch.title = errorCount > 0
      ? `已压缩 ${doneCount} 张，${errorCount} 张失败`
      : `已压缩 ${doneCount} 张`
    batch.subtitle = `还有 ${pendingCount} 张待压缩`
  } else if (errorCount > 0) {
    batch.title = `已压缩 ${doneCount} 张，${errorCount} 张失败`
    batch.subtitle = doneCount > 0 ? '成功的图片可以保存，失败的可以重试' : '可以再次点击压缩重试'
  } else if (doneCount === 1) {
    const only = done[0].summary
    batch.title = only.smaller ? '压缩完成' : '文件没有变小'
    batch.subtitle = only.smaller ? '这张图片已经轻了不少' : '试试降低质量，再压缩一次'
  } else if (total.smaller) {
    batch.title = '批量压缩完成'
    batch.subtitle = `共处理 ${doneCount} 张，${smallerCount} 张变小${noGainCount ? `，${noGainCount} 张未变小` : ''}`
  } else {
    batch.title = '压缩完成，文件未变小'
    batch.subtitle = '可以降低质量后再试一次'
  }

  if (noGainCount > 0 && !compressing && pendingCount === 0) {
    batch.warningText = doneCount === 1
      ? '这张图片可能已经压缩过，或当前格式不响应质量设置。可以降低质量或更换 JPG 图片再试。'
      : `${noGainCount} 张图片压缩后没有变小，可以降低质量后再试一次。`
  }
  if (errorCount > 0 && !compressing) {
    batch.warningText = [
      batch.warningText,
      `${errorCount} 张图片压缩失败，可以再次点击压缩重试。`
    ].filter(Boolean).join(' ')
  }

  batch.good = doneCount > 0 && total.smaller && errorCount === 0

  if (count === 0) {
    batch.compressButtonText = ''
  } else if (compressing) {
    batch.compressButtonText = '正在压缩…'
  } else if (todoCount > 0) {
    if (doneCount > 0) batch.compressButtonText = `压缩剩余 ${todoCount} 张`
    else batch.compressButtonText = count > 1 ? `开始压缩 ${count} 张` : '开始压缩'
  } else {
    batch.compressButtonText = '按新质量重新压缩'
  }

  if (saving) batch.saveButtonText = '正在保存…'
  else if (doneCount === 0) batch.saveButtonText = '保存到相册'
  else if (unsavedCount === 0) batch.saveButtonText = '已保存到相册'
  else if (doneCount > 1) batch.saveButtonText = `保存全部到相册（${unsavedCount} 张）`
  else batch.saveButtonText = '保存到相册'

  if (saving) {
    batch.saveTip = `正在保存，共 ${unsavedCount} 张待处理`
  } else if (savedCount > 0 && unsavedCount > 0) {
    batch.saveTip = `已保存 ${savedCount} 张，还有 ${unsavedCount} 张待保存`
  } else if (savedCount > 0 && unsavedCount === 0) {
    batch.saveTip = `共 ${savedCount} 张，已全部保存`
  }

  return batch
}

module.exports = {
  formatBytes,
  getDisplayType,
  isSupportedImageType,
  buildCompressionSummary,
  buildBatchSummary
}
