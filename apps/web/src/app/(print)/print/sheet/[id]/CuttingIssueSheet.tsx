'use client'

import { Band, CODE, DocTable, DocumentSheet, Eyebrow, LINE, PartyBlock, Signatures, qty, shortDate, type DocColumn, type DocRow } from '@/components/print/doc'
import type { SheetParty } from '@/components/print/StoreSheet'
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

/** A numbered section's heading: the step on the left, what it holds on the right. */
function SectionHead({ no, title, note }: { no: number; title: string; note?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', marginTop: '14px', breakAfter: 'avoid' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '15px',
            height: '15px',
            border: LINE,
            borderRadius: '2px',
            fontSize: '8.5px',
            fontWeight: 800,
          }}
        >
          {no}
        </span>
        <Eyebrow style={{ fontSize: '9.5px' }}>{title}</Eyebrow>
      </div>
      {note && <span style={{ fontSize: '8.5px' }}>{note}</span>}
    </div>
  )
}

/** The small print under a table: how to fill it in. */
function Hint({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: '8.5px', lineHeight: 1.5, marginTop: '3px' }}>{children}</div>
}

/** A row's name; tall enough to write on. */
const rowName = (text: string) => <div style={{ minHeight: '15px', fontWeight: 600 }}>{text}</div>

