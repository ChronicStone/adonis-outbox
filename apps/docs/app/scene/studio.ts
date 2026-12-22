import type { BufferGeometry, Material, Texture, WebGLRenderer } from 'three'
import {
  AmbientLight,
  CanvasTexture,
  Color,
  DirectionalLight,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  PMREMGenerator,
  PointLight,
  Scene,
} from 'three'

type Spot = [x: number, y: number, z: number]

const softbox = (size: [width: number, height: number], intensity: number, at: Spot) => {
  const mesh = new Mesh(
    new PlaneGeometry(...size),
    new MeshBasicMaterial({
      color: new Color(intensity, intensity, intensity),
      side: DoubleSide,
    }),
  )

  mesh.position.set(...at)
  mesh.lookAt(0, 0, 0)

  return mesh
}

/** Three softboxes in a black room. The chamfers pick them up. */
const reflections = (renderer: WebGLRenderer): Texture => {
  const room = new Scene()

  room.background = new Color(0x06_06_06)
  room.add(
    softbox([9, 5], 5, [-3, 9, -7]),
    softbox([3, 9], 2.4, [-10, 3, 3]),
    softbox([12, 2], 1.1, [6, 3.5, 10]),
  )

  const generator = new PMREMGenerator(renderer)
  const { texture } = generator.fromScene(room, 0.03)

  generator.dispose()

  return texture
}

/** A soft pool of shade below: the sculpture floats, it does not stand. */
const shade = () => {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  const unit = 32
  const aside = 2000

  canvas.width = 640
  canvas.height = 640

  if (context) {
    // Only the shadow lands on the canvas. The boxes that cast it are drawn far outside.
    context.shadowColor = 'rgba(0,0,0,.8)'
    context.shadowBlur = 74
    context.shadowOffsetX = aside

    for (const [from, to] of [
      [-2.5, 3.2],
      [5.2, 7.2],
    ] as const) {
      context.fillRect(
        320 - 3.3 * unit - aside,
        320 + (from - 2.3) * unit,
        6.6 * unit,
        (to - from) * unit,
      )
    }
  }

  const mesh = new Mesh(
    new PlaneGeometry(20, 20),
    new MeshBasicMaterial({ depthWrite: false, map: new CanvasTexture(canvas), transparent: true }),
  )

  mesh.rotation.x = -Math.PI / 2
  mesh.position.set(0.7, -3, 2.9)
  mesh.renderOrder = -1

  return mesh
}

export const createStudio = (renderer: WebGLRenderer) => {
  const scene = new Scene()
  const key = new DirectionalLight(0xff_ff_ff, 1.35)
  // A near lamp over the far corner, so every face falls off toward the viewer.
  const lamp = new PointLight(0xff_ff_ff, 150, 0, 2)
  const fill = new DirectionalLight(0xff_ff_ff, 0.75)

  key.position.set(-9, 24, -7)
  key.target.position.set(0, 0, 2)
  key.castShadow = true
  Object.assign(key.shadow.camera, {
    bottom: -10,
    far: 60,
    left: -10,
    near: 1,
    right: 10,
    top: 10,
  })
  key.shadow.mapSize.set(2048, 2048)
  key.shadow.radius = 5
  key.shadow.bias = -0.0004
  key.shadow.normalBias = 0.02
  lamp.position.set(-3.5, 7.5, -4.5)
  fill.position.set(3, 5, 14)

  scene.environment = reflections(renderer)
  scene.add(key, key.target, lamp, fill, new AmbientLight(0xff_ff_ff, 0.2), shade())

  return scene
}

export const surface = (color: number, roughness: number, environment: number) =>
  new MeshStandardMaterial({ color, envMapIntensity: environment, metalness: 0, roughness })

export const solid = (geometry: BufferGeometry, material: Material) => {
  const mesh = new Mesh(geometry, material)

  mesh.castShadow = true
  mesh.receiveShadow = true

  return mesh
}
