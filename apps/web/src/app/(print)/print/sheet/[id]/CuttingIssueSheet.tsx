'use client'

import { StoreSheet, CODE, Eyebrow, Note, qty, shortDate, type SheetColumn, type SheetParty } from '@/components/print/StoreSheet'
import { HAIR, LINE } from '@/components/print/doc'
import { QrCode } from '@/components/packages/QrCode'
import type { JobCardCutting, JobCardDetail } from '@/components/production/floor/types'

/** What GET /production/cards/lay-sheet/:id gives for an issue to a cutting contractor. */
export interface IssueSheetData {
  /** Read by the office's scanner: it opens the issue. */
  code: string
  cut: { number: string; date: string; cutter: string | null; fabric: string | null; lotNo: string | null; plannedPieces: number }
  rolls: Array<{ code: string; qty: number; unit: string; lotNo: string | null }>
  reasons: Array<{ no: number; name: string }>
}

const th: React.CSSProperties = {
  border: HAIR,
  borderBottom: LINE,
  padding: '3px 4px',
  fontSize: '7.5px',
  fontWeight: 700,
  letterSpacing: '.04em',
  textTransform: 'uppercase',
  textAlign: 'center',
  lineHeight: 1.25,
  overflowWrap: 'anywhere',
}
const td: React.CSSProperties = { border: HAIR, padding: '3px 4px', fontSize: '9.5px', textAlign: 'center', height: '21px', overflowWrap: 'anywhere', ...CODE }
const label: React.CSSProperties = { ...td, textAlign: 'left', fontWeight: 600, letterSpacing: 0 }

