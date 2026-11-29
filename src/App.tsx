import SceneRoot from './three/SceneRoot'
import AppUI from './ui/AppUI'
import { useUI } from './ui/uiStore'

export default function App() {
  const hardscape = useUI(s => s.hardscape)
  return (
    <div className="app" data-hardscape={hardscape || undefined}>
      <AppUI />
      <div className="app-canvas" inert={hardscape === 'plan'} aria-hidden={hardscape === 'plan' || undefined}>
        <SceneRoot />
      </div>
    </div>
  )
}
