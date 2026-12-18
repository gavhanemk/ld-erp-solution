'use client'

import { Suspense, useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { PrintToolbar } from '@/components/print/PrintSheet'
import { QrCode } from '@/components/packages/QrCode'
import { code128Bars } from '@/lib/code128'
import { second, type CardWord } from '@/lib/cardWords'

interface Payload {
  company: Record<string, string | null>
  code: string
  kind: 'WORK' | 'ALTERATION'
  version: number
  duplicate: number | null
  printedAt: string
  reprintReason: string | null
  original: string | null
  card: { number: string; moNumber: string; fromStep: string; step: string; contractor: string | null; sentOn: string; sentBy: string; styles: string[] }
  rows: Array<{ bundleId: string; code: string; short: string; size: string | null; style: string; qty: number }>
  reasons: Array<{ no: number; name: string }>
  fields: Array<{ key: string; label: string; unit: string | null; type: string; options: string[] | null }>
  rate: number | null
  secondLanguage: string | null
}

const day = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })

/** The card's number as bars too, for a handheld scanner at the floor desk. */
function Barcode({ text }: { text: string }) {
  const { bars, width } = code128Bars(text)
  return (
    <svg viewBox={`0 0 ${width} 40`} preserveAspectRatio="none" style={{ width: '26mm', height: '6mm', display: 'block' }} aria-label={text} role="img">
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={0} width={b.w} height={40} fill="#000" />
      ))}
    </svg>
  )
}

/** A column head in English, with the second language under it when one is set. */
function Head({ word, en, lang }: { word: CardWord; en: string; lang: string | null }) {
  const other = second(word, lang)
  return (
    <>
      {en}
      {other && <span className="tr">{other}</span>}
    </>
  )
}

/**
 * The work card (docs/16 §22): the transfer card laid out for filling in by hand. A row per bundle
 * with blank boxes — received, done, alter, damaged, short, reason number, date back — a numbered
 * reason key, the process's own fields as boxes, a totals row and boxes for the contractor's
 * signature or thumb. The QR carries the card's number and version, which the office scans to
 * enter it. An alteration card is the same for pieces back to be put right, and pays nothing new.
 * Black and white, A4 across.
 */
