import { useCallback, useState } from 'react'

export type Mods = { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }
export type Selection = {
  ids: Set<number>
  /** The item last clicked, by id: a re-sorted list has it somewhere else. */
  anchor: number | null
  /** Started by touch and hold: plain taps then add and remove items until none is left. */
  taps?: boolean
}

/** The selection after a click on item `index` of `ids`, or null when the click is a plain one
 * (no Ctrl/Cmd/Shift): the caller then opens the item as usual.
 * Ctrl/Cmd toggles the item, and so does a tap in a selection started by touch and hold; Shift
 * adds the range from the last clicked item. */
export function clickSelect(sel: Selection, ids: number[], index: number, e: Mods): Selection | null {
  const id = ids[index]
  if (id == null) return null
  const from = sel.anchor == null ? -1 : ids.indexOf(sel.anchor)
  if (e.shiftKey && from >= 0) {
    const [a, b] = from < index ? [from, index] : [index, from]
    const next = new Set(sel.ids)
    for (const i of ids.slice(a, b + 1)) next.add(i)
    return { ...sel, ids: next }
  }
  if (e.shiftKey || e.ctrlKey || e.metaKey || (sel.taps && sel.ids.size > 0)) {
    const next = new Set(sel.ids)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return { ids: next, anchor: id, taps: sel.taps && next.size > 0 }
  }
  return null
}

/** Ctrl/Cmd-click, Shift-click and touch-and-hold selection over a list of item ids (albums, tracks). */
export function useMultiSelect() {
  const [sel, setSel] = useState<Selection>({ ids: new Set(), anchor: null })
  const clear = useCallback(() => setSel({ ids: new Set(), anchor: null }), [])
  /** Handle a click; true when it changed the selection (so the caller skips its own action). */
  const click = (ids: number[], index: number, e: Mods) => {
    const next = clickSelect(sel, ids, index, e)
    if (next) setSel(next)
    return next != null
  }
  /** Touch and hold on item `index`: adds it, and taps pick more from then on. */
  const hold = (ids: number[], index: number) =>
    setSel({ ids: new Set(sel.ids).add(ids[index]), anchor: ids[index], taps: true })
  /** Selects exactly these. */
  const all = (ids: number[]) => setSel({ ...sel, ids: new Set(ids), anchor: null })
  return { selected: sel.ids, click, hold, all, clear }
}
