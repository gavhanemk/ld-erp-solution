'use client'

import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, ExternalLink, Loader2, PackageSearch, QrCode as QrIcon, ScanLine, Smartphone } from 'lucide-react'
import { api } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { QrCode } from '@/components/packages/QrCode'
import { StickerScreenQr, type ScreenSticker } from './StickerScreenQr'

/*
 * The issue QR on the desk (29 Dec 2026, the owner): one code for the whole list. The store person scans it with the
 * phone, collects each box, scans its sticker there, and presses Issue on the phone. Nothing is taken off stock until
 * then. This window watches the requisition and, once the phone has issued, says so and closes.
 */

export function IssuePhoneQr({
  mrId,
  mrNumber,
  url,
  tooLong,
  packages,
  materials,
  stickers = [],
  onClose,
  onIssued,
}: {
  mrId: string
  mrNumber: string
  url: string
  tooLong: boolean
  /** Stickers to collect, and materials going. */
  packages: number
  materials: number
  /** The list's stickers, to show one by one on this screen for the phone to scan off it. */
  stickers?: ScreenSticker[]
  onClose: () => void
  /** The phone has issued: the window behind reads its figures again. */
  onIssued: () => void
}) {
  const [seen, setSeen] = useState(false)
  const [oneByOne, setOneByOne] = useState(false)
  const start = useRef<number | null>(null)
  // The latest callback, so a redraw behind does not restart the watch (and lose what was issued when it began).
  const issued = useRef(onIssued)
  issued.current = onIssued
  // What was issued when the QR was shown; more than that later means the phone issued.
  useEffect(() => {
    let alive = true
    const issuedNow = async () => {
      const r = await api.get<{ data: { lines: Array<{ issuedQty: number }> } }>(`/inventory/requisitions/${mrId}/fulfil`)
      return r.data.lines.reduce((t, l) => t + Number(l.issuedQty), 0)
    }
    void issuedNow().then((v) => alive && (start.current = v))
    const t = setInterval(() => {
      void issuedNow()
        .then((v) => {
          if (!alive || start.current === null || v <= start.current + 1e-9) return
          setSeen(true)
          setTimeout(() => alive && issued.current(), 1200)
        })
        .catch(() => {})
    }, 4000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [mrId])

  const step = (icon: React.ReactNode, text: string) => (
    <li className="flex items-center gap-3 text-sm text-foreground">
      <span className="bg-primary/10 text-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-full">{icon}</span>
      {text}
    </li>
  )

  return (
    <FormFrame
      icon={Smartphone}
      title="Issue from the phone"
      subtitle={`${mrNumber} · ${packages} ${packages === 1 ? 'package' : 'packages'} · ${materials} ${materials === 1 ? 'material' : 'materials'}`}
      width="max-w-xl"
      layer="z-[60]"
      primary={null}
      primaryInHeader={false}
      primaryInFooter={false}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Close
        </button>
      }
      footerNote="Stock goes down only when Issue is pressed on the phone."
      onClose={onClose}
    >
      {seen ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center" data-phone-issued>
          <CheckCircle2 size={40} className="text-emerald-500" />
          <p className="text-lg font-semibold text-foreground">Issued from the phone</p>
          <p className="text-sm text-muted-foreground">Each sticker&apos;s quantity went down.</p>
        </div>
      ) : tooLong ? (
        <p className="warn-text rounded-lg bg-amber-500/10 px-4 py-3 text-sm">
          {packages} packages are too many for one QR a phone can read. Issue from this screen, or issue part of the list first.
        </p>
      ) : (
        <div className="space-y-5">
          <div className="mx-auto w-fit max-w-full rounded-xl border border-border bg-white p-2" data-phone-qr>
            <QrCode text={url} forScreen={480} />
          </div>
          <ol className="space-y-3">
            {step(<Smartphone size={15} />, 'Scan this with the store phone')}
            {step(<PackageSearch size={15} />, 'Collect each box from its rack')}
            {step(<ScanLine size={15} />, 'Scan each sticker there, then press Issue')}
          </ol>
          {stickers.length > 0 && (
            <button type="button" className="btn-secondary w-full" onClick={() => setOneByOne(true)} data-screen-all>
              <QrIcon size={15} /> No labels to hand? Show each sticker here to scan
            </button>
          )}
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Loader2 size={13} className="animate-spin" /> Waiting for the phone…
            </span>
            <a href={url} target="_blank" rel="noreferrer" className="text-primary flex items-center gap-1 font-medium hover:underline" data-phone-link>
              Open here <ExternalLink size={12} />
            </a>
          </div>
        </div>
      )}
      {oneByOne && <StickerScreenQr stickers={stickers} onClose={() => setOneByOne(false)} />}
    </FormFrame>
  )
}
