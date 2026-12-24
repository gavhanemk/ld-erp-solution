'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from 'react'
import { Camera, CameraOff, Check, ChevronDown, ChevronRight, Loader2, QrCode, ScanLine, Settings2, X } from 'lucide-react'
import { bundleMoShort, bundleTail, shortBundleNo } from '@ld-erp/shared'
import { ApiError } from '@/lib/api'
import { codeFromScan } from '@/lib/stickerLink'
import { StepInput } from '@/components/ui/StepInput'
import { findBundle, type ScannedBundle } from './BundleScanBox'
import { BundleStickerPreview } from './BundleStickerPreview'
import type { BundleRow, ExtraColumn, QtyColumn, QtyValues } from './BundleQtyTable'
import { pcs } from './types'

/*
 * The bundle picker: one shared component for every window that picks bundles — the floor's send, count-in and
 * receive windows now, Pack cartons next (24 Dec 2026, the owner's prompts "Bundle picker (scan or tap)" and
 * "Bundle picker quantities"). It only picks bundles and their pieces; each window saves its own data.
 *
 * A bundle is picked the easiest way — scanned (a handheld scanner anywhere in the window, or the phone's camera),
 * tapped (its button), typed (B002, MO0001-B002) — or by typing its pieces. One row per bundle, grouped by size:
 *
 *   Size  Bundle               Available pcs  Send pcs
 *   38    [✓ B001] Scanned                15  [ 10 ]  QR
 *
 * Picking and pieces are kept apart and in step: picking fills all the bundle's pieces; typing pieces picks it;
 * changing them leaves it picked; a box left empty or at 0 takes it off; the button takes it off. The line under
 * the scan box says only the last thing done, or what is wrong. How each bundle came is kept for its history.
 *
 * For a window that needs it: whole bundles only (`allowPart`), one grade's pieces (`grade`), its own refusals
 * (`check`, `onUnknown`, `unavailable`), and a control of its own beside the scan box (`besideScan`).
 */

export type AddedHow = 'SCANNED' | 'PICKED' | 'TYPED'
/** A bundle of the window's order that cannot be added here, and why: "Already at Fusing", "Cancelled". */
export interface UnavailableBundle {
  id: string
  code: string
  size: string | null
  reason: string
}
type Note = { tone: 'ok' | 'info' | 'warn'; text: string }

const HOW_WORDS: Record<AddedHow, string> = { SCANNED: 'Scanned', PICKED: 'Picked by hand', TYPED: 'Typed' }
const SCANNER_MODE_KEY = 'scanner-mode'
/**
 * Two keys closer together than this may be a scan starting (a person typing fast can do it too: the whole run is
 * judged at Enter, by SCAN_AVG_MS, and given back to its field when it was typing).
 */
const BURST_GAP_MS = 45
/** Once a scan has started, a Bluetooth scanner may stop for a moment in the middle of a sticker: still the same scan. */
const BURST_HOLD_MS = 150
/** A run with no key for this long was typing after all: what it held goes back to its field. */
const GIVE_BACK_MS = 200
/** A scan, taken as a whole, comes this fast per key on average; a person typing never does. */
const SCAN_AVG_MS = 50
const BURST_MIN = 4
/** Past this many bundles, each size opens and closes, its heading carrying its own totals. */
const MANY = 40
const n = (v: string | undefined) => Number(v) || 0
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : null)
/** "Available pcs" → "available", "Pending pcs" → "pending": for the messages. */
const availWord = (label: string) => label.toLowerCase().replace(/\s*pcs$/, '').trim() || 'available'

/** What stops a save, in the picker's words: more pieces than a bundle has, or (whole bundles only) part of one. */
export function pickerProblem(
  rows: BundleRow[],
  values: QtyValues,
  columns: QtyColumn[],
  opts: { held?: (rowId: string) => number; allowOver?: boolean; allowPart?: boolean; availableLabel?: string; grade?: string } = {},
): string | null {
  for (const r of rows) {
    const t = columns.reduce((s, c) => s + n(values[r.id]?.[c.key]), 0) + (opts.held?.(r.id) ?? 0)
    if (!opts.allowOver && t > r.available) return overWords(r, opts.availableLabel ?? 'Available pcs', opts.grade)
    if (opts.allowPart === false && t > 0 && t < r.available) return wholeWords(r, opts.grade)
  }
  return null
}
const overWords = (r: BundleRow, label: string, grade?: string) => `Only ${pcs(r.available)} ${grade ? `${grade} ` : ''}pcs ${availWord(label)} for ${bundleTail(r.code)}`
const wholeWords = (r: BundleRow, grade?: string) => `Take all ${pcs(r.available)} ${grade ? `${grade} ` : ''}pcs of ${bundleTail(r.code)}, or none.`

/** A short sound: one for a bundle added, a lower one for a problem. Quiet where the browser allows no sound. */
function beep(ok: boolean) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const tone = (freq: number, at: number, len: number) => {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.frequency.value = freq
      g.gain.value = 0.08
      o.connect(g).connect(ctx.destination)
      o.start(ctx.currentTime + at)
      o.stop(ctx.currentTime + at + len)
    }
    if (ok) tone(1046, 0, 0.08)
    else {
      tone(330, 0, 0.12)
      tone(262, 0.15, 0.16)
    }
    window.setTimeout(() => void ctx.close().catch(() => {}), 600)
  } catch {
    // No sound on this device: the line under the box still says it.
  }
}

