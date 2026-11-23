/**
 * Client helpers for the local AI API (see scripts/ai-api.mjs).
 * Recognition supports Codex and DeepSeek; credentials stay on the server.
 */
import { del, delMany, get, keys, set, setMany } from 'idb-keyval'
import type { FurnitureInstance } from '../models/registry'
import { REMOTE_AI_ENABLED } from './auth'
import { remoteStatus, runRemoteAi, cancelRemoteAi } from './remoteAiClient'
export { REMOTE_AI_ENABLED } from './auth'

export const LOCAL_AI_ENABLED = REMOTE_AI_ENABLED || import.meta.env.DEV || import.meta.env.MODE === 'desktop'

export interface AiStatus {
  ok: boolean
  codex: {
    available: boolean
    reason?: string
  }
  deepseek?: { available: boolean; model: string }
  wan?: { available: boolean; model: string; reason?: string }
  /** single-flight slot occupied (an AI task is running server-side) */
  busy?: boolean
  /** epoch ms when the running task started */
  busySince?: number | null
  /** which endpoint holds the slot */
  busyKind?: 'understand' | 'render' | null
  model: string
  codexModel?: string
}

export interface AiRenderResult {
  ok: true
  image: string // data:image/png;base64,...
  durationMs: number
  model: string
  codexModel?: string
  aspect: string
}

export interface AiRenderError {
  ok: false
  code: 'auth' | 'busy' | 'cancelled' | 'error'
  error: string
  recoveryId?: string
  /** busy only: epoch ms when the running (other) task started */
  startedAt?: number
  kind?: 'understand' | 'render'
}

export interface UnderstandResult {
  ok: true
  plan: unknown
  codexModel?: string
  engine?: 'codex' | 'deepseek'
  model?: string
  durationMs: number
}

export interface UnderstandError {
  ok: false
  code: 'auth' | 'busy' | 'cancelled' | 'error'
  error: string
  /** busy only: epoch ms when the running (other) task started */
  startedAt?: number
  kind?: 'understand' | 'render'
}

export async function aiStatus(): Promise<AiStatus | null> {
  // Static previews and Pages have no local middleware; desktop bundles do.
  if (!LOCAL_AI_ENABLED) return null
  if (REMOTE_AI_ENABLED) return remoteStatus()
  try {
    const r = await fetch('/api/ai/status', { cache: 'no-store' })
    return (await r.json()) as AiStatus
  } catch {
    return null
  }
}

export async function aiRender(opts: {
  prompt: string
  image: string
  images?: string[]
  aspect: string
  provider?: 'codex' | 'wan'
  recoveryId?: string
  signal?: AbortSignal
}): Promise<AiRenderResult | AiRenderError> {
  try {
    if (REMOTE_AI_ENABLED) {
      if (opts.recoveryId) throw new Error('请从远程任务获取渲染结果')
      return await runRemoteAi('render', { prompt: opts.prompt, image: opts.image, images: opts.images ?? [], aspect: opts.aspect, provider: opts.provider ?? 'codex' }, opts.signal) as AiRenderResult | AiRenderError
    }
    const r = await fetch(opts.recoveryId ? '/api/ai/render/recover' : '/api/ai/render', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts.recoveryId ? { recoveryId: opts.recoveryId } : {
        prompt: opts.prompt,
        image: opts.image,
        images: opts.images ?? [],
        aspect: opts.aspect,
        provider: opts.provider ?? 'codex',
      }),
      signal: opts.signal ?? null,
    })
    return (await r.json()) as AiRenderResult | AiRenderError
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, code: 'cancelled', error: 'cancelled' }
    }
    return { ok: false, code: 'error', error: String(err) }
  }
}

/**
 * Floor-plan recognition via the local API (POST /api/ai/understand).
 * `imageDataURL` should be a downscaled PNG/JPEG data URL (see
 * downscaleImageToPng). Errors follow the same HTTP-200 + {ok:false,code}
 * convention as aiRender; a client-side abort yields error 'cancelled'.
 */
export async function understandPlan(
  imageDataURL: string,
  signal?: AbortSignal,
  provider: 'codex' | 'deepseek' = 'codex',
  options: { details?: PlanDetailImage[]; notes?: string } = {},
): Promise<UnderstandResult | UnderstandError> {
  try {
    if (REMOTE_AI_ENABLED) {
      if (provider !== 'codex') throw new Error('远程首版仅提供 Codex 识图')
      return await runRemoteAi('understand', { image: imageDataURL, provider, ...options }, signal) as UnderstandResult | UnderstandError
    }
    const r = await fetch('/api/ai/understand', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: imageDataURL, provider, ...options }),
      signal: signal ?? null,
    })
    return (await r.json()) as UnderstandResult | UnderstandError
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, code: 'cancelled', error: 'cancelled' }
    }
    return { ok: false, code: 'error', error: String(err) }
  }
}

/**
 * Kill the server-side in-flight codex task (single-flight escape hatch for
 * a stuck or orphaned task). Returns true when something was cancelled.
 */
export async function cancelAiTask(kind: 'understand' | 'render'): Promise<boolean> {
  try {
    if (REMOTE_AI_ENABLED) return await cancelRemoteAi(kind)
    const r = await fetch(`/api/ai/${kind}/cancel`, { method: 'POST' })
    const j = (await r.json()) as { ok?: boolean; cancelled?: boolean }
    return !!j?.cancelled
  } catch {
    return false
  }
}

/** Pick the closest supported image_gen aspect for a viewport w×h. */
export function nearestAspect(w: number, h: number): string {
  const CHOICES: [string, number][] = [
    ['1:1', 1],
    ['3:2', 1.5],
    ['2:3', 2 / 3],
  ]
  const ratio = w / h
  let best = CHOICES[0][0]
  let bestDist = Infinity
  for (const [name, r] of CHOICES) {
    const d = Math.abs(Math.log(ratio / r))
    if (d < bestDist) {
      bestDist = d
      best = name
    }
  }
  return best
}

