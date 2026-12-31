'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const express = require('express')
const multer = require('multer')

const PORT = Number(process.env.PORT || 18177)
const WX_APPID = process.env.WX_APPID || ''
const WX_SECRET = process.env.WX_SECRET || ''
const SESSION_SECRET = process.env.SESSION_SECRET || ''
const WECHAT_PUSH_TOKEN = process.env.WECHAT_PUSH_TOKEN || ''
const WECHAT_AES_KEY = process.env.WECHAT_AES_KEY || ''
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || 'https://wildyouth.cn/alay-api').replace(/\/+$/, '')
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'))
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads')
const CHECK_DIR = path.join(DATA_DIR, 'checks')
const TOKEN_CACHE_FILE = path.join(DATA_DIR, 'wechat-access-token.json')

for (const name of ['WX_APPID', 'WX_SECRET', 'SESSION_SECRET', 'WECHAT_PUSH_TOKEN']) {
  if (!process.env[name]) {
    console.error(`[alay-api] missing env ${name}`)
    process.exit(1)
  }
}

fs.mkdirSync(UPLOAD_DIR, { recursive: true })
fs.mkdirSync(CHECK_DIR, { recursive: true })

const app = express()
app.disable('x-powered-by')

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1 }
})

let accessTokenCache = null
try {
  const saved = JSON.parse(fs.readFileSync(TOKEN_CACHE_FILE, 'utf8'))
  if (saved && saved.token && saved.expiresAt > Date.now() + 5 * 60 * 1000) accessTokenCache = saved
} catch (error) {
  // 没有缓存时正常去微信换取。
}

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex')
}

function safeName(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value)
}

function checkFilePath(traceId) {
  return path.join(CHECK_DIR, `${traceId}.json`)
}

function uploadMetaPath(token) {
  return path.join(UPLOAD_DIR, `${token}.json`)
}

function uploadImagePath(token, ext) {
  return path.join(UPLOAD_DIR, `${token}.${ext}`)
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    return null
  }
}

function writeJsonAtomic(file, value) {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 })
  fs.renameSync(temp, file)
}

function signSession(openid) {
  const payload = Buffer.from(JSON.stringify({
    sub: openid,
    exp: Math.floor(Date.now() / 1000) + 2 * 60 * 60
  })).toString('base64url')
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url')
  return `${payload}.${signature}`
}

function verifySession(token) {
  if (!token || !token.includes('.')) return null
  const [payload, signature] = token.split('.')
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url')
  const actualBuf = Buffer.from(signature || '')
  const expectedBuf = Buffer.from(expected)
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) return null
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (!data.sub || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null
    return data
  } catch (error) {
    return null
  }
}

function auth(req, res, next) {
  const header = req.get('x-alay-token') || req.get('authorization') || ''
  const token = header.replace(/^Bearer\s+/i, '').trim()
  const session = verifySession(token)
  if (!session) return res.status(401).json({ ok: false, code: 'UNAUTHORIZED' })
  req.openid = session.sub
  return next()
}

async function fetchJson(url, options) {
  const response = await fetch(url, options)
  const text = await response.text()
  let data
  try {
    data = JSON.parse(text)
  } catch (error) {
    throw new Error(`wechat api non-json response (${response.status})`)
  }
  return data
}

async function getAccessToken(forceRefresh = false) {
  if (!forceRefresh && accessTokenCache && accessTokenCache.expiresAt > Date.now() + 60 * 1000) {
    return accessTokenCache.token
  }
  const data = await fetchJson('https://api.weixin.qq.com/cgi-bin/stable_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credential',
      appid: WX_APPID,
      secret: WX_SECRET,
      force_refresh: Boolean(forceRefresh)
    })
  })
  if (!data.access_token) {
    throw new Error(`stable_token failed: errcode=${data.errcode || 'unknown'} errmsg=${data.errmsg || ''}`)
  }
  accessTokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 7200) * 1000
  }
  try {
    writeJsonAtomic(TOKEN_CACHE_FILE, accessTokenCache)
  } catch (error) {
    console.warn('[alay-api] cannot persist access token cache:', error.message)
  }
  return accessTokenCache.token
}

