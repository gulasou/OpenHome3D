import { PLAN_SCHEMA, UNDERSTAND_PROMPT } from './plan-schema.mjs'
/**
 * Local AI API (dev-server middleware). Recognition uses Codex or the
 * DeepSeek vision API; render uses Codex or the Wan image API. API credentials
 * stay server-side; Codex manages its own authentication (`codex login`).
 *
 *   GET  /api/ai/status  → { ok, codex: { available, reason? }, busy, busySince, busyKind, model }
 *   POST /api/ai/understand  { image: dataURL, provider?: 'codex'|'deepseek' }
 *                      → { ok, plan, durationMs, engine: 'codex'|'deepseek' }
 *                      → { ok: false, code: 'auth'|'busy'|'cancelled'|'error', error, startedAt? }
 *   POST /api/ai/render  { prompt, image: dataURL, images?: dataURL[], aspect: '1:1'|'3:2'|'2:3'|'2:1' (Codex panorama), provider?: 'codex'|'wan' }
 *                      → { ok, image: dataURL, durationMs, model, aspect }
 *                      → { ok: false, code: 'auth'|'busy'|'cancelled'|'error', error, startedAt? }
 *   POST /api/ai/understand/cancel · /api/ai/render/cancel
 *                      → { ok, cancelled }  (escape hatch for a stuck task)
 *
 * Both endpoints share ONE single-flight slot (one AI task at a time).
 * Errors are HTTP 200 + { ok:false }
 * (only malformed input → 400).
 *
 * Two codex output mechanics, hard-won:
 * - understand uses --output-schema + `-o` file + --ephemeral (strict JSON,
 *   nothing persisted).
 * - render asks codex to call its image_gen tool exactly once. image_gen
 *   delivers the PNG ONLY inside the session rollout jsonl
 *   ($CODEX_HOME/sessions/**‎/rollout-*-<sid>.jsonl) as inline base64 —
 *   record shape differs by codex version (v0.140: response_item
 *   image_generation_call.result; v0.144+: event_msg image_generation_end
 *   .result with status/saved_path). We decode the inline base64 (the
 *   saved_path on disk is deliberately NOT trusted) and then delete the
 *   rollout file to restore --ephemeral-like cleanliness. This is why
 *   render must NOT pass --ephemeral and must run with sandbox
 *   workspace-write (read-only sandboxes don't register image_gen at all).
 */
