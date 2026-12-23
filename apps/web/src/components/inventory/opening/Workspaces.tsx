'use client'

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertCircle, ExternalLink, Factory, Grid3x3, Info, Package, Palette, Plus, Rows3, Search, Shirt, Tag, Trash2, Wrench, type LucideIcon } from 'lucide-react'
import { fitsPlaces, placesMessage, stockQtyOf } from '@ld-erp/shared'
import { cn } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { QtyProblem } from '@/components/ui/QtyProblem'
import { BuyUnitsDialog } from '@/components/masters/BuyUnitsDialog'
import { ItemVariantsDialog } from '@/components/masters/ItemVariantsDialog'
import { StyleGrid, ReloadButton } from './StyleGrid'
import { FormField } from './Frame'
import { Section } from '@/components/purchase/Section'
import { cellKey, money, num, styleRows, type FormOptions, type ItemUnitOption, type MaterialOption, type StyleItem, type StyleOption } from './kinds'
import { newPack, packText, PackagingDialog, planOf, type PackValue } from '@/components/packages/PackagingEditor'
import { itemShade } from '@/lib/items'

/*
 * The three entry screens. Each shows only its own kind's fields, and every
 * choice leads only to what belongs to it: a style to its colours, sizes and
 * route; a material category to its items and their unit.
 */

/** A style being entered: at a process for semi-finished goods, a rate per size, pieces per colour and size. */
export interface Garment {
  key: string
  styleId: string
  /** Semi-finished goods: the process on the style's route the pieces are at. */
  processId: string
  /** Semi-finished goods: empty for the process's own floor, or a store or outside unit. */
  locationId: string
  orderNo: string
  bundle: string
  rates: Record<string, string>
  qty: Record<string, string>
  /** The item picked by its code, name or description; empty for all the style's items. */
  item?: string
}
/** A material: one item, with a row for each lot or roll. */
export interface Material {
  key: string
  itemId: string
  lots: Lot[]
  /** A variant entered in its parent's card (30 Nov 2026): the parent's id. */
  group?: string
  /**
   * How a parent's card is entered (1 Dec 2026): as rows — a variant picked on
   * each, two rows for two rolls of Black — or as a grid of one box per
   * variant. None said: rows for a parent without sizes, the grid with them.
   */
  view?: 'rows' | 'grid'
  /**
   * Said once on a card a one-colour item became when it was given its
   * colours here (1 Dec 2026): what happened to the rows it had. Dropped
   * at the next change.
   */
  note?: string
}
export interface Lot {
  key: string
  lot: string
  bundle: string
  qty: string
  rate: string
  /** How it goes on stickers; none said, the item's usual. */
  pack?: PackValue | null
  /**
   * The unit its quantity and rate are in (1 Dec 2026), by symbol: one of the
   * item's other units (kg of a fabric counted in mtr). None — an older
   * draft too — is the item's own.
   */
  uom?: string
}

let seq = 0
export const newKey = () => `k${Date.now().toString(36)}${++seq}`
export const newLot = (): Lot => ({ key: newKey(), lot: '', bundle: '', qty: '', rate: '' })

/** The unit a lot is entered in: one of the item's other units, or null for its own. */
export const unitOfLot = (item: MaterialOption, lot: Pick<Lot, 'uom'>): ItemUnitOption | null =>
  lot.uom && lot.uom !== item.unit ? ((item.units ?? []).find((u) => u.symbol === lot.uom) ?? null) : null
/** A lot's quantity in the item's own unit: 50 kg at 1 kg = 4.2 mtr is 210. */
export const stockQtyOfLot = (item: MaterialOption, lot: Pick<Lot, 'qty' | 'uom'>) => stockQtyOf(Number(lot.qty || 0), unitOfLot(item, lot)?.factor)
/** What a lot is worth: its quantity times its rate, both in the unit it is entered in. */
const lotValue = (lot: Pick<Lot, 'qty' | 'rate'>) => Number(lot.qty || 0) * Number(lot.rate || 0)

interface Shared {
  options: FormOptions
  problems: Map<string, string[]>
  mayMakeItems: boolean
  maySetSizeRun: boolean
  onReload: () => Promise<void>
  onColourMade: (styleId: string, colour: string, item: { id: string; code: string; name?: string }) => void
  /** A customer's material (1 Dec 2026): it comes in at nought, so no rate is asked. */
  noRates?: boolean
  /** May give an item another unit from here (Masters → edit): the "Add a unit" link. */
  mayAddUnits?: boolean
  /** May give a one-colour item its colours and sizes from here (Masters → edit): the Variants window. */
  mayMakeVariants?: boolean
}

const piecesOf = (g: Garment) => Object.values(g.qty).reduce((n, v) => n + Number(v || 0), 0)
const valueOf = (g: Garment, st: StyleOption | undefined) =>
  (st ? styleRows(st) : []).reduce((n, r) => n + (st?.sizes ?? []).reduce((m, s) => m + Number(g.qty[cellKey(r.key, s.id)] || 0) * Number(g.rates[s.id] || 0), 0), 0)

/** The styles a sub-category holds: those with finished items filed under it; every style for All. */
const stylesIn = (options: FormOptions, sub: string) => (sub ? options.styles.filter((st) => (st.subCategories ?? []).includes(sub)) : options.styles)

/** The sub-category box before the style (1 Dec 2026): All, or Shirts, Trousers… to narrow the styles to. */
function SubCategoryPick({ options, value, onPick }: { options: FormOptions; value: string; onPick: (id: string) => void }) {
  return (
    <SmartSelect className="form-input w-full" value={value} onChange={(e) => onPick(e.target.value)} aria-label="Sub-category">
      <option value="" data-sub={`${options.styles.length} ${options.styles.length === 1 ? 'style' : 'styles'}`}>
        All
      </option>
      {(options.fgCategories ?? []).map((c) => (
        <option key={c.id} value={c.id} data-sub={`${c.styles} ${c.styles === 1 ? 'style' : 'styles'}`}>
          {c.name}
        </option>
      ))}
    </SmartSelect>
  )
}

/** The style box: every style (or the sub-category's), the one picked kept in view so its items can be picked beside it. */
function StyleSearch({ styles, value, taken, onPick }: { styles: StyleOption[]; value: string; taken: Set<string>; onPick: (styleId: string) => void }) {
  return (
    <SmartSelect className="form-input w-full" value={value} onChange={(e) => onPick(e.target.value)} aria-label="Add a style">
      <option value="">Search a style…</option>
      {styles.map((st) => (
        <option
          key={st.id}
          value={st.id}
          data-sub={`${st.name} · ${st.colours.length} ${st.colours.length === 1 ? 'colour' : 'colours'} · ${st.sizes.length} sizes${taken.has(st.id) ? ' · added' : ''}`}
        >
          {st.code}
        </option>
      ))}
    </SmartSelect>
  )
}

/**
 * Item Code, Item Name and Item Description beside the style: the style's
 * own items (every style's, with none picked), all three on the same item.
 */
function ItemPick({
  label,
  field,
  items,
  value,
  onPick,
}: {
  label: string
  field: 'code' | 'name' | 'description'
  items: Array<StyleItem & { style: string }>
  value: string
  onPick: (itemId: string) => void
}) {
  return (
    <SmartSelect className="form-input w-full" value={value} onChange={(e) => onPick(e.target.value)} disabled={!items.length} aria-label={`Pick by ${label.toLowerCase()}`}>
      <option value="">{items.length ? `Any item (${items.length})` : 'No items yet'}</option>
      {items.map((i) => (
        <option
          key={i.id}
          value={i.id}
          data-sub={[field !== 'code' && i.code, field !== 'name' && i.name, i.colour, i.style].filter(Boolean).join(' · ')}
        >
          {field === 'code' ? i.code : field === 'name' ? i.name : i.description || `No description (${i.code})`}
        </option>
      ))}
    </SmartSelect>
  )
}

/** A style's card heading: its name first, its code, and what it is made in. */
function StyleTitle({ st, extra }: { st: StyleOption; extra?: ReactNode }) {
  const items = (st.items ?? []).length
  const run = st.sizes.length ? `${st.sizes[0].code}–${st.sizes[st.sizes.length - 1].code}` : ''
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-foreground text-base font-semibold leading-tight">{st.name}</span>
        <span className="bg-primary/10 rounded-md px-1.5 py-0.5 font-mono text-xs font-semibold text-teal-400">{st.code}</span>
        {extra}
      </div>
      <div className="text-muted-foreground mt-0.5 text-xs">
        {st.colours.length} {st.colours.length === 1 ? 'colour' : 'colours'} · {st.sizes.length} {st.sizes.length === 1 ? 'size' : 'sizes'}
        {run ? ` (${run})` : ''} · {items} {items === 1 ? 'item' : 'items'}
      </div>
    </div>
  )
}

// ── Finished Goods: style → its colours → its sizes ─────────────────────

