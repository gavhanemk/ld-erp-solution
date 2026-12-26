'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'

/*
 * How the floor's windows read stickers (24 Dec 2026): a handheld scanner anywhere in the window, the phone's
 * camera, and the two sounds. Shared by the bundle picker and Confirm stickers, so a scan is read the same way
 * everywhere.
 *
 * A handheld scanner types the sticker's code as fast keys ending in Enter. Two keys closer than BURST_GAP_MS
 * start a scan; a scan may pause up to BURST_HOLD_MS (a Bluetooth scanner can); up to SLOW_MAX slow first keys
 * just before are taken back as its own; at Enter the whole run must average SCAN_AVG_MS a key or less, or it was
 * a person typing and goes back where it was typed. Keys are timed by when they were pressed, so a window busy
 * drawing never splits a scan. Nothing a scan types is left in the field that had the cursor.
 */

const BURST_GAP_MS = 45
const BURST_HOLD_MS = 150
const GIVE_BACK_MS = 200
const SCAN_AVG_MS = 50
const BURST_MIN = 4
const SLOW_MAX = 6

/** A short sound: one for a sticker taken, a lower one for a problem. Quiet where the browser allows no sound. */
export function beep(ok: boolean) {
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
    // No sound on this device: the window's message line still says it.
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

/** Only one window on the screen listens for a scanner at a time: the newest. */
let listening: symbol | null = null

/**
 * A handheld scanner anywhere in the window: `onScan` gets each sticker's code, read in the keydown of its Enter
 * (so it may move the cursor). Nothing the scan typed stays in the field that had the cursor.
 */
export function useHandheldScanner(onScan: (code: string) => void) {
  const scanRef = useRef(onScan)
  scanRef.current = onScan
  useEffect(() => {
    const me = Symbol('scanner')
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
      // When the key was pressed, not when the page got round to it.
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
          scanRef.current(code)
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
}

/** Whether this device has a camera, on a secure page (https or this computer): else no camera button, no error. */
export function useHasCamera() {
  const [has, setHas] = useState(false)
  useEffect(() => {
    let alive = true
    if (typeof window === 'undefined' || !window.isSecureContext || !navigator.mediaDevices?.enumerateDevices) return
    navigator.mediaDevices
      .enumerateDevices()
      .then((ds) => alive && setHas(ds.some((d) => d.kind === 'videoinput')))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  return has
}

/** The phone's camera while `active`: one read, then it stops (a camera left running reads the same sticker three times). */
export function useCameraScan(active: boolean, videoRef: RefObject<HTMLVideoElement | null>, onRead: (text: string) => void, onFail: (words: string) => void) {
  const readRef = useRef(onRead)
  readRef.current = onRead
  const failRef = useRef(onFail)
  failRef.current = onFail
  useEffect(() => {
    if (!active) return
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
        readRef.current(result.getText())
      })
      stop = () => controls.stop()
      if (cancelled) controls.stop()
    })().catch((err: unknown) => {
      const name = (err as { name?: string })?.name
      failRef.current(name === 'NotAllowedError' ? 'The camera was not allowed: allow it in the browser’s site settings.' : 'The camera could not be started.')
    })
    return () => {
      cancelled = true
      stop?.()
    }
  }, [active, videoRef])
}
