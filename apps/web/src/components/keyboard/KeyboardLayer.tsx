'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { focusBefore, isTyping, keepTabInside, keyLabel, matches, placeFocus, tabbables, topDialog, trackFocus, useHotkeys, boxesIn, focusNextBox } from '@/lib/keys'
import { CommandPalette, earlyKeys, rememberVisit } from './CommandPalette'
import { ShortcutHelp } from './ShortcutHelp'
import { DocWindow } from './DocWindow'

/*
 * The shortcuts that mean the same thing on every screen, and the keys that
 * move through lists and line items. Mounted once, round the whole app.
 *
 * Nothing here does work of its own: every shortcut presses a button that is
 * already on the screen — the form's own Save, the page's own New — so the
 * same checks, the same permissions and the same "are you sure" run as with
 * a click. A button that is greyed out stays greyed out.
 *
 * Screens say which button is which with a mark:
 *   data-hotkey="save"    the form's main button (Ctrl+S)
 *   data-hotkey="new"     the page's New button (Alt+N)
 *   data-hotkey="search"  the list's search box ("/")
 *   data-row              a line in a list: ↑ ↓ move, Enter opens
 *   data-row-open         inside a line: what Enter presses (else the line)
 *   data-grid             line items of a form: Enter goes to the next box
 *   data-grid-row         one line of them; a second row belonging to the line
 *                         above (its sizes) is data-grid-row="sizes"
 *   data-grid-add         the "Add line" button (Alt+A); inside the grid, or
 *                         anywhere in the same dialog when it sits below the table.
 *                         data-grid-add="row" is a line's own add (another store
 *                         for this line): Alt+A on that line presses it instead
 *   data-grid-remove      the line's own remove button (Alt+Delete)
 *   data-grid-copy        the line's own copy button (Alt+C)
 *   data-grid-end="next"  on a grid: Enter past its last row goes on to the
 *                         box after it instead of adding a row (a grid inside
 *                         a line, as a fabric's colours on a purchase order)
 *   data-grid-nocol       a line whose boxes are not the grid's columns (that
 *                         fabric line): Enter / Alt+↑↓ down a column pass it by
 *   data-grid-free        a box in a line that is not a column (its note):
 *                         Enter goes on to the next box
 *   data-grid-arrows      on a grid: it moves like a spreadsheet (the BOM, 21 Dec
 *                         2026) — ↑ ↓ alone go to the same box on the line above
 *                         or below (a number is not stepped there), ← → to the
 *                         box beside once the cursor is at the end of what is
 *                         typed, and Enter on a filled dropdown goes down too
 *   data-grid-enter="next" on such a grid laid out as a form (a material's
 *                         boxes): Enter goes on to the next box, not down
 *   data-grid-skip        a box in a line the arrows pass over (its tick, its
 *                         menu); Tab still reaches it
 */

/** On screen and not hidden behind a closed tab or a phone-only copy. */
const shown = (el: Element | null): el is HTMLElement => !!el && el instanceof HTMLElement && el.getClientRects().length > 0 && !el.closest('[inert], [aria-hidden="true"]')

/** Where a shortcut acts: the dialog on top, or the page. */
const scope = (): HTMLElement => topDialog() ?? document.querySelector('main') ?? document.body

/** The first usable button a mark points at: the mark itself, or a button inside it. */
function markedButton(root: ParentNode, mark: string): { button: HTMLButtonElement | null; found: boolean } {
  // Not the marks themselves: a wrapper drawn as `display: contents` has no box of its own.
  const marks = [...root.querySelectorAll<HTMLElement>(`[data-hotkey="${mark}"]`)]
  const buttons = marks.flatMap((m) => (m instanceof HTMLButtonElement ? [m] : [...m.querySelectorAll<HTMLButtonElement>('button')])).filter(shown)
  return { button: buttons.find((b) => !b.disabled) ?? null, found: buttons.length > 0 }
}

