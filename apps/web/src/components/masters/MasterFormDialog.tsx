'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  X,
  Loader2,
  AlertCircle,
  AlertTriangle,
  Save,
  Boxes,
  Building2,
  CreditCard,
  Database,
  Factory,
  FileText,
  FolderTree,
  Gauge,
  Handshake,
  IndianRupee,
  Landmark,
  Layers,
  MapPin,
  Package,
  Palette,
  Percent,
  Phone,
  Receipt,
  Route,
  Ruler,
  Scale,
  Shirt,
  Tag,
  Truck,
  Users,
  Warehouse,
  type LucideIcon,
  Check,
} from 'lucide-react'
import { ApiError, can, masterResource, type Paginated, type Single } from '@/lib/api'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { NO_AUTOFILL } from '@/lib/autofill'
import { looksLikeSameName } from '@ld-erp/shared'
import { DuplicateConfirmDialog, type DuplicateMatch } from '@/components/masters/DuplicateConfirmDialog'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { SuggestInput } from '@/components/ui/SuggestInput'
import { StepInput } from '@/components/ui/StepInput'
import { chipChoices } from './chipChoices'

/** The tile in the form's title bar, by master. */
const RESOURCE_ICONS: Record<string, LucideIcon> = {
  items: Package,
  'item-categories': FolderTree,
  styles: Shirt,
  'size-groups': Ruler,
  sizes: Ruler,
  customers: Users,
  suppliers: Truck,
  brokers: Handshake,
  workstations: Factory,
  charges: Receipt,
  'charge-types': Receipt,
  warehouses: Warehouse,
  'bank-accounts': Landmark,
  routings: Route,
  departments: Building2,
  brands: Tag,
  uoms: Scale,
  parameters: Layers,
  'parameter-values': Palette,
}

/** Each panel's icon, by the section name the screens already give their fields. */
const SECTION_ICONS: Record<string, LucideIcon> = {
  Identity: Tag,
  Contact: Phone,
  Address: MapPin,
  'Bank Details': Landmark,
  Tax: Receipt,
  Costing: IndianRupee,
  'Stock Control': Boxes,
  'Payment Terms': CreditCard,
  Terms: FileText,
  Commission: Percent,
  Construction: Layers,
  'Size & Colour': Palette,
  'Colours & sizes': Palette,
  Capacity: Gauge,
  'Costing & Stock': IndianRupee,
  Other: FileText,
  'Identity & Contact': Tag,
  'Credit, Bank & Notes': CreditCard,
  'Address & Terms': MapPin,
  'Bank, MSME & Notes': Landmark,
  'Commission & Notes': Percent,
  'Workstation': Tag,
  Style: Tag,
  Routing: Route,
}

/** Fields per row by screen width. Written out whole so Tailwind keeps them. */
const GRID = {
  3: 'md:grid-cols-2 xl:grid-cols-3',
  4: 'sm:grid-cols-2 lg:grid-cols-4',
} as const

/** How far a wide field reaches, for each grid. */
const SPAN = {
  3: { 1: '', 2: 'md:col-span-2', 3: 'col-span-full' },
  4: { 1: '', 2: 'sm:col-span-2', 3: 'sm:col-span-2 lg:col-span-3' },
} as const

export type FieldType = 'text' | 'number' | 'textarea' | 'select' | 'checkbox' | 'date' | 'tags' | 'readout' | 'chips' | 'custom'

