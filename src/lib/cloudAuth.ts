import { createClient, type SupportedStorage, type User } from '@supabase/supabase-js'
import { validateCloudConfig, type CloudConfig } from './accountConfig'
import { createCloudProjects } from './cloudProjects'
import { createRemoteAi } from './remoteAi'
import { createCloudModels } from './cloudModels'
import { createCloudTextures } from './cloudTextures'
import { createOperations } from './operations'
export { validateCloudConfig } from './accountConfig'

export interface AccountProfile { id: string; email: string; nickname: string }
export interface AccountStorage extends SupportedStorage { remember(value: boolean): void | Promise<void> }
export class AccountError extends Error {
  constructor(message: string, public status = 400, public code = 'error') { super(message); this.name = 'AccountError' }
}

function check(error: { code?: string; status?: number } | null, mail = false) {
  if (!error) return
  const code = error.code && /^[a-z0-9_]{1,64}$/.test(error.code) ? error.code : 'error'
  const messages: Record<string, string> = {
    email_not_confirmed: '邮箱尚未验证，请输入验证码或重新发送验证邮件',
    invalid_credentials: '邮箱或密码错误。请使用“忘记密码”重设；重复注册不会修改原密码。', otp_expired: '验证码错误、已使用或已过期，请检查或重新发送',
    email_address_invalid: '请输入有效邮箱', email_address_not_authorized: '发信服务尚未配置，请联系管理员',
    weak_password: '密码不符合要求，请使用至少 8 个字符并符合服务端密码规则',
    user_already_exists: '该邮箱已注册，请登录或找回密码',
    over_email_send_rate_limit: '邮件发送过于频繁，请稍后重试', over_request_rate_limit: '请求过于频繁，请稍后重试',
    same_password: '新密码不能与原密码相同',
    network_error: '无法连接账号服务，请检查网络后重试',
  }
  const status = code === 'network_error' ? 503 : error.status && error.status >= 400 && error.status <= 599 ? error.status : 503
  const detail = `HTTP ${status}${code === 'error' ? '' : ` / ${code}`}`
  const fallback = mail ? `验证码邮件请求失败（${detail}），请管理员检查 Supabase Auth 日志、SMTP 配置及发信额度。`
    : `账号服务暂时不可用（${detail}），请检查网络或稍后重试。`
  throw new AccountError(messages[code] ?? (status === 429 ? '请求过于频繁，请稍后重试' : fallback), status, code)
}

const emailOf = (value: string) => {
  const email = String(value ?? '').trim().toLowerCase()
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AccountError('请输入有效邮箱')
  return email
}
const passwordOf = (password: string) => {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw new AccountError('密码需为 8–128 个字符')
  return password
}
const nicknameOf = (nickname: string, email: string) => String(nickname ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20) || email.split('@')[0].slice(0, 20)
const profile = (user: User): AccountProfile => ({ id: user.id, email: user.email ?? '', nickname: nicknameOf(user.user_metadata?.nickname, user.email ?? '') })

