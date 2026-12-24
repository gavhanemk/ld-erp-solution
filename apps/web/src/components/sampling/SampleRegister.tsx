'use client'
import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  FlaskConical,
  Plus,
  RefreshCw,
  Download,
  ArrowRight,
  Search,
  Building2,
  FileText,
  UserCheck,
  Eye,
  Pencil,
  Printer,
  Ban,
  Trash2,
  Paperclip,
  UploadCloud,
} from 'lucide-react'
import { api, apiErrorMessage, can, type Paginated } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { Section } from '@/components/purchase/Section'
import { DeleteOrderDialog, type DeleteChoice } from '@/components/purchase/DeleteOrderDialog'
import { Field } from './SampleSpecEditor'
import { FORM_GRID_3 } from './spec/parts'
import { SampleForChoice, SampleRequestEditor, TechPackFields } from './SampleRequestEditor'
import { ColumnsButton } from '@/components/tables/ColumnsButton'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import {
  brandsFor,
  IN_HOUSE_LABEL,
  isLate,
  keptBrand,
  partyFields,
  partyProblem,
  REGISTER_COLUMNS,
  REGISTER_HIDDEN_BY_DEFAULT,
  registerNextAction,
  registerParams,
  registerSearch,
  sampleHref,
  stateBadge,
  STYLE_NOT_MADE,
  type SampleFor,
} from './samplingFlow'
import type { SampleRequest, Lookups } from './types'
import { sampleLookups } from './sampleLookups'
import { attachSampleFile, markReadOnOpen } from './sampleUpload'
import { readableFile } from './techPack/TechPackReadWindow'
import { SAMPLE_STATE_LABEL, STYLE_STAGE_LABEL } from '@ld-erp/shared'

/** The register's views, by the names the API takes: one per Sample Requests tab. */
export type RegisterView = 'Requests' | 'Sampling floor' | 'Reviews' | 'Handover'

const VIEW_TEXT: Record<RegisterView, { title: string; subtitle: string; empty: string }> = {
  Requests: {
    title: 'Sample Requests',
    subtitle: 'Every sample request, from the buyer’s brief to production handover.',
    empty: 'Create a request to capture the buyer brief and prepare your first sample.',
  },
  'Sampling floor': {
    title: 'In Progress',
    subtitle: 'Released rounds being made, or to inspect again after a failed QC.',
    empty: 'Requests appear here once a round is released for making.',
  },
  Reviews: {
    title: 'With Buyer',
    subtitle: 'Rounds ready to send to the buyer, or sent and awaiting their word.',
    empty: 'Requests appear here once a round has passed QC.',
  },
  Handover: {
    title: 'Approved',
    subtitle: 'Rounds the buyer approved, handed over to production or not yet.',
    empty: 'Requests appear here once the buyer approves a round.',
  },
}

/** Where "Requests" on a sample goes back to: the list it was opened from (backTarget). */
export const SAMPLE_RETURN_KEY = 'sampling:return'

/** The Columns button offers what can be turned off; the choice is kept in this browser. */
const REGISTER_TOGGLEABLE = REGISTER_COLUMNS.filter((c) => !c.locked)
const REGISTER_DEFAULT_COLS = REGISTER_TOGGLEABLE.map((c) => c.key).filter(
  (k) => !REGISTER_HIDDEN_BY_DEFAULT.includes(k)
)
const REGISTER_COLUMNS_STORAGE_KEY = 'sample-register-columns-v1'
/** Status and the row's actions are pinned at the right edge, as on Purchase Orders. */
const ACTIONS_WIDTH = 112
const PINNED = 'border-border sticky z-10 border-l'
/** How each column's cells sit: dates and figures on one line, numbers to the right. */
const CELL: Record<string, string> = {
  number: 'whitespace-nowrap',
  title: 'w-full max-w-0 min-w-[8rem]',
  buyer: 'whitespace-nowrap',
  brand: 'whitespace-nowrap',
  buyerRef: 'whitespace-nowrap',
  buyerStyleRef: 'whitespace-nowrap',
  style: 'whitespace-nowrap',
  season: 'whitespace-nowrap',
  garment: 'whitespace-nowrap',
  owner: 'whitespace-nowrap',
  createdAt: 'whitespace-nowrap tabular-nums',
  requiredAt: 'whitespace-nowrap tabular-nums',
  round: 'whitespace-nowrap text-right tabular-nums',
}

