'use client'
import { lockBodyScroll } from '@/lib/scrollLock'
import { BomReusePanel, type BomReuseHandle } from './BomReusePanel'
import type { BomCopyPlan, CopyNote } from './BomCopyDialog'
import type { Routing } from './RoutingFormDialog'
// Loaded when first opened: a new routing for this style, made over this form.
const RoutingFormDialog = dynamic(() => import('./RoutingFormDialog').then((m) => m.RoutingFormDialog), { ssr: false })
// Loaded when first opened: an item's own Variants window, to add a colour Split by colour did not find.
const ItemVariantsDialog = dynamic(() => import('./ItemVariantsDialog').then((m) => m.ItemVariantsDialog), { ssr: false })
import { nextBomVersion } from './bomVersion'
import { Dot } from '@/components/purchase/VariantChips'
import { StepInput } from '@/components/ui/StepInput'

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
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
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  AlertTriangle,
  Pencil,
  Copy,
  Search,
  Info,
  Split,
  type LucideIcon,
} from 'lucide-react'
import { bomStageFor, bomStageOptions, completeOutsourceCover, perPieceAverage } from '@ld-erp/shared'
import { api, ApiError, can, masterResource, type Paginated } from '@/lib/api'
import { cn, formatDate, formatRupees } from '@/lib/utils'
import { fetchEveryPage } from '@/lib/export'
import { categoryIcon, itemShade, type ShadeFields } from '@/lib/items'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { supplierFormFields } from '@/components/masters/supplierFormFields'
import { BomStyleEdit } from '@/components/masters/BomStyleEdit'
import { BomColourChooser } from '@/components/masters/BomColourChooser'
import { BomSeparateDialog } from '@/components/masters/BomSeparateDialog'
import { itemFormFields, ITEM_TYPE_LABEL } from '@/components/masters/itemFormFields'
import { withVariantPicker } from '@/components/masters/variantField'
import { processFormFields } from '@/components/masters/processFormFields'
import { OVERHEAD_LIST, overheadListFields } from '@/components/masters/overheadFields'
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
  /** The material on the form it belongs to: a colour-wise material's lines share it. None = on its own. */
  materialGroup?: string | null
  /** A colour's line on another colour's item, on purpose: a contrast (white collar on a navy shirt). */
  contrast?: boolean
  /** The stage that uses it (26 Dec 2026); none = the department's only, else last, stage on the routing. */
  stageOperationId?: string | null
  /** Must be issued before work is recorded at its stage; off for what the contractor brings himself. */
  mustIssue?: boolean
  /** With its design and colour (ShadeFields): several fabric items share a name. */
  componentItem?: ShadeFields & {
    id: string
    code: string
    name: string
    standardRate: string | number | null
    uom?: { symbol: string } | null
    /** A colour variant's parent (FAB-002 for FAB-002/WT): a copy matches the new style's colours by it. */
    parentItemId?: string | null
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
  /** Job work (30 Dec 2026): the process sent out, who does it, and whether it is the one Complete outsource row. */
  operationId?: string | null
  operation?: { id: string; name: string } | null
  supplierId?: string | null
  supplier?: { id: string; code?: string; name: string } | null
  completeOutsource?: boolean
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
    /** Its garment type: BOMs to copy from are offered first among the same garment's. */
    category?: string | null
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

/*
 * + New item from a material (22 Dec 2026, the owner: a thread in its colours, like a fabric): the Items
 * master's form with its Colours & sizes, so one item is made with a variant for each colour ticked.
 * Nothing is ticked for the person (never pre-ticked); each colour's line then takes its own variant.
 */
const NEW_ITEM_FIELDS = withVariantPicker(itemFormFields)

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
  /** Its garment type: BOMs to copy from are offered first among the same garment's. */
  category?: string | null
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
  /** The style it is made for; none for a routing shared by a garment type or every style. */
  styleId?: string | null
  steps?: Array<{
    sequence: number
    ratePerPiece: number | string | null
    /** Done on our floor, or sent to an outside unit: a labour row, or a job work row. */
    execution?: 'IN_HOUSE' | 'OUTSOURCED'
    departmentId?: string
    department?: { id: string; name: string } | null
    /** Its kind tells a production stage from QC and Packing, for Complete outsource. */
    operation?: { name: string; kind?: string | null } | null
    operationId?: string
    isQcStep?: boolean
  }>
}

/** Who does which process for us, off the rate cards (GET /inventory/job-work/orders/worker-processes). */
interface WorkerProcess {
  jobWorkerId: string
  operationId: string
  process: string
  /** Only for those who see purchase money, and only when the card has one rate for the pair. */
  rate: number | null
  basis: string | null
  varies: boolean
}

/** A supplier marked Job worker. */
interface JobWorkerOption {
  id: string
  code: string
  name: string
}

/** GET /masters/routings?forStyle=: the style's own routings and the shared one it follows, and which it follows. */
interface StyleRoutings {
  data: RoutingOption[]
  follows: { id: string; applies: 'STYLE' | 'ASSIGNED' | 'CATEGORY' | 'ANY' } | null
}

/** Why a shared routing is the style's, in words: "chosen on the style". */
const FOLLOWS_WORDS: Record<'STYLE' | 'ASSIGNED' | 'CATEGORY' | 'ANY', string> = {
  STYLE: "the style's own",
  ASSIGNED: 'chosen on the style',
  CATEGORY: "its garment type's",
  ANY: 'the routing for any style',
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
  /**
   * A separate BOM for some colours of a BOM (23 Dec 2026): a new BOM for `presetColours`, its copy window opened on
   * this BOM to copy it for them. Saving does not stop to say that BOM exists — it is the one split from.
   */
  copyFromId?: string
  /** That BOM's version, for the line at the top: "A separate BOM for Navy and Teal, from v1.0". */
  copyFromVersion?: string
  /**
   * Offered on a saved BOM of two colours or more: "Make a separate BOM for some colours…". The page closes this
   * window and opens a new one for them (copyFromId). Unset, the link is not shown.
   */
  onSeparate?: (from: Bom, colours: string[]) => void
}

/*
 * The BOM window, switched to the style's own BOM on its word (23 Dec 2026, the owner: "if a BOM already exists for
 * that style, give 2 options: use that BOM or create new anyway"). "Use that BOM" opens the existing one in this same
 * window, to change it, in place of the new one; every place that opens a new BOM gets it. A sample keeps its own flow.
 */
export function BomFormDialog(props: Props) {
  const [instead, setInstead] = useState<Bom | null>(null)
  useEffect(() => {
    if (!props.open) setInstead(null)
  }, [props.open])
  const useExisting = async (bom: Bom) => {
    // The BOM in full (its costing, routing and sizes), as the BOM list opens it to edit.
    const full = await api.get<{ data: Bom }>(`/masters/bom/${bom.id}`).catch(() => null)
    setInstead(full?.data ?? bom)
  }
  return <BomFormWindow {...props} record={instead ?? props.record} onUseExisting={props.forSample || props.record || instead ? undefined : useExisting} />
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
  /** The wastage % as it is being typed ("2." stays "2."); the figure itself is carried.wastagePercent. */
  wastageText?: string
  /**
   * The material it is a line of (21 Dec 2026, the style BOM): a common
   * material is one line; a colour-wise one is a line for each colour, or
   * group of colours, all sharing this. Saved as the line's material number.
   */
  group: string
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
  /** Another colour's item on this colour's line, on purpose: a contrast. Without it, another colour's fabric is refused. */
  contrast: boolean
  /** The stage chosen for it; '' = the department's only, else last, stage on the routing (bomStageFor). */
  stageOperationId: string
  /** Must be issued before work at its stage; off for what the contractor brings himself. */
  mustIssue: boolean
  /**
   * On screen only: a line Split by colour made for a colour whose variant of
   * the fabric does not exist yet. It waits, amber, for the variant to be made
   * in the item's own Variants window.
   */
  pending?: { parentId: string; parentCode: string; colour: string; size?: string }
}

/** A labour, job work or overhead row while it is being typed. */
interface EditCostRow {
  rowKey: number
  kind: 'LABOUR' | 'JOB_WORK' | 'OVERHEAD'
  name: string
  departmentId: string
  basis: 'PER_PIECE' | 'PERCENT'
  value: string
  /** Job work: the process (Masters → Processes), the job worker, and the one Complete outsource row. */
  operationId: string
  supplierId: string
  completeOutsource: boolean
  /** The saved job worker's name, shown even when they are no longer in the job worker list. */
  supplierName?: string
}

let nextRowKey = 0
let nextGroupKey = 0
const newGroup = () => `m${nextGroupKey++}`

const emptyLine = (): EditLine => ({
  rowKey: nextRowKey++,
  group: newGroup(),
  categoryId: '',
  subCategoryId: '',
  componentItemId: '',
  departmentId: '',
  qtyPerUnit: '',
  unitCost: '',
  carried: nothingCarried,
  colors: [],
  contrast: false,
  stageOperationId: '',
  mustIssue: true,
})

/** Colours compared the way the server does: trimmed, any case. */
const colourKey = (c: string) => c.trim().toLowerCase()
/**
 * Above this many colours (23 Dec 2026, the owner: a style with 61), the BOM's colours are chosen from a list rather
 * than one chip each, and a colour-wise material's collapsed line counts its ready colours rather than naming each.
 */
const MANY_COLOURS = 12
/** Above this many colour lines in a material, its table can be searched and narrowed to what is missing. */
const MANY_ROWS = 8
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
  operationId: '',
  supplierId: '',
  completeOutsource: false,
})

/** A saved costing row, as the form edits it. */
const costRowOf = (c: BomCostLine): EditCostRow => ({
  rowKey: nextRowKey++,
  kind: c.kind,
  name: c.name,
  departmentId: c.departmentId ?? '',
  basis: c.basis,
  value: plain(c.value),
  operationId: c.operationId ?? '',
  supplierId: c.supplierId ?? '',
  completeOutsource: c.completeOutsource === true,
  supplierName: c.supplier?.name,
})

/** A costing row as a save sends it; the process and job worker are job work's only. */
const costPayloadOf = (r: EditCostRow) => {
  const jobWork = r.kind === 'JOB_WORK'
  return {
    kind: r.kind,
    name: r.name.trim(),
    departmentId: r.departmentId || null,
    basis: r.kind !== 'OVERHEAD' ? ('PER_PIECE' as const) : r.basis,
    value: Number(r.value),
    ...(jobWork ? { operationId: r.operationId || null, supplierId: r.supplierId || null, completeOutsource: r.completeOutsource } : {}),
  }
}

/** The name the one Complete outsource row is saved under (the server names it so too). */
const COMPLETE_OUTSOURCE = 'Complete outsource'

const round = (n: number, dp: number) => Number(n.toFixed(dp))

/**
 * The lines as they are saved: material by material, in the order the
 * materials are on screen, each line with its material's number. A line with
 * no item and no quantity is left out quietly, as a blank row always was.
 */
function payloadOf(ls: EditLine[]) {
  const kept = ls.filter((l) => l.componentItemId && l.qtyPerUnit.trim() !== '')
  const order: string[] = []
  for (const l of kept) if (!order.includes(l.group)) order.push(l.group)
  return order
    .flatMap((g, gi) =>
      kept
        .filter((l) => l.group === g)
        .map((l) => ({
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
          ...(l.contrast ? { contrast: true } : {}),
          ...(l.stageOperationId ? { stageOperationId: l.stageOperationId } : {}),
          ...(l.mustIssue === false ? { mustIssue: false } : {}),
          materialGroup: String(gi + 1),
        })),
    )
    .map((l, index) => ({ ...l, sortOrder: index }))
}

/** The materials as they would be saved, with the BOM's colours: what tells a change from none. */
const materialsKey = (ls: EditLine[], baseSizeId = '', routingId = '', colours: string[] = []) =>
  JSON.stringify([baseSizeId, routingId, colours.map(colourKey), payloadOf(ls)])

/**
 * Saved lines as the form holds them, each in its material (21 Dec 2026).
 * Lines saved with a material share it. A colour line saved before materials
 * were (a test BOM only: none on live) joins the other colour lines of its
 * fabric, process and part. Any other line is a material of its own, as every
 * line of an older BOM is. `colourOf` maps a line's colours onto this BOM's
 * (a BOM copied from); a line left with none of them becomes common, on its own.
 * `average` is for a sample's BOM (LD-559): each line comes in at its average.
 */
function toEditLines(saved: BomLine[], colourOf?: (colors: string[]) => string[], average = false): EditLine[] {
  const groups = new Map<string, string>()
  const groupFor = (key: string) => {
    const known = groups.get(key)
    if (known) return known
    const made = newGroup()
    groups.set(key, made)
    return made
  }
  return saved.map((l) => {
    const own = l.colors ?? []
    const colors = colourOf ? colourOf(own) : own
    const group =
      own.length > 0 && colors.length === 0
        ? newGroup()
        : l.materialGroup
          ? groupFor(`m:${l.materialGroup}`)
          : colors.length
            ? groupFor(`c:${(l.componentItem?.code ?? l.componentItemId).split('/')[0]}|${l.departmentId ?? ''}|${(l.component ?? '').trim().toLowerCase()}`)
            : newGroup()
    const line: EditLine = {
      rowKey: nextRowKey++,
      group,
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
      colors,
      contrast: l.contrast ?? false,
      stageOperationId: l.stageOperationId ?? '',
      mustIssue: l.mustIssue ?? true,
    }
    return average ? asAverageLine(line) : line
  })
}

/**
 * A sample's BOM (LD-559, owner 24 Dec 2026): one opened from its sample (`forSample`), a released round's own
 * record, or any BOM of a style still in sampling (a draft opened from Masters, or a new version made of a record).
 * It asks for Avg / pc, with the wastage in it, and has no waste box of its own. A production BOM is none of these.
 */
function isSampleBomOf(forSample: boolean, bom?: Pick<Bom, 'sampleRecord' | 'style'> | null): boolean {
  return forSample || !!bom?.sampleRecord || bom?.style?.stage === 'DEVELOPMENT'
}

/**
 * A sample line as the merchandiser quotes it: what one piece uses, wastage included, so the line carries none.
 * An older line that has a waste % opens with its quantity, and each size's, grossed up by it. The quantity the
 * sample needs is the same; saving stores the average at 0%. A line with no waste is returned as it is.
 */
function asAverageLine(l: EditLine): EditLine {
  const waste = l.carried.wastagePercent
  if (!(waste > 0)) return l
  const qty = Number(l.qtyPerUnit)
  return {
    ...l,
    // Nothing typed yet, or nothing readable: nothing to gross up.
    qtyPerUnit: l.qtyPerUnit.trim() !== '' && Number.isFinite(qty) ? String(perPieceAverage(qty, waste)) : l.qtyPerUnit,
    wastageText: undefined,
    carried: {
      ...l.carried,
      wastagePercent: 0,
      sizes: l.carried.sizes.map((z) => ({ ...z, qtyPerUnit: perPieceAverage(z.qtyPerUnit, waste) })),
    },
  }
}