async function callWechatApi(pathWithQuery, body, retry = true) {
  const token = await getAccessToken(false)
  const url = `https://api.weixin.qq.com${pathWithQuery}?access_token=${encodeURIComponent(token)}`
  const data = await fetchJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (retry && (Number(data.errcode) === 40001 || Number(data.errcode) === 42001)) {
    await getAccessToken(true)
    return callWechatApi(pathWithQuery, body, false)
  }
  return data
}

function detectImageType(buffer) {
  if (!buffer || buffer.length < 12) return null
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' }
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return { ext: 'png', mime: 'image/png' }
  return null
}

function removeCheckFiles(record) {
  if (!record) return
  if (record.fileToken && record.fileExt) {
    try {
      fs.unlinkSync(uploadImagePath(record.fileToken, record.fileExt))
    } catch (error) {
      // 已删除时忽略。
    }
    try {
      fs.unlinkSync(uploadMetaPath(record.fileToken))
    } catch (error) {
      // 已删除时忽略。
    }
  }
}

function wechatXmlTag(xml, tag) {
  const pattern = new RegExp(`<${tag}>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))\\s*</${tag}>`)
  const match = xml.match(pattern)
  if (!match) return ''
  return (match[1] !== undefined ? match[1] : match[2] || '').trim()
}

function verifyPushSignature(signature, timestamp, nonce, encrypted) {
  if (!signature || !timestamp || !nonce || !WECHAT_PUSH_TOKEN) return false
  const parts = [WECHAT_PUSH_TOKEN, timestamp, nonce]
  if (encrypted) parts.push(encrypted)
  parts.sort()
  const expected = sha1(parts.join(''))
  const expectedBuf = Buffer.from(expected)
  const actualBuf = Buffer.from(String(signature))
  return expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf)
}

function decryptWechatPayload(encrypted, aesKey) {
  const key = Buffer.from(`${aesKey}=`, 'base64')
  const iv = key.subarray(0, 16)
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv)
  decipher.setAutoPadding(false)
  let decrypted = Buffer.concat([decipher.update(encrypted, 'base64'), decipher.final()])
  const pad = decrypted[decrypted.length - 1]
  if (!pad || pad > 32) throw new Error('invalid padding')
  decrypted = decrypted.subarray(0, decrypted.length - pad)
  const messageLength = decrypted.readUInt32BE(16)
  const message = decrypted.subarray(20, 20 + messageLength).toString('utf8')
  return message
}

function normalizeStatus(errCode, suggest) {
  if (Number(errCode) !== 0) return 'error'
  const value = String(suggest || '').toLowerCase()
  if (value === 'pass') return 'pass'
  if (value === 'risky' || value === 'review') return 'blocked'
  return 'error'
}

function handleCheckResult(traceId, status, platformSuggest) {
  if (!safeName(traceId)) return false
  const record = readJson(checkFilePath(traceId))
  if (!record) {
    console.warn('[alay-api] check record not found:', traceId)
    return false
  }
  record.status = status
  record.platformSuggest = platformSuggest || 'unknown'
  record.updatedAt = Date.now()
  record.fileDeleted = true
  writeJsonAtomic(checkFilePath(traceId), record)
  removeCheckFiles(record)
  return true
}

app.get('/alay-api/health', (req, res) => {
  res.json({ ok: true, service: 'alay-api', time: new Date().toISOString() })
})

