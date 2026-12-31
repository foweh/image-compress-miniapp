const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const COLLECTION = 'content_checks'
const SCENE_DOCUMENT = 1
const MEDIA_TYPE_IMAGE = 2

function getErrCode(result) {
  if (!result) return 0
  if (result.errCode !== undefined) return result.errCode
  if (result.errcode !== undefined) return result.errcode
  return 0
}

async function savePendingRecord(traceId, openid, fileID) {
  const data = {
    traceId,
    openid,
    fileID,
    status: 'pending',
    createdAt: db.serverDate(),
    updatedAt: db.serverDate()
  }

  try {
    await db.collection(COLLECTION).add({ data })
  } catch (error) {
    // 第一次部署时 collection 可能还不存在，尝试自动创建后重试一次。
    try {
      await db.createCollection(COLLECTION)
    } catch (createError) {
      // 已存在时忽略；如果确实建不了，后面的 retry 会报出真实错误。
    }
    await db.collection(COLLECTION).add({ data })
  }
}

async function submit(event, openid) {
  const fileID = event.fileID
  if (typeof fileID !== 'string' || !fileID.startsWith('cloud://') || !fileID.includes('/content-check/')) {
    return { ok: false, code: 'BAD_FILE' }
  }

  let tempURL = ''
  try {
    const urlResult = await cloud.getTempFileURL({ fileList: [fileID] })
    const file = urlResult && urlResult.fileList && urlResult.fileList[0]
    if (!file || (file.status !== undefined && file.status !== 0)) {
      return { ok: false, code: 'URL_FAILED' }
    }
    tempURL = file.tempFileURL || file.tempFileUrl || ''
  } catch (error) {
    console.error('[contentCheck] getTempFileURL failed', error)
    return { ok: false, code: 'URL_FAILED' }
  }

  if (!tempURL) return { ok: false, code: 'URL_FAILED' }

  let result
  try {
    // mediaCheckAsync 2.0：图片异步检测。scene=1 对应「资料」场景。
    result = await cloud.openapi.security.mediaCheckAsync({
      openid,
      scene: SCENE_DOCUMENT,
      version: 2,
      mediaUrl: tempURL,
      mediaType: MEDIA_TYPE_IMAGE
    })
  } catch (error) {
    console.error('[contentCheck] mediaCheckAsync failed', error)
    return {
      ok: false,
      code: 'SUBMIT_FAILED',
      errCode: error && (error.errCode !== undefined ? error.errCode : error.errcode)
    }
  }

  const errCode = getErrCode(result)
  const traceId = (result && (result.traceId || result.trace_id)) || ''
  if (errCode !== 0 || !traceId) {
    console.error('[contentCheck] mediaCheckAsync rejected', result)
    return { ok: false, code: 'SUBMIT_FAILED', errCode }
  }

  try {
    await savePendingRecord(traceId, openid, fileID)
  } catch (error) {
    console.error('[contentCheck] save pending record failed', error)
    return { ok: false, code: 'STORE_FAILED' }
  }

  return { ok: true, traceId }
}

async function query(event, openid) {
  const traceId = event.traceId
  if (typeof traceId !== 'string' || !traceId) return { status: 'error' }

  try {
    const res = await db.collection(COLLECTION)
      .where({ traceId, openid })
      .limit(1)
      .get()
    const record = res && res.data && res.data[0]
    if (!record) return { status: 'pending' }

    if (record.status === 'pass') return { status: 'pass' }
    if (record.status === 'blocked' || record.status === 'review') return { status: 'blocked' }
    if (record.status === 'error') return { status: 'error' }
    return { status: 'pending' }
  } catch (error) {
    console.error('[contentCheck] query failed', error)
    return { status: 'error' }
  }
}

exports.main = async (event = {}) => {
  const wxContext = cloud.getWXContext()
  const openid = wxContext.OPENID

  if (!openid) return { ok: false, code: 'NO_OPENID' }

  if (event.action === 'submit') return submit(event, openid)
  if (event.action === 'query') return query(event, openid)

  return { ok: false, code: 'BAD_ACTION' }
}