import { spawn } from 'node:child_process'
import { createReadStream, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { CODEX_MODEL, CODEX_REASONING_EFFORT, PLAN_CODEX_MODEL, PLAN_REASONING_EFFORT, MODEL_LABEL, MIN_CODEX_VERSION, supportsCodexModel } from './ai-config.mjs'
import { codexCommand } from './codex-command.mjs'
import { recognizeDeepSeek } from './deepseek.mjs'
import { renderWan, downloadWanResult, WAN_MODEL } from './wan.mjs'

const CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')

const UNDERSTAND_TIMEOUT_MS = 600_000
const RENDER_TIMEOUT_MS = 600_000
const CODEX_CHECK_TTL_MS = 30_000
const MAX_BODY = 48 * 1024 * 1024

const DATA_URL_RE = /^data:image\/(png|jpeg);base64,(.+)$/
const ASPECT_WORDS = { '1:1': 'square (1:1)', '3:2': 'landscape (3:2)', '2:3': 'portrait (2:3)' }

function send(res, obj, status = 200) {
  const body = JSON.stringify(obj)
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/**
 * Spawn the codex CLI; resolve with { code, stdout, stderr, timedOut, killed, error? }.
 * The returned promise carries a `kill()` handle: SIGKILLs the child (e.g. when
 * the HTTP client disconnects mid-task) and flags the result `killed`.
 *
 * Two hard-won details:
 * - process-tree kill (taskkill on Windows, process group on Unix): codex
 *   spawns MCP-server grandchildren that inherit the stdio pipes;
 *   killing only the direct child leaves them (and
 *   the pipes) alive for seconds, and 'close' waits for the pipes.
 * - killed/timed-out runs settle on 'exit', not 'close' — same reason.
 */
function runCodex(args, timeoutMs) {
  let child = null
  let killed = false
  let settleExited = () => {}
  const killChild = () => {
    try { child?.kill('SIGKILL') } catch { /* already gone */ }
  }
  const killTree = () => {
    if (!child?.pid) return
    if (process.platform === 'win32') {
      if (child.exitCode !== null || child.signalCode !== null) return
      // Killing only the npm Node launcher would leave the native CLI running.
      try {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        killer.on('error', killChild)
        killer.on('exit', (code) => { if (code !== 0) killChild() })
      } catch {
        killChild()
      }
      return
    }
    try {
      process.kill(-child.pid, 'SIGKILL') // negative pid = the process group
    } catch {
      killChild()
    }
  }
  const promise = new Promise((resolve) => {
    let settled = false
    let timer
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const done = (r) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(r)
    }
    // A child can exit before descendants release its stdout/stderr pipes.
    // Cancellation must settle even when no further 'exit' event will arrive.
    settleExited = () => {
      if (child && (child.exitCode !== null || child.signalCode !== null)) {
        done({ code: child.exitCode ?? -1, stdout, stderr, timedOut, killed })
      }
    }
    try {
      const command = codexCommand()
      const childEnv = { ...process.env }
      const remoteOptions = process.env.HOME3D_REMOTE_WORKER === '1'
        ? ['-a', 'never', '-c', 'features.shell_tool=false', '-c', 'features.unified_exec=false', '-c', 'features.js_repl=false', '-c', 'features.apps=false', '-c', 'web_search="disabled"'] : []
      if (remoteOptions.length) {
        delete childEnv.SUPABASE_SERVICE_ROLE_KEY
        delete childEnv.SUPABASE_SECRET_KEY
        delete childEnv.DASHSCOPE_API_KEY
      }
      child = spawn(command.file, [...command.args, ...remoteOptions, ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        // Only CLI children run Electron as Node; renderer/GPU children must not.
        env: process.versions.electron ? { ...childEnv, ELECTRON_RUN_AS_NODE: '1' } : childEnv,
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
    } catch (err) {
      done({ code: -1, stdout, stderr: err.message, timedOut, killed, error: err.code || err.message })
      return
    }
    timer = setTimeout(() => {
      timedOut = true
      killTree()
      settleExited()
    }, timeoutMs)
    child.stdout.on('data', (c) => {
      stdout += c
    })
    child.stderr.on('data', (c) => {
      stderr += c
    })
    child.on('exit', (code) => {
      if (killed || timedOut) done({ code: code ?? -1, stdout, stderr, timedOut, killed })
    })
    child.on('error', (err) =>
      done({ code: -1, stdout, stderr, timedOut, killed, error: err.code || err.message }),
    )
    child.on('close', (code) => done({ code, stdout, stderr, timedOut, killed }))
  })
  promise.kill = () => {
    killed = true
    killTree()
    settleExited()
  }
  return promise
}

/** Fallback: extract the last balanced {...} block from text that parses as JSON. */
function extractLastJson(text) {
  for (let start = text.lastIndexOf('{'); start >= 0; start = text.lastIndexOf('{', start - 1)) {
    let depth = 0
    let inStr = false
    let esc = false
    for (let i = start; i < text.length; i++) {
      const ch = text[i]
      if (inStr) {
        if (esc) esc = false
        else if (ch === '\\') esc = true
        else if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') inStr = true
      else if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1))
          } catch {
            break
          }
        }
      }
    }
  }
  return null
}

let codexCheckCache = { at: 0, result: null }

/** Check CLI compatibility before asking it to log in or run GPT-6. */
async function codexVersionError() {
  const r = await runCodex(['--version'], 3_000)
  if (r.error === 'ENOENT') return 'codex CLI not found on PATH'
  if (r.error === 'CODEX_LAUNCHER') return r.stderr
  if (r.timedOut) return 'codex version check timed out'
  if (r.error || r.code !== 0) return `codex CLI failed to report its version${r.error ? ` (${r.error})` : ''}`
  if (!supportsCodexModel(r.stdout)) return `codex CLI >= ${MIN_CODEX_VERSION} required for GPT-6 Astra — update: npm i -g @openai/codex@latest`
  return null
}

