import { formatDate } from '@/lib/utils'
import { moWithRef } from '@/components/production/moRef'
import { holderOf, lotOf, pcs, refNo, type FlowStep, type JobCardDetail } from './types'

/**
 * The work card's details, read once for the screen and the printed sheet
 * alike (23 Dec 2026, the owner: the cutting sheet printed Ref no., Project ID
 * and Mfg. order, and missed what the Work card details showed): three groups,
 * each a list of facts, so what the panel shows is what the paper shows.
 */
export interface WorkCardFact {
  label: string
  /** The value; when `empty`, the quiet words said in its place ("Not given"). */
  value: string
  empty?: boolean
  /** Said after the value, quieter: where it came from, or how many days are left. */
  note?: string
  /** The note is a warning: an order past its due date. */
  late?: boolean
  /** The value itself is a warning: the fabric in another colour than the garment. */
  warn?: boolean
  /** A long value that wraps rather than being cut short (the fabric). */
  wrap?: boolean
  /** Where the value comes from, shown on pointing at the row. */
  source: string
}

export interface WorkCardGroup {
  key: 'order' | 'style' | 'plan'
  title: string
  facts: WorkCardFact[]
}

/** A fabric of the order, as GET /production/orders/:id/cutting gives it: as much as the details need. */
export interface CardFabric {
  itemId: string
  code: string
  color: string | null
  uom: string | null
  fabric: boolean
}

/** What the order's cutting knows of its lines' own fabrics (a colour-wise BOM). */
export interface CardPrep<F extends CardFabric> {
  fabrics: F[]
  lines: Array<{ id: string; ownFabrics: string[] | null; ownFabricCodes: string[] }>
}

const key = (v: string) => v.trim().toLowerCase()

/**
 * This colour's fabric: its own on a colour-wise BOM; else the order's fabrics, narrowed to those in this
 * colour when the store issued some (a BOM still "all colours" with each colour's fabric issued).
 */
export function cardFabrics<F extends CardFabric>(prep: CardPrep<F> | null, d: JobCardDetail) {
  const line = prep?.lines.find((l) => l.id === d.card.moLineId)
  const own = line?.ownFabrics ?? null
  const colour = d.line?.color ?? ''
  const all = prep ? prep.fabrics.filter((x) => (own ? own.includes(x.itemId) : x.fabric)) : []
  const inColour = all.filter((x) => x.color && colour && key(x.color) === key(colour))
  const here = !own && inColour.length ? inColour : all
  return {
    here,
    codes: here.length ? here.map((x) => x.code).join(', ') : line?.ownFabricCodes.join(', ') || undefined,
    unit: here[0]?.uom ?? undefined,
    colours: [...new Set(here.map((x) => x.color).filter(Boolean))].join(', ') || undefined,
  }
}

/**
 * The three groups — the order, the style and its fabric, and what this stage works to.
 *
 * Only what tells something (22 Dec 2026, the owner: the same order number showed as Ref no., Order no.,
 * Project ID and Order). An order made for stock fills its order no., project ID and ref no. with its own
 * number, so a field that only repeats a number already shown is left out; anything typed that differs
 * still shows. Figures a sheet's tiles already give (order qty, cut) are not repeated at cutting.
 */