/**
 * The sample register, one tab of Sample Requests (11 Dec 2026): All, or one
 * stage of it. Each row opens its sample at the sample's own address.
 */
export function SampleRegister({ view }: { view: RegisterView }) {
  return (
    <Suspense fallback={null}>
      <Register view={view} />
    </Suspense>
  )
}

function Register({ view }: { view: RegisterView }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  // The search, page and switch live in the address, so Back from a sample
  // finds the list as it was left.
  const [initial] = useState(() => registerParams(params.toString()))
  const [data, setData] = useState<Paginated<SampleRequest> | null>(null),
    [lookups, setLookups] = useState<Lookups | null>(() => sampleLookups.held())
  const [q, setQ] = useState(initial.q),
    [search, setSearch] = useState(initial.q),
    [page, setPage] = useState(initial.page),
    // All only: cancelled requests shown unless switched off.
    [showCancelled, setShowCancelled] = useState(initial.showCancelled),
    // All only: late, or due this week, as the dashboard's figures open it.
    [due, setDue] = useState(view === 'Requests' ? initial.due : ''),
    [creating, setCreating] = useState(false)
  const here = (() => {
    const qs = registerSearch({ q: search, page, showCancelled: view === 'Requests' ? showCancelled : true, due })
    return qs ? `${pathname}?${qs}` : pathname
  })()
  const current = params.toString() ? `${pathname}?${params.toString()}` : pathname
  useEffect(() => {
    if (here !== current) router.replace(here, { scroll: false })
  }, [here, current, router])
  // Which optional columns are on, as this browser last left them. Read after
  // the first paint, so the server's render and the browser's agree.
  const [visibleCols, setVisibleCols] = useState<Set<string>>(new Set(REGISTER_DEFAULT_COLS))
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(REGISTER_COLUMNS_STORAGE_KEY)
      if (!saved) return
      const known = new Set(REGISTER_TOGGLEABLE.map((c) => c.key))
      setVisibleCols(new Set((JSON.parse(saved) as string[]).filter((k) => known.has(k))))
    } catch {
      // A corrupt or blocked store keeps the default columns.
    }
  }, [])
  const toggleColumn = (key: string) =>
    setVisibleCols((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      try {
        window.localStorage.setItem(REGISTER_COLUMNS_STORAGE_KEY, JSON.stringify([...next]))
      } catch {
        // The choice still holds for the rest of this visit.
      }
      return next
    })
  const resetColumns = () => {
    setVisibleCols(new Set(REGISTER_DEFAULT_COLS))
    try {
      window.localStorage.removeItem(REGISTER_COLUMNS_STORAGE_KEY)
    } catch {
      // Same as above.
    }
  }
  /** Remembered as the sample is opened, for its "Requests" button to come back to. */
  const rememberReturn = () => {
    try {
      sessionStorage.setItem(SAMPLE_RETURN_KEY, here)
    } catch {
      // Private windows may refuse storage: Back then goes to Sample Requests.
    }
  }
  const [error, setError] = useState(''),
    [loading, setLoading] = useState(false)
  // A row's actions, done from the register: what was done says so here.
  const [message, setMessage] = useState(''),
    [editing, setEditing] = useState<SampleRequest | null>(null),
    [cancelling, setCancelling] = useState<SampleRequest | null>(null),
    [deleting, setDeleting] = useState<SampleRequest | null>(null),
    [busy, setBusy] = useState(false),
    [windowError, setWindowError] = useState('')
  const hideCancelled = view === 'Requests' && !showCancelled
  const query = `view=${encodeURIComponent(view)}&q=${encodeURIComponent(search)}${hideCancelled ? '&cancelled=hide' : ''}${due ? `&due=${due}` : ''}`
  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setData(await api.get<Paginated<SampleRequest>>(`/sampling?page=${page}&limit=25&${query}`))
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load Sampling.'))
    } finally {
      setLoading(false)
    }
  }, [page, query])
  useEffect(() => {
    void load()
  }, [load])
  // For the New sample request and Edit details windows; the same lists a sample opens with.
  useEffect(() => {
    sampleLookups
      .get()
      .then(setLookups)
      .catch((e) => setError(apiErrorMessage(e)))
  }, [])
  const open = (r: SampleRequest, at?: Parameters<typeof sampleHref>[1]) => {
    rememberReturn()
    router.push(sampleHref(r.number, at))
  }
  /** The request whole, as the editor needs it: the register carries only its latest round. */
  const editDetails = async (id: string) => {
    try {
      setError('')
      setMessage('')
      setWindowError('')
      setEditing((await api.get<{ data: SampleRequest }>(`/sampling/${id}`)).data)
    } catch (e) {
      setError(apiErrorMessage(e))
    }
  }
  /** One of the request's own actions, from its row: the latest round, at the version listed. */
  const actOn = async (r: SampleRequest, action: string, data: unknown) =>
    (
      await api.post<{ data: SampleRequest }>(`/sampling/${r.id}/actions`, {
        version: r.version,
        roundId: r.rounds[0]?.id,
        action,
        data,
      })
    ).data
  const remove = async (r: SampleRequest, choice: DeleteChoice) => {
    setDeleting(null)
    setError('')
    setMessage('')
    try {
      const res = await api.delete<{ message?: string }>(
        `/sampling/${r.id}${choice === 'permanent' ? '?permanent=1' : ''}`
      )
      setMessage(res.message ?? `${r.number} deleted.`)
      void load()
    } catch (e) {
      setError(apiErrorMessage(e))
    }
  }
  const rowActions = (r: SampleRequest): RowAction[] => {
    const handedOver = !!r.rounds[0]?.handover
    const items: RowAction[] = [
      { key: 'open', label: 'Open sample', icon: <Eye size={15} />, onClick: () => open(r) },
    ]
    if (can('sampling', 'edit') && !r.cancelledAt)
      items.push(
        handedOver
          ? {
              key: 'edit',
              label: 'Edit details',
              icon: <Pencil size={15} />,
              disabled: true,
              hint: 'Handed over to production: its details are frozen.',
            }
          : { key: 'edit', label: 'Edit details', icon: <Pencil size={15} />, onClick: () => void editDetails(r.id) }
      )
    items.push({
      key: 'print',
      label: 'Print record',
      icon: <Printer size={15} />,
      href: `/print/sample/${r.id}`,
      newTab: true,
    })
    if (can('sampling', 'approve') && !r.cancelledAt)
      items.push(
        handedOver
          ? {
              key: 'cancel',
              label: 'Cancel request',
              icon: <Ban size={15} />,
              disabled: true,
              hint: 'It has a production handover, so it cannot be cancelled.',
            }
          : {
              key: 'cancel',
              label: 'Cancel request',
              icon: <Ban size={15} />,
              danger: true,
              onClick: () => {
                setWindowError('')
                setCancelling(r)
              },
            }
      )
    if (can('sampling', 'approve'))
      items.push(
        r.deleteBlock
          ? { key: 'delete', label: 'Delete', icon: <Trash2 size={15} />, disabled: true, hint: r.deleteBlock }
          : { key: 'delete', label: 'Delete', icon: <Trash2 size={15} />, danger: true, onClick: () => setDeleting(r) }
      )
    return items
  }
  const exportCsv = async () => {
    setError('')
    try {
      const rows: SampleRequest[] = []
      let p = 1,
        totalPages = 1
      do {
        const r = await api.get<Paginated<SampleRequest>>(
          `/sampling?page=${p}&limit=100&export=true&${query}`
        )
        rows.push(...r.data)
        totalPages = r.pagination.pages
        p++
      } while (p <= totalPages)
      const cell = (v: unknown) =>
        `"${String(v ?? '')
          .replace(/^[=+@-]/, "'$&")
          .replaceAll('"', '""')}"`
      const csv = [
        [
          'Request',
          'Title',
          'Buyer',
          'Brand',
          'Buyer style ref',
          'Style No',
          'Owner',
          'Required',
          'Round',
          'State',
          'Handover',
        ],
        ...rows.map((r) => [
          r.number,
          r.title,
          r.customer?.name ?? 'Internal',
          r.brand.name,
          r.buyerStyleRef ?? '',
          r.style ? `${r.style.code} ${r.style.name}` : '',
          r.owner,
          r.requiredAt ?? '',
          r.rounds[0]?.revision,
          r.cancelledAt ? 'Cancelled' : SAMPLE_STATE_LABEL[r.rounds[0]?.state],
          r.rounds[0]?.handover?.acceptedAt ? 'Accepted' : r.rounds[0]?.handover ? 'Prepared' : '',
        ]),
      ]
        .map((r) => r.map(cell).join(','))
        .join('\r\n')
      const url = URL.createObjectURL(
          new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' })
        ),
        a = document.createElement('a')
      a.href = url
      a.download = 'sampling-register.csv'
      a.click()
      URL.revokeObjectURL(url)
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not export the register.'))
    }
  }
  const rows = data?.data ?? []
  const text = VIEW_TEXT[view]
  const shownCols = REGISTER_COLUMNS.filter((c) => c.locked || visibleCols.has(c.key))
  /** One field of a row, in its own column. */
  const cellOf = (key: string, r: SampleRequest, late: boolean): React.ReactNode => {
    const none = <span className="text-muted-foreground">—</span>
    switch (key) {
      case 'number':
        return (
          <Link
            href={sampleHref(r.number)}
            onClick={rememberReturn}
            className="teal-ink font-mono text-[12.5px] font-semibold hover:underline"
          >
            {r.number}
          </Link>
        )
      case 'title':
        // Takes the width the others leave, cut to fit (whole on hover), as Items does on Purchase Orders.
        return (
          <span className="block truncate" title={r.title}>
            {r.title}
          </span>
        )
      case 'buyer':
        return r.customer?.name ?? <span className="text-muted-foreground">{IN_HOUSE_LABEL}</span>
      case 'brand':
        return r.brand.name
      case 'buyerRef':
        return r.buyerRef || none
      case 'buyerStyleRef':
        return r.buyerStyleRef || none
      case 'style':
        return r.style ? (
          <span className="inline-flex items-center gap-1.5" title={r.style.name}>
            <span className="font-mono text-[12.5px]">{r.style.code}</span>
            {r.style.stage === 'DEVELOPMENT' && (
              <span className="badge-warning">{STYLE_STAGE_LABEL[r.style.stage]}</span>
            )}
          </span>
        ) : (
          // Made in the request's Style & colours part.
          <span className="text-muted-foreground text-xs">{STYLE_NOT_MADE}</span>
        )
      case 'season':
        return r.season || none
      case 'garment':
        return r.garmentCategory || none
      case 'owner':
        return r.owner
      case 'createdAt':
        return formatDate(r.createdAt)
      case 'requiredAt':
        return r.requiredAt ? (
          <span className={late ? 'warn-text font-medium' : undefined} title={late ? 'Past its required date' : undefined}>
            {formatDate(r.requiredAt)}
            {late ? ' · Late' : ''}
          </span>
        ) : (
          none
        )
      case 'round':
        return r.rounds[0]?.revision
      case 'next':
        return (
          <span className="text-muted-foreground block max-w-[18rem] truncate text-xs" title={nextAction(r)}>
            {nextAction(r)}
          </span>
        )
      case 'status':
        return (
          <span className={stateBadge(r.rounds[0]?.state, !!r.cancelledAt)}>
            {r.cancelledAt ? 'Cancelled' : SAMPLE_STATE_LABEL[r.rounds[0]?.state]}
          </span>
        )
      default:
        return null
    }
  }
  const nextAction = registerNextAction
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">{text.title}</h1>
          <p className="page-subtitle">{text.subtitle}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button className="btn-ghost" onClick={() => void load()} disabled={loading} aria-label="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
          <ColumnsButton
            columns={REGISTER_TOGGLEABLE}
            visible={visibleCols}
            onToggle={toggleColumn}
            onReset={resetColumns}
          />
          {can('sampling', 'export') && (
            <button className="btn-secondary" onClick={() => void exportCsv()}>
              <Download size={15} /> <span className="hidden sm:inline">Export CSV</span>
            </button>
          )}
          {can('sampling', 'create') && (
            <button
              className="btn-primary"
              data-hotkey="new"
              onClick={() => setCreating(true)}
              disabled={!lookups}
            >
              <Plus size={15} /> New sample request
            </button>
          )}
        </div>
      </div>
      {error && (
        <p className="warn-text" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="text-primary text-sm" role="status">
          {message}
        </p>
      )}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          setPage(1)
          setSearch(q)
        }}
      >
        <input
          className="form-input"
          style={{ flex: '1 1 260px', width: 'auto' }}
          aria-label="Search sample requests"
          placeholder="Search request, title, buyer reference, buyer style ref or style code…"
          data-hotkey="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="btn-secondary">
          <Search size={15} /> Search
        </button>
        {search && (
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setQ('')
              setSearch('')
              setPage(1)
            }}
          >
            Clear search
          </button>
        )}
        {view === 'Requests' && (
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <SmartSelect
              className="form-input h-9 w-auto"
              aria-label="Due"
              value={due}
              onChange={(e) => {
                setDue(e.target.value as typeof due)
                setPage(1)
              }}
            >
              <option value="">Any required date</option>
              <option value="late">Late</option>
              <option value="week">Due this week</option>
            </SmartSelect>
            <label className="text-muted-foreground inline-flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-primary h-4 w-4"
                checked={showCancelled}
                onChange={(e) => {
                  setShowCancelled(e.target.checked)
                  setPage(1)
                }}
              />
              Show cancelled
            </label>
          </div>
        )}
      </form>
      <div className="glass-card overflow-hidden p-0">
        {/* One field a column, as the purchase lists are (11 Dec 2026). Status
            and the row's actions stay at the right edge however far it scrolls. */}
        <ScrollableTable>
          <table className="data-table table-compact min-w-full">
            <thead>
              <tr className="bg-secondary">
                {shownCols.map((c) => (
                  <th
                    key={c.key}
                    className={`whitespace-nowrap ${c.key === 'round' ? 'text-right' : ''} ${
                      c.key === 'title' ? 'w-full min-w-[8rem]' : ''
                    } ${c.key === 'status' ? `${PINNED} bg-secondary` : ''}`}
                    style={c.key === 'status' ? { right: ACTIONS_WIDTH } : undefined}
                  >
                    {c.label}
                  </th>
                ))}
                <th className={`${PINNED} bg-secondary right-0`} style={{ width: ACTIONS_WIDTH }}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => {
                const late = isLate(r)
                return (
                  <tr key={r.id} data-row tabIndex={ri === 0 ? 0 : -1}>
                    {shownCols.map((c) => (
                      <td
                        key={c.key}
                        className={c.key === 'status' ? `${PINNED} bg-card whitespace-nowrap` : CELL[c.key]}
                        style={c.key === 'status' ? { right: ACTIONS_WIDTH } : undefined}
                      >
                        {cellOf(c.key, r, late)}
                      </td>
                    ))}
                    <td className={`${PINNED} bg-card right-0 whitespace-nowrap`}>
                      <div className="flex items-center justify-end gap-1.5">
                        <Link
                          className="btn-secondary h-8 px-3 text-xs"
                          data-row-open
                          href={sampleHref(r.number)}
                          onClick={rememberReturn}
                        >
                          Open
                        </Link>
                        <ActionMenu label={`Actions for ${r.number}`} items={rowActions(r)} compact />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </ScrollableTable>
        {!rows.length && (
          <div className="p-10 text-center">
            <FlaskConical size={28} className="text-muted-foreground mx-auto mb-3" />
            <p className="font-medium">
              {loading
                ? 'Loading requests…'
                : search
                  ? 'No matching sample requests'
                  : 'No requests in this view yet'}
            </p>
            <p className="text-muted-foreground mt-2 text-sm">
              {search
                ? 'Try a request number, title, buyer reference, buyer style reference or style code.'
                : text.empty}
            </p>
          </div>
        )}
      </div>
      <div className="flex items-center justify-between text-sm">
        <p>
          {data?.pagination.total ?? 0} requests · page {page} of{' '}
          {Math.max(1, data?.pagination.pages ?? 1)}
        </p>
        <div className="flex gap-2">
          <button
            className="btn-secondary"
            disabled={page === 1}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous
          </button>
          <button
            className="btn-secondary"
            disabled={page >= (data?.pagination.pages ?? 1)}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      </div>
      {editing && lookups && (
        <SampleRequestEditor
          request={editing}
          lookups={lookups}
          busy={busy}
          error={windowError}
          close={() => setEditing(null)}
          save={async (data) => {
            setBusy(true)
            setWindowError('')
            try {
              const updated = await actOn(editing, 'UPDATE_REQUEST', data)
              setEditing(null)
              setMessage(`${updated.number} details saved.`)
              void load()
              return updated
            } catch (e) {
              setWindowError(apiErrorMessage(e))
              return null
            } finally {
              setBusy(false)
            }
          }}
        />
      )}
      {cancelling && (
        <ReasonDialog
          title={`Cancel ${cancelling.number}?`}
          description="The request stops here and keeps its history. Say why, and what happens to any samples already made."
          confirmLabel="Cancel request"
          cancelLabel="Keep it"
          danger
          busy={busy}
          placeholder="e.g. Buyer dropped the style; no samples made"
          onCancel={() => setCancelling(null)}
          onConfirm={async (reason) => {
            setBusy(true)
            setError('')
            setMessage('')
            try {
              await actOn(cancelling, 'CANCEL', reason)
              setMessage(`${cancelling.number} cancelled.`)
              setCancelling(null)
              void load()
            } catch (e) {
              setCancelling(null)
              setError(apiErrorMessage(e))
            } finally {
              setBusy(false)
            }
          }}
        />
      )}
      {deleting && (
        <DeleteOrderDialog
          number={deleting.number}
          kind="sample"
          onChoose={(choice) => void remove(deleting, choice)}
          onCancel={() => setDeleting(null)}
        />
      )}
      {creating && lookups && (
        <CreateRequest
          lookups={lookups}
          close={() => setCreating(false)}
          done={(r, { readId, uploadError }) => {
            setCreating(false)
            // Listed at once, and said so: its own page can take a moment to open
            // (17.8 s on a first open, 14 Dec 2026), and the list behind it stayed old.
            setError('')
            setMessage(
              uploadError
                ? `${r.number} created, but the tech pack did not upload. ${uploadError}`
                : `${r.number} created. Opening it…`
            )
            void load()
            // Straight on to the new request, on the tech pack just added (reader started) or, when it
            // did not upload, with a note to upload it in Files. Nothing is lost either way.
            open(r, { step: 'Brief', read: readId, uploadFailed: !!uploadError })
          }}
        />
      )}
    </div>
  )
}
/** The most a tech pack chosen in the New sample request window may be: the Files limit. */
const TECH_PACK_MAX_MB = 50
/** One sentence on why a chosen file is not taken, or '' when it is. */
function techPackProblem(f: File) {
  if (!readableFile({ fileName: f.name, mimeType: f.type || null }))
    return `${f.name} is not a PDF, JPG or PNG. Choose the tech pack as one of those.`
  if (f.size === 0) return `${f.name} is empty. Choose the file again.`
  if (f.size > TECH_PACK_MAX_MB * 1024 * 1024)
    return `${f.name} is ${(f.size / 1024 / 1024).toFixed(1)}MB. The limit is ${TECH_PACK_MAX_MB}MB.`
  return ''
}
function CreateRequest({
  lookups,
  close,
  done,
}: {
  lookups: Lookups
  close: () => void
  /** The request made, and what became of the tech pack chosen with it: the file to read, or why it did not upload. */
  done: (r: SampleRequest, after: { readId?: string; uploadError?: string }) => void
}) {
  const [clientKey] = useState(() => crypto.randomUUID()),
    // Asked first (LD-559): our own development has no buyer, and only our own brands.
    [sampleFor, setSampleFor] = useState<SampleFor>('IN_HOUSE'),
    [title, setTitle] = useState(''),
    [customerId, setCustomer] = useState(''),
    [brandId, setBrand] = useState(''),
    [owner, setOwner] = useState(''),
    [buyerRef, setBuyerRef] = useState(''),
    [brief, setBrief] = useState(''),
    [requiredAt, setRequired] = useState(''),
    [techPack, setTechPack] = useState({ buyerStyleRef: '', season: '', garmentCategory: '' }),
    // The buyer's tech pack, kept here until the request exists to hold it (LD-559).
    [pack, setPack] = useState<File | null>(null),
    [packProblem, setPackProblem] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const client = sampleFor === 'CLIENT'
  // Attaching a file is an edit of the request, so only whoever may edit is offered the box.
  const canAttach = can('sampling', 'edit')
  const choosePack = (chosen: File | undefined) => {
    if (!chosen) return
    const problem = techPackProblem(chosen)
    setPackProblem(problem)
    if (!problem) setPack(chosen)
  }
  const choose = (next: SampleFor) => {
    setSampleFor(next)
    // An outside brand does not stay on an in-house sample: Save then asks for one.
    setBrand(keptBrand(brandId, lookups.brands, next))
    setError('')
  }
  const save = async () => {
    setError('')
    setBusy(true)
    try {
      const party = partyFields(sampleFor, { customerId: customerId || null, buyerRef, buyerStyleRef: techPack.buyerStyleRef })
      const r = await api.post<{ data: SampleRequest }>('/sampling', {
        clientKey,
        title,
        customerId: party.customerId,
        brandId,
        owner,
        buyerRef: party.buyerRef,
        brief,
        requiredAt: requiredAt || null,
        // Optional words from the tech pack; an empty box is saved as nothing.
        buyerStyleRef: party.buyerStyleRef.trim() || null,
        season: techPack.season.trim() || null,
        garmentCategory: techPack.garmentCategory.trim() || null,
      })
      // The request exists now. The tech pack goes to its Files next, with Create still busy so a second press
      // cannot make a second request. If it fails the request still opens, and says the file did not upload.
      let readId: string | undefined
      let uploadError = ''
      if (pack && canAttach) {
        try {
          const { attachment } = await attachSampleFile(r.data, pack)
          // Read starts only when the reader is set up and the file is one it can read.
          if (attachment && lookups.readerOn && readableFile(attachment)) readId = attachment.id
        } catch (e) {
          uploadError = apiErrorMessage(e, e instanceof Error ? e.message : '') || 'The tech pack did not upload.'
        }
      }
      // Kept in this tab for the request's page: a read starts without a press only from here, never from a link.
      if (readId) markReadOnOpen(readId)
      done(r.data, { readId, uploadError })
    } catch (e) {
      setError(apiErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <FormFrame
      icon={FlaskConical}
      title="New sample request"
      subtitle={
        canAttach
          ? "Start with the brief. Add the buyer's tech pack now if you have it, or later in Files."
          : 'Start with the brief.'
      }
      busy={busy}
      error={error}
      onClose={close}
      primary={
        <button className="btn-primary" type="submit" form="sample-request-form" disabled={busy}>
          {busy ? 'Creating…' : 'Create request'} <ArrowRight size={15} />
        </button>
      }
      footer={
        <button className="btn-secondary" disabled={busy} onClick={close}>
          Cancel
        </button>
      }
    >
      <form
        id="sample-request-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (busy) return
          if (!brandId) {
            setError('Choose a brand for this request.')
            return
          }
          const missing = partyProblem(sampleFor, customerId)
          if (missing) {
            setError(missing)
            return
          }
          void save()
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <Section icon={Building2} title="Buyer & request">
            <div className={FORM_GRID_3}>
              <SampleForChoice value={sampleFor} onChange={choose} />
              <Field label="Brand" required>
                <SmartSelect className="form-input" value={brandId} onChange={(e) => setBrand(e.target.value)}>
                  <option value="">Pick brand</option>
                  {brandsFor(lookups.brands, sampleFor).map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </SmartSelect>
              </Field>
              {client && (
                <Field label="Buyer" required>
                  <SmartSelect className="form-input" value={customerId} onChange={(e) => setCustomer(e.target.value)}>
                    <option value="">Pick the buyer</option>
                    {lookups.customers.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </SmartSelect>
                </Field>
              )}
              <div className="md:col-span-2">
                <Field label="Request title" required>
                  <input
                    className="form-input"
                    required
                    maxLength={150}
                    placeholder="e.g. Cotton shirt – autumn fit sample"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </Field>
              </div>
              {client && (
                <Field label="Buyer reference">
                  <input
                    className="form-input"
                    placeholder="e.g. PO or mail reference"
                    value={buyerRef}
                    onChange={(e) => setBuyerRef(e.target.value)}
                  />
                </Field>
              )}
            </div>
          </Section>
          {canAttach && (
            <Section icon={Paperclip} title="Tech pack">
              <div className="space-y-2">
                {pack ? (
                  <div className="border-border bg-secondary flex items-center gap-2 rounded-lg border px-3 py-1.5">
                    <Paperclip size={13} className="text-muted-foreground shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-sm">{pack.name}</span>
                    <button
                      type="button"
                      className="btn-secondary h-7 px-2 text-xs"
                      onClick={() => {
                        setPack(null)
                        setPackProblem('')
                      }}
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <label
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault()
                      choosePack(e.dataTransfer.files[0])
                    }}
                    // The file box inside is focusable (sr-only, not hidden), so Tab stops here and Space or Enter opens the chooser.
                    className="focus-within:ring-primary/40 border-border bg-secondary relative flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-dashed px-3 py-3 hover:border-teal-500/40 focus-within:ring-2"
                  >
                    <UploadCloud size={18} className="text-muted-foreground shrink-0" />
                    <span className="min-w-0">
                      <span className="text-foreground block text-sm">Choose the buyer’s tech pack</span>
                      <span className="text-muted-foreground block text-xs">
                        or drag and drop · PDF, JPG or PNG, up to {TECH_PACK_MAX_MB}MB. It is kept in this request’s Files.
                      </span>
                    </span>
                    <input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png"
                      className="sr-only"
                      onChange={(e) => {
                        choosePack(e.target.files?.[0])
                        e.target.value = ''
                      }}
                    />
                  </label>
                )}
                {packProblem && (
                  <p role="alert" className="warn-text text-xs">
                    {packProblem}
                  </p>
                )}
              </div>
            </Section>
          )}
          <Section icon={FileText} title="From the tech pack">
            {/* Read is only there for whoever may edit, and when the reader is set up; the line must not point to a button that is not. */}
            {canAttach && lookups.readerOn && (
              <p className="text-muted-foreground mb-3 text-xs">Or leave them for Read to fill from the tech pack.</p>
            )}
            <div className={FORM_GRID_3}>
              <TechPackFields
                lookups={lookups}
                value={techPack}
                onChange={(key, text) => setTechPack((t) => ({ ...t, [key]: text }))}
                hideBuyerStyleRef={!client}
              />
            </div>
          </Section>
          <Section icon={UserCheck} title="Owner & brief">
            <div className={FORM_GRID_3}>
              <Field label="Sampling owner" required>
                <input
                  className="form-input"
                  required
                  maxLength={100}
                  placeholder="e.g. Priya"
                  value={owner}
                  onChange={(e) => setOwner(e.target.value)}
                />
              </Field>
              <Field label="Required by">
                <input
                  className="form-input"
                  type="date"
                  value={requiredAt}
                  onChange={(e) => setRequired(e.target.value)}
                />
              </Field>
              <div className="col-span-full">
                <Field label={client ? 'Buyer brief & design references' : 'Brief & design references'} required>
                  <textarea
                    className="form-input"
                    rows={4}
                    required
                    maxLength={4000}
                    placeholder={
                      client
                        ? 'e.g. What does the buyer need? Design references and specific instructions.'
                        : 'e.g. What should the sample show? Design references and specific instructions.'
                    }
                    value={brief}
                    onChange={(e) => setBrief(e.target.value)}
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