/** Successful compatibility/login probes are cached ~30 s to avoid spawn-per-poll. */
async function codexAvailability() {
  if (codexCheckCache.result?.available && Date.now() - codexCheckCache.at < CODEX_CHECK_TTL_MS) {
    return codexCheckCache.result
  }
  const versionError = await codexVersionError()
  if (versionError) return { available: false, reason: versionError }
  const r = await runCodex(['login', 'status'], 3_000)
  let result
  if (r.error === 'ENOENT') result = { available: false, reason: 'codex CLI not found on PATH' }
  else if (r.timedOut) result = { available: false, reason: 'codex login status timed out' }
  else if (r.error || r.code !== 0) {
    result = { available: false, reason: 'codex CLI not logged in — run: codex login' }
  } else result = { available: true }
  codexCheckCache = { at: Date.now(), result }
  return result
}

// ---------------------------------------------------------------------------
// Single-flight slot shared by understand + render (one AI task at a time).
// ---------------------------------------------------------------------------

/** @type {{ kind: 'understand'|'render', startedAt: number, kill: (() => void)|null } | null} */
let codexCurrent = null

function busyResponse(res) {
  return send(res, {
    ok: false,
    code: 'busy',
    error: `another AI task (${codexCurrent.kind}) is running`,
    startedAt: codexCurrent.startedAt,
    kind: codexCurrent.kind,
  })
}

/** Check login, then atomically claim the shared slot before returning it. */
async function preflight(kind, res) {
  if (codexCurrent) {
    busyResponse(res)
    return null
  }
  const versionError = await codexVersionError()
  if (versionError) {
    send(res, { ok: false, code: 'error', error: versionError })
    return null
  }
  const login = await runCodex(['login', 'status'], 3_000)
  if (login.error || login.timedOut || login.code !== 0) {
    send(res, { ok: false, code: 'auth', error: 'codex CLI not logged in — run: codex login' })
    return null
  }
  // Other requests can finish their login probe while this one is awaiting it.
  if (codexCurrent) {
    busyResponse(res)
    return null
  }
  if (res.destroyed) return null
  codexCurrent = { kind, startedAt: Date.now(), kill: null }
  return codexCurrent
}

/** Escape hatch: SIGKILL the in-flight codex task of the given kind. */
function handleCancel(kind, res) {
  if (!codexCurrent || codexCurrent.kind !== kind) return send(res, { ok: true, cancelled: false })
  codexCurrent.kill?.()
  send(res, { ok: true, cancelled: true })
}

/** Parse a request body whose `image` (and optional `images`) are PNG/JPEG data URLs. */
async function readImageBody(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('invalid body')
  } catch {
    send(res, { ok: false, code: 'error', error: 'invalid request body' }, 400)
    return null
  }
  const rawImages = [body.image, ...(Array.isArray(body.images) ? body.images : [])].filter(Boolean)
  if (rawImages.length === 0) {
    send(res, { ok: false, code: 'error', error: 'no source image' }, 400)
    return null
  }
  const images = []
  for (const raw of rawImages) {
    const m = typeof raw === 'string' ? raw.match(DATA_URL_RE) : null
    if (!m) {
      send(res, { ok: false, code: 'error', error: 'images must be PNG or JPEG data URLs' }, 400)
      return null
    }
    images.push({ ext: m[1] === 'jpeg' ? 'jpg' : 'png', data: Buffer.from(m[2], 'base64'), url: raw })
  }
  return { body, images }
}

// ---------------------------------------------------------------------------
// Floor-plan recognition: codex exec --output-schema (strict JSON, ephemeral).
// ---------------------------------------------------------------------------

