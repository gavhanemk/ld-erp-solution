'use client'

import {
  Band,
  Box,
  BoxRow,
  CODE,
  Dash,
  DocTable,
  DocumentSheet,
  NUM,
  PartyBlock,
  PartyLine,
  Signatures,
  SubLine,
  qty,
  shortDate,
  type DocColumn,
  type DocRow,
} from '@/components/print/doc'

/**
 * The quality check report (5 Dec 2026), drawn first for the preview a
 * check is shown in before it is saved. There is no printed QC yet; this is
 * the sheet one would print, so it is laid out as a sibling of the goods
 * receipt — the same letterhead, the same "Received from," block with the
 * receipt's facts beside it, the same line table with the store and the unit
 * against each line — because a check is the second half of that receipt.
 *
 * Two variants of one sheet:
 *
 * - `check`: what was checked on a receipt — per line, what arrived, what
 *   passed and what was rejected and why — with the totals, the remarks and
 *   what becomes of the rejects.
 * - `release`: rejected goods used after all, taken back into good stock —
 *   the receipt and check they came from, how much was rejected, how much is
 *   released now and why. A decision somebody may be asked about later, so it
 *   gets a paper of its own with signatures.
 *
 * Every figure is worked out before it reaches the sheet — by the form for
 * the preview, by the server for a print — and only laid out here.
 */

// ─────────────────────────────────────────────────────────────
// The payload: what a print endpoint for a check would return
// ─────────────────────────────────────────────────────────────

/** One line of the check: an item on the receipt, and what the check found. */
export interface QualityCheckLine {
  grnLineId: string
  /** `variant` is the design, colour or size in words: "Design No: 1164 · Colour: Navy". */
  item: { code: string; name: string; variant: string | null }
  unit: string | null
  /** The store it was received into, where it stays — rejected or not. */
  store: string | null
  /** The lot it came in, when the receipt gave one. */
  lot?: string | null
  /** What arrived and what passed. Not drawn on a release. */
  receivedQty?: number | null
  approvedQty?: number | null
  rejectedQty: number
  /** The reason picked, in words: "Rejected on quality", or one of the mill's own. */
  reasonLabel: string | null
  /** The checker's own note beside it. */
  reason: string | null
  /** Of what was rejected: used after all, sent back, and still held now. */
  usedQty?: number
  returnedQty?: number
  heldQty?: number | null
}

export interface QualityCheckPayload {
  company: Record<string, string | null>
  template: { title: string; footerNote: string | null }
  grn: {
    grnNumber: string
    grnDate: string
    challanNo: string | null
    poNumber: string
    supplier: { code: string | null; name: string }
  }
  qc: {
    inspectionDate: string | null
    /** Who checked: the person signed in when it was saved. */
    inspectedBy: string | null
    remarks?: string | null
    /** Decided by the server when the check is saved, so a preview has none. */
    result?: 'PASS' | 'CONDITIONAL_PASS' | 'FAIL' | null
    /** On older checks only: the reject godown the rejected goods were moved to. */
    rejectStore?: string | null
    cancelled?: { at: string; byName: string; reason: string } | null
    lines: QualityCheckLine[]
    /** The sums of the lines' figures. Not drawn on a release. */
    totals?: { received: number; approved: number; rejected: number }
  }
  /** On the `release` variant: what is being taken back into good stock. */
  release?: {
    grnLineId: string
    qty: number
    reason: string
    by: string | null
    at: string | null
    /** The store it goes back into as good stock. */
    store: string
  }
}

export type QualityCheckVariant = 'check' | 'release'

const RESULT_WORDS: Record<NonNullable<QualityCheckPayload['qc']['result']>, string> = {
  PASS: 'Passed',
  CONDITIONAL_PASS: 'Part rejected',
  FAIL: 'Rejected',
}

// ─────────────────────────────────────────────────────────────