export function workCardGroups(
  d: JobCardDetail,
  opts: { step?: FlowStep; fabricCodes?: string; fabricUnit?: string; fabricColours?: string; today?: Date } = {},
): WorkCardGroup[] {
  const { step, fabricCodes, fabricUnit, fabricColours } = opts
  const c = d.card
  const cutting = d.steps.find((s) => s.kind === 'CUTTING')
  const cut = cutting?.figures?.completed ?? 0
  const lot = lotOf(d)
  const atCutting = step?.kind === 'CUTTING'
  const colour = d.line?.color ?? ''
  const so = d.mo.so
  // The numbers already given by name; another field with one of them is left out.
  const shown = new Set([c.jobCardNumber, d.mo.moNumber, so?.soNumber, c.so?.customerPORef].filter((v): v is string => !!v?.trim()).map(key))
  const extra = (v: string | null | undefined) => {
    if (!v?.trim() || shown.has(key(v))) return null
    shown.add(key(v))
    return v.trim()
  }
  const orderNo = extra(c.orderNo)
  const projectId = extra(c.projectId)
  // The paper's ref no. joins the order no., project ID and design no.: shown only when it says more than they do.
  const ref = refNo(c)
  const refShown = ref.split('/').every((part) => shown.has(key(part)) || key(part) === key(c.designNo ?? '')) ? null : ref
  const due = ((): Pick<WorkCardFact, 'value' | 'empty' | 'note' | 'late'> => {
    if (!c.due) return { value: 'No due date', empty: true }
    const now = opts.today ?? new Date()
    const day = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate())
    const left = Math.round((day(new Date(c.due)) - day(now)) / 86_400_000)
    return {
      value: formatDate(c.due),
      note: `· ${left < 0 ? `${-left} ${left === -1 ? 'day' : 'days'} late` : left === 0 ? 'today' : `${left} ${left === 1 ? 'day' : 'days'} left`}`,
      late: left < 0,
    }
  })()
  // The fabric's name without its colour and design no.: each has a row of its own.
  const parts = c.fabricQuality?.split(' · ') ?? []
  const fabric = c.fabricQuality ? parts.filter((p) => !/^(colour|design no):/i.test(p.trim())).join(' · ') : null
  const fabricDesign = parts.find((p) => /^design no:/i.test(p.trim()))?.replace(/^design no:\s*/i, '').trim() ?? ''
  /*
   * Two colours, each named (22 Dec 2026, the owner: "WHITE belongs to fabric colour or style colour?"): the
   * garment's (the style's colour this work card makes) and the fabric's (the fabric item's own). A fabric of
   * another colour on this colour's line (a BOM still "all colours") is said on the fabric's colour.
   */
  const fabricColour = fabricColours?.trim() || (parts.find((p) => /^colour:/i.test(p.trim()))?.replace(/^colour:\s*/i, '').trim() ?? '')
  const otherColour = !!colour && !!fabricColour && !fabricColour.split(',').some((x) => key(x) === key(colour))
  const style = d.line ? `${d.line.style.code} · ${d.line.style.name}` : null
  const description = c.description?.trim() && ![d.line?.style.name, d.line?.style.code].some((v) => v && key(v) === key(c.description!)) ? c.description.trim() : null
  const num = (v: number, places: number) => v.toLocaleString('en-IN', { maximumFractionDigits: places })
  const holder = step ? holderOf(step) : null
  const unit = fabricUnit || 'm'
  const facts = (list: Array<WorkCardFact | null | false>) => list.filter((f): f is WorkCardFact => !!f)

  return [
    {
      key: 'order',
      title: 'Order',
      facts: facts([
        { label: 'Work card', value: c.jobCardNumber, source: "Made when the order's stages were loaded: the order's number, then JC and this colour's number" },
        { label: 'Manufacturing order', value: moWithRef(d.mo), source: 'The manufacturing order this work card is for' },
        so
          ? { label: 'Sales order', value: `${so.soNumber} · ${so.customer.name}${so.isJobWork ? ' · job work' : ''}`, source: 'The sales order the manufacturing order is linked to' }
          : { label: 'Sales order', value: 'None, made for stock', empty: true, source: 'The sales order the manufacturing order is linked to' },
        !!c.so?.customerPORef?.trim() && { label: 'Buyer PO', value: c.so.customerPORef.trim(), source: "The customer's PO no. on the sales order" },
        !!orderNo && { label: 'Order no.', value: orderNo, source: "Typed in the order's details (shown only when it is not the order's own number)" },
        !!projectId && { label: 'Project ID', value: projectId, source: "Typed in the order's details (shown only when it is not the order's own number)" },
        !!refShown && { label: 'Ref no.', value: refShown, source: 'Order no. / project ID / print, as printed on the paper sheet' },
        { label: 'Due', ...due, source: "The order's planned end date, set in the order's details" },
      ]),
    },
    {
      key: 'style',
      title: 'Style & fabric',
      facts: facts([
        { label: 'Style', value: style ?? '—', source: "The style on the order's line: its code and name" },
        !!description && { label: 'Description', value: description, source: "The sales order line's description; for an order without one, the style's category" },
        { label: 'Garment colour', value: colour || '—', source: 'The colour of the order line this work card makes' },
        fabric
          ? { label: 'Fabric', value: `${fabricCodes ? `${fabricCodes} · ` : ''}${fabric}`, wrap: true, source: "The fabric on the style's BOM for this colour (code: the fabric issued to the order)" }
          : { label: 'Fabric', value: 'Not on the BOM', empty: true, source: "The fabric on the style's BOM for this colour (code: the fabric issued to the order)" },
        !!fabric &&
          (!fabricColour
            ? { label: 'Fabric colour', value: 'Not given on the fabric', empty: true, source: "The fabric item's own colour, in Masters → Items" }
            : { label: 'Fabric colour', value: otherColour ? `${fabricColour}, not the garment's ${colour}` : fabricColour, warn: otherColour, source: "The fabric item's own colour, in Masters → Items" }),
        c.designNo?.trim()
          ? { label: 'Print / design', value: c.designNo.trim(), source: "The print name on the sales order line, or typed in the order's details; else the fabric's own design no." }
          : fabricDesign
            ? { label: 'Print / design', value: fabricDesign, note: "· the fabric's design no.", source: "The print name on the sales order line, or typed in the order's details; else the fabric's own design no." }
            : { label: 'Print / design', value: 'Not given', empty: true, source: "The print name on the sales order line, or typed in the order's details; else the fabric's own design no." },
        lot
          ? { label: 'Lot no.', value: lot.lot, source: lot.fromLays ? 'As written on the issues to the cutting contractor' : 'The lot on the fabric rolls issued to the order, or typed when it is issued to the cutting contractor' }
          : { label: 'Lot no.', value: 'Not given yet', empty: true, source: 'The lot on the fabric rolls issued to the order, or typed when it is issued to the cutting contractor' },
        !!c.notes?.trim() && { label: 'Note', value: c.notes.trim(), wrap: true, source: "The order's note, or typed in the order's details" },
      ]),
    },
    {
      key: 'plan',
      title: atCutting ? 'Cutting plan' : step ? 'This stage' : 'Quantities',
      facts: facts([
        // Who does it, only when that is not just the stage's own name.
        !!step && !!holder && key(holder) !== key(step.name) && { label: 'Done by', value: `${holder}${step.execution === 'OUTSOURCED' ? ' · outside unit' : ''}`, source: "The stage's outside unit, contractor or department, from the routing" },
        // The tiles above give the order qty and the cut at cutting; elsewhere they give the stage's own figures.
        !atCutting && { label: 'Order qty', value: `${pcs(d.line?.totalQty ?? 0)} pcs`, source: "This colour's pieces on the order" },
        !atCutting && { label: 'Cut', value: `${pcs(cut)} pcs`, source: 'Pieces cut so far, from the cutting sheet' },
        {
          label: 'Fabric needed',
          value: c.meters != null ? `${num(c.meters, 3)} ${unit}${c.average != null ? ` · ${num(c.average, 4)} ${unit} a piece` : ''}` : '—',
          source: "The BOM's fabric for one piece (with its wastage) × this colour's pieces",
        },
        { label: 'Ratio', value: c.ratio ? c.ratio.replace(/\s+/g, ' · ') : '—', source: "This colour's sizes in their smallest whole ratio, from the order" },
      ]),
    },
  ]
}
