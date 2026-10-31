import * as THREE from 'three'

/** Uniform footprint fit shared by the scene and upload installation preview. */
export function fitModelBox(box: THREE.Box3, footprint: [number, number], hang = false) {
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3())
  const scale = Math.min(size.x > 1e-6 ? footprint[0] / size.x : 1, size.z > 1e-6 ? footprint[1] / size.z : 1)
  return {
    scale, size: size.multiplyScalar(scale).toArray() as [number, number, number],
    offset: new THREE.Vector3(-center.x * scale, hang ? -box.max.y * scale : -box.min.y * scale, -center.z * scale),
  }
}
