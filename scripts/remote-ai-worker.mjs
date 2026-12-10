import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID, randomBytes } from 'node:crypto'
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'

const BUCKET = 'home3d-ai'
const LIMIT = 16 * 1024 * 1024
const IMAGE = /^data:image\/(?:png|jpeg);base64,[a-zA-Z0-9+/]+={0,2}$/
class WorkerSetupError extends Error {}
class WorkerConnectionError extends WorkerSetupError {}
export function validateInput(kind, body) {
  if (!body || !['codex', 'wan'].includes(body.provider) || !IMAGE.test(body.image)) throw new Error('Invalid source image')
  if (kind === 'render') {
    const validAspect = ['1:1','3:2','2:3'].includes(body.aspect) || (body.provider === 'codex' && body.aspect === '2:1')
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > (body.provider === 'wan' ? 4800 : 12000) || !validAspect
      || !Array.isArray(body.images) || body.images.length > 5 || body.images.some(image => !IMAGE.test(image))) throw new Error('Invalid render input')
    return { provider: body.provider, image: body.image, prompt: body.prompt, images: body.images, aspect: body.aspect }
  }
  if (kind !== 'understand' || body.provider !== 'codex' || typeof (body.notes ?? '') !== 'string' || (body.notes?.length ?? 0) > 1200
    || !Array.isArray(body.details ?? []) || (body.details?.length ?? 0) > 4
    || body.details?.some(crop => !crop || !IMAGE.test(crop.image) || !Array.isArray(crop.rect) || crop.rect.length !== 4
      || crop.rect.some(n => !Number.isFinite(n) || n < 0 || n > 8192)
      || crop.rect[2] <= 0 || crop.rect[3] <= 0 || crop.rect[0]+crop.rect[2]>8192 || crop.rect[1]+crop.rect[3]>8192)) throw new Error('Invalid plan input')
  return { provider: 'codex', image: body.image, notes: body.notes ?? '', details: (body.details ?? []).map(crop => ({ image: crop.image, rect: crop.rect })) }
}
function checked(result, operation) {
  if (!result.error) return result.data
  const status = Number(result.status ?? result.error.statusCode ?? result.error.status)
  const code = result.error.code
  const detail = [status > 0 && `HTTP ${status}`, /^[A-Z0-9]{5,9}$/.test(code ?? '') && code].filter(Boolean).join(' / ')
  const message = `${operation}失败（${detail || '连接中断或未收到有效响应'}）`
  if (status === 0 || status === 408 || status === 429 || status >= 500) throw new WorkerConnectionError(message)
  throw new WorkerSetupError(message)
}

/** A lost execution is failed, never retried automatically: rendering may already have incurred usage. */
export async function runRemoteWorker(client, options) {
  const log = options.log ?? console.log
  while (!options.signal.aborted) {
    try { return await workerSession(client, options) }
    catch (error) {
      if (!(error instanceof WorkerConnectionError)) throw error
      log(`${error.message}。将在 46 秒后重新连接；中断的 AI 任务不会重跑。`)
      try { await sleep(46_000, null, { signal: options.signal }) }
      catch (cause) { if (!options.signal.aborted) throw cause }
    }
  }
}

