import { CanvasTexture, Group, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three'

/** Canvas pixels for one world unit. */
const DENSITY = 200

interface LetteringOptions {
  align?: 'left' | 'right'
  color?: number
  font?: string
  size?: number
  track?: number
}

/** Type printed on a surface. `write` redraws it only when the words change. */
export const lettering = (words: string, options: LetteringOptions = {}) => {
  const {
    align = 'left',
    color = 0x9a_9a_9a,
    font = 'Host Grotesk',
    size = 0.26,
    track = 0,
  } = options

  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')

  const material = new MeshBasicMaterial({
    color,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    transparent: true,
  })

  const mesh = new Mesh(new PlaneGeometry(1, 1), material)
  const group = new Group()
  let written = ''

  // Always after the slab it is printed on.
  mesh.renderOrder = 3
  group.add(mesh)
  group.rotation.x = -Math.PI / 2

  const write = (next: string) => {
    if (next === written || !context) {
      return
    }

    written = next

    const style = () => {
      context.font = `500 ${size * DENSITY}px "${font}"`
      context.letterSpacing = `${track * size * DENSITY}px`
      context.fillStyle = '#fff'
    }

    style()

    const width = Math.ceil(context.measureText(next).width) + 12
    const height = Math.ceil(size * DENSITY * 1.5)

    // Resizing a canvas resets its context.
    canvas.width = width
    canvas.height = height
    style()
    context.fillText(next, 6, height * 0.72)

    material.map?.dispose()
    material.map = new CanvasTexture(canvas)
    material.map.colorSpace = SRGBColorSpace
    material.map.anisotropy = 16
    material.needsUpdate = true
    mesh.scale.set(width / DENSITY, height / DENSITY, 1)
    mesh.position.set(
      (align === 'left' ? width / 2 - 6 : 6 - width / 2) / DENSITY,
      (height * 0.22) / DENSITY,
      0.004,
    )
  }

  write(words)

  return { group, material, write }
}

export type Lettering = ReturnType<typeof lettering>

export const monoLettering = (words: string, options: LetteringOptions = {}) =>
  lettering(words, { font: 'Geist Mono', size: 0.245, track: 0.04, ...options })
