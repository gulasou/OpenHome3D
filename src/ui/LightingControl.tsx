import { Checkbox } from './components'
import { useUI } from './uiStore'

export default function LightingControl() {
  const lighting = useUI(s => s.lighting)
  const setLighting = useUI(s => s.setLighting)
  const resetLighting = useUI(s => s.resetLighting)
  return (
    <details className="lighting-control">
      <summary>光照调试 Lighting</summary>
      <p className="hint">实时预览，刷新恢复默认，不随工程保存。已有全景需重新生成。</p>
      {([
        ['ambient', '环境亮度 Ambient', 0, 4, .05, ''],
        ['intensity', '主光亮度 Sun', 0, 6, .1, ''],
        ['direction', '光照方向 Direction', -180, 180, 5, '°'],
        ['height', '光源高度 Height', 1, 30, .5, ' m'],
      ] as const).map(([key, label, min, max, step, unit]) => (
        <label className="lighting-slider" key={key}>
          <span>{label}<output>{lighting[key]}{unit}</output></span>
          <input type="range" aria-label={label} min={min} max={max} step={step}
            value={lighting[key]} onChange={e => setLighting({ [key]: e.target.valueAsNumber })} />
        </label>
      ))}
      <label className="wall-color-control">
        主光颜色 Light color
        <input type="color" aria-label="主光颜色 Light color" value={lighting.color}
          onChange={e => setLighting({ color: e.target.value })} />
      </label>
      <Checkbox label="主光阴影 Shadows" checked={lighting.shadows} onChange={shadows => setLighting({ shadows })} />
      <button type="button" className="btn btn-ghost wall-color-reset" onClick={resetLighting}>恢复默认光照 Reset lighting</button>
    </details>
  )
}
