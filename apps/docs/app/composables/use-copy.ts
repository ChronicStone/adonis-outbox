const SHOWN_MS = 1800

/** Copies a text and says so for a moment. */
export const useCopy = () => {
  const copied = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // The browser refused the clipboard. The text is still there to select.
      return
    }

    copied.value = true
    clearTimeout(timer)
    timer = setTimeout(() => {
      copied.value = false
    }, SHOWN_MS)
  }

  onBeforeUnmount(() => clearTimeout(timer))

  return { copied, copy }
}