/** The labour, job work and overheads as they would be saved. */
const costingKey = (rows: EditCostRow[]) =>
  JSON.stringify(
    rows
      .filter((r) => r.name.trim() !== '' || r.value.trim() !== '')
      .map((r) => [r.kind, r.name.trim(), r.departmentId || '', r.kind !== 'OVERHEAD' ? 'PER_PIECE' : r.basis, Number(r.value), r.operationId || '', r.supplierId || '', r.completeOutsource]),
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
  return categoryIcon(`${item?.category?.name ?? ''} ${item?.type ?? ''}`)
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
function BomFormWindow({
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
  onUseExisting,
  copyFromId,
  copyFromVersion,
  onSeparate,
}: Props & { onUseExisting?: (bom: Bom) => void }) {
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
  /** The Colours master's names: "Yarn Dyed Check — Blue" is Blue, though Blue is none of the style's colours. */
  const [masterColours, setMasterColours] = useState<string[]>([])
  // Masters → Item Categories: every sub-category is offered, not only those that already have items.
  const [categories, setCategories] = useState<CategoryOption[]>([])
  /**
   * A new item being made from a component line's dropdown, in the Items
   * master's own form over this one. Saved, it is in Masters → Items like any
   * other, and goes into that line.
   */
  const [addingItem, setAddingItem] = useState<{ rowKey: number; typed: string } | null>(null)
  // The style's own form, open over this one (23 Dec 2026): a style changed without closing the BOM.
  const [editingStyle, setEditingStyle] = useState(false)
  // Picking the colours of a separate BOM, made from this one (onSeparate).
  const [separating, setSeparating] = useState(false)
  const mayEditStyle = can('masters', 'edit')
  const mayAddItem = can('masters', 'create')
  const [departments, setDepartments] = useState<DepartmentOption[]>([])
  // What the material lines' Process and the labour rows' Department offer: the
  // departments that are processes (not Accounts, HR & Admin or Store), and the
  // one a line already holds even when it is not, so an older BOM still shows it.
  const processChoices = (current: string | null | undefined) =>
    departments.filter((d) => d.isProcess || (Boolean(current) && d.id === current))
  /** The processes in Routing Masters, in floor order: the labour rows' Work. */
  const [processes, setProcesses] = useState<ProcessOption[]>([])
  /** An older job work row with only a name that is a process's: the form shows it as that process, so it saves as it. */
  const linkedToProcess = (r: EditCostRow): EditCostRow => {
    if (r.kind !== 'JOB_WORK' || r.completeOutsource || r.operationId || !r.name.trim()) return r
    const o = processes.find((x) => x.name.toLowerCase() === r.name.trim().toLowerCase())
    return o ? { ...r, operationId: o.id, departmentId: r.departmentId || o.departmentId || '' } : r
  }
  /** A new process being added from a labour row, in the Routing Masters form over this one. */
  const [addingProcess, setAddingProcess] = useState<{ rowKey: number; typed: string } | null>(null)
  const [routings, setRoutings] = useState<RoutingOption[]>([])
  /** Job work costing (30 Dec 2026): the job workers, and who does which process off the rate cards. */
  const [jobWorkers, setJobWorkers] = useState<JobWorkerOption[]>([])
  const [workerProcesses, setWorkerProcesses] = useState<WorkerProcess[]>([])
  /** Job work rows whose job worker list shows every job worker, not only those who do the process. */
  const [allWorkersFor, setAllWorkersFor] = useState<Set<number>>(new Set())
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
  /**
   * The routing the style follows (23 Dec 2026, the owner: "if we created
   * routing at style then it should come pre fill in bom"): its own, else the
   * shared one chosen on the style, else its garment type's, else any style's.
   * A new BOM starts on it until the box is changed by hand.
   */
  const [follows, setFollows] = useState<{ id: string; applies: 'STYLE' | 'ASSIGNED' | 'CATEGORY' | 'ANY' } | null>(null)
  const routingTouched = useRef(false)
  const [routingReload, setRoutingReload] = useState(0)
  const [makingRouting, setMakingRouting] = useState(false)
  /**
   * The picked routing opened over the BOM (30 Dec 2026, the owner): the style's own is edited; a shared one is
   * customised — a copy for this style, as the Style form does — so the other styles keep theirs.
   */
  const [routingOpen, setRoutingOpen] = useState<{ record: Routing | null; preset: { styleId: string; from: Routing } | null } | null>(null)
  const [openingRouting, setOpeningRouting] = useState(false)
  /** A job worker added from a job work row without leaving the BOM (30 Dec 2026, the owner). */
  const [addingWorker, setAddingWorker] = useState<{ rowKey: number; typed: string } | null>(null)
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
  /** The routing picked on the BOM, and whether it is this style's own (edited in place) or shared (customised). */
  const pickedRouting = routingId ? styleRoutings.find((r) => r.id === routingId) : undefined
  const pickedOwn = !!pickedRouting && !!styleId && pickedRouting.styleId === styleId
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
  /*
   * The style BOM's materials (21 Dec 2026, the owner's Materials step): the
   * materials opened to change them; the lines ticked for Apply to selected
   * colours or Bulk assign; the lines of a colour taken off this BOM, set aside
   * until it is ticked again (never saved); the ⋯ menu open; the material
   * whose colour variants are being looked up ("*" for a colour being added);
   * and each parent item's variants by colour, once looked up.
   */
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [aside, setAside] = useState<Record<string, { colour: string; lines: EditLine[]; joined: number[] }>>({})
  // A colour-wise material with many colour lines: what its table is searched for, and whether only missing ones show.
  const [rowView, setRowView] = useState<Record<string, { find: string; missing: boolean }>>({})
  // Above MANY_COLOURS, the lists of every colour: Material per piece shows a few until asked; the costing and pricing
  // tables are searched by colour, and a margin can be given to every colour shown at once.
  const [allCostColours, setAllCostColours] = useState(false)
  const [tableFind, setTableFind] = useState<Record<'cost' | 'price' | 'one', string>>({ cost: '', price: '', one: '' })
  const [bulkMargin, setBulkMargin] = useState('')
  const [menu, setMenu] = useState<{ kind: 'material' | 'line' | 'copy'; key: string } | null>(null)
  const [busyGroup, setBusyGroup] = useState<string | null>(null)
  const variantCache = useRef(new Map<string, Map<string, ItemOption>>())
  /** Each parent's variants, all of them: an item in colours and sizes has several in one colour. */
  const variantList = useRef(new Map<string, ItemOption[]>())
  /** What the selection bar of a colour-wise material applies, and the colours a line is copied to. */
  const [applyQty, setApplyQty] = useState('')
  const [applyRate, setApplyRate] = useState('')
  const [assignItem, setAssignItem] = useState('')
  const [copyTargets, setCopyTargets] = useState<string[]>([])
  /** A word on what an action just did, at the foot of the window for a few seconds. */
  const [flashText, setFlashText] = useState<string | null>(null)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flash = (text: string) => {
    setFlashText(text)
    if (flashTimer.current) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlashText(null), 4000)
  }
  // The item whose own Variants window is open over this form, to add a colour Split by colour did not find.
  // The item whose Variants window is open over the form; opened for one colour's line, that colour and the line, so
  // the line takes the variant once the person has ticked it and pressed Make (nothing comes ticked: 22 Dec 2026).
  const [variantsFor, setVariantsFor] = useState<{ id: string; code: string; colour?: string; rowKey?: number } | null>(null)
  // A ⋯ menu closes on a click outside it, and on Escape — which then does not close the whole form.
  useEffect(() => {
    if (!menu) return
    const click = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('[data-bom-menu]')) setMenu(null)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      setMenu(null)
    }
    document.addEventListener('mousedown', click)
    window.addEventListener('keydown', esc, true)
    return () => {
      document.removeEventListener('mousedown', click)
      window.removeEventListener('keydown', esc, true)
    }
  }, [menu])

  const [costRows, setCostRows] = useState<EditCostRow[]>([])
  // The names overheads are picked from (Masters → Dropdown Lists → Overheads, 22 Dec 2026), and one being added from a row.
  const [overheadNames, setOverheadNames] = useState<string[]>([])
  const [addingOverhead, setAddingOverhead] = useState<{ rowKey: number; typed: string } | null>(null)
  useEffect(() => {
    if (!open) return
    let alive = true
    api
      .get<{ data: Array<{ label: string }> }>(`/masters/dropdown-values?list=${OVERHEAD_LIST}&active=true&sort=label&order=asc&limit=500`)
      .then((r) => alive && setOverheadNames(r.data.map((v) => v.label)))
      .catch(() => alive && setOverheadNames([]))
    return () => {
      alive = false
    }
  }, [open])
  const [routingPick, setRoutingPick] = useState('')

  const [margin, setMargin] = useState('')
  const [price, setPrice] = useState('')
  // Whichever of the two was typed last is the one sent, so the price saved is
  // the one the person chose rather than one worked back and forth.
  const [priceSource, setPriceSource] = useState<'margin' | 'price'>('margin')
  /*
   * Price by colour (21 Dec 2026, the owner: one style price by default, a
   * price per colour when wanted): on a colour-wise BOM, one price for every
   * colour, or each colour its own margin or price, typed the same way.
   */
  const [priceMode, setPriceMode] = useState<'one' | 'colour'>('one')
  const [colourPrice, setColourPrice] = useState<Record<string, { margin: string; price: string; source: 'margin' | 'price' }>>({})
  /** A BOM's prices as saved: its one price, and each colour's — its own, else the style's margin on its own cost to start from. */
  const takePrices = (b: Bom | null | undefined) => {
    setMargin(plain(b?.marginPercent))
    setPrice(plain(b?.sellingPrice))
    setPriceSource('margin')
    const rows = b?.colourCosts ?? []
    setPriceMode(rows.some((c) => c.sellingPrice != null) ? 'colour' : 'one')
    setColourPrice(
      Object.fromEntries(
        rows.map((c) => {
          const m = c.marginPercent ?? b?.marginPercent ?? null
          const own = c.sellingPrice != null ? Number(c.sellingPrice) : m != null && Number(c.costPerPiece) > 0 ? priceFromMargin(Number(c.costPerPiece), Number(m)) : null
          return [colourKey(c.colour), { margin: plain(m), price: plain(own), source: 'margin' as const }]
        }),
      ),
    )
  }

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const isEdit = Boolean(current)
  // A sample's BOM asks Avg / pc and has no waste box (LD-559). The BOM the window was opened on, else the one just saved.
  const sampleBom = isSampleBomOf(forSample, record ?? current)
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
    const startColours = record ? [...new Set([record.color ?? '', ...(record.colors ?? [])].filter((c) => c.trim()))] : (presetColours ?? []).filter((c) => c.trim())
    setColours(startColours)
    defaultedFor.current = ''
    setNotes(record?.notes ?? '')
    setAddedKey(null)
    // A sample's lines open at their average, an older line's waste folded into it (LD-559).
    const opening = isSampleBomOf(forSample, record)
    const startLines: EditLine[] = record?.lines?.length ? toEditLines(record.lines, undefined, opening) : [emptyLine()]
    // A saved BOM opens as a list of its materials, each opened to change it; a new one on its first.
    setOpenGroups(new Set(record?.lines?.length ? [] : [startLines[0].group]))
    setPicked(new Set())
    setAside({})
    setMenu(null)
    setFlashText(null)
    variantCache.current = new Map()
    const startRows: EditCostRow[] = (record?.costLines ?? []).map(costRowOf)
    setLines(startLines)
    setCostRows(startRows)
    setBaseSizeId(record?.baseSizeId ?? '')
    setRoutingId(record?.routingId ?? '')
    routingTouched.current = false
    setSizesOpen(new Set())
    setMakingRouting(false)
    setRoutingOpen(null)
    setAddingWorker(null)
    setBaseline({
      materials: materialsKey(startLines, record?.baseSizeId ?? '', record?.routingId ?? '', startColours),
      costing: costingKey(startRows),
      notes: record?.notes ?? '',
    })
    setRevisedFrom(null)
    setSavedDraft(null)
    setReviewing(null)
    takePrices(record)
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
    // Failing to load it costs only the "Other colour" check.
    api
      .get<{ data: { values: Array<{ name: string }> } }>('/masters/styles/colours')
      .then((r) => setMasterColours(r.data.values.map((v) => v.name)))
      .catch(() => setMasterColours([]))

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
      setFollows(null)
      return
    }
    let cancelled = false
    if (styleSizeGroup) {
      void api
        .get<Paginated<SizeOption>>(`/masters/sizes?sizeGroupId=${styleSizeGroup}&limit=100&sort=sequence&order=asc`)
        .then((r) => {
          if (cancelled) return
          setStyleSizes(r.data)
          // The style's size run changed (Edit style): a base size it no longer has is cleared, not kept pointing nowhere.
          setBaseSizeId((b) => (b && !r.data.some((z) => z.id === b) ? '' : b))
        })
        .catch(() => !cancelled && setStyleSizes([]))
    } else setStyleSizes([])
    void api
      .get<StyleRoutings>(`/masters/routings?forStyle=${styleId}&active=true`)
      .then((r) => {
        if (cancelled) return
        setStyleRoutings(r.data)
        setFollows(r.follows ?? null)
        // A new BOM starts on the style's routing; one being edited keeps what it has.
        if (!record && !routingTouched.current && r.follows) setRoutingId(r.follows.id)
      })
      .catch(() => {
        if (cancelled) return
        setStyleRoutings([])
        setFollows(null)
      })
    return () => {
      cancelled = true
    }
    // record is fixed while the window is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, styleId, styleSizeGroup, routingReload])

  // Which BOM each of the style's colours is on (23 Dec 2026, the owner: separate BOMs for some colours should be
  // visible): the one orders take, approved first, as the Styles list's colour table shows it. Read again after the
  // style is edited from here.
  const [colourBoms, setColourBoms] = useState<Record<string, { id: string; version: string; status: string }>>({})
  useEffect(() => {
    if (!open || !styleId) {
      setColourBoms({})
      return
    }
    let live = true
    api
      .get<{ data: { rows: Array<{ colour: string; bom: { id: string; version: string; status: string } | null }> } }>(`/masters/styles/${styleId}/colours`)
      .then((r) => {
        if (live) setColourBoms(Object.fromEntries(r.data.rows.flatMap((x) => (x.bom ? [[colourKey(x.colour), x.bom]] : []))))
      })
      // Failing to read it costs only the tags.
      .catch(() => {
        if (live) setColourBoms({})
      })
    return () => {
      live = false
    }
  }, [open, styleId, routingReload])
  /** The other BOM a colour is on, if it is on one that is not this. */
  const otherBom = (c: string) => {
    const b = colourBoms[colourKey(c)]
    return b && b.id !== current?.id ? b : null
  }
  const bomWords = (b: { version: string; status: string }) => `BOM v${b.version} (${b.status === 'APPROVED' ? 'approved' : 'a draft'})`

  // The job workers and their processes, fetched when costing is reached (30 Dec 2026). Failing costs only the
  // job worker list: the rows still save with the process and the rate.
  useEffect(() => {
    if (!open || step !== 2 || !canCost) return
    let cancelled = false
    void Promise.all([
      fetchEveryPage<JobWorkerOption>((page) => `/masters/suppliers?limit=200&active=true&isJobWorker=true&page=${page}`)
        .then((r) => r.rows)
        .catch(() => [] as JobWorkerOption[]),
      api
        .get<{ data: WorkerProcess[] }>('/inventory/job-work/orders/worker-processes')
        .then((r) => r.data)
        .catch(() => [] as WorkerProcess[]),
    ]).then(([workers, pairs]) => {
      if (cancelled) return
      setJobWorkers([...workers].sort((a, b) => a.name.localeCompare(b.name)))
      setWorkerProcesses(pairs)
    })
    return () => {
      cancelled = true
    }
  }, [open, step, canCost])

  // The style's routings, fetched when costing is reached, for "Fill from routing".
  useEffect(() => {
    if (!open || step !== 2 || !styleId || frozen) return
    let cancelled = false
    void api
      .get<StyleRoutings>(`/masters/routings?forStyle=${styleId}&active=true`)
      .then((res) => {
        if (cancelled) return
        setRoutings(res.data)
        const has = (id?: string | null) => (id && res.data.some((r) => r.id === id) ? id : '')
        setRoutingPick((picked) => picked || has(routingId) || has(res.follows?.id) || res.data[0]?.id || '')
      })
      .catch(() => {
        if (!cancelled) setRoutings([])
      })
    return () => {
      cancelled = true
    }
  }, [open, step, styleId, frozen])

  // The page behind must not scroll while the window is up; the frame takes the same shared lock.
  useEffect(() => {
    if (!open) return
    return lockBodyScroll()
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

  /*
   * The process on a material line is picked by hand, never filled from its item, sub-category or category (30 Dec
   * 2026, the owner: "The Process field should not be auto-filled"). It stays optional (26 Dec 2026). A line keeps
   * the process it has when its category, sub-category or item changes.
   */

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
          // Its process is not filled (30 Dec 2026): it is picked by hand.
          const fill = (l: EditLine) => ({ ...l, ...filled })
          if (untouched) {
            suggested.current = { rowKey: untouched.rowKey, itemId: item.id }
            return ls.map((l) => (l === untouched ? fill(l) : l))
          }
          // Already on the BOM, or its fabric already split by colour: nothing to add.
          if (ls.some((l) => l.componentItemId === item!.id || l.colors.length > 0)) return ls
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
  // Colours taken off with lines kept aside for them, until they are ticked again.
  const setAsideList = Object.values(aside).filter((a) => a.lines.length + a.joined.length > 0 && !colours.some((c) => colourKey(c) === colourKey(a.colour)))

  // A new BOM starts with every colour of its style ticked; untick one that needs a BOM of its own.
  useEffect(() => {
    if (!open || isEdit || !styleId || !styleColours.length || defaultedFor.current === styleId) return
    defaultedFor.current = styleId
    setColours((c) => (c.length ? c : styleColours))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isEdit, styleId, styleColours.length])

  // Under each item, its stock and last purchase rate (owner's review, 22 Dec 2026): read once per new item.
  const [guide, setGuide] = useState<Record<string, { onHand: number; lastRate: number | null; lastAt: string | null; lastPo: string | null }>>({})
  const familyIdsOnBom = new Set(lines.map((l) => items.find((i) => i.id === l.componentItemId)?.parentItemId ?? l.pending?.parentId).filter(Boolean))
  const guideIds = [
    ...new Set([...lines.map((l) => l.componentItemId).filter(Boolean), ...items.filter((i) => i.parentItemId && familyIdsOnBom.has(i.parentItemId)).map((i) => i.id)]),
  ]
    .sort()
    .join(',')
  useEffect(() => {
    if (!open || !guideIds) return
    const wanted = guideIds.split(',').filter((id) => !(id in guide))
    if (!wanted.length) return
    let live = true
    api
      .get<{ data: typeof guide }>(`/masters/bom/item-guide?itemIds=${encodeURIComponent(wanted.join(','))}`)
      .then((r) => live && setGuide((g) => ({ ...g, ...r.data })))
      .catch(() => {})
    return () => {
      live = false
    }
    // Once per new set of items: the figures already read are kept.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, guideIds])

  /*
   * The steps clickable (22 Dec 2026, the owner): one behind is gone back to, as Back does; one ahead is reached
   * the way Save and continue reaches it, each step on the way saved in turn. Something refused on the way
   * (an error said) stops it there.
   */
  const jumpTo = useRef<Step | null>(null)
  useEffect(() => {
    const target = jumpTo.current
    if (!target) return
    if (error) {
      jumpTo.current = null
      return
    }
    if (saving) return
    if (step >= target) {
      jumpTo.current = null
      return
    }
    submitRef.current?.()
  }, [step, saving, error])
  const submitRef = useRef<(() => void) | null>(null)

  if (!open) return null

  // ── Materials ──────────────────────────────────────────────

  const setLine = (rowKey: number, patch: Partial<EditLine>) => {
    setLines((ls) => ls.map((l) => (l.rowKey === rowKey ? { ...l, ...patch } : l)))
  }

  // ── The style BOM's materials (21 Dec 2026) ─────────────────

  /** The materials in screen order, each its lines. */
  const groupOrder: string[] = []
  for (const l of lines) if (!groupOrder.includes(l.group)) groupOrder.push(l.group)
  const linesOf = (g: string, ls: EditLine[] = lines) => ls.filter((l) => l.group === g)
  /** Colour-wise: a line for each colour or group of colours. Common: one line for them all. */
  const isColourWise = (ls: EditLine[]) => ls.some((l) => l.colors.length > 0)
  /** The BOM colours a line is for, in the BOM's order: all of them for a common line. */
  const coversOf = (l: EditLine) => colours.filter((c) => lineIsFor(l, c))
  /**
   * The colour an item is (21 Dec 2026): its own colour, else a colour its
   * name ends with — "Cotton Twill 2/60s — Beige" is Beige, though it was made
   * before items had a colour of their own.
   */
  const itemColour = (it: ItemOption | undefined) => {
    if (!it) return null
    if (it.color?.trim()) return it.color.trim()
    const tail = it.name.split(/\s[—–-]\s/).pop() ?? ''
    return [...colours, ...styleColours, ...masterColours].find((c) => colourKey(c) === colourKey(tail)) ?? null
  }
  /** Under an item: how much is in stock, and (for someone who may see costs) what it was last bought at. */
  const guideText = (it: ItemOption) => {
    const g = guide[it.id]
    if (!g) return ''
    const unit = it.uom?.symbol ?? ''
    const stock = g.onHand > 0 ? `${g.onHand} ${unit} in stock`.replace(/\s+/g, ' ') : 'none in stock'
    const last = canCost && g.lastRate != null ? `last bought ₹${g.lastRate}${unit ? `/${unit}` : ''}${g.lastAt ? ` on ${formatDate(g.lastAt)}` : ''}` : ''
    return [stock, last].filter(Boolean).join(' · ')
  }
  /** What a line's status means, on its badge. */
  const statusTitle = (mapping: string, cs: string[], it: ItemOption | undefined) =>
    mapping === 'auto'
      ? `The system found ${cs.join(' and ')}'s own version of this material by its colour`
      : mapping === 'miss'
        ? 'No item for this colour yet'
        : mapping === 'wrong'
          ? `Another colour's item: ${cs.join(' and ')} would be cut from it`
          : mapping === 'other'
            ? `${itemColour(it)} is not one of this BOM's colours: check it`
            : mapping === 'contrast'
              ? "Another colour's item, on purpose"
              : 'Someone picked this item by hand: it has no colour to go by'
  /** How many of a material's lines are ticked. */
  const chosenIn = (g: string) => linesOf(g).filter((l) => picked.has(l.rowKey)).length
  /** Whether a colour is one this BOM is for. */
  const onBom = (c: string | null) => !!c && colours.some((x) => colourKey(x) === colourKey(c))
  /** A fabric: filed under Fabric, as a category or sub-category. */
  const isFabricItem = (it: ItemOption | undefined) => /fabric/i.test(`${it?.category?.name ?? ''} ${it?.category?.parent?.name ?? ''}`)
  /** An item's name without its colour at the end: what a material of several colours is called. */
  const plainName = (it: ItemOption) => {
    const parts = it.name.split(/\s[—–-]\s/)
    const c = itemColour(it)
    return parts.length > 1 && c && colourKey(parts[parts.length - 1]) === colourKey(c) ? parts.slice(0, -1).join(' — ') : it.name
  }
  /** The colours a colour line is wrong for: its item is another of this BOM's colours (Beige twill on Navy). */
  const wrongFor = (l: EditLine) => {
    if (!l.colors.length || !l.componentItemId) return []
    const c = itemColour(itemsById.get(l.componentItemId))
    return onBom(c) ? coversOf(l).filter((x) => colourKey(x) !== colourKey(c!)) : []
  }
  /**
   * A colour line whose item is a colour this BOM is not for (a Blue check on
   * Lavender): only a check, as a fabric's colour can be named apart from the
   * garment's. Its colour, or null.
   */
  const otherColourOf = (l: EditLine) => {
    if (!l.colors.length || !l.componentItemId) return null
    const c = itemColour(itemsById.get(l.componentItemId))
    return c && !onBom(c) && coversOf(l).some((x) => colourKey(x) !== colourKey(c)) ? c : null
  }
  /**
   * The item a colour-wise material is the colours of — FAB-005 for FAB-005/WH and /SB (21 Dec 2026) — the
   * parent most of its lines' items share (or a waiting line's), else null.
   */
  const familyOf = (g: string) => {
    const count = new Map<string, { n: number; p: { id: string; code: string; name: string } }>()
    for (const l of linesOf(g)) {
      const p = itemsById.get(l.componentItemId)?.parentItem ?? (l.pending ? { id: l.pending.parentId, code: l.pending.parentCode, name: l.pending.parentCode } : null)
      if (p) count.set(p.id, { n: (count.get(p.id)?.n ?? 0) + 1, p })
    }
    return [...count.values()].sort((a, b) => b.n - a.n)[0]?.p ?? null
  }
  /** That item's own variant in a colour, among the items read. */
  const familyVariant = (parentId: string, colour: string) =>
    items.find((i) => i.parentItemId === parentId && !!i.color && colourKey(i.color) === colourKey(colour)) ?? null

  /*
   * One item in its colours and sizes (26 Dec 2026, the owner: "BUT-001 — BUTTON, shown once", a size, and a button
   * colour on each row). The family is the parent item (BUT-001); its variants are the stock codes a line saves
   * (BUT-001/14L-WT), exactly as before.
   */
  const sizeKey = (z: string | null | undefined) => (z ?? '').trim().toLowerCase()
  /** A family's variants: the items read, and any looked up since (Split by colour's own list). */
  const variantsOfFamily = (parentId: string) => {
    const out = items.filter((i) => i.parentItemId === parentId)
    for (const v of variantList.current.get(parentId) ?? []) if (!out.some((x) => x.id === v.id)) out.push(v)
    return out
  }
  /** The family itself, from one of its variants (or a line waiting for one). */
  const familyById = (parentId: string): { id: string; code: string; name: string } | null => {
    const own = variantsOfFamily(parentId)[0]?.parentItem
    if (own) return own
    const waiting = lines.map((l) => l.pending).find((p) => p?.parentId === parentId)
    return waiting ? { id: parentId, code: waiting.parentCode, name: waiting.parentCode } : null
  }
  /** The sizes it comes in, in order (14L before 18L); none for an item without sizes. */
  const familySizes = (parentId: string) =>
    [...new Map(variantsOfFamily(parentId).filter((v) => v.size?.trim()).map((v) => [sizeKey(v.size), v.size!.trim()])).values()].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true }),
    )
  /** The colours it comes in, in a size (any size for an item without sizes), in the order they were made. */
  const familyColours = (parentId: string, size: string) =>
    [
      ...new Map(
        variantsOfFamily(parentId)
          .filter((v) => v.color?.trim() && (!size || sizeKey(v.size) === sizeKey(size)))
          .map((v) => [colourKey(v.color!), v.color!.trim()]),
      ).values(),
    ]
  /** Its variant in a colour and a size; with no colours (a size-only item), the size's own. */
  const variantOf = (parentId: string, colour: string, size: string) => {
    const coloured = familyColours(parentId, '').length > 0
    const sized = familySizes(parentId).length > 0
    if (coloured && !colour) return null
    return (
      variantsOfFamily(parentId).find((v) => (!coloured || (!!v.color && colourKey(v.color) === colourKey(colour))) && (!sized || sizeKey(v.size) === sizeKey(size))) ?? null
    )
  }
  /** The size a material's lines are in: the one they all share, else '' (none yet, or mixed). */
  const groupSize = (g: string) => {
    const zs = [...new Set(linesOf(g).map((l) => sizeKey(itemsById.get(l.componentItemId)?.size ?? l.pending?.size)).filter(Boolean))]
    if (zs.length !== 1) return ''
    const fam = familyOf(g)
    return (fam && familySizes(fam.id).find((z) => sizeKey(z) === zs[0])) || zs[0].toUpperCase()
  }
  /** What a line's colour is called on screen: "Button colour", "Thread colour", "Zip colour"; else "Item colour". */
  const colourWordOf = (fam: { name: string } | null, l: EditLine) => {
    const sub = categories.find((c) => c.id === l.subCategoryId)?.name ?? ''
    const m = `${fam?.name ?? ''} ${sub}`.match(/\b(button|thread|zipper|zip|label|tape|lace|elastic|fabric|cord|velcro|rivet|snap|eyelet|hook|interlining)s?\b/i)
    const w = (m?.[1] ?? 'item').toLowerCase()
    return `${w[0].toUpperCase()}${w.slice(1)} colour`
  }
  /** The families a line can be picked from: those with variants in its category and sub-category. */
  const familiesFor = (l: EditLine) => {
    const m = new Map<string, { id: string; code: string; name: string; n: number }>()
    for (const i of itemOptions) {
      if (!i.parentItemId || !i.parentItem || !fits(i.id, l.categoryId, l.subCategoryId)) continue
      const had = m.get(i.parentItemId)
      m.set(i.parentItemId, { ...i.parentItem, n: (had?.n ?? 0) + 1 })
    }
    return [...m.values()].sort((a, b) => a.code.localeCompare(b.code))
  }
  /**
   * Another colour on a line on purpose (3: the user can change the match): a trim of another colour is marked a
   * contrast by itself. A fabric is not: another colour's fabric is still asked about.
   */
  const contrastFor = (l: EditLine, v: ItemOption | undefined) => {
    const c = v?.color?.trim()
    const cs = coversOf(l)
    return !!v && !isFabricItem(v) && !!c && l.colors.length > 0 && cs.length > 0 && !cs.every((x) => colourKey(x) === colourKey(c))
  }
  /**
   * A line put on a family's variant in a colour and a size: its exact stock code; a colour not made in that size
   * keeps the line, waiting (4, 5), with what it wants. Another item starts with no rate (30 Dec 2026, the owner:
   * no rate is filled by itself; Use from Item fills one).
   */
  const toVariant = (l: EditLine, fam: { id: string; code: string }, size: string, colour: string): EditLine => {
    const v = variantOf(fam.id, colour, size)
    const kept = { ...nothingCarried, wastagePercent: l.carried.wastagePercent }
    if (!v) return { ...l, componentItemId: '', unitCost: '', carried: kept, contrast: false, pending: { parentId: fam.id, parentCode: fam.code, colour, size } }
    const at = placeOf(v)
    return {
      ...l,
      ...(at.main ? { categoryId: at.main, subCategoryId: at.sub } : {}),
      componentItemId: v.id,
      unitCost: v.id === l.componentItemId ? l.unitCost : '',
      carried: v.id === l.componentItemId ? l.carried : kept,
      contrast: contrastFor(l, v),
      pending: undefined,
    }
  }
  /** The colour a line is after: its item's, else what it waits for, else (a colour line) its shirt's. */
  const wantedColour = (l: EditLine) => itemColour(itemsById.get(l.componentItemId)) ?? (l.pending?.colour || coversOf(l)[0] || '')
  /** Every line of a material onto a family in a size (1, 5): each keeps its colour, or takes its shirt's. */
  const putFamily = (g: string, fam: { id: string; code: string }, size: string, colourOf: (l: EditLine) => string) =>
    setLines((cur) => cur.map((l) => (l.group === g ? toVariant(l, fam, size, colourOf(l)) : l)))
  /** The Item picked above the table: every colour line its shirt's colour in it (3), in the size it was in, or its first. */
  const chooseFamily = (g: string, parentId: string) => {
    const fam = familyById(parentId)
    if (!fam) return
    const zs = familySizes(parentId)
    const size = zs.find((z) => sizeKey(z) === sizeKey(groupSize(g))) ?? zs[0] ?? ''
    const wise = isColourWise(linesOf(g))
    putFamily(g, fam, size, (l) => (wise ? (coversOf(l).length === 1 ? coversOf(l)[0] : wantedColour(l)) : (itemColour(itemsById.get(l.componentItemId)) ?? '')))
    const missing = linesOf(g).filter((l) => wise && !variantOf(parentId, coversOf(l)[0] ?? '', size)).length
    flash(`${fam.code}${size ? ` ${size}` : ''} on every line.${missing ? ` ${missing} ${missing === 1 ? 'colour is' : 'colours are'} not made in it: pick another colour, or add it.` : ''}`)
  }
  /** The Size changed (5): the same colours found again in it; the ones it does not have are marked. */
  const chooseSize = (g: string, size: string) => {
    const fam = familyOf(g)
    if (!fam) return
    const ls = linesOf(g)
    const gone = ls.filter((l) => wantedColour(l) && !variantOf(fam.id, wantedColour(l), size)).map(wantedColour)
    putFamily(g, fam, size, wantedColour)
    flash(gone.length ? `${size}: ${[...new Set(gone)].join(', ')} ${gone.length === 1 ? 'is' : 'are'} not made in ${size}. Pick another colour, or add it.` : `Every line now in ${size}.`)
  }
  /** One row's colour (2), or the one colour of an All colours line (10). */
  const chooseColour = (l: EditLine, colour: string) => {
    const fam = familyOf(l.group)
    if (!fam) return
    const next = toVariant(l, fam, groupSize(l.group) || (l.pending?.size ?? ''), colour)
    setLines((cur) => cur.map((x) => (x.rowKey === l.rowKey ? next : x)))
  }
  /** Add another size (11): the material copied below in a size it is not in yet, for that size's own quantity. */
  const addAnotherSize = (g: string) => {
    const fam = familyOf(g)
    if (!fam) return
    const used = new Set(groupOrder.filter((x) => familyOf(x)?.id === fam.id).map((x) => sizeKey(groupSize(x))))
    const next = familySizes(fam.id).find((z) => !used.has(sizeKey(z)))
    if (!next) return flash(`${fam.code} is on this BOM in every size it comes in.`)
    const group = newGroup()
    const copies = linesOf(g).map((l) => toVariant({ ...l, rowKey: nextRowKey++, group, qtyPerUnit: '' }, fam, next, wantedColour(l)))
    setMenu(null)
    setLines((cur) => {
      const last = cur.map((l) => l.group).lastIndexOf(g)
      return [...cur.slice(0, last + 1), ...copies, ...cur.slice(last + 1)]
    })
    openMaterial(group)
    flash(`${fam.code} ${next} added below, with the same colours: type its quantity.`)
  }
  /** A material's name: its item's — without the colour for one of several colours — else what it waits for. */
  const materialName = (ls: EditLine[]) => {
    const it = itemsById.get(ls.find((l) => l.componentItemId)?.componentItemId ?? '')
    if (!it) return ls.find((l) => l.pending)?.pending?.parentCode ?? 'New material'
    return isColourWise(ls) ? (it.parentItem?.name ?? plainName(it)) : it.name
  }
  /** Where a material sits: its category and sub-category, and the process that takes it. */
  const materialPlace = (l: EditLine) =>
    [
      categories.find((c) => c.id === l.categoryId)?.name ?? mainCategories.find((c) => c.id === l.categoryId)?.name,
      l.subCategoryId ? (categories.find((c) => c.id === l.subCategoryId)?.name ?? subCategoriesOf(l.categoryId).find((c) => c.id === l.subCategoryId)?.name) : null,
      departments.find((d) => d.id === l.departmentId)?.name,
    ]
      .filter(Boolean)
      .join(' · ')
  /**
   * How a colour line's item matches it: its own colour (Found by colour),
   * picked with no colour to go by (Chosen by hand), another of the BOM's
   * colours (Wrong colour), a colour the BOM is not for (Other colour) — either
   * Contrast when marked so — or none yet (Missing).
   */
  const mappingOf = (l: EditLine): 'auto' | 'hand' | 'miss' | 'wrong' | 'other' | 'contrast' => {
    if (!l.componentItemId) return 'miss'
    if (wrongFor(l).length) return l.contrast ? 'contrast' : 'wrong'
    if (otherColourOf(l)) return l.contrast ? 'contrast' : 'other'
    const c = itemColour(itemsById.get(l.componentItemId))
    const cs = coversOf(l)
    return c && cs.length > 0 && cs.every((x) => colourKey(x) === colourKey(c)) ? 'auto' : 'hand'
  }

  /** A material's lines put back in its place (as new ones), the other materials as they were. */
  const withGroup = (ls: EditLine[], g: string, made: EditLine[]) => {
    const at = ls.findIndex((l) => l.group === g)
    if (at < 0) return [...ls, ...made]
    return [...ls.slice(0, at).filter((l) => l.group !== g), ...made, ...ls.slice(at).filter((l) => l.group !== g)]
  }
  /** A line added to its material, under the material's last line. */
  const intoGroup = (ls: EditLine[], line: EditLine) => {
    const last = ls.map((l) => l.group).lastIndexOf(line.group)
    return last < 0 ? [...ls, line] : [...ls.slice(0, last + 1), line, ...ls.slice(last + 1)]
  }
  /** A colour-wise material's lines in the order of the BOM's colours. */
  const inColourOrder = (ls: EditLine[], g: string) => {
    const rank = (l: EditLine) => {
      const first = coversOf(l)[0]
      return first ? colours.findIndex((c) => colourKey(c) === colourKey(first)) : -1
    }
    return withGroup(ls, g, linesOf(g, ls).sort((a, b) => rank(a) - rank(b)))
  }
  const blankLine = (): EditLine => ({ ...emptyLine(), categoryId: rawMaterialsId })
  const openMaterial = (g: string, on = true) =>
    setOpenGroups((s) => {
      const next = new Set(s)
      if (on) next.add(g)
      else next.delete(g)
      return next
    })
  /** Opened, and scrolled to: where the To finish list and a refused save send the person. */
  const goToMaterial = (g: string) => {
    openMaterial(g)
    setTimeout(() => document.querySelector(`[data-material="${g}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50)
  }
  /** Lines ticked in one material, untick them. */
  const unpick = (g: string) => setPicked((s) => new Set([...s].filter((k) => !lines.some((l) => l.rowKey === k && l.group === g))))

  const addMaterial = () => {
    const line = blankLine()
    setAddedKey(line.rowKey)
    setLines((ls) => [...ls, line])
    openMaterial(line.group)
  }
  const removeMaterial = (g: string) => {
    const ls = linesOf(g)
    if (ls.length > 1 && !confirm(`Remove ${materialName(ls)} and its ${ls.length} colour lines?`)) return
    setMenu(null)
    setLines((cur) => {
      const rest = cur.filter((l) => l.group !== g)
      return rest.length ? rest : [blankLine()]
    })
  }
  const duplicateMaterial = (g: string) => {
    const group = newGroup()
    const copies = linesOf(g).map((l) => ({ ...l, rowKey: nextRowKey++, group }))
    setMenu(null)
    setLines((cur) => {
      const last = cur.map((l) => l.group).lastIndexOf(g)
      return [...cur.slice(0, last + 1), ...copies, ...cur.slice(last + 1)]
    })
    openMaterial(group)
    flash(`${materialName(copies)} copied below. Change the copy's item: the same material twice is refused on saving.`)
  }
  const removeLine = (rowKey: number) => {
    setMenu(null)
    setLines((cur) => {
      const rest = cur.filter((l) => l.rowKey !== rowKey)
      return rest.length ? rest : [blankLine()]
    })
  }

  /** A parent's variants as whole items (rate, unit, category), added to the list here, by their colour. */
  const variantsByColour = async (parentId: string, fresh = false) => {
    const known = variantCache.current.get(parentId)
    if (known && !fresh) return known
    const res = await api.get<Paginated<ItemOption>>(`/masters/items?parentItemId=${encodeURIComponent(parentId)}&active=true&limit=200`)
    setItems((prev) => {
      const had = new Set(prev.map((i) => i.id))
      return [...prev, ...res.data.filter((i) => !had.has(i.id))]
    })
    const found = new Map(res.data.filter((v) => v.color).map((v) => [colourKey(v.color!), v]))
    variantCache.current.set(parentId, found)
    // Every variant too: an item in colours and sizes (buttons, 14L and 18L) has several in one colour.
    variantList.current.set(parentId, res.data)
    return found
  }

  /**
   * A line of a material for one colour, made from another line of it: the
   * same item's variant in that colour, found by its colour in the Colour
   * master (WHITE → FAB-002/WT), with the quantity and the rate typed on the
   * line: every colour starts at it, to be changed where a colour costs more
   * (the owner, 21 Dec 2026); left blank, each colour's own standard rate. An
   * item with no variants comes across as it is; a colour with no variant
   * waits, amber, for one to be made in the item's own Variants window.
   */
  const lineFor = async (base: EditLine, colour: string, given?: ItemOption): Promise<EditLine> => {
    const item = given ?? itemsById.get(base.componentItemId)
    const parentId = item?.parentItemId ?? base.pending?.parentId ?? null
    const fresh: EditLine = { ...base, rowKey: nextRowKey++, colors: [colour], pending: undefined, contrast: false }
    if (!parentId) {
      // An item of one colour with no variants ("Cotton Twill — Beige") is not another colour's: that
      // colour's line waits, empty, for its own item. An item with no colour (interlining) comes across.
      const c = itemColour(item)
      if (item && c && colourKey(c) !== colourKey(colour)) return { ...fresh, componentItemId: '', carried: nothingCarried }
      return fresh
    }
    const byColour = (await variantsByColour(parentId)).get(colourKey(colour))
    // Its own size in the other colour (18L stays 18L, 22 Dec 2026), where the item comes in sizes; else any in that colour.
    // The size a family was picked in counts too (26 Dec 2026): never another size's (it mixes sizes).
    const size = item?.size ?? base.pending?.size
    const sized = size
      ? (variantList.current.get(parentId) ?? []).find((x) => x.color && colourKey(x.color) === colourKey(colour) && (x.size ?? '').trim().toLowerCase() === size.trim().toLowerCase())
      : undefined
    const v = size ? sized : byColour
    const parentCode = item?.parentItem?.code ?? base.pending?.parentCode ?? item?.code.split('/')[0] ?? ''
    if (!v) return { ...fresh, componentItemId: '', pending: { parentId, parentCode, colour, ...(size ? { size } : {}) } }
    const at = placeOf(v)
    return {
      ...fresh,
      componentItemId: v.id,
      ...(at.main ? { categoryId: at.main, subCategoryId: at.sub } : {}),
    }
  }

  /** Run one material's variant lookups with its spinner, and a refusal said on screen. */
  const busy = async (g: string, work: () => Promise<void>) => {
    setBusyGroup(g)
    setError(null)
    try {
      await work()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not look up the colour variants.')
    } finally {
      setBusyGroup(null)
    }
  }

  /**
   * Split by colour (the owner, 21 Dec 2026): a common material becomes a line
   * for each of the BOM's colours, each its colour's variant. Nothing is made
   * from here; any line can then be changed by hand (a contrast).
   */
  const splitGroup = (g: string) =>
    busy(g, async () => {
      const ls = linesOf(g)
      const line = ls.find((l) => l.componentItemId) ?? ls[0]
      const item = itemsById.get(line.componentItemId)
      const made: EditLine[] = []
      for (const c of colours) made.push(await lineFor(line, c))
      setMenu(null)
      setLines((cur) => withGroup(cur, g, made))
      openMaterial(g)
      const missing = made.filter((m) => m.pending)
      flash(
        !item
          ? `${materialName(ls)}: a line for each colour. Pick each colour's item.`
          : !item.parentItemId
            ? made.some((m) => !m.componentItemId)
              ? `${item.code} is ${itemColour(item)}'s, with no colour variants: ${made.filter((m) => !m.componentItemId).map((m) => m.colors[0]).join(', ')} wait${made.filter((m) => !m.componentItemId).length === 1 ? 's' : ''} for ${made.filter((m) => !m.componentItemId).length === 1 ? 'its' : 'their'} own (pick it, or + New item).`
              : `${item.code} has no colour, so each colour's line has it. Change a colour's item where it differs.`
            : missing.length
              ? `Split by colour. ${missing[0].pending!.parentCode} has no ${missing.map((m) => m.pending!.colour).join(', ')} variant yet: add it on the amber line.`
              : `Split by colour: each colour's variant found by its colour.`,
      )
    })

  /** Make common: one item for every colour, the first line's; the other colours' lines go. */
  const makeCommon = (g: string) => {
    const ls = linesOf(g)
    const withItem = ls.filter((l) => l.componentItemId)
    const keep = withItem[0] ?? ls[0]
    const code = itemsById.get(keep.componentItemId)?.code
    if (new Set(withItem.map((l) => l.componentItemId)).size > 1 && !confirm(`Make ${materialName(ls)} common? ${code} is then used for every colour, and the other colours' lines are removed.`)) return
    setMenu(null)
    unpick(g)
    setLines((cur) => withGroup(cur, g, [{ ...keep, colors: [], pending: undefined }]))
    flash(`${materialName(ls)}: now common${code ? `, ${code} for every colour` : ''}.`)
  }

  /** Copy to colours: this line for other colours, each with its colour's variant where there is one. */
  const copyTo = (rowKey: number, targets: string[]) => {
    const source = lines.find((l) => l.rowKey === rowKey)
    if (!source || targets.length === 0) return
    void busy(source.group, async () => {
      const made: EditLine[] = []
      for (const c of targets) made.push(await lineFor(source, c))
      const gone = new Set(targets.map(colourKey))
      setMenu(null)
      setLines((cur) => {
        // Each colour leaves the line it was on (a line left with none goes), then has its own.
        let next = cur.flatMap((l) => {
          if (l.group !== source.group || l.rowKey === source.rowKey || l.colors.length === 0) return [l]
          const left = l.colors.filter((x) => !gone.has(colourKey(x)))
          return left.length ? [{ ...l, colors: left }] : []
        })
        for (const m of made) next = intoGroup(next, m)
        return inColourOrder(next, source.group)
      })
      flash(`${coversOf(source).join(', ')} copied to ${targets.join(', ')}, each with its own colour's variant where there is one.`)
    })
  }

  /** One line for each of its colours: a line for White and Yellow becomes White's and Yellow's, each its variant. */
  const splitLine = (rowKey: number) => {
    const source = lines.find((l) => l.rowKey === rowKey)
    if (!source) return
    void busy(source.group, async () => {
      const made: EditLine[] = []
      for (const c of coversOf(source)) made.push(await lineFor(source, c))
      setMenu(null)
      setLines((cur) => {
        const at = cur.findIndex((l) => l.rowKey === rowKey)
        return at < 0 ? cur : [...cur.slice(0, at), ...made, ...cur.slice(at + 1)]
      })
    })
  }

  /** The colours of a colour-wise material that have no line: each given one, mapped by colour. */
  const fillGroup = (g: string) =>
    busy(g, async () => {
      const ls = linesOf(g)
      const base = ls.find((l) => l.componentItemId) ?? ls[0]
      const made: EditLine[] = []
      for (const c of colours.filter((c) => !ls.some((l) => lineIsFor(l, c)))) made.push(await lineFor(base, c))
      setLines((cur) => {
        let next = cur
        for (const m of made) next = intoGroup(next, m)
        return inColourOrder(next, g)
      })
    })

  /** A new item of one colour (or none) on the line it was made for, with its category; the process stays as picked. */
  const putNewItem = (rowKey: number, row: ItemOption) => {
    setItems((list) => [...list.filter((i) => i.id !== row.id), row])
    const at = placeOf(row)
    setLines((ls) =>
      ls.map((l) =>
        l.rowKey === rowKey
          ? {
              ...l,
              componentItemId: row.id,
              ...(at.main ? { categoryId: at.main, subCategoryId: at.sub } : {}),
              carried: nothingCarried,
            }
          : l,
      ),
    )
  }

  /**
   * A new item made from a material's + New item with its colours ticked (22 Dec 2026, the owner: thread
   * colour-wise, like fabric). The item made is only its colours' parent, never on a line itself: each
   * colour's line takes its own colour, found by colour — a material for every colour is split by colour
   * first. A colour of the BOM the item was not made in waits, amber, to be added on its line.
   */
  const placeFamily = (rowKey: number, parent: { id: string; code: string }, found: Map<string, ItemOption>) => {
    const line = lines.find((l) => l.rowKey === rowKey)
    if (!line) return
    const g = line.group
    // A line for the new item's colours: nothing carried from an item it had before.
    const base = (l: EditLine): EditLine => ({ ...l, componentItemId: '', carried: nothingCarried, contrast: false, pending: { parentId: parent.id, parentCode: parent.code, colour: '' } })
    const ls = linesOf(g)
    const made = `${parent.code} made in ${found.size} ${found.size === 1 ? 'colour' : 'colours'}`
    // One colour on the BOM, or none: the material stays one line, with the colour it is for.
    if (colours.length < 2) {
      const v = colours.length ? found.get(colourKey(colours[0])) : found.size === 1 ? [...found.values()][0] : undefined
      if (v) putItem(line, v.id, v)
      flash(
        v
          ? `${made}: ${v.code} is on the line.`
          : colours.length
            ? `${made}, not in ${colours[0]}: add ${colours[0]} to it, or pick another item.`
            : `${made}: pick the one this BOM uses.`,
      )
      return
    }
    void busy(g, async () => {
      const next: EditLine[] = []
      if (!isColourWise(ls)) {
        // For every colour: a line for each, its colour's variant.
        for (const c of colours) next.push(await lineFor(base(line), c))
      } else {
        // By colour already: the line it was made for, and every line still without an item, take the new colours.
        for (const l of ls) {
          if (l.rowKey !== rowKey && l.componentItemId) {
            next.push(l)
            continue
          }
          for (const c of coversOf(l).length ? coversOf(l) : l.colors) next.push(await lineFor(base(l), c))
        }
      }
      setMenu(null)
      setLines((cur) => inColourOrder(withGroup(cur, g, next), g))
      openMaterial(g)
      const waiting = next.filter((m) => m.pending?.parentId === parent.id).map((m) => m.pending!.colour)
      flash(
        `${made}: each colour's line has its own.` +
          (waiting.length ? ` ${waiting.join(', ')} ${waiting.length === 1 ? 'waits' : 'wait'}: add ${waiting.length === 1 ? 'it' : 'them'} on the amber ${waiting.length === 1 ? 'line' : 'lines'}.` : ''),
      )
    })
  }

  /**
   * Apply to selected colours (22 Dec 2026, the owner: one Apply for everything filled in, and the rows stay
   * ticked): a quantity, a rate and one item for them, whichever are filled. One item makes the lines one line
   * for all their colours, which stays ticked.
   */
  const applyToPicked = (g: string) => {
    const qty = applyQty.trim()
    const rate = applyRate.trim()
    if (!qty && !rate && !assignItem) {
      flash('Type a quantity or a rate, or pick one item for them, then Apply.')
      return
    }
    const chosen = linesOf(g).filter((l) => picked.has(l.rowKey))
    if (!chosen.length) return
    const cs = colours.filter((c) => chosen.some((l) => lineIsFor(l, c)))
    const typed = (l: EditLine): EditLine => ({ ...l, ...(qty ? { qtyPerUnit: qty } : {}), ...(rate ? { unitCost: rate } : {}) })
    if (assignItem) {
      const base = chosen[0]
      const at = placeOf(itemsById.get(assignItem))
      const merged = typed({
        ...base,
        rowKey: nextRowKey++,
        componentItemId: assignItem,
        ...(at.main ? { categoryId: at.main, subCategoryId: at.sub } : {}),
        unitCost: assignItem === base.componentItemId ? base.unitCost : '',
        carried: assignItem === base.componentItemId ? base.carried : nothingCarried,
        colors: cs,
        pending: undefined,
        contrast: contrastFor({ ...base, colors: cs }, itemsById.get(assignItem)),
      })
      setLines((cur) => inColourOrder(cur.flatMap((l) => (l.rowKey === base.rowKey ? [merged] : chosen.includes(l) ? [] : [l])), g))
      // The one line they became stays ticked, in place of the lines that went into it.
      setPicked((s) => new Set([...[...s].filter((k) => !chosen.some((l) => l.rowKey === k)), merged.rowKey]))
    } else {
      setLines((cur) => cur.map((l) => (chosen.includes(l) ? typed(l) : l)))
    }
    const what = [qty ? `${qty} a piece` : null, rate ? `₹${rate}` : null, assignItem ? (itemsById.get(assignItem)?.code ?? 'the item') : null].filter(Boolean).join(', ')
    setApplyQty('')
    setApplyRate('')
    setAssignItem('')
    flash(`${what} applied to ${cs.join(', ')}. They stay ticked: apply more, or Clear.`)
  }

  /**
   * Colours ticked and taken off this BOM, in one go (23 Dec 2026, Choose colours; a chip is one of either).
   *
   * Taken off (the owner: nothing lost unnecessarily): a colour-wise material's line that was only its own is set
   * aside, and a line it shared just loses it. Set aside is kept until the form closes and never saved; ticking the
   * colour again brings it back.
   *
   * Ticked: its lines set aside come back, and every colour-wise material lacking it gets a line, mapped by colour.
   *
   * Several at once do what one at a time, in order, would; the variants are looked up in one go.
   */
  const changeColours = (add: string[], drop: string[]) => {
    const has = (k: string) => colours.some((x) => colourKey(x) === k)
    const dropKeys = [...new Set(drop.map(colourKey))].filter(has)
    const addKeys = [...new Set(add.map(colourKey))].filter((k) => !has(k) && !dropKeys.includes(k))
    if (!dropKeys.length && !addKeys.length) return
    if (colours.length - dropKeys.length + addKeys.length < 1 && styleColours.length > 0) {
      flash('A BOM keeps at least one colour.')
      return
    }
    const nameOf = (k: string) => colourOptions.find((x) => colourKey(x) === k) ?? [...add, ...drop].find((x) => colourKey(x) === k) ?? k

    // Off first: each colour's own lines set aside, shared lines lose it.
    let ls = lines
    const setAsideNow: typeof aside = {}
    for (const k of dropKeys) {
      const moved: EditLine[] = []
      const joined: number[] = []
      ls = ls.flatMap((l) => {
        if (l.colors.length === 0 || !l.colors.some((x) => colourKey(x) === k)) return [l]
        if (l.colors.length === 1) {
          moved.push(l)
          return []
        }
        joined.push(l.rowKey)
        return [{ ...l, colors: l.colors.filter((x) => colourKey(x) !== k) }]
      })
      setAsideNow[k] = { colour: colours.find((x) => colourKey(x) === k) ?? nameOf(k), lines: moved, joined }
    }
    const anyKept = Object.values(setAsideNow).some((s) => s.lines.length + s.joined.length > 0)

    // Then on: what each had set aside comes back.
    let restored = 0
    for (const k of addKeys) {
      const c = nameOf(k)
      const kept = aside[k]
      for (const l of kept?.lines ?? []) {
        const group = linesOf(l.group, ls)
        // A material made common since: its colour line is not wanted back. One that was only this colour's comes back whole.
        if (group.length > 0 && !isColourWise(group)) continue
        ls = intoGroup(ls, l)
        restored++
      }
      for (const rk of kept?.joined ?? []) {
        const l = ls.find((x) => x.rowKey === rk)
        if (!l || l.colors.length === 0) continue
        if (linesOf(l.group, ls).some((y) => y !== l && y.colors.some((z) => colourKey(z) === k))) continue
        ls = ls.map((x) => (x === l ? { ...x, colors: [...x.colors, c] } : x))
        restored++
      }
    }

    setLines(ls.length ? ls : [blankLine()])
    setColours(colourOptions.filter((x) => addKeys.includes(colourKey(x)) || (has(colourKey(x)) && !dropKeys.includes(colourKey(x)))))
    setAside((a) => ({ ...Object.fromEntries(Object.entries(a).filter(([k]) => !addKeys.includes(k))), ...setAsideNow }))
    if (dropKeys.length) setPicked(new Set())

    // Every colour-wise material still without a line for a ticked colour: a line, its colour's variant.
    const groups = [...new Set(ls.map((l) => l.group))]
    const lacking = addKeys.flatMap((k) =>
      groups
        .filter((g) => {
          const group = linesOf(g, ls)
          return isColourWise(group) && !group.some((l) => l.colors.some((x) => colourKey(x) === k))
        })
        .map((g) => ({ g, k, c: nameOf(k) })),
    )

    // The words: one colour as before; several summed up.
    const offWords =
      dropKeys.length === 1
        ? (() => {
            const c = setAsideNow[dropKeys[0]].colour
            return anyKept ? `${c} taken off. Its lines are set aside until you save: tick ${c} again to bring them back.` : `${c} taken off.`
          })()
        : dropKeys.length > 1
          ? anyKept
            ? `${dropKeys.length} colours taken off. Their lines are set aside until you save: tick them again to bring them back.`
            : `${dropKeys.length} colours taken off.`
          : ''
    const one = addKeys.length === 1 ? nameOf(addKeys[0]) : null
    const back = restored ? `, and ${restored} set-aside line${restored === 1 ? '' : 's'} back` : ''
    const say = (onWords: string) => flash([onWords, offWords].filter(Boolean).join(' '))
    if (lacking.length === 0) {
      if (!addKeys.length) say('')
      else if (one) say(restored ? `${one} back: ${restored} line${restored === 1 ? '' : 's'} restored.` : `${one} added.`)
      else say(restored ? `${addKeys.length} colours back: ${restored} line${restored === 1 ? '' : 's'} restored.` : `${addKeys.length} colours added.`)
      return
    }
    void busy('*', async () => {
      const made: Array<{ line: EditLine; k: string }> = []
      for (const { g, k, c } of lacking) {
        const group = linesOf(g, ls)
        made.push({ line: await lineFor(group.find((l) => l.componentItemId) ?? group[0], c), k })
      }
      setLines((cur) => {
        let next = cur
        for (const { line: m, k } of made)
          if (cur.some((l) => l.group === m.group) && !linesOf(m.group, next).some((l) => l.colors.some((x) => colourKey(x) === k))) next = intoGroup(next, m)
        return next
      })
      const waiting = made.filter((m) => m.line.pending).length
      say(
        one
          ? `${one} added: ${made.length} colour-wise material${made.length === 1 ? '' : 's'} given a ${one} line, mapped by colour${back}.${waiting ? ` ${waiting} ${waiting === 1 ? 'has' : 'have'} no ${one} variant yet: see the amber lines.` : ''}`
          : `${addKeys.length} colours added: ${made.length} colour line${made.length === 1 ? '' : 's'} made, mapped by colour${back}.${waiting ? ` ${waiting} ${waiting === 1 ? 'has' : 'have'} no variant in its colour yet: see the amber lines.` : ''}`,
      )
    })
  }
  const dropColour = (c: string) => changeColours([], [c])
  const addColour = (c: string) => changeColours([c], [])

  /** After that item's Variants window saves: each of its waiting lines takes its colour's new variant. */
  const fillPending = async (parentId: string) => {
    const found = await variantsByColour(parentId, true)
    const all = variantList.current.get(parentId) ?? []
    const variantFor = (l: EditLine) =>
      !l.pending || l.pending.parentId !== parentId || l.componentItemId || !l.pending.colour
        ? undefined
        : l.pending.size
          ? all.find((v) => !!v.color && colourKey(v.color) === colourKey(l.pending!.colour) && sizeKey(v.size) === sizeKey(l.pending!.size))
          : found.get(colourKey(l.pending.colour))
    const filled = lines.filter((l) => variantFor(l)).length
    setLines((ls) =>
      ls.map((l) => {
        const v = variantFor(l)
        if (!v) return l
        const at = placeOf(v)
        return { ...l, componentItemId: v.id, ...(at.main ? { categoryId: at.main, subCategoryId: at.sub } : {}), pending: undefined }
      }),
    )
    return filled
  }

  /**
   * Mirrors the server's costing so the number is on screen before saving: a
   * blank rate costs nothing (30 Dec 2026, the owner: no rate is filled by
   * itself), and a wastage carried over from an older line still inflates the
   * consumed quantity. The item's standard rate is only what Use from Item offers.
   */
  const priceOf = (line: EditLine) => {
    const item = itemsById.get(line.componentItemId)
    const hasItem = Boolean(line.componentItemId)
    const hasQty = line.qtyPerUnit.trim() !== ''
    const typedRate = line.unitCost.trim() !== ''
    const standardRate = item?.standardRate != null ? Number(item.standardRate) : null
    const qty = Number(line.qtyPerUnit) || 0
    const wastage = line.carried.wastagePercent
    const rate = typedRate ? Number(line.unitCost) || 0 : 0
    const effective = round(qty * (1 + wastage / 100), 4)
    return {
      // No item yet, no cost: the row says "—", and the panel, the average and the total leave it out too.
      cost: hasItem ? round(effective * rate, 2) : 0,
      unit: item?.uom?.symbol ?? '',
      wastage,
      standardRate,
      hasItem,
      hasQty,
      // What a line still needs. Shown as an amber outline on the box itself, so
      // the row keeps its height instead of growing a line of text beneath it.
      needsQty: hasItem && !hasQty,
      // Blank or 0: no rate, as the approval counts it.
      needsRate: hasItem && (!typedRate || Number(line.unitCost) === 0),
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

  const priceByKey = new Map(lines.map((l, i) => [l.rowKey, priced[i]]))
  const priceOfLine = (l: EditLine) => priceByKey.get(l.rowKey) ?? priceOf(l)

  /*
   * The live costing beside the materials (21 Dec 2026, the owner): each
   * colour's material for one piece — its common materials and its own — and
   * the style's range and average across them.
   */
  const perColour = colours.map((c) => ({
    colour: c,
    material: round(lines.reduce((sum, l, i) => sum + (lineIsFor(l, c) ? priced[i].cost : 0), 0), 2),
    // A line of it still waiting for its item (owner's review, 22 Dec 2026): not costed yet, not ₹0.
    waiting: lines.some((l) => lineIsFor(l, c) && l.colors.length > 0 && !l.componentItemId),
  }))
  const costed = perColour.filter((c) => !c.waiting)
  const lowest = costed.length ? Math.min(...costed.map((c) => c.material)) : grandTotal
  const highest = costed.length ? Math.max(...costed.map((c) => c.material)) : grandTotal
  const average = costed.length ? round(costed.reduce((s, c) => s + c.material, 0) / costed.length, 2) : grandTotal

  /*
   * What the materials still need, material by material, said where it is
   * (the To finish list jumps to it). `stops`: the save is refused until it
   * is done; the rest is worth a check but saves (a material on some colours
   * only, as a contrast trim, is allowed).
   */
  const issues: Array<{ group: string; text: string; stops: boolean }> = []
  for (const g of groupOrder) {
    const ls = linesOf(g)
    const name = materialName(ls)
    if (ls.every((l) => !l.componentItemId && !l.pending && l.qtyPerUnit.trim() === '')) {
      issues.push({ group: g, text: `${name}: pick its item`, stops: false })
      continue
    }
    const wise = isColourWise(ls)
    if (wise) for (const c of colours) if (!ls.some((l) => lineIsFor(l, c))) issues.push({ group: g, text: `${name} · ${c}: no line for this colour`, stops: false })
    for (const l of ls) {
      const label = wise ? `${name} · ${coversOf(l).join(', ') || l.colors.join(', ')}` : name
      const p = priceOfLine(l)
      const it = itemsById.get(l.componentItemId)
      const wrong = wrongFor(l)
      if (l.pending && !l.componentItemId)
        issues.push({
          group: g,
          text: l.pending.colour
            ? `${label}: ${l.pending.parentCode} has no ${l.pending.colour}${l.pending.size ? ` in ${l.pending.size}` : ''} — pick another colour, or add it on its line`
            : `${label}: pick its colour`,
          stops: true,
        })
      else if (!l.componentItemId) issues.push({ group: g, text: `${label}: ${l.qtyPerUnit.trim() || wise ? `pick ${wise ? `${coversOf(l).join(' and ')}'s own` : 'its'} item` : 'pick its item'}`, stops: wise || !!l.qtyPerUnit.trim() })
      // Another colour's fabric on this colour's line: it would be planned and cut from it. A trim of another colour is only a check.
      else if (wrong.length && !l.contrast)
        issues.push({ group: g, text: `${label}: ${it?.code} is ${itemColour(it)} — pick ${wrong.join(' and ')}'s own ${isFabricItem(it) ? 'fabric' : 'item'}, or tick Contrast if it is on purpose`, stops: isFabricItem(it) })
      else if (!p.hasQty) issues.push({ group: g, text: `${label}: no ${sampleBom ? 'average' : 'quantity'} per piece`, stops: true })
      else if (p.needsRate) issues.push({ group: g, text: `${label}: no rate yet — type one, or use Use from Item`, stops: false })
      // A colour the BOM is not for (a Blue check on Lavender): worth a look, but it saves.
      const other = otherColourOf(l)
      if (other && !l.contrast) issues.push({ group: g, text: `${label}: ${it?.code} is ${other}, which this BOM is not for — check it is right for ${coversOf(l).join(' and ')}, or tick Contrast`, stops: false })
      const gone = l.colors.filter((c) => !colours.some((b) => colourKey(b) === colourKey(c)))
      if (gone.length) issues.push({ group: g, text: `${label}: for ${gone.join(', ')}, which this BOM is not for any more`, stops: true })
    }
    if (ls.some((l) => priceOfLine(l).needsProcess)) issues.push({ group: g, text: `${name}: no process (optional)`, stops: false })
    // Every colour line on the one item: it is one material for all colours, not by colour.
    if (wise && ls.length > 1 && ls.every((l) => l.componentItemId && l.componentItemId === ls[0].componentItemId) && !ls.some((l) => l.contrast))
      issues.push({ group: g, text: `${name}: every colour has the same item — make it one line for all colours`, stops: false })
    // A fabric of one colour for every colour: the others would be cut from it.
    if (!wise && colours.length > 1) {
      const it = itemsById.get(ls[0]?.componentItemId ?? '')
      const c = itemColour(it)
      const others = c ? colours.filter((x) => colourKey(x) !== colourKey(c)) : []
      if (it && isFabricItem(it) && others.length) issues.push({ group: g, text: `${name}: ${it.code} is ${c}'s fabric, and it is for every colour — ${others.join(', ')} would be cut from it. Split by colour`, stops: false })
    }
  }
  // The ones that stop a save first.
  issues.sort((a, b) => Number(b.stops) - Number(a.stops))

  const filledGroups = groupOrder.filter((g) => linesOf(g).some((l) => l.componentItemId || l.pending))
  const filledLines = filledGroups.length
  const colourWiseCount = filledGroups.filter((g) => isColourWise(linesOf(g))).length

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
      ...emptyCostRow(s.execution === 'OUTSOURCED' ? 'JOB_WORK' : 'LABOUR'),
      name: s.operation?.name ?? 'Step',
      departmentId: s.department?.id ?? s.departmentId ?? '',
      // A job work row names its process, as one picked by hand does (30 Dec 2026).
      operationId: s.execution === 'OUTSOURCED' ? (s.operationId ?? '') : '',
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

  /**
   * The next version of a BOM kept as it is (approved, or a released sample round's record),
   * made with its changes in one save (LD-547): Masters makes it from this one, or refuses it
   * whole, so a refused change leaves no unused version behind. What the form holds is saved;
   * `costLines` replaces the costing, else the costing of the one it comes from is kept.
   */
  const saveNextVersion = async (b: Bom, costLines?: Array<Record<string, unknown>>) => {
    const res = await api.post<SaveResponse>('/masters/bom', {
      styleId: b.styleId,
      copiedFromId: b.id,
      version: await nextBomVersion(b),
      color: colours[0] ?? b.color,
      colors: colours,
      notes,
      lines: payloadOf(lines),
      baseSizeId: baseSizeId || null,
      routingId: routingId || null,
      ...(costLines ? { costLines } : {}),
    })
    setCurrent(res.data)
    setRevisedFrom(b.version)
    return { res, from: b.version }
  }

  /*
   * A BOM to copy from, matched to this one (22 Dec 2026, the owner: "BOMs should be copied intelligently rather
   * than blindly"). Worked out before anything is copied, for the window to show, and copied only on its word:
   *  - a material for all colours comes across as it is;
   *  - a colour-wise material: each of this BOM's colours takes the line for the same colour where the source has
   *    one, else the same item's variant in that colour (FAB-002/YL for YELLOW), else a line waiting, amber, for
   *    that variant to be made; the source's colours this BOM does not have are left out, not made common;
   *  - each line at its item's standard rate today (the source's rate only where an item has none);
   *  - labour, job work and overheads as they are; the selling price worked out again from the margin.
   */
  const planCopy = async (source: Bom): Promise<BomCopyPlan> => {
    const notes: CopyNote[] = []
    const target = colours
    if (!styleId || !target.length) {
      return { notes, blocked: 'Pick the style and its colours on the BOM first, so the copy can match them.', apply: () => {} }
    }
    const theirs = new Map<string, ItemOption>()
    for (const l of source.lines ?? []) if (l.componentItem) theirs.set(l.componentItem.id, l.componentItem as unknown as ItemOption)
    const variantOf = (id: string) => {
      for (const m of variantCache.current.values()) for (const v of m.values()) if (v.id === id) return v
      return undefined
    }
    const itemOf = (id: string) => itemsById.get(id) ?? theirs.get(id) ?? variantOf(id)
    const base = toEditLines(source.lines ?? [], undefined, sampleBom)
    const order: string[] = []
    for (const l of base) if (!order.includes(l.group)) order.push(l.group)
    const out: EditLine[] = []
    let common = 0
    for (const g of order) {
      const ls = base.filter((l) => l.group === g)
      const name = itemOf(ls[0].componentItemId)?.name ?? 'A material'
      if (!ls.some((l) => l.colors.length)) {
        out.push(...ls)
        common += 1
        continue
      }
      const same: string[] = []
      const matched: string[] = []
      const waiting: string[] = []
      const toPick: string[] = []
      for (const t of target) {
        const own = ls.find((l) => l.colors.some((c) => colourKey(c) === colourKey(t)))
        if (own) {
          out.push({ ...own, rowKey: nextRowKey++, colors: [t] })
          same.push(t)
          continue
        }
        const from = ls.find((l) => l.componentItemId) ?? ls[0]
        const line = await lineFor(from, t, itemOf(from.componentItemId))
        out.push(line)
        if (line.pending) waiting.push(`${t} (no ${t} variant of ${line.pending.parentCode} yet: add it on its line)`)
        else if (!line.componentItemId) toPick.push(t)
        else matched.push(`${t} → ${itemOf(line.componentItemId)?.code ?? 'its variant'}`)
      }
      const left = [...new Set(ls.flatMap((l) => l.colors))].filter((c) => !target.some((t) => colourKey(t) === colourKey(c)))
      if (same.length) notes.push({ tone: 'ok', text: `${name}: ${same.join(', ')} as on it` })
      if (matched.length) notes.push({ tone: 'ok', text: `${name}: matched by colour — ${matched.join(', ')}` })
      if (waiting.length) notes.push({ tone: 'warn', text: `${name}: ${waiting.join('; ')}` })
      if (toPick.length) notes.push({ tone: 'warn', text: `${name}: ${toPick.join(', ')} needs its own item: pick it on its line` })
      if (left.length) notes.push({ tone: 'drop', text: `${name}: ${left.join(', ')} left out — ${style?.code ?? 'this style'} has no ${left.join(' or ')}` })
    }
    if (common) notes.unshift({ tone: 'ok', text: `${common} ${common === 1 ? 'material' : 'materials'} for all colours, as on it` })
    // The rates as typed on it (30 Dec 2026: copying is a deliberate act, and no rate is filled from the item).
    const priced = out
    notes.push({ tone: 'info', text: 'Rates: as on it; a material with no rate there has none here either' })
    const costs = source.costLines ?? []
    if (costs.length) notes.push({ tone: 'info', text: `Labour, job work and overheads: ${costs.length} ${costs.length === 1 ? 'row' : 'rows'} as on it` })
    notes.push({
      tone: 'info',
      text: source.marginPercent != null ? `Selling price: worked out again from its ${Number(source.marginPercent)}% margin` : 'Selling price: set it on the Pricing step',
    })
    const waitingAny = priced.some((l) => l.pending)
    return {
      notes,
      apply: () => {
        setCopySource(source)
        setItems((previous) => {
          const known = new Set(previous.map((i) => i.id))
          return [...previous, ...[...theirs.values()].filter((i) => !known.has(i.id))]
        })
        setNotes(source.notes ?? '')
        setLines(priced.length ? priced : [blankLine()])
        setOpenGroups(new Set())
        setPicked(new Set())
        setCostRows(costs.map(costRowOf))
        setMargin(plain(source.marginPercent))
        setPrice('')
        setPriceSource('margin')
        setError(null)
        setNotice(`Copied from ${source.style?.code ?? 'a BOM'} v${source.version}, matched to ${target.join(', ')}.${waitingAny ? ' Amber lines wait for a colour variant: add it on the line.' : ''}`)
        setStep(1)
      },
    }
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
    const copied = toEditLines(source.lines ?? [], (own) => {
      const kept = own.map((c) => mine.get(colourKey(c))).filter((c): c is string => !!c)
      if (own.length && !kept.length) recoloured++
      return kept
    }, sampleBom)
    setLines(copied.length ? copied : [blankLine()])
    setOpenGroups(new Set())
    setPicked(new Set())
    setCostRows((source.costLines ?? []).map(costRowOf))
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

    // Whatever stops the save (a colour line waiting for its variant, a line half
    // filled, a colour this BOM is not for any more) is refused and named, by its
    // material and colour, and the material opened. Only a completely blank
    // material is left out quietly.
    const stop = issues.find((i) => i.stops)
    if (stop) {
      setError(`${stop.text}. Finish it, or remove the line.`)
      goToMaterial(stop.group)
      return
    }

    const payloadLines = payloadOf(lines)

    if (payloadLines.length === 0) {
      setError('Add at least one component with a quantity.')
      return
    }

    // Caught here as well as on the server, so the person is told before a
    // round trip rather than after it.
    if (styleColours.length > 0 && !colours.length) {
      setError(`${style?.code ?? 'This style'} comes in ${styleColours.join(', ')}. Tick the colours this BOM is for.`)
      return
    }

    // An approved BOM is frozen whole (12 Dec 2026): nothing changed, nothing
    // is saved; any change, the notes too, goes into a new version.
    if (revising) {
      if (materialsKey(lines, baseSizeId, routingId, colours) === baseline?.materials && notes.trim() === (baseline?.notes ?? '').trim()) {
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
        const { res, from } = await saveNextVersion(current!)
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

    // A separate BOM for some colours of a BOM is not stopped to say that BOM exists: it is the one split from.
    if (!isEdit && !similarityReviewed && !copyFromId && reuseRef.current) {
      void reuseRef.current.checkBeforeSave(() => saveMaterials(then, true))
      return
    }

    // Version and whether it is offered are not sent: a new BOM starts at
    // version 1.0, and later versions come from editing an approved one, or
    // Copy. Base size and routing are sent as picked (both optional).
    void run(async () => {
      const res = isEdit
        ? await api.patch<SaveResponse>(`/masters/bom/${current!.id}`, { notes, lines: payloadLines, colors: colours, baseSizeId: baseSizeId || null, routingId: routingId || null })
        : await api.post<SaveResponse>('/masters/bom', {
            styleId,
            ...(baseSizeId ? { baseSizeId } : {}),
            ...(routingId ? { routingId } : {}),
            color: color || null,
            colors: colours,
            notes,
            lines: payloadLines,
            ...(copySource ? { copiedFromId: copySource.id,
              ...(canCost ? { costLines: costRows.map((r) => costPayloadOf(linkedToProcess(r))) } : {}),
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
        nameless.kind === 'JOB_WORK'
          ? 'A job work row has an amount but no process. Pick its process, or remove it.'
          : `A ${nameless.kind === 'LABOUR' ? 'labour' : 'overhead'} row has an amount but no name. Name it, such as Stitching, Kaj button or Transport, or remove it.`,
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

    const payload = filled.map((r) => costPayloadOf(linkedToProcess(r)))

    if (revising) {
      if (costingKey(costRows) === baseline?.costing) {
        setNotice(null)
        setStep(3)
        return
      }
      void run(async () => {
        const { res, from } = await saveNextVersion(current!, payload)
        saved(res)
        takePrices(res.data)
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
      takePrices(res.data)
      setNotice(null)
      setStep(3)
    })
  }

  const savePrice = () => {
    if (pricesByColour && priceMode === 'colour') {
      // Every colour its own margin or price, whichever was typed last.
      for (const c of current!.colourCosts!) {
        const p = colourPrice[colourKey(c.colour)]
        const m = Number(p?.margin)
        const pr = Number(p?.price)
        if (!p || (p.source === 'margin' ? p.margin.trim() === '' || !(m >= 0 && m < 100) : p.price.trim() === '' || !(pr > 0))) {
          setError(`${c.colour}: type a margin from 0 up to, but not including, 100%, or a selling price above zero.`)
          return
        }
      }
      void run(async () => {
        const res = await api.patch<SaveResponse>(`/masters/bom/${current!.id}/price`, {
          byColour: current!.colourCosts!.map((c) => {
            const p = colourPrice[colourKey(c.colour)]
            return p.source === 'margin' ? { colour: c.colour, marginPercent: Number(p.margin) } : { colour: c.colour, sellingPrice: Number(p.price) }
          }),
        })
        setCurrent(res.data)
        saved(res)
        if (res.data.status === 'DRAFT') draftSaved(res.data)
        else onClose()
      })
      return
    }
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

  const goToStep = (target: Step) => {
    if (saving || target === step) return
    setError(null)
    if (target < step) {
      jumpTo.current = null
      setStep(target)
      return
    }
    jumpTo.current = target
    submit()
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

  submitRef.current = submit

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
  /** Add below and Remove; with no add (the Complete outsource row), a blank keeps the column lined up. */
  const rowButtons = (onAdd: (() => void) | null, onRemove: () => void, label: string) => (
    <div className="flex items-center justify-center gap-1.5">
      {onAdd ? (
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
      ) : (
        <span className={rowBtn} aria-hidden />
      )}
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

  // ── Step 1: the materials, one block each (21 Dec 2026) ────

  const sized = Boolean(baseSizeId) && styleSizes.length > 1
  const toggleSizes = (rowKey: number) =>
    setSizesOpen((cur) => {
      const next = new Set(cur)
      if (next.has(rowKey)) next.delete(rowKey)
      else next.add(rowKey)
      return next
    })
  /** A box with its small label over it, on a material's own lines. */
  const labelled = (text: string, box: React.ReactNode) => (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-sm font-medium text-foreground">{text}</span>
      {box}
    </div>
  )
  /** A ⋯ menu's list, and one choice in it. */
  const menuList = 'absolute right-0 top-8 z-30 min-w-[230px] rounded-xl border border-border bg-card p-1 text-left shadow-xl'
  /** The same list drawn over the window (FloatingMenu), where it is placed for it. */
  const menuPanel = 'min-w-[230px] rounded-xl border border-border bg-card p-1 text-left shadow-xl'
  const menuItem = (label: string, onClick: () => void, danger = false) => (
    <button
      key={label}
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn('block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-secondary', danger ? 'text-red-400' : 'text-foreground')}
    >
      {label}
    </button>
  )
  const moreButton = (label: string, isOpen: boolean, onClick: () => void) => (
    <button
      type="button"
      className="flex h-7 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={isOpen}
      onClick={onClick}
    >
      <MoreHorizontal size={16} />
    </button>
  )

  /** A material's category: every line of it is picked from there; an item not in it is cleared. */
  const categoryBox = (g: string, l: EditLine, name: string) => (
    <SmartSelect
      className={cn(field, 'min-w-0')}
      value={l.categoryId}
      disabled={frozen}
      aria-label={`${name} category`}
      onChange={(e) => {
        const categoryId = e.target.value
        setLines((cur) =>
          cur.map((x) => {
            if (x.group !== g) return x
            const keep = !!x.componentItemId && fits(x.componentItemId, categoryId, '')
            return {
              ...x,
              categoryId,
              subCategoryId: keep ? placeOf(itemsById.get(x.componentItemId)).sub : '',
              ...(keep ? {} : { componentItemId: '', carried: nothingCarried }),
            }
          }),
        )
      }}
    >
      <option value="">All categories</option>
      {mainCategories.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </SmartSelect>
  )

  const subCategoryBox = (g: string, l: EditLine, name: string) => {
    const subs = l.categoryId ? subCategoriesOf(l.categoryId) : []
    return (
      <SmartSelect
        className={cn(field, 'min-w-0')}
        value={l.subCategoryId}
        disabled={frozen || subs.length === 0}
        aria-label={`${name} sub-category`}
        onChange={(e) => {
          const subCategoryId = e.target.value
          setLines((cur) =>
            cur.map((x) => {
              if (x.group !== g) return x
              const keep = !!x.componentItemId && fits(x.componentItemId, x.categoryId, subCategoryId)
              return { ...x, subCategoryId, ...(keep ? {} : { componentItemId: '', carried: nothingCarried }) }
            }),
          )
        }}
      >
        <option value="">{!l.categoryId ? 'Pick a category' : subs.length ? 'All sub-categories' : 'None under it'}</option>
        {subs.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </SmartSelect>
    )
  }

  /** The department that draws the material from the store: one for every line of it. */
  const processBox = (g: string, l: EditLine, name: string) => {
    const needs = linesOf(g).some((x) => priceOfLine(x).needsProcess)
    return (
      <SmartSelect
        className={cn(field, needs && 'border-accent')}
        value={l.departmentId}
        disabled={frozen}
        aria-label={`${name} process`}
        // Optional (26 Dec 2026, the owner): left empty, each order's Materials
        // step suggests the process that asks the store for it.
        title={needs ? 'Optional: which department uses this? Left empty, each order suggests one on its Materials step.' : undefined}
        onChange={(e) => {
          const departmentId = e.target.value
          setLines((cur) => cur.map((x) => (x.group === g ? { ...x, departmentId } : x)))
        }}
      >
        <option value="">Select...</option>
        {processChoices(l.departmentId).map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}
          </option>
        ))}
      </SmartSelect>
    )
  }

  /** The routing's steps, as stage choices (26 Dec 2026). */
  const routeSteps = styleRoutings.find((r) => r.id === routingId)?.steps ?? []
  const stageSteps = routeSteps.filter((s) => s.operationId && (s.department?.id ?? s.departmentId)).map((s) => ({ operationId: s.operationId!, departmentId: (s.department?.id ?? s.departmentId)!, sequence: s.sequence, name: s.operation?.name ?? 'Step' }))
  /** The stage that uses the material, and whether it must be issued before work there: one for every line of it. */
  const stageLine = (g: string, l: EditLine, name: string) => {
    const options = bomStageOptions(stageSteps, l.departmentId)
    const at = bomStageFor(options, l.stageOperationId)
    const setAll = (patch: Partial<EditLine>) => setLines((cur) => cur.map((x) => (x.group === g ? { ...x, ...patch } : x)))
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" data-bom-stage={name}>
        <span className="flex items-center gap-1.5">
          <span className="text-muted-foreground">Stage</span>
          {!l.departmentId ? (
            <span className="text-muted-foreground">pick its process first</span>
          ) : !routingId ? (
            <span className="text-muted-foreground">pick the routing to see it</span>
          ) : !options.length ? (
            <span className="warn-text">its process is not on the routing</span>
          ) : options.length === 1 ? (
            <span className="text-foreground font-medium">{at.name}</span>
          ) : (
            <SmartSelect
              className={cn(field, 'h-7 w-auto py-0 text-xs')}
              value={at.chosen ? (at.operationId ?? '') : ''}
              disabled={frozen}
              aria-label={`${name} stage`}
              onChange={(e) => setAll({ stageOperationId: e.target.value })}
            >
              <option value="">{`${options[options.length - 1].name} (the last of ${options.map((o) => o.name).join(', ')})`}</option>
              {options.map((o) => (
                <option key={o.operationId} value={o.operationId}>
                  {o.name}
                </option>
              ))}
            </SmartSelect>
          )}
        </span>
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" checked={l.mustIssue} disabled={frozen} onChange={(e) => setAll({ mustIssue: e.target.checked })} aria-label={`${name} must be issued before work`} />
          <span>Must be issued before work</span>
        </label>
        {!l.mustIssue && <span className="text-muted-foreground">Brought by the contractor</span>}
      </div>
    )
  }

  /** An item put on a line: its category with it (not its process, 30 Dec 2026), and what the old item carried left behind. */
  const putItem = (l: EditLine, id: string, item = itemsById.get(id)) => {
    const at = placeOf(item)
    setLine(l.rowKey, {
      componentItemId: id,
      // The item's own category and sub-category, so the boxes say where it is.
      ...(at.main ? { categoryId: at.main, subCategoryId: at.sub } : {}),
      // A different item is a different line: what the old one carried (its part, sizes) was about that
      // item. Its colours stay (a contrast), and its wastage % (typed for the cutting, 22 Dec 2026).
      carried: { ...nothingCarried, wastagePercent: l.carried.wastagePercent },
      pending: undefined,
      // Another item: whether it is a contrast is asked again.
      contrast: false,
      // A rate is the item's: another item starts with none (30 Dec 2026, the owner: no rate is filled by itself).
      ...(id !== l.componentItemId ? { unitCost: '' } : {}),
    })
  }

  const itemBox = (l: EditLine, label: string, placeholder = 'Select item...') => {
    const it = itemsById.get(l.componentItemId)
    return (
      <SmartSelect
        className={cn(field, 'min-w-0', !l.componentItemId && l.colors.length > 0 && 'border-accent')}
        value={l.componentItemId}
        disabled={frozen}
        autoFocus={l.rowKey === addedKey}
        title={it ? [it.name, itemShade(it)].filter(Boolean).join(' · ') : undefined}
        aria-label={`${label} item`}
        createNoun="item"
        onCreate={mayAddItem && !frozen ? (typed) => setAddingItem({ rowKey: l.rowKey, typed }) : undefined}
        onChange={(e) => putItem(l, e.target.value)}
      >
        <option value="">{placeholder}</option>
        {/* A fabric's design and colour under its name, and searched: same-name fabrics differ by them. */}
        {itemsFor(l).map((i) => (
          <option key={i.id} value={i.id} data-sub={itemShade(i) || undefined}>
            {i.code} — {i.name}
          </option>
        ))}
      </SmartSelect>
    )
  }

  /** A line's unit: its item's, else (a colour still waiting for its item) its material's other lines'. */
  const unitOf = (l: EditLine, p: ReturnType<typeof priceOf>) =>
    p.unit || linesOf(l.group).map((x) => itemsById.get(x.componentItemId)?.uom?.symbol).find(Boolean) || ''

  // A figure this far off is almost always a typed mistake — a missed decimal
  // point (2 meant as 0.2) or an extra digit (50 meant as 5) — not a real
  // material use. A caution only: it never blocks Save (26 Dec 2026 audit).
  const unusualQty = (q: string) => {
    const n = Number(q)
    return q.trim() !== '' && Number.isFinite(n) && n > 0 && (n > 500 || n < 0.001)
  }

  const qtyBox = (l: EditLine, label: string, p: ReturnType<typeof priceOf>) => {
    const unit = unitOf(l, p)
    const unusual = !p.needsQty && unusualQty(l.qtyPerUnit)
    return (
      // The unit sits inside the box, where it reads with the figure.
      <div className="relative">
        <StepInput
          decimals
          step={0.01}
          className={cn(field, 'text-right tabular-nums', unit && 'pr-10', p.needsQty ? 'border-accent' : unusual && 'border-amber-500/60')}
          value={l.qtyPerUnit}
          disabled={frozen}
          aria-label={`${label} ${sampleBom ? 'average' : 'quantity'} per piece${unit ? `, in ${unit}` : ''}`}
          title={
            p.needsQty
              ? sampleBom
                ? 'Enter how much one piece uses, wastage included'
                : 'Enter how much one piece uses'
              : unusual
                ? `That's ${Number(l.qtyPerUnit) > 500 ? 'a lot' : 'very little'} for one piece — check for a ${Number(l.qtyPerUnit) > 500 ? 'misplaced' : 'missed'} decimal point before saving.`
                : sampleBom
                  ? 'What one piece uses, wastage included.'
                  : undefined
          }
          onValueChange={(v) => setLine(l.rowKey, { qtyPerUnit: v })}
        />
        {unit && <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">{unit}</span>}
      </div>
    )
  }

  /** The cutting / making loss on a line, as a % on top of what one piece uses (the server already prices it). */
  const wasteBox = (l: EditLine, label: string) => (
    <div className="relative">
      <StepInput
        decimals
        className={cn(field, 'pr-7 text-right tabular-nums')}
        value={l.wastageText ?? (l.carried.wastagePercent ? String(l.carried.wastagePercent) : '')}
        disabled={frozen}
        placeholder="0"
        aria-label={`${label} wastage %`}
        title="Fabric lost in cutting (or any making loss), on top of what one piece uses"
        onValueChange={(v) => setLine(l.rowKey, { wastageText: v, carried: { ...l.carried, wastagePercent: Math.min(100, Math.max(0, Number(v) || 0)) } })}
      />
      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">%</span>
    </div>
  )

  /**
   * The rate box starts empty and nothing fills it by itself (30 Dec 2026, the owner). Under it, a small Use from
   * Item puts in the Item Master's rate; an item with none says so. The rate is per the item's unit (₹ a metre);
   * Cost / pc beside it is for one piece.
   */
  const rateBox = (l: EditLine, label: string, p: ReturnType<typeof priceOf>) => {
    const filled = l.unitCost.trim() !== '' && p.standardRate !== null && Number(l.unitCost) === p.standardRate
    return (
      <div>
        <div className="relative">
          <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">₹</span>
          <StepInput
            decimals
            className={cn(field, 'pl-7 text-right tabular-nums', unitOf(l, p) && 'pr-12', p.needsRate && 'border-accent')}
            value={l.unitCost}
            disabled={frozen}
            aria-label={`${label} rate${p.unit ? ` per ${p.unit}` : ''}`}
            title={p.needsRate ? 'No rate yet. Type one, or use Use from Item.' : undefined}
            onValueChange={(v) => setLine(l.rowKey, { unitCost: v })}
          />
          {/* What the rate is per (owner's review, 22 Dec 2026): ₹100 a metre, not a piece. */}
          {unitOf(l, p) && (
            <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">/{unitOf(l, p)}</span>
          )}
        </div>
        {!frozen && p.hasItem && !filled && (
          <div className="mt-0.5 text-right text-[11px] leading-4">
            {p.standardRate !== null ? (
              <button
                type="button"
                className="font-medium text-primary hover:underline"
                title={`The Item Master's rate: ${formatRupees(p.standardRate)}${p.unit ? ` per ${p.unit}` : ''}`}
                onClick={() => setLine(l.rowKey, { unitCost: String(p.standardRate) })}
              >
                Use from Item
              </button>
            ) : (
              <span className="text-muted-foreground">No rate on the item</span>
            )}
          </div>
        )}
      </div>
    )
  }

  /** A line's quantity by size, where a size uses more or less than the base size. */
  const sizesPanel = (l: EditLine, label: string, p: ReturnType<typeof priceOf>) => {
    const setSizeQty = (sizeId: string, typed: string) =>
      setLine(l.rowKey, {
        carried: {
          ...l.carried,
          sizes:
            typed.trim() === '' || Number(typed) <= 0
              ? l.carried.sizes.filter((z) => z.sizeId !== sizeId)
              : [...l.carried.sizes.filter((z) => z.sizeId !== sizeId), { sizeId, qtyPerUnit: Number(typed) }],
        },
      })
    return (
      <div className="rounded-lg bg-secondary/30 p-3">
        <p className="mb-2 text-xs text-muted-foreground">
          {sampleBom ? 'Average' : 'Quantity'} per piece by size. A size left blank uses the base size&apos;s {l.qtyPerUnit || '—'} {p.unit}.
        </p>
        <div className="flex flex-wrap gap-2">
          {styleSizes.map((z) => {
            const base = z.id === baseSizeId
            const own = l.carried.sizes.find((x) => x.sizeId === z.id)
            return (
              <div key={z.id} className="flex w-24 flex-col gap-0.5">
                <span className={cn('text-[11px] font-medium', base ? 'text-primary' : 'text-muted-foreground')}>
                  {z.code}
                  {base ? ' · base' : ''}
                </span>
                {base ? (
                  <span className="form-input flex h-8 items-center justify-end bg-secondary/60 text-right text-sm tabular-nums text-muted-foreground">{l.qtyPerUnit || '—'}</span>
                ) : (
                  <StepInput
                    decimals
                    step={0.01}
                    className={cn(field, 'h-8 text-right tabular-nums')}
                    value={own ? String(own.qtyPerUnit) : ''}
                    placeholder={l.qtyPerUnit || ''}
                    disabled={frozen}
                    aria-label={`${label} quantity for size ${z.code}`}
                    onValueChange={(v) => setSizeQty(z.id, v)}
                  />
                )}
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  /** A common material opened: its one line's boxes, Split by colour, and its cost. */
  const commonBody = (g: string, l: EditLine, name: string) => {
    const p = priceOfLine(l)
    const it = itemsById.get(l.componentItemId)
    const differ = l.carried.sizes.filter((z) => z.sizeId !== baseSizeId).length
    return (
      <>
        {/* Where the item comes from, then the item, on one row; how it is used on the next: the item's name shows whole.
            ← → ↑ ↓ move between the boxes; Enter goes on to the next one (owner, 21 Dec 2026). */}
        <div className="space-y-3" data-grid data-grid-arrows data-grid-enter="next" data-grid-end="next">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12" data-grid-row>
          <div className="min-w-0 lg:col-span-3">{labelled('Category', categoryBox(g, l, name))}</div>
          <div className="min-w-0 lg:col-span-3">{labelled('Sub-category', subCategoryBox(g, l, name))}</div>
          <div className="min-w-0 sm:col-span-2 lg:col-span-6">
            {labelled(
              'Item',
              <>
                {commonItemBox(g, l, name) ?? itemBox(l, name)}
                {it && [it.parentItemId ? it.code : itemShade(it), guideText(it)].filter(Boolean).length > 0 && (
                  <span className="truncate text-[11px] text-muted-foreground">{[it.parentItemId ? it.code : itemShade(it), guideText(it)].filter(Boolean).join(' · ')}</span>
                )}
              </>,
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-12" data-grid-row>
          <div className="col-span-2 min-w-0 lg:col-span-3">{labelled('Process', processBox(g, l, name))}</div>
          <div className="min-w-0 lg:col-span-3">{labelled(sampleBom ? 'Avg / pc' : 'Qty / pc', qtyBox(l, name, p))}</div>
          {!sampleBom && <div className="min-w-0 lg:col-span-2">{labelled('Waste %', wasteBox(l, name))}</div>}
          {/* A sample's row has no waste box, so its Rate and Cost take that width: no gap in the row. */}
          <div className={cn('min-w-0', sampleBom ? 'lg:col-span-3' : 'lg:col-span-2')}>{labelled('Rate (₹)', rateBox(l, name, p))}</div>
          <div className={cn('min-w-0', sampleBom ? 'lg:col-span-3' : 'lg:col-span-2')}>
            {labelled(
              'Cost / pc',
              <div
                className="bom-figure flex h-9 items-center justify-end rounded-lg border border-border bg-secondary/50 px-3 text-sm font-bold text-foreground"
                title={sampleBom ? 'Avg × rate' : p.wastage > 0 ? `Quantity × rate, with ${p.wastage}% waste` : 'Quantity × rate'}
                data-material-cost
              >
                {p.hasItem && p.hasQty ? formatRupees(p.cost) : '—'}
              </div>,
            )}
          </div>
        </div>
        </div>
        {stageLine(g, l, name)}
        {(() => {
          // A fabric of one colour for every colour: say so where it is typed.
          const c = itemColour(it)
          const others = c && colours.length > 1 ? colours.filter((x) => colourKey(x) !== colourKey(c)) : []
          if (!it || !isFabricItem(it) || !others.length) return null
          return (
            <p className="warn-text rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs">
              {it.code} is {c}&apos;s fabric, and this line is for every colour: {others.join(', ')} would be cut from it.{' '}
              {!frozen && (
                <button type="button" className="font-semibold underline" onClick={() => void splitGroup(g)}>
                  Split by colour
                </button>
              )}
            </p>
          )
        })()}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
          <span className="text-muted-foreground">{colours.length > 1 ? `The same item, quantity and rate for all ${colours.length} colours.` : 'One item, quantity and rate.'}</span>
          {!frozen && colours.length > 1 && (
            <button
              type="button"
              className="flex items-center gap-1 font-medium text-primary hover:underline disabled:opacity-60"
              disabled={busyGroup === g}
              title="A line for each colour, each with this item's variant in that colour"
              onClick={() => void splitGroup(g)}
            >
              {busyGroup === g ? <Loader2 size={12} className="animate-spin" /> : <Palette size={12} />} Split by colour
            </button>
          )}
          {sized && l.componentItemId && (
            <button
              type="button"
              className="flex items-center gap-1 font-medium text-primary hover:underline"
              aria-expanded={sizesOpen.has(l.rowKey)}
              title="A quantity for each size, where a size uses more or less than the base size"
              onClick={() => toggleSizes(l.rowKey)}
            >
              <Ruler size={12} /> {differ > 0 ? `${differ} by size` : 'By size'}
            </button>
          )}
          {(() => {
            // Add another size (11): this line copied in a size it is not on the BOM in yet.
            const fam = familyOf(g)
            if (!fam || frozen) return null
            const used = new Set(groupOrder.filter((x) => familyOf(x)?.id === fam.id).map((x) => sizeKey(groupSize(x))))
            const next = familySizes(fam.id).find((z) => !used.has(sizeKey(z)))
            return next ? (
              <button type="button" className="flex items-center gap-1 font-medium text-primary hover:underline" onClick={() => addAnotherSize(g)} data-add-size>
                <Plus size={12} /> Add another size ({next})
              </button>
            ) : null
          })()}
        </div>
        {sized && sizesOpen.has(l.rowKey) && sizesPanel(l, name, p)}
      </>
    )
  }

  /** Another colour's item on a colour's line: a slip, or a contrast on purpose (ticked). */
  const contrastBox = (l: EditLine, label: string, it: ItemOption | undefined, cs: string[]) =>
    (wrongFor(l).length > 0 || otherColourOf(l)) && (
                  // Another colour's item on this colour's line: a slip, or a contrast on purpose.
                  <label className={cn('mt-1 flex items-start gap-1.5 text-[11px]', l.contrast ? 'text-muted-foreground' : 'warn-text font-medium')} data-grid-skip>
                    <input
                      type="checkbox"
                      className="mt-0.5 h-3.5 w-3.5"
                      checked={l.contrast}
                      disabled={frozen}
                      aria-label={`${label}: a contrast, on purpose`}
                      onChange={(e) => setLine(l.rowKey, { contrast: e.target.checked })}
                    />
                    <span>
                      {l.contrast
                        ? `Contrast: ${itemColour(it)} on ${cs.join(', ')}, on purpose.`
                        : wrongFor(l).length
                          ? `${itemColour(it)} ${isFabricItem(it) ? 'fabric' : 'item'} on ${wrongFor(l).join(', ')}. Pick ${wrongFor(l).join(' and ')}'s own, or tick if it is a contrast on purpose.`
                          : `${itemColour(it)} is not one of this BOM's colours. Check it is right for ${cs.join(' and ')}, or tick if it is a contrast on purpose.`}
                    </span>
                  </label>
    )

  /**
   * A colour line of one item in its colours (26 Dec 2026, the owner): its colour picked from those made in the
   * material's size (2), matched to the shirt at first (3); a colour not made in it keeps the row, with another
   * colour to pick or the variant to add (4); the stock code and stock under it, in one line (8).
   */
  const familyCell = (g: string, l: EditLine, fam: { id: string; code: string; name: string }, label: string, cs: string[]) => {
    const it = itemsById.get(l.componentItemId)
    const size = groupSize(g) || l.pending?.size || ''
    const choices = familyColours(fam.id, size)
    const word = colourWordOf(fam, l)
    const now = it ? (itemColour(it) ?? '') : ''
    const waiting = !it && l.pending?.colour ? l.pending.colour : ''
    if (!familyColours(fam.id, '').length)
      // An item in sizes only (12): no colour to pick, its stock code as it is.
      return (
        <p className="text-sm text-foreground">
          {it ? <span className="font-mono">{it.code}</span> : <span className="text-accent">Pick the size above</span>}
          {it && guideText(it) ? <span className="text-[11px] text-muted-foreground"> · {guideText(it)}</span> : null}
        </p>
      )
    return (
      <>
        <SmartSelect
          className={cn(field, 'min-w-0', !it && 'border-accent')}
          value={choices.find((c) => colourKey(c) === colourKey(now)) ?? ''}
          disabled={frozen}
          aria-label={`${label} ${word.toLowerCase()}`}
          onChange={(e) => e.target.value && chooseColour(l, e.target.value)}
        >
          <option value="">{waiting ? 'Pick another colour…' : `Pick the ${word.toLowerCase()}…`}</option>
          {choices.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </SmartSelect>
        {it ? (
          <p className="mt-1 truncate text-[11px] text-muted-foreground" title={[it.code, guideText(it)].filter(Boolean).join(' · ')} data-row-stock>
            <span className="font-mono text-foreground/80">{it.code}</span>
            {guideText(it) ? ` · ${guideText(it)}` : ''}
            {l.contrast ? ' · contrast' : ''}
          </p>
        ) : waiting ? (
          <p className="warn-text mt-1 text-[11px]" data-row-missing>
            {waiting} is not made{size ? ` in ${size}` : ''}.{' '}
            {mayAddItem && !frozen ? (
              <button type="button" className="font-semibold underline" onClick={() => setVariantsFor({ id: fam.id, code: fam.code, colour: waiting, rowKey: l.rowKey })}>
                Add the {waiting} variant
              </button>
            ) : (
              'Pick another colour.'
            )}
          </p>
        ) : null}
        {isFabricItem(it) && contrastBox(l, label, it, cs)}
      </>
    )
  }

  /**
   * Above a colour-wise material's table (26 Dec 2026, the owner): the item shown once (1), its size, and a
   * quantity and waste that fill every row; a row can still be changed by itself. Add another size (11).
   */
  const familyBar = (g: string, ls: EditLine[], name: string) => {
    const first = ls[0]
    const fam = familyOf(g)
    const fams = familiesFor(first)
    if (!fam && !fams.length) return null
    const sizes = fam ? familySizes(fam.id) : []
    const size = groupSize(g)
    const mixed = !size && ls.some((l) => itemsById.get(l.componentItemId)?.size)
    const qtys = [...new Set(ls.map((l) => l.qtyPerUnit.trim()))]
    const wastes = [...new Set(ls.map((l) => l.wastageText ?? (l.carried.wastagePercent ? String(l.carried.wastagePercent) : '')))]
    const used = new Set(groupOrder.filter((x) => x !== g && fam && familyOf(x)?.id === fam.id).map((x) => sizeKey(groupSize(x))))
    const another = fam ? sizes.find((z) => !used.has(sizeKey(z)) && sizeKey(z) !== sizeKey(size)) : undefined
    const offered = [...(fam && !fams.some((f) => f.id === fam.id) ? [{ ...fam, n: 0 }] : []), ...fams]
    return (
      <div className="rounded-lg border border-border bg-secondary/30 p-3" data-family-bar>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-12" data-grid-row>
          <div className="col-span-2 min-w-0 lg:col-span-5">
            {labelled(
              'Item',
              <SmartSelect
                className={cn(field, 'min-w-0', !fam && 'border-accent')}
                value={fam?.id ?? ''}
                disabled={frozen}
                aria-label={`${name} item`}
                onChange={(e) => e.target.value && chooseFamily(g, e.target.value)}
              >
                <option value="">Pick the item: each colour takes its own…</option>
                {offered.map((f) => (
                  <option key={f.id} value={f.id} data-sub={[`${familyColours(f.id, '').length} colours`, familySizes(f.id).length ? `sizes ${familySizes(f.id).join(', ')}` : ''].filter(Boolean).join(' · ')}>
                    {f.code} — {f.name}
                  </option>
                ))}
              </SmartSelect>,
            )}
          </div>
          {fam && sizes.length > 0 && (
            <div className="min-w-0 lg:col-span-2">
              {labelled(
                'Size',
                <SmartSelect
                  className={cn(field, !size && 'border-accent')}
                  value={sizes.find((z) => sizeKey(z) === sizeKey(size)) ?? ''}
                  disabled={frozen}
                  aria-label={`${name} size`}
                  onChange={(e) => e.target.value && chooseSize(g, e.target.value)}
                >
                  <option value="">{mixed ? 'Mixed — pick one' : 'Pick the size…'}</option>
                  {sizes.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </SmartSelect>,
              )}
            </div>
          )}
          <div className="min-w-0 lg:col-span-2">
            {labelled(
              sampleBom ? 'Avg / pc' : 'Qty / pc',
              <StepInput
                decimals
                step={0.01}
                className={cn(field, 'text-right tabular-nums')}
                value={qtys.length === 1 ? qtys[0] : ''}
                placeholder={qtys.length > 1 ? 'varies' : ''}
                disabled={frozen}
                aria-label={`${name}: ${sampleBom ? 'average' : 'quantity'} per piece for every colour`}
                onValueChange={(v) => setLines((cur) => cur.map((l) => (l.group === g ? { ...l, qtyPerUnit: v } : l)))}
              />,
            )}
          </div>
          {!sampleBom && (
            <div className="min-w-0 lg:col-span-2">
              {labelled(
                'Waste %',
                <StepInput
                  decimals
                  className={cn(field, 'text-right tabular-nums')}
                  value={wastes.length === 1 ? wastes[0] : ''}
                  placeholder={wastes.length > 1 ? 'varies' : '0'}
                  disabled={frozen}
                  aria-label={`${name}: wastage % for every colour`}
                  onValueChange={(v) =>
                    setLines((cur) =>
                      cur.map((l) => (l.group === g ? { ...l, wastageText: v, carried: { ...l.carried, wastagePercent: Math.min(100, Math.max(0, Number(v) || 0)) } } : l)),
                    )
                  }
                />,
              )}
            </div>
          )}
        </div>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span>These fill every row; a row can still be changed by itself.</span>
          {fam && another && !frozen && (
            <button type="button" className="flex items-center gap-1 font-semibold text-primary hover:underline" onClick={() => addAnotherSize(g)} data-add-size>
              <Plus size={11} /> Add another size ({another})
            </button>
          )}
        </p>
      </div>
    )
  }

  /**
   * An All colours line of one item in its colours (10): the item once, its size, and one colour for every
   * shirt. Items with no colours or sizes are picked as before, in the same box. Null: no such items here.
   */
  const commonItemBox = (g: string, l: EditLine, name: string) => {
    const fam = familyOf(g)
    const fams = familiesFor(l)
    if (!fam && !fams.length) return null
    const standalone = itemsFor(l).filter((i) => !i.parentItemId)
    const offered = [...(fam && !fams.some((f) => f.id === fam.id) ? [{ ...fam, n: 0 }] : []), ...fams]
    const sizes = fam ? familySizes(fam.id) : []
    const size = groupSize(g)
    const choices = fam ? familyColours(fam.id, size) : []
    const it = itemsById.get(l.componentItemId)
    const word = colourWordOf(fam, l)
    const now = it ? (itemColour(it) ?? '') : ''
    return (
      <div className={cn('grid grid-cols-1 gap-2', fam && 'sm:grid-cols-[minmax(0,1fr)_7rem_minmax(0,10rem)]')} data-common-family>
        <SmartSelect
          className={cn(field, 'min-w-0', !l.componentItemId && !fam && 'border-accent')}
          value={fam ? `fam:${fam.id}` : l.componentItemId}
          disabled={frozen}
          autoFocus={l.rowKey === addedKey}
          aria-label={`${name} item`}
          createNoun="item"
          onCreate={mayAddItem && !frozen ? (typed) => setAddingItem({ rowKey: l.rowKey, typed }) : undefined}
          onChange={(e) => {
            const v = e.target.value
            if (v.startsWith('fam:')) chooseFamily(g, v.slice(4))
            else putItem(l, v)
          }}
        >
          <option value="">Select item...</option>
          {offered.map((f) => (
            <option key={f.id} value={`fam:${f.id}`} data-sub={[`${familyColours(f.id, '').length} colours`, familySizes(f.id).length ? `sizes ${familySizes(f.id).join(', ')}` : ''].filter(Boolean).join(' · ')}>
              {f.code} — {f.name}
            </option>
          ))}
          {standalone.map((i) => (
            <option key={i.id} value={i.id} data-sub={itemShade(i) || undefined}>
              {i.code} — {i.name}
            </option>
          ))}
        </SmartSelect>
        {fam && sizes.length > 0 && (
          <SmartSelect className={cn(field, !size && 'border-accent')} value={sizes.find((z) => sizeKey(z) === sizeKey(size)) ?? ''} disabled={frozen} aria-label={`${name} size`} onChange={(e) => e.target.value && chooseSize(g, e.target.value)}>
            <option value="">Size…</option>
            {sizes.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </SmartSelect>
        )}
        {fam && choices.length > 0 && (
          <SmartSelect
            className={cn(field, 'min-w-0', !it && 'border-accent')}
            value={choices.find((c) => colourKey(c) === colourKey(now)) ?? ''}
            disabled={frozen}
            aria-label={`${name} ${word.toLowerCase()}`}
            onChange={(e) => e.target.value && chooseColour(l, e.target.value)}
          >
            <option value="">{word}…</option>
            {choices.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </SmartSelect>
        )}
      </div>
    )
  }

  /** One colour line of a colour-wise material: its colours, item and how it was found, quantity, rate, cost. */
  const colourRow = (g: string, l: EditLine, name: string) => {
    const fam = familyOf(g)
    const p = priceOfLine(l)
    const it = itemsById.get(l.componentItemId)
    const cs = coversOf(l)
    const label = `${name} ${cs.join(', ')}`
    const mapping = mappingOf(l)
    const rowMenu = menu?.kind === 'line' && menu.key === String(l.rowKey)
    const copyOpen = menu?.kind === 'copy' && menu.key === String(l.rowKey)
    const others = colours.filter((c) => !cs.includes(c))
    const differ = l.carried.sizes.filter((z) => z.sizeId !== baseSizeId).length
    return (
      <Fragment key={l.rowKey}>
        <tr className={cn('group border-b border-border/50', picked.has(l.rowKey) && 'bg-primary/5')} data-grid-row>
          <td className="py-2.5 pl-3 pr-1 align-middle" data-grid-skip>
            <input
              type="checkbox"
              // Out of the way until wanted (owner's review): shown on the row under the pointer, when ticked, or once any is.
              className={cn('h-4 w-4', chosenIn(g) === 0 && !picked.has(l.rowKey) && 'md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100')}
              checked={picked.has(l.rowKey)}
              disabled={frozen}
              aria-label={`Tick ${name} for ${cs.join(', ')}`}
              onChange={() =>
                setPicked((s) => {
                  const next = new Set(s)
                  if (next.has(l.rowKey)) next.delete(l.rowKey)
                  else next.add(l.rowKey)
                  return next
                })
              }
            />
          </td>
          <td className="px-2.5 py-2.5 align-middle">
            <span className="flex flex-wrap gap-1">
              {(cs.length ? cs : l.colors).map((c) => (
                <span key={c} className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Dot name={c} />
                  {c}
                </span>
              ))}
            </span>
          </td>
          <td className="px-2.5 py-2.5 align-middle">
            {fam ? (
              familyCell(g, l, fam, label, cs)
            ) : l.pending && !l.componentItemId ? (
              <p className="warn-text flex flex-wrap items-center gap-x-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs">
                <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-semibold text-accent">Missing</span>
                <span>
                  {l.pending.parentCode} has no {l.pending.colour} variant yet.
                </span>
                {mayAddItem && !frozen && (
                  <button type="button" className="font-semibold underline" onClick={() => setVariantsFor({ id: l.pending!.parentId, code: l.pending!.parentCode, colour: l.pending!.colour, rowKey: l.rowKey })}>
                    Add the {l.pending.colour} variant
                  </button>
                )}
              </p>
            ) : (
              <>
                {itemBox(l, label, `Pick ${cs.join(' and ')}'s own item…`)}
                {(() => {
                  // One line under the item (owner's review, 22 Dec 2026): how it was found, as a badge only when it
                  // needs looking at; its details less the colour the line already says; stock and last purchase.
                  const shade = itemShade(it)
                    .split(' · ')
                    .filter((x) => x && !(cs.length === 1 && x.toLowerCase() === `colour: ${cs[0].toLowerCase()}`))
                    .join(' · ')
                  const flag = mapping === 'miss' || mapping === 'wrong' || mapping === 'other' || mapping === 'contrast'
                  const word = { auto: 'Found by colour', hand: 'Chosen by hand', miss: 'Missing', wrong: 'Wrong colour', other: 'Other colour', contrast: 'Contrast' }[mapping]
                  const bits = [shade, it ? guideText(it) : ''].filter(Boolean)
                  return (
                    <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span
                        className={cn(
                          flag
                            ? cn(
                                'rounded-full px-2 py-0.5 font-semibold',
                                mapping === 'other' ? 'warn-text bg-amber-500/10' : mapping === 'contrast' ? 'bg-secondary text-muted-foreground' : 'bg-accent/10 text-accent',
                              )
                            : mapping === 'auto' && 'text-primary',
                        )}
                        title={statusTitle(mapping, cs, it)}
                      >
                        {mapping === 'auto' ? `✓ ${word}` : word}
                      </span>
                      {bits.map((b) => (
                        <span key={b}>· {b}</span>
                      ))}
                    </p>
                  )
                })()}
                {contrastBox(l, label, it, cs)}
              </>
            )}
          </td>
          <td className="px-2.5 py-2.5 align-middle">{qtyBox(l, label, p)}</td>
          {!sampleBom && <td className="px-2.5 py-2.5 align-middle">{wasteBox(l, label)}</td>}
          <td className="px-2.5 py-2.5 align-middle">{rateBox(l, label, p)}</td>
          <td className="bom-figure whitespace-nowrap px-2.5 py-2.5 text-right align-middle text-sm font-bold text-foreground">
            {p.hasItem && p.hasQty ? formatRupees(p.cost) : '—'}
          </td>
          <td className="relative py-2.5 pl-1 pr-3 text-right align-middle" data-bom-menu data-bom-menu-anchor={String(l.rowKey)} data-grid-skip>
            {!frozen && (
              <>
                {moreButton(`More for ${label}`, rowMenu || copyOpen, () => setMenu(rowMenu || copyOpen ? null : { kind: 'line', key: String(l.rowKey) }))}
                {rowMenu && (
                  <FloatingMenu anchorKey={String(l.rowKey)}>
                  <div role="menu" className={menuPanel}>
                    {others.length > 0 &&
                      menuItem('Copy to colours…', () => {
                        setCopyTargets(others)
                        setMenu({ kind: 'copy', key: String(l.rowKey) })
                      })}
                    {cs.length > 1 && menuItem('One line for each of its colours', () => splitLine(l.rowKey))}
                    {sized &&
                      l.componentItemId &&
                      menuItem(differ > 0 ? `Quantities by size (${differ})` : 'Quantities by size', () => {
                        toggleSizes(l.rowKey)
                        setMenu(null)
                      })}
                    {menuItem('Remove line', () => removeLine(l.rowKey), true)}
                  </div>
                  </FloatingMenu>
                )}
                {copyOpen && (
                  <FloatingMenu anchorKey={String(l.rowKey)}>
                  <div role="group" aria-label={`Copy ${cs.join(', ')} to other colours`} className="w-72 space-y-2.5 rounded-xl border border-border bg-card p-3 text-left shadow-xl">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Copy {cs.join(', ')} to</p>
                    <div className="flex flex-wrap gap-1.5">
                      {others.map((c) => (
                        <label key={c} className="flex cursor-pointer items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs text-foreground">
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5"
                            checked={copyTargets.includes(c)}
                            onChange={() => setCopyTargets((t) => (t.includes(c) ? t.filter((x) => x !== c) : [...t, c]))}
                          />
                          <Dot name={c} />
                          {c}
                        </label>
                      ))}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Each colour takes this item&apos;s variant in its own colour where there is one, with the same quantity. A line a colour had here is replaced.
                    </p>
                    <div className="flex justify-end gap-2">
                      <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setMenu(null)}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn-primary h-8 px-3 text-xs"
                        disabled={copyTargets.length === 0 || busyGroup === g}
                        onClick={() => copyTo(l.rowKey, colours.filter((c) => copyTargets.includes(c)))}
                      >
                        {busyGroup === g && <Loader2 size={12} className="animate-spin" />} Copy
                      </button>
                    </div>
                  </div>
                  </FloatingMenu>
                )}
              </>
            )}
          </td>
        </tr>
        {sized && sizesOpen.has(l.rowKey) && (
          <tr className="border-b border-border/50" data-grid-row="sizes">
            <td colSpan={sampleBom ? 7 : 8} className="px-3 pb-3 pt-1">
              {sizesPanel(l, label, p)}
            </td>
          </tr>
        )}
      </Fragment>
    )
  }

  /** A colour-wise material opened: where it is picked from, the selection bar, and its colour lines. */
  const colourBody = (g: string, ls: EditLine[], name: string) => {
    const first = ls[0]
    const chosen = ls.filter((l) => picked.has(l.rowKey))
    const chosenColours = colours.filter((c) => chosen.some((l) => lineIsFor(l, c)))
    const uncovered = colours.filter((c) => !ls.some((l) => lineIsFor(l, c)))
    // Many colour lines (23 Dec 2026, the owner's 61-colour style): searched by colour, or narrowed to what still
    // needs an item or a quantity, in a box that scrolls under its own heading. A few lines show as they always did.
    const many = ls.length > MANY_ROWS
    const view = rowView[g] ?? { find: '', missing: false }
    const lineMissing = (l: EditLine) => !(l.componentItemId && l.qtyPerUnit.trim() !== '' && (l.contrast || wrongFor(l).length === 0))
    const missingCount = ls.filter(lineMissing).length
    const shownLs = many
      ? ls.filter((l) => {
          const names = coversOf(l).length ? coversOf(l) : l.colors
          if (view.find.trim() && !names.some((c) => colourKey(c).includes(colourKey(view.find)))) return false
          return !view.missing || lineMissing(l)
        })
      : ls
    const chosenShown = shownLs.filter((l) => picked.has(l.rowKey))
    const setView = (next: Partial<{ find: string; missing: boolean }>) => setRowView((v) => ({ ...v, [g]: { ...view, ...next } }))
    return (
      <>
        <div data-grid data-grid-arrows data-grid-enter="next" data-grid-end="next">
          {/* The same columns as a material for all colours, so the two read alike. */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-12" data-grid-row>
            <div className="min-w-0 lg:col-span-3">{labelled('Category', categoryBox(g, first, name))}</div>
            <div className="min-w-0 lg:col-span-3">{labelled('Sub-category', subCategoryBox(g, first, name))}</div>
            <div className="min-w-0 lg:col-span-3">{labelled('Process', processBox(g, first, name))}</div>
          </div>
        </div>
        {stageLine(g, first, name)}
        {familyBar(g, ls, name)}
        {ls.length > 1 && ls.every((l) => l.componentItemId && l.componentItemId === ls[0].componentItemId) && !ls.some((l) => l.contrast) && !frozen && (
          <p className="rounded-md bg-secondary/70 px-2.5 py-1.5 text-xs text-muted-foreground">
            Every colour has the same item.{' '}
            <button type="button" className="font-semibold text-primary hover:underline" onClick={() => makeCommon(g)}>
              Make it one line for all colours
            </button>
          </p>
        )}
        {chosen.length > 0 && !frozen && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-xs">
            <b className="text-foreground">{chosen.length} selected</b>
            <span className="text-muted-foreground">Apply to selected colours:</span>
            <StepInput
              decimals
              step={0.01}
              className={cn(field, 'h-8 w-24 py-1 text-right text-xs')}
              placeholder={sampleBom ? 'avg / pc' : 'qty / pc'}
              aria-label={sampleBom ? 'Average for the selected lines' : 'Quantity for the selected lines'}
              value={applyQty}
              onValueChange={setApplyQty}
            />
            <StepInput
              decimals
              className={cn(field, 'h-8 w-24 py-1 text-right text-xs')}
              placeholder="rate ₹"
              aria-label="Rate for the selected lines"
              value={applyRate}
              onValueChange={setApplyRate}
            />
            {familyOf(g) && familyColours(familyOf(g)!.id, '').length ? (
              // One item in its colours (26 Dec 2026): one colour for every row ticked, in the material's size.
              <SmartSelect
                className={cn(field, 'h-8 w-56 py-1 text-xs')}
                value={assignItem}
                aria-label={`${colourWordOf(familyOf(g), first)} for the selected lines`}
                onChange={(e) => setAssignItem(e.target.value)}
              >
                <option value="">One {colourWordOf(familyOf(g), first).toLowerCase()} for them…</option>
                {familyColours(familyOf(g)!.id, groupSize(g)).map((c) => {
                  const v = variantOf(familyOf(g)!.id, c, groupSize(g))
                  return v ? (
                    <option key={v.id} value={v.id} data-sub={v.code}>
                      {c}
                    </option>
                  ) : null
                })}
              </SmartSelect>
            ) : (
            /* Only items in the ticked rows' colours, or with no colour (22 Dec 2026, the owner). */
            <SmartSelect className={cn(field, 'h-8 w-64 py-1 text-xs')} value={assignItem} aria-label="Item to assign to the selected lines" onChange={(e) => setAssignItem(e.target.value)}>
              <option value="">One item for them (optional)…</option>
              {itemsFor({ ...first, componentItemId: '' })
                .filter((i) => {
                  const c = itemColour(i)
                  return !c || chosenColours.some((x) => colourKey(x) === colourKey(c))
                })
                .map((i) => (
                  <option key={i.id} value={i.id} data-sub={itemShade(i) || undefined}>
                    {i.code} — {i.name}
                  </option>
                ))}
            </SmartSelect>
            )}
            <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => applyToPicked(g)}>
              Apply
            </button>
            <button type="button" className="font-semibold text-primary hover:underline" onClick={() => unpick(g)}>
              Clear
            </button>
          </div>
        )}
        {many && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="relative">
              <span className="sr-only">Find a colour in {name}</span>
              <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <input
                type="search"
                className={cn(field, '!h-8 w-48 !pl-7 !text-xs')}
                placeholder="Find a colour"
                value={view.find}
                onChange={(e) => setView({ find: e.target.value })}
              />
            </label>
            <button
              type="button"
              aria-pressed={view.missing}
              disabled={!missingCount && !view.missing}
              onClick={() => setView({ missing: !view.missing })}
              className={cn(
                'rounded-full border px-2.5 py-1 disabled:opacity-40',
                view.missing ? 'border-accent/60 bg-accent/10 font-semibold text-accent' : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              Show only missing <span className="tabular-nums">{missingCount}</span>
            </button>
            <span className="ml-auto tabular-nums text-muted-foreground">
              Showing {shownLs.length} of {ls.length} colour lines
            </span>
          </div>
        )}
        <div className={cn('overflow-x-auto rounded-lg border border-border', many && 'max-h-[26rem] overflow-y-auto')}>
          {/* Narrow columns kept narrow, so the item's name has the room (22 Dec 2026). */}
          <table className="sheet-table quiet-cells w-full min-w-[760px] table-fixed text-sm">
            <colgroup>
              <col className="w-9" />
              <col className="w-28" />
              <col />
              <col className="w-[104px]" />
              {!sampleBom && <col className="w-[84px]" />}
              <col className="w-[128px]" />
              <col className="w-[96px]" />
              <col className="w-10" />
            </colgroup>
            {/* Solid while it stays at the top of a scrolling box, so the lines pass under it. */}
            <thead className={many ? 'sticky top-0 z-10 bg-secondary' : 'bg-secondary/60'}>
              <tr className="border-b border-border">
                <th className={cn(th, 'pl-3 text-left')}>
                  {/* Searched or narrowed, it ticks the lines shown, not the ones hidden. */}
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    aria-label={shownLs.length === ls.length ? `Tick every line of ${name}` : `Tick the ${shownLs.length} lines of ${name} shown`}
                    disabled={frozen || shownLs.length === 0}
                    checked={chosenShown.length > 0 && chosenShown.length === shownLs.length}
                    onChange={() =>
                      chosenShown.length === shownLs.length
                        ? setPicked((s) => new Set([...s].filter((k) => !shownLs.some((l) => l.rowKey === k))))
                        : setPicked((s) => new Set([...s, ...shownLs.map((l) => l.rowKey)]))
                    }
                  />
                </th>
                <th className={cn(th, 'text-left')}>Colours</th>
                <th className={cn(th, 'text-left')}>{familyOf(g) && familyColours(familyOf(g)!.id, '').length ? colourWordOf(familyOf(g), first) : 'Item'}</th>
                <th className={cn(th, 'text-right')} title={sampleBom ? 'What one piece uses, wastage included.' : undefined}>
                  {sampleBom ? 'Avg / pc' : 'Qty / pc'}
                </th>
                {!sampleBom && (
                  <th className={cn(th, 'text-right')} title="Fabric lost in cutting (or any making loss), on top of what one piece uses">
                    Waste %
                  </th>
                )}
                <th className={cn(th, 'text-right')}>Rate (₹)</th>
                <th className={cn(th, 'text-right')}>Cost / pc</th>
                <th className={cn(th, 'pr-3')}>
                  <span className="sr-only">More</span>
                </th>
              </tr>
            </thead>
            <tbody data-grid data-grid-arrows data-grid-end="next">
              {shownLs.length === 0 && (
                <tr>
                  <td colSpan={sampleBom ? 7 : 8} className="px-3 py-3 text-center text-xs text-muted-foreground">
                    {view.missing && !view.find.trim() ? 'Nothing missing: every colour line has its item and quantity.' : 'No colour matches.'}
                  </td>
                </tr>
              )}
              {shownLs.map((l) => colourRow(g, l, name))}
            </tbody>
          </table>
        </div>
        {uncovered.length > 0 && (
          <p className="text-xs text-accent">
            {uncovered.join(', ')} {uncovered.length === 1 ? 'has' : 'have'} no line here.{' '}
            {!frozen && (
              <>
                <button type="button" className="font-semibold underline disabled:opacity-60" disabled={busyGroup === g} onClick={() => void fillGroup(g)}>
                  Add {uncovered.length === 1 ? 'it' : 'them'}, mapped by colour
                </button>
                , or leave it if {uncovered.length === 1 ? 'that colour does' : 'those colours do'} not use {name}.
              </>
            )}
          </p>
        )}
      </>
    )
  }

  /** One material: a row to scan (what, applies to, cost) that opens into its lines. */
  const materialBlock = (g: string) => {
    const ls = linesOf(g)
    const first = ls[0]
    const wise = isColourWise(ls)
    const isOpen = openGroups.has(g)
    const name = materialName(ls)
    const withItem = ls.find((l) => l.componentItemId)
    const place = materialPlace(withItem ?? first)
    const own = issues.filter((i) => i.group === g)
    const item = itemsById.get(withItem?.componentItemId ?? '')
    const Icon = itemIcon(item)
    const unit = item?.uom?.symbol ?? ''
    // Its cost by colour, a colour still waiting for its item left out (not ₹0: owner's review, 22 Dec 2026).
    const costs = (colours.length ? colours : [''])
      .filter((c) => !c || !ls.some((l) => lineIsFor(l, c) && l.colors.length > 0 && !l.componentItemId))
      .map((c) => round(ls.reduce((sum, l) => sum + (!c || lineIsFor(l, c) ? priceOfLine(l).cost : 0), 0), 2))
    const lo = costs.length ? Math.min(...costs) : 0
    const hi = costs.length ? Math.max(...costs) : 0
    const hasCost = ls.some((l) => l.componentItemId && l.qtyPerUnit.trim() !== '')
    const qtys = [...new Set(ls.filter((l) => l.qtyPerUnit.trim() !== '').map((l) => Number(l.qtyPerUnit)))]
    const covered = colours.filter((c) => ls.some((l) => lineIsFor(l, c))).length
    const colourDone = (c: string) => {
      const on = ls.filter((l) => lineIsFor(l, c))
      // Done: its item and quantity, and not another colour's item unless marked a contrast.
      return on.length > 0 && on.every((l) => l.componentItemId && l.qtyPerUnit.trim() !== '' && (l.contrast || !wrongFor(l).includes(c)))
    }
    const busyHere = busyGroup === g
    const toggle = () => openMaterial(g, !isOpen)
    const menuOpen = menu?.kind === 'material' && menu.key === g
    const seg = (on: boolean) =>
      cn(
        'flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-all disabled:cursor-not-allowed',
        on ? 'bom-seg-on bg-card font-semibold text-primary' : 'text-muted-foreground hover:text-foreground disabled:opacity-50',
      )
    return (
      <div key={g} data-material={g} className="border-b border-border/70 last:border-b-0">
        <div className="grid grid-cols-[28px_minmax(0,1fr)_32px] items-center gap-x-3 gap-y-2 py-3 md:grid-cols-[28px_minmax(200px,1.7fr)_auto_minmax(140px,1fr)_96px_136px_32px]">
          <button
            type="button"
            onClick={toggle}
            aria-expanded={isOpen}
            aria-label={`${isOpen ? 'Close' : 'Open'} ${name}`}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
          <button type="button" tabIndex={-1} onClick={toggle} className="flex min-w-0 items-center gap-2.5 text-left">
            <span
              aria-hidden="true"
              className={cn('bom-tile flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border', item ? 'border-primary/25 bg-primary/10 text-primary' : 'border-border bg-secondary text-muted-foreground')}
            >
              <Icon size={16} />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[15px] font-semibold tracking-tight text-foreground" title={name}>
                {name}
                {familyOf(g) && groupSize(g) ? <span className="font-normal text-muted-foreground"> · {groupSize(g)}</span> : null}
              </span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">{place || 'Pick its category and item'}</span>
            </span>
          </button>
          {/* On a phone these wrap under the name; wider, each is a column. */}
          <div className="col-span-2 col-start-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 md:contents">
            <div role="group" aria-label={`${name}: for which colours`} className="bom-seg inline-flex shrink-0 justify-self-start rounded-lg border border-border p-0.5">
              <button
                type="button"
                aria-pressed={!wise}
                disabled={frozen || busyHere}
                title="The same item for every colour"
                onClick={() => wise && makeCommon(g)}
                className={seg(!wise)}
              >
                All colours
              </button>
              <button
                type="button"
                aria-pressed={wise}
                disabled={frozen || busyHere || colours.length < 2}
                title={colours.length < 2 ? 'One colour on this BOM: every material is for it' : 'A line for each colour, each its colour’s variant'}
                onClick={() => !wise && void splitGroup(g)}
                className={seg(wise)}
              >
                {busyHere && !wise && <Loader2 size={11} className="animate-spin" />}
                By colour
              </button>
            </div>
            <div className="min-w-0 text-xs text-muted-foreground">
              {wise && (isOpen || colours.length > MANY_COLOURS) ? (
                // Open, the table below lists the colours: the header says only how many are done (22 Dec 2026). With
                // many colours (23 Dec 2026) it says so closed too, naming a few still needing something, not a chip each.
                (() => {
                  const notDone = colours.filter((c) => !colourDone(c))
                  return (
                    <span className={notDone.length ? 'text-accent' : 'text-foreground'} title={notDone.length ? `Still need something: ${notDone.join(', ')}` : undefined}>
                      {colours.length - notDone.length} of {colours.length} colours ready
                      {!isOpen && notDone.length > 0 && (
                        <span className="text-muted-foreground">
                          {' '}
                          · {notDone.slice(0, 3).join(', ')}
                          {notDone.length > 3 ? ` +${notDone.length - 3}` : ''} to finish
                        </span>
                      )}
                    </span>
                  )
                })()
              ) : wise ? (
                <span className="flex flex-wrap gap-1">
                  {colours.map((c) => (
                    <span
                      key={c}
                      className={cn('inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px]', colourDone(c) ? 'border-border bg-card text-foreground' : 'border-accent/60 bg-accent/10 text-accent')}
                      title={colourDone(c) ? `${c}: done` : `${c}: still needs something`}
                    >
                      <Dot name={c} />
                      {c}
                    </span>
                  ))}
                </span>
              ) : item ? (
                <span className="block truncate">
                  <span className="font-mono text-foreground">{item.code}</span>
                  {colours.length > 1 ? ` · all ${colours.length} colours` : ''}
                </span>
              ) : (
                <span className="text-accent">Pick the item</span>
              )}
            </div>
            <div className={cn('bom-figure whitespace-nowrap text-sm font-semibold text-foreground md:text-right', isOpen && 'invisible')} aria-hidden={isOpen}>
              {!wise && first.componentItemId && first.qtyPerUnit.trim() === '' ? (
                <span className="text-accent">no qty</span>
              ) : qtys.length === 1 ? (
                `${qtys[0]} ${unit}`
              ) : qtys.length > 1 ? (
                'by colour'
              ) : (
                '—'
              )}
            </div>
            <div className={cn('ml-auto text-right md:ml-0', isOpen && 'invisible')} aria-hidden={isOpen}>
              <span className="bom-figure block whitespace-nowrap text-[15px] font-bold text-foreground">
                {hasCost ? (lo === hi ? formatRupees(lo) : `${formatRupees(lo)}–${formatRupees(hi)}`) : '—'}
              </span>
              <span className="block text-[11px] text-muted-foreground">{wise ? 'by colour' : colours.length > 1 ? 'every colour' : 'a piece'}</span>
            </div>
          </div>
          <div className="relative col-start-3 row-start-1 justify-self-end md:col-start-7" data-bom-menu>
            {!frozen && (
              <>
                {moreButton(`More for ${name}`, menuOpen, () => setMenu(menuOpen ? null : { kind: 'material', key: g }))}
                {menuOpen && (
                  <div role="menu" className={menuList}>
                    {wise
                      ? [
                          menuItem('Make it one item for all colours', () => makeCommon(g)),
                          menuItem('Bulk assign one item…', () => {
                            setPicked((s) => new Set([...s, ...ls.map((l) => l.rowKey)]))
                            openMaterial(g)
                            setMenu(null)
                            flash('Every line ticked. Pick the item in the bar, then Apply.')
                          }),
                          covered < colours.length &&
                            menuItem('Add the missing colours', () => {
                              setMenu(null)
                              void fillGroup(g)
                            }),
                        ]
                      : colours.length > 1 && menuItem('Split by colour', () => void splitGroup(g))}
                    {menuItem('Duplicate material', () => duplicateMaterial(g))}
                    {menuItem('Remove material', () => removeMaterial(g), true)}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        {isOpen && (
          <div className="quiet-cells space-y-3 pb-4 md:pl-10">
            {/* What is left is said on the boxes themselves and in the To finish list: here only that it is done. */}
            {!own.length && (
              <span className="inline-flex rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                {wise ? `✓ ${covered} of ${colours.length} colours` : colours.length > 1 ? '✓ Every colour' : '✓ Complete'}
              </span>
            )}
            {wise ? colourBody(g, ls, name) : commonBody(g, first, name)}
          </div>
        )}
      </div>
    )
  }

  /** Expand or collapse every material, and add one: above the list, and again under it once it is long. */
  const materialButtons = (
    <div className="flex flex-wrap items-center gap-2">
      {groupOrder.length > 1 && (
        <button
          type="button"
          className="btn-secondary h-9 px-3.5 text-sm font-medium"
          onClick={() => setOpenGroups(groupOrder.every((g) => openGroups.has(g)) ? new Set() : new Set(groupOrder))}
        >
          {groupOrder.every((g) => openGroups.has(g)) ? 'Collapse all' : 'Expand all'}
        </button>
      )}
      {!frozen && (
        <button type="button" className="bom-add btn-secondary h-9 border-primary/60 px-3.5 text-sm font-semibold text-primary hover:bg-primary/5" onClick={addMaterial}>
          <Plus size={15} /> Add material
        </button>
      )}
    </div>
  )

  /** A per-colour table's search, shown with many colours: what it is narrowed to, and how many it shows. */
  const findShown = (which: 'cost' | 'price' | 'one', colour: string) => {
    const q = tableFind[which].trim()
    return !q || colourKey(colour).includes(colourKey(q))
  }
  const tableTools = (which: 'cost' | 'price' | 'one', total: number, shown: number, extra?: React.ReactNode) =>
    total > MANY_COLOURS ? (
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <label className="relative">
          <span className="sr-only">Find a colour</span>
          <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            className={cn(field, '!h-8 w-48 !pl-7 !text-xs')}
            placeholder="Find a colour"
            value={tableFind[which]}
            onChange={(e) => setTableFind((f) => ({ ...f, [which]: e.target.value }))}
          />
        </label>
        {extra}
        <span className="ml-auto tabular-nums text-muted-foreground">
          Showing {shown} of {total} colours
        </span>
      </div>
    ) : null
  /** With many colours, a table's rows scroll inside it under a heading that stays put. */
  const tableBox = (total: number) => cn('overflow-x-auto rounded-lg border border-border', total > MANY_COLOURS && 'max-h-[24rem] overflow-y-auto')
  const tableHead = (total: number) =>
    cn('text-[11px] uppercase tracking-wide text-muted-foreground', total > MANY_COLOURS ? 'sticky top-0 z-10 bg-secondary' : 'bg-secondary/60')

  /** Beside the materials: each colour's material for one piece, and the style's range and average. */
  const manyCostColours = perColour.length > MANY_COLOURS
  const listedCostColours = manyCostColours && !allCostColours ? perColour.slice(0, 6) : perColour
  const costPanel = (
    <section className="form-section rounded-2xl border border-border bg-card" aria-label="Material per piece">
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
        <h3 className="text-[15px] font-bold tracking-tight text-foreground">Material per piece</h3>
        <span className="flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-primary">
          <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
          Live
        </span>
      </div>
      <div className="px-4 py-3">
        {perColour.length > 1 ? (
          <>
            <ul className={cn('space-y-2', manyCostColours && allCostColours && 'max-h-[22rem] overflow-y-auto pr-1')}>
              {listedCostColours.map((c) => (
                <li key={c.colour} data-colour-cost={c.colour}>
                  <div className="flex items-center gap-2 text-sm">
                    <Dot name={c.colour} />
                    <span className="min-w-0 flex-1 truncate text-foreground">{c.colour}</span>
                    {c.waiting ? (
                      <span className="text-xs text-accent" title="A line of this colour has no item yet">not costed yet</span>
                    ) : (
                      <span className="bom-figure font-semibold text-foreground">{formatRupees(c.material)}</span>
                    )}
                  </div>
                  {highest > lowest && !c.waiting && (
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary">
                      <div className="h-full rounded-full bg-primary" style={{ width: `${highest > 0 ? Math.max(2, (c.material / highest) * 100) : 0}%` }} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {manyCostColours && (
              <button type="button" className="mt-2 text-xs font-semibold text-primary hover:underline" onClick={() => setAllCostColours((a) => !a)}>
                {allCostColours ? 'Show fewer' : `Show all ${perColour.length} colours`}
              </button>
            )}
            <div className="mt-3 border-t border-border/70 pt-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Style</p>
              <p className="bom-figure text-[22px] font-bold leading-tight text-foreground" data-style-cost>
                {lowest === highest ? formatRupees(lowest) : `${formatRupees(lowest)} – ${formatRupees(highest)}`}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Average {formatRupees(average)} a piece across {costed.length} {costed.length === 1 ? 'colour' : 'colours'}
                {costed.length < perColour.length ? ` (${perColour.length - costed.length} not costed yet)` : ''}. Material only
                {canCost ? '; labour, job work and overheads come on Costing' : ''}.
              </p>
            </div>
          </>
        ) : (
          <>
            <p className="bom-figure text-[22px] font-bold leading-tight text-foreground" data-style-cost>
              {formatRupees(grandTotal)}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {perColour.length === 1 ? `${perColour[0].colour} · material only` : 'Material only'}
              {canCost ? '; labour, job work and overheads come on Costing' : ''}.
            </p>
          </>
        )}
      </div>
    </section>
  )

  /** What is left to do, each a link to its material; the ones that stop the save shaded. */
  const finishPanel = (
    <section className="form-section rounded-2xl border border-border bg-card" aria-label="To finish">
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
        <h3 className="text-[15px] font-bold tracking-tight text-foreground">To finish</h3>
        {issues.length > 0 && <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-semibold text-accent">{issues.length}</span>}
      </div>
      <div className="space-y-1.5 px-4 py-3">
        {issues.length === 0 ? (
          <p className="rounded-lg border border-primary/25 bg-primary/[0.07] px-3 py-2 text-xs font-medium text-primary">✓ Every colour has its materials, quantities and items. Ready to save.</p>
        ) : (
          <>
            {issues.slice(0, 10).map((i, n) => (
              <button
                key={`${i.group}-${n}`}
                type="button"
                onClick={() => goToMaterial(i.group)}
                className={cn(
                  'flex w-full items-start gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors hover:border-primary/50',
                  i.stops ? 'border-accent/50 bg-accent/10 text-foreground' : 'border-border bg-card text-muted-foreground',
                )}
              >
                <AlertTriangle size={13} className="mt-0.5 shrink-0 text-accent" />
                <span>{i.text}</span>
              </button>
            ))}
            {issues.length > 10 && <p className="text-[11px] text-muted-foreground">and {issues.length - 10} more</p>}
            {issues.some((i) => i.stops) && issues.some((i) => !i.stops) && (
              <p className="pt-1 text-[11px] text-muted-foreground">The shaded ones stop the save; the others are worth a check.</p>
            )}
          </>
        )}
      </div>
    </section>
  )

  const materialsStep = (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0 space-y-4">
      <Section icon={Shirt} title="Style and colours">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="form-label" htmlFor="bom-style">
                Style<span className="ml-0.5 text-red-400">*</span>
              </label>
              {/* The style's form over this one: a colour or size added there shows here, the BOM kept as it is. */}
              {style && mayEditStyle && (
                <button
                  type="button"
                  className="text-primary hover:bg-primary/10 -mt-1 mb-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium"
                  onClick={() => setEditingStyle(true)}
                  title={`Open ${style.code} in Masters → Styles without closing this BOM`}
                >
                  <Pencil size={12} /> Edit style
                </button>
              )}
            </div>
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
                routingTouched.current = false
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
                Colours on this BOM
                {styleColours.length > 0 && <span className="ml-0.5 text-red-400">*</span>}
              </span>
              {colourOptions.length > 0 && (
                <span className="text-muted-foreground ml-auto flex items-center gap-1.5 text-xs tabular-nums">
                  {busyGroup === '*' && <Loader2 size={12} className="animate-spin" />}
                  {colours.length} of {colourOptions.length} ticked
                </span>
              )}
            </div>
            {!styleId || colourOptions.length === 0 ? (
              <p className="form-readout text-muted-foreground mt-1.5 min-h-[2.625rem] text-sm">
                {!styleId ? 'Pick a style first' : 'No colours on this style'}
              </p>
            ) : colourOptions.length > MANY_COLOURS ? (
              <BomColourChooser
                options={colourOptions}
                ticked={colours}
                frozen={frozen}
                busy={busyGroup === '*'}
                onApply={(add, drop) => changeColours(add, drop)}
                onOther={Object.fromEntries(colourOptions.flatMap((c) => {
                  const b = otherBom(c)
                  return b ? [[colourKey(c), `v${b.version}`]] : []
                }))}
              />
            ) : (
              /*
               * The style's colours as chips (21 Dec 2026, the owner's style
               * BOM): ticked ones are this BOM's. Ticking one gives every
               * colour-wise material a line for it, its variant found by colour;
               * unticking sets its lines aside until it is ticked again. A
               * draft's colours change on it; an approved BOM's on a new version.
               */
              <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="Colours on this BOM" id="bom-colour">
                {colourOptions.map((c) => {
                  const on = colours.some((x) => colourKey(x) === colourKey(c))
                  const other = otherBom(c)
                  const also = other
                    ? ` ${c} is also on ${bomWords(other)}${on && other.status === 'APPROVED' ? ': approving this BOM moves it off that one.' : '.'}`
                    : ''
                  return (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={on}
                      disabled={frozen || busyGroup === '*'}
                      title={`${on ? `Take ${c} off this BOM.` : `Add ${c} to this BOM.`}${also}`}
                      onClick={() => (on ? dropColour(c) : addColour(c))}
                      className={cn(
                        'bom-chip flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-sm transition-all disabled:opacity-60',
                        on ? 'bom-chip-on border-primary/70 font-semibold text-primary' : 'border-dashed border-border bg-card text-muted-foreground hover:border-primary/50 hover:text-foreground',
                      )}
                    >
                      <Dot name={c} />
                      {c}
                      {/* On another BOM too: its version, so a separate BOM for some colours shows on the chips. */}
                      {other && (
                        <span data-other-bom className="rounded bg-secondary px-1 text-[10px] font-medium text-muted-foreground">
                          v{other.version}
                        </span>
                      )}
                      {on ? (
                        <span className="flex h-4 w-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                          <Check size={10} strokeWidth={3} />
                        </span>
                      ) : (
                        <Plus size={13} />
                      )}
                    </button>
                  )
                })}
              </div>
            )}
            {fieldErrors.color && <p className="mt-1 text-xs text-red-400">{fieldErrors.color}</p>}
            {styleId && colourOptions.length > 0 && (
              <p className="form-help">
                {revising
                  ? 'One BOM for every colour ticked.'
                  : 'One BOM for every colour ticked. Untick one and its lines are set aside, not lost.'}
              </p>
            )}
            {/*
             * A new BOM, not yet saved, has nothing to split from, so "Make a separate BOM" is not offered on it (23 Dec
             * 2026, the owner looked for it there). Said where it is looked for: the two ways colours get a BOM of their own.
             */}
            {!current && !copyFromId && !forSample && styleId && colourOptions.length > 1 && (
              <p className="form-help flex items-start gap-1.5" data-separate-hint>
                <Split size={12} className="mt-0.5 shrink-0" aria-hidden />
                <span>
                  <b className="font-semibold text-foreground">Need a different BOM for some colours?</b> Untick them here, or save this
                  BOM first and then click <b className="font-semibold text-foreground">Make a separate BOM for some colours</b>.
                </span>
              </p>
            )}
            {/* Some of a saved BOM's colours made differently: a BOM of their own, started from this one. */}
            {/* A BOM made before colours were recorded has none ticked, yet is every colour's: the style's colours, then. */}
            {current && onSeparate && !forSample && (colours.length ? colours : styleColours).length > 1 && can('masters', 'create') && (
              <button
                type="button"
                className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
                onClick={() => setSeparating(true)}
              >
                <Split size={13} /> Make a separate BOM for some colours…
              </button>
            )}
            {/* Many set aside at once (Choose colours): one line for them all, not a line each. */}
            {setAsideList.length > 3 && (
              <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground">
                <span title={setAsideList.map((a) => a.colour).join(', ')}>
                  <b className="text-foreground">{setAsideList.length} colours</b> set aside:{' '}
                  {setAsideList.reduce((n, a) => n + a.lines.length + a.joined.length, 0)} lines kept, not saved.
                </span>
                {!frozen && (
                  <button type="button" className="font-semibold text-primary hover:underline" onClick={() => changeColours(setAsideList.map((a) => a.colour), [])}>
                    Tick them all again to restore
                  </button>
                )}
              </p>
            )}
            {setAsideList.length <= 3 &&
              setAsideList.map((a) => (
                <p key={a.colour} className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground">
                  <Dot name={a.colour} />
                  <span>
                    <b className="text-foreground">{a.colour}</b> set aside: {a.lines.length + a.joined.length} line{a.lines.length + a.joined.length === 1 ? '' : 's'} kept, not saved.
                  </span>
                  {!frozen && (
                    <button type="button" className="font-semibold text-primary hover:underline" onClick={() => addColour(a.colour)}>
                      Tick {a.colour} again to restore
                    </button>
                  )}
                </p>
              ))}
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
            {/*
             * What base size does, said where it is picked (23 Dec 2026, the owner asked its logic): the quantities
             * are measured on it and the cost worked out at it; a size that uses more or less gets its own quantity,
             * and one left blank uses the base size's. Nothing about it changed, only the words.
             */}
            <p className="form-help" data-base-size-help>
              {!styleId
                ? 'The size the quantities below are measured on.'
                : styleSizes.length === 0
                  ? 'This style has no size run, so every size uses the same quantity.'
                  : !baseSizeId
                    ? 'Every size uses the same quantity. Pick the size the quantities are measured on (often a middle size) to give a bigger or smaller size its own.'
                    : styleSizes.length === 1
                      ? `The quantities below are for size ${styleSizes.find((z) => z.id === baseSizeId)?.code ?? ''}, the style's only size.`
                      : `The quantities below are for size ${styleSizes.find((z) => z.id === baseSizeId)?.code ?? ''}, and the cost is worked out at it. Give another size its own with By size under a material (Quantities by size in a colour line's ⋯ menu); a size left blank uses size ${styleSizes.find((z) => z.id === baseSizeId)?.code ?? ''}'s.`}
            </p>
          </div>
          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="form-label" htmlFor="bom-routing">
                Routing <span className="font-normal text-muted-foreground">(optional)</span>
              </label>
              <div className="mb-1 flex items-center gap-3">
                {!frozen && styleId && !forSample && pickedRouting && (pickedOwn ? can('masters', 'edit') : can('masters', 'create')) && (
                  <button
                    type="button"
                    className="text-primary inline-flex items-center gap-1 text-xs font-medium hover:underline disabled:opacity-60"
                    disabled={openingRouting}
                    title={
                      pickedOwn
                        ? `Change ${pickedRouting.code}'s steps, without leaving this BOM`
                        : `${pickedRouting.code} is shared with other styles: make a copy for this style to change, without leaving this BOM`
                    }
                    onClick={() => void openPickedRouting()}
                  >
                    {openingRouting ? <Loader2 size={12} className="animate-spin" /> : pickedOwn ? <Pencil size={12} /> : <Copy size={12} />}
                    {pickedOwn ? 'Edit routing' : 'Customise for this style'}
                  </button>
                )}
                {!frozen && styleId && !forSample && can('masters', 'create') && (
                  <button type="button" className="text-primary inline-flex items-center gap-1 text-xs font-medium hover:underline" onClick={() => setMakingRouting(true)}>
                    <Plus size={12} /> New routing
                  </button>
                )}
              </div>
            </div>
            <SmartSelect
              id="bom-routing"
              className={field}
              value={routingId}
              disabled={frozen || !styleId}
              onChange={(e) => {
                routingTouched.current = true
                setRoutingId(e.target.value)
              }}
            >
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
            <p className="form-help">
              {routingId && routingId === follows?.id
                ? follows.applies === 'STYLE'
                  ? "The style's own routing, filled in from the style."
                  : `Filled in from the style: it follows ${styleRoutings.find((r) => r.id === routingId)?.code ?? 'this routing'}, ${FOLLOWS_WORDS[follows.applies]}.`
                : 'The order of work for this style.'}
            </p>
          </div>
        </div>

        {isEdit && (
          <p className="mt-3 text-xs text-muted-foreground">
            The style is fixed once a BOM is made; copy it to use it for another style.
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
        title={filledLines > 0 ? `Materials (${filledLines})` : 'Materials'}
        actions={materialButtons}
      >
        {hint(
          <>
<b className="text-foreground">All colours</b>: one item for every colour · <b className="text-foreground">By colour</b>: each colour its own item
          </>,
        )}
        {/* Each material straight in the panel, a line between them: no box round them (owner, 22 Dec 2026). */}
        <div className="border-t border-border/70">{groupOrder.map(materialBlock)}</div>
        {/* At the foot too (owner, 21 Dec 2026): nobody scrolls back up to add the next material. */}
        {groupOrder.length > 1 && <div className="mt-2.5 flex justify-end">{materialButtons}</div>}
      </Section>

      <Section icon={FileText} title="Notes">
        <textarea
          id="bom-notes"
          aria-label="Notes"
          rows={3}
          className={field}
          placeholder="Anything the cutting floor or the store should know about this BOM"
          value={notes}
          disabled={frozen}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Section>
      </div>
      {/* Beside the materials on a wide screen, under them on a narrow one. */}
      <aside className="space-y-4 xl:sticky xl:top-0" aria-label="Material cost and what is left to do">
        {costPanel}
        {finishPanel}
      </aside>
    </div>
  )

  /** The style's routings again after one is made or changed over the BOM; a new one (made, copied, or a new version) is picked. */
  const reloadRoutings = () => {
    const before = new Set(styleRoutings.map((r) => r.id))
    void api
      .get<StyleRoutings>(`/masters/routings?forStyle=${styleId}&active=true`)
      .then((r) => {
        setStyleRoutings(r.data)
        setFollows(r.follows ?? null)
        const made = r.data.find((x) => !before.has(x.id))
        if (made) {
          routingTouched.current = true
          setRoutingId(made.id)
        }
      })
      .catch(() => setRoutingReload((n) => n + 1))
  }
  const openPickedRouting = async () => {
    if (!pickedRouting) return
    setOpeningRouting(true)
    try {
      const res = await api.get<{ data: Routing }>(`/masters/routings/${pickedRouting.id}`)
      setRoutingOpen(pickedOwn ? { record: res.data, preset: null } : { record: null, preset: { styleId, from: res.data } })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `${pickedRouting.code} could not be opened.`)
    } finally {
      setOpeningRouting(false)
    }
  }

  // A new routing for this style, made over the BOM; saved, it is picked here. The picked one, edited or customised, too.
  const routingWindow = (
    <>
      {makingRouting && (
        <RoutingFormDialog
          open
          layer="z-[60]"
          preset={{ styleId }}
          onClose={() => setMakingRouting(false)}
          onSaved={() => {
            setMakingRouting(false)
            reloadRoutings()
          }}
        />
      )}
      {routingOpen && (
        <RoutingFormDialog
          open
          layer="z-[60]"
          record={routingOpen.record}
          preset={routingOpen.preset}
          onClose={() => setRoutingOpen(null)}
          onSaved={(message) => {
            setRoutingOpen(null)
            flash(message)
            reloadRoutings()
          }}
        />
      )}
    </>
  )

  // ── Step 2: costing ────────────────────────────────────────

  const costTable = (kind: EditCostRow['kind']) => {
    const rows = kind === 'LABOUR' ? labourRows : kind === 'JOB_WORK' ? jobWorkRows : overheadRows
    const label = kind === 'LABOUR' ? 'labour row' : kind === 'JOB_WORK' ? 'job work row' : 'overhead'
    // Labour and job work: a process, its department and rupees for one piece. An overhead: a name, how it is charged, and its cost.
    const perPiece = kind !== 'OVERHEAD'
    const columns = perPiece ? 4 : 5

    return (
      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="sheet-table w-full min-w-[720px] table-fixed text-sm">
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
          <tbody data-grid data-grid-arrows>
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
              <tr key={row.rowKey} className="border-b border-border/50" data-grid-row>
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
                    (() => {
                      // A name saved before the list (or switched off since) still shows, marked, so the row reads as it was saved.
                      const listed = overheadNames.find((n) => n.toLowerCase() === row.name.trim().toLowerCase())
                      return (
                        <SmartSelect
                          className={field}
                          value={listed ?? row.name}
                          disabled={frozen}
                          autoFocus={row.rowKey === addedKey}
                          aria-label="Overhead name"
                          createNoun="overhead"
                          onCreate={!frozen && can('masters', 'create') ? (typed) => setAddingOverhead({ rowKey: row.rowKey, typed }) : undefined}
                          onChange={(e) => setCostRow(row.rowKey, { name: e.target.value })}
                        >
                          <option value="">Pick the overhead…</option>
                          {row.name.trim() && !listed && <option value={row.name}>{row.name} (not in Dropdown Lists)</option>}
                          {overheadNames.map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                        </SmartSelect>
                      )
                    })()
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
                      <span className="bom-figure whitespace-nowrap text-sm font-semibold text-foreground">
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
                <td className="bom-figure whitespace-nowrap py-3 pl-2 pr-5 text-right text-base font-bold text-primary">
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

  /** The route a Complete outsource is read against: the BOM's own, else the one picked to fill from. */
  const outsourceRoute = routings.find((r) => r.id === (routingId || routingPick))
  const outsourceCover = outsourceRoute?.steps?.length
    ? completeOutsourceCover(
        outsourceRoute.steps.map((st) => ({ ...st, kind: st.operation?.kind ?? null, name: st.operation?.name ?? 'Stage' })),
      )
    : null
  const completeRow = jobWorkRows.find((r) => r.completeOutsource)

  /**
   * Complete outsource (30 Dec 2026, the owner): one row for the whole garment, one job worker and one rate for a
   * piece, in place of the process rows — asked first, since it replaces them.
   */
  const makeCompleteOutsource = () => {
    const others = jobWorkRows.filter((r) => !r.completeOutsource)
    if (
      others.length > 0 &&
      !confirm(
        `Complete outsource covers every process. Replace the ${others.length} job work row${others.length === 1 ? '' : 's'} with one Complete outsource row?`,
      )
    )
      return
    // One job worker for the whole: kept when the rows all named the same one.
    const workers = [...new Set(others.map((r) => r.supplierId).filter(Boolean))]
    const kept = workers.length === 1 ? others.find((r) => r.supplierId === workers[0]) : undefined
    const row: EditCostRow = {
      ...emptyCostRow('JOB_WORK'),
      name: COMPLETE_OUTSOURCE,
      completeOutsource: true,
      supplierId: kept?.supplierId ?? '',
      supplierName: kept?.supplierName,
    }
    setAddedKey(row.rowKey)
    setCostRows((rows) => {
      const rest = rows.filter((r) => r.kind !== 'JOB_WORK')
      const firstOverhead = rest.findIndex((r) => r.kind === 'OVERHEAD')
      return firstOverhead >= 0 ? [...rest.slice(0, firstOverhead), row, ...rest.slice(firstOverhead)] : [...rest, row]
    })
  }

  const jobWorkActions =
    !frozen && !completeRow ? (
      <div className="flex flex-wrap items-center gap-2">
        {outsourceCover && !outsourceCover.finalQc && <span className="text-xs font-medium text-accent">This route has no Final QC stage</span>}
        <button
          type="button"
          className="btn-secondary"
          title="One row for every production stage: one job worker, one rate for a piece. Final QC and Packing stay with us."
          onClick={makeCompleteOutsource}
        >
          Complete outsource
        </button>
      </div>
    ) : undefined

  /**
   * Job Work rows (30 Dec 2026, the owner): a process from Masters → Processes, a job worker who does job work for us
   * — those whose rate card has the process first, all of them on asking or when none has — and the rate for one
   * piece, which starts empty: "Use rate card" puts in the card's rate. A row typed before, with only a name, still
   * shows as it was saved.
   */
  const jobWorkTable = () => (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <table className="sheet-table w-full min-w-[760px] table-fixed text-sm">
        <colgroup>
          <col />
          <col className="w-72" />
          <col className="w-40" />
          <col className="w-28" />
        </colgroup>
        <thead className="bg-secondary/60">
          <tr className="border-b border-border">
            <th className={cn(th, 'pl-3 text-left')}>Process</th>
            <th className={cn(th, 'text-left')}>Job worker</th>
            <th className={cn(th, 'text-right')}>Rate / pc</th>
            <th className={cn(th, 'pr-3 text-center')}>Actions</th>
          </tr>
        </thead>
        <tbody data-grid data-grid-arrows>
          {jobWorkRows.length === 0 && (
            <tr>
              <td colSpan={4} className="px-3 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-muted-foreground">
                    {frozen
                      ? 'No job work was entered before this BOM was approved.'
                      : 'No job work yet. Add each process sent to a job worker, at its rate for one piece — or use Complete outsource.'}
                  </p>
                  {!frozen && (
                    <button type="button" className="btn-secondary" onClick={() => addCostRow('JOB_WORK')}>
                      <Plus size={15} />
                      Add job work
                    </button>
                  )}
                </div>
              </td>
            </tr>
          )}
          {jobWorkRows.map((row) => {
            const op = row.operationId
              ? processes.find((o) => o.id === row.operationId)
              : processes.find((o) => o.name.toLowerCase() === row.name.trim().toLowerCase())
            const doers = new Set(workerProcesses.filter((w) => op && w.operationId === op.id).map((w) => w.jobWorkerId))
            const narrowed = !row.completeOutsource && doers.size > 0 && !allWorkersFor.has(row.rowKey)
            const offered = narrowed ? jobWorkers.filter((w) => doers.has(w.id)) : jobWorkers
            // The saved job worker stays shown, even when no longer in the list.
            const saved =
              row.supplierId && !offered.some((w) => w.id === row.supplierId)
                ? { id: row.supplierId, name: jobWorkers.find((w) => w.id === row.supplierId)?.name ?? row.supplierName ?? 'The saved job worker' }
                : null
            const card = op && row.supplierId ? workerProcesses.find((w) => w.operationId === op.id && w.jobWorkerId === row.supplierId) : undefined
            const cardRate =
              card?.rate != null && (card.basis === 'PER_PIECE' || card.basis === 'PER_DOZEN')
                ? round(card.basis === 'PER_DOZEN' ? card.rate / 12 : card.rate, 2)
                : null
            const what = row.completeOutsource ? COMPLETE_OUTSOURCE : row.name || 'this job work'
            return (
              <tr key={row.rowKey} className="border-b border-border/50 align-top" data-grid-row>
                <td className="py-2 pl-3 pr-2">
                  {row.completeOutsource ? (
                    <div className={cn(readout, 'justify-start')}>
                      <span className="text-sm font-semibold text-foreground">{COMPLETE_OUTSOURCE}</span>
                    </div>
                  ) : (
                    <SmartSelect
                      className={field}
                      value={op?.id ?? (row.name.trim() ? '__typed' : '')}
                      disabled={frozen}
                      autoFocus={row.rowKey === addedKey}
                      aria-label="Job work process"
                      createNoun="process"
                      onCreate={!frozen && can('masters', 'create') ? (typed) => setAddingProcess({ rowKey: row.rowKey, typed }) : undefined}
                      onChange={(e) => {
                        const o = processes.find((x) => x.id === e.target.value)
                        if (o) setCostRow(row.rowKey, { operationId: o.id, name: o.name, departmentId: o.departmentId ?? '' })
                      }}
                    >
                      <option value="">Pick the process…</option>
                      {!op && row.name.trim() && (
                        <option value="__typed">{row.name} ({row.operationId ? 'switched off in Routing Masters' : 'not in Routing Masters'})</option>
                      )}
                      {processes.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                    </SmartSelect>
                  )}
                </td>
                <td className="px-2 py-2">
                  <SmartSelect
                    className={field}
                    value={row.supplierId}
                    disabled={frozen}
                    autoFocus={row.completeOutsource && row.rowKey === addedKey}
                    aria-label={`Job worker for ${what}`}
                    createNoun="job worker"
                    onCreate={!frozen && can('masters', 'create') ? (typed) => setAddingWorker({ rowKey: row.rowKey, typed }) : undefined}
                    onChange={(e) => {
                      if (e.target.value === '__all') setAllWorkersFor((keys) => new Set(keys).add(row.rowKey))
                      else setCostRow(row.rowKey, { supplierId: e.target.value, supplierName: undefined })
                    }}
                  >
                    <option value="">Not chosen yet</option>
                    {saved && <option value={saved.id}>{saved.name}</option>}
                    {offered.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                    {narrowed && <option value="__all">Show all job workers…</option>}
                  </SmartSelect>
                  {!frozen && jobWorkers.length === 0 ? (
                    <p className="mt-0.5 text-[11px] leading-4 text-accent">
                      No supplier is marked Job worker yet.{' '}
                      {can('masters', 'create') ? (
                        <button type="button" className="font-medium text-primary hover:underline" onClick={() => setAddingWorker({ rowKey: row.rowKey, typed: '' })}>
                          Add a job worker
                        </button>
                      ) : (
                        'Tick Job worker on a supplier in Masters → Suppliers.'
                      )}
                    </p>
                  ) : (
                    !frozen &&
                    !row.completeOutsource &&
                    op &&
                    doers.size === 0 && (
                      <p className="mt-0.5 text-[11px] leading-4 text-accent">No rate card names a job worker for {op.name}: all job workers shown.</p>
                    )
                  )}
                </td>
                <td className="px-2 py-2">
                  <div className="relative">
                    <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">₹</span>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      inputMode="decimal"
                      className={cn(field, 'pl-7 text-right tabular-nums')}
                      value={row.value}
                      disabled={frozen}
                      aria-label={`${what} rate for one piece`}
                      onChange={(e) => setCostRow(row.rowKey, { value: e.target.value })}
                    />
                  </div>
                  {!frozen && cardRate !== null && Number(row.value) !== cardRate && (
                    <div className="mt-0.5 text-right text-[11px] leading-4">
                      <button
                        type="button"
                        className="font-medium text-primary hover:underline"
                        title={card?.basis === 'PER_DOZEN' ? `The rate card says ${formatRupees(card.rate ?? 0)} a dozen` : 'The rate on the job worker’s rate card'}
                        onClick={() => setCostRow(row.rowKey, { value: String(cardRate) })}
                      >
                        Use rate card {formatRupees(cardRate)}
                      </button>
                    </div>
                  )}
                </td>
                <td className="py-2 pl-2 pr-3">
                  {rowButtons(row.completeOutsource ? null : () => addCostRow('JOB_WORK', row.rowKey), () => removeCostRow(row.rowKey), 'job work row')}
                </td>
              </tr>
            )
          })}
        </tbody>
        {jobWorkRows.length > 0 && (
          <tfoot>
            <tr className="bg-primary/5">
              <td colSpan={2} className="py-3 pl-3 pr-2 text-right text-sm font-medium text-primary">
                Job work per piece
              </td>
              <td className="bom-figure whitespace-nowrap py-3 pl-2 pr-5 text-right text-base font-bold text-primary">{formatRupees(jobWorkCost)}</td>
              <td />
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )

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

      <Section icon={Truck} title="Job Work" actions={jobWorkActions}>
        {hint(
          'Processes sent to a job worker — kaj button, embroidery, washing — each at the job worker’s rate for one piece. Or Complete outsource: every production stage goes out; our Final QC and Packing stay with us.',
        )}
        {jobWorkTable()}
        {completeRow && (
          <div className="mt-2 space-y-0.5 rounded-lg border border-border bg-secondary/30 px-3 py-2 text-xs text-muted-foreground" data-outsource-cover>
            {outsourceCover ? (
              <>
                <p>
                  <span className="font-semibold text-foreground">Goes out:</span>{' '}
                  {outsourceCover.outside.map((st) => st.name).join(', ') || 'no production stage on this route'}
                </p>
                <p>
                  <span className="font-semibold text-foreground">Stays with us:</span> {outsourceCover.ours.map((st) => st.name).join(', ') || '—'}
                </p>
                {!outsourceCover.finalQc && (
                  <p className="font-medium text-accent">This route has no Final QC stage. Add one after the last production stage, so the garments are checked at our unit before Packing.</p>
                )}
              </>
            ) : (
              <p>Pick the BOM&rsquo;s route on the first step to see which stages go out. Final QC and Packing stay with us.</p>
            )}
          </div>
        )}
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
          {tableTools('cost', colourMaterial.length, colourMaterial.filter((c) => findShown('cost', c.colour)).length)}
          <div className={tableBox(colourMaterial.length)}>
            <table className="sheet-table w-full text-sm tabular-nums">
              <thead className={tableHead(colourMaterial.length)}>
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
                {colourMaterial.filter((c) => findShown('cost', c.colour)).map((c) => {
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

  /** A colour-wise BOM's own cost per colour (21 Dec 2026): what each colour is priced against. */
  const pricedColours = current?.colourCosts ?? []
  const pricesByColour = pricedColours.length > 0
  const setColourPriceOf = (colour: string, patch: Partial<{ margin: string; price: string; source: 'margin' | 'price' }>) =>
    setColourPrice((all) => {
      const was = all[colourKey(colour)] ?? { margin: '', price: '', source: 'margin' as const }
      return { ...all, [colourKey(colour)]: { ...was, ...patch } }
    })
  /** A colour's margin typed: its price worked out from its own cost; a price typed: its margin worked back. */
  const typeColourMargin = (colour: string, c: number, value: string) => {
    const m = Number(value)
    setColourPriceOf(colour, { margin: value, source: 'margin', ...(value.trim() !== '' && m >= 0 && m < 100 && c > 0 ? { price: String(priceFromMargin(c, m)) } : {}) })
  }
  const typeColourPrice = (colour: string, c: number, value: string) => {
    const p = Number(value)
    setColourPriceOf(colour, { price: value, source: 'price', ...(value.trim() !== '' && p > 0 && c > 0 ? { margin: String(marginFromPrice(c, p)) } : {}) })
  }
  const colourPrices = pricedColours.map((c) => Number(colourPrice[colourKey(c.colour)]?.price)).filter((p) => p > 0)

  /** One price for every colour, or a price for each: offered only on a BOM whose materials differ by colour. */
  const priceModeSwitch = pricesByColour ? (
    <div role="group" aria-label="How this BOM is priced" className="inline-flex rounded-lg border border-border bg-secondary/60 p-0.5">
      {(['one', 'colour'] as const).map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={priceMode === m}
          onClick={() => {
            setError(null)
            setPriceMode(m)
          }}
          className={cn(
            'rounded-md px-3 py-1.5 text-xs transition-colors',
            priceMode === m ? 'bg-card font-semibold text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {m === 'one' ? 'One price for all colours' : 'Price by colour'}
        </button>
      ))}
    </div>
  ) : undefined

  /** Price by colour: each colour's cost, its own margin and price, and its profit. */
  const priceShown = pricedColours.filter((c) => findShown('price', c.colour))
  const colourPriceTable = (
    <>
    {tableTools(
      'price',
      pricedColours.length,
      priceShown.length,
      // Sixty colours priced one by one is sixty margins typed: one margin for every colour shown, each priced on its own cost.
      <span className="flex items-center gap-1.5">
        <span className="text-muted-foreground">Margin for the colours shown:</span>
        <span className="relative w-20">
          <StepInput
            decimals
            className={cn(field, '!h-8 pr-6 text-right !text-xs tabular-nums')}
            value={bulkMargin}
            placeholder="e.g. 20"
            aria-label="Margin for every colour shown"
            onValueChange={setBulkMargin}
          />
          <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-xs text-muted-foreground">%</span>
        </span>
        <button
          type="button"
          className="btn-secondary !h-8 !px-3 text-xs"
          disabled={bulkMargin.trim() === '' || !(Number(bulkMargin) >= 0 && Number(bulkMargin) < 100) || priceShown.length === 0}
          onClick={() => {
            for (const c of priceShown) typeColourMargin(c.colour, Number(c.costPerPiece ?? 0), bulkMargin)
            flash(`${bulkMargin}% margin given to ${priceShown.length} ${priceShown.length === 1 ? 'colour' : 'colours'}, each priced on its own cost.`)
          }}
        >
          Apply
        </button>
      </span>,
    )}
    <div className={tableBox(pricedColours.length)}>
      <table className="sheet-table w-full min-w-[680px] text-sm tabular-nums">
        <thead className={tableHead(pricedColours.length)}>
          <tr>
            <th className="px-3 py-2 text-left font-semibold">Colour</th>
            <th className="px-3 py-2 text-right font-semibold">Cost per piece</th>
            <th className="px-3 py-2 text-right font-semibold">Margin</th>
            <th className="px-3 py-2 text-right font-semibold">Selling price</th>
            <th className="px-3 py-2 text-right font-semibold">Profit per piece</th>
          </tr>
        </thead>
        <tbody data-grid data-grid-arrows data-grid-end="next">
          {priceShown.map((c) => {
            const each = Number(c.costPerPiece ?? 0)
            const p = colourPrice[colourKey(c.colour)] ?? { margin: '', price: '', source: 'margin' as const }
            const sells = Number(p.price)
            const gain = sells > 0 ? round(sells - each, 2) : null
            return (
              <tr key={c.colour} className="border-t border-border" data-colour-price={c.colour} data-grid-row>
                <td className="px-3 py-2">
                  <span className="flex items-center gap-1.5 font-medium text-foreground">
                    <Dot name={c.colour} /> {c.colour}
                  </span>
                </td>
                <td className="px-3 py-2 text-right">{formatRupees(each)}</td>
                <td className="px-3 py-2">
                  <div className="relative ml-auto w-28">
                    <StepInput
                      decimals
                      className={cn(field, 'pr-8 text-right tabular-nums')}
                      value={p.margin}
                      placeholder="e.g. 20"
                      aria-label={`${c.colour} margin`}
                      onValueChange={(v) => typeColourMargin(c.colour, each, v)}
                    />
                    <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">%</span>
                  </div>
                </td>
                <td className="px-3 py-2">
                  <div className="relative ml-auto w-32">
                    <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">₹</span>
                    <StepInput
                      decimals
                      className={cn(field, 'pl-7 text-right font-semibold tabular-nums')}
                      value={p.price}
                      aria-label={`${c.colour} selling price`}
                      onValueChange={(v) => typeColourPrice(c.colour, each, v)}
                    />
                  </div>
                </td>
                <td className={cn('bom-figure px-3 py-2 text-right font-semibold', gain !== null && gain < 0 ? 'text-red-400' : 'text-primary')}>
                  {gain !== null ? formatRupees(gain) : '—'}
                  {sells > 0 && gstRate !== null && (
                    <span className="block font-sans text-[11px] font-normal text-muted-foreground">
                      {formatRupees(round(sells * (1 + gstRate / 100), 2))} with {gstRate}% GST
                    </span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
    </>
  )

  /** One price on a colour-wise BOM: what each colour makes at it, its cost being its own. */
  const oneShown = pricedColours.filter((c) => findShown('one', c.colour))
  const onePriceByColour = (
    <>
    {tableTools('one', pricedColours.length, oneShown.length)}
    <div className={tableBox(pricedColours.length)}>
      <table className="sheet-table w-full min-w-[560px] text-sm tabular-nums">
        <thead className={tableHead(pricedColours.length)}>
          <tr>
            <th className="px-3 py-2 text-left font-semibold">Colour</th>
            <th className="px-3 py-2 text-right font-semibold">Cost per piece</th>
            <th className="px-3 py-2 text-right font-semibold">Profit at {formatRupees(priceNum)}</th>
            <th className="px-3 py-2 text-right font-semibold">Margin</th>
          </tr>
        </thead>
        <tbody>
          {oneShown.map((c) => {
            const each = Number(c.costPerPiece ?? 0)
            const gain = round(priceNum - each, 2)
            return (
              <tr key={c.colour} className="border-t border-border">
                <td className="px-3 py-2">
                  <span className="flex items-center gap-1.5 font-medium text-foreground">
                    <Dot name={c.colour} /> {c.colour}
                  </span>
                </td>
                <td className="px-3 py-2 text-right">{formatRupees(each)}</td>
                <td className={cn('bom-figure px-3 py-2 text-right font-semibold', gain < 0 ? 'text-red-400' : 'text-primary')}>{formatRupees(gain)}</td>
                <td className="px-3 py-2 text-right text-muted-foreground">{priceNum > 0 ? `${marginFromPrice(each, priceNum)}%` : '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
    </>
  )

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
          {hint(
            pricesByColour
              ? `As saved on the costing step, for ${pricedColours[0]?.colour ?? colours[0]}, the BOM's first colour. Each colour's own cost is in the table below.`
              : 'As saved on the costing step.',
          )}
          {buildUp(
            Number(current?.totalCost ?? 0),
            Number(current?.labourCost ?? 0),
            Number(current?.jobWorkCost ?? 0),
            Number(current?.overheadCost ?? 0),
            cost,
          )}
        </Section>

        <Section icon={IndianRupee} title="Selling price" actions={priceModeSwitch}>
          {hint(
            'Type a margin and the price is worked out, or type the price and the margin is worked back. The margin is a share of the selling price — at 20%, the price is the cost ÷ 0.80. Prices are before GST, rounded up to the rupee.',
          )}

          {pricesByColour && priceMode === 'colour' ? (
            colourPriceTable
          ) : (
            <>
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
                  'bom-figure text-lg font-bold',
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
          {/* One price on a colour-wise BOM: what each colour makes at it. */}
          {pricesByColour && hasPrice && onePriceByColour}
            </>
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

  // Step 1 of a colour-wise BOM says the style's range across its colours (the owner, 21 Dec 2026).
  const footerFigure: { label: string; amount: number | null; text?: string } =
    step === 1
      ? byColour && lowest !== highest
        ? { label: 'Material per piece', amount: grandTotal, text: `${formatRupees(lowest)} – ${formatRupees(highest)}` }
        : { label: 'Material per piece', amount: grandTotal }
      : step === 2
        ? { label: 'Cost per piece', amount: liveCost }
        : pricesByColour && priceMode === 'colour' && colourPrices.length
          ? {
              label: 'Selling price by colour',
              amount: colourPrices[0],
              text: Math.min(...colourPrices) === Math.max(...colourPrices) ? formatRupees(colourPrices[0]) : `${formatRupees(Math.min(...colourPrices))} – ${formatRupees(Math.max(...colourPrices))}`,
            }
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
      className="btn-primary !h-12 !px-7 !text-base shadow-lg shadow-primary/25"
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

  /** What step 1 still lacks, said in the footer: the list itself is beside the materials. */
  const stillNeeds = step === 1 && !frozen && issues.length > 0 ? `${issues.length} to finish · see the To finish list` : ''

  return (
    // The form frame every data-entry form sits in: it stops at the sidebar, so
    // the menu stays usable, and opened over a quotation it sits above it.
    <FormFrame
      icon={Box}
      title={title}
      subtitle={
        <>
          {/* What it is, at a glance (owner, 22 Dec 2026): status, the style, its colours, the version. */}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {statusBadge && <span className={statusBadge.cls}>{statusBadge.label}</span>}
            {style ? (
              <>
                <span className="font-semibold text-foreground">{style.code}</span>
                {style.name && <span className="text-muted-foreground">{style.name}</span>}
                <span aria-hidden="true" className="text-border">|</span>
                <span>
                  {colours.length} {colours.length === 1 ? 'colour' : 'colours'}
                </span>
                {current && (
                  <span className="bom-figure rounded-md border border-border bg-card px-1.5 py-0.5 text-[11px] font-semibold text-foreground">v{current.version}</span>
                )}
              </>
            ) : (
              summary || 'Pick a style and colour, then list what goes into one piece.'
            )}
          </span>
        </>
      }
      // Beside the sidebar, about 2 cm in from each side (22 Dec 2026, the owner: "so it will look elegant"); a phone keeps the full width.
      width="sm:max-w-[calc(100%-9.5rem)]"
      // The purchase windows' look, the save at the foot only (owner, 22 Dec 2026), with a finer finish of its own
      // (23 Dec 2026, the owner: "sharper, more premium"; .bom-sheet in globals.css — the layout as it was).
      sheet
      className="bom-sheet"
      primaryInHeader={false}
      primary={primaryButton}
      error={error}
      busy={saving}
      onClose={onClose}
      footerNote={stillNeeds ? <span className="text-accent xl:hidden">{stillNeeds}</span> : undefined}
      footer={
        <>
          <div className={cn('mr-2 text-right', step === 1 && 'xl:hidden')}>
            <p className="text-xs text-muted-foreground">{footerFigure.label}</p>
            <p className="bom-figure text-sm font-bold text-foreground">{footerFigure.text ?? (footerFigure.amount !== null ? formatRupees(footerFigure.amount) : '—')}</p>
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
      {/* Where the person is, and a way to any step: one behind as Back, one ahead saving each step on the way (22 Dec 2026). */}
      {canCost && (
        <ol className="grid grid-cols-3 gap-1.5" aria-label="Steps">
          {STEPS.map((s) => {
            const done = step > s.id
            const active = step === s.id
            return (
              <li key={s.id} className="flex">
                <button
                  type="button"
                  aria-current={active ? 'step' : undefined}
                  disabled={saving}
                  onClick={() => goToStep(s.id)}
                  title={active ? undefined : s.id < step ? `Back to ${s.label}` : `Save and go to ${s.label}`}
                  className={cn(
                    'bom-step flex w-full items-center gap-2.5 rounded-xl border bg-card px-3 py-2 text-left transition-all disabled:cursor-wait',
                    active ? 'bom-step-on border-primary ring-1 ring-primary' : 'border-border hover:border-primary/60 hover:bg-primary/5',
                  )}
                >
                <span
                  className={cn(
                    'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                    done || active ? 'bg-primary text-primary-foreground' : 'border border-border bg-secondary text-muted-foreground',
                    active && 'bom-step-dot',
                  )}
                >
                  {done ? <Check size={14} /> : s.id}
                </span>
                <span className="min-w-0">
                  <span className={cn('block truncate text-sm font-semibold tracking-tight', active ? 'text-primary' : 'text-foreground')}>{s.label}</span>
                  <span className="block truncate text-xs text-muted-foreground">{s.hint}</span>
                </span>
                </button>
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
            <b>Approved and in use.</b> A change here is saved as a new draft version; v{current?.version} stays in use, and orders already
            made keep it, until the new one is approved.{canCost ? ' Only the price is changed on this version.' : ''}
          </p>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-3 rounded-lg border border-accent/40 bg-accent/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-accent" />
          <p className="text-sm text-foreground">{notice}</p>
        </div>
      )}

      {/* A separate BOM for some colours: what it is, and when orders start using it. */}
      {step === 1 && !current && copyFromId && (
        <div className="flex items-start gap-2.5 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5 text-sm" data-separate-note>
          <Info size={15} className="mt-0.5 shrink-0 text-primary" />
          <p className="text-foreground">
            A separate BOM for <b>{colours.join(', ') || 'the colours picked'}</b>
            {copyFromVersion ? `, copied from v${copyFromVersion}` : ''}. It is saved as a draft: orders keep using
            {copyFromVersion ? ` v${copyFromVersion}` : ' the BOM they have'} for these colours until you approve it, and approving it moves
            them off that one.
          </p>
        </div>
      )}
      {step === 1 && !current && <BomReusePanel key={copyVersion} ref={reuseRef} styleId={styleId} color={color} colours={colours} source={copySource} disabled={saving} onCopy={loadSource}
        openOn={copyFromId ?? null}
        planCopy={planCopy} target={{ styleCode: style?.code ?? null, garment: style?.category ?? null, colours }} onUseExisting={onUseExisting}
        itemLabels={Object.fromEntries(items.map(i => [i.id, { name: i.name, shade: itemShade(i), unit: i.uom?.symbol, category: [i.category?.parent?.name, i.category?.name].filter(Boolean).join(' / ') }]))}
        processLabels={Object.fromEntries(departments.map(d => [d.id, d.name]))}
        lines={lines.filter(l => l.componentItemId).map(l => ({ componentItemId: l.componentItemId, departmentId: l.departmentId || null,
          component: l.carried.component, qtyPerUnit: Number(l.qtyPerUnit) || 0, wastagePercent: l.carried.wastagePercent,
          unitCost: l.unitCost.trim() !== '' ? Number(l.unitCost) : null, sizes: l.carried.sizes }))} />}
      {step === 1 && materialsStep}
      {step === 2 && costingStep}
      {step === 3 && pricingStep}

      {savedDraft && !reviewing && (
        <FormFrame
          icon={CheckCircle2}
          title="Saved as a draft"
          subtitle={`${savedDraft.style?.code ?? style?.code ?? ''} · v${savedDraft.version}`}
          width="max-w-xl"
          sheet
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
          {/* What was saved, then what it means and what comes next (22 Dec 2026, the owner: structured). */}
          <section className="form-section rounded-2xl border border-border bg-card">
            <dl className="divide-y divide-border/70 text-sm">
              {(
                [
                  ['Style', [savedDraft.style?.code ?? style?.code, savedDraft.style?.name ?? style?.name].filter(Boolean).join(' · ')],
                  ['Colours', [...new Set([savedDraft.color ?? '', ...(savedDraft.colors ?? [])].map((c) => c.trim()).filter(Boolean))].join(', ') || '—'],
                  ['Version', `v${savedDraft.version}`],
                ] as Array<[string, string]>
              ).map(([k, v]) => (
                <div key={k} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 px-4 py-2.5">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd className="font-medium text-foreground">{v}</dd>
                </div>
              ))}
              <div className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-3 px-4 py-2.5">
                <dt className="text-muted-foreground">Status</dt>
                <dd>
                  <span className="badge-warning">Draft · not in use yet</span>
                </dd>
              </div>
            </dl>
          </section>
          <div className="flex items-start gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3">
            <AlertCircle size={16} className="mt-0.5 shrink-0 text-primary" />
            <div className="space-y-1 text-sm">
              <p className="text-foreground">
                Orders and MOs use only an approved BOM.{revisedFrom ? ` Until this one is approved, v${revisedFrom} stays in use.` : ''}
              </p>
              <p className="text-muted-foreground">
                {mayApprove
                  ? 'Review and approve it now, or later from Bill of Materials → Drafts.'
                  : 'Someone who may approve masters approves it, from Bill of Materials → Drafts.'}
              </p>
            </div>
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
      {flashText && (
        // What an action on a material just did, at the foot of the window for a few seconds.
        <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-24 z-[70] flex justify-center px-4">
          <p className="max-w-xl rounded-xl border border-border bg-card px-4 py-2.5 text-sm text-foreground shadow-xl">{flashText}</p>
        </div>
      )}
      {variantsFor && (
        // The item's own Variants window, over this form (21 Dec 2026): a missing colour is added there, never here.
        <ItemVariantsDialog
          item={{ id: variantsFor.id }}
          // Made, it closes: the BOM is where the person was (22 Dec 2026, the owner).
          closeOnMade
          onClose={() => setVariantsFor(null)}
          onSaved={(message) => {
            const { id: parentId, code, colour, rowKey } = variantsFor
            void fillPending(parentId)
              .then(async (n) => {
                // Opened for one colour of one line: that line takes the colour's new variant.
                const line = rowKey != null ? lines.find((l) => l.rowKey === rowKey) : undefined
                const byColour = colour && line ? (await variantsByColour(parentId, true)).get(colourKey(colour)) : undefined
                // In the line's own size, where it waits in one (26 Dec 2026).
                const want = line?.pending?.size
                const v = want
                  ? (variantList.current.get(parentId) ?? []).find((x) => !!x.color && colourKey(x.color) === colourKey(colour ?? '') && sizeKey(x.size) === sizeKey(want))
                  : byColour
                if (v && line) {
                  putItem(line, v.id, v)
                  return `${message} ${colour}'s line now has ${v.code}.`
                }
                return n ? `${message} ${n} colour line${n === 1 ? '' : 's'} of ${code} now ${n === 1 ? 'has its' : 'have their'} variant.` : message
              })
              .then(setNotice)
              .catch(() => setNotice(message))
          }}
        />
      )}
      {addingOverhead && (
        <MasterFormDialog<{ id: string; label: string } & Record<string, unknown>>
          open
          stacked
          sheet
          onClose={() => setAddingOverhead(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            setOverheadNames((list) => [...list.filter((n) => n.toLowerCase() !== row.label.toLowerCase()), row.label].sort((a, b) => a.localeCompare(b)))
            setCostRow(addingOverhead.rowKey, { name: row.label })
            setAddingOverhead(null)
          }}
          resource="dropdown-values"
          fields={overheadListFields}
          initialValues={{ ...(addingOverhead.typed.trim() ? { label: addingOverhead.typed.trim() } : {}), list: OVERHEAD_LIST, isActive: true }}
          title="Overhead"
          columns={3}
        />
      )}
      {/* A job worker added from a job work row (30 Dec 2026, the owner): the supplier form of Masters → Suppliers,
          over the BOM, with Job worker ticked. Saved, it joins the list and is picked on that row. */}
      {addingWorker && (
        <MasterFormDialog<JobWorkerOption & { isJobWorker?: boolean } & Record<string, unknown>>
          open
          stacked
          onClose={() => setAddingWorker(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            if (!row.isJobWorker) {
              flash(`${row.name} was added as a supplier, not a job worker. Tick Job worker on it to pick it here.`)
              return
            }
            setJobWorkers((list) => [...list.filter((w) => w.id !== row.id), { id: row.id, code: row.code, name: row.name }].sort((a, b) => a.name.localeCompare(b.name)))
            setCostRow(addingWorker.rowKey, { supplierId: row.id, supplierName: row.name })
            setAllWorkersFor((keys) => new Set(keys).add(addingWorker.rowKey))
          }}
          resource="suppliers"
          fields={supplierFormFields}
          initialValues={{ ...(addingWorker.typed.trim() ? { name: addingWorker.typed.trim() } : {}), isJobWorker: true, category: 'SERVICE', isActive: true }}
          title="Job worker"
          columns={4}
          wide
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
            const target = costRows.find((r) => r.rowKey === addingProcess.rowKey)
            setCostRow(addingProcess.rowKey, {
              name: row.name,
              ...(row.departmentId ? { departmentId: row.departmentId } : {}),
              // A job work row names its process by id (30 Dec 2026).
              ...(target?.kind === 'JOB_WORK' ? { operationId: row.id } : {}),
            })
          }}
          resource="operations"
          fields={processFormFields}
          initialValues={{ ...(addingProcess.typed ? { name: addingProcess.typed } : {}), isActive: true }}
          title="Process"
          columns={3}
        />
      )}
      {separating && current && onSeparate && (
        <BomSeparateDialog
          bom={{ version: current.version, status: current.status, style: style ? { code: style.code } : current.style ?? null }}
          colours={colours.length ? colours : styleColours}
          layer="z-[90]"
          onClose={() => setSeparating(false)}
          onPick={(picked) => {
            // Never dropped quietly: changes not saved here are asked about first.
            const unsaved =
              baseline !== null &&
              (materialsKey(lines, baseSizeId, routingId, colours) !== baseline.materials ||
                costingKey(costRows) !== baseline.costing ||
                notes.trim() !== baseline.notes.trim())
            if (unsaved && !confirm('This BOM has changes that are not saved. Leave them and start the separate BOM?')) return
            setSeparating(false)
            onSeparate(current, picked)
          }}
        />
      )}
      {editingStyle && styleId && (
        <BomStyleEdit
          styleId={styleId}
          onClose={() => setEditingStyle(false)}
          onSaved={(saved) => {
            // The style as it now is, in this BOM's list: its colours, size run, brand and garment type.
            setStyles((list) =>
              list.map((s) =>
                s.id === saved.id
                  ? {
                      ...s,
                      code: String(saved.code ?? s.code),
                      name: String(saved.name ?? s.name),
                      colors: Array.isArray(saved.colors) ? (saved.colors as string[]) : s.colors,
                      sizeGroupId: (saved.sizeGroupId as string | null | undefined) ?? null,
                      brand: (saved.brand as StyleOption['brand']) ?? null,
                      category: (saved.category as string | null | undefined) ?? null,
                    }
                  : s,
              ),
            )
            // A colour added on the style arrives unticked: the BOM's colours are the ones already picked.
            defaultedFor.current = styleId
            // Its garment type may have changed, and with it the routing the style follows.
            setRoutingReload((n) => n + 1)
            setEditingStyle(false)
          }}
        />
      )}
      {addingItem && (
        <MasterFormDialog<ItemOption & Record<string, unknown>>
          open
          stacked
          onClose={() => setAddingItem(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            const rowKey = addingItem.rowKey
            // Made with colours ticked, the item is their parent: its colours go on the colours' lines.
            void variantsByColour(row.id, true)
              .catch(() => new Map<string, ItemOption>())
              .then((found) => (found.size ? placeFamily(rowKey, row, found) : putNewItem(rowKey, row)))
          }}
          resource="items"
          fields={NEW_ITEM_FIELDS}
          onAddColour={(row, colour) => {
            const rowKey = addingItem.rowKey
            setAddingItem(null)
            setVariantsFor({ id: String(row.id), code: String(row.code ?? ''), colour, rowKey })
          }}
          onUseExisting={(row) => {
            // The item already here goes on the line the new one was for (22 Dec 2026): nothing new is made.
            const item = row as unknown as ItemOption
            const line = lines.find((l) => l.rowKey === addingItem.rowKey)
            setAddingItem(null)
            setItems((list) => (list.some((i) => i.id === item.id) ? list : [...list, item]))
            if (line) putItem(line, item.id, item)
          }}
          initialValues={(() => {
            const line = lines.find((l) => l.rowKey === addingItem.rowKey)
            return {
              ...(addingItem.typed ? { name: addingItem.typed } : {}),
              ...(line?.categoryId ? { mainCategoryId: line.categoryId, group: categories.find((c) => c.id === line.categoryId)?.itemGroup } : {}),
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
      <p className={cn('bom-figure mt-1 text-lg font-bold', strong ? 'text-primary' : 'text-foreground')}>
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

/**
 * A line's ⋯ menu drawn over the window (owner, 2 Jan 2027: inside a colour table the menu was cut off by the table's
 * scroll box and sat over the next row). Placed under its line's ⋯ button, right edges lined up; upwards when there is
 * no room below; it follows the button as the window scrolls. It keeps data-bom-menu, so a click in it does not close it.
 */
function FloatingMenu({ anchorKey, children }: { anchorKey: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<CSSProperties | null>(null)
  useLayoutEffect(() => {
    const place = () => {
      const anchor = document.querySelector<HTMLElement>(`[data-bom-menu-anchor="${CSS.escape(anchorKey)}"] button[aria-haspopup]`)
      if (!anchor) return
      const r = anchor.getBoundingClientRect()
      const h = ref.current?.offsetHeight ?? 0
      const up = window.innerHeight - r.bottom < h + 12 && r.top > h + 12
      setAt({ position: 'fixed', right: Math.max(8, window.innerWidth - r.right), ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }) })
    }
    place()
    // Again once its own height is known, to choose up or down.
    const again = requestAnimationFrame(place)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      cancelAnimationFrame(again)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchorKey])
  return createPortal(
    <div ref={ref} data-bom-menu className="z-[70]" style={at ?? { position: 'fixed', top: 0, right: 0, visibility: 'hidden' }}>
      {children}
    </div>,
    document.body,
  )
}
