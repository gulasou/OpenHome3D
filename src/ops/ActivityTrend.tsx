import { useState } from 'react'
import type { DailyActivity } from '../lib/operations'

const metrics = {accounts:'新增账号', models:'素材送审', tickets:'新建工单'} as const
export type TrendMetric = keyof typeof metrics

export default function ActivityTrend({daily,metric,setMetric}: {
  daily?: DailyActivity[]; metric: TrendMetric; setMetric: (metric:TrendMetric)=>void
}) {
  const [selectedDay, setSelectedDay] = useState('')
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  if (!daily?.length) return <p>要查看每日趋势，请先在 Supabase 执行新版 operations.sql。</p>

  const active = daily.findIndex(d => d.day === selectedDay)
  const index = active >= 0 ? active : daily.length - 1
  const peak = Math.max(1, ...daily.map(d => d[metric]))
  const step = Math.max(1, Math.ceil(peak / 4))
  const levels = Math.ceil(peak / step)
  const x = (i: number) => 56 + 598 * i / Math.max(1, daily.length - 1)
  const y = (value: number) => 157 - 135 * value / (levels * step)
  const ticks = [0, Math.floor((daily.length-1)/2), daily.length-1]
  const hovered = hoverIndex === null ? undefined : daily[hoverIndex]
  const hitWidth = 598 / Math.max(1, daily.length - 1)
  const pointX = x(hoverIndex ?? 0)
  const pointY = hovered ? y(hovered[metric]) : 0

  return <section className="ops-trend" aria-label="每日趋势">
    <div className="ops-actions"><h3>每日趋势</h3>
      <label>指标 <select value={metric} onChange={e=>setMetric(e.target.value as TrendMetric)}>
        {Object.entries(metrics).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
    </div>
    <svg viewBox="0 0 686 185" role="img" aria-label={metrics[metric]+'每日折线图'}>
      {Array.from({length:levels+1},(_,i)=>i*step).map(value=><g key={value}>
        <line x1={56} x2={654} y1={y(value)} y2={y(value)} stroke="#d4d1c5"/>
        <text x={48} y={y(value)+4} textAnchor="end">{value}</text>
      </g>)}
      {ticks.map(i=><text key={i} x={x(i)} y={180} textAnchor="middle">{daily[i].day.slice(5)}</text>)}
      <defs><linearGradient id="trend-fill" x2="0" y2="1"><stop stopColor="#378573" stopOpacity=".22"/><stop offset="1" stopColor="#378573" stopOpacity=".02"/></linearGradient></defs>
      <polygon fill="url(#trend-fill)" points={x(0)+',157 '+daily.map((d,i)=>x(i)+','+y(d[metric])).join(' ')+' '+x(daily.length-1)+',157'}/>
      <polyline fill="none" stroke="#175f70" strokeWidth={3} points={daily.map((d,i)=>x(i)+','+y(d[metric])).join(' ')}/>
      <circle cx={x(index)} cy={y(daily[index][metric])} r={5} fill="#175f70"/>
      <g onPointerLeave={()=>setHoverIndex(null)} onPointerCancel={()=>setHoverIndex(null)}>
        {daily.map((d,i)=><rect key={d.day} x={x(i)-hitWidth/2} y={12}
          width={hitWidth} height={152} fill="transparent" onPointerEnter={()=>setHoverIndex(i)}/>)}
      </g>
      {hovered && <g role="tooltip" pointerEvents="none" className="ops-trend-tip">
        <circle cx={pointX} cy={pointY} r={5} fill="white" stroke="#175f70" strokeWidth={2}/>
        <g transform={`translate(${Math.max(4,Math.min(pointX-67,548))} ${pointY < 65 ? pointY+10 : pointY-59})`}>
          <rect width={134} height={49} rx={6} fill="#243d40"/>
          <text x={10} y={19}>{hovered.day}</text>
          <text x={10} y={39}>{metrics[metric]} {hovered[metric]}</text>
        </g>
      </g>}
    </svg>
    <label>查看日期 <input type="range" aria-label="查看日期" min={0} max={daily.length-1} value={index}
      aria-valuetext={daily[index].day} onChange={e=>setSelectedDay(daily[Number(e.target.value)].day)}/></label>
    <output>{daily[index].day} · {metrics[metric]} {daily[index][metric]}</output>
  </section>
}