/** A grid to write in, drawn with the kit's own rules: a box edge round it, hairlines inside. */
function Grid({ widths, head, rows }: { widths: string[]; head: React.ReactNode[]; rows: React.ReactNode[][] }) {
  return (
    <table className="doc-lines" style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', border: LINE, marginTop: '3px', breakInside: 'avoid' }}>
      <colgroup>
        {widths.map((w, i) => (
          <col key={i} style={{ width: w }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={i} style={i === 0 ? { ...th, textAlign: 'left' } : th}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, k) => (
          <tr key={k}>
            {r.map((c, i) => (
              <td key={i} style={i === 0 ? label : td}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/*
 * The Cutting Sheet of one issue to a cutting contractor (24 Dec 2026, the owner: "can't we keep one standard
 * doc"): the lay sheet folded into the cutting sheet. The contractor gets it with the rolls; its boxes are the
 * Receive cut window's, in the same order, so the office copies it straight in — each roll's left over, damaged
 * (with the reason's number) and short, then each size's pieces received and rejected. Cut pieces come back in
 * batches against the issue, so the batches already received are printed and there are rows for more. The QR
 * code is the issue's number: scanned, it opens the issue.
 */
export function CuttingIssueSheet({
  company,
  title,
  d,
  issue,
  sheet,
  party,
  plan,
  options,
  footerNote,
}: {
  company: Record<string, string | null>
  title: string
  d: JobCardDetail
  issue: JobCardCutting
  sheet: IssueSheetData
  party: SheetParty
  /** The Cutting plan band's facts, as the work card shows them. */
  plan: React.ReactNode
  options?: React.ReactNode
  footerNote: string | null
}) {
  const sizes = d.line?.sizes ?? []
  const withCutter = (sizeId: string) => Number(issue.plannedBreakup?.[sizeId] ?? 0)
  const rolls = sheet.rolls
  const unit = rolls[0]?.unit || issue.fabricItem?.uom?.symbol || 'mtr'
  const byRolls = rolls.length > 0

  const columns: SheetColumn[] = byRolls
    ? [
        { key: 'no', head: '#', width: '5%', align: 'center' },
        { key: 'roll', head: 'Roll', width: '29%' },
        { key: 'given', head: `Given (${unit})`, width: '12%', align: 'right' },
        { key: 'left', head: `Left over (${unit})`, width: '13%', align: 'center' },
        { key: 'damaged', head: `Damaged (${unit})`, width: '13%', align: 'center' },
        { key: 'reason', head: 'Reason no.', width: '14%', align: 'center' },
        { key: 'short', head: `Short (${unit})`, width: '14%', align: 'center' },
      ]
    : [
        { key: 'fabric', head: 'Fabric', width: '36%' },
        { key: 'given', head: `Given (${unit})`, width: '16%', align: 'right' },
        { key: 'used', head: `Used (${unit})`, width: '16%', align: 'center' },
        { key: 'waste', head: `Cut waste (${unit})`, width: '16%', align: 'center' },
        { key: 'left', head: `Left over (${unit})`, width: '16%', align: 'center' },
      ]
  const rows = byRolls
    ? rolls.map((r, i) => ({
        key: r.code,
        cells: {
          no: i + 1,
          roll: (
            <span>
              <span style={{ ...CODE, fontWeight: 700 }}>{r.code}</span>
              {r.lotNo && <span style={{ display: 'block', fontSize: '8px', ...CODE }}>lot {r.lotNo}</span>}
            </span>
          ),
          given: qty(r.qty),
        },
      }))
    : [{ key: 'fabric', cells: { fabric: sheet.cut.fabric ?? '', given: issue.fabricIssued != null ? qty(issue.fabricIssued) : '' } }]

  // The sizes eight to a row, as on the department's sheet: past eight, the next eight get a row of their own.
  const PER_ROW = 8
  const chunks = Array.from({ length: Math.max(1, Math.ceil(sizes.length / PER_ROW)) }, (_, i) => sizes.slice(i * PER_ROW, (i + 1) * PER_ROW))
  const batches = d.cuttings.filter((x) => x.receiptOfId === issue.id && x.status !== 'CANCELLED').sort((a, b) => a.cutDate.localeCompare(b.cutDate))
  const batchRows = Math.max(4, batches.length + 2)

  return (
    <StoreSheet
      company={company}
      title={title}
      number={issue.cutOrderNumber}
      dateLabel="Department"
      date="CUTTING"
      backHref="/production/floor?tab=stages"
      backLabel="Production stages"
      options={options}
      party={party}
      bands={[
        {
          label: 'Cutting plan',
          body: (
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px' }}>
              <div style={{ flex: 1, minWidth: 0 }}>{plan}</div>
              <div style={{ textAlign: 'center', flexShrink: 0 }}>
                <QrCode text={sheet.code} size="17mm" className="doc-qr" />
                <div style={{ fontSize: '7px', marginTop: '2px' }}>Office: scan to receive</div>
              </div>
            </div>
          ),
        },
        {
          label: 'Fabric rolls',
          body: byRolls
            ? 'For each roll cut from: write the fabric left over, any damaged (with the reason’s number) and any short. A roll not printed here: write its number on a blank row.'
            : 'Write the fabric used, the cut waste and what is left over.',
        },
      ]}
      columns={columns}
      rows={rows}
      minRows={byRolls ? Math.max(4, rolls.length + 2) : 1}
      after={
        <>
          <Eyebrow style={{ marginTop: '10px' }}>Pieces received, by size</Eyebrow>
          {chunks.map((chunk, k) => {
            const last = k === chunks.length - 1
            const total = sizes.reduce((s, z) => s + withCutter(z.id), 0)
            const w = `${(70 / Math.max(1, chunk.length)).toFixed(3)}%`
            return (
              <Grid
                key={k}
                widths={['18%', ...chunk.map(() => w), '12%']}
                head={['Sizes', ...chunk.map((z) => z.code), last ? 'Total' : '']}
                rows={[
                  ['With cutter', ...chunk.map((z) => (withCutter(z.id) ? qty(withCutter(z.id)) : '')), last ? qty(total) : ''],
                  ['Received', ...chunk.map(() => ''), ''],
                  ['Rejected', ...chunk.map(() => ''), ''],
                ]}
              />
            )
          })}

          <Eyebrow style={{ marginTop: '10px' }}>Received in batches</Eyebrow>
          <Grid
            widths={['13%', ...sizes.map(() => `${(55 / Math.max(1, sizes.length)).toFixed(3)}%`), '10%', '22%']}
            head={['Date', ...sizes.map((z) => z.code), 'Total', 'Sign']}
            rows={Array.from({ length: batchRows }, (_, i) => {
              const b = batches[i]
              if (!b) return ['', ...sizes.map(() => ''), '', '']
              return [
                shortDate(b.cutDate),
                ...sizes.map((z) => (b.sizeBreakup?.[z.id] ? qty(b.sizeBreakup[z.id]) : '')),
                qty(b.actualPieces),
                <span key="s" style={{ fontSize: '8px', letterSpacing: 0 }}>
                  {b.createdBy?.name ?? ''}
                </span>,
              ]
            })}
          />

          {sheet.reasons.length > 0 && (
            <div style={{ marginTop: '8px' }}>
              <Note title="Reasons for damage">{sheet.reasons.map((r) => `${r.no}  ${r.name}`).join('      ')}</Note>
            </div>
          )}
        </>
      }
      signatures={[
        { role: 'Cutter’s signature or thumb', who: null },
        { role: 'Cutting master', who: null },
        { role: 'Issued by (authorised signatory)', who: null },
      ]}
      footerNote={footerNote ?? 'For the cutting contractor, with the rolls. The office scans the QR code and enters this sheet in Receive cut; each bundle then gets its own sticker.'}
    />
  )
}
