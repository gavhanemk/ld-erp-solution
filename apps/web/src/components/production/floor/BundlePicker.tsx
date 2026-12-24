'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Camera, CameraOff, Check, ChevronDown, ChevronRight, Loader2, ScanLine, Settings2, X } from 'lucide-react'
import { bundleMoShort, bundleTail, shortBundleNo } from '@ld-erp/shared'
import { ApiError } from '@/lib/api'
import { codeFromScan } from '@/lib/stickerLink'
import { StepInput } from '@/components/ui/StepInput'
import { findBundle, type ScannedBundle } from './BundleScanBox'
import { BundleStickerPreview } from './BundleStickerPreview'
import type { BundleRow, ExtraColumn, QtyColumn, QtyValues } from './BundleQtyTable'
import { pcs } from './types'

/*
 * The bundle picker (24 Dec 2026, the owner's prompt "Bundle picker (scan or tap)"): one compact row per size
 * in place of the bundle table, in every floor window that adds bundles. A bundle is added the easiest way:
 *
 * - scanned (a handheld scanner — anywhere in the window, without clicking the box — or the phone's camera),
 * - tapped on the screen (each bundle a small button; the size adds or removes all of that size),
 * - typed (B002, MO0001-B002; typing filters the buttons, Enter adds the one left).
 *
 * All three do the same, and the window keeps how each bundle came (shown in its history). The line under the
 * scan box shows the bundle just added — its pieces can be changed there — or, in the same place, why a scan was
 * refused, so the window never jumps. Its sticker opens on the screen exactly as printed.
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
/** Keys a handheld scanner types closer together than this are a scan, not a person typing. */
const BURST_GAP_MS = 35
/** Once a scan has started, a Bluetooth scanner may stop for a moment in the middle of a sticker: still the same scan. */
const BURST_HOLD_MS = 100
/** A scan, taken as a whole, comes this fast per key on average; a person typing never does. */
const SCAN_AVG_MS = 50
const BURST_MIN = 4
/** Past this many bundles, each size shows one line of buttons and "+N more". */
const MANY = 40
const ONE_LINE = 8
const n = (v: string | undefined) => Number(v) || 0
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : null)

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
  /** The column a bundle added fills with all it has. */
  fillColumn: string
  held?: (rowId: string) => number
  extraColumns?: ExtraColumn[]
  availableLabel: string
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
  const added = (rowId: string) => total(rowId) > 0
  const [how, setHow] = useState<Record<string, AddedHow>>({})
  const [current, setCurrent] = useState<string | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState<string | null>(null)
  const [openSizes, setOpenSizes] = useState<Set<string>>(new Set())
  const [showGone, setShowGone] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const [camera, setCamera] = useState(false)
  const [hasCamera, setHasCamera] = useState(false)
  const [scannerMode, setScannerMode] = useState(false)
  const [settings, setSettings] = useState(false)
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

  const bring = (rowId: string) => {
    setCurrent(rowId)
    setFlash(rowId)
    window.setTimeout(() => setFlash((f) => (f === rowId ? null : f)), 1400)
    window.setTimeout(() => document.querySelector(`[data-pick="${rowId}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0)
  }
  const refuse = (text: string, tone: Note['tone'] = 'warn') => {
    setNote({ tone, text })
    if (tone === 'warn') beep(false)
  }
  const add = (row: BundleRow, way: AddedHow) => {
    if (added(row.id)) {
      // A repeat never takes it off or adds it twice: it only comes back to the line above.
      refuse('Already added.', 'info')
      bring(row.id)
      return
    }
    for (const c of columns) onChange(row.id, c.key, c.key === fillColumn ? String(Math.max(0, row.available - heldOf(row.id))) : '')
    setHow((h) => ({ ...h, [row.id]: way }))
    onAdded(row.id, way)
    setNote(null)
    bring(row.id)
    beep(true)
  }
  const remove = (row: BundleRow) => {
    for (const c of columns) onChange(row.id, c.key, '')
    setHow((h) => {
      const next = { ...h }
      delete next[row.id]
      return next
    })
    onRemoved(row.id)
    setNote(null)
    if (current === row.id) setCurrent(null)
  }
  const toggle = (row: BundleRow) => (added(row.id) ? remove(row) : add(row, 'PICKED'))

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
      if (taken) return setNote(taken)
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
      // The key just before, on its own: a scanner's first key can come a little late, and still be the scan's.
      prev: null as { key: string; at: number; el: Field | null; snap: Snap | null } | null,
    }
    const reset = () => {
      st.buf = ''
      st.burst = false
      st.el = null
      st.snap = null
      st.prev = null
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
      const now = performance.now()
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
          inputRef.current?.focus({ preventScroll: true })
        } else if (st.burst) giveBack()
        else reset()
        return
      }
      if (e.key.length !== 1) return
      const gap = now - st.last
      if (st.burst ? gap > BURST_HOLD_MS : gap > BURST_GAP_MS || !st.buf) {
        // A new run: this key, and what its field held before it.
        if (st.burst) giveBack()
        st.prev = !st.burst && st.buf.length === 1 && gap <= BURST_HOLD_MS ? { key: st.buf, at: st.first, el: st.el, snap: st.snap } : null
        st.buf = e.key
        st.first = now
        st.burst = false
        st.el = field
        st.snap = field ? { value: field.value, s: field.selectionStart, e: field.selectionEnd } : null
      } else {
        if (!st.burst) {
          st.burst = true
          // The key just before came a little late but belongs to this scan: it is taken back out of the field too.
          if (st.prev && st.prev.el === st.el) {
            st.buf = st.prev.key + st.buf
            st.first = st.prev.at
            st.snap = st.prev.snap
          }
          st.prev = null
          if (st.el && st.snap) restoreField(st.el, st.snap)
        }
        st.buf += e.key
        e.preventDefault()
        e.stopPropagation()
        window.clearTimeout(st.timer)
        st.timer = window.setTimeout(giveBack, 150)
      }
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

  // Typing filters the buttons live: B00, 40, MO0001-B0.
  const f = typed.trim().toUpperCase()
  const matches = (r: BundleRow) => !f || r.code.toUpperCase().includes(f) || shortBundleNo(r.code).includes(f) || (r.size ?? '').toUpperCase() === f
  const shown = rows.filter(matches)
  const submitTyped = () => {
    if (!f || busy) return
    if (shown.length === 1) return void handle(shown[0].code, 'TYPED')
    void handle(f, 'TYPED')
  }

  // Grouped by order (only when the window holds more than one), then by size in the bundles' own order.
  const orders = useMemo(() => [...new Set(rows.map((r) => bundleMoShort(r.code)))], [rows])
  const groups = useMemo(() => {
    const out: Array<{ mo: string; size: string; rows: BundleRow[] }> = []
    for (const r of shown) {
      const mo = bundleMoShort(r.code)
      const size = r.size ?? '—'
      const g = out.find((x) => x.mo === mo && x.size === size)
      if (g) g.rows.push(r)
      else out.push({ mo, size, rows: [r] })
    }
    return out
  }, [shown])
  const many = rows.length > MANY
  const addedRows = rows.filter((r) => added(r.id))
  const addedPcs = addedRows.reduce((s, r) => s + total(r.id), 0)
  const allPcs = rows.reduce((s, r) => s + r.available, 0)
  const cur = current ? rows.find((r) => r.id === current) : undefined
  const curAdded = !!cur && added(cur.id)

  // Long press (a phone) or right click: the bundle's sticker, as printed.
  const press = useRef<{ timer: number; fired: boolean }>({ timer: 0, fired: false })
  const pressHandlers = (row: BundleRow) => ({
    onPointerDown: () => {
      press.current.fired = false
      press.current.timer = window.setTimeout(() => {
        press.current.fired = true
        setCurrent(row.id)
        setPreview(row.code)
      }, 550)
    },
    onPointerUp: () => window.clearTimeout(press.current.timer),
    onPointerLeave: () => window.clearTimeout(press.current.timer),
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault()
      setCurrent(row.id)
      setPreview(row.code)
    },
    onClick: () => {
      if (press.current.fired) return
      toggle(row)
    },
  })
  const label = (r: BundleRow) => {
    const t = total(r.id)
    return added(r.id) && t !== r.available ? `${bundleTail(r.code)} · ${t} of ${r.available}` : `${bundleTail(r.code)} · ${r.available}`
  }
  const sizeTap = (list: BundleRow[]) => {
    if (list.every((r) => added(r.id))) list.forEach((r) => remove(r))
    else list.filter((r) => !added(r.id)).forEach((r) => add(r, 'PICKED'))
  }
  const pickAll = () => rows.filter((r) => !added(r.id)).forEach((r) => add(r, 'PICKED'))
  const clearAll = () => {
    addedRows.forEach((r) => remove(r))
    setCurrent(null)
  }

  return (
    <div className="border-border bg-card rounded-lg border" data-bundle-picker>
      {/* The scan box: one line, the camera inside it, the scanner switch behind the small settings icon. */}
      <div className="flex items-center gap-2 px-3 pt-3">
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
        <div className="relative mx-3 mt-2 aspect-square max-w-xs overflow-hidden rounded-xl bg-black">
          <video ref={videoRef} className="h-full w-full object-cover" muted playsInline />
          <div className="pointer-events-none absolute inset-[18%] rounded-lg border-4 border-white/80" />
        </div>
      )}

      {/* The bundle just added, or why a scan was refused — always this one line, so the window does not jump. */}
      <div className="flex min-h-[2.75rem] flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-sm" role="status" aria-live="polite" data-pick-line>
        {note?.tone === 'warn' || (note && !(cur && curAdded)) ? (
          <span className={note!.tone === 'warn' ? 'font-medium text-red-400' : note!.tone === 'ok' ? 'font-medium text-emerald-500' : 'text-muted-foreground'}>{note!.text}</span>
        ) : cur && curAdded ? (
          <>
            {note && <span className="text-muted-foreground">{note.text}</span>}
            <span className="font-semibold text-emerald-500">
              {bundleTail(cur.code)}
              {cur.size ? ` · size ${cur.size}` : ''}
              {how[cur.id] ? ` · ${HOW_WORDS[how[cur.id]]}` : ''}
            </span>
            {columns.map((c) => (
              <label key={c.key} className="flex items-center gap-1.5">
                {columns.length > 1 && <span className={`text-xs ${c.bad ? 'warn-text' : 'text-muted-foreground'}`}>{c.label}</span>}
                <StepInput
                  className="form-input h-8 w-16 text-right text-sm tabular-nums"
                  value={values[cur.id]?.[c.key] ?? ''}
                  max={Math.max(0, cur.available - heldOf(cur.id))}
                  placeholder="0"
                  onValueChange={(v) => onChange(cur.id, c.key, v)}
                  aria-label={`${cur.code} ${c.label}`}
                />
              </label>
            ))}
            <span className="text-muted-foreground">of {pcs(cur.available)} pcs</span>
            {extraColumns.map((c) => (
              <span key={c.key} className="flex items-center gap-1.5">
                <span className="text-muted-foreground text-xs">{c.label}</span>
                {c.cell(cur)}
              </span>
            ))}
            <span className="ml-auto flex gap-2">
              <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setPreview(cur.code)}>
                Sticker
              </button>
              <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => remove(cur)}>
                Remove
              </button>
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">Scan a sticker, type its number, or tap a bundle.</span>
        )}
      </div>

      {/* One compact row per size: the size (tap: all of it) and its bundles as small buttons (tap: add or take off). */}
      <div className="border-border border-t">
        {!rows.length && <p className="text-muted-foreground px-3 py-3 text-sm">Nothing here for {what}.</p>}
        {rows.length > 0 && !shown.length && <p className="text-muted-foreground px-3 py-3 text-sm">No bundle matches “{typed}”.</p>}
        {groups.map((g, i) => {
          const open = !many || openSizes.has(`${g.mo}|${g.size}`) || !!f
          const visible = open ? g.rows : g.rows.slice(0, ONE_LINE)
          const allOn = g.rows.every((r) => added(r.id))
          const sizePcs = g.rows.reduce((s, r) => s + r.available, 0)
          return (
            <Fragment key={`${g.mo}|${g.size}`}>
              {orders.length > 1 && (i === 0 || groups[i - 1].mo !== g.mo) && <div className="bg-secondary text-muted-foreground px-3 py-1 text-xs font-semibold uppercase tracking-wide">{g.mo}</div>}
              <div className="border-border flex items-start gap-3 border-b px-3 py-1 last:border-b-0">
                <button
                  type="button"
                  className={`flex h-10 w-24 shrink-0 items-baseline gap-2 rounded-md px-1 text-left sm:h-8 ${allOn ? 'text-primary' : ''}`}
                  onClick={() => sizeTap(g.rows)}
                  title={allOn ? `Take off every bundle of size ${g.size}` : `Add every bundle of size ${g.size}`}
                  aria-label={`Size ${g.size}: ${allOn ? 'take off' : 'add'} all`}
                >
                  <span className="text-base font-semibold">{g.size}</span>
                  <span className="text-muted-foreground text-xs">{pcs(sizePcs)} pcs</span>
                </button>
                <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                  {visible.map((r) => {
                    const on = added(r.id)
                    return (
                      <button
                        key={r.id}
                        type="button"
                        data-pick={r.id}
                        className={`inline-flex h-10 items-center gap-1 rounded-md border px-2.5 text-sm tabular-nums transition sm:h-8 ${
                          on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:border-primary/60'
                        } ${flash === r.id ? 'ring-primary ring-2 ring-offset-1' : ''}`}
                        title={`${shortBundleNo(r.code)}${r.line ? ` · ${r.line}` : ''} · ${availableLabel} ${r.available} pcs. Right click or hold: its sticker.`}
                        aria-pressed={on}
                        aria-label={`${shortBundleNo(r.code)}, ${r.available} pieces${on ? ', added' : ''}`}
                        {...pressHandlers(r)}
                      >
                        {on && <Check size={13} />}
                        {label(r)}
                      </button>
                    )
                  })}
                  {visible.length < g.rows.length && (
                    <button type="button" className="text-primary h-10 px-2 text-sm hover:underline sm:h-8" onClick={() => setOpenSizes((s) => new Set(s).add(`${g.mo}|${g.size}`))}>
                      +{g.rows.length - visible.length} more
                    </button>
                  )}
                </div>
              </div>
            </Fragment>
          )
        })}
        {unavailable.length > 0 && (
          <div className="border-border border-t px-3 py-1.5">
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
      </div>

      {/* The totals, kept in view at the bottom while the list scrolls. The window's own button sends. */}
      <div className="border-border bg-secondary sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-b-lg border-t px-3 py-2 text-sm">
        <span className="tabular-nums">
          {addedRows.length} of {rows.length} {rows.length === 1 ? 'bundle' : 'bundles'} · {pcs(addedPcs)} of {pcs(allPcs)} pcs
        </span>
        <span className="ml-auto flex gap-2">
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={pickAll} disabled={!rows.length || addedRows.length === rows.length}>
            Pick all
          </button>
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={clearAll} disabled={!addedRows.length}>
            Clear
          </button>
        </span>
      </div>

      {preview && <BundleStickerPreview code={preview} onClose={() => setPreview(null)} />}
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
