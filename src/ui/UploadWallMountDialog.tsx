import { useEffect, useState } from 'react'
import { get } from 'idb-keyval'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { ModelDef, UploadWallMount } from '../models/registry'
import { useStore } from '../state/store'
import { MODEL_BLOB_KEY } from '../three/runtime'
import PlanDialog from './PlanDialog'
import UploadWallMountControl from './UploadWallMountControl'
import { GhostButton, PrimaryButton } from './components'

function disposeModel(root: THREE.Object3D) {
  const resources=new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>()
  root.traverse(o=>{
    const m=o as THREE.Mesh;if(!m.isMesh)return;resources.add(m.geometry)
    for(const material of Array.isArray(m.material)?m.material:[m.material]) {
      resources.add(material);for(const v of Object.values(material))if(v instanceof THREE.Texture)resources.add(v)
    }
  });resources.forEach(r=>r.dispose())
}
export default function UploadWallMountDialog({ model,onClose }: {model:ModelDef;onClose:()=>void}) {
  const [source,setSource]=useState<THREE.Object3D | null>(null)
  const [draft,setDraft]=useState<UploadWallMount | null>(model.wallMountConfig??null)
  const [error,setError]=useState<string | null>(null)
  const [loadFailed,setLoadFailed]=useState(false)
  useEffect(()=>{
    let alive=true,owned:THREE.Object3D | undefined
    void (async()=>{
      const blob=await get<Blob>(MODEL_BLOB_KEY(model.id))
      if(!blob)throw new Error('模型文件缺失，请重新上传')
      const result=await new GLTFLoader().parseAsync(await blob.arrayBuffer(),'')
      if(!alive){disposeModel(result.scene);return}
      owned=result.scene;setSource(owned)
    })().catch(e=>{if(alive){setError(String(e));setLoadFailed(true)}})
    return()=>{alive=false;if(owned)disposeModel(owned)}
  },[model.id])
  return <PlanDialog compact title={`${model.name} · 壁挂设置`} label="上传模型壁挂设置" onDismiss={onClose} actions={<>
    <GhostButton onClick={onClose}>取消 Cancel</GhostButton>
    <PrimaryButton disabled={!source||loadFailed} onClick={()=>{
      if(useStore.getState().setUploadWallMount(model.id,draft))onClose()
      else setError(useStore.getState().structureNotice??'无法保存壁挂设置')
    }}>保存设置 Save settings</PrimaryButton>
  </>}>
    {!source&&!loadFailed&&<p>正在加载模型…</p>}
    {error&&<p role="alert">{error}</p>}
    {source&&<UploadWallMountControl source={source} footprint={model.footprint} value={draft} onChange={setDraft} onError={message=>{setError(message);setLoadFailed(true)}}/>}
  </PlanDialog>
}
