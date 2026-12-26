'use client'

import { useCallback, useMemo, useState } from 'react'
import { FileSpreadsheet, IndianRupee, Route } from 'lucide-react'
import { StyleBarcodesDialog } from '@/components/masters/StyleBarcodesDialog'
import { ActiveBadge, MasterTable, type Column, type ExpandRows, type FilterDef } from '@/components/masters/MasterTable'
import { StyleColoursPanel } from '@/components/masters/StyleColoursPanel'
import { BRAND_LABEL, styleFormFields } from '@/components/masters/styleFormFields'
import { ImportStylesDialog } from '@/components/masters/ImportStylesDialog'
import { StyleColourCheck } from '@/components/masters/StyleColourCheck'
import { STYLE_STAGES, STYLE_STAGE_LABEL, type StyleStage } from '@ld-erp/shared'
import { can } from '@/lib/api'
import { cn, formatRupees } from '@/lib/utils'

interface Range {
  min: number
  max: number
}

/** What the list sends beside a style's own fields (lib/styleSummary on the server). */
interface StyleSummary {
  sizes: { first: string; last: string; count: number } | null
  bom: {
    id: string
    version: string
    status: string
    others: number
    coloursOn: number
    colours: number
    /** Left out for someone who may not see costs; null when not costed or priced yet. */
    cost?: Range | null
    price?: Range | null
  } | null
  routing: { code: string; applies: 'STYLE' | 'ASSIGNED' | 'CATEGORY' | 'ANY' } | null
  mrp: Range | null
}

interface Style {
  id: string
  code: string
  name: string
  season: string | null
  brandType: 'LD_COTTON_MILLS' | 'VHAGAR' | 'CUSTOM'
  brand?: { id: string; name: string } | null
  /** Which of our own brands its pieces are coded under; the Brand itself when that is ours. */
  inHouseBrand?: { id: string; name: string; code: string | null } | null
  category: string | null
  collarType: string | null
  sleeveType: string | null
  fit: string | null
  fabricType: string | null
  /** The fabric item it is made of (Raw Materials → Fabric), when one is linked. */
  fabricItemId?: string | null
  fabricItem?: { id: string; code: string; name: string } | null
  gsm: number | null
  sizeGroupId: string | null
  sizeGroup: { id: string; name: string } | null
  colors: string[]
  /** Set by sampling, never on this form: in sampling until the sample is handed over. */
  stage: StyleStage
  isActive: boolean
  summary?: StyleSummary
}

const none = <span className="text-muted-foreground">—</span>
const rupee = (n: number) => (Number.isInteger(n) ? `₹${n.toLocaleString('en-IN')}` : formatRupees(n))
const rangeText = (r: Range) => (r.min === r.max ? rupee(r.min) : `${rupee(r.min)}–${rupee(r.max)}`)
const FOLLOWS: Record<string, string> = {
  STYLE: 'its own routing',
  ASSIGNED: 'the routing chosen on the style',
  CATEGORY: "its garment type's routing",
  ANY: 'the routing for any style',
}
/** A cell's first line, and the small grey line under it — the purchase lists' two. */
const main = 'text-[13px] text-foreground leading-snug'
const under = 'text-muted-foreground text-[11px] leading-tight mt-0.5'

/*
 * The list's columns (23 Dec 2026, the owner: "structured, professional, elegant, clean, as our other models"),
 * laid out as the purchase lists are: the open button in a column of its own, then at most two lines a cell — the
 * fact, and a small grey line under it — and figures right-aligned in columns of their own. The style's full name
 * under its code, and its stage only when it is still in sampling; collar, sleeve and fit under the garment; the
 * fabric's code and GSM under it; the run's sizes; how many colours (each colour's own details are in the table that
 * opens under the row); the BOM and the routing; then cost and price (only for those who may see costs, as on the BOM
 * screens) and MRP.
 */
