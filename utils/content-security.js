const CHECK_FUNCTION_NAME = 'contentCheck'
const DEFAULT_POLL_INTERVAL_MS = 800
const DEFAULT_TIMEOUT_MS = 45000

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function callCheck(data) {
  return new Promise((resolve, reject) => {
    if (!wx.cloud || typeof wx.cloud.callFunction !== 'function') {
      reject(new Error('wx.cloud.callFunction unavailable'))
      return
    }

    wx.cloud.callFunction({
      name: CHECK_FUNCTION_NAME,
      data,
      success: (res) => {
        if (res && res.result) {
          resolve(res.result)
          return
        }
        reject(new Error('contentCheck:fail empty response'))
      },
      fail: reject
    })
  })
}

function uploadCheckFile(filePath, extension) {
  return new Promise((resolve, reject) => {
    if (!wx.cloud || typeof wx.cloud.uploadFile !== 'function') {
      reject(new Error('wx.cloud.uploadFile unavailable'))
      return
    }

    const ext = extension === 'png' ? 'png' : 'jpg'
    const cloudPath = `content-check/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`

    wx.cloud.uploadFile({
      cloudPath,
      filePath,
      success: (res) => {
        if (res && res.fileID) resolve(res.fileID)
        else reject(new Error('wx.cloud.uploadFile:fail empty fileID'))
      },
      fail: reject
    })
  })
}

function deleteCloudFile(fileID) {
  return new Promise((resolve) => {
    if (!fileID || !wx.cloud || typeof wx.cloud.deleteFile !== 'function') {
      resolve()
      return
    }

    wx.cloud.deleteFile({
      fileList: [fileID],
      success: resolve,
      fail: resolve
    })
  })
}

/**
 * 调用微信内容安全（mediaCheckAsync 2.0）检测用户刚选择的图片。
 *
 * 返回 { status: 'pass' | 'blocked', traceId }；
 * 服务不可用、检测失败或超时则 reject，调用方必须按“未通过”处理（fail closed）。
 */
async function checkImageContent(filePath, options = {}) {
  const pollIntervalMs = options.pollIntervalMs === undefined
    ? DEFAULT_POLL_INTERVAL_MS
    : options.pollIntervalMs
  const timeoutMs = options.timeoutMs === undefined
    ? DEFAULT_TIMEOUT_MS
    : options.timeoutMs
  const extension = options.extension === 'png' ? 'png' : 'jpg'

  if (!filePath) throw new Error('contentCheck:fail missing file')

  const fileID = await uploadCheckFile(filePath, extension)
  const startedAt = Date.now()
  let traceId = ''
  let submitted = false

  try {
    const start = await callCheck({ action: 'submit', fileID })
    if (!start || !start.ok || !start.traceId) {
      const error = new Error((start && start.code) || 'contentCheck:fail submit')
      error.code = (start && start.code) || 'SUBMIT_FAILED'
      throw error
    }

    traceId = start.traceId
    submitted = true

    while (Date.now() - startedAt < timeoutMs) {
      let result
      try {
        result = await callCheck({ action: 'query', traceId })
      } catch (error) {
        // 网络抖动：在总超时内继续轮询；超时后按失败处理，绝不放行。
        await wait(Math.max(0, pollIntervalMs))
        continue
      }

      const status = result && result.status
      if (status === 'pass') return { status: 'pass', traceId }
      if (status === 'blocked' || status === 'review' || status === 'risky') {
        return { status: 'blocked', traceId }
      }
      if (status === 'error') {
        const error = new Error('contentCheck:fail service error')
        error.code = 'CHECK_ERROR'
        throw error
      }

      await wait(Math.max(0, pollIntervalMs))
    }

    const timeoutError = new Error('contentCheck:fail timeout')
    timeoutError.code = 'CHECK_TIMEOUT'
    throw timeoutError
  } catch (error) {
    // 提交都没成功时，微信服务端不会来下载这张检测副本，客户端负责清掉。
    // 已提交的副本由内容安全回调云函数在拿到结果后删除。
    if (!submitted) await deleteCloudFile(fileID)
    throw error
  }
}

module.exports = {
  checkImageContent,
  CHECK_FUNCTION_NAME
}
