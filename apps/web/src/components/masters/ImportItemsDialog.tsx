'use client'

import { itemShade, type ShadeFields } from '@/lib/items'
import { SheetImportDialog, type SheetImportConfig } from './SheetImportDialog'

/** A row of the sheet, with the item's design, colour and size (ShadeFields): several items share a name. */
interface RowPlan extends ShadeFields {
  row: number
  name: string
  item: 'new' | 'existing' | 'none'
  code: string | null
  /** A variant: the item it is a colour or size of (its code, or its name while the sheet makes it). */
  variantOf?: string | null
  /** The item is kept by its colours and sizes: it holds no stock of its own. */
  parent?: boolean
  stock: { store: string; qty: number; rate: number } | null
  /** How it comes packed, set by this row: "Packet of 50". */
  pack?: string | null
  skipped: boolean
  problems: string[]
}

interface Summary {
  rows: number
  newItems: number
  /** New colours and sizes of an item, made as its variants. */
  newVariants?: number
  existingItems: number
  skipped: number
  stockLines: number
  /** Items already there whose Sticker Package or Qty per Sticker the sheet sets. */
  packsSet?: number
  problems: number
}

const n = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const count = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`

/** Items, and the stock of them, from a spreadsheet. */
const config: SheetImportConfig<RowPlan, Summary> = {
  title: 'Import items and stock',
  subtitle: 'From a spreadsheet: new items, and the stock of any item on hand today.',
  importPath: '/masters/items/import',
  templatePath: (current) => `/masters/items/import-template?withItems=${current}`,
  templates: {
    blank: {
      title: 'Blank template',
      text: 'For new items. Dropdowns for type, category, sub-category, department, unit and store. Where a category comes in colours and sizes, one row for each colour and size, from the Parameter Master: rows with the same name become one item and its variants. Fabric or thread with no colours set up: one row for each design and colour.',
    },
    current: {
      title: 'With your current items',
      text: 'Every item already listed, each colour and size of an item on a row of its own with its code. Type the store, quantity and rate against the ones you have in stock, or how each comes packed; rows left as they are are skipped. New items can be added at the bottom.',
    },
  },
  columns: [
    {
      head: 'Item',
      cell: (r) => (
        <>
          <div className="text-foreground font-medium">{r.name || '—'}</div>
          {itemShade(r) && <div className="text-muted-foreground text-xs">{itemShade(r)}</div>}
          {r.code && <div className="font-mono text-[11px] text-teal-500">{r.code}</div>}
        </>
      ),
    },
    {
      head: 'What happens',
      width: 150,
      cell: (r) => (
        <>
          <span className="text-xs">
            {r.item === 'new' ? (r.variantOf ? 'New variant' : 'New item') : r.item === 'existing' ? 'Already there' : '—'}
          </span>
          {r.variantOf && <div className="text-muted-foreground text-[11px]">of {r.variantOf}</div>}
          {r.parent && <div className="text-muted-foreground text-[11px]">Kept by its colours and sizes</div>}
        </>
      ),
    },
    {
      head: 'Stock',
      cell: (r) => (
        <span className="text-xs tabular-nums">
          {r.stock ? `${n(r.stock.qty)} @ ₹${n(r.stock.rate)} in ${r.stock.store}` : '—'}
        </span>
      ),
    },
    {
      head: 'Packed as',
      width: 130,
      cell: (r) => <span className="text-xs">{r.pack || '—'}</span>,
    },
  ],
  chips: (s) => (
    <>
      <span className="badge-success">{count(s.newItems, 'new item', 'new items')}</span>
      {(s.newVariants ?? 0) > 0 && <span className="badge-success">{count(s.newVariants ?? 0, 'new variant', 'new variants')}</span>}
      <span className="badge-info">{count(s.stockLines, 'stock line', 'stock lines')}</span>
      {s.existingItems > 0 && (
        <span className="badge-neutral">{count(s.existingItems, 'item', 'items')} already there</span>
      )}
      {(s.packsSet ?? 0) > 0 && <span className="badge-neutral">packing set on {count(s.packsSet ?? 0, 'item', 'items')}</span>}
    </>
  ),
  toDo: (s) =>
    [
      s.newItems ? count(s.newItems, 'new item', 'new items') : '',
      s.newVariants ? count(s.newVariants, 'new variant', 'new variants') : '',
      s.stockLines ? count(s.stockLines, 'stock line', 'stock lines') : '',
      s.packsSet ? `packing on ${count(s.packsSet, 'item', 'items')}` : '',
    ].filter(Boolean),
  // "Cotton Twill · Design No: 1164 · Colour: Navy", "Shirt Button · Colour: Black · Size: 18L": several new items can share a name.
  created: (data) =>
    (data as { created: Array<ShadeFields & { code: string; name: string }> }).created.map((c) => ({
      code: c.code,
      name: [c.name, itemShade(c)].filter(Boolean).join(' · '),
    })),
}

export function ImportItemsDialog({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  return <SheetImportDialog config={config} onClose={onClose} onImported={onImported} />
}
