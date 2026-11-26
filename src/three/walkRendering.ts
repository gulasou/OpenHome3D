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
    ao.updateGtaoMaterial({ radius: .30, thickness: .22, samples: 12 })
    ao.updatePdMaterial({ samples: 12, radius: 4 })
    ao.blendIntensity = .64
    composer.addPass(ao)
    composer.addPass(output)
  }
  let reflection: THREE.WebGLRenderTarget | undefined
  return {
    prepare() {
      if (!hdr) return
      const probe = new THREE.PMREMGenerator(renderer)
      try {
        reflection = probe.fromScene(scene, 0, .08, camera.far, { size: 64, position: camera.position })
        scene.environment = reflection.texture
        scene.environmentIntensity = .55
      } finally { probe.dispose() }
    },
    resize(width: number, height: number) {
      composer?.setSize(width, height)
      const scale = renderer.getPixelRatio() * .5
      ao?.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
    },
    render() {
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