export interface FormField {
  name: string
  label: string
  type?: FieldType
  required?: boolean
  placeholder?: string
  options?: { value: string; label: string }[]
  /**
   * Populates a select from a master endpoint instead of a fixed list, for
   * foreign keys like an item's category or unit of measure.
   */
  optionsFrom?: {
    /** Master endpoint segment, e.g. 'item-categories'. */
    resource: string
    /** Record field used as the option value. Defaults to 'id'. */
    valueKey?: string
    /** Record field shown to the user. Defaults to 'name'. */
    labelKey?: string
    /**
     * Keeps only the rows this returns true for, given what is on the form
     * now. How a sub-category list shows only the chosen category's children.
     */
    filter?: (row: Record<string, unknown>, values: Record<string, unknown>) => boolean
    /** More of the query the list is read with: `{ list: 'COLLAR_TYPE' }` for one Dropdown List. */
    params?: Record<string, string>
    /**
     * A saved value its list does not have (typed before the list existed) is
     * still shown as the current choice, marked with `label`, with `help` under
     * it, and kept on save unless another is picked. A value the list has in
     * other capitals or spacing is shown, and saved, as the list spells it.
     */
    unlisted?: { label: string; help: (value: string) => string }
  }
  /**
   * Offers "Add new …" in an optionsFrom select, for a choice that is not in
   * the list yet: a unit nobody has needed before. It opens that master's own
   * form over this one, saves it to the master, and picks it here, so it is
   * in the list from then on. A suggestFrom box offers it the same way: an
   * item's HSN code added to the HSN master from the item form.
   */
  createFrom?: {
    /** The master's form, the same one its own page uses. */
    fields: FormField[]
    /** Its name in the form's title: "Unit of measure". */
    title: string
    /** What a new one is called in the list: "unit". */
    noun: string
    /**
     * Which field of the new form takes what was typed in the search, or how
     * to choose it from what was typed. Defaults to 'name'.
     */
    typedInto?: string | ((typed: string) => string)
  }
  /**
   * Populates a select from a property on whatever record another field on
   * this same form currently points at — a colour picker showing exactly the
   * colours the chosen style offers, not a fixed master resource.
   */
  optionsFromField?: {
    /** Name of the field on this form holding the related record's id. */
    field: string
    /** Master endpoint segment that field's id belongs to, e.g. 'styles'. */
    resource: string
    /** Array property on that record to turn into options, e.g. 'colors'. */
    arrayKey: string
  }
  /**
   * Only rendered, and only required, while this returns true for the
   * form's current values — a colour field with nothing to choose from until
   * a style is picked. `rows` holds the records loaded for the form's
   * dropdowns, by field name — a fabric's Design No. shows when the category
   * picked is a Fabric one.
   */
  showIf?: (values: Record<string, unknown>, rows: Record<string, Record<string, unknown>[]>) => boolean
  /**
   * A field hidden by `showIf` is sent as null, to clear it. While this says
   * so, it is only out of sight and its value is sent as it is: an old fabric's
   * typed colour, shown read-only beside its colours instead, is never cleared
   * by a box the person could not see.
   */
  sendWhenHidden?: (values: Record<string, unknown>, rows: Record<string, Record<string, unknown>[]>) => boolean
  /** Shown in place of "Select..." when a filtered list has nothing in it. */
  emptyLabel?: string
  /** Likewise, worked out from the form: "Pick the Category first" until the list can be filtered. */
  emptyLabelFor?: (values: Record<string, unknown>) => string | undefined
  /** What the empty choice of a select says, in place of "Select...": "None — this is a main category". */
  noneLabel?: string
  /** Value to open an edit with, when it is not simply the record's own field. */
  initial?: (record: Record<string, unknown>) => unknown
  /** A tick-box that starts ticked on a new record, like Active. */
  checkedForNew?: boolean
  /** What a select starts on for a new record — the choice the server would make if left. */
  valueForNew?: string
  /**
   * Saved under another name. Two boxes may share one: Category and Sub
   * Category both save `categoryId`, and a sub-category, when chosen, wins
   * because it comes later.
   */
  sendAs?: string
  /**
   * For a 'custom' field whose value is several things: the keys it is sent
   * as (an item's colour × size matrix: the new cells, and the variants to
   * switch off or on). Hidden, it is sent as null under its own name.
   */
  sendMany?: (value: unknown) => Record<string, unknown>
  /** Fields emptied when this one changes, as a sub-category is when its category does. */
  resets?: string[]
  /**
   * Empties `resets` only when this says so, given the values before and after:
   * an item's category is cleared when its type moves to another tab, not when
   * a raw material becomes a trim.
   */
  resetsWhen?: (before: Record<string, unknown>, after: Record<string, unknown>) => boolean
  /**
   * Fills another field from the row picked here: a sub-category fills the
   * item's department with its own. Only over a value it filled itself, or
   * an empty one, so a department chosen by hand is never overwritten.
   */
  fills?: { field: string; from: (row: Record<string, unknown>) => unknown }
  /** Height of a textarea, in lines. */
  rows?: number
  /**
   * Sends an emptied box as null rather than leaving it out, so clearing an
   * optional link on an edit actually clears it.
   */
  nullWhenEmpty?: boolean
  /**
   * Limits on a number box, the same as the server's. A number box starts at
   * nought: a negative GST rate, stock level or credit limit means nothing,
   * so the minus sign is not taken at all unless `allowNegative` is set (an
   * opening balance, which can be overdrawn).
   */
  min?: number
  max?: number
  allowNegative?: boolean
  /**
   * Must be filled on this form, though the API allows it empty. True, or
   * 'ifOptions' for a list that is only asked for when it has something in
   * it: a sub-category, when the category chosen has any.
   *
   * On the form rather than in the API because other screens create the
   * same record more briefly (a purchase order's quick "new item" has no
   * department), and they must keep working.
   */
  mustFill?: boolean | 'ifOptions'
  /**
   * The label as it should read for what is on the form now: "Category name"
   * for a main category, "Sub-category name" once a parent is picked.
   */
  labelFor?: (values: Record<string, unknown>) => string
  /** The hint under the box, worded for what is on the form now. Wins over `help`. */
  helpFor?: (values: Record<string, unknown>) => string | null
  /**
   * For a 'readout': what to show, from the form and the record being edited.
   * Shown in a box like the others, never sent: the sub-categories under a
   * category, which are changed on their own records.
   */
  readout?: (values: Record<string, unknown>, record: Record<string, unknown> | null) => React.ReactNode
  /**
   * For a 'custom' field: its own box, given the form, its value and a way to
   * change it — an item's colours and sizes, which depend on the category
   * picked. Takes the whole row; its value is sent as it is, when it has one.
   */
  render?: (p: {
    values: Record<string, unknown>
    value: unknown
    onChange: (v: unknown) => void
    record: Record<string, unknown> | null
    /** Opens a record already made in this form instead, where the list allows it (a style's item, 8 Dec 2026). */
    openExisting?: (row: Record<string, unknown>) => void
  }) => React.ReactNode
  /** Short hint rendered under the input. */
  help?: string
  /**
   * A hint worked out from what is typed, shown in place of `help` once it
   * returns something: a GST rate showing how it splits as it is entered.
   */
  liveHelp?: (value: unknown) => string | null
  /**
   * Suggestions for a text box from a master list, offered as the person
   * types but never forced: an item's HSN code suggested from the HSN master,
   * while a code not listed there yet can still be typed.
   */
  suggestFrom?: {
    resource: string
    valueKey: string
    label: (row: Record<string, unknown>) => string
    /** Said under the box when what is typed is not in the list: what follows from that, and where to add it. */
    notListed?: (typed: string) => string
  }
  /**
   * Warns when what is typed here is close enough to another record's own
   * value that the two are probably one thing entered twice — a raw material
   * added under two spellings of the same name. Candidates are read once per
   * change of what `paramsFrom` returns, the same as `suggestFrom`'s list, not
   * on every keystroke; `looksLikeSameName` then compares them against what
   * is typed as it changes. Never blocks Save: it only says what it found, so
   * a name that is genuinely new, however close, still goes through.
   */
  duplicateCheck?: {
    /** Master endpoint the candidates are read from. */
    resource: string
    /**
     * The query candidates are read with, from this form's current values —
     * an item's category and type, say, so only items filed the same way are
     * compared. Null while there is not enough on the form yet to scope by.
     */
    paramsFrom: (values: Record<string, unknown>) => Record<string, string> | null
    /**
     * The field that ties a record to its parent (an item variant's
     * `parentItemId`). A record of the same family as the one being edited —
     * its own variants, its parent, a sibling — is never its duplicate
     * (1 Dec 2026: editing FAB-003 warned about FAB-003/NV and FAB-003/WH).
     */
    familyKey?: string
    /**
     * Words a look-alike's name is also compared without (an item's colours, 21 Dec 2026): "Cotton Poplin
     * 40s Lavender" is Cotton Poplin 40s in Lavender, the same thing once `sameDetails` agrees. Read once
     * per opening.
     */
    ignoreWordsFrom?: () => Promise<string[]>
    /** For a name the same but for those words: the other details that must match too. */
    sameDetails?: (row: Record<string, unknown>, values: Record<string, unknown>) => boolean
    /** The colour the form is for when its name does not say (its Colour box): offered on the look-alike. */
    colourFrom?: (values: Record<string, unknown>) => string
    /**
     * Ask on Save, with details, when a look-alike is found (1 Dec 2026):
     * open the existing one, save anyway, or go back. `compare` lines show the
     * existing record's value, and the form's where they differ (`typed` is
     * the form field read for it). `extra` is read when the window opens.
     */
    confirm?: {
      code?: (row: Record<string, unknown>) => string | null
      compare: Array<{ label: string; existing: (row: Record<string, unknown>) => string; typed?: string; number?: boolean; raw?: boolean }>
      extra?: (row: Record<string, unknown>) => Promise<string | null>
      /** Whether the server would refuse this as the same record — then it is not offered "save anyway". */
      identical?: (row: Record<string, unknown>, values: Record<string, unknown>) => boolean
    }
  }
  /** Forces capitals as you type — GSTIN, PAN, IFSC and codes are never lower case. */
  uppercase?: boolean
  /**
   * Fills another field from this one. Used so typing a GSTIN sets the state
   * code, which is what actually decides the tax on every document.
   */
  derives?: { field: string; from: (value: string) => string | null }
  /**
   * Filled in by the server, not by the person.
   *
   * A master code is a handle, not information — nobody decides a customer
   * should be CUS-017 rather than CUS-018. Asking for one on a form is asking
   * somebody to do the computer's job, and it is how a register ends up with
   * CUST-1, Cust001 and C-1 all meaning different firms.
   *
   * So the field is not shown when adding. It is shown, greyed out, when
   * editing — because by then it is on documents and people quote it.
   */
  generated?: boolean
  /** How many grid columns this field takes. */
  span?: 1 | 2 | 3
  /**
   * The width worked out from what is filled in, in place of `span` (8 Dec
   * 2026: an item's Description sits beside Unit and HSN for a raw material,
   * and takes the whole row when a finished good's Style and Colour fill it).
   */
  spanIf?: (values: Record<string, unknown>, rows: Record<string, Record<string, unknown>[]>) => 1 | 2 | 3 | undefined
  /** Grouping heading this field sits under. */
  section?: string
}