/**
 * Presses a button the way a person would: focus on it first, so a window it
 * opens hands focus back to it when that window closes.
 */
export function press(button: HTMLElement) {
  button.focus()
  button.click()
}

/** Sets a text box's value so the screen's own onChange sees it, as if typed. */
function typeInto(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

/** What the palette asked for on the next screen, kept across the move there. */
export type AfterMove = { path: string; do: 'new' } | { path: string; do: 'find'; term: string }
const AFTER = 'ld:after-move'

export function queueAfterMove(a: AfterMove) {
  try {
    sessionStorage.setItem(AFTER, JSON.stringify({ ...a, at: Date.now() }))
  } catch {
    /* private window: the screen still opens, the step after it is skipped */
  }
  window.dispatchEvent(new Event('ld:after-move'))
}

/** What Enter on a line presses: its marked button, or the line itself. */
const openTarget = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>('[data-row-open]')].find(shown) ?? row

/** A printed copy that opens in a new tab: from the keyboard, it opens in a window instead. */
const printedCopy = (el: HTMLElement): el is HTMLAnchorElement =>
  el instanceof HTMLAnchorElement && el.target === '_blank' && new URL(el.href, location.href).pathname.startsWith('/print/')

/** Opens a line in a list: its marked button, or the line itself. */
export function openRow(row: HTMLElement) {
  // Focus stays on the line, so ↑ ↓ carry on from it and a window it opens
  // hands focus back to it when it closes.
  const target = openTarget(row)
  if (printedCopy(target)) {
    window.dispatchEvent(new CustomEvent('ld:doc', { detail: { href: target.getAttribute('href'), title: (target.textContent ?? '').trim() || 'Document', row } }))
    return
  }
  target.click()
}

/** The other lines of the list a line is in, as the arrows see them. */
const linesBeside = (row: HTMLElement) => (row.parentElement ? [...row.parentElement.querySelectorAll<HTMLElement>(':scope > [data-row]')].filter(shown) : [])

/**
 * Enter in a box of a form, or of a window, goes on to the next box — it
 * never sends the form. A form is saved on purpose: its button, or Ctrl+S.
 * In a notes or address box Enter goes on too, and Shift+Enter starts a new
 * line; on a tick it goes on as well (Space ticks it).
 *
 * Left alone: a box that does something with Enter itself (a scan box, a
 * reason box — they mark the key handled), a list's search box, a box with a
 * suggestion list open, and a form of one box (a barcode scanner ends each
 * code with Enter, and that Enter is the submit).
 */
function enterToNext(e: KeyboardEvent, el: HTMLElement) {
  if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return
  const tick = el instanceof HTMLInputElement && el.type === 'checkbox'
  const typing = (el instanceof HTMLInputElement && isTyping(el)) || el instanceof HTMLTextAreaElement
  if (!typing && !tick) return
  if (el.matches('[data-hotkey="search"], [data-enter-own]') || el.getAttribute('aria-expanded') === 'true') return
  const form = (el as HTMLInputElement | HTMLTextAreaElement).form
  const dialog = el.closest<HTMLElement>('[role="dialog"]')
  if (!form && !dialog) return
  const scope = (form ?? dialog) as HTMLElement
  if (form && !dialog && boxesIn(scope).filter((b) => b instanceof HTMLInputElement && isTyping(b)).length < 2) return
  e.preventDefault()
  focusNextBox(el)
}

