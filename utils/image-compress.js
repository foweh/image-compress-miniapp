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

module.exports = {
  formatBytes,
  getDisplayType,
  isSupportedImageType,
  buildCompressionSummary
}
