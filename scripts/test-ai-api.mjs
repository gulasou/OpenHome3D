/** Offline API regression: a fake codex CLI, temporary sessions, no credentials or AI calls. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const root = mkdtempSync(join(tmpdir(), 'home3d-ai-test-'))
const testHome = join(root, 'codex')
const mockBin = join(root, process.platform === 'win32' ? 'codex-mock.mjs' : 'codex-mock')
writeFileSync(mockBin, `#!${process.execPath}\n${readFileSync(new URL('./fixtures/ai-mock-codex.mjs', import.meta.url), 'utf8')}`)
chmodSync(mockBin, 0o755)
// These overrides exist only in this test process and its mock children.
process.env.HOME3D_CODEX_BIN = mockBin
process.env.CODEX_HOME = testHome
process.env.HOME3D_AI_MOCK = root
process.env.DEEPSEEK_API_KEY = ''
process.env.DASHSCOPE_API_KEY = ''

const { aiApi } = await import('./ai-api.mjs')
let middleware
aiApi().configureServer({ middlewares: { use(handler) { middleware = handler } } })
const server = createServer((req, res) => middleware(req, res, () => { res.writeHead(404); res.end() }))
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = `http://127.0.0.1:${server.address().port}/api/ai`
const image = 'data:image/png;base64,iVBORw0KGgo='
const input = { image, prompt: 'Repaint this room', aspect: '3:2' }
const ownSid = '11111111-1111-1111-1111-111111111111'
const otherSid = '22222222-2222-2222-2222-222222222222'
const sessions = join(testHome, 'sessions', '2026', '09', '05')
const ownRollout = join(sessions, `rollout-mock-${ownSid}.jsonl`)
const otherRollout = join(sessions, `rollout-unrelated-${otherSid}.jsonl`)
const scratch = (sid) => join(testHome, 'generated_images', sid)
const events = () => readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)

function configure(config = {}) {
  writeFileSync(join(root, 'config.json'), JSON.stringify(config))
  writeFileSync(join(root, 'events.jsonl'), '')
}

async function request(path, body = input) {
  const response = await fetch(`${base}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: response.status, ...await response.json() }
}

async function waitFor(predicate, description) {
  const deadline = Date.now() + 5_000
  while (!predicate()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${description}`)
    await delay(20)
  }
}

async function assertClean() {
  // The response can arrive just before the finally block releases the slot.
  for (let attempt = 0; attempt < 100; attempt++) {
    const status = await fetch(`${base}/status`).then((response) => response.json())
    if (!status.busy) break
    assert.ok(attempt < 99, 'slot was not released')
    await delay(20)
  }
  assert.equal(existsSync(ownRollout), false)
  assert.equal(existsSync(scratch(ownSid)), false)
  for (const event of events().filter((event) => event.type === 'exec')) assert.equal(existsSync(event.cwd), false)
}

function assertUnrelatedPreserved() {
  assert.equal(readFileSync(otherRollout, 'utf8'), unrelatedContents)
  assert.equal(readFileSync(join(scratch(otherSid), 'keep.txt'), 'utf8'), 'unrelated scratch')
}

const unrelatedContents = JSON.stringify({ type: 'session_meta', payload: { id: otherSid, cwd: '/another/project' } }) + '\n' + JSON.stringify({ type: 'event_msg', payload: { type: 'image_generation_end', status: 'completed', result: Buffer.alloc(100, 2).toString('base64') } })
let checks = 0
try {
  mkdirSync(sessions, { recursive: true })
  mkdirSync(scratch(otherSid), { recursive: true })
  writeFileSync(otherRollout, unrelatedContents)
  writeFileSync(join(scratch(otherSid), 'keep.txt'), 'unrelated scratch')
  // A different task's rollout is newer than ours, reproducing the old fallback bug.
  utimesSync(otherRollout, new Date(), new Date(Date.now() + 60_000))

  configure({ version: '0.144.5' })
  const outdated = await fetch(`${base}/status`).then(response => response.json())
  assert.equal(outdated.codex.available, false)
  assert.match(outdated.codex.reason, /0\.153\.1/)
  for (const path of ['understand', 'render']) {
    const rejected = await request(path)
    assert.equal(rejected.ok, false)
    assert.match(rejected.error, /npm i -g @openai\/codex@latest/)
  }
  assert.ok(events().every(event => event.type === 'version'), 'old CLI must not log in or exec')
  checks++

  configure({ version: '0.153.1' })
  const status = await fetch(`${base}/status`).then(response => response.json())
  assert.equal(status.codex.available, true)
  assert.equal(status.codexModel, 'gpt-6-astra')
  assert.equal(status.planCodexModel, 'gpt-6.2-astra')
  assert.equal(status.model, 'GPT-6 Astra · image_gen')
  checks++
  configure()
  for (const body of [null, [], 42, 'text', {}, { image: 'not an image' }]) {
    const result = await request('understand', body)
    assert.equal(result.status, 400)
    assert.equal(result.ok, false)
    checks++
  }
  assert.equal(events().length, 0, 'invalid input must not invoke codex')

  configure({ loginBarrier: 2, execDelay: 200 })
  const concurrent = await Promise.all([request('render'), request('understand')])
  assert.equal(concurrent.filter((result) => result.ok).length, 1)
  assert.equal(concurrent.filter((result) => result.code === 'busy').length, 1)
  assert.equal(events().filter((event) => event.type === 'exec').length, 1)
  await assertClean()
  assertUnrelatedPreserved()
  checks++

  for (const mode of ['modern', 'modern-paginated', 'legacy', 'no-banner', 'wrong-banner']) {
    configure({ mode })
    const result = await request('render')
    assert.equal(result.ok, true, mode)
    assert.equal(result.aspect, '3:2')
    assert.equal(result.codexModel, 'gpt-6-astra')
    const args = events().find(event => event.type === 'exec').args
    assert.equal(args[args.indexOf('--model') + 1], 'gpt-6-astra')
    assert.ok(args.includes('model_reasoning_effort="high"'))
    assert.equal(args[args.indexOf('-s') + 1], 'workspace-write')
    assert.ok(!args.includes('--ephemeral'))
    assert.ok(args[args.indexOf('--') + 1].includes('Use the image_gen tool exactly once'))
    assert.ok(result.image.startsWith('data:image/png;base64,iVBORw0KGgo'))
    await assertClean()
    assertUnrelatedPreserved()
    checks++
  }

  configure()
  const panorama = await request('render', { ...input, aspect: '2:1' })
  assert.equal(panorama.ok, true)
  assert.equal(panorama.aspect, '2:1')
  assert.match(events().find(event => event.type === 'exec').args.at(-1), /2:1 equirectangular 360° × 180° panorama/)
  assert.equal((await request('render', { ...input, provider: 'wan', aspect: '2:1' })).status, 400)
  await assertClean()
  checks++

  for (const mode of ['no-owned', 'failed', 'modern-paginated-failed']) {
    configure({ mode })
    const result = await request('render')
    assert.equal(result.ok, false)
    assert.equal(result.code, 'error')
    if (mode === 'modern-paginated-failed') assert.equal(result.error, 'image generation failed')
    await assertClean()
    assertUnrelatedPreserved()
    checks++
  }

  for (const mode of ['image-hang', 'partial-image-hang', 'image-exit-error']) {
    configure({ mode })
    const started = Date.now(), result = await request('render')
    assert.equal(result.ok, true, 'completed image survives stuck or failed CLI cleanup')
    assert.ok(Date.now() - started < 15_000, 'return image without waiting for CLI timeout')
    if (mode === 'partial-image-hang') assert.ok(Date.now() - started >= 2_500, 'partial image is not returned')
    assert.ok(result.image.startsWith('data:image/png;base64,iVBORw0KGgo'))
    await assertClean()
    assertUnrelatedPreserved()
    checks++
  }

  configure({ mode: 'image-hang' })
  const cancelReadyImage = request('render')
  await waitFor(() => events().some(event => event.type === 'ready'), 'completed image before cancellation')
  assert.equal((await request('render/cancel', {})).cancelled, true)
  assert.equal((await cancelReadyImage).code, 'cancelled', 'explicit cancellation wins over available image')
  await assertClean()
  assertUnrelatedPreserved()
  checks++

  // A successful CLI exit can contain only a text explanation, not an image.
  for (const mode of ['no-image', 'no-image-detail']) {
    configure({ mode })
    const result = await request('render')
    assert.equal(result.ok, false)
    assert.equal(result.code, 'error')
    assert.match(result.error, /Codex 未返回可读取的图片/)
    if (mode === 'no-image-detail') assert.match(result.error, /tool is unavailable for this session/)
    await assertClean()
    assertUnrelatedPreserved()
    checks++
  }

  configure({ mode: 'hang' })
  const pending = request('render')
  await waitFor(() => events().some((event) => event.type === 'ready'), 'render subprocess')
  assert.equal((await request('understand/cancel', {})).cancelled, false)
  assert.equal((await request('render/cancel', {})).cancelled, true)
  assert.equal((await pending).code, 'cancelled')
  await assertClean()
  assertUnrelatedPreserved()
  checks++

  configure()
  const understood = await request('understand')
  assert.equal(understood.ok, true)
  assert.equal(understood.plan.rooms[0].name, 'Living')
  assert.equal(understood.codexModel, 'gpt-6.2-astra')
  const understandArgs = events().find(event => event.type === 'exec').args
  assert.equal(understandArgs[understandArgs.indexOf('--model') + 1], 'gpt-6.2-astra')
  assert.ok(understandArgs.includes('model_reasoning_effort="medium"'))
  assert.equal(understandArgs[understandArgs.indexOf('-s') + 1], 'read-only')
  assert.ok(understandArgs.includes('--ephemeral') && understandArgs.includes('--output-schema'))
  await assertClean()
  checks++

  // A cached successful status must never bypass a fresh task's compatibility check.
  configure({ version: '0.153.0' })
  assert.equal((await request('render')).ok, false)
  assert.ok(events().every(event => event.type === 'version'))
  checks++

  configure({ loginExit: 1 })
  assert.equal((await request('render')).code, 'auth')
  assert.equal(events().filter((event) => event.type === 'exec').length, 0)
  checks++

  // DeepSeek uses an offline HTTP stub; it must never depend on Codex login or expose its key.
  const deepseekInput = { image, provider: 'deepseek' }
  const missingKey = await request('understand', deepseekInput)
  assert.equal(missingKey.code, 'auth'); assert.match(missingKey.error, /DEEPSEEK_API_KEY/)
  checks++
  const key = 'offline-deepseek-test-key'
  aiApi({ deepseekApiKey: key }).configureServer({ middlewares: { use(handler) { middleware = handler } } })
  const nativeFetch = globalThis.fetch, nativeTimer = globalThis.setTimeout
  const { DEEPSEEK_PLAN_EXAMPLE } = await import('./plan-schema.mjs')
  const plan = JSON.parse(readFileSync(new URL('./fixtures/plan-precision.json', import.meta.url), 'utf8'))
  plan.spaces.forEach(space => { space.stairConnection = 'unknown'; space.stairFlights = [] })
  const evidence = { ...plan, openings: plan.openings.map(({ offset, width, ...opening }) => {
    const wall = plan.walls.find(w => w.id === opening.wallId)
    const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1])
    return { ...opening, jambs: [offset - width / 2, offset + width / 2].map(at => [
      wall.start[0] + (wall.end[0] - wall.start[0]) * at / length,
      wall.start[1] + (wall.end[1] - wall.start[1]) * at / length,
    ]) }
  }) }
  let mode = 'success', calls = 0, sent, expectedImage = image
  globalThis.fetch = async (url, options) => {
    if (url !== 'https://api.deepseek.com/chat/completions') return nativeFetch(url, options)
    calls++; sent = JSON.parse(options.body)
    assert.equal(options.headers.Authorization, `Bearer ${key}`)
    assert.equal(sent.model, 'deepseek-flash')
    assert.equal(sent.max_tokens, 80000, 'dense floor plans need room for reasoning and complete JSON')
    assert.deepEqual(sent.thinking, { type: 'enabled' })
    assert.equal(sent.reasoning_effort, 'low', 'do not inherit the high-effort default')
    assert.equal(sent.messages[1].content[1].image_url.url, expectedImage)
    assert.equal(sent.response_format.type, 'json_object')
    if (mode === 'hang') return new Promise((resolve, reject) => {
      if (options.signal.aborted) reject(options.signal.reason)
      else options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
    })
    if (mode === 'network') throw new Error(`network error including ${key}`)
    if (typeof mode === 'number') return new Response(JSON.stringify({ error: { message: key } }), { status: mode })
    const output = structuredClone(mode === 'example' ? DEEPSEEK_PLAN_EXAMPLE : evidence)
    if (mode === 'schema') output.walls[0].thickness = 'invalid'
    if (mode === 'enum') output.spaces[0].kind = 'invented'
    if (mode === 'missing') delete output.spaces[0].polygon
    if (mode === 'tuple') output.source.bounds = [1, 2]
    if (mode === 'extra') output.unexpected = true
    if (mode === 'wrong-host') output.openings[0].jambs[0][1] += 80
    if (mode === 'image-size') output.source.width = 100
    if (mode === 'no-choice') return new Response(JSON.stringify({ choices: [] }))
    let content = JSON.stringify(output)
    if (mode === 'fenced') content = `\`\`\`json\n${content}\n\`\`\``
    if (mode === 'empty') content = ''
    if (mode === 'blank') content = ' \n\t   '
    if (mode === 'reasoning-only') content = null
    if (mode === 'json') content = 'invalid'
    if (mode === 'prose') content = `Here is the plan: ${content}`
    if (mode === 'truncated') content = content.slice(0, -1)
    return new Response(JSON.stringify({ choices: [{ finish_reason: mode === 'length' ? 'length' : 'stop',
      message: { content, reasoning_content: JSON.stringify(output) } }] }))
  }
  try {
    configure({ loginExit: 1 })
    const deepseekStatus = await fetch(`${base}/status`).then(r => r.json())
    assert.equal(deepseekStatus.deepseek.available, true)
    assert.ok(!JSON.stringify(deepseekStatus).includes(key))
    const recognized = await request('understand', deepseekInput)
    assert.equal(recognized.ok, true); assert.equal(recognized.engine, 'deepseek')
    assert.deepEqual(recognized.plan, plan); assert.ok(!JSON.stringify(recognized).includes(key))
    assert.equal(events().filter(event => event.type === 'exec').length, 0)
    assert.ok(sent.messages[0].content.includes(`EXAMPLE JSON OUTPUT`))
    assert.ok(sent.messages[0].content.includes(JSON.stringify(DEEPSEEK_PLAN_EXAMPLE)))
    checks++
    mode = 'example'
    const exampleResult = await request('understand', deepseekInput)
    assert.equal(exampleResult.ok, true, 'the prompt example must pass the real schema and opening checks')
    assert.equal(exampleResult.plan.openings[0].width, 100)
    checks++
    mode = 'fenced'
    const beforeFenced = calls
    assert.deepEqual((await request('understand', deepseekInput)).plan, plan, 'a complete fenced JSON object is safe to parse')
    assert.equal(calls, beforeFenced + 1)
    checks++
    for (mode of ['empty', 'blank', 'reasoning-only', 'no-choice', 'json', 'prose', 'truncated']) {
      const beforeInvalid = calls
      const invalid = await request('understand', deepseekInput)
      assert.equal(invalid.ok, false)
      assert.match(invalid.error, ['empty', 'blank', 'reasoning-only'].includes(mode) ? /空白/ : mode === 'no-choice' ? /响应不完整/ : /JSON 格式/)
      assert.equal(calls, beforeInvalid + 1, 'never retry a paid recognition automatically or parse reasoning_content')
      checks++
    }
    mode = 'success'
    const beforeDetails = calls
    const detailInput = { ...deepseekInput, details: [{ image, rect: [20, 40, 100, 80] }], notes: '外凸空间是可走入阳台，通道口没有门扇。' }
    assert.equal((await request('understand', detailInput)).ok, true)
    assert.equal(calls, beforeDetails + 1, 'detail images share one recognition request')
    assert.match(sent.messages[1].content[2].text, /\[20,40,100,80\]/)
    assert.equal(sent.messages[1].content[3].image_url.url, image)
    assert.ok(sent.messages[1].content.some(part => part.text?.includes(detailInput.notes)))
    assert.ok(sent.messages[0].content.includes('jambs'))
    checks++
    for (const patch of [{ notes: 42 }, { notes: 'a'.repeat(1201) }, { details: {} },
      { details: Array(5).fill({ image, rect: [0, 0, 1, 1] }) }, { details: [{ image: 'bad', rect: [0, 0, 1, 1] }] },
      { details: [{ image, rect: [0, 0, 0, 10] }] }, { details: [{ image, rect: [-1, 0, 1, 1] }] }]) {
      const before = calls
      assert.equal((await request('understand', { ...deepseekInput, ...patch })).status, 400)
      assert.equal(calls, before); checks++
    }
    const header = Buffer.alloc(24); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(header)
    header.writeUInt32BE(1200, 16); header.writeUInt32BE(900, 20)
    expectedImage = `data:image/png;base64,${header.toString('base64')}`
    assert.equal((await request('understand', { ...deepseekInput, image: expectedImage })).ok, true)
    assert.match(sent.messages[1].content[0].text, /width=1200, height=900/)
    mode = 'image-size'
    assert.match((await request('understand', { ...deepseekInput, image: expectedImage })).error, /坐标基准/)
    const beforeOutside = calls
    assert.equal((await request('understand', { ...deepseekInput, image: expectedImage, details: [{ image, rect: [1100, 0, 200, 200] }] })).status, 400)
    assert.equal(calls, beforeOutside); checks++
    expectedImage = image; mode = 'success'
    const beforeUnknown = calls
    assert.equal((await request('understand', { image, provider: 'unknown' })).status, 400)
    assert.equal(calls, beforeUnknown); checks++
    for (mode of ['schema', 'enum', 'missing', 'tuple', 'extra', 'wrong-host', 'empty', 'json', 'length', 'network', 400, 401, 402, 403, 429, 500]) {
      const beforeFailure = calls
      const failed = await request('understand', deepseekInput)
      assert.equal(failed.ok, false, String(mode)); assert.ok(!failed.error.includes(key))
      assert.equal(failed.code, [401, 403].includes(mode) ? 'auth' : 'error')
      assert.equal(calls, beforeFailure + 1, 'failure must not trigger another paid request')
      checks++
    }
    mode = 'hang'
    const beforeHang = calls, pending = request('understand', deepseekInput)
    await waitFor(() => calls > beforeHang, 'DeepSeek HTTP request')
    assert.equal((await request('understand', deepseekInput)).code, 'busy')
    assert.equal((await request('render')).code, 'busy')
    assert.equal((await request('render/cancel', {})).cancelled, false)
    assert.equal((await request('understand/cancel', {})).cancelled, true)
    assert.equal((await pending).code, 'cancelled'); checks++
    // Move only the recognition timeout forward; no real ten-minute wait.
    globalThis.setTimeout = (callback, ms, ...args) => nativeTimer(callback, ms === 600_000 ? 10 : ms, ...args)
    const timed = await request('understand', deepseekInput)
    assert.equal(timed.ok, false); assert.match(timed.error, /超时/); checks++
    globalThis.setTimeout = nativeTimer
    const disconnected = new AbortController(), beforeDisconnect = calls
    const abandoned = fetch(`${base}/understand`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(deepseekInput), signal: disconnected.signal }).catch(() => null)
    await waitFor(() => calls > beforeDisconnect, 'disconnect test request'); disconnected.abort(); await abandoned
    await assertClean(); checks++
    mode = 'success'
    assert.equal((await request('understand', deepseekInput)).ok, true, 'slot is reusable after cancellation/timeout/failure')
    checks++
  } finally { globalThis.fetch = nativeFetch; globalThis.setTimeout = nativeTimer }

  const wanInput = { ...input, provider: 'wan', images: ['data:image/jpeg;base64,YQ=='] }
  const { wanImageUrl } = await import('./wan.mjs')
  for (const address of [
    'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/image.png',
    'https://other-result-bucket.oss-cn-beijing.aliyuncs.com/image.png',
    'https://result-internal-bucket.oss-cn-beijing.aliyuncs.com/image.png',
    'https://result-bucket.cn-beijing.oss.aliyuncs.com/image.png',
    'https://result-bucket.oss-accelerate.aliyuncs.com/image.png',
    'http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/image.png?Signature=a%2Fb%2Bc%3D&Expires=123',
  ]) {
    const normalized = wanImageUrl(address)
    assert.ok(normalized.startsWith('https://'))
    assert.equal(new URL(normalized).search, new URL(address).search, 'signed query must remain intact')
    checks++
  }
  for (const address of ['https://127.0.0.1/private', 'http://localhost/image.png',
    'https://result-bucket.oss-cn-beijing-internal.aliyuncs.com/image.png',
    'https://result-bucket.oss-internal.aliyuncs.com/image.png',
    'https://result-bucket.oss-cn-beijing.aliyuncs.com.evil.example/image.png',
    'https://user:password@result-bucket.oss-cn-beijing.aliyuncs.com/image.png',
    'https://result-bucket.oss-cn-beijing.aliyuncs.com:8443/image.png',
    'file:///tmp/image.png', 'data:image/png;base64,YQ==']) {
    assert.throws(() => wanImageUrl(address), /图片/); checks++
  }
  assert.equal((await request('render', wanInput)).code, 'auth'); checks++
  const wanResultsDir = join(root, 'wan-results')
  aiApi({ wanApiKey: key, wanResultsDir }).configureServer({ middlewares: { use(handler) { middleware = handler } } })
  const endpoint = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
  const imageUrl = 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/offline.png?test=1'
  const png = Buffer.alloc(32); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png)
  png.writeUInt32BE(1024, 16); png.writeUInt32BE(1024, 20)
  let wanMode = 'success', generations = 0, downloads = 0, queries = 0
  const wanTask = '88888888-8888-8888-8888-888888888888'
  globalThis.fetch = async (url, options) => {
    if (url === endpoint) {
      generations++
      assert.equal(options.headers.Authorization, `Bearer ${key}`)
      const body = JSON.parse(options.body)
      assert.equal(body.model, 'wan2.7-image-pro')
      assert.deepEqual(body.parameters, { size: '2K', n: 1, watermark: false })
      const content = body.input.messages[0].content
      assert.equal(content[0].image, wanInput.images[0]); assert.equal(content[1].image, image)
      assert.match(content[2].text, /Edit the LAST image/)
      if (wanMode === 'hang') return new Promise((resolve, reject) => {
        if (options.signal.aborted) reject(options.signal.reason)
        else options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
      })
      if (wanMode === 'network') throw new Error(key)
      if (typeof wanMode === 'number') return new Response(JSON.stringify({ message: key }), { status: wanMode })
      if (wanMode === 'invalid-json') return new Response('not JSON')
      if (wanMode === 'null-json') return new Response('null')
      if (wanMode === 'business-error') return new Response(JSON.stringify({ code: 'Failed', message: key }))
      if (wanMode.startsWith?.('async-')) return new Response(JSON.stringify({ output: { task_id: wanTask, task_status: 'PENDING' } }))
      const outputUrl = wanMode === 'unsafe-url' ? 'https://127.0.0.1/private'
        : wanMode === 'http-result' ? imageUrl.replace('https:', 'http:') : imageUrl
      if (wanMode === 'legacy-result') return new Response(JSON.stringify({ output: { results: [{ url: outputUrl }] } }))
      if (wanMode === 'second-choice') return new Response(JSON.stringify({ output: { choices: [
        { message: { content: [{ text: 'done' }] } }, { message: { content: [{ image: outputUrl }] } },
      ] } }))
      return new Response(JSON.stringify({ output: { choices: [{ message: { content: wanMode === 'no-image' ? [] : [{ type: 'image', image: outputUrl }] } }] } }))
    }
    if (url === `https://dashscope.aliyuncs.com/api/v1/tasks/${wanTask}`) {
      queries++
      assert.equal(options.method, 'GET'); assert.equal(options.headers.Authorization, `Bearer ${key}`)
      if (wanMode === 'async-hang') return new Promise((resolve, reject) => {
        if (options.signal.aborted) reject(options.signal.reason)
        else options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
      })
      if (wanMode === 'async-failed') return new Response(JSON.stringify({ output: { task_id: wanTask, task_status: 'FAILED', message: key } }))
      if (wanMode === 'async-invalid') return new Response(JSON.stringify({ output: {} }))
      return new Response(JSON.stringify({ output: { task_id: wanTask, task_status: 'SUCCEEDED', choices: [
        { message: { content: [{ text: 'rendered' }] } }, { message: { content: [{ image: imageUrl }] } },
      ] } }))
    }
    if (url === imageUrl) {
      downloads++
      assert.equal(options.headers, undefined, 'signed image downloads must never receive the API key')
      assert.equal(options.redirect, 'error')
      if (wanMode === 'download-fail') return new Response('failed', { status: 503 })
      if (wanMode === 'large-result') return new Response('x', { headers: { 'content-length': String(33 * 1024 * 1024) } })
      if (wanMode === 'invalid-png') return new Response('not an image')
      return new Response(png)
    }
    return nativeFetch(url, options)
  }
  try {
    configure({ loginExit: 1 })
    const status = await fetch(`${base}/status`).then(r => r.json())
    assert.equal(status.wan.available, true); assert.equal(status.wan.model, 'wan2.7-image-pro')
    assert.ok(!JSON.stringify(status).includes(key)); checks++
    const rendered = await request('render', wanInput)
    assert.equal(rendered.ok, true); assert.equal(rendered.model, 'wan2.7-image-pro')
    assert.equal(rendered.image, `data:image/png;base64,${png.toString('base64')}`)
    assert.equal(rendered.aspect, '3:2'); assert.equal(downloads, 1)
    assert.equal(events().filter(e => e.type === 'exec').length, 0, 'Wan does not require Codex'); checks++
    wanMode = 'http-result'
    assert.equal((await request('render', wanInput)).ok, true, 'plain HTTP OSS result is downloaded securely over HTTPS')
    assert.equal(downloads, 2); checks++
    wanMode = 'async-success'
    const beforeAsync = generations
    assert.equal((await request('render', wanInput)).ok, true)
    assert.equal(generations, beforeAsync + 1); assert.equal(queries, 1); checks++
    for (wanMode of ['legacy-result', 'second-choice']) {
      assert.equal((await request('render', wanInput)).ok, true); checks++
    }
    for (wanMode of ['async-failed', 'async-invalid']) {
      const failed = await request('render', wanInput)
      assert.equal(failed.ok, false); assert.ok(!failed.error.includes(key)); checks++
    }
    wanMode = 'download-fail'
    const failedDownload = await request('render', wanInput)
    assert.ok(failedDownload.recoveryId)
    const cached = readFileSync(join(wanResultsDir, `${failedDownload.recoveryId}.json`), 'utf8')
    assert.equal(JSON.parse(cached).result.output.choices[0].message.content[0].image, imageUrl)
    assert.ok(!cached.includes(key))
    const beforeRecovery = generations
    // Simulate a restarted middleware: recovery is from disk, not an in-memory response.
    aiApi({ wanApiKey: key, wanResultsDir }).configureServer({ middlewares: { use(handler) { middleware = handler } } })
    wanMode = 'success'
    const recovered = await request('render/recover', { recoveryId: failedDownload.recoveryId })
    assert.equal(recovered.ok, true); assert.equal(recovered.aspect, wanInput.aspect)
    assert.equal(generations, beforeRecovery, 'recovery must never send another generation POST'); checks++
    for (const recoveryId of ['../secrets', '', '99999999-9999-9999-9999-999999999999']) {
      assert.equal((await request('render/recover', { recoveryId })).status, 400)
      assert.equal(generations, beforeRecovery); checks++
    }
    wanMode = 'async-hang'
    const beforeQuery = queries, taskPending = request('render', wanInput)
    await waitFor(() => queries > beforeQuery, 'Wan task polling')
    assert.equal((await request('render/cancel', {})).cancelled, true)
    const interrupted = await taskPending
    assert.equal(interrupted.code, 'cancelled'); assert.ok(interrupted.recoveryId)
    wanMode = 'async-success'
    const beforeResume = generations
    assert.equal((await request('render/recover', { recoveryId: interrupted.recoveryId })).ok, true)
    assert.equal(generations, beforeResume, 'unfinished task recovery only queries the original task'); checks++
    for (const patch of [{ provider: 'unknown' }, { prompt: 'x'.repeat(5001) }, { images: Array(9).fill(image) }]) {
      const before = generations
      assert.equal((await request('render', { ...wanInput, ...patch })).ok, false)
      assert.equal(generations, before); checks++
    }
    for (wanMode of [400, 401, 402, 403, 429, 500, 'network', 'invalid-json', 'null-json', 'business-error', 'unsafe-url', 'no-image', 'download-fail', 'large-result', 'invalid-png']) {
      const before = generations
      const failed = await request('render', wanInput)
      assert.equal(failed.ok, false, String(wanMode)); assert.ok(!failed.error.includes(key))
      assert.equal(generations, before + 1, 'failures must not silently charge for another generation'); checks++
    }
    wanMode = 'hang'
    const before = generations, pending = request('render', wanInput)
    await waitFor(() => generations > before, 'Wan request')
    assert.equal((await request('understand')).code, 'busy')
    assert.equal((await request('render', wanInput)).code, 'busy')
    assert.equal((await request('render/cancel', {})).cancelled, true)
    assert.equal((await pending).code, 'cancelled'); checks++
    globalThis.setTimeout = (callback, ms, ...args) => nativeTimer(callback, ms === 600_000 ? 10 : ms, ...args)
    assert.match((await request('render', wanInput)).error, /超时/); checks++
    globalThis.setTimeout = nativeTimer
    const abort = new AbortController(), beforeAbort = generations
    const disconnect = fetch(`${base}/render`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(wanInput), signal: abort.signal }).catch(() => null)
    await waitFor(() => generations > beforeAbort, 'Wan disconnect request'); abort.abort(); await disconnect
    await assertClean(); checks++
    wanMode = 'success'
    assert.equal((await request('render', wanInput)).ok, true, 'Wan slot recovers after all errors'); checks++
    for (const file of readdirSync(wanResultsDir)) assert.ok(!readFileSync(join(wanResultsDir, file), 'utf8').includes(key), 'cached JSON must redact credentials even when echoed by upstream')
  } finally { globalThis.fetch = nativeFetch; globalThis.setTimeout = nativeTimer }
  console.log(`AI API: ${checks} offline checks passed (no real AI calls).`)
} finally {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  rmSync(root, { recursive: true, force: true })
}
