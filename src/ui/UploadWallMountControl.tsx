import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { UploadWallMount } from '../models/registry'
import { fitModelBox } from '../three/modelFit'
import { Checkbox, GhostButton } from './components'

/** Same uniform fitting and grounding as EdgedModel, before the installation turn. */
export function uploadMountBounds(source: THREE.Object3D, footprint: [number, number]) {
  source.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(source), size = box.getSize(new THREE.Vector3())
  if (![size.x,size.y,size.z].every(v => Number.isFinite(v) && v > 0)) throw new Error('模型尺寸无效，无法设置壁挂')
  return fitModelBox(box, footprint)
}

export default function UploadWallMountControl({ source, footprint, value, onChange, onError, preview = false }: {
  source: THREE.Object3D | null; footprint: [number,number]; value: UploadWallMount | null
  onChange?: (config: UploadWallMount | null) => void; onError: (error: string) => void
  preview?: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const resetView = useRef<(() => void) | null>(null)
  const [error,setError] = useState<string | null>(null)
  const report = useRef(onError); report.current = onError
  useEffect(() => {
    if (!source || !(preview || value) || !host.current) return
    let renderer: THREE.WebGLRenderer | undefined, wall: THREE.Mesh | undefined, observer: ResizeObserver | undefined, controls: OrbitControls | undefined
    try {
      source.updateMatrixWorld(true)
      const fit = fitModelBox(new THREE.Box3().setFromObject(source), footprint), turn = value?.turn ?? 0
      if (!fit.size.every(Number.isFinite) || Math.max(...fit.size) <= 0) throw new Error('模型尺寸无效，无法预览')
      const scene = new THREE.Scene(), normalized = new THREE.Group(), rotated = new THREE.Group()
      normalized.scale.setScalar(fit.scale)
      normalized.position.copy(fit.offset)
      normalized.add(clone(source));rotated.add(normalized);rotated.rotation.y=turn*Math.PI/2;scene.add(rotated)
      const [w,h,d] = turn % 2 ? [fit.size[2],fit.size[1],fit.size[0]] : fit.size
      if (value) {
        wall = new THREE.Mesh(new THREE.BoxGeometry(w*1.5,h*1.4,.02),new THREE.MeshStandardMaterial({color:'#dfd4c2'}))
        wall.position.set(0,h/2,-d/2-.02);scene.add(wall)
      }
      scene.add(new THREE.HemisphereLight(0xffffff,0x888888,2))
      const light=new THREE.DirectionalLight(0xffffff,3);light.position.set(2,4,3);scene.add(light)
      renderer=new THREE.WebGLRenderer({antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.setClearColor('#faf3e4')
      renderer.domElement.setAttribute('aria-label',value ? '壁挂方向预览 Wall mounting preview' : '模型预览 Model preview')
      host.current.appendChild(renderer.domElement)
      const camera=new THREE.PerspectiveCamera(40,1,.001,1000)
      const render=()=>renderer!.render(scene,camera)
      controls=new OrbitControls(camera,renderer.domElement);controls.enablePan=false
      controls.addEventListener('change',render)
      const fitView=()=>{
        const width=host.current?.clientWidth??300,height=240
        renderer!.setSize(width,height);camera.aspect=width/height
        const distance=Math.max(w,h,d)*2.6/Math.min(camera.aspect,1)
        camera.far=Math.max(1000,distance*20)
        controls!.minDistance=distance*.2;controls!.maxDistance=distance*6;controls!.target.set(0,h/2,0)
        camera.position.set(distance*.65,h/2+distance*.25,distance);camera.lookAt(0,h/2,0);camera.updateProjectionMatrix()
        controls!.update();render()
      }
      resetView.current=fitView
      fitView();observer=new ResizeObserver(fitView);observer.observe(host.current);setError(null)
    } catch(e) { const message=e instanceof Error?e.message:String(e);setError(message);report.current(message) }
    return ()=>{
      resetView.current=null;observer?.disconnect();controls?.dispose();renderer?.domElement.remove();renderer?.dispose();renderer?.forceContextLoss()
      wall?.geometry.dispose();(wall?.material as THREE.Material | undefined)?.dispose()
    }
  },[source,footprint[0],footprint[1],value?.turn,!!value,preview])
  return <div className="wall-mount-controls">
    {onChange && <Checkbox label="允许壁挂 Allow wall mounting" checked={!!value} onChange={enabled=>{
      if (!enabled) { onChange(null);return }
      if (!source) return
      try { onChange({turn:0,size:uploadMountBounds(source,footprint).size}) } catch(e) { const message=String(e);setError(message);onError(message) }
    }}/>}
    {(preview||value)&&<>
      <div ref={host} style={{width:'100%',height:240,overflow:'hidden'}}/>
      <GhostButton onClick={()=>resetView.current?.()}>恢复视角 Reset view</GhostButton>
      <p className="caption">拖动旋转，滚轮缩放。预览操作不会改变模型的摆放方向或尺寸。</p>
    </>}
    {value&&onChange&&<>
      <GhostButton disabled={!source} onClick={()=>onChange({...value,turn:((value.turn+1)%4) as UploadWallMount['turn']})}>旋转 90° Rotate · {value.turn*90}°</GhostButton>
      <p className="caption">让模型背面贴向预览中的墙。此设置适用于这个模型的所有实例。</p>
    </>}
    {error&&<p role="alert">{error}</p>}
  </div>
}
