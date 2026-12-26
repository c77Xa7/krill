/** Closes the top dialog, sheet, menu or popover: Escape, which Radix listens for on document. */
export function closeTop() {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}

/** The Android Back button and gesture (MainActivity.kt calls `window.krillBack`). Returns true
 * when the web app handled it; false on the first page, where the app goes to the background. */
export function back(): boolean {
  if (
    document.querySelector(
      '[role=dialog][data-state=open], [role=menu][data-state=open], [data-radix-popper-content-wrapper] > [data-state=open]',
    )
  ) {
    closeTop()
    return true
  }
  // Items picked by touch and hold: Back leaves the selection, not the page.
  const clear = document.querySelector<HTMLElement>('[data-clear-selection]:not([hidden] *)')
  if (clear) {
    clear.click()
    return true
  }
  // React Router keeps its history index in history.state; 0 is the page the app opened on.
  if (((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0) {
    window.history.back()
    return true
  }
  return false
}

export function startBackButton() {
  ;(window as unknown as { krillBack: () => boolean }).krillBack = back
}
