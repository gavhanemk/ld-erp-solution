'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertTriangle, ChevronDown, ChevronRight, ChevronUp, History, Loader2, Lock, Package, PackageCheck, ScanLine, ShoppingCart, CheckCircle2, Warehouse, ShoppingBag, Smartphone,
  FileText, CircleAlert, ClipboardList, type LucideIcon,
  Clock,
} from 'lucide-react'
import { api, ApiError, currentUser } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import { QtyProblem } from '@/components/ui/QtyProblem'
import { fitsPlaces, placesMessage } from '@ld-erp/shared'
import { formatDate, newRequestId } from '@/lib/utils'
import type { OutwardRef } from '@/components/packages/packageTypes'
import { InwardStickers, type LabelTarget } from '@/components/packages/InwardStickers'
import { openPrintTab, printLabels } from '@/components/packages/packageTypes'
import { useIssueCart, type IssueAllBody, type IssueWay } from './issueCart'
import { IssueLines, fillLine, type LooseStock } from './IssueLines'
import { LinkMoBox } from './LinkMoBox'
import { approvalOf, approvedLines, noBuyBox, planRows, r3, shortOf, spread, startingQty, coveredByPo, type FulfilData, type FulfilOrder, type ProcessLine } from './processPlan'
import { isAdminRole } from '@/lib/access'
import { itemShade } from '@/lib/items'
import type { MaterialIssuePrint } from '@/components/print/docs/MaterialIssueDocument'
import { IssueAllDone, IssueCheck, IssueChoose, IssueDone, IssueLoading, IssueStepper, enteredOf, goingRows, type IssueStep } from './IssueSteps'
import { IssuePhoneQr } from './IssuePhoneQr'
import { pickLinkFor } from './issuePickLink'
import { MoMaterialWarning, useMoMaterialOut } from './MoMaterialWarning'
import { Section } from '@/components/purchase/Section'
import { SidePanel } from '@/components/ui/SidePanel'
import { IssueListsBlock } from './IssueListsBlock'

/**
 * Working on an approved requisition: three forms in one window, one tab each.
 *
 *   Issue from store — hand items over to the department
 *   Reserve stock    — hold items in the store for this order
 *   Raise indent     — put items on the indent for Purchase
 *
 * At the top, in plain words and on one line: which order and MO it is for,
 * who asked and who approved, when it is needed. Then five figures: how much
 * was requested, and how many items are ready in store, short, with Purchase,
 * and issued in full. Each item shows what was requested, what is available,
 * how much to issue and where it stands; "Details" opens its journey (asked →
 * bought → ready → issued) and its stock and purchase history.
 * Each tab is its own form with its own save button; the window stays open
 * after a save and every tab reads the same fresh figures. Which rack a
 * quantity comes from is worked out: where it is reserved for this line
 * first, then the asked store, then whichever has most free.
 */

type Line = ProcessLine

export interface ProcessRequisition {
  id: string
  mrNumber: string
  requestDate: string
  requiredDate: string | null
  status: string
  closedAt: string | null
  issuedAt: string | null
  notes: string | null
  department: { id: string; name: string }
  raisedBy: { id: string; name: string } | null
  approvedBy: { id: string; name: string } | null
  so?: { id: string; soNumber: string; customer: { id: string; name: string } } | null
  /** The manufacturing order it was raised from, when it was. */
  mo?: { id: string; moNumber: string } | null
  lines: Line[]
}

export type ProcessTab = 'issue' | 'reserve' | 'buy'

type Order = FulfilOrder
type Data = FulfilData

const PO_STATUS: Record<string, string> = {
  DRAFT: 'Draft — not sent',
  SENT: 'Sent to supplier',
  PARTIALLY_RECEIVED: 'Part received',
  COMPLETED: 'Received',
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const num = (v: string) => (v.trim() === '' ? 0 : Number(v))
const inr = (v: number) => `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const dayKey = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const when = (d: string) =>
  new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

const TABS: Array<{ key: ProcessTab; label: string; short: string; icon: LucideIcon; what: string; button: string }> = [
  { key: 'issue', label: 'Issue from store', short: 'Issue', icon: PackageCheck, what: 'Tick what to issue now. Each item goes its own way: a quantity, Scan sticker (scan each, or press Pick sticker), or Multiple scan. Nothing leaves the store until you press Review & Issue and confirm.', button: 'Review & Issue' },
  { key: 'reserve', label: 'Reserve stock', short: 'Reserve', icon: Lock, what: 'Keep items aside in the store for this order, so nobody else is given them. Issuing later uses them up.', button: 'Keep aside' },
  { key: 'buy', label: 'Raise indent', short: 'Indent', icon: ShoppingCart, what: 'Put what the store cannot give on the indent. The buyer raises the PO from Purchase Orders → New order → Select from indent.', button: 'Save indent' },
]

/** One fact about the requisition: a small label, its value, and a line under it. Never cut short. */
function Fact({ label, children, sub, bad, flat = false }: { label: string; children: ReactNode; sub?: ReactNode; bad?: boolean; flat?: boolean }) {
  return (
    <div className={`min-w-0 ${flat ? '' : 'px-0 lg:px-4 lg:first:pl-0'}`}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-0.5 break-words font-semibold ${bad ? 'text-red-500' : 'text-foreground'}`}>{children}</div>
      {sub && <div className="break-words text-sm text-muted-foreground">{sub}</div>}
    </div>
  )
}

/** "for Packing", but not "for For MO-…". */
const forText = (p: string) => (/^for\b/i.test(p) ? p : `for ${p}`)

