'use client'

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, ClipboardList, FileSpreadsheet, Loader2, Printer, RotateCcw } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { cn, newRequestId } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { KINDS, kindOf, money, num, STATUSES, todayInIndia, cellKey, styleRows, type FormOptions, type Kind } from '@/components/inventory/opening/kinds'
import { Readiness } from '@/components/inventory/opening/Readiness'
import { FloorPlaced, type FloorDone } from '@/components/inventory/opening/FloorPlaced'
import { FinishedGoods, RawMaterials, SemiFinished, stockQtyOfLot, type Garment, type Material } from '@/components/inventory/opening/Workspaces'
import { packInputOf } from '@/components/packages/PackagingEditor'
import { Banner, ChoiceCard, DoneCard, FormField, PageHead, Panel, StatTile, Stats } from '@/components/inventory/opening/Frame'
import { Section } from '@/components/purchase/Section'
import { StickersReady } from '@/components/packages/StickersReady'
import { CountSheet, emptySheet, sheetLines, type SheetState } from '@/components/inventory/opening/CountSheet'

/*
 * Inventory → Opening Stock → Add Opening Stock: a guided entry, one kind at
 * a time. First what is being entered — finished goods, semi-finished goods
 * or raw materials — then that kind's own screen, where each choice leads
 * only to what belongs to it; then a review, checked by the same rules as an
 * Excel import, and the save. The entry is kept on this computer until it is
 * saved or thrown away, and a save sent twice posts once.
 */

/**
 * How wide Remarks is, by what comes before it in Stock details: four boxes
 * (raw materials) leave it a row of its own, five (finished goods, with the
 * order) the rest of the second row, three (semi-finished, assets) the last
 * box of the first.
 */
const REMARKS_SPAN: Record<Kind, string> = {
  RM: 'sm:col-span-2 lg:col-span-4',
  FG: 'lg:col-span-3',
  SFG: '',
  FA: '',
}

interface Draft {
  kind: Kind
  /** Sent with the save: the same save twice posts once. */
  requestKey: string
  date: string
  storeId: string
  status: string
  orderNo: string
  notes: string
  /** A customer's material kept in our store (1 Dec 2026); empty is our own stock. */
  customerId?: string
  garments: Garment[]
  materials: Material[]
  /** Raw materials (26 Dec 2026): the count sheet, a row per stock code. */
  sheet?: SheetState
  savedAt: number
}
/** A raw-material count in progress, on the server: who changed it last, and how far it has got. */
interface OpenDraft {
  id: string
  by: string | null
  startedBy: string | null
  updatedAt: string
  rows: number
  entered: number
}
interface PlanRow {
  row: number
  problems: string[]
  item: { code: string; name: string } | null
  size: string | null
  qty: number | null
  unit: string | null
  rate: number | null
  value: number | null
  process: string
  location: string
  newFloor: boolean
  /** Raw materials labelled by package: what its stickers will be. */
  packing?: string | null
  stickers?: number
  /** No rate: in at nought, its value to be set later (Opening Stock → Set rate). */
  valuationPending?: boolean
  /** Entered in another of the item's units: "50 kg (1 kg = 4.2 mtr)"; qty, unit and rate are its own. */
  entered?: string | null
  /** A garment at a process: the production order its pieces go on, and the stage. */
  goesTo?: string | null
}
type EntryLine = Record<string, string | number | ReturnType<typeof packInputOf>>
interface Saved extends FloorDone {
  id: string
  number: string
  /** Whose it is, when a customer's: named on the saved card. */
  customer?: string | null
  lines: number
  stickers: number
  /** Packages keeping a lot's own barcode: nothing to print for them. */
  kept?: number
  floorsMade: string[]
  again?: boolean
  message?: string
  value: number
}
type Step = 'enter' | 'review' | 'saved'

const DRAFT = (k: Kind) => `ld-opening-draft-v1-${k}`
const fresh = (kind: Kind): Draft => ({
  kind,
  requestKey: newRequestId(),
  date: todayInIndia(),
  storeId: '',
  status: 'OK',
  orderNo: '',
  notes: '',
  customerId: '',
  garments: [],
  materials: [],
  ...(kind === 'RM' ? { sheet: emptySheet() } : {}),
  savedAt: 0,
})
const readDraft = (k: Kind): Draft | null => {
  // Raw materials are kept on the server (26 Dec 2026), not on this computer.
  if (k === 'RM') return null
  try {
    const raw = localStorage.getItem(DRAFT(k))
    const d = raw ? (JSON.parse(raw) as Draft) : null
    return d && d.kind === k && (d.garments?.length || d.materials?.length) ? d : null
  } catch {
    return null
  }
}
const dropDraft = (k: Kind) => {
  try {
    localStorage.removeItem(DRAFT(k))
  } catch {
    // Nothing kept: nothing to drop.
  }
}

/** The screen's own names for its boxes, so a problem points at what is on screen. */
const LABELS: Record<Kind, Record<string, string>> = {
  FG: { date: 'Opening date', location: 'Store', code: 'Item', qty: 'Pieces', rate: 'Rate per piece', status: 'Stock status', style: 'Style' },
  SFG: { date: 'Opening date', process: 'Process', location: 'Location', code: 'Item', qty: 'Pieces', rate: 'Rate per piece', status: 'Stock status', style: 'Style' },
  FA: {
    date: 'Opening date',
    location: 'Location',
    code: 'Item',
    qty: 'Quantity',
    rate: 'Cost each',
    status: 'Stock status',
    uom: 'Unit',
    packQtys: 'Asset tags',
    packRefs: 'Serial numbers',
  },
  RM: {
    date: 'Opening date',
    location: 'Store',
    code: 'Item',
    qty: 'Opening Qty',
    rate: 'Unit Rate',
    status: 'Stock status',
    uom: 'Unit',
    packType: 'Packed in',
    packCount: 'Packages',
    packEach: 'Each package holds',
    packQtys: 'The packages',
    packRefs: 'Roll no.',
  },
}