export function FinishedGoods({ garments, onChange, ...shared }: Shared & { garments: Garment[]; onChange: (g: Garment[]) => void }) {
  const { options } = shared
  const taken = new Set(garments.map((g) => g.styleId))
  // The sub-category first (All, Shirts, Trousers…): the styles, and their items, narrowed to it.
  const [sub, setSub] = useState('')
  const styles = useMemo(() => stylesIn(options, sub), [options, sub])
  // The style picked in the bar: its items are offered beside it.
  const [styleId, setStyleId] = useState('')
  const barStyle = options.styles.find((x) => x.id === styleId)
  const items = useMemo(
    () =>
      (barStyle ? [barStyle] : styles).flatMap((st) => (st.items ?? []).map((i) => ({ ...i, style: barStyle ? '' : `Style ${st.code}` }))),
    [barStyle, styles],
  )
  const pickSub = (id: string) => {
    setSub(id)
    // A style the sub-category does not hold leaves the bar; its card, if added, stays.
    if (id && barStyle && !(barStyle.subCategories ?? []).includes(id)) setStyleId('')
  }
  const shownItem = garments.find((g) => g.styleId === styleId)?.item ?? ''
  /** A style, and one of its items or all: its card added, or the card already there showing it. */
  const add = (sid: string, item = '') => {
    if (!sid) return
    setStyleId(sid)
    if (taken.has(sid)) {
      onChange(garments.map((g) => (g.styleId === sid ? { ...g, item } : g)))
      return
    }
    onChange([...garments, { key: newKey(), styleId: sid, processId: '', locationId: '', orderNo: '', bundle: '', rates: {}, qty: {}, item }])
  }
  const pickItem = (itemId: string) => {
    if (!itemId) {
      if (styleId) add(styleId, '')
      return
    }
    const st = options.styles.find((x) => (x.items ?? []).some((i) => i.id === itemId))
    if (st) add(st.id, itemId)
  }
  return (
    <section className="space-y-3" aria-label="Finished goods by style">
      <AddSection
        icon={Search}
        title="Add finished goods"
        hint="A style, then one of its items if you like"
        extra={
          garments.length > 0 && (
            <span className="badge-neutral">
              {garments.length} {garments.length === 1 ? 'style' : 'styles'} added
            </span>
          )
        }
      >
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1.2fr)_minmax(0,1.2fr)]">
          <FormField label="Sub-category">
            <SubCategoryPick options={options} value={sub} onPick={pickSub} />
          </FormField>
          <FormField label="Style">
            <StyleSearch styles={styles} value={styleId} taken={taken} onPick={(sid) => (sid ? add(sid, taken.has(sid) ? (garments.find((g) => g.styleId === sid)?.item ?? '') : '') : setStyleId(''))} />
          </FormField>
          <FormField label="Item Code">
            <ItemPick label="Item Code" field="code" items={items} value={shownItem} onPick={pickItem} />
          </FormField>
          <FormField label="Item Name">
            <ItemPick label="Item Name" field="name" items={items} value={shownItem} onPick={pickItem} />
          </FormField>
          <FormField label="Item Description">
            <ItemPick label="Item Description" field="description" items={items} value={shownItem} onPick={pickItem} />
          </FormField>
        </div>
      </AddSection>
      {garments.length === 0 &&
        (options.styles.length === 0 ? (
          <Empty icon={Shirt} title="No styles in Masters yet" text="Make the styles first in Masters → Styles (see Before you start above), then come back and pick one here." />
        ) : (
          <Empty icon={Shirt} title="Nothing added yet" text="Pick a style above to enter its finished pieces: a box for each of its colours and sizes." />
        ))}
      {garments.map((g) => {
        const st = options.styles.find((x) => x.id === g.styleId)
        if (!st) return null
        return (
          <Block
            key={g.key}
            icon={Shirt}
            label={`Style ${st.code}`}
            title={<StyleTitle st={st} />}
            totals={<BlockTotals pieces={piecesOf(g)} value={shared.noRates ? null : valueOf(g, st)} />}
            problems={shared.problems.get(g.key)}
            onRemove={() => onChange(garments.filter((x) => x.key !== g.key))}
          >
            <StyleGrid
              style={st}
              rates={shared.noRates ? {} : g.rates}
              noRates={shared.noRates}
              qty={g.qty}
              onRates={(rates) => onChange(garments.map((x) => (x.key === g.key ? { ...x, rates } : x)))}
              onQty={(qty) => onChange(garments.map((x) => (x.key === g.key ? { ...x, qty } : x)))}
              only={g.item ?? ''}
              onOnly={(item) => onChange(garments.map((x) => (x.key === g.key ? { ...x, item } : x)))}
              sizeRuns={options.sizeRuns}
              mayMakeItems={shared.mayMakeItems}
              maySetSizeRun={shared.maySetSizeRun}
              onColourMade={(colour, item) => shared.onColourMade(st.id, colour, item)}
              onReload={shared.onReload}
            />
          </Block>
        )
      })}
    </section>
  )
}

// ── Semi Finished Goods: style → a process on its route → colours × sizes ──