export function ProcessDialog({
  mr,
  startTab = 'issue',
  onClose,
  onDone,
  switcher,
  startLineId,
}: {
  mr: ProcessRequisition
  startTab?: ProcessTab
  /** The material to open on, on the Issue tab (Bulk issue's first ticked one). */
  startLineId?: string | null
  /** Above everything: the other requisitions of the same MO, to move between them in this window. */
  switcher?: ReactNode
  onClose: () => void
  /** After each save, so the list behind can refresh. The window stays open. */
  /** `outward`: what an issue just handed over, for its labels. */
  onDone: (message: string, outward?: OutwardRef) => void
}) {
  const [tab, setTab] = useState<ProcessTab>(startTab)
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** The issue QR open on the desk (29 Dec 2026): the list, packed into the link the phone opens. */
  /** The phone's list being kept on the server, before its QR shows. */
  const [makingList, setMakingList] = useState(false)
  const [phoneQr, setPhoneQr] = useState<{
    url: string
    listRef: string
    packages: number
    materials: number
    stickers: Array<{ code: string; qr?: string; number: string; item: string; qty: number; unit: string; scanned: boolean; store: string }>
    loose: Array<{ item: string; qty: number; unit: string }>
  } | null>(null)
  /**
   * The Issue tab's list (26 Dec 2026, the owner: "scan, then confirm once"):
   * stickers scanned or picked, and typed quantities, issued together.
   */
  const cart = useIssueCart(mr.id)
  /** Stock with no sticker, its stickers being made over this window, and the line they go onto. */
  const [labelFor, setLabelFor] = useState<{ r: Row; stock: LooseStock; target: LabelTarget } | null>(null)
  /** After an issue: stickers part used (to print with their balance) and stickers cut off a roll (to print). */
  const [toPrint, setToPrint] = useState<{ balance: string[]; fresh: string[] } | null>(null)
  /** The Issue tab's step (28 Dec 2026, the owner's designs): choose the material, check the slip, issued. */
  const [step, setStep] = useState<IssueStep>('choose')
  // A refusal said before is old once the person changes what goes: a scan, a pick, a quantity or a reason.
  useEffect(() => {
    if (step === 'choose') setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.picks, cart.typed, cart.typedWhy])
  /** At Check slip: the slip as it will print, and exactly what goes. */
  const [slip, setSlip] = useState<{ sheet: MaterialIssuePrint; body: IssueAllBody } | null>(null)
  /** At Check slip: the issue did not save, so nothing was issued and the list is still here. */
  const [saveError, setSaveError] = useState<string | null>(null)
  /** After Issue: what went, and what to print. */
  const [issued, setIssued] = useState<{ message: string; toPrint: { balance: string[]; fresh: string[] } | null; allDone: boolean } | null>(null)
  /** The material on the right; on a phone, whether it has the screen rather than the list. */
  const [activeLine, setActiveLine] = useState<string | null>(startLineId ?? null)
  const [phoneItem, setPhoneItem] = useState(false)
  /** Materials put aside with Not now, for this issue. */
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const skip = (lineId: string, on: boolean) =>
    setSkipped((x) => {
      if (x.has(lineId) === on) return x
      const next = new Set(x)
      if (on) next.add(lineId)
      else next.delete(lineId)
      return next
    })
  const [qty, setQty] = useState<Record<ProcessTab, Record<string, string>>>({ issue: {}, reserve: {}, buy: {} })
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [showHistory, setShowHistory] = useState(false)
  /** The requisition's facts and history, opened from the window's top (29 Dec 2026, the owner: folded at the bottom, nobody found them). */
  const [showDetails, setShowDetails] = useState(false)

  const me = currentUser()
  // Raised, approved and issued by three people; the Admin may do all three.
  const canIssue = isAdminRole(me?.role) || (me?.id !== mr.raisedBy?.id && me?.id !== mr.approvedBy?.id)
  /** The MO it was just linked to here, for one raised against a sales order alone. */
  const [linkedMo, setLinkedMo] = useState<{ id: string; moNumber: string } | null>(null)
  /** Raised against a sales order with no MO: nothing is issued until it is linked to one. */
  const needsMo = !!mr.so && !mr.mo && !linkedMo

  const read = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api.get<{ data: Data }>(`/inventory/requisitions/${mr.id}/fulfil`)
      setData(res.data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open the requisition.')
    } finally {
      setLoading(false)
    }
  }, [mr.id])
  useEffect(() => {
    void read()
  }, [read])

  /** One item's figures, the same on every tab. */
  // The store works only on approved materials (29 Dec 2026); waiting and refused ones are named at the top.
  const rows = useMemo(() => (data ? planRows(approvedLines(mr), data) : []), [mr, data])
  const undecided = mr.lines.filter((l) => approvalOf(l, mr) !== 'APPROVED')
  const undecidedNote = undecided.length ? (
    <div className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-foreground" data-undecided>
      <Clock size={17} className="warn-text mt-0.5 shrink-0" />
      <span className="min-w-0 flex-1">
        {undecided.map((l, i) => (
          <span key={l.id}>
            {i > 0 && ' · '}
            <span className="font-medium">{l.item.name.trim()}</span> {Number(l.requestedQty).toLocaleString('en-IN', { maximumFractionDigits: 3 })} {l.item.uom.symbol}{' '}
            {approvalOf(l, mr) === 'PENDING' ? 'is still waiting for approval' : `was refused${l.refuseReason ? ` (${l.refuseReason})` : ''}`}
          </span>
        ))}
        . The store issues {undecided.length === 1 ? 'it' : 'them'} only once approved.
      </span>
    </div>
  ) : null
  type Row = (typeof rows)[number]
  /** The lines issued by their sticker — the category says so, or there are stickers — as the server decides it. */
  const bySticker = useMemo(() => new Set(data?.stickers?.bySticker ?? []), [data])
  /** Lines issued by quantity whose item has stickers: typed, the stickers taken oldest first (28 Dec 2026). */
  const byQuantity = useMemo(() => new Set(data?.stickers?.byQuantity ?? []), [data])
  /** Stock of those lines with no sticker yet: offered Make stickers, never a typed box the server would refuse. */
  const loose: LooseStock[] = data?.stickers?.loose ?? []
  /** Stickered: issued only by scanning or selecting its sticker, never by a typed quantity. */
  const isStickered = (r: Row) => bySticker.has(r.l.id) || r.stores.some((s) => s.packN > 0)
  /**
   * The ways an item can go here (28 Dec 2026, the owner): each its own, in one issue.
   * Fabric and tagged items by their stickers only, scanned one at a time or by
   * Multiple scan; an item with stickers in store any of the three; one without, by quantity.
   */
  // An item with stickers in store goes by them, never a typed quantity that would take them unscanned (31 Dec 2026,
  // the owner: "no material should be issued without valid scanning"): Issue now types the quantity and selects them.
  const waysOf = (r: Row): IssueWay[] => {
    const stickers = r.stores.some((s) => s.packN > 0 && s.free > 0)
    if (bySticker.has(r.l.id)) return stickers ? ['sticker', 'multi'] : ['sticker']
    return stickers ? ['sticker', 'multi'] : ['qty']
  }
  /** How an item goes: the way chosen on its row, else the first its category allows. */
  const wayOf = (r: Row): IssueWay => {
    // Stickers in store, or an item issued by scanning: by its stickers (scanned, picked, or added without scanning).
    if (r.stores.some((s) => s.packN > 0 && s.free > 0) || bySticker.has(r.l.id)) return 'sticker'
    return 'qty'
  }

  // When an issue here was last saved: a change the next look finds just after is its own, not a phone's.
  const scannedHereAt = useRef(0)
  /*
   * A phone issuing this requisition — the sticker on this screen, or the
   * roll's own, scanned with it — shows up here by itself (19 Dec 2026): on
   * the Issue tab the figures are read again every few seconds, quietly, and
   * only taken in when something more was issued.
   */
  const watch = useRef<() => Promise<void>>(async () => {})
  watch.current = async () => {
    if (!data || saving || drawing || document.visibilityState !== 'visible') return
    try {
      const res = await api.get<{ data: Data }>(`/inventory/requisitions/${mr.id}/fulfil`)
      const was = new Map(data.lines.map((l) => [l.id, Number(l.issuedQty)]))
      const more = res.data.lines.filter((l) => Number(l.issuedQty) > (was.get(l.id) ?? 0) + 0.0005)
      if (!more.length) return
      setData(res.data)
      if (Date.now() - scannedHereAt.current < 10_000) return
      const what = more.map((l) => {
        const line = mr.lines.find((x) => x.id === l.id)
        return `${fmt(r3(Number(l.issuedQty) - (was.get(l.id) ?? 0)))} ${line?.item.uom.symbol ?? ''} of ${line?.item.name ?? 'an item'}`
      })
      const message = `${what.join(', ')} issued from a phone or another screen.`
      setNotice(message)
      onDone(message)
    } catch {
      // The next look tries again.
    }
  }
  // Paused while stickers are being made over the window.
  const watching = tab === 'issue' && !labelFor && !needsMo && canIssue && rows.some((r) => r.owed > 0)
  useEffect(() => {
    if (!watching) return
    const id = window.setInterval(() => void watch.current(), 5000)
    return () => window.clearInterval(id)
  }, [watching])
  // Each tab starts filled in: issue what stock covers, the reservation as it
  // stands, and the indent as it stands (or what stock cannot cover). Stickered
  // stock is never typed in: it goes by its sticker alone (the server refuses a
  // typed quantity for it), so nothing is promised for it at Review & Issue.
  useEffect(() => {
    const start = startingQty(rows, canIssue && !needsMo)
    for (const r of rows) if (isStickered(r)) start.issue[r.l.id] = ''
    setQty(start)
  }, [rows, canIssue, needsMo])

  const set = (t: ProcessTab, id: string, v: string) => setQty((q) => ({ ...q, [t]: { ...q[t], [id]: v } }))


  /** What the open tab would do, item by item, and anything that would stop it. */
  /**
   * What stops this one line going at this quantity, on whichever tab is
   * open; null when it can go. One rule, read both by the bulk check below
   * and by each row's own Issue button, so the two can never disagree.
   */
  const lineProblem = (r: Row, v: number): string | null => {
    const name = itemShade(r.l.item) ? `${r.l.item.name} (${itemShade(r.l.item)})` : r.l.item.name
    if (Number.isNaN(v) || v < 0) return `${name}: enter a number.`
    if (!fitsPlaces(v, r.places) && !(tab === 'buy' && noBuyBox(r))) return `${name}: ${placesMessage(r.places)}`
    if (tab === 'issue') {
      if (needsMo) return `Link ${mr.mrNumber} to its MO first, at the top.`
      if (!canIssue) return `${name}: you raised or approved this requisition, so somebody else in the store issues it.`
      if (isStickered(r) && v > 0) return `${name} is issued by its sticker: scan it, or press Select sticker on its row.`
      if (v > r.owed + 1e-9) return `${name}: only ${fmt(r.owed)} ${r.unit} is still needed.`
      if (v > r.free + 1e-9) return `${name}: only ${fmt(r.free)} ${r.unit} is in stock.`
    } else if (tab === 'reserve') {
      if (r.theirs) return `${name}: the customer's own material is not reserved.`
      if (v > r.owed + 1e-9) return `${name}: only ${fmt(r.owed)} ${r.unit} is still needed.`
      if (v > r.free + 1e-9) return `${name}: only ${fmt(r.free)} ${r.unit} is in stock.`
    } else {
      if (r.theirs && v > 0) return `${name}: the customer's own material is never bought.`
      if (v + 1e-9 < r.ordered) return `${name}: ${fmt(r.ordered)} ${r.unit} is already on a PO, so the indent cannot go below that.`
    }
    return null
  }

  const check = useMemo(() => {
    const problems: string[] = []
    const work: Array<{ r: Row; v: number }> = []
    for (const r of rows) {
      const v = num(qty[tab][r.l.id] ?? '')
      if (tab === 'issue' && v <= 0) continue
      if (tab === 'reserve' && Math.abs(v - r.reserved) < 1e-9) continue
      if (tab === 'buy' && (noBuyBox(r) || Math.abs(v - r.onIndent) < 1e-9)) continue
      const p = lineProblem(r, v)
      if (p) problems.push(p)
      work.push({ r, v })
    }
    return { problems, work }
  }, [rows, qty, tab, canIssue, needsMo, mr.mrNumber])

  /** What stops the press, said in words; null when it can go. */
  const problem = (): string | null => {
    if (check.problems.length) return check.problems[0]
    if (!check.work.length) return tab === 'issue' ? nothingTyped : tab === 'reserve' ? 'Nothing changed in what is reserved.' : 'Nothing changed on the indent.'
    return null
  }

  /** The issue as the server is sent it: by the preview, and by the save. */
  const issueBody = (work: Array<{ r: Row; v: number }> = check.work) => ({
    lines: work.flatMap(({ r, v }) => [...spread(r, v).entries()].map(([warehouseId, q]) => ({ lineId: r.l.id, warehouseId, issueQty: q }))),
  })
  // One id for this issue until it saves (16 Dec 2026): a press again after
  // a lost answer is told it went through, never issued twice.
  const issueId = useRef(newRequestId())
  /** The slip is being drawn on the server for the preview. */
  const [drawing, setDrawing] = useState(false)

  /**
   * Issue: the checks, then the material issue slip as it will print with
   * this hand-over on it (16 Dec 2026). The server runs this very issue and
   * rolls it back to draw it — nothing leaves the store — so what it would
   * refuse is said here, before any preview. Confirm & Save sends exactly
   * what was previewed. Shared by the bottom Review & Issue button (every row
   * with a quantity) and each row's own Issue button (just that one).
   */
  const attemptLines = async (_work: Array<{ r: Row; v: number }>) => attemptAll()

  /**
   * Review & Issue on the Issue tab (26 Dec 2026): what stops the list, said
   * in words; else the slip as it will print with the whole list on it — the
   * server runs the issue and rolls it back to draw it, so what it would refuse
   * is said here, before any preview.
   */
  const attemptAll = async () => {
    if (saving || drawing) return
    setError(null)
    setNotice(null)
    setToPrint(null)
    // Only what has something on the list goes (28 Dec 2026): a material left untouched is simply not in this issue.
    const going = goingRows(cart, rows, wayOf)
    const wrong = needsMo
      ? `Link ${mr.mrNumber} to its MO first, at the top.`
      : !canIssue
        ? 'You raised or approved this requisition, so somebody else in the store issues it.'
        : !going.length
          ? 'Nothing added yet: type a quantity, or tick or scan a sticker, for at least one material.'
          : cart.problemOf(going, wayOf, { typedNeedsWhy: (r) => byQuantity.has(r.l.id) })?.text
    if (wrong) return setError(wrong)
    const body = cart.body(going, wayOf)
    setDrawing(true)
    try {
      const res = await api.post<{ data: MaterialIssuePrint }>(`/inventory/requisitions/${mr.id}/issue-all/preview`, { ...body, requestId: issueId.current })
      setSlip({ sheet: res.data, body })
      setSaveError(null)
      setStep('check')
    } catch (err) {
      // Issued already — its answer got lost on the way back: the issue itself answers with it.
      if (err instanceof ApiError && err.code === 'ALREADY_SAVED') return void saveAll(body)
      setError(err instanceof ApiError ? err.message : 'Could not prepare the preview.')
      // The stock may have moved since the window read it (a sticker issued from a phone, stock now without a sticker).
      void read()
    } finally {
      setDrawing(false)
    }
  }

  /** Confirm & Save: the whole list in one save, exactly as previewed. */
  const saveAll = async (body: IssueAllBody) => {
    setError(null)
    setSaveError(null)
    setSaving(true)
    try {
      const res = await api.post<{ message?: string; data: { stillOwed?: number; issued: Array<{ pkgId: string; left: number; newSticker: { id: string } | null }> } }>(`/inventory/requisitions/${mr.id}/issue-all`, {
        ...body,
        requestId: issueId.current,
      })
      issueId.current = newRequestId()
      scannedHereAt.current = Date.now()
      const message = res.message ?? 'Issued.'
      const issued = res.data?.issued ?? []
      const balance = issued.filter((x) => x.left > 0 && !x.newSticker).map((x) => x.pkgId)
      const fresh = issued.flatMap((x) => (x.newSticker ? [x.newSticker.id] : []))
      const printing = balance.length || fresh.length ? { balance, fresh } : null
      setToPrint(printing)
      // A typed hand-over's own lines, for its labels window; stickers already said which they were.
      const outward: OutwardRef | undefined = body.lines.length
        ? { type: 'MR', id: mr.id, q: body.lines.map((l) => `${l.lineId}:${l.issueQty}:${l.warehouseId}`).join(',') }
        : undefined
      cart.reset()
      setSkipped(new Set())
      setSlip(null)
      setIssued({ message, toPrint: printing, allDone: (res.data?.stillOwed ?? 1) === 0 })
      setStep('done')
      onDone(message, outward)
      await read()
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : 'The connection was lost.')
      void read()
    } finally {
      setSaving(false)
    }
  }

  const attempt = async () => {
    if (tab !== 'issue') return void save()
    await attemptAll()
  }

  /** Which row's own Issue button was pressed — so only that one shows a spinner, not every ready row. */
  const [issuingLineId, setIssuingLineId] = useState<string | null>(null)

  /** One row's own Issue button: the same preview, scoped to just this line — stock not yet typed in defaults to all of what is owed and in store. */
  const attemptLine = async (r: Row) => {
    if (saving || drawing) return
    const v = num(qty.issue[r.l.id] ?? '') || r3(Math.min(r.owed, r.free))
    const wrong = lineProblem(r, v)
    if (wrong) return setError(wrong)
    setIssuingLineId(r.l.id)
    try {
      await attemptLines([{ r, v }])
    } finally {
      setIssuingLineId(null)
    }
  }

  /** `previewed`: an issue exactly as the preview showed it. */
  const save = async (previewed?: ReturnType<typeof issueBody>) => {
    setError(null)
    setNotice(null)
    const wrong = previewed ? null : problem()
    if (wrong) return setError(wrong)
    setSaving(true)
    try {
      let message = 'Saved.'
      let outward: OutwardRef | undefined
      if (tab === 'issue') {
        const { lines } = previewed ?? issueBody()
        // The one id for this issue: a retry of it never issues twice.
        const res = await api.post<{ message?: string }>(`/inventory/requisitions/${mr.id}/issue`, { lines, requestId: issueId.current })
        issueId.current = newRequestId()
        message = res.message ?? 'Issued.'
        // This issue's own lines: a requisition can be issued against more than once.
        outward = { type: 'MR', id: mr.id, q: lines.map((l) => `${l.lineId}:${l.issueQty}:${l.warehouseId}`).join(',') }
      } else if (tab === 'reserve') {
        // The amount to hold in each store; 0 lets a store's reservation go.
        const lines = check.work.flatMap(({ r, v }) => {
          const at = spread(r, v)
          return r.stores
            .filter((s) => Math.abs((at.get(s.id) ?? 0) - s.own) > 1e-9)
            .map((s) => ({ lineId: r.l.id, warehouseId: s.id, qty: at.get(s.id) ?? 0 }))
        })
        const res = await api.post<{ message?: string }>(`/inventory/requisitions/${mr.id}/reserve`, { lines })
        message = res.message ?? 'Reservation saved.'
      } else {
        const lines = check.work.map(({ r, v }) => ({ lineId: r.l.id, buyQty: r3(v) }))
        const res = await api.patch<{ message?: string }>(`/inventory/requisitions/${mr.id}/plan`, { lines })
        message = res.message ?? 'Indent saved.'
      }
      setNotice(message)
      onDone(message, outward)
      await read()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }

  const current = TABS.find((t) => t.key === tab)!
  /** Items ticked on the Issue tab: what Review & Issue checks and shows on the slip. */
  const goingNow = rows.filter((r) => cart.selected[r.l.id] && r.owed > 0).length
  const saveButton = (
    <button type="button" className="btn-primary" onClick={() => void attempt()} disabled={saving || drawing || loading || !data}>
      {saving || drawing ? <Loader2 size={15} className="animate-spin" /> : <current.icon size={15} />}
      {tab === 'issue' && goingNow > 0 ? `${current.button} (${goingNow})` : current.button}
    </button>
  )

  const mo = linkedMo ?? mr.mo ?? null
  // What of the MO's material already went to a job worker on Send out: issuing it too sends it twice (owner, 15 Dec 2026).
  const moOut = useMoMaterialOut(mo?.id, mr.lines.map((l) => l.item.id))
  /** What a line is for, less the MO the top already names: "Packing", not "For MO-2627-0002 — Packing". */
  const forWhat = (l: Line) => {
    const p = l.purpose?.trim() ?? ''
    const lead = mo ? `For ${mo.moNumber}` : null
    const rest = lead && p.startsWith(lead) ? p.slice(lead.length).replace(/^\s*—\s*/, '').trim() : p
    return rest || null
  }
  // What every line shares is said once at the top; a line then says only what is its own.
  // A string: all lines say it. Null: none says anything. Undefined: they differ.
  const one = (xs: Array<string | null>) => (xs.length > 0 && xs.every((x) => x === xs[0]) ? xs[0] : undefined)
  const shared = {
    style: one(mr.lines.map((l) => l.styleNo ?? null)),
    purpose: one(mr.lines.map(forWhat)),
    store: one(mr.lines.map((l) => l.warehouse.name)),
  }
  // The note production writes on its own ("For MO-… (SO-…)") is already said above.
  const note = mr.notes?.trim() && !(mo && mr.notes.trim().startsWith(`For ${mo.moNumber}`)) ? mr.notes.trim() : null

  // The counts across the requisition, for the four boxes at the top.
  const summary = useMemo(() => {
    const live = rows.filter((r) => r.owed > 0)
    const short = (r: Row) => r.free + 1e-9 < r.owed
    const withPurchase = (r: Row) => (r.ordered > 0 ? r.received + 1e-9 < r.ordered : r.onIndent > 0)
    // Ready means the store can give all that is still owed; an item with only
    // some of it is "partly", told apart so the count never promises more than the racks hold.
    const partly = live.filter((r) => r.free > 0 && short(r))
    // With Purchase, told by the PO it is on, or that it waits on the indent for one.
    const onPo = live.filter((r) => short(r) && r.ordered > 0 && r.received + 1e-9 < r.ordered)
    const indentOnly = live.filter((r) => short(r) && r.ordered <= 0 && r.onIndent > 0)
    const pos = [...new Set(onPo.flatMap((r) => r.orders.filter((o) => o.receivedQty + 1e-9 < o.qty).map((o) => o.poNumber)))]
    const purchaseText = [
      onPo.length ? (pos.length <= 1 ? `on ${pos[0] ?? 'a PO'}` : `${onPo.length} on ${pos.length} POs`) : null,
      indentOnly.length ? `${indentOnly.length} on the indent, no PO yet` : null,
    ]
      .filter(Boolean)
      .join(' · ')
    return {
      items: rows.length,
      pending: live.length,
      ready: live.filter((r) => !short(r)).length,
      partly: partly.length,
      partlyText: partly.length === 1 ? `1 partly · ${fmt(partly[0].free)} of ${fmt(partly[0].owed)} ${partly[0].unit}` : `${partly.length} partly in store`,
      toBuy: live.filter((r) => short(r) && !withPurchase(r) && !r.theirs).length,
      withPurchase: live.filter((r) => short(r) && withPurchase(r)).length,
      purchaseText,
      done: rows.length - live.length,
    }
  }, [rows])

  /** The scan box and the stickers to use first: on the Issue tab while anything is in store to give. */
  const scanShown = tab === 'issue' && !!data && !needsMo && canIssue && summary.ready + summary.partly > 0

  // How much was asked for, in its units: "238.36 pcs", or "120 pcs + 40 mtr".
  const requested = useMemo(() => {
    const byUnit = new Map<string, number>()
    for (const r of rows) byUnit.set(r.unit, r3((byUnit.get(r.unit) ?? 0) + r.asked))
    return [...byUnit].map(([u, q]) => ({ u, q }))
  }, [rows])

  // The whole requisition in one unit, when all its items share one: the totals row and the issued bar.
  const totals = useMemo(() => {
    const unit = rows.length > 0 && rows.every((r) => r.unit === rows[0].unit) ? rows[0].unit : null
    const sum = (f: (r: Row) => number) => r3(rows.reduce((t, r) => t + f(r), 0))
    return {
      unit,
      asked: sum((r) => r.asked),
      issued: sum((r) => r.issued),
      owed: sum((r) => r.owed),
      free: sum((r) => r.free),
      short: sum((r) => Math.max(0, r.owed - r.free)),
      ordered: sum((r) => r.ordered),
    }
  }, [rows])
  const itemsWord = (n: number) => (n === 1 ? 'item' : 'items')

  const daysLeft = mr.requiredDate ? Math.round((Date.parse(dayKey(mr.requiredDate)) - Date.parse(dayKey(new Date()))) / 86_400_000) : null
  const late = daysLeft != null && daysLeft < 0 && summary.pending > 0
  const dueIn =
    daysLeft == null ? null : daysLeft < 0 ? `${-daysLeft} ${daysLeft === -1 ? 'day' : 'days'} late` : daysLeft === 0 ? 'today' : daysLeft === 1 ? 'tomorrow' : `in ${daysLeft} days`

  const poLinks = (r: Row) =>
    r.orders.map((o, i) => (
      <Fragment key={o.poId}>
        {i > 0 && ', '}
        <a href={`/purchase/orders?q=${encodeURIComponent(o.poNumber)}`} target="_blank" rel="noreferrer" className="font-mono text-primary hover:underline">
          {o.poNumber}
        </a>
      </Fragment>
    ))

  /** Where one item stands, in words: what the store can give now, and what is happening about the rest. */
  const standing = (r: Row): { cls: string; text: string; rest: ReactNode; buy: number } => {
    const short = r3(Math.max(0, r.owed - r.free))
    const inStore = r.free > 0 ? `${fmt(r.free)} ${r.unit} in store now` : null
    if (r.owed <= 0) return { cls: 'badge-success', text: 'Issued in full', rest: null, buy: 0 }
    if (short <= 0) return { cls: 'badge-success', text: 'In store — issue it', rest: r.reserved > 0 ? `${fmt(r.reserved)} ${r.unit} kept aside for this` : null, buy: 0 }
    if (r.ordered > 0) {
      const dueBy = r.orders.map((o) => o.deliveryDate).filter((d): d is string => !!d).sort()[0]
      if (r.received + 1e-9 >= r.ordered)
        return { cls: 'badge-warning', text: `${fmt(short)} short`, rest: <>{poLinks(r)} has come in full{inStore ? ` · ${inStore}` : ''}</>, buy: r.theirs ? 0 : short }
      return { cls: 'badge-info', text: 'On order', rest: <>{poLinks(r)}{dueBy ? ` · due ${formatDate(dueBy)}` : ''}{inStore ? ` · ${inStore}` : ''}</>, buy: 0 }
    }
    if (r.onIndent > 0) return { cls: 'badge-warning', text: 'On indent — no PO yet', rest: inStore, buy: 0 }
    if (r.theirs) return { cls: 'badge-danger', text: `${fmt(short)} short`, rest: "The customer's own material: ask them to send it.", buy: 0 }
    return {
      cls: r.free > 0 ? 'badge-warning' : 'badge-danger',
      text: r.free > 0 ? `${fmt(short)} short` : 'Not in store',
      rest: tab === 'buy' ? [inStore, 'Save the indent to pass it to Purchase.'].filter(Boolean).join(' · ') : inStore,
      buy: short,
    }
  }

  /** Why a quantity box cannot be used, said under it; null when it can. */
  const lockOf = (r: Row): string | null =>
    tab === 'buy'
      ? r.theirs
        ? "Customer's own — not bought"
        : r.owed <= 0
          ? 'All issued'
          : null
      : r.owed <= 0
        ? 'All issued'
        : tab === 'issue'
          ? !canIssue
            ? 'Someone else issues it'
            : r.free <= 0
              ? 'Nothing in store'
              : null
          : r.theirs
            ? "Customer's own — not kept aside"
            : r.free <= 0 && r.reserved <= 0
              ? 'Nothing in store'
              : null

  const dash = <span className="text-muted-foreground">—</span>
  const small = 'text-[11px] text-muted-foreground'

  /** Where it can be picked up: "Fabric Warehouse · 3 rolls · rack B-3". */
  const whereOf = (r: Row) =>
    r.stores
      .filter((s) => s.free > 0)
      .slice(0, 2)
      .map((s) => [s.name, s.packs, s.racks.length ? `rack ${s.racks.join(', ')}` : null].filter(Boolean).join(' · '))
      .join('; ')

  const grnLinks = (r: Row) =>
    r.orders
      .flatMap((o) => o.receipts ?? [])
      .map((g, i) => (
        <Fragment key={`${g.grnNumber}-${i}`}>
          {i > 0 && ', '}
          <a href={`/purchase/grn?q=${encodeURIComponent(g.grnNumber)}`} target="_blank" rel="noreferrer" className="font-mono text-primary hover:underline">
            {g.grnNumber}
          </a>{' '}
          {formatDate(g.grnDate)}
        </Fragment>
      ))

  /**
   * The item's whole journey in one line, so nobody has to remember a code or
   * open another screen: asked → on the indent → PO raised → received → quality
   * check → ready in the store → issued (and gone out of the store). Steps for
   * buying show only when it was bought.
   */
  const journeyOf = (r: Row) => {
    type Tone = 'done' | 'now' | 'wait' | 'bad' | 'todo'
    const u = r.unit
    const steps: Array<{ label: string; value: string; sub?: ReactNode; tone: Tone }> = [
      { label: 'Asked', value: `${fmt(r.asked)} ${u}`, sub: `by ${mr.department.name}, ${formatDate(mr.requestDate)}`, tone: 'done' },
    ]
    if (!r.theirs && (r.onIndent > 0 || r.ordered > 0)) {
      const receipts = r.orders.flatMap((o) => o.receipts ?? [])
      const checked = receipts.filter((g) => g.qc)
      const passed = r3(checked.reduce((t, g) => t + (g.qc?.passed ?? 0), 0))
      const rejected = r3(checked.reduce((t, g) => t + (g.qc?.rejected ?? 0), 0))
      const refused = r3(receipts.reduce((t, g) => t + (g.refused ?? 0), 0))
      const noPo = r3(Math.max(0, r.onIndent - r.ordered))
      const toCome = r3(Math.max(0, r.ordered - r.received))
      const dueBy = r.orders
        .filter((o) => o.receivedQty + 1e-9 < o.qty)
        .map((o) => o.deliveryDate)
        .filter((d): d is string => !!d)
        .sort()[0]
      const suppliers = [...new Set(r.orders.map((o) => o.supplierName).filter(Boolean))].join(', ')
      steps.push({ label: 'On indent', value: `${fmt(Math.max(r.onIndent, r.ordered))} ${u}`, sub: noPo > 0 ? `${fmt(noPo)} ${u} still needs a PO` : 'for the buyer', tone: 'done' })
      steps.push(
        r.ordered > 0
          ? { label: 'PO raised', value: `${fmt(r.ordered)} ${u}`, sub: <>{poLinks(r)}{suppliers ? ` · ${suppliers}` : ''}</>, tone: noPo > 0 ? 'wait' : 'done' }
          : { label: 'PO raised', value: 'Not yet', sub: 'the buyer raises it from the indent', tone: 'todo' },
      )
      steps.push(
        r.received > 0
          ? { label: 'Received', value: `${fmt(r.received)} ${u}`, sub: <>{grnLinks(r)}{toCome > 0 ? ` · ${fmt(toCome)} ${u} still to come` : ''}</>, tone: toCome > 0 ? 'wait' : 'done' }
          : { label: 'Received', value: 'Not yet', sub: r.ordered > 0 ? (dueBy ? `due ${formatDate(dueBy)}` : 'waiting for the supplier') : 'after the PO', tone: 'todo' },
      )
      if (r.received > 0)
        steps.push(
          checked.length
            ? {
                label: 'Quality check',
                value: rejected > 0 ? `${fmt(passed)} ${u} passed` : 'Passed',
                sub: rejected > 0 ? `${fmt(rejected)} ${u} rejected — kept apart, never issued` : `${fmt(passed)} ${u} passed`,
                tone: rejected > 0 ? 'bad' : 'done',
              }
            : { label: 'Quality check', value: 'Not checked', sub: refused > 0 ? `${fmt(refused)} ${u} refused at the gate` : 'optional — taken in as received', tone: 'todo' },
        )
    }
    if (r.owed > 0) {
      const short = r3(Math.max(0, r.owed - r.free))
      steps.push(
        r.free > 0
          ? { label: 'Ready to issue', value: `${fmt(Math.min(r.free, r.owed))} ${u}`, sub: [whereOf(r), short > 0 ? `${fmt(short)} ${u} short` : null].filter(Boolean).join(' · '), tone: 'now' }
          : { label: 'Ready to issue', value: 'Nothing yet', sub: `${fmt(short)} ${u} short`, tone: 'todo' },
      )
    }
    steps.push(
      r.issued > 0
        ? {
            label: 'Issued',
            value: `${fmt(r.issued)} ${u}`,
            sub: r.owed > 0 ? `to ${mr.department.name} · ${fmt(r.owed)} ${u} still to give` : `to ${mr.department.name} · out of the store`,
            tone: r.owed > 0 ? 'wait' : 'done',
          }
        : { label: 'Issued', value: 'Not yet', sub: `to ${mr.department.name}`, tone: 'todo' },
    )
    const box: Record<Tone, string> = {
      done: 'border-emerald-500/30 bg-emerald-500/10',
      now: 'border-primary/50 bg-primary/10',
      wait: 'border-amber-500/40 bg-amber-500/10',
      bad: 'border-red-500/30 bg-red-500/10',
      todo: 'border-dashed border-border',
    }
    const head: Record<Tone, string> = {
      done: 'text-emerald-600',
      now: 'text-primary',
      wait: 'text-amber-600',
      bad: 'text-red-500',
      todo: 'text-muted-foreground',
    }
    return (
      <div className="flex flex-wrap items-stretch gap-1">
        {steps.map((s, i) => (
          <Fragment key={s.label}>
            {i > 0 && <ChevronRight size={14} className="shrink-0 self-center text-muted-foreground" aria-hidden />}
            <div className={`min-w-[7rem] max-w-[16rem] rounded-lg border px-2.5 py-1.5 ${box[s.tone]}`}>
              <div className={`text-[10px] font-semibold uppercase tracking-wide ${head[s.tone]}`}>{s.label}</div>
              <div className={`text-sm font-semibold tabular-nums ${s.tone === 'todo' ? 'text-muted-foreground' : 'text-foreground'}`}>{s.value}</div>
              {s.sub && <div className="text-[11px] leading-snug text-muted-foreground">{s.sub}</div>}
            </div>
          </Fragment>
        ))}
      </div>
    )
  }
  const ariaWord = tab === 'issue' ? 'Issue' : tab === 'reserve' ? 'Reserve' : 'Buy (indent)'

  const itemCell = (r: Row) => {
    const purpose = forWhat(r.l)
    const own = [
      shared.style === undefined && r.l.styleNo ? `Style ${r.l.styleNo}` : null,
      shared.purpose === undefined && purpose ? forText(purpose) : null,
      shared.store === undefined ? `asks ${r.l.warehouse.name}` : null,
    ].filter(Boolean)
    const isOpen = !!open[r.l.id]
    return (
      <>
        <div className="font-medium text-foreground">{r.l.item.name}</div>
        {itemShade(r.l.item) && <div className={small}>{itemShade(r.l.item)}</div>}
        <div className={small}>
          <span className="font-mono">{r.l.item.code}</span>
          {r.category ? ` · ${r.category}` : ''}
        </div>
        {(own.length > 0 || r.theirs) && (
          <div className={`flex flex-wrap items-center gap-x-1.5 gap-y-1 ${small}`}>
            {own.join(' · ')}
            {r.theirs && <span className="badge-purple">{r.l.ownerCustomer?.name ?? 'Customer'}&apos;s material</span>}
          </div>
        )}
        <button
          type="button"
          onClick={() => setOpen((o) => ({ ...o, [r.l.id]: !o[r.l.id] }))}
          className="mt-1 inline-flex items-center gap-0.5 text-[11px] font-medium text-primary hover:underline"
          aria-expanded={isOpen}
        >
          {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {isOpen ? 'Hide details' : 'Details'}
        </button>
      </>
    )
  }

  const neededCell = (r: Row) => (
    <>
      <span className="text-base font-semibold text-foreground">{fmt(r.asked)}</span> <span className={small}>{r.unit}</span>
      {r.issued > 0 && (
        <div className={small}>
          {fmt(r.issued)} issued{r.owed > 0 ? ` · ${fmt(r.owed)} still to give` : ''}
        </div>
      )}
      {r.reserved > 0 && r.owed > 0 && (
        <div className="text-[11px] text-violet-600">
          {fmt(r.reserved)} kept aside
        </div>
      )}
    </>
  )

  const storeCell = (r: Row) => (
    <>
      <span
        className={`text-base font-semibold ${
          r.owed <= 0 ? 'text-foreground' : r.free <= 0 ? 'text-red-500' : r.free + 1e-9 >= r.owed ? 'text-emerald-600' : 'text-amber-600'
        }`}
      >
        {fmt(r.free)}
      </span>{' '}
      <span className={small}>{r.unit}</span>
      {/* Store by store, so nobody has to hover. */}
      <div className={`mt-0.5 space-y-1 ${small}`}>
        {r.stores.length ? (
          r.stores.slice(0, 3).map((s) => (
            <div key={s.id}>
              <div className="whitespace-nowrap">
                {s.name}: {fmt(s.free)}
                {s.others > 0 ? ` (+${fmt(s.others)} kept for others)` : ''}
              </div>
              {/* Packet count told apart from "free": a total doesn't say how it's divided into
                  stickers, or which one goes first — both needed before anyone can actually issue it. */}
              {s.packN > 0 && (
                <div className="flex items-center gap-1 whitespace-nowrap text-primary/80">
                  <PackageCheck size={11} /> {s.packN} {s.packN === 1 ? 'packet' : 'packets'}
                  {s.oldestCode && (
                    <>
                      {' '}
                      · oldest <span className="font-mono">{s.oldestCode}</span>
                      {s.oldestQty != null && ` (${fmt(s.oldestQty)} ${r.unit})`}
                    </>
                  )}
                </div>
              )}
            </div>
          ))
        ) : (
          <div>None in any store</div>
        )}
      </div>
    </>
  )

  const shortCell = (r: Row) => {
    const s = r3(Math.max(0, r.owed - r.free))
    // Short but already on a PO is being taken care of: not red.
    return s > 0 ? <span className={`text-base font-semibold ${coveredByPo(r) ? 'text-foreground' : 'text-red-500'}`}>{fmt(s)}</span> : dash
  }

  const PO_BADGE: Record<string, string> = { DRAFT: 'badge-neutral', SENT: 'badge-info', PARTIALLY_RECEIVED: 'badge-warning', COMPLETED: 'badge-success' }
  const orderCell = (r: Row) =>
    r.orders.length ? (
      <div className="space-y-1.5 text-left">
        {r.orders.map((o) => (
          <div key={o.poId}>
            <div className="flex flex-wrap items-center gap-1.5">
              <a href={`/purchase/orders?q=${encodeURIComponent(o.poNumber)}`} target="_blank" rel="noreferrer" className="font-mono text-xs font-semibold text-primary hover:underline">
                {o.poNumber}
              </a>
              <span className={`${PO_BADGE[o.status ?? ''] ?? 'badge-neutral'} text-[10px]`}>{PO_STATUS[o.status ?? ''] ?? o.status}</span>
            </div>
            <div className={small}>
              {fmt(o.receivedQty)} of {fmt(o.qty)} {r.unit} received
              {o.deliveryDate && o.receivedQty + 1e-9 < o.qty ? ` · due ${formatDate(o.deliveryDate)}` : ''}
            </div>
            {o.supplierName && <div className={small}>{o.supplierName}</div>}
          </div>
        ))}
      </div>
    ) : r.onIndent > 0 ? (
      <span className={small}>on the indent, no PO yet</span>
    ) : (
      dash
    )

  const qtyBox = (r: Row) => {
    // Bought already: what is on order, in place of a box nobody needs to touch.
    if (tab === 'buy' && coveredByPo(r))
      return (
        <div className="text-right">
          <div className="text-sm font-semibold tabular-nums text-foreground">
            {fmt(r.ordered)} <span className={small}>{r.unit}</span>
          </div>
          <div className="text-[11px] text-emerald-600">fully on PO</div>
        </div>
      )
    const lock = lockOf(r)
    // Nothing to enter: a dash, and the reason only where the row does not already say it.
    if (lock)
      return (
        <div className="py-1.5 md:text-right">
          <span className="text-muted-foreground">—</span>
          {lock !== 'Nothing in store' && lock !== 'All issued' && <div className={small}>{lock}</div>}
        </div>
      )
    // Stickered: no box to type in — it goes by its sticker, in the issue step above.
    if (tab === 'issue' && isStickered(r))
      return (
        <div className="py-1.5 md:text-right">
          <div className="text-sm font-medium text-foreground">By sticker</div>
          <div className={small}>scan it, or Select sticker</div>
        </div>
      )
    const v = num(qty[tab][r.l.id] ?? '')
    const from = tab !== 'buy' && v > 0 ? [...spread(r, v).entries()] : []
    return (
      <>
        <div className="relative">
          <StepInput
            className="form-input h-9 pr-10 text-right text-sm tabular-nums"
            decimals
            value={qty[tab][r.l.id] ?? ''}
            max={tab === 'buy' ? undefined : r3(Math.min(r.owed, r.free))}
            placeholder="0"
            onValueChange={(x) => set(tab, r.l.id, x)}
            disabled={saving}
            aria-label={`${ariaWord} quantity for ${r.l.item.name}`}
            aria-invalid={v > 0 && !fitsPlaces(v, r.places)}
          />
          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-muted-foreground">{r.unit}</span>
        </div>
        <QtyProblem className="md:text-right" text={v > 0 && !fitsPlaces(v, r.places) ? placesMessage(r.places) : null} />
        {from.length > 0 && (
          <div className={`mt-0.5 text-right ${small}`}>
            from {from.map(([id, q]) => `${r.stores.find((s) => s.id === id)?.name}${from.length > 1 ? ` ${fmt(q)}` : ''}`).join(' + ')}
          </div>
        )}
      </>
    )
  }

  const statusCell = (r: Row) => {
    const st = standing(r)
    const rest = tab === 'buy' && r.orders.length ? (r.free > 0 ? `${fmt(r.free)} ${r.unit} in store now` : null) : st.rest
    // Ready to hand over now: a real button, not the status badge — this row's
    // own Issue, opening the scan window on just this line (FIFO packets, or scan).
    const canIssueNow = tab === 'issue' && st.text === 'In store — issue it'
    const stickered = canIssueNow && isStickered(r)
    // Stickered: its sticker to use first goes straight into the issue step above, the same as
    // scanning it. Only when that sticker is not known yet does the full sticker window open.
    const press = () => void attemptLine(r)
    return (
      <>
        {canIssueNow ? (
          <button type="button" className="btn-primary h-7 px-2.5 text-xs" onClick={press} disabled={saving || drawing}>
            {issuingLineId === r.l.id ? (
              <Loader2 size={13} className="animate-spin" />
            ) : stickered ? (
              <ScanLine size={13} />
            ) : (
              <PackageCheck size={13} />
            )}
            {stickered ? 'Select sticker' : 'Issue'}
          </button>
        ) : (
          <span className={st.cls}>{st.text}</span>
        )}
        {rest && <div className={`mt-1 ${small}`}>{rest}</div>}
        {st.buy > 0 && tab !== 'buy' && (
          <button type="button" className="mt-1 block text-[11px] font-medium text-primary hover:underline" onClick={() => setTab('buy')}>
            Buy {fmt(st.buy)} {r.unit} →
          </button>
        )}
      </>
    )
  }

  const detailsOf = (r: Row) => {
    const buy = standing(r).buy
    const block = 'rounded-lg border border-border bg-card px-3 py-2.5'
    return (
      <div className="space-y-3">
      <div>
        <p className={`mb-1.5 ${mini}`}>Journey</p>
        {journeyOf(r)}
      </div>
      <div className="grid gap-2 text-xs md:grid-cols-3">
        <div className={block}>
          <p className={`mb-1.5 ${mini}`}>Stock by store</p>
          {r.stores.length ? (
            <table className="w-full">
              <thead className="text-[10px] uppercase text-muted-foreground">
                <tr>
                  <th className="py-0.5 text-left font-medium">Store</th>
                  <th className="py-0.5 text-right font-medium">On hand</th>
                  <th className="py-0.5 text-right font-medium">Kept aside</th>
                  <th className="py-0.5 text-right font-medium">Free</th>
                </tr>
              </thead>
              <tbody>
                {r.stores.map((s) => (
                  <tr key={s.id} title={s.holders.join(', ') || undefined}>
                    <td className="py-0.5 text-foreground">{s.name}</td>
                    <td className="py-0.5 text-right tabular-nums">{fmt(s.onHand)}</td>
                    <td className="py-0.5 text-right tabular-nums text-violet-600">{s.others + s.own > 0 ? fmt(s.others + s.own) : '—'}</td>
                    <td className="py-0.5 text-right font-semibold tabular-nums text-foreground">{fmt(s.free)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-muted-foreground">None in any store.</p>
          )}
          {r.stores.some((s) => s.holders.length) && (
            <p className="mt-1 text-muted-foreground">Kept aside for others: {r.stores.flatMap((s) => s.holders).join(', ')}</p>
          )}
        </div>
        <div className={block}>
          <p className={`mb-1.5 ${mini}`}>Purchase orders for this requisition</p>
          {r.orders.length ? (
            <ul className="space-y-1 text-muted-foreground">
              {r.orders.map((o) => (
                <li key={o.poId}>
                  <a href={`/purchase/orders?q=${encodeURIComponent(o.poNumber)}`} target="_blank" rel="noreferrer" className="font-mono font-semibold text-primary hover:underline">
                    {o.poNumber}
                  </a>{' '}
                  · {PO_STATUS[o.status ?? ''] ?? o.status} · {o.supplierName}
                  <br />
                  {fmt(o.receivedQty)} of {fmt(o.qty)} {r.unit} in
                  {o.unitRate ? ` · ${inr(o.unitRate)}/${r.unit}` : ''}
                  {o.deliveryDate ? ` · due ${formatDate(o.deliveryDate)}` : ''}
                  {o.receipts?.length ? ` · ${o.receipts.map((g) => g.grnNumber).join(', ')}` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">{r.onIndent > 0 ? 'On the indent; no PO raised yet.' : 'Not on the indent.'}</p>
          )}
          {r.otherOpen.length > 0 && (
            <p className="mt-1 text-muted-foreground">
              Other open orders for this item: {r.otherOpen.map((o) => `${o.poNumber} (${fmt(o.qty - o.receivedQty)} to come${o.forMr ? `, for ${o.forMr}` : ''})`).join(', ')}
            </p>
          )}
        </div>
        <div className={block}>
          <p className={`mb-1.5 ${mini}`}>Last purchase</p>
          {r.lastBuy ? (
            <p className="text-muted-foreground">
              {r.lastBuy.supplierName} at <b className="text-foreground">{inr(r.lastBuy.unitRate)}/{r.unit}</b> on {r.lastBuy.poNumber}, {formatDate(r.lastBuy.poDate)}
              {buy > 0 ? ` · the shortfall would cost about ${inr(r3(buy * r.lastBuy.unitRate))}` : ''}
            </p>
          ) : (
            <p className="text-muted-foreground">Never bought on a purchase order.</p>
          )}
        </div>
      </div>
      </div>
    )
  }

  const qtyHead = tab === 'issue' ? 'Issue qty' : tab === 'reserve' ? 'Reserve qty' : 'Indent qty'
  const heads: Array<{ label: string; right?: boolean; width?: string }> = [
    { label: 'Item' },
    { label: 'Requested', right: true },
    { label: 'Available', right: true },
    ...(tab === 'buy' ? [{ label: 'Short', right: true }, { label: 'On order', width: '13rem' }] : []),
    { label: qtyHead, right: true, width: '10rem' },
    { label: 'Status' },
  ]
  const td = 'px-3 py-2.5 text-right tabular-nums align-top'
  const mini = 'text-[10px] font-semibold uppercase tracking-wide text-muted-foreground'

  // Items, not quantities: "1 of 4 items ready in store" is one item, whatever its amount.
  // The first box is the quantity; every other box counts items, and says so.
  const allDone = summary.done === summary.items
  // Some of this one item ready, some short, reads as "0 of 1 item" beside "1 partly" —
  // two true things about the one line that sound like they contradict each other. A
  // shared unit says the same fact as a plain quantity instead: how much is ready, of
  // how much is still owed — no item-count needed to make sense of it.
  const readyInUnit = summary.partly > 0 && !!totals.unit
  const boxes: Array<{ n: number; label: string; note: string; icon: LucideIcon; tint: string; num: string; buy?: boolean; bar?: number; unit?: string }> = [
    {
      n: readyInUnit ? totals.free : summary.ready,
      unit: readyInUnit ? totals.unit! : undefined,
      label: 'In store, in full',
      note: readyInUnit
        ? `of ${fmt(totals.owed)} ${totals.unit} still owed — the rest is short`
        : summary.partly
          ? summary.partlyText
          : summary.ready
            ? 'scan or pick a sticker to issue it'
            : 'nothing in full yet',
      icon: Warehouse,
      tint: 'bg-emerald-500/15 text-emerald-600',
      num: 'text-emerald-600',
    },
    {
      n: summary.toBuy,
      label: 'Short — to buy',
      note: summary.toBuy ? 'not on the indent yet' : 'nothing left to buy',
      icon: ShoppingBag,
      tint: 'bg-red-500/15 text-red-500',
      num: 'text-red-500',
      buy: true,
    },
    {
      n: summary.withPurchase,
      label: 'With Purchase',
      note: summary.purchaseText || 'nothing waiting on Purchase',
      icon: FileText,
      tint: 'bg-sky-500/15 text-sky-600',
      num: 'text-sky-600',
    },
    {
      n: summary.done,
      label: 'Issued in full',
      // In pieces when the items share a unit, so it reads against the first box.
      note: totals.unit
        ? `${fmt(totals.issued)} of ${fmt(totals.asked)} ${totals.unit} issued`
        : allDone
          ? 'everything handed over'
          : `${summary.pending} ${itemsWord(summary.pending)} still to give`,
      icon: allDone ? CheckCircle2 : CircleAlert,
      tint: allDone ? 'bg-emerald-500/15 text-emerald-600' : 'bg-amber-500/15 text-amber-600',
      num: allDone ? 'text-emerald-600' : 'text-foreground',
      bar: totals.unit && totals.asked > 0 ? totals.issued / totals.asked : summary.items ? summary.done / summary.items : 0,
    },
  ]

  // What the quantity column adds up to on the open tab.
  const enteredTotal = r3(
    rows.reduce((t, r) => t + (tab === 'buy' && coveredByPo(r) ? r.ordered : lockOf(r) ? 0 : num(qty[tab][r.l.id] ?? '') || 0), 0),
  )
  // Issue tab, nothing typed: what to do instead, said for what is actually waiting.
  const waiting = rows.filter((r) => !lockOf(r))
  const nothingTyped = !waiting.length
    ? 'Nothing here can be issued now.'
    : waiting.every(isStickered)
      ? 'Stickered items are issued by their sticker: scan it, or press Select sticker on its row.'
      : waiting.some(isStickered)
        ? 'Scan or select the stickered items; type how much of the others and press Review & Issue.'
        : 'Enter a quantity to issue.'

  const facts = (flat: boolean) => (
    <>
          <Fact flat={flat} label="For order" sub={mr.so?.customer.name}>
            {mr.so ? (
              <a href={`/sales/orders?q=${encodeURIComponent(mr.so.soNumber)}`} target="_blank" rel="noreferrer" className="font-mono text-primary hover:underline">
                {mr.so.soNumber}
              </a>
            ) : (
              'No sales order'
            )}
          </Fact>
          <Fact flat={flat} label="Manufacturing order" sub={shared.style ? `style ${shared.style}` : null}>
            {mo ? (
              <a href={`/production/orders?open=${mo.id}`} target="_blank" rel="noreferrer" className="font-mono text-primary hover:underline">
                {mo.moNumber}
              </a>
            ) : (
              'Not from an MO'
            )}
          </Fact>
          <Fact
            flat={flat}
            label="Department asking"
            sub={shared.purpose && shared.purpose.toLowerCase() !== mr.department.name.toLowerCase() ? forText(shared.purpose) : null}
          >
            {mr.department.name}
          </Fact>
          <Fact flat={flat} label="From store">{shared.store ?? 'Different stores — see each item'}</Fact>
          <Fact flat={flat} label="Raised by" sub={formatDate(mr.requestDate)}>
            {mr.raisedBy?.name ?? '—'}
          </Fact>
          <Fact flat={flat} label="Approved by">{mr.approvedBy?.name ?? 'Not yet'}</Fact>
          <Fact flat={flat} label="Needed by" sub={dueIn} bad={late}>
            {mr.requiredDate ? formatDate(mr.requiredDate) : 'Not given'}
          </Fact>
    </>
  )
  // Where it stands, in one line (26 Dec 2026, the owner: one progress line, not five boxes).
  const progressLine = data
    ? (() => {
          const live = rows.filter((r) => r.owed > 0)
          const needsStickers = live.filter((r) => loose.some((x) => x.lineId === r.l.id) && !r.stores.some((s) => s.packN > 0 && s.free > 0)).length
          const short = live.filter((r) => r.free + 1e-9 < r.owed).length
          const bar = totals.unit && totals.asked > 0 ? totals.issued / totals.asked : summary.items ? summary.done / summary.items : 0
          const bits: Array<{ n: number; text: string; dot: string }> = [
            { n: summary.ready, text: `of ${summary.items} ${itemsWord(summary.items)} in store, in full`, dot: 'bg-emerald-500' },
            { n: needsStickers, text: needsStickers === 1 ? 'needs stickers' : 'need stickers', dot: 'bg-amber-500' },
            { n: short, text: 'short', dot: 'bg-red-500' },
            { n: summary.withPurchase, text: 'with Purchase', dot: 'bg-sky-500' },
            { n: summary.done, text: 'issued in full', dot: 'bg-primary' },
          ]
          return (
            <>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm">
                {bits
                  .filter((b, i) => i === 0 || b.n > 0)
                  .map((b) => (
                    <span key={b.text} className="inline-flex items-center gap-1.5">
                      <span className={`h-2 w-2 rounded-full ${b.n > 0 ? b.dot : 'bg-secondary'}`} aria-hidden />
                      <b className="font-semibold tabular-nums text-foreground">{b.n}</b>
                      <span className="text-muted-foreground">{b.text}</span>
                    </span>
                  ))}
                {totals.unit && (
                  <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                    {fmt(totals.issued)} of {fmt(totals.asked)} {totals.unit} issued
                  </span>
                )}
              </div>
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-secondary" aria-hidden>
                <div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, Math.round(bar * 100))}%` }} />
              </div>
            </>
          )
        })()
    : null
  const summarySection = (
    <>
      {/* What it is for, who has had a hand in it, and where it stands — one section, read top to
          bottom, rather than three boxes competing for the eye. */}
      <Section icon={ClipboardList} title="Requisition summary">
        <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-7 lg:gap-x-0 lg:divide-x lg:divide-border">{facts(false)}</div>
        {note && (
          <p className="mt-3 border-t border-border pt-2 text-sm">
            <span className="text-muted-foreground">Note: </span>
            <span className="text-foreground">{note}</span>
          </p>
        )}
        {progressLine && <div className="mt-4 border-t border-border pt-3">{progressLine}</div>}
      </Section>
    </>
  )
  type MrEvent = NonNullable<typeof data>['events'][number]
  const eventWhat = (e: MrEvent) =>
    e.action === 'CREATE'
      ? 'raised it'
      : e.action === 'APPROVE'
        ? 'approved it'
        : e.action === 'REJECT'
          ? 'refused it'
          : e.linkedMo
            ? `linked it to ${e.linkedMo}`
            : e.handedOver?.length
              ? `issued ${e.handedOver.join(', ')}`
              : e.reservedNow?.length
                ? `kept aside ${e.reservedNow.join(', ')}`
                : e.plan
                  ? 'changed the indent'
                  : e.closeReason
                    ? `closed it: ${e.closeReason}`
                    : 'updated it'
  const historySection = (
    <>
      {/* What has happened so far, folded away. */}
      {data && data.events.length > 0 && (
        <div className="rounded-xl border border-border bg-card">
          <button
            type="button"
            onClick={() => setShowHistory((x) => !x)}
            aria-expanded={showHistory}
            className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left hover:bg-secondary/40"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10">
              <History size={15} className="text-primary" />
            </span>
            <span className="text-[15px] font-semibold text-foreground">History</span>
            <span className="text-xs font-normal text-muted-foreground">({data.events.length})</span>
            {showHistory ? (
              <ChevronUp size={15} className="ml-auto shrink-0 text-muted-foreground" />
            ) : (
              <ChevronDown size={15} className="ml-auto shrink-0 text-muted-foreground" />
            )}
          </button>
          {showHistory && (
            <ol className="space-y-1.5 border-t border-border px-4 py-3">
              {data.events.map((e, i) => {
                const what = eventWhat(e)
                return (
                  <li key={i} className="flex gap-3 text-xs">
                    <span className="w-28 shrink-0 tabular-nums text-muted-foreground">{when(e.at)}</span>
                    <span className="text-foreground">
                      <b className="font-semibold">{e.who}</b> {what}
                    </span>
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      )}
    </>
  )

  const panelBlock = (title: string, body: ReactNode) => (
    <section className="border-border border-b px-4 py-4 last:border-b-0">
      <h4 className="text-muted-foreground mb-3 text-[11px] font-semibold uppercase tracking-wide">{title}</h4>
      {body}
    </section>
  )
  const detailsPanel = showDetails && data && (
    <SidePanel icon={ClipboardList} title="Requisition details" subtitle={`${mr.mrNumber} · ${mr.department.name}`} onClose={() => setShowDetails(false)} data-issue-details>
      {panelBlock('Summary', <div className="grid grid-cols-2 gap-x-4 gap-y-3.5 text-sm">{facts(true)}</div>)}
      {note && panelBlock('Note', <p className="text-foreground text-sm">{note}</p>)}
      {progressLine && panelBlock('Where it stands', progressLine)}
      {panelBlock(`Phone issue lists (${data.issueLists?.length ?? 0})`, <IssueListsBlock lists={data.issueLists ?? []} />)}
      {panelBlock(
        `History (${data.events.length})`,
        data.events.length ? (
          <ol className="border-border relative ml-1.5 space-y-3 border-l pl-4">
            {data.events.map((e, i) => (
              <li key={i} className="relative">
                <span className="bg-primary ring-card absolute -left-[21px] top-1.5 h-2 w-2 rounded-full ring-4" aria-hidden />
                <p className="text-foreground text-sm">
                  <b className="font-semibold">{e.who}</b> {eventWhat(e)}
                </p>
                <p className="text-muted-foreground text-xs tabular-nums">{when(e.at)}</p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-muted-foreground text-sm">Nothing yet.</p>
        ),
      )}
    </SidePanel>
  )

  /** The header's second line on one line, the whole of it on hover: the header keeps one height on every screen. */
  const oneLine = (s: string) => (
    <span className="block truncate" title={s}>
      {s}
    </span>
  )

  // The window's three screens, at its top (29 Dec 2026, the owner: "move Not enough in store? Reserve stock, Raise
  // indent to the top as separate toggleable screens"): the same tabs on each, so any one is a press away.
  const screenTabs = (
    <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="What to do with this requisition" data-screen-tabs>
      {TABS.map((t, i) => {
        const count = !data ? 0 : t.key === 'issue' ? summary.ready : t.key === 'buy' ? summary.toBuy : 0
        const on = tab === t.key
        return (
          <Fragment key={t.key}>
            {i === 1 && <span className="text-muted-foreground ml-1 text-sm sm:ml-3">Not enough in store?</span>}
            <button
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => {
                setTab(t.key)
                setError(null)
              }}
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-sm font-medium transition-colors ${
                on ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-card text-foreground hover:border-primary/50'
              }`}
              data-screen-tab={t.key}
            >
              <t.icon size={15} className="shrink-0" />
              {t.label}
              {count > 0 && (
                <span className={`rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${t.key === 'buy' ? 'bg-red-500/15 text-red-500' : 'bg-emerald-500/15 text-emerald-600'}`}>{count}</span>
              )}
            </button>
          </Fragment>
        )
      })}
    </div>
  )

  // ─── The Issue tab: three steps (28 Dec 2026, the owner's designs) ───
  // Read through a cast, so the other tabs' layout below keeps its own Issue-tab branches as they were.
  const issueView = (tab as ProcessTab) === 'issue'
  const materials = (n: number) => `${n} ${n === 1 ? 'material' : 'materials'}`
  const going = issueView ? goingRows(cart, rows, wayOf) : []
  /** The footer's line: the next material that still needs something, or what is ready. */
  const nextNote = (() => {
    if (!issueView || !data || step !== 'choose' || needsMo || !canIssue) return null
    const left = (r: Row) => r3(r.owed - enteredOf(cart, r, wayOf(r)))
    const open = rows.filter((r) => r.owed > 0 && r.free > 0 && !skipped.has(r.l.id))
    const part = open.find((r) => cart.selected[r.l.id] && enteredOf(cart, r, wayOf(r)) > 0 && left(r) > 1e-9)
    const todo = open.find((r) => enteredOf(cart, r, wayOf(r)) <= 0)
    const n = part ?? todo
    if (n) return `Next: ${n.l.item.name} needs ${fmt(left(n))} ${n.unit}`
    return going.length ? `${materials(going.length)} ready to issue` : null
  })()
  const slipHref = `/print/material-issue/${mr.id}`
  /** What is still owed once the slip goes: "MESSI 45.4 mtr". */
  const stillNeeded = (() => {
    if (!slip) return []
    const goes = new Map<string, number>()
    for (const x of slip.body.stickers) goes.set(x.lineId, (goes.get(x.lineId) ?? 0) + x.qty)
    for (const x of slip.body.lines) goes.set(x.lineId, (goes.get(x.lineId) ?? 0) + x.issueQty)
    return rows
      .map((r) => ({ r, left: r3(r.owed - (goes.get(r.l.id) ?? 0)) }))
      .filter((x) => x.left > 1e-9)
      .map((x) => `${x.r.l.item.name} ${fmt(x.left)} ${x.r.unit}`)
  })()
  // What the store person now collects, and the QR that takes the list to their phone (29 Dec 2026, the owner).
  const collect = issueView && step === 'choose' && canIssue && !needsMo ? cart.body(rows, wayOf) : null
  const collectN = collect ? collect.stickers.length + collect.lines.length : 0
  const scannedN = collect ? cart.picks.filter((p) => p.via === 'scan' && collect.stickers.some((s) => s.packageId === p.packageId)).length : 0
  const collectBar =
    collect && collectN > 0 ? (
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-collect-bar>
        <span className="text-foreground flex items-center gap-1.5 text-sm font-medium">
          <Package size={15} className="text-primary" /> To collect: {collectN} {collectN === 1 ? 'box' : 'boxes'} · {materials(going.length)}
        </span>
        {collect.stickers.length > 0 && (
          <span className={`badge ${scannedN >= collect.stickers.length ? 'badge-success' : 'badge-neutral'}`}>
            {scannedN} of {collect.stickers.length} scanned
          </span>
        )}
        {nextNote && <span className="text-muted-foreground">{nextNote}</span>}
      </span>
    ) : null
  // The list taken to the racks on the store phone: each box checked there, and issued from the phone.
  // The list kept for the phone, and its QR shown (29 Dec 2026, the owner: one QR for the whole issue).
  const openPhone = async () => {
    if (!collect || !collectN || makingList) return
    // Stock with no sticker cannot be checked on the phone: it goes with the desk's reason, picked here first.
    const noWhyYet = going.find((r) => wayOf(r) === 'qty' && byQuantity.has(r.l.id) && collect.lines.some((l) => l.lineId === r.l.id && !l.unscannedReason))
    if (noWhyYet) return setError(`${noWhyYet.l.item.name.trim()} has no sticker in store: pick why it goes without one, or make its stickers first.`)
    setMakingList(true)
    setError(null)
    try {
      const res = await api.post<{ data: { id: string; ref: string; qr: Record<string, string> } }>(`/inventory/requisitions/${mr.id}/pick-lists`, collect)
      const stickers = collect.stickers.flatMap((s) => {
        const p = cart.picks.find((x) => x.packageId === s.packageId)
        return p ? [{ code: p.code, qr: res.data.qr?.[s.packageId], number: p.code.match(/\d{4}-\d{5}$/)?.[0] ?? p.code, item: p.item.trim(), qty: s.qty, unit: p.unit, scanned: p.via === 'scan', store: p.store }] : []
      })
      const loose = collect.lines.map((l) => {
        const line = mr.lines.find((x) => x.id === l.lineId)
        return { item: line?.item.name.trim() ?? '', qty: l.issueQty, unit: rows.find((r) => r.l.id === l.lineId)?.unit ?? '' }
      })
      setPhoneQr({ url: pickLinkFor(mr.id, res.data.id), listRef: res.data.ref, packages: collectN, materials: going.length, stickers, loose })
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not make the list for the phone. Try again.')
    } finally {
      setMakingList(false)
    }
  }
  const phoneButton =
    collect && collectN > 0 ? (
      <button
        type="button"
        className="btn-secondary"
        title="Take this list to the racks on the store phone: one QR for the whole list; check the boxes there and press Issue on the phone"
        onClick={() => void openPhone()}
        disabled={makingList}
        data-phone-qr-open
      >
        {makingList ? <Loader2 size={15} className="animate-spin" /> : <Smartphone size={15} />} Issue from phone
      </button>
    ) : null
  const issuePrimary =
    step === 'done' ? (
      <button type="button" className="btn-primary" onClick={onClose}>
        Done
      </button>
    ) : (
      <button type="button" className="btn-primary" onClick={() => void attemptAll()} disabled={saving || drawing || loading || !data} data-issue-check-slip>
        {drawing ? <Loader2 size={15} className="animate-spin" /> : <current.icon size={15} />}
        Check slip{going.length ? ` · ${materials(going.length)}` : ''}
      </button>
    )

  if (issueView)
    return (
      <FormFrame
        icon={current.icon}
        title="Issue material"
        subtitle={oneLine(`${mr.mrNumber} · asked by ${mr.department.name} · ${materials(mr.lines.length)}${mo ? ` · ${mo.moNumber}` : ''}${mr.so ? ` · ${mr.so.customer.name}` : ''}`)}
        width="max-w-none"
        // Full height on every screen (31 Dec 2026, the owner: "make the Issue from Store screen the same height as
        // the Reserve Stock screen"): switching between Issue, Reserve and Raise indent never moves or resizes the
        // window, and the details panel has room whatever is left to issue.
        className="h-full"
        sheet
        headerExtra={
          <>
            <IssueStepper step={step} className="mr-3 hidden lg:flex" />
            {data && (
              <button
                type="button"
                className={`btn-secondary h-9 ${showDetails ? 'border-primary text-primary' : ''}`}
                onClick={() => setShowDetails((x) => !x)}
                aria-expanded={showDetails}
                data-issue-details-toggle
              >
                <ClipboardList size={15} /> <span className="hidden sm:inline">Details &amp; history</span>
                <ChevronDown size={14} className={`transition-transform ${showDetails ? 'rotate-180' : ''}`} />
              </button>
            )}
          </>
        }
        primary={issuePrimary}
        primaryInHeader={false}
        primaryInFooter={step !== 'check'}
        footer={step === 'choose' ? phoneButton : null}
        footerNote={step === 'check' ? 'Check the slip, then press Issue. Nothing has left the store yet.' : collectBar ?? nextNote}
        error={step === 'choose' ? error : null}
        onClose={onClose}
        busy={saving}
      >
        <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1 space-y-4">
        {switcher}
        {step === 'choose' && screenTabs}
        <IssueStepper step={step} className="lg:hidden" />
        {phoneQr && (
          <IssuePhoneQr
            mrId={mr.id}
            mrNumber={mr.mrNumber}
            {...phoneQr}
            onClose={() => setPhoneQr(null)}
            onIssued={() => {
              // Issued on the phone: the list here is done with; the figures read again.
              setPhoneQr(null)
              cart.reset()
              setSkipped(new Set())
              setNotice('Issued from the phone: each sticker\'s quantity went down.')
              onDone('Issued from the phone.')
              void read()
            }}
          />
        )}
        {step === 'choose' && undecidedNote}
        {needsMo && mr.so && (
          <LinkMoBox
            mrId={mr.id}
            mrNumber={mr.mrNumber}
            so={mr.so}
            onLinked={(m, message) => {
              setLinkedMo(m)
              setNotice(message)
              onDone(message)
            }}
          />
        )}
        {notice && step === 'choose' && (
          <div className="flex items-start gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-foreground">
            <CheckCircle2 size={17} className="mt-0.5 shrink-0 text-emerald-600" />
            <span className="min-w-0 flex-1">{notice}</span>
          </div>
        )}
        {step === 'choose' && data && !needsMo && canIssue && mo && (
          <MoMaterialWarning moNumber={mo.moNumber} out={moOut.filter((x) => rows.some((r) => r.owed > 0 && r.l.item.id === x.itemId))} about="jobWork" />
        )}
        {/* The MO no longer takes stock from the central pool by itself (completed, closed, a draft, or on hold). */}
        {step === 'choose' && data?.mo && !data.mo.autoMoves && summary.pending > 0 && (
          <div className="flex flex-wrap items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3" data-issue-mo-rule>
            <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-500" />
            <div className="min-w-0 flex-1 text-sm text-foreground">
              {data.mo.onHold ? (
                <>
                  <p className="font-semibold">
                    {data.mo.moNumber} is on hold{data.mo.holdReason ? ` (${data.mo.holdReason})` : ''}.
                  </p>
                  <p className="text-muted-foreground">Nothing from the central pool goes to it until the MO is resumed. Stock already assigned to {data.mo.brand} can still be issued.</p>
                </>
              ) : (
                <>
                  <p className="font-semibold">
                    {data.mo.moNumber} is {data.mo.words}, so stock from the central pool no longer goes to it by itself.
                  </p>
                  <p className="text-muted-foreground">
                    Stock already assigned to {data.mo.brand} can be issued. For the rest, assign it to {data.mo.brand} in Brand Stock first (someone else approves it), then issue.
                  </p>
                </>
              )}
            </div>
            {data.mo.onHold && mo ? (
              <a href={`/production/orders?open=${mo.id}`} target="_blank" rel="noreferrer" className="btn-secondary h-9 shrink-0">
                Open {data.mo.moNumber}
              </a>
            ) : (
              <a href="/inventory/brand-stock" target="_blank" rel="noreferrer" className="btn-secondary h-9 shrink-0">
                Open Brand Stock
              </a>
            )}
          </div>
        )}
        {!data ? (
          <IssueLoading />
        ) : step === 'check' && slip ? (
          <IssueCheck
            sheet={slip.sheet}
            count={new Set([...slip.body.stickers.map((x) => x.lineId), ...slip.body.lines.map((x) => x.lineId)]).size}
            stillNeeded={stillNeeded}
            busy={saving}
            error={saveError}
            onIssue={() => void saveAll(slip.body)}
            onBack={() => {
              setStep('choose')
              setSaveError(null)
            }}
          />
        ) : step === 'done' && issued ? (
          <IssueDone
            message={issued.message}
            slipHref={slipHref}
            toPrint={issued.toPrint}
            allDone={issued.allDone}
            count={rows.length}
            department={mr.department.name}
            onMore={() => {
              setIssued(null)
              setNotice(null)
              setStep('choose')
            }}
          />
        ) : summary.pending === 0 ? (
          <IssueAllDone count={rows.length} department={mr.department.name} slipHref={slipHref} />
        ) : (
          <IssueChoose
            mrId={mr.id}
            rows={rows}
            cart={cart}
            byQuantity={byQuantity}
            wayOf={wayOf}
            waysOf={waysOf}
            loose={loose}
            canIssue={canIssue && !needsMo}
            blockedWhy={needsMo ? `Link ${mr.mrNumber} to its MO at the top; then it is issued here as usual.` : 'You raised or approved this requisition, so somebody else in the store issues it.'}
            active={activeLine ?? rows.find((r) => r.owed > 0 && r.free > 0)?.l.id ?? rows.find((r) => r.owed > 0)?.l.id ?? null}
            onActive={setActiveLine}
            phoneItem={phoneItem}
            onPhoneItem={setPhoneItem}
            onAllAtOnce={collectN > 1 ? () => void openPhone() : undefined}
            skipped={skipped}
            onSkip={skip}
            onMakeStickers={(r, stock) =>
              setLabelFor({
                r,
                stock,
                target: {
                  itemId: r.l.item.id,
                  item: r.l.item.name,
                  itemCode: r.l.item.code,
                  designNo: r.l.item.designNo,
                  color: r.l.item.color,
                  styleId: r.l.item.styleId,
                  unit: r.unit,
                  warehouseId: stock.warehouseId,
                  store: stock.store,
                  ownership: r.theirs ? 'CUSTOMER_OWNED' : 'OWNED',
                  ownerCustomerId: r.theirs ? (r.l.ownerCustomer?.id ?? null) : null,
                  owner: r.theirs ? (r.l.ownerCustomer?.name ?? null) : null,
                  // The lot it came in with: its stickers carry it, never a typed one.
                  lotNo: stock.lotNo ?? null,
                  lotLocked: !!stock.lotNo,
                  packType: stock.packType,
                  perPack: stock.perPack,
                  max: stock.qty,
                },
              })
            }
            onReserve={() => {
              setTab('reserve')
              setError(null)
            }}
            onIndent={() => {
              setTab('buy')
              setError(null)
            }}
          />
        )}
        {/* Stock with no sticker yet: its stickers made over this window, printed, and put on the line straight after. */}
        {labelFor && (
          <InwardStickers
            targets={[labelFor.target]}
            onClose={() => setLabelFor(null)}
            onDone={(message) => {
              const { r, stock } = labelFor
              setLabelFor(null)
              setNotice(message)
              onDone(message)
              void read().then(() => fillLine(mr.id, cart, r, [stock.warehouseId]))
            }}
          />
        )}
        </div>
        {detailsPanel}
        </div>
      </FormFrame>
    )

  return (
    <FormFrame
      icon={current.icon}
      title={mr.mrNumber}
      subtitle={oneLine(`${mr.department.name} asked for ${mr.lines.length} ${mr.lines.length === 1 ? 'item' : 'items'}${mo ? ` for ${mo.moNumber}` : ''}${mr.so ? ` · ${mr.so.customer.name}` : ''}`)}
      width="max-w-none"
      // The same full height as the Issue screen, so switching screens keeps the window where it is.
      className="h-full"
      sheet
      primary={saveButton}
      primaryInHeader={false}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Close
        </button>
      }
      footerNote={
        tab === 'issue' && data
          ? (() => {
              const what = cart.summary(rows, wayOf)
              const stop = cart.problemOf(rows, wayOf)
              return what && !stop ? `${what} will be issued when you press Review & Issue.` : (stop?.text ?? null)
            })()
          : check.problems[0] ??
        (check.work.length
          ? `${
              check.work.length <= 2
                ? check.work.map((w) => `${w.r.l.item.name}${itemShade(w.r.l.item) ? `, ${itemShade(w.r.l.item)}` : ''} (${fmt(w.v)} ${w.r.unit})`).join(' and ')
                : `${check.work.length} items`
            } will be ${tab === 'issue' ? 'issued' : tab === 'reserve' ? 'kept aside' : 'put on the indent'} when you press ${current.button}.`
          : tab === 'issue'
            ? nothingTyped
            : 'Nothing changed yet.')
      }
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {switcher}
      {screenTabs}
      {undecidedNote}
      {needsMo && mr.so && (
        <LinkMoBox
          mrId={mr.id}
          mrNumber={mr.mrNumber}
          so={mr.so}
          onLinked={(m, message) => {
            setLinkedMo(m)
            setNotice(message)
            onDone(message)
          }}
        />
      )}
      {summarySection}

      {/* The work: three forms, one tab each, heading the items they act on. */}
      <div className="rounded-xl border border-border bg-card">
        <div className="flex items-center gap-2.5 border-b border-border px-4 py-2.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10">
            <Package size={15} className="text-primary" />
          </span>
          <h3 className="text-[15px] font-semibold text-foreground">Materials</h3>
          <span className="ml-auto text-xs text-muted-foreground">
            {mr.lines.length} {mr.lines.length === 1 ? 'item' : 'items'}
          </span>
        </div>

        <div className="space-y-3 border-b border-border px-4 py-3">
          <p className="text-xs text-muted-foreground">{current.what}</p>
          {tab === 'buy' && data && (() => {
            const short = rows.filter((r) => r.owed > 0 && !r.theirs && shortOf(r) > 0)
            if (!short.length || !short.every(coveredByPo)) return null
            const pos = [...new Map(short.flatMap((r) => r.orders).map((o) => [o.poId, o])).values()]
            return (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-foreground">
                <CheckCircle2 size={16} className="shrink-0 text-emerald-600" />
                Everything short is already on order — nothing more to buy.
                {pos.map((o) => (
                  <span key={o.poId} className="inline-flex items-center gap-1.5">
                    <a href={`/purchase/orders?q=${encodeURIComponent(o.poNumber)}`} target="_blank" rel="noreferrer" className="font-mono text-xs font-semibold text-primary hover:underline">
                      {o.poNumber}
                    </a>
                    <span className={`${PO_BADGE[o.status ?? ''] ?? 'badge-neutral'} text-[10px]`}>{PO_STATUS[o.status ?? ''] ?? o.status}</span>
                    {o.deliveryDate && <span className={small}>due {formatDate(o.deliveryDate)}</span>}
                  </span>
                ))}
              </p>
            )
          })()}
          {/* A scan's own confirmation is the scan box's green panel; said here only once that box has gone (all issued). */}
          {notice && (
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-foreground">
              <CheckCircle2 size={17} className="mt-0.5 shrink-0 text-emerald-600" />
              <span className="min-w-0 flex-1">{notice}</span>
              {/* A sticker part used keeps its code with less on it; a part cut off a roll has a sticker of its own. */}
              {toPrint && toPrint.balance.length > 0 && (
                <button type="button" className="btn-secondary h-8 px-2.5 text-xs" onClick={() => printLabels(toPrint.balance, openPrintTab())}>
                  Reprint with balance ({toPrint.balance.length})
                </button>
              )}
              {toPrint && toPrint.fresh.length > 0 && (
                <button type="button" className="btn-secondary h-8 px-2.5 text-xs" onClick={() => printLabels(toPrint.fresh, openPrintTab())}>
                  Print new stickers ({toPrint.fresh.length})
                </button>
              )}
            </div>
          )}
          {tab === 'issue' &&
            data &&
            (needsMo ? (
              <p className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-foreground">
                <AlertTriangle size={17} className="mt-0.5 shrink-0 text-amber-500" />
                Link it to its MO at the top; then it is issued here as usual. You can still keep items aside and buy.
              </p>
            ) : !canIssue ? (
              <p className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-foreground">
                <AlertTriangle size={17} className="mt-0.5 shrink-0 text-amber-500" />
                You raised or approved this requisition, so somebody else in the store issues it. You can still keep items aside and buy.
              </p>
            ) : summary.pending === 0 ? (
              <div className="flex items-center gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3.5 py-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600">
                  <CheckCircle2 size={18} />
                </span>
                <p className="text-sm font-medium text-foreground">Everything on this requisition has been issued.</p>
              </div>
            ) : summary.ready + summary.partly > 0 ? null : (
              <div className="rounded-lg border border-dashed border-border bg-secondary/40 px-4 py-3 text-sm">
                <p className="font-medium text-foreground">Nothing on this requisition is in the store yet, so there is nothing to issue.</p>
                <p className="mt-0.5 text-muted-foreground">
                  {summary.toBuy > 0 ? (
                    <>
                      Put what is short on the indent for Purchase.{' '}
                      <button type="button" className="font-medium text-primary hover:underline" onClick={() => setTab('buy')}>
                        Raise indent →
                      </button>
                    </>
                  ) : (
                    'It is with Purchase. Issue it here when the goods come in.'
                  )}
                </p>
              </div>
            ))}
        </div>

        {tab === 'issue' && data && !needsMo && canIssue && mo && (
          <div className="border-b border-border px-4 py-3">
            <MoMaterialWarning moNumber={mo.moNumber} out={moOut.filter((x) => rows.some((r) => r.owed > 0 && r.l.item.id === x.itemId))} about="jobWork" />
          </div>
        )}
        {!data ? (
          <p className="px-3 py-10 text-center text-sm text-muted-foreground">Reading the stock…</p>
        ) : tab === 'issue' ? (
          <div className="px-4 py-3">
            <IssueLines
              mrId={mr.id}
              rows={rows}
              cart={cart}
              bySticker={bySticker}
              byQuantity={byQuantity}
              wayOf={wayOf}
              waysOf={waysOf}
              loose={loose}
              canIssue={canIssue && !needsMo}
              blockedWhy={needsMo ? 'Link it to its MO first' : 'Someone else in the store issues it'}
              onBuy={() => setTab('buy')}
              onMakeStickers={(r, stock) =>
                setLabelFor({
                  r,
                  stock,
                  target: {
                    itemId: r.l.item.id,
                    item: r.l.item.name,
                    itemCode: r.l.item.code,
                    designNo: r.l.item.designNo,
                    color: r.l.item.color,
                    styleId: r.l.item.styleId,
                    unit: r.unit,
                    warehouseId: stock.warehouseId,
                    store: stock.store,
                    ownership: r.theirs ? 'CUSTOMER_OWNED' : 'OWNED',
                    ownerCustomerId: r.theirs ? (r.l.ownerCustomer?.id ?? null) : null,
                    owner: r.theirs ? (r.l.ownerCustomer?.name ?? null) : null,
                    // The lot it came in with: its stickers carry it, never a typed one.
                    lotNo: stock.lotNo ?? null,
                    lotLocked: !!stock.lotNo,
                    packType: stock.packType,
                    perPack: stock.perPack,
                    max: stock.qty,
                  },
                })
              }
            />
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead className="bg-secondary text-[11px] uppercase tracking-wide text-muted-foreground">
                  <tr>
                    {heads.map((h) => (
                      <th key={h.label} className={`px-3 py-2.5 font-semibold ${h.right ? 'text-right' : 'text-left'}`} style={h.width ? { width: h.width } : undefined}>
                        {h.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody data-grid>
                  {rows.map((r) => (
                    <Fragment key={r.l.id}>
                      <tr data-grid-row className="border-t border-border transition-colors hover:bg-secondary/20">
                        <td className="px-3 py-2.5 align-top">{itemCell(r)}</td>
                        <td className={td}>{neededCell(r)}</td>
                        <td className={td}>{storeCell(r)}</td>
                        {tab === 'buy' && (
                          <>
                            <td className={td}>{shortCell(r)}</td>
                            <td className="px-3 py-2.5 align-top">{orderCell(r)}</td>
                          </>
                        )}
                        <td className="px-3 py-1.5 align-top">{qtyBox(r)}</td>
                        <td className="px-3 py-2.5 align-top">{statusCell(r)}</td>
                      </tr>
                      {open[r.l.id] && (
                        <tr className="border-t border-border/60 bg-secondary/40">
                          <td colSpan={heads.length} className="px-4 py-3">
                            {detailsOf(r)}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
                {/* The same figures added up, so the table reads against the boxes at the top. */}
                {totals.unit && rows.length > 1 && (
                  <tfoot>
                    <tr className="border-t-2 border-border bg-secondary/40">
                      <td className="px-3 py-2.5 font-semibold text-foreground">
                        Total <span className={small}>· {rows.length} items</span>
                      </td>
                      <td className={td}>
                        <span className="font-semibold text-foreground">{fmt(totals.asked)}</span> <span className={small}>{totals.unit}</span>
                      </td>
                      <td className={td}>
                        <span className="font-semibold text-foreground">{fmt(totals.free)}</span> <span className={small}>{totals.unit}</span>
                      </td>
                      {tab === 'buy' && (
                        <>
                          <td className={td}>{totals.short > 0 ? <span className="font-semibold text-foreground">{fmt(totals.short)}</span> : dash}</td>
                          <td className="px-3 py-2.5 align-top tabular-nums">
                            {totals.ordered > 0 ? (
                              <>
                                <span className="font-semibold text-foreground">{fmt(totals.ordered)}</span> <span className={small}>{totals.unit} on PO</span>
                              </>
                            ) : (
                              dash
                            )}
                          </td>
                        </>
                      )}
                      <td className={td}>
                        {enteredTotal > 0 ? (
                          <>
                            <span className="font-semibold text-foreground">{fmt(enteredTotal)}</span> <span className={small}>{totals.unit}</span>
                          </>
                        ) : (
                          dash
                        )}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {/* On a phone, one card per item. */}
            <div className="divide-y divide-border md:hidden">
              {rows.map((r) => (
                <div key={r.l.id} className="space-y-2.5 px-3 py-3">
                  <div>{itemCell(r)}</div>
                  <div className={`grid gap-2 ${tab === 'buy' ? 'grid-cols-3' : 'grid-cols-2'}`}>
                    <div>
                      <div className={mini}>Requested</div>
                      {neededCell(r)}
                    </div>
                    <div>
                      <div className={mini}>Available</div>
                      {storeCell(r)}
                    </div>
                    {tab === 'buy' && (
                      <div>
                        <div className={mini}>Short</div>
                        {shortCell(r)}
                        {(r.ordered > 0 || r.onIndent > 0) && <div className="mt-0.5">{orderCell(r)}</div>}
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-2 items-start gap-3">
                    <div>
                      <div className={mini}>{qtyHead}</div>
                      {qtyBox(r)}
                    </div>
                    <div>
                      <div className={mini}>Status</div>
                      {statusCell(r)}
                    </div>
                  </div>
                  {open[r.l.id] && <div className="rounded-lg bg-secondary/40 px-3 py-2">{detailsOf(r)}</div>}
                </div>
              ))}
            </div>
          </>
        )}
        <p className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
          {tab === 'issue'
            ? 'Stickers go oldest first in each store; a newer one goes first only with the store manager\'s reason.'
            : tab === 'reserve'
              ? 'Reserve stock is the total to hold for the item. Change it, or set 0 to let it go.'
              : 'The indent quantity is the total to buy for the item. It replaces what is on the indent, and cannot go below what is already on a PO.'}
        </p>
      </div>

      {historySection}
      {/* Stock with no sticker yet: its stickers made over this window (26 Dec 2026, the owner), printed,
          and put on the line straight after, oldest first. */}
      {labelFor && (
        <InwardStickers
          targets={[labelFor.target]}
          onClose={() => setLabelFor(null)}
          onDone={(message) => {
            const { r, stock } = labelFor
            setLabelFor(null)
            setNotice(message)
            onDone(message)
            void read().then(() => fillLine(mr.id, cart, r, [stock.warehouseId]))
          }}
        />
      )}
    </FormFrame>
  )
}