const STEPS = ['What you are entering', 'Enter the stock', 'Review', 'Saved']
/** What each step of the entry is for, in a line under the title. */
const STEP_LINE = [
  'Enter the stock you had on the day, one kind at a time. Pick what you are entering.',
  'Everything here is kept on this computer until you save it or throw it away.',
  'Checked by the same rules as an Excel import. Nothing is saved until every line is right.',
  'In stock now, by item, size and place.',
]

/** The store an entry most likely goes to: the finished goods store, or the raw material one. */
function likelyStore(o: FormOptions, k: Kind) {
  const by = (re: RegExp) => o.stores.find((s) => re.test(s.name))?.id
  if (k === 'FA') return by(/^store$/i) ?? o.stores[0]?.id ?? ''
  return (k === 'FG' ? (by(/finish|\bfg\b/i) ?? by(/^store$/i)) : (by(/raw|fabric|main/i) ?? by(/^store$/i))) ?? o.stores[0]?.id ?? ''
}

export default function AddOpeningStockPage() {
  return (
    <Suspense fallback={null}>
      <AddOpeningStock />
    </Suspense>
  )
}

function AddOpeningStock() {
  const params = useSearchParams()
  const router = useRouter()
  const kind = kindOf(params.get('type'))?.key ?? null
  const [options, setOptions] = useState<FormOptions | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [restored, setRestored] = useState(false)
  const [step, setStep] = useState<Step>('enter')
  const [plan, setPlan] = useState<PlanRow[] | null>(null)
  const [problems, setProblems] = useState<Map<string, string[]>>(new Map())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<Saved | null>(null)
  const [throwing, setThrowing] = useState(false)
  // When the entry was last kept on this computer, for the bar at the bottom.
  const [keptAt, setKeptAt] = useState<number | null>(null)
  const [printing, setPrinting] = useState(false)
  const mayAdd = can('inventory', 'create')
  // Raw materials: the count kept on the server as it is typed (26 Dec 2026), so it is not lost with one computer and
  // anyone who may enter opening stock can carry it on. Its version is read in a ref: saves follow one another.
  const [serverDraft, setServerDraftState] = useState<{ id: string; version: number } | null>(null)
  const serverRef = useRef<{ id: string; version: number } | null>(null)
  const setServerDraft = (v: { id: string; version: number } | null) => {
    serverRef.current = v
    setServerDraftState(v)
  }
  const [openDrafts, setOpenDrafts] = useState<OpenDraft[] | null>(null)
  const [draftStopped, setDraftStopped] = useState(false)
  const draftSaving = useRef(false)

  const loadOptions = useCallback(async () => {
    try {
      const r = await api.get<{ data: FormOptions }>('/inventory/opening-stock/form')
      setOptions(r.data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the styles and items. Is the API running?')
    }
  }, [])
  useEffect(() => {
    void loadOptions()
  }, [loadOptions])

  // The kind's draft, kept on this computer: carried on where it was left.
  useEffect(() => {
    if (!kind) {
      setDraft(null)
      return
    }
    const kept = readDraft(kind)
    setDraft(kept ?? fresh(kind))
    setRestored(Boolean(kept))
    setKeptAt(kept?.savedAt || null)
    setStep('enter')
    setPlan(null)
    setProblems(new Map())
    setSaved(null)
    setError(null)
    setServerDraft(null)
    setDraftStopped(false)
    setOpenDrafts(null)
    if (kind === 'RM')
      void api
        .get<{ data: OpenDraft[] }>('/inventory/opening-stock/drafts?kind=RM')
        .then((r) => setOpenDrafts(r.data))
        .catch(() => setOpenDrafts([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setServerDraft is this component's own
  }, [kind])
  useEffect(() => {
    if (!draft || step === 'saved') return
    if (draft.kind === 'RM') {
      // On the server, about a second after typing stops; one save at a time, each over the version it read.
      if (draftStopped || !draft.sheet?.rows.length) return
      const t = setTimeout(async () => {
        while (draftSaving.current) await new Promise((r) => setTimeout(r, 150))
        draftSaving.current = true
        const data = { ...draft, savedAt: Date.now() }
        try {
          const had = serverRef.current
          const r = had
            ? await api.put<{ data: { id: string; version: number } }>(`/inventory/opening-stock/drafts/${had.id}`, { data, version: had.version })
            : await api.post<{ data: { id: string; version: number } }>('/inventory/opening-stock/drafts', { kind: 'RM', data })
          setServerDraft({ id: r.data.id, version: r.data.version })
          setKeptAt(Date.now())
        } catch (err) {
          setDraftStopped(true)
          setError(err instanceof ApiError ? `${err.message} Until then this count is not kept.` : 'Could not keep the draft on the server.')
        } finally {
          draftSaving.current = false
        }
      }, 1000)
      return () => clearTimeout(t)
    }
    const t = setTimeout(() => {
      try {
        // Everything removed: nothing is kept, so nothing comes back as an unsaved entry.
        if (draft.garments.length || draft.materials.length) {
          localStorage.setItem(DRAFT(draft.kind), JSON.stringify({ ...draft, savedAt: Date.now() }))
          setKeptAt(Date.now())
        } else {
          localStorage.removeItem(DRAFT(draft.kind))
          setKeptAt(null)
        }
      } catch {
        // Not kept on this computer: the entry still saves.
      }
    }, 400)
    return () => clearTimeout(t)
  }, [draft, step])
  // The likely store, once the stores are known.
  useEffect(() => {
    if (options && draft && !draft.storeId && draft.kind !== 'SFG') setDraft((d) => d && { ...d, storeId: likelyStore(options, d.kind) })
  }, [options, draft])

  const set = (change: Partial<Draft>) => {
    setDraft((d) => d && { ...d, ...change })
    if (step === 'review') setStep('enter')
  }

  // Every line to bring in, as the sheet's columns, and what each belongs to on screen.
  const built = useMemo(() => {
    const lines: EntryLine[] = []
    const refs: Array<{ key: string; label: string; style?: string; colour?: string }> = []
    let value = 0
    const none = { zeros: [] as Array<{ code: string; location: string; date: string }>, entered: 0, total: 0, rollProblems: [] as string[] }
    if (!draft || !options) return { lines, refs, value, pieces: 0, ...none }
    if (draft.kind === 'RM') {
      const sheetOut = sheetLines(draft.sheet ?? emptySheet(), {
        date: draft.date,
        status: draft.status,
        storeId: draft.storeId,
        storeName: (id) => options.stores.find((x) => x.id === id)?.name ?? '',
        customer: draft.customerId ?? '',
      })
      return { lines: sheetOut.lines as EntryLine[], refs: sheetOut.refs, value: sheetOut.value, pieces: 0, zeros: sheetOut.zeros, entered: sheetOut.entered, total: sheetOut.total, rollProblems: sheetOut.rollProblems }
    }
    // A fixed asset may be at a department: its place is kept as "dept:<id>".
    const storeName = draft.storeId.startsWith('dept:')
      ? (options.departments?.find((d) => `dept:${d.id}` === draft.storeId)?.name ?? '')
      : (options.stores.find((s) => s.id === draft.storeId)?.name ?? '')
    // A customer's material (1 Dec 2026): every line says whose, and carries no rate.
    const customer = draft.kind === 'FA' ? '' : (draft.customerId ?? '')
    const base = { date: draft.date, status: draft.status, ...(customer ? { customer } : {}) }
    const rateOf = (r: string) => (customer ? '' : r)
    let pieces = 0
    for (const g of draft.garments) {
      const st = options.styles.find((x) => x.id === g.styleId)
      if (!st) continue
      const process = draft.kind === 'SFG' ? (options.processes.find((p) => p.id === g.processId) ?? st.route?.find((p) => p.id === g.processId)) : null
      if (draft.kind === 'SFG' && !process) continue
      for (const c of styleRows(st)) {
        if (!c.item) continue
        for (const s of st.sizes) {
          const q = Number(g.qty[cellKey(c.key, s.id)] || 0)
          if (!(q > 0)) continue
          const rate = rateOf(g.rates[s.id] ?? '')
          value += q * Number(rate || 0)
          pieces += q
          lines.push({
            ...base,
            process: draft.kind === 'FG' ? 'Finished Goods' : process!.name,
            location: draft.kind === 'FG' ? storeName : (options.stores.find((w) => w.id === g.locationId)?.name ?? ''),
            order: (draft.kind === 'FG' ? draft.orderNo : g.orderNo).trim(),
            bundle: draft.kind === 'SFG' ? g.bundle.trim() : '',
            style: st.code,
            code: c.item.code,
            colour: c.colour,
            size: s.code,
            qty: q,
            rate,
          })
          refs.push({ key: g.key, label: `${st.code} ${c.colour || c.item.code} ${s.code}${process ? ` at ${process.name}` : ''}`, style: st.code, colour: c.colour })
        }
      }
    }
    for (const m of draft.kind === 'FA' ? draft.materials : []) {
      const it = options.items.find((x) => x.id === m.itemId)
      if (!it) continue
      const asset = draft.kind === 'FA'
      const category = (asset ? (options.assetCategories ?? []) : options.categories).find((c) => c.id === it.categoryId)?.name ?? ''
      for (const l of m.lots) {
        const q = Number(l.qty || 0)
        if (!(q > 0)) continue
        value += q * Number(rateOf(l.rate) || 0)
        // A fixed asset: one tag each, with its serial numbers.
        const serials = asset ? l.lot.split(/[,;\n]+/).map((t) => t.trim()).filter(Boolean) : []
        lines.push({
          ...base,
          process: 'Store',
          location: storeName,
          category,
          code: it.code,
          // In the unit it was entered in (1 Dec 2026): the item's own, or one of its other units, which the check converts.
          uom: (!asset && l.uom) || it.unit || '',
          qty: q,
          rate: rateOf(l.rate),
          lot: asset ? '' : l.lot.trim(),
          bundle: asset ? '' : l.bundle.trim(),
          // Its packing, when one was chosen, in the item's own unit; else the save goes by the item's usual.
          ...(asset
            ? Number.isInteger(q)
              ? { pack: { type: 'OTHER', qtys: Array.from({ length: q }, () => 1), ...(serials.length ? { refs: serials } : {}) } }
              : {}
            : it.tracked && l.pack
              ? { pack: packInputOf(l.pack, stockQtyOfLot(it, l), it.unit ?? '', it.decimals) }
              : {}),
        })
        refs.push({ key: l.key, label: `${it.code}${l.lot.trim() ? ` lot ${l.lot.trim()}` : ''}${l.bundle.trim() ? ` · ${l.bundle.trim()}` : ''}` })
      }
    }
    return { lines, refs, value, pieces, ...none }
  }, [draft, options])

  const review = async () => {
    if (!draft) return
    if (draft.kind !== 'SFG' && !draft.storeId) return setError(draft.kind === 'FA' ? 'Pick where the assets are: a store or a department.' : 'Pick the store the stock is in.')
    if (built.rollProblems.length) return setError(built.rollProblems.join(' '))
    if (!built.lines.length && !built.zeros.length) {
      return setError(draft.kind === 'RM' ? 'Enter a count on at least one row. A blank row is not counted; type 0 for counted, none found.' : 'Enter pieces for at least one colour and size.')
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ data: { rows: PlanRow[]; zeroProblems?: string[] } }>('/inventory/opening-stock/entry', {
        lines: built.lines,
        kind: draft.kind,
        labels: LABELS[draft.kind],
        notes: draft.notes,
        ...(built.zeros.length ? { zeros: built.zeros } : {}),
      })
      if (res.data.zeroProblems?.length) return setError(res.data.zeroProblems.join(' '))
      const byKey = new Map<string, string[]>()
      for (const r of res.data.rows) {
        const ref = built.refs[r.row - 1]
        if (ref && r.problems.length) byKey.set(ref.key, [...(byKey.get(ref.key) ?? []), ...r.problems.map((p) => `${ref.label}: ${p}`)])
      }
      setProblems(byKey)
      setPlan(res.data.rows)
      setStep('review')
      window.scrollTo({ top: 0 })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not check the entry.')
    } finally {
      setBusy(false)
    }
  }

  const confirm = async () => {
    if (!draft) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string; data: Omit<Saved, 'value' | 'message'> }>('/inventory/opening-stock/entry', {
        lines: built.lines,
        kind: draft.kind,
        labels: LABELS[draft.kind],
        notes: draft.notes,
        confirm: true,
        requestKey: draft.requestKey,
        ...(built.zeros.length ? { zeros: built.zeros } : {}),
        ...(draft.sheet?.fileHash ? { fileHash: draft.sheet.fileHash } : {}),
        ...(serverRef.current ? { draftId: serverRef.current.id } : {}),
      })
      dropDraft(draft.kind)
      // Saved: the server closed its draft.
      setServerDraft(null)
      setSaved({ ...res.data, message: res.message, value: built.value, customer: customerName })
      setStep('saved')
      // Stickers made as it came in: here they are to print.
      if (res.data.stickers > 0) setPrinting(true)
      window.scrollTo({ top: 0 })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the opening stock.')
    } finally {
      setBusy(false)
    }
  }

  /** A raw-material count in progress, carried on from where it was left (by anyone). */
  const continueDraft = async (id: string) => {
    setError(null)
    try {
      const r = await api.get<{ data: { id: string; version: number; data: Draft } }>(`/inventory/opening-stock/drafts/${id}`)
      setDraft({ ...fresh('RM'), ...r.data.data, kind: 'RM' })
      setServerDraft({ id: r.data.id, version: r.data.version })
      setOpenDrafts(null)
      setDraftStopped(false)
      setKeptAt(Date.now())
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open the draft.')
    }
  }

  const startAgain = () => {
    if (!kind) return
    // Thrown away: its draft on the server too (a saved one is closed already).
    if (kind === 'RM' && serverRef.current) void api.delete(`/inventory/opening-stock/drafts/${serverRef.current.id}`).catch(() => {})
    setServerDraft(null)
    setDraftStopped(false)
    dropDraft(kind)
    setDraft(fresh(kind))
    setRestored(false)
    setStep('enter')
    setPlan(null)
    setProblems(new Map())
    setSaved(null)
    setThrowing(false)
    setPrinting(false)
    setError(null)
  }

  const k = kindOf(kind)
  const stepIndex = !kind ? 0 : step === 'enter' ? 1 : step === 'review' ? 2 : 3
  // Whose stock the entry is: a customer's name, or null for our own.
  const customerName = (draft?.kind !== 'FA' && draft?.customerId && options?.customers?.find((c) => c.id === draft.customerId)?.name) || null
  const statusLabel = STATUSES.find((s) => s.value === draft?.status)?.label ?? draft?.status ?? ''
  const bad = (plan ?? []).filter((r) => r.problems.length).length

  return (
    <div className="space-y-5">
      <PageHead
        title={`Add Opening Stock${k ? ` — ${k.label}` : ''}`}
        subtitle={kind === 'RM' && stepIndex === 1 ? 'Kept on the server as you type: anyone who may enter opening stock can carry it on.' : STEP_LINE[stepIndex]}
        steps={STEPS}
        current={stepIndex}
      />

      {!mayAdd && <Banner tone="warn">Adding opening stock needs Inventory → create. Ask an administrator for it.</Banner>}
      {error && <Banner tone="bad">{error}</Banner>}

      {/* 1. What is being entered. */}
      {!kind && (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {KINDS.map((t) => {
              const waiting = typeof window !== 'undefined' ? readDraft(t.key) : null
              return (
                <ChoiceCard
                  key={t.key}
                  icon={t.icon}
                  label={t.label}
                  short={t.short}
                  text={t.text}
                  cta={`Enter ${t.label}`}
                  ariaLabel={`Enter ${t.label}`}
                  onClick={() => router.push(`/inventory/opening-stock/new?type=${t.key}`)}
                >
                  <ol className="flex flex-wrap items-center gap-1 text-[11px]" aria-label="What you choose, in order">
                    {t.steps.map((s, i) => (
                      <li key={s} className="flex items-center gap-1">
                        <span className="border-border text-foreground rounded-md border px-1.5 py-0.5">{s}</span>
                        {i < t.steps.length - 1 && <ArrowRight size={11} className="text-muted-foreground" />}
                      </li>
                    ))}
                  </ol>
                  {waiting && <span className="badge-warning w-fit">An unsaved entry is waiting</span>}
                </ChoiceCard>
              )
            })}
          </div>
          <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
            <FileSpreadsheet size={14} /> A lot to enter?{' '}
            <Link href="/inventory/opening-stock/import" className="text-primary font-medium hover:underline">
              Import it from Excel instead
            </Link>
          </p>
        </div>
      )}

      {kind && draft && !options && (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 size={15} className="animate-spin" /> Loading the styles and items…
        </p>
      )}

      {/* 2. Enter, and 3. review. */}
      {kind && draft && options && step !== 'saved' && (
        <>
          {restored && step === 'enter' && (draft.garments.length > 0 || draft.materials.length > 0) && (
            <Banner
              tone="info"
              action={
                <button type="button" className="text-primary text-sm font-semibold hover:underline" onClick={startAgain}>
                  Start fresh instead
                </button>
              }
            >
              Your unsaved {k?.label.toLowerCase()} entry is back, as you left it.
            </Banner>
          )}

          {kind === 'RM' && step === 'enter' && !serverDraft && (openDrafts?.length ?? 0) > 0 && (
            <Banner tone="info">
              <span className="block space-y-1.5" data-open-drafts>
                {openDrafts!.map((d) => (
                  <span key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      A count is in progress: <b className="text-foreground">{d.entered} of {d.rows}</b> entered, last changed{d.by ? ` by ${d.by}` : ''} at{' '}
                      {new Date(d.updatedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.
                    </span>
                    <button type="button" className="text-primary text-sm font-semibold hover:underline" onClick={() => void continueDraft(d.id)}>
                      Carry it on
                    </button>
                  </span>
                ))}
                <span className="text-muted-foreground block text-xs">Or start a new count below.</span>
              </span>
            </Banner>
          )}

          {step === 'enter' && (kind === 'SFG' || kind === 'FG') && (
            <Readiness kind={kind} other={{ href: `/inventory/opening-stock/import?type=${kind}`, label: 'A lot to enter? Import it from Excel instead →' }} />
          )}

          {step === 'review' && plan && (
            <ReviewPanel
              kind={kind}
              plan={plan}
              lines={built.lines}
              bad={bad}
              problems={problems}
              value={built.value}
              pieces={built.pieces}
              customer={customerName}
              zeros={built.zeros.length}
              date={draft.date}
              status={statusLabel}
              notes={draft.notes}
            />
          )}

          {/* min-w-0: a fieldset is as wide as its widest table by default; this one keeps to the page, and a wide card scrolls inside.
              Review shows the preview document above instead — not this same form again, disabled. */}
          {step === 'enter' && (
          <fieldset disabled={busy} className="po-form min-w-0 space-y-3">
            {/* Where and when, for the whole entry: a section as the New Item form draws one (2 Dec 2026). */}
            <Section icon={ClipboardList} title="Stock details" actions={<span className="text-muted-foreground text-xs">For every line below</span>}>
              <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
                <FormField label="Opening date" required>
                  <input type="date" className="form-input" value={draft.date} max={todayInIndia()} onChange={(e) => set({ date: e.target.value })} aria-label="Opening date" />
                </FormField>
                {kind !== 'SFG' && (
                  <FormField label={kind === 'FG' ? 'Finished goods store' : kind === 'FA' ? 'Location' : 'Store'} required>
                    <SmartSelect className="form-input w-full" value={draft.storeId} onChange={(e) => set({ storeId: e.target.value })} aria-label={kind === 'FA' ? 'Location' : 'Store'}>
                      <option value="">{kind === 'FA' ? 'A store or a department…' : 'Pick the store…'}</option>
                      {options.stores.map((s) => (
                        <option key={s.id} value={s.id} data-sub={kind === 'FA' ? 'Store' : undefined}>
                          {s.name}
                        </option>
                      ))}
                      {kind === 'FA' &&
                        (options.departments ?? []).map((d) => (
                          <option key={d.id} value={`dept:${d.id}`} data-sub="Department: installed there">
                            {d.name}
                          </option>
                        ))}
                    </SmartSelect>
                  </FormField>
                )}
                <FormField label="Stock status">
                  <SmartSelect className="form-input w-full" value={draft.status} onChange={(e) => set({ status: e.target.value })} aria-label="Stock status">
                    {STATUSES.filter((s) => (kind !== 'RM' && kind !== 'FA') || s.value !== 'B-Grade').map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </SmartSelect>
                </FormField>
                {kind !== 'FA' && (
                  <FormField label="Customer">
                    <SmartSelect
                      className="form-input w-full"
                      value={draft.customerId ?? ''}
                      onChange={(e) => set({ customerId: e.target.value })}
                      aria-label="Customer"
                      title="Empty: our own stock. A customer: their material kept in our store, at nought and never valued"
                    >
                      <option value="">Our own stock</option>
                      {(options.customers ?? []).map((c) => (
                        <option key={c.id} value={c.id} data-sub={`${c.code} · their material, not valued`}>
                          {c.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </FormField>
                )}
                {kind === 'FG' && (
                  <FormField label="Order No.">
                    <input className="form-input" value={draft.orderNo} onChange={(e) => set({ orderNo: e.target.value })} placeholder="Optional" aria-label="Order No." />
                  </FormField>
                )}
                {/* Remarks fills the rest of its row: the whole of one, after four boxes. */}
                <FormField label="Remarks" className={REMARKS_SPAN[kind]}>
                  <input className="form-input" value={draft.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Optional: who counted it" aria-label="Remarks" />
                </FormField>
              </div>
              {customerName && (
                <p className="form-help">
                  <span className="text-foreground font-medium">{customerName}&rsquo;s material</span>, kept in our store: it comes in at nought, is never valued and stays apart from our own stock. No rate is asked.
                </p>
              )}
            </Section>

            {(() => {
              const shared = {
                options,
                problems,
                mayMakeItems: can('masters', 'create'),
                maySetSizeRun: can('masters', 'edit'),
                mayAddUnits: can('masters', 'edit'),
                // Giving a one-colour item its colours makes items: Masters → edit, and create.
                mayMakeVariants: can('masters', 'edit') && can('masters', 'create'),
                noRates: Boolean(customerName),
                onReload: loadOptions,
                onColourMade: (styleId: string, colour: string, item: { id: string; code: string; name?: string }) =>
                  setOptions(
                    (o) =>
                      o && {
                        ...o,
                        styles: o.styles.map((s) =>
                          s.id === styleId
                            ? {
                                ...s,
                                colours: s.colours.map((c) => (c.colour === colour ? { ...c, item } : c)),
                                // And it is one of the style's items now, to pick by code or name.
                                items: (s.items ?? []).some((i) => i.id === item.id)
                                  ? s.items
                                  : [...(s.items ?? []), { id: item.id, code: item.code, name: item.name ?? '', description: null, colour }],
                              }
                            : s,
                        ),
                      },
                  ),
              }
              if (kind === 'FG') return <FinishedGoods {...shared} garments={draft.garments} onChange={(garments) => set({ garments })} />
              if (kind === 'SFG') return <SemiFinished {...shared} garments={draft.garments} onChange={(garments) => set({ garments })} />
              if (kind === 'RM')
                return <CountSheet sheet={draft.sheet ?? emptySheet()} onChange={(sheet) => set({ sheet })} storeId={draft.storeId} noRates={Boolean(customerName)} problems={problems} date={draft.date} />
              return <RawMaterials {...shared} asset={kind === 'FA'} materials={draft.materials} onChange={(materials) => set({ materials })} />
            })()}
          </fieldset>
          )}

          {/* The actions, always in reach. */}
          <div className="border-border bg-card/95 sticky bottom-0 z-30 -mx-4 border-t px-4 py-3 backdrop-blur">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Whether the entry is kept, and what it comes to so far. */}
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                  <span className={cn('h-2 w-2 rounded-full', keptAt ? 'bg-emerald-500' : 'bg-muted-foreground/40')} aria-hidden />
                  {keptAt
                    ? `Draft kept ${kind === 'RM' ? 'on the server' : 'on this computer'} · ${new Date(keptAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`
                    : built.lines.length || built.zeros.length || (kind === 'RM' && (draft.sheet?.rows.length ?? 0) > 0)
                      ? 'Draft not kept yet'
                      : 'Nothing entered yet'}
                </p>
                {kind === 'RM' && (draft.sheet?.rows.length ?? 0) > 0 && (
                  <dl className="flex items-center gap-5 text-sm" aria-label="Entry summary">
                    <Stat label="Entered" value={`${built.entered} of ${built.total}`} />
                    <Stat label="Lines" value={String(built.lines.length + built.zeros.length)} />
                    <Stat label="Stock value" value={customerName ? 'Not valued' : money(built.value)} />
                  </dl>
                )}
                {kind !== 'RM' && built.lines.length > 0 && (
                  <dl className="flex items-center gap-5 text-sm" aria-label="Entry summary">
                    <Stat
                      label={kind === 'FA' ? 'Assets' : 'Styles'}
                      // A parent's grid of variants is one material.
                      value={String(kind === 'FA' ? new Set(draft.materials.map((m) => m.group ?? m.key)).size : draft.garments.length)}
                    />
                    <Stat label="Lines" value={String(built.lines.length)} />
                    <Stat label="Pieces" value={num(built.pieces)} />
                    <Stat label="Stock value" value={customerName ? 'Not valued' : money(built.value)} />
                  </dl>
                )}
              </div>
              <div className="flex items-center gap-2">
                {step === 'enter' ? (
                  <>
                    {throwing ? (
                      <span className="flex items-center gap-2 text-sm">
                        Throw this entry away?
                        <button type="button" className="btn-secondary h-9 text-sm" onClick={startAgain}>
                          Yes, throw away
                        </button>
                        <button type="button" className="btn-ghost h-9 text-sm" onClick={() => setThrowing(false)}>
                          Keep it
                        </button>
                      </span>
                    ) : (
                      <>
                        {(built.lines.length > 0 || (kind === 'RM' && (draft.sheet?.rows.length ?? 0) > 0)) && (
                          <button type="button" className="btn-ghost text-muted-foreground h-9 text-sm" onClick={() => setThrowing(true)}>
                            Throw away
                          </button>
                        )}
                        <button type="button" className="btn-secondary h-9 text-sm" onClick={() => router.push('/inventory/opening-stock/new')} title="Back to what you are entering; this entry is kept">
                          <ArrowLeft size={15} /> Back
                        </button>
                      </>
                    )}
                    <button type="button" className="btn-primary h-9" disabled={busy || !mayAdd} onClick={() => void review()} data-hotkey="save">
                      {busy ? <Loader2 size={15} className="animate-spin" /> : null} Review stock <ArrowRight size={15} />
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="btn-secondary h-9" disabled={busy} onClick={() => setStep('enter')}>
                      <ArrowLeft size={15} /> {bad ? 'Back to put them right' : 'Back to the entry'}
                    </button>
                    <button type="button" className="btn-primary h-9" disabled={busy || bad > 0} onClick={() => void confirm()} data-hotkey="save">
                      {busy ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Confirm and save
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* 4. Saved. */}
      {kind && step === 'saved' && saved && (
        <DoneCard
          title={
            <>
              {saved.again ? 'Already saved' : 'Saved'} as <span className="font-mono text-teal-400">{saved.number}</span>
            </>
          }
          message={
            <>
              {saved.message}{' '}
              <span className="text-foreground">
                {saved.lines} {saved.lines === 1 ? 'line' : 'lines'} of {k?.label.toLowerCase()} ·{' '}
                {saved.customer ? `${saved.customer}'s material, at nought` : money(saved.value)} —{' '}
                {saved.bundles?.length ? 'on the production floor now, as bundles at their stages' : 'in stock now, by item, size and place'}
                {saved.customer ? ', kept apart from our own stock' : ''}.
                {(saved.kept ?? 0) > 0 && ` ${saved.kept} ${saved.kept === 1 ? 'package keeps its' : 'packages keep their'} own barcode: nothing to print for ${saved.kept === 1 ? 'it' : 'them'}.`}
              </span>
            </>
          }
          stats={
            <Stats label="Saved">
              <StatTile label="Lines" value={num(saved.lines)} />
              {saved.customer ? (
                <StatTile label="Customer" value={<span className="text-base">{saved.customer}</span>} />
              ) : (
                // Pieces on the floor carry no stock value until packed (spec §8): their value is the lines' alone.
                <StatTile label={saved.bundles?.length ? 'Value on the lines' : 'Stock value'} value={money(saved.value)} />
              )}
              {saved.bundles?.length ? <StatTile label="Bundles on the floor" value={num(saved.bundles.length)} /> : <StatTile label="Stickers to print" value={num(saved.stickers)} />}
              <StatTile label="Kind" value={<span className="text-base">{k?.label}</span>} />
            </Stats>
          }
          actions={
            <>
              <button type="button" className="btn-primary" onClick={startAgain}>
                <RotateCcw size={15} /> Enter more {k?.label}
              </button>
              <Link href={`/inventory/opening-stock?entry=${saved.id}`} className="btn-secondary">
                See these lines
              </Link>
              {saved.stickers > 0 && (
                <button type="button" className="btn-secondary" onClick={() => setPrinting(true)}>
                  <Printer size={15} /> Print {saved.stickers} {saved.stickers === 1 ? 'sticker' : 'stickers'}
                </button>
              )}
              <Link href="/inventory/opening-stock/new" className="btn-ghost">
                Enter another kind
              </Link>
            </>
          }
        >
          <FloorPlaced done={saved} />
          {printing && <StickersReady source={{ type: 'OPENING', id: saved.id }} onClose={() => setPrinting(false)} />}
        </DoneCard>
      )}
    </div>
  )
}

/** The check's answer: every line right and what goes in, or what to put right first. */
function ReviewPanel({
  kind,
  plan,
  lines,
  bad,
  problems,
  value,
  pieces,
  customer = null,
  zeros = 0,
  date,
  status,
  notes,
}: {
  kind: Kind
  plan: PlanRow[]
  lines: EntryLine[]
  bad: number
  problems: Map<string, string[]>
  value: number
  pieces: number
  /** The customer whose material the entry is; null for our own stock. */
  customer?: string | null
  /** Stock codes counted as nought (none found): kept on the entry, no stock. */
  zeros?: number
  /** The entry's own date, status and remarks: shown once, as a document's would be, not re-asked here. */
  date: string
  status: string
  notes: string
}) {
  if (bad) {
    return (
      <section className="glass-card overflow-hidden border-red-500/40" aria-label="Review">
        <div className="flex items-start gap-3 border-b border-red-500/30 bg-red-500/10 px-5 py-3.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-red-500/15 text-red-400">
            <AlertCircle size={18} />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-red-400">
              {bad} {bad === 1 ? 'line' : 'lines'} of {plan.length} {bad === 1 ? 'needs' : 'need'} putting right. Nothing is saved until every line is right.
            </h2>
            <p className="text-muted-foreground mt-0.5 text-xs">Go back to the entry: each line in trouble is marked in red there.</p>
          </div>
        </div>
        <ul className="space-y-1 px-5 py-4 text-xs text-red-400">
          {[...problems.values()].flat().map((p) => (
            <li key={p} className="border-l-2 border-red-500/60 pl-2.5">
              {p}
            </li>
          ))}
        </ul>
      </section>
    )
  }
  const garments = kind !== 'RM' && kind !== 'FA'
  const stickers = plan.reduce((t, r) => t + (r.stickers ?? 0), 0)
  // Garments at a process go onto the Production Floor, on a production order (spec §5): each says where.
  const onFloor = plan.filter((r) => r.goesTo).length
  const places = [...new Set(plan.filter((r) => !r.goesTo).map((r) => r.location))]
  return (
    <Panel
      icon={CheckCircle2}
      title={
        <span className="text-emerald-500">
          All {plan.length + zeros} {plan.length + zeros === 1 ? 'line is' : 'lines are'} right. Check them, then confirm.
        </span>
      }
      description={
        <>
          {onFloor > 0 && `${onFloor} ${onFloor === 1 ? 'line goes' : 'lines go'} onto the production floor, as Goes to says${places.length ? '; ' : ''}`}
          {places.map((l, i) => (
            <span key={l}>
              {i > 0 && ', '}into {l}
              {plan.some((r) => r.location === l && r.newFloor) ? ' (made on save)' : ''}
            </span>
          ))}
          {!garments && stickers > 0 && ` · ${stickers} stickers to print`}
          {zeros > 0 && ` · ${zeros} counted as nought (none found): kept on the entry, no stock`}
          {plan.some((r) => r.valuationPending) && ` · ${plan.filter((r) => r.valuationPending).length} without a rate: valuation pending, set later in Opening Stock`}
          {customer && (
            <>
              {' · '}
              <span className="text-foreground font-medium">Customer: {customer}</span> — their material, at nought, kept apart from our stock
            </>
          )}
        </>
      }
      label="Review"
      bodyClassName="space-y-4"
    >
      <dl className="border-border bg-secondary/40 flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border px-4 py-2.5 text-xs" aria-label="Entry details">
        <Stat label="Date" value={new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} />
        <Stat label="Status" value={status} />
        {notes && <Stat label="Remarks" value={notes} />}
      </dl>
      <Stats label="Review figures">
        <StatTile label="Lines" value={num(plan.length + zeros)} tone="good" />
        <StatTile label={garments ? 'Pieces' : 'Places'} value={garments ? num(pieces) : num(places.length)} />
        {customer ? <StatTile label="Customer" value={<span className="text-base">{customer}</span>} /> : <StatTile label="Stock value" value={money(value)} />}
        <StatTile label="Stickers to print" value={garments ? '—' : num(stickers)} />
      </Stats>
      <div className="border-border max-h-80 overflow-auto rounded-lg border">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-muted-foreground text-left text-[10px] font-semibold uppercase tracking-wide">
              {garments ? (
                <>
                  <th className="px-3 py-2">Style</th>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2">Colour</th>
                  <th className="px-3 py-2">Size</th>
                  {kind === 'SFG' && <th className="px-3 py-2">Process</th>}
                  {onFloor > 0 && <th className="px-3 py-2">Goes to</th>}
                </>
              ) : (
                <>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2">Supplier lot</th>
                  <th className="px-3 py-2">Bundle</th>
                </>
              )}
              <th className="px-3 py-2">Location</th>
              <th className="px-3 py-2 text-right">Qty</th>
              {!customer && <th className="px-3 py-2 text-right">Rate</th>}
              {!customer && <th className="px-3 py-2 text-right">Value</th>}
              {!garments && <th className="px-3 py-2">Stickers</th>}
            </tr>
          </thead>
          <tbody>
            {plan.map((r) => {
              const l = lines[r.row - 1] ?? {}
              return (
                <tr key={r.row} className="border-border border-b last:border-b-0">
                  {garments ? (
                    <>
                      <td className="px-3 py-1.5">{String(l.style ?? '')}</td>
                      <td className="px-3 py-1.5">
                        <span className="font-mono text-teal-400">{r.item?.code}</span> {r.item?.name}
                      </td>
                      <td className="px-3 py-1.5">{String(l.colour ?? '')}</td>
                      <td className="text-foreground px-3 py-1.5 font-semibold">{r.size}</td>
                      {kind === 'SFG' && <td className="px-3 py-1.5">{r.process}</td>}
                      {onFloor > 0 && <td className={cn('px-3 py-1.5', !r.goesTo && 'text-muted-foreground')}>{r.goesTo ?? '—'}</td>}
                    </>
                  ) : (
                    <>
                      <td className="px-3 py-1.5">
                        <span className="font-mono text-teal-400">{r.item?.code}</span> {r.item?.name}
                      </td>
                      <td className="px-3 py-1.5">{String(l.lot || '—')}</td>
                      <td className="px-3 py-1.5">{String(l.bundle || '—')}</td>
                    </>
                  )}
                  <td className="px-3 py-1.5">{r.location}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {num(r.qty ?? 0)} {r.unit}
                    {r.entered && <div className="text-muted-foreground text-[10px]">entered as {r.entered}</div>}
                  </td>
                  {!customer && (
                    <td className="px-3 py-1.5 text-right tabular-nums">
                      {money(r.rate ?? 0)}
                      {r.valuationPending && <div className="text-[10px] font-semibold text-amber-600">Valuation pending</div>}
                    </td>
                  )}
                  {!customer && <td className="text-foreground px-3 py-1.5 text-right font-semibold tabular-nums">{money(r.value ?? 0)}</td>}
                  {!garments && <td className="text-muted-foreground px-3 py-1.5">{r.packing ?? '—'}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  )
}

/** One figure of the summary in the bar at the bottom. */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="leading-tight">
      <dt className="text-muted-foreground text-[10px] font-semibold uppercase tracking-wide">{label}</dt>
      <dd className="text-foreground font-semibold tabular-nums">{value}</dd>
    </div>
  )
}
