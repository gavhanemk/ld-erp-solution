'use client'
import { BomReusePanel, type BomReuseHandle } from './BomReusePanel'
// Loaded when first opened: a new routing for this style, made over this form.
const RoutingFormDialog = dynamic(() => import('./RoutingFormDialog').then((m) => m.RoutingFormDialog), { ssr: false })
// Loaded when first opened: an item's own Variants window, to add a colour Split by colour did not find.
const ItemVariantsDialog = dynamic(() => import('./ItemVariantsDialog').then((m) => m.ItemVariantsDialog), { ssr: false })
import { nextBomVersion } from './bomVersion'
import { ColourPicker } from '@/components/sales/ColourPicker'
import { Dot } from '@/components/purchase/VariantChips'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import {
  ClipboardCheck,
  CheckCircle2,
  Loader2,
  AlertCircle,
  Plus,
  Trash2,
  Box,
  Layers,
  FileText,
  Save,
  Shirt,
  Cylinder,
  CircleDot,
  Tag,
  Package,
  Scissors,
  ArrowLeft,
  ArrowRight,
  Check,
  Users,
  Factory,
  Truck,
  IndianRupee,
  Equal,
  Ruler,
  Palette,
  type LucideIcon,
} from 'lucide-react'
import { api, ApiError, can, masterResource, type Paginated } from '@/lib/api'
import { cn, formatDate, formatRupees } from '@/lib/utils'
import { fetchEveryPage } from '@/lib/export'
import { itemShade, type ShadeFields } from '@/lib/items'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { itemFormFields, ITEM_TYPE_LABEL } from '@/components/masters/itemFormFields'
import { processFormFields } from '@/components/masters/processFormFields'
import { BomReviewDialog } from '@/components/masters/BomReviewDialog'

export interface BomLineSize {
  id?: string
  sizeId: string
  qtyPerUnit: number | string
  effectiveQty?: number | string
  totalCost?: number | string | null
  size?: { id: string; code: string; label: string; sequence: number }
}

export interface BomLine {
  id?: string
  componentItemId: string
  component?: string | null
  departmentId?: string | null
  department?: { id: string; code: string; name: string } | null
  qtyPerUnit: number | string
  wastagePercent: number | string
  effectiveQty?: number | string
  unitCost?: number | string | null
  totalCost?: number | string | null
  notes?: string | null
  sizes?: BomLineSize[]
  /** The BOM colours it is for (21 Dec 2026); none = every colour, a common material. */
  colors?: string[]
  /** With its design and colour (ShadeFields): several fabric items share a name. */
  componentItem?: ShadeFields & {
    id: string
    code: string
    name: string
    standardRate: string | number | null
    uom?: { symbol: string } | null
  }
}

/** One labour, job work or overhead row of a BOM's costing. */
export interface BomCostLine {
  id?: string
  kind: 'LABOUR' | 'JOB_WORK' | 'OVERHEAD'
  name: string
  departmentId?: string | null
  department?: { id: string; code: string; name: string } | null
  basis: 'PER_PIECE' | 'PERCENT'
  value: number | string
  amount: number | string
  sortOrder?: number
}

export interface RoutingStepBrief {
  id: string
  sequence: number
  isQcStep: boolean
  ratePerPiece: number | string | null
  smv: number | string | null
  operation?: { id: string; name: string; code: string }
  department?: { id: string; name: string }
  workstation?: { id: string; name: string; type: string } | null
}

export interface Bom {
  /** A released sample round was made from it (16 Dec 2026): a change is made on a new version. */
  sampleRecord?: boolean
  copiedFromId?: string | null
  copiedFrom?: { id: string; version: string; color: string | null; style: { code: string; name: string } } | null
  id: string
  styleId: string
  /** Its first colour. Blank only on BOMs made before colour was recorded. */
  color: string | null
  /** Every colour it is for (8 Dec 2026: one BOM for several colours). */
  colors?: string[]
  version: string
  status: string
  isActive: boolean
  /** Material only. */
  totalCost: string | number | null
  /**
   * The costing below is sent only to people who may approve masters. For
   * everyone else these fields are simply absent.
   */
  labourCost?: string | number | null
  /** Outside processes, rupees for one piece (owner, 14 Dec 2026). */
  jobWorkCost?: string | number | null
  overheadCost?: string | number | null
  costPerPiece?: string | number | null
  /** A share of the selling price: 20 means cost ÷ 0.80. */
  marginPercent?: string | number | null
  /** Before GST, rounded up to the rupee. */
  sellingPrice?: string | number | null
  pricedBy?: { id: string; name: string } | null
  pricedAt?: string | null
  costLines?: BomCostLine[]
  /** Each colour's cost (and own price), on a BOM whose lines differ by colour (21 Dec 2026). */
  colourCosts?: Array<{ colour: string; materialCost: string | number | null; costPerPiece: string | number | null; marginPercent: string | number | null; sellingPrice: string | number | null }>
  notes: string | null
  routingId: string | null
  baseSizeId: string | null
  style?: {
    id: string
    code: string
    name: string
    brandType: string
    sizeGroupId: string | null
    colors: string[]
    /** DEVELOPMENT: a sample's BOM, approved after its handover (16 Dec 2026). */
    stage?: string
    /** The BOM's brand: its style's. A BOM has none of its own. */
    brand?: { id: string; name: string } | null
  }
  baseSize?: { id: string; code: string; label: string } | null
  approvedBy?: { id: string; name: string } | null
  approvedAt?: string | null
  /** Who made it, and who changed it last — empty on BOMs from before 16 Dec 2026 that nobody has touched since. */
  createdBy?: { id: string; name: string } | null
  createdAt?: string | null
  updatedBy?: { id: string; name: string } | null
  updatedAt?: string | null
  routing?: { id: string; code: string; name: string; steps?: RoutingStepBrief[] } | null
  lines?: BomLine[]
}

/** An item as /masters/items sends it, with its design and colour (ShadeFields). */
interface ItemOption extends ShadeFields {
  id: string
  code: string
  name: string
  type?: string
  standardRate?: string | number | null
  uom?: { symbol: string } | null
  category?: { id?: string; name: string; parentId?: string | null; parent?: { id: string; name: string } | null } | null
  /** The process that normally uses this item, from the Items master. */
  departmentId?: string | null
  /** A colour or size variant's parent (FAB-002 for FAB-002/WT): Split by colour finds its siblings. */
  parentItemId?: string | null
  parentItem?: { id: string; code: string; name: string } | null
}

/** A category from Masters → Item Categories; a main category's group says which tab of Items it is. */
interface CategoryOption {
  id: string
  name: string
  parentId: string | null
  itemGroup?: string
  /** The process that uses what is filed here (Fabric → Cutting), set on the category. */
  departmentId?: string | null
}

// A BOM says what goes into one piece, so it offers everything except a
// finished good itself — a finished good is what a BOM produces, not a
// component of another one. Kept as the Items master's own type list, less
// FINISHED_GOOD, so a new item type lands here on its own — and less a fixed
// asset: a machine makes the garment, it is not part of it.
const COMPONENT_TYPES = Object.keys(ITEM_TYPE_LABEL).filter((t) => t !== 'FINISHED_GOOD' && t !== 'FIXED_ASSET').join(',')

/** An item's main category and sub-category: a category with a parent is a sub-category. */
const placeOf = (it: ItemOption | undefined) => {
  const c = it?.category
  if (!c?.id) return { main: '', sub: '' }
  return c.parentId || c.parent ? { main: c.parent?.id ?? c.parentId ?? '', sub: c.id } : { main: c.id, sub: '' }
}

interface StyleOption {
  id: string
  code: string
  name: string
  colors: string[]
  /** The style's size run: what base size and size-wise quantities offer. */
  sizeGroupId?: string | null
  /** The style's brand, which is the BOM's too: a BOM has no brand of its own. */
  brand?: { id: string; name: string } | null
}

/** A size of the style's run, in its order. */
interface SizeOption {
  id: string
  code: string
  label: string
}

/** A process from Routing Masters: what a labour row is paid for, and the department that does it. */
interface ProcessOption {
  id: string
  name: string
  departmentId: string | null
}

interface DepartmentOption {
  id: string
  code: string
  name: string
  /** Has a process under Routing Masters: the floor works in it. Accounts or Store do not. */
  isProcess?: boolean
}

/** A routing as the list returns it, with the steps "Fill from routing" copies. */
interface RoutingOption {
  id: string
  code: string
  name: string
  steps?: Array<{
    sequence: number
    ratePerPiece: number | string | null
    /** Done on our floor, or sent to an outside unit: a labour row, or a job work row. */
    execution?: 'IN_HOUSE' | 'OUTSOURCED'
    departmentId?: string
    department?: { id: string; name: string } | null
    operation?: { name: string } | null
  }>
}

interface Props {
  open: boolean
  onClose: () => void
  onSaved: (message?: string) => void
  record?: Bom | null
  /**
   * The step to open on. A quotation opens a BOM straight on Pricing, since
   * the price is what it came to change. Only for people who may cost; anyone
   * else always starts on the materials.
   */
  startStep?: 1 | 2 | 3
  /**
   * A new BOM started from an order line (16 Dec 2026, the owner: make the
   * BOM without leaving the sales order or MO): its style already picked,
   * every one of the style's colours ticked the same as from Masters (17 Dec
   * 2026, the owner: "style wise bom not colour wise" — a BOM made from one
   * coloured line is not that colour's alone unless it is later narrowed by
   * hand). Ignored when a record is given.
   */
  forStyleId?: string
  /**
   * Opened over another dialog (a quotation). The form frame already sits
   * above the one behind it; kept so the caller's prop still type-checks.
   */
  stacked?: boolean
  /**
   * Opened from a sample (16 Dec 2026, part 2): its development style, which
   * the Masters style list (production styles only) does not hold.
   */
  presetStyle?: { id: string; code: string; name: string; colors: string[]; sizeGroupId?: string | null; brand?: { id: string; name: string } | null }
  /** The style cannot be changed: a sample's BOM is its own style's. */
  lockStyle?: boolean
  /** The colours a new BOM starts with: the sample's colours that have no BOM yet. */
  presetColours?: string[]
  /** The BOM as saved, a new version made by revising included. */
  onSavedBom?: (bom: Bom) => void
  /** From a sample: no new routing (a style in sampling has none), no approving yet. */
  forSample?: boolean
}

/** Every BOM save answers with the BOM as it now stands, and sometimes a word about it. */
interface SaveResponse {
  success: boolean
  message?: string
  data: Bom
}

/**
 * What an older line was saved with that this form no longer asks for: the
 * part it goes into, a wastage percent, a note, and quantities by size. None of
 * it is shown, but all of it is sent back as it came, so opening and saving an
 * old BOM does not quietly wipe it or change what it costs.
 */
interface CarriedOver {
  component: string | null
  wastagePercent: number
  notes: string | null
  sizes: { sizeId: string; qtyPerUnit: number }[]
}

const nothingCarried: CarriedOver = { component: null, wastagePercent: 0, notes: null, sizes: [] }

/** What the form holds while it is being typed, before it becomes a payload. */
interface EditLine {
  /** A stable React key, so a line added mid-list does not take over the next line's inputs. */
  rowKey: number
  /**
   * The category and sub-category the item is picked from. On screen only, to
   * narrow the item list: the BOM saves the item, and the item has its own.
   */
  categoryId: string
  subCategoryId: string
  componentItemId: string
  /**
   * The department that draws it from the store. Nothing reads it yet; it is
   * asked for now because production orders are to raise one store request per
   * department from the BOM, and every BOM typed without it would need opening
   * again then. Blank is allowed but outlined.
   */
  departmentId: string
  qtyPerUnit: string
  unitCost: string
  carried: CarriedOver
  /** The BOM colours this line is for (21 Dec 2026); none = every colour, a common material. */
  colors: string[]
  /**
   * On screen only: a line Split by colour made for a colour whose variant of
   * the fabric does not exist yet. It waits, amber, for the variant to be made
   * in the item's own Variants window.
   */
  pending?: { parentId: string; parentCode: string; colour: string }
}

/** A labour, job work or overhead row while it is being typed. */
interface EditCostRow {
  rowKey: number
  kind: 'LABOUR' | 'JOB_WORK' | 'OVERHEAD'
  name: string
  departmentId: string
  basis: 'PER_PIECE' | 'PERCENT'
  value: string
}

let nextRowKey = 0

const emptyLine = (): EditLine => ({
  rowKey: nextRowKey++,
  categoryId: '',
  subCategoryId: '',
  componentItemId: '',
  departmentId: '',
  qtyPerUnit: '',
  unitCost: '',
  carried: nothingCarried,
  colors: [],
})

/** Colours compared the way the server does: trimmed, any case. */
const colourKey = (c: string) => c.trim().toLowerCase()
/** Whether a line is for this colour: a common line, or one naming it (the server's lineForColour). */
const lineIsFor = (line: { colors: string[] }, colour: string) =>
  line.colors.length === 0 || line.colors.some((c) => colourKey(c) === colourKey(colour))

const emptyCostRow = (kind: EditCostRow['kind']): EditCostRow => ({
  rowKey: nextRowKey++,
  kind,
  name: '',
  departmentId: '',
  basis: 'PER_PIECE',
  value: '',
})

const round = (n: number, dp: number) => Number(n.toFixed(dp))

/** The materials as they would be saved: what tells a change from none. */
const materialsKey = (ls: EditLine[], baseSizeId = '', routingId = '') =>
  JSON.stringify([
    baseSizeId,
    routingId,
    ...ls
      .filter((l) => l.componentItemId && l.qtyPerUnit.trim() !== '')
      .map((l) => [
        l.componentItemId,
        l.departmentId || '',
        Number(l.qtyPerUnit),
        l.unitCost.trim() === '' ? null : Number(l.unitCost),
        l.carried.wastagePercent,
        l.carried.component ?? '',
        l.carried.notes ?? '',
        l.carried.sizes,
        l.colors.map(colourKey).sort(),
      ]),
  ])

