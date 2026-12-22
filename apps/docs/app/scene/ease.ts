export type Easing = (progress: number) => number

const clamp = (value: number) => Math.min(1, Math.max(0, value))

export const lerp = (from: number, to: number, at: number) => from + (to - from) * at

export const smooth: Easing = (at) => at * at * at * (at * (at * 6 - 15) + 10)

export const glide: Easing = (at) => at * at * (3 - 2 * at)

/** How far a moment is through a span of time, from 0 to 1. */
export const through = (
  time: number,
  [start, end]: readonly [number, number],
  easing: Easing = smooth,
) => easing(clamp((time - start) / (end - start)))