export function QualityCheckDocument({
  data,
  variant = 'check',
}: {
  data: QualityCheckPayload
  variant?: QualityCheckVariant
}) {
  const { company, template, grn, qc } = data
  const release = variant === 'release' ? data.release : undefined
  if (variant === 'release' && !release) throw new Error('Nothing is being released.')

  const stores = [...new Set(qc.lines.map((l) => l.store).filter(Boolean))].join(', ')
  const hasLot = qc.lines.some((l) => l.lot)
  const units = [...new Set(qc.lines.map((l) => l.unit ?? ''))]
  /** The one unit every line is in, or '' when they differ. */
  const oneUnit = units.length === 1 ? units[0] : ''

  const lead: DocColumn[] = [
    { key: 'sn', head: 'S.N', weight: 3.8, align: 'center' },
    { key: 'code', head: 'Item Code', weight: 11 },
    { key: 'desc', head: 'Description', weight: release ? 22 : 19 },
    ...(hasLot ? [{ key: 'lot', head: 'Lot', weight: 8 } as DocColumn] : []),
    { key: 'store', head: 'Location', weight: 10 },
    { key: 'uom', head: 'UOM', weight: 4.8, align: 'center' },
  ]
  const columns: DocColumn[] = release
    ? [
        ...lead,
        { key: 'rej', head: 'Rejected on QC', weight: 9.5, align: 'right' },
        { key: 'used', head: 'Used earlier', weight: 8.5, align: 'right' },
        { key: 'back', head: 'Sent back', weight: 8.5, align: 'right' },
        { key: 'held', head: 'Held now', weight: 8.5, align: 'right' },
        { key: 'now', head: 'Released now', weight: 9.5, align: 'right' },
      ]
    : [
        ...lead,
        { key: 'rec', head: 'Received', weight: 9, align: 'right' },
        { key: 'acc', head: 'Accepted', weight: 9, align: 'right' },
        { key: 'rej', head: 'Rejected', weight: 9, align: 'right' },
        { key: 'why', head: 'Reason / remarks', weight: 17 },
      ]

  /** A quantity, or a dash for none — so the lines with something in them stand out. */
  const figure = (n: number | null | undefined, strong = false) => {
    if (!n || n <= 0) return <Dash />
    return strong ? <strong>{qty(n)}</strong> : qty(n)
  }

  const rows: DocRow[] = qc.lines.map((l, i) => ({
    key: l.grnLineId,
    cells: {
      sn: <span style={NUM}>{i + 1}</span>,
      code: <span style={{ ...CODE, fontSize: '8.5px', letterSpacing: 0 }}>{l.item.code}</span>,
      desc: (
        <>
          <div style={{ fontWeight: 700 }}>{l.item.name}</div>
          {l.item.variant && <SubLine>{l.item.variant}</SubLine>}
        </>
      ),
      lot: l.lot ? <span style={CODE}>{l.lot}</span> : <Dash />,
      store: l.store ?? <Dash />,
      uom: l.unit ?? <Dash />,
      ...(release
        ? {
            rej: figure(l.rejectedQty),
            used: figure(l.usedQty),
            back: figure(l.returnedQty),
            held: figure(l.heldQty),
            // Only the line being released has a figure here.
            now: l.grnLineId === release.grnLineId ? <strong>{qty(release.qty)}</strong> : <Dash />,
          }
        : {
            rec: qty(l.receivedQty),
            acc: <strong>{qty(l.approvedQty)}</strong>,
            // Rejected in bold: the figure somebody has to act on.
            rej: figure(l.rejectedQty, true),
            why:
              l.rejectedQty > 0 ? (
                <>
                  <div style={{ fontWeight: 700 }}>{l.reasonLabel ?? <Dash />}</div>
                  {l.reason && <SubLine>{l.reason}</SubLine>}
                </>
              ) : (
                ''
              ),
          }),
    },
  }))

  // The total row names a unit only when every line is in it: a sum across
  // metres and pieces has no unit, and the column is left blank to say so.
  if (!release && qc.totals) {
    rows.push({
      key: 'total',
      total: true,
      cells: {
        desc: 'Total',
        uom: oneUnit,
        rec: qty(qc.totals.received),
        acc: qty(qc.totals.approved),
        rej: qc.totals.rejected > 0 ? qty(qc.totals.rejected) : <Dash />,
      },
    })
  }

  const meta: Array<[string, React.ReactNode, boolean?] | null> = [
    ['GRN No', grn.grnNumber, true],
    ['GRN Date', shortDate(grn.grnDate), true],
    ['PO No', grn.poNumber, true],
    ['QC Date', shortDate(qc.inspectionDate), true],
    ['Checked by', qc.inspectedBy],
    qc.result ? ['Result', RESULT_WORDS[qc.result]] : null,
    release ? ['Released on', shortDate(release.at), true] : null,
    release ? ['Released by', release.by] : null,
  ]

  const line = release ? qc.lines.find((l) => l.grnLineId === release.grnLineId) : undefined

  return (
    <DocumentSheet
      company={company}
      title={release ? 'Rejected Goods — Released for Use' : template.title}
      number={grn.grnNumber}
      hideNumber
      backHref={release ? '/purchase/rejected' : '/purchase/grn'}
      backLabel={release ? 'Rejected goods' : 'Goods receipts'}
      fileName={`${release ? 'QC-RELEASE' : 'QC'}-${grn.grnNumber}`}
      banner={
        qc.cancelled
          ? `Check cancelled ${shortDate(qc.cancelled.at)} by ${qc.cancelled.byName}: ${qc.cancelled.reason}`
          : undefined
      }
      footerNote={template.footerNote}
    >
      {/* Who the goods came from, with the receipt and the check beside it. */}
      <PartyBlock heading="Received from," name={grn.supplier.name} code={grn.supplier.code} meta={meta}>
        <PartyLine label="Challan No" value={grn.challanNo} mono />
        <PartyLine label="Location" value={stores || null} />
      </PartyBlock>

      <DocTable columns={columns} rows={rows} />

      {release ? (
        <>
          <BoxRow>
            <Box title="Rejected on QC for">
              <div style={{ fontWeight: 700 }}>{line?.reasonLabel ?? <Dash />}</div>
              {line?.reason && <div>{line.reason}</div>}
            </Box>
            <Box title="Why it can be used">
              <div style={{ whiteSpace: 'pre-wrap' }}>{release.reason}</div>
            </Box>
          </BoxRow>
          <Band label="Goes back to" strong>
            <strong style={NUM}>
              {qty(release.qty)} {line?.unit ?? ''}
            </strong>{' '}
            into good stock in <strong>{release.store}</strong>, where it can be issued again.
          </Band>
        </>
      ) : (
        <BoxRow>
          {/* What becomes of the rejects, said in words: a figure in a column is
              easy to read past, and the store has to act on it. */}
          <Box title="Rejected goods">
            {!qc.totals || qc.totals.rejected <= 0 ? (
              'Nothing was rejected: everything received passed the check.'
            ) : qc.rejectStore ? (
              <>
                Moved to <strong>{qc.rejectStore}</strong>, held apart from good stock until they go back to the supplier on a
                return challan against the bill.
              </>
            ) : (
              <>
                <strong style={NUM}>
                  {qty(qc.totals.rejected)}
                  {oneUnit ? ` ${oneUnit}` : ''}
                </strong>{' '}
                stays in the store it was received into, held as rejected so it cannot be issued — until it goes back to the
                supplier on a return challan against the bill, or is used after all.
              </>
            )}
          </Box>
          <Box title="Remarks">{qc.remarks ? <div style={{ whiteSpace: 'pre-wrap' }}>{qc.remarks}</div> : <Dash />}</Box>
        </BoxRow>
      )}

      <Signatures
        company={company.name}
        roles={[
          release ? { role: 'Released by', who: release.by } : { role: 'Checked by', who: qc.inspectedBy },
          { role: 'Store' },
          { role: 'Authorised Signatory' },
        ]}
      />
    </DocumentSheet>
  )
}
