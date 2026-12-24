'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ClipboardList,
  FileText,
  History,
  Layers,
  Pencil,
  Printer,
  LockKeyhole,
  PackageOpen,
} from 'lucide-react'
import { api, ApiError, apiErrorMessage, can } from '@/lib/api'
import { itemShade } from '@/lib/items'
import { formatDate, formatRupees } from '@/lib/utils'
import {
  SAMPLE_MATERIAL_SOURCE_LABEL,
  SAMPLE_CLOSEOUT_LABEL,
  SAMPLE_REASON_MIN,
  SAMPLE_STATE_LABEL,
  colourOutcomes,
  handoverReady,
  lineRequiredQty,
  perPieceAverage,
  type SampleCloseOutKind,
  type SampleItemOption,
  type SampleNeed,
  techPackRefFrom,
  constructionLines,
} from '@ld-erp/shared'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import { Field, SampleSpecEditor } from './SampleSpecEditor'
import { Section } from '@/components/purchase/Section'
import type { SampleRequest, Lookups, SampleMaterial, SampleRound, SampleDispatch } from './types'
import { SmartSelect } from '@/components/ui/SmartSelect'
import {
  colourGrid,
  colourSummary,
  eventLabel,
  eventNote,
  makingOf,
  closeOutBlocker,
  coverOf,
  issueCap,
  leftovers,
  lineColour,
  lineItem,
  lineSourcing,
  orderSummary,
  SOURCING_STATUS_LABEL,
  materialActions,
  materialHeld,
  measureMatrix,
  MATERIAL_KIND_LABEL,
  groupEntry,
  groupOf,
  averagePerPiece,
  averageText,
  groupStanding,
  IN_HOUSE_LABEL,
  openingStep,
  piecesForLine,
  roundHasWaste,
  roundIdFor,
  stepAddress,
  SAMPLE_GROUPS,
  STEP_SHORT,
  roundItems,
  sampleFlow,
  stateBadge,
  stepFacts,
  storeNote,
  usageRows,
  withRequestStyle,
  type MaterialKind,
  type StepDoneResult,
  type SampleSection,
} from './samplingFlow'
import { limitDecimals, materialCost, MATERIAL_COST_LABEL, plural, rateFigure, type SpecTab } from './specRules'
import { SampleRequestEditor } from './SampleRequestEditor'
import { SampleFiles } from './SampleFiles'
import { IssueAllWindow, UseAllWindow, type BatchLine } from './SampleMaterialBatch'
import { SampleStyleCard } from './SampleStyleCard'
import { SampleMaking } from './SampleMaking'
import { SampleCosting } from './SampleCost'
import { SampleHandoverSection } from './SampleHandover'
import {
  CancelDispatchWindow,
  ColourTable,
  DecisionWindow,
  DispatchList,
  DispatchWindow,
  DropWindow,
  QcResults,
  QcWindow,
  RequestColours,
} from './SampleReview'
import { PurchaseOrderDialog } from '@/components/purchase/PurchaseOrderDialog'
import Link from 'next/link'

const STALE_TEXT =
  'This request changed in another window. Your entries are still here, but have not been saved. Copy any details you need, then reopen the request to review the latest version.'