async function handleUnderstand(req, res, deepseek) {
  const parsed = await readImageBody(req, res)
  if (!parsed) return
  const provider = parsed.body.provider ?? 'codex'
  if (!['codex', 'deepseek'].includes(provider)) return send(res, { ok: false, code: 'error', error: '不支持的识别模型' }, 400)
  const notes = parsed.body.notes ?? '', details = parsed.body.details ?? []
  const source = parsed.images[0]
  const imageSize = source.ext === 'png' && source.data.length >= 24 && source.data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? [source.data.readUInt32BE(16), source.data.readUInt32BE(20)] : null
  if (typeof notes !== 'string' || notes.length > 1200 || !Array.isArray(details) || details.length > 4
    || details.some(crop => !crop || typeof crop.image !== 'string' || !DATA_URL_RE.test(crop.image)
      || !Array.isArray(crop.rect) || crop.rect.length !== 4 || crop.rect.some(n => !Number.isFinite(n) || n < 0 || n > 8192)
      || crop.rect[2] <= 0 || crop.rect[3] <= 0 || crop.rect[0] + crop.rect[2] > 8192 || crop.rect[1] + crop.rect[3] > 8192)) {
    return send(res, { ok: false, code: 'error', error: '户型局部图或补充说明无效' }, 400)
  }
  if (imageSize && details.some(crop => crop.rect[0] + crop.rect[2] > imageSize[0] || crop.rect[1] + crop.rect[3] > imageSize[1])) {
    return send(res, { ok: false, code: 'error', error: '户型局部图超出原图范围' }, 400)
  }
  if (provider === 'deepseek') return handleDeepSeekUnderstand(req, res, source.url, deepseek, { details, notes: notes.trim(), imageSize })
  const current = await preflight('understand', res)
  if (!current) return
  const started = current.startedAt
  let dir = null
  // client went away (page refresh / abort) → kill the codex subprocess so
  // the single-flight slot frees immediately instead of after the timeout
  res.on('close', () => {
    if (!res.writableEnded && codexCurrent === current) current.kill?.()
  })
  try {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'home3d-ai-')))
    const imageFile = join(dir, `image.${parsed.images[0].ext}`)
    writeFileSync(imageFile, parsed.images[0].data)
    const schemaFile = join(dir, 'schema.json')
    writeFileSync(schemaFile, JSON.stringify(PLAN_SCHEMA))
    const outFile = join(dir, 'out.json')
    const rp = runCodex(
      [
        'exec',
        '--model', PLAN_CODEX_MODEL,
        '-c', `model_reasoning_effort="${PLAN_REASONING_EFFORT}"`,
        '--skip-git-repo-check',
        '--ephemeral',
        '-s',
        'read-only',
        '-C',
        dir,
        '-i',
        imageFile,
        '--output-schema',
        schemaFile,
        '-o',
        outFile,
        '--',
        UNDERSTAND_PROMPT + (notes.trim() ? `\nUser architectural clarification: ${notes.trim()}` : ''),
      ],
      UNDERSTAND_TIMEOUT_MS,
    )
    current.kill = rp.kill
    const r = await rp
    if (r.killed) {
      return send(res, { ok: false, code: 'cancelled', error: 'recognition cancelled' })
    }
    if (r.timedOut) {
      return send(res, { ok: false, code: 'error', error: 'recognition timed out (600 s)' })
    }
    if (r.error || r.code !== 0) {
      const tail = (r.stderr || '').trim().slice(-300) || r.error || `codex exited with code ${r.code}`
      return send(res, { ok: false, code: 'error', error: tail })
    }
    let plan = null
    try {
      plan = JSON.parse(readFileSync(outFile, 'utf8'))
    } catch {
      plan = extractLastJson(r.stdout)
    }
    if (!plan || !(plan.version === 2 ? Array.isArray(plan.spaces) && plan.spaces.length > 0 : plan.overall && Array.isArray(plan.rooms) && plan.rooms.length > 0)) {
      return send(res, { ok: false, code: 'error', error: 'unparseable model output' })
    }
    send(res, { ok: true, plan, durationMs: Date.now() - started, engine: 'codex', codexModel: PLAN_CODEX_MODEL, reasoningEffort: PLAN_REASONING_EFFORT })
  } finally {
    if (codexCurrent === current) codexCurrent = null
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
}

