// 爱来摆来内容安全检测：小程序端调用自建后端（https://wildyouth.cn/alay-api）。
// 说明：调用微信 security.mediaCheckAsync 需要服务端持有 AppSecret，并与云函数无关。

const CONTENT_API_BASE = 'https://wildyouth.cn/alay-api'

let sessionCache = {
  token: '',
  expiresAt: 0
}

function contentError(code, message) {
  const error = new Error(message || code)
  error.code = code
  return error
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function wxLogin() {
  return new Promise((resolve, reject) => {
    if (!wx || typeof wx.login !== 'function') {
      reject(contentError('LOGIN_FAILED', 'wx.login unavailable'))
      return
    }
    wx.login({
      success(result) {
        if (result && result.code) resolve(result.code)
        else reject(contentError('LOGIN_FAILED', 'empty login code'))
      },
      fail() {
        reject(contentError('LOGIN_FAILED', 'wx.login failed'))
      }
    })
  })
}

function rawRequest(path, data, token) {
  return new Promise((resolve, reject) => {
    const header = { 'content-type': 'application/json' }
    if (token) header['X-Alay-Token'] = token
    wx.request({
      url: `${CONTENT_API_BASE}${path}`,
      method: 'POST',
      data,
      header,
      timeout: 20000,
      success: resolve,
      fail() {
        reject(contentError('REQUEST_FAILED', 'request failed'))
      }
    })
  })
}

async function ensureSession(force) {
  if (!force && sessionCache.token && sessionCache.expiresAt > Date.now() + 60 * 1000) {
    return sessionCache.token
  }
  const code = await wxLogin()
  const response = await rawRequest('/session', { code }, '')
  const data = response && response.data
  if (!response || response.statusCode !== 200 || !data || !data.ok || !data.token) {
    throw contentError('LOGIN_FAILED', 'session failed')
  }
  sessionCache = {
    token: data.token,
    expiresAt: Date.now() + (Number(data.expiresIn) || 7200) * 1000
  }
  return data.token
}

function parseUploadResult(response) {
  if (!response) return null
  let data = response.data
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch (error) {
      return null
    }
  }
  return data
}

async function uploadCheckFile(filePath, retry) {
  const token = await ensureSession(false)
  const response = await new Promise((resolve, reject) => {
    wx.uploadFile({
      url: `${CONTENT_API_BASE}/upload`,
      filePath,
      name: 'image',
      header: { 'X-Alay-Token': token },
      timeout: 30000,
      success: resolve,
      fail() {
        reject(contentError('UPLOAD_FAILED', 'upload failed'))
      }
    })
  })
  if (response.statusCode === 401 && retry !== false) {
    sessionCache = { token: '', expiresAt: 0 }
    return uploadCheckFile(filePath, false)
  }
  const data = parseUploadResult(response)
  if (response.statusCode < 200 || response.statusCode >= 300 || !data || !data.ok || !data.fileToken) {
    throw contentError('UPLOAD_FAILED', 'upload rejected')
  }
  return data.fileToken
}

async function apiRequest(path, data, retry = true) {
  let token = await ensureSession(false)
  let response = await rawRequest(path, data, token)
  if (response && response.statusCode === 401 && retry) {
    sessionCache = { token: '', expiresAt: 0 }
    token = await ensureSession(true)
    response = await rawRequest(path, data, token)
  }
  if (!response || response.statusCode < 200 || response.statusCode >= 300 || !response.data) {
    throw contentError('REQUEST_FAILED', 'api failed')
  }
  return response.data
}

/**
 * 检查一张图片的微信内容安全结果。
 *
 * 流程：wx.login -> 上传临时检测副本 -> 服务端提交 mediaCheckAsync 2.0 ->
 * 轮询服务端状态（800ms，最长 45s）-> 只有明确 pass 才返回 pass。
 * risky / review 返回 blocked；超时、网络和接口错误都会 reject（fail closed）。
 */
async function checkImageContent(filePath, options = {}) {
  const pollIntervalMs = options.pollIntervalMs || 800
  const timeoutMs = options.timeoutMs || 45000

  const fileToken = await uploadCheckFile(filePath)
  let submit
  try {
    submit = await apiRequest('/check/submit', { fileToken })
  } catch (error) {
    throw contentError('CHECK_ERROR', 'submit failed')
  }
  if (!submit || !submit.ok || !submit.traceId) {
    throw contentError('CHECK_ERROR', 'submit rejected')
  }

  const traceId = submit.traceId
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const result = await apiRequest('/check/query', { traceId })
      const status = result && result.status
      if (status === 'pass') return { status: 'pass', traceId }
      if (status === 'blocked' || status === 'review' || status === 'risky') {
        return { status: 'blocked', traceId }
      }
      if (status === 'error') throw contentError('CHECK_ERROR', 'wechat check error')
    } catch (error) {
      if (error && error.code === 'CHECK_ERROR') throw error
      // 查询网络失败时继续重试，直到整体超时；不能把失败当通过。
    }

    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    await delay(Math.min(pollIntervalMs, remaining))
  }

  throw contentError('CHECK_TIMEOUT', 'content security check timeout')
}

module.exports = {
  CONTENT_API_BASE,
  checkImageContent
}
