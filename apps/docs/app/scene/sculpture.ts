// The hero sculpture: one Postgres transaction, two interlocking rows, a notify line, a worker.
// The chamber's top face is y = 0, x runs along the text, z runs toward the viewer.
import type { MeshStandardMaterial, Object3D, WebGLRenderer } from 'three'
import { Color, Group, Mesh, MeshDepthMaterial, PlaneGeometry, RGBADepthPacking } from 'three'
import { glide, lerp, through } from './ease'
import type { Point } from './geometry'
import { plate, rect, rounded, ROW_OUTLINE, TASK_OUTLINE } from './geometry'
import type { Lettering } from './lettering'
import { lettering, monoLettering } from './lettering'
import { lightLine } from './light'
import { createStudio, solid, surface } from './studio'

/** One loop, in seconds. */
const LOOP = 9.8
const WELL_DEPTH = 0.5
const SLAB = 0.42
const RIM = 2.98

/** Where the boundary line runs around the well. */
const EDGE = 0.17
const DISC: Point = [0, 6.25]
const DISC_RADIUS = 0.62

const DITHER =
  'void main() { if (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) > fade) discard;'

const GRAY = new Color(0x7c_7c_7c)
const WHITE = new Color(0xff_ff_ff)

const put = <TObject extends Object3D>(object: TObject, x: number, y: number, z: number) => {
  object.position.set(x, y, z)

  return object
}

/** A slab with type on it. It fades as one object: surface, type and shadow together. */
const createSlab = (
  outline: readonly Point[],
  material: MeshStandardMaterial,
  labels: readonly Lettering[],
) => {
  const mesh = solid(plate(outline, SLAB, { bevel: 0.028, inset: 0.006, radius: 0.07 }), material)
  const group = new Group()
  const shadow = { value: 1 }
  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking })

  depth.onBeforeCompile = (shader) => {
    shader.uniforms.fade = shadow
    shader.fragmentShader = `uniform float fade;\n${shader.fragmentShader.replace('void main() {', DITHER)}`
  }

  material.transparent = true
  mesh.customDepthMaterial = depth
  mesh.renderOrder = 1
  group.add(mesh, ...labels.map((label) => label.group))

  const fade = (opacity: number, ink: number) => {
    shadow.value = opacity
    group.visible = opacity > 0.004
    material.opacity = opacity

    for (const label of labels) {
      label.material.opacity = ink
    }
  }

  return { fade, group }
}

/** The boundary, from the front centre round to it: both halves meet where the conduit begins. */
const boundaryPath = (): Point[] => {
  const outline = rounded(rect([-2.88 - EDGE, -2.18 - EDGE], [2.88 + EDGE, 2.18 + EDGE]), 0.2, 10)

  const cut = outline.findIndex(([x, z], index) => {
    const [nextX = 0] = outline[(index + 1) % outline.length] ?? []

    return z > 2 && nextX < 0 && x > 0
  })

  return [[0, 2.18 + EDGE], ...outline.slice(cut + 1), ...outline.slice(0, cut + 1)]
}

const ringPath = () =>
  Array.from({ length: 97 }, (_, index): Point => {
    const angle = -Math.PI / 2 + (index / 96) * Math.PI * 2

    return [DISC[0] + Math.cos(angle) * DISC_RADIUS, DISC[1] + Math.sin(angle) * DISC_RADIUS]
  })

const checkPath = (): Point[] => {
  const corners: Point[] = [
    [-0.2, DISC[1] + 0.01],
    [-0.06, DISC[1] + 0.16],
    [0.22, DISC[1] - 0.17],
  ]

  return corners.flatMap((corner, index): Point[] => {
    const next = corners[index + 1]

    return next
      ? Array.from({ length: 12 }, (_, step): Point => [
          lerp(corner[0], next[0], step / 12),
          lerp(corner[1], next[1], step / 12),
        ])
      : [corner]
  })
}

const createBody = () => {
  const body = new Group()
  const shell = surface(0x1e_1e_1e, 0.5, 0.7)
  const core = surface(0x17_17_17, 0.5, 0.7)
  const chamber = rect([-3.6, -2.85], [3.6, 3.4])
  const worker = rect([-3.6, 5.05], [3.6, 7.45])
  const lid = { bevel: 0.05, radius: 0.34 }
  const floor = new Mesh(new PlaneGeometry(6, 4.6), surface(0x0d_0d_0d, 0.9, 0.15))

  floor.rotation.x = -Math.PI / 2
  floor.position.y = -WELL_DEPTH
  floor.receiveShadow = true

  body.add(
    solid(plate(chamber, 0.72, { ...lid, hole: rect([-2.88, -2.18], [2.88, 2.18]) }), shell),
    put(solid(plate(chamber, 0.62, { ...lid, inset: 0.07 }), core), 0, -0.74, 0),
    floor,
    put(solid(plate(rect([-1.32, 3.3], [1.32, 5.15]), 0.2, { radius: 0.02 }), core), 0, -0.02, 0),
    solid(plate(worker, 0.72, lid), shell),
    put(solid(plate(worker, 0.62, { ...lid, inset: 0.07 }), core), 0, -0.74, 0),
  )

  return body
}

const createLines = () => {
  const wire = Array.from({ length: 40 }, (_, index): Point => [
    0,
    lerp(2.18 + EDGE, DISC[1] - DISC_RADIUS, index / 39),
  ])

  return {
    boundary: lightLine(boundaryPath(), { base: 0.13, closed: true, mirror: true, width: 0.028 }),
    boundaryGlow: lightLine(boundaryPath(), {
      closed: true,
      mirror: true,
      soft: true,
      width: 0.34,
    }),
    check: lightLine(checkPath(), { base: 0, width: 0.05 }),
    cord: lightLine(wire, { base: 0.2, tail: 0.5, width: 0.03 }),
    cordGlow: lightLine(wire, { soft: true, tail: 0.5, width: 0.5 }),
    ring: lightLine(ringPath(), { base: 0.2, width: 0.034 }),
    ringGlow: lightLine(ringPath(), { soft: true, width: 0.36 }),
  }
}