async function handleDeepSeekUnderstand(req, res, image, config, options) {
  if (codexCurrent) return busyResponse(res)
  if (!config.apiKey) return send(res, { ok: false, code: 'auth', error: '请在项目 .env.local 中填写 DEEPSEEK_API_KEY，然后重启 npm run dev' })
  if (res.destroyed) return
  const controller = new AbortController()
  let cancelled = false, timedOut = false
  const current = { kind: 'understand', startedAt: Date.now(), kill: () => { cancelled = true; controller.abort() } }
  codexCurrent = current
  const disconnected = () => { if (!res.writableEnded) current.kill() }
  res.on('close', disconnected)
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, UNDERSTAND_TIMEOUT_MS)
  try {
    const plan = await recognizeDeepSeek(image, config, controller.signal, options)
    if (!cancelled && !timedOut) return send(res, { ok: true, plan, durationMs: Date.now() - current.startedAt, engine: 'deepseek', model: config.model })
  } catch (error) {
    if (!cancelled && !timedOut) return send(res, { ok: false, code: error.code ?? 'error', error: error.message })
  } finally {
    clearTimeout(timer); res.off('close', disconnected)
    if (codexCurrent === current) codexCurrent = null
  }
  send(res, { ok: false, code: cancelled ? 'cancelled' : 'error', error: cancelled ? 'recognition cancelled' : 'DeepSeek 识别超时（600 秒），请稍后重试' })
}

// ---------------------------------------------------------------------------
// 3D view repaint: codex exec asks the image_gen tool for exactly one image;
// the PNG arrives as inline base64 in the session rollout jsonl.
// ---------------------------------------------------------------------------

const SESSION_ID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/

/** Read only the session header; never extract images from another task's rollout. */
async function ownsRollout(file, cwd, sid) {
  const stream = createReadStream(file, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const record = JSON.parse(line)
      return record.type === 'session_meta' && record.payload?.cwd === cwd && record.payload?.id === sid
    }
  } catch {
    // A rollout can disappear or still have an incomplete header during a scan.
  } finally {
    lines.close()
    stream.destroy()
  }
  return false
}

/**
 * Locate only rollouts belonging to this run's unique, canonical temporary cwd.
 * A session banner is a search hint, not proof of ownership: desktop Codex and
 * other CLI processes can write newer rollouts into the same sessions tree.
 */
async function findOwnedRollout(cwd, sinceMs, preferredSid = null) {
  const queue = [join(CODEX_HOME, 'sessions')]
  const candidates = []
  while (queue.length) {
    const dir = queue.pop()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const file = join(dir, entry.name)
      if (entry.isDirectory()) queue.push(file)
      else if (entry.name.startsWith('rollout-')) {
        const sid = SESSION_ID_RE.exec(entry.name)?.[1]
        if (sid) {
          try {
            if (statSync(file).mtimeMs >= sinceMs) candidates.push({ file, sid })
          } catch {
            // Another process may remove a rollout during the scan.
          }
        }
      }
    }
  }
  candidates.sort((a, b) => Number(b.sid === preferredSid) - Number(a.sid === preferredSid))
  for (const candidate of candidates) {
    if (await ownsRollout(candidate.file, cwd, candidate.sid)) return candidate
  }
  return null
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * Extract the last completed image_gen result from a session rollout jsonl.
 * Record shape differs by codex version:
 * - v0.140: { type: 'response_item', payload: { type: 'image_generation_call', result } }
 * - v0.144+: { type: 'event_msg', payload: { type: 'image_generation_end', status, result, saved_path } }
 * - v0.153 paginated: event_msg/item_completed → item { type: 'Extension',
 *   kind: 'image_gen.generation', status, result, savedPath }
 * The inline base64 is the only source of truth (saved_path is deliberately
 * ignored). Returns { buffer, failed? } — failed carries the last non-completed
 * status when no image was produced.
 */
function extractRolloutImage(file) {
  let image = null
  let failed = null
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line || (!line.includes('image_generation') && !line.includes('image_gen.generation'))) continue
    let rec
    try {
      rec = JSON.parse(line)
    } catch {
      continue
    }
    const event = rec?.payload
    const paginated = rec?.type === 'event_msg' && event?.type === 'item_completed' &&
      event.item?.type === 'Extension' && event.item.kind === 'image_gen.generation'
    const p = paginated ? event.item : event
    if (!p || typeof p !== 'object') continue
    if (paginated || p.type === 'image_generation_end' || p.type === 'image_generation_call') {
      if (typeof p.result === 'string' && p.result.length > 100 && (!p.status || p.status === 'completed')) {
        const buf = Buffer.from(p.result, 'base64')
        if (buf.length > 8 && buf.subarray(0, 8).equals(PNG_MAGIC)) image = buf
      } else if (p.status && p.status !== 'completed') {
        failed = p.status
      }
    }
  }
  return image ? { buffer: image } : { buffer: null, failed }
}

