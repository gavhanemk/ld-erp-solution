'use client'

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, ExternalLink, ListChecks, Loader2, Package, QrCode as QrIcon, Smartphone } from 'lucide-react'
import { api } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { QrCode } from '@/components/packages/QrCode'
import { StickerScreenQr, type ScreenSticker } from './StickerScreenQr'

/*
 * The issue QR on the desk (29 Dec 2026, the owner): one code for the whole list. The store person scans it with the
 * phone, collects each box, scans its sticker there, and presses Issue on the phone. Nothing is taken off stock until
 * then. This window watches the requisition and, once the phone has issued, says so and closes. Laid out as the
 * purchase windows are (the owner: "structured professional elegant"): the QR, how it works, and what to collect.
 */

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function IssuePhoneQr({
  mrId,
  mrNumber,
  url,
  tooLong,
  packages,
  materials,
  stickers = [],
  loose = [],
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
  /** The list's stickers, shown in the table and one by one on this screen for the phone to scan off it. */
  stickers?: ScreenSticker[]
  /** Quantities from stock with no sticker. */
  loose?: Array<{ item: string; qty: number; unit: string }>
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

  const step = (n: number, title: string, text: string) => (
    <li className="flex items-start gap-3">
      <span className="bg-primary/10 text-primary border-primary/20 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-sm font-semibold">{n}</span>
      <span className="min-w-0">
        <span className="text-foreground block text-sm font-semibold">{title}</span>
        <span className="text-muted-foreground block text-[13px] leading-snug">{text}</span>
      </span>
    </li>
  )

  const howItWorks = (
    <Section icon={ListChecks} title="How it works">
      <ol className="space-y-3.5">
        {step(1, 'Scan this QR with the store phone', 'The phone opens this list, signed in as you or the store person.')}
        {step(2, 'Collect each box from its rack', 'Scan each sticker on the phone as you pick it up, or tick it by hand if it will not scan.')}
        {step(3, 'Press Issue on the phone', 'Stock goes down then, each quantity off its own sticker. This window closes by itself.')}
      </ol>
    </Section>
  )

  const viaWords = (x: ScreenSticker) => (x.scanned ? <span className="badge badge-success">Scanned</span> : <span className="text-muted-foreground text-xs">Not yet</span>)
  const toCollect = (
    <Section icon={Package} title="To collect" actions={<span className="text-muted-foreground text-xs">{plural(packages, 'box', 'boxes')} · {plural(materials, 'material', 'materials')}</span>}>
      <div className="border-border hidden max-h-72 overflow-auto rounded-lg border sm:block">
        <table className="sheet-table w-full text-sm tabular-nums" data-phone-list>
          <thead className="bg-secondary/60 text-muted-foreground sticky top-0 text-[11px] uppercase tracking-wide">
            <tr>
              <th className="w-10 px-3 py-2.5 text-left font-semibold">#</th>
              <th className="px-3 py-2.5 text-left font-semibold">Sticker</th>
              <th className="px-3 py-2.5 text-left font-semibold">Item</th>
              <th className="w-28 px-3 py-2.5 text-right font-semibold">Quantity</th>
              <th className="w-28 px-3 py-2.5 text-left font-semibold">Checked</th>
            </tr>
          </thead>
          <tbody>
            {stickers.map((x, i) => (
              <tr key={x.code} className="border-border border-t">
                <td className="text-muted-foreground px-3 py-2">{i + 1}</td>
                <td className="text-foreground px-3 py-2 font-mono text-[13px] font-semibold">{x.number}</td>
                <td className="px-3 py-2">
                  <div className="text-foreground">{x.item}</div>
                  {x.store && <div className="text-muted-foreground text-[11px]">{x.store}</div>}
                </td>
                <td className="text-foreground px-3 py-2 text-right font-semibold">
                  {fmt(x.qty)} <span className="text-muted-foreground text-xs font-normal">{x.unit}</span>
                </td>
                <td className="px-3 py-2">{viaWords(x)}</td>
              </tr>
            ))}
            {loose.map((x, i) => (
              <tr key={`loose-${i}`} className="border-border border-t">
                <td className="text-muted-foreground px-3 py-2">{stickers.length + i + 1}</td>
                <td className="text-muted-foreground px-3 py-2 text-xs">No sticker</td>
                <td className="text-foreground px-3 py-2">{x.item}</td>
                <td className="text-foreground px-3 py-2 text-right font-semibold">
                  {fmt(x.qty)} <span className="text-muted-foreground text-xs font-normal">{x.unit}</span>
                </td>
                <td className="text-muted-foreground px-3 py-2 text-xs">By quantity</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* On a phone: a line a box. */}
      <ul className="divide-border border-border divide-y rounded-lg border sm:hidden">
        {stickers.map((x) => (
          <li key={x.code} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <span className="min-w-0">
              <span className="text-foreground block font-mono font-semibold">{x.number}</span>
              <span className="text-muted-foreground block truncate text-xs">{x.item}</span>
            </span>
            <span className="text-foreground shrink-0 font-semibold tabular-nums">
              {fmt(x.qty)} {x.unit}
            </span>
          </li>
        ))}
        {loose.map((x, i) => (
          <li key={`loose-${i}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <span className="text-foreground min-w-0 truncate">{x.item} · no sticker</span>
            <span className="text-foreground shrink-0 font-semibold tabular-nums">
              {fmt(x.qty)} {x.unit}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  )

  return (
    <FormFrame
      icon={Smartphone}
      title={`Issue from the phone · ${mrNumber}`}
      subtitle="Take this list to the racks on the store phone, check each box there, and issue from the phone."
      width="max-w-5xl"
      sheet
      layer="z-[60]"
      primary={null}
      primaryInHeader={false}
      primaryInFooter={false}
      footer={
        <>
          {stickers.length > 0 && !seen && (
            <button type="button" className="btn-secondary" onClick={() => setOneByOne(true)} title="No labels to hand: each sticker's QR on this screen, to scan off it" data-screen-all>
              <QrIcon size={15} /> Show stickers on screen
            </button>
          )}
          <button type="button" className="btn-primary" onClick={onClose}>
            Close
          </button>
        </>
      }
      footerNote="Nothing leaves stock until Issue is pressed on the phone."
      onClose={onClose}
    >
      {seen ? (
        <Section icon={CheckCircle2} title="Issued">
          <div className="flex flex-col items-center gap-2 py-8 text-center" data-phone-issued>
            <CheckCircle2 size={44} className="text-emerald-500" />
            <p className="text-foreground text-lg font-semibold">Issued from the phone</p>
            <p className="text-muted-foreground text-sm">Each sticker&apos;s quantity went down. This window closes by itself.</p>
          </div>
        </Section>
      ) : tooLong ? (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Section icon={AlertTriangle} title="Too many for one QR">
            <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm" data-phone-too-many>
              <AlertTriangle size={17} className="mt-0.5 shrink-0 text-amber-500" />
              <div className="min-w-0">
                <p className="text-foreground font-semibold">{packages} packages are too many for one QR a phone can read.</p>
                <p className="text-muted-foreground mt-1">Issue from this screen, or issue part of the list first: about 25 boxes fit one QR.</p>
              </div>
            </div>
          </Section>
          {toCollect}
        </div>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[auto_minmax(0,1fr)]">
          <Section icon={QrIcon} title="Scan with the store phone">
            <div className="border-border mx-auto w-fit max-w-full rounded-xl border bg-white p-2" data-phone-qr>
              <QrCode text={url} forScreen={440} />
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="bg-primary/10 text-primary flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium">
                <Loader2 size={12} className="animate-spin" /> Waiting for the phone
              </span>
              <a href={url} target="_blank" rel="noreferrer" className="text-primary flex items-center gap-1 font-medium hover:underline" data-phone-link>
                Open on this computer <ExternalLink size={12} />
              </a>
            </div>
          </Section>
          <div className="min-w-0 space-y-4">
            {howItWorks}
            {toCollect}
          </div>
        </div>
      )}
      {oneByOne && <StickerScreenQr stickers={stickers} onClose={() => setOneByOne(false)} />}
    </FormFrame>
  )
}
