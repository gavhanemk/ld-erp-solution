'use client'

import Link from 'next/link'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, CheckCheck, CheckCircle2, Hand, Loader2, MapPin, PackageCheck, Printer, ScanLine, Truck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { newRequestId } from '@/lib/utils'
import { Scanner } from '@/components/packages/Scanner'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import type { PickList, SendList, SendListResult } from '@/components/inventory/issuePickLink'
import { IssueListsBlock } from '@/components/inventory/IssueListsBlock'
import { NoScanWhy, noWhy, whyOf, whyProblem, type Why } from '@/components/inventory/NoScanWhy'

/*
 * The issue QR's page on the store phone (29 Dec 2026, the owner: "the phone displays all selected materials, their
 * sticker details and quantities … the store user physically collects the materials and verifies them … confirms
 * Issue / Out"). The QR opens the desk's list, kept on the server: one scan for the whole issue, however many boxes.
 * A material issued by quantity (buttons, trims) is checked in one tap, "All collected"; a roll or other scan-each
 * item is scanned box by box, or ticked by hand with a reason. Issue runs the desk's own issue: stock goes down only
 * then, each quantity off its own sticker, and the list is issued once.
 *
 * A Job Work Out's send list opens here too (`?mo=…&p=…`, One QR for all, 31 Dec 2026, the owner: "Scanning it should
 * process all selected stickers together, just like scanning each sticker individually"): the same boxes checked the
 * same way, then Send makes the order's challans to the job worker, once, with the desk's dispatch details.
 */

interface MrDetail {
  id: string
  mrNumber: string
  department: { name: string }
  mo?: { moNumber: string } | null
  lines: Array<{ id: string; item: { code: string; name: string; uom: { symbol: string } } }>
}
/** How a box was checked on the phone: scanned, ticked by hand (with why), or collected with its whole material. */
type Mark = { by: 'scan' } | { by: 'hand'; reason: string } | { by: 'collected' }

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const ownNumber = (code: string, itemCode: string) => (code.startsWith(`${itemCode}-`) ? code.slice(itemCode.length + 1) : code)
const whenText = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

