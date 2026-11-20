import { useEffect, useState, type InputHTMLAttributes } from 'react'
import { useUI } from './uiStore'
import { Checkbox, GhostButton, PrimaryButton } from './components'
import PlanDialog from './PlanDialog'
import CloudAccountMenu from './CloudAccountMenu'
import {
  DESKTOP_ACCOUNT, CLOUD_ACCOUNT, authStatus, deleteAccount, loginAccount, logoutAccount,
  maskEmail, registerAccount, updateNickname, type AccountStatus,
} from '../lib/auth'

type Mode = 'login' | 'register'

function Field({ label, ...props }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return <div className="form-row">
    <span className="lbl">{label}</span>
    <input className="input" {...props} />
  </div>
}

/** Optional local email account in the Windows desktop app; anonymous editing stays available. */
export default function AccountMenu() {
  return CLOUD_ACCOUNT || !DESKTOP_ACCOUNT ? <CloudAccountMenu /> : <LocalAccountMenu />
}

function LocalAccountMenu() {
  const pushToast = useUI(s => s.pushToast)
  const [status, setStatus] = useState<AccountStatus>({ user: null, available: true })
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [nickname, setNickname] = useState('')
  const [remember, setRemember] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [nicknameDraft, setNicknameDraft] = useState('')
  const [deleteMode, setDeleteMode] = useState(false)

  const refresh = async () => {
    if (!DESKTOP_ACCOUNT) return
    const next = await authStatus()
    setStatus(next)
    setNicknameDraft(next.user?.nickname ?? '')
  }
  useEffect(() => { void refresh() }, [])

  if (!DESKTOP_ACCOUNT) return null
  const user = status.user

  const resetForm = () => {
    setPassword(''); setConfirm(''); setNickname(''); setError('')
  }
  const submit = async () => {
    setError('')
    if (!email.trim()) { setError('请输入邮箱 / Enter your email'); return }
    if (password.length < 8) { setError('密码需为 8–128 个字符 / Password must be 8–128 characters'); return }
    if (mode === 'register' && password !== confirm) { setError('两次密码不一致 / Passwords do not match'); return }
    setBusy(true)
    try {
      const account = mode === 'register'
        ? (await registerAccount({ email: email.trim(), password, nickname: nickname.trim() || undefined, remember })).user!
        : await loginAccount({ email: email.trim(), password, remember })
      setStatus({ user: account, available: true })
      setNicknameDraft(account.nickname)
      resetForm()
      pushToast(mode === 'register' ? '本机账号已创建 Local account created' : `已登录 Signed in as ${account.nickname}`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally { setBusy(false) }
  }
  const saveNickname = async () => {
    setBusy(true); setError('')
    try {
      const account = await updateNickname(nicknameDraft)
      setStatus({ user: account, available: true })
      pushToast('昵称已更新 Nickname updated')
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  const signOut = async () => {
    setBusy(true); setError('')
    try {
      await logoutAccount()
      setStatus({ user: null, available: true })
      setDeleteMode(false)
      setPassword('')
      pushToast('已退出登录 Signed out')
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  const removeAccount = async () => {
    setBusy(true); setError('')
    try {
      await deleteAccount(password)
      setStatus({ user: null, available: true })
      setOpen(false); setDeleteMode(false); setPassword('')
      pushToast('本机账号已删除 Local account deleted')
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  const masked = user ? maskEmail(user.email) : ''
  const actions = deleteMode ? <>
    <GhostButton onClick={() => { setDeleteMode(false); setPassword(''); setError('') }}>取消 Cancel</GhostButton>
    <PrimaryButton disabled={busy || !password} onClick={() => void removeAccount()}>确认删除 Delete account</PrimaryButton>
  </> : user ? <>
    <GhostButton onClick={() => void signOut()}>退出登录 Sign out</GhostButton>
    <GhostButton onClick={() => { setDeleteMode(true); setPassword(''); setError('') }}>删除账号 Delete</GhostButton>
    <PrimaryButton onClick={() => setOpen(false)}>完成 Done</PrimaryButton>
  </> : <>
    <GhostButton onClick={() => setOpen(false)}>取消 Cancel</GhostButton>
    <PrimaryButton disabled={busy || !status.available} onClick={() => void submit()}>{mode === 'register' ? '注册 Register' : '登录 Sign in'}</PrimaryButton>
  </>

  return <>
    <div className="account-menu">
      <button type="button" className="account-toggle" onClick={() => { setOpen(true); setError(''); setDeleteMode(false) }}>
        <span className="account-avatar" aria-hidden="true">{user ? user.nickname.slice(0, 1).toUpperCase() : '👤'}</span>
        <span>
          <strong>{user ? user.nickname : '邮箱登录 / 注册'}</strong>
          <small>{user ? masked : '仅本机，可选'}</small>
        </span>
      </button>
    </div>
    {open && <PlanDialog compact className="account-dialog" title="本机邮箱账号 Local email account" label="本机邮箱账号" onDismiss={() => { setOpen(false); setError(''); setDeleteMode(false) }} actions={actions}>
      {!status.available && <p role="alert">{status.error || '本机账号功能不可用 / Local account service unavailable'}</p>}
      {user ? <>
        <p className="caption">当前账号：<strong>{user.nickname}</strong>（{masked}）</p>
        <div className="form-row">
          <span className="lbl">昵称 Nickname</span>
          <span className="row-value" style={{ display: 'flex', gap: 8 }}>
            <input className="input" value={nicknameDraft} maxLength={20} onChange={e => setNicknameDraft(e.target.value)} aria-label="昵称 Nickname" />
            <GhostButton disabled={busy || !nicknameDraft.trim() || nicknameDraft === user.nickname} onClick={() => void saveNickname()}>保存 Save</GhostButton>
          </span>
        </div>
        {deleteMode ? <>
          <p className="caption">删除后本机账号及登录状态会被移除，工程文件不受影响。请输入密码确认。</p>
          <Field label="密码 Password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
        </> : <>
          <p className="caption">本机账号只保存在这台电脑，换电脑无法登录；忘记密码无法找回。</p>
        </>}
        {error && <p role="alert">{error}</p>}
      </> : <>
        <div className="account-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} onClick={() => { setMode('login'); setError('') }}>登录 Sign in</button>
          <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} onClick={() => { setMode('register'); setError('') }}>注册 Register</button>
        </div>
        <Field label="邮箱 Email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} value={email} onChange={e => setEmail(e.target.value)} />
        <Field label="密码 Password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={e => setPassword(e.target.value)} />
        {mode === 'register' && <>
          <Field label="确认密码 Confirm password" type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} />
          <Field label="昵称 Nickname（可选）" value={nickname} maxLength={20} onChange={e => setNickname(e.target.value)} />
        </>}
        <Checkbox label="记住登录 Keep me signed in" checked={remember} onChange={setRemember} />
        <p className="caption">账号只保存在这台电脑，不上传服务器。忘记密码只能删除账号后重新注册；不登录仍可正常使用。</p>
        {error && <p role="alert">{error}</p>}
      </>}
    </PlanDialog>}
  </>
}