export function KeyboardLayer() {
  const pathname = usePathname()
  const [palette, setPalette] = useState(false)
  const [help, setHelp] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  // A printed copy open in a window, and the list line it belongs to.
  const [doc, setDoc] = useState<{ href: string; title: string; row: HTMLElement } | null>(null)
  // Each open window, and what had focus before it opened (often a list line).
  const openersRef = useRef(new Map<HTMLElement, { before: HTMLElement | null; stop: () => void }>())
  const lastSave = useRef(0)
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const flash = useCallback((text: string) => {
    setNote(text)
    clearTimeout(noteTimer.current)
    noteTimer.current = setTimeout(() => setNote(null), 2600)
  }, [])

  // The search box in the top bar, and the "Keyboard shortcuts" links, open these.
  useEffect(() => {
    const openPalette = () => setPalette(true)
    const openHelp = () => setHelp(true)
    const note = (e: Event) => flash(String((e as CustomEvent).detail ?? ''))
    const openDoc = (e: Event) => setDoc((e as CustomEvent).detail)
    window.addEventListener('ld:doc', openDoc)
    window.addEventListener('ld:palette', openPalette)
    window.addEventListener('ld:shortcuts', openHelp)
    window.addEventListener('ld:note', note)
    return () => {
      window.removeEventListener('ld:palette', openPalette)
      window.removeEventListener('ld:shortcuts', openHelp)
      window.removeEventListener('ld:note', note)
      window.removeEventListener('ld:doc', openDoc)
    }
  }, [flash])

  /*
   * Alt+PgDn / Alt+PgUp in a window opened from a list line: that window shuts
   * and the next (or previous) line's opens, as Esc, then the arrow and Enter
   * would. Only a window that is read, not one being filled in: typing is
   * never thrown away.
   */
  const step = useCallback(
    (dir: 1 | -1) => {
      const go = (row: HTMLElement) => {
        const list = linesBeside(row)
        const next = list[list.indexOf(row) + dir]
        if (!next) {
          flash(dir > 0 ? 'That was the last line of the list.' : 'That was the first line of the list.')
          return null
        }
        return next
      }
      if (doc) {
        const next = go(doc.row)
        if (!next) return
        next.focus()
        next.scrollIntoView({ block: 'nearest' })
        const target = openTarget(next)
        if (printedCopy(target)) setDoc({ href: target.getAttribute('href') ?? target.href, title: (target.textContent ?? '').trim() || 'Document', row: next })
        else {
          setDoc(null)
          setTimeout(() => openRow(next), 60)
        }
        return
      }
      const top = topDialog()
      if (!top) return
      const before = openersRef.current.get(top)?.before ?? null
      const row = before?.closest<HTMLElement>('[data-row]') ?? null
      if (!row || !row.isConnected) {
        flash('This window was not opened from a list, so there is no next one.')
        return
      }
      const filling =
        !!top.querySelector('[data-hotkey="save"]') ||
        [...top.querySelectorAll<HTMLInputElement>('input, textarea')].some((b) => shown(b) && isTyping(b) && !b.disabled && !b.readOnly)
      if (filling) {
        flash('This is a form: save it or close it (Esc) first.')
        return
      }
      const next = go(row)
      if (!next) return
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      let n = 0
      const t = setInterval(() => {
        if (top.isConnected && top.getClientRects().length > 0 && ++n < 40) return
        clearInterval(t)
        if (top.isConnected && top.getClientRects().length > 0) return
        next.focus()
        next.scrollIntoView({ block: 'nearest' })
        openRow(next)
      }, 50)
    },
    [doc, flash],
  )

  /*
   * Every window, whoever drew it: focus goes into it when it opens, Tab stays
   * inside it, and focus goes back to what opened it when it closes. Done here
   * once, for all of them, so a window added later gets it without asking.
   */
  useEffect(() => {
    trackFocus()
    const open = openersRef.current
    let frame = 0
    const scan = () => {
      frame = 0
      const now = [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')].filter((d) => d.getClientRects().length > 0)
      for (const d of now) if (!open.has(d)) open.set(d, { before: focusBefore(d), stop: placeFocus(d) })
      for (const [d, { before, stop }] of open) {
        if (d.isConnected && now.includes(d)) continue
        open.delete(d)
        stop()
        setTimeout(() => {
          const at = document.activeElement
          if ((!at || at === document.body || !at.isConnected) && before?.isConnected) before.focus()
        }, 40)
      }
    }
    const watch = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(scan)
    })
    watch.observe(document.body, { childList: true, subtree: true })
    document.addEventListener('keydown', keepTabInside)
    scan()
    return () => {
      watch.disconnect()
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', keepTabInside)
    }
  }, [])

  // Each screen opened goes on the palette's "Recent" list.
  useEffect(() => {
    rememberVisit(pathname)
  }, [pathname])

  // The palette asks again when the record is on the screen already open.
  const [again, setAgain] = useState(0)
  useEffect(() => {
    const bump = () => setAgain((n) => n + 1)
    window.addEventListener('ld:after-move', bump)
    return () => window.removeEventListener('ld:after-move', bump)
  }, [])

  // The step after a move the palette made: press New, or find a record.
  useEffect(() => {
    let raw: string | null = null
    try {
      raw = sessionStorage.getItem(AFTER)
    } catch {
      return
    }
    if (!raw) return
    const a = JSON.parse(raw) as AfterMove & { at: number }
    if (a.path !== pathname) return
    sessionStorage.removeItem(AFTER)
    if (Date.now() - a.at > 15000) return
    let tries = 0
    let typed = false
    const t = setInterval(() => {
      tries++
      if (a.do === 'new') {
        const { button, found } = markedButton(document, 'new')
        if (button) {
          clearInterval(t)
          press(button)
        } else if (tries > 40) {
          clearInterval(t)
          flash(found ? 'New is not open to you on this screen.' : 'This screen has no New button.')
        }
        return
      }
      // Find: type the number into the list's search, then open the line that has it.
      const box = [...document.querySelectorAll<HTMLInputElement>('input[data-hotkey="search"]')].find(shown)
      if (!typed) {
        if (box) {
          typeInto(box, a.term)
          typed = true
        } else if (tries > 40) clearInterval(t)
        return
      }
      const want = a.term.toLowerCase()
      const row = [...document.querySelectorAll<HTMLElement>('[data-row]')].filter(shown).find((r) => (r.textContent ?? '').toLowerCase().includes(want))
      if (row) {
        clearInterval(t)
        row.focus()
        row.scrollIntoView({ block: 'nearest' })
        // Opened for the person — unless that means a new tab (a printed copy),
        // which the browser would block as a pop-up: then the line waits, with
        // focus, for their own Enter.
        const target = openTarget(row)
        // A printed copy opens in a window here; any other new tab waits for the person's own Enter.
        if (printedCopy(target) || !(target instanceof HTMLAnchorElement && target.target === '_blank')) openRow(row)
      } else if (tries > 60) {
        clearInterval(t)
        box?.focus()
      }
    }, 100)
    return () => clearInterval(t)
  }, [pathname, again, flash])

  const save = useCallback(() => {
    if (Date.now() - lastSave.current < 1200) return
    const root = scope()
    let { button, found } = markedButton(root, 'save')
    // A form that saves on submit: its own submit button, the one Enter would press.
    if (!found) {
      const submit = [...root.querySelectorAll<HTMLButtonElement>('form button[type="submit"]')].filter(shown).filter((b) => !b.className.includes('btn-danger'))
      found = submit.length > 0
      button = submit.find((b) => !b.disabled) ?? null
    }
    if (button) {
      lastSave.current = Date.now()
      button.click()
      return
    }
    if (found) {
      // The button is greyed out: say so, and go to the first box that is wrong.
      const bad = [...root.querySelectorAll<HTMLElement>('[aria-invalid="true"]')].find(shown)
      bad?.focus()
      flash('Not ready to save yet: fill in what is missing first.')
    } else flash('Nothing to save on this screen.')
  }, [flash])

  useHotkeys({
    'mod+k': (e) => {
      e.preventDefault()
      setHelp(false)
      if (!palette) earlyKeys.text = ''
      setPalette((p) => !p)
    },
    'mod+s': (e) => {
      // The browser's "Save page as" is never wanted in the ERP.
      e.preventDefault()
      if (e.repeat || palette || help) return
      save()
    },
    'alt+n': (e) => {
      if (palette || help || topDialog()) return
      const { button, found } = markedButton(document.querySelector('main') ?? document, 'new')
      e.preventDefault()
      if (button) press(button)
      else flash(found ? 'New is not open to you on this screen.' : 'This screen has no New button.')
    },
    '/': (e) => {
      if (palette || help) return
      const box = [...scope().querySelectorAll<HTMLInputElement>('[data-hotkey="search"]')].find(shown)
      if (!box) return
      e.preventDefault()
      box.focus()
      box.select?.()
    },
    'alt+pagedown': (e) => {
      e.preventDefault()
      step(1)
    },
    'alt+pageup': (e) => {
      e.preventDefault()
      step(-1)
    },
    'alt+/': (e) => {
      e.preventDefault()
      setPalette(false)
      setHelp((h) => !h)
    },
    '?': () => {
      if (palette || topDialog()) return
      setHelp(true)
    },
  })

  // Letters typed before the palette's box is there are kept for it.
  useEffect(() => {
    const hold = (e: KeyboardEvent) => {
      if (earlyKeys.text === null || document.activeElement?.id === 'palette-input') return
      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return
      e.preventDefault()
      e.stopPropagation()
      earlyKeys.text += e.key
    }
    window.addEventListener('keydown', hold, true)
    return () => window.removeEventListener('keydown', hold, true)
  }, [])

  // Lists and line items: keys that only mean something where focus is.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      const el = document.activeElement as HTMLElement | null
      if (!el) return

      // A line in a list has focus: ↑ ↓ Home End move, Enter opens.
      if (el.hasAttribute('data-row')) {
        const list = el.parentElement ? [...el.parentElement.querySelectorAll<HTMLElement>(':scope > [data-row]')].filter(shown) : []
        const i = list.indexOf(el)
        const go = (j: number) => {
          const r = list[Math.max(0, Math.min(list.length - 1, j))]
          if (r) {
            e.preventDefault()
            r.focus()
            r.scrollIntoView({ block: 'nearest' })
          }
        }
        if (e.key === 'ArrowDown') go(i + 1)
        else if (e.key === 'ArrowUp') {
          // Above the first line: back to the search box, where the list came from.
          const box = i === 0 ? [...scope().querySelectorAll<HTMLInputElement>('[data-hotkey="search"]')].find(shown) : null
          if (box) {
            e.preventDefault()
            box.focus()
          } else go(i - 1)
        } else if (e.key === 'Home') go(0)
        else if (e.key === 'End') go(list.length - 1)
        else if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey && e.target === el) {
          e.preventDefault()
          openRow(el)
        } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          // The line's own Actions menu, as a right-click would have offered.
          const menu = [...el.querySelectorAll<HTMLButtonElement>('[aria-haspopup="menu"]')].find((b) => shown(b) && !b.disabled)
          if (menu) {
            e.preventDefault()
            menu.focus()
            menu.click()
          }
        }
        return
      }

      // A row of tabs: ← → Home End go to the tab beside and show it.
      if (el.getAttribute('role') === 'tab' && !e.altKey && !e.ctrlKey && !e.metaKey && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
        const list = el.closest('[role="tablist"]')
        const tabs = list ? [...list.querySelectorAll<HTMLElement>('[role="tab"]')].filter((t) => shown(t) && !(t as HTMLButtonElement).disabled) : []
        const i = tabs.indexOf(el)
        const to = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : i + (e.key === 'ArrowRight' ? 1 : -1)
        const tab = tabs[(to + tabs.length) % tabs.length]
        if (tab && tab !== el) {
          e.preventDefault()
          tab.focus()
          tab.click()
        }
        return
      }

      // The search box over a list: ↓ goes into the list.
      if (e.key === 'ArrowDown' && !e.altKey && el.matches('input[data-hotkey="search"]')) {
        const root = el.closest('[role="dialog"]') ?? document.querySelector('main') ?? document
        const first = [...root.querySelectorAll<HTMLElement>('[data-row]')].find(shown)
        if (first) {
          e.preventDefault()
          first.focus()
        }
        return
      }

      // A box in a line that is not one of its columns: Enter goes on to the next box.
      if (e.key === 'Enter' && el.closest('[data-grid-free]')) {
        enterToNext(e, el)
        return
      }
      // Line items of a form.
      const grid = el.closest<HTMLElement>('[data-grid]')
      if (!grid) {
        enterToNext(e, el)
        return
      }
      const row = el.closest<HTMLElement>('[data-grid-row]')
      // This grid's own lines, not those of a grid inside one of them.
      const ownRows = () => [...grid.querySelectorAll<HTMLElement>('[data-grid-row]')].filter(shown).filter((r) => r.closest('[data-grid]') === grid)
      const rows = ownRows()
      // A line's own row, not the sizes row under it.
      // (React writes a bare data-grid-row as "true".)
      const kindOf = (r: HTMLElement) => {
        const k = r.getAttribute('data-grid-row') ?? ''
        return k === 'true' ? '' : k
      }
      const cells = (r: HTMLElement) => tabbables(r).filter((c) => !c.matches('[data-grid-remove], [data-grid-add], [data-grid-copy]') && !c.closest('[data-grid-skip]'))
      // The Add button for new lines: in the grid, else the one in the same dialog.
      const usable = (b: HTMLButtonElement) => shown(b) && !b.disabled
      const addButton = () =>
        [...grid.querySelectorAll<HTMLButtonElement>('[data-grid-add]:not([data-grid-add="row"])')].find(usable) ??
        [...(grid.closest('[role="dialog"]') ?? document).querySelectorAll<HTMLButtonElement>('[data-grid-add]:not([data-grid-add="row"])')].find(usable)
      // Press an add, then put focus in the row it made — its first box, or
      // (typing a column of numbers down past the last row) the same column.
      const addAndGo = (add: HTMLButtonElement, pick: (fresh: HTMLElement) => HTMLElement | undefined = (r) => cells(r)[0]) => {
        const before = new Set(rows)
        add.click()
        let n = 0
        const t = setInterval(() => {
          const now = ownRows()
          const fresh = now.find((r) => !before.has(r))
          if (fresh || ++n > 20) {
            clearInterval(t)
            if (fresh) pick(fresh)?.focus()
          }
        }, 50)
      }

      // Alt+C: a copy of this line, under it, its first box ready to change.
      if (matches(e, 'alt+c') && row) {
        let line: HTMLElement | null = row
        while (line && kindOf(line) !== '') line = rows[rows.indexOf(line) - 1] ?? null
        const copy = line ? [...line.querySelectorAll<HTMLButtonElement>('[data-grid-copy]')].find(usable) : undefined
        if (!copy) return
        e.preventDefault()
        addAndGo(copy)
        return
      }

      // Alt+A: a new line (or this line's own add), its first box ready to type in.
      if (matches(e, 'alt+a')) {
        const own = row ? [...row.querySelectorAll<HTMLButtonElement>('[data-grid-add="row"]')].find(usable) : undefined
        const add = own ?? addButton()
        if (!add) return
        e.preventDefault()
        addAndGo(add)
        return
      }
      if (!row) return
      // Alt+Delete: this line's own remove button, with whatever check it has.
      if (matches(e, 'alt+delete')) {
        // From a sizes row, the line above it is the one removed.
        let line: HTMLElement | null = row
        while (line && kindOf(line) !== '') line = rows[rows.indexOf(line) - 1] ?? null
        const remove = line ? [...line.querySelectorAll<HTMLButtonElement>('[data-grid-remove]')].find((b) => shown(b) && !b.disabled) : undefined
        if (!line || !remove) return
        e.preventDefault()
        const at = rows.filter((r) => kindOf(r) === '').indexOf(line)
        const gone = line
        remove.click()
        /*
         * A line with something typed in it asks first, in a window over the
         * grid. Focus is left in that window until it closes (a grid inside a
         * window of its own is not waiting on one); then, if the line went,
         * the line that took its place gets the cursor. Kept, the window's own
         * close already put focus back in the box Alt+Delete was pressed in.
         */
        let waited = 0
        let asked = false
        const t = setInterval(() => {
          const top = topDialog()
          const asking = !!top && !top.contains(grid)
          if (asking) asked = true
          // Still asking (for up to five minutes), or the question not drawn yet.
          if (asking && ++waited < 3750) return
          if (!asking && !asked && gone.isConnected && ++waited < 5) return
          clearInterval(t)
          if (asking || gone.isConnected) return
          const focused = document.activeElement
          if (focused && focused !== document.body && focused.isConnected && !grid.contains(focused)) return
          const now = ownRows().filter((r) => kindOf(r) === '')
          const next = now[Math.min(at, now.length - 1)]
          if (next) cells(next)[0]?.focus()
        }, 80)
        return
      }
      // The same box on another line: the same table column, not the same
      // position among the boxes that happen to be usable. A line with
      // nothing picked yet has its sub-category greyed out and skipped from
      // that count, so a line with one picked — one box further along —
      // throws every later column off by one. A real row (most grids)
      // carries its own column; a card row (a phone) falls back to position
      // among its boxes.
      const sameColumn = (other: HTMLElement) => {
        const td = el.closest('td')
        if (row instanceof HTMLTableRowElement && other instanceof HTMLTableRowElement && td) {
          const sameTd = other.cells[td.cellIndex] as HTMLElement | undefined
          const found = sameTd ? cells(other).find((c) => sameTd.contains(c)) : undefined
          if (found) return found
        }
        // Boxes laid out in rows of a form (a material's boxes): the box straight above or below, by where
        // it sits, as a box greyed out on one row would throw the count off.
        if (grid.hasAttribute('data-grid-arrows')) {
          const mid = (c: HTMLElement) => {
            const r = c.getBoundingClientRect()
            return r.left + r.width / 2
          }
          const x = mid(el)
          return [...cells(other)].sort((a, b) => Math.abs(mid(a) - x) - Math.abs(mid(b) - x))[0]
        }
        return cells(other)[Math.max(0, cells(row).indexOf(el))]
      }
      // Down past the last line: a new line, the same column ready to type
      // in — so typing a column of rates down the grid keeps going rather
      // than stopping at the bottom. Up past the first line does nothing:
      // there is no line to make before it.
      const toRow = (dir: 1 | -1) => {
        // A line whose boxes are not the grid's columns neither starts nor takes a column move.
        if (row.hasAttribute('data-grid-nocol')) return
        const peers = rows.filter((r) => kindOf(r) === kindOf(row) && !r.hasAttribute('data-grid-nocol'))
        // In a table, the next line that has a box in this column: a line without one (a bundle with no
        // size change has no pieces box) is passed over, rather than landing in some other column.
        const td = el.closest('td')
        if (row instanceof HTMLTableRowElement && td) {
          for (let i = peers.indexOf(row) + dir; i >= 0 && i < peers.length; i += dir) {
            const line = peers[i]
            const sameTd = line instanceof HTMLTableRowElement ? (line.cells[td.cellIndex] as HTMLElement | undefined) : undefined
            const found = sameTd ? cells(line).find((c) => sameTd.contains(c)) : undefined
            if (found) {
              e.preventDefault()
              found.focus()
              if (found instanceof HTMLInputElement && isTyping(found)) found.select()
              return
            }
          }
        }
        const other = peers[peers.indexOf(row) + dir]
        if (other) {
          e.preventDefault()
          const target = sameColumn(other)
          target?.focus()
          if (target instanceof HTMLInputElement && isTyping(target)) target.select()
          return
        }
        if (dir !== 1) return
        // A grid inside a line: past its last row, on to the box after it.
        if (grid.getAttribute('data-grid-end') === 'next') {
          e.preventDefault()
          focusNextBox(cells(row).at(-1) ?? el)
          return
        }
        const add = addButton()
        if (!add) return
        e.preventDefault()
        addAndGo(add, (fresh) => sameColumn(fresh))
      }
      // Alt+↑ / Alt+↓: the same box on the line above or below (↑ ↓ alone still step a number).
      if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        toRow(e.key === 'ArrowDown' ? 1 : -1)
        return
      }
      // A grid that moves like a spreadsheet (data-grid-arrows): ↑ ↓ alone up and down a column, ← → along
      // the line once the cursor is at the end of what is typed, Enter on a filled dropdown down the column.
      // An open list, a notes box and a key with Shift, Ctrl or ⌘ keep their own meaning.
      if (row && grid.hasAttribute('data-grid-arrows') && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !(el instanceof HTMLTextAreaElement) && el.getAttribute('aria-expanded') !== 'true') {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          toRow(e.key === 'ArrowDown' ? 1 : -1)
          return
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const back = e.key === 'ArrowLeft'
          if (el instanceof HTMLInputElement && isTyping(el)) {
            // Inside what is typed, the arrow moves the cursor; at its end, or all of it selected, the box.
            let from = 0
            let to = el.value.length
            try {
              from = el.selectionStart ?? 0
              to = el.selectionEnd ?? el.value.length
            } catch {
              // A box with no cursor position to read: moved from, as at its end.
            }
            const all = from === 0 && to === el.value.length
            const atEnd = from === to && (back ? from === 0 : from === el.value.length)
            if (!all && !atEnd) return
          }
          const line = cells(row)
          const next = line[line.indexOf(el) + (back ? -1 : 1)]
          if (next) {
            e.preventDefault()
            next.focus()
            if (next instanceof HTMLInputElement && isTyping(next)) next.select()
          }
          return
        }
        if (e.key === 'Enter' && el.getAttribute('role') === 'combobox' && grid.getAttribute('data-grid-enter') !== 'next') {
          e.preventDefault()
          toRow(1)
          return
        }
      }
      // A grid laid out as a form (data-grid-enter="next"): Enter goes on to the next box, not down.
      if (e.key === 'Enter' && grid.getAttribute('data-grid-enter') === 'next') {
        enterToNext(e, el)
        return
      }
      // Enter in a box of the grid: the same box one line down, typing a
      // column of numbers straight down rather than across the row — Tab
      // still moves across. Shift+Enter goes the other way, up.
      if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey && el instanceof HTMLInputElement && isTyping(el)) {
        // A list open under the box (a suggestion picker) takes Enter itself.
        if (el.getAttribute('aria-expanded') === 'true') return
        e.preventDefault()
        toRow(e.shiftKey ? -1 : 1)
      }
    }
    // After the screen's own handlers, so a box that uses a key itself (a
    // suggestion list taking Enter) keeps it; still before a <form> around
    // the lines would submit, which only happens once the key has gone by.
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      {palette && <CommandPalette onClose={() => setPalette(false)} onHelp={() => (setPalette(false), setHelp(true))} />}
      {help && <ShortcutHelp onClose={() => setHelp(false)} />}
      {doc && <DocWindow key={doc.href} href={doc.href} title={doc.title} onClose={() => setDoc(null)} onStep={step} />}
      {note && (
        <div role="status" aria-live="polite" className="bg-card border-border text-foreground fixed bottom-4 left-1/2 z-[1100] -translate-x-1/2 rounded-lg border px-4 py-2.5 text-sm shadow-xl">
          {note}
        </div>
      )}
    </>
  )
}