export function SampleWorkspace({
  initial,
  lookups: loaded,
  back,
  onItemsFound,
  initialStep,
  initialRound,
  initialRead,
  initialNote,
}: {
  initial: SampleRequest
  lookups: Lookups
  back: () => void
  /** Materials found or added from the sample BOM, for the page's lists to keep. */
  onItemsFound: (items: SampleItemOption[]) => void
  /** The step and round the address names (`?step=`, `&round=`); else where the flow says. */
  initialStep?: SampleSection | null
  initialRound?: number | null
  /** The file a new request was made with (`?read=`): its tech pack reader opens on it, once (LD-559). */
  initialRead?: string
  /** What the page has to say on opening, such as a file that did not upload; stays until the next action. */
  initialNote?: string
}) {
  const [request, setRequest] = useState(initial),
    [selected, setSelected] = useState(() => roundIdFor(initial, initialRound)),
    [tab, setTab] = useState<SampleSection>(() => openingStep(initial, initialRound, initialStep))
  const [dirty, setDirty] = useState(false)
  const [editingRequest, setEditingRequest] = useState(false)
  // Files being sent: the rest of the request waits, as it does for a save.
  const [filing, setFiling] = useState(false)
  // Bumped when the style changes, so the draft specification reopens as the
  // server refitted it rather than as it was on screen.
  const [specEpoch, setSpecEpoch] = useState(0)
  // The part of the draft specification to unfold and scroll to, asked for by the tech pack window (LD-559); held until the editor has shown it.
  const [reveal, setReveal] = useState<{ key: SpecTab; n: number } | null>(null)
  // The version every action is sent with. Read from here, not from the
  // request on screen: several files are filed one after another, each
  // moving the version on before the screen has drawn the last.
  const versionRef = useRef(initial.version)
  versionRef.current = Math.max(versionRef.current, request.version)
  const lookups = useMemo(() => withRequestStyle(loaded, request.style), [loaded, request.style])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    // What the server allowed but wants said, such as a route with no check; or what the page opened with.
    [warnings, setWarnings] = useState<string[]>(() => (initialNote ? [initialNote] : []))
  // The "did not upload" note goes once a file is added in Files: the merchandiser did what it asked.
  const filesAtOpen = useRef(initial.attachments?.length ?? 0)
  useEffect(() => {
    if (initialNote && (request.attachments?.length ?? 0) > filesAtOpen.current)
      setWarnings((w) => w.filter((x) => x !== initialNote))
  }, [initialNote, request.attachments?.length])
  // The file to start reading on opening: offered to Files once, then let go, so coming back to this step opens nothing.
  const [readFirst, setReadFirst] = useState(initialRead ?? '')
  // A "saved" line fades after a few seconds (owner, 12 Dec 2026: less text): the
  // Next bar and the badges already show what changed. Errors and warnings stay.
  useEffect(() => {
    if (!message) return
    const t = setTimeout(() => setMessage(''), 5000)
    return () => clearTimeout(t)
  }, [message])
  // The material line whose issue, use or return window is open.
  const [recording, setRecording] = useState('')
  // Every line at once: the issue window, or the what-was-used window.
  const [batch, setBatch] = useState<'' | 'ISSUE' | 'USE'>('')
  // The QC, dispatch, decision or challan-cancel window that is open.
  const [review, setReview] = useState<
    | { kind: 'QC' | 'DISPATCH' | 'DECIDE' | 'DROP' }
    | { kind: 'CANCEL'; dispatch: SampleDispatch }
    | null
  >(null)
  // The line being waived (or its waiver taken off), and the leftover being closed out.
  const [waiving, setWaiving] = useState('')
  const [closing, setClosing] = useState<{ itemId: string; warehouseId: string } | null>(null)
  // Sourcing: the lines ticked to order together, and the order being raised for them.
  const [buyTicks, setBuyTicks] = useState<Set<string>>(new Set())
  const [ordering, setOrdering] = useState<{
    needs: SampleNeed[]
    sampleStoreId: string | null
  } | null>(null)
  const [preparing, setPreparing] = useState(false)
  const round = request.rounds.find((x) => x.id === selected) ?? request.rounds[0],
    latest = request.rounds[0].id === round.id
  // The address follows the step and round on screen: a reload opens here, not on the step the page was opened at.
  useEffect(() => {
    const next = stepAddress(window.location.search, tab, latest ? null : round.revision)
    if (next !== window.location.search) window.history.replaceState(null, '', `${window.location.pathname}${next}`)
  }, [tab, latest, round.revision])
  // The materials the round's lines name, offered by its editor with the page's list.
  const ownItems = useMemo(() => roundItems(round), [round])
  const edit = can('sampling', 'edit') && !request.cancelledAt,
    approve = can('sampling', 'approve') && !request.cancelledAt
  const flow = sampleFlow(request, round, lookups.sizes)
  // The making steps for the side panel: released rows, or the draft's route.
  // Where the round's making stands, as its records have it (QC reads it so too).
  const made = makingOf(round)
  const madeAll = made.length > 0 && made.every((s) => s.complete)
  const makingSteps = round.stages.length
    ? made.map((s) => ({ name: s.name, done: s.complete }))
    : round.specification.route.map((s) => ({ name: s.name, done: false }))
  /** Shows another round; false when unsaved specification changes were kept instead. */
  const changeRound = (id: string): boolean => {
    if (dirty && !window.confirm('Discard the unsaved specification changes?')) return false
    setDirty(false)
    setSelected(id)
    setRecording('')
    setBuyTicks(new Set())
    setTab(
      sampleFlow(
        request,
        request.rounds.find((r) => r.id === id)!
      ).section
    )
    setError('')
    setMessage('')
    setWarnings([])
    return true
  }
  /**
   * The tech pack's Open Specification buttons (LD-559): the latest round's Technical step, with that part
   * unfolded. The tech pack is the latest round's, so a round shown before is changed for it first (which asks
   * about unsaved changes itself). A latest round whose specification is read only (SpecView: released, or no
   * right to edit) has no parts to unfold, so only its step is shown.
   */
  const openSpec = (part: SpecTab) => {
    const newest = request.rounds[0]
    if (newest.id !== round.id && !changeRound(newest.id)) return
    setTab('Technical')
    if (newest.state === 'DRAFT' && edit) setReveal({ key: part, n: Date.now() })
  }
  /**
   * One action on the request, with the latest version, and the warnings the
   * server sends with it. Throws a sentence a clerk can act on; the file
   * panel, the style windows and the material window show it where the
   * person is working, and `act` below shows it over the page.
   */
  const send = async (action: string, data: unknown, roundId = round.id) => {
    try {
      const res = await api.post<{ data: SampleRequest; warnings?: string[] }>(
        `/sampling/${request.id}/actions`,
        { version: versionRef.current, roundId, action, data }
      )
      versionRef.current = res.data.version
      setRequest(res.data)
      if (['CREATE_STYLE', 'LINK_STYLE', 'UPDATE_STYLE'].includes(action))
        setSpecEpoch((n) => n + 1)
      return { updated: res.data, warnings: res.warnings ?? [] }
    } catch (e) {
      const stale =
        (e instanceof ApiError && e.code === 'STALE_SAMPLE') ||
        (e instanceof Error && e.message.includes('another window'))
      if (stale) throw new ApiError(STALE_TEXT, 409, 'STALE_SAMPLE')
      // The sentence a clerk can act on, still the server's refusal: a form that
      // marks its boxes (the Masters style form, 14 Dec 2026) finds which ones.
      throw e instanceof ApiError
        ? new ApiError(apiErrorMessage(e), e.status, e.code, e.fieldErrors)
        : new Error(apiErrorMessage(e))
    }
  }
  const post = async (action: string, data: unknown, roundId = round.id) =>
    (await send(action, data, roundId)).updated
  const act = async (action: string, data: unknown, roundId = round.id) => {
    setBusy(true)
    setError('')
    setMessage('')
    setWarnings([])
    try {
      const { updated, warnings: said } = await send(action, data, roundId)
      setWarnings(said)
      if (['SAVE_DRAFT', 'SAVE_SPEC', 'RELEASE'].includes(action)) setDirty(false)
      if (action === 'NEW_ROUND') {
        setSelected(updated.rounds[0].id)
        setTab('Technical')
      }
      if (
        ['RELEASE', 'QC', 'DECIDE', 'HANDOVER', 'ACCEPT_HANDOVER'].includes(
          action
        )
      )
        setTab(sampleFlow(updated).section)
      setMessage(
        action === 'SAVE_DRAFT'
          ? 'Draft saved. You can leave this request and finish the specification later.'
          : action === 'UPDATE_REQUEST'
            ? 'Request details updated. The changes are recorded in activity history.'
            : action === 'RELEASE'
              ? 'Released for sampling. The next action is shown below.'
              : 'Saved. The next action is shown below.'
      )
      return updated
    } catch (e) {
      setError(e instanceof Error ? e.message : apiErrorMessage(e))
      return null
    } finally {
      setBusy(false)
    }
  }
  /** One material entry from its window: the window shows a refusal where it was typed. */
  const recordMaterial = async (
    m: SampleMaterial,
    d: { kind: MaterialKind; qty: number; reason: string; warehouseId?: string }
  ) => {
    setError('')
    setMessage('')
    setWarnings([])
    await post('MATERIAL', { ...d, materialId: m.id })
    setRecording('')
    setMessage(
      `${MATERIAL_KIND_LABEL[d.kind]}: ${d.qty} ${m.item?.uom?.symbol ?? ''} of ${m.item?.name ?? 'the material'} recorded. The next action is shown below.`
    )
  }
  /** Several lines in one save, all or none: the window shows a refusal, naming the line. */
  const recordMaterials = async (lines: BatchLine[], note: string) => {
    setError('')
    setMessage('')
    setWarnings([])
    try {
      const res = await api.post<{ data: SampleRequest }>(`/sampling/${request.id}/materials`, {
        version: versionRef.current,
        roundId: round.id,
        lines,
        ...(note ? { note } : {}),
      })
      versionRef.current = res.data.version
      setRequest(res.data)
    } catch (e) {
      const stale = e instanceof ApiError && e.code === 'STALE_SAMPLE'
      throw new Error(stale ? STALE_TEXT : apiErrorMessage(e))
    }
    const parts = new Set(lines.map((l) => l.materialId)).size
    setMessage(`${batch === 'ISSUE' ? 'Issued' : 'Recorded'}: ${plural(parts, 'line')}.`)
    setBatch('')
  }
  /** Step done at a step of our own floor: the step card shows a refusal under its button. */
  const stepDone = async (stageId: string) => {
    setError('')
    setMessage('')
    setWarnings([])
    try {
      const res = await api.post<{ data: SampleRequest; done: StepDoneResult }>(
        `/sampling/${request.id}/step-done`,
        { version: versionRef.current, roundId: round.id, stageId }
      )
      versionRef.current = res.data.version
      setRequest(res.data)
      return res.done
    } catch (e) {
      const stale = e instanceof ApiError && e.code === 'STALE_SAMPLE'
      throw new Error(stale ? STALE_TEXT : apiErrorMessage(e))
    }
  }
  const held = materialHeld
  /** The request as the server has it now: after an order is raised in Purchase, say. */
  const reload = async () => {
    const res = await api.get<{ data: SampleRequest }>(`/sampling/${request.id}`)
    versionRef.current = Math.max(versionRef.current, res.data.version)
    setRequest(res.data)
  }
  // Buying is open on the latest released round, to whoever may raise purchase orders.
  const canBuy =
    can('purchase', 'create') && latest && round.state === 'RELEASED' && !request.cancelledAt
  const toOrder = round.materials.filter(
    (m) => lineSourcing(m, coverOf(request, round, m)).status === 'TO_ORDER'
  )
  const ticked = toOrder.filter((m) => buyTicks.has(m.id))
  /**
   * Opens a purchase order for the ticked lines: their needs as Purchase reads
   * them (the item's GST from its HSN, what is still to buy), delivered to the
   * sample store.
   */
  const raiseOrder = async () => {
    setError('')
    setMessage('')
    setPreparing(true)
    try {
      const res = await api.get<{
        data: { needs: SampleNeed[]; sampleStores: Array<{ id: string; name: string }> }
      }>(`/sampling/needs?requestId=${request.id}`)
      const needs = res.data.needs.filter((n) => buyTicks.has(n.sampleMaterialId))
      if (!res.data.sampleStores.length)
        setError(
          'No store is set up as a sample store yet. Mark one in Masters → Warehouses, so what is bought for samples is kept apart from bulk stock.'
        )
      else if (!needs.length) {
        setError('Those lines are already on order in full. The list below is up to date now.')
        await reload()
      } else setOrdering({ needs, sampleStoreId: res.data.sampleStores[0].id })
    } catch (e) {
      setError(apiErrorMessage(e))
    } finally {
      setPreparing(false)
    }
  }
  const handedOver = request.rounds.some((r) => r.handover)
  // Use, waste and returns can be recorded on any round still holding material.
  // A sample store is Sampling's own: sampling rights issue from it (phase 4).
  // Nothing that costs is recorded while the costs are finalised (COST_FINAL).
  const costFinal = !!request.costFinalisedAt
  const canRecord = edit && !costFinal
  // Leftovers are closed out after a cancellation too. Once the costs are
  // final, used in the sample would change them: only a move to a general store.
  const closeKinds: SampleCloseOutKind[] = [
    ...(costFinal ? [] : (['USED'] as const)),
    ...(can('inventory', 'edit') ? (['MOVED'] as const) : []),
  ]
  const canClose = can('sampling', 'edit') && closeKinds.length > 0
  const closeBlocked = closeOutBlocker(request)
  const left = leftovers(request)
  /** An item of the request, named as its lines name it. */
  const itemNamed = (itemId: string) => {
    for (const r of request.rounds)
      for (const m of r.materials) if (m.itemId === itemId && m.item) return m.item
    return null
  }
  const storeNamed = (id: string) => lookups.warehouses.find((w) => w.id === id)?.name ?? 'The sample store'
  const waivingLine = waiving ? round.materials.find((m) => m.id === waiving) : undefined
  const recordingLine = recording ? round.materials.find((m) => m.id === recording) : undefined
  const canIssueAll =
      canRecord && round.materials.some((m) => materialActions(round, m).kinds.includes('ISSUE')),
    // Once making has started (usageRows): before then what is held is still to be made with.
    canUseAll = canRecord && usageRows(round).length > 0
  const showValue = round.materials.some((m) => m.issuedValue !== undefined)
  const withWaste = roundHasWaste(round)
  const sizeRunName = (id: string) => lookups.sizeGroups.find((g) => g.id === id)?.name ?? id
  const sizeName = (id: string) => lookups.sizes.find((z) => z.id === id)?.code ?? 'Size no longer in use'
  // Each colour of the round: QC, what went to the buyer, the buyer's word (colourOutcomes).
  const outcomes = colourOutcomes(round)
  const qcFailed =
    round.state === 'QC_FAILED' || (round.state === 'RELEASED' && round.qc?.passed === false)
  // QC once making is done; again while it failed, or passed with nothing sent
  // on it and no colour decided (QC on the server).
  const qcOpen =
    madeAll &&
    (round.state === 'RELEASED' ||
      round.state === 'QC_FAILED' ||
      (round.state === 'QC_PASSED' &&
        !round.dispatches.some((d) => !d.cancelledAt) &&
        !outcomes.some((o) => o.decision)))
  const canSend =
    edit &&
    ['QC_PASSED', 'SUBMITTED'].includes(round.state) &&
    outcomes.some((o) => !o.decision && o.toSend.length > 0)
  // The buyer decides on what was sent; a colour not to go on with is dropped.
  const canDecide =
    approve &&
    round.state === 'SUBMITTED' &&
    outcomes.some((o) => o.qc === 'PASSED' && o.sent.length > 0 && o.decision?.result !== 'DROPPED')
  const canDrop =
    approve &&
    ['QC_PASSED', 'SUBMITTED'].includes(round.state) &&
    outcomes.some((o) => !o.decision)
  /** A review window's action: the window shows a refusal where it was typed. */
  const review$ = async (action: string, data: unknown, said: string) => {
    setError('')
    setMessage('')
    setWarnings([])
    const updated = await post(action, data)
    setReview(null)
    setMessage(said)
    if (action === 'QC' || action === 'DECIDE' || action === 'DROP_COLOUR') setTab(sampleFlow(updated).section)
  }
  const madeCount = makingSteps.filter((s) => s.done).length
  // The four tabs, as the Sampling menu's sections (owner, 11 Dec 2026).
  const openGroup = groupOf(tab)
  const standing = (g: (typeof SAMPLE_GROUPS)[number]) => groupStanding(g, flow.steps, round.state, latest)
  const goToGroup = (g: (typeof SAMPLE_GROUPS)[number]) => setTab(groupEntry(g, flow.steps))
  // Left / right arrows move between the tabs that can be opened, as on any tab bar.
  const onGroupKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const open = SAMPLE_GROUPS.filter((g) => !standing(g).locked)
    const i = open.findIndex((g) => g.key === openGroup?.key)
    const to = open[(Math.max(i, 0) + (e.key === 'ArrowRight' ? 1 : open.length - 1)) % open.length]
    goToGroup(to)
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-group="${to.key}"]`)?.focus()
  }
  return (
    <div className="space-y-4">
      <button
        className="btn-ghost -mb-1"
        disabled={busy || filing}
        onClick={() => {
          if (!dirty || window.confirm('Discard the unsaved specification changes?')) back()
        }}
      >
        <ArrowLeft size={15} /> Requests
      </button>
      {/* The request at a glance: what it is, where it stands, and the round on screen. */}
      <div className="border-border bg-card flex flex-wrap items-start gap-4 rounded-xl border p-4">
        <div className="flex min-w-0 flex-1 basis-72 items-start gap-3">
          <span className="bg-primary/10 border-primary/20 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border">
            <Layers size={20} className="text-primary" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="text-foreground text-xl font-semibold">
                <span className="font-mono">{request.number}</span> · {request.title}
              </h1>
              <span className={stateBadge(round.state, !!request.cancelledAt)}>
                {request.cancelledAt ? 'Cancelled' : SAMPLE_STATE_LABEL[round.state]}
              </span>
            </div>
            <p className="text-muted-foreground mt-1 text-sm">
              {request.customer?.name ?? IN_HOUSE_LABEL} · {request.brand.name} · Owner{' '}
              {request.owner}
              {request.requiredAt ? ` · Due ${formatDate(request.requiredAt)}` : ''}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2 print:hidden">
              <label className="text-muted-foreground text-xs font-medium" htmlFor="sample-round">
                Round
              </label>
              <SmartSelect
                id="sample-round"
                className="form-input h-9 w-auto max-w-full"
                value={selected}
                disabled={busy || filing}
                onChange={(e) => changeRound(e.target.value)}
                aria-label="Sample round"
              >
                {request.rounds.map((r) => (
                  <option key={r.id} value={r.id} data-sub={colourSummary(r.specification)}>
                    Round {r.revision} · {r.specification.milestone} · {SAMPLE_STATE_LABEL[r.state]}
                  </option>
                ))}
              </SmartSelect>
              {!latest && (
                <span className="warn-text text-xs">
                  An earlier round: its specification and decisions are kept as they were.
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {edit && !handedOver && (
            <button
              type="button"
              className="btn-secondary h-9"
              disabled={busy || filing}
              onClick={() => {
                setMessage('')
                if (dirty) {
                  setError('Save the technical draft first, then edit the request details.')
                  return
                }
                setError('')
                setEditingRequest(true)
              }}
            >
              <Pencil size={14} /> Edit
            </button>
          )}
          <button
            type="button"
            className={`btn-secondary h-9 ${tab === 'History' ? 'text-primary' : ''}`}
            disabled={busy || filing}
            aria-pressed={tab === 'History'}
            onClick={() => setTab('History')}
          >
            <History size={14} /> Activity
          </button>
          <a
            className="btn-secondary h-9"
            href={`/print/sample/${request.id}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Printer size={14} /> Print
          </a>
        </div>
      </div>
      {/* Four tabs, as the Sampling menu's sections; each holds its steps. */}
      <div className="border-border bg-card rounded-xl border p-1.5">
        <div
          role="tablist"
          aria-label="Sample sections"
          onKeyDown={onGroupKey}
          className="grid grid-cols-2 gap-1.5 lg:grid-cols-4"
        >
          {SAMPLE_GROUPS.map((g, i) => {
            const st = standing(g)
            const open = openGroup?.key === g.key
            return (
              <button
                key={g.key}
                type="button"
                role="tab"
                data-group={g.key}
                aria-selected={open}
                tabIndex={open ? 0 : -1}
                // A later tab opens once the specification is released; one a link opened stays reachable.
                disabled={busy || filing || (st.locked && !open)}
                title={st.locked ? 'Opens once the specification is released.' : undefined}
                onClick={() => goToGroup(g)}
                className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors ${
                  open
                    ? 'border-primary bg-primary/5 ring-primary ring-1'
                    : st.locked
                      ? 'cursor-not-allowed border-transparent opacity-60'
                      : 'hover:bg-secondary/60 border-transparent'
                }`}
              >
                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    st.state === 'done'
                      ? 'bg-primary text-primary-foreground'
                      : st.state === 'current'
                        ? 'border-primary text-primary border-2'
                        : 'bg-secondary text-muted-foreground'
                  }`}
                >
                  {st.state === 'done' ? <Check size={14} /> : st.locked ? <LockKeyhole size={13} /> : i + 1}
                </span>
                <span className="min-w-0">
                  <span className={`block truncate text-sm font-semibold ${open ? 'text-primary' : 'text-foreground'}`}>
                    {g.label}
                  </span>
                  <span
                    className={`block truncate text-[11px] ${
                      st.state === 'current' ? 'text-primary font-medium' : 'text-muted-foreground'
                    }`}
                  >
                    {st.note}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
      {/* The open tab's steps, as small toggles: one step's work shows at a time. */}
      {openGroup && openGroup.steps.length > 1 && (
        <div role="group" aria-label={`${openGroup.label} steps`} className="flex flex-wrap items-center gap-1.5">
          {openGroup.steps.map((k) => {
            const s = flow.steps.find((x) => x.key === k)
            const on = tab === k
            const done = s?.status === 'Complete'
            const here = latest && (s?.status === 'Current' || s?.status === 'Waiting')
            return (
              <button
                key={k}
                type="button"
                aria-pressed={on}
                disabled={busy || filing}
                onClick={() => setTab(k)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  on
                    ? 'border-primary/50 bg-primary/10 text-primary'
                    : 'border-border text-muted-foreground hover:bg-secondary/60'
                }`}
              >
                {done ? (
                  <Check size={12} className="text-primary" />
                ) : here ? (
                  <span className="bg-primary h-1.5 w-1.5 rounded-full" />
                ) : null}
                {STEP_SHORT[k]}
                {k === 'Making' && makingSteps.length ? ` · ${madeCount}/${makingSteps.length}` : ''}
              </button>
            )
          })}
        </div>
      )}
      {/* The one thing to do next, and a way straight to it. */}
      <div className="border-primary/25 bg-primary/5 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3">
        <div className="flex min-w-0 flex-1 basis-80 items-start gap-2.5">
          <ArrowRight size={16} className="text-primary mt-0.5 shrink-0" />
          <p className="text-sm leading-relaxed">
            <b className="text-foreground">
              {!latest
                ? `Round ${round.revision} is an earlier round.`
                : request.cancelledAt
                  ? 'This request is cancelled.'
                  : round.handover?.acceptedAt
                    ? `Done: ${flow.title}`
                    : `Next: ${flow.title}`}
            </b>{' '}
            <span className="text-muted-foreground">
              {!latest
                ? 'Any material still held for it can be reconciled under Materials.'
                : flow.description}
            </span>
          </p>
        </div>
        {latest &&
          !request.cancelledAt &&
          (tab !== flow.section || selected !== flow.targetRoundId) && (
            <button
              type="button"
              className="btn-primary h-8 shrink-0 px-3 text-xs"
              disabled={busy || filing}
              onClick={() => {
                if (selected !== flow.targetRoundId) changeRound(flow.targetRoundId)
                setTab(flow.section)
              }}
            >
              Go to it <ArrowRight size={13} />
            </button>
          )}
      </div>
      {error && (
        <p role="alert" className="warn-text">
          {error}
        </p>
      )}
      {/* Floating, so what is under it stays where the pointer is when it fades (24 Dec 2026). */}
      {message && (
        <p role="status" className="bg-card border-border text-primary fixed bottom-4 left-1/2 z-40 max-w-[90vw] -translate-x-1/2 rounded-lg border px-4 py-2.5 text-sm shadow-xl">
          {message}
        </p>
      )}
      {warnings.map((w) => (
        <p key={w} role="status" className="warn-text">
          {w}
        </p>
      ))}
      <div>
        <div className="min-w-0 space-y-4">
          {/* A step is named by its tab and toggle; Activity, reached from the top bar, by its heading. */}
          {tab === 'History' && (
            <div>
              <h2 className="text-lg font-semibold">Activity & request actions</h2>
              <p className="text-muted-foreground mt-1 text-sm">Everything recorded on this request, newest first.</p>
            </div>
          )}
          <fieldset disabled={busy || filing} className="min-w-0">
            {tab === 'Brief' && (
              <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
                <div className="min-w-0 space-y-4">
                  <SampleFiles
                    lookups={lookups}
                    request={request}
                    canEdit={can('sampling', 'edit')}
                    closedReason={
                      request.cancelledAt
                        ? 'This request is cancelled; its files are kept with it.'
                        : handedOver
                          ? 'This request has a production handover; its files are kept with it.'
                          : ''
                    }
                    // The tech pack is made on the latest round, whichever round is shown.
                    post={(action, data, roundId) => post(action, data, roundId)}
                    onBusyChange={setFiling}
                    onFilled={(updated) => {
                      versionRef.current = updated.version
                      setRequest(updated)
                      // A Fill can write construction rows into the draft: its editor reopens as the server has it.
                      setSpecEpoch((n) => n + 1)
                    }}
                    held={dirty ? 'Save the technical draft first: the tech pack is made from the saved specification.' : ''}
                    initialReading={readFirst || undefined}
                    onInitialReadingOpened={() => setReadFirst('')}
                    onOpenSpec={openSpec}
                  />
                  <SampleStyleCard
                    request={request}
                    lookups={lookups}
                    canEdit={edit && !handedOver}
                    held={
                      dirty
                        ? 'Save the technical draft first: changing the style refits the draft specification.'
                        : ''
                    }
                    post={(action, data) => post(action, data)}
                    notify={(text) => {
                      setError('')
                      setWarnings([])
                      setMessage(text)
                    }}
                  />
                  <Section icon={ClipboardList} title="Requirements & design references">
                    <p className="whitespace-pre-wrap text-sm leading-relaxed">
                      {request.brief || 'No requirements written yet.'}
                    </p>
                  </Section>
                </div>
                <div className="min-w-0 space-y-4">
                  <Section icon={FileText} title="Request">
                    <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
                      <InfoRow label="Request no." value={<span className="font-mono">{request.number}</span>} />
                      <InfoRow label="Buyer" value={request.customer?.name ?? IN_HOUSE_LABEL} />
                      <InfoRow label="Brand" value={request.brand.name} />
                      <InfoRow label="Sampling owner" value={request.owner} />
                      <InfoRow
                        label="Required by"
                        value={request.requiredAt ? formatDate(request.requiredAt) : 'Not set'}
                      />
                      <InfoRow label="Buyer reference" value={request.buyerRef || 'Not provided'} />
                      <InfoRow label="Buyer style ref." value={request.buyerStyleRef || 'Not provided'} />
                      <InfoRow label="Season" value={request.season || 'Not set'} />
                      <InfoRow label="Garment category" value={request.garmentCategory || 'Not set'} />
                      <InfoRow label="Raised on" value={formatDate(request.createdAt)} />
                      <InfoRow
                        label="Rounds"
                        value={`${request.rounds.length} · on round ${request.rounds[0].revision}`}
                      />
                    </dl>
                  </Section>
                  <Section
                    icon={History}
                    title="History"
                    actions={
                      <button
                        type="button"
                        className="text-primary text-xs font-medium hover:underline"
                        onClick={() => setTab('History')}
                      >
                        All activity
                      </button>
                    }
                  >
                    {request.events.length ? (
                      <ol className="space-y-2.5">
                        {request.events.slice(0, 5).map((e) => (
                          <li key={e.id} className="border-primary/30 border-l-2 pl-2.5 text-xs">
                            <p className="text-foreground font-medium">
                              {eventLabel(e.action, e.detail.data)}
                            </p>
                            <p className="text-muted-foreground">
                              {e.detail.by ?? 'User'} · {formatDate(e.createdAt)}
                            </p>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="text-muted-foreground text-xs">Nothing recorded yet.</p>
                    )}
                  </Section>
                </div>
              </div>
            )}
            <div hidden={tab !== 'Technical'}>
              {round.state === 'DRAFT' && edit && latest ? (
                <div className="space-y-4">
                  <SampleSpecEditor
                    key={`${round.id}-${specEpoch}`}
                    initial={round.specification}
                    lookups={lookups}
                    techPackShown={techPackRefFrom(request.attachments ?? [], round.specification.techPackRef)}
                    bomsById={request.bomsById ?? {}}
                    makeBom={async () => {
                      const updated = await act('MAKE_SAMPLE_BOM', {})
                      return updated?.rounds.find((r) => r.id === round.id)?.specification ?? null
                    }}
                    // The BOM list on its own (LD-547): the rest of the draft, typed and
                    // not saved, stays as it is and still shows as not saved.
                    saveBoms={async (boms) => {
                      const updated = await post('SAVE_DRAFT', { boms })
                      return updated.rounds.find((r) => r.id === round.id)?.specification ?? null
                    }}
                    requestStyle={request.style}
                    onChooseStyle={() => setTab('Brief')}
                    requestId={request.id}
                    hasBuyer={!!request.customerId}
                    roundItems={ownItems}
                    onItemsFound={onItemsFound}
                    busy={busy}
                    onDirtyChange={setDirty}
                    reveal={reveal}
                    onRevealed={() => setReveal(null)}
                    save={async (s) => {
                      const updated = await act('SAVE_DRAFT', s)
                      return updated?.rounds.find((r) => r.id === round.id)?.specification ?? null
                    }}
                    release={approve ? (s) => void act('RELEASE', s) : undefined}
                  />
                </div>
              ) : (
                <SpecView round={round} lookups={lookups} />
              )}
            </div>
            {tab === 'Sourcing' && (
              <div className="space-y-3">
                {round.state === 'DRAFT' ? (
                  <div className="glass-card flex items-start gap-3 p-5 text-sm">
                    <PackageOpen size={18} className="text-muted-foreground shrink-0" />
                    Material is bought once the specification is released. Finish the materials in
                    the specification first.
                  </div>
                ) : round.materials.length === 0 ? (
                  <div className="glass-card flex items-start gap-3 p-5 text-sm">
                    <PackageOpen size={18} className="text-muted-foreground shrink-0" />
                    This round has no material lines.
                  </div>
                ) : (
                  <div className="glass-card overflow-x-auto">
                    <table className="data-table w-full">
                      <caption className="px-4 py-2 text-left text-sm font-semibold">
                        What the sample needs · {plural(round.materials.length, 'line')}
                      </caption>
                      <thead>
                        <tr>
                          {canBuy && (
                            <th className="w-10">
                              <span className="sr-only">Order</span>
                            </th>
                          )}
                          <th>Part</th>
                          <th>Material</th>
                          <th>Colour</th>
                          <th className="text-right">Required</th>
                          <th className="text-right">Ordered</th>
                          <th className="text-right">Received</th>
                          <th className="text-right">To buy</th>
                          <th>Where it stands</th>
                          <th>Orders</th>
                        </tr>
                      </thead>
                      <tbody>
                        {round.materials.map((m, i) => {
                          const s = lineSourcing(m, coverOf(request, round, m))
                          const unit = m.item?.uom?.symbol ?? ''
                          const orderable = canBuy && s.status === 'TO_ORDER'
                          return (
                            <tr key={m.id} data-row tabIndex={i === 0 ? 0 : -1}>
                              {canBuy && (
                                <td>
                                  {orderable && (
                                    <input
                                      type="checkbox"
                                      data-row-open
                                      checked={buyTicks.has(m.id)}
                                      onChange={() =>
                                        setBuyTicks((prev) => {
                                          const next = new Set(prev)
                                          if (next.has(m.id)) next.delete(m.id)
                                          else next.add(m.id)
                                          return next
                                        })
                                      }
                                      aria-label={`Order ${m.item?.name ?? 'this material'}`}
                                    />
                                  )}
                                </td>
                              )}
                              <td>{m.component || '—'}</td>
                              <td className="min-w-[10rem]">
                                {m.item ? (
                                  <>
                                    {m.item.name}
                                    <span className="text-muted-foreground block font-mono text-xs">
                                      {m.item.code}
                                    </span>
                                    {itemShade(m.item) && (
                                      <span className="text-muted-foreground block text-xs">{itemShade(m.item)}</span>
                                    )}
                                  </>
                                ) : (
                                  <span className="warn-text">No material picked</span>
                                )}
                              </td>
                              <td>{lineColour(m.colour)}</td>
                              <td className="whitespace-nowrap text-right tabular-nums">
                                {s.required}{' '}
                                <span className="text-muted-foreground text-xs">{unit}</span>
                              </td>
                              <td className="text-right tabular-nums">
                                {s.status === 'BUYER' ? '—' : s.ordered}
                              </td>
                              <td className="text-right tabular-nums">
                                {s.status === 'BUYER' ? '—' : s.received}
                              </td>
                              <td className="text-right font-semibold tabular-nums">
                                {s.status === 'BUYER' || s.status === 'ISSUED' || s.status === 'WAIVED'
                                  ? '—'
                                  : s.toBuy}
                              </td>
                              <td>
                                <span
                                  className={
                                    s.status === 'TO_ORDER'
                                      ? 'badge-warning'
                                      : s.status === 'RECEIVED' || s.status === 'ISSUED'
                                        ? 'badge-success'
                                        : s.status === 'WAIVED'
                                          ? 'badge-neutral'
                                          : 'badge-info'
                                  }
                                >
                                  {SOURCING_STATUS_LABEL[s.status]}
                                </span>
                                {s.status === 'BUYER' && (
                                  <Link
                                    href="/inventory/customer-material"
                                    className="text-primary mt-1 block text-xs hover:underline"
                                  >
                                    Receive it from the buyer
                                  </Link>
                                )}
                              </td>
                              <td className="min-w-[14rem] text-xs">
                                {(m.orders ?? []).length ? (
                                  <ul className="space-y-0.5">
                                    {(m.orders ?? []).map((o) => (
                                      <li key={o.id}>
                                        <Link
                                          href={`/purchase/orders?q=${encodeURIComponent(o.poNumber)}`}
                                          className="text-primary hover:underline"
                                        >
                                          {orderSummary(o, unit)}
                                        </Link>
                                        {o.deliveryDate &&
                                          !o.shortClosed &&
                                          !o.cancelled &&
                                          +o.receivedQty < +o.qty && (
                                            <span className="text-muted-foreground">
                                              {' '}
                                              · due {formatDate(String(o.deliveryDate))}
                                            </span>
                                          )}
                                      </li>
                                    ))}
                                  </ul>
                                ) : (
                                  <span className="text-muted-foreground">None yet</span>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {canBuy && toOrder.length > 0 && (
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!ticked.length || preparing}
                      onClick={() => void raiseOrder()}
                    >
                      {preparing
                        ? 'Opening…'
                        : `Raise purchase order${ticked.length ? ` for ${plural(ticked.length, 'line')}` : ''}`}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() =>
                        setBuyTicks(
                          ticked.length === toOrder.length
                            ? new Set()
                            : new Set(toOrder.map((m) => m.id))
                        )
                      }
                    >
                      {ticked.length === toOrder.length
                        ? 'Clear the ticks'
                        : 'Tick every line to order'}
                    </button>
                  </div>
                )}
                {!canBuy && toOrder.length > 0 && latest && !request.cancelledAt && (
                  <p className="text-muted-foreground text-sm">
                    {plural(toOrder.length, 'line')} still to order. The purchase team raises the order.
                  </p>
                )}
              </div>
            )}
            {tab === 'Materials' && (
              <div className="space-y-3">
                {costFinal && edit && round.materials.length > 0 && (
                  <p className="text-muted-foreground text-sm">
                    Costs are final. Reopen them in Costing to issue or record material.
                  </p>
                )}
                {(canIssueAll || canUseAll) && (
                  <div className="flex flex-wrap gap-2">
                    {canIssueAll && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => {
                          setError('')
                          setBatch('ISSUE')
                        }}
                      >
                        Issue all materials
                      </button>
                    )}
                    {canUseAll && (
                      <button
                        type="button"
                        className={canIssueAll ? 'btn-secondary' : 'btn-primary'}
                        onClick={() => {
                          setError('')
                          setBatch('USE')
                        }}
                      >
                        Record what was used
                      </button>
                    )}
                  </div>
                )}
                {round.materials.length === 0 ? (
                  <div className="glass-card flex items-start gap-3 p-5 text-sm">
                    <PackageOpen size={18} className="text-muted-foreground shrink-0" />
                    {round.state === 'DRAFT'
                      ? 'No material lines yet. Add them under Materials in the specification and save the draft; they are issued once the round is released.'
                      : 'This round has no material lines.'}
                  </div>
                ) : (
                  <div className="glass-card overflow-x-auto">
                    <table className="data-table w-full">
                      <caption className="px-4 py-2 text-left text-sm font-semibold">
                        Sample BOM · {plural(round.materials.length, 'line')}
                        {round.state === 'DRAFT' && (
                          <span className="text-muted-foreground ml-2 text-xs font-normal">
                            Issued once the round is released
                          </span>
                        )}
                      </caption>
                      <thead>
                        <tr>
                          <th>Part</th>
                          <th>Material</th>
                          <th>Colour</th>
                          <th>Source</th>
                          <th className="text-right">Required</th>
                          <th className="text-right">Issued</th>
                          <th className="text-right">Used</th>
                          {/* What a piece took, worked out from the use (LD-559); Waste only where some was recorded before. */}
                          <th className="text-right">Average</th>
                          {withWaste && <th className="text-right">Waste</th>}
                          <th className="text-right">Returned</th>
                          <th className="text-right">Held</th>
                          <th>Store</th>
                          {showValue && <th className="text-right">Net value</th>}
                          {canRecord && (
                            <th>
                              <span className="sr-only">Record</span>
                            </th>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {round.materials.map((m, i) => {
                          const allowed = materialActions(round, m)
                          const share = piecesForLine(round, m.colour)
                          return (
                            // A list row of the ERP: ↑/↓ move between lines, Enter issues.
                            <tr key={m.id} data-row tabIndex={i === 0 ? 0 : -1}>
                              <td>{m.component || '—'}</td>
                              <td className="min-w-[10rem]">
                                {m.item ? (
                                  <>
                                    {m.item.name}
                                    <span className="text-muted-foreground block font-mono text-xs">
                                      {m.item.code}
                                    </span>
                                    {itemShade(m.item) && (
                                      <span className="text-muted-foreground block text-xs">{itemShade(m.item)}</span>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    <span className="warn-text">No material picked</span>
                                    <span className="text-muted-foreground block text-xs">
                                      Nothing can be issued against this line.
                                    </span>
                                  </>
                                )}
                                {m.waivedAt && (
                                  <span className="mt-1 block text-xs">
                                    <span className="badge-neutral">Not needed</span>{' '}
                                    <span className="text-muted-foreground">
                                      {m.waivedReason}
                                      {m.waivedBy ? ` · ${m.waivedBy}` : ''}
                                    </span>
                                  </span>
                                )}
                              </td>
                              <td>{lineColour(m.colour)}</td>
                              <td>
                                <span
                                  className={
                                    m.source === 'BUYER_SUPPLIED' ? 'badge-info' : 'badge-neutral'
                                  }
                                >
                                  {SAMPLE_MATERIAL_SOURCE_LABEL[m.source] ?? m.source}
                                </span>
                              </td>
                              <td className="whitespace-nowrap text-right tabular-nums">
                                {+m.plannedQty}{' '}
                                <span className="text-muted-foreground text-xs">
                                  {m.item?.uom?.symbol}
                                </span>
                              </td>
                              <td className="text-right tabular-nums">{+m.issuedQty}</td>
                              <td className="text-right tabular-nums">{+m.usedQty}</td>
                              <td className="whitespace-nowrap text-right tabular-nums">
                                {+m.usedQty > 0 ? (
                                  <>
                                    {averageText(averagePerPiece(+m.usedQty, share.pieces), m.item?.uom?.symbol ?? '')}
                                    {share.planned && (
                                      <span className="text-muted-foreground block text-xs">on planned pieces</span>
                                    )}
                                  </>
                                ) : (
                                  '—'
                                )}
                              </td>
                              {withWaste && <td className="text-right tabular-nums">{+m.wasteQty}</td>}
                              <td className="text-right tabular-nums">{+m.returnedQty}</td>
                              <td className="text-right font-semibold tabular-nums">{held(m)}</td>
                              <td>
                                {m.warehouse?.name ?? (
                                  <span className="text-muted-foreground text-xs">
                                    Picked at the first issue
                                  </span>
                                )}
                              </td>
                              {showValue && (
                                <td className="text-right tabular-nums">
                                  {m.issuedValue !== undefined
                                    ? formatRupees(+m.issuedValue - +(m.returnedValue ?? 0))
                                    : '—'}
                                </td>
                              )}
                              {canRecord && (
                                <td>
                                  <span className="flex flex-wrap items-center gap-2">
                                    {allowed.kinds.length ? (
                                      <button
                                        type="button"
                                        className="btn-secondary whitespace-nowrap"
                                        data-row-open
                                        onClick={() => {
                                          setError('')
                                          setRecording(m.id)
                                        }}
                                      >
                                        {allowed.kinds[0] === 'ISSUE'
                                          ? 'Issue'
                                          : 'Record use or return'}
                                      </button>
                                    ) : (
                                      <span className="text-muted-foreground block max-w-xs text-xs">
                                        {allowed.why}
                                      </span>
                                    )}
                                    {latest && (allowed.waive || allowed.unwaive) && (
                                      <button
                                        type="button"
                                        className="btn-ghost whitespace-nowrap text-xs"
                                        // The row's own action when it has nothing else to record.
                                        data-row-open={allowed.kinds.length ? undefined : true}
                                        onClick={() => {
                                          setError('')
                                          setWaiving(m.id)
                                        }}
                                      >
                                        {allowed.unwaive ? 'Needed after all' : 'Not needed'}
                                      </button>
                                    )}
                                  </span>
                                </td>
                              )}
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {showValue && (
                  <p className="text-muted-foreground text-sm">
                    Net material value:{' '}
                    {formatRupees(
                      round.materials.reduce(
                        (t, m) => t + +(m.issuedValue ?? 0) - +(m.returnedValue ?? 0),
                        0
                      )
                    )}{' '}
                    · excludes labour, services and courier
                  </p>
                )}
                {(left.length > 0 || (request.closeOuts ?? []).length > 0) && (
                  <div className="glass-card space-y-3 p-4">
                    <h3 className="font-semibold">
                      {closeBlocked
                        ? 'In the sample store for this request'
                        : 'Left in the sample store for this request'}
                    </h3>
                    {left.length ? (
                      <>
                        <p className="text-muted-foreground text-sm">
                          {closeBlocked
                            ? 'Kept for the next round until the buyer decides.'
                            : costFinal
                              ? 'Costs are final: what is left can only go to a general store.'
                              : 'Close out what is not needed: used in the sample, or moved to a general store.'}
                        </p>
                        <div className="overflow-x-auto">
                        <table className="data-table w-full">
                          <thead>
                            <tr>
                              <th>Material</th>
                              <th>Sample store</th>
                              <th className="text-right">Received for it</th>
                              <th className="text-right">Issued or closed out</th>
                              <th className="text-right">Left</th>
                              {canClose && !closeBlocked && (
                                <th>
                                  <span className="sr-only">Close out</span>
                                </th>
                              )}
                            </tr>
                          </thead>
                          <tbody>
                            {left.map((s, i) => {
                              const it = itemNamed(s.itemId)
                              return (
                                <tr
                                  key={`${s.itemId}-${s.warehouseId}`}
                                  data-row
                                  tabIndex={i === 0 ? 0 : -1}
                                >
                                  <td>
                                    {it?.name ?? 'Material'}
                                    <span className="text-muted-foreground block font-mono text-xs">
                                      {it?.code}
                                    </span>
                                    {itemShade(it) && <span className="text-muted-foreground block text-xs">{itemShade(it)}</span>}
                                  </td>
                                  <td>{storeNamed(s.warehouseId)}</td>
                                  <td className="text-right tabular-nums">{s.received}</td>
                                  <td className="text-right tabular-nums">{s.issued + s.closed}</td>
                                  <td className="text-right font-semibold tabular-nums">
                                    {s.available}{' '}
                                    <span className="text-muted-foreground text-xs">
                                      {it?.uom?.symbol}
                                    </span>
                                  </td>
                                  {canClose && !closeBlocked && (
                                    <td>
                                      <button
                                        type="button"
                                        className="btn-secondary whitespace-nowrap"
                                        data-row-open
                                        onClick={() => {
                                          setError('')
                                          setClosing({ itemId: s.itemId, warehouseId: s.warehouseId })
                                        }}
                                      >
                                        Close out
                                      </button>
                                    </td>
                                  )}
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                        </div>
                      </>
                    ) : (
                      <p className="text-muted-foreground text-sm">Nothing is left.</p>
                    )}
                    {(request.closeOuts ?? []).length > 0 && (
                      <ul className="text-muted-foreground space-y-1 text-xs">
                        {request.closeOuts!.map((c) => (
                          <li key={c.id}>
                            {formatDate(c.createdAt)} · {+c.qty} {c.item.uom?.symbol ?? ''} of{' '}
                            {c.item.name}
                            {itemShade(c.item) ? ` (${itemShade(c.item)})` : ''} from {c.warehouse.name}:{' '}
                            {c.kind === 'MOVED'
                              ? `moved to ${c.toWarehouse?.name ?? 'a general store'}`
                              : 'used in the sample'}
                            {c.value !== undefined ? ` · ${formatRupees(+c.value)}` : ''} ·{' '}
                            {c.reason} · {c.createdBy.name}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
            {tab === 'Making' && (
              <SampleMaking
                request={request}
                round={round}
                lookups={lookups}
                latest={latest}
                canEdit={edit}
                // Labour and a unit's charge are costs: recorded after a cancellation too.
                canCost={can('sampling', 'edit')}
                record={async (action, data) => {
                  setError('')
                  setMessage('')
                  setWarnings([])
                  return post(action, data)
                }}
                stepDone={stepDone}
                say={setMessage}
              />
            )}
            {tab === 'Quality' && (
              <div className="space-y-4">
                {!madeAll ? (
                  <div className="glass-card flex items-start gap-3 p-5">
                    <LockKeyhole size={18} className="text-muted-foreground shrink-0" />
                    <p className="text-sm">
                      Complete all making steps before recording QC. Measurement targets are taken
                      from this round's released specification.
                    </p>
                  </div>
                ) : null}
                <QcResults round={round} sizeName={sizeName} />
                {approve && latest && qcOpen && (
                  <div className="glass-card flex flex-wrap items-center justify-between gap-3 p-4">
                    <p className="text-sm">
                      {round.qc
                        ? 'Record the inspection again: it replaces the one above, which stays in the history.'
                        : 'Measure each colour on the points of the sizes it finished, and pass its pieces size by size.'}
                    </p>
                    <button type="button" className="btn-primary" onClick={() => setReview({ kind: 'QC' })}>
                      {round.qc ? 'Record QC again' : 'Record QC'}
                    </button>
                  </div>
                )}
                {edit && latest && qcFailed && (
                  <ReasonAction
                    label="Start a correction round"
                    save={(reason) => void act('NEW_ROUND', reason)}
                  />
                )}
              </div>
            )}
            {tab === 'Buyer review' && (
              <div className="space-y-4">
                <RequestColours request={request} />
                {round.qc && (
                  <div className="glass-card space-y-3 p-4">
                    <h2 className="font-semibold">Colours of round {round.revision}</h2>
                    <ColourTable outcomes={outcomes} sizeName={sizeName} />
                    {(edit || approve) && latest && (canSend || canDecide || canDrop) && (
                      <div className="flex flex-wrap gap-2">
                        {canSend && (
                          <button type="button" className="btn-primary" onClick={() => setReview({ kind: 'DISPATCH' })}>
                            Send samples to the buyer
                          </button>
                        )}
                        {canDecide && (
                          <button type="button" className="btn-primary" onClick={() => setReview({ kind: 'DECIDE' })}>
                            Record the buyer’s decision
                          </button>
                        )}
                        {canDrop && (
                          <button type="button" className="btn-secondary" onClick={() => setReview({ kind: 'DROP' })}>
                            Drop a colour
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <DispatchList
                  round={round}
                  sizeName={sizeName}
                  outcomes={outcomes}
                  canCancel={edit && latest && round.state === 'SUBMITTED'}
                  onCancel={(d) => setReview({ kind: 'CANCEL', dispatch: d })}
                />
                {round.submission && (
                  <div className="glass-card p-4">
                    <h2 className="font-semibold">Submission</h2>
                    <p>
                      {round.submission.qty} pieces to {round.submission.recipient} ·{' '}
                      {round.submission.reference}
                    </p>
                    <p>{round.submission.notes}</p>
                  </div>
                )}
                {round.decision?.result && (
                  <div className="glass-card p-4">
                    <h2 className="font-semibold">
                      Buyer decision · {SAMPLE_STATE_LABEL[round.decision.result]}
                    </h2>
                    <p>
                      {round.decision.buyerName}: {round.decision.evidence}
                    </p>
                    <p className="whitespace-pre-wrap">{round.decision.conditions}</p>
                  </div>
                )}
                {edit &&
                  latest &&
                  costFinal &&
                  (['APPROVED', 'CHANGES_REQUIRED', 'REJECTED'].includes(round.state) || qcFailed) &&
                  !round.handover && (
                    <p className="text-muted-foreground text-sm">
                      Costs are final. Reopen them in Costing to start another round.
                    </p>
                  )}
                {edit &&
                  latest &&
                  !costFinal &&
                  (['APPROVED', 'CHANGES_REQUIRED', 'REJECTED'].includes(round.state) || qcFailed) &&
                  !round.handover && (
                    <ReasonAction
                      label="New revision / next milestone"
                      save={(reason) => void act('NEW_ROUND', reason)}
                    />
                  )}
                {!round.qc?.passed && !round.decision && (
                  <div className="glass-card flex gap-3 p-5 text-sm">
                    <LockKeyhole size={18} className="shrink-0" /> Pass internal QC to unlock sending
                    samples to the buyer.
                  </div>
                )}
              </div>
            )}
            {tab === 'Costing' && (
              <SampleCosting
                request={request}
                // Costs are recorded after a cancellation too: bills arrive later.
                canEdit={can('sampling', 'edit')}
                canApprove={can('sampling', 'approve')}
                seesCosts={can('sampling', 'approve') || can('accounts', 'view')}
                record={async (action, data) => {
                  setError('')
                  setMessage('')
                  setWarnings([])
                  return post(action, data)
                }}
                say={setMessage}
              />
            )}
            {tab === 'Handover' && (
              <SampleHandoverSection
                request={request}
                round={round}
                lookups={lookups}
                latest={latest}
                canPrepare={approve && !request.cancelledAt}
                canAccept={can('sampling', 'edit') && can('production', 'approve')}
                seesCosts={can('sampling', 'approve') || can('accounts', 'view')}
                record={async (action, data) => {
                  setError('')
                  setMessage('')
                  setWarnings([])
                  const { updated, warnings: said } = await send(action, data)
                  setWarnings(said)
                  // Where the flow goes next: Masters' approval, or leftovers once accepted.
                  setTab(sampleFlow(updated).section)
                  return updated
                }}
                say={setMessage}
              />
            )}
            {tab === 'History' && (
              <div className="space-y-3">
                <p className="text-muted-foreground">
                  Every saved action is retained. Closed rounds cannot be rewritten.
                </p>
                {request.events.map((e) => (
                  <div key={e.id} className="glass-card p-3">
                    <p>
                      {eventLabel(e.action, e.detail.data)} · {e.detail.by ?? 'User'} · {formatDate(e.createdAt)}
                    </p>
                    <EventNoteLine text={eventNote(e, request.rounds, sizeRunName)} />
                    {e.action === 'UPDATE_REQUEST' && (
                      <div className="mt-2 space-y-2 text-sm">
                        <p>{e.detail.data?.reason}</p>
                        {Object.entries(e.detail.data?.after ?? {})
                          .filter(
                            ([key, value]) =>
                              (value || null) !== (e.detail.data?.before?.[key] || null)
                          )
                          .map(([key, value]) => (
                            <p key={key} className="text-muted-foreground">
                              <span className="font-medium">
                                {(
                                  {
                                    title: 'Title',
                                    customerId: 'Buyer',
                                    brandId: 'Brand',
                                    buyerRef: 'Buyer reference',
                                    owner: 'Owner',
                                    brief: 'Brief',
                                    requiredAt: 'Required by',
                                    buyerStyleRef: 'Buyer style reference',
                                    season: 'Season',
                                    garmentCategory: 'Garment category',
                                  } as Record<string, string>
                                )[key] ?? key}
                                :
                              </span>{' '}
                              {requestChangeValue(key, e.detail.data?.before?.[key], lookups)} →{' '}
                              {requestChangeValue(key, value, lookups)}
                            </p>
                          ))}
                      </div>
                    )}
                  </div>
                ))}
                {approve && !request.cancelledAt && !request.rounds.some((r) => r.handover) && (
                  <ReasonAction
                    label="Cancel request"
                    save={(reason) => void act('CANCEL', reason)}
                  />
                )}{' '}
                {request.cancelledAt && <p>Cancelled: {request.cancelReason}</p>}
              </div>
            )}
          </fieldset>
        </div>
      </div>
      {editingRequest && (
        <SampleRequestEditor
          request={request}
          lookups={lookups}
          busy={busy}
          error={error}
          close={() => setEditingRequest(false)}
          save={(data) => act('UPDATE_REQUEST', data)}
        />
      )}
      {review?.kind === 'QC' && (
        <QcWindow
          round={round}
          sizeName={sizeName}
          onClose={() => setReview(null)}
          save={(d) => review$('QC', d, 'QC recorded. The next action is shown below.')}
        />
      )}
      {review?.kind === 'DISPATCH' && (
        <DispatchWindow
          request={request}
          outcomes={outcomes}
          sizeName={sizeName}
          // A courier charge is a cost: not while the costs are finalised.
          showCharge={round.stages.some((x) => x.labourAmount !== undefined) && !costFinal}
          onClose={() => setReview(null)}
          save={(d) => review$('DISPATCH', d, 'Sent to the buyer. Print the challan from the list to go with the samples.')}
        />
      )}
      {review?.kind === 'DECIDE' && (
        <DecisionWindow
          outcomes={outcomes}
          onClose={() => setReview(null)}
          save={(d) => review$('DECIDE', d, 'The buyer’s decision is recorded. The next action is shown below.')}
        />
      )}
      {review?.kind === 'DROP' && (
        <DropWindow
          outcomes={outcomes}
          onClose={() => setReview(null)}
          save={(d) => review$('DROP_COLOUR', d, `${d.colour} is dropped.`)}
        />
      )}
      {review?.kind === 'CANCEL' && (
        <CancelDispatchWindow
          dispatch={review.dispatch}
          onClose={() => setReview(null)}
          save={(reason) =>
            review$('DISPATCH_CANCEL', { dispatchId: review.dispatch.id, reason }, `${review.dispatch.number} cancelled.`)
          }
        />
      )}
      {waivingLine && (
        <WaiveWindow
          line={waivingLine}
          onClose={() => setWaiving('')}
          save={async (reason) => {
            const undo = !!waivingLine.waivedAt
            await post('WAIVE_MATERIAL', { materialId: waivingLine.id, reason, undo })
            setWaiving('')
            setMessage(
              undo
                ? `${waivingLine.item?.name ?? 'The material'} is needed again: issue it before making starts.`
                : `${waivingLine.item?.name ?? 'The material'} is marked not needed: making does not wait for it.`
            )
          }}
        />
      )}
      {closing && (
        <CloseOutWindow
          key={`${closing.itemId}-${closing.warehouseId}-${request.version}`}
          item={itemNamed(closing.itemId)}
          storeName={storeNamed(closing.warehouseId)}
          available={
            left.find((s) => s.itemId === closing.itemId && s.warehouseId === closing.warehouseId)
              ?.available ?? 0
          }
          generalStores={lookups.warehouses.filter((w) => w.purpose !== 'SAMPLING')}
          kinds={closeKinds}
          onClose={() => setClosing(null)}
          save={async (d) => {
            await post('CLOSE_MATERIAL', { ...d, ...closing })
            setClosing(null)
            setMessage(
              `${d.qty} ${itemNamed(closing.itemId)?.uom?.symbol ?? ''} closed out: ${SAMPLE_CLOSEOUT_LABEL[d.kind].toLowerCase()}.`
            )
          }}
        />
      )}
      {recordingLine && (
        <MaterialWindow
          key={`${recordingLine.id}-${request.version}`}
          round={round}
          line={recordingLine}
          lookups={lookups}
          request={request}
          onClose={() => setRecording('')}
          save={(d) => recordMaterial(recordingLine, d)}
        />
      )}
      {batch === 'ISSUE' && (
        <IssueAllWindow
          request={request}
          round={round}
          lookups={lookups}
          onClose={() => setBatch('')}
          save={recordMaterials}
        />
      )}
      {batch === 'USE' && (
        <UseAllWindow round={round} onClose={() => setBatch('')} save={recordMaterials} />
      )}
      {/* The purchase order form itself, opened on the ticked lines: the order is
        Purchase's document, with Purchase's own rules, and the link back to this
        sample is on each of its lines. */}
      {ordering && (
        <PurchaseOrderDialog
          open
          fromSample={ordering}
          // The form closes itself only when everything went through; a file
          // that did not attach, or an order left as a draft, keeps it open
          // with the reason, while what was saved shows here already.
          onClose={() => setOrdering(null)}
          onSaved={() => {
            setBuyTicks(new Set())
            setMessage(
              'Purchase order saved. Its lines show here as on order; receive the goods into the sample store when they arrive.'
            )
            void reload().catch((e) => setError(apiErrorMessage(e)))
          }}
        />
      )}
    </div>
  )
}

/** One line of the Request panel: the name beside its figure, as the order panels have it. */
function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-foreground min-w-0 break-words font-medium">{value}</dd>
    </>
  )
}

/** A label over its value, for the read-only facts of a round. */
function Fact({ label, value, wide }: { label: string; value: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? 'sm:col-span-2 lg:col-span-3' : ''}`}>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm font-medium">{value || '—'}</dd>
    </div>
  )
}
/** A figure as typed: no trailing zeros, up to four places. */
const figure = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 4 })

/**
 * A round's specification to read: once released, the record the sample was
 * made to; a draft is shown like this to anyone who cannot edit it. The grid,
 * the measurements and the BOM read as the editor and the printed record lay
 * them out, from the same helpers.
 */
function SpecView({ round, lookups }: { round: SampleRound; lookups: Lookups }) {
  const s = round.specification
  // The size list is in the run's own order, which the grids follow.
  const order = lookups.sizes.map((z) => z.id)
  const code = (id: string) => lookups.sizes.find((z) => z.id === id)?.code ?? 'Unknown size'
  const style = lookups.styles.find((x) => x.id === s.styleId)
  const grid = colourGrid(s, order)
  const matrix = measureMatrix(s, order)
  const cost = materialCost(s)
  return (
    <div className="glass-card space-y-5 p-4">
      <h2 className="flex items-center gap-2 font-semibold">
        <LockKeyhole size={16} />{' '}
        {round.state === 'DRAFT' ? 'Specification' : 'Released specification'} · Round{' '}
        {round.revision}
      </h2>
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Fact
          label="Style"
          value={
            style ? `${style.code} · ${style.name}` : s.styleId ? 'Style no longer in use' : ''
          }
        />
        <Fact label="Milestone" value={s.milestone} />
        <Fact label="Colours & pieces" value={colourSummary(s)} />
        <Fact label="Tech pack" value={s.techPackRef} />
        <Fact label="Pattern" value={s.patternRef} />
        {/* The construction table's filled rows, then the notes (review, 16 Dec 2026). */}
        <Fact label="Construction" value={constructionLines(s).join('\n')} wide />
        {s.notes.trim() && <Fact label="Notes" value={s.notes} wide />}
      </dl>

      <div className="overflow-x-auto">
        <table className="data-table w-full">
          <caption className="py-2 text-left text-sm font-semibold">Colours and pieces</caption>
          <thead>
            <tr>
              <th>Colour</th>
              {grid.sizeIds.map((id) => (
                <th key={id} className="text-right">
                  {code(id)}
                </th>
              ))}
              <th className="text-right">Total</th>
            </tr>
          </thead>
          <tbody>
            {grid.rows.length ? (
              grid.rows.map((r, i) => (
                <tr key={`${r.colour}-${i}`}>
                  <td>{r.colour || 'Colour not picked'}</td>
                  {grid.sizeIds.map((id) => (
                    <td key={id} className="text-right tabular-nums">
                      {r.qty[id] || '—'}
                    </td>
                  ))}
                  <td className="text-right font-semibold tabular-nums">{r.total}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={grid.sizeIds.length + 2} className="text-muted-foreground">
                  No colours yet.
                </td>
              </tr>
            )}
          </tbody>
          {grid.rows.length > 0 && (
            <tfoot>
              <tr className="font-semibold">
                <td>Total</td>
                {grid.sizeIds.map((id) => (
                  <td key={id} className="text-right tabular-nums">
                    {grid.cols[id]}
                  </td>
                ))}
                <td className="text-right tabular-nums">{grid.total}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <div className="overflow-x-auto">
        <table className="data-table w-full">
          <caption className="py-2 text-left text-sm font-semibold">
            Measurements · the same for every colour
          </caption>
          <thead>
            <tr>
              <th>Point</th>
              <th className="text-right">Tolerance</th>
              {matrix.sizeIds.map((id) => (
                <th key={id} className="text-right">
                  {code(id)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.points.length ? (
              matrix.points.map((p, i) => (
                <tr key={`${p.name}-${i}`}>
                  <td>{p.name || 'Point not named'}</td>
                  <td className="whitespace-nowrap text-right tabular-nums">
                    ± {figure(p.tolerance)} {p.unit}
                  </td>
                  {matrix.sizeIds.map((id) => (
                    <td key={id} className="text-right tabular-nums">
                      {id in p.targets ? figure(p.targets[id]) : '—'}
                    </td>
                  ))}
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={matrix.sizeIds.length + 2} className="text-muted-foreground">
                  No measurements yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="overflow-x-auto">
        <table className="data-table w-full">
          <caption className="py-2 text-left text-sm font-semibold">
            Materials · {plural(s.materials.length, 'line')}
          </caption>
          <thead>
            <tr>
              <th>Part</th>
              <th>Material</th>
              <th>Colour</th>
              <th className="text-right" title="What one piece uses, wastage included.">
                Avg / pc
              </th>
              <th className="text-right">Required</th>
              <th>Source</th>
              <th className="text-right">Expected rate</th>
            </tr>
          </thead>
          <tbody>
            {s.materials.length ? (
              s.materials.map((l, i) => {
                const it = lineItem(l, round, lookups.items)
                return (
                  <tr key={l.id ?? i}>
                    <td>{l.component || '—'}</td>
                    <td className="min-w-[10rem]">
                      {it.name}
                      {it.code && (
                        <span className="text-muted-foreground block font-mono text-xs">
                          {it.code}
                        </span>
                      )}
                      {itemShade(it) && <span className="text-muted-foreground block text-xs">{itemShade(it)}</span>}
                    </td>
                    <td>{lineColour(l.colour)}</td>
                    <td className="text-right tabular-nums">
                      {l.qtyPerPiece ? figure(perPieceAverage(l.qtyPerPiece, l.wastagePct)) : '—'}
                    </td>
                    <td className="whitespace-nowrap text-right tabular-nums">
                      {figure(lineRequiredQty(l, s))}{' '}
                      <span className="text-muted-foreground text-xs">{it.uom}</span>
                      {l.requiredOverride && (
                        <span className="text-muted-foreground block whitespace-normal text-xs">
                          Typed by hand{l.overrideReason ? `: ${l.overrideReason}` : ''}
                        </span>
                      )}
                    </td>
                    <td>{SAMPLE_MATERIAL_SOURCE_LABEL[l.source]}</td>
                    <td className="text-right tabular-nums">
                      {/* The buyer's material costs us nothing; see Source. */}
                      {l.estRate === null || l.source === 'BUYER_SUPPLIED'
                        ? '—'
                        : `₹${rateFigure(l.estRate)}`}
                    </td>
                  </tr>
                )
              })
            ) : (
              <tr>
                <td colSpan={7} className="text-muted-foreground">
                  No materials yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {s.materials.length > 0 && (
          <p className="text-muted-foreground mt-2 text-sm">
            {MATERIAL_COST_LABEL}: {formatRupees(cost.total)}
            {cost.unrated ? ` · ${plural(cost.unrated, 'line')} with no expected rate` : ''}
          </p>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="data-table w-full">
          <caption className="py-2 text-left text-sm font-semibold">Making route</caption>
          <thead>
            <tr>
              <th className="text-right">#</th>
              <th>Step</th>
              <th>Process</th>
              <th>Department</th>
              <th>Done at</th>
              <th>Instructions</th>
            </tr>
          </thead>
          <tbody>
            {s.route.length ? (
              s.route.map((step, i) => {
                const f = stepFacts(step, lookups)
                return (
                  <tr key={i}>
                    <td className="text-right tabular-nums">{i + 1}</td>
                    <td>{step.name || 'Step not named'}</td>
                    <td>{f.process || '—'}</td>
                    <td>{f.department || '—'}</td>
                    <td>
                      {f.process ? (
                        <>
                          <span className={f.outside ? 'badge-purple' : 'badge-neutral'}>
                            {f.doneAt}
                          </span>
                          <span className="text-muted-foreground block text-xs">{f.who}</span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="whitespace-pre-wrap">{f.instructions || '—'}</td>
                  </tr>
                )
              })
            ) : (
              <tr>
                <td colSpan={6} className="text-muted-foreground">
                  No steps yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/**
 * Issue, use, waste or return for one material line, in a window. The first
 * issue of a line names its store (STORE_REQUIRED); from then on the store
 * is fixed and shown with the reason (OTHER_STORE). A refusal stays in the
 * window, by what was typed.
 */
function MaterialWindow({
  round,
  line,
  lookups,
  request,
  onClose,
  save,
}: {
  round: SampleRound
  line: SampleMaterial
  lookups: Lookups
  /** For what the request holds in the sample stores (its pool). */
  request: SampleRequest
  onClose: () => void
  save: (d: {
    kind: MaterialKind
    qty: number
    reason: string
    warehouseId?: string
  }) => Promise<void>
}) {
  const allowed = materialActions(round, line)
  const [kind, setKind] = useState<MaterialKind>(allowed.kinds[0] ?? 'USE')
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('')
  // A line "From our store" is taken from a main store; the others from a sample store.
  const fromOurStore = line.source === 'STORE'
  const kindOfStore = fromOurStore ? 'main' : 'sample'
  // What each main store has free of it, for a line from our store: central
  // stock less what is kept aside, as the server counts it at the issue. The
  // stores themselves come from the server too, by its rule of which stores a
  // sample may take from (never QC hold, rejects, transit, a floor or an outside unit).
  const [mainStores, setMainStores] = useState<Array<{ id: string; name: string; free: number }> | null>(null)
  useEffect(() => {
    if (!fromOurStore || !line.itemId) return
    let live = true
    api
      .get<{ data: Array<{ id: string; name: string; free: number }> }>(
        `/sampling/${request.id}/store-stock?itemId=${encodeURIComponent(line.itemId)}`
      )
      .then((res) => live && setMainStores(res.data))
      .catch(() => live && setMainStores([]))
    return () => {
      live = false
    }
  }, [fromOurStore, line.itemId, request.id])
  const free = mainStores ? Object.fromEntries(mainStores.map((s) => [s.id, s.free])) : null
  // Only stores of that kind are offered. A sample store starts on the one
  // holding this material for the request, else the one the round's other
  // lines use, else the only sample store there is; a main store on the line's own.
  const sampleStores = fromOurStore
    ? (mainStores ?? [])
    : lookups.warehouses.filter((w) => w.purpose === 'SAMPLING')
  const usedStore = fromOurStore
    ? (line.warehouseId ?? '')
    : ((line.warehouseId && sampleStores.some((w) => w.id === line.warehouseId) && issueCap(request, line, line.warehouseId) > 0
        ? line.warehouseId
        : undefined) ??
      sampleStores.find((w) => issueCap(request, line, w.id) > 0)?.id ??
      sampleStores.find((w) => round.materials.some((x) => x.warehouseId === w.id))?.id ??
      (sampleStores.length === 1 ? sampleStores[0].id : ''))
  const [warehouseId, setWarehouseId] = useState(usedStore)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // The only main store there is, once the server has named them.
  useEffect(() => {
    if (fromOurStore && !warehouseId && mainStores?.length === 1) setWarehouseId(mainStores[0].id)
  }, [fromOurStore, warehouseId, mainStores])
  const unit = line.item?.uom?.symbol ?? ''
  const storeId = allowed.needsStore ? warehouseId : (line.warehouseId ?? warehouseId)
  // An issue is as much as the request holds in that sample store (what is
  // planned is a guide, not a ceiling), or for a line from our store what the
  // line still plans and the main store has free; use, waste and returns what
  // the line holds.
  const freeHere = fromOurStore && free && storeId ? (free[storeId] ?? 0) : null
  const cap =
    freeHere === null ? issueCap(request, line, storeId) : Math.min(issueCap(request, line, storeId), freeHere)
  // No store picked yet: nothing to measure the quantity against.
  const storeMissing = kind === 'ISSUE' && allowed.needsStore && !warehouseId
  const max = kind === 'ISSUE' ? cap : allowed.held
  const firstIssue = kind === 'ISSUE' && allowed.needsStore
  const fixed = storeNote(line)
  const submit = async () => {
    const n = Number(qty)
    const problem =
      firstIssue && !warehouseId
        ? `Pick the ${kindOfStore} store to issue this material from.`
        : !(n > 0)
          ? 'Enter the quantity.'
          : n > max
            ? max > 0
              ? `No more than ${max} ${unit} for this.`
              : kind === 'ISSUE'
                ? fromOurStore
                  ? `None of it is free in that store: none is central stock, or all of it is kept aside.`
                  : `None of it is in that store for this request yet. Receive it against its purchase order first.`
                : `No more than ${max} ${unit} for this.`
            : !reason.trim()
              ? 'Give the reason or reference.'
              : ''
    if (problem) return setError(problem)
    setBusy(true)
    setError('')
    try {
      await save({ kind, qty: n, reason: reason.trim(), ...(firstIssue ? { warehouseId } : {}) })
    } catch (e) {
      setError(e instanceof Error ? e.message : apiErrorMessage(e))
      setBusy(false)
    }
  }
  const label: Record<MaterialKind, string> = {
    ISSUE: 'Issue material',
    USE: 'Record use',
    WASTE: 'Record waste',
    RETURN: 'Return to store',
  }
  return (
    <FormFrame
      icon={PackageOpen}
      title={kind === 'ISSUE' ? 'Issue material' : 'Record material'}
      subtitle={`${line.item?.name ?? 'Material'}${itemShade(line.item) ? ` (${itemShade(line.item)})` : ''} · ${line.component || 'No part named'} · ${lineColour(line.colour)}`}
      width="max-w-2xl"
      busy={busy}
      error={error}
      onClose={onClose}
      primary={
        <button
          type="submit"
          form="sample-material-form"
          className="btn-primary"
          disabled={busy || !allowed.kinds.length}
        >
          {busy ? 'Saving…' : label[kind]}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
    >
      <form
        id="sample-material-form"
        onSubmit={(e) => {
          e.preventDefault()
          // Opened over the workspace: the submit stays with this window.
          e.stopPropagation()
          void submit()
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <Section icon={PackageOpen} title="Material">
          <div className="space-y-3">
          <dl className="bg-muted/40 grid grid-cols-3 gap-3 rounded-lg p-3">
            {[
              ['Required', +line.plannedQty],
              ['Issued', +line.issuedQty],
              ['Still held', allowed.held],
            ].map(([what, value]) => (
              <div key={what}>
                <dt className="text-muted-foreground text-xs">{what}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums">
                  {value} <span className="text-muted-foreground text-xs font-normal">{unit}</span>
                </dd>
              </div>
            ))}
          </dl>
          {line.source === 'BUYER_SUPPLIED' && (
            <p className="text-sm">
              The buyer sends this material. It is issued from the buyer’s own stock in the store,
              kept apart from ours.
            </p>
          )}
          {fromOurStore && (
            <p className="text-sm">
              Taken from what a main store already holds, at that store’s rate. Only central stock is
              taken: stock assigned to a brand stays with that brand. What is not used goes back to the
              same store.
            </p>
          )}
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2">
            <Field label="Action" required>
              <SmartSelect
                className="form-input"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as MaterialKind)
                  setError('')
                }}
              >
                {allowed.kinds.map((k) => (
                  <option key={k} value={k}>
                    {MATERIAL_KIND_LABEL[k]}
                  </option>
                ))}
              </SmartSelect>
            </Field>
            {firstIssue ? (
              <Field
                label="Store"
                required
              >
                <SmartSelect
                  className="form-input"
                  value={warehouseId}
                  onChange={(e) => {
                    setWarehouseId(e.target.value)
                    setError('')
                  }}
                >
                  <option value="">Pick the {kindOfStore} store</option>
                  {sampleStores.map((w) => (
                    <option
                      key={w.id}
                      value={w.id}
                      data-sub={
                        fromOurStore
                          ? free
                            ? `${free[w.id] ?? 0} ${unit} free here`
                            : 'Checking what is free…'
                          : line.source === 'BUYER_SUPPLIED'
                            ? `${issueCap(request, line, w.id)} ${unit} of the buyer’s here`
                            : `${issueCap(request, line, w.id)} ${unit} here for this request`
                      }
                    >
                      {w.name}
                    </option>
                  ))}
                </SmartSelect>
              </Field>
            ) : (
              (kind === 'ISSUE' || kind === 'RETURN') && (
                <Field label="Store" hint={fixed}>
                  <span className="form-input bg-muted/40 block cursor-default">
                    {line.warehouse?.name ?? 'Its store'}
                  </span>
                </Field>
              )
            )}
            <Field
              label={`Quantity${unit ? ` (${unit})` : ''}`}
              required
              hint={
                storeMissing
                  ? `Pick the ${kindOfStore} store first · ${allowed.remaining} ${unit} still to issue`
                  : kind === 'ISSUE'
                  ? fromOurStore
                    ? `${freeHere === null ? 'Checking what is' : `${freeHere} ${unit}`} free in this store · ${allowed.remaining} ${unit} still to issue`
                    : line.source === 'BUYER_SUPPLIED'
                    ? `${max} ${unit} of the buyer’s in this store · ${allowed.remaining} ${unit} still to issue`
                    : `${max} ${unit} bought for this request in this store · ${allowed.remaining} ${unit} still to issue`
                  : `${max} ${unit} held on this line`
              }
            >
              <StepInput
                className="form-input"
                decimals
                max={storeMissing || max <= 0 ? undefined : max}
                value={qty}
                onValueChange={(v) => {
                  setQty(limitDecimals(v, 3))
                  setError('')
                }}
              />
            </Field>
            <Field label="Reason / reference" required>
              <input
                className="form-input"
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
          </div>
          </div>
          </Section>
        </fieldset>
      </form>
    </FormFrame>
  )
}
/** What a file or style entry in the activity did, under its heading. */
function EventNoteLine({ text }: { text: string | null }) {
  return text ? <p className="text-muted-foreground mt-1 text-sm">{text}</p> : null
}
function requestChangeValue(key: string, raw: unknown, lookups: Lookups) {
  // Values are as the event recorded them: text, or nothing.
  const value = typeof raw === 'string' ? raw : null
  if (key === 'customerId')
    return lookups.customers.find((c) => c.id === value)?.name ?? value ?? IN_HOUSE_LABEL
  if (key === 'brandId') return lookups.brands.find((b) => b.id === value)?.name ?? value ?? '—'
  return value || '—'
}
function ReasonAction({ label, save }: { label: string; save: (s: string) => void }) {
  const [reason, setReason] = useState('')
  return (
    <div className="glass-card space-y-3 p-4">
      <h3 className="font-semibold">{label}</h3>
      <p className="text-muted-foreground text-sm">
        {label === 'Cancel request'
          ? 'The request and its history are kept.'
          : 'The new round starts from this round’s specification.'}
      </p>
      <Field
        label="Reason and sample disposition"
        required
      >
        <textarea
          className="form-input"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <button
        className="btn-secondary"
        disabled={reason.trim().length < 5}
        onClick={() => save(reason)}
      >
        {label}
      </button>
    </div>
  )
}
/** A line not needed after all, or needed again: with why, before making starts. */
function WaiveWindow({
  line,
  onClose,
  save,
}: {
  line: SampleMaterial
  onClose: () => void
  save: (reason: string) => Promise<void>
}) {
  const undo = !!line.waivedAt
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    if (!undo && reason.trim().length < SAMPLE_REASON_MIN)
      return setError('Say why this line is not needed — a few words is enough.')
    setBusy(true)
    setError('')
    try {
      await save(reason.trim())
    } catch (e) {
      setError(e instanceof Error ? e.message : apiErrorMessage(e))
      setBusy(false)
    }
  }
  return (
    <FormFrame
      icon={PackageOpen}
      title={undo ? 'Needed after all' : 'Not needed'}
      subtitle={`${line.item?.name ?? 'Material'}${itemShade(line.item) ? ` (${itemShade(line.item)})` : ''} · ${line.component || 'No part named'} · ${lineColour(line.colour)}`}
      width="max-w-xl"
      busy={busy}
      error={error}
      onClose={onClose}
      primary={
        <button type="submit" form="sample-waive-form" className="btn-primary" disabled={busy}>
          {busy ? 'Saving…' : undo ? 'Needed after all' : 'Mark not needed'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
    >
      <form
        id="sample-waive-form"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void submit()
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <Section icon={PackageOpen} title="Why">
          <div className="space-y-3">
          {undo ? (
            <p className="text-sm">
              Marked not needed: {line.waivedReason}
              {line.waivedBy ? ` (${line.waivedBy})` : ''}.
            </p>
          ) : (
            <Field label="Why it is not needed" required>
              <textarea
                className="form-input"
                value={reason}
                maxLength={500}
                autoFocus
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
          )}
          </div>
          </Section>
        </fieldset>
      </form>
    </FormFrame>
  )
}
/**
 * What is left of the request's own material in a sample store, closed out:
 * used up in the sample, or moved to a general store at what it is carried at.
 */
function CloseOutWindow({
  item,
  storeName,
  available,
  generalStores,
  kinds,
  onClose,
  save,
}: {
  item: SampleMaterial['item']
  storeName: string
  available: number
  generalStores: Lookups['warehouses']
  /** What it may become: used only while the costs are open, moved only with inventory rights. */
  kinds: SampleCloseOutKind[]
  onClose: () => void
  save: (d: { kind: SampleCloseOutKind; qty: number; toWarehouseId: string | null; reason: string }) => Promise<void>
}) {
  const [kind, setKind] = useState<SampleCloseOutKind>(kinds[0])
  const [qty, setQty] = useState(String(available))
  const [to, setTo] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const unit = item?.uom?.symbol ?? ''
  const submit = async () => {
    const n = Number(qty)
    const problem = !(n > 0)
      ? 'Enter the quantity.'
      : n > available + 1e-9
        ? `No more than ${available} ${unit} is left for this request here.`
        : kind === 'MOVED' && !to
          ? 'Pick the general store it goes to.'
          : reason.trim().length < SAMPLE_REASON_MIN
            ? 'Say why, in a few words.'
            : ''
    if (problem) return setError(problem)
    setBusy(true)
    setError('')
    try {
      await save({ kind, qty: n, toWarehouseId: kind === 'MOVED' ? to : null, reason: reason.trim() })
    } catch (e) {
      setError(e instanceof Error ? e.message : apiErrorMessage(e))
      setBusy(false)
    }
  }
  return (
    <FormFrame
      icon={PackageOpen}
      title="Close out leftover material"
      subtitle={`${item?.name ?? 'Material'}${itemShade(item) ? ` (${itemShade(item)})` : ''} · ${available} ${unit} left in ${storeName}`}
      width="max-w-2xl"
      busy={busy}
      error={error}
      onClose={onClose}
      primary={
        <button type="submit" form="sample-closeout-form" className="btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Close out'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote="Used in the sample counts it as consumed by this request. Moved goes to the general store at what it is carried at, and is bulk stock from then on."
    >
      <form
        id="sample-closeout-form"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void submit()
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <Section icon={PackageOpen} title="Leftover">
          <div className="space-y-3">
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2">
            <Field label="What happens to it" required>
              <SmartSelect
                className="form-input"
                value={kind}
                autoFocus
                onChange={(e) => {
                  setKind(e.target.value as SampleCloseOutKind)
                  setError('')
                }}
              >
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {SAMPLE_CLOSEOUT_LABEL[k]}
                  </option>
                ))}
              </SmartSelect>
            </Field>
            <Field label={`Quantity${unit ? ` (${unit})` : ''}`} required hint={`${available} ${unit} left`}>
              <StepInput className="form-input" decimals max={available} value={qty} onValueChange={setQty} />
            </Field>
            {kind === 'MOVED' && (
              <Field label="General store it goes to" required>
                <SmartSelect className="form-input" value={to} onChange={(e) => setTo(e.target.value)}>
                  <option value="">Pick the store</option>
                  {generalStores.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </SmartSelect>
              </Field>
            )}
          </div>
          {!can('inventory', 'edit') && (
            <p className="text-muted-foreground text-xs">
              Moving it into general stock is for the store, with inventory rights: ask them to close it out that way.
            </p>
          )}
          <Field label="Why" required>
            <textarea
              className="form-input"
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          </div>
          </Section>
        </fieldset>
      </form>
    </FormFrame>
  )
}
