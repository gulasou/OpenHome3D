import * as THREE from 'three'
import type { RootState } from '@react-three/fiber'
import { useStore } from '../state/store'
import { usePanoramaCapture } from './panoramaState'
import { textureToken } from './WallTexture'
import { tourRooms, viewpointFits, type PanoramaTour, type TourNode } from '../lib/panorama'

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

/** Longitude zero faces -Z, positive longitude turns toward +X; pitch is positive up. */
export function renderPanorama(gl: THREE.WebGLRenderer, scene: THREE.Scene, position: [number, number, number]): string {
  const cube = new THREE.WebGLCubeRenderTarget(1024, { type: THREE.HalfFloatType, generateMipmaps: false })
  const output = new THREE.WebGLRenderTarget(2048, 1024, { depthBuffer: false })
  const geometry = new THREE.PlaneGeometry(2, 2)
  const material = new THREE.ShaderMaterial({
    uniforms: { map: { value: cube.texture }, toneMappingExposure: { value: gl.toneMappingExposure }, useTone: { value: gl.toneMapping !== THREE.NoToneMapping } },
    vertexShader: 'varying vec2 uvOut; void main(){ uvOut=uv; gl_Position=vec4(position.xy,0.,1.); }',
    fragmentShader: `uniform samplerCube map; uniform bool useTone; varying vec2 uvOut;
      #include <tonemapping_pars_fragment>
      void main(){
        float yaw=(uvOut.x-.5)*6.28318530718, pitch=(uvOut.y-.5)*3.14159265359;
        vec3 dir=vec3(sin(yaw)*cos(pitch),sin(pitch),-cos(yaw)*cos(pitch));
        vec3 color=textureCube(map,dir).rgb;
        if(useTone) color=ACESFilmicToneMapping(color);
        color=mix(color*12.92,1.055*pow(max(color,vec3(0.)),vec3(1./2.4))-.055,step(vec3(.0031308),color));
        gl_FragColor=vec4(color,1.);
      }`,
    depthTest: false, depthWrite: false, toneMapped: false,
  })
  const convert = new THREE.Scene()
  convert.add(new THREE.Mesh(geometry, material))
  const saved = { target: gl.getRenderTarget(), face: gl.getActiveCubeFace(), mip: gl.getActiveMipmapLevel(),
    viewport: gl.getViewport(new THREE.Vector4()), scissor: gl.getScissor(new THREE.Vector4()), scissorTest: gl.getScissorTest(),
    autoClear: gl.autoClear, clear: gl.getClearColor(new THREE.Color()), alpha: gl.getClearAlpha(), xr: gl.xr.enabled, background: scene.background }
  try {
    gl.xr.enabled = false; gl.autoClear = true; gl.setScissorTest(false)
    gl.setClearColor('#fff6e8', 1)
    if (!scene.background) scene.background = new THREE.Color('#fff6e8')
    const camera = new THREE.CubeCamera(.03, 1000, cube)
    camera.position.fromArray(position)
    camera.update(gl, scene)
    gl.setRenderTarget(output); gl.render(convert, new THREE.Camera())
    const pixels = new Uint8Array(2048 * 1024 * 4)
    gl.readRenderTargetPixels(output, 0, 0, 2048, 1024, pixels)
    const canvas = document.createElement('canvas'); canvas.width = 2048; canvas.height = 1024
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法创建全景图片')
    const data = context.createImageData(2048, 1024)
    for (let y = 0; y < 1024; y++) data.data.set(pixels.subarray((1023 - y) * 8192, (1024 - y) * 8192), y * 8192)
    context.putImageData(data, 0, 0)
    return canvas.toDataURL('image/jpeg', .92)
  } finally {
    scene.background = saved.background
    gl.xr.enabled = saved.xr; gl.autoClear = saved.autoClear; gl.setClearColor(saved.clear, saved.alpha)
    gl.setRenderTarget(saved.target, saved.face, saved.mip); gl.setViewport(saved.viewport); gl.setScissor(saved.scissor); gl.setScissorTest(saved.scissorTest)
    geometry.dispose(); material.dispose(); cube.dispose(); output.dispose()
  }
}

export async function waitForPanoramaAssets(root: RootState, levelId: string, signal: AbortSignal) {
  const state = useStore.getState()
  const expected = state.furniture.filter(f => !state.home.architecture || state.home.architecture.spaces.some(s => s.id === f.roomId && s.levelId === levelId))
  const deadline = performance.now() + 60_000
  let readyFrames = 0
  while (readyFrames < 3) {
    root.get().invalidate()
    await frame(); signal.throwIfAborted()
    if (usePanoramaCapture.getState().error) throw new Error(`模型加载失败：${usePanoramaCapture.getState().error}`)
    const scene = root.get().scene
    const textureReady = (['wall', 'floor', 'ceiling'] as const).every(surface => {
      const texture = scene.getObjectByName(`${surface}-texture-assets`)?.userData
      if (texture?.error) throw new Error(`${surface === 'ceiling' ? '天花板' : surface === 'wall' ? '墙面' : '地板'}贴图加载失败：${texture.error}`)
      const field = `${surface}Texture` as const
      const refs = [state[field], ...state.home.rooms.filter(r => !state.home.architecture || state.home.architecture.spaces.some(s => s.id === r.id && s.levelId === levelId))
        .map(r => state.roomFinishes[r.id]?.[field])]
      return refs.every(ref => {
        if (!ref) return true
        const asset = texture?.textures?.[textureToken(ref)]
        if (asset?.error) throw new Error(`房间贴图加载失败：${asset.error}`)
        return !!asset?.texture
      })
    })
    const ready = textureReady && !!scene.getObjectByName(`panorama-level:${levelId}`) && expected.every(item => {
      let meshes = 0
      scene.getObjectByName(`furniture:${item.id}`)?.traverse(obj => { if ((obj as THREE.Mesh).isMesh) meshes++ })
      return meshes > 0
    })
    readyFrames = ready ? readyFrames + 1 : 0
    if (performance.now() > deadline) throw new Error('家具模型或贴图尚未加载完成，请检查资源后重试')
  }
}

export async function captureTour(root: RootState, nodes: Omit<TourNode, 'image' | 'hotspots'>[], signal: AbortSignal, progress: (done: number) => void): Promise<PanoramaTour> {
  if (usePanoramaCapture.getState().levelId !== null) throw new Error('全景正在生成')
  const state = useStore.getState(), rooms = tourRooms(state.home, state.wallHeight)
  const results: TourNode[] = []
  try {
    for (const node of nodes) {
      signal.throwIfAborted()
      const room = rooms.find(r => r.room.id === node.id)
      if (!room || !viewpointFits(state.home, state.furniture, room, [node.position[0], node.position[2]])) throw new Error(`${node.name} 的观看点不可用`)
      usePanoramaCapture.setState({ levelId: node.levelId, error: null })
      await waitForPanoramaAssets(root, node.levelId, signal)
      const { gl, scene } = root.get()
      if (gl.getContext().isContextLost()) throw new Error('显卡连接已中断，请刷新后重试')
      const image = renderPanorama(gl, scene, node.position)
      await frame(); signal.throwIfAborted()
      results.push({ ...node, image, hotspots: [] }); progress(results.length)
    }
    return { format: 'home3d-tour', version: 1, nodes: results }
  } finally {
    usePanoramaCapture.setState({ levelId: null, error: null })
    await frame(); await frame()
  }
}
