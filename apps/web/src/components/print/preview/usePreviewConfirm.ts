'use client'

import { useCallback, useRef, useState } from 'react'

/**
 * The state behind "preview, then Confirm & Save" (5 Dec 2026).
 *
 * A form's Save button no longer saves. It checks the form as it always did,
 * then calls `open(...)` — with whatever its save needs to know, such as
 * which button was pressed ('draft' | 'send') — and the preview window takes
 * over. Only Confirm & Save in that window runs the form's own save.
 *
 * One save at a time, whatever the hands do. `confirm` takes a lock that is a
 * ref, not state, so a double click, a held Enter or Ctrl+S pressed twice
 * between two renders still reaches the save once. While it runs, Back to
 * Edit, Escape and a second Confirm do nothing.
 *
 * The window closes when the save returns, whichever way it went. Saved, the
 * form closes or resets as it always did. Refused — a server check, a lost
 * connection — the form is back in front with its own error showing and
 * every field as it was typed, and the next Save previews again. It never
 * stays open on a document that may already have been written, where a
 * second Confirm would write it twice.
 */
export function usePreviewConfirm<T = void>() {
  const [pending, setPending] = useState<{ value: T } | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  // The value the window was opened with, read inside `confirm` without
  // depending on the render it was created in.
  const current = useRef<{ value: T } | null>(null)

  const open = useCallback((value: T) => {
    if (lock.current) return
    current.current = { value }
    setPending({ value })
  }, [])

  const back = useCallback(() => {
    if (lock.current) return
    current.current = null
    setPending(null)
  }, [])

  const confirm = useCallback(async (run: (value: T) => unknown | Promise<unknown>) => {
    const target = current.current
    if (lock.current || !target) return
    lock.current = true
    setBusy(true)
    try {
      await run(target.value)
    } finally {
      lock.current = false
      current.current = null
      setBusy(false)
      setPending(null)
    }
  }, [])

  return {
    /** The preview window is up. */
    isOpen: pending !== null,
    /** What `open` was called with: which button, which mode. */
    value: pending?.value as T | undefined,
    /** Show the preview. Call after the form's own checks pass. */
    open,
    /** Back to Edit: close the preview, the form exactly as it was. */
    back,
    /** Confirm & Save: run the form's save once, then close. */
    confirm,
    /** The save is running. */
    busy,
  }
}

export type PreviewConfirm<T = void> = ReturnType<typeof usePreviewConfirm<T>>
