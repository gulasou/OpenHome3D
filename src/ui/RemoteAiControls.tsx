import { useState } from 'react'
import { REMOTE_AI_ENABLED } from '../lib/auth'
import { cancelRemoteAi, useRemoteProgress } from '../lib/remoteAiClient'
import type { RemoteAiKind } from '../lib/remoteAi'
import { GhostButton } from './components'
import { useUI } from './uiStore'

export default function RemoteAiControls({ kind }: { kind: RemoteAiKind }) {
  const message = useRemoteProgress(s => s[kind])
  const [busy, setBusy] = useState(false)
  const toast = useUI(s => s.pushToast)
  if (!REMOTE_AI_ENABLED) return null
  return <div className="remote-ai-controls">
    <p className="caption" role="status">{message ?? '远程 AI：登录后即可提交；由执行端处理，无需本机配置 Codex。'}</p>
    <GhostButton disabled={busy} onClick={() => {
      setBusy(true)
      void cancelRemoteAi(kind).then(stopped => toast(stopped ? '已请求取消你的任务' : '你没有此类待处理任务'))
        .catch(error => toast(error instanceof Error ? error.message : '取消失败')).finally(() => setBusy(false))
    }}>取消我的{kind === 'render' ? '渲染' : '识图'}任务 Cancel mine</GhostButton>
  </div>
}
