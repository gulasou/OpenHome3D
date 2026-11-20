import type { createCloudAccount } from './cloudAuth'
import type { CloudProject } from './cloudProjects'

export const DESKTOP_ACCOUNT = import.meta.env.MODE === 'desktop'
export const REMOTE_AI_ENABLED = import.meta.env.VITE_REMOTE_AI === 'true'
const config = { url: String(import.meta.env.VITE_SUPABASE_URL ?? '').trim(), key: String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim() }
export const CLOUD_ACCOUNT = !!(config.url || config.key)
let cloud: Promise<ReturnType<typeof createCloudAccount>> | undefined
function browserCloud() {
  return cloud ??= import('./cloudAuth').then(({ createCloudAccount }) => {
    const prefix = `home3d-auth-${new URL(config.url).hostname}`
    let remember = localStorage.getItem(prefix) !== null
    return createCloudAccount(config, {
      getItem: key => localStorage.getItem(key) ?? sessionStorage.getItem(key),
      setItem: (key, value) => { (remember ? localStorage : sessionStorage).setItem(key, value) },
      removeItem: key => { localStorage.removeItem(key); sessionStorage.removeItem(key) },
      remember: value => {
        const previous = localStorage.getItem(prefix) ?? sessionStorage.getItem(prefix)
        localStorage.removeItem(prefix); sessionStorage.removeItem(prefix)
        remember = value
        if (previous) (remember ? localStorage : sessionStorage).setItem(prefix, previous)
      },
    })
  })
}

export interface LocalAccount {
  id: string
  email: string
  nickname: string
}

export interface AccountStatus {
  user: LocalAccount | null
  available: boolean
  error?: string
  provider?: 'local' | 'cloud'
}

async function request(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    credentials: 'same-origin',
  })
  const result = await response.json().catch(() => ({})) as Record<string, unknown>
  if (!response.ok) throw Object.assign(new Error(typeof result.error === 'string' ? result.error : '账号操作失败 / Account operation failed'), { code: result.code })
  return result
}

