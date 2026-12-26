/**
 * The page behind a window must not scroll while the window is up. Windows
 * open over one another and close in any order, so each takes a share of one
 * lock: the page stays locked while any window holds it, and goes back to how
 * it was when the last one lets go.
 *
 * Each window used to save the page's setting, lock it, and put the saved
 * setting back on closing. Two of them closing out of turn put back "locked",
 * and the page stayed locked after every window was gone (the BOM window,
 * which locked twice, did it on every close; 24 Dec 2026).
 */
type Page = { style: { overflow: string } }

const held = new WeakMap<Page, { count: number; before: string }>()

/** Locks the page; call what it returns to let go. Letting go twice counts once. */
export function lockBodyScroll(page?: Page): () => void {
  const target = page ?? (typeof document === 'undefined' ? null : document.body)
  if (!target) return () => {}
  const lock = held.get(target) ?? { count: 0, before: target.style.overflow }
  if (lock.count === 0) lock.before = target.style.overflow
  lock.count++
  held.set(target, lock)
  target.style.overflow = 'hidden'
  let done = false
  return () => {
    if (done) return
    done = true
    lock.count--
    if (lock.count === 0) target.style.overflow = lock.before
  }
}
