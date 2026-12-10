import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'

export function createWalkRendering(renderer: THREE.WebGLRenderer, source: THREE.Scene, camera: THREE.PerspectiveCamera, marker: THREE.Mesh) {
  const scene = new THREE.Scene()
  // Keep the editor scene's owner and environment intact across WebGL contexts.
  scene.children.push(source)
  scene.add(marker)
  scene.background = new THREE.Color('#deebf4')
  const hdr = renderer.extensions.has('EXT_color_buffer_float')
  const composer = hdr ? new EffectComposer(renderer) : null
  const ao = composer ? new GTAOPass(scene, camera, 1, 1) : null
  const output = composer ? new OutputPass() : null
  if (composer && ao && output) {
    const gl = renderer.getContext() as WebGL2RenderingContext
    const supported: Int32Array = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES)
    const samples = supported.find(count => count <= 4) ?? 0
    composer.renderTarget1.samples = composer.renderTarget2.samples = samples
    composer.addPass(new RenderPass(scene, camera))
    ao.updateGtaoMaterial({ radius: .48, thickness: .28, samples: 20 })
    ao.updatePdMaterial({ samples: 16, radius: 5 })
    ao.blendIntensity = .86
    composer.addPass(ao)
    composer.addPass(output)
  }
  let reflection: THREE.WebGLRenderTarget | undefined
  const windows: { position: THREE.Vector3; intensity: number }[] = []
  const fills: THREE.PointLight[] = []
  // Bound the shader's light count even on floors with many windows.
  function updateDaylight() {
    const distance = (w: typeof windows[number]) => w.position.distanceTo(camera.position)
    if (windows.length > fills.length) windows.sort((a, b) => distance(a) - distance(b))
    // Fade at the cutoff so crossing between two windows never swaps a bright light abruptly.
    const cutoff = windows.length > fills.length ? distance(windows[fills.length]) : Infinity
    fills.forEach((light, i) => {
      light.position.copy(windows[i].position)
      light.intensity = windows[i].intensity * THREE.MathUtils.smoothstep(cutoff - distance(windows[i]), 0, 1)
    })
  }
  return {
    prepare() {
      const sky = source.getObjectByName('scene-ambient') as THREE.HemisphereLight
      source.traverseVisible(object => {
        const opening = object.userData.daylight
        if (!opening || !Number.isFinite(opening.y) || !(opening.area > 0)) return
        const position = object.getWorldPosition(new THREE.Vector3())
        position.y += opening.y
        windows.push({ position, intensity: Math.min(opening.area, 4) * sky.intensity * 1.45 })
      })
      for (let i = 0; i < Math.min(4, windows.length); i++) {
        const light = new THREE.PointLight('#e6efff', 0, 6, 1.5)
        scene.add(light)
        fills.push(light)
      }
      updateDaylight()
      if (!hdr) return
      const probe = new THREE.PMREMGenerator(renderer)
      try {
        reflection = probe.fromScene(scene, 0, .08, camera.far, { size: 128, position: camera.position })
        scene.environment = reflection.texture
        scene.environmentIntensity = .55
      } finally { probe.dispose() }
    },
    resize(width: number, height: number) {
      composer?.setSize(width, height)
      const scale = Math.min(1, renderer.getPixelRatio() * .85)
      ao?.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
    },
    render() {
      if (windows.length > fills.length) updateDaylight()
      if (composer) composer.render()
      else renderer.render(scene, camera)
    },
    dispose() {
      reflection?.dispose()
      // GTAOPass r185 omits its AO and blend shaders from dispose().
      ao?.gtaoMaterial.dispose()
      ao?.blendMaterial.dispose()
      ao?.dispose()
      output?.dispose()
      composer?.dispose()
    },
  }
}