/** Puts a field back as it was before a key reached it — a scanner's first key, typed into a note. */
function restoreField(el: HTMLInputElement | HTMLTextAreaElement, snap: { value: string; s: number | null; e: number | null }) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set
  setter?.call(el, snap.value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  try {
    if (snap.s != null) el.setSelectionRange(snap.s, snap.e ?? snap.s)
  } catch {
    // A number box has no selection.
  }
}

/** Clicking into a pieces box selects its number, so typing replaces it (a click would otherwise drop the selection). */
const selectOnFocus = (e: FocusEvent<HTMLInputElement>) => {
  const el = e.currentTarget
  el.dataset.justFocused = '1'
  el.select()
}
const keepSelection = (e: MouseEvent<HTMLInputElement>) => {
  if (e.currentTarget.dataset.justFocused) {
    e.preventDefault()
    delete e.currentTarget.dataset.justFocused
  }
}
/** A button in a row that must not take the cursor from the pieces box being typed in. */
const noFocus = (e: MouseEvent) => e.preventDefault()

/** Only one picker on the screen listens for a scanner at a time: the newest. */
let listening: symbol | null = null

export function BundlePicker({
  rows,
  columns,
  values,
  onChange,
  fillColumn,
  held,
  extraColumns = [],
  availableLabel,
  empty,
  allowOver = false,
  allowPart = true,
  check,
  grade,
  besideScan,
  repeatWords,
  moId,
  what = 'this window',
  stepName,
  unavailable = [],
  onAdded,
  onRemoved,
  onUnknown,
}: {
  rows: BundleRow[]
  columns: QtyColumn[]
  values: QtyValues
  onChange: (rowId: string, colKey: string, value: string) => void
  /** The column a bundle picked fills with all it has. */
  fillColumn: string
  held?: (rowId: string) => number
  extraColumns?: ExtraColumn[]
  /** The available column's heading: "Available pcs", or "Pending pcs" where pieces are waiting to be counted. */
  availableLabel: string
  /** Said when there is no bundle to pick. */
  empty?: string
  /** More than a bundle has is marked but allowed (a count that comes out higher: the window asks for approval). */
  allowOver?: boolean
  /** Part of a bundle may be taken (the default). Off: all its pieces or none. */
  allowPart?: boolean
  /** The window's own refusal for a bundle about to be picked, in its own words; null lets it in. */
  check?: (row: BundleRow, how: AddedHow) => string | null
  /** One grade only: its name in the headings and messages ("B-grade"). The rows carry that grade's pieces. */
  grade?: string
  /** A control of the window's own beside the scan box (a grade switch). */
  besideScan?: ReactNode
  /** What a bundle scanned again says (default "Already added."). */
  repeatWords?: string
  /** The window's order: a bundle of another order is refused with its MO number. */
  moId?: string
  what?: string
  /** The stage this window works at, for the refusals' words. */
  stepName?: string
  unavailable?: UnavailableBundle[]
  onAdded: (rowId: string, how: AddedHow) => void
  onRemoved: (rowId: string) => void
  /** A bundle that is not one of the rows: the window may take it itself. Return words to show, or null to refuse it. */
  onUnknown?: (b: ScannedBundle) => Note | null | Promise<Note | null>
}) {
  const heldOf = (rowId: string) => held?.(rowId) ?? 0
  const total = (rowId: string) => columns.reduce((s, c) => s + n(values[rowId]?.[c.key]), 0)
  const fullOf = (row: BundleRow) => Math.max(0, row.available - heldOf(row.id))
  const [how, setHow] = useState<Record<string, AddedHow>>({})
  // A picked bundle whose box was emptied while typing: still picked until the box is left.
  const [holding, setHolding] = useState<string | null>(null)
  const picked = (rowId: string) => total(rowId) > 0 || holding === rowId
  const [note, setNote] = useState<Note | null>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState<string | null>(null)
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  const [showGone, setShowGone] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  /*
   * Bundles picked on the screen, waiting for their sticker to be scanned (24 Dec 2026, the owner: picking and scanning
   * "should be same … show them the exact sticker … then user will scan that code"). A tap, a typed number, a size or
   * Pick all shows each bundle's sticker in turn; only a scan — of the sticker on the screen or on the bundle — adds it,
   * so every bundle goes in the one way, with the same checks and history. Scanning the bundle's own sticker straight
   * away (scanner or camera) needs nothing more.
   */
  const [waiting, setWaiting] = useState<string[]>([])
  const [asked, setAsked] = useState(0)
  // A bundle that has left the list (sent on elsewhere, the window reloaded) is no longer asked for.
  useEffect(() => {
    const ids = new Set(rows.map((r) => r.id))
    setWaiting((w) => (w.every((id) => ids.has(id)) ? w : w.filter((id) => ids.has(id))))
  }, [rows])
  const [camera, setCamera] = useState(false)
  const [hasCamera, setHasCamera] = useState(false)
  const [scannerMode, setScannerMode] = useState(false)
  const [settings, setSettings] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const rowsRef = useRef(rows)
  rowsRef.current = rows

  // A camera only where there is one, and only on a secure page (https or this computer): else no button, no error.
  useEffect(() => {
    let alive = true
    if (typeof window === 'undefined' || !window.isSecureContext || !navigator.mediaDevices?.enumerateDevices) return
    navigator.mediaDevices
      .enumerateDevices()
      .then((ds) => alive && setHasCamera(ds.some((d) => d.kind === 'videoinput')))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  // "This device has a scanner", remembered on this device (the same switch as the store's scan screens).
  useEffect(() => {
    try {
      setScannerMode(localStorage.getItem(SCANNER_MODE_KEY) === '1')
    } catch {
      // A browser that keeps nothing.
    }
  }, [])
  const switchScannerMode = (on: boolean) => {
    setScannerMode(on)
    try {
      localStorage.setItem(SCANNER_MODE_KEY, on ? '1' : '0')
    } catch {
      // Kept for this visit only.
    }
  }
  // At a desk the box has the cursor when the window opens; on a phone only with a scanner (else the keyboard opens).
  useEffect(() => {
    const touch = window.matchMedia?.('(pointer: coarse)').matches
    if (!touch || scannerMode) inputRef.current?.focus({ preventScroll: true })
  }, [scannerMode])

  // Grouped by order (only when the window holds more than one), by colour (only when it holds more than one), then
  // by size, in the bundles' own order.
  const orders = useMemo(() => [...new Set(rows.map((r) => bundleMoShort(r.code)))], [rows])
  const showColour = useMemo(() => new Set(rows.map((r) => r.colour ?? '').filter(Boolean)).size > 1, [rows])
  const keyOf = (r: BundleRow) => `${bundleMoShort(r.code)}|${showColour ? (r.colour ?? '') : ''}|${r.size ?? '—'}`
  const many = rows.length > MANY

  const bring = (row: BundleRow) => {
    setFlash(row.id)
    window.setTimeout(() => setFlash((f) => (f === row.id ? null : f)), 1400)
    if (many) setOpenGroups((s) => (s.has(keyOf(row)) ? s : new Set(s).add(keyOf(row))))
    window.setTimeout(() => rootRef.current?.querySelector(`[data-pick="${row.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0)
  }
  const refuse = (text: string, tone: Note['tone'] = 'warn') => {
    setNote({ tone, text })
    if (tone === 'warn') beep(false)
  }
  const sizeWords = (row: BundleRow) => (row.size ? ` · size ${row.size}` : '')

  /** Picks a bundle with all its pieces, quietly. The window's own refusal, if it has one, comes back instead. */
  const pick = (row: BundleRow, way: AddedHow): string | null => {
    const why = check?.(row, way)
    if (why) return why
    for (const c of columns) onChange(row.id, c.key, c.key === fillColumn ? String(fullOf(row)) : '')
    setHow((h) => ({ ...h, [row.id]: way }))
    onAdded(row.id, way)
    return null
  }
  /** Takes a bundle off, quietly: its boxes emptied, how it came forgotten. */
  const drop = (row: BundleRow) => {
    for (const c of columns) onChange(row.id, c.key, '')
    setHow((h) => {
      const next = { ...h }
      delete next[row.id]
      return next
    })
    onRemoved(row.id)
    setHolding((x) => (x === row.id ? null : x))
  }
  /** Bundles chosen on the screen: their stickers shown one by one, to be scanned. The window's refusal comes first. */
  const askScan = (list: BundleRow[]) => {
    const todo: BundleRow[] = []
    let why: string | null = null
    for (const r of list) {
      if (picked(r.id)) continue
      const no = check?.(r, 'SCANNED')
      if (no) why ??= no
      else todo.push(r)
    }
    if (!todo.length) return why ? refuse(why) : undefined
    setWaiting(todo.map((r) => r.id))
    setAsked(todo.length)
    setNote({ tone: 'info', text: todo.length === 1 ? `Scan ${bundleTail(todo[0].code)}'s sticker to add it.` : `Scan the ${todo.length} stickers to add them.` })
  }
  const add = (row: BundleRow, way: AddedHow) => {
    if (picked(row.id)) {
      // A repeat never takes it off, adds it twice or changes its pieces.
      refuse(repeatWords ?? 'Already added.', 'info')
      bring(row)
      return
    }
    if (way !== 'SCANNED') return askScan([row])
    const why = pick(row, way)
    setWaiting((w) => (w.includes(row.id) ? w.filter((x) => x !== row.id) : w))
    if (why) return refuse(why)
    setNote({ tone: 'ok', text: `${bundleTail(row.code)}${sizeWords(row)} · ${HOW_WORDS[way]} · ${pcs(fullOf(row))} pcs` })
    bring(row)
    beep(true)
  }
  const remove = (row: BundleRow) => {
    drop(row)
    setNote({ tone: 'info', text: `${bundleTail(row.code)} taken off.` })
  }
  const toggle = (row: BundleRow) => (picked(row.id) ? remove(row) : askScan([row]))

  /** Pieces typed in a bundle's box: picks it if it was not, else only its pieces change. */
  const typeQty = (row: BundleRow, key: string, v: string) => {
    // A letter in a pieces box (a scanner's first key) changes nothing: nothing to do, nothing to redraw.
    if (v === (values[row.id]?.[key] ?? '')) return
    if (!picked(row.id)) {
      // Not in yet: its sticker first; once scanned it comes in with all its pieces, and the number can be changed.
      if (Number(v) > 0) askScan([row])
      return
    }
    onChange(row.id, key, v)
    const rest = columns.reduce((s, c) => s + (c.key === key ? Number(v) || 0 : n(values[row.id]?.[c.key])), 0)
    setHolding((x) => (rest === 0 ? row.id : x === row.id ? null : x))
  }
  /** Left empty or at 0: taken off. */
  const leave = (row: BundleRow) => {
    if (holding !== row.id) return
    setHolding(null)
    if (total(row.id) === 0) remove(row)
  }

  /** Where a scanned bundle is, as the reason it cannot be added here. */
  const notHere = (b: ScannedBundle): string => {
    if (b.cancelled) return 'Cancelled bundle.'
    const gone = unavailable.find((u) => u.id === b.id)
    const live = b.places.filter((p) => p.qty > 0 && !['PACKED', 'PACKED_B', 'SCRAPPED'].includes(p.bucket)).sort((x, y) => y.qty - x.qty)
    const at = live[0]
    if (at && at.step !== stepName) return `Already sent to ${at.vendor ?? at.step}${at.since ? ` on ${day(at.since)}` : ''}.`
    if (gone) return `${gone.reason}.`
    if (!live.length && b.places.some((p) => p.bucket === 'PACKED' || p.bucket === 'PACKED_B')) return 'Already packed.'
    return b.where
  }

  /** A code from the scanner, the camera or the box: the same for all three, only how it came differs. */
  const handle = async (raw: string, way: AddedHow) => {
    const code = codeFromScan(raw).trim().toUpperCase()
    if (!code) return
    setTyped('')
    const list = rowsRef.current
    // The full number; or the short one the sticker prints large, MO0001-B001 or B001, when it fits one bundle here.
    const row =
      list.find((r) => r.code.toUpperCase() === code) ??
      (() => {
        const fits = list.filter((r) => r.code.toUpperCase().endsWith(`-${code}`))
        return fits.length === 1 ? fits[0] : undefined
      })()
    if (row) return add(row, way)
    setBusy(true)
    try {
      const found = await findBundle(code, moId)
      if (!found.bundle) return refuse(found.matches.length ? `${code} fits ${found.matches.length} bundles. Type more of the number, or tap the one you mean.` : 'Not a bundle sticker.')
      const b = found.bundle
      if (moId && b.moId !== moId) return refuse(`This bundle is from ${bundleMoShort(b.code)}, not this order.`)
      const same = list.find((r) => r.id === b.id)
      if (same) return add(same, way)
      const taken = onUnknown ? await onUnknown(b) : null
      if (taken) {
        if (taken.tone === 'warn') beep(false)
        return setNote(taken)
      }
      refuse(notHere(b))
    } catch (err) {
      refuse(err instanceof ApiError && err.status === 404 ? 'Not a bundle sticker.' : err instanceof ApiError ? err.message : 'Could not look that bundle up. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const handleRef = useRef(handle)
  handleRef.current = handle

  // A handheld scanner anywhere in the window (the owner: "without clicking the scan box first … it must not add
  // characters to a field the user is typing in"): a burst of keys ending in Enter is a scan. The first key of a
  // burst has already reached whatever field had the cursor, so that field is put back as it was.
  useEffect(() => {
    const me = Symbol('bundle-picker')
    listening = me
    type Snap = { value: string; s: number | null; e: number | null }
    type Field = HTMLInputElement | HTMLTextAreaElement
    const st = {
      buf: '',
      first: 0,
      last: 0,
      burst: false,
      el: null as Field | null,
      snap: null as Snap | null,
      timer: 0,
      // The last few keys that reached the field one by one, each soon after the one before: a scanner's first keys
      // can come a little late on a busy page, and still be the scan's. Each with the field as it was before it.
      slow: [] as Array<{ key: string; at: number; snap: Snap | null }>,
    }
    const SLOW_MAX = 6
    const reset = () => {
      st.buf = ''
      st.burst = false
      st.el = null
      st.snap = null
      st.slow = []
      window.clearTimeout(st.timer)
    }
    // A burst that never ended in Enter was fast typing after all: what it held goes back where it was typed.
    const giveBack = () => {
      if (st.burst && st.el && st.snap) {
        const el = st.el
        const at = st.snap.s ?? el.value.length
        restoreField(el, { value: st.snap.value.slice(0, at) + st.buf + st.snap.value.slice(st.snap.e ?? at), s: at + st.buf.length, e: at + st.buf.length })
      }
      reset()
    }
    const onKey = (e: KeyboardEvent) => {
      if (listening !== me || e.ctrlKey || e.metaKey || e.altKey) return
      // When the key was pressed, not when the page got round to it: a window busy drawing must not split a scan.
      const now = e.timeStamp || performance.now()
      const target = e.target as HTMLElement | null
      const field = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null
      if (e.key === 'Enter') {
        const n = st.buf.length
        const avg = n > 1 ? (st.last - st.first) / (n - 1) : Infinity
        if (st.burst && n >= BURST_MIN && now - st.last < 120 && avg <= SCAN_AVG_MS) {
          e.preventDefault()
          e.stopPropagation()
          const code = st.buf
          reset()
          void handleRef.current(code, 'SCANNED')
          // A scan while typing a bundle's pieces leaves the cursor in that box; else back to the scan box.
          if (!rootRef.current?.querySelector('table')?.contains(document.activeElement)) inputRef.current?.focus({ preventScroll: true })
        } else if (st.burst) giveBack()
        else reset()
        return
      }
      if (e.key.length !== 1) return
      const gap = now - st.last
      const keep = () => {
        e.preventDefault()
        e.stopPropagation()
        window.clearTimeout(st.timer)
        st.timer = window.setTimeout(giveBack, GIVE_BACK_MS)
      }
      // In a scan: the next key, held back from the field. A long pause, or another field, ends it as typing.
      if (st.burst) {
        if (gap <= BURST_HOLD_MS && field === st.el) {
          st.buf += e.key
          st.last = now
          return keep()
        }
        giveBack()
      }
      if (field !== st.el || gap > BURST_HOLD_MS) st.slow = []
      if (st.slow.length && gap <= BURST_GAP_MS) {
        // A scan starting: the keys that reached the field just before were its first ones — taken back out of it.
        st.burst = true
        st.snap = st.slow[0].snap
        st.first = st.slow[0].at
        st.buf = st.slow.map((k) => k.key).join('') + e.key
        st.slow = []
        if (st.el && st.snap) restoreField(st.el, st.snap)
        st.last = now
        return keep()
      }
      // One more key that reaches its field as typed.
      st.el = field
      st.slow.push({ key: e.key, at: now, snap: field ? { value: field.value, s: field.selectionStart, e: field.selectionEnd } : null })
      if (st.slow.length > SLOW_MAX) st.slow.shift()
      st.last = now
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.clearTimeout(st.timer)
      if (listening === me) listening = null
    }
  }, [])

  // The camera: one read, then it stops (a camera left running reads the same sticker three times).
  useEffect(() => {
    if (!camera) return
    let cancelled = false
    let stop: (() => void) | undefined
    ;(async () => {
      const { BrowserMultiFormatReader } = await import('@zxing/browser')
      if (cancelled || !videoRef.current) return
      const reader = new BrowserMultiFormatReader()
      const controls = await reader.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } } }, videoRef.current, (result) => {
        if (!result || cancelled) return
        cancelled = true
        navigator.vibrate?.(80)
        stop?.()
        setCamera(false)
        void handleRef.current(result.getText(), 'SCANNED')
      })
      stop = () => controls.stop()
      if (cancelled) controls.stop()
    })().catch((err: unknown) => {
      const name = (err as { name?: string })?.name
      setCamera(false)
      refuse(name === 'NotAllowedError' ? 'The camera was not allowed: allow it in the browser’s site settings.' : 'The camera could not be started.')
    })
    return () => {
      cancelled = true
      stop?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera])

  // Typing filters the rows live: B00, 40, MO0001-B0.
  const f = typed.trim().toUpperCase()
  const matches = (r: BundleRow) => !f || r.code.toUpperCase().includes(f) || shortBundleNo(r.code).includes(f) || (r.size ?? '').toUpperCase() === f
  const shown = rows.filter(matches)
  const submitTyped = () => {
    if (!f || busy) return
    if (shown.length === 1) return void handle(shown[0].code, 'TYPED')
    void handle(f, 'TYPED')
  }

  const groups = useMemo(() => {
    const out: Array<{ key: string; mo: string; colour: string; size: string; rows: BundleRow[] }> = []
    for (const r of shown) {
      const key = keyOf(r)
      const g = out.find((x) => x.key === key)
      if (g) g.rows.push(r)
      else out.push({ key, mo: bundleMoShort(r.code), colour: r.colour ?? '', size: r.size ?? '—', rows: [r] })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, showColour])

  const pickedRows = rows.filter((r) => picked(r.id))
  const colSum = (key: string, list: BundleRow[] = rows) => list.reduce((s, r) => s + n(values[r.id]?.[key]), 0)
  const availSum = (list: BundleRow[]) => list.reduce((s, r) => s + r.available, 0)
  const isOver = (r: BundleRow) => total(r.id) + heldOf(r.id) > r.available
  const isPart = (r: BundleRow) => !allowPart && total(r.id) > 0 && total(r.id) + heldOf(r.id) < r.available
  // The line says what is wrong while it is wrong: more pieces than a bundle has, or part of a whole-only bundle.
  const overRow = allowOver ? undefined : rows.find(isOver)
  const partRow = rows.find(isPart)
  const line: Note | null = overRow ? { tone: 'warn', text: overWords(overRow, availableLabel, grade) } : partRow ? { tone: 'warn', text: wholeWords(partRow, grade) } : note

  const sizeTap = (list: BundleRow[], size: string) => {
    if (list.every((r) => picked(r.id))) {
      list.forEach(drop)
      return setNote({ tone: 'info', text: `Size ${size} taken off.` })
    }
    askScan(list)
  }
  // Pick all: the bundles not picked yet, each sticker to be scanned; pieces already typed stay as they are.
  const pickAll = () => askScan(rows)
  // The sticker being asked for: the first waiting bundle still in the list.
  const asking = waiting.map((id) => rows.find((r) => r.id === id)).find(Boolean)
  const skip = () => {
    if (!asking) return
    setWaiting((w) => w.filter((id) => id !== asking.id))
    setNote({ tone: 'info', text: `${bundleTail(asking.code)} left out.` })
  }
  const stopAsking = () => {
    setWaiting([])
    setNote({ tone: 'info', text: 'Nothing more added.' })
  }
  const clearAll = () => {
    pickedRows.forEach(drop)
    setNote({ tone: 'info', text: 'All taken off.' })
  }

  // Long press (a phone) or right click on a bundle: its sticker, as printed — as the QR at the row's end.
  const press = useRef<{ timer: number; fired: boolean }>({ timer: 0, fired: false })
  const pressHandlers = (row: BundleRow) => ({
    onPointerDown: () => {
      press.current.fired = false
      press.current.timer = window.setTimeout(() => {
        press.current.fired = true
        setPreview(row.code)
      }, 550)
    },
    onPointerUp: () => window.clearTimeout(press.current.timer),
    onPointerLeave: () => window.clearTimeout(press.current.timer),
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault()
      setPreview(row.code)
    },
    onClick: () => {
      if (press.current.fired) return
      toggle(row)
    },
  })

  const lead = showColour ? 3 : 2
  const cols = lead + 1 + columns.length + extraColumns.length + 1
  const availHead = grade ? `${availableLabel} · ${grade}` : availableLabel
  // Tighter on a phone, so Size, Bundle, Available, Send pcs and the QR fit its width.
  const cell = 'px-1.5 py-1 sm:px-2'
  const foot = 'bg-secondary border-border sticky bottom-0 z-10 border-t px-1.5 py-2 sm:px-2'
  // A window with several pieces columns (Work, Count in) is wider than a phone: there its table scrolls sideways.
  const wide = columns.length + extraColumns.length > 1

  return (
    <div ref={rootRef} data-bundle-picker>
      {/* The scan box: one line, the camera inside it, the window's own control beside it, the scanner switch behind the settings icon. */}
      <div className="flex items-center gap-2">
        <div className="border-primary/40 bg-secondary focus-within:border-primary flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border-2 px-3">
          {busy ? <Loader2 size={16} className="text-primary shrink-0 animate-spin" /> : <ScanLine size={16} className="text-primary shrink-0" aria-hidden />}
          <input
            ref={inputRef}
            className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 border-0 bg-transparent text-sm font-medium outline-none"
            placeholder="Scan, type or tap a bundle"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                // A bundle is not the window's "next box": it is added from here.
                e.preventDefault()
                e.stopPropagation()
                submitTyped()
              } else if (e.key === 'Escape' && typed) {
                e.stopPropagation()
                setTyped('')
              }
            }}
            inputMode={scannerMode ? 'none' : undefined}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-label="Scan a bundle"
            data-scan-box
          />
          {typed && (
            <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setTyped('')} aria-label="Clear what was typed">
              <X size={14} />
            </button>
          )}
          {hasCamera && (
            <button type="button" className="text-primary hover:text-primary/80" onClick={() => setCamera((c) => !c)} aria-label={camera ? 'Stop camera' : 'Use camera'} title={camera ? 'Stop camera' : 'Use camera'}>
              {camera ? <CameraOff size={17} /> : <Camera size={17} />}
            </button>
          )}
        </div>
        {besideScan}
        <div className="relative">
          <button type="button" className="btn-ghost h-10 w-10 justify-center p-0" onClick={() => setSettings((s) => !s)} aria-label="Scanner settings" title="Scanner settings" aria-expanded={settings}>
            <Settings2 size={16} />
          </button>
          {settings && (
            <div className="border-border bg-card absolute right-0 top-11 z-20 w-72 rounded-lg border p-3 text-sm shadow-lg">
              <label className="flex items-start gap-2">
                <input type="checkbox" className="accent-primary mt-0.5 h-4 w-4" checked={scannerMode} onChange={(e) => switchScannerMode(e.target.checked)} />
                <span>
                  This device has a scanner (built in or Bluetooth)
                  <span className="text-muted-foreground block text-xs">The box keeps the cursor and the on-screen keyboard stays shut. Remembered on this device.</span>
                </span>
              </label>
            </div>
          )}
        </div>
      </div>
      {camera && (
        <div className="relative mt-2 aspect-square max-w-xs overflow-hidden rounded-xl bg-black">
          <video ref={videoRef} className="h-full w-full object-cover" muted playsInline />
          <div className="pointer-events-none absolute inset-[18%] rounded-lg border-4 border-white/80" />
        </div>
      )}

      {/* The last thing done, or what is wrong — always this one line, so the window does not jump. */}
      <div className="flex min-h-[2.25rem] items-center text-sm" role="status" aria-live="polite" data-pick-line>
        {line ? (
          <span className={line.tone === 'warn' ? 'font-medium text-red-400' : line.tone === 'ok' ? 'font-medium text-emerald-500' : 'text-muted-foreground'}>{line.text}</span>
        ) : (
          <span className="text-muted-foreground">Scan a sticker, type its number, tap a bundle, or type its pieces.</span>
        )}
      </div>

      {/* One row per bundle, grouped by size: the bundle's button picks it, its box holds its pieces, both in step. */}
      <div className={`border-border rounded-lg border ${wide ? 'max-sm:overflow-x-auto' : ''}`}>
        <table className="w-full border-collapse text-sm" data-grid data-grid-arrows data-grid-end="next">
          <thead>
            <tr className="text-muted-foreground border-border border-b text-left text-xs">
              {showColour && <th className={`${cell} font-medium`}>Colour</th>}
              <th className={`${cell} w-10 font-medium sm:w-14`}>Size</th>
              <th className={`${cell} font-medium`}>Bundle</th>
              <th className={`${cell} text-right font-medium`}>{availHead}</th>
              {columns.map((c) => (
                <th key={c.key} className={`${cell} w-16 text-right font-medium sm:w-20 ${c.bad ? 'warn-text' : ''}`}>
                  {c.label}
                </th>
              ))}
              {extraColumns.map((c) => (
                <th key={c.key} className={`${cell} font-medium ${c.width ?? ''}`}>
                  {c.label}
                </th>
              ))}
              <th className={`${cell} w-8 sm:w-10`}>
                <span className="sr-only">Sticker</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {!rows.length && (
              <tr>
                <td colSpan={cols} className="text-muted-foreground px-3 py-3 text-sm">
                  {empty ?? `Nothing here for ${what}.`}
                </td>
              </tr>
            )}
            {rows.length > 0 && !shown.length && (
              <tr>
                <td colSpan={cols} className="text-muted-foreground px-3 py-3 text-sm">
                  No bundle matches “{typed}”.
                </td>
              </tr>
            )}
            {groups.map((g, gi) => {
              const open = !many || openGroups.has(g.key) || !!f
              const allOn = g.rows.every((r) => picked(r.id))
              const moHead = orders.length > 1 && (gi === 0 || groups[gi - 1].mo !== g.mo)
              const colourHead = showColour && (gi === 0 || groups[gi - 1].colour !== g.colour || groups[gi - 1].mo !== g.mo)
              const sizeButton = (
                <button
                  type="button"
                  data-grid-skip
                  onMouseDown={noFocus}
                  className={`h-10 rounded-md px-1 text-base font-semibold sm:h-7 ${allOn ? 'text-primary' : 'text-foreground hover:text-primary'}`}
                  onClick={() => sizeTap(g.rows, g.size)}
                  title={allOn ? `Take off every bundle of size ${g.size}` : `Add every bundle of size ${g.size} not added yet`}
                  aria-label={`Size ${g.size}: ${allOn ? 'take off' : 'add'} all`}
                >
                  {g.size}
                </button>
              )
              return (
                <Fragment key={g.key}>
                  {moHead && (
                    <tr>
                      <td colSpan={cols} className="bg-secondary text-muted-foreground px-2 py-1 text-xs font-semibold uppercase tracking-wide">
                        {g.mo}
                      </td>
                    </tr>
                  )}
                  {many && (
                    <tr className="bg-secondary/50 border-border border-b">
                      {showColour && <td className={`${cell} text-xs`}>{colourHead ? g.colour : ''}</td>}
                      <td className={cell}>{sizeButton}</td>
                      <td className={cell}>
                        <button
                          type="button"
                          className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
                          onClick={() => setOpenGroups((s) => {
                            const next = new Set(s)
                            if (next.has(g.key)) next.delete(g.key)
                            else next.add(g.key)
                            return next
                          })}
                          aria-expanded={open}
                        >
                          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          {g.rows.filter((r) => picked(r.id)).length} of {g.rows.length} {g.rows.length === 1 ? 'bundle' : 'bundles'}
                        </button>
                      </td>
                      <td className={`${cell} text-right tabular-nums`}>{pcs(availSum(g.rows))}</td>
                      {columns.map((c) => (
                        <td key={c.key} className={`${cell} text-right font-medium tabular-nums`}>
                          {pcs(colSum(c.key, g.rows))}
                        </td>
                      ))}
                      {extraColumns.map((c) => (
                        <td key={c.key} />
                      ))}
                      <td />
                    </tr>
                  )}
                  {open &&
                    g.rows.map((r, ri) => {
                      const on = picked(r.id)
                      const bad = (!allowOver && isOver(r)) || isPart(r)
                      const warn = allowOver && isOver(r)
                      return (
                        <tr key={r.id} data-grid-row data-pick={r.id} className={`border-border border-b transition-colors ${flash === r.id ? 'bg-primary/10' : ''}`}>
                          {showColour && <td className={`${cell} text-xs`}>{!many && ri === 0 && colourHead ? r.colour : ''}</td>}
                          <td className={cell}>{!many && ri === 0 ? sizeButton : null}</td>
                          <td className={cell}>
                            <div className="flex items-center gap-2 whitespace-nowrap">
                              <button
                                type="button"
                                data-grid-skip
                                onMouseDown={noFocus}
                                className={`inline-flex h-10 shrink-0 items-center gap-1 rounded-md border px-2 text-sm font-medium tabular-nums transition sm:h-7 sm:px-2.5 ${
                                  on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:border-primary/60'
                                }`}
                                title={`${shortBundleNo(r.code)}${r.line ? ` · ${r.line}` : ''}. Tap to ${on ? 'take it off' : 'add it with all its pieces'}.`}
                                aria-pressed={on}
                                aria-label={`${shortBundleNo(r.code)}${on ? ', added' : ''}`}
                                {...pressHandlers(r)}
                              >
                                {on && <Check size={13} />}
                                {bundleTail(r.code)}
                              </button>
                              {on && how[r.id] && <span className="text-muted-foreground hidden text-xs sm:inline">{HOW_WORDS[how[r.id]]}</span>}
                              {r.note && <span className="text-muted-foreground truncate text-xs">{r.note}</span>}
                            </div>
                          </td>
                          <td className={`${cell} text-right tabular-nums`}>{pcs(r.available)}</td>
                          {columns.map((c) => (
                            <td key={c.key} className={`${cell} text-right`}>
                              <StepInput
                                wheel={false}
                                className={`form-input ml-auto h-10 w-14 px-2 text-right tabular-nums sm:h-7 sm:w-16 ${bad ? 'border-red-500 text-red-400' : warn ? 'border-amber-500/70' : ''}`}
                                value={values[r.id]?.[c.key] ?? ''}
                                onValueChange={(v) => typeQty(r, c.key, v)}
                                onFocus={selectOnFocus}
                                onMouseUp={keepSelection}
                                onBlur={() => leave(r)}
                                aria-label={`${shortBundleNo(r.code)} ${c.label}`}
                                aria-invalid={bad || undefined}
                              />
                            </td>
                          ))}
                          {extraColumns.map((c) => (
                            <td key={c.key} className={`${cell} ${c.width ?? ''}`}>
                              {c.cell(r)}
                            </td>
                          ))}
                          <td className={`${cell} text-center`}>
                            <button
                              type="button"
                              data-grid-skip
                              onMouseDown={noFocus}
                              className="btn-ghost text-muted-foreground hover:text-primary h-10 w-8 justify-center p-0 sm:h-7 sm:w-7"
                              onClick={() => setPreview(r.code)}
                              aria-label={`Sticker of ${shortBundleNo(r.code)}`}
                              title="Its sticker, as printed"
                            >
                              <QrCode size={15} />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                </Fragment>
              )
            })}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              {/* The totals, kept in view at the bottom while the list scrolls. The window's own button sends. */}
              <tr>
                <td colSpan={lead} className={`${foot} rounded-bl-lg`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="tabular-nums" data-pick-count>
                      {pickedRows.length} of {rows.length} {rows.length === 1 ? 'bundle' : 'bundles'}
                    </span>
                    <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onMouseDown={noFocus} onClick={pickAll} disabled={pickedRows.length === rows.length}>
                      Pick all
                    </button>
                    <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onMouseDown={noFocus} onClick={clearAll} disabled={!pickedRows.length}>
                      Clear
                    </button>
                  </div>
                </td>
                <td className={`${foot} text-right font-semibold tabular-nums`}>{pcs(availSum(rows))}</td>
                {columns.map((c) => (
                  <td key={c.key} className={`${foot} text-right font-semibold tabular-nums`} data-pick-total={c.key}>
                    {pcs(colSum(c.key))}
                  </td>
                ))}
                {extraColumns.map((c) => (
                  <td key={c.key} className={foot}>
                    {c.total ?? null}
                  </td>
                ))}
                <td className={`${foot} rounded-br-lg`} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {unavailable.length > 0 && (
        <div className="mt-2">
          <button type="button" className="text-muted-foreground flex items-center gap-1 text-xs font-medium" onClick={() => setShowGone((v) => !v)} aria-expanded={showGone}>
            {showGone ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Not available ({unavailable.length})
          </button>
          {showGone && (
            <div className="mt-1.5 flex flex-wrap gap-1.5 pb-1">
              {unavailable.map((u) => (
                <span key={u.id} className="border-border bg-secondary text-muted-foreground inline-flex h-8 items-center rounded-md border px-2.5 text-xs opacity-80" title={u.reason}>
                  {bundleTail(u.code)}
                  {u.size ? ` · ${u.size}` : ''} · {u.reason}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {preview && <BundleStickerPreview code={preview} onClose={() => setPreview(null)} />}
      {asking && !preview && !camera && (
        <BundleStickerPreview
          code={asking.code}
          onClose={stopAsking}
          ask={{
            step: asked > 1 ? `${asked - waiting.length + 1} of ${asked}` : null,
            onSkip: asked > 1 ? skip : undefined,
            onCamera: hasCamera ? () => setCamera(true) : undefined,
            // A scan refused while the sticker is up: said on it, not only on the line behind it.
            message: note?.tone === 'warn' ? note.text : null,
          }}
        />
      )}
    </div>
  )
}

/** The window's `addedHow` for a save: how each bundle saved was added, by bundle id. */
export const addedHowFor = (bundleIds: string[], how: Record<string, AddedHow>) =>
  Object.fromEntries(bundleIds.filter((id) => how[id]).map((id) => [id, how[id]])) as Record<string, AddedHow>

/** Keeps how each bundle was added, for the save, and its "scanned" set. */
export function useAddedHow() {
  const [how, setHow] = useState<Record<string, AddedHow>>({})
  const onAdded = useCallback((rowId: string, way: AddedHow) => setHow((h) => ({ ...h, [rowId]: way })), [])
  const onRemoved = useCallback(
    (rowId: string) =>
      setHow((h) => {
        const next = { ...h }
        delete next[rowId]
        return next
      }),
    [],
  )
  return { how, onAdded, onRemoved }
}
