/** Ids that sort in the order they were made, as `uuidv7()` ones do. */
export const memoryIds = () => {
  let last = 0

  return () => {
    last += 1

    return `00000000-0000-7000-8000-${last.toString(16).padStart(12, '0')}`
  }
}