function Card() {
  const { id } = useParams<{ id: string }>()
  const params = useSearchParams()
  const kind = params.get('kind') === 'ALTERATION' ? 'ALTERATION' : 'WORK'
  const version = params.get('version') ?? ''
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!version) {
      setError('Print the card from its transfer: it gets its version there.')
      return
    }
    api
      .get<{ data: Payload }>(`/production/cards/${id}/print-data?kind=${kind}&version=${encodeURIComponent(version)}`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that card.'))
  }, [id, kind, version])

  if (error) return <p style={{ padding: 48, color: '#fff' }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: '#ddd' }}>Opening the card…</p>

  const lang = data.secondLanguage
  const alteration = data.kind === 'ALTERATION'
  const sent = data.rows.reduce((s, r) => s + r.qty, 0)
  const name = String(data.company.name ?? data.company.companyName ?? '')
  return (
    <>
      <style>{`
        .print-toolbar { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; max-width: 287mm; margin: 0 auto 12px; padding: 8px 12px;
          background: #fff; border-radius: 6px; font: 13px Inter, system-ui, sans-serif; color: #1f2b3d; }
        .print-toolbar .tb-hint { color: #5a6880; font-size: 12px; margin-right: auto; }
        .print-toolbar .tb-btn { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border: 1px solid #aebfd6; border-radius: 6px;
          background: #fff; color: #173a6c; font-size: 13px; font-weight: 600; text-decoration: none; cursor: pointer; }
        .print-toolbar .tb-primary { background: #173a6c; border-color: #173a6c; color: #fff; }
        .card { box-sizing: border-box; width: 287mm; min-height: 198mm; margin: 0 auto; padding: 6mm 7mm; background: #fff; color: #000;
          font-family: Inter, system-ui, sans-serif; font-size: 9pt; }
        .card .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 6mm; border-bottom: 0.4mm solid #000; padding-bottom: 3mm; }
        .card .title { font-size: 15pt; font-weight: 800; letter-spacing: 0.5px; }
        .card .num { font-family: ui-monospace, monospace; font-size: 16pt; font-weight: 800; }
        .card .dup { display: inline-block; margin-left: 3mm; padding: 0.5mm 2mm; border: 0.4mm solid #000; font-size: 10pt; font-weight: 800; }
        .card .facts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1.5mm 5mm; margin: 3mm 0; }
        .card .facts b { display: block; font-size: 7pt; text-transform: uppercase; color: #333; font-weight: 700; }
        .card table { width: 100%; border-collapse: collapse; }
        .card th, .card td { border: 0.3mm solid #000; padding: 1mm 1.5mm; text-align: center; }
        .card th { font-size: 8pt; font-weight: 700; background: #eee; }
        .card th .tr { display: block; font-weight: 400; font-size: 7.5pt; }
        .card td { height: 9mm; font-size: 10pt; }
        .card td.b { font-family: ui-monospace, monospace; font-weight: 800; font-size: 12pt; text-align: left; }
        .card td.l { text-align: left; font-size: 8pt; }
        .card tr.tot td { font-weight: 800; background: #f4f4f4; }
        .card .below { display: grid; grid-template-columns: 1.3fr 1fr; gap: 5mm; margin-top: 3mm; }
        .card .box { border: 0.3mm solid #000; padding: 2mm; }
        .card .box h4 { margin: 0 0 1.5mm; font-size: 8pt; text-transform: uppercase; }
        .card .fields { display: flex; flex-wrap: wrap; gap: 2mm 6mm; }
        .card .field { display: flex; align-items: flex-end; gap: 2mm; }
        .card .line { display: inline-block; width: 28mm; border-bottom: 0.3mm solid #000; height: 5mm; }
        .card .key { columns: 2; column-gap: 6mm; font-size: 8.5pt; line-height: 1.5; }
        .card .signs { display: grid; grid-template-columns: 1.4fr 1fr; gap: 5mm; margin-top: 3mm; }
        .card .sign { border: 0.3mm solid #000; height: 22mm; padding: 1.5mm 2mm; font-size: 8pt; font-weight: 700; }
        .card .foot { margin-top: 2mm; font-size: 7.5pt; color: #333; }
        @media print {
          .no-print { display: none !important; }
          html, body { background: #fff !important; }
          .card { padding: 0; }
          .card, .card * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
        @page { size: A4 landscape; margin: 6mm; }
      `}</style>
      <PrintToolbar backHref="/production/floor?tab=transfers" backLabel="Production floor" copies={1} fileName={data.code.replace(/[/#]/g, '-')} />
      <div className="card" data-work-card={data.code}>
        <div className="top">
          <div>
            <div style={{ fontSize: '8pt', color: '#333' }}>{name}</div>
            <div className="title">{alteration ? 'ALTERATION CARD' : 'WORK CARD'}</div>
            <div>
              <span className="num">{data.card.number}</span>
              {data.duplicate && <span className="dup">Duplicate {data.duplicate}</span>}
            </div>
            {alteration && <div style={{ marginTop: '1mm', fontWeight: 700 }}>Pieces back to be put right, from work card {data.original ?? data.card.number}. No new pay.</div>}
            {data.duplicate && data.reprintReason && <div style={{ fontSize: '8pt', marginTop: '1mm' }}>Printed again: {data.reprintReason}. Any earlier print of this card is refused.</div>}
          </div>
          <div style={{ textAlign: 'center' }}>
            <QrCode text={data.code} size="22mm" />
            <div style={{ marginTop: '1mm' }}>
              <Barcode text={data.code} />
            </div>
            <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: '8pt', marginTop: '0.5mm' }}>{data.code}</div>
          </div>
        </div>
        <div className="facts">
          <div>
            <b>Order</b>
            {data.card.moNumber}
          </div>
          <div>
            <b>Style · colour</b>
            {data.card.styles.join(', ')}
          </div>
          <div>
            <b>Step</b>
            {data.card.step} <span style={{ color: '#333' }}>(from {data.card.fromStep})</span>
          </div>
          <div>
            <b>Contractor</b>
            {data.card.contractor ?? '—'}
            {data.rate != null && <span> · ₹{data.rate} a piece</span>}
          </div>
          <div>
            <b>Sent on</b>
            {day(data.card.sentOn)}
          </div>
          <div>
            <b>Sent by</b>
            {data.card.sentBy}
          </div>
          <div>
            <b>Printed</b>
            {day(data.printedAt)}
          </div>
          <div>
            <b>
              Work date{second('workDate', lang) ? ` · ${second('workDate', lang)}` : ''}
            </b>
            <span className="line" style={{ width: '40mm' }} />
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th style={{ width: '4%' }}>#</th>
              <th style={{ width: '10%' }}>
                <Head word="bundle" en="Bundle" lang={lang} />
              </th>
              <th style={{ width: '6%' }}>
                <Head word="size" en="Size" lang={lang} />
              </th>
              <th style={{ width: '7%' }}>{alteration ? 'To put right' : <Head word="sent" en="Sent" lang={lang} />}</th>
              {!alteration && (
                <th style={{ width: '9%' }}>
                  <Head word="received" en="Received" lang={lang} />
                </th>
              )}
              <th style={{ width: '9%' }}>{alteration ? 'Put right' : <Head word="done" en="Done" lang={lang} />}</th>
              {!alteration && (
                <th style={{ width: '9%' }}>
                  <Head word="alter" en="Alter" lang={lang} />
                </th>
              )}
              <th style={{ width: '9%' }}>
                <Head word="damaged" en="Damaged" lang={lang} />
              </th>
              {!alteration && (
                <th style={{ width: '9%' }}>
                  <Head word="short" en="Short" lang={lang} />
                </th>
              )}
              <th style={{ width: '8%' }}>
                <Head word="reasonNo" en="Reason no." lang={lang} />
              </th>
              <th style={{ width: '10%' }}>
                <Head word="dateBack" en="Date back" lang={lang} />
              </th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, i) => (
              <tr key={r.bundleId} data-card-row={r.code}>
                <td>{i + 1}</td>
                <td className="b">{r.short}</td>
                <td>{r.size ?? '—'}</td>
                <td style={{ fontWeight: 800 }}>{r.qty}</td>
                {!alteration && <td />}
                <td />
                {!alteration && <td />}
                <td />
                {!alteration && <td />}
                <td />
                <td />
              </tr>
            ))}
            <tr className="tot">
              <td colSpan={3} style={{ textAlign: 'right' }}>
                Total{second('total', lang) ? ` · ${second('total', lang)}` : ''}
              </td>
              <td>{sent}</td>
              {!alteration && <td />}
              <td />
              {!alteration && <td />}
              <td />
              {!alteration && <td />}
              <td />
              <td />
            </tr>
          </tbody>
        </table>
        <div className="below">
          <div className="box">
            <h4>Reasons{second('reasons', lang) ? ` · ${second('reasons', lang)}` : ''} — write the number in the row</h4>
            {data.reasons.length ? (
              <div className="key">
                {data.reasons.map((r) => (
                  <div key={r.no}>
                    <b>{r.no}</b> {r.name}
                  </div>
                ))}
              </div>
            ) : (
              <div>Write in a word or two why pieces are damaged or short.</div>
            )}
          </div>
          <div className="box">
            <h4>{data.card.step}: fill in</h4>
            {data.fields.length ? (
              <div className="fields">
                {data.fields.map((f) => (
                  <div key={f.key} className="field">
                    <span>
                      {f.label}
                      {f.unit ? ` (${f.unit})` : ''}
                      {f.options?.length ? ` — ${f.options.join(' / ')}` : ''}
                    </span>
                    <span className="line" />
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ color: '#333' }}>Nothing else is asked at this step.</div>
            )}
          </div>
        </div>
        <div className="signs">
          <div className="sign">
            Contractor&apos;s signature or thumb{second('contractorSign', lang) ? ` · ${second('contractorSign', lang)}` : ''}
          </div>
          <div className="sign">
            Supervisor&apos;s signature{second('supervisorSign', lang) ? ` · ${second('supervisorSign', lang)}` : ''}
          </div>
        </div>
        <div className="foot">
          Fill in by hand: received = done + alter + damaged + short + still with you. The office enters this card from its QR. Rows already entered by phone are not entered again.
        </div>
      </div>
    </>
  )
}

export default function PrintWorkCard() {
  return (
    <Suspense fallback={<p style={{ padding: 48, color: '#ddd' }}>Opening the card…</p>}>
      <Card />
    </Suspense>
  )
}