export default function IssuePickPage() {
  const [ids, setIds] = useState<{ mrId: string | null; moId: string | null; listId: string } | null>(null)
  const [list, setList] = useState<PickList | null>(null)
  /** A Job Work Out's send list, instead of a requisition's issue list. */
  const [send, setSend] = useState<SendList | null>(null)
  /** The vehicle at the door: the desk's, changed here if another one came. */
  const [vehicleNo, setVehicleNo] = useState('')
  const [sentDoc, setSentDoc] = useState<SendListResult | null>(null)
  const [mr, setMr] = useState<MrDetail | null>(null)
  const [byQuantity, setByQuantity] = useState<Set<string>>(new Set())
  const [racks, setRacks] = useState<Record<string, string | null>>({})
  const [problem, setProblem] = useState<string | null>(null)
  const [marks, setMarks] = useState<Record<string, Mark>>({})
  const [say, setSay] = useState<{ ok: boolean; text: string } | null>(null)
  const [hand, setHand] = useState<{ key: string; code: string } | null>(null)
  /** Why a box is ticked by hand (31 Dec 2026, the owner: a reason picked from the list, whatever the item). */
  const [handWhy, setHandWhy] = useState<Why>(noWhy)
  const [handTried, setHandTried] = useState(false)
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState<{ message: string; fresh: number } | null>(null)
  /** Materials collected in one tap whose boxes are shown again. */
  const [opened, setOpened] = useState<Set<string>>(new Set())
  /** Issued already, from this phone or another: when. */
  const [already, setAlready] = useState<string | null>(null)
  const requestId = useRef(newRequestId())

  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const mrId = q.get('mr')
    const moId = q.get('mo')
    const listId = q.get('p')
    if ((!mrId && !moId) || !listId) {
      setProblem('This link is not complete. Scan the QR on the desk again.')
      return
    }
    setIds({ mrId, moId: mrId ? null : moId, listId })
  }, [])

  // A Job Work Out's send list: everything the phone needs comes with it (names, racks, by quantity, dispatch).
  useEffect(() => {
    if (!ids?.moId) return
    const moId = ids.moId
    void (async () => {
      try {
        const s = await api.get<{ data: SendList }>(`/production/orders/${moId}/job-work-out/pick-lists/${ids.listId}`)
        setSend(s.data)
        setByQuantity(new Set(s.data.byQuantity))
        setRacks(Object.fromEntries(s.data.stickers.map((x) => [x.code, x.rack])))
        setVehicleNo(s.data.dispatch.vehicleNo ?? '')
        if (s.data.issuedAt) setAlready(s.data.issuedAt)
      } catch (e) {
        setProblem(e instanceof ApiError ? e.message : 'Could not read this send. Check the connection and scan the QR again.')
      }
    })()
  }, [ids])

  // The list, the requisition, which items go by quantity, and each sticker's rack (the slip's own preview: nothing is issued).
  useEffect(() => {
    if (!ids?.mrId) return
    const mrId = ids.mrId
    void (async () => {
      try {
        const [l, m, f] = await Promise.all([
          api.get<{ data: PickList }>(`/inventory/requisitions/${mrId}/pick-lists/${ids.listId}`),
          api.get<{ data: MrDetail }>(`/inventory/requisitions/${mrId}`),
          api.get<{ data: { stickers?: { byQuantity?: string[] } } }>(`/inventory/requisitions/${mrId}/fulfil`),
        ])
        setMr(m.data)
        setList(l.data)
        setByQuantity(new Set(f.data.stickers?.byQuantity ?? []))
        if (l.data.issuedAt) return setAlready(l.data.issuedAt)
        const pv = await api.post<{ data: { pickList?: Array<{ code: string; rack?: string | null }> } }>(`/inventory/requisitions/${mrId}/issue-all/preview`, {
          stickers: l.data.stickers.map(({ code: _c, ...s }) => s),
          lines: l.data.lines,
        })
        setRacks(Object.fromEntries((pv.data.pickList ?? []).map((p) => [p.code, p.rack ?? null])))
      } catch (e) {
        setProblem(e instanceof ApiError ? e.message : 'Could not read this issue. Check the connection and scan the QR again.')
      }
    })()
  }, [ids])

  const lineOf = (lineId: string) => {
    if (!send) return mr?.lines.find((l) => l.id === lineId)
    const it = send.items[lineId]
    return it ? { id: lineId, item: { code: it.code, name: it.name, uom: { symbol: it.unit } } } : undefined
  }
  // The boxes, the same for an issue list and a send list: each sticker, and each quantity with no sticker.
  const src = useMemo(
    () =>
      list
        ? { stickers: list.stickers.map((x) => ({ packageId: x.packageId, lineId: x.lineId, code: x.code, qty: x.qty })), lines: list.lines }
        : send
          ? { stickers: send.stickers.map((x) => ({ packageId: x.packageId, lineId: x.lineId, code: x.code, qty: x.qty })), lines: send.lines }
          : null,
    [list, send],
  )
  const rows = useMemo(() => {
    if (!src) return []
    const s = src.stickers.map((x) => ({ key: x.packageId, kind: 'sticker' as const, lineId: x.lineId, code: x.code, qty: x.qty, why: null as string | null }))
    const t = src.lines.map((x, i) => ({ key: `t:${i}`, kind: 'typed' as const, lineId: x.lineId, code: '', qty: x.issueQty, why: x.unscannedReason ?? null }))
    return [...s, ...t]
  }, [src])
  // Its words: Issue for a requisition, Send for a Job Work Out.
  const v = send ? { Verb: 'Send', past: 'sent', done: 'Sent', already: 'Already sent' } : { Verb: 'Issue', past: 'issued', done: 'Issued', already: 'Already issued' }
  /** Scanned on the phone is a real scan; ticked by hand, or collected with its material, goes as without scanning. */
  const markOf = (packageId: string) => {
    const m = marks[packageId]
    const why = m?.by === 'hand' ? m.reason || null : m?.by === 'collected' ? 'Collected, checked on the phone' : null
    return m && m.by !== 'scan' ? { unscanned: true, unscannedReason: why } : {}
  }
  const groups = useMemo(() => {
    const m = new Map<string, typeof rows>()
    for (const r of rows) m.set(r.lineId, [...(m.get(r.lineId) ?? []), r])
    return [...m.entries()]
  }, [rows])
  const checked = rows.filter((r) => marks[r.key]).length
  const missing = rows.filter((r) => !marks[r.key])

  const onCode = (raw: string) => {
    // Another issue QR scanned here: its own list opens.
    if (raw.startsWith('/inventory/issue-pick?')) return void window.location.assign(raw)
    const c = raw.trim().toUpperCase()
    if (!c) return
    const hit = rows.find((r) => r.kind === 'sticker' && (r.code.toUpperCase() === c || r.code.toUpperCase().endsWith(`-${c}`)))
    if (!hit) return setSay({ ok: false, text: `${raw.trim()} is not on this list. Check the box.` })
    if (marks[hit.key]?.by === 'scan') return setSay({ ok: true, text: `${hit.code} is already checked.` })
    setMarks((m) => ({ ...m, [hit.key]: { by: 'scan' } }))
    setSay({ ok: true, text: `${hit.code} checked.` })
  }

  const issue = async () => {
    if ((!list && !send) || !ids) return
    if (missing.length) return setTried(true)
    setSaving(true)
    setProblem(null)
    try {
      if (send && ids.moId) {
        // The desk's send, as it was made, with each box as checked here; the vehicle as typed here.
        const { challanDate, ...dispatch } = send.dispatch
        const res = await api.post<{ message?: string; data?: SendListResult }>(`/production/orders/${ids.moId}/job-work-out`, {
          requestId: requestId.current,
          pickListId: send.id,
          target: send.target,
          jobWorkerId: send.jobWorker.id,
          stickers: send.stickers.map((s) => ({ packageId: s.packageId, lineId: s.lineId, qty: s.qty, fifoReason: s.fifoReason, ...markOf(s.packageId) })),
          lines: send.lines.map((l) => ({ lineId: l.lineId, warehouseId: l.warehouseId, issueQty: l.issueQty, unscannedReason: l.unscannedReason })),
          ...dispatch,
          ...(challanDate ? { challanDate } : {}),
          vehicleNo: vehicleNo.trim() || null,
        })
        setSentDoc(res.data ?? null)
        setDone({ message: res.message ?? 'Sent.', fresh: 0 })
        return
      }
      if (!list || !ids.mrId) return
      const res = await api.post<{ message?: string; data?: { issued?: Array<{ newSticker: { id: string } | null }> } }>(`/inventory/requisitions/${ids.mrId}/issue-all`, {
        requestId: requestId.current,
        pickListId: list.id,
        stickers: list.stickers.map((s) => ({
          packageId: s.packageId,
          lineId: s.lineId,
          qty: s.qty,
          fifoReason: s.fifoReason,
          toContractorId: s.toContractorId,
          ...markOf(s.packageId),
        })),
        lines: list.lines.map((l) => ({ ...l, warehouseId: l.warehouseId ?? undefined })),
      })
      setDone({ message: res.message ?? 'Issued.', fresh: (res.data?.issued ?? []).filter((x) => x.newSticker).length })
    } catch (e) {
      if (e instanceof ApiError && e.code === 'LIST_ISSUED') return setAlready(new Date().toISOString())
      setProblem(e instanceof ApiError ? e.message : `The connection was lost. Nothing was ${v.past}; press ${v.Verb} again.`)
    } finally {
      setSaving(false)
    }
  }

  // A send list sent: its challans, to print, and its job work order.
  const challansSent = sentDoc ?? send?.result ?? null
  if (send && (done || already))
    return (
      <div className="mx-auto max-w-lg px-4 py-10 text-center" data-pick-done={done ? '' : undefined} data-pick-already={already ? '' : undefined}>
        <CheckCircle2 size={56} className="mx-auto text-emerald-500" />
        <h1 className="mt-4 text-2xl font-semibold text-foreground">{done ? v.done : v.already}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {done ? done.message : `This list was sent${send.issuedAt ? ` on ${whenText(send.issuedAt)}` : ''}${send.issuedBy ? ` by ${send.issuedBy}` : ''}. Nothing more went out. For more, make a new QR on the desk.`}
        </p>
        {challansSent && (
          <ul className="mt-5 divide-y divide-border overflow-hidden rounded-lg border border-border text-left" data-pick-challans>
            {challansSent.challans.map((c) => (
              <li key={c.id} className="flex items-center gap-3 px-3.5 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block font-mono font-semibold text-foreground">{c.challanNumber}</span>
                  <span className="block text-xs text-muted-foreground">
                    {c.from ? `From ${c.from} · ` : ''}
                    {c.lines} {c.lines === 1 ? 'material' : 'materials'}
                    {c.status === 'PENDING_APPROVAL' ? ' · waiting for approval' : ''}
                  </span>
                </span>
                <a href={`/print/job-work/${c.id}`} target="_blank" rel="noreferrer" className="btn-secondary h-8 px-3 text-xs">
                  <Printer size={13} /> Print
                </a>
              </li>
            ))}
          </ul>
        )}
        <Link href={challansSent ? `/inventory/job-work/orders/${challansSent.order.id}` : '/inventory/job-work'} className="btn-secondary mt-6 inline-flex">
          {challansSent ? `Open ${challansSent.order.orderNumber}` : 'Back to Job Work'}
        </Link>
      </div>
    )

  if (done || already)
    return (
      <div className="mx-auto max-w-lg px-4 py-10 text-center" data-pick-done={done ? '' : undefined} data-pick-already={already ? '' : undefined}>
        <CheckCircle2 size={56} className="mx-auto text-emerald-500" />
        <h1 className="mt-4 text-2xl font-semibold text-foreground">{done ? 'Issued' : 'Already issued'}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {done ? done.message : `This list was issued${list?.issuedAt ? ` on ${whenText(list.issuedAt)}` : ''}. Nothing more was issued. For more, make a new QR on the desk.`}
        </p>
        {/* Issued before: the list in detail, what each sticker did (29 Dec 2026). */}
        {already && list && (
          <div className="mt-5 text-left">
            <IssueListsBlock
              lists={[
                {
                  id: list.id,
                  ref: list.ref,
                  createdAt: list.createdAt,
                  createdBy: list.createdBy,
                  issuedAt: list.issuedAt ?? already,
                  issuedBy: list.issuedBy ?? null,
                  stickers: list.result ?? list.stickers.map((s) => ({ code: s.code, item: lineOf(s.lineId)?.item.name ?? '', unit: lineOf(s.lineId)?.item.uom.symbol ?? '', qty: s.qty, left: null, issuedAs: null })),
                  loose: list.lines.map((x) => ({ item: lineOf(x.lineId)?.item.name ?? '', unit: lineOf(x.lineId)?.item.uom.symbol ?? '', qty: x.issueQty })),
                },
              ]}
            />
          </div>
        )}
        {done && done.fresh > 0 && (
          <p className="warn-text mx-auto mt-4 max-w-sm rounded-lg bg-amber-500/10 px-4 py-3 text-sm">
            {done.fresh} new {done.fresh === 1 ? 'sticker' : 'stickers'} to print for what went out — print {done.fresh === 1 ? 'it' : 'them'} on the desk under Stickers &amp; Scan → Ready to print.
          </p>
        )}
        <Link href="/inventory/requisitions" className="btn-secondary mt-6 inline-flex">
          Back to requisitions
        </Link>
      </div>
    )

  return (
    <div className="mx-auto max-w-2xl space-y-4 px-3 pb-32 pt-3 sm:px-4">
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="flex items-start gap-3">
          <span className="bg-primary/10 text-primary flex h-11 w-11 shrink-0 items-center justify-center rounded-xl">
            <PackageCheck size={22} />
          </span>
          <div className="min-w-0 flex-1">
            {send ? (
              <>
                <h1 className="text-xl font-semibold text-foreground">Send out · {send.moNumber}</h1>
                <p className="text-sm text-muted-foreground" data-pick-send-to>
                  {[`Send list ${send.ref}`, send.jobWorker.name ? `to ${send.jobWorker.name}` : null, send.process, send.customer, send.createdBy ? `from ${send.createdBy}` : null].filter(Boolean).join(' · ')}
                </p>
              </>
            ) : (
              <>
                <h1 className="text-xl font-semibold text-foreground">Issue{mr ? ` · ${mr.mrNumber}` : ''}</h1>
                <p className="text-sm text-muted-foreground">
                  {mr ? [list?.ref ? `Issue list ${list.ref}` : null, mr.department.name, mr.mo?.moNumber, list?.createdBy ? `from ${list.createdBy}` : null].filter(Boolean).join(' · ') : ids?.moId ? 'Reading the send…' : 'Reading the issue…'}
                </p>
              </>
            )}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          <span className="badge badge-neutral">
            {rows.length} {rows.length === 1 ? 'box' : 'boxes'} · {groups.length} {groups.length === 1 ? 'material' : 'materials'}
          </span>
          <span className={`badge ${checked === rows.length && rows.length ? 'badge-success' : 'badge-warning'}`} data-pick-count>
            {checked} of {rows.length} checked
          </span>
        </div>
      </div>

      {problem && (
        <p className="flex items-start gap-2 rounded-lg bg-red-500/10 px-4 py-3 text-sm text-red-600" role="alert" data-pick-problem>
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {problem}
        </p>
      )}

      {/* The send's dispatch, from the desk: the vehicle may be changed here, the e-way bills were checked there. */}
      {send && (
        <div className="rounded-xl border border-border bg-card p-4" data-pick-dispatch>
          <p className="mb-2 flex items-center gap-1.5 text-sm font-medium text-foreground">
            <Truck size={16} className="text-primary" /> Dispatch
          </p>
          <label className="block">
            <span className="form-label">Vehicle number</span>
            <input className="form-input" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value.toUpperCase())} placeholder="Own vehicle / none" maxLength={20} data-pick-vehicle />
          </label>
          <p className="mt-2 text-xs text-muted-foreground">
            {[
              send.dispatch.eWayBills.filter((w) => w.eWayBillNo).length ? `E-way bill ${send.dispatch.eWayBills.map((w) => w.eWayBillNo).filter(Boolean).join(', ')}` : send.dispatch.eWayBillNo ? `E-way bill ${send.dispatch.eWayBillNo}` : 'No e-way bill typed on the desk',
              send.dispatch.transporter ? `Transporter ${send.dispatch.transporter}` : null,
              send.dispatch.expectedBackOn ? `Expected back ${new Date(send.dispatch.expectedBackOn).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      )}

      {src && (
        <>
          <div className="rounded-xl border border-primary/40 bg-card p-4">
            <p className="mb-2 flex items-center gap-1.5 text-sm font-medium text-foreground">
              <ScanLine size={16} className="text-primary" /> Scan a sticker to check its box
            </p>
            <Scanner onCode={onCode} placeholder="Scan or type the sticker number" submitLabel="Check" cameraLabel="Scan with camera" ariaLabel="Scan a box's sticker" />
            {say && (
              <p className={`mt-2 flex items-center gap-1.5 text-sm ${say.ok ? 'text-emerald-600' : 'text-red-600'}`} role="status" data-pick-say>
                {say.ok ? <Check size={15} /> : <AlertTriangle size={15} />} {say.text}
              </p>
            )}
          </div>

          {groups.map(([lineId, rs]) => {
            const l = lineOf(lineId)
            const unit = l?.item.uom.symbol ?? ''
            const total = rs.reduce((t, r) => t + r.qty, 0)
            // Issued by quantity: the whole material checked in one tap, once its boxes are in hand.
            const quantityItem = byQuantity.has(lineId)
            const open = rs.filter((r) => !marks[r.key])
            // All collected in one tap: folded to one line, so the rest of the list stays in view.
            const folded = quantityItem && rs.length > 1 && open.length === 0 && rs.every((r) => marks[r.key]?.by === 'collected') && !opened.has(lineId)
            return (
              <section key={lineId} className="overflow-hidden rounded-xl border border-border bg-card" data-pick-material={l?.item.code}>
                <div className="flex items-center justify-between gap-2 border-b border-border bg-secondary/50 px-4 py-2.5">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-foreground">{l?.item.name ?? 'Material'}</span>
                    <span className="block text-xs text-muted-foreground tabular-nums">
                      {rs.length} {rs.length === 1 ? 'box' : 'boxes'} · {fmt(total)} {unit} · {quantityItem ? 'by quantity' : 'scan each'}
                    </span>
                  </span>
                  {quantityItem && open.length > 0 && (
                    <button
                      type="button"
                      className="btn-primary h-9 shrink-0 px-3 text-xs"
                      onClick={() => setMarks((x) => ({ ...x, ...Object.fromEntries(open.map((r) => [r.key, { by: 'collected' } as Mark])) }))}
                      data-pick-all={l?.item.code}
                    >
                      <CheckCheck size={14} /> All {open.length} collected
                    </button>
                  )}
                </div>
                {folded ? (
                  <div className="flex items-center gap-3 px-4 py-3" data-pick-folded={l?.item.code}>
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                      <CheckCheck size={16} />
                    </span>
                    <span className="min-w-0 flex-1 text-sm font-semibold text-emerald-600">All {rs.length} boxes collected</span>
                    <span className="flex shrink-0 items-center gap-3 whitespace-nowrap">
                      <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setOpened((x) => new Set([...x, lineId]))}>
                        Show boxes
                      </button>
                      <button
                        type="button"
                        className="text-xs text-muted-foreground hover:underline"
                        onClick={() => setMarks((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !rs.some((r) => r.key === k))))}
                      >
                        Undo all
                      </button>
                    </span>
                  </div>
                ) : (
                <ul className="divide-y divide-border">
                  {rs.map((r) => {
                    const m = marks[r.key]
                    const rack = r.kind === 'sticker' ? racks[r.code] : null
                    return (
                      <li key={r.key} className={`flex items-center gap-3 px-4 py-3 ${m ? 'bg-emerald-500/5' : ''}`} data-pick-row={r.code || r.key}>
                        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${m ? 'bg-emerald-600 text-white' : 'border-2 border-border'}`}>
                          {m && (m.by === 'hand' ? <Hand size={14} /> : <Check size={16} />)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold text-foreground">{r.kind === 'sticker' ? ownNumber(r.code, l?.item.code ?? '') : 'No sticker'}</span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                            {rack && (
                              <span className="flex items-center gap-0.5">
                                <MapPin size={11} /> Rack {rack}
                              </span>
                            )}
                            {m?.by === 'scan' && <span className="text-emerald-600">Scanned</span>}
                            {m?.by === 'collected' && <span className="text-emerald-600">Collected</span>}
                            {m?.by === 'hand' && <span className="warn-text">By hand{m.reason ? `: ${m.reason}` : ''}</span>}
                            {r.why && <span className="warn-text">No sticker: {r.why}</span>}
                          </span>
                        </span>
                        {/* Its own column, right-aligned, so figures line up down the list instead of trailing the name at whatever width it happens to be. */}
                        <span className="w-16 shrink-0 text-right text-sm font-medium tabular-nums text-foreground sm:w-20">
                          {fmt(r.qty)} <span className="text-xs font-normal text-muted-foreground">{unit}</span>
                        </span>
                        {/* Another fixed column: the action ends at the same edge on every row, whether it says "Undo" or "Can't scan". */}
                        <span className="flex w-20 shrink-0 justify-end sm:w-24">
                          {!m ? (
                            <button
                              type="button"
                              className="btn-secondary h-9 px-2.5 text-xs"
                              onClick={() => (r.kind === 'typed' ? setMarks((x) => ({ ...x, [r.key]: { by: 'collected' } })) : (setHandWhy(noWhy), setHandTried(false), setHand({ key: r.key, code: r.code })))}
                              data-pick-hand={r.code || r.key}
                            >
                              {r.kind === 'typed' ? 'Collected' : "Can't scan"}
                            </button>
                          ) : (
                            <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={() => setMarks((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== r.key)))}>
                              Undo
                            </button>
                          )}
                        </span>
                      </li>
                    )
                  })}
                </ul>
                )}
              </section>
            )
          })}
        </>
      )}

      {/* Issue: always at hand at the bottom of the phone. */}
      {src && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 px-3 py-3 backdrop-blur sm:px-4" data-pick-bar>
          <div className="mx-auto max-w-2xl">
            {tried && missing.length > 0 && (
              <p className="warn-text mb-2 text-xs" data-pick-missing>
                Still to check: {missing.map((r) => (r.kind === 'sticker' ? ownNumber(r.code, lineOf(r.lineId)?.item.code ?? '') : `${lineOf(r.lineId)?.item.name ?? ''} (no sticker)`)).join(', ')}
              </p>
            )}
            <button type="button" className="btn-primary h-12 w-full text-base" onClick={() => void issue()} disabled={saving} data-pick-issue>
              {saving ? <Loader2 size={18} className="animate-spin" /> : send ? <Truck size={18} /> : <PackageCheck size={18} />} {v.Verb} {checked} of {rows.length}
            </button>
          </div>
        </div>
      )}

      {hand && (
        <ReasonDialog
          title={`Tick ${hand.code} by hand?`}
          description={`Emergency only: its sticker will not scan. It goes as ${v.past} without scanning — pick why. The reason is kept ${send ? 'on the challan' : 'on the sticker'}.`}
          confirmLabel="Tick it"
          requireReason={false}
          onConfirm={() => {
            if (whyProblem(handWhy)) return setHandTried(true)
            // The issue keeps up to 200 letters of a reason, as the desk's box does.
            setMarks((m) => ({ ...m, [hand.key]: { by: 'hand', reason: whyOf(handWhy).slice(0, 200) } }))
            setHand(null)
          }}
          onCancel={() => setHand(null)}
        >
          <div className="flex flex-wrap items-end gap-3" data-pick-why>
            <NoScanWhy name="hand" value={handWhy} onChange={setHandWhy} />
          </div>
          {handTried && whyProblem(handWhy) && (
            <p className="mt-2 text-xs text-red-500" role="alert">
              {whyProblem(handWhy)}
            </p>
          )}
        </ReasonDialog>
      )}
    </div>
  )
}