/** Wrapper prompt: one image_gen call, no file writes, no shell, no path reports. */
function renderPrompt(aspect, prompt, refCount) {
  return (
    'Use the image_gen tool exactly once to generate ONE image. The first attached image is a ' +
    '3D room preview to repaint' +
    (refCount > 0
      ? `; the other ${refCount} attached image(s) are furniture reference photos`
      : '') +
    '. Do not write files, do not run shell commands, do not report paths — just make the single image_gen call.\n' +
    (aspect === '2:1'
      ? 'Output a 2:1 equirectangular 360° × 180° panorama. Preserve the full source projection, camera position and room layout, including the ceiling at the top and floor at the bottom. Match the left and right edges for seamless horizontal wrapping.\n'
      : `Requested aspect ratio: ${ASPECT_WORDS[aspect]}.\n`) +
    'Image prompt:\n' +
    prompt
  )
}

async function handleRender(req, res, wan) {
  const parsed = await readImageBody(req, res)
  if (!parsed) return
  const prompt = typeof parsed.body.prompt === 'string' ? parsed.body.prompt.trim() : ''
  if (!prompt) return send(res, { ok: false, code: 'error', error: 'prompt is required' }, 400)
  const requestedAspect = parsed.body.aspect
  const provider = parsed.body.provider ?? 'codex'
  if (!['codex', 'wan'].includes(provider)) return send(res, { ok: false, code: 'error', error: '不支持的渲染模型' }, 400)
  if (requestedAspect === '2:1' && provider !== 'codex') return send(res, { ok: false, code: 'error', error: '2:1 全景渲染需要 Codex' }, 400)
  const aspect = requestedAspect === '2:1' || Object.hasOwn(ASPECT_WORDS, requestedAspect) ? requestedAspect : '3:2'
  if (provider === 'wan') return handleWanRender(res, parsed.images.map(img => img.url), prompt, aspect, wan)
  const current = await preflight('render', res)
  if (!current) return
  const started = current.startedAt
  let dir = null
  let rollout = null
  res.on('close', () => {
    if (!res.writableEnded && codexCurrent === current) current.kill?.()
  })
  try {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'home3d-ai-')))
    const viewFile = join(dir, `view.${parsed.images[0].ext}`)
    writeFileSync(viewFile, parsed.images[0].data)
    const messageFile = join(dir, 'last-message.txt')
    const args = [
      'exec',
      '--model', CODEX_MODEL,
      '-c', `model_reasoning_effort="${CODEX_REASONING_EFFORT}"`,
      '--skip-git-repo-check',
      '--color',
      'never',
      // image_gen is only registered in a writable sandbox
      '-s',
      'workspace-write',
      '-C',
      dir,
      '--add-dir',
      join(CODEX_HOME, 'generated_images'),
      '-o',
      messageFile,
      '-i',
      viewFile,
    ]
    // reference photos (max 5 after the view shot)
    for (const img of parsed.images.slice(1, 6)) {
      const f = join(dir, `ref-${args.length}.${img.ext}`)
      writeFileSync(f, img.data)
      args.push('-i', f)
    }
    // NO --ephemeral: the session rollout must persist for image extraction
    // '--' ends option parsing: -i is variadic and would otherwise swallow the prompt
    args.push('--', renderPrompt(aspect, prompt, Math.min(parsed.images.length - 1, 5)))
    const rp = runCodex(args, RENDER_TIMEOUT_MS)
    let cancelled = false, buffer = null, failed = null, checkedSize = -1
    current.kill = () => { cancelled = true; rp.kill() }
    // A completed image can precede CLI shutdown (or inherited pipe closure).
    // Cache the verified task file and only reread it after its size changes.
    const readResult = async () => {
      if (cancelled || buffer) return
      rollout ??= await findOwnedRollout(dir, started - 5_000)
      if (!rollout || cancelled) return
      const size = statSync(rollout.file).size
      if (size === checkedSize) return
      const result = extractRolloutImage(rollout.file)
      checkedSize = size; buffer = result.buffer; failed = result.failed
      if (buffer && !cancelled) rp.kill()
    }
    let checking = null
    const monitor = setInterval(() => {
      if (!checking) checking = readResult().catch(() => {}).finally(() => { checking = null })
    }, 2_000)
    let r
    try { r = await rp } finally { clearInterval(monitor); await checking }
    if (cancelled) {
      return send(res, { ok: false, code: 'cancelled', error: 'render cancelled' })
    }
    // Recover a finished image even if the CLI subsequently exits with an error.
    await readResult()
    if (cancelled) return send(res, { ok: false, code: 'cancelled', error: 'render cancelled' })
    if (!buffer && r.timedOut) {
      return send(res, { ok: false, code: 'error', error: `渲染超时 render timed out (${RENDER_TIMEOUT_MS / 1000} s)：等待期间未取得完整图片，请检查网络或稍后重试。` })
    }
    if (!buffer && (r.error || r.code !== 0)) {
      const tail = (r.stderr || '').trim().slice(-300) || r.error || `codex exited with code ${r.code}`
      return send(res, { ok: false, code: 'error', error: tail })
    }
    if (!rollout) {
      return send(res, { ok: false, code: 'error', error: 'codex session rollout not found' })
    }
    if (!buffer) {
      let detail = ''
      try { detail = readFileSync(messageFile, 'utf8').trim().slice(0, 1200) } catch { /* CLI may not produce a final message. */ }
      return send(res, {
        ok: false,
        code: 'error',
        error: failed ? `image generation ${failed}${detail ? `：${detail}` : ''}`
          : `Codex 未返回可读取的图片 (no image in codex output)。${detail ? `Codex 返回：${detail}` : '本次任务没有可用的图片结果，请检查图片生成功能是否可用后重试。'}`,
      })
    }
    send(res, {
      ok: true,
      image: `data:image/png;base64,${buffer.toString('base64')}`,
      durationMs: Date.now() - started,
      model: MODEL_LABEL,
      codexModel: CODEX_MODEL,
      aspect,
    })
  } finally {
    // Also clean owned artifacts after cancellation/failure. An unverified banner
    // must never authorize deleting generated_images/<sid> or another rollout.
    try {
      if (dir) rollout ??= await findOwnedRollout(dir, started - 5_000)
      if (rollout) {
        rmSync(rollout.file, { force: true })
        rmSync(join(CODEX_HOME, 'generated_images', rollout.sid), { recursive: true, force: true })
      }
    } catch {
      // Cleanup is best effort; always release the slot below.
    } finally {
      if (codexCurrent === current) codexCurrent = null
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  }
}