export const createSculpture = (renderer: WebGLRenderer) => {
  const scene = createStudio(renderer)
  const body = createBody()
  const lines = createLines()

  const verdict = monoLettering('BEGIN', { align: 'right' })
  const status = monoLettering('SKIP LOCKED', { align: 'right' })
  const invoice = lettering('INV-2041', { color: 0xf0_f0_f0, size: 0.56, track: -0.03 })
  const invoices = lettering('invoices', { color: 0xa8_a8_a8 })
  const table = lettering('outbox_task', { color: 0x66_66_66 })
  const kind = lettering('invoice.send', { color: 0x10_10_10, size: 0.56, track: -0.03 })
  const taskState = monoLettering('QUEUED', { align: 'right', color: 0x4d_4d_4d })
  const small = { color: 0x8c_8c_8c, size: 0.2 }

  put(invoice.group, -2.42, 0, -0.86)
  put(invoices.group, -2.42, 0, -1.5)
  put(table.group, -2.42, 0, 0.94)
  put(kind.group, -2.42, 0, 1.62)
  put(taskState.group, 2.42, 0, 1.62)

  const row = createSlab(ROW_OUTLINE, surface(0x35_35_35, 0.48, 0.75), [invoices, invoice])
  const task = createSlab(TASK_OUTLINE, surface(0xd2_d2_d2, 0.6, 0.3), [table, kind, taskState])

  scene.add(body)
  body.add(
    ...Object.values(lines).map((line) => line.mesh),
    put(monoLettering('POSTGRES · TX', { color: 0xc4_c4_c4 }).group, -3.05, 0, RIM),
    put(verdict.group, 3.05, 0, RIM),
    put(monoLettering('WORKER', { color: 0xc4_c4_c4 }).group, -3.05, 0, DISC[1] + 0.09),
    put(status.group, 3.05, 0, DISC[1] + 0.09),
    put(monoLettering('LISTEN', { ...small, align: 'right' }).group, -0.2, -0.02, 4.29),
    put(monoLettering('NOTIFY', small).group, 0.2, -0.02, 4.29),
    row.group,
    task.group,
  )

  const rest = SLAB - WELL_DEPTH + 0.005

  /** The two rows float in, settle into the joint, and later sink into the table. */
  const moveRows = (time: number, float: number) => {
    const shown = through(time, [0, 0.9])
    const sunk = through(time, [8.5, 9.6]) * 0.75
    const hover = Math.sin(float * 1.1) * 0.035
    const opacity = shown * (1 - through(time, [9.25, 9.5]))
    const ink = shown * (1 - through(time, [8.4, 9]))

    row.group.position.y = lerp(1.15 + hover, rest, through(time, [0.7, 2.2])) - sunk
    task.group.position.set(
      0,
      lerp(1.95 + hover, rest, through(time, [1.2, 2.9])) - sunk,
      lerp(0.34, 0, through(time, [0.9, 2.1])),
    )
    row.fade(opacity, ink)
    task.fade(opacity, ink)
  }

  /** The boundary closes, then lets the notification out. */
  const commit = (time: number, off: number) => {
    const closed = through(time, [2.85, 3.75]) * 1.03
    const committed = time > 3.3
    const travelling = time > 3.7 && time < 5.1
    const head = travelling ? through(time, [3.7, 5.1], glide) * 1.55 - 0.02 : -1

    lines.boundary.uniforms.fill.value = closed
    lines.boundaryGlow.uniforms.fill.value = closed
    lines.boundary.uniforms.lit.value = off * lerp(1, 0.62, through(time, [4, 5.2]))
    lines.boundaryGlow.uniforms.lit.value = off * lerp(1, 0.25, through(time, [3.9, 5.2]))
    lines.cord.uniforms.head.value = head
    lines.cordGlow.uniforms.head.value = head
    verdict.write(committed && time < 9.2 ? 'COMMIT' : 'BEGIN')
    verdict.material.color.lerpColors(GRAY, WHITE, committed ? through(time, [3.3, 3.7]) * off : 0)
  }

  /** The worker claims the task, runs it, settles it. */
  const run = (time: number, off: number) => {
    const running = through(time, [4.65, 6.4]) * 1.03
    const done = time > 6.45

    lines.ring.uniforms.fill.value = running
    lines.ringGlow.uniforms.fill.value = running
    lines.ring.uniforms.lit.value = off
    lines.ringGlow.uniforms.lit.value = off * lerp(1, 0.3, through(time, [6.6, 7.6]))
    lines.check.uniforms.fill.value = through(time, [6.35, 6.85]) * 1.03
    lines.check.uniforms.lit.value = off
    status.write(done && time < 9.2 ? 'DONE' : 'SKIP LOCKED')
    status.material.color.lerpColors(GRAY, WHITE, through(time, [4.55, 4.9]) * off)

    if (done) {
      taskState.write('DONE')
    } else {
      taskState.write(time < 4.65 ? 'QUEUED' : 'RUNNING')
    }
  }

  const update = (elapsed: number, float: number) => {
    const turn = Math.floor(elapsed / LOOP)
    const time = elapsed - turn * LOOP
    const off = 1 - through(time, [8.3, 9.2])

    invoice.write(`INV-${2041 + (turn % 60)}`)
    moveRows(time, float)
    commit(time, off)
    run(time, off)
    body.position.y = Math.sin(float * 0.7) * 0.05
  }

  return { body, scene, update }
}
