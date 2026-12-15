'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, Copy, GripVertical, Info, ListOrdered, Loader2, Lock, Plus, Route, Save, Scissors, StickyNote, Trash2 } from 'lucide-react'
import { api, ApiError, can, masterResource, type Paginated } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { changed } from './routing/track'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { styleFormFields } from '@/components/masters/styleFormFields'
import { processFormFields } from '@/components/masters/processFormFields'
import { lineFormFields } from '@/components/masters/lineFormFields'
import { contractorFormFields } from '@/components/masters/contractorFormFields'
import { NewItemDialog, type NewItem } from '@/components/purchase/NewItemDialog'
import { RoutingReusePanel, type RoutingReuseHandle } from './RoutingReusePanel'
import { fetchEveryPage } from '@/lib/export'
import { itemShade, type ShadeFields } from '@/lib/items'
import { garmentKey } from '@ld-erp/shared'

/**
 * A routing: the ordered path a garment takes through the factory.
 *
 * For one style, for every style of a category (all formal shirts), or for
 * any style, and cut from one fabric — picked from the fabric items in stock,
 * with how much is on hand beside each. Nobody types a code; the system makes
 * one from the style. Each step is a process done by its department — on our
 * floor or at an outside unit — and says who may leave it out, and whether it
 * is a check.
 *
 * Laid out for reading as much as for filling in: the route in one line at
 * the top with its totals, then one row a step under plain column headings —
 * the process, where it is done, the line or unit, minutes and rate a piece,
 * and whether it may be skipped — with a step's instructions and its check
 * opening under its own row. Processes not yet on the route are offered as
 * buttons, each going where the Process Master's order puts it. Steps move by
 * dragging the handle, or with the arrows.
 *
 * An order takes a copy of the steps when it is planned, so saving a change
 * here makes a new version for orders to come and leaves running ones alone.
 */

type Kind = 'CUTTING' | 'STITCHING' | 'FINISHING' | 'QC' | 'PACKING' | 'OTHER'
type Execution = 'IN_HOUSE' | 'OUTSOURCED'
type Skip = 'OPTIONAL' | 'WITH_APPROVAL' | 'NEVER'

export interface RoutingStep {
  id?: string
  sequence: number
  operationId: string
  departmentId: string
  workstationId?: string | null
  contractorId?: string | null
  smv?: number | string | null
  ratePerPiece?: number | string | null
  isQcStep: boolean
  execution?: Execution
  skip?: Skip
  instructions?: string | null
  operation?: { id: string; name: string; code: string; kind?: Kind }
  department?: { id: string; name: string }
  workstation?: { id: string; name: string; type: string } | null
  contractor?: { id: string; name: string } | null
}

type Person = { id: string; name: string } | null

export interface Routing {
  id: string
  /** Made by the system from the style; no longer typed or shown here. */
  code: string
  copiedFrom?: { id: string; code: string; name: string; version: number } | null
  name: string
  styleId: string | null
  category: string | null
  fabricItemId?: string | null
  /** With its design and colour (ShadeFields): several fabric items share a name. */
  fabric?: (ShadeFields & { id: string; code: string; name: string; uom?: { symbol: string } | null }) | null
  version: number
  isLocked: boolean
  isActive: boolean
  notes: string | null
  createdAt?: string
  updatedAt?: string
  createdBy?: Person
  updatedBy?: Person
  style?: { id: string; code: string; name: string } | null
  steps?: RoutingStep[]
  _count?: { mos: number; boms?: number }
}

/** A fabric item with stock records, as GET /masters/routings/fabrics lists it, with its design and colour. */
interface Fabric extends ShadeFields {
  id: string
  code: string
  name: string
  uom: string
  onHand: number
  customers: number
  /** Not among the fabrics with stock any more, but this routing has it. */
  missing?: boolean
}

const qty = (n: number, uom: string) => `${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })} ${uom}`
/** What the fabric picker says under a fabric's name: how much is in the godown. */
const stockLine = (f: Fabric) =>
  f.missing
    ? 'Not in the stock records now'
    : f.onHand + f.customers <= 0
      ? 'None in stock now'
      : [f.onHand > 0 ? `${qty(f.onHand, f.uom)} in stock` : null, f.customers > 0 ? `${qty(f.customers, f.uom)} customers'` : null].filter(Boolean).join(' · ')

interface Operation {
  id: string
  code: string
  name: string
  departmentId: string
  kind: Kind
  defaultExecution: Execution
  jobWorkRate: string | number | null
  smv: string | number | null
  instructions: string | null
  department?: { name: string } | null
  /** Switched off in the Process Master since this routing used it. */
  inactive?: boolean
}
interface Unit {
  id: string
  name: string
  departmentId: string
  /** The one process it does, when it is tied to one (a Final QC line). */
  operationId?: string | null
  type: 'IN_HOUSE' | 'JOB_WORK'
}
/** A contractor from the Routing Masters, and the processes they take on. */
interface Contractor {
  id: string
  name: string
  operationIds: string[]
}
interface StyleOption {
  id: string
  code: string
  name: string
  category: string | null
}
/** Which fabrics each style's BOMs use (draft and approved), and those fabrics' names. */
interface BomFabrics {
  pairs: Array<{ styleId: string; fabricItemId: string; colors: string[] }>
  fabrics: Array<ShadeFields & { id: string; code: string; name: string; uom: string }>
}

type Applies = 'STYLE' | 'CATEGORY' | 'ANY'
interface Row {
  departmentId?: string
  key: string
  operationId: string
  workstationId: string
  contractorId: string
  execution: Execution
  skip: Skip
  isQcStep: boolean
  smv: string
  ratePerPiece: string
  instructions: string
}

/**
 * Two choices since 9 Nov 2026: a step is never left out, or it can be — by a
 * production manager, with a reason. "Anyone can skip" (OPTIONAL) is no longer
 * offered; a step saved with it opens as "Can be skipped" (see rowsOf).
 */
const SKIPS: Array<{ value: Skip; label: string; help: string }> = [
  { value: 'NEVER', label: 'Never skipped', help: 'Every piece goes through it' },
  { value: 'WITH_APPROVAL', label: 'Can be skipped', help: 'A production manager can leave it out of an order, with a reason' },
]
/** A step's rule as the form offers it: never left out, or one that can be (by a manager). */
const skipOf = (s: Skip | null | undefined): Skip => (s && s !== 'NEVER' ? 'WITH_APPROVAL' : 'NEVER')

const APPLIES: Array<{ value: Applies; label: string }> = [
  { value: 'STYLE', label: 'One style' },
  { value: 'CATEGORY', label: 'A garment type' },
  { value: 'ANY', label: 'Any style' },
]

/** The step columns, the same on the heading and every row of a wide screen. */
const COLS = 'lg:grid-cols-[2.75rem_minmax(9rem,1fr)_8rem_minmax(10rem,1.3fr)_minmax(10rem,1.2fr)_6rem_10rem_6.5rem]'

let seq = 0
const blank = (): Row => ({ key: `n${++seq}`, operationId: '', workstationId: '', contractorId: '', execution: 'IN_HOUSE', skip: 'NEVER', isQcStep: false, smv: '', ratePerPiece: '', instructions: '' })
const num = (v: string | number | null | undefined) => (v == null || v === '' ? '' : String(Number(v)))
const figure = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
const rowsOf = (steps: RoutingStep[] | undefined, preserveSkip = false): Row[] =>
  steps?.length
    ? [...steps]
        .sort((a, b) => a.sequence - b.sequence)
        .map((s) => ({
          key: `s${++seq}`,
          operationId: s.operationId,
          departmentId: s.departmentId,
          workstationId: s.workstationId ?? '',
          contractorId: s.contractorId ?? '',
          execution: s.execution ?? 'IN_HOUSE',
          skip: preserveSkip ? s.skip ?? 'NEVER' : s.operation?.kind === 'CUTTING' ? 'NEVER' : skipOf(s.skip),
          isQcStep: s.isQcStep,
          smv: num(s.smv),
          ratePerPiece: num(s.ratePerPiece),
          instructions: s.instructions ?? '',
        }))
    : [blank()]