async function handleWanRecovery(req, res, wan) {
  let recoveryId, cached
  try {
    recoveryId = JSON.parse(await readBody(req))?.recoveryId
    if (typeof recoveryId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(recoveryId)) throw new Error('invalid id')
    const file = join(wan.resultsDir, `${recoveryId}.json`)
    if (statSync(file).size > 1024 * 1024) throw new Error('invalid cache')
    cached = JSON.parse(readFileSync(file, 'utf8'))
    if (cached.model !== WAN_MODEL || !cached.result || typeof cached.result !== 'object' || Array.isArray(cached.result) || !Object.hasOwn(ASPECT_WORDS, cached.aspect)) throw new Error('invalid result')
  } catch { return send(res, { ok: false, code: 'error', error: '未找到本次百炼结果记录；没有重新生成图片' }, 400) }
  return handleWanRender(res, [], '', cached.aspect, wan, { id: recoveryId, result: cached.result })
}

async function handleWanRender(res, images, prompt, aspect, wan, recovery) {
  if (codexCurrent) return busyResponse(res)
  if (!wan.apiKey) return send(res, { ok: false, code: 'auth', error: '请在 .env.local 中填写北京地域的 DASHSCOPE_API_KEY，然后重启 npm run dev' })
  if (res.destroyed) return
  const controller = new AbortController()
  let cancelled = false, timedOut = false
  const current = { kind: 'render', startedAt: Date.now(), kill: () => { cancelled = true; controller.abort() } }
  codexCurrent = current
  const disconnected = () => { if (!res.writableEnded) current.kill() }
  res.on('close', disconnected)
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, RENDER_TIMEOUT_MS)
  const recoveryId = recovery?.id ?? randomUUID()
  let saved = !!recovery
  const saveResult = (result) => {
    try {
      const json = JSON.stringify({ model: WAN_MODEL, aspect, savedAt: Date.now(), result },
        (_key, value) => typeof value === 'string' ? value.replaceAll(wan.apiKey, '[redacted]') : value)
      if (json.length > 1024 * 1024) return
      mkdirSync(wan.resultsDir, { recursive: true })
      writeFileSync(join(wan.resultsDir, `${recoveryId}.json`), json)
      saved = true
    } catch { /* A cache failure must not discard an otherwise downloadable image. */ }
  }
  try {
    const image = recovery
      ? await downloadWanResult(recovery.result, wan.apiKey, controller.signal, saveResult)
      : await renderWan(images, prompt, wan.apiKey, controller.signal, saveResult)
    if (!cancelled && !timedOut) return send(res, { ok: true, image, durationMs: Date.now() - current.startedAt, model: WAN_MODEL, aspect })
  } catch (error) {
    if (!cancelled && !timedOut) return send(res, { ok: false, code: error.code ?? 'error', error: error.message,
      ...(saved ? { recoveryId } : {}) })
  } finally {
    clearTimeout(timer); res.off('close', disconnected)
    if (codexCurrent === current) codexCurrent = null
  }
  send(res, { ok: false, code: cancelled ? 'cancelled' : 'error', ...(saved ? { recoveryId } : {}), error: cancelled
    ? '已停止等待百炼结果；云端任务可能继续生成并计费'
    : saved ? '百炼等待超时（600 秒），可重新获取本次结果；请勿重复生成'
      : '百炼等待超时（600 秒），尚未取得任务记录；云端可能仍在处理，请勿重复生成' })
}