interface MasterFormDialogProps<T> {
  open: boolean
  onClose: () => void
  /**
   * Called after a successful save so the list can refresh, with the server's
   * notice when the save reached other records (a rename on styles).
   */
  onSaved: (notice?: string) => void
  resource: string
  fields: FormField[]
  /** Present when editing; absent when creating. */
  record?: T | null
  title: string
  /**
   * Fields per row on a wide screen. Four suits a master of many short
   * fields, like an item, and keeps the whole form on one screen.
   */
  columns?: 3 | 4
  /** A wider card, for a master with many fields to set four across. */
  wide?: boolean
  /** Values a new record starts with: the name typed into a search that found nothing. */
  initialValues?: Record<string, unknown>
  /** The record just created, for a form that opened this one to pick it straight away. */
  onCreated?: (row: T) => void
  /** Opened from inside another dialog, so it has to sit above that one. */
  stacked?: boolean
  /**
   * The purchase windows' look (22 Dec 2026, the owner, of the contractor form over Issue to cutting
   * contractor): white boxes with a clear edge, round panel icons, the save once, at the foot. Off by default.
   */
  sheet?: boolean
  /** Opens an existing record in this form instead — "View / edit" on a look-alike found on Save. */
  onOpenExisting?: (row: Record<string, unknown>) => void
  /**
   * Puts a look-alike to use in place of this new record (22 Dec 2026: the BOM line it was opened for takes the
   * existing item): "Use FAB-COT-002" beside it, under the name and on Save. Absent, "Open" opens it here.
   */
  onUseExisting?: (row: Record<string, unknown>) => void
  /**
   * Adds the colour to a look-alike found on Save, in place of this new record (21 Dec 2026): "Add Lavender to
   * FAB-005" opens that item's Variants window. Absent where that cannot be done.
   */
  onAddColour?: (row: Record<string, unknown>, colour: string) => void
  /**
   * Saves through another door: the same form on another screen (a sample's
   * style, 14 Dec 2026) whose save does more than the master's. In place of
   * the resource's own create and update.
   */
  save?: (payload: Record<string, unknown>) => Promise<{ notice?: string; keepOpen?: boolean } | void>
  /** That screen's words for the window and its button ("Create development style"). */
  heading?: string
  subheading?: string
  submitLabel?: string
}

