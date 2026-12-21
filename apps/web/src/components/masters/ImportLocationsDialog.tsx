'use client'

import { Landmark, MapPin } from 'lucide-react'
import { SheetImportDialog, type SheetImportConfig } from './SheetImportDialog'

interface RowPlan {
  row: number
  name: string
  code: string | null
  action: 'new' | 'code' | 'existing' | 'twice' | 'none'
  skipped: boolean
  problems: string[]
}

interface Summary {
  rows: number
  added: number
  codes: number
  skipped: number
  problems: number
}

const count = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`

const WORDS = {
  STATE: { one: 'state', many: 'states', head: 'State', code: 'GST Code', codes: ['GST code', 'GST codes'] },
  CITY: { one: 'city', many: 'cities', head: 'City', code: 'PIN Code', codes: ['PIN code', 'PIN codes'] },
} as const

const ACTION: Record<RowPlan['action'], string> = {
  new: 'Added',
  code: 'Already listed: code filled in',
  existing: 'Already listed',
  twice: 'Earlier in the sheet',
  none: '—',
}

/**
 * Cities or States from a spreadsheet (owner, 21 Dec 2026: "give import
 * option to import all city states"). The States sheet comes filled with
 * every GST state and its code; the Cities one with every city already on a
 * party. New names only, and a missing code filled in; one already there is
 * otherwise left as it is.
 */
function configFor(list: 'CITY' | 'STATE'): SheetImportConfig<RowPlan, Summary> {
  const w = WORDS[list]
  return {
    icon: list === 'STATE' ? Landmark : MapPin,
    title: `Import ${w.many}`,
    subtitle:
      list === 'STATE'
        ? 'Every GST state and union territory in one go, with its own GST code, or your own sheet.'
        : 'Your cities with their PIN codes, picked on the supplier, customer and agent forms.',
    importPath: `/masters/dropdown-values/import?list=${list}`,
    templatePath: (current) => `/masters/dropdown-values/import-template?list=${list}&withCurrent=${current}`,
    templates:
      list === 'STATE'
        ? {
            current: {
              title: 'Every GST state and union territory',
              text: 'All of them with their GST codes, filled in. Upload it as it is to add every state the list is missing.',
            },
            blank: { title: 'Blank template', text: 'State and GST Code, nothing filled in: for a few of your own, or one outside India.' },
          }
        : {
            current: {
              title: 'Your cities, and every city on your parties',
              text: 'The cities already listed, and every city on a supplier, customer or agent with its PIN code. Add more at the bottom.',
            },
            blank: { title: 'Blank template', text: 'City and PIN Code, nothing filled in: paste in your own list.' },
          },
    columns: [
      { head: w.head, cell: (r) => <span className="text-foreground font-medium">{r.name || '—'}</span> },
      { head: w.code, width: 110, cell: (r) => <span className="font-mono text-xs">{r.code ?? '—'}</span> },
      { head: 'What happens', width: 220, cell: (r) => <span className="text-xs">{ACTION[r.action]}</span> },
    ],
    chips: (s) => (
      <>
        <span className="badge-success">{count(s.added, `new ${w.one}`, `new ${w.many}`)}</span>
        {s.codes > 0 && <span className="badge-info">{count(s.codes, `${w.codes[0]} filled in`, `${w.codes[1]} filled in`)}</span>}
      </>
    ),
    toDo: (s) =>
      [s.added ? count(s.added, `new ${w.one}`, `new ${w.many}`) : '', s.codes ? count(s.codes, w.codes[0], w.codes[1]) : ''].filter(Boolean),
    created: (data) =>
      (data as { created: Array<{ label: string; behavesAs: string | null }> }).created.map((v) => ({ code: v.behavesAs ?? undefined, name: v.label })),
  }
}

export function ImportLocationsDialog({ list, onClose, onImported }: { list: 'CITY' | 'STATE'; onClose: () => void; onImported: () => void }) {
  return <SheetImportDialog config={configFor(list)} onClose={onClose} onImported={onImported} />
}