/** The labour, job work and overheads as they would be saved. */
const costingKey = (rows: EditCostRow[]) =>
  JSON.stringify(
    rows
      .filter((r) => r.name.trim() !== '' || r.value.trim() !== '')
      .map((r) => [r.kind, r.name.trim(), r.departmentId || '', r.kind !== 'OVERHEAD' ? 'PER_PIECE' : r.basis, Number(r.value)]),
  )

/**
 * The same sums the server does, so the figure on screen is the figure that
 * will be saved. Margin is a share of the selling price, rounded to the paisa
 * first so an exact division is not pushed up a rupee, then up to the rupee.
 */
const priceFromMargin = (cost: number, margin: number) =>
  Math.ceil(round(cost / (1 - margin / 100), 2))
const marginFromPrice = (cost: number, price: number) => round(((price - cost) / price) * 100, 2)

/** Shows a stored decimal the way it was typed: 20, not 20.00. */
const plain = (v: unknown) => (v === null || v === undefined || v === '' ? '' : String(Number(v)))

/**
 * A picture of what kind of thing a line is, so a long list can be scanned
 * without reading every name. Read from the item's category, then its type;
 * anything unrecognised gets a plain box.
 */
function itemIcon(item?: ItemOption): LucideIcon {
  const kind = `${item?.category?.name ?? ''} ${item?.type ?? ''}`.toLowerCase()
  if (kind.includes('fabric')) return Shirt
  if (kind.includes('thread')) return Cylinder
  if (kind.includes('button') || kind.includes('fastener')) return CircleDot
  if (kind.includes('label') || kind.includes('tag')) return Tag
  if (kind.includes('pack')) return Package
  if (kind.includes('trim')) return Scissors
  return Box
}

/** The same three of the six fixed status colours the BOM list uses. */
const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  DRAFT: { label: 'Draft', cls: 'badge-info' },
  APPROVED: { label: 'Approved', cls: 'badge-success' },
  OBSOLETE: { label: 'Obsolete', cls: 'badge-neutral' },
}

type Step = 1 | 2 | 3

const STEPS: Array<{ id: Step; label: string; hint: string }> = [
  { id: 1, label: 'Materials', hint: 'What goes into one piece' },
  { id: 2, label: 'Costing', hint: 'Labour, job work and overheads' },
  { id: 3, label: 'Pricing', hint: 'Selling price' },
]

/**
 * A BOM is made in three steps: what one piece is made of, what else it costs
 * to make (labour and overhead), and what it sells for. Each step saves before
 * moving on, so somebody can stop after the materials and come back.
 *
 * Costing and pricing are for people who may approve masters. Everyone else
 * sees only the first step — exactly the form they had before — and the API
 * leaves labour, overhead, margin and price out of what it sends them.
 *
 * Approving locks the materials and the costing. The price stays open: cost is
 * a fact about how the garment is made, price is a commercial call that moves
 * with each buyer.
 */