/** Shared SDK operations; each device supplies its own session storage. */
export function createCloudAccount(config: CloudConfig, storage: AccountStorage, fetcher: typeof fetch = fetch) {
  try { validateCloudConfig(config) } catch { throw new AccountError('在线账号配置无效，请检查 HTTPS 项目地址和公开客户端 Key', 503, 'configuration') }
  const options = { auth: { storage, storageKey: `home3d-auth-${new URL(config.url).hostname}`, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    global: { fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      try { return await fetcher(input, { ...init, credentials: 'omit', signal: AbortSignal.timeout(String(input).includes('/storage/v1/') ? 120_000 : 15_000) }) }
      catch {
        // The Auth SDK discards the error body on 503, hiding our local network error code.
        return new Response('{"code":"network_error","msg":"Account service unavailable"}', {
          status: 500, headers: { 'Content-Type': 'application/json', 'x-supabase-api-version': '2024-01-01' },
        })
      }
    } } }
  const client = createClient(config.url, config.key, options)
  // Recovery has a separate, non-persistent session; verifying a reset code must not sign the UI in.
  const recovery = createClient(config.url, config.key, { ...options, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'home3d-recovery' } })
  let recoveryVerified = false
  return {
    projects: createCloudProjects(client),
    remoteAi: createRemoteAi(client),
    models: createCloudModels(client),
    textures: createCloudTextures(client),
    ops: createOperations(client),
    async init() { await client.auth.initialize() },
    async status() {
      const session = await client.auth.getSession()
      if (session.error && ['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found'].includes(session.error.code ?? '')) {
        await client.auth.signOut({ scope: 'local' })
        return { provider: 'cloud' as const, user: null }
      }
      check(session.error)
      if (!session.data.session) return { provider: 'cloud' as const, user: null }
      const { data, error } = await client.auth.getUser()
      if (error?.status === 401 || error?.status === 403) { await client.auth.signOut({ scope: 'local' }); return { provider: 'cloud' as const, user: null } }
      check(error)
      if (data.user && !data.user.email_confirmed_at) { await client.auth.signOut({ scope: 'local' }); return { provider: 'cloud' as const, user: null } }
      return { provider: 'cloud' as const, user: data.user ? profile(data.user) : null }
    },
    async register({ email, password, nickname = '' }: { email: string; password: string; nickname?: string; remember?: boolean }) {
      email = emailOf(email)
      const { data, error } = await client.auth.signUp({ email, password: passwordOf(password), options: { data: { nickname: nicknameOf(nickname, email) } } })
      check(error, true)
      if (data.session) { await client.auth.signOut({ scope: 'local' }); throw new AccountError('账号服务必须开启邮箱确认，请联系管理员', 503, 'configuration') }
      return { user: null, verificationRequired: true as const }
    },
    async login({ email, password, remember = true }: { email: string; password: string; remember?: boolean }) {
      email = emailOf(email); password = passwordOf(password)
      await storage.remember(remember)
      const { data, error } = await client.auth.signInWithPassword({ email, password })
      check(error)
      if (!data.user?.email_confirmed_at) { await client.auth.signOut({ scope: 'local' }); throw new AccountError('邮箱尚未验证', 401, 'email_not_confirmed') }
      return profile(data.user)
    },
    async verify({ email, token, remember = true }: { email: string; token: string; remember?: boolean }) {
      email = emailOf(email)
      if (!/^\d{6,8}$/.test(token)) throw new AccountError('请完整输入邮件中的 6–8 位数字验证码')
      await storage.remember(remember)
      const { data, error } = await client.auth.verifyOtp({ email, token, type: 'signup' })
      check(error)
      if (!data.user?.email_confirmed_at) throw new AccountError('邮箱尚未验证', 401, 'email_not_confirmed')
      return profile(data.user)
    },
    async resend({ email }: { email: string }) { check((await client.auth.resend({ type: 'signup', email: emailOf(email) })).error, true) },
    async recover({ email }: { email: string }) {
      recoveryVerified = false
      await recovery.auth.signOut({ scope: 'local' })
      check((await recovery.auth.resetPasswordForEmail(emailOf(email))).error, true)
    },
    async verifyRecovery({ email, token }: { email: string; token: string }) {
      recoveryVerified = false
      if (!/^\d{6,8}$/.test(token)) throw new AccountError('请完整输入邮件中的 6–8 位数字验证码')
      const { error } = await recovery.auth.verifyOtp({ email: emailOf(email), token, type: 'recovery' })
      check(error); recoveryVerified = true
    },
    async resetPassword({ password }: { password: string }) {
      if (!recoveryVerified) throw new AccountError('请先验证密码恢复邮件中的验证码', 401, 'unauthorized')
      check((await recovery.auth.updateUser({ password: passwordOf(password) })).error)
      await recovery.auth.signOut({ scope: 'global' })
      recoveryVerified = false
    },
    async cancelRecovery() { recoveryVerified = false; await recovery.auth.signOut({ scope: 'local' }) },
    async logout() {
      // Always clear this device, even when the network is unavailable.
      try { await client.auth.signOut({ scope: 'local' }) } finally {
        await storage.removeItem(options.auth.storageKey)
        await client.auth.initialize()
      }
    },
    async updateNickname({ nickname }: { nickname: string }) {
      if (typeof nickname !== 'string' || !nickname.trim() || nickname.trim().length > 20) throw new AccountError('昵称需为 1–20 个字符')
      const { data, error } = await client.auth.updateUser({ data: { nickname: nicknameOf(nickname, '') } })
      check(error)
      if (!data.user) throw new AccountError('请先登录', 401, 'unauthorized')
      return profile(data.user)
    },
    close() { client.auth.stopAutoRefresh(); recovery.auth.stopAutoRefresh() },
  }
}
