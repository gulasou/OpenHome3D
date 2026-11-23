import * as THREE from 'three'

export function disposeModel(root: THREE.Object3D) {
  const resources=new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>()
  root.traverse(o=>{
    const m=o as THREE.Mesh;if(!m.isMesh)return;resources.add(m.geometry)
    for(const material of Array.isArray(m.material)?m.material:[m.material]) {
      resources.add(material);for(const v of Object.values(material))if(v instanceof THREE.Texture)resources.add(v)
    }
  });resources.forEach(r=>r.dispose())
}
