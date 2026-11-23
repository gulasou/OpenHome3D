import { useEffect,useState } from 'react'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { Object3D } from 'three'
import { LoadingManager } from 'three'
import { cloudModelRequest } from '../lib/auth'
import { parseCloudModel } from '../lib/cloudModels'
import { disposeModel } from '../three/disposeModel'
import UploadWallMountControl from '../ui/UploadWallMountControl'
import { readableError } from '../ui/OperationsCommon'

export default function ModelPreview({id,user}:{id:string;user:string}) {
  const [model,setModel]=useState<{source:Object3D;footprint:[number,number]}>(),[error,setError]=useState('')
  useEffect(()=>{
    let live=true,owned:Object3D|undefined
    void (async()=>{
      const result=await cloudModelRequest('download',{id,userId:user})
      if(!live)return
      const {def,blob}=parseCloudModel(result.json)
      const manager=new LoadingManager()
      manager.setURLModifier(url=>{if(!url.startsWith('blob:') && !url.startsWith('data:'))throw new Error('模型引用了外部文件');return url})
      const {scene}=await new GLTFLoader(manager).parseAsync(await blob.arrayBuffer(),'')
      if(!live){disposeModel(scene);return}
      owned=scene;setModel({source:scene,footprint:def.footprint})
    })().catch(e=>{if(live)setError(readableError(e))})
    return ()=>{live=false;if(owned)disposeModel(owned)}
  },[id,user])
  return error?<p role="alert">{error}</p>:model?<UploadWallMountControl {...model} value={null} preview onError={setError}/>:<p>正在读取模型…</p>
}
