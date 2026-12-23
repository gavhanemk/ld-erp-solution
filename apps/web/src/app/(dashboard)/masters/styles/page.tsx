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
import { NO_SWATCH, swatchOf } from '@/lib/swatch'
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
/** Colours named in the row before "+N more", so a style in many colours keeps a row of a sensible height. */
const NAMED_COLOURS = 4

/*
 * The list's columns, laid out again (23 Dec 2026, the owner: the table must show what matters, as the other
 * masters' tables do). One fact to a column, nothing cut short: the style's full name under its code, and its stage
 * only when it is still in sampling (Production on every row said nothing); collar, sleeve and fit under the
 * garment, its season as a tag; the fabric's code and GSM under it; the run's sizes; every colour by name; the BOM,
 * how many colours it covers and the routing; then cost, price and MRP — cost and price only for those who may see
 * costs, as on the BOM screens. Each colour's own details are in the table that opens under the row.
 */
function styleColumns(seesCosts: boolean, openColours: (s: Style) => void): Column<Style>[] {
  return [
    {
      key: 'code',
      header: 'Style',
      sortable: true,
      render: (s) => (
        <div className="min-w-[8rem] max-w-[13rem]">
          <div className="text-primary whitespace-nowrap font-mono text-[13px] font-semibold">{s.code}</div>
          <div className="text-foreground break-words text-[13px] leading-snug">{s.name}</div>
          {/* Its stage only when it is not the usual one: a style still in sampling, or switched off. */}
          {(s.stage === 'DEVELOPMENT' || !s.isActive) && (
            <div className="mt-1 flex flex-wrap gap-1">
              {s.stage === 'DEVELOPMENT' && (
                <span className="badge-warning" title="Being sampled. Kept off orders, BOMs and production until its sample is handed over.">
                  {STYLE_STAGE_LABEL[s.stage]}
                </span>
              )}
              {!s.isActive && <ActiveBadge isActive={false} />}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'brandType',
      header: 'Brand',
      render: (s) => (
        <div className={cn('min-w-[5rem] max-w-[8rem] text-[13px] leading-snug', s.brandType === 'VHAGAR' && 'vhagar-accent font-bold')}>
          {s.brand?.name ?? BRAND_LABEL[s.brandType] ?? s.brandType}
        </div>
      ),
    },
    {
      key: 'category',
      header: 'Garment',
      render: (s) => {
        const make = [s.collarType, s.sleeveType, s.fit].filter(Boolean)
        if (!s.category && !s.season && !make.length) return none
        return (
          <div className="min-w-[6.5rem] max-w-[12rem] text-[13px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium">{s.category ?? '—'}</span>
              {s.season && (
                <span className="badge-neutral whitespace-nowrap" title="Season">
                  {s.season}
                </span>
              )}
            </div>
            {make.length > 0 && <div className="text-muted-foreground leading-snug">{make.join(' · ')}</div>}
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
          <div className="min-w-[6.5rem] max-w-[12rem] text-[13px]">
            <div className="break-words leading-snug" title={!s.fabricItem && s.fabricType ? 'Typed — not linked to a fabric item' : undefined}>
              {fabric ?? '—'}
            </div>
            {detail.length > 0 && <div className="text-muted-foreground whitespace-nowrap">{detail.join(' · ')}</div>}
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
          <div className="whitespace-nowrap text-[13px]" title={`Size run: ${s.sizeGroup.name}`}>
            <div className="font-medium">{z.count === 1 ? z.first : `${z.first}–${z.last}`}</div>
            <div className="text-muted-foreground">{z.count === 1 ? '1 size' : `${z.count} sizes`}</div>
          </div>
        ) : (
          <div className="text-[13px] text-amber-600" title={`Size run: ${s.sizeGroup.name}`}>
            No sizes in the run
          </div>
        )
      },
    },
    {
      key: 'colors',
      header: 'Colours',
      render: (s) => {
        const colours = (s.colors ?? []).filter((c) => c.trim())
        if (!colours.length) return <span className="text-[13px] text-amber-600">No colours</span>
        // A few by name; the rest — fifty or more on some styles — in the colour table under the row.
        const shown = colours.length > NAMED_COLOURS ? colours.slice(0, NAMED_COLOURS - 1) : colours
        const more = colours.length - shown.length
        return (
          <div className="min-w-[6.5rem] max-w-[11rem] text-[13px] leading-snug">
            {more > 0 && <div className="text-muted-foreground">{colours.length} colours</div>}
            <div className="flex flex-wrap gap-x-2.5 gap-y-0.5">
              {shown.map((c) => (
                <span key={c} className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span className="border-border h-2.5 w-2.5 shrink-0 rounded-full border" style={{ background: swatchOf(c) ?? NO_SWATCH }} aria-hidden />
                  {c}
                </span>
              ))}
              {more > 0 && (
                <button
                  type="button"
                  className="text-primary whitespace-nowrap hover:underline"
                  onClick={(e) => {
                    e.stopPropagation()
                    openColours(s)
                  }}
                  title="Show every colour in a table under the style"
                >
                  +{more} more
                </button>
              )}
            </div>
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
          <div className="min-w-[9rem] space-y-0.5 text-[13px]">
            {b ? (
              <span className={b.status === 'APPROVED' ? 'badge-success' : 'badge-warning'}>
                v{b.version} {b.status === 'APPROVED' ? 'Approved' : 'Draft'}
              </span>
            ) : (
              <span className="badge-warning">No BOM</span>
            )}
            {b && b.colours > 0 && (
              <div
                className={cn('whitespace-nowrap', b.coloursOn < b.colours ? 'text-amber-600' : 'text-muted-foreground')}
                title={b.others > 0 ? `${b.others + 1} BOMs of this style are in use; the newest is shown` : undefined}
              >
                {b.coloursOn === b.colours ? (b.colours === 1 ? 'Its colour' : `All ${b.colours} colours`) : `${b.coloursOn} of ${b.colours} colours`}
                {b.others > 0 && ` · ${b.others + 1} BOMs`}
              </div>
            )}
            {r ? (
              <div className="text-muted-foreground flex items-center gap-1 whitespace-nowrap" title={`Routing: follows ${FOLLOWS[r.applies] ?? 'a routing'}`}>
                <Route size={13} className="shrink-0" aria-label="Routing" />
                <span className="text-foreground font-mono text-[12px]">{r.code}</span>
              </div>
            ) : (
              <div className="flex items-center gap-1 text-amber-600">
                <Route size={13} className="shrink-0" aria-hidden />
                No routing
              </div>
            )}
          </div>
        )
      },
    },
    {
      key: 'price',
      header: 'Price',
      render: (s) => {
        const b = s.summary?.bom
        const mrp = s.summary?.mrp
        const line = (label: string, value: string | null, missing: string) => (
          <div className="whitespace-nowrap">
            <span className="text-muted-foreground">{label} </span>
            {value ? <span className="tabular-nums">{value}</span> : <span className="text-muted-foreground">{missing}</span>}
          </div>
        )
        return (
          <div className="min-w-[8rem] text-[13px]">
            {seesCosts && line('Cost', b?.cost ? rangeText(b.cost) : null, b ? 'not costed' : '—')}
            {seesCosts && line('Price', b?.price ? rangeText(b.price) : null, b ? 'not priced' : '—')}
            {line('MRP', mrp ? rangeText(mrp) : null, 'not set')}
          </div>
        )
      },
    },
  ]
}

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
  // The styles whose colour table is open under their row: the arrow opens and closes one, "+N more" opens it.
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set())
  const setOpen = useCallback((s: Style, open: boolean) => {
    setOpenIds((prev) => {
      if (prev.has(s.id) === open) return prev
      const next = new Set(prev)
      if (open) next.add(s.id)
      else next.delete(s.id)
      return next
    })
  }, [])
  const columns = useMemo(() => styleColumns(seesCosts, (s) => setOpen(s, true)), [seesCosts, setOpen])
  const expand = useMemo<ExpandRows<Style>>(
    () => ({
      can: (s) => (s.colors ?? []).some((c) => c.trim()),
      isOpen: (s) => openIds.has(s.id),
      toggle: (s) => setOpen(s, !openIds.has(s.id)),
      label: (s, open) => `${open ? 'Hide' : 'Show'} the colours of ${s.code}`,
      // Read again when its colours change on the form.
      render: (s) => <StyleColoursPanel key={`${s.id}|${s.colors.join('|')}`} styleId={s.id} />,
    }),
    [openIds, setOpen],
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
