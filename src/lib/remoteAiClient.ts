import { create } from 'zustand'
import { authStatus, remoteAiRequest } from './auth'
import type { RemoteAiKind } from './remoteAi'

export const useRemoteProgress = create<{ understand: string | null; render: string | null }>(() => ({ understand: null, render: null }))
const progress = (kind: RemoteAiKind, message: string | null) => useRemoteProgress.setState({ [kind]: message })
const active = new Map<RemoteAiKind, { id: string; userId: string }>()
const currentUser = async () => {
  const state = await authStatus()
  if (!state.available) throw new Error(state.error || '暂时无法连接账号服务，请稍后重试')
  if (!state.user || state.provider !== 'cloud') throw new Error('请先在侧栏登录并验证邮箱，再使用远程 AI')
  return state.user.id
}
export async function remoteStatus() {
  try {
    const userId = await currentUser()
    const result = await remoteAiRequest('status', { userId })
    return { ok: true as const, codex: { available: result.online && result.available, reason: result.online ? '执行端 Codex 暂不可用，请联系管理员' : 'AI 执行端离线，请稍后重试' },
      wan: { available: result.online && result.wanAvailable, model: 'wan2.7-image-pro', reason: result.online ? '执行端尚未配置百炼密钥，请联系管理员' : 'AI 执行端离线，请稍后重试' },
      model: '远程 Codex', busy: false }
  } catch (error) {
    const reason = error instanceof Error ? error.message : '远程 AI 不可用'
    return { ok: true as const, codex: { available: false, reason }, wan: { available: false, model: 'wan2.7-image-pro', reason }, model: '远程 Codex', busy: false }
  }
}
export async function cancelRemoteAi(kind: RemoteAiKind) {
  const userId = await currentUser()
  const job = active.get(kind) ?? await remoteAiRequest('active', { userId, kind })
  if (!job) return false
  return remoteAiRequest('cancel', { userId, id: job.id })
}
const cancelled = () => new DOMException('cancelled', 'AbortError')
function pause(signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve() }
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(cancelled()) }
    const timer = setTimeout(finish, 1500)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}
export async function runRemoteAi(kind: RemoteAiKind, payload: unknown, signal?: AbortSignal): Promise<unknown> {
  if (active.has(kind)) throw new Error('你的当前 AI 请求尚未结束')
  const userId = await currentUser(), id = crypto.randomUUID()
  if (active.has(kind)) throw new Error('你的当前 AI 请求尚未结束')
  const job = { userId, id }
  active.set(kind, job)
  const cancel = () => { void remoteAiRequest('cancel', job).catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  const alive = () => { if (signal?.aborted) throw cancelled() }
  try {
    alive(); progress(kind, '正在上传图片 Uploading…')
    await remoteAiRequest('reserve', { ...job, kind }); alive()
    await remoteAiRequest('upload', { ...job, json: JSON.stringify(payload) }); alive()
    // If the submit response is lost, polling reconciles the server-side job; never re-enqueue it.
    try { await remoteAiRequest('submit', job) } catch {
      const state = await remoteAiRequest('get', job)
      if (state.status === 'uploading') throw new Error('任务提交未完成，请取消后重新提交')
    }
    const deadline = Date.now() + 32 * 60_000
    while (Date.now() < deadline) {
      alive()
      const state = await remoteAiRequest('get', job)
      if (state.status === 'succeeded') { const json = await remoteAiRequest('result', job); alive(); return JSON.parse(json) }
      if (state.status === 'cancelled') throw cancelled()
      if (state.status === 'failed') throw new Error(state.error || '远程 AI 任务失败，请稍后重试')
      progress(kind, state.status === 'running' ? '执行端正在处理 Processing…' : '排队中，完成后自动返回 Queued…')
      await pause(signal)
    }
    throw new Error('等待远程 AI 超时，已请求取消；请勿反复提交')
  } catch (error) { cancel(); throw error }
  finally {
    signal?.removeEventListener('abort', cancel)
    if (active.get(kind) === job) { active.delete(kind); progress(kind, null) }
  }
}