app.post('/alay-api/session', express.json({ limit: '32kb' }), async (req, res) => {
  const code = req.body && req.body.code
  if (typeof code !== 'string' || !code) return res.status(400).json({ ok: false, code: 'BAD_CODE' })
  try {
    const url = 'https://api.weixin.qq.com/sns/jscode2session?' + new URLSearchParams({
      appid: WX_APPID,
      secret: WX_SECRET,
      js_code: code,
      grant_type: 'authorization_code'
    }).toString()
    const data = await fetchJson(url, { method: 'GET' })
    if (!data.openid) {
      console.error('[alay-api] jscode2session failed:', data.errcode, data.errmsg)
      return res.status(401).json({ ok: false, code: 'LOGIN_FAILED' })
    }
    return res.json({ ok: true, token: signSession(data.openid), expiresIn: 7200 })
  } catch (error) {
    console.error('[alay-api] jscode2session error:', error.message)
    return res.status(502).json({ ok: false, code: 'LOGIN_FAILED' })
  }
})

app.post('/alay-api/upload', auth, upload.single('image'), (req, res) => {
  try {
    if (!req.file || !req.file.buffer) return res.status(400).json({ ok: false, code: 'NO_FILE' })
    const kind = detectImageType(req.file.buffer)
    if (!kind) return res.status(415).json({ ok: false, code: 'UNSUPPORTED_IMAGE' })
    const token = crypto.randomBytes(24).toString('hex')
    fs.writeFileSync(uploadImagePath(token, kind.ext), req.file.buffer, { mode: 0o600 })
    writeJsonAtomic(uploadMetaPath(token), {
      token,
      openid: req.openid,
      fileExt: kind.ext,
      mime: kind.mime,
      size: req.file.size,
      createdAt: Date.now(),
      status: 'uploaded'
    })
    return res.json({ ok: true, fileToken: token })
  } catch (error) {
    console.error('[alay-api] upload failed:', error.message)
    return res.status(500).json({ ok: false, code: 'UPLOAD_FAILED' })
  }
})

app.get('/alay-api/file/:token', (req, res) => {
  const token = req.params.token
  if (!/^[a-f0-9]{48}$/.test(token)) return res.status(404).end()
  const meta = readJson(uploadMetaPath(token))
  if (!meta || !meta.fileExt) return res.status(404).end()
  const filePath = uploadImagePath(token, meta.fileExt)
  if (!fs.existsSync(filePath)) return res.status(404).end()
  res.setHeader('Content-Type', meta.mime)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  fs.createReadStream(filePath).pipe(res)
})

app.post('/alay-api/check/submit', auth, express.json({ limit: '32kb' }), async (req, res) => {
  const fileToken = req.body && req.body.fileToken
  if (!/^[a-f0-9]{48}$/.test(String(fileToken || ''))) return res.status(400).json({ ok: false, code: 'BAD_FILE_TOKEN' })
  const meta = readJson(uploadMetaPath(fileToken))
  if (!meta || meta.openid !== req.openid) return res.status(404).json({ ok: false, code: 'FILE_NOT_FOUND' })
  try {
    const result = await callWechatApi('/wxa/media_check_async', {
      media_url: `${PUBLIC_BASE_URL}/file/${fileToken}`,
      media_type: 2,
      version: 2,
      scene: 1,
      openid: req.openid
    })
    if (Number(result.errcode) !== 0 || !result.trace_id) {
      console.error('[alay-api] mediaCheckAsync rejected:', result.errcode, result.errmsg)
      return res.status(502).json({ ok: false, code: 'SUBMIT_FAILED' })
    }
    const traceId = String(result.trace_id)
    if (!safeName(traceId)) return res.status(502).json({ ok: false, code: 'BAD_TRACE_ID' })
    writeJsonAtomic(checkFilePath(traceId), {
      traceId,
      openid: req.openid,
      fileToken,
      fileExt: meta.fileExt,
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      fileDeleted: false
    })
    return res.json({ ok: true, traceId })
  } catch (error) {
    console.error('[alay-api] submit failed:', error.message)
    return res.status(502).json({ ok: false, code: 'SUBMIT_FAILED' })
  }
})

