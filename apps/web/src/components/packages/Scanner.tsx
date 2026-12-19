'use client'

import { useEffect, useRef, useState } from 'react'
import { Camera, CameraOff, ScanLine } from 'lucide-react'
import { codeFromScan } from '@/lib/stickerLink'

/*
 * Scanner mode (Barcode plan gap 1, docs/16 Phase 1): a switch kept in this
 * browser for a device with a built-in or Bluetooth scanner. Such a scanner
 * is a keyboard. On a touch screen the box would otherwise not keep the cursor
 * (it would open the on-screen keyboard over the screen), so the scan would
 * type nowhere. With the switch on, the box keeps the cursor without the
 * on-screen keyboard (inputMode "none"), and a burst of keys ending in Enter is
 * caught even when the cursor has wandered off the box.
 */
const SCANNER_MODE_KEY = 'scanner-mode'
/** A scanner types a whole code in a few milliseconds a key; a person does not. */
const BURST_KEY_GAP_MS = 60
const BURST_MIN_LENGTH = 3

function readScannerMode(): boolean {
  try {
    return localStorage.getItem(SCANNER_MODE_KEY) === '1'
  } catch {
    return false
  }
}

/** The scan box that hears a burst when the cursor is elsewhere: the one opened last. */
let listening: symbol | null = null

/**
 * Where a code comes in: a handheld scanner, the phone's camera, or a person
 * typing the number printed under the QR.
 *
 * A handheld scanner is a keyboard: it types the code into whichever box has
 * the cursor and presses Enter. So the box keeps the cursor between scans,
 * and a scan is simply what arrives followed by Enter.
 *
 * The camera stops after each code it reads. One scan is one package; a
 * camera left running reads the same sticker three times while it is being
 * lowered.
 */
