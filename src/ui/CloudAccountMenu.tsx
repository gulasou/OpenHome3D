import { useEffect, useRef, useState } from 'react'
import PlanDialog from './PlanDialog'
import { Checkbox, GhostButton, PrimaryButton } from './components'
import { useUI } from './uiStore'
import { authStatus, CLOUD_ACCOUNT, loginAccount, registerAccount, verifyAccount, resendVerification,
  recoverAccount, verifyRecovery, resetAccountPassword, cancelRecovery, logoutAccount, updateNickname, maskEmail, type AccountStatus } from '../lib/auth'

type Mode = 'login' | 'register' | 'verify' | 'recover' | 'recovery-code' | 'password'

export default function CloudAccountMenu() {
  const toast = useUI(s => s.pushToast)
  const [status, setStatus] = useState<AccountStatus>({ user: null, available: false })
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [nickname, setNickname] = useState('')
  const [token, setToken] = useState('')
  const [remember, setRemember] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [remaining, setRemaining] = useState(0)
  const sentUntil = useRef(0)
  const mounted = useRef(true)
  const working = useRef(false)
  const revision = useRef(0)
  const refresh = async () => {
    if (working.current) return
    const generation = ++revision.current
    const next = await authStatus()
    if (!mounted.current || working.current || generation !== revision.current) return
    setStatus(next)
    if (next.user) setNickname(next.user.nickname)
  }
  useEffect(() => {
    mounted.current = true
    void refresh()
    const onFocus = () => { void refresh() }
    window.addEventListener('focus', onFocus)
    return () => { mounted.current = false; window.removeEventListener('focus', onFocus) }
  }, [])
  useEffect(() => {
    if (!remaining) return
    const timer = setInterval(() => setRemaining(Math.max(0, Math.ceil((sentUntil.current - Date.now()) / 1000))), 1000)
    return () => clearInterval(timer)
  }, [remaining > 0])
  const sent = () => { sentUntil.current = Date.now() + 60_000; setRemaining(60) }
  const changeMode = (next: Mode) => { setMode(next); setError(''); setNotice(''); setPassword(''); setConfirm(''); setToken('') }
  const dismiss = () => {
    if (busy) return
    setOpen(false); setPassword(''); setConfirm(''); setToken(''); setError('')
    if (mode === 'password') { void cancelRecovery().catch(() => {}); setMode('recover') }
  }
  const work = async (operation: () => Promise<void>) => {
    if (working.current) return
    revision.current++
    working.current = true
    setBusy(true); setError(''); setNotice('')
    try { await operation() }
    catch (reason) {
      setError(reason instanceof Error ? reason.message : '账号操作失败，请重试')
      if ((reason as { code?: string }).code === 'email_not_confirmed') { setMode('verify'); setPassword(''); setToken('') }
    } finally { working.current = false; setBusy(false) }
  }
  const signedIn = (user: NonNullable<AccountStatus['user']>) => {
    setStatus({ user, provider: 'cloud', available: true }); setNickname(user.nickname)
    setPassword(''); setConfirm(''); setToken(''); setMode('login'); toast(`已登录 ${user.nickname}`)
  }
  const sendAgain = () => work(async () => {
    if (mode === 'recovery-code') await recoverAccount(email)
    else await resendVerification(email)
    sent(); setNotice('如果邮箱符合条件，验证码邮件将发送，请检查收件箱和垃圾邮件。')
  })
  const submit = () => work(async () => {
    if (['register', 'password'].includes(mode) && password !== confirm) throw new Error('两次密码不一致')
    if (mode === 'register') {
      await registerAccount({ email, password, nickname, remember })
      changeMode('verify'); sent(); setNotice('注册请求已提交。若该邮箱尚未注册，请查收注册验证码邮件；若已经注册，请登录或找回密码，重复注册不会修改原密码。')
    } else if (mode === 'login') signedIn(await loginAccount({ email, password, remember }))
    else if (mode === 'verify') signedIn(await verifyAccount({ email, token, remember }))
    else if (mode === 'recover') {
      await recoverAccount(email); changeMode('recovery-code'); sent()
      setNotice('如果该邮箱可以找回密码，验证码邮件将发送，请检查收件箱和垃圾邮件。')
    } else if (mode === 'recovery-code') {
      await verifyRecovery({ email, token }); changeMode('password')
    } else {
      await resetAccountPassword(password); changeMode('login'); setStatus({ user: null, available: true, provider: 'cloud' })
      setNotice('密码已重置，请使用新密码登录。')
    }
  })
  const user = status.user
  const titles: Record<Mode, string> = { login: '登录 Sign in', register: '注册 Register', verify: '验证邮箱 Verify email', recover: '找回密码 Recover', 'recovery-code': '验证恢复码 Verify code', password: '设置新密码 Reset password' }
  const backButton = <GhostButton disabled={busy} onClick={() => void work(async () => { await cancelRecovery(); changeMode('login') })}>返回登录 Back</GhostButton>
  return <>
    <div className="account-menu">
      <button type="button" className="account-toggle" onClick={() => { setOpen(true); setError(''); void refresh() }}>
        <span className="account-avatar" aria-hidden="true">{user ? user.nickname.slice(0, 1) : '👤'}</span>
        <span><strong>{user?.nickname ?? '邮箱登录 / 注册'}</strong><small>{user ? maskEmail(user.email) : '在线账号，可选'}</small></span>
      </button>
    </div>
    {open && <PlanDialog compact className="account-dialog" title="邮箱账号 Email account" label="邮箱账号" onDismiss={dismiss} actions={<>
      <GhostButton disabled={busy} onClick={dismiss}>{user ? '完成 Done' : '取消 Cancel'}</GhostButton>
      {!user && <PrimaryButton disabled={busy || !status.available} onClick={() => void submit()}>{busy ? '正在处理…' : titles[mode]}</PrimaryButton>}
    </>}>
      {!status.available && <p role="alert">{status.error ?? '正在连接账号服务…'}</p>}
      {user ? <>
        <p className="caption">当前账号：{maskEmail(user.email)}</p>
        <label className="lbl">昵称 Nickname<input className="input" aria-label="昵称 Nickname" maxLength={20} value={nickname} disabled={busy} onChange={e => setNickname(e.target.value)} /></label>
        <GhostButton disabled={busy || !nickname.trim() || nickname === user.nickname} onClick={() => void work(async () => {
          const next = await updateNickname(nickname); setStatus({ ...status, user: next }); setNickname(next.nickname); toast('昵称已更新')
        })}>保存昵称 Save</GhostButton>
        <GhostButton disabled={busy} onClick={() => void work(async () => { await logoutAccount(); changeMode('login'); setStatus({ user: null, available: true, provider: 'cloud' }); toast('已退出当前设备') })}>退出登录 Sign out</GhostButton>
        <p className="caption">同一账号可在其他电脑登录。工程和 AI 密钥保留在各自电脑，不随账号同步。</p>
      </> : <>
        {(['login', 'register'] as Mode[]).includes(mode) ? <div className="account-tabs" role="tablist">
          {(['login', 'register'] as const).map(tab => <button key={tab} type="button" role="tab" disabled={busy} aria-selected={mode === tab} className={mode === tab ? 'active' : ''} onClick={() => changeMode(tab)}>{titles[tab]}</button>)}
        </div> : <><p>{titles[mode]}</p>{!['verify', 'recovery-code'].includes(mode) && backButton}</>}
        <label className="lbl">邮箱 Email<input className="input" aria-label="邮箱 Email" type="email" autoComplete="username" spellCheck={false} autoCapitalize="none" disabled={busy || !['login', 'register', 'recover'].includes(mode)} value={email} onChange={e => setEmail(e.target.value)} /></label>
        {['login', 'register', 'password'].includes(mode) && <label className="lbl">{mode === 'password' ? '新密码 New password' : '密码 Password'}<input className="input" aria-label="密码 Password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} maxLength={128} disabled={busy} value={password} onChange={e => setPassword(e.target.value)} /></label>}
        {['register', 'password'].includes(mode) && <label className="lbl">确认密码 Confirm password<input className="input" aria-label="确认密码 Confirm password" type="password" autoComplete="new-password" maxLength={128} disabled={busy} value={confirm} onChange={e => setConfirm(e.target.value)} /></label>}
        {mode === 'register' && <label className="lbl">昵称 Nickname（可选）<input className="input" aria-label="昵称 Nickname" maxLength={20} disabled={busy} value={nickname} onChange={e => setNickname(e.target.value)} /></label>}
        {['verify', 'recovery-code'].includes(mode) && <>
          <label className="lbl">邮件验证码 Code<input className="input" aria-label="邮件验证码 Code" autoComplete="one-time-code" inputMode="numeric" maxLength={8} disabled={busy} value={token} onChange={e => setToken(e.target.value.replace(/\D/g, ''))} /></label>
          <p className="caption">请完整输入邮件中的 6–8 位数字验证码。</p>
          <div className="btn-row">
            <GhostButton disabled={busy || remaining > 0 || !status.available} onClick={() => void sendAgain()}>{remaining ? `${remaining} 秒后可重发` : '重新发送验证码 Resend'}</GhostButton>
            {backButton}
          </div>
          {mode === 'verify' && <GhostButton disabled={busy} onClick={() => changeMode('recover')}>收不到验证码？找回密码</GhostButton>}
        </>}
        {['login', 'register', 'verify'].includes(mode) && <Checkbox label="记住登录 Keep me signed in" checked={remember} onChange={setRemember} />}
        {mode === 'login' && <GhostButton disabled={busy || !CLOUD_ACCOUNT} onClick={() => changeMode('recover')}>忘记密码 Forgot password</GhostButton>}
        <p className="caption">账号由在线服务管理；不登录仍可完整编辑和使用本机 AI。密码需为 8–128 个字符。</p>
      </>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </PlanDialog>}
  </>
}
