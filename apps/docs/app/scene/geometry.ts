/* oxlint-disable anti-slop/no-shape-in-symbol-names -- Shape is what three.js calls an outline. */
import {
  BufferGeometry,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Path,
  Shape,
  Vector2,
} from 'three'

export type Point = [x: number, z: number]

export const rect = ([x0, z0]: Point, [x1, z1]: Point): Point[] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
]

/** The dovetails the two rows share. */
const seam = () =>
  [-1.8, 0, 1.8].flatMap((centre): Point[] => [
    [centre - 0.36, 0],
    [centre - 0.52, -0.56],
    [centre + 0.52, -0.56],
    [centre + 0.36, 0],
  ])

export const ROW_OUTLINE: Point[] = [
  [-2.8, -2.1],
  [2.8, -2.1],
  [2.8, 0],
  ...seam().toReversed(),
  [-2.8, 0],
]

export const TASK_OUTLINE: Point[] = [[-2.8, 0], ...seam(), [2.8, 0], [2.8, 2.1], [-2.8, 2.1]]

const toward = (from: Point, to: Point, distance: number): Point => {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1])

  return [
    from[0] + ((to[0] - from[0]) * distance) / length,
    from[1] + ((to[1] - from[1]) * distance) / length,
  ]
}

const between = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])

/** The same outline with each corner rounded by a quadratic curve. */
export const rounded = (points: readonly Point[], radius: number, steps = 8): Point[] =>
  points.flatMap((corner, index) => {
    const before = points.at(index - 1) ?? corner
    const after = points[(index + 1) % points.length] ?? corner
    const cut = Math.min(radius, between(before, corner) / 2, between(after, corner) / 2)
    const from = toward(corner, before, cut)
    const to = toward(corner, after, cut)

    return Array.from({ length: steps + 1 }, (_, step): Point => {
      const at = step / steps
      const rest = 1 - at

      return [
        rest * rest * from[0] + 2 * at * rest * corner[0] + at * at * to[0],
        rest * rest * from[1] + 2 * at * rest * corner[1] + at * at * to[1],
      ]
    })
  })

const vectors = (points: readonly Point[], radius: number) =>
  rounded(points, radius).map(([x, z]) => new Vector2(x, z))

interface PlateOptions {
  bevel?: number
  hole?: readonly Point[]
  inset?: number
  radius?: number
}

/** A chamfered plate whose top face sits at y = 0. */
export const plate = (
  outline: readonly Point[],
  thickness: number,
  { bevel = 0.03, hole, inset = 0, radius = 0.06 }: PlateOptions = {},
) => {
  const shape = new Shape(vectors(outline, radius))

  if (hole) {
    shape.holes.push(new Path(vectors(hole, 0.12)))
  }

  const geometry = new ExtrudeGeometry(shape, {
    bevelOffset: -bevel - inset,
    bevelSegments: 3,
    bevelSize: bevel,
    bevelThickness: bevel,
    curveSegments: 1,
    depth: thickness - bevel * 2,
  })

  geometry.rotateX(Math.PI / 2)
  geometry.translate(0, -bevel, 0)

  return geometry
}

/** A flat ribbon that knows its own length: `uv.x` runs from 0 to 1 along it. */
export const ribbon = (points: readonly Point[], width: number, closed = false) => {
  const [start] = points
  const path = closed && start ? [...points, start] : points
  const lengths: number[] = []
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  let total = 0

  for (const [index, point] of path.entries()) {
    total += index ? between(point, path[index - 1] ?? point) : 0
    lengths.push(total)
  }

  for (const [index, point] of path.entries()) {
    const at = index % points.length
    const before = (closed || index ? points.at(at - 1) : point) ?? point
    const after = (closed ? points[(at + 1) % points.length] : path[index + 1]) ?? point
    const length = between(before, after) || 1
    const x = ((before[1] - after[1]) / length) * width * 0.5
    const z = ((after[0] - before[0]) / length) * width * 0.5
    const along = (lengths[index] ?? 0) / total
    const vertex = index * 2

    positions.push(point[0] + x, 0, point[1] + z, point[0] - x, 0, point[1] - z)
    uvs.push(along, 0, along, 1)

    if (index) {
      indices.push(vertex - 2, vertex - 1, vertex, vertex, vertex - 1, vertex + 1)
    }
  }

  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)

  return geometry
}
