/** Arrow keys for a tablist: the chosen tab takes the focus. */
export const useTabs = <TName extends string>(names: readonly TName[], first: TName) => {
  const active = shallowRef<TName>(first)

  const step = (event: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key]

    if (!move) {
      return
    }

    event.preventDefault()

    const at = names.indexOf(active.value)
    const next = (at + move + names.length) % names.length
    const list = event.currentTarget

    active.value = names[next] ?? first

    if (list instanceof HTMLElement) {
      list.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus()
    }
  }

  return { active, step }
}
