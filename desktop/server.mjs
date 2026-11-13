import { createServer } from 'node:http'
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { extname, join, resolve, sep } from 'node:path'
import { parseEnv } from 'node:util'
import { aiApi } from '../scripts/ai-api.mjs'

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm' }

export const CONFIG_TEMPLATE = `# OpenHome3D 桌面版 AI 配置；保存后重新打开 AI 面板即可生效。
# 密钥仅保存在本机，不会发送给其他用户或打包进安装包。
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=deepseek-flash
DASHSCOPE_API_KEY=
# 可选：Codex 未在 PATH 中时填写 codex.exe 或 codex.js 的完整路径。
HOME3D_CODEX_BIN=
`

/** A private loopback server; the session cookie is installed by Electron only. */
export async function startDesktopServer({ root, dataDir, apiFactory = aiApi }) {
  const baseEnv = { ...process.env }
  mkdirSync(dataDir, { recursive: true })
  const configFile = join(dataDir, 'ai.env')
  if (!existsSync(configFile)) writeFileSync(configFile, CONFIG_TEMPLATE, { mode: 0o600 })
  const portFile = join(dataDir, 'port.json')
  const port = existsSync(portFile) ? JSON.parse(readFileSync(portFile, 'utf8')).port : 0
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('桌面端口配置损坏，请删除用户目录中的 port.json 后重试。')
  const cookie = `home3d_desktop=${randomBytes(32).toString('hex')}`
  const publicRoot = resolve(root)
  let origin
  const server = createServer((req, res) => {
    const fail = (status) => { res.writeHead(status, { 'Cache-Control': 'no-store' }); res.end() }
    if (req.headers.host !== new URL(origin).host) return fail(403)
    let pathname
    try { pathname = decodeURIComponent(new URL(req.url, origin).pathname) } catch { return fail(400) }
    if (pathname.startsWith('/api/')) {
      if (!(req.headers.cookie || '').split(/;\s*/).includes(cookie)) return fail(401)
      if ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') return fail(403)
      if (req.method === 'POST' && !req.headers['content-type']?.startsWith('application/json')) return fail(415)
      try {
        const env = { ...baseEnv }
        const config = parseEnv(readFileSync(configFile, 'utf8'))
        for (const key of ['DEEPSEEK_API_KEY', 'DEEPSEEK_MODEL', 'DASHSCOPE_API_KEY', 'HOME3D_CODEX_BIN']) {
          if (config[key]?.trim()) env[key] = config[key].trim()
        }
        if (env.HOME3D_CODEX_BIN) process.env.HOME3D_CODEX_BIN = env.HOME3D_CODEX_BIN
        else delete process.env.HOME3D_CODEX_BIN
        let api
        apiFactory({ deepseekApiKey: env.DEEPSEEK_API_KEY, deepseekModel: env.DEEPSEEK_MODEL,
          wanApiKey: env.DASHSCOPE_API_KEY, wanResultsDir: join(dataDir, 'wan-results') })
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
  return { origin, cookie, configFile,
    async close() {
      // Disconnecting the renderer also aborts its active AI request.
      server.closeAllConnections()
      await new Promise(accept => server.close(accept))
    },
  }
}