/*
 * The Cutting Sheet of one issue to a cutting contractor (24 Dec 2026, the owner: "can't we keep one standard
 * doc"): the lay sheet folded into the cutting sheet. The contractor gets it with the rolls; its boxes are the
 * Receive cut window's, in the same order, so the office copies it straight in — 1 each roll's left over, damaged
 * (with the reason's number) and short; 2 each size's pieces received and rejected; 3 the batches received, with
 * rows for more. The QR code beside the title is the issue's number: scanned in Inventory → Scan it shows the issue
 * (opening its Receive cut from a scan is still to be built, 24 Dec 2026).
 *
 * Laid out from the document kit's own parts (the owner: "structured, professional, clean"): the letterhead and
 * "To," block as on every document, then three numbered sections, each a heading and one ruled table.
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
  const issued = sizes.reduce((s, z) => s + withCutter(z.id), 0)
  const rolls = sheet.rolls
  const unit = rolls[0]?.unit || issue.fabricItem?.uom?.symbol || 'mtr'
  const byRolls = rolls.length > 0
  const given = rolls.reduce((s, r) => s + r.qty, 0)

  // 1 — the fabric: roll by roll, or in totals when it went without rolls.
  const fabricColumns: DocColumn[] = byRolls
    ? [
        { key: 'no', head: '#', width: '5%', align: 'center' },
        { key: 'roll', head: 'Roll', width: '31%' },
        { key: 'given', head: `Given (${unit})`, width: '12%', align: 'right' },
        { key: 'left', head: `Left over (${unit})`, width: '13%', align: 'right' },
        { key: 'damaged', head: `Damaged (${unit})`, width: '13%', align: 'right' },
        { key: 'reason', head: 'Reason no.', width: '13%', align: 'center' },
        { key: 'short', head: `Short (${unit})`, width: '13%', align: 'right' },
      ]
    : [
        { key: 'fabric', head: 'Fabric', width: '36%' },
        { key: 'given', head: `Given (${unit})`, width: '16%', align: 'right' },
        { key: 'used', head: `Used (${unit})`, width: '16%', align: 'right' },
        { key: 'waste', head: `Cut waste (${unit})`, width: '16%', align: 'right' },
        { key: 'left', head: `Left over (${unit})`, width: '16%', align: 'right' },
      ]
  const fabricRows: DocRow[] = byRolls
    ? rolls.map((r, i) => ({
        key: r.code,
        cells: {
          no: i + 1,
          roll: (
            <>
              <div style={{ ...CODE, fontWeight: 700 }}>{r.code}</div>
              {r.lotNo && <div style={{ ...CODE, fontSize: '8px' }}>Lot {r.lotNo}</div>}
            </>
          ),
          given: qty(r.qty),
        },
      }))
    : [{ key: 'fabric', cells: { fabric: <div style={{ minHeight: '15px' }}>{sheet.cut.fabric ?? ''}</div>, given: issue.fabricIssued != null ? qty(issue.fabricIssued) : '' } }]

  // 2 and 3 — the sizes, eight to a table: past eight, the next eight get a table of their own.
  const PER_ROW = 8
  const chunks = Array.from({ length: Math.max(1, Math.ceil(sizes.length / PER_ROW)) }, (_, i) => sizes.slice(i * PER_ROW, (i + 1) * PER_ROW))
  const sizeColumns = (chunk: typeof sizes, first: DocColumn, tail: DocColumn[]): DocColumn[] => [first, ...chunk.map((z) => ({ key: z.id, head: z.code, weight: 10, align: 'center' as const })), ...tail]
  const batches = d.cuttings.filter((x) => x.receiptOfId === issue.id && x.status !== 'CANCELLED').sort((a, b) => a.cutDate.localeCompare(b.cutDate))
  const got = batches.reduce((s, b) => s + b.actualPieces, 0)

  return (
    <DocumentSheet
      company={company}
      title={title}
      number={issue.cutOrderNumber}
      hideNumber
      backHref="/production/floor?tab=stages"
      backLabel="Production stages"
      options={options}
      footerNote={footerNote ?? 'For the cutting contractor, with the rolls. Scan the QR code in Inventory → Scan to see this issue; enter this sheet in Receive cut on the Production floor. Each bundle then gets its own sticker.'}
      aside={
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
          <div style={{ textAlign: 'right', lineHeight: 1.35 }}>
            <div style={{ fontSize: '10.5px', fontWeight: 800, ...CODE }}>{issue.cutOrderNumber}</div>
            <div style={{ fontSize: '8px' }}>Scan in Inventory → Scan</div>
          </div>
          <QrCode text={sheet.code} size="15mm" className="doc-qr" />
        </div>
      }
    >
      <PartyBlock heading={party.heading} name={party.name} code={party.code} meta={party.meta}>
        {party.lines}
      </PartyBlock>

      <Band label="Cutting plan">{plan}</Band>

      <SectionHead
        no={1}
        title="Fabric rolls"
        note={byRolls ? `${rolls.length} ${rolls.length === 1 ? 'roll' : 'rolls'} · ${qty(given)} ${unit} given` : `${sheet.cut.fabric ?? 'Fabric'} · in totals`}
      />
      <DocTable columns={fabricColumns} rows={fabricRows} minRows={byRolls ? Math.max(4, rolls.length + 2) : 1} style={{ marginTop: '4px' }} />
      <Hint>
        {byRolls
          ? 'For each roll cut from, write the fabric left over, any damaged (with its reason no.) and any short. A roll not listed: write its number on a blank row.'
          : 'Write the fabric used, the cut waste and what is left over.'}
        {sheet.reasons.length > 0 && (
          <div>
            <strong>Reason no.</strong>
            {'  '}
            {sheet.reasons.map((r) => `${r.no} ${r.name}`).join('   ·   ')}
          </div>
        )}
      </Hint>

      <SectionHead no={2} title="Pieces received, by size" note={`${qty(issued)} pcs with the cutter`} />
      {chunks.map((chunk, k) => {
        const last = k === chunks.length - 1
        return (
          <DocTable
            key={k}
            style={{ marginTop: '4px' }}
            columns={sizeColumns(chunk, { key: 'what', head: 'Size', width: '17%' }, [{ key: 'total', head: last ? 'Total' : '', width: '11%', align: 'right' }])}
            rows={[
              { key: 'with', cells: { what: rowName('With cutter'), ...Object.fromEntries(chunk.map((z) => [z.id, withCutter(z.id) ? qty(withCutter(z.id)) : ''])), total: last ? <strong>{qty(issued)}</strong> : '' } },
              { key: 'received', cells: { what: rowName('Received') } },
              { key: 'rejected', cells: { what: rowName('Rejected') } },
            ]}
          />
        )
      })}

      <SectionHead no={3} title="Received in batches" note={batches.length ? `${batches.length} received so far · ${qty(got)} pcs` : 'A row for each lot of cut pieces brought back'} />
      <DocTable
        style={{ marginTop: '4px' }}
        columns={sizeColumns(sizes, { key: 'date', head: 'Date', width: '13%' }, [
          { key: 'total', head: 'Total', width: '10%', align: 'right' },
          { key: 'sign', head: 'Sign', width: '20%' },
        ])}
        rows={batches.map((b) => ({
          key: b.id,
          cells: {
            date: <span style={CODE}>{shortDate(b.cutDate)}</span>,
            ...Object.fromEntries(sizes.map((z) => [z.id, b.sizeBreakup?.[z.id] ? qty(b.sizeBreakup[z.id]) : ''])),
            total: qty(b.actualPieces),
            sign: <span style={{ fontSize: '8.5px' }}>{b.createdBy?.name ?? ''}</span>,
          },
        }))}
        minRows={Math.max(6, batches.length + 2)}
      />

      <Signatures roles={[{ role: 'Cutter’s signature or thumb' }, { role: 'Cutting master' }, { role: 'Issued by (authorised signatory)' }]} />
    </DocumentSheet>
  )
}