/**
 * A routing made on the New Style form (8 Dec 2026): not saved here but handed
 * back to the style form, and saved with the style or not at all.
 * `forThisStyle`: for the style being made, which has no id yet.
 */
export interface RoutingDraft {
  payload: Record<string, unknown>
  forThisStyle: boolean
  name: string
  steps: string[]
  /** The routing it was copied from, for "Customise", to show and to start from again. */
  sourceCode?: string
}

export function RoutingFormDialog({
  open,
  onClose,
  onSaved,
  record,
  preset,
  layer,
  draft,
}: {
  open: boolean
  onClose: () => void
  onSaved: (message: string) => void
  record?: Routing | null
  /** Opened over another form (the Style form's Routing): drawn above it. */
  layer?: string
  /**
   * A new routing begun from a style's page: for that style, and a copy of
   * another routing's steps to start from. Keep it in state on the caller's
   * side — a fresh object each render would reset the form as it is typed in.
   */
  preset?: { styleId?: string; from?: Routing | null } | null
  /**
   * Opened from the New Style form: the routing is for that style, not saved
   * here — "Use this routing" hands it back, and the style's Save saves both.
   * Keep it in state on the caller's side, as `preset`.
   * From a sample's style form (`forSample`, 15 Dec 2026) it is only ever for
   * that style, and fills the sample's route rather than Routing Masters.
   */
  draft?: { styleName: string; forThisStyle?: boolean; forSample?: boolean; sourceCode?: string; onDone: (d: RoutingDraft) => void } | null
}) {
  const [creatingCopy, setCreatingCopy] = useState(false)
  const [source, setSource] = useState<Routing | null>(null)
  const reuseRef = useRef<RoutingReuseHandle>(null)
  const creationKey = useRef('')
  const savingRef = useRef(false)
  const isEdit = Boolean(record) && !creatingCopy
  const [ops, setOps] = useState<Operation[]>([])
  const [units, setUnits] = useState<Unit[]>([])
  const [contractors, setContractors] = useState<Contractor[]>([])
  /*
   * A choice that is not in a list yet, being added from that list without
   * leaving the routing: saved to its master, then picked where it was asked
   * for. `rowKey` is the step it was asked for on.
   */
  const [adding, setAdding] = useState<null | { kind: 'style' | 'process' | 'line' | 'contractor'; rowKey?: string; typed: string }>(null)
  // A fabric being added: the new-item window, with the fabric category picked.
  const [newFabric, setNewFabric] = useState(false)
  const [itemCategories, setItemCategories] = useState<Array<{ id: string; name: string; parentId: string | null }>>([])
  const mayAdd = can('masters', 'create')
  const [styles, setStyles] = useState<StyleOption[]>([])
  const [fabrics, setFabrics] = useState<Fabric[]>([])
  const [bomFab, setBomFab] = useState<BomFabrics>({ pairs: [], fabrics: [] })
  /** Every style or every fabric, past what the BOMs narrow the list to. */
  const [allStyles, setAllStyles] = useState(false)
  const [allFabrics, setAllFabrics] = useState(false)
  /** Which of the two the form filled in itself, from the other's BOM: it does not narrow the other back. */
  const [filled, setFilled] = useState<'style' | 'fabric' | null>(null)
  const [name, setName] = useState('')
  const [fabricItemId, setFabricItemId] = useState('')
  const [applies, setApplies] = useState<Applies>('STYLE')
  const [styleId, setStyleId] = useState('')
  const [category, setCategory] = useState('')
  // The garment types in use (GET /masters/garment-types), one per type however it was spelled.
  const [garmentNames, setGarmentNames] = useState<string[]>([])
  useEffect(() => {
    if (!open) return
    let alive = true
    api
      .get<{ data: Array<{ name: string }> }>('/masters/garment-types')
      .then((r) => alive && setGarmentNames(r.data.map((t) => t.name)))
      .catch(() => {
        // Then the list is the styles' own garment types, as before.
      })
    return () => {
      alive = false
    }
  }, [open])
  const [notes, setNotes] = useState('')
  const [isActive, setIsActive] = useState(true)
  const [rows, setRows] = useState<Row[]>([blank()])
  /** The step whose instructions and check are open under its row. */
  const [openKey, setOpenKey] = useState<string | null>(null)
  // Dragging: only from the handle, so a select or a number box inside the row
  // still takes the mouse normally.
  const [armed, setArmed] = useState<string | null>(null)
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [overKey, setOverKey] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Save was pressed with something missing: each missing box is marked from then on. */
  const [tried, setTried] = useState(false)

  useEffect(() => {
    if (!open) return
    setTried(false)
    setCreatingCopy(false)
    setSource(record ? null : preset?.from ?? null)
    creationKey.current = crypto.randomUUID()
    const from = record ?? preset?.from ?? null
    setName(record?.name ?? (preset?.from ? preset.from.name : ''))
    setFabricItemId(from?.fabricItemId ?? '')
    setApplies(
      draft
        ? draft.forThisStyle === false ? (from?.category ? 'CATEGORY' : 'ANY') : 'STYLE'
        : preset?.styleId && !record ? 'STYLE' : from ? (from.styleId ? 'STYLE' : from.category ? 'CATEGORY' : 'ANY') : 'STYLE',
    )
    setStyleId(draft ? '' : (record?.styleId ?? preset?.styleId ?? from?.styleId ?? ''))
    setCategory(from?.category ?? '')
    setNotes(from?.notes ?? '')
    setIsActive(from?.isActive ?? true)
    setRows(rowsOf(from?.steps, !record))
    setOpenKey(null)
    setError(null)
    setAllStyles(false)
    setAllFabrics(false)
    setFilled(null)
  }, [open, record, preset])

  useEffect(() => {
    if (!open) return
    let alive = true
    void Promise.all([
      masterResource<Operation>('operations').list({ limit: 300, active: true, sort: 'sortOrder', order: 'asc' }),
      masterResource<Unit>('workstations').list({ limit: 300, active: true }),
      // Every style, page by page: a list stops at 200, and the rest went missing from Style and Category.
      // Production styles only: a routing waits until a style's sample is handed over.
      fetchEveryPage<StyleOption>((page) => `/masters/styles?limit=200&active=true&stage=PRODUCTION&page=${page}`).then((r) => r.rows),
      api.get<{ data: Fabric[] }>('/masters/routings/fabrics'),
      masterResource<Contractor>('contractors').list({ limit: 500, active: true }),
      // What the BOMs say; without it the lists are simply not narrowed.
      api.get<{ data: BomFabrics }>('/masters/routings/bom-fabrics').catch(() => ({ data: { pairs: [], fabrics: [] } as BomFabrics })),
    ])
      .then(([o, w, s, f, c, b]) => {
        if (!alive) return
        setOps((o as Paginated<Operation>).data)
        setUnits((w as Paginated<Unit>).data)
        setContractors((c as Paginated<Contractor>).data)
        setStyles(s)
        setFabrics(f.data)
        setBomFab(b.data)
      })
      .catch(() => alive && setError('Could not load the processes, units and fabrics. Is the API running?'))
    return () => {
      alive = false
    }
  }, [open])

  // Back on this tab after adding contractors or lines under Routing Masters in
  // another: the step lists take them in, and nothing typed here is lost.
  useEffect(() => {
    if (!open) return
    const back = () => {
      if (document.visibilityState !== 'visible') return
      void Promise.all([
        masterResource<Contractor>('contractors').list({ limit: 500, active: true }),
        masterResource<Unit>('workstations').list({ limit: 300, active: true }),
      ])
        .then(([c, w]) => {
          setContractors((c as Paginated<Contractor>).data)
          setUnits((w as Paginated<Unit>).data)
        })
        .catch(() => {})
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [open])

  // The list is the processes in use. One switched off since this routing was
  // made still has to show on its step, or the step reads "Pick a process" and
  // the routing cannot be saved at all — so the routing's own are added back,
  // marked, for the step to be changed or taken off.
  const opById = useMemo(() => {
    const map = new Map<string, Operation>(ops.map((o) => [o.id, o]))
    for (const s of (source ?? record ?? preset?.from)?.steps ?? []) {
      if (map.has(s.operationId) || !s.operation) continue
      map.set(s.operationId, {
        id: s.operationId,
        code: s.operation.code,
        name: s.operation.name,
        departmentId: s.departmentId,
        kind: s.operation.kind ?? 'OTHER',
        defaultExecution: s.execution ?? 'IN_HOUSE',
        jobWorkRate: null,
        smv: null,
        instructions: null,
        department: s.department ? { name: s.department.name } : null,
        inactive: true,
      })
    }
    return map
  }, [ops, record, preset, source])
  const processOptions = useMemo(() => [...opById.values()], [opById])
  // Where a process comes in the Process Master: the order it offers them in.
  const rank = useMemo(() => new Map(ops.map((o, i) => [o.id, i])), [ops])
  // The fabrics with stock records — and the routing's own, the same way as
  // its processes, if it has since dropped off that list.
  const fabricOptions = useMemo(() => {
    const list: Fabric[] = [...fabrics]
    const have = new Set(list.map((f) => f.id))
    // Named on a BOM but never received yet: still a cloth the style is made from.
    for (const f of bomFab.fabrics) {
      if (have.has(f.id)) continue
      list.push({ ...f, onHand: 0, customers: 0 })
      have.add(f.id)
    }
    const own = (source ?? record ?? preset?.from)?.fabric
    if (own && !have.has(own.id))
      list.push({ id: own.id, code: own.code, name: own.name, designNo: own.designNo, color: own.color, styleId: own.styleId, uom: own.uom?.symbol ?? '', onHand: 0, customers: 0, missing: true })
    return list
  }, [fabrics, bomFab, record, preset, source])
  // A style's BOM fabrics (with the colours whose BOM has each), and a fabric's styles. Where a
  // BOM exists the other list narrows to it; where none does, everything is offered.
  const fabricsOfStyle = useMemo(() => {
    const m = new Map<string, Map<string, string[]>>()
    for (const p of bomFab.pairs) m.set(p.styleId, (m.get(p.styleId) ?? new Map<string, string[]>()).set(p.fabricItemId, p.colors))
    return m
  }, [bomFab])
  const stylesOfFabric = useMemo(() => {
    const m = new Map<string, Set<string>>()
    for (const p of bomFab.pairs) m.set(p.fabricItemId, (m.get(p.fabricItemId) ?? new Set<string>()).add(p.styleId))
    return m
  }, [bomFab])
  // One entry per garment type ("Shirt" and "Shirts" are one), with one typed in here for a type no style has yet.
  const categories = useMemo(() => {
    const byKey = new Map<string, string>()
    for (const name of [...garmentNames, ...styles.map((s) => s.category?.trim() ?? ''), category.trim()]) {
      const k = garmentKey(name)
      if (k && !byKey.has(k)) byKey.set(k, name)
    }
    return [...byKey.values()].sort((a, b) => a.localeCompare(b))
  }, [garmentNames, styles, category])
  // Every hook above the early return below: a window kept mounted while shut (Routing
  // Masters) must call the same hooks shut and open, or React stops it (8 Dec 2026).
  const [marking, setMarking] = useState(false)

  if (!open) return null

  // What each list offers now: a picked style with a BOM narrows Fabric to that BOM's fabrics,
  // a picked fabric that a BOM uses narrows Style to those styles. The one already picked stays.
  // A value the form filled in itself does not narrow the list it came from: the person is still choosing that one.
  const styleBom = applies === 'STYLE' && styleId && filled !== 'style' ? fabricsOfStyle.get(styleId) : undefined
  const fabricBom = applies === 'STYLE' && fabricItemId && filled !== 'fabric' ? stylesOfFabric.get(fabricItemId) : undefined
  const shownFabrics = styleBom && !allFabrics ? fabricOptions.filter((f) => styleBom.has(f.id) || f.id === fabricItemId) : fabricOptions
  const shownStyles = fabricBom && !allStyles ? styles.filter((st) => fabricBom.has(st.id) || st.id === styleId) : styles
  // Picking one fills in the other when its BOM leaves just one, and the other is empty or was
  // only filled in from the last pick: a changed style brings its own fabric, not the last one's.
  const pickStyle = (id: string) => {
    setStyleId(id)
    setAllFabrics(false)
    const fs = id ? fabricsOfStyle.get(id) : undefined
    const one = fs?.size === 1 ? [...fs.keys()][0] : null
    if (!fabricItemId || filled === 'fabric') {
      setFabricItemId(one ?? '')
      setFilled(one ? 'fabric' : null)
    } else setFilled(null)
  }
  const pickFabric = (id: string) => {
    setFabricItemId(id)
    setAllStyles(false)
    const ss = id && applies === 'STYLE' ? stylesOfFabric.get(id) : undefined
    const one = ss?.size === 1 ? [...ss][0] : null
    // A draft for a new style is for that style: a fabric never picks another one.
    if (!draft && applies === 'STYLE' && (!styleId || filled === 'style')) {
      setStyleId(one ?? '')
      setFilled(one ? 'style' : null)
    } else setFilled(null)
  }
  const swap = (label: string, on: () => void) => (
    <button type="button" className="text-primary font-medium hover:underline" onClick={on}>
      {label}
    </button>
  )

  const set = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  /** What a process usually is: outside or not, a check or not, its rate, minutes and instructions. */
  const defaultsOf = (operationId: string, given?: Operation): Omit<Row, 'key'> => {
    const o = given ?? opById.get(operationId)
    return {
      operationId,
      departmentId: o?.departmentId,
      workstationId: '',
      contractorId: '',
      execution: o?.defaultExecution ?? 'IN_HOUSE',
      isQcStep: o?.kind === 'QC',
      // Every step starts as one nobody leaves out; it is marked "Can be skipped" by hand.
      skip: 'NEVER',
      ratePerPiece: o?.defaultExecution === 'OUTSOURCED' ? num(o?.jobWorkRate) : '',
      smv: num(o?.smv),
      instructions: o?.instructions ?? '',
    }
  }
  const pick = (key: string, operationId: string) => set(key, defaultsOf(operationId))
  const move = (i: number, d: -1 | 1) =>
    setRows((rs) => {
      const j = i + d
      if (j < 0 || j >= rs.length) return rs
      const next = [...rs]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
  /** Drops the dragged step where the one under the pointer is. */
  const moveTo = (fromKey: string, toKey: string) =>
    setRows((rs) => {
      const from = rs.findIndex((r) => r.key === fromKey)
      const to = rs.findIndex((r) => r.key === toKey)
      if (from < 0 || to < 0 || from === to) return rs
      const next = [...rs]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  const endDrag = () => {
    setDragKey(null)
    setOverKey(null)
    setArmed(null)
  }
  const addStep = () => setRows((rs) => [...rs, blank()])
  /**
   * A process added from the buttons goes where the Process Master's order
   * puts it — washing after stitching, packing last — and never before
   * cutting. A blank step left on the route is filled instead.
   */
  const addProcess = (operationId: string) =>
    setRows((rs) => {
      const row = { key: `n${++seq}`, ...defaultsOf(operationId) }
      const empty = rs.findIndex((r) => !r.operationId)
      if (empty >= 0) return rs.map((r, i) => (i === empty ? { ...row, key: r.key } : r))
      const mine = rank.get(operationId) ?? Infinity
      let at = rs.findIndex((r) => (rank.get(r.operationId) ?? Infinity) > mine)
      if (at === -1) at = rs.length
      if (at === 0 && opById.get(rs[0]?.operationId)?.kind === 'CUTTING' && opById.get(operationId)?.kind !== 'CUTTING') at = 1
      const next = [...rs]
      next.splice(at, 0, row)
      return next
    })
  const remove = (key: string) => {
    if (rows.length === 1) return
    setRows((rs) => rs.filter((r) => r.key !== key))
    if (openKey === key) setOpenKey(null)
  }

  const kinds = rows.map((r) => opById.get(r.operationId)?.kind)
  /*
   * Step 1 is not a cutting process (5 Dec 2026). Said in plain words, naming
   * the process: a database set up without the processes' kinds had Cutting
   * itself as "Other", and the form only said "The first step is cutting."
   * Where no process is marked as cutting yet and step 1 is plainly it, one
   * with the right to change the masters can mark it from here.
   */
  const first = opById.get(rows[0]?.operationId ?? '')
  const cutting = ops.filter((o) => o.kind === 'CUTTING')
  const mayMark = can('masters', 'edit')
  const markable = !cutting.length && first?.kind === 'OTHER' && !first.inactive && /cut/i.test(first.name) && mayMark ? first : null
  const notCutFirst =
    !first || first.kind === 'CUTTING'
      ? null
      : `${first.kind === 'OTHER' ? `“${first.name}” is not marked as a cutting process.` : `Step 1 is “${first.name}”, not cutting.`} A routing starts with cutting, where the pieces are made${
          cutting.length
            ? `: put ${cutting.map((o) => `“${o.name}”`).join(' or ')} first.`
            : markable
              ? '.'
              : mayMark
                ? ': put the cutting process first, and set its Kind to Cutting in Masters → Processes.'
                : ': ask whoever looks after the masters to set the cutting process’s Kind to Cutting in Masters → Processes.'
        }`
  const markCutting = async (o: Operation) => {
    setMarking(true)
    setError(null)
    try {
      await api.patch(`/masters/operations/${o.id}`, { kind: 'CUTTING' })
      setOps((os) => os.map((x) => (x.id === o.id ? { ...x, kind: 'CUTTING' } : x)))
      // Cutting makes the pieces, so it is never skipped.
      setRows((rs) => rs.map((r) => (r.operationId === o.id ? { ...r, skip: 'NEVER' } : r)))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Could not mark “${o.name}” as cutting. Is the API running?`)
    } finally {
      setMarking(false)
    }
  }
  const blocker = !name.trim()
    ? 'Give it a name.'
    : applies === 'STYLE' && !styleId && !draft
      ? 'Pick the style it is for.'
      : applies === 'CATEGORY' && !category.trim()
        ? 'Say which garment type it is the routing for.'
        : rows.some((r) => !r.operationId)
          ? 'Pick a process on every step, or take the empty step off.'
          : kinds[0] !== 'CUTTING'
            ? notCutFirst ?? 'Start with cutting: that is where the pieces are made.'
            : kinds.filter((k) => k === 'CUTTING').length > 1
              ? 'Cut once: only one cutting step.'
              : null
  const noCheck = rows.length > 0 && !rows.some((r, i) => r.isQcStep || kinds[i] === 'QC')
  const offRoute = rows.filter((r) => opById.get(r.operationId)?.inactive)

  // What is missing, box by box, once Save has been pressed: a red edge and a line under each.
  const missing = {
    name: tried && !name.trim(),
    style: tried && applies === 'STYLE' && !styleId && !draft,
    category: tried && applies === 'CATEGORY' && !category.trim(),
  }
  /**
   * Step 1 is not cutting, said in full under its row, the whole width of it.
   * When it can be marked here it is said at once — it is not a box left to
   * fill in — and otherwise once Save is pressed.
   */
  const cutNote = rows[0]?.operationId && kinds[0] !== 'CUTTING' && (tried || markable) ? notCutFirst ?? 'The first step is cutting.' : null
  /** A step's process box is wrong: none picked, the first step is not cutting, or cutting comes twice. */
  const stepProblem = (r: Row, i: number) =>
    i === 0 && cutNote
      ? first?.kind === 'OTHER'
        ? 'Not marked as cutting.'
        : 'Not a cutting process.'
      : !tried
        ? null
        : !r.operationId
          ? 'Pick a process, or take this step off.'
          : i > 0 && kinds[i] === 'CUTTING'
            ? 'Cutting is done once, as the first step.'
            : null
  const bad = (on: boolean | string | null) => (on ? 'border-red-500/70 ring-1 ring-red-500/30' : '')

  const save = async (reviewed = false) => {
    if (savingRef.current) return
    if (blocker) {
      // Not a silent grey button: mark what is missing, and take the eye to the first of it.
      setTried(true)
      setTimeout(() => {
        const first = document.querySelector<HTMLElement>('[data-routing-missing="true"]')
        first?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        first?.querySelector<HTMLElement>('input, button, textarea, [tabindex]')?.focus({ preventScroll: true })
      }, 0)
      return
    }
    // A draft for a new style is not saved here, so there is nothing yet to reuse in its place.
    if (!reviewed && reuseRef.current && !draft) {
      await reuseRef.current.checkBeforeSave(() => { void save(true) })
      return
    }
    savingRef.current = true
    setSaving(true)
    setError(null)
    // No code: the API makes one from the style.
    const payload = {
      ...(!isEdit ? { creationKey: creationKey.current, ...(source ? { copiedFromId: source.id, copiedFromVersion: source.version, copiedFromUpdatedAt: source.updatedAt } : {}) } : {}),
      name: name.trim(),
      styleId: applies === 'STYLE' ? styleId : null,
      category: applies === 'CATEGORY' ? category.trim() : null,
      fabricItemId: fabricItemId || null,
      notes: notes.trim() || null,
      isActive,
      steps: rows.map((r, i) => ({
        sequence: i + 1,
        operationId: r.operationId,
        departmentId: r.departmentId || opById.get(r.operationId)!.departmentId,
        workstationId: r.workstationId || null,
        contractorId: r.contractorId || null,
        execution: r.execution,
        skip: r.skip,
        isQcStep: r.isQcStep,
        smv: r.smv === '' ? null : Number(r.smv),
        ratePerPiece: r.ratePerPiece === '' ? null : Number(r.ratePerPiece),
        instructions: r.instructions.trim() || null,
      })),
    }
    if (draft) {
      // Handed back to the style form, saved with the style; for this style it takes the style's id there.
      const kept: Record<string, unknown> = { ...payload, styleId: null }
      if (!source?.id) {
        delete kept.copiedFromId
        delete kept.copiedFromVersion
        delete kept.copiedFromUpdatedAt
      }
      draft.onDone({
        payload: kept,
        forThisStyle: applies === 'STYLE',
        name: name.trim(),
        steps: rows.map((r) => opById.get(r.operationId)?.name ?? ''),
        sourceCode: source?.id ? (draft.sourceCode ?? source.code) : undefined,
      })
      savingRef.current = false
      setSaving(false)
      onClose()
      return
    }
    try {
      const res = isEdit && record ? await api.patch<{ message?: string }>(`/masters/routings/${record.id}`, payload) : await api.post<{ message?: string }>('/masters/routings', payload)
      onSaved(res.message ?? 'Routing saved.')
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save. Is the API running?')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const copyRouting = (from: Routing) => {
    setCreatingCopy(true)
    setSource(from)
    setName(`${from.name} - copy`)
    if (!draft?.forSample && !(applies === 'STYLE' && styleId) && !(applies === 'CATEGORY' && category)) {
      setApplies(from.styleId ? 'STYLE' : from.category ? 'CATEGORY' : 'ANY')
      setStyleId(from.styleId ?? '')
      setCategory(from.category ?? '')
    }
    setFabricItemId(from.fabricItemId ?? '')
    setNotes(from.notes ?? '')
    setIsActive(from.isActive)
    setRows(rowsOf(from.steps, true))
    setFilled(null)
    setAllStyles(true)
    setAllFabrics(true)
    setOpenKey(null)
    setError(null)
    setTried(false)
  }

  const unitsFor = (r: Row) => {
    const o = opById.get(r.operationId)
    const own = (source ?? record ?? preset?.from)?.steps?.find((s) => s.workstationId === r.workstationId)?.workstation
    const available = own && !units.some((u) => u.id === own.id)
      ? [...units, { ...own, departmentId: r.departmentId || o?.departmentId || '', type: own.type as Unit['type'] }]
      : units
    // A line tied to one process is offered for that process only; the rest for any of their department's.
    return available.filter(
      (u) =>
        (u.operationId ? u.operationId === r.operationId : u.departmentId === o?.departmentId) &&
        (r.execution === 'OUTSOURCED' ? u.type === 'JOB_WORK' : u.type === 'IN_HOUSE'),
    )
  }
  /** The contractors who take on this step's process. */
  const contractorsFor = (r: Row) => {
    const own = (source ?? record ?? preset?.from)?.steps?.find((s) => s.contractorId === r.contractorId)?.contractor
    const available = own && !contractors.some((c) => c.id === own.id) ? [...contractors, { ...own, operationIds: [r.operationId] }] : contractors
    return available.filter((c) => c.operationIds?.includes(r.operationId) || c.id === r.contractorId)
  }

  // The route's totals, for the line above the steps.
  const minutes = rows.reduce((t, r) => t + (Number(r.smv) || 0), 0)
  const outside = rows.filter((r) => r.execution === 'OUTSOURCED').length
  const notOnRoute = ops.filter((o) => !rows.some((r) => r.operationId === o.id))

  return (
    <FormFrame
      icon={Route}
      title={draft ? `New routing for ${draft.styleName}` : isEdit ? `Edit ${record?.name}` : 'New routing'}
      subtitle={
        draft
          ? `${draft.sourceCode ? `Starting from the steps of ${draft.sourceCode}. ` : ''}${
              draft.forSample
                ? 'Kept with the sample’s style form: on save, its steps fill the sample’s route in the specification, not Routing Masters.'
                : 'Kept with the style form: it goes into Routing Masters only when the style is saved.'
            }`
          : isEdit && record
          ? [
              `Version ${record.version}`,
              changed(record),
              record._count?.mos ? `${record._count.mos} ${record._count.mos === 1 ? 'order has' : 'orders have'} a copy of its steps, which a change here does not touch` : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : preset?.from
            ? `Starting from the steps of ${preset.from.code}. Change what this style does differently.`
            : 'The steps a garment goes through, in order. Orders take a copy when they are planned.'
      }
      width="max-w-7xl"
      layer={layer}
      // One place to save: the footer (8 Dec 2026).
      primaryInHeader={false}
      primary={
        <button
          type="button"
          className="btn-primary disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
          onClick={() => void save()}
          disabled={saving}
          title={blocker ?? undefined}
        >
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} {draft ? 'Use this routing' : isEdit ? 'Save routing' : 'Create routing'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      // "Offered on new orders" on the left, as Active is on the other forms, then what is missing or what Save does.
      footerNote={
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {/* A sample's routing is its route, never offered on orders: no tick. */}
          {!draft?.forSample && (
            <label className="text-foreground flex cursor-pointer select-none items-center gap-2 text-sm" title="Untick to stop using it; orders that have its steps keep them.">
              <input type="checkbox" className="accent-primary h-4 w-4" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
              Offered on new orders
            </label>
          )}
          {blocker ? (
            <span className="warn-text">{blocker}</span>
          ) : (
            <span>{draft?.forSample ? 'Fills the sample’s route when the style is saved' : draft ? 'Saved with the style' : isEdit ? 'Changes apply to future orders' : 'Saves as a new, independent routing'}</span>
          )}
        </span>
      }
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <RoutingReusePanel
        key={creationKey.current}
        ref={reuseRef}
        current={{
          style: styles.find((s) => s.id === styleId), fabric: fabricOptions.find((f) => f.id === fabricItemId),
          styleId: applies === 'STYLE' ? styleId : null, category: applies === 'CATEGORY' ? category : null, fabricItemId: fabricItemId || null,
          steps: rows.map((r, i) => ({ ...r, sequence: i + 1, departmentId: r.departmentId || opById.get(r.operationId)?.departmentId || '', smv: r.smv === '' ? null : Number(r.smv), ratePerPiece: r.ratePerPiece === '' ? null : Number(r.ratePerPiece), operation: opById.get(r.operationId), workstation: units.find((u) => u.id === r.workstationId) ?? (source ?? record ?? preset?.from)?.steps?.find((s) => s.workstationId === r.workstationId)?.workstation, contractor: contractors.find((c) => c.id === r.contractorId) ?? (source ?? record ?? preset?.from)?.steps?.find((s) => s.contractorId === r.contractorId)?.contractor })),
        }}
        revision={JSON.stringify({ name, notes, isActive })}
        excludeId={isEdit ? record?.id : source?.id}
        source={source} editing={isEdit} disabled={saving} allowCopy={mayAdd}
        onCopy={copyRouting}
        bar={false}
      />
      {isEdit && record?.copiedFrom && <p className="text-muted-foreground text-xs">Created from {record.copiedFrom.code} · v{record.copiedFrom.version} · {record.copiedFrom.name}</p>}
      {isEdit && record?.isLocked && (
        <p className="warn-text flex items-start gap-1.5 text-xs">
          <Lock size={13} className="mt-px shrink-0" /> Locked: its steps cannot change until it is unlocked.
        </p>
      )}

      <Section
        icon={Route}
        title="What it is for"
        // Starting from another routing: in this header, where the strip above it used to be (8 Dec 2026).
        actions={
          <div className="flex items-center gap-2">
            {source?.code && (
              <span className="text-muted-foreground hidden text-xs sm:inline">
                Copied from <span className="text-foreground font-medium">{source.code}</span> · v{source.version}
              </span>
            )}
            <button type="button" className="btn-secondary h-8 px-3 text-xs" disabled={saving || !mayAdd} onClick={() => reuseRef.current?.browse()}>
              <Copy size={13} /> {source?.code ? 'Choose another routing' : 'Create from Existing Routing'}
            </button>
          </div>
        }
      >
        {/* Name, what it is for and the fabric on one row on a wide screen, two by two on a narrow one. */}
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block" data-routing-missing={missing.name}>
            <span className="form-label">
              Name <Req />
            </span>
            <input
              className={cn('form-input', bad(missing.name))}
              value={name}
              placeholder="e.g. Shirt with washing"
              onChange={(e) => setName(e.target.value)}
              aria-invalid={missing.name || undefined}
              aria-required
            />
            {missing.name && <Missing>Give the routing a name.</Missing>}
          </label>
          <div className={draft?.forSample ? 'hidden' : undefined}>
            <span className="form-label">Used for</span>
            <div className="border-border bg-field flex h-[2.625rem] rounded-lg border p-0.5" role="radiogroup" aria-label="Which styles it is for">
              {APPLIES.map((a) => (
                <button
                  key={a.value}
                  type="button"
                  role="radio"
                  aria-checked={applies === a.value}
                  onClick={() => setApplies(a.value)}
                  className={cn('flex-1 whitespace-nowrap rounded-md px-1.5 py-1.5 text-xs font-medium transition-colors', applies === a.value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}
                >
                  {a.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            {applies === 'STYLE' && draft && (
              // The style being made on the form underneath: it has no id until it is saved.
              <div className="block">
                <span className="form-label">Style</span>
                <p className="form-input flex items-center gap-1.5 truncate">
                  <span className="text-foreground truncate font-medium">{draft.styleName}</span>
                  <span className="text-muted-foreground shrink-0 text-xs">· {draft.forSample ? 'this sample’s style' : 'this new style'}</span>
                </p>
              </div>
            )}
            {applies === 'STYLE' && !draft && (
              <label className="block" data-routing-missing={missing.style}>
                <span className="form-label">
                  Style <Req />
                </span>
                <SmartSelect
                  className={cn('form-input', bad(missing.style))}
                  value={styleId}
                  onChange={(e) => pickStyle(e.target.value)}
                  onCreate={mayAdd ? (typed) => setAdding({ kind: 'style', typed }) : undefined}
                  createNoun="style"
                >
                  <option value="">Pick the style…</option>
                  {shownStyles.map((s) => (
                    <option
                      key={s.id}
                      value={s.id}
                      data-sub={[s.category, fabricBom?.has(s.id) ? 'its BOM uses this fabric' : null].filter(Boolean).join(' · ') || undefined}
                    >
                      {s.code} — {s.name}
                    </option>
                  ))}
                </SmartSelect>
                {missing.style && <Missing>Pick the style it is for.</Missing>}
              </label>
            )}
            {applies === 'STYLE' && !draft && fabricItemId && filled !== 'fabric' && (
              <p className="text-muted-foreground mt-1 text-[11px]">
                {!fabricBom ? (
                  'No BOM uses this fabric yet, so every style is offered.'
                ) : allStyles ? (
                  <>Every style. {swap(`Only the ${fabricBom.size} whose BOM uses this fabric`, () => setAllStyles(false))}</>
                ) : (
                  <>
                    {fabricBom.size === 1 ? 'The style' : `The ${fabricBom.size} styles`} whose BOM uses this fabric. {swap('Show all styles', () => setAllStyles(true))}
                  </>
                )}
              </p>
            )}
            {applies === 'CATEGORY' && (
              <label className="block" data-routing-missing={missing.category}>
                <span className="form-label">
                  Garment type <Req />
                </span>
                <SmartSelect
                  className={cn('form-input', bad(missing.category))}
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  onCreate={(typed) => typed.trim() && setCategory(typed.trim())}
                  createNoun="garment type"
                >
                  <option value="">Pick the garment type…</option>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </SmartSelect>
                {missing.category && <Missing>Pick the garment type it is the routing for (Shirt, Trouser…).</Missing>}
              </label>
            )}
            {applies === 'ANY' && <p className="text-muted-foreground pt-6 text-xs">Followed by any style that has no routing of its own and none for its garment type.</p>}
          </div>
          <div>
          <label className="block">
            <span className="form-label">Fabric (optional)</span>
            <SmartSelect
              className="form-input"
              value={fabricItemId}
              onChange={(e) => pickFabric(e.target.value)}
              aria-label="Fabric"
              onCreate={
                mayAdd
                  ? () => {
                      setNewFabric(true)
                      if (!itemCategories.length)
                        void api
                          .get<{ data: Array<{ id: string; name: string; parentId: string | null }> }>('/masters/item-categories?limit=500')
                          .then((r) => setItemCategories(r.data))
                          .catch(() => {})
                    }
                  : undefined
              }
              createNoun="fabric"
            >
              <option value="">{fabricOptions.length ? 'Any fabric' : 'No fabric in stock records'}</option>
              {shownFabrics.map((f) => {
                const colors = styleBom?.get(f.id)
                return (
                  <option
                    key={f.id}
                    value={f.id}
                    // Its design and colour too, searched as well: same-name fabrics differ by them.
                    data-sub={[colors ? `On its BOM${colors.length ? ` · ${colors.join(', ')}` : ''}` : null, stockLine(f), itemShade(f) || null].filter(Boolean).join(' · ')}
                  >
                    {f.name}
                  </option>
                )
              })}
            </SmartSelect>
          </label>
          {(() => {
            const picked = fabricOptions.find((f) => f.id === fabricItemId)
            return picked && itemShade(picked) ? <p className="text-muted-foreground mt-1 text-[11px]">{itemShade(picked)}</p> : null
          })()}
          {applies === 'STYLE' && styleId && filled !== 'style' && (
            <p className="text-muted-foreground mt-1 text-[11px]">
              {!styleBom ? (
                'This style has no BOM yet, so every fabric is offered.'
              ) : allFabrics ? (
                <>Every fabric. {swap("Only this style's BOM fabrics", () => setAllFabrics(false))}</>
              ) : (
                <>
                  {styleBom.size === 1 ? "The fabric on this style's BOM." : `The ${styleBom.size} fabrics on this style's BOMs.`} {swap('Show all fabrics', () => setAllFabrics(true))}
                </>
              )}
              {fabricItemId && styleBom && !styleBom.has(fabricItemId) && <span className="warn-text"> The fabric picked is not on its BOM.</span>}
            </p>
          )}
          </div>
        </div>
      </Section>

      <Section
        icon={ListOrdered}
        title="Steps, in the order the garment moves"
        // How many steps and what they add up to, in the header (8 Dec 2026): "3 steps · 18 min/pc".
        actions={
          <div className="flex items-center gap-3">
            <span className="text-muted-foreground text-xs tabular-nums">
              {rows.length} {rows.length === 1 ? 'step' : 'steps'}
              {minutes > 0 ? ` · ${figure(minutes)} min/pc` : ''}
              {outside ? ` · ${outside} outside` : ''}
            </span>
            <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={addStep}>
              <Plus size={13} /> Blank step
            </button>
          </div>
        }
      >

        {/* The headings, on a wide screen; on a narrow one each box carries its own. */}
        <div className={cn('text-muted-foreground hidden gap-2 px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide lg:grid', COLS)}>
          <span>Step</span>
          <span>
            Process <Req />
          </span>
          <span>Done at</span>
          <span>Line or unit</span>
          <span>Contractor</span>
          <span className="text-right">Minutes / pc</span>
          <span>Skipping</span>
          <span className="sr-only">Move, details, remove</span>
        </div>

        <ol className="space-y-1.5" aria-label="Steps">
          {rows.map((r, i) => {
            const o = opById.get(r.operationId)
            const isCut = o?.kind === 'CUTTING'
            const isOpen = openKey === r.key
            const wrong = stepProblem(r, i)
            const extras = (r.isQcStep || o?.kind === 'QC' ? 1 : 0) + (r.instructions.trim() ? 1 : 0)
            return (
              <li
                key={r.key}
                draggable={armed === r.key}
                onDragStart={(e) => {
                  setDragKey(r.key)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragOver={(e) => {
                  if (!dragKey) return
                  e.preventDefault()
                  if (overKey !== r.key) setOverKey(r.key)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (dragKey) moveTo(dragKey, r.key)
                  endDrag()
                }}
                onDragEnd={endDrag}
                className={cn(
                  'bg-card rounded-lg border transition-colors',
                  !r.operationId ? 'border-amber-500/50' : o?.inactive ? 'border-red-500/40' : isOpen ? 'border-primary/60' : 'border-border',
                  overKey === r.key && dragKey && dragKey !== r.key && 'border-primary border-dashed',
                  dragKey === r.key && 'opacity-50',
                )}
              >
                <div className={cn('grid grid-cols-2 items-center gap-2 px-2 py-1.5 sm:grid-cols-4', COLS)}>
                  <div className="col-span-2 flex items-center gap-1 sm:col-span-4 lg:col-span-1">
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing"
                      onMouseDown={() => setArmed(r.key)}
                      onMouseUp={() => setArmed(null)}
                      aria-label={`Drag step ${i + 1} to move it`}
                      title="Drag to move"
                    >
                      <GripVertical size={15} />
                    </button>
                    <span className="text-primary font-mono text-sm font-semibold">{i + 1}</span>
                  </div>
                  <label className="col-span-2 block min-w-0 sm:col-span-4 lg:col-span-1" data-routing-missing={!!wrong}>
                    <span className="form-label lg:sr-only">
                      Process <Req />
                    </span>
                    <SmartSelect
                      className={cn('form-input h-9', bad(wrong))}
                      value={r.operationId}
                      onChange={(e) => pick(r.key, e.target.value)}
                      aria-label={`Step ${i + 1} process`}
                      onCreate={mayAdd ? (typed) => setAdding({ kind: 'process', rowKey: r.key, typed }) : undefined}
                      createNoun="process"
                    >
                      <option value="">Pick a process…</option>
                      {processOptions.map((op) => (
                        <option key={op.id} value={op.id} data-sub={op.department?.name ?? undefined}>
                          {op.inactive ? `${op.name} (switched off in the Routing Masters)` : op.name}
                        </option>
                      ))}
                    </SmartSelect>
                    {wrong && <Missing>{wrong}</Missing>}
                  </label>
                  <label className="block min-w-0">
                    <span className="form-label lg:sr-only">Done at</span>
                    <SmartSelect
                      className="form-input h-9"
                      value={r.execution}
                      disabled={isCut}
                      onChange={(e) => set(r.key, { execution: e.target.value as Execution, workstationId: '', contractorId: '' })}
                      aria-label={`Step ${i + 1} where it is done`}
                    >
                      <option value="IN_HOUSE">Our floor</option>
                      <option value="OUTSOURCED">Outside unit</option>
                    </SmartSelect>
                  </label>
                  <label className="block min-w-0">
                    <span className="form-label lg:sr-only">Line or unit</span>
                    <SmartSelect
                      className="form-input h-9"
                      value={r.workstationId}
                      onChange={(e) => set(r.key, { workstationId: e.target.value })}
                      aria-label={`Step ${i + 1} line or unit`}
                      onCreate={mayAdd && r.operationId ? (typed) => setAdding({ kind: 'line', rowKey: r.key, typed }) : undefined}
                      createNoun={r.execution === 'OUTSOURCED' ? 'outside unit' : 'line or table'}
                    >
                      <option value="">{r.execution === 'OUTSOURCED' ? 'Picked when sent' : 'Any line'}</option>
                      {unitsFor(r).map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </label>
                  <label className="block min-w-0">
                    <span className="form-label lg:sr-only">Contractor</span>
                    <SmartSelect
                      className="form-input h-9"
                      value={r.contractorId}
                      disabled={r.execution === 'OUTSOURCED'}
                      onChange={(e) => set(r.key, { contractorId: e.target.value })}
                      aria-label={`Step ${i + 1} contractor`}
                      onCreate={mayAdd && r.operationId && r.execution !== 'OUTSOURCED' ? (typed) => setAdding({ kind: 'contractor', rowKey: r.key, typed }) : undefined}
                      createNoun="contractor"
                      title={r.execution === 'OUTSOURCED' ? 'An outside unit is paid as the unit, not through a contractor' : 'Who does this step; add them under Routing Masters, Contractors'}
                    >
                      <option value="">{r.execution === 'OUTSOURCED' ? '—' : contractorsFor(r).length ? 'Any contractor' : 'None added yet'}</option>
                      {contractorsFor(r).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </label>
                  <label className="block min-w-0">
                    <span className="form-label lg:sr-only">Minutes / pc</span>
                    <StepInput
                      decimals
                      className="form-input h-9 text-right tabular-nums"
                      value={r.smv}
                      placeholder="—"
                      onValueChange={(v) => set(r.key, { smv: v })}
                      aria-label={`Step ${i + 1} standard minutes a piece`}
                      title="Standard minutes for one piece (SMV)"
                    />
                  </label>
                  <label className="col-span-2 block min-w-0 sm:col-span-2 lg:col-span-1">
                    <span className="form-label lg:sr-only">Skipping</span>
                    <SmartSelect
                      className="form-input h-9"
                      value={r.skip}
                      disabled={isCut}
                      onChange={(e) => set(r.key, { skip: e.target.value as Skip })}
                      aria-label={`Step ${i + 1} who may skip it`}
                      title={isCut ? 'Cutting makes the pieces, so it is never skipped' : SKIPS.find((s) => s.value === r.skip)?.help}
                    >
                      {r.skip === 'OPTIONAL' && <option value="OPTIONAL">Optional (legacy)</option>}
                      {SKIPS.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </SmartSelect>
                  </label>
                  <div className="col-span-2 flex items-center justify-end gap-0.5 sm:col-span-2 lg:col-span-1">
                    <button
                      type="button"
                      className={cn('btn-ghost relative p-1.5', isOpen && 'text-primary')}
                      onClick={() => setOpenKey(isOpen ? null : r.key)}
                      aria-expanded={isOpen}
                      aria-label={`Step ${i + 1} instructions and check`}
                      title="Instructions and check"
                    >
                      <ChevronDown size={15} className={cn('transition-transform', isOpen && 'rotate-180')} />
                      {extras > 0 && !isOpen && <span className="bg-primary absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full" aria-hidden />}
                    </button>
                    <button type="button" className="btn-ghost p-1" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move step ${i + 1} earlier`} title="Earlier">
                      <ArrowUp size={14} />
                    </button>
                    <button type="button" className="btn-ghost p-1" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`Move step ${i + 1} later`} title="Later">
                      <ArrowDown size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn-ghost text-muted-foreground hover:text-destructive p-1"
                      onClick={() => remove(r.key)}
                      disabled={rows.length === 1}
                      aria-label={`Remove step ${i + 1}`}
                      title="Take this step off"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {i === 0 && cutNote && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-2 pb-2 lg:pl-[3.75rem]">
                    <p className="min-w-0 flex-1 basis-72 text-xs font-medium text-red-500">{cutNote}</p>
                    {markable && (
                      <button type="button" className="btn-secondary h-8 shrink-0 whitespace-nowrap px-3 text-xs" disabled={marking || saving} onClick={() => void markCutting(markable)}>
                        {marking ? <Loader2 size={13} className="animate-spin" /> : <Scissors size={13} />} Mark “{markable.name}” as cutting
                      </button>
                    )}
                  </div>
                )}

                {/* What the row does not show, in a line — only when there is something: a
                    department other than the process's own name, a check, instructions. */}
                {o &&
                  !isOpen &&
                  (() => {
                    const dept = o.department?.name
                    const said = [
                      dept && dept.toLowerCase() !== o.name.toLowerCase() ? `Done by ${dept}` : null,
                      r.isQcStep || o.kind === 'QC' ? 'a check: pieces pass or fail here' : null,
                      r.instructions.trim() || null,
                      o.inactive ? 'switched off in the Routing Masters: change it or take the step off' : null,
                    ].filter(Boolean)
                    return said.length ? <p className="text-muted-foreground -mt-0.5 truncate px-2 pb-1.5 text-[11px] lg:pl-[3.75rem]">{said.join(' · ')}</p> : null
                  })()}

                {isOpen && (
                  <div className="border-border bg-secondary/30 grid gap-3 border-t px-3 py-3 md:grid-cols-[16rem_1fr] lg:pl-[3.75rem]">
                    <div className="space-y-2">
                      <p className="text-muted-foreground text-xs">
                        {o ? (
                          <>
                            Done by {o.department?.name ?? 'its department'}
                            {isCut ? ': makes the pieces and the bundles.' : '.'}
                            {r.execution === 'OUTSOURCED' ? ' Goes out on a job-work challan.' : ''}
                          </>
                        ) : (
                          'Pick the process for this step first.'
                        )}
                      </p>
                      <label className="border-border bg-card flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-xs">
                        <input type="checkbox" className="accent-primary mt-0.5" checked={r.isQcStep} onChange={(e) => set(r.key, { isQcStep: e.target.checked })} />
                        <span>
                          <span className="text-foreground block font-medium">A check</span>
                          <span className="text-muted-foreground">Pieces are passed or failed here, not made</span>
                        </span>
                      </label>
                    </div>
                    <label className="block">
                      <span className="form-label">Instructions for the floor</span>
                      <textarea
                        className="form-input text-xs"
                        rows={3}
                        value={r.instructions}
                        maxLength={500}
                        placeholder={isCut ? 'Lay face up; check shade lot before cutting' : 'What the department must know for this style'}
                        onChange={(e) => set(r.key, { instructions: e.target.value })}
                      />
                    </label>
                  </div>
                )}
              </li>
            )
          })}
        </ol>

        {/* Processes not yet on the route, one press each. */}
        {notOnRoute.length > 0 && (
          <div className="border-border mt-3 border-t pt-3">
            <p className="mb-1.5 text-xs">
              <span className="text-foreground font-semibold">Add a process</span>
              <span className="text-muted-foreground"> · it goes where the Routing Masters&apos; order puts it; move it if this style differs</span>
            </p>
            <div className="flex flex-wrap gap-1.5">
              {notOnRoute.map((op) => (
                <button
                  key={op.id}
                  type="button"
                  onClick={() => addProcess(op.id)}
                  className="border-border bg-card text-foreground hover:border-primary/60 hover:text-primary flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
                  title={op.department?.name ?? undefined}
                >
                  <Plus size={12} /> {op.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* What needs a look, as a notice under the steps (8 Dec 2026). */}
        {offRoute.length > 0 && (
          <p className="mt-3 flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-600">
            <Info size={14} className="mt-px shrink-0" />
            <span>
              {offRoute.map((r) => opById.get(r.operationId)?.name).join(', ')} {offRoute.length === 1 ? 'is' : 'are'} switched off in the Routing Masters. Take{' '}
              {offRoute.length === 1 ? 'it' : 'them'} off the route, or pick another process.
            </span>
          </p>
        )}
        {noCheck && (
          <p className="warn-text mt-3 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
            <Info size={14} className="mt-px shrink-0" /> There is no check on this route, so pieces reach finished goods without one.
          </p>
        )}
      </Section>

      {/* Notes in a section of its own, as on the other forms (8 Dec 2026). */}
      <Section icon={StickyNote} title="Notes">
        <textarea className="form-input" rows={2} value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} aria-label="Notes" placeholder="Anything the floor should know about this routing" />
      </Section>

      {adding?.kind === 'style' && (
        <MasterFormDialog<StyleOption & { id: string }>
          open
          stacked
          onClose={() => setAdding(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            setStyles((ss) => [...ss, row])
            setStyleId(row.id)
          }}
          resource="styles"
          fields={styleFormFields}
          initialValues={{ ...(adding.typed ? { name: adding.typed } : {}), isActive: true }}
          title="Style"
          columns={4}
          wide
        />
      )}
      {adding?.kind === 'process' && (
        <MasterFormDialog<Operation>
          open
          stacked
          onClose={() => setAdding(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            setOps((os) => [...os, row])
            if (adding.rowKey) set(adding.rowKey, defaultsOf(row.id, row))
          }}
          resource="operations"
          fields={processFormFields}
          initialValues={{ ...(adding.typed ? { name: adding.typed } : {}), isActive: true }}
          title="Process"
          columns={3}
        />
      )}
      {adding?.kind === 'line' &&
        (() => {
          const step = rows.find((x) => x.key === adding.rowKey)
          const o = step ? opById.get(step.operationId) : undefined
          return (
            <MasterFormDialog<Unit>
              open
              stacked
              onClose={() => setAdding(null)}
              onSaved={() => {}}
              onCreated={(row) => {
                setUnits((us) => [...us, row])
                // Picked on the step when it fits it: its process (or department) and where it is done.
                const fits =
                  step &&
                  (row.operationId ? row.operationId === step.operationId : row.departmentId === o?.departmentId) &&
                  (step.execution === 'OUTSOURCED' ? row.type === 'JOB_WORK' : row.type === 'IN_HOUSE')
                if (fits && adding.rowKey) set(adding.rowKey, { workstationId: row.id })
              }}
              resource="workstations"
              fields={lineFormFields}
              initialValues={{
                ...(adding.typed ? { name: adding.typed } : {}),
                departmentId: o?.departmentId ?? '',
                operationId: step?.operationId ?? '',
                type: step?.execution === 'OUTSOURCED' ? 'JOB_WORK' : 'IN_HOUSE',
                isActive: true,
              }}
              title="Line"
              columns={4}
              wide
            />
          )
        })()}
      {adding?.kind === 'contractor' &&
        (() => {
          const step = rows.find((x) => x.key === adding.rowKey)
          return (
            <MasterFormDialog<Contractor>
              open
              stacked
              onClose={() => setAdding(null)}
              onSaved={() => {}}
              onCreated={(row) => {
                setContractors((cs) => [...cs, row])
                if (step && row.operationIds?.includes(step.operationId) && adding.rowKey) set(adding.rowKey, { contractorId: row.id })
              }}
              resource="contractors"
              fields={contractorFormFields}
              initialValues={{ ...(adding.typed ? { name: adding.typed } : {}), operationIds: step?.operationId ? [step.operationId] : [], isActive: true }}
              title="Contractor"
              columns={3}
            />
          )
        })()}
      {newFabric && (
        <NewItemDialog
          categories={itemCategories}
          categoryId={itemCategories.find((c) => !c.parentId && /fabric/i.test(c.name))?.id}
          onClose={() => setNewFabric(false)}
          onCreated={(item: NewItem) => {
            setNewFabric(false)
            // The saved item as the master sends it back, with the design and colour typed for it.
            const shade = item as NewItem & ShadeFields
            setFabrics((fs) => [
              ...fs,
              { id: item.id, code: item.code, name: item.name, designNo: shade.designNo ?? null, color: shade.color ?? null, styleId: shade.styleId ?? null, uom: item.uom?.symbol ?? '', onHand: 0, customers: 0 },
            ])
            setFabricItemId(item.id)
          }}
        />
      )}
    </FormFrame>
  )
}

/** The red star beside a box that must be filled. */
function Req() {
  return (
    <span className="text-red-400" aria-hidden>
      *
    </span>
  )
}

/** What is missing in a box, under it, once Save has been pressed. */
function Missing({ children }: { children: React.ReactNode }) {
  return <span className="mt-1 block text-[11px] font-medium text-red-500">{children}</span>
}