export function MasterFormDialog<T extends { id: string }>({
  open,
  onClose,
  onSaved,
  resource,
  fields,
  record,
  title,
  columns = 3,
  wide = false,
  initialValues,
  onCreated,
  stacked = false,
  sheet = false,
  onOpenExisting,
  onUseExisting,
  onAddColour,
  save,
  heading: headingText,
  subheading,
  submitLabel,
}: MasterFormDialogProps<T>) {
  const isEdit = Boolean(record)
  const client = useMemo(() => masterResource<T>(resource), [resource])

  const [values, setValues] = useState<Record<string, unknown>>({})
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // Set before the request, read before any render: a second Save while the first is on its way
  // (a double click, Ctrl+S pressed twice) is let go, so one record is made, never two.
  const inFlight = useRef(false)
  // Look-alikes found on Save, waiting for the person's answer; and "save anyway", once given.
  const [dupAsk, setDupAsk] = useState<DuplicateMatch[] | null>(null)
  const dupAccepted = useRef(false)
  // "Create new anyway" pressed under a name box (22 Dec 2026): the name it was pressed for, box by box. Not
  // warned again, nor asked on Save, while that name stays as it is.
  const [dupKept, setDupKept] = useState<Record<string, string>>({})
  const keptFor = (f: FormField) => dupKept[f.name] !== undefined && dupKept[f.name] === String(values[f.name] ?? '').trim()
  const bodyRef = useRef<HTMLDivElement>(null)
  // What `fills` last put in each field, to tell it from a person's choice.
  const filledBy = useRef<Record<string, unknown>>({})
  // Ids of this form's own, so a second form opened over it (see createFrom)
  // has a Save button and labels that point at its own boxes, not these.
  const uid = useId()
  // The select whose "Add new" opened a form over this one, and what was typed.
  const [adding, setAdding] = useState<{ field: FormField; typed: string } | null>(null)

  // Reset whenever the dialog opens, so a previous record's values and errors
  // never leak into the next one.
  useEffect(() => {
    if (!open) return

    const seed: Record<string, unknown> = {}
    for (const f of fields) {
      const existing = record
        ? f.initial
          ? f.initial(record as Record<string, unknown>)
          : (record as Record<string, unknown>)[f.name]
        : undefined
      if (existing !== undefined && existing !== null) {
        seed[f.name] = f.type === 'tags' && Array.isArray(existing) ? existing.join(', ') : existing
      } else if (f.type === 'chips') {
        // Any number of fixed choices: none picked yet.
        seed[f.name] = []
      } else if (f.type === 'checkbox') {
        // A new record is added to be used. Starting "Active" unticked saved
        // every new item, customer and supplier as inactive, so it vanished
        // from the list and never appeared in a single dropdown.
        seed[f.name] = !record && (f.name === 'isActive' || Boolean(f.checkedForNew))
      } else if (!record && f.valueForNew !== undefined) {
        seed[f.name] = f.valueForNew
      } else {
        seed[f.name] = ''
      }
      if (!record && initialValues?.[f.name] != null && initialValues[f.name] !== '') {
        seed[f.name] = initialValues[f.name]
      }
    }
    setValues(seed)
    setFieldErrors({})
    setFormError(null)
    setAdding(null)
    filledBy.current = {}
    // initialValues is read once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, record, fields])

  // The cursor starts in the first box, so a clerk can type straight away.
  useEffect(() => {
    if (!open) return
    const first = bodyRef.current?.querySelector<HTMLElement>(
      'input:not([disabled]):not([type=checkbox]), select, textarea',
    )
    first?.focus()
  }, [open])

  // Foreign-key selects load their choices from the API the first time the
  // dialog opens, keyed by field name.
  // The rows themselves, not ready-made options, so a list that depends on
  // another field can be filtered again each time that field changes.
  const [remoteRows, setRemoteRows] = useState<Record<string, Record<string, unknown>[]>>({})
  // Options drawn from a record another field points at (see optionsFromField),
  // ready-made: they come from an array on one record, not from a list of rows.
  const [fieldOptions, setFieldOptions] = useState<Record<string, { value: string; label: string }[]>>({})

  // A value the form opened with (a record's, or one given to start from) fills
  // what it fills — as picking it would — once its list is in: an item opened
  // under Finished Goods knows it is a finished good. Only an empty target.
  useEffect(() => {
    if (!open) return
    setValues((v) => {
      let next: Record<string, unknown> | null = null
      for (const f of fields) {
        if (!f.fills || !f.optionsFrom) continue
        const picked = v[f.name]
        const target = f.fills.field
        if (typeof picked !== 'string' || !picked || (v[target] !== '' && v[target] != null)) continue
        const { valueKey = 'id' } = f.optionsFrom
        const row = remoteRows[f.name]?.find((r) => String(r[valueKey]) === picked)
        const value = row ? f.fills.from(row) : undefined
        if (value == null || value === '') continue
        next = { ...(next ?? v), [target]: value }
        filledBy.current[target] = value
      }
      return next ?? v
    })
  }, [open, remoteRows, fields])

  // A saved word its list spells otherwise ("shirt", "Slim  fit") is shown,
  // and saved, as the list spells it (see optionsFrom.unlisted).
  useEffect(() => {
    if (!open) return
    const loose = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
    setValues((v) => {
      let next: Record<string, unknown> | null = null
      for (const f of fields) {
        if (!f.optionsFrom?.unlisted) continue
        const current = v[f.name]
        const rows = remoteRows[f.name]
        if (typeof current !== 'string' || !current || !rows) continue
        const { valueKey = 'id' } = f.optionsFrom
        if (rows.some((r) => String(r[valueKey]) === current)) continue
        const hit = rows.find((r) => loose(r[valueKey]) === loose(current))
        if (hit) next = { ...(next ?? v), [f.name]: String(hit[valueKey]) }
      }
      return next ?? v
    })
  }, [open, remoteRows, fields])

  useEffect(() => {
    if (!open) return

    const remoteFields = fields.filter((f) => f.optionsFrom || f.suggestFrom)
    if (remoteFields.length === 0) return

    let cancelled = false

    void Promise.all(
      remoteFields.map(async (f) => {
        try {
          const res = (await masterResource<Record<string, unknown>>(
            (f.optionsFrom ?? f.suggestFrom)!.resource,
          ).list({
            limit: 200,
            active: true,
            ...(f.optionsFrom?.params ?? {}),
          })) as Paginated<Record<string, unknown>>
          return [f.name, res.data] as const
        } catch {
          // A failed lookup leaves the select empty rather than breaking the
          // whole form; the required-field error still guides the user.
          return [f.name, []] as const
        }
      }),
    ).then((entries) => {
      if (!cancelled) setRemoteRows(Object.fromEntries(entries))
    })

    return () => {
      cancelled = true
    }
  }, [open, fields])

  // A field can also draw its options from a property on whatever record
  // another field currently points at — Colour showing exactly the list the
  // picked Style offers, not every colour in the database. watchedKey is a
  // stable string (not the field values directly) so the effect's own
  // dependency array stays a fixed length across renders.
  const watchedKey = fields
    .filter((f) => f.optionsFromField)
    .map((f) => String(values[f.optionsFromField!.field] ?? ''))
    .join('|')

  useEffect(() => {
    if (!open) return

    const dependentFields = fields.filter((f) => f.optionsFromField)
    if (dependentFields.length === 0) return

    let cancelled = false

    void Promise.all(
      dependentFields.map(async (f) => {
        const { field: watched, resource: r, arrayKey } = f.optionsFromField!
        const id = values[watched]
        if (!id || typeof id !== 'string') return [f.name, []] as const
        try {
          const res = (await masterResource<Record<string, unknown>>(r).get(id)) as Single<
            Record<string, unknown>
          >
          const arr = Array.isArray(res.data[arrayKey]) ? (res.data[arrayKey] as unknown[]) : []
          return [f.name, arr.map((v) => ({ value: String(v), label: String(v) }))] as const
        } catch {
          return [f.name, []] as const
        }
      }),
    ).then((entries) => {
      if (!cancelled) setFieldOptions((prev) => ({ ...prev, ...Object.fromEntries(entries) }))
    })

    return () => {
      cancelled = true
    }
    // watchedKey stands in for the actual watched values here on purpose —
    // see the comment above it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fields, watchedKey])

  // Candidates a duplicateCheck field is compared against, keyed by field
  // name. Read once per change of what its paramsFrom returns, not on every
  // keystroke — dupScopeKey stands in for those params the same way
  // watchedKey stands in for optionsFromField's above.
  const [dupCandidates, setDupCandidates] = useState<Record<string, Record<string, unknown>[]>>({})
  const dupScopeKey = fields
    .filter((f) => f.duplicateCheck)
    .map((f) => {
      const params = f.duplicateCheck!.paramsFrom(values)
      return `${f.name}:${params ? Object.entries(params).sort().map(([k, v]) => `${k}=${v}`).join('&') : ''}`
    })
    .join('|')

  useEffect(() => {
    if (!open) return

    const dupFields = fields.filter((f) => f.duplicateCheck)
    if (dupFields.length === 0) return

    let cancelled = false

    void Promise.all(
      dupFields.map(async (f) => {
        const params = f.duplicateCheck!.paramsFrom(values)
        if (!params) return [f.name, []] as const
        try {
          const res = (await masterResource<Record<string, unknown>>(f.duplicateCheck!.resource).list({
            ...params,
            limit: 200,
            active: true,
          })) as Paginated<Record<string, unknown>>
          return [f.name, res.data] as const
        } catch {
          return [f.name, []] as const
        }
      }),
    ).then((entries) => {
      if (!cancelled) setDupCandidates(Object.fromEntries(entries))
    })

    return () => {
      cancelled = true
    }
    // dupScopeKey stands in for the actual scoped values here on purpose —
    // see the comment above it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fields, dupScopeKey])

  // The words a duplicateCheck also compares names without (an item's colours): read once per opening.
  const [dupWords, setDupWords] = useState<Record<string, string[]>>({})
  useEffect(() => {
    if (!open) return
    let cancelled = false
    void Promise.all(
      fields
        .filter((f) => f.duplicateCheck?.ignoreWordsFrom)
        .map(async (f) => [f.name, await f.duplicateCheck!.ignoreWordsFrom!().catch(() => [] as string[])] as const),
    ).then((entries) => {
      if (!cancelled) setDupWords(Object.fromEntries(entries))
    })
    return () => {
      cancelled = true
    }
    // Once per opening: the fields' functions are made again each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Escape closes this form only — opened over another dialog, the one
  // underneath stays open.
  useEscape(() => {
    // Escape in an open dropdown list closes that list, not the form.
    if ((document.activeElement as HTMLElement | null)?.closest?.('[data-radix-popper-content-wrapper]')) return
    onClose()
  }, open)
  // Tab goes round inside the form, and focus goes back to the button that opened it.
  const formRef = useRef<HTMLFormElement>(null)
  useDialogFocus(formRef, open)
  // The page behind must not scroll while the dialog is up.
  useEffect(() => {
    if (!open) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
    }
  }, [open])

  if (!open) return null

  const optionsFor = (f: FormField) => {
    if (f.optionsFromField) return fieldOptions[f.name]
    if (f.suggestFrom) {
      const { valueKey, label } = f.suggestFrom
      return (remoteRows[f.name] ?? []).map((row) => ({ value: String(row[valueKey] ?? ''), label: label(row) }))
    }
    if (!f.optionsFrom) return f.options
    const rows = remoteRows[f.name]
    if (!rows) return undefined
    const { valueKey = 'id', labelKey = 'name', filter, unlisted } = f.optionsFrom
    const options = rows
      .filter((row) => !filter || filter(row, values))
      .map((row) => ({
        value: String(row[valueKey] ?? ''),
        label: String(row[labelKey] ?? row[valueKey] ?? ''),
      }))
    // A saved word the list does not have stays the current choice, marked.
    const current = String(values[f.name] ?? '')
    if (unlisted && current && !options.some((o) => o.value === current)) {
      options.push({ value: current, label: `${current} (${unlisted.label})` })
    }
    return options
  }

  /** The note under a select whose saved word is not in its list (optionsFrom.unlisted). */
  const unlistedHelp = (f: FormField): string | null => {
    const u = f.optionsFrom?.unlisted
    const rows = remoteRows[f.name]
    const current = String(values[f.name] ?? '')
    if (!u || !rows || !current) return null
    const { valueKey = 'id' } = f.optionsFrom!
    return rows.some((r) => String(r[valueKey]) === current) ? null : u.help(current)
  }

  const set = (name: string, value: unknown) => {
    const field = fields.find((f) => f.name === name)
    const next = field?.uppercase && typeof value === 'string' ? value.toUpperCase() : value

    setValues((v) => {
      const updated = { ...v, [name]: next }
      if (!field?.resetsWhen || field.resetsWhen(v, updated)) {
        for (const r of field?.resets ?? []) updated[r] = ''
      }

      if (field?.fills && field.optionsFrom && typeof next === 'string' && next) {
        const { valueKey = 'id' } = field.optionsFrom
        const row = remoteRows[field.name]?.find((r) => String(r[valueKey]) === next)
        const value = row ? field.fills.from(row) : undefined
        const target = field.fills.field
        const current = updated[target]
        const untouched = current === '' || current == null || current === filledBy.current[target]
        if (value && untouched) {
          updated[target] = value
          filledBy.current[target] = value
        }
      }

      // One field can fill in another — a GSTIN gives the state code away, and
      // nobody should have to know that to get their tax right.
      if (field?.derives && typeof next === 'string') {
        const derived = field.derives.from(next)
        if (derived) updated[field.derives.field] = derived
      }

      // A field whose options depend on this one no longer has a valid
      // selection once this one changes — Colour must not keep a value from
      // whichever Style was picked before.
      for (const f of fields) {
        if (f.optionsFromField?.field === name) updated[f.name] = ''
      }

      return updated
    })

    // Clearing as the user types keeps a stale server error from sitting under
    // a field they have already corrected.
    setFieldErrors((e) => (e[name] ? { ...e, [name]: '' } : e))
  }

  /** Blank optional fields must be omitted, not sent as "", which fails Zod. */
  const buildPayload = () => {
    const payload: Record<string, unknown> = {}

    for (const f of fields) {
      // Sending back a value nobody could have changed only risks a clash with
      // a code the server has since handed to somebody else.
      if (f.generated || f.type === 'readout') continue

      // A hidden field must be sent as an explicit null, not left out —
      // leaving it out would let the server keep whatever it held before the
      // field was hidden, which is exactly the stale value hiding it was
      // meant to clear.
      if (f.showIf && !f.showIf(values, remoteRows) && !f.sendWhenHidden?.(values, remoteRows)) {
        payload[f.name] = null
        continue
      }

      const raw = values[f.name]
      const key = f.sendAs ?? f.name

      if (f.sendMany) {
        if (raw !== '' && raw !== undefined && raw !== null) Object.assign(payload, f.sendMany(raw))
        continue
      }

      if (f.type === 'checkbox') {
        payload[key] = Boolean(raw)
        continue
      }

      if (raw === '' || raw === undefined || raw === null) {
        if (f.required && payload[key] === undefined) payload[key] = raw
        // An emptied list is sent as an empty one: left out, taking the last
        // entry out of a process's inspection checks would keep them all.
        else if (f.type === 'tags' && payload[key] === undefined) payload[key] = []
        else if (f.nullWhenEmpty && payload[key] === undefined) payload[key] = null
        continue
      }

      if (f.type === 'number') {
        payload[key] = Number(raw)
      } else if (f.type === 'tags') {
        payload[key] = String(raw)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      } else {
        payload[key] = raw
      }
    }

    return payload
  }

  // Whether this form insists on a field, given what is in its list now.
  const insists = (f: FormField) =>
    f.mustFill === true || (f.mustFill === 'ifOptions' && (optionsFor(f)?.length ?? 0) > 0)

  /** The fields shown now whose number is out of its limits, with why. */
  const outOfRange = () =>
    visibleFields.flatMap((f) => {
      const problem = rangeProblem(f, values[f.name])
      return problem ? [[f, problem] as const] : []
    })

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    // Opened from inside another form (a unit added from a purchase order's
    // new item), the submit would otherwise bubble up the React tree, through
    // the portal, and save that form as well.
    e.stopPropagation()
    if (inFlight.current) return

    // Only a box on show: a store's job worker is asked for when it is a job work store, not otherwise.
    const unfilled = fields.filter(
      (f) =>
        !f.generated &&
        (!f.showIf || f.showIf(values, remoteRows)) &&
        insists(f) &&
        (values[f.name] === '' || values[f.name] == null),
    )
    if (unfilled.length) {
      setFieldErrors(
        Object.fromEntries(
          unfilled.map((f) => [
            f.name,
            f.type === 'select' ? `Choose a ${f.label.toLowerCase()}` : `${f.label} is needed`,
          ]),
        ),
      )
      setFormError(
        `Could not save. Check ${unfilled.map((f) => f.label).join(', ')} — the problem is marked in red below.`,
      )
      bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }

    // Said here rather than sent: the server would refuse it anyway.
    const wrong = outOfRange()
    if (wrong.length) {
      setFieldErrors(Object.fromEntries(wrong.map(([f, problem]) => [f.name, problem])))
      setFormError(
        `Could not save. Check ${wrong.map(([f]) => f.label).join(', ')} — the problem is marked in red below.`,
      )
      bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }

    // A look-alike already here: asked about before anything is saved, never blocked (1 Dec 2026).
    if (!dupAccepted.current) {
      const asks = duplicateMatches()
      if (asks.length) {
        setDupAsk(asks)
        return
      }
    }
    dupAccepted.current = false

    inFlight.current = true
    setSaving(true)
    setFormError(null)
    setFieldErrors({})

    try {
      const payload = buildPayload()
      let notice: string | undefined
      if (save) {
        const done = await save(payload)
        // Not saved, on purpose ("Go back" at a question the screen asked): the form stays as it is.
        if (done?.keepOpen) return
        notice = done?.notice
      } else if (isEdit && record) {
        notice = (await client.update(record.id, payload as Partial<T>))?.notice
      } else {
        const created = await client.create(payload as Partial<T>)
        const row = (created as { data?: T })?.data
        if (row && onCreated) onCreated(row)
      }
      onSaved(notice)
      onClose()
    } catch (err) {
      if (err instanceof ApiError) {
        // The server names what it was sent, so an error on `categoryId` is put
        // under the first box that saves as it: Category.
        if (err.fieldErrors) {
          const onBoxes: Record<string, string> = {}
          for (const [key, message] of Object.entries(err.fieldErrors)) {
            const box = fields.find((f) => f.name === key || f.sendAs === key)
            onBoxes[box?.name ?? key] = message
          }
          setFieldErrors(onBoxes)
        }

        // Naming the fields matters. "Please correct the highlighted fields"
        // is useless when the offending one has scrolled out of sight.
        const named = err.fieldErrors
          ? Object.entries(err.fieldErrors)
              .filter(([, m]) => m)
              .map(([key]) => fields.find((f) => f.name === key || f.sendAs === key)?.label ?? key)
          : []

        setFormError(
          named.length
            ? `Could not save. Check ${named.join(', ')} — the problem is marked in red below.`
            : err.status >= 500 && err.code !== 'DB_UNAVAILABLE'
              ? // The server's own words for a fault ("Internal server error") tell the person nothing.
                `Could not save: the server ran into a problem. Look in the list before saving again, in case it went through; if it keeps happening, tell whoever looks after the ERP.`
              : err.message,
        )
      } else {
        setFormError('Could not save. Is the API running?')
      }

      // The banner sits at the top of a long form; without this it is often
      // off-screen and the save looks as though it simply did nothing.
      bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  // A generated code is shown in the title bar, next to the name of the form,
  // rather than as a greyed-out box taking a place in the grid. Before the
  // record exists there is nothing to show at all. A showIf field has nothing
  // to show until its own condition is met.
  const visibleFields = fields
    .filter((f) => !f.generated && (!f.showIf || f.showIf(values, remoteRows)))
    .map((f) => (f.spanIf ? { ...f, span: f.spanIf(values, remoteRows) } : f))

  // The Active tick goes in the footer beside Save rather than in a panel: it
  // is about the whole record, and in a panel it took a row of its own.
  const activeField = visibleFields.find((f) => f.name === 'isActive' && f.type === 'checkbox')

  const sections = visibleFields.filter((f) => f !== activeField).reduce<Record<string, FormField[]>>((acc, f) => {
    const key = f.section ?? ''
    ;(acc[key] ??= []).push(f)
    return acc
  }, {})

  /**
   * Which of a duplicateCheck field's already-read candidates look like what
   * is typed here now — never the record this form is itself editing. Up to
   * three: enough to show the person what it found without the warning
   * itself taking over the form.
   */
  /*
   * A name compared without the words its duplicateCheck ignores (an item's colours, 21 Dec 2026): "Cotton
   * Poplin 40s Lavender" is Cotton Poplin 40s in Lavender. `colour`: the colour word typed, else the form's
   * own Colour box, offered as a colour of the look-alike.
   */
  const colourLook = (f: FormField) => {
    const words = dupWords[f.name] ?? []
    const check = f.duplicateCheck
    const strip = (name: string) => {
      let rest = ` ${name.toLowerCase().replace(/[()[\]\-–—_/,:;]+/g, ' ').replace(/\s+/g, ' ')} `
      const found: string[] = []
      // The longest first: "Sky Blue" before "Blue".
      for (const w of [...words].sort((a, b) => b.length - a.length)) {
        const k = ` ${w.toLowerCase().trim().replace(/\s+/g, ' ')} `
        if (k.trim() && rest.includes(k)) {
          found.push(w)
          rest = rest.split(k).join(' ')
        }
      }
      return { rest: rest.replace(/\s+/g, ' ').trim(), found }
    }
    const mine = strip(String(values[f.name] ?? ''))
    return {
      colour: mine.found[0] ?? check?.colourFrom?.(values)?.trim() ?? '',
      sameBut: (row: Record<string, unknown>) => {
        if (!words.length || !check?.sameDetails || !mine.rest) return false
        const theirs = strip(String(row.name ?? ''))
        if (!mine.found.length && !theirs.found.length) return false
        return mine.rest === theirs.rest && check.sameDetails(row, values)
      },
    }
  }

  const duplicatesFor = (f: FormField): Record<string, unknown>[] => {
    if (!f.duplicateCheck) return []
    const typed = String(values[f.name] ?? '').trim()
    if (!typed) return []
    const key = f.duplicateCheck.familyKey
    const own = record as Record<string, unknown> | null | undefined
    const family = (row: Record<string, unknown>) =>
      !!key &&
      !!own &&
      (row[key] === own.id || (!!own[key] && (row.id === own[key] || row[key] === own[key])))
    const look = colourLook(f)
    return (dupCandidates[f.name] ?? [])
      .filter((row) => row.id !== record?.id && !family(row) && (looksLikeSameName(typed, String(row.name ?? '')) || look.sameBut(row)))
      .slice(0, 3)
  }

  /** What a field shows for its value: a choice's label, else the value as typed. */
  const shownValue = (name: string): string => {
    const v = values[name]
    if (v == null || v === '') return ''
    const field = fields.find((x) => x.name === name)
    const hit = field ? optionsFor(field)?.find((o) => o.value === String(v)) : undefined
    return hit?.label ?? String(v)
  }

  /** The look-alikes to ask about on Save, each with its details beside the form's. */
  const duplicateMatches = (): DuplicateMatch[] =>
    fields
      .filter((f) => f.duplicateCheck?.confirm && !keptFor(f))
      .flatMap((f) => {
        const ask = f.duplicateCheck!.confirm!
        const look = colourLook(f)
        return duplicatesFor(f).map((row) => ({
          // A colour the look-alike is not already: offered as one of its colours in place of a new record.
          colour: look.colour && String(row.color ?? '').trim().toLowerCase() !== look.colour.toLowerCase() ? look.colour : undefined,
          row,
          name: String(row.name ?? ''),
          code: ask.code ? ask.code(row) : ((row.code as string | undefined) ?? null),
          lines: ask.compare.map((c) => {
            const existing = c.existing(row) ?? ''
            if (!c.typed) return { label: c.label, existing }
            const yours = c.raw ? String(values[c.typed] ?? '') : shownValue(c.typed)
            const same = c.number
              ? Number(existing || 0) === Number(yours || 0)
              : existing.trim().toLowerCase() === yours.trim().toLowerCase()
            // A box left empty is not a difference worth saying.
            return same || !yours.trim() ? { label: c.label, existing } : { label: c.label, existing, yours }
          }),
          extra: ask.extra ? () => ask.extra!(row) : undefined,
          identical: ask.identical ? ask.identical(row, values) : false,
        }))
      })

  const HeaderIcon = RESOURCE_ICONS[resource] ?? Database
  const heading = headingText ?? (isEdit ? `Edit ${title}` : `New ${title}`)
  const code = isEdit ? (fields.find((f) => f.generated) ?? null) : null
  const codeValue = code ? String(values[code.name] ?? '') : ''

  const formId = `${uid}-form`
  const titleId = `${uid}-title`

  // A unit added from the item form joins the list here and is picked, as
  // though it had always been there.
  const added = (f: FormField, row: Record<string, unknown>) => {
    // A suggestion box's list is its codes, so it is kept in their order.
    const valueKey = f.optionsFrom?.valueKey ?? f.suggestFrom?.valueKey ?? 'id'
    const labelKey = f.optionsFrom ? (f.optionsFrom.labelKey ?? 'name') : valueKey
    setRemoteRows((prev) => ({
      ...prev,
      [f.name]: [...(prev[f.name] ?? []).filter((r) => r[valueKey] !== row[valueKey]), row].sort((a, b) =>
        String(a[labelKey] ?? '').localeCompare(String(b[labelKey] ?? '')),
      ),
    }))
    set(f.name, String(row[valueKey] ?? ''))
  }

  const saveButton = (
    // Not greyed while saving: the spinner says it is on its way, and a second press is let go (inFlight).
    <button type="submit" form={formId} className="btn-primary" aria-busy={saving} data-hotkey="save" aria-keyshortcuts="Control+S Meta+S">
      {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
      {submitLabel ?? (isEdit ? 'Save changes' : `Save ${sentenceCase(title)}`)}
    </button>
  )

  /*
   * The same frame as the purchase forms.
   *
   * Portalled to <body>. Drawn inside the page it sat in whatever box the page
   * transition had made, so `fixed` measured from that box and the top of the
   * screen showed a strip of the page above the dimmed cover.
   *
   * The cover stops where the sidebar ends, so the menu is neither dimmed nor
   * covered and you can still move to another screen with the form open. On
   * a phone the sidebar is a drawer, so there the cover takes the full width.
   */
  const portal = createPortal(
    <div
      className={`fixed inset-0 ${stacked ? 'z-[90]' : 'z-50'} flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3`}
    >
      {/* Capped and centred. A master has a dozen fields, not an item table;
        stretched across a wide screen each box ran half the monitor long. */}
      <form
        ref={formRef}
        id={formId}
        onSubmit={submit}
        noValidate
        // As tall as what it holds, up to the screen. A short master fills a
        // short card rather than a full-height one with a blank lower half.
        // One of a few fields, opened over another form, is narrower still.
        className={`glass-card po-form ${sheet ? 'purchase-sheet' : ''} flex max-h-full w-full ${wide ? 'max-w-6xl' : stacked && fields.length <= 4 ? 'max-w-2xl' : 'max-w-5xl'} flex-col self-center overflow-hidden`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        {/* Header: stays put while the body scrolls, so it is always clear what is being filled in. */}
        <div className="sheet-head border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <HeaderIcon size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2
                id={titleId}
                className="text-foreground truncate text-xl font-semibold tracking-tight"
              >
                {heading}
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                {subheading ??
                  (isEdit
                  ? codeValue
                    ? `${codeValue} · changes apply to new documents from now on`
                    : 'Changes apply to new documents from now on'
                  : // Only masters with a code field get one made up, so "the code
                    // is given by the system" was wrong on every form without one.
                    'Nothing is saved until you press Save')}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!sheet && <div className="hidden md:block">{saveButton}</div>}
            <button type="button" onClick={onClose} className="btn-ghost p-2" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Body: the only thing that scrolls. */}
        <div ref={bodyRef} className={`sheet-body flex-1 overflow-y-auto ${sheet ? 'space-y-4 px-5 py-4' : 'space-y-3 px-4 py-3'}`}>
          {formError && (
            <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{formError}</p>
            </div>
          )}

          {Object.entries(sections).map(([section, sectionFields]) => (
            <Section
              key={section || 'details'}
              icon={SECTION_ICONS[section] ?? FileText}
              title={section || 'Details'}
            >
              {/* Rows a little closer on the four-across forms, which hold the most. */}
              <div className={`grid grid-cols-1 gap-x-4 ${columns === 4 ? 'gap-y-2' : 'gap-y-3'} ${GRID[columns]}`}>
                {sectionFields.map((f) => (
                  <Field
                    key={f.name}
                    id={`${uid}-${f.name}`}
                    field={{
                      ...f,
                      label: f.labelFor?.(values) ?? f.label,
                      help: unlistedHelp(f) ?? f.helpFor?.(values) ?? f.help,
                      emptyLabel: f.emptyLabelFor?.(values) ?? f.emptyLabel,
                    }}
                    readout={
                      f.type === 'custom'
                        ? f.render?.({ values, value: values[f.name], onChange: (v) => set(f.name, v), record: (record as Record<string, unknown> | null) ?? null, openExisting: onOpenExisting })
                        : f.readout?.(values, (record as Record<string, unknown> | null) ?? null)
                    }
                    value={values[f.name]}
                    error={fieldErrors[f.name]}
                    options={optionsFor(f)}
                    columns={columns}
                    starred={Boolean(f.required) || insists(f)}
                    onChange={(v) => set(f.name, v)}
                    onCreate={
                      f.createFrom && (f.optionsFrom || f.suggestFrom) && can('masters', 'create')
                        ? (typed) => setAdding({ field: f, typed })
                        : undefined
                    }
                    duplicates={keptFor(f) ? [] : duplicatesFor(f)}
                    duplicateActions={{
                      use: onUseExisting ? { label: 'Use', act: onUseExisting } : onOpenExisting ? { label: 'Open', act: onOpenExisting } : undefined,
                      // A name exactly another's is refused on save (names are kept unique): changed, not kept.
                      sameName: duplicatesFor(f).some((row) => !!f.duplicateCheck?.confirm?.identical?.(row, values)),
                      keep: () => setDupKept((k) => ({ ...k, [f.name]: String(values[f.name] ?? '').trim() })),
                    }}
                  />
                ))}
              </div>
            </Section>
          ))}
        </div>

        {/* Footer: always in reach, however long the form. */}
        <div className={`sheet-foot border-border flex shrink-0 items-center justify-end gap-2 border-t px-5 ${sheet ? 'py-3.5' : 'py-3'}`}>
          {activeField && (
            <label className="text-foreground mr-auto flex cursor-pointer select-none items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="h-4 w-4 shrink-0 accent-teal-500"
                checked={Boolean(values[activeField.name])}
                onChange={(e) => set(activeField.name, e.target.checked)}
              />
              <span className="font-medium">Active</span>
              {activeField.placeholder && (
                <span className="text-muted-foreground hidden sm:inline">
                  · {sentenceCase(activeField.placeholder)}
                </span>
              )}
            </label>
          )}
          <button type="button" onClick={onClose} className="btn-secondary" disabled={saving}>
            Cancel
          </button>
          {saveButton}
        </div>
      </form>
    </div>,
    document.body,
  )

  const addingFrom = adding?.field.optionsFrom ?? adding?.field.suggestFrom
  const dupDialog = dupAsk ? (
    <DuplicateConfirmDialog
      matches={dupAsk}
      isEdit={isEdit}
      onOpenExisting={
        onOpenExisting
          ? (row) => {
              setDupAsk(null)
              onOpenExisting(row)
            }
          : undefined
      }
      onSaveAnyway={() => {
        setDupAsk(null)
        dupAccepted.current = true
        formRef.current?.requestSubmit()
      }}
      onChangeName={() => {
        setDupAsk(null)
        const named = fields.find((f) => f.duplicateCheck?.confirm)
        if (named) requestAnimationFrame(() => (document.getElementById(`${uid}-${named.name}`) as HTMLInputElement | null)?.select())
      }}
      onCancel={() => setDupAsk(null)}
      onUseExisting={
        onUseExisting
          ? (row) => {
              setDupAsk(null)
              onUseExisting(row)
            }
          : undefined
      }
      onAddColour={
        onAddColour
          ? (row, colour) => {
              setDupAsk(null)
              onAddColour(row, colour)
            }
          : undefined
      }
    />
  ) : null

  if (!adding?.field.createFrom || !addingFrom)
    return (
      <>
        {portal}
        {dupDialog}
      </>
    )
  const { field: addingTo, typed } = adding
  const { fields: newFields, title: newTitle, typedInto = 'name' } = addingTo.createFrom!
  const typedField = typeof typedInto === 'function' ? typedInto(typed) : typedInto

  // Beside this form's portal, not inside its <form>: a submit inside a
  // portal still bubbles up the React tree, and would save this form too.
  return (
    <>
      {portal}
      {dupDialog}
      <MasterFormDialog<{ id: string } & Record<string, unknown>>
        open
        onClose={() => setAdding(null)}
        onSaved={() => {}}
        onCreated={(row) => added(addingTo, row)}
        resource={addingFrom.resource}
        fields={newFields}
        initialValues={typed ? { [typedField]: typed } : undefined}
        title={newTitle}
        stacked
      />
    </>
  )
}

function Field({
  id,
  field,
  value,
  error,
  options,
  columns,
  starred,
  onChange,
  onCreate,
  readout,
  duplicates,
  duplicateActions,
}: {
  /** The box's id, unique on the page even with a second form open over this one. */
  id: string
  field: FormField
  value: unknown
  error?: string
  options?: { value: string; label: string }[]
  columns: 3 | 4
  /** Shows the red asterisk: required by the API, or by this form. */
  starred: boolean
  onChange: (v: unknown) => void
  /** Adds a missing choice from inside the list (see createFrom). */
  onCreate?: (typed: string) => void
  /** What a 'readout' field shows. */
  readout?: React.ReactNode
  /** Existing records (see duplicateCheck) that what is typed here looks like. */
  duplicates?: Record<string, unknown>[]
  /** What can be done about them: use (or open) one, or keep what is typed as a new one. */
  duplicateActions?: { use?: { label: string; act: (row: Record<string, unknown>) => void }; sameName: boolean; keep: () => void }
}) {
  const type = field.type ?? 'text'
  // A description or an address is read as a paragraph, so it takes the whole
  // row; a two-wide field takes two of the three columns.
  const wrapper = `min-w-0 ${
    field.span ? SPAN[columns][field.span] : type === 'textarea' || type === 'custom' ? 'col-span-full' : ''
  }`
  // Out of its limits is said as it is typed, not only on Save.
  const problem = error || rangeProblem(field, value)
  // Typed, the list has loaded, and it is not on it: say what that means.
  const typed = String(value ?? '').trim()
  const notListed =
    field.suggestFrom?.notListed && typed && options && !options.some((o) => o.value.toLowerCase() === typed.toLowerCase())
      ? field.suggestFrom.notListed(typed)
      : null
  const invalid = Boolean(problem)
  const noMinus = type === 'number' && !field.allowNegative && (field.min ?? 0) >= 0
  const inputClass = `form-input placeholder:text-muted-foreground/60 ${invalid ? 'border-red-500/60' : ''}`
  // The screens give a sample value as the hint. Shown bare, "Rajan Traders"
  // or "500" in an empty box reads as already filled in; "e.g." says it is not.
  const hint = field.placeholder ? `e.g. ${field.placeholder}` : undefined

  // Only ever reached when editing — a generated field is filtered out of a
  // create form entirely. It is shown because the code is on documents by now
  // and people quote it, and locked because changing it would orphan them.
  if (field.generated) {
    return (
      <div className={wrapper}>
        <label className="form-label" htmlFor={id}>
          {field.label}
        </label>
        <input
          id={id}
          className="form-input font-mono text-muted-foreground cursor-not-allowed"
          value={String(value ?? '')}
          readOnly
          disabled
        />
        <p className="form-help">
          Given by the system. It appears on documents, so it cannot be changed.
        </p>
      </div>
    )
  }

  return (
    <div className={wrapper}>
      <label className="form-label" htmlFor={id}>
        {field.label}
        {starred && <span className="text-red-400 ml-0.5">*</span>}
      </label>

      {type === 'readout' && <div className="form-readout min-h-[2.625rem] flex-wrap">{readout}</div>}
      {type === 'custom' && readout}

      {/* Any number of fixed choices, each a chip to tick: wash-care symbols. */}
      {type === 'chips' && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby={id}>
          {chipChoices(options ?? [], Array.isArray(value) ? (value as string[]) : []).map((o) => {
            const list = Array.isArray(value) ? (value as string[]) : []
            // Ticked whatever its capitals; a word the list lacks shows ticked and marked (16 Dec 2026).
            const on = list.some((v) => v.trim().toLowerCase() === o.value.trim().toLowerCase())
            return (
              <button
                key={o.value}
                type="button"
                aria-pressed={on}
                title={o.unlisted ? `"${o.value}" is not in Dropdown Lists. Click to take it off.` : undefined}
                onClick={() =>
                  onChange(on ? list.filter((v) => v.trim().toLowerCase() !== o.value.trim().toLowerCase()) : [...list, o.value])
                }
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                  on ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground'
                }`}
              >
                {on && <Check size={12} aria-hidden />}
                {o.label}
                {o.unlisted && <span className="font-normal opacity-75">(not in Dropdown Lists)</span>}
              </button>
            )
          })}
        </div>
      )}

      {type === 'textarea' && (
        <textarea
          id={id}
          rows={field.rows ?? 2}
          className={inputClass}
          placeholder={hint}
          autoComplete={NO_AUTOFILL}
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
        />
      )}

      {type === 'select' && (
        <SmartSelect
          id={id}
          className={inputClass}
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
          onCreate={onCreate}
          createNoun={field.createFrom?.noun}
        >
          <option value="">
            {field.optionsFrom && !options
              ? 'Loading...'
              : options?.length === 0 && field.emptyLabel
                ? field.emptyLabel
                : (field.noneLabel ?? 'Select...')}
          </option>
          {options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </SmartSelect>
      )}

      {/* Boxed at the same height as the fields beside it, so a tick box
        lines up with its row instead of floating under its label. */}
      {type === 'checkbox' && (
        <label className="form-readout text-foreground h-[2.625rem] cursor-pointer select-none items-center">
          <input
            id={id}
            type="checkbox"
            className="h-4 w-4 shrink-0 accent-teal-500"
            checked={Boolean(value)}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span className="min-w-0 truncate">{field.placeholder ?? 'Yes'}</span>
        </label>
      )}

      {field.suggestFrom && type === 'text' ? (
        <SuggestInput
          id={id}
          className={inputClass}
          placeholder={hint}
          value={String(value ?? '')}
          onValueChange={(v) => onChange(v)}
          suggestions={(options ?? []).map((o) => ({ value: o.value, label: o.label }))}
          onCreate={onCreate}
          createNoun={field.createFrom?.noun}
        />
      ) : type === 'number' && !field.allowNegative ? (
        // The wheel and the arrow keys step it, and it never goes below its floor.
        <StepInput
          id={id}
          decimals
          className={inputClass}
          placeholder={hint}
          autoComplete={NO_AUTOFILL}
          value={String(value ?? '')}
          min={field.min ?? 0}
          max={field.max}
          onValueChange={(v) => onChange(v)}
        />
      ) : (
        (type === 'text' || type === 'number' || type === 'date' || type === 'tags') && (
          <input
            id={id}
            type={type === 'number' ? 'number' : type === 'date' ? 'date' : 'text'}
            step={type === 'number' ? 'any' : undefined}
            min={type === 'number' ? (field.min ?? (field.allowNegative ? undefined : 0)) : undefined}
            max={type === 'number' ? field.max : undefined}
            className={inputClass}
            placeholder={hint}
            autoComplete={NO_AUTOFILL}
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
            // The minus key does nothing where a number cannot be negative.
            onKeyDown={noMinus ? (e) => e.key === '-' && e.preventDefault() : undefined}
          />
        )
      )}

      {problem ? (
        <p className="form-help !text-red-400">{problem}</p>
      ) : notListed ? (
        <p className="form-help warn-text">
          {notListed}
          {onCreate && (
            <>
              {' '}
              <button type="button" onClick={() => onCreate(typed)} className="text-primary font-medium hover:underline">
                Add it now
              </button>
            </>
          )}
        </p>
      ) : (field.liveHelp?.(value) ?? field.help) ? (
        <p className="form-help">{field.liveHelp?.(value) ?? field.help}</p>
      ) : null}

      {/* Never in place of the help above — both can matter at once, an empty
        box and a possible duplicate are different things to fix. Named
        records, not a bare count, so the warning can be checked rather than
        taken on faith. */}
      {duplicates && duplicates.length > 0 && (
        <div className="mt-1.5 rounded-lg border border-amber-500/40 bg-amber-500/5 p-2.5">
          <p className="flex items-start gap-1.5 text-xs font-medium text-amber-500">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            {duplicates.length === 1 ? 'This looks like one already here:' : 'These look like ones already here:'}
          </p>
          <ul className="text-muted-foreground mt-1 space-y-1 pl-[19px] text-xs">
            {duplicates.map((row) => (
              <li key={String(row.id)} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>
                  <span className="text-foreground font-mono">{String(row.code ?? '')}</span> — {String(row.name ?? '')}
                </span>
                {duplicateActions?.use && (
                  <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => duplicateActions.use!.act(row)}>
                    {duplicateActions.use.label} {String(row.code ?? 'it')}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {/* The two ways on (owner, 22 Dec 2026): the one already here, or a new one after all. */}
          <div className="text-muted-foreground mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 pl-[19px] text-xs">
            {duplicateActions?.sameName ? (
              <span>One has exactly this name: change the name to add a different one.</span>
            ) : (
              <>
                <span>Not the same thing?</span>
                {duplicateActions && (
                  <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={duplicateActions.keep}>
                    Create new anyway
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** Why a number box's value is outside its limits, or null when it is fine. */
function rangeProblem(f: FormField, value: unknown): string | null {
  if (f.type !== 'number' || value === '' || value == null) return null
  const n = Number(value)
  if (!Number.isFinite(n)) return `${f.label} has to be a number`
  const min = f.min ?? (f.allowNegative ? undefined : 0)
  if (min !== undefined && n < min) {
    return min === 0 ? `${f.label} cannot be negative` : `${f.label} cannot be less than ${min}`
  }
  if (f.max !== undefined && n > f.max) return `${f.label} cannot be more than ${f.max}`
  return null
}

/** "HSN / SAC Code" → "HSN / SAC code": lower case, but an abbreviation keeps its capitals. */
function sentenceCase(title: string): string {
  return title
    .split(' ')
    .map((w) => (w.length > 1 && w === w.toUpperCase() ? w : w.toLowerCase()))
    .join(' ')
}