export function BomFormDialog({
  open,
  onClose,
  onSaved: onSavedMessage,
  record,
  startStep = 1,
  forStyleId,
  presetStyle,
  lockStyle = false,
  presetColours,
  onSavedBom,
  forSample = false,
}: Props) {
  // Every save tells the caller its message, and a sample the BOM as saved.
  const saved = (res: { message?: string; data: Bom }) => {
    onSavedBom?.(res.data)
    onSavedMessage(res.message)
  }
  const onSaved = onSavedMessage
  // A sample's draft is approved after its handover: saved, the form just closes.
  const draftSaved = (b: Bom) => (forSample ? onClose() : setSavedDraft(b))
  // Costing and pricing: for those who may approve BOMs and see costs & margins (Role access).
  const canCost = can('masters', 'approve') && can('masters.costing', 'view')

  const [styles, setStyles] = useState<StyleOption[]>([])
  const [items, setItems] = useState<ItemOption[]>([])
  // Masters → Item Categories: every sub-category is offered, not only those that already have items.
  const [categories, setCategories] = useState<CategoryOption[]>([])
  /**
   * A new item being made from a component line's dropdown, in the Items
   * master's own form over this one. Saved, it is in Masters → Items like any
   * other, and goes into that line.
   */
  const [addingItem, setAddingItem] = useState<{ rowKey: number; typed: string } | null>(null)
  const mayAddItem = can('masters', 'create')
  const [departments, setDepartments] = useState<DepartmentOption[]>([])
  // What the material lines' Process and the labour rows' Department offer: the
  // departments that are processes (not Accounts, HR & Admin or Store), and the
  // one a line already holds even when it is not, so an older BOM still shows it.
  const processChoices = (current: string | null | undefined) =>
    departments.filter((d) => d.isProcess || (Boolean(current) && d.id === current))
  /** The processes in Routing Masters, in floor order: the labour rows' Work. */
  const [processes, setProcesses] = useState<ProcessOption[]>([])
  /** A new process being added from a labour row, in the Routing Masters form over this one. */
  const [addingProcess, setAddingProcess] = useState<{ rowKey: number; typed: string } | null>(null)
  const [routings, setRoutings] = useState<RoutingOption[]>([])
  /**
   * Base size and routing (12 Dec 2026). Both optional. The base size is the
   * size the line quantities are for; with it, a line can have its own
   * quantity for other sizes. The routing is the style's order of work, picked
   * here or made here.
   */
  const [baseSizeId, setBaseSizeId] = useState('')
  const [routingId, setRoutingId] = useState('')
  const [styleSizes, setStyleSizes] = useState<SizeOption[]>([])
  const [styleRoutings, setStyleRoutings] = useState<RoutingOption[]>([])
  const [routingReload, setRoutingReload] = useState(0)
  const [makingRouting, setMakingRouting] = useState(false)
  /** The lines whose size-wise quantities are open, by row key. */
  const [sizesOpen, setSizesOpen] = useState<Set<number>>(new Set())
  const [gstRate, setGstRate] = useState<number | null>(null)

  // The BOM as the server last returned it. It starts as the record being
  // edited, and becomes the new BOM once the first step has saved one.
  const reuseRef = useRef<BomReuseHandle>(null)
  const [copySource, setCopySource] = useState<Bom | null>(null)
  const [copyVersion, setCopyVersion] = useState(0)
  const [current, setCurrent] = useState<Bom | null>(null)
  const [step, setStep] = useState<Step>(1)
  /** The top of the window's body: each step opens there, not where the last one was scrolled to. */
  const topRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    topRef.current?.scrollIntoView({ block: 'start' })
  }, [step])

  const [styleId, setStyleId] = useState('')
  /*
   * Every colour of the style this BOM is for, ticked (8 Dec 2026, the owner:
   * one BOM for all of them, not a BOM per colour). The first is its colour,
   * which the rest of this form goes by as before.
   */
  const [colours, setColours] = useState<string[]>([])
  const color = colours[0] ?? ''
  const setColor = (c: string) => setColours(c ? [c] : [])
  // The style whose colours a new BOM was started with, all ticked: once per style picked.
  const defaultedFor = useRef('')
  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState<EditLine[]>([emptyLine()])
  // The line a row's + button just added, which takes the cursor.
  const [addedKey, setAddedKey] = useState<number | null>(null)
  // Split by colour (21 Dec 2026): the line being split while its variants are looked up,
  // and the item whose own Variants window is open over this form to add a missing colour.
  const [splitting, setSplitting] = useState<number | null>(null)
  const [variantsFor, setVariantsFor] = useState<{ id: string; code: string } | null>(null)

  const [costRows, setCostRows] = useState<EditCostRow[]>([])
  const [routingPick, setRoutingPick] = useState('')

  const [margin, setMargin] = useState('')
  const [price, setPrice] = useState('')
  // Whichever of the two was typed last is the one sent, so the price saved is
  // the one the person chose rather than one worked back and forth.
  const [priceSource, setPriceSource] = useState<'margin' | 'price'>('margin')

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const isEdit = Boolean(current)
  /** Retired: kept for the record, changed no more. */
  const frozen = Boolean(current && current.status === 'OBSOLETE')
  /**
   * Approved and in use: open to change, but a change to its materials or
   * costing is saved as a new version (a draft), so orders and MOs made from
   * this one keep it. Its price and notes change on this one.
   */
  const revising = current?.status === 'APPROVED' || !!current?.sampleRecord
  /** The materials, costing and notes as opened, to tell a change from none. */
  const [baseline, setBaseline] = useState<{ materials: string; costing: string; notes: string } | null>(null)
  /** The version a new draft was made from, while it waits for approval. */
  const [revisedFrom, setRevisedFrom] = useState<string | null>(null)
  /** Saved as a draft: Review and approve now, or later. */
  const [savedDraft, setSavedDraft] = useState<Bom | null>(null)
  const [reviewing, setReviewing] = useState<string | null>(null)
  const mayApprove = can('masters', 'approve')

  useEffect(() => {
    if (!open) return

    setCopySource(null)
    setCopyVersion(v => v + 1)
    setCurrent(record ?? null)
    setStep(canCost ? startStep : 1)
    setStyleId(record?.styleId ?? forStyleId ?? presetStyle?.id ?? '')
    // Its colours, the first first; a BOM from before has its one colour.
    // Fresh, a sample's own preset (its colours with no BOM yet) if one was
    // given; otherwise left for the effect below to tick every one of the
    // style's own, once the style resolves.
    setColours(record ? [...new Set([record.color ?? '', ...(record.colors ?? [])].filter((c) => c.trim()))] : (presetColours ?? []).filter((c) => c.trim()))
    defaultedFor.current = ''
    setNotes(record?.notes ?? '')
    setAddedKey(null)
    const startLines: EditLine[] = record?.lines?.length
      ? record.lines.map((l) => ({
          rowKey: nextRowKey++,
          // Filled from the item once the item list is in.
          categoryId: '',
          subCategoryId: '',
          componentItemId: l.componentItemId,
          departmentId: l.departmentId ?? '',
          qtyPerUnit: String(l.qtyPerUnit),
          unitCost: l.unitCost != null ? String(l.unitCost) : '',
          carried: {
            component: l.component ?? null,
            wastagePercent: Number(l.wastagePercent ?? 0),
            notes: l.notes ?? null,
            sizes: (l.sizes ?? []).map((s) => ({ sizeId: s.sizeId, qtyPerUnit: Number(s.qtyPerUnit) })),
          },
          colors: l.colors ?? [],
        }))
      : [emptyLine()]
    const startRows: EditCostRow[] = (record?.costLines ?? []).map((c) => ({
      rowKey: nextRowKey++,
      kind: c.kind,
      name: c.name,
      departmentId: c.departmentId ?? '',
      basis: c.basis,
      value: plain(c.value),
    }))
    setLines(startLines)
    setCostRows(startRows)
    setBaseSizeId(record?.baseSizeId ?? '')
    setRoutingId(record?.routingId ?? '')
    setSizesOpen(new Set())
    setMakingRouting(false)
    setBaseline({
      materials: materialsKey(startLines, record?.baseSizeId ?? '', record?.routingId ?? ''),
      costing: costingKey(startRows),
      notes: record?.notes ?? '',
    })
    setRevisedFrom(null)
    setSavedDraft(null)
    setReviewing(null)
    setMargin(plain(record?.marginPercent))
    setPrice(plain(record?.sellingPrice))
    setPriceSource('margin')
    setRoutings([])
    setRoutingPick('')
    setError(null)
    setNotice(null)
    setFieldErrors({})

    void Promise.all([
      // Production styles only: a BOM is made when a style's sample is handed over.
      fetchEveryPage<StyleOption>(page => `/masters/styles?limit=200&active=true&stage=PRODUCTION&page=${page}`).then(r => ({ data: r.rows })),
      // Stockable only: an item with colour/size variants is issued as one of them, never itself.
      fetchEveryPage<ItemOption>((page) => `/masters/items?limit=200&active=true&stockable=true&type=${COMPONENT_TYPES}&page=${page}`).then((r) => ({ data: r.rows })),
      masterResource<DepartmentOption>('departments').list({ limit: 200, active: true }),
      masterResource<ProcessOption>('operations')
        .list({ limit: 300, active: true, sort: 'sortOrder', order: 'asc' })
        .catch(() => ({ data: [] as ProcessOption[] })),
      // Failing to load these costs only the empty sub-categories: the ones with items still show.
      fetchEveryPage<CategoryOption>((page) => `/masters/item-categories?limit=200&active=true&page=${page}`)
        .then((r) => r.rows)
        .catch(() => [] as CategoryOption[]),
    ])
      .then(([s, i, d, o, c]) => {
        // A sample's style is in sampling, so not in the production list: added to it.
        const listed = (s as Paginated<StyleOption>).data
        setStyles(presetStyle && !listed.some((x) => x.id === presetStyle.id) ? [presetStyle, ...listed] : listed)
        setItems((i as Paginated<ItemOption>).data)
        setDepartments((d as Paginated<DepartmentOption>).data)
        setProcesses((o as Paginated<ProcessOption>).data)
        setCategories(c)
      })
      .catch(() => setError('Could not load styles, items and departments.'))

    // The GST line under the price is a convenience. Somebody who cannot read
    // the tax settings still prices the BOM; they just do not see that line.
    if (canCost) {
      void api
        .get<{ data: Array<{ rate: number | string; isDefault: boolean }> }>('/settings/tax-rates')
        .then((res) => {
          const rate = res.data.find((t) => t.isDefault)
          setGstRate(rate ? Number(rate.rate) : null)
        })
        .catch(() => setGstRate(null))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, record, canCost, startStep, presetStyle?.id])

  // The style's size run and routings, for Base size and Routing on the first step.
  const styleSizeGroup = (styles.find((x) => x.id === styleId) ?? record?.style)?.sizeGroupId ?? null
  useEffect(() => {
    if (!open || !styleId) {
      setStyleSizes([])
      setStyleRoutings([])
      return
    }
    let cancelled = false
    if (styleSizeGroup) {
      void api
        .get<Paginated<SizeOption>>(`/masters/sizes?sizeGroupId=${styleSizeGroup}&limit=100&sort=sequence&order=asc`)
        .then((r) => !cancelled && setStyleSizes(r.data))
        .catch(() => !cancelled && setStyleSizes([]))
    } else setStyleSizes([])
    void api
      .get<Paginated<RoutingOption>>(`/masters/routings?styleId=${styleId}&active=true&limit=50`)
      .then((r) => !cancelled && setStyleRoutings(r.data))
      .catch(() => !cancelled && setStyleRoutings([]))
    return () => {
      cancelled = true
    }
  }, [open, styleId, styleSizeGroup, routingReload])

  // The style's routings, fetched when costing is reached, for "Fill from routing".
  useEffect(() => {
    if (!open || step !== 2 || !styleId || frozen) return
    let cancelled = false
    void api
      .get<Paginated<RoutingOption>>(`/masters/routings?styleId=${styleId}&active=true&limit=50`)
      .then((res) => {
        if (cancelled) return
        setRoutings(res.data)
        setRoutingPick((picked) => picked || res.data[0]?.id || '')
      })
      .catch(() => {
        if (!cancelled) setRoutings([])
      })
    return () => {
      cancelled = true
    }
  }, [open, step, styleId, frozen])

  // Escape closes this window only — not the ones behind it.
  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [open])

  /**
   * The item list is one page of active items, which is not enough on its own:
   * a component that has since been deactivated, or that sits past the first
   * page, would render as a blank dropdown priced at zero — and the row would
   * look like a mistake somebody should delete. The record already carries its
   * own components, so they are merged back in.
   */
  const itemsById = useMemo(() => {
    const map = new Map<string, ItemOption>()
    for (const i of items) map.set(i.id, i)
    for (const l of record?.lines ?? []) {
      const c = l.componentItem
      if (c && !map.has(c.id)) {
        map.set(c.id, { id: c.id, code: c.code, name: c.name, standardRate: c.standardRate, uom: c.uom, designNo: c.designNo, color: c.color, styleId: c.styleId })
      }
    }
    return map
  }, [items, record])

  /**
   * An expense head (Masters → Expense Heads) is not a material: a BOM's
   * labour and overheads are on its Costing step (8 Dec 2026, the owner). Left
   * out of the categories and the items offered, as the purchase order does;
   * one already on a line stays there.
   */
  const isExpense = (it: ItemOption | undefined) => /expense/i.test(it?.category?.parent?.name ?? it?.category?.name ?? '')
  const itemOptions = useMemo(
    () => [...itemsById.values()].filter((i) => !isExpense(i) || lines.some((l) => l.componentItemId === i.id)).sort((a, b) => a.code.localeCompare(b.code)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [itemsById, lines],
  )

  /**
   * The main categories, by name: Raw Materials from Masters → Item Categories
   * (8 Dec 2026, the owner: not Semi-Finished Goods), and the one an item
   * already on a line sits under. Without the master, those that have items
   * (no expense heads).
   */
  const mainCategories = useMemo(() => {
    const m = new Map<string, string>()
    for (const c of categories) if (!c.parentId && c.itemGroup === 'RAW_MATERIALS') m.set(c.id, c.name)
    const held = categories.length ? lines.map((l) => itemsById.get(l.componentItemId)) : items
    for (const it of held) {
      const c = it?.category
      if (!c?.id || isExpense(it)) continue
      if (c.parent) m.set(c.parent.id, c.parent.name)
      else if (!c.parentId) m.set(c.id, c.name)
    }
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, categories, lines, itemsById])

  /** Raw Materials: what a new line starts in. */
  const rawMaterialsId = categories.find((c) => !c.parentId && c.itemGroup === 'RAW_MATERIALS')?.id ?? ''

  /**
   * The process a line's material goes to: the item's own, else its
   * sub-category's, else its category's (set in Masters → Items / Item Categories).
   */
  const processFor = (l: Pick<EditLine, 'categoryId' | 'subCategoryId' | 'componentItemId'>) => {
    const dept = (id: string) => (id ? categories.find((c) => c.id === id)?.departmentId ?? '' : '')
    return itemsById.get(l.componentItemId)?.departmentId || dept(l.subCategoryId) || dept(l.categoryId)
  }

  /**
   * A change to a line's category, sub-category or item, with its process
   * filled from them — unless somebody picked another process by hand.
   */
  const withProcess = (line: EditLine, patch: Partial<EditLine>): Partial<EditLine> => {
    const next = { ...line, ...patch }
    const was = processFor(line)
    const now = processFor(next)
    return now && (!line.departmentId || line.departmentId === was) ? { ...patch, departmentId: now } : patch
  }

  /** Every sub-category of a main category in Masters → Item Categories, with or without items yet. */
  const subCategoriesOf = (mainId: string) => {
    const m = new Map<string, string>()
    for (const c of categories) if (c.parentId === mainId) m.set(c.id, c.name)
    for (const it of items) {
      const c = it.category
      if (c?.id && (c.parent?.id ?? c.parentId) === mainId) m.set(c.id, c.name)
    }
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Whether an item sits in a category and sub-category (blank means any). */
  const fits = (itemId: string, mainId: string, subId: string) => {
    const at = placeOf(itemsById.get(itemId))
    return (!mainId || at.main === mainId) && (!subId || at.sub === subId)
  }

  /** The items a line offers: those in its category and sub-category, and always the one it holds. */
  const itemsFor = (l: EditLine) => itemOptions.filter((i) => i.id === l.componentItemId || fits(i.id, l.categoryId, l.subCategoryId))

  // A blank line starts in Raw Materials once the categories are in (8 Dec 2026,
  // the owner); "All categories" can still be picked on it.
  useEffect(() => {
    if (!rawMaterialsId) return
    setLines((ls) => (ls.some((l) => !l.componentItemId && !l.categoryId) ? ls.map((l) => (!l.componentItemId && !l.categoryId ? { ...l, categoryId: rawMaterialsId } : l)) : ls))
  }, [rawMaterialsId, open, record])

  // A BOM opened for editing: each line's category and sub-category from its
  // item, once the items are in.
  useEffect(() => {
    if (!items.length) return
    setLines((ls) => {
      let changed = false
      const next = ls.map((l) => {
        if (!l.componentItemId || l.categoryId) return l
        const at = placeOf(itemsById.get(l.componentItemId))
        if (!at.main) return l
        changed = true
        return { ...l, categoryId: at.main, subCategoryId: at.sub }
      })
      return changed ? next : ls
    })
  }, [items, itemsById])

  /*
   * The fabric line a new BOM starts with (2 Dec 2026): the style's fabric
   * item, or its variant in this BOM's colour. A suggestion only — the line
   * can be changed or removed, and a saved BOM is never touched. A line it
   * filled and nobody has changed follows a change of style or colour.
   */
  const [fabricHint, setFabricHint] = useState<string | null>(null)
  const suggested = useRef<{ rowKey: number; itemId: string } | null>(null)
  useEffect(() => {
    if (!open || current || !styleId) {
      setFabricHint(null)
      return
    }
    let live = true
    void api
      .get<{ data: { fabric: { id: string; code: string; name: string } | null; itemId: string | null; note: string | null } }>(
        `/masters/styles/${styleId}/fabric-for-bom?colour=${encodeURIComponent(color)}`,
        { fresh: true },
      )
      .then(async (res) => {
        if (!live) return
        const { fabric, itemId, note } = res.data
        let item = itemId ? itemsById.get(itemId) : undefined
        if (itemId && !item) {
          // Not among the items loaded (another page of them): read it and add it.
          item = await masterResource<ItemOption>('items').get(itemId).then((r) => r.data).catch(() => undefined)
          if (!live) return
          if (item) setItems((list) => [...list.filter((i) => i.id !== item!.id), item!])
        }
        setLines((ls) => {
          const was = suggested.current
          const untouched = was ? ls.find((l) => l.rowKey === was.rowKey && l.componentItemId === was.itemId) : undefined
          if (!item) {
            // Nothing to suggest now: a line it filled and nobody changed is emptied again.
            suggested.current = null
            return untouched ? ls.map((l) => (l === untouched ? { ...emptyLine(), categoryId: rawMaterialsId, rowKey: l.rowKey } : l)) : ls
          }
          const at = placeOf(item)
          const filled = { componentItemId: item.id, categoryId: at.main, subCategoryId: at.sub, carried: nothingCarried }
          // Its process too (Fabric → Cutting), where the line has none.
          const process = item.departmentId || processFor({ categoryId: at.main, subCategoryId: at.sub, componentItemId: '' })
          const fill = (l: EditLine) => ({ ...l, ...filled, departmentId: l.departmentId || process })
          if (untouched) {
            suggested.current = { rowKey: untouched.rowKey, itemId: item.id }
            return ls.map((l) => (l === untouched ? fill(l) : l))
          }
          if (ls.some((l) => l.componentItemId === item!.id)) return ls
          const blank = ls.length === 1 && !ls[0].componentItemId ? ls[0] : null
          const line = fill(blank ?? emptyLine())
          suggested.current = { rowKey: line.rowKey, itemId: item.id }
          return blank ? [line] : [line, ...ls]
        })
        setFabricHint(
          item
            ? `Fabric line filled from the style: ${item.code} ${item.name}. Change it if this BOM uses another.`
            : fabric && note
              ? `The style is made of ${fabric.code} ${fabric.name}. ${note}`
              : null,
        )
      })
      .catch(() => live && setFabricHint(null))
    return () => {
      live = false
    }
    // itemsById is read as it is when the answer comes; a new style or colour asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, current, styleId, color])

  const style = styles.find((s) => s.id === styleId) ?? record?.style
  const styleColours = style?.colors ?? []
  // A BOM whose colour has since been taken off the style still shows it,
  // rather than rendering as an empty choice.
  const colourOptions = [...styleColours, ...colours.filter((c) => !styleColours.includes(c))]

  // A new BOM starts with every colour of its style ticked; untick one that needs a BOM of its own.
  useEffect(() => {
    if (!open || isEdit || !styleId || !styleColours.length || defaultedFor.current === styleId) return
    defaultedFor.current = styleId
    setColours((c) => (c.length ? c : styleColours))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isEdit, styleId, styleColours.length])

  if (!open) return null

  // ── Materials ──────────────────────────────────────────────

  const setLine = (index: number, patch: Partial<EditLine>) => {
    setLines((ls) => ls.map((l, i) => (i === index ? { ...l, ...patch } : l)))
  }

  /** A new blank line directly below this one, rather than at the foot of a long list. */
  const addLineAfter = (index: number) => {
    const line = { ...emptyLine(), categoryId: rawMaterialsId }
    setAddedKey(line.rowKey)
    setLines((ls) => [...ls.slice(0, index + 1), line, ...ls.slice(index + 1)])
  }

  const removeLine = (index: number) => {
    setLines((ls) => (ls.length === 1 ? [{ ...emptyLine(), categoryId: rawMaterialsId }] : ls.filter((_, i) => i !== index)))
  }

  // ── Split by colour (21 Dec 2026) ──────────────────────────

  /** A parent's variants as whole items (rate, unit, category), added to the list here, by their colour. */
  const variantsByColour = async (parentId: string) => {
    const res = await api.get<Paginated<ItemOption>>(`/masters/items?parentItemId=${encodeURIComponent(parentId)}&active=true&limit=200`)
    setItems((prev) => {
      const known = new Set(prev.map((i) => i.id))
      return [...prev, ...res.data.filter((i) => !known.has(i.id))]
    })
    return new Map(res.data.filter((v) => v.color).map((v) => [colourKey(v.color!), v]))
  }

  /**
   * One line becomes a line for each of the BOM's colours (the owner, 21 Dec
   * 2026): each takes the same fabric's variant in that colour, found by its
   * colour from the Colour master (WHITE → FAB-002/WT). A colour with no such
   * variant waits, amber, until one is made in the item's own Variants window —
   * nothing is made from here. Any line can then be changed by hand (a
   * contrast). An item with no variants is put on each colour's line as it is.
   */
  const splitByColour = async (index: number) => {
    const line = lines[index]
    const item = itemsById.get(line.componentItemId)
    if (!item) return
    const parentId = item.parentItemId ?? null
    setSplitting(line.rowKey)
    setError(null)
    try {
      const found = parentId ? await variantsByColour(parentId) : null
      const parentCode = item.parentItem?.code ?? item.code.split('/')[0]
      const made: EditLine[] = colours.map((c) => {
        const v = found ? found.get(colourKey(c)) : item
        const at = placeOf(v)
        return {
          ...line,
          rowKey: nextRowKey++,
          componentItemId: v?.id ?? '',
          ...(v && at.main ? { categoryId: at.main, subCategoryId: at.sub } : {}),
          // A rate typed on the line was this item's: another colour's variant takes its own standard rate.
          unitCost: v?.id === line.componentItemId ? line.unitCost : '',
          colors: [c],
          pending: v ? undefined : { parentId: parentId!, parentCode, colour: c },
        }
      })
      setLines((ls) => [...ls.slice(0, index), ...made, ...ls.slice(index + 1)])
      const missing = made.filter((m) => m.pending).map((m) => m.pending!.colour)
      setNotice(
        !found
          ? `${item.code} has no colour variants, so each colour's line has it as it is. Change a colour's item by hand where it differs.`
          : missing.length
            ? `${parentCode} has no ${missing.join(', ')} variant yet. Add it on the amber line${missing.length === 1 ? '' : 's'}: it opens ${parentCode}'s Variants, where the colour is ticked.`
            : `One line for each colour: ${made.map((m) => `${m.colors[0]} ${itemsById.get(m.componentItemId)?.code ?? found.get(colourKey(m.colors[0]))?.code ?? ''}`.trim()).join(' · ')}. Change any of them by hand for a contrast.`,
      )
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not look up the colour variants.')
    } finally {
      setSplitting(null)
    }
  }

  /** After that item's Variants window saves: each of its waiting lines takes its colour's new variant. */
  const fillPending = async (parentId: string) => {
    const found = await variantsByColour(parentId)
    let filled = 0
    setLines((ls) =>
      ls.map((l) => {
        if (!l.pending || l.pending.parentId !== parentId || l.componentItemId) return l
        const v = found.get(colourKey(l.pending.colour))
        if (!v) return l
        filled++
        const at = placeOf(v)
        return { ...l, componentItemId: v.id, ...(at.main ? { categoryId: at.main, subCategoryId: at.sub } : {}), pending: undefined }
      }),
    )
    return filled
  }

  /**
   * Mirrors the server's costing so the number is on screen before saving: a
   * blank rate falls back to the item's standard rate, and a wastage carried
   * over from an older line still inflates the consumed quantity.
   */
  const priceOf = (line: EditLine) => {
    const item = itemsById.get(line.componentItemId)
    const hasItem = Boolean(line.componentItemId)
    const hasQty = line.qtyPerUnit.trim() !== ''
    const typedRate = line.unitCost.trim() !== ''
    const standardRate = item?.standardRate != null ? Number(item.standardRate) : null
    const qty = Number(line.qtyPerUnit) || 0
    const wastage = line.carried.wastagePercent
    const rate = typedRate ? Number(line.unitCost) : (standardRate ?? 0)
    const effective = round(qty * (1 + wastage / 100), 4)
    return {
      cost: round(effective * rate, 2),
      unit: item?.uom?.symbol ?? '',
      wastage,
      standardRate,
      hasItem,
      hasQty,
      // What a line still needs. Shown as an amber outline on the box itself, so
      // the row keeps its height instead of growing a line of text beneath it.
      needsQty: hasItem && !hasQty,
      needsRate: hasItem && !typedRate && standardRate === null,
      needsProcess: hasItem && !line.departmentId,
    }
  }

  const priced = lines.map(priceOf)

  /*
   * A BOM whose lines differ by colour (21 Dec 2026): each colour's material is
   * its common lines plus its own, as the server works it out. Its one figure
   * is its first colour's, as on its saved header. A BOM whose lines are all
   * common has one figure, every line added up, as before.
   */
  const byColour = colours.length > 1 && lines.some((l) => l.componentItemId && l.colors.length > 0)
  const colourMaterial = byColour
    ? colours.map((c) => ({ colour: c, material: round(lines.reduce((sum, l, i) => sum + (lineIsFor(l, c) ? priced[i].cost : 0), 0), 2) }))
    : []
  const grandTotal = byColour
    ? colourMaterial[0].material
    : round(
        priced.reduce((sum, p) => sum + p.cost, 0),
        2,
      )

  const filledLines = lines.filter((l) => l.componentItemId).length
  const missingQty = priced.filter((p) => p.needsQty).length
  const missingProcess = priced.filter((p) => p.needsProcess).length

  // ── Costing ────────────────────────────────────────────────

  // The material figure the server saved, once there is one: that is what the
  // costing is worked out against, not whatever is half-typed on step 1.
  const material = current?.totalCost != null ? Number(current.totalCost) : grandTotal
  const labourRows = costRows.filter((r) => r.kind === 'LABOUR')
  const jobWorkRows = costRows.filter((r) => r.kind === 'JOB_WORK')
  const overheadRows = costRows.filter((r) => r.kind === 'OVERHEAD')
  const perPieceSum = (rows: EditCostRow[]) => round(rows.reduce((sum, r) => sum + round(Number(r.value) || 0, 2), 0), 2)
  const labourCost = perPieceSum(labourRows)
  const jobWorkCost = perPieceSum(jobWorkRows)
  // Overhead as a percentage is of material, labour and job work: everything it takes to make the piece.
  const overheadBase = round(material + labourCost + jobWorkCost, 2)
  const overheadOf = (r: EditCostRow) =>
    r.basis === 'PERCENT'
      ? round((overheadBase * (Number(r.value) || 0)) / 100, 2)
      : round(Number(r.value) || 0, 2)
  const overheadCost = round(
    overheadRows.reduce((sum, r) => sum + overheadOf(r), 0),
    2,
  )
  const liveCost = round(material + labourCost + jobWorkCost + overheadCost, 2)

  const setCostRow = (rowKey: number, patch: Partial<EditCostRow>) =>
    setCostRows((rows) => rows.map((r) => (r.rowKey === rowKey ? { ...r, ...patch } : r)))

  /** A new row directly below `after`, or at the end of its own kind when there is none. */
  const addCostRow = (kind: EditCostRow['kind'], after?: number) => {
    const row = emptyCostRow(kind)
    setAddedKey(row.rowKey)
    setCostRows((rows) => {
      const at = after !== undefined ? rows.findIndex((r) => r.rowKey === after) : -1
      if (at >= 0) return [...rows.slice(0, at + 1), row, ...rows.slice(at + 1)]
      // The list runs labour, then job work, then overheads, so a new row goes
      // after the last of its own kind, else where its kind begins.
      const lastOfKind = rows.map((r) => r.kind).lastIndexOf(kind)
      if (lastOfKind >= 0) return [...rows.slice(0, lastOfKind + 1), row, ...rows.slice(lastOfKind + 1)]
      if (kind === 'LABOUR') return [row, ...rows]
      if (kind === 'JOB_WORK') {
        const firstOverhead = rows.findIndex((r) => r.kind === 'OVERHEAD')
        return firstOverhead >= 0 ? [...rows.slice(0, firstOverhead), row, ...rows.slice(firstOverhead)] : [...rows, row]
      }
      return [...rows, row]
    })
  }

  const removeCostRow = (rowKey: number) =>
    setCostRows((rows) => rows.filter((r) => r.rowKey !== rowKey))

  /**
   * A routing's rated steps, as costing rows — a starting point, not a link:
   * a step done on our floor as labour, one sent to an outside unit as job
   * work. The routings in the system so far carry demo rates, so they are
   * copied in to be checked and changed, never read live.
   */
  const fillFromRouting = () => {
    const routing = routings.find((r) => r.id === routingPick)
    if (!routing) return
    const rated = (routing.steps ?? []).filter((s) => Number(s.ratePerPiece ?? 0) > 0)
    if (rated.length === 0) {
      setError(`${routing.code} has no rates on its steps, so there is nothing to copy.`)
      return
    }
    const replacing = labourRows.length + jobWorkRows.length
    if (
      replacing > 0 &&
      !confirm(
        `Replace the ${replacing} labour and job work row${replacing === 1 ? '' : 's'} here with the ${rated.length} rated step${rated.length === 1 ? '' : 's'} from ${routing.code}?`,
      )
    )
      return
    const filled: EditCostRow[] = rated.map((s) => ({
      rowKey: nextRowKey++,
      kind: s.execution === 'OUTSOURCED' ? 'JOB_WORK' : 'LABOUR',
      name: s.operation?.name ?? 'Step',
      departmentId: s.department?.id ?? s.departmentId ?? '',
      basis: 'PER_PIECE',
      value: plain(s.ratePerPiece),
    }))
    setError(null)
    setCostRows((rows) => [...filled.filter((r) => r.kind === 'LABOUR'), ...filled.filter((r) => r.kind === 'JOB_WORK'), ...rows.filter((r) => r.kind === 'OVERHEAD')])
  }

  // ── Pricing ────────────────────────────────────────────────

  const cost = Number(current?.costPerPiece ?? 0)
  const priceNum = Number(price)
  const hasPrice = price.trim() !== '' && priceNum > 0
  const profit = hasPrice ? round(priceNum - cost, 2) : null
  const withGst = hasPrice && gstRate !== null ? round(priceNum * (1 + gstRate / 100), 2) : null

  const typeMargin = (value: string) => {
    setMargin(value)
    setPriceSource('margin')
    const m = Number(value)
    if (value.trim() !== '' && m >= 0 && m < 100 && cost > 0) setPrice(String(priceFromMargin(cost, m)))
  }

  const typePrice = (value: string) => {
    setPrice(value)
    setPriceSource('price')
    const p = Number(value)
    if (value.trim() !== '' && p > 0 && cost > 0) setMargin(String(marginFromPrice(cost, p)))
  }

  // ── Saving ─────────────────────────────────────────────────

  /** One place for the spinner and for turning a refusal into words on screen. */
  const run = async (work: () => Promise<void>) => {
    setSaving(true)
    setError(null)
    setFieldErrors({})
    try {
      await work()
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.fieldErrors) setFieldErrors(err.fieldErrors)
        setError(err.message)
      } else {
        setError('Could not save. Is the API running?')
      }
    } finally {
      setSaving(false)
    }
  }

  /** A copy of the approved BOM as the next version, a draft: what the change is saved into. */
  const reviseFrom = async (b: Bom) => {
    const res = await api.post<SaveResponse>(`/masters/bom/${b.id}/copy`, { version: await nextBomVersion(b) })
    setCurrent(res.data)
    setRevisedFrom(b.version)
    return { draft: res.data, from: b.version }
  }

  const loadSource = (source: Bom) => {
    setCopySource(source)
    setItems(previous => {
      const known = new Set(previous.map(i => i.id))
      return [...previous, ...(source.lines ?? []).flatMap(l => {
        if (!l.componentItem || known.has(l.componentItem.id)) return []
        known.add(l.componentItem.id); return [l.componentItem]
      })]
    })
    setNotes(source.notes ?? '')
    // A line's colours come across where this BOM has them too; a line for colours this BOM
    // does not have becomes common, and is said so below, to be split again or removed.
    const mine = new Map(colours.map((c) => [colourKey(c), c]))
    let recoloured = 0
    setLines((source.lines ?? []).map(l => {
      const own = l.colors ?? []
      const kept = own.map((c) => mine.get(colourKey(c))).filter((c): c is string => !!c)
      if (own.length && !kept.length) recoloured++
      return { rowKey: nextRowKey++, categoryId: '', subCategoryId: '',
      componentItemId: l.componentItemId, departmentId: l.departmentId ?? '', qtyPerUnit: String(l.qtyPerUnit),
      unitCost: l.unitCost == null ? '' : String(l.unitCost), carried: { component: l.component ?? null,
        wastagePercent: Number(l.wastagePercent ?? 0), notes: l.notes ?? null,
        sizes: (l.sizes ?? []).map(s => ({ sizeId: s.sizeId, qtyPerUnit: Number(s.qtyPerUnit) })) },
      colors: kept }
    }))
    setCostRows((source.costLines ?? []).map(c => ({ rowKey: nextRowKey++, kind: c.kind, name: c.name,
      departmentId: c.departmentId ?? '', basis: c.basis, value: plain(c.value) })))
    setMargin(plain(source.marginPercent)); setPrice(plain(source.sellingPrice)); setPriceSource('margin')
    setError(null)
    setNotice(
      recoloured
        ? `${recoloured} ${recoloured === 1 ? 'line was' : 'lines were'} for colours this BOM does not have, so ${recoloured === 1 ? 'it is' : 'they are'} now for all colours. Check ${recoloured === 1 ? 'it' : 'them'}: Split by colour, or remove.`
        : null,
    )
    setStep(1)
  }

  const saveMaterials = (then: 'close' | 'next', similarityReviewed = false) => {
    // An obsolete BOM is kept as it was: nothing on it is saved.
    if (frozen) {
      onClose()
      return
    }

    // A colour's line waiting for its variant (Split by colour), or naming a colour this BOM is not for.
    const waiting = lines.findIndex((l) => l.pending && !l.componentItemId)
    if (waiting >= 0) {
      const w = lines[waiting].pending!
      setError(`Line ${waiting + 1} is ${w.colour}'s, and ${w.parentCode} has no ${w.colour} variant yet. Add it (Add the ${w.colour} variant on the line), pick another item, or remove the line.`)
      return
    }
    const strayAt = lines.findIndex((l) => l.componentItemId && l.colors.some((c) => !colours.some((b) => colourKey(b) === colourKey(c))))
    if (strayAt >= 0) {
      const gone = lines[strayAt].colors.filter((c) => !colours.some((b) => colourKey(b) === colourKey(c)))
      setError(`Line ${strayAt + 1} is for ${gone.join(', ')}, which this BOM is not for any more. Change the line's colours, or remove it.`)
      return
    }

    // A line with an item but no quantity used to be dropped on save without a
    // word, and with an example figure sitting in the empty box it looked like a
    // saved line vanishing. Half-filled lines are refused and named instead;
    // only a completely blank row is left out quietly.
    const unfinished = lines.findIndex(
      (l) => Boolean(l.componentItemId) !== (l.qtyPerUnit.trim() !== ''),
    )
    if (unfinished >= 0) {
      const l = lines[unfinished]
      const it = itemsById.get(l.componentItemId)
      const name = it ? [it.name, itemShade(it)].filter(Boolean).join(', ') : undefined
      setError(
        l.componentItemId
          ? `Line ${unfinished + 1}${name ? ` (${name})` : ''} has no quantity. Enter how much one piece uses, or remove the line.`
          : `Line ${unfinished + 1} has a quantity but no item. Pick the item, or remove the line.`,
      )
      return
    }

    const payloadLines = lines
      .filter((l) => l.componentItemId && l.qtyPerUnit.trim() !== '')
      .map((l, index) => ({
        componentItemId: l.componentItemId,
        ...(l.departmentId ? { departmentId: l.departmentId } : {}),
        qtyPerUnit: Number(l.qtyPerUnit),
        ...(l.unitCost.trim() !== '' ? { unitCost: Number(l.unitCost) } : {}),
        wastagePercent: l.carried.wastagePercent,
        ...(l.carried.component ? { component: l.carried.component } : {}),
        ...(l.carried.notes ? { notes: l.carried.notes } : {}),
        ...(l.carried.sizes.length > 0 ? { sizes: l.carried.sizes } : {}),
        // Its colours; none (a common line) is left out, as every line was before.
        ...(l.colors.length > 0 ? { colors: l.colors } : {}),
        sortOrder: index,
      }))

    if (payloadLines.length === 0) {
      setError('Add at least one component with a quantity.')
      return
    }

    // Caught here as well as on the server, so the person is told before a
    // round trip rather than after it.
    if (!isEdit && styleColours.length > 0 && !colours.length) {
      setError(`${style?.code ?? 'This style'} comes in ${styleColours.join(', ')}. Tick the colours this BOM is for.`)
      return
    }

    // An approved BOM is frozen whole (12 Dec 2026): nothing changed, nothing
    // is saved; any change, the notes too, goes into a new version.
    if (revising) {
      if (materialsKey(lines, baseSizeId, routingId) === baseline?.materials && notes.trim() === (baseline?.notes ?? '').trim()) {
        void run(async () => {
          if (then === 'close') {
            onClose()
            return
          }
          setNotice(null)
          setStep(2)
        })
        return
      }
      void run(async () => {
        const { draft, from } = await reviseFrom(current!)
        const res = await api.patch<SaveResponse>(`/masters/bom/${draft.id}`, { notes, lines: payloadLines, baseSizeId: baseSizeId || null, routingId: routingId || null })
        setCurrent(res.data)
        saved(res)
        if (then === 'close') {
          draftSaved(res.data)
          return
        }
        setNotice(
          `Saved as v${res.data.version}, a new draft. v${from} stays in use until v${res.data.version} is approved.${res.message ? ` ${res.message}` : ''}`,
        )
        setStep(2)
      })
      return
    }

    if (!isEdit && !similarityReviewed && reuseRef.current) {
      void reuseRef.current.checkBeforeSave(() => saveMaterials(then, true))
      return
    }

    // Version and whether it is offered are not sent: a new BOM starts at
    // version 1.0, and later versions come from editing an approved one, or
    // Copy. Base size and routing are sent as picked (both optional).
    void run(async () => {
      const res = isEdit
        ? await api.patch<SaveResponse>(`/masters/bom/${current!.id}`, { notes, lines: payloadLines, baseSizeId: baseSizeId || null, routingId: routingId || null })
        : await api.post<SaveResponse>('/masters/bom', {
            styleId,
            ...(baseSizeId ? { baseSizeId } : {}),
            ...(routingId ? { routingId } : {}),
            color: color || null,
            colors: colours,
            notes,
            lines: payloadLines,
            ...(copySource ? { copiedFromId: copySource.id,
              ...(canCost ? { costLines: costRows.map(r => ({ kind: r.kind, name: r.name, departmentId: r.departmentId || null, basis: r.basis, value: Number(r.value) })) } : {}),
            } : {}),
          })
      setCurrent(res.data)
      saved(res)
      if (then === 'close') {
        // Saved as a draft: approve it now, or later.
        draftSaved(res.data)
        return
      }
      // A rate warning ("one component has no rate yet") is worth keeping in
      // view on the next step, where the cost it leaves out is being built.
      setNotice(res.message ?? null)
      setStep(2)
    })
  }

  const saveCosting = () => {
    // A row with nothing in it is left out quietly, as a blank material line is.
    const filled = costRows.filter((r) => r.name.trim() !== '' || r.value.trim() !== '')
    const nameless = filled.find((r) => r.name.trim() === '')
    if (nameless) {
      setError(
        `A ${nameless.kind === 'LABOUR' ? 'labour' : nameless.kind === 'JOB_WORK' ? 'job work' : 'overhead'} row has an amount but no name. Name it, such as Stitching, Kaj button or Transport, or remove it.`,
      )
      return
    }
    const valueless = filled.find((r) => r.value.trim() === '' || Number(r.value) < 0)
    if (valueless) {
      setError(`"${valueless.name}" has no amount. Type what it costs for one piece, or remove it.`)
      return
    }
    const overPercent = filled.find((r) => r.kind === 'OVERHEAD' && r.basis === 'PERCENT' && Number(r.value) > 100)
    if (overPercent) {
      setError(`"${overPercent.name}" is more than 100%. Check the percentage.`)
      return
    }

    const payload = filled.map((r) => ({
      kind: r.kind,
      name: r.name.trim(),
      departmentId: r.departmentId || null,
      basis: r.kind !== 'OVERHEAD' ? 'PER_PIECE' : r.basis,
      value: Number(r.value),
    }))

    if (revising) {
      if (costingKey(costRows) === baseline?.costing) {
        setNotice(null)
        setStep(3)
        return
      }
      void run(async () => {
        const { draft, from } = await reviseFrom(current!)
        const res = await api.patch<SaveResponse>(`/masters/bom/${draft.id}`, { costLines: payload })
        setCurrent(res.data)
        saved(res)
        setMargin(plain(res.data.marginPercent))
        setPrice(plain(res.data.sellingPrice))
        setPriceSource('margin')
        setNotice(`Saved as v${res.data.version}, a new draft. v${from} stays in use until v${res.data.version} is approved.`)
        setStep(3)
      })
      return
    }

    void run(async () => {
      const res = await api.patch<SaveResponse>(`/masters/bom/${current!.id}`, { costLines: payload })
      setCurrent(res.data)
      saved(res)
      // A draft's price follows its margin, so the server may have moved it.
      setMargin(plain(res.data.marginPercent))
      setPrice(plain(res.data.sellingPrice))
      setPriceSource('margin')
      setNotice(null)
      setStep(3)
    })
  }

  const savePrice = () => {
    if (priceSource === 'margin') {
      const m = Number(margin)
      if (margin.trim() === '' || !(m >= 0 && m < 100)) {
        setError('Type a margin from 0 up to, but not including, 100%.')
        return
      }
    } else if (!hasPrice) {
      setError('Type a selling price above zero.')
      return
    }

    void run(async () => {
      const res = await api.patch<SaveResponse>(
        `/masters/bom/${current!.id}/price`,
        priceSource === 'margin' ? { marginPercent: Number(margin) } : { sellingPrice: priceNum },
      )
      setCurrent(res.data)
      saved(res)
      if (res.data.status === 'DRAFT') draftSaved(res.data)
      else onClose()
    })
  }

  const submit = () => {
    if (step === 1) {
      // An approver looking at an approved BOM just moves on: nothing on this
      // step can change except the notes, which have their own button.
      if (canCost && frozen) setStep(2)
      else saveMaterials(canCost ? 'next' : 'close')
    } else if (step === 2) {
      if (frozen) setStep(3)
      else saveCosting()
    } else savePrice()
  }

  const title = isEdit ? 'Edit Bill of Materials' : 'New Bill of Materials'
  // The version is not edited here, but an open BOM still says which one it is.
  const summary = [style?.code, colours.length > 3 ? `${colours.length} colours` : colours.join(', ') || null, current ? `v${current.version}` : null]
    .filter(Boolean)
    .join(' · ')
  const statusBadge = current ? (STATUS_BADGE[current.status] ?? STATUS_BADGE.DRAFT) : null

  /** Header cells: one style, so every column label sits on the same line. */
  const th = 'px-2 py-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground'
  /** Fields as on every other form. */
  const field = 'form-input'
  /** Row buttons are icon-only and square; switched off, they fade rather than keep their colour. */
  const rowBtn = 'p-2 disabled:pointer-events-none disabled:opacity-40'
  /** A figure worked out, not typed: a box that looks like a field but takes no cursor. */
  const readout =
    'flex items-center justify-end gap-2 rounded-lg border border-border bg-secondary/60 px-3 py-2.5'

  /** What a section is for, in a line under its title bar. */
  const hint = (text: React.ReactNode) => <p className="mb-3 text-xs text-muted-foreground">{text}</p>

  /** The row buttons shared by the material and costing tables. */
  const rowButtons = (onAdd: () => void, onRemove: () => void, label: string) => (
    <div className="flex items-center justify-center gap-1.5">
      <button
        type="button"
        className={cn('btn-secondary text-primary', rowBtn)}
        disabled={frozen}
        title={`Add a ${label} below this one`}
        aria-label={`Add a ${label} below this one`}
        data-grid-add="row"
        onClick={onAdd}
      >
        <Plus size={15} />
      </button>
      <button
        type="button"
        className={cn('btn-danger', rowBtn)}
        disabled={frozen}
        title={`Remove this ${label}`}
        aria-label={`Remove this ${label}`}
        data-grid-remove
        onClick={onRemove}
      >
        <Trash2 size={15} />
      </button>
    </div>
  )

  /** Material + labour + overhead = cost, as the sum it is. */
  const buildUp = (m: number, l: number, j: number, o: number, total: number) => (
    <div className="flex flex-col gap-2 md:flex-row md:items-stretch">
      <Term label="Material" amount={m} />
      <Operator icon={Plus} />
      <Term label="Labour" amount={l} />
      <Operator icon={Plus} />
      <Term label="Job Work" amount={j} />
      <Operator icon={Plus} />
      <Term label="Overhead" amount={o} />
      <Operator icon={Equal} />
      <Term label="Cost per piece" amount={total} strong />
    </div>
  )

  // ── Step 1: materials ──────────────────────────────────────

  const materialsStep = (
    <>
      <Section icon={Shirt} title="Style and colour">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="form-label" htmlFor="bom-style">
              Style<span className="ml-0.5 text-red-400">*</span>
            </label>
            <SmartSelect
              id="bom-style"
              className={field}
              value={styleId}
              onChange={(e) => {
                setStyleId(e.target.value)
                // Another style has its own colours, sizes and routings, so the picks no longer apply.
                setColor('')
                setBaseSizeId('')
                setRoutingId('')
              }}
              // A BOM belongs to the style it was created against; moving it
              // would silently rewrite another style's costing.
              disabled={isEdit || lockStyle}
            >
              <option value="">Select a style...</option>
              {styles.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} — {s.name}
                </option>
              ))}
            </SmartSelect>
            {fieldErrors.styleId && <p className="mt-1 text-xs text-red-400">{fieldErrors.styleId}</p>}
            {/* A BOM has no brand of its own: it is the style's, set in Masters → Styles. */}
            {style && (
              <p className="mt-1 text-xs text-muted-foreground" title="From the style in Masters → Styles">
                Brand: <span className="text-foreground">{style.brand?.name ?? 'not set on the style'}</span>
              </p>
            )}
          </div>

          <div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="form-label mb-0">
                Colours
                {styleColours.length > 0 && <span className="ml-0.5 text-red-400">*</span>}
              </span>
              {colourOptions.length > 0 && (
                <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                  {colours.length} of {colourOptions.length} ticked
                </span>
              )}
            </div>
            {!styleId || colourOptions.length === 0 ? (
              <p className="form-readout text-muted-foreground mt-1.5 min-h-[2.625rem] text-sm">
                {!styleId ? 'Pick a style first' : 'No colours on this style'}
              </p>
            ) : isEdit ? (
              // Fixed once approved: the colours a BOM is for are set at creation,
              // never edited (another colour is made by copying this BOM instead),
              // so there's nothing to search or tick here — just what it's for.
              <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="Colours" id="bom-colour">
                {colours.map((c) => (
                  <span key={c} className="border-primary bg-primary/10 text-foreground flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm">
                    <Dot name={c} />
                    {c}
                  </span>
                ))}
              </div>
            ) : (
              // A style can have many colours (one per shade a customer orders in);
              // a long tickbox grid got unreadable, so this searches as you type.
              <ColourPicker
                className="form-input mt-1.5 h-9 w-full px-2.5 text-sm sm:w-80"
                label="Colours"
                choices={colourOptions.map((c) => ({ id: c, colour: c, code: '' }))}
                picked={colours}
                onChange={setColours}
              />
            )}
            {fieldErrors.color && <p className="mt-1 text-xs text-red-400">{fieldErrors.color}</p>}
            {styleId && colourOptions.length > 0 && (
              <p className="form-help">
                {isEdit
                  ? 'The colours stay as saved. For another colour, copy this BOM.'
                  : 'One BOM for every colour ticked. Untick a colour that needs a BOM of its own.'}
              </p>
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="form-label" htmlFor="bom-base-size">
              Base size <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <SmartSelect
              id="bom-base-size"
              className={field}
              value={baseSizeId}
              disabled={frozen || !styleId || styleSizes.length === 0}
              onChange={(e) => {
                const next = e.target.value
                const withSizes = lines.filter((l) => l.carried.sizes.length > 0).length
                // Cleared: the size-wise quantities go with it, after asking.
                if (!next && withSizes > 0) {
                  if (!confirm(`Clear the size-wise quantities on ${withSizes} ${withSizes === 1 ? 'line' : 'lines'}? Every size will then use the same quantity.`)) return
                  setLines((ls) => ls.map((l) => ({ ...l, carried: { ...l.carried, sizes: [] } })))
                  setSizesOpen(new Set())
                }
                setBaseSizeId(next)
              }}
            >
              <option value="">{!styleId ? 'Pick a style first' : styleSizes.length === 0 ? 'This style has no size run' : 'Same quantity for every size'}</option>
              {styleSizes.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.code}
                  {z.label && z.label !== z.code ? ` — ${z.label}` : ''}
                </option>
              ))}
            </SmartSelect>
            <p className="form-help">
              The size the quantities below are for. Pick one to give a line its own quantity for other sizes (By size, under the line's buttons).
            </p>
          </div>
          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="form-label" htmlFor="bom-routing">
                Routing <span className="font-normal text-muted-foreground">(optional)</span>
              </label>
              {!frozen && styleId && !forSample && can('masters', 'create') && (
                <button type="button" className="text-primary mb-1 inline-flex items-center gap-1 text-xs font-medium hover:underline" onClick={() => setMakingRouting(true)}>
                  <Plus size={12} /> New routing
                </button>
              )}
            </div>
            <SmartSelect id="bom-routing" className={field} value={routingId} disabled={frozen || !styleId} onChange={(e) => setRoutingId(e.target.value)}>
              <option value="">{!styleId ? 'Pick a style first' : styleRoutings.length === 0 ? 'No routing for this style yet' : 'No routing'}</option>
              {[
                ...styleRoutings,
                // The one it has, even if it is no longer active, so an older BOM still shows it.
                ...(record?.routing && !styleRoutings.some((r) => r.id === record.routing!.id) ? [record.routing] : []),
              ].map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code} — {r.name}
                </option>
              ))}
            </SmartSelect>
            <p className="form-help">The order of work this style goes through. If it has none, make one here with New routing.</p>
          </div>
        </div>

        {isEdit && (
          <p className="mt-3 text-xs text-muted-foreground">
            Style and colour are fixed once a BOM is made. To cost another colour, copy this BOM.
          </p>
        )}
        {!isEdit && fabricHint && (
          <p className="mt-3 text-xs text-muted-foreground" data-testid="bom-fabric-hint">
            {fabricHint}
          </p>
        )}
      </Section>

      <Section
        icon={Layers}
        title={filledLines > 0 ? `Components (${filledLines})` : 'Components'}
        actions={
          frozen ? undefined : (
            <button type="button" className="btn-secondary h-8 px-3 text-xs" data-grid-add onClick={() => addLineAfter(lines.length - 1)}>
              <Plus size={14} /> Add item
            </button>
          )
        }
      >
        {hint(
          <>
            Everything one piece uses. A blank rate uses the item&apos;s standard rate, shown as &ldquo;std&rdquo; in the box; an amber
            outline marks what a line still needs.
          </>,
        )}

        {/*
          Not .data-table: its reading-table padding, sixteen pixels either
          side of every cell, is too loose for a grid of inputs. Same header
          type and row dividers, tighter cells.
        */}
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full min-w-[1140px] table-fixed text-sm">
            <colgroup>
              <col className="w-36" />
              <col className="w-36" />
              <col />
              <col className="w-36" />
              {/* Wide enough for 1.7325 beside its unit and the number spinner. */}
              <col className="w-36" />
              <col className="w-32" />
              <col className="w-32" />
              <col className="w-28" />
            </colgroup>
            <thead className="bg-secondary/60">
              <tr className="border-b border-border">
                <th className={cn(th, 'pl-3 text-left')}>Category</th>
                <th className={cn(th, 'text-left')}>Sub-category</th>
                {/* Over the item box, past its icon (8px cell padding + 40px icon + 8px gap). */}
                <th className={cn(th, 'pl-14 text-left')}>Item</th>
                <th className={cn(th, 'text-left')} title="The department that takes this item from the store">
                  Process
                </th>
                <th className={cn(th, 'text-right')}>Qty / pc</th>
                <th className={cn(th, 'text-right')}>
                  Rate <span className="font-medium normal-case tracking-normal">(₹ / unit)</span>
                </th>
                <th className={cn(th, 'text-right')}>
                  Cost <span className="font-medium normal-case tracking-normal">(₹)</span>
                </th>
                <th className={cn(th, 'pr-3 text-center')}>Actions</th>
              </tr>
            </thead>

            <tbody data-grid>
              {lines.map((line, index) => {
                const p = priced[index]
                const item = itemsById.get(line.componentItemId)
                const Icon = itemIcon(item)

                const sized = Boolean(baseSizeId) && styleSizes.length > 1
                const sizesShown = sized && sizesOpen.has(line.rowKey)
                const differ = line.carried.sizes.filter((z) => z.sizeId !== baseSizeId).length
                const setSizeQty = (sizeId: string, typed: string) =>
                  setLine(index, {
                    carried: {
                      ...line.carried,
                      sizes:
                        typed.trim() === '' || Number(typed) <= 0
                          ? line.carried.sizes.filter((z) => z.sizeId !== sizeId)
                          : [...line.carried.sizes.filter((z) => z.sizeId !== sizeId), { sizeId, qtyPerUnit: Number(typed) }],
                    },
                  })

                return (
                  <Fragment key={line.rowKey}>
                  <tr data-grid-row className={cn('border-b border-border/50', sizesShown && 'border-b-0')}>
                    <td className="py-2 pl-3 pr-2 align-middle">
                      <SmartSelect
                        className={cn(field, 'min-w-0')}
                        value={line.categoryId}
                        disabled={frozen}
                        aria-label={`Line ${index + 1} category`}
                        autoFocus={line.rowKey === addedKey}
                        onChange={(e) => {
                          const categoryId = e.target.value
                          // Another category: its own sub-categories, and an item that is not in it goes.
                          const keep = !!line.componentItemId && fits(line.componentItemId, categoryId, '')
                          setLine(index, withProcess(line, {
                            categoryId,
                            subCategoryId: keep ? placeOf(itemsById.get(line.componentItemId)).sub : '',
                            ...(keep ? {} : { componentItemId: '', carried: nothingCarried }),
                          }))
                        }}
                      >
                        <option value="">All categories</option>
                        {mainCategories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </SmartSelect>
                    </td>
                    <td className="px-2 py-2 align-middle">
                      {(() => {
                        const subs = line.categoryId ? subCategoriesOf(line.categoryId) : []
                        return (
                          <SmartSelect
                            className={cn(field, 'min-w-0')}
                            value={line.subCategoryId}
                            disabled={frozen || subs.length === 0}
                            aria-label={`Line ${index + 1} sub-category`}
                            onChange={(e) => {
                              const subCategoryId = e.target.value
                              const keep = !!line.componentItemId && fits(line.componentItemId, line.categoryId, subCategoryId)
                              // The sub-category's process comes with it (Packing Material → Packing).
                              setLine(index, withProcess(line, { subCategoryId, ...(keep ? {} : { componentItemId: '', carried: nothingCarried }) }))
                            }}
                          >
                            <option value="">{!line.categoryId ? 'Pick a category' : subs.length ? 'All sub-categories' : 'None under it'}</option>
                            {subs.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </SmartSelect>
                        )
                      })()}
                    </td>
                    <td className="px-2 py-2 align-middle">
                      <div className="flex items-stretch gap-2">
                        <span
                          aria-hidden="true"
                          className={cn(
                            'flex w-10 shrink-0 items-center justify-center rounded-lg border',
                            item
                              ? 'border-primary/20 bg-primary/10 text-primary'
                              : 'border-border bg-secondary text-muted-foreground',
                          )}
                        >
                          <Icon size={16} />
                        </span>
                        <SmartSelect
                          className={cn(field, 'min-w-0')}
                          value={line.componentItemId}
                          disabled={frozen}
                          title={item ? [item.name, itemShade(item)].filter(Boolean).join(' · ') : undefined}
                          aria-label={`Line ${index + 1} item`}
                          createNoun="item"
                          onCreate={mayAddItem && !frozen ? (typed) => setAddingItem({ rowKey: line.rowKey, typed }) : undefined}
                          onChange={(e) => {
                            const at = placeOf(itemsById.get(e.target.value))
                            setLine(index, withProcess(line, {
                              componentItemId: e.target.value,
                              // The item's own category and sub-category, so the boxes say where it is.
                              ...(at.main ? { categoryId: at.main, subCategoryId: at.sub } : {}),
                              // A different item is a different line: what the old
                              // one carried (its part, wastage, sizes) was about
                              // that item, not this one. Its colours stay (a contrast for that colour).
                              carried: nothingCarried,
                              pending: undefined,
                            }))
                          }}
                        >
                          <option value="">Select item...</option>
                          {/* A fabric's design and colour under its name, and searched: same-name fabrics differ by them. */}
                          {itemsFor(line).map((i) => (
                            <option key={i.id} value={i.id} data-sub={itemShade(i) || undefined}>
                              {i.code} — {i.name}
                            </option>
                          ))}
                        </SmartSelect>
                      </div>
                      {item && itemShade(item) && (
                        // Under the box, past its icon (40px icon + 8px gap).
                        <p className="mt-0.5 truncate pl-12 text-[11px] text-muted-foreground">{itemShade(item)}</p>
                      )}
                      {/* Which of the BOM's colours the line is for (21 Dec 2026): all, or some; and Split by colour. */}
                      {colours.length > 1 && (line.componentItemId || line.pending) && (
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-12">
                          <span className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span className="shrink-0 text-[11px] text-muted-foreground">For</span>
                          {frozen ? (
                            <span className="truncate text-[11px] font-medium text-foreground">{line.colors.length ? line.colors.join(', ') : 'All colours'}</span>
                          ) : (
                            <ColourPicker
                              className="form-input h-7 min-w-0 flex-1 px-2 text-xs"
                              label={`Line ${index + 1} colours`}
                              allLabel="All colours"
                              choices={colours.map((c) => ({ id: c, colour: c, code: '' }))}
                              picked={line.colors.length ? colours.filter((c) => lineIsFor(line, c)) : colours}
                              onChange={(ids) => setLine(index, { colors: ids.length === 0 || ids.length === colours.length ? [] : colours.filter((c) => ids.includes(c)) })}
                            />
                          )}
                          </span>
                          {!frozen && line.componentItemId && line.colors.length === 0 && (
                            <button
                              type="button"
                              className="flex items-center gap-1 text-[11px] font-medium text-primary hover:underline disabled:opacity-60"
                              disabled={splitting === line.rowKey}
                              title="One line for each colour, each with this item's variant in that colour"
                              onClick={() => void splitByColour(index)}
                            >
                              {splitting === line.rowKey ? <Loader2 size={11} className="animate-spin" /> : <Palette size={11} />} Split by colour
                            </button>
                          )}
                        </div>
                      )}
                      {line.pending && !line.componentItemId && (
                        <p className="warn-text ml-12 mt-1 flex flex-wrap items-center gap-x-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px]">
                          <span>
                            {line.pending.parentCode} has no {line.pending.colour} variant yet.
                          </span>
                          {mayAddItem && !frozen && (
                            <button
                              type="button"
                              className="font-semibold underline"
                              onClick={() => setVariantsFor({ id: line.pending!.parentId, code: line.pending!.parentCode })}
                            >
                              Add the {line.pending.colour} variant
                            </button>
                          )}
                        </p>
                      )}
                    </td>
                    <td className="px-2 py-2 align-middle">
                      <SmartSelect
                        className={cn(field, p.needsProcess && 'border-accent')}
                        value={line.departmentId}
                        disabled={frozen}
                        aria-label={`Line ${index + 1} process`}
                        // Not refused — a BOM can be costed before this is
                        // decided — but a production order will not be able to
                        // ask the store for the item until it is.
                        title={
                          p.needsProcess
                            ? 'Which department uses this? Production orders will need it to ask the store.'
                            : undefined
                        }
                        onChange={(e) => setLine(index, { departmentId: e.target.value })}
                      >
                        <option value="">Select...</option>
                        {processChoices(line.departmentId).map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </SmartSelect>
                    </td>
                    <td className="px-2 py-2 align-middle">
                      {/* The unit sits inside the box, where it reads with the figure. */}
                      <div className="relative">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          inputMode="decimal"
                          className={cn(
                            field,
                            'text-right tabular-nums',
                            p.unit && 'pr-10',
                            p.needsQty && 'border-accent',
                          )}
                          value={line.qtyPerUnit}
                          disabled={frozen}
                          aria-label={`Line ${index + 1} quantity per piece${p.unit ? `, in ${p.unit}` : ''}`}
                          title={p.needsQty ? 'Enter how much one piece uses' : undefined}
                          onChange={(e) => setLine(index, { qtyPerUnit: e.target.value })}
                        />
                        {p.unit && (
                          <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
                            {p.unit}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-2 py-2 align-middle">
                      <div className="relative">
                        <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
                          ₹
                        </span>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          inputMode="decimal"
                          className={cn(field, 'pl-7 text-right tabular-nums', p.needsRate && 'border-accent')}
                          value={line.unitCost}
                          disabled={frozen}
                          // "std 178", never a bare "178": a figure that looks
                          // typed is how an empty box got mistaken for a filled one.
                          placeholder={p.standardRate !== null ? `std ${p.standardRate}` : ''}
                          aria-label={`Line ${index + 1} rate${p.unit ? ` per ${p.unit}` : ''}`}
                          title={
                            p.needsRate
                              ? 'This item has no standard rate. Type one.'
                              : p.standardRate !== null
                                ? `Blank uses the standard rate, ${formatRupees(p.standardRate)}${p.unit ? ` per ${p.unit}` : ''}`
                                : undefined
                          }
                          onChange={(e) => setLine(index, { unitCost: e.target.value })}
                        />
                      </div>
                    </td>
                    <td className="px-2 py-2 align-middle">
                      <div className={readout}>
                        {p.wastage > 0 && (
                          // A line saved when wastage was still typed here keeps it,
                          // so its cost is more than quantity times rate. Said, not hidden.
                          <span
                            className="mr-auto text-xs text-accent"
                            title={`Includes ${p.wastage}% wastage saved on this line earlier`}
                          >
                            +{p.wastage}%
                          </span>
                        )}
                        <span className="whitespace-nowrap font-mono text-sm font-semibold text-foreground">
                          {p.hasItem && p.hasQty ? formatRupees(p.cost) : '—'}
                        </span>
                      </div>
                    </td>
                    <td className="py-2 pl-2 pr-3 align-middle">
                      {rowButtons(
                        () => addLineAfter(index),
                        () => removeLine(index),
                        'component',
                      )}
                      {sized && line.componentItemId && (
                        <button
                          type="button"
                          className="text-primary mx-auto mt-1 flex items-center gap-1 text-[11px] font-medium hover:underline"
                          aria-expanded={sizesShown}
                          title="A quantity for each size, where a size uses more or less than the base size"
                          onClick={() =>
                            setSizesOpen((cur) => {
                              const next = new Set(cur)
                              if (next.has(line.rowKey)) next.delete(line.rowKey)
                              else next.add(line.rowKey)
                              return next
                            })
                          }
                        >
                          <Ruler size={11} /> {differ > 0 ? `${differ} by size` : 'By size'}
                        </button>
                      )}
                    </td>
                  </tr>
                  {sizesShown && (
                    <tr className="border-b border-border/50 bg-secondary/30">
                      <td colSpan={8} className="px-3 pb-3 pt-1">
                        <p className="mb-2 text-xs text-muted-foreground">
                          Quantity per piece by size. A size left blank uses the base size&apos;s {line.qtyPerUnit || '—'} {p.unit}.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {styleSizes.map((z) => {
                            const base = z.id === baseSizeId
                            const own = line.carried.sizes.find((x) => x.sizeId === z.id)
                            return (
                              <label key={z.id} className="flex w-24 flex-col gap-0.5">
                                <span className={cn('text-[11px] font-medium', base ? 'text-primary' : 'text-muted-foreground')}>
                                  {z.code}
                                  {base ? ' · base' : ''}
                                </span>
                                {base ? (
                                  <span className="form-input flex h-8 items-center justify-end bg-secondary/60 text-right text-sm tabular-nums text-muted-foreground">
                                    {line.qtyPerUnit || '—'}
                                  </span>
                                ) : (
                                  <input
                                    type="number"
                                    step="any"
                                    min="0"
                                    inputMode="decimal"
                                    className={cn(field, 'h-8 text-right tabular-nums')}
                                    value={own ? String(own.qtyPerUnit) : ''}
                                    placeholder={line.qtyPerUnit || ''}
                                    disabled={frozen}
                                    aria-label={`Line ${index + 1} quantity for size ${z.code}`}
                                    onChange={(e) => setSizeQty(z.id, e.target.value)}
                                  />
                                )}
                              </label>
                            )
                          })}
                        </div>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                )
              })}
            </tbody>

            <tfoot>
              {byColour ? (
                // Lines that differ by colour: each colour's material, its common lines and its own.
                colourMaterial.map((c, i) => (
                  <tr key={c.colour} className={cn('bg-primary/5', i > 0 && 'border-t border-primary/10')}>
                    <td colSpan={6} className="py-2 pl-3 pr-2">
                      <div className="flex items-center justify-between gap-3">
                        {i === 0 ? <Layers size={16} className="shrink-0 text-primary" /> : <span />}
                        <span className="flex items-center gap-1.5 text-right text-sm font-medium text-primary">
                          Material per piece · <Dot name={c.colour} /> {c.colour}
                        </span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap py-2 pl-2 pr-5 text-right font-mono text-base font-bold text-primary">
                      {formatRupees(c.material)}
                    </td>
                    <td />
                  </tr>
                ))
              ) : (
                <tr className="bg-primary/5">
                  <td colSpan={6} className="py-3 pl-3 pr-2">
                    <div className="flex items-center justify-between gap-3">
                      <Layers size={16} className="shrink-0 text-primary" />
                      <span className="text-right text-sm font-medium text-primary">
                        Total material cost per piece
                      </span>
                    </div>
                  </td>
                  {/* Right-padded to sit under the figures in the cost boxes above. */}
                  <td className="whitespace-nowrap py-3 pl-2 pr-5 text-right font-mono text-base font-bold text-primary">
                    {formatRupees(grandTotal)}
                  </td>
                  <td />
                </tr>
              )}
            </tfoot>
          </table>
        </div>
      </Section>

      <Section icon={FileText} title="Notes">
        <textarea
          id="bom-notes"
          aria-label="Notes"
          rows={2}
          className={field}
          placeholder="Anything the cutting floor or the store should know about this BOM"
          value={notes}
          disabled={frozen}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Section>
    </>
  )

  // A new routing for this style, made over the BOM; saved, it is picked here.
  const routingWindow = makingRouting ? (
    <RoutingFormDialog
      open
      layer="z-[60]"
      preset={{ styleId }}
      onClose={() => setMakingRouting(false)}
      onSaved={() => {
        setMakingRouting(false)
        const before = new Set(styleRoutings.map((r) => r.id))
        void api
          .get<Paginated<RoutingOption>>(`/masters/routings?styleId=${styleId}&active=true&limit=50`)
          .then((r) => {
            setStyleRoutings(r.data)
            const made = r.data.find((x) => !before.has(x.id))
            if (made) setRoutingId(made.id)
          })
          .catch(() => setRoutingReload((n) => n + 1))
      }}
    />
  ) : null

  // ── Step 2: costing ────────────────────────────────────────

  const costTable = (kind: EditCostRow['kind']) => {
    const rows = kind === 'LABOUR' ? labourRows : kind === 'JOB_WORK' ? jobWorkRows : overheadRows
    const label = kind === 'LABOUR' ? 'labour row' : kind === 'JOB_WORK' ? 'job work row' : 'overhead'
    // Labour and job work: a process, its department and rupees for one piece. An overhead: a name, how it is charged, and its cost.
    const perPiece = kind !== 'OVERHEAD'
    const columns = perPiece ? 4 : 5

    return (
      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full min-w-[720px] table-fixed text-sm">
          <colgroup>
            <col />
            {perPiece ? <col className="w-56" /> : <col className="w-72" />}
            <col className="w-36" />
            {kind === 'OVERHEAD' && <col className="w-32" />}
            <col className="w-28" />
          </colgroup>
          <thead className="bg-secondary/60">
            <tr className="border-b border-border">
              <th className={cn(th, 'pl-3 text-left')}>{kind === 'LABOUR' ? 'Work' : kind === 'JOB_WORK' ? 'Outside process' : 'Overhead'}</th>
              <th className={cn(th, 'text-left')}>{perPiece ? 'Department' : 'Charged as'}</th>
              <th className={cn(th, 'text-right')}>{kind === 'LABOUR' ? 'Paid / pc' : kind === 'JOB_WORK' ? 'Rate / pc' : 'Amount'}</th>
              {kind === 'OVERHEAD' && (
                <th className={cn(th, 'text-right')}>
                  Cost <span className="font-medium normal-case tracking-normal">(₹ / pc)</span>
                </th>
              )}
              <th className={cn(th, 'pr-3 text-center')}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={columns} className="px-3 py-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs text-muted-foreground">
                      {kind === 'LABOUR'
                        ? frozen
                          ? 'No labour was entered before this BOM was approved.'
                          : 'No labour yet. Add what one piece pays for cutting, stitching, finishing and packing on our floor.'
                        : kind === 'JOB_WORK'
                          ? frozen
                            ? 'No job work was entered before this BOM was approved.'
                            : 'No job work yet. Add each process sent to an outside unit, at its rate for one piece.'
                        : frozen
                          ? 'No overheads were entered before this BOM was approved.'
                          : 'No overheads yet. Add power, rent or transport, in rupees or as a percentage.'}
                    </p>
                    {!frozen && (
                      <button type="button" className="btn-secondary" onClick={() => addCostRow(kind)}>
                        <Plus size={15} />
                        {kind === 'LABOUR' ? 'Add labour' : kind === 'JOB_WORK' ? 'Add job work' : 'Add overhead'}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )}
            {rows.map((row) => (
              <tr key={row.rowKey} className="border-b border-border/50">
                <td className="py-2 pl-3 pr-2 align-middle">
                  {perPiece ? (
                    (() => {
                      // A name typed before Work was a process still shows, so the row reads as it was saved.
                      const known = processes.some((o) => o.name.toLowerCase() === row.name.trim().toLowerCase())
                      return (
                        <SmartSelect
                          className={field}
                          value={known ? (processes.find((o) => o.name.toLowerCase() === row.name.trim().toLowerCase())?.name ?? row.name) : row.name}
                          disabled={frozen}
                          autoFocus={row.rowKey === addedKey}
                          aria-label={kind === 'JOB_WORK' ? 'Job work process' : 'Labour work'}
                          createNoun="process"
                          onCreate={!frozen && can('masters', 'create') ? (typed) => setAddingProcess({ rowKey: row.rowKey, typed }) : undefined}
                          onChange={(e) => {
                            const op = processes.find((o) => o.name === e.target.value)
                            setCostRow(row.rowKey, { name: e.target.value, ...(op?.departmentId ? { departmentId: op.departmentId } : {}) })
                          }}
                        >
                          <option value="">Pick the work…</option>
                          {row.name.trim() && !known && <option value={row.name}>{row.name} (not in Routing Masters)</option>}
                          {processes.map((o) => (
                            <option key={o.id} value={o.name}>
                              {o.name}
                            </option>
                          ))}
                        </SmartSelect>
                      )
                    })()
                  ) : (
                    <input
                      className={field}
                      value={row.name}
                      disabled={frozen}
                      autoFocus={row.rowKey === addedKey}
                      placeholder="e.g. Factory overhead"
                      aria-label="Overhead name"
                      onChange={(e) => setCostRow(row.rowKey, { name: e.target.value })}
                    />
                  )}
                </td>
                <td className="px-2 py-2 align-middle">
                  {perPiece ? (
                    <SmartSelect
                      className={field}
                      value={row.departmentId}
                      disabled={frozen}
                      aria-label={`Department for ${row.name || `this ${label}`}`}
                      onChange={(e) => setCostRow(row.rowKey, { departmentId: e.target.value })}
                    >
                      <option value="">Not set</option>
                      {processChoices(row.departmentId).map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </SmartSelect>
                  ) : (
                    <SmartSelect
                      className={field}
                      value={row.basis}
                      disabled={frozen}
                      aria-label={`How ${row.name || 'this overhead'} is charged`}
                      onChange={(e) =>
                        setCostRow(row.rowKey, { basis: e.target.value as EditCostRow['basis'] })
                      }
                    >
                      <option value="PER_PIECE">Rupees per piece</option>
                      <option value="PERCENT">% of material + labour + job work</option>
                    </SmartSelect>
                  )}
                </td>
                <td className="px-2 py-2 align-middle">
                  <div className="relative">
                    {row.basis === 'PER_PIECE' && (
                      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
                        ₹
                      </span>
                    )}
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max={row.basis === 'PERCENT' ? 100 : undefined}
                      inputMode="decimal"
                      className={cn(
                        field,
                        'text-right tabular-nums',
                        row.basis === 'PER_PIECE' ? 'pl-7' : 'pr-8',
                      )}
                      value={row.value}
                      disabled={frozen}
                      aria-label={`${row.name || label} amount`}
                      onChange={(e) => setCostRow(row.rowKey, { value: e.target.value })}
                    />
                    {row.basis === 'PERCENT' && (
                      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">
                        %
                      </span>
                    )}
                  </div>
                </td>
                {kind === 'OVERHEAD' && (
                  <td className="px-2 py-2 align-middle">
                    <div className={readout}>
                      <span className="whitespace-nowrap font-mono text-sm font-semibold text-foreground">
                        {row.value.trim() !== '' ? formatRupees(overheadOf(row)) : '—'}
                      </span>
                    </div>
                  </td>
                )}
                <td className="py-2 pl-2 pr-3 align-middle">
                  {rowButtons(
                    () => addCostRow(kind, row.rowKey),
                    () => removeCostRow(row.rowKey),
                    label,
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr className="bg-primary/5">
                <td colSpan={columns - 2} className="py-3 pl-3 pr-2 text-right text-sm font-medium text-primary">
                  {kind === 'LABOUR' ? 'Labour per piece' : kind === 'JOB_WORK' ? 'Job work per piece' : 'Overhead per piece'}
                </td>
                <td className="whitespace-nowrap py-3 pl-2 pr-5 text-right font-mono text-base font-bold text-primary">
                  {formatRupees(kind === 'LABOUR' ? labourCost : kind === 'JOB_WORK' ? jobWorkCost : overheadCost)}
                </td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    )
  }

  const selectedRouting = routings.find((r) => r.id === routingPick)
  const fillAction =
    !frozen && routings.length > 0 ? (
      <div className="flex flex-wrap items-center gap-2">
        {routings.length > 1 && (
          <SmartSelect
            className={cn(field, 'h-9 w-56')}
            value={routingPick}
            aria-label="Routing to fill labour from"
            onChange={(e) => setRoutingPick(e.target.value)}
          >
            {routings.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code} — {r.name}
              </option>
            ))}
          </SmartSelect>
        )}
        <button type="button" className="btn-secondary" onClick={fillFromRouting}>
          Fill from {routings.length === 1 && selectedRouting ? selectedRouting.code : 'routing'}
        </button>
      </div>
    ) : undefined

  const costingStep = (
    <>
      <Section icon={Users} title="Labour" actions={fillAction}>
        {hint('What one piece pays the people who make it on our floor, in rupees.')}
        {costTable('LABOUR')}
      </Section>

      <Section icon={Truck} title="Job Work">
        {hint('Processes sent to an outside unit — kaj button, embroidery, washing — at the job worker’s rate for one piece.')}
        {costTable('JOB_WORK')}
      </Section>

      <Section icon={Factory} title="Overheads">
        {hint('Everything else one piece has to carry — power, rent, transport. Type rupees, or a percentage of material, labour and job work together.')}
        {costTable('OVERHEAD')}
      </Section>

      <Section icon={IndianRupee} title="Cost of one piece">
        {hint(
          byColour
            ? `Material from the first step, with the labour, job work and overheads above — for ${colours[0]}, the BOM's first colour. Each colour's own cost is below.`
            : 'Material from the first step, with the labour, job work and overheads above.',
        )}
        {buildUp(material, labourCost, jobWorkCost, overheadCost, liveCost)}
      </Section>

      {byColour && (
        // Lines that differ by colour (21 Dec 2026): the same labour and job work, each colour's own material, and
        // a percentage overhead of that colour's own total — worked out as the server saves it.
        <Section icon={Layers} title="Cost per colour">
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm tabular-nums">
              <thead className="bg-secondary/60 text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold">Colour</th>
                  <th className="px-3 py-2 text-right font-semibold">Material</th>
                  <th className="px-3 py-2 text-right font-semibold">Labour</th>
                  <th className="px-3 py-2 text-right font-semibold">Job work</th>
                  <th className="px-3 py-2 text-right font-semibold">Overheads</th>
                  <th className="px-3 py-2 text-right font-semibold">Cost per piece</th>
                </tr>
              </thead>
              <tbody>
                {colourMaterial.map((c) => {
                  const base = round(c.material + labourCost + jobWorkCost, 2)
                  const oh = round(
                    overheadRows.reduce((sum, r) => sum + (r.basis === 'PERCENT' ? round((base * (Number(r.value) || 0)) / 100, 2) : round(Number(r.value) || 0, 2)), 0),
                    2,
                  )
                  return (
                    <tr key={c.colour} className="border-t border-border">
                      <td className="px-3 py-2">
                        <span className="flex items-center gap-1.5 font-medium text-foreground">
                          <Dot name={c.colour} /> {c.colour}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right">{formatRupees(c.material)}</td>
                      <td className="px-3 py-2 text-right">{formatRupees(labourCost)}</td>
                      <td className="px-3 py-2 text-right">{formatRupees(jobWorkCost)}</td>
                      <td className="px-3 py-2 text-right">{formatRupees(oh)}</td>
                      <td className="px-3 py-2 text-right font-semibold text-foreground">{formatRupees(round(c.material + labourCost + jobWorkCost + oh, 2))}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Section>
      )}
    </>
  )

  // ── Step 3: pricing ────────────────────────────────────────

  const pricingStep =
    cost <= 0 ? (
      <div className="flex items-start gap-3 rounded-lg border border-accent/40 bg-accent/5 p-3">
        <AlertCircle size={16} className="mt-0.5 shrink-0 text-accent" />
        <p className="text-sm text-foreground">
          This BOM has no cost yet, so there is nothing to price. Go back and enter its materials and
          costing first.
        </p>
      </div>
    ) : (
      <>
        <Section icon={Layers} title="Cost of one piece">
          {hint('As saved on the costing step.')}
          {buildUp(
            Number(current?.totalCost ?? 0),
            Number(current?.labourCost ?? 0),
            Number(current?.jobWorkCost ?? 0),
            Number(current?.overheadCost ?? 0),
            cost,
          )}
        </Section>

        <Section icon={IndianRupee} title="Selling price">
          {hint(
            'Type a margin and the price is worked out, or type the price and the margin is worked back. The margin is a share of the selling price — at 20%, the price is the cost ÷ 0.80. Prices are before GST, rounded up to the rupee.',
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="form-label" htmlFor="bom-margin">
                Margin
              </label>
              <div className="relative">
                <input
                  id="bom-margin"
                  type="number"
                  step="any"
                  min="0"
                  max="99.99"
                  inputMode="decimal"
                  className={cn(field, 'pr-8 text-right tabular-nums')}
                  value={margin}
                  placeholder="e.g. 20"
                  onChange={(e) => typeMargin(e.target.value)}
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">
                  %
                </span>
              </div>
            </div>

            <div>
              <label className="form-label" htmlFor="bom-price">
                Selling price per piece
              </label>
              <div className="relative">
                <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
                  ₹
                </span>
                <input
                  id="bom-price"
                  type="number"
                  step="any"
                  min="0"
                  inputMode="decimal"
                  className={cn(field, 'pl-7 text-right font-semibold tabular-nums')}
                  value={price}
                  onChange={(e) => typePrice(e.target.value)}
                />
              </div>
            </div>

            <div className="rounded-lg border border-border bg-card px-4 py-2.5">
              <p className="text-xs text-muted-foreground">Profit per piece</p>
              <p
                className={cn(
                  'font-mono text-lg font-bold',
                  profit !== null && profit < 0 ? 'text-red-400' : 'text-primary',
                )}
              >
                {profit !== null ? formatRupees(profit) : '—'}
              </p>
              {withGst !== null && (
                <p className="text-xs text-muted-foreground">
                  {formatRupees(withGst)} with {gstRate}% GST
                </p>
              )}
            </div>
          </div>

          {profit !== null && profit < 0 && (
            <p className="text-xs text-red-400">
              This price is below the cost: every piece sold loses {formatRupees(-profit)}.
            </p>
          )}

          <div className="space-y-1 text-xs text-muted-foreground">
            {revising && (
              <p>
                The cost stays as approved; to change it, go back and change the materials or labour, which makes a new version.
                The price changes on this version, and every change is kept in the log.
              </p>
            )}
            {current?.pricedBy && (
              <p>
                Last priced by <span className="text-foreground">{current.pricedBy.name}</span>
                {current.pricedAt && ` on ${formatDate(current.pricedAt)}`}.
              </p>
            )}
          </div>
        </Section>
      </>
    )

  // ── Frame ──────────────────────────────────────────────────

  const footerFigure =
    step === 1
      ? { label: byColour ? `Material per piece · ${colours[0]}` : 'Material per piece', amount: grandTotal }
      : step === 2
        ? { label: 'Cost per piece', amount: liveCost }
        : { label: 'Selling price', amount: hasPrice ? priceNum : null }

  const primaryLabel =
    step === 1
      ? !canCost
        ? isEdit
          ? frozen
            ? 'Save notes'
            : 'Save changes'
          : 'Create BOM'
        : frozen
          ? 'Next'
          : 'Save and continue'
      : step === 2
        ? frozen
          ? 'Next'
          : 'Save and continue'
        : 'Save price'
  const primaryMoves = primaryLabel === 'Next' || primaryLabel === 'Save and continue'

  const primaryButton = (
    <button
      type="button"
      className="btn-primary"
      onClick={submit}
      disabled={saving || (step === 3 && cost <= 0)}
      data-hotkey="save"
      aria-keyshortcuts="Control+S Meta+S"
    >
      {saving ? <Loader2 size={15} className="animate-spin" /> : primaryMoves ? null : <Save size={15} />}
      {primaryLabel}
      {!saving && primaryMoves && <ArrowRight size={15} />}
    </button>
  )

  /** What step 1 still lacks, said in the footer. */
  const stillNeeds =
    step === 1 && !frozen
      ? [missingQty > 0 && `${missingQty} line${missingQty === 1 ? ' needs' : 's need'} a quantity`, missingProcess > 0 && `${missingProcess} without a process`]
          .filter(Boolean)
          .join(' · ')
      : ''

  return (
    // The form frame every data-entry form sits in: it stops at the sidebar, so
    // the menu stays usable, and opened over a quotation it sits above it.
    <FormFrame
      icon={Box}
      title={title}
      subtitle={
        <>
          {statusBadge && <span className={cn(statusBadge.cls, 'mr-2 align-middle')}>{statusBadge.label}</span>}
          {summary || 'Pick a style and colour, then list what goes into one piece.'}
        </>
      }
      // The whole width beside the sidebar, as the order forms: the component lines need it.
      width="max-w-none"
      primary={primaryButton}
      error={error}
      busy={saving}
      onClose={onClose}
      footerNote={stillNeeds ? <span className="text-accent">{stillNeeds}</span> : undefined}
      footer={
        <>
          <div className="mr-2 text-right">
            <p className="text-xs text-muted-foreground">{footerFigure.label}</p>
            <p className="font-mono text-sm font-bold text-foreground">{footerFigure.amount !== null ? formatRupees(footerFigure.amount) : '—'}</p>
          </div>
          {step === 1 ? (
            <button type="button" onClick={onClose} className="btn-secondary" disabled={saving}>
              Cancel
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setError(null)
                setStep((step - 1) as Step)
              }}
              className="btn-secondary"
              disabled={saving}
            >
              <ArrowLeft size={15} />
              Back
            </button>
          )}
          {/* An approver on an approved BOM can still correct its notes. */}
          {step === 1 && canCost && frozen && (
            <button type="button" className="btn-secondary" disabled={saving} onClick={() => saveMaterials('close')}>
              <Save size={15} />
              Save notes
            </button>
          )}
        </>
      }
    >
      <div ref={topRef} className="-mt-3 h-0" aria-hidden="true" />
      {/* Where the person is, as the MO window's steps. Not clickable: each step saves on the way out. */}
      {canCost && (
        <ol className="grid grid-cols-3 gap-1.5" aria-label="Steps">
          {STEPS.map((s) => {
            const done = step > s.id
            const active = step === s.id
            return (
              <li
                key={s.id}
                aria-current={active ? 'step' : undefined}
                className={cn('flex items-center gap-2.5 rounded-lg border bg-card px-3 py-2', active ? 'border-primary ring-1 ring-primary' : 'border-border')}
              >
                <span
                  className={cn(
                    'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                    done ? 'bg-primary text-primary-foreground' : active ? 'border-2 border-primary text-primary' : 'bg-secondary text-muted-foreground',
                  )}
                >
                  {done ? <Check size={14} /> : s.id}
                </span>
                <span className="min-w-0">
                  <span className={cn('block truncate text-sm font-semibold', active ? 'text-primary' : 'text-foreground')}>{s.label}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">{s.hint}</span>
                </span>
              </li>
            )
          })}
        </ol>
      )}

      {frozen && step !== 3 && (
        <div className="flex items-start gap-3 rounded-lg border border-accent/40 bg-accent/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-accent" />
          <p className="text-sm text-foreground">
            This BOM is obsolete, so it is kept as it was. To use it again, choose Restore as new version on the BOM list.
          </p>
        </div>
      )}

      {revising && step !== 3 && (
        <div className="flex items-start gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-primary" />
          <p className="text-sm text-foreground">
            <b>This BOM is approved and in use.</b> Change its materials, costing or notes and the change is saved as a new version, a draft:
            v{current?.version} stays in use until the new version is approved, and orders and MOs already made keep v{current?.version}.
            {canCost ? ' Notes are part of it too. Only the price changes on this version.' : ' Notes are part of it too.'}
          </p>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-3 rounded-lg border border-accent/40 bg-accent/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-accent" />
          <p className="text-sm text-foreground">{notice}</p>
        </div>
      )}

      {step === 1 && !current && <BomReusePanel key={copyVersion} ref={reuseRef} styleId={styleId} color={color} source={copySource} disabled={saving} onCopy={loadSource}
        itemLabels={Object.fromEntries(items.map(i => [i.id, { name: i.name, shade: itemShade(i), unit: i.uom?.symbol, category: [i.category?.parent?.name, i.category?.name].filter(Boolean).join(' / ') }]))}
        processLabels={Object.fromEntries(departments.map(d => [d.id, d.name]))}
        lines={lines.filter(l => l.componentItemId).map(l => ({ componentItemId: l.componentItemId, departmentId: l.departmentId || null,
          component: l.carried.component, qtyPerUnit: Number(l.qtyPerUnit) || 0, wastagePercent: l.carried.wastagePercent,
          unitCost: l.unitCost.trim() !== '' ? Number(l.unitCost) : itemsById.get(l.componentItemId)?.standardRate == null ? null : Number(itemsById.get(l.componentItemId)?.standardRate), sizes: l.carried.sizes }))} />}
      {step === 1 && materialsStep}
      {step === 2 && costingStep}
      {step === 3 && pricingStep}

      {savedDraft && !reviewing && (
        <FormFrame
          icon={CheckCircle2}
          title="Saved as a draft"
          subtitle={`${savedDraft.style?.code ?? style?.code ?? ''}${savedDraft.color ? ` · ${savedDraft.color}` : ''} · v${savedDraft.version}`}
          width="max-w-lg"
          primaryInHeader={false}
          onClose={onClose}
          primary={
            mayApprove ? (
              <button type="button" className="btn-primary" onClick={() => setReviewing(savedDraft.id)}>
                <ClipboardCheck size={15} /> Review and approve now
              </button>
            ) : (
              <button type="button" className="btn-primary" onClick={onClose}>
                OK
              </button>
            )
          }
          footer={
            mayApprove ? (
              <button type="button" className="btn-secondary" onClick={onClose}>
                Later
              </button>
            ) : undefined
          }
        >
          <div className="space-y-3">
            <div className="flex items-start gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-primary" />
              <p className="text-sm text-foreground">
                Orders and MOs use only an approved BOM, so this one is <b>not in use yet</b>.
                {revisedFrom ? ` Until it is approved, v${revisedFrom} stays in use.` : ''}
              </p>
            </div>
            <p className="text-sm text-muted-foreground">
              {mayApprove
                ? 'Review it now and approve it, or approve it later from Bill of Materials → Drafts.'
                : 'Someone who may approve masters approves it, from Bill of Materials → Drafts.'}
            </p>
          </div>
        </FormFrame>
      )}
      {reviewing && (
        <BomReviewDialog
          bomId={reviewing}
          onClose={onClose}
          onEdit={() => {
            setReviewing(null)
            setSavedDraft(null)
          }}
          onApproved={(message) => {
            onSaved(message)
            onClose()
          }}
        />
      )}
      {routingWindow}
      {variantsFor && (
        // The item's own Variants window, over this form (21 Dec 2026): a missing colour is added there, never here.
        <ItemVariantsDialog
          item={{ id: variantsFor.id }}
          onClose={() => setVariantsFor(null)}
          onSaved={(message) => {
            const parentId = variantsFor.id
            void fillPending(parentId)
              .then((n) => setNotice(n ? `${message} ${n} colour line${n === 1 ? '' : 's'} of ${variantsFor.code} now ${n === 1 ? 'has its' : 'have their'} variant.` : message))
              .catch(() => setNotice(message))
          }}
        />
      )}
      {addingProcess && (
        <MasterFormDialog<ProcessOption & Record<string, unknown>>
          open
          stacked
          onClose={() => setAddingProcess(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            setProcesses((list) => [...list.filter((o) => o.id !== row.id), row])
            setCostRow(addingProcess.rowKey, { name: row.name, ...(row.departmentId ? { departmentId: row.departmentId } : {}) })
          }}
          resource="operations"
          fields={processFormFields}
          initialValues={{ ...(addingProcess.typed ? { name: addingProcess.typed } : {}), isActive: true }}
          title="Process"
          columns={3}
        />
      )}
      {addingItem && (
        <MasterFormDialog<ItemOption & Record<string, unknown>>
          open
          stacked
          onClose={() => setAddingItem(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            setItems((list) => [...list.filter((i) => i.id !== row.id), row])
            const at = placeOf(row)
            // Its process: the new item's own, else its sub-category's — unless one was picked by hand.
            const process = row.departmentId || processFor({ categoryId: at.main, subCategoryId: at.sub, componentItemId: '' })
            setLines((ls) =>
              ls.map((l) =>
                l.rowKey === addingItem.rowKey
                  ? {
                      ...l,
                      componentItemId: row.id,
                      ...(at.main ? { categoryId: at.main, subCategoryId: at.sub } : {}),
                      ...(process && (!l.departmentId || l.departmentId === processFor(l)) ? { departmentId: process } : {}),
                      carried: nothingCarried,
                    }
                  : l,
              ),
            )
          }}
          resource="items"
          fields={itemFormFields}
          initialValues={(() => {
            const line = lines.find((l) => l.rowKey === addingItem.rowKey)
            return {
              ...(addingItem.typed ? { name: addingItem.typed } : {}),
              ...(line?.categoryId ? { mainCategoryId: line.categoryId } : {}),
              ...(line?.subCategoryId ? { subCategoryId: line.subCategoryId } : {}),
              isActive: true,
            }
          })()}
          title="Item"
          columns={4}
          wide
        />
      )}
    </FormFrame>
  )
}

/** One figure in the "material + labour + overhead = cost" sum. */
function Term({ label, amount, strong }: { label: string; amount: number; strong?: boolean }) {
  return (
    <div
      className={cn(
        'flex-1 rounded-lg border px-4 py-3',
        strong ? 'border-primary/30 bg-primary/5' : 'border-border bg-card',
      )}
    >
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className={cn('mt-1 font-mono text-lg font-bold', strong ? 'text-primary' : 'text-foreground')}>
        {formatRupees(amount)}
      </p>
    </div>
  )
}

function Operator({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="flex items-center justify-center text-muted-foreground" aria-hidden="true">
      <Icon size={16} />
    </span>
  )
}
