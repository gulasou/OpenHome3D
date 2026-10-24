import { Float32BufferAttribute, type BufferGeometry } from 'three'

/** Wall-local metres: X follows the wall, Y is height; split pieces share their origin. */
export function wallTextureUV<T extends BufferGeometry>(geometry: T, offset: [number, number, number] = [0, 0, 0]): T {
  const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal'), uv = new Float32Array(p.count * 2)
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) + offset[0], y = p.getY(i) + offset[1], z = p.getZ(i) + offset[2]
    const nx = n.getX(i), ny = n.getY(i), nz = n.getZ(i)
    if (Math.abs(ny) > Math.max(Math.abs(nx), Math.abs(nz))) {
      uv[i * 2] = x; uv[i * 2 + 1] = z
    } else {
      uv[i * 2] = Math.abs(nz) >= Math.abs(nx) ? (nz >= 0 ? x : -x) : (nx >= 0 ? -z : z)
      uv[i * 2 + 1] = y
    }
  }
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2))
  return geometry
}