async function handleStatus(res, deepseek, wan) {
  send(res, {
    ok: true,
    codex: await codexAvailability(),
    deepseek: { available: !!deepseek.apiKey, model: deepseek.model },
    wan: { available: !!wan.apiKey, model: WAN_MODEL },
    busy: !!codexCurrent,
    busySince: codexCurrent?.startedAt ?? null,
    busyKind: codexCurrent?.kind ?? null,
    model: MODEL_LABEL,
    codexModel: CODEX_MODEL,
    planCodexModel: PLAN_CODEX_MODEL,
  })
}

/** Vite plugin: mounts the API on the dev server. */
export function aiApi({ deepseekApiKey = process.env.DEEPSEEK_API_KEY, deepseekModel = process.env.DEEPSEEK_MODEL,
  wanApiKey = process.env.DASHSCOPE_API_KEY, wanResultsDir = join(process.cwd(), '.local', 'wan-results') } = {}) {
  const deepseek = { apiKey: deepseekApiKey?.trim(), model: deepseekModel?.trim() || 'deepseek-flash' }
  const wan = { apiKey: wanApiKey?.trim(), resultsDir: wanResultsDir }
  return {
    name: 'home3d-ai-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0]
        let task
        if (url === '/api/ai/status' && req.method === 'GET') task = handleStatus(res, deepseek, wan)
        else if (url === '/api/ai/understand' && req.method === 'POST') task = handleUnderstand(req, res, deepseek)
        else if (url === '/api/ai/render' && req.method === 'POST') task = handleRender(req, res, wan)
        else if (url === '/api/ai/render/recover' && req.method === 'POST') task = handleWanRecovery(req, res, wan)
        else if (url === '/api/ai/understand/cancel' && req.method === 'POST') {
          return void handleCancel('understand', res)
        } else if (url === '/api/ai/render/cancel' && req.method === 'POST') {
          return void handleCancel('render', res)
        } else return next()
        task.catch((error) => {
          if (!res.destroyed && !res.headersSent) send(res, { ok: false, code: 'error', error: error.message })
        })
      })
    },
  }
}
