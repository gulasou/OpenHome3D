import { useState } from 'react'
import { useStore } from '../state/store'
import { GhostButton, Section } from './components'

export default function DesignVariants() {
  const designs = useStore(s => s.designs)
  const activeId = useStore(s => s.activeDesignId)
  const furniture = useStore(s => s.furniture)
  const [name, setName] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const active = designs.find(d => d.id === activeId)
  return <Section title="装修对比 Compare" collapsible>
    <div className="design-variants">
      {designs.length > 0 && <div className="design-list" aria-label="装修方案列表">
        {designs.map(d => <button type="button" className="btn btn-ghost" key={d.id} aria-pressed={d.id === activeId}
          data-design={d.id} onClick={() => { setName(null); setDeleting(null); useStore.getState().selectDesign(d.id) }}>
          <strong>{d.name}</strong><span>{(d.id === activeId ? furniture : d.scene.furniture).length} 件家具{d.id === activeId ? ' · 当前' : ''}</span>
        </button>)}
      </div>}
      <GhostButton onClick={() => { setName(null); setDeleting(null); useStore.getState().duplicateDesign() }}>复制为新方案 Duplicate</GhostButton>
      {active && <>
        <label className="lbl">当前方案名称 Name
          <input className="input" aria-label="当前装修方案名称" maxLength={40} value={name ?? active.name}
            onChange={e => setName(e.target.value)} onBlur={e => { useStore.getState().renameDesign(active.id, e.target.value); setName(null) }}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = active.name; e.currentTarget.blur() } }} />
        </label>
        {designs.length > 1 && <GhostButton onClick={() => setDeleting(active.id)}>删除当前方案 Delete</GhostButton>}
      </>}
      {deleting && designs.some(d => d.id === deleting) && <div className="design-delete" role="group" aria-label="确认删除装修方案">
        <p>删除“{designs.find(d => d.id === deleting)!.name}”？删除后可撤销。</p>
        <div className="btn-row"><GhostButton onClick={() => { useStore.getState().removeDesign(deleting); setDeleting(null); setName(null) }}>确认删除</GhostButton>
          <GhostButton onClick={() => setDeleting(null)}>取消</GhostButton></div>
      </div>}
      <p className="caption">复制后分别修改家具与装修，点击方案保持当前视角对比。修改自动记住；“保存工程”包含全部方案。新建或导入户型会开始新的方案组。</p>
    </div>
  </Section>
}