app.post('/alay-api/check/query', auth, express.json({ limit: '32kb' }), (req, res) => {
  const traceId = String((req.body && req.body.traceId) || '')
  if (!safeName(traceId)) return res.json({ status: 'error' })
  const record = readJson(checkFilePath(traceId))
  if (!record || record.openid !== req.openid) return res.json({ status: 'pending' })
  if (record.status === 'pass') return res.json({ status: 'pass' })
  if (record.status === 'blocked' || record.status === 'review') return res.json({ status: 'blocked' })
  if (record.status === 'error') return res.json({ status: 'error' })
  return res.json({ status: 'pending' })
})

app.get('/alay-api/wechat/push', (req, res) => {
  const { signature, timestamp, nonce, echostr } = req.query
  if (!verifyPushSignature(signature, timestamp, nonce)) return res.status(403).send('forbidden')
  return res.type('text/plain').send(String(echostr || ''))
})

const rawBodyParser = express.text({ type: ['text/*', 'application/xml', 'application/json'], limit: '512kb' })

app.post('/alay-api/wechat/push', rawBodyParser, (req, res) => {
  try {
    const { signature, msg_signature: msgSignature, timestamp, nonce, encrypt_type: encryptType } = req.query
    let raw = typeof req.body === 'string' ? req.body : ''
    let encrypted = ''
    if (encryptType === 'aes' || raw.includes('<Encrypt>')) {
      const match = raw.match(/<Encrypt>\s*(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*))\s*<\/Encrypt>/)
      encrypted = match ? (match[1] !== undefined ? match[1] : match[2] || '').trim() : ''
      if (!verifyPushSignature(msgSignature || signature, timestamp, nonce, encrypted)) {
        return res.status(403).send('forbidden')
      }
      if (!WECHAT_AES_KEY) return res.status(500).send('aes key missing')
      raw = decryptWechatPayload(encrypted, WECHAT_AES_KEY)
    } else if (!verifyPushSignature(signature || msgSignature, timestamp, nonce)) {
      return res.status(403).send('forbidden')
    }

    let eventName = ''
    let traceId = ''
    let errCode = 0
    let suggest = ''
    if (raw.trim().startsWith('{')) {
      const event = JSON.parse(raw)
      eventName = event.Event || ''
      traceId = event.trace_id || event.traceId || ''
      errCode = event.errcode !== undefined ? event.errcode : (event.errCode !== undefined ? event.errCode : 0)
      suggest = (event.result && event.result.suggest) || ''
    } else {
      eventName = wechatXmlTag(raw, 'Event')
      traceId = wechatXmlTag(raw, 'trace_id')
      errCode = Number(wechatXmlTag(raw, 'errcode') || 0)
      suggest = wechatXmlTag(raw, 'suggest')
    }

    if (eventName === 'wxa_media_check' && traceId) {
      const status = normalizeStatus(errCode, suggest)
      handleCheckResult(traceId, status, suggest)
    }
    return res.type('text/plain').send('success')
  } catch (error) {
    console.error('[alay-api] wechat push handling failed:', error.message)
    return res.status(500).send('error')
  }
})

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400
    return res.status(status).json({ ok: false, code: err.code })
  }
  console.error('[alay-api] unhandled error:', err.message)
  return res.status(500).json({ ok: false, code: 'SERVER_ERROR' })
})

// 定期清理过期临时检测副本和记录，避免云盘被占满。
function sweepOldFiles() {
  const now = Date.now()
  for (const [dir, maxAge, includeImages] of [[UPLOAD_DIR, 2 * 60 * 60 * 1000, true], [CHECK_DIR, 7 * 24 * 60 * 60 * 1000, false]]) {
    try {
      for (const name of fs.readdirSync(dir)) {
        const filePath = path.join(dir, name)
        try {
          const stat = fs.statSync(filePath)
          if (now - stat.mtimeMs > maxAge) fs.unlinkSync(filePath)
        } catch (error) {
          // 单个文件清理失败不影响服务。
        }
      }
    } catch (error) {
      // 目录不存在等情况忽略。
    }
  }
}
setInterval(sweepOldFiles, 30 * 60 * 1000).unref()

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[alay-api] listening on 127.0.0.1:${PORT}`)
})