export function SemiFinished({ garments, onChange, ...shared }: Shared & { garments: Garment[]; onChange: (g: Garment[]) => void }) {
  const { options } = shared
  // The finished-goods sub-category first (All, Shirts, Trousers…): the styles narrowed to it.
  const [sub, setSub] = useState('')
  const styles = useMemo(() => stylesIn(options, sub), [options, sub])
  const [styleId, setStyleId] = useState('')
  const [itemId, setItemId] = useState('')
  const [processId, setProcessId] = useState('')
  const [busy, setBusy] = useState(false)
  const style = options.styles.find((x) => x.id === styleId)
  // A process already entered for this style is not offered twice.
  const route = (style?.route ?? []).filter((p) => !garments.some((g) => g.styleId === styleId && g.processId === p.id))
  const add = () => {
    if (!style || !processId) return
    onChange([...garments, { key: newKey(), styleId: style.id, processId, locationId: '', orderNo: '', bundle: '', rates: {}, qty: {}, item: itemId }])
    setProcessId('')
  }
  const reload = async () => {
    setBusy(true)
    try {
      await shared.onReload()
    } finally {
      setBusy(false)
    }
  }
  const floorOf = (pid: string) => {
    const p = options.processes.find((x) => x.id === pid)
    return p?.floor ?? `${p?.name ?? 'Process'} Floor`
  }
  return (
    <section className="space-y-3" aria-label="Semi-finished goods by style and process">
      <AddSection
        icon={Factory}
        title="Add a style at a process"
        hint="Style, then where its pieces are"
        footer={
          <>
            {style && !style.route && (
              <p className="warn-text flex flex-wrap items-center gap-x-2 text-sm">
                {style.code} has no route yet, so where its pieces can be is not known. Set one up, then reload.
                <a className="text-primary inline-flex items-center gap-1 font-medium hover:underline" href="/masters/routings" target="_blank" rel="noreferrer">
                  Open Routings <ExternalLink size={12} />
                </a>
                <ReloadButton busy={busy} onClick={() => void reload()} />
              </p>
            )}
            {style?.route && (
              <p className="text-muted-foreground text-xs">
                {style.code}&apos;s route{style.routeFrom?.applies === 'CATEGORY' ? ' (its garment type’s)' : style.routeFrom?.applies === 'ASSIGNED' ? ' (the one chosen for it)' : style.routeFrom?.applies === 'ANY' ? ' (the one for any style)' : ''}:{' '}
                {style.route.map((p) => p.name).join(' → ')}. Only these processes can hold its pieces.
              </p>
            )}
          </>
        }
      >
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto]">
          <FormField label="Sub-category">
          <SubCategoryPick
            options={options}
            value={sub}
            onPick={(id) => {
              setSub(id)
              // A style the sub-category does not hold goes, with its item and process.
              if (id && style && !(style.subCategories ?? []).includes(id)) {
                setStyleId('')
                setItemId('')
                setProcessId('')
              }
            }}
          />
          </FormField>
          <FormField label="Style">
          <SmartSelect
            className="form-input w-full"
            value={styleId}
            onChange={(e) => {
              // A new style: its route and its items, so the process and item chosen for the last one go.
              setStyleId(e.target.value)
              setItemId('')
              setProcessId('')
            }}
            aria-label="Style"
          >
            <option value="">1. Pick the style…</option>
            {styles.map((st) => (
              <option key={st.id} value={st.id} data-sub={st.route ? `${st.name} · ${st.route.map((p) => p.name).join(' → ')}` : `${st.name} · no route yet`}>
                {st.code}
              </option>
            ))}
          </SmartSelect>
          </FormField>
          <FormField label="Item (optional)">
          <SmartSelect className="form-input w-full" value={itemId} onChange={(e) => setItemId(e.target.value)} disabled={!style || !(style.items ?? []).length} aria-label="Item (optional)">
            <option value="">{style ? `All its items (${(style.items ?? []).length})` : 'Item: pick a style first'}</option>
            {(style?.items ?? []).map((i) => (
              <option key={i.id} value={i.id} data-sub={[i.name, i.colour, i.description].filter(Boolean).join(' · ')}>
                {i.code}
              </option>
            ))}
          </SmartSelect>
          </FormField>
          <FormField label="Process">
          <SmartSelect className="form-input w-full" value={processId} onChange={(e) => setProcessId(e.target.value)} disabled={!style || !style.route} aria-label="Process">
            <option value="">{style ? '2. Where are the pieces?' : '2. Pick a style first'}</option>
            {route.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SmartSelect>
          </FormField>
          <div className="flex items-end">
            <button type="button" className="btn-primary h-[2.625rem] w-full text-sm sm:w-auto" disabled={!style || !processId} onClick={add}>
              <Plus size={14} /> Add
            </button>
          </div>
        </div>
      </AddSection>
      {garments.length === 0 &&
        (options.styles.length === 0 ? (
          <Empty icon={Factory} title="No styles in Masters yet" text="Make the styles first in Masters → Styles, then give each a route in Masters → Routings (see Before you start above). Then pick a style and process here." />
        ) : (
          <Empty icon={Factory} title="Nothing added yet" text="Pick a style and the process its pieces are at: a box for each of its colours and sizes." />
        ))}
      {garments.map((g) => {
        const st = options.styles.find((x) => x.id === g.styleId)
        const p = options.processes.find((x) => x.id === g.processId) ?? st?.route?.find((x) => x.id === g.processId)
        if (!st || !p) return null
        const set = (change: Partial<Garment>) => onChange(garments.map((x) => (x.key === g.key ? { ...x, ...change } : x)))
        return (
          <Block
            key={g.key}
            icon={Factory}
            label={`Style ${st.code} at ${p.name}`}
            title={<StyleTitle st={st} extra={<span className="badge-info">at {p.name}</span>} />}
            totals={<BlockTotals pieces={piecesOf(g)} value={shared.noRates ? null : valueOf(g, st)} />}
            problems={shared.problems.get(g.key)}
            onRemove={() => onChange(garments.filter((x) => x.key !== g.key))}
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="space-y-1 text-sm">
                <span className="text-foreground font-medium">Location</span>
                <SmartSelect className="form-input" value={g.locationId} onChange={(e) => set({ locationId: e.target.value })} aria-label={`Location for ${st.code} at ${p.name}`}>
                  <option value="">{floorOf(g.processId)} (the process&apos;s own)</option>
                  {options.stores.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </SmartSelect>
              </label>
              <label className="space-y-1 text-sm">
                <span className="text-foreground font-medium">Order Reference</span>
                <input className="form-input" value={g.orderNo} onChange={(e) => set({ orderNo: e.target.value })} placeholder="Optional: SO, MO or old order no." aria-label={`Order for ${st.code} at ${p.name}`} />
              </label>
              <label className="space-y-1 text-sm">
                <span className="text-foreground font-medium">Batch / Bundle Reference</span>
                <input className="form-input" value={g.bundle} onChange={(e) => set({ bundle: e.target.value })} placeholder="Optional" aria-label={`Bundle for ${st.code} at ${p.name}`} />
              </label>
            </div>
            <StyleGrid
              style={st}
              rates={shared.noRates ? {} : g.rates}
              noRates={shared.noRates}
              qty={g.qty}
              onRates={(rates) => set({ rates })}
              onQty={(qty) => set({ qty })}
              only={g.item ?? ''}
              onOnly={(item) => set({ item })}
              sizeRuns={options.sizeRuns}
              mayMakeItems={shared.mayMakeItems}
              maySetSizeRun={shared.maySetSizeRun}
              onColourMade={(colour, item) => shared.onColourMade(st.id, colour, item)}
              onReload={shared.onReload}
            />
          </Block>
        )
      })}
    </section>
  )
}

// ── Raw Materials: category → its items → lots and rolls ────────────────

export function RawMaterials({ materials, onChange, asset = false, ...shared }: Shared & { materials: Material[]; onChange: (m: Material[]) => void; asset?: boolean }) {
  const { options } = shared
  // Fixed assets: the same, from the asset categories, each unit tagged with its serial number.
  const categories = asset ? (options.assetCategories ?? []) : options.categories
  const [categoryId, setCategoryId] = useState('')
  const [itemId, setItemId] = useState('')
  const taken = new Set(materials.map((m) => m.itemId))
  const grouped = new Set(materials.map((m) => m.group).filter(Boolean) as string[])
  // A variant is entered in its parent's card, so the picker offers the parent, not each variant.
  const inCategory = useMemo(
    () => options.items.filter((i) => i.categoryId === categoryId && !i.parentItemId && !taken.has(i.id) && !grouped.has(i.id)),
    [options.items, categoryId, taken, grouped],
  )
  const variantsOf = (parentId: string) => sortVariants(options.items.filter((i) => i.parentItemId === parentId))
  // A parent whose variants come in sizes (buttons: colour × size) opens as a grid; one without (fabric, thread), as rows.
  const sized = (parentId: string) => variantsOf(parentId).some((v) => (v.values ?? []).some((x) => x.parameterCode === 'SIZE'))
  // What a category's items come in (Colour, Size), from Masters → Item Categories.
  const paramsOf = (catId: string) => categories.find((c) => c.id === catId)?.parameters ?? []
  // Items set up with colours first, then the one-colour ones: the list says which is which.
  const parents = inCategory.filter((i) => i.variants)
  const plain = inCategory.filter((i) => !i.variants)
  const catParams = paramsOf(categoryId)

  /*
   * A one-colour item given its colours from its card (1 Dec 2026): the card
   * turns into a row for each colour. Empty lot rows go; rows already typed
   * are kept, on its first colour, to be picked again — and the card says so.
   */
  useEffect(() => {
    const turned = materials.filter((m) => !m.group && options.items.find((i) => i.id === m.itemId)?.variants && variantsOf(m.itemId).length)
    if (!turned.length) return
    onChange(
      materials.flatMap((m) => {
        if (!turned.includes(m)) return [m]
        const it = options.items.find((i) => i.id === m.itemId)
        const vs = variantsOf(m.itemId).filter((v) => !taken.has(v.id))
        const typed = m.lots.filter((l) => l.qty || l.rate || l.lot.trim() || l.bundle.trim() || l.pack)
        const first = vs[0] ?? variantsOf(m.itemId)[0]
        const kept = typed.map((l) => ({ key: newKey(), itemId: first.id, lots: [l], group: m.itemId, view: 'rows' as const }))
        const fresh = vs.slice(kept.length ? 1 : 0).map((v) => ({ key: newKey(), itemId: v.id, lots: [newLot()], group: m.itemId, ...(kept.length ? { view: 'rows' as const } : {}) }))
        // "2 colours" with one parameter; "6 variants" with more.
        const what = first.values?.length === 1 ? paramWord(first.values[0].parameter, vs.length) : vs.length === 1 ? 'variant' : 'variants'
        const said = kept.length
          ? `${it?.name ?? 'The item'} now comes in ${vs.length} ${what}. The ${kept.length === 1 ? 'row' : `${kept.length} rows`} you had typed ${kept.length === 1 ? 'is' : 'are'} kept on ${variantLabel(first)}: pick the right one on each.`
          : `${it?.name ?? 'The item'} now comes in ${vs.length} ${what}: enter each below.`
        const rows = [...kept, ...fresh]
        return rows.map((r, i) => (i === 0 ? { ...r, note: said } : r))
      }),
    )
    // Only when the items are read again: the materials are what it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.items])

  const add = () => {
    if (!itemId) return
    const picked = options.items.find((i) => i.id === itemId)
    if (picked?.variants) {
      // A parent: a row (or a box of the grid) for each of its variants, each its own stock.
      onChange([...materials, ...variantsOf(itemId).filter((v) => !taken.has(v.id)).map((v) => ({ key: newKey(), itemId: v.id, lots: [newLot()], group: itemId }))])
    } else onChange([...materials, { key: newKey(), itemId, lots: [newLot()] }])
    setItemId('')
  }
  const categoryName = (id: string) => categories.find((c) => c.id === id)?.name ?? ''
  // One item in the list, as it will be entered: its code, unit, and its colours (a row each) or its one colour.
  const optionOf = (i: MaterialOption) => (
    <option key={i.id} value={i.id} data-sub={[i.code, i.unit ? `in ${i.unit}` : '', i.variants ? variantsText(variantsOf(i.id), sized(i.id)) : plainText(i, paramsOf(i.categoryId))].filter(Boolean).join(' · ')}>
      {i.name}
    </option>
  )
  const comesIn = wordsFor(catParams)
  return (
    <section className="space-y-3" aria-label={asset ? 'Fixed assets by item' : 'Raw materials by item'}>
      <AddSection
        icon={asset ? Wrench : Package}
        title={asset ? 'Add an asset' : 'Add a material'}
        hint="Category, then its item"
        footer={
          !asset && (
            <p className="form-help flex items-start gap-1.5">
              <Info size={13} className="mt-px shrink-0" aria-hidden />
              <span>
                Pick an item set up with colours (or colours and sizes) to enter each colour on its own row. A one-colour item takes its lots or rolls only.
              </span>
            </p>
          )
        }
      >
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
        <FormField label={asset ? 'Asset category' : 'Material category'}>
        <SmartSelect
          className="form-input w-full"
          value={categoryId}
          onChange={(e) => {
            // Another category: its own items, so the item picked goes.
            setCategoryId(e.target.value)
            setItemId('')
          }}
          aria-label={asset ? 'Asset category' : 'Material category'}
        >
          <option value="">{asset ? '1. Asset category…' : '1. Material category…'}</option>
          {categories.map((c) => {
            const words = wordsFor(c.parameters ?? [])
            return (
              <option key={c.id} value={c.id} data-sub={`${c.items} ${c.items === 1 ? 'item' : 'items'}${words ? ` · comes in ${words}` : ''}`}>
                {c.name}
              </option>
            )
          })}
        </SmartSelect>
        </FormField>
        <FormField label="Item">
        <SmartSelect className="form-input w-full" value={itemId} onChange={(e) => setItemId(e.target.value)} disabled={!categoryId} aria-label="Item">
          <option value="">{categoryId ? (inCategory.length ? '2. The item…' : 'Every item here is already added') : '2. Pick a category first'}</option>
          {/* Both kinds in a category: those with colours first, under a heading each. */}
          {parents.length > 0 && plain.length > 0 ? (
            <>
              <optgroup label={`Set up with ${comesIn || 'variants'}`}>{parents.map(optionOf)}</optgroup>
              <optgroup label={comesIn ? `Set up as one ${singularOf(catParams)}` : 'Others'}>{plain.map(optionOf)}</optgroup>
            </>
          ) : (
            [...parents, ...plain].map(optionOf)
          )}
        </SmartSelect>
        </FormField>
        <div className="flex items-end">
          <button type="button" className="btn-primary h-[2.625rem] w-full text-sm sm:w-auto" disabled={!itemId} onClick={add}>
            <Plus size={14} /> Add
          </button>
        </div>
        </div>
      </AddSection>
      {materials.length === 0 &&
        (asset ? (
          <Empty icon={Wrench} title="No assets yet" text="Pick an asset category, then its item: how many there are, and each one's serial number. Every one gets its own asset tag." />
        ) : (
          <Empty icon={Package} title="No materials yet" text="Pick a category, then its item: a row for each lot or roll, in the item's own unit or another of its units." />
        ))}
      {materials.map((m, at) => {
        // A parent's variants: one card, drawn where its first variant is — rows, or a grid.
        if (m.group) {
          const group = m.group
          if (materials.findIndex((x) => x.group === group) !== at) return null
          const parent = options.items.find((x) => x.id === group)
          const rows = materials.filter((x) => x.group === group)
          const withSizes = sized(group)
          const view = rows[0].view ?? (withSizes ? 'grid' : 'rows')
          // The card's materials, replaced where they stand; its one-time note gone at the first change.
          const setGroup = (next: Material[]) => {
            const rest = materials.filter((x) => x.group !== group)
            onChange([...rest.slice(0, at), ...withoutNote(next), ...rest.slice(at)])
          }
          const card = {
            parent,
            items: options.items,
            problems: shared.problems,
            noRates: shared.noRates,
            mayAddUnits: shared.mayAddUnits,
            onReload: shared.onReload,
            onRemove: () => onChange(materials.filter((x) => x.group !== group)),
            note: rows.find((x) => x.note)?.note,
          }
          if (view === 'grid') {
            return (
              <VariantGrid
                key={group}
                {...card}
                entries={rows}
                onChange={(changed) => onChange(materials.map((x) => (x.group === group ? withoutNote([changed.find((c) => c.key === x.key) ?? x])[0] : x)))}
                onRows={() => setGroup(rows.map((x) => ({ ...x, view: 'rows' })))}
              />
            )
          }
          /*
           * Back to the grid: one box per variant, in one unit, with no lot,
           * bundle or packing — so rows it cannot show are said, never dropped.
           */
          const toGrid = () => {
            const filled = rows.filter((x) => Number(x.lots[0]?.qty || 0) > 0)
            const twice = filled.find((x, i) => filled.findIndex((y) => y.itemId === x.itemId) !== i)
            const named = (id: string) => {
              const v = options.items.find((x) => x.id === id)
              return v ? variantLabel(v) : 'A variant'
            }
            if (twice) return `${named(twice.itemId)} is on more than one row, and a grid holds one quantity per variant. Put them on one row, or keep entering as rows.`
            if (new Set(filled.map((x) => x.lots[0]?.uom || '')).size > 1) return 'The rows are in different units, and a grid takes one unit for the whole card. Put them in one unit first.'
            if (filled.some((x) => x.lots[0]?.lot.trim() || x.lots[0]?.bundle.trim() || x.lots[0]?.pack)) {
              return 'A grid has no lot, bundle or packing. Clear them on the rows first, or keep entering as rows.'
            }
            const uom = filled[0]?.lots[0]?.uom
            const boxes = variantsOf(group).map(
              (v) =>
                filled.find((x) => x.itemId === v.id) ??
                rows.find((x) => x.itemId === v.id) ?? { key: newKey(), itemId: v.id, lots: [newLot()], group },
            )
            setGroup(boxes.map((x) => ({ ...x, view: 'grid', lots: [{ ...(x.lots[0] ?? newLot()), uom }] })))
            return null
          }
          return <VariantRows key={group} {...card} entries={rows} onChange={setGroup} onGrid={withSizes ? toGrid : undefined} />
        }
        const it = options.items.find((x) => x.id === m.itemId)
        if (!it) return null
        // Totals in the item's own unit, whatever each lot is entered in.
        const qty = m.lots.reduce((n, l) => n + stockQtyOfLot(it, l), 0)
        const value = m.lots.reduce((n, l) => n + lotValue(l), 0)
        const setLots = (lots: Lot[]) => onChange(materials.map((x) => (x.key === m.key ? { ...x, lots } : x)))
        const lotProblems = m.lots.flatMap((l) => shared.problems.get(l.key) ?? [])
        return (
          <Block
            key={m.key}
            icon={asset ? Wrench : Package}
            label={`Item ${it.code}`}
            title={
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-foreground text-base font-semibold leading-tight">{it.name}</span>
                  {itemShade(it) && <span className="text-muted-foreground text-sm">{itemShade(it)}</span>}
                  <span className="bg-primary/10 rounded-md px-1.5 py-0.5 font-mono text-xs font-semibold text-teal-400">{it.code}</span>
                  {it.tracked && (
                    <span className="badge-neutral">
                      <Tag size={11} /> {asset ? 'One asset tag each' : 'Labelled by package'}
                    </span>
                  )}
                </div>
                <div className="text-muted-foreground mt-0.5 text-xs">
                  {categoryName(it.categoryId)} · counted in {it.unit ?? '—'} · {m.lots.length} {m.lots.length === 1 ? (asset ? 'row' : 'lot') : asset ? 'rows' : 'lots'}
                </div>
              </div>
            }
            totals={<BlockTotals pieces={qty} value={shared.noRates ? null : value} unit={it.unit ?? ''} />}
            problems={lotProblems.length ? lotProblems : undefined}
            onRemove={() => onChange(materials.filter((x) => x.key !== m.key))}
          >
            {/* A one-colour item in a category that comes in colours: how to enter several. */}
            {!asset && !it.parentItemId && paramsOf(it.categoryId).length > 0 && (
              <OneColourNote item={it} params={paramsOf(it.categoryId)} mayMake={Boolean(shared.mayMakeVariants)} onMade={shared.onReload} />
            )}
            <LotRows
              item={it}
              lots={m.lots}
              problems={shared.problems}
              onChange={setLots}
              qty={qty}
              value={value}
              asset={asset}
              noRates={shared.noRates}
              mayAddUnits={shared.mayAddUnits}
              onReload={shared.onReload}
            />
          </Block>
        )
      })}
    </section>
  )
}

/** A parent's variants in their values' order (Black, Navy…, then their sizes), as the master lists them. */
function sortVariants(list: MaterialOption[]) {
  return [...list].sort((a, b) => {
    const x = a.values ?? []
    const y = b.values ?? []
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i]?.order ?? 0) - (y[i]?.order ?? 0) || (x[i]?.value ?? '').localeCompare(y[i]?.value ?? '')
      if (d) return d
    }
    return a.code.localeCompare(b.code)
  })
}
/** A variant by its values, "Navy · 58 inch"; one with none, by its code. */
const variantLabel = (it: MaterialOption) => (it.values ?? []).map((v) => v.value).join(' · ') || it.code