async function workerSession(client, { execute, available, signal, intervalMs = 2000, log = console.log }) {
  const instance = randomUUID()
  let controller, heartbeatPending, heartbeatError, providers = { codex: false, wan: false }, nextCleanup = 0
  const beat = async () => {
    try {
      let availableNow = { codex: false, wan: false }
      try { availableNow = await available() } catch { /* Recheck the local AI endpoint on the next heartbeat. */ }
      if (!checked(await client.rpc('home3d_ai_heartbeat', { p_worker: instance, p_available: availableNow.codex, p_wan_available: availableNow.wan }), '更新执行端心跳')) {
        throw new WorkerSetupError('已有执行端持有连接。若后台执行端正在运行，直接登录客户端即可使用；若刚停止，请等 45 秒再启动。')
      }
      providers = availableNow
    } catch (error) {
      heartbeatError = error instanceof WorkerSetupError ? error : new WorkerSetupError('执行端心跳检查失败，请检查网络、Supabase 连接及专用 Codex 状态。')
      controller?.abort()
    }
  }
  await beat()
  if (heartbeatError) throw heartbeatError
  const heartbeat = setInterval(() => {
    if (!heartbeatPending && !heartbeatError) heartbeatPending = beat().finally(() => { heartbeatPending = null })
  }, 10_000)
  const abort = () => controller?.abort()
  signal.addEventListener('abort', abort)
  log('AI 执行端已连接；等待任务。停止执行端后，客户端将在 45 秒内显示离线。')
  try {
    while (!signal.aborted && !heartbeatError) {
      if (Date.now() > nextCleanup) {
        const expired = checked(await client.from('home3d_ai_jobs').select('id,input_path,owner_id').lt('expires_at', new Date().toISOString()).limit(20), '查询过期任务')
        for (const job of expired) {
          checked(await client.storage.from(BUCKET).remove([job.input_path, `${job.owner_id}/${job.id}/result.json`]), '清理过期文件')
          checked(await client.from('home3d_ai_jobs').delete().eq('id', job.id), '清理过期任务')
        }
        nextCleanup = Date.now() + 60_000
      }
      if ((!providers.codex && !providers.wan) || heartbeatPending) { await sleep(intervalMs, null, { signal }); continue }
      const claim = await client.rpc('home3d_ai_claim', { p_worker: instance })
      if (claim.error?.code === '42501') throw new WorkerConnectionError('领取任务被拒绝，执行端需重新确认租约或权限')
      const job = checked(claim, '领取任务')
      if (!job) { await sleep(intervalMs, null, { signal }); continue }
      if (heartbeatError || signal.aborted) break
      controller = new AbortController()
      const taskController = controller
      let watching = false
      const watch = setInterval(async () => {
        if (watching) return
        watching = true
        try {
          const row = checked(await client.from('home3d_ai_jobs').select('status,cancel_requested').eq('id', job.id).maybeSingle(), '检查取消状态')
          if (!row || row.status !== 'running' || row.cancel_requested) taskController.abort()
        } catch { taskController.abort() }
        finally { watching = false }
      }, intervalMs)
      const timeout = setTimeout(() => taskController.abort(), 11 * 60_000)
      let success = false, error = null
      try {
        const input = checked(await client.storage.from(BUCKET).download(job.input_path), '下载任务输入')
        if (!input || input.size > LIMIT) throw new Error('Input too large')
        const body = validateInput(job.kind, JSON.parse(await input.text()))
        if (!providers[body.provider]) throw new Error('Requested model is unavailable')
        const result = await execute(job.kind, body, taskController.signal)
        if (taskController.signal.aborted || result?.ok !== true) throw new Error('Execution failed')
        const blob = new Blob([JSON.stringify(result)], { type: 'application/json' })
        if (blob.size > 32 * 1024 * 1024) throw new Error('Result too large')
        checked(await client.storage.from(BUCKET).upload(`${job.owner_id}/${job.id}/result.json`, await blob.arrayBuffer(), { contentType: 'application/json', upsert: false }), '上传任务结果')
        success = true
      } catch { error = 'AI 执行失败或中断，请联系管理员后再提交；不会自动重试。' }
      finally { clearInterval(watch); clearTimeout(timeout) }
      checked(await client.rpc('home3d_ai_finish', { p_worker: instance, p_id: job.id, p_lease: job.lease, p_success: success, p_error: error }), '确认任务结束')
      log(`AI ${job.kind} ${job.id}: ${success ? 'completed' : 'stopped/failed'}`)
      controller = null
    }
    if (heartbeatError) throw heartbeatError
  } catch (error) { if (!signal.aborted) throw heartbeatError ?? error }
  finally {
    clearInterval(heartbeat); controller?.abort(); signal.removeEventListener('abort', abort)
    await heartbeatPending
    // Do not reset a lease belonging to a replacement worker.
    try { await client.rpc('home3d_ai_heartbeat', { p_worker: instance, p_available: false }) } catch {}
  }
}

