// Camera, sizing and the render loop of the hero. It draws only while the hero is on screen.
import { MathUtils, PCFShadowMap, PerspectiveCamera, WebGLRenderer } from 'three'
import { createSculpture } from './sculpture'

/** Committed, with the notification on its way: what a visitor who wants less motion sees. */
const POSTER = 4.42
const WIDE = 1000
const LOOK_AT = [0, -0.35, 2.3] as const

export interface Hero {
  dispose: () => void
}

/** Where the sculpture sits: beside the copy on a wide screen, alone and centred on a narrow one. */
const frameFor = ({ copy, height, width }: { copy: DOMRect; height: number; width: number }) => {
  if (innerWidth < WIDE) {
    return {
      azimuth: -24,
      elevation: 46,
      scale: Math.min(width / 11.5, height / 9.4),
      x: width / 2,
      y: height * 0.48,
    }
  }

  const roomy = Math.min(480, Math.max(0, width - 1440))
  const share = copy.width * (copy.width < 1100 ? 0.55 : 0.585) + roomy * 0.2
  const scale = Math.min(share / 10.9, (height * 0.84) / 9.9)

  return {
    azimuth: -30,
    elevation: 41,
    scale,
    x: Math.min(copy.left + copy.width * 0.752 + roomy * 0.07, width - 16 - scale * 5.85),
    y: height * 0.5,
  }
}

export const mountHero = (canvas: HTMLCanvasElement, copy: Element): Hero => {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches

  const renderer = new WebGLRenderer({
    alpha: true,
    antialias: true,
    canvas,
    powerPreference: 'high-performance',
  })

  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = PCFShadowMap
  renderer.setClearColor(0, 0)

  const { body, scene, update } = createSculpture(renderer)
  const camera = new PerspectiveCamera(15, 1, 1, 200)
  const aim = { x: 0, y: 0 }
  const lean = { x: 0, y: 0 }
  let onScreen = true
  let time = 0
  let last = 0
  let request = 0

  const frame = () => {
    const { height, width } = canvas.getBoundingClientRect()

    if (!width || !height) {
      return
    }

    renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1))
    renderer.setSize(width, height, false)

    const view = frameFor({ copy: copy.getBoundingClientRect(), height, width })
    const azimuth = MathUtils.degToRad(view.azimuth)
    const elevation = MathUtils.degToRad(view.elevation)
    const distance = height / view.scale / 2 / Math.tan(MathUtils.degToRad(camera.fov / 2))
    const [x, y, z] = LOOK_AT

    camera.aspect = width / height
    camera.position.set(
      x + distance * Math.cos(elevation) * Math.sin(azimuth),
      y + distance * Math.sin(elevation),
      z + distance * Math.cos(elevation) * Math.cos(azimuth),
    )
    camera.lookAt(x, y, z)
    camera.setViewOffset(width, height, width / 2 - view.x, height / 2 - view.y, width, height)
    camera.near = distance - 25
    camera.far = distance + 60
    camera.updateProjectionMatrix()
  }

  const draw = (float: number) => {
    lean.x += (aim.x - lean.x) * 0.045
    lean.y += (aim.y - lean.y) * 0.045
    body.rotation.set(lean.y * 0.035, lean.x * 0.06, 0)
    update(time, float)
    renderer.render(scene, camera)
  }

  const tick = (now: number) => {
    request = requestAnimationFrame(tick)

    const elapsed = Math.min(0.05, (now - last) / 1000 || 0)

    last = now

    if (onScreen) {
      time += elapsed
      draw(now / 1000)
    }
  }

  const follow = (event: PointerEvent) => {
    aim.x = (event.clientX / innerWidth) * 2 - 1
    aim.y = (event.clientY / innerHeight) * 2 - 1
  }

  const resized = new ResizeObserver(() => {
    frame()

    if (still) {
      time = POSTER
      draw(0)
    }
  })

  const seen = new IntersectionObserver(([entry]) => {
    onScreen = entry?.isIntersecting ?? true
  })

  frame()
  resized.observe(canvas)

  if (!still) {
    seen.observe(canvas)
    request = requestAnimationFrame(tick)

    if (matchMedia('(hover: hover)').matches) {
      addEventListener('pointermove', follow, { passive: true })
    }
  }

  return {
    dispose: () => {
      cancelAnimationFrame(request)
      removeEventListener('pointermove', follow)
      resized.disconnect()
      seen.disconnect()
      renderer.dispose()
    },
  }
}
