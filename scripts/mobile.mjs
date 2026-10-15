import { createHash, createHmac, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { createSecureContext } from 'node:tls'

export function lanAddresses() {
  return Object.values(networkInterfaces()).flat().filter((n) => n && !n.internal && n.family === 'IPv4'
    && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address)).map((n) => n.address)
}

const cookieName = '__Host-home3d'
const digest = (value) => createHash('sha256').update(value).digest()
const equal = (a, b) => timingSafeEqual(digest(a), digest(b))

/** This guard must run before aiApi so rejected requests never spawn Codex. */
export function mobileGuard({ origin, accessCode }) {
  const session = createHmac('sha256', accessCode).update('home3d-mobile-session-v1').digest('hex')
  return async (req, res, next) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    let path
    try { path = decodeURIComponent(new URL(req.url, origin).pathname) } catch { return send(400, { error: 'Invalid URL' }) }
    if ((req.headers[':authority'] || req.headers.host) !== new URL(origin).host) return send(403, { error: 'Host not allowed' })
    if (/(^|[/\\])\.local([/\\]|$)/i.test(path)) return send(403, { error: 'Private file' })
    if (path !== '/api/mobile/session' && !path.startsWith('/api/ai/')) return next()
    if ((req.method !== 'GET' && req.headers.origin !== origin)
      || (req.headers.origin && req.headers.origin !== origin)
      || req.headers['sec-fetch-site'] === 'cross-site') return send(403, { error: 'Origin not allowed' })
    const cookie = (req.headers.cookie || '').split(';').map((v) => v.trim()).find((v) => v.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) || ''
    const authorized = equal(cookie, session)
    if (path === '/api/mobile/session') {
      if (req.method === 'GET') return send(200, { authorized })
      if (req.method !== 'POST') return send(405, { error: 'Method not allowed' })
      if (!req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'Expected JSON' })
      try {
        let body = ''
        for await (const chunk of req) {
          body += chunk.toString()
          if (Buffer.byteLength(body) > 1024) return send(413, { error: 'Request too large' })
        }
        const code = JSON.parse(body).code
        if (typeof code !== 'string' || !equal(code.trim(), accessCode)) return send(401, { error: '访问码不正确，请查看电脑终端。' })
        res.setHeader('Set-Cookie', `${cookieName}=${session}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000`)
        return send(200, { authorized: true })
      } catch { return send(400, { error: 'Invalid JSON' }) }
    }
    if (!authorized) return send(401, { ok: false, code: 'auth', error: '手机连接已过期，请刷新页面并输入电脑上的访问码。', codex: { available: false } })
    next()
  }
}

export function mobileConfig(root, port, addresses = lanAddresses()) {
  const directory = join(root, '.local', 'mobile')
  const setupHint = '请先运行 npm run mobile:setup -- <电脑的 Wi-Fi IPv4 地址>，详见 docs/mobile.md。'
  if (!['config.json', 'cert.pem', 'key.pem'].every((name) => existsSync(join(directory, name)))) throw new Error(`手机 HTTPS 证书未配置。${setupHint}`)
  const { ip } = JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8'))
  if (!addresses.includes(ip)) throw new Error(`Wi-Fi 地址 ${ip} 已不可用。${setupHint}`)
  const cert = readFileSync(join(directory, 'cert.pem'))
  const key = readFileSync(join(directory, 'key.pem'))
  const certificate = new X509Certificate(cert)
  if (!certificate.checkIP(ip) || Date.parse(certificate.validTo) <= Date.now() || Date.parse(certificate.validFrom) > Date.now()) throw new Error(`HTTPS 证书地址或有效期不匹配。${setupHint}`)
  createSecureContext({ cert, key })
  const codePath = join(directory, 'access-code.txt')
  if (!existsSync(codePath)) writeFileSync(codePath, randomBytes(16).toString('hex'), { mode: 0o600, flag: 'wx' })
  const accessCode = readFileSync(codePath, 'utf8').trim()
  if (!/^[a-f0-9]{32}$/.test(accessCode)) throw new Error('访问码文件无效，请删除 .local/mobile/access-code.txt 后重启。')
  const origin = `https://${ip}:${port}`
  return {
    server: {
      host: ip, https: { cert, key }, cors: false,
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local/**'] },
    },
    plugin: {
      name: 'home3d-mobile',
      configureServer(server) {
        server.middlewares.use(mobileGuard({ origin, accessCode }))
        server.httpServer?.once('listening', () => {
          // The access code is shown only in the operator's terminal, never in HTTP logs.
          console.log(`\n手机地址：${origin}/\n访问码：${accessCode}\n首次安装请阅读 docs/mobile.md；证书私钥不可分享。\n`)
        })
      },
    },
  }
}