export async function localAiExecutor({ wanApiKey = '' } = {}) {
  const { aiApi } = await import('./ai-api.mjs')
  let middleware
  aiApi({ deepseekApiKey: '', wanApiKey }).configureServer({ middlewares: { use(handler) { middleware = handler } } })
  const token = randomBytes(24).toString('hex')
  const server = createServer((req, res) => {
    if (req.headers['x-home3d-worker'] !== token) { res.writeHead(403); return res.end() }
    middleware(req, res, () => { res.writeHead(404); res.end() })
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}/api/ai`
  return {
    available: async () => {
      const response = await fetch(`${base}/status`, { headers: { 'x-home3d-worker': token }, signal: AbortSignal.timeout(15_000) })
      const status = await response.json()
      return { codex: status.codex?.available === true, wan: status.wan?.available === true }
    },
    execute: async (kind, body, signal) => {
      const response = await fetch(`${base}/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-home3d-worker': token }, body: JSON.stringify(body), signal })
      return response.json()
    },
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

async function main() {
  const file = resolve('.env.worker.local')
  if (!existsSync(file)) {
    writeFileSync(file, '# 只在执行端填写，不发送到聊天或打包给用户。\nSUPABASE_URL=\nSUPABASE_SERVICE_ROLE_KEY=\n')
    throw new WorkerSetupError('已生成 .env.worker.local，请填写 Supabase 项目地址和服务端 Secret/service_role Key，再运行。')
  }
  const config = parseEnv(readFileSync(file, 'utf8'))
  if (!/^https:\/\/[^/]+\/?$/.test(config.SUPABASE_URL ?? '') || !config.SUPABASE_SERVICE_ROLE_KEY) throw new WorkerSetupError('请在 .env.worker.local 填写项目地址及服务端密钥。')
  const home = resolve('.local/ai-worker-codex')
  mkdirSync(home, { recursive: true })
  // A dedicated CLI profile keeps personal plugins/MCPs and shell tools out of remote jobs.
  const workerConfig = '[features]\nshell_tool=false\nunified_exec=false\njs_repl=false\ncode_mode=false\napps=false\nremote_plugin=false\ncomputer_use=false\nbrowser_use=false\nmulti_agent=false\nmulti_agent_v2=false\nmemories=false\nskill_search=false\nskip_host_skill_discovery=true\n'
  writeFileSync(resolve(home, 'config.toml'), workerConfig)
  process.env.CODEX_HOME = home
  process.env.HOME3D_REMOTE_WORKER = '1'
  const { createClient } = await import('@supabase/supabase-js')
  const client = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(String(input).includes('/storage/') ? 120_000 : 15_000) }) } })
  const localConfig = existsSync('.env.local') ? parseEnv(readFileSync('.env.local', 'utf8')) : {}
  const executor = await localAiExecutor({ wanApiKey: config.DASHSCOPE_API_KEY ?? localConfig.DASHSCOPE_API_KEY }), controller = new AbortController()
  const stop = () => controller.abort()
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
  try {
    const ready = await executor.available()
    if (!ready.codex && !ready.wan) throw new WorkerSetupError('执行端没有可用模型。请检查专用 Codex 登录或配置北京地域 DASHSCOPE_API_KEY。')
    const permission = await client.from('home3d_ai_worker').select('id,wan_available').limit(1)
    if (permission.error) throw new WorkerSetupError('执行端数据库权限检查失败，请检查 remote-ai.sql 和 .env.worker.local 中的服务端密钥。')
    if (process.argv.includes('--check')) { console.log(`Supabase 执行端权限检查通过；Codex ${ready.codex ? '可用' : '不可用'}，百炼${ready.wan ? '已配置' : '未配置'}。未执行识图或渲染任务。`); return }
    await runRemoteWorker(client, { ...executor, signal: controller.signal })
  } finally { await executor.close(); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => {
  console.error(error instanceof WorkerSetupError ? error.message : 'AI 执行端未能启动或已停止。请检查 docs/remote-ai.md、.env.worker.local、Codex 登录和 Supabase 初始化；不会自动重试 AI 任务。')
  process.exitCode = 1
})