export async function authStatus(): Promise<AccountStatus> {
  if (!DESKTOP_ACCOUNT && !CLOUD_ACCOUNT) return { user: null, available: false, provider: 'cloud', error: '在线账号尚未配置；仍可正常编辑和使用本机 AI' }
  try {
    if (CLOUD_ACCOUNT && !DESKTOP_ACCOUNT) return { ...await (await browserCloud()).status(), available: true }
    const result = await request('/api/auth/status')
    return { user: (result.user as LocalAccount | undefined) ?? null, available: true, provider: CLOUD_ACCOUNT ? 'cloud' : 'local' }
  } catch (error) {
    return { user: null, available: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function registerAccount(input: { email: string; password: string; nickname?: string; remember: boolean }): Promise<{ user: LocalAccount | null; verificationRequired?: boolean }> {
  if (CLOUD_ACCOUNT && !DESKTOP_ACCOUNT) return (await browserCloud()).register(input)
  const result = await request('/api/auth/register', { method: 'POST', body: JSON.stringify(input) })
  return { user: result.user as LocalAccount | null, verificationRequired: result.verificationRequired as boolean | undefined }
}

export async function loginAccount(input: { email: string; password: string; remember: boolean }): Promise<LocalAccount> {
  if (CLOUD_ACCOUNT && !DESKTOP_ACCOUNT) return (await browserCloud()).login(input)
  const result = await request('/api/auth/login', { method: 'POST', body: JSON.stringify(input) })
  return result.user as LocalAccount
}

export async function logoutAccount(): Promise<void> {
  if (CLOUD_ACCOUNT && !DESKTOP_ACCOUNT) return (await browserCloud()).logout()
  await request('/api/auth/logout', { method: 'POST', body: '{}' })
}

export async function updateNickname(nickname: string): Promise<LocalAccount> {
  if (CLOUD_ACCOUNT && !DESKTOP_ACCOUNT) return (await browserCloud()).updateNickname({ nickname })
  const result = await request('/api/auth/profile', { method: 'PATCH', body: JSON.stringify({ nickname }) })
  return result.user as LocalAccount
}

export async function deleteAccount(password: string): Promise<void> {
  if (CLOUD_ACCOUNT) throw new Error('在线账号暂不支持在程序内注销')
  await request('/api/auth/account', { method: 'DELETE', body: JSON.stringify({ password }) })
}

export async function verifyAccount(input: { email: string; token: string; remember: boolean }): Promise<LocalAccount> {
  if (!DESKTOP_ACCOUNT) return (await browserCloud()).verify(input)
  return (await request('/api/auth/verify', { method: 'POST', body: JSON.stringify(input) })).user as LocalAccount
}
export async function resendVerification(email: string) {
  if (!DESKTOP_ACCOUNT) return (await browserCloud()).resend({ email })
  await request('/api/auth/resend', { method: 'POST', body: JSON.stringify({ email }) })
}
export async function recoverAccount(email: string) {
  if (!DESKTOP_ACCOUNT) return (await browserCloud()).recover({ email })
  await request('/api/auth/recovery', { method: 'POST', body: JSON.stringify({ email }) })
}
export async function verifyRecovery(input: { email: string; token: string }) {
  if (!DESKTOP_ACCOUNT) return (await browserCloud()).verifyRecovery(input)
  await request('/api/auth/recovery/verify', { method: 'POST', body: JSON.stringify(input) })
}
export async function resetAccountPassword(password: string) {
  if (!DESKTOP_ACCOUNT) return (await browserCloud()).resetPassword({ password })
  await request('/api/auth/password', { method: 'POST', body: JSON.stringify({ password }) })
}
export async function cancelRecovery() {
  if (!CLOUD_ACCOUNT) return
  if (!DESKTOP_ACCOUNT) return (await browserCloud()).cancelRecovery()
  await request('/api/auth/recovery/cancel', { method: 'POST', body: '{}' })
}

type ProjectOperations = ReturnType<typeof createCloudAccount>['projects']
type RemoteOperations = ReturnType<typeof createCloudAccount>['remoteAi']
type ModelOperations = ReturnType<typeof createCloudAccount>['models']
type TextureOperations = ReturnType<typeof createCloudAccount>['textures']
export async function browserOperations() { return (await browserCloud()).ops }
type ClientOps = Pick<Awaited<ReturnType<typeof browserOperations>>, 'tickets'|'messages'|'versions'|'message'|'picture'|'resubmit'>
export async function clientOperation<K extends keyof ClientOps>(name: K, input: Parameters<ClientOps[K]>[0]): Promise<Awaited<ReturnType<ClientOps[K]>>> {
  if (!CLOUD_ACCOUNT) throw new Error('在线服务尚未配置')
  if (DESKTOP_ACCOUNT) return (await request('/api/operations/'+name,{method:'POST',body:JSON.stringify(input)})).result as Awaited<ReturnType<ClientOps[K]>>
  const call = (await browserOperations())[name] as (input: unknown) => ReturnType<ClientOps[K]>
  return await call(input) as Awaited<ReturnType<ClientOps[K]>>
}
export async function cloudModelRequest<K extends keyof ModelOperations>(operation: K, input: Parameters<ModelOperations[K]>[0]): Promise<Awaited<ReturnType<ModelOperations[K]>>> {
  if (!CLOUD_ACCOUNT) throw new Error('请先配置在线账号服务')
  if (DESKTOP_ACCOUNT) return (await request(`/api/models/${operation}`, { method: 'POST', body: JSON.stringify(input) })).result as Awaited<ReturnType<ModelOperations[K]>>
  const action = (await browserCloud()).models[operation] as (input: unknown) => ReturnType<ModelOperations[K]>
  return await action(input) as Awaited<ReturnType<ModelOperations[K]>>
}
export async function cloudTextureRequest<K extends keyof TextureOperations>(operation: K, input: Parameters<TextureOperations[K]>[0]): Promise<Awaited<ReturnType<TextureOperations[K]>>> {
  if (!CLOUD_ACCOUNT) throw new Error('请先配置在线账号服务')
  if (DESKTOP_ACCOUNT) return (await request(`/api/textures/${operation}`, { method: 'POST', body: JSON.stringify(input) })).result as Awaited<ReturnType<TextureOperations[K]>>
  const action = (await browserCloud()).textures[operation] as (input: unknown) => ReturnType<TextureOperations[K]>
  return await action(input) as Awaited<ReturnType<TextureOperations[K]>>
}
export async function remoteAiRequest<K extends keyof RemoteOperations>(operation: K, input: Parameters<RemoteOperations[K]>[0]): Promise<Awaited<ReturnType<RemoteOperations[K]>>> {
  if (!CLOUD_ACCOUNT) throw new Error('远程 AI 尚未配置在线账号')
  if (DESKTOP_ACCOUNT) return (await request(`/api/remote-ai/${operation}`, { method: 'POST', body: JSON.stringify(input) })).result as Awaited<ReturnType<RemoteOperations[K]>>
  const action = (await browserCloud()).remoteAi[operation] as (input: unknown) => ReturnType<RemoteOperations[K]>
  return await action(input) as Awaited<ReturnType<RemoteOperations[K]>>
}
async function projectRequest<T>(operation: string, input: unknown): Promise<T> {
  if (!CLOUD_ACCOUNT) throw new Error('请先配置并登录在线邮箱账号，本机账号不支持云端工程')
  return (await request(`/api/projects/${operation}`, { method: 'POST', body: JSON.stringify(input) })).result as T
}
export async function listCloudProjects(input: Parameters<ProjectOperations['list']>[0]): Promise<CloudProject[]> {
  return DESKTOP_ACCOUNT ? projectRequest('list', input) : (await browserCloud()).projects.list(input)
}
export async function downloadCloudProject(input: Parameters<ProjectOperations['download']>[0]) {
  return DESKTOP_ACCOUNT ? projectRequest<Awaited<ReturnType<ProjectOperations['download']>>>('download', input) : (await browserCloud()).projects.download(input)
}
export async function saveCloudProject(input: Parameters<ProjectOperations['save']>[0]) {
  return DESKTOP_ACCOUNT ? projectRequest<Awaited<ReturnType<ProjectOperations['save']>>>('save', input) : (await browserCloud()).projects.save(input)
}
export async function renameCloudProject(input: Parameters<ProjectOperations['rename']>[0]) {
  return DESKTOP_ACCOUNT ? projectRequest<CloudProject>('rename', input) : (await browserCloud()).projects.rename(input)
}
export async function deleteCloudProject(input: Parameters<ProjectOperations['remove']>[0]) {
  return DESKTOP_ACCOUNT ? projectRequest<Awaited<ReturnType<ProjectOperations['remove']>>>('delete', input) : (await browserCloud()).projects.remove(input)
}

export const maskEmail = (email: string) => {
  const [name, domain] = email.split('@')
  if (!domain) return email
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(1, Math.min(6, name.length - 1)))}@${domain}`
}