type CategoryParam = { code: string; name: string }
/** "colour", "colours": a parameter's name as the screen says it. */
const paramWord = (name: string, n: number) => `${name.toLowerCase()}${n === 1 ? '' : 's'}`
/** What a category's items come in, "colours" or "colours and sizes"; empty for nothing. */
const wordsFor = (params: CategoryParam[]) => params.map((p) => paramWord(p.name, 2)).join(' and ')
/** What one of its plain items is: "colour" for a category with colours, else its first parameter. */
const singularOf = (params: CategoryParam[]) => paramWord((params.find((p) => p.code === 'COLOUR') ?? params[0])?.name ?? 'colour', 1)
/** A card's materials with the one-time note dropped. */
const withoutNote = (list: Material[]) => list.map((m) => (m.note === undefined ? m : (({ note: _said, ...rest }) => rest)(m)))

/**
 * How a parent is entered, for its line in the item list (1 Dec 2026):
 * "3 colours · Black, Navy, White — a row per colour", or "2 colours × 3
 * sizes — a grid, one box each".
 */
function variantsText(variants: MaterialOption[], sized: boolean) {
  const per: Array<{ id: string; name: string; values: string[] }> = []
  for (const v of variants) {
    for (const x of v.values ?? []) {
      let p = per.find((q) => q.id === x.parameterId)
      if (!p) per.push((p = { id: x.parameterId, name: x.parameter, values: [] }))
      if (!p.values.includes(x.value)) p.values.push(x.value)
    }
  }
  if (!per.length) return `${variants.length} ${variants.length === 1 ? 'variant' : 'variants'} — a row each`
  if (per.length === 1) {
    const [p] = per
    const shown = p.values.length > 3 ? `${p.values.slice(0, 3).join(', ')}…` : p.values.join(', ')
    return `${p.values.length} ${paramWord(p.name, p.values.length)} · ${shown} — a row per ${paramWord(p.name, 1)}`
  }
  const counts = per.map((p) => `${p.values.length} ${paramWord(p.name, p.values.length)}`).join(' × ')
  return `${counts} — ${sized ? 'a grid, one box each' : 'a row per variant'}`
}

/** A one-colour item's line in the list: "one colour (Navy)"; an item of a category without colours, its shade or "no colours". */
function plainText(i: MaterialOption, params: CategoryParam[]) {
  if (!params.length) return itemShade(i) || 'no colours'
  const one = singularOf(params)
  const which = one === 'colour' ? i.color : one === 'size' ? i.size : null
  return [`one ${one}${which ? ` (${which})` : ''}`, i.designNo ? `Design No: ${i.designNo}` : ''].filter(Boolean).join(' · ')
}

/**
 * On a one-colour item's card, in a category that comes in colours (the
 * owner, 1 Dec 2026: "how will user add colour wise opening stock"): it says
 * so, and opens the item's Variants window to give it its colours. Once they
 * are made the screen reads its items again and the card turns into a row
 * for each colour; a refusal (it has stock, orders or open documents) is
 * shown here in the server's words.
 */
