'use client'

import { Suspense, useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { PrintToolbar } from '@/components/print/PrintSheet'
import { QrCode } from '@/components/packages/QrCode'
import { code128Bars } from '@/lib/code128'
import { second, type CardWord } from '@/lib/cardWords'

interface Sheet {
  code: string
  cut: {
    number: string
    moNumber: string
    date: string
    style: string | null
    styleName: string | null
    fabric: string | null
    cutter: string | null
    ratio: string | null
    markerLength: number | null
    lotNo: string | null
    plannedPieces: number
  }
  rolls: Array<{ code: string; qty: number; unit: string; lotNo: string | null; with: string }>
  sizes: Array<{ sizeId: string | null; size: string; ordered: number; planned: number | null }>
  reasons: Array<{ no: number; name: string }>
  secondLanguage: string | null
}
interface Payload {
  company: Record<string, string | null>
  code: string
  parts: Sheet[]
  reasons: Array<{ no: number; name: string }>
  secondLanguage: string | null
}

const day = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })

/** The sheet's number as bars too, for a handheld scanner at the cutting table. */
function Barcode({ text }: { text: string }) {
  const { bars, width } = code128Bars(text)
  return (
    <svg viewBox={`0 0 ${width} 40`} preserveAspectRatio="none" style={{ width: '24mm', height: '6mm', display: 'block' }} aria-label={text} role="img">
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={0} width={b.w} height={40} fill="#000" />
      ))}
    </svg>
  )
}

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
 * The lay sheet for cutting (docs/16 §22): the rolls the cutter may lay, with blank boxes for plies,
 * end-bit and damage on each, and the order's sizes with boxes for the pieces cut. The office enters
 * the lay from it; a roll laid that is not on the sheet is added by scanning its sticker, and must be
 * held by that cutter or by cutting (P21). With `?with=` it is the sheet of a lay of several colours
 * (docs/16 §23): each colour its own rolls and sizes, under the lay's number. Black and white, A4.
 */
