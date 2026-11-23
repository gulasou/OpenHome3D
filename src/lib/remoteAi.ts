import type { SupabaseClient } from '@supabase/supabase-js'

export type RemoteAiKind = 'understand' | 'render'
export interface RemoteAiJob {
  id: string; owner_id: string; kind: RemoteAiKind; status: string
  input_path: string; result_path: string | null; error: string | null
}
const BUCKET = 'home3d-ai'
export const REMOTE_INPUT_LIMIT = 16 * 1024 * 1024
export class RemoteAiError extends Error {
  constructor(message: string, public status = 400, public code = 'error') { super(message); this.name = 'RemoteAiError' }
}
function check(error: { code?: string; message?: string } | null) {
  if (!error) return
  const messages: Record<string, string> = {
    AI_OFFLINE: 'AI 执行端离线或暂不可用，请稍后重试', AI_ACTIVE: '你的上一个 AI 任务尚未结束，请先等待或取消',
    AI_LIMIT: '已达到 AI 使用上限，请在 24 小时后重试', AI_QUEUE_FULL: 'AI 队列已满，请稍后提交',
  }
  const setup = ['PGRST202', 'PGRST205', '42P01'].includes(error.code ?? '') || error.message === 'Bucket not found'
  throw new RemoteAiError(messages[error.message ?? ''] ?? (setup ? '远程 AI 尚未初始化，请管理员执行 docs/remote-ai.sql'
    : '远程 AI 请求失败，请检查网络后重试'), 503, setup ? 'setup-required' : 'error')
}
const uuid = (value: string) => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)

/** The shared SDK stays in the desktop main process; methods never expose tokens. */
export function createRemoteAi(client: SupabaseClient) {
  const user = async (expected: string) => {
    const { data, error } = await client.auth.getUser()
    if (error && error.status !== 401 && error.status !== 403 && error.name !== 'AuthSessionMissingError') {
      const message = error.status === 429 ? '账号验证请求过于频繁，请稍后重试' : '暂时无法核验账号，请检查网络后重试'
      throw new RemoteAiError(message, error.status === 429 ? 429 : 503, 'auth-unavailable')
    }
    if (error || !data.user) throw new RemoteAiError('当前登录已失效，请在侧栏重新登录', 401, 'auth')
    if (!data.user.email_confirmed_at) throw new RemoteAiError('邮箱尚未验证，请在侧栏完成邮箱验证', 403, 'unverified')
    if (data.user.id !== expected) throw new RemoteAiError('登录账号已变化，请使用当前账号重新提交', 401, 'account-changed')
    return expected
  }
  const row = (data: unknown, userId: string): RemoteAiJob => {
    const j = data as RemoteAiJob
    if (!j || !uuid(j.id) || j.owner_id !== userId || !['understand', 'render'].includes(j.kind)
      || !['uploading', 'queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(j.status)
      || j.input_path !== `${userId}/${j.id}/input.json`
      || j.result_path !== null && j.result_path !== `${userId}/${j.id}/result.json`) throw new RemoteAiError('远程 AI 任务记录无效')
    return j
  }
  const get = async (userId: string, id: string) => {
    if (!uuid(id)) throw new RemoteAiError('任务标识无效')
    const result = await client.from('home3d_ai_jobs').select('id,owner_id,kind,status,input_path,result_path,error').eq('id', id).eq('owner_id', userId).maybeSingle()
    check(result.error)
    if (!result.data) throw new RemoteAiError('任务不存在或无权访问', 404)
    return row(result.data, userId)
  }
  return {
    async active({ userId, kind }: { userId: string; kind: RemoteAiKind }) {
      await user(userId)
      if (!['understand', 'render'].includes(kind)) throw new RemoteAiError('任务类型无效')
      const result = await client.from('home3d_ai_jobs').select('id,owner_id,kind,status,input_path,result_path,error')
        .eq('owner_id', userId).eq('kind', kind).in('status', ['uploading', 'queued', 'running']).limit(1).maybeSingle()
      check(result.error)
      return result.data ? row(result.data, userId) : null
    },
    async status({ userId }: { userId: string }) {
      await user(userId)
      const result = await client.rpc('home3d_ai_status'); check(result.error)
      return { online: result.data?.online === true, available: result.data?.available === true, wanAvailable: result.data?.wan_available === true }
    },
    async reserve({ userId, id, kind }: { userId: string; id: string; kind: RemoteAiKind }) {
      await user(userId)
      if (!uuid(id) || !['understand', 'render'].includes(kind)) throw new RemoteAiError('任务参数无效')
      const result = await client.rpc('home3d_ai_reserve', { p_id: id, p_kind: kind }); check(result.error)
      return row(result.data, userId)
    },
    async upload({ userId, id, json }: { userId: string; id: string; json: string }) {
      await user(userId)
      const job = await get(userId, id)
      if (job.status !== 'uploading') throw new RemoteAiError('任务已提交，请勿重复上传')
      const blob = new Blob([json], { type: 'application/json' })
      if (typeof json !== 'string' || !json || blob.size > REMOTE_INPUT_LIMIT) throw new RemoteAiError('AI 输入无效或超过 16 MB，请减少参考图片', 413)
      const result = await client.storage.from(BUCKET).upload(job.input_path, await blob.arrayBuffer(), { contentType: 'application/json', upsert: false })
      check(result.error)
    },
    async submit({ userId, id }: { userId: string; id: string }) {
      await user(userId)
      if (!uuid(id)) throw new RemoteAiError('任务标识无效')
      const result = await client.rpc('home3d_ai_submit', { p_id: id }); check(result.error)
      return row(result.data, userId)
    },
    async get({ userId, id }: { userId: string; id: string }) { await user(userId); return get(userId, id) },
    async result({ userId, id }: { userId: string; id: string }) {
      await user(userId)
      const job = await get(userId, id)
      if (job.status !== 'succeeded' || !job.result_path) throw new RemoteAiError('任务尚未完成')
      const result = await client.storage.from(BUCKET).download(job.result_path); check(result.error)
      if (!result.data || result.data.size > 32 * 1024 * 1024) throw new RemoteAiError('AI 结果文件无效')
      const json = await result.data.text()
      try { if (JSON.parse(json)?.ok !== true) throw new Error() } catch { throw new RemoteAiError('AI 结果不完整') }
      await user(userId)
      return json
    },
    async cancel({ userId, id }: { userId: string; id: string }) {
      await user(userId)
      if (!uuid(id)) throw new RemoteAiError('任务标识无效')
      const result = await client.rpc('home3d_ai_cancel', { p_id: id }); check(result.error)
      return result.data === true
    },
  }
}
