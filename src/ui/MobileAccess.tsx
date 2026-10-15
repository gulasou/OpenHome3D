import { useEffect, useState, type ReactNode, type FormEvent } from 'react'

export default function MobileAccess({ children }: { children: ReactNode }) {
  const [authorized, setAuthorized] = useState(false)
  const [checking, setChecking] = useState(true)
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    fetch('/api/mobile/session', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('连接失败，请确认电脑服务仍在运行。')
        const result = await response.json()
        if (active) setAuthorized(result.authorized === true)
      })
      .catch(() => { if (active) setError('连接失败，请确认电脑服务仍在运行。') })
      .finally(() => { if (active) setChecking(false) })
    return () => { active = false }
  }, [])

  async function connect(event: FormEvent) {
    event.preventDefault()
    setChecking(true)
    setError('')
    try {
      const response = await fetch('/api/mobile/session', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      })
      const result = await response.json()
      if (!response.ok || !result.authorized) throw new Error(result.error || '连接失败，请重试。')
      setCode('')
      setAuthorized(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : '连接失败，请确认电脑服务仍在运行。')
    } finally { setChecking(false) }
  }

  if (authorized) return children
  return <main className="mobile-access">
    <form className="mobile-access-card" onSubmit={connect} aria-busy={checking}>
      <img src={`${import.meta.env.BASE_URL}brand/apple-touch-icon.png`} width="72" height="72" alt="" />
      <h1>连接家居设计</h1>
      <p>输入电脑终端显示的访问码。手机和电脑需连接同一 Wi-Fi。</p>
      <label htmlFor="mobile-code">访问码 Access code</label>
      <input id="mobile-code" type="password" autoComplete="current-password" autoCapitalize="none" spellCheck={false}
        value={code} onChange={(event) => setCode(event.target.value)} required maxLength={64} />
      {error && <p role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={checking}>{checking ? '正在连接…' : '连接 Connect'}</button>
      <details><summary>添加到手机桌面</summary>
        <p>安卓：用 Chrome 打开，在菜单中选择“添加到主屏幕”或“安装应用”。</p>
        <p>iPhone：用 Safari 打开，点“分享”→“添加到主屏幕”。首次打开桌面图标时可能需要再次输入访问码。</p>
        <p>电脑需保持开机；方案保存在当前手机浏览器中。</p>
      </details>
    </form>
  </main>
}