function LaySheet() {
  const { id } = useParams<{ id: string }>()
  const params = useSearchParams()
  const others = params.get('with') ?? ''
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const load = others
      ? api.get<{ data: Payload }>(`/production/cutting/lay-sheet?ids=${encodeURIComponent([id, ...others.split(',')].join(','))}`).then((res) => res.data)
      : api.get<{ data: Sheet & { company: Record<string, string | null> } }>(`/production/cards/lay-sheet/${id}`).then((res) => ({ company: res.data.company, code: res.data.code, parts: [res.data], reasons: res.data.reasons, secondLanguage: res.data.secondLanguage }))
    load.then(setData).catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that lay sheet.'))
  }, [id, others])

  if (error) return <p style={{ padding: 48, color: '#fff' }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: '#ddd' }}>Opening the lay sheet…</p>

  const lang = data.secondLanguage
  const name = String(data.company.name ?? data.company.companyName ?? '')
  const first = data.parts[0].cut
  const many = data.parts.length > 1
  return (
    <>
      <style>{`
        .print-toolbar { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; max-width: 200mm; margin: 0 auto 12px; padding: 8px 12px;
          background: #fff; border-radius: 6px; font: 13px Inter, system-ui, sans-serif; color: #1f2b3d; }
        .print-toolbar .tb-hint { color: #5a6880; font-size: 12px; margin-right: auto; }
        .print-toolbar .tb-btn { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border: 1px solid #aebfd6; border-radius: 6px;
          background: #fff; color: #173a6c; font-size: 13px; font-weight: 600; text-decoration: none; cursor: pointer; }
        .print-toolbar .tb-primary { background: #173a6c; border-color: #173a6c; color: #fff; }
        .sheet { box-sizing: border-box; width: 200mm; min-height: 280mm; margin: 0 auto; padding: 6mm; background: #fff; color: #000; font-family: Inter, system-ui, sans-serif; font-size: 9pt; }
        .sheet .top { display: flex; justify-content: space-between; gap: 6mm; border-bottom: 0.4mm solid #000; padding-bottom: 3mm; }
        .sheet .title { font-size: 15pt; font-weight: 800; }
        .sheet .num { font-family: ui-monospace, monospace; font-size: 15pt; font-weight: 800; }
        .sheet .facts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1.5mm 5mm; margin: 3mm 0; }
        .sheet .facts b { display: block; font-size: 7pt; text-transform: uppercase; color: #333; }
        .sheet h3 { font-size: 9pt; text-transform: uppercase; margin: 4mm 0 1.5mm; }
        .sheet .colour { border: 0.4mm solid #000; padding: 2mm 3mm; margin-top: 4mm; break-inside: avoid; }
        .sheet .colour h2 { margin: 0 0 1mm; font-size: 11pt; }
        .sheet table { width: 100%; border-collapse: collapse; }
        .sheet th, .sheet td { border: 0.3mm solid #000; padding: 1mm 1.5mm; text-align: center; }
        .sheet th { font-size: 8pt; background: #eee; }
        .sheet th .tr { display: block; font-weight: 400; font-size: 7.5pt; }
        .sheet td { height: 9mm; font-size: 10pt; }
        .sheet td.c { font-family: ui-monospace, monospace; font-weight: 800; text-align: left; }
        .sheet .key { columns: 2; font-size: 8.5pt; line-height: 1.5; }
        .sheet .signs { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm; margin-top: 4mm; }
        .sheet .sign { border: 0.3mm solid #000; height: 20mm; padding: 1.5mm 2mm; font-size: 8pt; font-weight: 700; }
        @media print {
          .no-print { display: none !important; }
          html, body { background: #fff !important; }
          .sheet { padding: 0; }
          .sheet, .sheet * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
        @page { size: A4; margin: 6mm; }
      `}</style>
      <PrintToolbar backHref="/production/floor?tab=cards" backLabel="Production floor" copies={1} fileName={`Lay sheet ${data.code.replace(/\//g, '-')}`} />
      <div className="sheet" data-lay-sheet={data.code}>
        <div className="top">
          <div>
            <div style={{ fontSize: '8pt', color: '#333' }}>{name}</div>
            <div className="title">{many ? `LAY SHEET · ${data.parts.length} COLOURS` : 'LAY SHEET'}</div>
            <div className="num">{data.code}</div>
          </div>
          <div style={{ textAlign: 'center' }}>
            <QrCode text={data.code} size="20mm" />
            <div style={{ marginTop: '1mm' }}>
              <Barcode text={data.code} />
            </div>
          </div>
        </div>
        <div className="facts">
          <div>
            <b>Order</b>
            {first.moNumber}
          </div>
          <div>
            <b>Style</b>
            {many ? (first.styleName ?? first.style?.split(' · ')[0] ?? '—') : (first.style ?? '—')}
          </div>
          <div>
            <b>Cutter</b>
            {first.cutter ?? '—'}
          </div>
          {!many && (
            <>
              <div>
                <b>Fabric</b>
                {first.fabric ?? '—'}
              </div>
              <div>
                <b>Ratio · marker</b>
                {first.ratio ?? '—'}
                {first.markerLength ? ` · ${first.markerLength} m` : ''}
              </div>
            </>
          )}
          <div>
            <b>Issued</b>
            {day(first.date)} · {data.parts.reduce((s, p) => s + p.cut.plannedPieces, 0)} pcs planned
          </div>
        </div>
        {many && <div style={{ fontSize: '8pt' }}>Several colours laid together on one table: each colour from its own rolls, with its own ratio. Write each roll’s plies under its own colour.</div>}

        {data.parts.map((p) => {
          const blanks = Math.max(0, (many ? 2 : 3) - p.rolls.length) + (many ? 1 : 2)
          const body = (
            <>
              <h3>Rolls laid — in the order laid</h3>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: '5%' }}>#</th>
                    <th style={{ width: '24%' }}>
                      <Head word="roll" en="Roll" lang={lang} />
                    </th>
                    <th style={{ width: '14%' }}>Length</th>
                    <th style={{ width: '12%' }}>
                      <Head word="plies" en="Plies" lang={lang} />
                    </th>
                    <th style={{ width: '14%' }}>
                      <Head word="endBit" en="End-bit" lang={lang} />
                    </th>
                    <th style={{ width: '13%' }}>
                      <Head word="damaged" en="Damage" lang={lang} />
                    </th>
                    <th style={{ width: '10%' }}>
                      <Head word="reasonNo" en="Reason no." lang={lang} />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {p.rolls.map((r, i) => (
                    <tr key={r.code} data-lay-roll={r.code}>
                      <td>{i + 1}</td>
                      <td className="c">
                        {r.code}
                        {r.lotNo ? <span style={{ fontWeight: 400, fontSize: '7.5pt' }}> · lot {r.lotNo}</span> : null}
                      </td>
                      <td>
                        {r.qty} {r.unit}
                      </td>
                      <td />
                      <td />
                      <td />
                      <td />
                    </tr>
                  ))}
                  {Array.from({ length: blanks }, (_, i) => (
                    <tr key={`blank-${i}`}>
                      <td>{p.rolls.length + i + 1}</td>
                      <td />
                      <td />
                      <td />
                      <td />
                      <td />
                      <td />
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3>
                Pieces cut{second('pieces', lang) ? ` · ${second('pieces', lang)}` : ''}
              </h3>
              <table>
                <thead>
                  <tr>
                    <th>
                      <Head word="size" en="Size" lang={lang} />
                    </th>
                    {p.sizes.map((s) => (
                      <th key={s.size}>{s.size}</th>
                    ))}
                    <th>
                      <Head word="total" en="Total" lang={lang} />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {many && (
                    <tr>
                      <td style={{ fontSize: '8pt' }}>A ply gives</td>
                      {p.sizes.map((s) => (
                        <td key={s.size} />
                      ))}
                      <td />
                    </tr>
                  )}
                  <tr>
                    <td style={{ fontSize: '8pt' }}>Planned</td>
                    {p.sizes.map((s) => (
                      <td key={s.size} style={{ fontSize: '9pt' }}>
                        {s.planned ?? s.ordered}
                      </td>
                    ))}
                    <td style={{ fontSize: '9pt' }}>{p.cut.plannedPieces}</td>
                  </tr>
                  <tr>
                    <td style={{ fontSize: '8pt' }}>Cut</td>
                    {p.sizes.map((s) => (
                      <td key={s.size} />
                    ))}
                    <td />
                  </tr>
                </tbody>
              </table>
            </>
          )
          return many ? (
            <div key={p.cut.number} className="colour" data-lay-colour={p.cut.style ?? p.cut.number}>
              <h2>
                {p.cut.style?.split(' · ').pop() ?? p.cut.number} · {p.cut.number}
              </h2>
              <div style={{ fontSize: '8pt' }}>
                {p.cut.fabric ?? 'Fabric not named'}
                {p.cut.ratio ? ` · ratio ${p.cut.ratio}` : ''} · its own marker, if not the lay’s: ________ m
              </div>
              {body}
            </div>
          ) : (
            <div key={p.cut.number}>
              {body}
              <div style={{ fontSize: '7.5pt', marginTop: '1mm' }}>A roll not printed here: write its PK number on a blank row. The office scans its sticker; it must be with this cutter or with cutting.</div>
            </div>
          )
        })}

        <h3>Reasons{second('reasons', lang) ? ` · ${second('reasons', lang)}` : ''} for damage</h3>
        {data.reasons.length ? (
          <div className="key">
            {data.reasons.map((r) => (
              <div key={r.no}>
                <b>{r.no}</b> {r.name}
              </div>
            ))}
          </div>
        ) : (
          <div>Write in a word or two why the fabric was damaged.</div>
        )}

        <div className="signs">
          <div className="sign">
            Cutter&apos;s signature or thumb{second('cutterSign', lang) ? ` · ${second('cutterSign', lang)}` : ''}
          </div>
          <div className="sign">
            Supervisor&apos;s signature{second('supervisorSign', lang) ? ` · ${second('supervisorSign', lang)}` : ''}
          </div>
        </div>
      </div>
    </>
  )
}

export default function PrintLaySheet() {
  return (
    <Suspense fallback={<p style={{ padding: 48, color: '#ddd' }}>Opening the lay sheet…</p>}>
      <LaySheet />
    </Suspense>
  )
}