function styleColumns(seesCosts: boolean, toggleColours: (s: Style) => void): Column<Style>[] {
  return [
    {
      key: 'code',
      header: 'Style',
      sortable: true,
      render: (s) => (
        <div className="min-w-[7.5rem] max-w-[14rem]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-primary whitespace-nowrap font-mono text-[13px] font-semibold">{s.code}</span>
            {/* Its stage only when it is not the usual one: a style still in sampling, or switched off. */}
            {s.stage === 'DEVELOPMENT' && (
              <span className="badge-warning" title="Being sampled. Kept off orders, BOMs and production until its sample is handed over.">
                {STYLE_STAGE_LABEL[s.stage]}
              </span>
            )}
            {!s.isActive && <ActiveBadge isActive={false} />}
          </div>
          <div className="text-foreground/80 mt-0.5 text-[12px] leading-snug">{s.name}</div>
        </div>
      ),
    },
    {
      key: 'brandType',
      header: 'Brand',
      render: (s) => (
        <div className="min-w-[4.5rem] max-w-[8rem]">
          <div className={cn(main, s.brandType === 'VHAGAR' && 'vhagar-accent font-bold')}>{s.brand?.name ?? BRAND_LABEL[s.brandType] ?? s.brandType}</div>
          {/* A customer's style: the brand of ours its pieces are coded under, by the code they start with. */}
          {s.inHouseBrand && s.inHouseBrand.id !== s.brand?.id && (
            <div className={under} title={`In House Brand: ${s.inHouseBrand.name}`}>
              In-house: {s.inHouseBrand.code ?? s.inHouseBrand.name}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'category',
      header: 'Garment',
      render: (s) => {
        const detail = [s.season, s.collarType, s.sleeveType, s.fit].filter(Boolean)
        if (!s.category && !detail.length) return none
        return (
          <div className="min-w-[6rem] max-w-[11rem]">
            <div className={cn(main, 'font-medium')}>{s.category ?? '—'}</div>
            {detail.length > 0 && (
              <div className={under} title={s.season ? `Season ${s.season}` : undefined}>
                {detail.join(' · ')}
              </div>
            )}
          </div>
        )
      },
    },
    {
      key: 'fabric',
      header: 'Fabric',
      render: (s) => {
        const fabric = s.fabricItem?.name ?? s.fabricType
        const detail = [s.fabricItem?.code, s.gsm ? `${s.gsm} GSM` : null].filter(Boolean)
        if (!fabric && !detail.length) return none
        return (
          <div className="min-w-[6rem] max-w-[11rem]">
            <div className={main} title={!s.fabricItem && s.fabricType ? 'Typed — not linked to a fabric item' : undefined}>
              {fabric ?? '—'}
            </div>
            {detail.length > 0 && <div className={cn(under, 'whitespace-nowrap')}>{detail.join(' · ')}</div>}
          </div>
        )
      },
    },
    {
      key: 'sizeGroupId',
      header: 'Sizes',
      render: (s) => {
        if (!s.sizeGroup) return <span className="text-[13px] text-amber-600">No size run</span>
        const z = s.summary?.sizes
        // The sizes themselves; the run's name ("Men's Shirt (Collar)") is on hover and in the Size Run filter.
        return z ? (
          <div className="whitespace-nowrap" title={`Size run: ${s.sizeGroup.name}`}>
            <div className={cn(main, 'font-medium')}>{z.count === 1 ? z.first : `${z.first}–${z.last}`}</div>
            <div className={under}>{z.count === 1 ? '1 size' : `${z.count} sizes`}</div>
          </div>
        ) : (
          <span className="text-[13px] text-amber-600" title={`Size run: ${s.sizeGroup.name}`}>
            No sizes in the run
          </span>
        )
      },
    },
    {
      key: 'colors',
      header: 'Colours',
      render: (s) => {
        const count = (s.colors ?? []).filter((c) => c.trim()).length
        if (!count) return <span className="text-[13px] text-amber-600">No colours</span>
        const b = s.summary?.bom
        const missing = b ? b.colours - b.coloursOn : 0
        // Only the count (the owner): each colour is a row of the table that opens under the style.
        return (
          <div className="whitespace-nowrap">
            <button
              type="button"
              className="text-primary text-[13px] font-medium hover:underline"
              onClick={(e) => {
                e.stopPropagation()
                toggleColours(s)
              }}
              title="Show or hide the style's colours in a table under it"
            >
              {count} {count === 1 ? 'colour' : 'colours'}
            </button>
            {missing > 0 && <div className={cn(under, '!text-amber-600')}>{missing} not on BOM</div>}
          </div>
        )
      },
    },
    {
      key: 'bom',
      header: 'BOM',
      render: (s) => {
        const b = s.summary?.bom
        const r = s.summary?.routing
        return (
          <div className="whitespace-nowrap">
            <div className="flex items-center gap-1.5">
              {b ? (
                <span className={b.status === 'APPROVED' ? 'badge-success' : 'badge-warning'}>
                  v{b.version} {b.status === 'APPROVED' ? 'Approved' : 'Draft'}
                </span>
              ) : (
                <span className="badge-warning">No BOM</span>
              )}
              {b && b.others > 0 && (
                <span className="text-muted-foreground text-[11px]" title={`${b.others + 1} BOMs of this style are in use; the newest approved one is shown`}>
                  +{b.others}
                </span>
              )}
            </div>
            {r ? (
              <div className={cn(under, 'flex items-center gap-1')} title={`Routing: follows ${FOLLOWS[r.applies] ?? 'a routing'}`}>
                <Route size={11} className="shrink-0" aria-label="Routing" />
                <span className="font-mono">{r.code}</span>
              </div>
            ) : (
              <div className={cn(under, 'flex items-center gap-1 !text-amber-600')}>
                <Route size={11} className="shrink-0" aria-hidden />
                No routing
              </div>
            )}
          </div>
        )
      },
    },
    ...(seesCosts
      ? [
          {
            key: 'cost',
            header: 'Cost / pc',
            align: 'right' as const,
            render: (s: Style) => {
              const b = s.summary?.bom
              if (!b) return none
              return b.cost ? (
                <div className="whitespace-nowrap" title={b.cost.min !== b.cost.max ? 'Lowest to highest across its colours' : undefined}>
                  <div className={cn(main, 'tabular-nums')}>{rangeText(b.cost)}</div>
                  {b.cost.min !== b.cost.max && <div className={under}>by colour</div>}
                </div>
              ) : (
                <span className="text-muted-foreground text-[12px]">not costed</span>
              )
            },
          },
        ]
      : []),
    {
      key: 'price',
      // "MRP" is said on the line under the price, so the heading stays one word.
      header: seesCosts ? 'Price' : 'MRP',
      align: 'right',
      render: (s) => {
        const b = s.summary?.bom
        const mrp = s.summary?.mrp
        if (!seesCosts) return mrp ? <span className={cn(main, 'tabular-nums')}>{rangeText(mrp)}</span> : none
        return (
          <div className="whitespace-nowrap">
            <div className={cn(main, 'font-semibold tabular-nums')}>
              {b?.price ? rangeText(b.price) : <span className="text-muted-foreground text-[12px] font-normal">{b ? 'not priced' : '—'}</span>}
            </div>
            <div className={cn(under, 'tabular-nums')}>MRP {mrp ? rangeText(mrp) : 'not set'}</div>
          </div>
        )
      },
    },
  ]
}

/** Asks the list for each style's sizes, BOM, routing and prices, which only this page shows (not the style pickers). */
const WITH_SUMMARY = { summary: 'true' }

/*
 * A dropdown for each thing a style is picked out by. Garment, season,
 * fabric, fit and colour are typed on the style, so their choices are the
 * values in use; each counts what it would leave.
 */
const filterDefs: FilterDef[] = [
  // By the brand itself: Stich Code's styles apart from LD Cotton Mills'.
  {
    key: 'brandId',
    label: 'Brand',
    facet: 'brandId',
    optionsFrom: { resource: 'brands' },
  },
  {
    key: 'stage',
    label: 'Stage',
    facet: 'stage',
    options: STYLE_STAGES.map((value) => ({ value, label: STYLE_STAGE_LABEL[value] })),
  },
  { key: 'category', label: 'Garment', facet: 'category', valuesFromFacet: true, noneLabel: 'Not set' },
  { key: 'season', label: 'Season', facet: 'season', valuesFromFacet: true, noneLabel: 'Not set' },
  { key: 'fabricType', label: 'Fabric', facet: 'fabricType', valuesFromFacet: true, noneLabel: 'Not set' },
  { key: 'fit', label: 'Fit', facet: 'fit', valuesFromFacet: true, noneLabel: 'Not set' },
  {
    key: 'sizeGroupId',
    label: 'Size Run',
    facet: 'sizeGroupId',
    optionsFrom: { resource: 'size-groups' },
    noneLabel: 'No size run',
  },
  { key: 'colour', label: 'Colour', facet: 'colour', valuesFromFacet: true, noneLabel: 'No colours' },
]

export default function StylesPage() {
  const [importing, setImporting] = useState(false)
  // Bumped after an import, so the list and its filter counts reload.
  const [refreshKey, setRefreshKey] = useState(0)
  const [barcodesFor, setBarcodesFor] = useState<string | null>(null)
  // Bumped when a style is saved, so the colour check reads the styles again.
  const [checkKey, setCheckKey] = useState(0)
  const seesCosts = can('masters.costing', 'view')
  // The styles whose colour table is open under their row: the arrow and the colour count each open and close one.
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set())
  const toggleColours = useCallback((s: Style) => {
    setOpenIds((prev) => {
      const next = new Set(prev)
      if (next.has(s.id)) next.delete(s.id)
      else next.add(s.id)
      return next
    })
  }, [])
  const columns = useMemo(() => styleColumns(seesCosts, toggleColours), [seesCosts, toggleColours])
  const expand = useMemo<ExpandRows<Style>>(
    () => ({
      can: (s) => (s.colors ?? []).some((c) => c.trim()),
      isOpen: (s) => openIds.has(s.id),
      toggle: toggleColours,
      label: (s, open) => `${open ? 'Hide' : 'Show'} the colours of ${s.code}`,
      // Read again when its colours change on the form.
      render: (s) => <StyleColoursPanel key={`${s.id}|${s.colors.join('|')}`} styleId={s.id} />,
    }),
    [openIds, toggleColours],
  )

  // A style's MRP by size (23 Dec 2026), one press from its row: first among its actions.
  const barcodesButton = (s: Style) => (
    <button
      type="button"
      className="btn-ghost text-primary p-1.5"
      onClick={(e) => {
        e.stopPropagation()
        setBarcodesFor(s.id)
      }}
      title="MRP by size"
      aria-label={`MRP by size of ${s.code}`}
    >
      <IndianRupee size={15} />
    </button>
  )

  return (
    <>
      <MasterTable<Style>
        title="Styles & SKUs"
        entityName="Style"
        resource="styles"
        columns={columns}
        expand={expand}
        compact
        listOnlyFilters={WITH_SUMMARY}
        rowActions={barcodesButton}
        formFields={styleFormFields}
        formColumns={4}
        filterDefs={filterDefs}
        defaultSort="code"
        searchPlaceholder="Search style code, name, season, fabric..."
        emptyMessage="No styles yet. Add a style, then build its bill of materials."
        refreshKey={refreshKey}
        onChanged={() => setCheckKey((k) => k + 1)}
        // Style colours typed before they came from the Colours master: listed, changed only on a press.
        subHeader={<StyleColourCheck key={checkKey} onChanged={() => setRefreshKey((k) => k + 1)} />}
        actions={
          <button type="button" className="btn-secondary" onClick={() => setImporting(true)}>
            <FileSpreadsheet size={16} /> Import
          </button>
        }
      />
      {barcodesFor && <StyleBarcodesDialog styleId={barcodesFor} onClose={() => setBarcodesFor(null)} />}
      {importing && (
        <ImportStylesDialog
          onClose={() => setImporting(false)}
          onImported={() => {
            setRefreshKey((k) => k + 1)
            setCheckKey((k) => k + 1)
          }}
        />
      )}
    </>
  )
}
