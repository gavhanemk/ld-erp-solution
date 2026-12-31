'use client'

import { Fragment, useEffect, useRef, useState } from 'react'
import { Ban, CheckCircle2, CircleAlert, ClipboardList, Clock, Layers, Loader2, PackageCheck, ScanLine, ShoppingCart, Tag, ThumbsUp, X, type LucideIcon } from 'lucide-react'
import { api, ApiError, currentUser } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import { Section } from '@/components/purchase/Section'
import { formatDate, newRequestId } from '@/lib/utils'
import type { OutwardRef } from '@/components/packages/packageTypes'
import { ScanIssue } from '@/components/packages/ScanIssue'
import { ScanIssueModal, type ScanBlock } from '@/components/packages/ScanIssueModal'
import { ProcessDialog, type ProcessRequisition } from './ProcessDialog'
import { approvalOf, approvedLines, noBuyBox, planRows, r3, shortOf, spread, startingQty, waitingLines, type FulfilData } from './processPlan'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { isAdminRole } from '@/lib/access'
import { itemShade, type ShadeFields } from '@/lib/items'
import { otherWayOut, type MoMaterialOut } from './MoMaterialWarning'
import { NotNeededDialog } from '@/components/production/NotNeededDialog'

/**
 * Several requisitions at once — an MO raises one per department, and taking
 * each through its own window was five approvals, five indents and five
 * issues. The same rules as the Process window (processPlan.ts): what stock
 * covers is issued, store by store; what it cannot cover goes on the indent;
 * nobody approves or issues what they raised themselves unless they are the
 * Admin. Each one is shown before anything is done, ticked, and each says
 * afterwards how it went.
 */

export type BulkAction = 'approve' | 'indent' | 'issue'

const WORDS: Record<BulkAction, { title: string; icon: LucideIcon; what: string; button: (n: number) => string; none: string }> = {
  approve: {
    title: 'Approve requisitions',
    icon: ThumbsUp,
    what: 'Each ticked material is approved, and goes to the store to issue or buy.',
    // n is materials ticked (29 Dec 2026, the owner: approve only some of a requisition's materials).
    button: (n) => `Approve ${n} ${n === 1 ? 'material' : 'materials'}`,
    none: 'Nothing here is waiting for approval.',
  },
  indent: {
    title: 'Bulk purchase indent',
    icon: ShoppingCart,
    what: 'What the store cannot give goes on the indent for the buyer, never below what a PO already covers. The buyer raises the PO from Purchase Orders → Select from indent.',
    // n is materials ticked here, not requisitions saved — picking across several requisitions
    // is the point, so the button counts what was actually picked, not how many indents that becomes.
    button: (n) => `Put ${n} ${n === 1 ? 'material' : 'materials'} on the indent`,
    none: 'Nothing here is short: the store has it, or it is already with Purchase.',
  },
  issue: {
    title: 'Issue what is in stock',
    icon: PackageCheck,
    // 31 Dec 2026, the owner: Bulk issue follows the issue's own way — nothing leaves without a scan, or a reason.
    what: 'Each ticked requisition opens in its own Issue window, one after another: the oldest stickers are selected first, then scanned — one by one, or with one QR for all on the store phone. Without scanning only with a reason.',
    // n is materials ticked, the same as indent's button — several requisitions' items handed over together.
    button: (n) => `Scan and issue ${n} ${n === 1 ? 'material' : 'materials'}`,
    none: 'Nothing here can be issued from stock yet.',
  },
}

/** One material, on one requisition, short enough to put on the indent — a row of the indent table. */
interface BuyRow {
  lineId: string
  mrId: string
  mrNumber: string
  department: string
  moNumber: string | null
  styleNo: string | null
  item: ShadeFields & { code: string; name: string }
  unit: string
  places: number
  owed: number
  free: number
  short: number
  onIndent: number
  /** What the plan itself would buy — the box starts filled in with this, typed over to buy a different amount. */
  suggested: number
}

/** One material, on one requisition, that the store can hand over now — a row of the issue table. */
interface IssueRow {
  lineId: string
  mrId: string
  mrNumber: string
  department: string
  moNumber: string | null
  styleNo: string | null
  item: ShadeFields & { id: string; code: string; name: string }
  unit: string
  owed: number
  free: number
  issuing: number
  /** Where it comes from — one store, or more when what is free is spread over several. */
  storesText: string
  /** What the issue call itself sends for this one item: one line per store it is split across. */
  lines: Array<{ lineId: string; warehouseId: string; issueQty: number }>
}

interface Plan {
  mr: ProcessRequisition
  /** One line per item, in words: "Poly Bag 12x16 Self Seal: 60 pcs from Store". */
  lines: string[]
  /** What would be sent; null when there is nothing to do. */
  call: { method: 'patch' | 'post'; path: string; body: Record<string, unknown> } | null
  /** Why nothing is done for it, when nothing is. */
  why: string | null
  outward?: OutwardRef
  /** Its MO's material already sent to a job worker on Send out: issuing it too sends it twice (owner, 15 Dec 2026). */
  warn?: string[]
  /** Indent only: its short items, one row each, so the quantity to buy can be typed over before saving. */
  buyRows?: BuyRow[]
  /** Issue only: its items ready to hand over, one row each, with what it needs, has, and is giving. */
  issueRows?: IssueRow[]
}
type Result = { ok: boolean; message: string; outward?: OutwardRef; code?: string; blocks?: ScanBlock[] }

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
/** An item's name, its design no. and colour beside it when it has them: two "Cotton Twill" lines told apart. */
const named = (i: ShadeFields & { name: string }) => (itemShade(i) ? `${i.name} (${itemShade(i)})` : i.name)
/** A plan line is always "item: what happens to it" — split at the last colon (the item's own colour and size carry theirs), so the figure lines up. */
const splitLine = (t: string) => {
  const i = t.lastIndexOf(': ')
  return i === -1 ? { name: t, detail: '' } : { name: t.slice(0, i), detail: t.slice(i + 2) }
}

