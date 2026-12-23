'use client'

import { useState } from 'react'
import { FileSpreadsheet, IndianRupee } from 'lucide-react'
import { StyleBarcodesDialog } from '@/components/masters/StyleBarcodesDialog'
import { ActiveBadge, MasterTable, type Column, type FilterDef } from '@/components/masters/MasterTable'
import { BRAND_LABEL, styleFormFields } from '@/components/masters/styleFormFields'
import { ImportStylesDialog } from '@/components/masters/ImportStylesDialog'
import { StyleColourCheck } from '@/components/masters/StyleColourCheck'
import { STYLE_STAGES, STYLE_STAGE_LABEL, type StyleStage } from '@ld-erp/shared'
import { cn } from '@/lib/utils'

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
}

/*
 * The list's columns, tidied (22 Dec 2026, the owner: "tables structured and readable"): the style's code and
 * name together, the code on one line; season under the garment type; GSM and construction under the fabric;
 * the colours by name; stage and status in one. All of it fits a laptop screen without scrolling sideways.
 */
const none = <span className="text-muted-foreground">—</span>
const baseColumns: Column<Style>[] = [
  {
    key: 'code',
    header: 'Style',
    sortable: true,
    render: (s) => (
      <div className="min-w-[10rem]">
        <div className="text-primary whitespace-nowrap font-mono text-[13px] font-semibold">{s.code}</div>
        <div className="text-foreground max-w-[11rem] truncate text-[13px]" title={s.name}>
          {s.name}
        </div>
      </div>
    ),
  },
  {
    key: 'brandType',
    header: 'Brand',
    render: (s) => (
      <div className="text-[13px]">
        <div className={cn('whitespace-nowrap', s.brandType === 'VHAGAR' && 'vhagar-accent font-bold')}>
          {s.brand?.name ?? BRAND_LABEL[s.brandType] ?? s.brandType}
        </div>
        {/* A customer's style: the brand of ours its pieces are coded under, by the code they start with. */}
        {s.inHouseBrand && s.inHouseBrand.id !== s.brand?.id && (
          <div className="text-muted-foreground" title={`In House Brand: ${s.inHouseBrand.name}`}>
            In-house: {s.inHouseBrand.code ?? s.inHouseBrand.name}
          </div>
        )}
      </div>
    ),
  },
  {
    key: 'category',
    header: 'Garment · Season',
    render: (s) =>
      s.category || s.season ? (
        <div className="text-[13px]">
          <div className="whitespace-nowrap font-medium">{s.category ?? '—'}</div>
          {s.season && <div className="text-muted-foreground whitespace-nowrap">{s.season}</div>}
        </div>
      ) : (
        none
      ),
  },
  {
    key: 'fabric',
    header: 'Fabric',
    render: (s) => {
      const fabric = s.fabricItem?.name ?? s.fabricType
      const detail = [s.gsm ? `${s.gsm} GSM` : null, s.collarType, s.sleeveType, s.fit].filter(Boolean)
      if (!fabric && !detail.length) return none
      return (
        <div className="max-w-[10rem] text-[13px]">
          <div className="truncate" title={s.fabricItem ? s.fabricItem.code : s.fabricType ? 'Typed — not linked to a fabric item' : undefined}>
            {fabric ?? '—'}
          </div>
          {detail.length > 0 && (
            <div className="text-muted-foreground truncate" title={detail.join(' · ')}>
              {detail.join(' · ')}
            </div>
          )}
        </div>
      )
    },
  },
  {
    key: 'colors',
    header: 'Sizes · Colours',
    render: (s) =>
      s.sizeGroup || s.colors?.length ? (
        <div className="max-w-[11rem] text-[13px]">
          <div className="truncate" title={s.sizeGroup?.name}>
            {s.sizeGroup?.name ?? <span className="text-muted-foreground">No size run</span>}
          </div>
          {s.colors?.length ? (
            <div className="text-muted-foreground truncate" title={s.colors.join(', ')}>
              {s.colors.length} · {s.colors.join(', ')}
            </div>
          ) : null}
        </div>
      ) : (
        none
      ),
  },
  {
    key: 'stage',
    header: 'Stage',
    render: (s) => (
      <div className="flex flex-wrap items-center gap-1">
        <span
          className={s.stage === 'DEVELOPMENT' ? 'badge-warning' : 'badge-success'}
          title={s.stage === 'DEVELOPMENT' ? 'Being sampled. Kept off orders, BOMs and production until its sample is handed over.' : undefined}
        >
          {STYLE_STAGE_LABEL[s.stage] ?? s.stage}
        </span>
        {!s.isActive && <ActiveBadge isActive={false} />}
      </div>
    ),
  },
]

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
        columns={baseColumns}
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
