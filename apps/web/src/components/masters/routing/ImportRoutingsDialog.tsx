'use client'

import { Route, Shirt } from 'lucide-react'
import { SheetImportDialog, type SheetImportConfig } from '../SheetImportDialog'

interface RoutingRow {
  row: number
  key: string
  code: string | null
  name: string
  appliesTo: string
  active: boolean
  steps: string[]
  status: 'NEW' | 'UPDATE' | 'SAME' | 'ERROR'
  existing: { code: string; name: string; version: number; locked: boolean } | null
  skipped: boolean
  problems: string[]
}
interface RoutingSummary {
  routings: number
  new: number
  update: number
  skipped: number
  problems: number
}

const STATUS = { NEW: 'New', UPDATE: 'Update?', SAME: 'No change', ERROR: '—' } as const

/** Routings with their steps from a spreadsheet: new ones made, ones already there changed only where Update is chosen. */
const routingsConfig: SheetImportConfig<RoutingRow, RoutingSummary> = {
  icon: Route,
  title: 'Import routings',
  subtitle: 'One row per step. Garment Type for a template (Shirt, Trouser… or Any style), Style Code for one style. Name and code are given by the system.',
  importPath: '/masters/routings/import',
  templatePath: (current) => (current ? '/masters/routings/export' : '/masters/routings/import-template'),
  templates: {
    blank: { title: 'Blank template', text: 'Garment Type, Style Code, process, line, contractor and the rest picked from lists, with how to fill it.' },
    current: { title: 'Export your routings', text: 'The routing in use for each garment type and style, a row per step. Change it and upload it back: each change is shown for you to Update or Skip.' },
  },
  columns: [
    {
      head: 'Routing',
      cell: (r) => (
        <>
          <div className="text-foreground font-medium">{r.name || '—'}</div>
          {r.code && <div className="font-mono text-[11px] text-teal-500">{r.code}</div>}
        </>
      ),
    },
    { head: 'For', width: 160, cell: (r) => <span className="text-xs">{r.appliesTo}{r.active ? '' : ' · not offered on new orders'}</span> },
    { head: 'Steps', cell: (r) => <span className="text-muted-foreground text-xs">{r.steps.join(' → ')}</span> },
    {
      head: 'What happens',
      width: 150,
      cell: (r) => (
        <span className="text-xs">
          {STATUS[r.status]}
          {r.existing && r.status === 'UPDATE' && <span className="text-muted-foreground block">{r.existing.code} is now version {r.existing.version}; its steps change</span>}
        </span>
      ),
    },
  ],
  chips: (s) => (
    <>
      <span className="badge-info">{s.routings} {s.routings === 1 ? 'routing' : 'routings'}</span>
      {s.new > 0 && <span className="badge-success">{s.new} new</span>}
      {s.update > 0 && <span className="badge-warning">{s.update} already there — choose Update or Skip</span>}
    </>
  ),
  toDo: (s) => [s.new ? `${s.new} new` : '', s.update ? `${s.update} to update or skip` : ''].filter(Boolean),
  created: (data) => {
    const d = data as { made: string[]; updated: string[]; skipped: string[] }
    return [...d.made.map((code) => ({ code, name: 'new' })), ...d.updated.map((code) => ({ code, name: 'updated' })), ...d.skipped.map((code) => ({ code, name: 'skipped' }))]
  },
  decide: (r) => (r.status === 'UPDATE' ? r.key : null),
}

interface StyleRow {
  row: number
  style: string
  from: string | null
  to: string | null
  status: 'NEW' | 'CHANGE' | 'CLEAR' | 'SAME' | 'ERROR'
  skipped: boolean
  problems: string[]
}
interface StyleSummary {
  rows: number
  new: number
  change: number
  skipped: number
  problems: number
}

/** Which style follows which shared routing, from a spreadsheet. A choice already made changes only where Update is chosen. */
const stylesConfig: SheetImportConfig<StyleRow, StyleSummary> = {
  icon: Shirt,
  title: 'Assign routings to styles from Excel',
  subtitle: 'Style Code and Routing Code. Empty Routing Code: the style follows its garment type’s routing.',
  importPath: '/masters/routings/style-import',
  templatePath: (current) => `/masters/routings/style-template?withCurrent=${current}`,
  templates: {
    blank: { title: 'Blank template', text: 'Dropdowns for your styles and the shared routings.' },
    current: { title: 'Export what each style follows', text: 'Every production style with the routing chosen for it and what it follows now. Change the Routing Code column and upload it back.' },
  },
  columns: [
    { head: 'Style', width: 140, cell: (r) => <span className="font-mono text-xs">{r.style}</span> },
    {
      head: 'Routing',
      cell: (r) => (
        <span className="text-xs">
          {r.from ?? 'Its garment type’s'} → <span className="font-semibold">{r.to ?? 'its garment type’s'}</span>
        </span>
      ),
    },
    {
      head: 'What happens',
      width: 150,
      cell: (r) => <span className="text-xs">{r.status === 'NEW' ? 'Chosen' : r.status === 'CHANGE' ? 'Change?' : r.status === 'CLEAR' ? 'Back to garment type?' : r.status === 'SAME' ? 'No change' : '—'}</span>,
    },
  ],
  chips: (s) => (
    <>
      <span className="badge-info">{s.rows} {s.rows === 1 ? 'style' : 'styles'}</span>
      {s.new > 0 && <span className="badge-success">{s.new} to choose</span>}
      {s.change > 0 && <span className="badge-warning">{s.change} already chosen — Update or Skip</span>}
    </>
  ),
  toDo: (s) => [s.new ? `${s.new} new` : '', s.change ? `${s.change} to update or skip` : ''].filter(Boolean),
  created: (data) => {
    const d = data as { changed: number; skipped: string[] }
    return [{ name: `${d.changed} updated` }, ...d.skipped.map((code) => ({ code, name: 'skipped' }))]
  },
  decide: (r) => (r.status === 'CHANGE' || r.status === 'CLEAR' ? r.style : null),
}

export function ImportRoutingsDialog({ kind, onClose, onImported }: { kind: 'routings' | 'styles'; onClose: () => void; onImported: () => void }) {
  return kind === 'routings' ? (
    <SheetImportDialog config={routingsConfig} onClose={onClose} onImported={onImported} />
  ) : (
    <SheetImportDialog config={stylesConfig} onClose={onClose} onImported={onImported} />
  )
}
