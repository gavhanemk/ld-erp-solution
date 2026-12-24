'use client'

import { Fragment, useMemo, useRef, useState } from 'react'
import { BadgeCheck, Camera, CameraOff, CheckCircle2, Circle, Loader2, ScanLine } from 'lucide-react'
import { bundleTail, shortBundleNo } from '@ld-erp/shared'
import { api, ApiError } from '@/lib/api'
import { codeFromScan } from '@/lib/stickerLink'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { beep, useCameraScan, useHandheldScanner, useHasCamera } from './scanInput'
import { pcs, type FlowBundle } from './types'

/*
 * Confirm stickers (Step 1 of the after-cutting work, 24 Dec 2026; the owner's decision 6): once the stickers are
 * stuck on, each is scanned to confirm it — only a confirmed bundle is sent on. Scans only: a handheld scanner
 * (anywhere in the window) or the phone's camera. Typing a number is refused, and the bundles cannot be ticked by
 * hand, because the scan is the proof that the sticker is on the bundle. Each scan is saved at once.
 */

type Note = { tone: 'ok' | 'info' | 'warn'; text: string }
type Confirmed = { at: string; how: 'SCANNED' | 'EXISTING' }

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function ConfirmStickersDialog({
  moId,
  title,
  bundles,
  onClose,
}: {
  moId: string
  /** What the stickers are of: the order and its work card. */
  title: string
  bundles: FlowBundle[]
  /** With how many were confirmed while it was open, for the sheet to read the bundles again. */
  onClose: (confirmedNow: number) => void
}) {
  const list = useMemo(() => bundles.filter((b) => !b.cancelled).sort((a, b) => a.bundleNo - b.bundleNo), [bundles])
  const [done, setDone] = useState<Record<string, Confirmed>>({})
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState<string | null>(null)
  const [camera, setCamera] = useState(false)
  const hasCamera = useHasCamera()
  const videoRef = useRef<HTMLVideoElement>(null)
  const [typed, setTyped] = useState('')
  const confirmedOf = (b: FlowBundle): Confirmed | null => done[b.id] ?? b.confirmed ?? null
  const left = list.filter((b) => !confirmedOf(b)).length
  const now = Object.keys(done).length

  const say = (n: Note) => {
    setNote(n)
    beep(n.tone !== 'warn')
  }

  /** A scanned sticker: confirmed on the server at once. */
  const confirm = async (raw: string) => {
    const code = codeFromScan(raw).trim()
    if (!code || busy) return
    setBusy(true)
    try {
      const r = await api.post<{ message?: string; data: { id: string; code: string; size: string | null; qty: number; confirmedAt: string; confirmedHow: 'SCANNED' | 'EXISTING'; already: boolean } }>(
        '/production/bundles/confirm',
        { code, moId },
      )
      const b = r.data
      const mine = list.some((x) => x.id === b.id)
      if (!mine) return say({ tone: 'warn', text: `${shortBundleNo(b.code)} is not on this card.` })
      setFlash(b.id)
      window.setTimeout(() => setFlash((f) => (f === b.id ? null : f)), 1400)
      window.setTimeout(() => document.querySelector(`[data-confirm="${b.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0)
      if (b.already) return say({ tone: 'info', text: `${bundleTail(b.code)}: already confirmed.` })
      setDone((d) => ({ ...d, [b.id]: { at: b.confirmedAt, how: 'SCANNED' } }))
      say({ tone: 'ok', text: `${bundleTail(b.code)}${b.size ? ` · size ${b.size}` : ''} · ${pcs(b.qty)} pcs · confirmed` })
    } catch (err) {
      say({ tone: 'warn', text: err instanceof ApiError ? err.message : 'Could not confirm it. Scan it again.' })
    } finally {
      setBusy(false)
    }
  }
  const confirmRef = useRef(confirm)
  confirmRef.current = confirm
  useHandheldScanner((code) => void confirmRef.current(code))
  useCameraScan(
    camera,
    videoRef,
    (text) => {
      setCamera(false)
      void confirmRef.current(text)
    },
    (words) => {
      setCamera(false)
      say({ tone: 'warn', text: words })
    },
  )

  // Grouped by size, in the bundles' order.
  const groups = useMemo(() => {
    const out: Array<{ size: string; rows: FlowBundle[] }> = []
    for (const b of list) {
      const size = b.size?.code ?? '—'
      const g = out.find((x) => x.size === size)
      if (g) g.rows.push(b)
      else out.push({ size, rows: [b] })
    }
    return out
  }, [list])

  return (
    <FormFrame
      // The main button once, in the footer (the owner, 24 Dec 2026).
      primaryInHeader={false}
      icon={BadgeCheck}
      title="Confirm stickers"
      subtitle={title}
      width="max-w-2xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => onClose(now)}>
          <CheckCircle2 size={15} /> Done
        </button>
      }
      footerNote={left ? `${left} of ${list.length} still to scan` : `All ${list.length} stickers confirmed`}
      onClose={() => onClose(now)}
    >
      <Section icon={ScanLine} title="Scan each sticker once it is stuck on">
        <div className="flex items-center gap-2">
          <div className="border-primary/40 bg-secondary focus-within:border-primary flex h-11 min-w-0 flex-1 items-center gap-2 rounded-lg border-2 px-3">
            {busy ? <Loader2 size={16} className="text-primary shrink-0 animate-spin" /> : <ScanLine size={16} className="text-primary shrink-0" aria-hidden />}
            <input
              className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 border-0 bg-transparent text-sm font-medium outline-none"
              placeholder="Scan a sticker with the scanner or the camera"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                // A scan never reaches this box (the scanner is read before it); Enter here is a number typed by hand.
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  if (typed.trim()) say({ tone: 'warn', text: 'Typing is not accepted here: scan the sticker itself.' })
                  setTyped('')
                }
              }}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-label="Scan a sticker"
              data-confirm-box
            />
            {hasCamera && (
              <button type="button" className="text-primary hover:text-primary/80" onClick={() => setCamera((c) => !c)} aria-label={camera ? 'Stop camera' : 'Use camera'} title={camera ? 'Stop camera' : 'Use camera'}>
                {camera ? <CameraOff size={17} /> : <Camera size={17} />}
              </button>
            )}
          </div>
        </div>
        {camera && (
          <div className="relative mt-2 aspect-square max-w-xs overflow-hidden rounded-xl bg-black">
            <video ref={videoRef} className="h-full w-full object-cover" muted playsInline />
            <div className="pointer-events-none absolute inset-[18%] rounded-lg border-4 border-white/80" />
          </div>
        )}
        <div className="flex min-h-[2.25rem] items-center text-sm" role="status" aria-live="polite" data-confirm-line>
          {note ? (
            <span className={note.tone === 'warn' ? 'font-medium text-red-400' : note.tone === 'ok' ? 'font-medium text-emerald-500' : 'text-muted-foreground'}>{note.text}</span>
          ) : (
            <span className="text-muted-foreground">Only a scan confirms a sticker: a number typed by hand is not accepted.</span>
          )}
        </div>

        <div className="border-border rounded-lg border">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-muted-foreground border-border border-b text-left text-xs">
                <th className="w-14 px-2 py-1.5 font-medium">Size</th>
                <th className="px-2 py-1.5 font-medium">Bundle</th>
                <th className="px-2 py-1.5 text-right font-medium">Pcs</th>
                <th className="px-2 py-1.5 font-medium">Sticker</th>
              </tr>
            </thead>
            <tbody>
              {!list.length && (
                <tr>
                  <td colSpan={4} className="text-muted-foreground px-3 py-3">
                    No bundles on this card yet.
                  </td>
                </tr>
              )}
              {groups.map((g) => (
                <Fragment key={g.size}>
                  {g.rows.map((b, i) => {
                    const c = confirmedOf(b)
                    return (
                      <tr key={b.id} data-confirm={b.id} className={`border-border h-9 border-b transition-colors ${flash === b.id ? 'bg-primary/10' : ''}`}>
                        <td className="px-2 py-1 text-base font-semibold">{i === 0 ? g.size : ''}</td>
                        <td className="px-2 py-1 font-medium tabular-nums" title={b.code}>
                          {bundleTail(b.code)}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">{pcs(b.qty)}</td>
                        <td className="px-2 py-1">
                          {c ? (
                            <span className="inline-flex items-center gap-1.5 text-emerald-500">
                              <CheckCircle2 size={14} /> {c.how === 'EXISTING' ? 'Existing bundle, not scanned' : `Scanned · ${when(c.at)}`}
                            </span>
                          ) : (
                            <span className="text-muted-foreground inline-flex items-center gap-1.5">
                              <Circle size={14} /> Not confirmed yet
                            </span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </Fragment>
              ))}
            </tbody>
            {list.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={4} className="bg-secondary border-border sticky bottom-0 rounded-b-lg border-t px-2 py-2 text-sm tabular-nums" data-confirm-count>
                    {list.length - left} of {list.length} confirmed{now ? ` · ${now} just now` : ''}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </Section>
    </FormFrame>
  )
}
