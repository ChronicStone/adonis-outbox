import { DoubleSide, Mesh, ShaderMaterial } from 'three'
import type { Point } from './geometry'
import { ribbon } from './geometry'

interface LineOptions {
  base?: number
  closed?: boolean
  /** Lights both halves at once, so that they meet in the middle. */
  mirror?: boolean
  /** A glow around the line instead of the line itself. */
  soft?: boolean
  tail?: number
  width: number
}

const VERTEX = `varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`

const FRAGMENT = `varying vec2 vUv;
uniform float fill, lit, head, base, tail, soft, mirror;
void main() {
  float u = mirror > .5 ? 1. - abs(vUv.x - .5) * 2. : vUv.x;
  float on = (1. - smoothstep(fill - .015, fill + .015, u)) * step(.001, fill) * lit;
  float d = head - u;
  float p = d > 0. ? exp(-d / tail * 3.) : exp(d * 60.);
  p *= smoothstep(-.02, .02, head) * (1. - smoothstep(1., 1. + tail, head));
  float a = max(on, p), v = abs(vUv.y - .5) * 2.;
  if (soft > .5) a *= pow(1. - v, 3.) * .34; else a = max(a, base);
  gl_FragColor = vec4(vec3(1.), a);
}`

/** A line of light. `fill` lights it up to a point, `head` is a pulse travelling along it. */
export const lightLine = (points: readonly Point[], options: LineOptions) => {
  const { base = 0.1, closed, mirror, soft, tail = 0.35, width } = options

  const uniforms = {
    base: { value: base },
    fill: { value: 0 },
    head: { value: -1 },
    lit: { value: 1 },
    mirror: { value: mirror ? 1 : 0 },
    soft: { value: soft ? 1 : 0 },
    tail: { value: tail },
  }

  const mesh = new Mesh(
    ribbon(points, width, closed),
    new ShaderMaterial({
      depthWrite: false,
      fragmentShader: FRAGMENT,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      side: DoubleSide,
      transparent: true,
      uniforms,
      vertexShader: VERTEX,
    }),
  )

  mesh.position.y = 0.004
  mesh.renderOrder = 2

  return { mesh, uniforms }
}
