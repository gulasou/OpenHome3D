import { createServer } from 'node:http'
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { extname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { aiApi } from '../scripts/ai-api.mjs'
import { AuthError, createLocalAuth } from './auth.mjs'
import { desktopAccountStorage } from './cloud-auth.mjs'

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm' }

const AUTH_BODY_LIMIT = 4 * 1024
function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}
function readJsonBody(req, limit = AUTH_BODY_LIMIT) {
  return new Promise((accept, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) { reject(new AuthError('请求内容过大 / Request too large', 413, 'too-large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid body')
        accept(value)
      } catch { reject(new AuthError('请求格式无效 / Invalid request body', 400, 'invalid-body')) }
    })
    req.on('error', reject)
  })
}

/** A private loopback server; the session cookie is installed by Electron only. */
export async function startDesktopServer({ root, dataDir, apiFactory = aiApi, encryptor = null, authFactory = null,
  cloudConfig, cloudFetch, cloudSdkFile = join(root, '..', '.local', 'cloud-auth', 'cloud-auth-sdk.mjs') }) {
  mkdirSync(dataDir, { recursive: true })
  let auth, cloudMode = false
  let authUnavailable = null
  try {
    const configPath = join(root, 'account-config.json')
    const config = cloudConfig ?? (existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {})
    cloudMode = !!(config.url || config.key)
    if (authFactory) auth = await authFactory({ dataDir, encryptor })
    else if (cloudMode) {
      const { createCloudAccount } = await import(pathToFileURL(cloudSdkFile).href)
      auth = createCloudAccount(config, await desktopAccountStorage(dataDir, encryptor), cloudFetch)
    } else auth = createLocalAuth({ dataDir, encryptor })
    // A saved cloud session may refresh over a slow/offline network; never delay the editor window.
    if (cloudMode) void auth.init().catch(() => {})
    else await auth.init()
  } catch { authUnavailable = true }
  const portFile = join(dataDir, 'port.json')
  const port = existsSync(portFile) ? JSON.parse(readFileSync(portFile, 'utf8')).port : 0
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('桌面端口配置损坏，请删除用户目录中的 port.json 后重试。')
  const cookie = `home3d_desktop=${randomBytes(32).toString('hex')}`
  const publicRoot = resolve(root)
  let origin
  const server = createServer(async (req, res) => {
    const fail = (status) => { res.writeHead(status, { 'Cache-Control': 'no-store' }); res.end() }
    if (req.headers.host !== new URL(origin).host) return fail(403)
    let pathname
    try { pathname = decodeURIComponent(new URL(req.url, origin).pathname) } catch { return fail(400) }
    if (pathname.startsWith('/api/auth/')) {
      if (!(req.headers.cookie || '').split(/;\s*/).includes(cookie)) return fail(401)
      if ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') return fail(403)
      if (['POST', 'PATCH', 'DELETE'].includes(req.method) && !req.headers['content-type']?.startsWith('application/json')) return fail(415)
      if (authUnavailable) return sendJson(res, 503, { ok: false, code: 'unavailable', error: '账号服务不可用，请检查配置；仍可正常编辑' })
      try {
        if (req.method === 'GET' && pathname === '/api/auth/status') return sendJson(res, 200, { ok: true, ...await auth.status() })
        if (req.method === 'POST' && pathname === '/api/auth/register') {
          const result = await auth.register(await readJsonBody(req))
          return sendJson(res, 200, { ok: true, ...(cloudMode ? result : { user: result }) })
        }
        if (req.method === 'POST' && pathname === '/api/auth/login') return sendJson(res, 200, { ok: true, user: await auth.login(await readJsonBody(req)) })
        if (req.method === 'POST' && pathname === '/api/auth/logout') { await auth.logout(); return sendJson(res, 200, { ok: true }) }
        if (req.method === 'PATCH' && pathname === '/api/auth/profile') return sendJson(res, 200, { ok: true, user: await auth.updateNickname(await readJsonBody(req)) })
        if (cloudMode && req.method === 'POST') {
          const body = await readJsonBody(req)
          if (pathname === '/api/auth/verify') return sendJson(res, 200, { ok: true, user: await auth.verify(body) })
          const operations = { '/api/auth/resend': 'resend', '/api/auth/recovery': 'recover', '/api/auth/recovery/verify': 'verifyRecovery',
            '/api/auth/password': 'resetPassword', '/api/auth/recovery/cancel': 'cancelRecovery' }
          if (operations[pathname]) { await auth[operations[pathname]](body); return sendJson(res, 200, { ok: true }) }
        }
        if (!cloudMode && req.method === 'DELETE' && pathname === '/api/auth/account') { await auth.deleteAccount(await readJsonBody(req)); return sendJson(res, 200, { ok: true }) }
        return sendJson(res, 405, { ok: false, code: 'method', error: '不支持的账号操作 / Unsupported account action' })
      } catch (error) {
        if (error instanceof AuthError || (cloudMode && error.name === 'AccountError')) return sendJson(res, error.status, { ok: false, code: error.code, error: error.message })
        return sendJson(res, 500, { ok: false, code: 'error', error: '账号操作失败 / Account operation failed' })
      }
    }
    if (pathname.startsWith('/api/')) {
      if (!(req.headers.cookie || '').split(/;\s*/).includes(cookie)) return fail(401)
      if ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') return fail(403)
      if (req.method === 'POST' && !req.headers['content-type']?.startsWith('application/json')) return fail(415)
      if (pathname.startsWith('/api/operations/')) {
        if (!cloudMode || authUnavailable) return sendJson(res, 503, { error: '在线服务尚未配置' })
        const name = pathname.slice('/api/operations/'.length)
        if (req.method !== 'POST' || !['versions','tickets','messages','message','picture','resubmit'].includes(name)) return fail(405)
        try {
          const input = await readJsonBody(req, name === 'message' ? 21 * 1024 * 1024 : AUTH_BODY_LIMIT)
          return sendJson(res, 200, { ok: true, result: await auth.ops[name](input) })
        } catch (error) { return sendJson(res, error.status || 400, { error: error.message || '在线服务操作失败' }) }
      }
      if (pathname.startsWith('/api/textures/')) {
        if (!cloudMode || authUnavailable) return sendJson(res, 503, { ok: false, error: '请先配置在线账号服务' })
        const operation = pathname.slice('/api/textures/'.length)
        if (req.method !== 'POST' || !['list', 'publish', 'download', 'remove', 'review'].includes(operation)) return fail(405)
        try {
          const input = await readJsonBody(req, operation === 'publish' ? 14 * 1024 * 1024 : AUTH_BODY_LIMIT)
          return sendJson(res, 200, { ok: true, result: await auth.textures[operation](input) })
        } catch (error) {
          const known = error instanceof AuthError || error.name === 'CloudTextureError'
          return sendJson(res, known ? error.status : 500, { ok: false, error: known ? error.message : '云端贴图操作失败' })
        }
      }
      if (pathname.startsWith('/api/models/')) {
        if (!cloudMode || authUnavailable) return sendJson(res, 503, { ok: false, error: '请先配置在线账号服务' })
        const operation = pathname.slice('/api/models/'.length)
        if (req.method !== 'POST' || !['list', 'publish', 'download', 'remove'].includes(operation)) return fail(405)
        try {
          const body = await readJsonBody(req, operation === 'publish' ? 100 * 1024 * 1024 + 128 * 1024 : AUTH_BODY_LIMIT)
          return sendJson(res, 200, { ok: true, result: await auth.models[operation](body) })
        } catch (error) {
          const known = error instanceof AuthError || error.name === 'CloudModelError'
          return sendJson(res, known ? error.status : 500, { ok: false, code: known ? error.code : 'error', error: known ? error.message : '云端模型操作失败' })
        }
      }
      if (pathname.startsWith('/api/remote-ai/')) {
        if (!cloudMode || authUnavailable) return sendJson(res, 503, { ok: false, error: '请先配置在线账号服务' })
        const operation = pathname.slice('/api/remote-ai/'.length)
        if (req.method !== 'POST' || !['status', 'active', 'reserve', 'upload', 'submit', 'get', 'result', 'cancel'].includes(operation)) return fail(405)
        try {
          const body = await readJsonBody(req, operation === 'upload' ? 32 * 1024 * 1024 + 4096 : AUTH_BODY_LIMIT)
          return sendJson(res, 200, { ok: true, result: await auth.remoteAi[operation](body) })
        } catch (error) {
          const known = error instanceof AuthError || error.name === 'RemoteAiError'
          return sendJson(res, known ? error.status : 500, { ok: false, code: known ? error.code : 'error', error: known ? error.message : '远程 AI 操作失败' })
        }
      }
      if (pathname.startsWith('/api/projects/')) {
        if (!cloudMode || authUnavailable) return sendJson(res, 503, { ok: false, error: '请先配置在线账号服务' })
        const operation = { '/api/projects/list': 'list', '/api/projects/download': 'download', '/api/projects/save': 'save',
          '/api/projects/rename': 'rename', '/api/projects/delete': 'remove' }[pathname]
        if (req.method !== 'POST' || !operation) return fail(405)
        try {
          const body = await readJsonBody(req, operation === 'save' ? 100 * 1024 * 1024 + 4096 : AUTH_BODY_LIMIT)
          return sendJson(res, 200, { ok: true, result: await auth.projects[operation](body) })
        } catch (error) {
          const known = error instanceof AuthError || error.name === 'CloudProjectError'
          return sendJson(res, known ? error.status : 500, { ok: false, code: known ? error.code : 'error', error: known ? error.message : '云端工程操作失败，本机工程仍保留' })
        }
      }
      try {
        let api
        apiFactory({ deepseekApiKey: '', wanApiKey: '' })
          .configureServer({ middlewares: { use(handler) { api = handler } } })
        api(req, res, () => fail(404))
      } catch { fail(500) }
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405)
    const file = resolve(publicRoot, `.${pathname === '/' ? '/index.html' : pathname}`)
    if (!file.startsWith(publicRoot + sep) || pathname.split(/[/\\]/).some(part => part.startsWith('.'))) return fail(404)
    void stat(file).then(info => {
      if (!info.isFile()) return fail(404)
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream',
        'Content-Length': info.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" })
      if (req.method === 'HEAD') return res.end()
      createReadStream(file).on('error', () => res.destroy()).pipe(res)
    }).catch(() => fail(404))
  })
  await new Promise((accept, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); accept() })
  })
  origin = `http://127.0.0.1:${server.address().port}`
  writeFileSync(portFile, JSON.stringify({ port: server.address().port }))
  return { origin, cookie,
    async close() {
      auth?.close?.()
      // Disconnecting the renderer also aborts its active AI request.
      server.closeAllConnections()
      await new Promise(accept => server.close(accept))
    },
  }
}
