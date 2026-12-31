'use client'

import { CODE, SizeCell, money } from '@/components/print/doc'
import type { SheetColumn } from '@/components/print/StoreSheet'

/** One garment line of a sales order or quotation, as its print payload carries it. */
export interface GarmentLine {
  id: string
  item: {
    code: string
    name: string
    color?: string | null
    hsnCode?: string | null
    uom?: { symbol: string } | null
    style?: { code: string; name: string } | null
  }
  styleCode?: string | null
  color?: string | null
  gender?: string | null
  fabric?: string | null
  printName?: string | null
  description?: string | null
  hsnCode?: string | null
  qty: number | string
  unitPrice: number | string
  discount?: number | string | null
  gstRate: number | string
  taxExempt?: boolean
  amount: number | string
  sizes?: Array<{ qty: number | string; size: { code: string; sequence?: number | null } }>
}

const SUB: React.CSSProperties = { fontSize: '8.5px', marginTop: '1px' }

/** "FEMALE" → "Female". */
const titleCase = (v: string) => v.charAt(0).toUpperCase() + v.slice(1).toLowerCase()

/**
 * The garment lines as the mill's old ERP printed them (the user, 28 Nov 2026):
 * item code, name and description, colour, fabric, gender and print name,
 * then every size with its pieces and the line's total, UOM, rate, GST and
 * amount. Fits A4 portrait: a column no line has anything for (a quotation
 * has no fabric or gender) is left out and its width goes to the description
 * and the sizes. The sizes sit side by side in their own column, each with its
 * pieces, and carry on below when there are many (the user, 31 Dec 2026).
 */
export function garmentTable(
  lines: GarmentLine[],
  /** `allColumns`: print colour, fabric, gender and print name even when empty — the sales order, as on the old sheet. */
  opts: {
    showHsn?: boolean
    rateHead?: string
    allColumns?: boolean
    /** False for a delivery challan: goods only — no rate, GST or amount per line. */
    money?: boolean
  } = {},
): { columns: SheetColumn[]; rows: Array<{ key: string; cells: Record<string, React.ReactNode> }> } {
  const colour = (l: GarmentLine) => l.color || l.item.color || ''
  const has = {
    colour: opts.allColumns || lines.some((l) => colour(l)),
    fabric: opts.allColumns || lines.some((l) => l.fabric),
    gender: opts.allColumns || lines.some((l) => l.gender),
    print: opts.allColumns || lines.some((l) => l.printName),
  }
  const withMoney = opts.money !== false
  // Each column just wide enough for what it holds; the description and the sizes share the rest.
  const full = has.colour && has.fabric && has.gender && has.print
  const w = { sn: 3.7, code: 9, colour: 7, fabric: 7.5, gender: 6, print: 8, uom: 4.4, rate: 7.3, gst: 4.4, amount: full ? 10.2 : 11.5 }
  const taken =
    w.sn + w.code + w.uom +
    (has.colour ? w.colour : 0) + (has.fabric ? w.fabric : 0) + (has.gender ? w.gender : 0) + (has.print ? w.print : 0) +
    (withMoney ? w.rate + w.gst + w.amount : 0)
  const room = 100 - taken
  const anySizes = lines.some((l) => l.sizes?.some((s) => Number(s.qty) > 0))
  const sizeWidth = anySizes ? room - Math.max(15.6, room * 0.45) : 12
  const pct = (n: number) => `${Number(n.toFixed(2))}%`

  const columns: SheetColumn[] = [
    { key: 'sn', head: 'S.N', width: pct(w.sn), align: 'center' },
    { key: 'code', head: 'Item code', width: pct(w.code) },
    { key: 'item', head: 'Item name & description', width: pct(room - sizeWidth) },
    ...(has.colour ? [{ key: 'colour', head: 'Colour', width: pct(w.colour) }] : []),
    ...(has.fabric ? [{ key: 'fabric', head: 'Fabric', width: pct(w.fabric) }] : []),
    ...(has.gender ? [{ key: 'gender', head: 'Gender', width: pct(w.gender) }] : []),
    ...(has.print ? [{ key: 'print', head: 'Print name', width: pct(w.print) }] : []),
    { key: 'sizes', head: 'Size · Qty', width: pct(sizeWidth) },
    { key: 'uom', head: 'UOM', width: pct(w.uom), align: 'center' },
    ...(withMoney
      ? [
          { key: 'rate', head: opts.rateHead ?? 'Rate', width: pct(w.rate), align: 'right' as const },
          { key: 'gst', head: 'GST', width: pct(w.gst), align: 'right' as const },
          { key: 'amount', head: 'Amount (₹)', width: pct(w.amount), align: 'right' as const },
        ]
      : []),
  ]

  const rows = lines.map((l, i) => {
    const style = l.styleCode || l.item.style?.code
    const sizes = [...(l.sizes ?? [])]
      .filter((s) => Number(s.qty) > 0)
      .sort((a, b) => (a.size.sequence ?? 0) - (b.size.sequence ?? 0))
    const hsn = l.hsnCode || l.item.hsnCode
    return {
      key: l.id,
      cells: {
        sn: i + 1,
        code: (
          <>
            <div style={CODE}>{l.item.code}</div>
            {opts.showHsn !== false && hsn && <div style={SUB}>HSN {hsn}</div>}
          </>
        ),
        item: (
          <>
            <div style={{ fontWeight: 700 }}>{l.item.name}</div>
            {style && (
              <div style={SUB}>
                Style <span style={CODE}>{style}</span>
                {l.item.style?.name && l.item.style.name !== l.item.name ? ` · ${l.item.style.name}` : ''}
              </div>
            )}
            {l.description && <div style={SUB}>{l.description}</div>}
          </>
        ),
        colour: colour(l) || '—',
        fabric: l.fabric || '—',
        gender: l.gender ? titleCase(l.gender) : '—',
        print: l.printName || '—',
        sizes: <SizeCell pairs={sizes.map((s) => ({ code: s.size.code, qty: s.qty }))} total={l.qty} />,
        uom: l.item.uom?.symbol ?? 'pcs',
        rate: (
          <>
            <div>{money(l.unitPrice)}</div>
            {Number(l.discount) > 0 && <div style={SUB}>less {Number(l.discount)}%</div>}
          </>
        ),
        gst: l.taxExempt ? 'Nil' : `${Number(l.gstRate)}%`,
        amount: <strong>{money(l.amount)}</strong>,
      },
    }
  })
  return { columns, rows }
}