export function Scanner({
  onCode,
  busy = false,
  placeholder = 'Scan a sticker, or type its number',
  autoFocus = true,
  onType,
  suggestions,
  clearOnCode = true,
  focusKey,
  onKeyDown,
  searchBox = false,
  compact = false,
  ariaLabel = 'Package code',
  submitLabel = 'Add',
  cameraLabel = 'Scan sticker',
  hint = 'Point the camera at the sticker.',
  fallback,
}: {
  onCode: (code: string) => void
  busy?: boolean
  placeholder?: string
  autoFocus?: boolean
  /** What is being typed, as it is typed — for suggestions under the box. */
  onType?: (text: string) => void
  /** Shown just under the box, over what follows: suggestions to pick from. */
  suggestions?: React.ReactNode
  /** Empty the box once a code is sent — for scanning one after another. Off where what is typed is a search. */
  clearOnCode?: boolean
  /** Changed to give the box the cursor back, after something else on the screen was typed in. */
  focusKey?: number
  /** Keys for the suggestions under the box — arrows, Escape. True when it was used. */
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => boolean
  /** The screen's search: "/" goes to it and ↓ goes from it into the list. */
  searchBox?: boolean
  /**
   * One slim row for a window (docs/16 Phase 3: the floor windows, My Work): the camera button
   * only on a phone or tablet, and the scanner-mode switch left to the full scan screens.
   */
  compact?: boolean
  ariaLabel?: string
  /** The compact box's button once something is typed. */
  submitLabel?: string
  /** On a phone: the one big button's words — "Scan next sticker" once one has gone. */
  cameraLabel?: string
  /** On a phone: the single line under that button. */
  hint?: string
  /** On a phone, inside "Sticker won't scan?": another way in, such as a list of the packets to pick from. */
  fallback?: React.ReactNode
}) {
  const [typed, setTyped] = useState('')
  const [camera, setCamera] = useState(false)
  const [camError, setCamError] = useState<string | null>(null)
  const [scannerMode, setScannerMode] = useState(false)
  // A phone or tablet: a touch screen, which is where the camera is used.
  const [touch, setTouch] = useState(false)
  useEffect(() => setTouch(typeof window !== 'undefined' && (!!window.matchMedia?.('(pointer: coarse)').matches || (navigator.maxTouchPoints ?? 0) > 0)), [])
  // A phone, held in the hand (the owner, 19 Dec 2026: the box, the camera button
  // and the scanner switch side by side confused the store floor). Its primary
  // pointer is a finger — a laptop with a touch screen still answers "fine" here,
  // so it keeps the desk's box for its scanner gun.
  const [phone, setPhone] = useState(false)
  useEffect(() => setPhone(typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches), [])
  // "Sticker won't scan?" open: the typed code, the fallback, the scanner switch.
  const [more, setMore] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // What reaches the screen is a code: a sticker's link is read back to the code it carries.
  const send = (text: string) => onCode(codeFromScan(text))
  const sendRef = useRef(send)
  sendRef.current = send
  const busyRef = useRef(busy)
  busyRef.current = busy

  useEffect(() => setScannerMode(readScannerMode()), [])
  const switchScannerMode = (on: boolean) => {
    setScannerMode(on)
    try {
      localStorage.setItem(SCANNER_MODE_KEY, on ? '1' : '0')
    } catch {
      // A browser that keeps nothing: the switch lasts for this visit.
    }
    if (on) inputRef.current?.focus()
  }

  // A scanner gun at a desk types into the box, so it keeps the cursor. On a
  // phone the cursor would open the keyboard over the screen; the camera is
  // what is used there — unless this device has a scanner (scanner mode).
  useEffect(() => {
    const touch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
    if (autoFocus && !busy && (!touch || scannerMode)) inputRef.current?.focus()
  }, [autoFocus, busy, focusKey, scannerMode])

  // Scanner mode: a burst of keys ending in Enter, typed while the cursor is off the box, is a scan.
  useEffect(() => {
    if (!scannerMode) return
    const me = Symbol('scanner')
    listening = me
    let buffer = ''
    let last = 0
    const onKey = (e: KeyboardEvent) => {
      if (listening !== me) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
      const now = performance.now()
      if (now - last > BURST_KEY_GAP_MS) buffer = ''
      last = now
      if (e.key === 'Enter') {
        if (buffer.length >= BURST_MIN_LENGTH && !busyRef.current) {
          e.preventDefault()
          sendRef.current(buffer)
          inputRef.current?.focus()
        }
        buffer = ''
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        buffer += e.key
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (listening === me) listening = null
    }
  }, [scannerMode])

  useEffect(() => {
    if (!camera) return
    let cancelled = false
    let stop: (() => void) | undefined
    ;(async () => {
      // Browsers only lend the camera to a secure page: https, or localhost.
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setCamError('The camera only works when the ERP is opened over https. Use a handheld scanner, or type the number.')
        setCamera(false)
        return
      }
      const { BrowserMultiFormatReader } = await import('@zxing/browser')
      if (cancelled || !videoRef.current) return
      const reader = new BrowserMultiFormatReader()
      // A code can be read before the camera's stop handle has come back, so
      // the handle is looked up when needed rather than held from the start.
      const controls = await reader.decodeFromConstraints(
        { video: { facingMode: { ideal: 'environment' } } },
        videoRef.current,
        (result) => {
          if (!result || cancelled) return
          cancelled = true
          navigator.vibrate?.(80)
          stop?.()
          setCamera(false)
          sendRef.current(result.getText())
        },
      )
      stop = () => controls.stop()
      if (cancelled) controls.stop()
    })().catch((err: unknown) => {
      const name = (err as { name?: string })?.name
      setCamError(
        name === 'NotAllowedError'
          ? 'The camera was not allowed. Allow it in the browser’s site settings, then try again.'
          : name === 'NotFoundError'
            ? 'No camera was found on this device.'
            : 'The camera could not be started.',
      )
      setCamera(false)
    })
    return () => {
      cancelled = true
      stop?.()
    }
    // The code goes out through sendRef, so a new onCode each render does not restart the camera.
  }, [camera])

  const submit = () => {
    const code = typed.trim()
    if (!code || busy) return
    if (clearOnCode) {
      setTyped('')
      onType?.('')
    }
    send(code)
  }

  if (compact) {
    return (
      <div className="space-y-2">
        <div className="flex items-stretch gap-2">
          <div className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-lg border-2 border-primary/40 bg-secondary px-3 focus-within:border-primary">
            <ScanLine size={18} className="shrink-0 text-primary" aria-hidden />
            <input
              ref={inputRef}
              className="min-w-0 flex-1 border-0 bg-transparent text-sm font-medium text-foreground outline-none placeholder:text-muted-foreground"
              placeholder={placeholder}
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value)
                onType?.(e.target.value)
              }}
              onKeyDown={(e) => {
                if (onKeyDown?.(e)) return
                if (e.key === 'Enter') {
                  // A scan is not the window's "next box": it is sent from here.
                  e.preventDefault()
                  e.stopPropagation()
                  submit()
                }
              }}
              disabled={busy}
              inputMode={scannerMode ? 'none' : undefined}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-label={ariaLabel}
              data-scan-box
            />
            {typed && (
              <button type="button" className="btn-primary h-8 px-2.5 text-xs" onClick={submit} disabled={busy}>
                {submitLabel}
              </button>
            )}
          </div>
          {touch && (
            <button
              type="button"
              className={`h-11 w-11 shrink-0 justify-center p-0 ${camera ? 'btn-secondary' : 'btn-primary'}`}
              onClick={() => {
                setCamError(null)
                setCamera((c) => !c)
              }}
              disabled={busy}
              aria-label={camera ? 'Stop camera' : 'Use camera'}
              title={camera ? 'Stop camera' : 'Use camera'}
            >
              {camera ? <CameraOff size={18} /> : <Camera size={18} />}
            </button>
          )}
        </div>
        {camError && <p className="text-xs text-red-400">{camError}</p>}
        {camera && (
          <div className="relative mx-auto aspect-square w-full max-w-xs overflow-hidden rounded-xl bg-black">
            <video ref={videoRef} className="h-full w-full object-cover" muted playsInline />
            <div className="pointer-events-none absolute inset-[18%] rounded-lg border-4 border-white/80" />
            <p className="absolute inset-x-0 bottom-2 text-center text-xs font-medium text-white drop-shadow">Hold the QR inside the square</p>
          </div>
        )}
      </div>
    )
  }

  const toggleCamera = () => {
    setCamError(null)
    setCamera((c) => !c)
  }
  const viewport = camera && (
    <div className="relative mx-auto aspect-square w-full max-w-sm overflow-hidden rounded-xl bg-black">
      <video ref={videoRef} className="h-full w-full object-cover" muted playsInline />
      {/* A square to aim with. */}
      <div className="pointer-events-none absolute inset-[18%] rounded-lg border-4 border-white/80" />
      <p className="absolute inset-x-0 bottom-2 text-center text-sm font-medium text-white drop-shadow">Hold the sticker inside the square</p>
    </div>
  )
  // A search box (Track & Trace) is a desk screen: the switch is one short line, not a 44px tap target.
  const scannerSwitch = (label: React.ReactNode, title?: string) => (
    <label className={`flex cursor-pointer items-center gap-2 text-xs text-muted-foreground ${searchBox ? 'w-fit' : 'min-h-[44px]'}`} title={title}>
      <input type="checkbox" className="h-4 w-4 accent-teal-500" checked={scannerMode} onChange={(e) => switchScannerMode(e.target.checked)} />
      <span>{label}</span>
    </label>
  )

  // A phone (scanner mode off): one thing to press. The camera reads a QR code
  // or a barcode alike; typing the number, picking from a list and the switch
  // for a built-in scanner wait under "Sticker won't scan?". Not for a search
  // box (Track & Trace), where typing a customer, order or lot is the point.
  if (phone && !scannerMode && !searchBox) {
    return (
      <div className="space-y-3">
        <button type="button" className={`h-16 w-full justify-center text-lg font-semibold ${camera ? 'btn-secondary' : 'btn-primary'}`} onClick={toggleCamera} disabled={busy}>
          {camera ? <CameraOff size={22} /> : <Camera size={22} />}
          {camera ? 'Stop camera' : cameraLabel}
        </button>
        {camError && <p className="text-sm text-red-400">{camError}</p>}
        {camera ? viewport : <p className="text-center text-sm text-muted-foreground">{hint}</p>}
        <div className="text-center">
          <button type="button" className="min-h-[44px] px-2 text-sm font-medium text-primary hover:underline" onClick={() => setMore((m) => !m)} aria-expanded={more}>
            {more ? 'Hide' : 'Sticker won’t scan?'}
          </button>
        </div>
        {more && (
          <div className="space-y-3 rounded-xl border border-border bg-secondary/30 p-3">
            <div>
              <label className="form-label" htmlFor="scan-typed">
                Type the number printed under the code
              </label>
              <div className="relative flex gap-2">
                <input
                  id="scan-typed"
                  ref={inputRef}
                  className="form-input h-12 min-w-0 flex-1 text-base"
                  value={typed}
                  onChange={(e) => {
                    setTyped(e.target.value)
                    onType?.(e.target.value)
                  }}
                  onKeyDown={(e) => {
                    if (onKeyDown?.(e)) return
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      submit()
                    }
                  }}
                  disabled={busy}
                  autoFocus
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  aria-label={ariaLabel}
                />
                <button type="button" className="btn-primary h-12 px-5" onClick={submit} disabled={busy || !typed.trim()}>
                  Find
                </button>
                {suggestions}
              </div>
            </div>
            {fallback}
            {scannerSwitch('This phone has a built-in scanner')}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={searchBox ? 'space-y-1.5' : 'space-y-3'}>
      <div className="relative flex flex-col gap-2 sm:flex-row">
        <div className="flex h-14 flex-1 items-center gap-3 rounded-xl border-2 border-primary/40 bg-secondary px-4 focus-within:border-primary">
          <ScanLine size={22} className="shrink-0 text-primary" aria-hidden />
          <input
            ref={inputRef}
            className="min-w-0 flex-1 border-0 bg-transparent text-lg font-medium text-foreground outline-none placeholder:text-muted-foreground"
            placeholder={placeholder}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
              onType?.(e.target.value)
            }}
            onKeyDown={(e) => {
              if (onKeyDown?.(e)) return
              if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              }
            }}
            disabled={busy}
            inputMode={scannerMode ? 'none' : undefined}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-label={ariaLabel}
            data-hotkey={searchBox ? 'search' : undefined}
          />
          {typed && (
            <button type="button" className="btn-primary h-10" onClick={submit} disabled={busy}>
              Find
            </button>
          )}
        </div>
        <button type="button" className={`h-14 justify-center text-base ${camera ? 'btn-secondary' : 'btn-primary'} sm:w-48`} onClick={toggleCamera} disabled={busy}>
          {camera ? <CameraOff size={20} /> : <Camera size={20} />}
          {camera ? 'Stop camera' : 'Use camera'}
        </button>
        {suggestions}
      </div>
      {searchBox
        ? scannerSwitch('This device has a scanner', 'Built in or Bluetooth: the box keeps the cursor and the on-screen keyboard stays shut')
        : scannerSwitch(
            <>
              This device has a scanner <span className="hidden sm:inline">(built in or Bluetooth): the box keeps the cursor and the on-screen keyboard stays shut</span>
            </>,
          )}
      {camError && <p className="text-sm text-red-400">{camError}</p>}
      {viewport}
    </div>
  )
}