function OneColourNote({ item, params, mayMake, onMade }: { item: MaterialOption; params: CategoryParam[]; mayMake: boolean; onMade: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const one = singularOf(params)
  const words = wordsFor(params)
  return (
    <div className="border-primary/30 bg-primary/5 rounded-lg border px-3 py-2.5" role="note" aria-label={`${item.code} is one ${one}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Palette size={15} className="text-primary shrink-0" aria-hidden />
        <p className="text-foreground min-w-0 flex-1 text-sm">
          <span className="font-medium">{item.name}</span> is set up as one {one}. To enter several {paramWord(one, 2)} of it, give it its {words}
          {mayMake ? '.' : ': ask whoever looks after Masters → Items.'}
        </p>
        {mayMake && (
          <button
            type="button"
            className="btn-secondary h-8 px-3 text-xs"
            onClick={() => {
              setRefused(null)
              setOpen(true)
            }}
          >
            <Palette size={13} /> Give it its {words}
          </button>
        )}
      </div>
      {refused && (
        <p className="mt-2 flex items-start gap-1.5 text-xs font-medium text-amber-600" role="alert">
          <AlertCircle size={13} className="mt-px shrink-0" aria-hidden /> {refused}
        </p>
      )}
      {open && <ItemVariantsDialog item={{ id: item.id }} onClose={() => setOpen(false)} onSaved={() => void onMade()} onRefused={setRefused} />}
    </div>
  )
}

/**
 * A parent's variants as rows (1 Dec 2026): each row picks its variant —
 * "Black", "Navy · 58 inch" — and is a lot or roll of it, with its own unit,
 * rate and packing, so two rolls of Black are two rows. It starts with a row
 * for each variant; a row left without a quantity is not entered. Each row
 * is saved as its variant's own line.
 */
function VariantRows({
  parent,
  entries,
  items,
  problems,
  onChange,
  onRemove,
  onGrid,
  noRates = false,
  mayAddUnits = false,
  onReload,
  note,
}: {
  parent: MaterialOption | undefined
  /** Said once, when the card was a one-colour item given its colours here. */
  note?: string
  /** The card's rows, in order: one material each, its first lot the row. */
  entries: Material[]
  items: MaterialOption[]
  problems: Map<string, string[]>
  onChange: (rows: Material[]) => void
  onRemove: () => void
  /** A parent with sizes: back to its grid, or why not. */
  onGrid?: () => string | null
  noRates?: boolean
  mayAddUnits?: boolean
  onReload?: () => Promise<void> | void
}) {
  const [why, setWhy] = useState<string | null>(null)
  const choices = useMemo(() => sortVariants(items.filter((i) => i.parentItemId === parent?.id)), [items, parent?.id])
  const itemOf = (m: Material | undefined) => (m ? items.find((x) => x.id === m.itemId) : undefined)
  const head = parent ?? itemOf(entries[0])
  if (!head) return null
  const lots = entries.map((m) => m.lots[0] ?? newLot())
  const qty = entries.reduce((n, m) => {
    const it = itemOf(m)
    return n + (it && m.lots[0] ? stockQtyOfLot(it, m.lots[0]) : 0)
  }, 0)
  const value = entries.reduce((n, m) => n + (m.lots[0] ? lotValue(m.lots[0]) : 0), 0)
  const unit = head.unit ?? ''
  // What the first column picks: the parameters the variants vary by, "Colour", "Colour · Width".
  const heading = (choices[0]?.values ?? []).map((v) => v.parameter).join(' · ') || 'Variant'
  // "colour", "colour and size": what one row is of.
  const perRow = (choices[0]?.values ?? []).map((v) => v.parameter.toLowerCase()).join(' and ') || 'variant'
  // "3 colours" with one parameter; "6 variants" with more.
  const counted = (choices[0]?.values ?? []).length === 1 ? `${choices.length} ${paramWord(choices[0].values![0].parameter, choices.length)}` : `${choices.length} variants`
  // The units a row may be in: the item's own and its others, "mtr, kg".
  const unitsOffered = [...new Set([unit, ...[head, ...choices].flatMap((x) => (x.units ?? []).map((u) => u.symbol))].filter(Boolean))]
  const rowProblems = lots.flatMap((l) => problems.get(l.key) ?? [])
  // Rows edited, added or removed: each kept on its own material; a new one is another lot of the last row's variant.
  const setLots = (next: Lot[]) => {
    const byLot = new Map(entries.map((m) => [m.lots[0]?.key, m]))
    const last = entries[entries.length - 1]
    onChange(
      next.map((l) => {
        const had = byLot.get(l.key)
        if (had) return { ...had, lots: [l] }
        return { key: newKey(), itemId: last.itemId, lots: [{ ...l, uom: last.lots[0]?.uom }], group: last.group, view: last.view }
      }),
    )
  }
  return (
    <Block
      label={`Item ${head.code}`}
      title={
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-foreground text-base font-semibold leading-tight">{head.name}</span>
            <span className="bg-primary/10 rounded-md px-1.5 py-0.5 font-mono text-xs font-semibold text-teal-400">{head.code}</span>
            <span className="badge-info">{counted}</span>
            {head.tracked && (
              <span className="badge-neutral">
                <Tag size={11} /> Labelled by package
              </span>
            )}
            {onGrid && (
              <button type="button" className="text-primary inline-flex items-center gap-1 text-xs font-semibold hover:underline" onClick={() => setWhy(onGrid())}>
                <Grid3x3 size={13} /> Enter as a grid
              </button>
            )}
          </div>
          <div className="text-muted-foreground mt-0.5 text-xs">
            {heading} · counted in {unit || '—'} · {entries.length} {entries.length === 1 ? 'row' : 'rows'}
          </div>
        </div>
      }
      totals={<BlockTotals pieces={qty} value={noRates ? null : value} unit={unit} />}
      problems={rowProblems.length ? rowProblems : undefined}
      onRemove={onRemove}
    >
      {/* How the card is entered, in one line (the owner, 1 Dec 2026). */}
      <CardGuide>
        One row per {perRow}. Add a row for another roll or lot of the same {perRow}.{' '}
        {unitsOffered.length > 1 ? `Pick the unit on each row (${unitsOffered.join(', ')}).` : `Quantities are in ${unit || 'its unit'}.`}
      </CardGuide>
      {note && <p className="text-primary text-xs font-medium">{note}</p>}
      {why && <p className="text-xs font-medium text-amber-600">{why}</p>}
      <LotRows
        item={head}
        lots={lots}
        problems={problems}
        onChange={(next) => {
          setWhy(null)
          setLots(next)
        }}
        qty={qty}
        value={value}
        noRates={noRates}
        mayAddUnits={mayAddUnits}
        onReload={onReload}
        variants={{
          choices,
          heading,
          of: (l) => itemOf(entries.find((m) => m.lots[0]?.key === l.key)),
          onPick: (l, itemId) => onChange(entries.map((m) => (m.lots[0]?.key === l.key ? { ...m, itemId } : m))),
        }}
      />
    </Block>
  )
}

/**
 * The unit a row is entered in (1 Dec 2026): the item's own, or one of its
 * other units with what one holds — "kg · 1 kg = 4.2 mtr". An item with no
 * other unit shows its own.
 */
function UnitPick({ item, value, onChange, label }: { item: MaterialOption; value: string | undefined; onChange: (uom: string | undefined) => void; label: string }) {
  const own = item.unit ?? ''
  const others = item.units ?? []
  // A unit the item no longer has (taken off its list since): kept in view, to change.
  const lost = value && value !== own && !others.some((u) => u.symbol === value) ? value : null
  if (!others.length && !lost) {
    return (
      <span className="text-foreground block px-1 py-2 text-sm" aria-label={label}>
        {own || '—'}
      </span>
    )
  }
  return (
    <SmartSelect className="form-input h-9 w-full" value={value || own} onChange={(e) => onChange(e.target.value === own ? undefined : e.target.value)} aria-label={label}>
      <option value={own}>{own}</option>
      {others.map((u) => (
        <option key={u.uomId} value={u.symbol}>
          {`${u.symbol} · 1 ${u.symbol} = ${num(u.factor)} ${own}`}
        </option>
      ))}
      {lost && (
        <option value={lost} data-sub="No longer one of its units: pick another">
          {lost}
        </option>
      )}
    </SmartSelect>
  )
}

/** "Add a unit": the item's "Bought in" window (a variant's parent's), the screen's units read again once saved. */
function AddUnitLink({ item, onSaved }: { item: MaterialOption; onSaved?: () => Promise<void> | void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="text-primary text-xs font-semibold hover:underline"
        onClick={() => setOpen(true)}
        title={`Another unit ${item.code} can be entered in, with what one holds in ${item.unit ?? 'its own unit'}`}
      >
        Add a unit
      </button>
      {open && (
        <BuyUnitsDialog
          item={{
            id: item.id,
            code: item.code,
            name: item.name,
            uom: item.unitId ? { id: item.unitId, symbol: item.unit ?? '' } : null,
            buyUnits: (item.units ?? []).map((u) => ({ factor: u.factor, isDefault: u.isDefault, uom: { id: u.uomId, name: u.name, symbol: u.symbol } })),
          }}
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false)
            void onSaved?.()
          }}
        />
      )}
    </>
  )
}

/** Rows of a parent's variants: the first column picks each row's variant. */
interface VariantPick {
  /** The parent's variants, in their values' order. */
  choices: MaterialOption[]
  /** What the column picks: "Colour", "Colour · Width". */
  heading: string
  /** Each row's variant. */
  of: (lot: Lot) => MaterialOption | undefined
  onPick: (lot: Lot, itemId: string) => void
}

function LotRows({
  item,
  lots,
  problems,
  onChange,
  qty,
  value,
  asset = false,
  noRates = false,
  variants,
  mayAddUnits = false,
  onReload,
}: {
  /** The item; a parent's, for its variants' rows. */
  item: MaterialOption
  lots: Lot[]
  problems: Map<string, string[]>
  onChange: (lots: Lot[]) => void
  /** The totals, in the item's own unit. */
  qty: number
  value: number
  /** Fixed assets: serial numbers in place of lot and bundle, one tag each. */
  asset?: boolean
  /** A customer's material: no rate and no value. */
  noRates?: boolean
  /** A parent's variants (1 Dec 2026): a first column picking each row's variant. */
  variants?: VariantPick
  /** The "Add a unit" link, for an item with no unit but its own. */
  mayAddUnits?: boolean
  onReload?: () => Promise<void> | void
}) {
  const set = (key: string, change: Partial<Lot>) => onChange(lots.map((l) => (l.key === key ? { ...l, ...change } : l)))
  const unit = item.unit ?? ''
  // Each row's item: the variant picked on it, else the item itself.
  const rowItem = (l: Lot) => variants?.of(l) ?? item
  // A raw material may be entered in another of its units (1 Dec 2026); a fixed asset is counted one tag each.
  const units = !asset
  const noOtherUnit = ![item, ...lots.map(rowItem)].some((x) => (x.units ?? []).length)
  /*
   * Set widths (the owner, 1 Dec 2026: "too much space left between
   * columns"): each box as wide as what goes in it, never stretched over the
   * card, and narrower beside a colour column so a row still fits a 1440px
   * screen. The table is as wide as its columns.
   */
  const base = variants ? LOT_W.withVariant : LOT_W.plain
  // An item with no unit but its own shows it as text: a narrow column, the room given to its packing.
  const w = noOtherUnit ? { ...base, unit: LOT_W.ownUnitOnly, pack: base.pack + base.unit - LOT_W.ownUnitOnly } : base
  const cols: Array<[string, number]> = [
    ['no', w.no],
    ...(variants ? [['variant', w.variant] as [string, number]] : []),
    ...(asset ? [['serials', LOT_W.serials] as [string, number]] : [['lot', w.lot] as [string, number], ['bundle', w.bundle] as [string, number]]),
    ['qty', w.qty],
    ...(units ? [['unit', w.unit] as [string, number]] : []),
    ...(noRates ? [] : [['rate', w.rate] as [string, number], ['value', w.value] as [string, number]]),
    ...(asset ? [['tags', LOT_W.tags] as [string, number]] : item.tracked ? [['pack', w.pack] as [string, number]] : []),
    ['remove', w.remove],
  ]
  return (
    <div className="border-border w-full overflow-x-auto rounded-lg border">
      <table className="w-full table-fixed text-sm" style={{ minWidth: cols.reduce((n, [, px]) => n + px, 0) }}>
        <colgroup>
          {cols.map(([key, px]) => (
            <col key={key} style={{ width: px }} />
          ))}
        </colgroup>
        <thead>
          <tr className="bg-secondary text-muted-foreground text-left align-bottom text-[11px] font-semibold uppercase leading-tight tracking-wide">
            <th className="px-3 py-2">#</th>
            {variants && <th className="px-2 py-2">{variants.heading}</th>}
            {asset ? (
              <th className="px-2 py-2">Serial numbers</th>
            ) : (
              <>
                {/* The system gives the lot on save, OPLOT-…; what is typed here is kept beside it (22 Dec 2026). */}
                <th className="px-2 py-2" title="The supplier's or the old system's lot. The lot itself is given on save (OPLOT-…).">
                  Supplier lot
                </th>
                <th className="px-2 py-2">Bundle / Barcode No.</th>
              </>
            )}
            <th className="px-2 py-2 text-right">{asset ? 'Quantity' : 'Opening Qty'}</th>
            {units && <th className="px-2 py-2">Unit</th>}
            {!noRates && (
              <>
                <th className="px-2 py-2 text-right">{asset ? 'Cost each' : 'Unit Rate'}</th>
                <th className="px-3 py-2 text-right">Value</th>
              </>
            )}
            {asset ? <th className="px-2 py-2">Asset tags</th> : item.tracked && <th className="px-2 py-2">Packed as</th>}
            <th />
          </tr>
        </thead>
        <tbody>
          {lots.map((l, i) => {
            const it = rowItem(l)
            // Entered in another of its units: what it comes to in its own, and whether that is a quantity it can be.
            const other = unitOfLot(it, l)
            const stock = stockQtyOfLot(it, l)
            const tooFine = other && stock > 0 && !fitsPlaces(stock, it.decimals) ? `= ${num(stock)} ${it.unit ?? ''}. ${placesMessage(it.decimals)}` : null
            return (
            <tr key={l.key} className={cn('border-border border-t align-top', problems.get(l.key) && 'bg-red-500/5')}>
              <td className="text-muted-foreground px-3 py-1.5 pt-3.5 text-xs tabular-nums">{i + 1}</td>
              {variants && (
                <td className="px-2 py-1.5">
                  <SmartSelect
                    className="form-input h-9 w-full"
                    value={it.id}
                    onChange={(e) => e.target.value && variants.onPick(l, e.target.value)}
                    aria-label={`${variants.heading} of ${item.code}, row ${i + 1}`}
                  >
                    {variants.choices.map((v) => (
                      <option key={v.id} value={v.id} data-sub={v.code}>
                        {variantLabel(v)}
                      </option>
                    ))}
                  </SmartSelect>
                  {/* Under the box, so the colour keeps the column's width. */}
                  <span className="text-muted-foreground mt-0.5 block truncate px-1 font-mono text-[11px]" title="The variant's own code">
                    {it.code}
                  </span>
                </td>
              )}
              {asset ? (
                <td className="px-2 py-1.5">
                  <input
                    className="form-input h-9"
                    value={l.lot}
                    onChange={(e) => set(l.key, { lot: e.target.value })}
                    placeholder="Optional: SN-1001, SN-1002"
                    aria-label={`Serial numbers of ${item.code}, row ${i + 1}`}
                  />
                </td>
              ) : (
                <>
                  <td className="px-2 py-1.5">
                    <input className="form-input h-9" value={l.lot} onChange={(e) => set(l.key, { lot: e.target.value })} placeholder="Optional" aria-label={`Supplier lot of ${item.code}, row ${i + 1}`} />
                  </td>
                  <td className="px-2 py-1.5">
                    <input className="form-input h-9" value={l.bundle} onChange={(e) => set(l.key, { bundle: e.target.value })} placeholder="Optional" aria-label={`Bundle of ${item.code}, row ${i + 1}`} />
                  </td>
                </>
              )}
              <td className="px-2 py-1.5">
                <div className="relative">
                  <StepInput
                    className="form-input h-9 pr-12 text-right"
                    value={l.qty}
                    decimals={(other ? other.places : it.decimals) > 0}
                    onValueChange={(v) => set(l.key, { qty: v })}
                    aria-label={`Quantity of ${item.code}, row ${i + 1}`}
                    aria-invalid={Boolean(tooFine)}
                  />
                  <span className="text-muted-foreground pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs">{other?.symbol ?? it.unit ?? unit}</span>
                </div>
                {tooFine ? (
                  <QtyProblem className="text-right" text={tooFine} />
                ) : (
                  other &&
                  stock > 0 && (
                    <p className="text-muted-foreground mt-1 text-right text-[11px] tabular-nums">
                      = {num(stock)} {it.unit}
                    </p>
                  )
                )}
              </td>
              {units && (
                <td className="px-2 py-1.5">
                  <UnitPick item={it} value={l.uom} onChange={(uom) => set(l.key, { uom })} label={`Unit of ${item.code}, row ${i + 1}`} />
                </td>
              )}
              {!noRates && (
                <>
                  <td className="px-2 py-1.5">
                    <div className="relative">
                      <span className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs">₹</span>
                      <StepInput
                        className="form-input h-9 pl-7 text-right"
                        value={l.rate}
                        decimals
                        onValueChange={(v) => set(l.key, { rate: v })}
                        placeholder="Optional"
                        aria-label={`Rate of ${item.code}, row ${i + 1}`}
                      />
                    </div>
                    {/* A rate per kg is kept as one per the item's own unit. */}
                    {other && Number(l.rate) > 0 && (
                      <p className="text-muted-foreground mt-1 text-right text-[11px] tabular-nums">
                        = {money(Number(l.rate) / other.factor)} a {it.unit}
                      </p>
                    )}
                  </td>
                  <td className="text-foreground truncate px-3 py-1.5 pt-3.5 text-right font-semibold tabular-nums" title={money(lotValue(l))}>
                    {money(lotValue(l))}
                  </td>
                </>
              )}
              {asset ? (
                <td className="text-muted-foreground px-2 py-1.5 pt-3.5 text-xs">
                  {Number(l.qty || 0) > 0 ? `${num(Number(l.qty))} ${Number(l.qty) === 1 ? 'tag' : 'tags'}` : '—'}
                </td>
              ) : (
                item.tracked && (
                  <td className="px-2 py-1.5">
                    <PackedAs item={it} lot={l} qty={stock} row={i + 1} onChange={(pack) => set(l.key, { pack })} />
                  </td>
                )
              )}
              <td className="py-1.5 pr-1 text-right">
                <button
                  type="button"
                  className="btn-ghost text-muted-foreground hover:text-destructive p-1.5"
                  disabled={lots.length === 1}
                  onClick={() => onChange(lots.filter((x) => x.key !== l.key))}
                  aria-label={`Remove row ${i + 1} of ${item.code}`}
                >
                  <Trash2 size={14} />
                </button>
              </td>
            </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr className="border-border bg-secondary/40 border-t">
            <td colSpan={(asset ? 2 : 3) + (variants ? 1 : 0)} className="px-3 py-2">
              <button type="button" className="text-primary flex items-center gap-1 text-xs font-semibold hover:underline" onClick={() => onChange([...lots, newLot()])}>
                <Plus size={13} /> {variants ? 'Add a row' : asset ? `Add another row of ${item.code}` : `Add another lot or roll of ${item.code}`}
              </button>
            </td>
            <td className="text-foreground px-2 py-2 text-right text-sm font-semibold tabular-nums">
              {qty ? (
                <>
                  {num(qty)} <span className="text-muted-foreground text-xs font-normal">{unit}</span>
                </>
              ) : (
                '—'
              )}
            </td>
            {units && <td className="px-2 py-2">{noOtherUnit && mayAddUnits && <AddUnitLink item={item} onSaved={onReload} />}</td>}
            {!noRates && (
              <>
                <td />
                <td className="text-foreground whitespace-nowrap px-3 py-2 text-right text-sm font-semibold tabular-nums">{value ? money(value) : '—'}</td>
              </>
            )}
            {(asset || item.tracked) && <td />}
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/** A lot's "Packed as": what its stickers will be, and the window to change it. Its quantity is in the item's own unit. */
function PackedAs({ item, lot, qty, row, onChange }: { item: MaterialOption; lot: Lot; qty: number; row: number; onChange: (pack: PackValue | null) => void }) {
  const [open, setOpen] = useState(false)
  const unit = item.unit ?? ''
  const value = lot.pack ?? usualPack(item, lot)
  const plan = planOf(value, qty, unit, item.decimals)
  return (
    <>
      <button
        type="button"
        className={cn('form-input flex h-9 w-full items-center justify-between gap-1 text-left text-sm', plan.problem && qty > 0 && 'border-amber-500')}
        onClick={() => setOpen(true)}
        disabled={!(qty > 0)}
        title={qty > 0 ? 'How it is packed: change it' : 'Enter the quantity first'}
        aria-label={`Packed as, ${item.code} row ${row}`}
      >
        <span className="truncate">{qty > 0 ? packText(plan, value.type, unit) : '—'}</span>
        <span className="text-muted-foreground shrink-0 text-[10px]">{lot.pack ? 'Change' : lot.bundle.trim() ? 'Own barcode' : item.perPack ? 'Suggested' : 'Set'}</span>
      </button>
      {open && (
        <PackagingDialog
          title="How is it packed?"
          subtitle={`${item.code} ${item.name}${lot.lot.trim() ? ` · lot ${lot.lot.trim()}` : ''} · ${num(qty)} ${unit}${lot.bundle.trim() ? ` · its own barcode ${lot.bundle.trim()} stays as one package's identity` : ''}`}
          initial={value}
          total={qty}
          unit={unit}
          places={item.decimals}
          part={false}
          countForLater
          laterText="Saved as stock with packaging pending. Configure the packages later — from Stickers → Packaging pending, or the line in Opening Stock."
          saveLabel={() => 'Use this'}
          onSave={(_, v) => {
            onChange(v)
            setOpen(false)
          }}
          onClose={() => setOpen(false)}
          itemCode={item.code}
        />
      )}
    </>
  )
}

// ── Pieces shared by the three ──────────────────────────────────────────

function Block({
  icon: Icon = Package,
  label,
  title,
  totals,
  problems,
  onRemove,
  children,
}: {
  /** The tile at the head of the card, as on every section of the New Item form. */
  icon?: LucideIcon
  label: string
  title: ReactNode
  totals: ReactNode
  problems: string[] | undefined
  onRemove: () => void
  children: ReactNode
}) {
  return (
    <div className={cn('border-border bg-card overflow-hidden rounded-xl border', problems && 'ring-1 ring-red-500/50')} aria-label={label}>
      <div className="border-border/70 flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3">
        <span className="bg-primary/10 border-primary/20 flex h-7 w-7 shrink-0 items-center justify-center self-start rounded-lg border sm:self-center">
          <Icon size={15} className="text-primary" />
        </span>
        <div className="min-w-0 flex-1 text-sm">{title}</div>
        {totals}
        <button type="button" className="btn-ghost text-muted-foreground hover:text-destructive p-1.5" onClick={onRemove} aria-label={`Remove ${label}`} title="Remove from this entry">
          <Trash2 size={15} />
        </button>
      </div>
      <div className="space-y-3 px-4 pb-4 pt-3">
        {children}
        {problems && (
          <ul className="space-y-1 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-400" aria-label="Problems">
            {problems.map((p) => (
              <li key={p} className="border-l-2 border-red-500/60 pl-2.5">
                {p}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/**
 * The section a kind's lines are added from, drawn as the New Item form draws
 * its sections (2 Dec 2026): the icon and name in the header with what to do
 * beside them, then the boxes across the whole width, each named above. It
 * was a slim bar with the title on the left, which left the boxes squeezed
 * into what was over.
 */
function AddSection({ icon, title, hint, extra, footer, children }: { icon: LucideIcon; title: string; hint: string; extra?: ReactNode; footer?: ReactNode; children: ReactNode }) {
  return (
    <Section
      icon={icon}
      title={title}
      actions={
        <>
          {extra}
          <span className="text-muted-foreground text-xs">{hint}</span>
        </>
      }
    >
      {children}
      {footer && <div className="mt-3">{footer}</div>}
    </Section>
  )
}

/** A card's own totals, at its top right: pieces, and what they are worth. */
/**
 * A parent's variants as one grid (30 Nov 2026): its size across (else its
 * last parameter), every other parameter down — one row for each of their
 * combinations the variants have, "Navy · 58 inch" with a third parameter
 * (1 Dec 2026) — a quantity in each cell, and a rate for each row. Every
 * variant is exactly one cell, its own stock and its own line. A cell left
 * empty is simply not entered. With one parameter, a list. One unit for the
 * whole card (1 Dec 2026): the item's own, or another its variants all have.
 */
function VariantGrid({
  parent,
  entries,
  items,
  problems,
  onChange,
  onRemove,
  onRows,
  noRates = false,
  mayAddUnits = false,
  onReload,
  note,
}: {
  parent: MaterialOption | undefined
  /** Said once, when the card was a one-colour item given its colours here. */
  note?: string
  entries: Material[]
  items: MaterialOption[]
  problems: Map<string, string[]>
  onChange: (changed: Material[]) => void
  onRemove: () => void
  /** The same variants as rows, a variant picked on each (1 Dec 2026). */
  onRows?: () => void
  /** A customer's material: quantities only. */
  noRates?: boolean
  mayAddUnits?: boolean
  onReload?: () => Promise<void> | void
}) {
  const cells = entries.map((m) => ({ m, it: items.find((x) => x.id === m.itemId) })).filter((c): c is { m: Material; it: MaterialOption } => !!c.it)
  // The parameters, in their category's order, and each one's values as the variants have them.
  const params: Array<{ id: string; code: string; name: string; order: number; values: Array<{ id: string; name: string; order: number }> }> = []
  for (const { it } of cells) {
    for (const v of it.values ?? []) {
      let p = params.find((x) => x.id === v.parameterId)
      if (!p) params.push((p = { id: v.parameterId, code: v.parameterCode ?? '', name: v.parameter, order: v.parameterOrder, values: [] }))
      if (!p.values.some((x) => x.id === v.valueId)) p.values.push({ id: v.valueId, name: v.value, order: v.order })
    }
  }
  params.sort((a, b) => a.order - b.order)
  for (const p of params) p.values.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
  // Size across (else the last parameter); every other parameter down, together.
  const across = params.length > 1 ? (params.find((p) => p.code === 'SIZE') ?? params[params.length - 1]) : undefined
  const down = params.filter((p) => p !== across)
  const valueOf = (it: MaterialOption, pid: string | undefined) => it.values?.find((v) => v.parameterId === pid)?.valueId
  // A row: one combination of the parameters down (Navy · 58 inch); a variant with no values is a row of its own.
  const rowKeyOf = (it: MaterialOption) => (down.length ? down.map((p) => valueOf(it, p.id) ?? '').join('|') : it.id)
  const rows: Array<{ key: string; label: string; rank: number[] }> = []
  for (const { it } of cells) {
    const key = rowKeyOf(it)
    if (rows.some((r) => r.key === key)) continue
    const vals = down.map((p) => p.values.find((x) => x.id === valueOf(it, p.id)))
    rows.push({ key, label: vals.map((v) => v?.name).filter(Boolean).join(' · ') || it.code, rank: down.map((p, i) => (vals[i] ? p.values.indexOf(vals[i]!) : 999)) })
  }
  rows.sort((a, b) => a.rank.reduce((n, x, i) => n || x - (b.rank[i] ?? 0), 0) || a.label.localeCompare(b.label))
  const cellOf = (rowKey: string, colId?: string) => cells.find(({ it }) => rowKeyOf(it) === rowKey && (!across || valueOf(it, across.id) === colId))
  const unit = parent?.unit ?? cells[0]?.it.unit ?? ''
  // The card's unit: the units every variant may be entered in (each its own, else its parent's), and the one chosen.
  const head = parent ?? cells[0]?.it
  const shared = (cells[0]?.it.units ?? []).filter((u) => cells.every(({ it }) => (it.units ?? []).some((x) => x.symbol === u.symbol)))
  const cardUnit = cells.find(({ m }) => m.lots[0]?.uom)?.m.lots[0]?.uom
  const entered = shared.find((u) => u.symbol === cardUnit) ?? null
  const decimals = (entered ? entered.places : (parent?.decimals ?? cells[0]?.it.decimals ?? 0)) > 0
  const setUnit = (uom: string | undefined) => onChange(cells.map(({ m }) => ({ ...m, lots: [{ ...(m.lots[0] ?? newLot()), uom }, ...m.lots.slice(1)] })))
  const setLot = (m: Material, change: Partial<Lot>) => onChange([{ ...m, lots: [{ ...m.lots[0], ...change }, ...m.lots.slice(1)] }])
  // A row's rate is every cell's in it.
  const rowCells = (rowKey: string) => cells.filter(({ it }) => rowKeyOf(it) === rowKey)
  const setRowRate = (rowKey: string, rate: string) => onChange(rowCells(rowKey).map(({ m }) => ({ ...m, lots: [{ ...m.lots[0], rate }, ...m.lots.slice(1)] })))
  const qtyOf = (m: Material) => Number(m.lots[0]?.qty || 0)
  // In the item's own unit, whatever the card is entered in.
  const stockOf = (it: MaterialOption, m: Material) => (m.lots[0] ? stockQtyOfLot(it, m.lots[0]) : 0)
  const pieces = cells.reduce((n, { it, m }) => n + stockOf(it, m), 0)
  const value = cells.reduce((n, { m }) => n + (m.lots[0] ? lotValue(m.lots[0]) : 0), 0)
  const filled = cells.filter(({ m }) => qtyOf(m) > 0).length
  const gridProblems = cells.flatMap(({ m }) => m.lots.flatMap((l) => problems.get(l.key) ?? []))

  const qtyBox = (it: MaterialOption, m: Material, label: string) => {
    const stock = stockOf(it, m)
    const tooFine = entered && stock > 0 && !fitsPlaces(stock, it.decimals) ? `= ${num(stock)} ${it.unit ?? ''}. ${placesMessage(it.decimals)}` : null
    return (
      <>
        <StepInput
          className="form-input h-9 w-full min-w-20 text-right"
          value={m.lots[0]?.qty ?? ''}
          decimals={decimals}
          onValueChange={(v) => setLot(m, { qty: v })}
          placeholder="—"
          aria-label={label}
          aria-invalid={Boolean(tooFine)}
        />
        {tooFine ? (
          <QtyProblem className="text-right" text={tooFine} />
        ) : (
          entered &&
          stock > 0 && (
            <p className="text-muted-foreground mt-0.5 text-right text-[11px] tabular-nums">
              = {num(stock)} {it.unit}
            </p>
          )
        )}
      </>
    )
  }
  const rateBox = (rowId: string, label: string) => {
    const first = rowCells(rowId)[0]?.m.lots[0]?.rate ?? ''
    return (
      <div className="relative">
        <span className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs">₹</span>
        <StepInput className="form-input h-9 w-full min-w-24 pl-6 text-right" value={first} decimals onValueChange={(v) => setRowRate(rowId, v)} placeholder="Rate" aria-label={label} />
      </div>
    )
  }

  return (
    <Block
      label={`Item ${parent?.code ?? ''}`}
      title={
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-foreground text-base font-semibold leading-tight">{parent?.name ?? cells[0]?.it.name}</span>
            <span className="bg-primary/10 rounded-md px-1.5 py-0.5 font-mono text-xs font-semibold text-teal-400">{parent?.code}</span>
            <span className="badge-info">{cells.length} variants</span>
            {onRows && (
              <button type="button" className="text-primary inline-flex items-center gap-1 text-xs font-semibold hover:underline" onClick={onRows}>
                <Rows3 size={13} /> Enter as rows
              </button>
            )}
          </div>
          <div className="text-muted-foreground mt-0.5 text-xs">
            {params.map((p) => p.name).join(' × ')} · counted in {unit || '—'} · {filled} of {cells.length} entered
          </div>
        </div>
      }
      totals={<BlockTotals pieces={pieces} value={noRates ? null : value} unit={unit} />}
      problems={gridProblems.length ? gridProblems : undefined}
      onRemove={onRemove}
    >
      {/* How the card is entered, in one line (the owner, 1 Dec 2026). */}
      <CardGuide>
        One box per {params.map((p) => p.name.toLowerCase()).join(' and ') || 'variant'}.{onRows ? ' Switch to rows to enter lots, rolls or another unit.' : ''}
      </CardGuide>
      {note && <p className="text-primary text-xs font-medium">{note}</p>}
      {head && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-muted-foreground text-xs font-medium">Unit</span>
          <div className={shared.length ? 'w-60' : undefined}>
            <UnitPick item={{ ...head, units: shared }} value={cardUnit} onChange={setUnit} label={`Unit of ${head.code}`} />
          </div>
          {!shared.length && mayAddUnits && parent && <AddUnitLink item={parent} onSaved={onReload} />}
          {entered && <span className="text-muted-foreground text-xs">Every box and rate is in {entered.symbol}; the totals are in {unit}.</span>}
        </div>
      )}
      {/* Set widths (1 Dec 2026): each box as wide as a quantity, never stretched over the card. */}
      <div className="max-w-full overflow-x-auto">
        <table className="table-fixed text-sm" style={{ width: GRID_W.label + (across ? across.values.length * GRID_W.cell : GRID_W.single) + (noRates ? 0 : GRID_W.rate + GRID_W.value) }}>
          <colgroup>
            <col style={{ width: GRID_W.label }} />
            {across ? across.values.map((c) => <col key={c.id} style={{ width: GRID_W.cell }} />) : <col style={{ width: GRID_W.single }} />}
            {!noRates && (
              <>
                <col style={{ width: GRID_W.rate }} />
                <col style={{ width: GRID_W.value }} />
              </>
            )}
          </colgroup>
          <thead>
            <tr className="text-muted-foreground text-xs">
              <th className="px-2 py-1.5 text-left font-medium">{down.map((p) => p.name).join(' · ') || 'Variant'}</th>
              {across ? (
                across.values.map((c) => (
                  <th key={c.id} className="px-2 py-1.5 text-right font-medium">
                    {c.name}
                  </th>
                ))
              ) : (
                <th className="px-2 py-1.5 text-right font-medium">Quantity ({entered?.symbol ?? unit})</th>
              )}
              {!noRates && <th className="px-2 py-1.5 text-right font-medium">Rate per {entered?.symbol ?? (unit || 'unit')}</th>}
              {!noRates && <th className="px-2 py-1.5 text-right font-medium">Value</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const row = rowCells(r.key)
              const rowValue = row.reduce((n, { m }) => n + (m.lots[0] ? lotValue(m.lots[0]) : 0), 0)
              return (
                <tr key={r.key} className="border-border border-t align-top">
                  <td className="text-foreground truncate px-2 py-1.5 pt-3.5 font-medium" title={r.label}>
                    {r.label}
                  </td>
                  {across ? (
                    across.values.map((c) => {
                      const cell = cellOf(r.key, c.id)
                      return (
                        <td key={c.id} className="px-1.5 py-1.5" title={cell?.it.code}>
                          {/* A colour × size set picked cell by cell (2 Dec 2026) leaves gaps: a cell with no variant takes no quantity. */}
                          {cell ? (
                            qtyBox(cell.it, cell.m, `${r.label} ${c.name}: quantity`)
                          ) : (
                            <span className="text-muted-foreground block pt-2 text-center text-xs" title={`No variant in ${r.label} ${c.name}`} data-no-variant>
                              —
                            </span>
                          )}
                        </td>
                      )
                    })
                  ) : (
                    <td className="px-1.5 py-1.5">{row[0] ? qtyBox(row[0].it, row[0].m, `${r.label}: quantity`) : null}</td>
                  )}
                  {!noRates && <td className="px-1.5 py-1.5">{rateBox(r.key, `${r.label}: rate`)}</td>}
                  {!noRates && (
                    <td className="text-foreground px-2 py-1.5 pt-3.5 text-right font-semibold tabular-nums">{rowValue ? money(rowValue) : <span className="text-muted-foreground font-normal">—</span>}</td>
                  )}
                </tr>
              )
            })}
          </tbody>
          {across && (
            <tfoot>
              <tr className="border-border text-muted-foreground border-t text-xs">
                <td className="px-2 py-1.5">Total{entered ? ` (${unit})` : ''}</td>
                {across.values.map((c) => (
                  <td key={c.id} className="px-2 py-1.5 text-right tabular-nums">
                    {num(cells.filter(({ it }) => valueOf(it, across.id) === c.id).reduce((n, { it, m }) => n + stockOf(it, m), 0)) || '—'}
                  </td>
                ))}
                {!noRates && <td />}
                {!noRates && <td className="text-foreground px-2 py-1.5 text-right font-semibold tabular-nums">{money(value)}</td>}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </Block>
  )
}

/** A customer's material (value null) shows its quantity only: it is theirs, never valued by us. */
function BlockTotals({ pieces, value, unit = 'pcs' }: { pieces: number; value: number | null; unit?: string }) {
  if (!pieces) return <span className="text-muted-foreground text-xs">Nothing entered</span>
  return (
    <div className="flex items-baseline gap-3 text-right tabular-nums">
      <span>
        <span className="text-foreground text-base font-semibold">{num(pieces)}</span> <span className="text-muted-foreground text-xs">{unit}</span>
      </span>
      {value === null ? <span className="text-muted-foreground text-xs">Not valued</span> : <span className="text-foreground text-sm font-semibold">{money(value)}</span>}
    </div>
  )
}

/** A card's one line on how it is entered, above its table. */
function CardGuide({ children }: { children: ReactNode }) {
  return (
    <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
      <Info size={13} className="mt-px shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  )
}

/*
 * The raw-material tables' column widths, in px (1 Dec 2026). Beside a colour
 * column the others are narrower, so a tracked fabric's row — colour, lot,
 * bundle, quantity, unit, rate, value, packing — fits a 1440px screen.
 */
const LOT_W = {
  plain: { no: 36, variant: 0, lot: 140, bundle: 150, qty: 130, unit: 150, rate: 130, value: 120, pack: 160, remove: 40 },
  withVariant: { no: 32, variant: 170, lot: 115, bundle: 125, qty: 125, unit: 140, rate: 115, value: 105, pack: 135, remove: 36 },
  serials: 280,
  tags: 110,
  /** The Unit column when there is only the item's own to show, and the "Add a unit" link under it. */
  ownUnitOnly: 90,
}
/** A grid's: the colour down the side, a box for each size, its rate and value. */
const GRID_W = { label: 170, cell: 104, single: 140, rate: 130, value: 120 }

function Empty({ icon: Icon, title, text }: { icon: LucideIcon; title: string; text: string }) {
  return (
    <div className="border-border bg-card/40 flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-10 text-center">
      <span className="bg-primary/10 text-primary flex h-11 w-11 items-center justify-center rounded-full">
        <Icon size={20} />
      </span>
      <p className="text-foreground text-sm font-semibold">{title}</p>
      <p className="text-muted-foreground max-w-md text-sm">{text}</p>
    </div>
  )
}

/**
 * A lot's stickers when nothing is said, as the save makes them: one package
 * keeping a lot's own barcode, else the item's usual size suggested (to
 * check and change), else packaging pending — never sizes made up.
 */
export function usualPack(item: MaterialOption, lot: Pick<Lot, 'bundle'>): PackValue {
  const type = item.packType ?? 'OTHER'
  if (lot.bundle.trim()) return newPack(type, 'ONE')
  if (item.perPack) return { ...newPack(type, 'EACH'), each: String(item.perPack) }
  return newPack(type, 'LATER')
}

