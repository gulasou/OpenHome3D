import { create } from 'zustand'
import { aiRender, historyAdd, type RenderMeta, type RenderRecord } from '../lib/ai'
import { useUI } from '../ui/uiStore'

interface RenderForm {
  provider: 'codex' | 'wan'
  prompt: string | null
  format: string
  framing: 'fit' | 'editor'
  presets: Record<string, string>
}

export interface RenderInput {
  provider?: 'codex' | 'wan'
  image: string
  prompt: string
  images: string[]
  aspect: string
  seed: string
  presets: string[]
}

interface AiTaskState {
  phase: 'idle' | 'preparing' | 'running' | 'saving' | 'done' | 'error'
  error: string | null
  result: { meta: RenderMeta; record: RenderRecord } | null
  recoverable: { id: string; input: RenderInput } | null
  historyRevision: number
  form: RenderForm
  updateForm: (patch: Partial<RenderForm>) => void
  setResult: (result: AiTaskState['result']) => void
  start: (prepare: () => Promise<RenderInput>, recoveryId?: string) => Promise<void>
  retryDownload: () => Promise<void>
  cancel: () => void
}

// The owner lives outside React so closing the panel neither drops a task nor
// lets a stale completion replace the result of a later task.
let owner: AbortController | null = null
let ownerProvider: 'codex' | 'wan' = 'codex'

export const useAiTask = create<AiTaskState>()((set, get) => ({
  phase: 'idle',
  error: null,
  result: null,
  recoverable: null,
  historyRevision: 0,
  form: { provider: 'codex', prompt: null, format: 'match view', framing: 'fit', presets: {} },
  updateForm: (patch) => set((s) => ({ form: { ...s.form, ...patch } })),
  setResult: (result) => set({ result }),
  retryDownload: async () => {
    const pending = get().recoverable
    if (!pending || owner) return
    get().updateForm({ provider: 'wan' })
    await get().start(async () => pending.input, pending.id)
  },
  start: async (prepare, recoveryId) => {
    if (owner) return
    const ctrl = new AbortController()
    owner = ctrl
    ownerProvider = get().form.provider
    const current = () => owner === ctrl && !ctrl.signal.aborted
    set({ phase: 'preparing', error: null })
    try {
      const input = await prepare()
      if (!current()) return
      ownerProvider = input.provider ?? 'codex'
      set({ phase: 'running', recoverable: recoveryId ? { id: recoveryId, input } : null })
      const response = await aiRender({ ...input, recoveryId, signal: ctrl.signal })
      if (!current()) return
      if (!response.ok) {
        if (response.recoveryId) set({ recoverable: { id: response.recoveryId, input } })
        if (response.code === 'cancelled') {
          set({ phase: 'idle' })
          useUI.getState().pushToast('渲染已取消 Render cancelled')
          return
        }
        throw new Error(response.code === 'busy'
          ? '另一个 AI 任务进行中，请稍候 Another AI task is running'
          : response.error)
      }
      const meta: RenderMeta = {
        id: `r${crypto.randomUUID()}`,
        ts: Date.now(),
        model: response.model,
        aspect: response.aspect,
        durationMs: response.durationMs,
        seed: input.seed,
        presets: input.presets,
      }
      const record: RenderRecord = {
        version: 1,
        image: response.image,
        source: input.image,
        prompt: input.prompt,
        referenceImages: input.images,
      }
      // Keep the finished image available even when the browser storage is full.
      set({ result: { meta, record }, phase: 'saving', recoverable: null })
      try {
        await historyAdd(meta, record)
        set((s) => ({ historyRevision: s.historyRevision + 1 }))
      } catch {
        if (current()) set({ error: '效果图已完成，但历史保存失败，请下载图片 Render ready; history could not be saved. Download the image.' })
      }
      set({ phase: 'done' })
      if (current()) useUI.getState().pushToast(`完成 Done · ${(response.durationMs / 1000).toFixed(1)} s`)
    } catch (error) {
      if (!current()) return
      const message = error instanceof Error ? error.message : String(error)
      set({ phase: 'error', error: message })
      useUI.getState().pushToast(`渲染失败 Render failed: ${message}`)
    } finally {
      if (owner === ctrl) owner = null
    }
  },
  cancel: () => {
    if (!owner || (get().phase !== 'preparing' && get().phase !== 'running')) return
    const cloudRunning = get().phase === 'running' && ownerProvider === 'wan'
    owner.abort()
    owner = null
    set({ phase: 'idle', error: null })
    useUI.getState().pushToast(cloudRunning ? '已停止等待；百炼云端可能继续生成并计费' : '已取消 Cancelled')
  },
}))