export function BulkRequisitionDialog({
  action,
  mrs,
  onClose,
  onDone,
  onLabels,
}: {
  action: BulkAction
  mrs: ProcessRequisition[]
  onClose: () => void
  /** After the run, so the list behind can refresh. */
  onDone: () => void
  /** Labels for what one issue handed over. */
  onLabels: (outward: OutwardRef) => void
}) {
  const w = WORDS[action]
  const me = currentUser()
  const admin = isAdminRole(me?.role)
  // The list behind refreshes after the run; this window keeps the ones it opened with.
  const [count] = useState(mrs.length)
  const [plans, setPlans] = useState<Plan[] | null>(null)
  const [ticked, setTicked] = useState<Record<string, boolean>>({})
  // Indent only: the table is of materials, not requisitions, so what is ticked and what each
  // buys is kept per line — several requisitions' short items picked and typed over as one list.
  const [rowTicked, setRowTicked] = useState<Record<string, boolean>>({})
  const [buyQty, setBuyQty] = useState<Record<string, string>>({})
  // Approve only: each material ticked on its own, at the quantity approved (29 Dec 2026, the owner) — what is left
  // unticked waits for approval in a new requisition; a quantity typed lower is all that is approved of it.
  const [lineTicked, setLineTicked] = useState<Record<string, boolean>>({})
  const [approveQty, setApproveQty] = useState<Record<string, string>>({})
  // A material of an order's requisition being marked not needed on that order (29 Dec 2026, the owner), and what it said.
  const [dropping, setDropping] = useState<{ mr: ProcessRequisition; line: ProcessRequisition['lines'][number] } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // A waiting material marked to be refused, with its reason (sent with Approve), and the one being asked about.
  const [refuse, setRefuse] = useState<Record<string, string>>({})
  const [refusing, setRefusing] = useState<{ lineId: string; name: string } | null>(null)
  const dropped = (mrId: string, lineId: string, message: string) => {
    setDropping(null)
    setNotice(message)
    // The line is off the requisition now (or asks for nothing): out of the window; a requisition left empty is closed.
    setPlans((ps) =>
      ps
        ? ps.map((p) => {
            if (p.mr.id !== mrId) return p
            const lines = p.mr.lines.filter((l) => l.id !== lineId)
            return lines.length ? { ...p, mr: { ...p.mr, lines } } : { ...p, mr: { ...p.mr, lines }, call: null, why: 'Nothing left on it: closed.' }
          })
        : ps,
    )
    setLineTicked((t) => {
      const n = { ...t }
      delete n[lineId]
      return n
    })
    onDone()
  }
  const [results, setResults] = useState<Record<string, Result>>({})
  const [sent, setSent] = useState<Record<string, Record<string, unknown>>>({})
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Lines refused because their stock is stickered: issued by scan in a window of their own, over this one.
  const [scanning, setScanning] = useState<ScanBlock[] | null>(null)
  /*
   * Bulk issue (31 Dec 2026, the owner: "materials were issued immediately without any scanning or reason selection
   * … follow the exact existing material issue workflow"): nothing is issued from this table. Each ticked requisition
   * opens in its own Issue window in turn — Issue now selects the oldest stickers, each is scanned (or the whole list
   * checked on the store phone with one QR), and anything without a scan goes only with a reason picked from the list.
   */
  const [queue, setQueue] = useState<Array<{ mr: ProcessRequisition; lineIds: string[] }> | null>(null)
  const [queueAt, setQueueAt] = useState(0)
  /** What each requisition's window said as it issued, and its typed hand-over for labels. */
  const issuedIn = useRef<Record<string, { messages: string[]; outward?: OutwardRef }>>({})

  // What one requisition would do, worked out from the store's own figures. Run once for every
  // requisition the window opened with, and again for just one after a sticker is scanned off it.
  const plan = async (mr: ProcessRequisition): Promise<Plan> => {
    const base = { mr, lines: [] as string[], call: null, why: null }
    if (action === 'approve') {
      // Its materials still waiting (29 Dec 2026: a status on each material) — all of a new one, the rest of a part approved one.
      const waitingHere = waitingLines(mr)
      if (!waitingHere.length) return { ...base, why: 'Already decided.' }
      if (mr.raisedBy?.id === me?.id && !admin) return { ...base, why: 'You raised it, so somebody else approves it.' }
      return { ...base, lines: waitingHere.map((l) => `${named(l.item)}: ${fmt(Number(l.requestedQty))} ${l.item.uom.symbol}`), call: { method: 'patch', path: `/inventory/requisitions/${mr.id}/approve`, body: {} } }
    }
    if (mr.status !== 'APPROVED' || mr.closedAt || mr.issuedAt) return { ...base, why: mr.status === 'PENDING' ? 'Waiting for approval first.' : 'Nothing more is owed on it.' }
    const canIssue = admin || (me?.id !== mr.raisedBy?.id && me?.id !== mr.approvedBy?.id)
    if (action === 'issue' && !canIssue) return { ...base, why: 'You raised or approved it, so somebody else in the store issues it.' }
    const res = await api.get<{ data: FulfilData }>(`/inventory/requisitions/${mr.id}/fulfil`)
    // Only approved materials are the store's to issue or buy.
    const rows = planRows(approvedLines(mr), res.data)
    const start = startingQty(rows, canIssue)
    if (action === 'indent') {
      const buy = rows
        .map((r) => ({ r, v: Number(start.buy[r.l.id] || 0) }))
        .filter(({ r, v }) => !noBuyBox(r) && v > 0 && Math.abs(v - r.onIndent) > 1e-9)
      if (!buy.length) return { ...base, why: 'Nothing short: the store has it, or it is already with Purchase.' }
      return {
        ...base,
        lines: buy.map(({ r, v }) => `${named(r.l.item)}: ${fmt(v)} ${r.unit} to buy`),
        call: { method: 'patch', path: `/inventory/requisitions/${mr.id}/plan`, body: { lines: buy.map(({ r, v }) => ({ lineId: r.l.id, buyQty: r3(v) })) } },
        buyRows: buy.map(({ r, v }) => ({
          lineId: r.l.id,
          mrId: mr.id,
          mrNumber: mr.mrNumber,
          department: mr.department.name,
          moNumber: mr.mo?.moNumber ?? null,
          styleNo: r.l.styleNo ?? null,
          item: r.l.item,
          unit: r.unit,
          places: r.places,
          owed: r.owed,
          free: r.free,
          short: shortOf(r),
          onIndent: r.onIndent,
          suggested: v,
        })),
      }
    }
    const give = rows.map((r) => ({ r, v: Number(start.issue[r.l.id] || 0) })).filter(({ v }) => v > 0)
    if (!give.length) return { ...base, why: 'Nothing in stock for it yet.' }
    const lines = give.flatMap(({ r, v }) => [...spread(r, v).entries()].map(([warehouseId, q]) => ({ lineId: r.l.id, warehouseId, issueQty: q })))
    const storeName = (r: (typeof rows)[number], id: string) => r.stores.find((s) => s.id === id)?.name ?? 'store'
    const warn = mr.mo
      ? await api
          .get<{ data: MoMaterialOut[] }>(`/inventory/job-work/mo-material?moId=${encodeURIComponent(mr.mo.id)}&itemIds=${encodeURIComponent(give.map(({ r }) => r.l.item.id).join(','))}`)
          .then((x) => x.data.filter((o) => o.challans.length).map((o) => `${o.name}: ${otherWayOut(o, 'jobWork')}`))
          .catch(() => [] as string[])
      : []
    return {
      ...base,
      warn,
      lines: give.map(({ r, v }) => `${named(r.l.item)}: ${fmt(v)} ${r.unit} from ${[...spread(r, v).keys()].map((id) => storeName(r, id)).join(' and ')}`),
      call: { method: 'post', path: `/inventory/requisitions/${mr.id}/issue`, body: { lines, requestId: newRequestId() } },
      outward: { type: 'MR', id: mr.id, q: lines.map((l) => `${l.lineId}:${l.issueQty}:${l.warehouseId}`).join(',') },
      issueRows: give.map(({ r, v }) => {
        const split = [...spread(r, v).entries()].map(([warehouseId, q]) => ({ lineId: r.l.id, warehouseId, issueQty: q }))
        return {
          lineId: r.l.id,
          mrId: mr.id,
          mrNumber: mr.mrNumber,
          department: mr.department.name,
          moNumber: mr.mo?.moNumber ?? null,
          styleNo: r.l.styleNo ?? null,
          item: r.l.item,
          unit: r.unit,
          owed: r.owed,
          free: r.free,
          issuing: v,
          storesText: split.map((s) => storeName(r, s.warehouseId)).join(' + '),
          lines: split,
        }
      }),
    }
  }

  useEffect(() => {
    let alive = true
    Promise.all(mrs.map((mr) => plan(mr).catch((err): Plan => ({ mr, lines: [], call: null, why: err instanceof ApiError ? err.message : 'Could not read its figures.' }))))
      .then((ps) => {
        if (!alive) return
        setPlans(ps)
        setTicked(Object.fromEntries(ps.filter((p) => p.call).map((p) => [p.mr.id, true])))
        // Indent and issue start with nothing ticked: a table of many requisitions' materials asks
        // to be picked deliberately, not acted on in full unless the person chooses Select all.
        const rows = ps.flatMap((p) => p.buyRows ?? [])
        setBuyQty(Object.fromEntries(rows.map((r) => [r.lineId, String(r.suggested)])))
        // Approve starts with every material ticked at what was asked: as approving the whole requisition was.
        const asked = ps.filter((p) => p.call && action === 'approve').flatMap((p) => waitingLines(p.mr))
        setLineTicked(Object.fromEntries(asked.map((l) => [l.id, true])))
        setApproveQty(Object.fromEntries(asked.map((l) => [l.id, String(Number(l.requestedQty))])))
      })
    return () => {
      alive = false
    }
    // Worked out once, for the requisitions the window opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // After a sticker is scanned off one requisition's line (ScanIssue, in the issue table below),
  // that one requisition's own figures are read again — the rest of the table is untouched.
  const refreshOne = async (mrId: string) => {
    const mr = mrs.find((m) => m.id === mrId)
    if (!mr) return
    try {
      const updated = await plan(mr)
      setPlans((ps) => (ps ? ps.map((p) => (p.mr.id === mrId ? updated : p)) : ps))
    } catch {
      // The table keeps what it last knew; the next tick or scan against it will surface any real problem.
    }
  }

  const allBuyRows = (plans ?? []).flatMap((p) => p.buyRows ?? [])
  // The table grouped by MO, each with its own short items under it — the requisition's own
  // number still said on every row, but the order it belongs to only once, not on every line.
  const buyGroups = (() => {
    const m = new Map<string, { key: string; moNumber: string | null; rows: BuyRow[] }>()
    for (const r of allBuyRows) {
      const key = r.moNumber ?? '\0none'
      const g = m.get(key) ?? { key, moNumber: r.moNumber, rows: [] }
      g.rows.push(r)
      m.set(key, g)
    }
    return [...m.values()]
  })()
  const buyTickedCount = allBuyRows.filter((r) => rowTicked[r.lineId]).length
  const allBuyTicked = allBuyRows.length > 0 && buyTickedCount === allBuyRows.length
  // What indent would actually do, worked out fresh from the table every time: every requisition
  // with at least one of its rows ticked and typed over to more than zero, its own PATCH as
  // before — the quantity typed replaces the plan's own suggestion, never adds to it.
  const indentCalls: Array<{ mr: ProcessRequisition; call: NonNullable<Plan['call']>; outward?: OutwardRef }> = (plans ?? []).flatMap((p) => {
    if (!p.buyRows?.length) return []
    const lines = p.buyRows
      .filter((r) => rowTicked[r.lineId])
      .map((r) => ({ lineId: r.lineId, buyQty: r3(Number(buyQty[r.lineId] || 0)) }))
      .filter((l) => l.buyQty > 0)
    return lines.length ? [{ mr: p.mr, call: { method: 'patch', path: `/inventory/requisitions/${p.mr.id}/plan`, body: { lines } } }] : []
  })

  const allIssueRows = (plans ?? []).flatMap((p) => p.issueRows ?? [])
  const issueGroups = (() => {
    const m = new Map<string, { key: string; moNumber: string | null; rows: IssueRow[] }>()
    for (const r of allIssueRows) {
      const key = r.moNumber ?? '\0none'
      const g = m.get(key) ?? { key, moNumber: r.moNumber, rows: [] }
      g.rows.push(r)
      m.set(key, g)
    }
    return [...m.values()]
  })()
  const issueTickedCount = allIssueRows.filter((r) => rowTicked[r.lineId]).length
  const allIssueTicked = allIssueRows.length > 0 && issueTickedCount === allIssueRows.length
  // What issue would actually do: every requisition with at least one of its items ticked, its
  // own POST as before — just of the ticked items' own lines, not every item the plan found.
  const issueCalls: Array<{ mr: ProcessRequisition; call: NonNullable<Plan['call']>; outward?: OutwardRef }> = (plans ?? []).flatMap((p) => {
    if (!p.issueRows?.length) return []
    const picked = p.issueRows.filter((r) => rowTicked[r.lineId])
    const lines = picked.flatMap((r) => r.lines)
    return lines.length
      ? [
          {
            mr: p.mr,
            call: { method: 'post', path: `/inventory/requisitions/${p.mr.id}/issue`, body: { lines, requestId: newRequestId() } },
            outward: { type: 'MR' as const, id: p.mr.id, q: lines.map((l) => `${l.lineId}:${l.issueQty}:${l.warehouseId}`).join(',') },
          },
        ]
      : []
  })

  const qtyOf = (lineId: string) => Number(approveQty[lineId] || 0)
  const approveCalls: Array<{ mr: ProcessRequisition; call: NonNullable<Plan['call']> }> = (plans ?? []).flatMap((p) => {
    if (action !== 'approve' || !p.call) return []
    const waiting = waitingLines(p.mr)
    const picked = waiting.filter((l) => lineTicked[l.id] && !refuse[l.id])
    const refused = waiting.filter((l) => refuse[l.id]).map((l) => ({ lineId: l.id, reason: refuse[l.id] }))
    if (!picked.length && !refused.length) return []
    // Everything waiting, at what was asked, nothing refused: an empty body (approve it all, as before).
    const whole = !refused.length && picked.length === waiting.length && picked.every((l) => Math.abs(qtyOf(l.id) - Number(l.requestedQty)) < 1e-9)
    const body = whole ? {} : { ...(picked.length ? { lines: picked.map((l) => ({ lineId: l.id, qty: r3(qtyOf(l.id)) })) } : {}), ...(refused.length ? { refuse: refused } : {}) }
    return [{ mr: p.mr, call: { ...p.call, body } }]
  })

  const chosen: Array<{ mr: ProcessRequisition; call: NonNullable<Plan['call']>; outward?: OutwardRef }> =
    action === 'indent'
      ? indentCalls.filter((c) => !results[c.mr.id])
      : action === 'issue'
        ? issueCalls.filter((c) => !results[c.mr.id])
        : approveCalls.filter((c) => !results[c.mr.id])
  const ran = Object.keys(results).length > 0
  // The button's own count — materials ticked for indent and issue (several requisitions' items
  // picked as one list), requisitions ticked for approve (there each is the one thing being decided).
  const tickedRowCount =
    action === 'indent'
      ? allBuyRows.filter((r) => rowTicked[r.lineId] && r3(Number(buyQty[r.lineId] || 0)) > 0).length
      : action === 'issue'
        ? allIssueRows.filter((r) => rowTicked[r.lineId]).length
        : (plans ?? []).filter((p) => p.call && !results[p.mr.id]).reduce((n, p) => n + waitingLines(p.mr).filter((l) => lineTicked[l.id] && !refuse[l.id]).length, 0)

  // One at a time, in order: each is its own save, and one refused does not stop the rest.
  const run = async () => {
    if (action === 'approve') {
      const bad = chosen.flatMap((c) => waitingLines(c.mr)).find((l) => lineTicked[l.id] && !refuse[l.id] && (qtyOf(l.id) <= 0 || qtyOf(l.id) > Number(l.requestedQty) + 1e-9))
      if (bad) {
        setError(`${bad.item.name.trim()}: type how much to approve — more than 0, and no more than the ${fmt(Number(bad.requestedQty))} ${bad.item.uom.symbol} asked for.`)
        return
      }
    }
    if (action === 'issue') {
      // Into each requisition's own Issue window, one after another: nothing is issued from here.
      setError(null)
      setSent((s) => ({ ...s, ...Object.fromEntries(chosen.map((c) => [c.mr.id, c.call.body])) }))
      issuedIn.current = {}
      setQueue(chosen.map((c) => ({ mr: c.mr, lineIds: (plans ?? []).find((p) => p.mr.id === c.mr.id)?.issueRows?.filter((x) => rowTicked[x.lineId]).map((x) => x.lineId) ?? [] })))
      setQueueAt(0)
      return
    }
    setRunning(true)
    setError(null)
    setSent((s) => ({ ...s, ...Object.fromEntries(chosen.map((c) => [c.mr.id, c.call.body])) }))
    for (const p of chosen) {
      try {
        const res =
          p.call!.method === 'patch'
            ? await api.patch<{ message?: string }>(p.call!.path, p.call!.body)
            : await api.post<{ message?: string }>(p.call!.path, p.call!.body)
        setResults((r) => ({ ...r, [p.mr.id]: { ok: true, message: res.message ?? 'Done.', outward: p.outward } }))
      } catch (err) {
        setResults((r) => ({
          ...r,
          [p.mr.id]: { ok: false, message: err instanceof ApiError ? err.message : 'Could not save it.', code: err instanceof ApiError ? err.code : undefined },
        }))
      }
    }
    setRunning(false)
    onDone()
  }

  /** A sticker issued in the scan window: that requisition's figures read again, and it goes back to waiting. */
  const scannedOff = (_message: string, mrId: string) => {
    setResults((res) => {
      const n = { ...res }
      delete n[mrId]
      return n
    })
    onDone()
    void refreshOne(mrId)
  }

  // Approve: the requisitions by MO, as the indent and issue tables are; each material ticked on its own.
  const approvable = (plans ?? []).filter((p) => p.call && !results[p.mr.id])
  const approvableLines = approvable.flatMap((p) => waitingLines(p.mr))
  const approveTickedCount = approvableLines.filter((l) => lineTicked[l.id] && !refuse[l.id]).length
  const allApproveTicked = approvableLines.length > 0 && approveTickedCount === approvableLines.length
  const tickedOf = (p: Plan) => waitingLines(p.mr).filter((l) => lineTicked[l.id] && !refuse[l.id]).length
  const refusedOf = (p: Plan) => waitingLines(p.mr).filter((l) => refuse[l.id]).length
  // Ticking a material takes back its refusal.
  const tickAll = (lines: Array<{ id: string }>, on: boolean) => {
    setLineTicked((t) => ({ ...t, ...Object.fromEntries(lines.map((l) => [l.id, on])) }))
    if (on) setRefuse((r) => Object.fromEntries(Object.entries(r).filter(([id]) => !lines.some((l) => l.id === id))))
  }
  const refuseCount = approvable.reduce((n, p) => n + refusedOf(p), 0)
  // Neither ticked nor refused: it stays waiting on its own requisition (29 Dec 2026: a status on each material).
  const waitCount = approvable.reduce((n, p) => n + waitingLines(p.mr).length - tickedOf(p) - refusedOf(p), 0)
  // Short enough to sit beside the buttons: what happens to the rest, else what approving does.
  const approveNote = [
    waitCount || refuseCount ? '' : w.what,
    refuseCount ? `${refuseCount} ${refuseCount === 1 ? 'material is' : 'materials are'} refused.` : '',
    waitCount ? `${waitCount} unticked ${waitCount === 1 ? 'material stays' : 'materials stay'} waiting for approval on ${waitCount === 1 ? 'its' : 'their'} requisition.` : '',
  ]
    .filter(Boolean)
    .join(' ')
  const approveLabel =
    approveTickedCount && refuseCount
      ? `Approve ${approveTickedCount} · refuse ${refuseCount}`
      : refuseCount
        ? `Refuse ${refuseCount} ${refuseCount === 1 ? 'material' : 'materials'}`
        : w.button(approveTickedCount)
  /** Under an unticked material: what happens to it, and — on an order's requisition — Mark not needed. Ticked: nothing. */
  const untickedStrip = (p: Plan, l: ProcessRequisition['lines'][number]) =>
    refuse[l.id] ? (
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-refused={l.item.code}>
        <span className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-500">
          <X size={12} className="shrink-0" /> Will be refused: {refuse[l.id]}
        </span>
        <button
          type="button"
          className="border-border bg-card text-foreground hover:border-primary hover:text-primary inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors"
          onClick={() => setRefuse((r) => Object.fromEntries(Object.entries(r).filter(([id]) => id !== l.id)))}
          disabled={running}
        >
          Undo
        </button>
      </div>
    ) : (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-unticked={l.item.code}>
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium warn-text">
        <Clock size={12} className="shrink-0" />
        Not approved now — stays waiting on this requisition
      </span>
      <button
        type="button"
        className="border-border bg-card text-foreground inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors hover:border-red-500 hover:text-red-500"
        onClick={() => setRefusing({ lineId: l.id, name: l.item.name.trim() })}
        disabled={running}
        data-refuse-line={l.item.code}
      >
        <X size={12} className="shrink-0" /> Refuse
      </button>
      {p.mr.mo && (
        <button
          type="button"
          className="border-border bg-card text-foreground hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors"
          onClick={() => setDropping({ mr: p.mr, line: l })}
          disabled={running}
          title={`${p.mr.mo.moNumber} can be made without it: it is let go here and the order stops asking for it`}
          data-not-needed-line={l.item.code}
        >
          <Ban size={12} className="shrink-0" /> Mark not needed on this order
        </button>
      )}
    </div>
    )
  /** A material already decided, as it stands: approved (by whom) or refused (why). */
  const decidedChip = (p: Plan, l: ProcessRequisition['lines'][number]) =>
    approvalOf(l, p.mr) === 'APPROVED' ? (
      <span className="inline-flex flex-col items-end gap-0.5" title={l.decidedAt ? `On ${formatDate(l.decidedAt)}` : undefined}>
        <span className="badge badge-success whitespace-nowrap">Approved</span>
        {l.decidedBy && <span className="text-muted-foreground text-[10px]">{l.decidedBy.name}</span>}
      </span>
    ) : (
      <span className="badge badge-danger" title={l.refuseReason ?? undefined}>
        Refused{l.refuseReason ? `: ${l.refuseReason}` : ''}
      </span>
    )
  const placesOf = (l: ProcessRequisition['lines'][number]) => l.item.decimalPlaces ?? l.item.uom.decimalPlaces ?? 3
  const qtyBox = (l: ProcessRequisition['lines'][number], cls = 'h-8 w-24') => {
    const asked = Number(l.requestedQty)
    const q = qtyOf(l.id)
    const bad = !!lineTicked[l.id] && (q <= 0 || q > asked + 1e-9)
    return (
      <StepInput
        decimals={placesOf(l) > 0}
        max={asked}
        disabled={!lineTicked[l.id] || running}
        className={`form-input ${cls} px-2 text-right text-xs tabular-nums ${bad ? 'border-amber-500' : ''}`}
        value={approveQty[l.id] ?? ''}
        placeholder="0"
        onValueChange={(v) => setApproveQty((x) => ({ ...x, [l.id]: v }))}
        aria-label={`Approve how much ${l.item.name.trim()}`}
        title={bad ? `More than 0, and no more than the ${fmt(asked)} asked for` : undefined}
        data-approve-qty={l.id}
      />
    )
  }
  /** Done, refused by the server, or not sent. */
  const resultIcon = (r: Result | undefined) =>
    r ? (r.ok ? <CheckCircle2 size={16} className="text-emerald-500" /> : <CircleAlert size={16} className="text-red-500" />) : <span className="text-muted-foreground block w-4 text-center">–</span>
  /** Each material of a requisition with what was done with it, for the results table. */
  const resultLines = (p: Plan) => {
    const r = results[p.mr.id]
    const body = sent[p.mr.id] as { lines?: Array<{ lineId: string; qty?: number; issueQty?: number; buyQty?: number }>; refuse?: Array<{ lineId: string; reason: string }> } | undefined
    const base = (l: ProcessRequisition['lines'][number]) => ({ id: l.id, code: l.item.code, name: l.item.name.trim(), shade: itemShade(l.item), style: l.styleNo ?? '', asked: Number(l.requestedQty), unit: l.item.uom.symbol })
    const out = (l: ProcessRequisition['lines'][number], text: string, cls: string) => ({ ...base(l), text, cls })
    if (action === 'approve') {
      return p.mr.lines.map((l) => {
        const asked = Number(l.requestedQty)
        const unit = l.item.uom.symbol
        const was = approvalOf(l, p.mr)
        if (was !== 'PENDING') return out(l, was === 'APPROVED' ? 'Approved earlier' : `Refused earlier${l.refuseReason ? `: ${l.refuseReason}` : ''}`, 'badge-neutral')
        if (!r || !body) return out(l, 'Still waiting for approval', 'badge-warning')
        if (!r.ok) return out(l, 'Not saved', 'badge-danger')
        if (!body.lines && !body.refuse) return out(l, `Approved · ${fmt(asked)} ${unit}`, 'badge-success')
        const a = body.lines?.find((x) => x.lineId === l.id)
        const f = body.refuse?.find((x) => x.lineId === l.id)
        if (a) return out(l, (a.qty ?? asked) < asked - 1e-9 ? `Approved ${fmt(a.qty ?? asked)} of ${fmt(asked)} ${unit}` : `Approved · ${fmt(asked)} ${unit}`, 'badge-success')
        if (f) return out(l, `Refused: ${f.reason}`, 'badge-danger')
        return out(l, 'Still waiting for approval', 'badge-warning')
      })
    }
    // Indent and issue: the materials that were ticked for it.
    const ticked = action === 'indent' ? (p.buyRows ?? []).filter((x) => rowTicked[x.lineId]) : (p.issueRows ?? []).filter((x) => rowTicked[x.lineId])
    return ticked.flatMap((x) => {
      const l = p.mr.lines.find((y) => y.id === x.lineId)
      if (!l) return []
      if (!r) return [out(l, 'Not sent', 'badge-neutral')]
      if (!r.ok && r.code === 'NOT_ISSUED') return [out(l, 'Not issued', 'badge-neutral')]
      if (!r.ok && !r.blocks?.length) return [out(l, 'Not saved', 'badge-danger')]
      if (r.blocks?.some((b) => b.lineId === l.id)) return [out(l, 'Scan its sticker to issue', 'badge-warning')]
      if (action === 'indent') return [out(l, `On the indent · ${fmt(Number(buyQty[l.id] || 0))} ${l.item.uom.symbol}`, 'badge-info')]
      // Issued in its own window: what went is on the requisition (it may be less than the table offered).
      return [out(l, 'Issued in its window', 'badge-success')]
    })
  }
  /** A saved approval in a word: what its materials now are (the materials say the rest). */
  const approvalTag = (p: Plan) => {
    const outs = resultLines(p).map((m) => m.text)
    const approved = outs.filter((x) => x.startsWith('Approved')).length
    const waiting = outs.filter((x) => x.startsWith('Still waiting')).length
    const refused = outs.filter((x) => x.startsWith('Refused')).length
    if (approved && waiting) return <span className="badge badge-info">Part approved · {waiting} waiting</span>
    if (approved) return <span className="badge badge-success">{refused ? `Approved · ${refused} refused` : 'Approved'}</span>
    if (refused && !waiting) return <span className="badge badge-danger">Refused</span>
    return <span className="badge badge-warning">Still waiting</span>
  }
  const approveGroups = (() => {
    const m = new Map<string, { key: string; moNumber: string | null; plans: Plan[] }>()
    for (const p of plans ?? []) {
      const key = p.mr.mo?.moNumber ?? '\0none'
      const g = m.get(key) ?? { key, moNumber: p.mr.mo?.moNumber ?? null, plans: [] }
      g.plans.push(p)
      m.set(key, g)
    }
    return [...m.values()]
  })()
  const anyStyle = (plans ?? []).some((p) => p.mr.lines.some((l) => l.styleNo))

  const okCount = Object.values(results).filter((r) => r.ok).length
  // Every requisition the window opened with already has nothing to do — most often
  // because it was already issued in full a moment ago. Treated the same as "done,
  // close it", not as a form still waiting for a tick.
  const nothingToDo = !!plans && !plans.some((p) => p.call) && !ran
  // Owed is 0 everywhere, rather than short, waiting on approval, or someone else's to issue.
  const allAlreadyDone = nothingToDo && plans!.length > 0 && plans!.every((p) => p.why === 'Nothing more is owed on it.')
  const doneState = (ran && !chosen.length) || nothingToDo

  // One requisition at a time, in its own Issue window; this table comes back with how each went.
  if (queue && queue[queueAt]) {
    const cur = queue[queueAt]
    const next = queue[queueAt + 1]
    const closeOne = () => {
      const got = issuedIn.current[cur.mr.id]
      setResults((r) => ({
        ...r,
        [cur.mr.id]: got?.messages.length
          ? { ok: true, message: got.messages[got.messages.length - 1], outward: got.outward }
          : { ok: false, message: 'Its Issue window was closed without issuing: nothing left the store.', code: 'NOT_ISSUED' },
      }))
      if (next) setQueueAt(queueAt + 1)
      else {
        setQueue(null)
        onDone()
      }
    }
    const banner = (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-2.5 text-sm" data-bulk-issue-queue>
        <Layers size={15} className="text-primary shrink-0" />
        <span className="text-foreground font-medium">
          Bulk issue · {queueAt + 1} of {queue.length}
        </span>
        <span className="text-muted-foreground">
          {cur.mr.mrNumber}
          {next ? ` · next ${next.mr.mrNumber} when this window is closed` : ' · the last one'}
        </span>
      </div>
    )
    return (
      <ProcessDialog
        key={cur.mr.id}
        mr={cur.mr}
        startTab="issue"
        startLineId={cur.lineIds[0] ?? null}
        switcher={banner}
        onClose={closeOne}
        onDone={(message, outward) => {
          const was = issuedIn.current[cur.mr.id]
          issuedIn.current[cur.mr.id] = { messages: [...(was?.messages ?? []), message], outward: outward ?? was?.outward }
          onDone()
        }}
      />
    )
  }

  return (
    <FormFrame
      icon={w.icon}
      title={w.title}
      subtitle={
        action === 'indent' && allBuyRows.length > 0
          ? `${allBuyRows.length} ${allBuyRows.length === 1 ? 'material' : 'materials'} across ${count} ${count === 1 ? 'requisition' : 'requisitions'}`
          : action === 'issue' && allIssueRows.length > 0
            ? `${allIssueRows.length} ${allIssueRows.length === 1 ? 'material' : 'materials'} across ${count} ${count === 1 ? 'requisition' : 'requisitions'}`
            : `${count} ${count === 1 ? 'requisition' : 'requisitions'} from the list`
      }
      width={action === 'indent' || action === 'issue' ? 'max-w-none' : 'max-w-4xl'}
      // The table below is busy enough without its own action repeated above it too.
      primaryInHeader={false}
      // All done: nothing left to run, so the only button is one Close (and the × in the corner).
      primary={
        doneState ? null : (
          <button type="button" className="btn-primary" onClick={() => void run()} disabled={running || !plans || !chosen.length}>
            {running ? <Loader2 size={15} className="animate-spin" /> : <w.icon size={15} />} {action === 'approve' ? approveLabel : w.button(tickedRowCount)}
          </button>
        )
      }
      footer={
        <button type="button" className={doneState ? 'btn-primary' : 'btn-secondary'} onClick={onClose} disabled={running}>
          {ran || nothingToDo ? 'Close' : 'Cancel'}
        </button>
      }
      footerNote={ran ? `${okCount} of ${Object.keys(results).length} done.` : nothingToDo ? undefined : action === 'approve' ? approveNote : w.what}
      error={error}
      onClose={onClose}
      busy={running}
    >
      {notice && (
        <p className="mb-3 flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-foreground" data-approve-notice>
          <CheckCircle2 size={14} className="mt-px shrink-0 text-emerald-600" /> {notice}
        </p>
      )}
      {!plans ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 size={15} className="animate-spin" /> Working out what each one needs…
        </p>
      ) : nothingToDo ? (
        <div className="space-y-3">
          <div
            className={`flex items-start gap-3 rounded-lg border px-3.5 py-3 ${
              allAlreadyDone ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-dashed border-border bg-secondary/40'
            }`}
          >
            <span
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
                allAlreadyDone ? 'bg-emerald-500/15 text-emerald-600' : 'bg-secondary text-muted-foreground'
              }`}
            >
              {allAlreadyDone ? <CheckCircle2 size={18} /> : <w.icon size={18} />}
            </span>
            <p className="text-sm font-medium text-foreground">{allAlreadyDone ? 'Already issued in full — nothing left to give.' : w.none}</p>
          </div>
          <div className="space-y-2">
            {plans.map((p) => (
              <div key={p.mr.id} className="border-border bg-card rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="bg-primary/10 text-primary flex h-6 w-6 shrink-0 items-center justify-center rounded-md">
                    <ClipboardList size={13} />
                  </span>
                  <span className="text-foreground font-mono text-sm font-semibold">{p.mr.mrNumber}</span>
                  <span className="text-muted-foreground text-xs">
                    {p.mr.department.name}
                    {p.mr.mo ? ` · ${p.mr.mo.moNumber}` : ''}
                  </span>
                </div>
                <p className="text-muted-foreground mt-1.5 pl-8 text-xs">{p.why}</p>
              </div>
            ))}
          </div>
        </div>
      ) : action === 'indent' && !ran ? (
        <Section
          icon={w.icon}
          title="Materials to buy"
          actions={
            <label className="flex cursor-pointer select-none items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="accent-primary"
                checked={allBuyTicked}
                ref={(el) => {
                  if (el) el.indeterminate = buyTickedCount > 0 && !allBuyTicked
                }}
                onChange={(e) => setRowTicked(Object.fromEntries(allBuyRows.map((r) => [r.lineId, e.target.checked])))}
                aria-label="Select all"
              />
              <span className="text-muted-foreground">{buyTickedCount > 0 ? `${buyTickedCount} of ${allBuyRows.length} picked` : 'Select all'}</span>
            </label>
          }
        >
          <div className="border-border overflow-x-auto rounded-lg border">
            <table className="data-table table-compact w-full min-w-[920px]">
              <thead>
                <tr className="bg-secondary divide-border/60 divide-x">
                  <th style={{ width: 36 }} />
                  <th style={{ width: '30%' }}>Material</th>
                  <th style={{ width: '20%' }}>Requisition</th>
                  <th style={{ textAlign: 'right' }}>Requested</th>
                  <th style={{ textAlign: 'right' }}>Available</th>
                  <th style={{ textAlign: 'right' }}>Short</th>
                  <th style={{ textAlign: 'right', width: '11rem' }}>Buy quantity</th>
                </tr>
              </thead>
              {buyGroups.map((g) => (
                <tbody key={g.key} className="border-border border-t-2">
                  <tr className="bg-secondary/60">
                    <td colSpan={7} className="px-3 py-1.5">
                      <span className="text-primary font-mono text-xs font-semibold">{g.moNumber ?? 'No manufacturing order'}</span>
                      <span className="text-muted-foreground ml-2 text-[11px]">
                        {g.rows.length} {g.rows.length === 1 ? 'material' : 'materials'}
                      </span>
                    </td>
                  </tr>
                  {g.rows.map((r) => (
                    <tr key={r.lineId}>
                      <td>
                        <input
                          type="checkbox"
                          className="accent-primary"
                          checked={!!rowTicked[r.lineId]}
                          onChange={(e) => setRowTicked((t) => ({ ...t, [r.lineId]: e.target.checked }))}
                          aria-label={`Include ${r.item.name}`}
                        />
                      </td>
                      <td className="text-xs">
                        <span className="font-mono text-primary">{r.item.code}</span> — {r.item.name}
                        {itemShade(r.item) && <div className="text-muted-foreground text-[11px]">{itemShade(r.item)}</div>}
                      </td>
                      <td className="text-xs">
                        <div className="text-foreground font-mono">{r.mrNumber}</div>
                        <div className="text-muted-foreground">
                          {r.department}
                          {r.styleNo ? ` · ${r.styleNo}` : ''}
                        </div>
                      </td>
                      <td className="text-right text-xs tabular-nums">
                        {fmt(r.owed)} {r.unit}
                      </td>
                      <td className="text-right text-xs tabular-nums">{fmt(r.free)}</td>
                      <td className="text-right text-xs font-medium tabular-nums text-red-500">{fmt(r.short)}</td>
                      <td>
                        <StepInput
                          decimals
                          disabled={!rowTicked[r.lineId]}
                          className="form-input h-8 w-full px-2 text-right text-xs tabular-nums"
                          value={buyQty[r.lineId] ?? ''}
                          placeholder="0"
                          onValueChange={(v) => setBuyQty((q) => ({ ...q, [r.lineId]: v }))}
                          aria-label={`Buy quantity for ${r.item.name}`}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </Section>
      ) : action === 'approve' && !ran ? (
        // A table like the indent and issue windows' (29 Dec 2026, the owner: "structured professional elegant"):
        // each requisition a row, each of its materials ticked on its own with the quantity approved.
        <Section
          icon={ClipboardList}
          title="Requisitions to approve"
          actions={
            approvableLines.length > 1 ? (
              <label className="flex cursor-pointer select-none items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={allApproveTicked}
                  ref={(el) => {
                    if (el) el.indeterminate = approveTickedCount > 0 && !allApproveTicked
                  }}
                  onChange={(e) => tickAll(approvableLines, e.target.checked)}
                  aria-label="Select all"
                />
                <span className="text-muted-foreground">
                  {approveTickedCount} of {approvableLines.length} {approvableLines.length === 1 ? 'material' : 'materials'} ticked
                </span>
              </label>
            ) : undefined
          }
        >
          <div className="border-border hidden overflow-x-auto rounded-lg border sm:block">
            <table className="data-table table-compact w-full min-w-[720px]" data-approve-table>
              <thead>
                <tr className="bg-secondary divide-border/60 divide-x">
                  <th style={{ width: 36 }} />
                  <th>Material</th>
                  {anyStyle && <th style={{ width: '18%' }}>Style</th>}
                  <th style={{ textAlign: 'right', width: '8rem' }}>Asked</th>
                  <th style={{ textAlign: 'right', width: '10rem' }}>Approve</th>
                </tr>
              </thead>
              {approveGroups.map((g) => (
                <tbody key={g.key} className="border-border border-t-2">
                  <tr className="bg-secondary/60">
                    <td colSpan={anyStyle ? 5 : 4} className="px-3 py-1.5">
                      <span className="text-primary font-mono text-xs font-semibold">{g.moNumber ?? 'No manufacturing order'}</span>
                      <span className="text-muted-foreground ml-2 text-[11px]">
                        {g.plans.length} {g.plans.length === 1 ? 'requisition' : 'requisitions'}
                      </span>
                    </td>
                  </tr>
                  {g.plans.map((p) => {
                    const t = tickedOf(p)
                    const waitingHere = waitingLines(p.mr)
                    const all = t === waitingHere.length
                    const decided = p.mr.lines.length - waitingHere.length
                    return (
                      <Fragment key={p.mr.id}>
                        <tr className={`bg-card ${p.call ? '' : 'opacity-60'}`} data-approve-mr={p.mr.mrNumber}>
                          <td>
                            <input
                              type="checkbox"
                              className="accent-primary"
                              checked={!!p.call && all}
                              ref={(el) => {
                                if (el) el.indeterminate = !!p.call && t > 0 && !all
                              }}
                              disabled={!p.call || running}
                              onChange={(e) => tickAll(waitingHere, e.target.checked)}
                              aria-label={`Include all of ${p.mr.mrNumber}`}
                            />
                          </td>
                          <td colSpan={anyStyle ? 4 : 3}>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                              <span className="text-foreground font-mono text-[13px] font-semibold">{p.mr.mrNumber}</span>
                              <span className="badge badge-neutral">{p.mr.department.name}</span>
                              <span className="text-muted-foreground">
                                {p.mr.raisedBy ? `Raised by ${p.mr.raisedBy.name} · ` : ''}
                                {formatDate(p.mr.requestDate)}
                              </span>
                              {decided > 0 && <span className="badge badge-info">Part approved</span>}
                              <span className="text-muted-foreground ml-auto">
                                {p.call && !all
                                  ? `${t} of ${waitingHere.length} waiting ticked`
                                  : `${waitingHere.length} ${waitingHere.length === 1 ? 'material' : 'materials'} waiting${decided ? ` · ${decided} decided` : ''}`}
                              </span>
                            </div>
                            {p.why && <div className="warn-text mt-1 text-[11px]">{p.why}</div>}
                          </td>
                        </tr>
                        {p.call &&
                          p.mr.lines.map((l) => {
                            const waits = approvalOf(l, p.mr) === 'PENDING'
                            const on = waits && !!lineTicked[l.id] && !refuse[l.id]
                            const asked = Number(l.requestedQty)
                            const cut = on && qtyOf(l.id) > 0 && qtyOf(l.id) < asked - 1e-9
                            if (!waits)
                              return (
                                <tr key={l.id} className="text-muted-foreground" data-approve-decided={l.item.code}>
                                  <td />
                                  <td className="text-xs">
                                    <span className="font-mono">{l.item.code}</span> — {l.item.name}
                                    {itemShade(l.item) && <div className="text-[11px]">{itemShade(l.item)}</div>}
                                  </td>
                                  {anyStyle && <td className="text-xs">{l.styleNo || '—'}</td>}
                                  <td className="text-right text-xs tabular-nums">
                                    {fmt(asked)} {l.item.uom.symbol}
                                  </td>
                                  <td className="text-right">{decidedChip(p, l)}</td>
                                </tr>
                              )
                            return (
                              <tr key={l.id} className={on ? '' : refuse[l.id] ? 'bg-red-500/5' : 'bg-amber-500/5'} data-approve-line={l.item.code}>
                                <td>
                                  <input
                                    type="checkbox"
                                    className="accent-primary"
                                    checked={on}
                                    disabled={running}
                                    onChange={(e) => tickAll([l], e.target.checked)}
                                    aria-label={`Approve ${l.item.name.trim()}`}
                                  />
                                </td>
                                <td className="text-xs">
                                  <span className="text-primary font-mono">{l.item.code}</span> — <span className="text-foreground">{l.item.name}</span>
                                  {l.ownership === 'CUSTOMER_OWNED' && <span className="badge badge-info ml-2">Customer&apos;s</span>}
                                  {itemShade(l.item) && <div className="text-muted-foreground text-[11px]">{itemShade(l.item)}</div>}
                                  {!on && untickedStrip(p, l)}
                                </td>
                                {anyStyle && <td className="text-muted-foreground text-xs">{l.styleNo || '—'}</td>}
                                <td className="text-right text-xs tabular-nums">
                                  <span className="text-foreground">{fmt(asked)}</span> <span className="text-muted-foreground">{l.item.uom.symbol}</span>
                                </td>
                                <td>
                                  <div className="flex items-center justify-end gap-1.5">
                                    {qtyBox(l)}
                                    <span className="text-muted-foreground w-8 text-xs">{l.item.uom.symbol}</span>
                                  </div>
                                  {cut && <div className="text-primary mt-0.5 text-right text-[11px]">{fmt(asked - qtyOf(l.id))} not approved</div>}
                                </td>
                              </tr>
                            )
                          })}
                      </Fragment>
                    )
                  })}
                </tbody>
              ))}
            </table>
          </div>
          {/* On a phone: a card a requisition, each material ticked and its quantity typed under it. */}
          <div className="space-y-3 sm:hidden">
            {approveGroups.map((g) => (
              <div key={g.key} className="space-y-2">
                <p className="text-primary px-1 font-mono text-xs font-semibold">{g.moNumber ?? 'No manufacturing order'}</p>
                {g.plans.map((p) => {
                  const t = tickedOf(p)
                  const waitingHere = waitingLines(p.mr)
                  const all = t === waitingHere.length
                  return (
                    <div key={p.mr.id} className={`border-border bg-card rounded-lg border p-3 ${p.call ? '' : 'opacity-60'}`}>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          className="accent-primary"
                          checked={!!p.call && all}
                          ref={(el) => {
                            if (el) el.indeterminate = !!p.call && t > 0 && !all
                          }}
                          disabled={!p.call || running}
                          onChange={(e) => tickAll(waitingHere, e.target.checked)}
                          aria-label={`Include all of ${p.mr.mrNumber}`}
                        />
                        <span className="text-foreground font-mono text-[13px] font-semibold">{p.mr.mrNumber}</span>
                        <span className="badge badge-neutral">{p.mr.department.name}</span>
                      </label>
                      <p className="text-muted-foreground mt-1 text-[11px]">
                        {p.mr.raisedBy ? `Raised by ${p.mr.raisedBy.name} · ` : ''}
                        {formatDate(p.mr.requestDate)}
                      </p>
                      {p.why && <p className="warn-text mt-1 text-[11px]">{p.why}</p>}
                      {p.call && (
                        <ul className="border-border divide-border mt-2 divide-y border-t">
                          {p.mr.lines.map((l) => {
                            const waits = approvalOf(l, p.mr) === 'PENDING'
                            const on = waits && !!lineTicked[l.id] && !refuse[l.id]
                            if (!waits)
                              return (
                                <li key={l.id} className="text-muted-foreground flex items-start justify-between gap-2 py-2 text-xs">
                                  <span className="min-w-0">
                                    <span className="block">{l.item.name}</span>
                                    <span className="block text-[11px]">
                                      <span className="font-mono">{l.item.code}</span> · {fmt(Number(l.requestedQty))} {l.item.uom.symbol}
                                    </span>
                                  </span>
                                  {decidedChip(p, l)}
                                </li>
                              )
                            return (
                              <li key={l.id} className={`flex items-start gap-2 py-2 text-xs ${on ? '' : refuse[l.id] ? '-mx-3 bg-red-500/5 px-3' : '-mx-3 bg-amber-500/5 px-3'}`}>
                                <input
                                  type="checkbox"
                                  className="accent-primary mt-0.5"
                                  checked={on}
                                  disabled={running}
                                  onChange={(e) => tickAll([l], e.target.checked)}
                                  aria-label={`Approve ${l.item.name.trim()}`}
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="text-foreground block">{l.item.name}</span>
                                  <span className="text-muted-foreground block text-[11px]">
                                    <span className="font-mono">{l.item.code}</span>
                                    {itemShade(l.item) ? ` · ${itemShade(l.item)}` : ''}
                                    {l.ownership === 'CUSTOMER_OWNED' ? " · Customer's" : ''}
                                  </span>
                                  <span className="text-muted-foreground block text-[11px]">
                                    Asked {fmt(Number(l.requestedQty))} {l.item.uom.symbol}
                                  </span>
                                  {!on && untickedStrip(p, l)}
                                </span>
                                <span className="flex shrink-0 items-center gap-1">
                                  {qtyBox(l, 'h-8 w-20')}
                                  <span className="text-muted-foreground text-[11px]">{l.item.uom.symbol}</span>
                                </span>
                              </li>
                            )
                          })}
                        </ul>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        </Section>
      ) : action === 'issue' && !ran ? (
        <div className="space-y-3">
          <Section icon={ScanLine} title="Scan to issue">
            <ScanIssue
              mrs={plans.filter((p) => p.issueRows?.length).map((p) => ({ id: p.mr.id, mrNumber: p.mr.mrNumber }))}
              itemIds={[...new Set(allIssueRows.map((r) => r.item.id))]}
              onIssued={(_message, mrId) => {
                onDone()
                void refreshOne(mrId)
              }}
              bare
            />
          </Section>
          <Section
            icon={w.icon}
            title="Materials to issue"
            actions={
              <label className="flex cursor-pointer select-none items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={allIssueTicked}
                  ref={(el) => {
                    if (el) el.indeterminate = issueTickedCount > 0 && !allIssueTicked
                  }}
                  onChange={(e) => setRowTicked(Object.fromEntries(allIssueRows.map((r) => [r.lineId, e.target.checked])))}
                  aria-label="Select all"
                />
                <span className="text-muted-foreground">{issueTickedCount > 0 ? `${issueTickedCount} of ${allIssueRows.length} picked` : 'Select all'}</span>
              </label>
            }
          >
            <div className="space-y-3">
              {plans.some((p) => p.warn?.length) && (
                <div className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
                  {plans
                    .filter((p) => p.warn?.length)
                    .map((p) => (
                      <p key={p.mr.id}>
                        <span className="font-mono font-semibold">{p.mr.mrNumber}</span> — already sent to a job worker for {p.mr.mo?.moNumber}: {p.warn!.join('; ')}. Issuing it as well may
                        send it twice.
                      </p>
                    ))}
                </div>
              )}
              <div className="border-border overflow-x-auto rounded-lg border">
                <table className="data-table table-compact w-full min-w-[920px]">
                  <thead>
                    <tr className="bg-secondary divide-border/60 divide-x">
                      <th style={{ width: 36 }} />
                      <th style={{ width: '28%' }}>Material</th>
                      <th style={{ width: '20%' }}>Requisition</th>
                      <th style={{ textAlign: 'right' }}>Requested</th>
                      <th style={{ textAlign: 'right' }}>Available</th>
                      <th style={{ textAlign: 'right' }}>Issuing</th>
                      <th>From</th>
                    </tr>
                  </thead>
                  {issueGroups.map((g) => (
                    <tbody key={g.key} className="border-border border-t-2">
                      <tr className="bg-secondary/60">
                        <td colSpan={7} className="px-3 py-1.5">
                          <span className="text-primary font-mono text-xs font-semibold">{g.moNumber ?? 'No manufacturing order'}</span>
                          <span className="text-muted-foreground ml-2 text-[11px]">
                            {g.rows.length} {g.rows.length === 1 ? 'material' : 'materials'}
                          </span>
                        </td>
                      </tr>
                      {g.rows.map((r) => (
                        <tr key={r.lineId}>
                          <td>
                            <input
                              type="checkbox"
                              className="accent-primary"
                              checked={!!rowTicked[r.lineId]}
                              onChange={(e) => setRowTicked((t) => ({ ...t, [r.lineId]: e.target.checked }))}
                              aria-label={`Include ${r.item.name}`}
                            />
                          </td>
                          <td className="text-xs">
                            <span className="font-mono text-primary">{r.item.code}</span> — {r.item.name}
                            {itemShade(r.item) && <div className="text-muted-foreground text-[11px]">{itemShade(r.item)}</div>}
                          </td>
                          <td className="text-xs">
                            <div className="text-foreground font-mono">{r.mrNumber}</div>
                            <div className="text-muted-foreground">
                              {r.department}
                              {r.styleNo ? ` · ${r.styleNo}` : ''}
                            </div>
                          </td>
                          <td className="text-right text-xs tabular-nums">
                            {fmt(r.owed)} {r.unit}
                          </td>
                          <td className="text-right text-xs tabular-nums">{fmt(r.free)}</td>
                          <td className="text-right text-xs font-medium tabular-nums text-emerald-500">{fmt(r.issuing)}</td>
                          <td className="text-muted-foreground text-xs">{r.storesText}</td>
                        </tr>
                      ))}
                    </tbody>
                  ))}
                </table>
              </div>
            </div>
          </Section>
        </div>
      ) : (
        // What happened, as a table like the windows' own (29 Dec 2026, the owner: "structured professional elegant"):
        // each requisition a row with its outcome, each material under it with what was done with it.
        <Section
          icon={CheckCircle2}
          title={action === 'approve' ? 'Decisions saved' : action === 'indent' ? 'Put on the indent' : 'Issued'}
          actions={
            <span className="text-muted-foreground text-xs">
              {okCount} of {Object.keys(results).length} saved{Object.keys(results).length > okCount ? ` · ${Object.keys(results).length - okCount} not saved` : ''}
            </span>
          }
        >
          <div className="border-border hidden overflow-x-auto rounded-lg border sm:block">
            <table className="data-table table-compact w-full min-w-[720px]" data-results-table>
              <thead>
                <tr className="bg-secondary divide-border/60 divide-x">
                  <th style={{ width: 36 }} />
                  <th>Material</th>
                  {anyStyle && <th style={{ width: '18%' }}>Style</th>}
                  <th style={{ textAlign: 'right', width: '8rem' }}>Asked</th>
                  <th style={{ textAlign: 'right', width: '14rem' }}>Result</th>
                </tr>
              </thead>
              {approveGroups.map((g) => (
                <tbody key={g.key} className="border-border border-t-2">
                  <tr className="bg-secondary/60">
                    <td colSpan={anyStyle ? 5 : 4} className="px-3 py-1.5">
                      <span className="text-primary font-mono text-xs font-semibold">{g.moNumber ?? 'No manufacturing order'}</span>
                      <span className="text-muted-foreground ml-2 text-[11px]">
                        {g.plans.length} {g.plans.length === 1 ? 'requisition' : 'requisitions'}
                      </span>
                    </td>
                  </tr>
                  {g.plans.map((p) => {
                    const r = results[p.mr.id]
                    const mats = resultLines(p)
                    return (
                      <Fragment key={p.mr.id}>
                        <tr className={r ? (r.ok ? 'bg-card' : 'bg-red-500/5') : 'bg-card opacity-70'} data-result-mr={p.mr.mrNumber}>
                          <td>{resultIcon(r)}</td>
                          <td colSpan={anyStyle ? 4 : 3}>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                              <span className="text-foreground font-mono text-[13px] font-semibold">{p.mr.mrNumber}</span>
                              <span className="badge badge-neutral">{p.mr.department.name}</span>
                              {action === 'approve' && r?.ok ? (
                                approvalTag(p)
                              ) : (
                                <span className={r ? (r.ok ? 'text-foreground' : 'font-medium text-red-500') : 'text-muted-foreground'}>
                                  {r ? r.message : p.why ?? 'Nothing ticked on it: left as it was.'}
                                </span>
                              )}
                              <span className="ml-auto flex items-center gap-2">
                                {r?.blocks?.length ? (
                                  <button type="button" className="btn-primary h-7 px-2.5 text-xs" onClick={() => setScanning(r.blocks!)}>
                                    <ScanLine size={13} /> Scan to issue
                                  </button>
                                ) : null}
                                {r?.ok && r.outward && (
                                  <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => onLabels(r.outward!)}>
                                    <Tag size={13} /> Labels
                                  </button>
                                )}
                              </span>
                            </div>
                            {!!r?.blocks?.length && (
                              <div className="warn-text mt-1 text-[11px]">
                                {r.blocks.length === 1 ? `${r.blocks[0].itemName} is` : `${r.blocks.length} items are`} in stickered packages — issued by scanning stickers.
                              </div>
                            )}
                          </td>
                        </tr>
                        {mats.map((m) => (
                          <tr key={m.id} data-result-line={m.code}>
                            <td />
                            <td className="text-xs">
                              <span className="text-primary font-mono">{m.code}</span> — <span className="text-foreground">{m.name}</span>
                              {m.shade && <div className="text-muted-foreground text-[11px]">{m.shade}</div>}
                            </td>
                            {anyStyle && <td className="text-muted-foreground text-xs">{m.style || '—'}</td>}
                            <td className="text-right text-xs tabular-nums">
                              <span className="text-foreground">{fmt(m.asked)}</span> <span className="text-muted-foreground">{m.unit}</span>
                            </td>
                            <td className="text-right">
                              <span className={`badge ${m.cls} whitespace-normal text-left`}>{m.text}</span>
                            </td>
                          </tr>
                        ))}
                      </Fragment>
                    )
                  })}
                </tbody>
              ))}
            </table>
          </div>
          {/* On a phone: a card a requisition, each material's result under it. */}
          <div className="space-y-3 sm:hidden">
            {approveGroups.map((g) => (
              <div key={g.key} className="space-y-2">
                <p className="text-primary px-1 font-mono text-xs font-semibold">{g.moNumber ?? 'No manufacturing order'}</p>
                {g.plans.map((p) => {
                  const r = results[p.mr.id]
                  return (
                    <div key={p.mr.id} className={`border-border rounded-lg border p-3 ${r ? (r.ok ? 'bg-card' : 'bg-red-500/5') : 'bg-card opacity-70'}`}>
                      <div className="flex items-center gap-2">
                        {resultIcon(r)}
                        <span className="text-foreground font-mono text-[13px] font-semibold">{p.mr.mrNumber}</span>
                        <span className="badge badge-neutral">{p.mr.department.name}</span>
                      </div>
                      {action === 'approve' && r?.ok ? (
                        <div className="mt-1.5">{approvalTag(p)}</div>
                      ) : (
                        <p className={`mt-1 text-[11px] ${r ? (r.ok ? 'text-foreground' : 'font-medium text-red-500') : 'text-muted-foreground'}`}>{r ? r.message : p.why ?? 'Nothing ticked on it: left as it was.'}</p>
                      )}
                      <ul className="border-border divide-border mt-2 divide-y border-t">
                        {resultLines(p).map((m) => (
                          <li key={m.id} className="flex items-start justify-between gap-2 py-2 text-xs">
                            <span className="min-w-0">
                              <span className="text-foreground block">{m.name}</span>
                              <span className="text-muted-foreground block text-[11px]">
                                <span className="font-mono">{m.code}</span> · asked {fmt(m.asked)} {m.unit}
                              </span>
                            </span>
                            <span className={`badge ${m.cls} shrink-0`}>{m.text}</span>
                          </li>
                        ))}
                      </ul>
                      {(r?.blocks?.length || (r?.ok && r.outward)) && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {!!r?.blocks?.length && (
                            <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => setScanning(r.blocks!)}>
                              <ScanLine size={14} /> Scan to issue
                            </button>
                          )}
                          {r?.ok && r.outward && (
                            <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => onLabels(r.outward!)}>
                              <Tag size={13} /> Labels
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        </Section>
      )}
      {scanning && <ScanIssueModal blocks={scanning} onIssued={scannedOff} onClose={() => setScanning(null)} />}
      {refusing && (
        <ReasonDialog
          title={`Refuse ${refusing.name}?`}
          description="Only this material is refused; the rest of the requisition is decided as ticked. Saved when you press the window's button."
          confirmLabel="Refuse it"
          danger
          minLength={3}
          placeholder="Why it is refused"
          onConfirm={(reason) => {
            setRefuse((r) => ({ ...r, [refusing.lineId]: reason }))
            setLineTicked((t) => ({ ...t, [refusing.lineId]: false }))
            setRefusing(null)
          }}
          onCancel={() => setRefusing(null)}
        />
      )}
      {dropping && dropping.mr.mo && (
        <NotNeededDialog
          moId={dropping.mr.mo.id}
          moNumber={dropping.mr.mo.moNumber}
          item={dropping.line.item}
          target={{ mrLineId: dropping.line.id }}
          still={`${fmt(Math.max(0, Number(dropping.line.requestedQty) - Number(dropping.line.issuedQty)))} ${dropping.line.item.uom.symbol} on ${dropping.mr.mrNumber}`}
          onClose={() => setDropping(null)}
          onSaved={(msg) => dropped(dropping.mr.id, dropping.line.id, msg)}
        />
      )}
    </FormFrame>
  )
}
