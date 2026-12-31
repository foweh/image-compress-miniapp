const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const COLLECTION = 'content_checks'

function normalizeSuggest(value) {
  return String(value || '').trim().toLowerCase()
}

async function removeCheckCopy(record) {
  if (!record || !record.fileID) return
  try {
    await cloud.deleteFile({ fileList: [record.fileID] })
    await db.collection(COLLECTION).doc(record._id).update({
      data: { fileDeleted: true, updatedAt: db.serverDate() }
    })
  } catch (error) {
    // 删除失败不影响审核结论写入；留日志方便后续排查/重试。
    console.error('[contentCheckCallback] delete check copy failed', error)
  }
}

exports.main = async (event = {}) => {
  // 只处理微信媒体内容安全异步事件；其他推送直接忽略。
  if (event.Event !== 'wxa_media_check') return { ok: true, ignored: true }

  const traceId = event.trace_id || event.traceId || ''
  if (!traceId) return { ok: true, ignored: true }

  const result = event.result || {}
  const errCode = Number(event.errcode !== undefined ? event.errcode : (event.errCode !== undefined ? event.errCode : 0))
  const suggest = normalizeSuggest(result.suggest)

  let status = 'error'
  if (errCode === 0) {
    if (suggest === 'pass') status = 'pass'
    else if (suggest === 'risky' || suggest === 'review') status = 'blocked'
  }

  try {
    const res = await db.collection(COLLECTION).where({ traceId }).limit(1).get()
    const record = res && res.data && res.data[0]
    if (!record) {
      console.warn('[contentCheckCallback] record not found for trace', traceId)
      return { ok: true, ignored: true }
    }

    await db.collection(COLLECTION).doc(record._id).update({
      data: {
        status,
        // 只保存平台返回的枚举，不把具体标签返回给前端。
        platformSuggest: suggest || 'unknown',
        updatedAt: db.serverDate()
      }
    })

    await removeCheckCopy(record)
  } catch (error) {
    // 让云函数报错，微信会按消息推送策略重试。
    console.error('[contentCheckCallback] update record failed', error)
    throw error
  }

  return { ok: true }
}