/** Convert any image blob (incl. webp) to a PNG data URL via canvas, downscaled to maxSide. */
export async function downscaleImageToPng(blob: Blob, maxSide = 1600): Promise<string | null> {
  try {
    const bmp = await createImageBitmap(blob)
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bmp.width * scale))
    canvas.height = Math.max(1, Math.round(bmp.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    bmp.close()
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

/** Wan requires opaque images with sides in [240, 8000] and aspect ratio in [1:8, 8:1]. */
export async function prepareWanImage(source: string): Promise<string> {
  const bitmap = await createImageBitmap(await (await fetch(source)).blob())
  try {
    const w = Math.max(bitmap.width, bitmap.height / 8), h = Math.max(bitmap.height, bitmap.width / 8)
    const scale = Math.min(8000 / Math.max(w, h), Math.max(1, 240 / Math.min(w, h)))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法准备百炼输入图片')
    context.fillStyle = 'white'; context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, (canvas.width - bitmap.width * scale) / 2, (canvas.height - bitmap.height * scale) / 2, bitmap.width * scale, bitmap.height * scale)
    return canvas.toDataURL('image/jpeg', .95)
  } finally { bitmap.close() }
}

export interface PlanDetailImage { image: string; rect: [number, number, number, number] }

/** Overlapping crops retain doorway detail when a vision service downsizes each input image. */
export async function planDetailImages(image: string): Promise<PlanDetailImage[]> {
  const bitmap = await createImageBitmap(await (await fetch(image)).blob())
  try {
    if (Math.min(bitmap.width, bitmap.height) < 400) return []
    const w = Math.ceil(bitmap.width * .62), h = Math.ceil(bitmap.height * .62)
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法准备户型局部图，请重试')
    const details: PlanDetailImage[] = []
    for (const y of [0, bitmap.height - h]) for (const x of [0, bitmap.width - w]) {
      context.fillStyle = 'white'; context.fillRect(0, 0, w, h)
      context.drawImage(bitmap, x, y, w, h, 0, 0, w, h)
      details.push({ image: canvas.toDataURL('image/jpeg', .95), rect: [x, y, w, h] })
    }
    return details
  } finally { bitmap.close() }
}

/**
 * Collect reference photos for the current furniture instances (up to `cap`),
 * as PNG data URLs. Keys: refphoto:<instanceId>:<n> and refphoto:<modelId>:<n>.
 */
export async function collectReferencePhotos(
  furniture: FurnitureInstance[],
  cap = 6,
): Promise<{ count: number; images: string[] }> {
  const all = await keys()
  const wanted = new Set<string>()
  for (const f of furniture) {
    const p1 = `refphoto:${f.id}:`
    const p2 = `refphoto:${f.modelId}:`
    for (const k of all) {
      const ks = String(k)
      if (ks.startsWith(p1) || ks.startsWith(p2)) wanted.add(ks)
    }
  }
  const images: string[] = []
  let count = 0
  for (const k of wanted) {
    const blob = await get(k)
    if (!(blob instanceof Blob)) continue
    count += 1
    if (images.length < cap) {
      const url = await downscaleImageToPng(blob, 1024)
      if (url) images.push(url)
    }
  }
  return { count, images }
}

// ---------------------------------------------------------------------------
// Render history (IndexedDB): metadata index + source/result snapshot per render.
// ---------------------------------------------------------------------------

export interface RenderMeta {
  id: string
  ts: number
  model: string
  aspect: string
  /** legacy field, no longer written */
  size?: string
  durationMs: number
  seed: string
  /** short labels of the style presets used (e.g. ["粘土", "黄昏"]) */
  presets?: string[]
}

const INDEX_KEY = 'render:index'
const RECORD_KEY = (id: string) => `render:${id}`
const HISTORY_CAP = 30

export async function historyList(): Promise<RenderMeta[]> {
  const idx = await get(INDEX_KEY)
  return Array.isArray(idx) ? (idx as RenderMeta[]) : []
}

export interface RenderRecord {
  version: 1
  image: string
  /** Missing for legacy renders: never compare those with the current project. */
  source?: string
  prompt?: string
  referenceImages?: string[]
}

export async function historyRecord(id: string): Promise<RenderRecord | null> {
  const value = await get<string | RenderRecord>(RECORD_KEY(id))
  // Existing records were plain image strings; adapt without rewriting user data.
  if (typeof value === 'string') return { version: 1, image: value }
  return value?.version === 1 && typeof value.image === 'string' ? value : null
}

export async function historyImage(id: string): Promise<string | null> {
  return (await historyRecord(id))?.image ?? null
}

export async function historyAdd(meta: RenderMeta, record: RenderRecord | string): Promise<RenderMeta[]> {
  const idx = await historyList()
  const next = [meta, ...idx.filter((m) => m.id !== meta.id)].slice(0, HISTORY_CAP)
  // Commit source/result and index together; a quota error must not leave a
  // thumbnail pointing to a record that was never saved.
  await setMany([
    [RECORD_KEY(meta.id), typeof record === 'string' ? { version: 1, image: record } : record],
    [INDEX_KEY, next],
  ])
  await delMany(idx.filter((m) => !next.some((n) => n.id === m.id)).map((m) => RECORD_KEY(m.id)))
  return next
}

export async function historyRemove(id: string): Promise<RenderMeta[]> {
  const idx = await historyList()
  const next = idx.filter((m) => m.id !== id)
  await del(RECORD_KEY(id))
  await set(INDEX_KEY, next)
  return next
}
