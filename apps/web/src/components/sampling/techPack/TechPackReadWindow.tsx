'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, ScanText } from 'lucide-react'
import type { SampleAttachment, TechPackContent } from '@ld-erp/shared'
import { api, apiErrorMessage, currentUser } from '@/lib/api'
import { usd } from '@/lib/usd'
import { FormFrame } from '@/components/ui/FormFrame'
import { localCopy } from '@/components/ui/FilePreview'
import { previewKind } from '@/components/ui/fileKinds'
import { roundReasonSince, startDraft } from '../techPackForm'
import type { FillPlan, ReadView, SampleRequest } from '../types'
import type { TechPackState } from './TechPackWindow'
import { ReadApplied, ReadChecklist, ReadFlags, ReadRows } from './TechPackReadRows'

const LINKS = '/sampling/attachments'

const READABLE_TYPE = new Set(['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'])
const READABLE_EXTENSION = new Set(['pdf', 'jpg', 'jpeg', 'png'])
/** Types that say nothing about a file: its name is then all there is to go by. */
const GENERIC_TYPE = new Set(['', 'application/octet-stream', 'binary/octet-stream'])

/** PDF, JPG or PNG, as the server decides it (services/techPackReader/read.ts): the stored type, else the name. */
export function readableFile(f: { fileName: string; mimeType: string | null }): boolean {
  const type = (f.mimeType ?? '').split(';')[0].trim().toLowerCase()
  if (!GENERIC_TYPE.has(type)) return READABLE_TYPE.has(type)
  const extension = /\.([a-z0-9]+)\s*$/i.exec(f.fileName)?.[1].toLowerCase()
  return !!extension && READABLE_EXTENSION.has(extension)
}

/** A moment as the merchandiser reads it: the Indian date and time. */
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })

/** The buyer's file beside the list: PDF in the browser's own viewer, a picture as a picture. */
function FilePane({ file }: { file: SampleAttachment }) {
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState('')
  const kind = previewKind(file)
  useEffect(() => {
    let live = true
    let made: string | null = null
    // From the file's link, shown from a copy under a type of our own, as the Files preview does:
    // storage may hand the file out as a download, which a frame would not show.
    localCopy(LINKS, file)
      .then((u) => {
        made = u
        if (live) setSrc(u)
        else URL.revokeObjectURL(u)
      })
      .catch((e) => live && setError(apiErrorMessage(e, e instanceof Error ? e.message : 'Could not open that file.')))
    return () => {
      live = false
      if (made) URL.revokeObjectURL(made)
    }
    // The file's id names it; a new object for the same file is not a new file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.id])
  return (
    <div className="border-border bg-muted/40 flex min-h-[40vh] min-w-0 items-center justify-center overflow-auto rounded-lg border lg:h-full">
      {error ? (
        <p role="alert" className="warn-text p-6 text-sm">
          {error}
        </p>
      ) : !kind ? (
        <p className="text-muted-foreground p-6 text-sm">There is no preview for this file. The list on the right is still its read.</p>
      ) : !src ? (
        <p className="text-muted-foreground flex items-center gap-2 p-6 text-sm">
          <Loader2 size={15} className="animate-spin" /> Opening {file.fileName}…
        </p>
      ) : kind === 'picture' ? (
        // eslint-disable-next-line @next/next/no-img-element -- a page-local copy of the buyer's picture
        <img src={src} alt={file.fileName} className="max-h-full max-w-full object-contain" />
      ) : (
        <iframe src={src} title={file.fileName} className="h-[60vh] w-full bg-white lg:h-full" />
      )}
    </div>
  )
}

/**
 * The review window for a tech pack read (LD-550, owner 22 Dec 2026): the buyer's
 * file on the left, and on the right what the model read, as rows to tick.
 * Opening it costs nothing: it shows the newest kept read of the file, and only
 * Read or Read again calls the model (one press, one paid call). A kept read stays
 * on screen whatever goes wrong while its list is built, with Open again to
 * build it once more; "has not been read yet" is said only when the server said
 * there is no kept read, so a failed look-up never offers a paid Read as the way
 * forward. Fill writes
 * what is ticked into the sample, all or nothing, and the window then shows
 * what was filled. The rows are the server's plan (POST …/plan), never worked
 * out here.
 */
export function TechPackReadWindow({
  request,
  file,
  held,
  startNow = false,
  onFilled,
  onClose,
}: {
  request: SampleRequest
  file: SampleAttachment
  /** Why the specification cannot take a Fill yet: unsaved changes in its editor, which a Fill would write over. */
  held: string
  /**
   * Opened from the New sample request window (LD-559): when opening finds no kept read of the file, Read runs once
   * without a press. A kept read is shown, never read again; a look-up that failed starts nothing.
   */
  startNow?: boolean
  /** The request Fill answered with, for the page to show. */
  onFilled: (request: SampleRequest) => void
  onClose: () => void
}) {
  const requestRef = useRef(request)
  requestRef.current = request
  const live = useRef(true)
  // The guard against a double charge. It is set before anything is sent and is not state, so a second press in
  // the same moment finds it already taken; the buttons being disabled is only what the person sees.
  const running = useRef(false)
  const [phase, setPhase] = useState<'opening' | 'idle' | 'reading' | 'filling'>('opening')
  const [read, setRead] = useState<ReadView | null>(null)
  // True only when the server answered that the file has no kept read. A look-up that failed is not that.
  const [notRead, setNotRead] = useState(false)
  const [plan, setPlan] = useState<FillPlan | null>(null)
  // The tech pack form as the plan and Fill need it: its draft's time, or the start content when there is no draft.
  const [pack, setPack] = useState<{ start: TechPackContent | null; base: string | null }>({ start: null, base: null })
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [done, setDone] = useState<Set<string>>(new Set())
  const [savingTicks, setSavingTicks] = useState(false)
  const [error, setError] = useState('')
  const userName = (currentUser() as { name?: string } | null)?.name ?? ''
  const base = `/sampling/${request.id}`
  const busy = phase === 'reading' || phase === 'filling'
  const filled = !!read?.appliedAt
  const round = request.rounds[0]

  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  /** The review list for a kept read, with the tech pack form it was planned against. */
  const planFor = useCallback(
    async (view: ReadView) => {
      // The read is on screen from the moment it is known, so a list that cannot be built never looks like no read.
      if (live.current) {
        setRead(view)
        setPlan(null)
        setNotRead(false)
      }
      const res = await api.get<{ data: TechPackState }>(`${base}/tech-packs`, { fresh: true })
      const r = requestRef.current
      // Built exactly as the tech pack window builds its start, and sent only when there is no draft.
      const start = res.data.draft
        ? null
        : {
            ...startDraft(r, userName, res.data.lastContent, roundReasonSince(r.rounds, res.data.versions[0]?.revision ?? null)),
            log: res.data.lastContent?.log ?? [],
          }
      const planned = await api.post<{ data: FillPlan }>(`${base}/tech-pack-reads/${view.id}/plan`, { techPackStart: start })
      if (!live.current) return
      setPlan(planned.data)
      setPack({ start, base: res.data.draft?.updatedAt ?? null })
      setTicked(new Set(planned.data.rows.filter((row) => row.ticked).map((row) => row.key)))
      setDone(new Set(view.checklistDone))
    },
    [base, userName]
  )

  /**
   * Opens the newest kept read of the file: finds it, unless it is already in hand, and builds its list.
   * It never calls the model, so it is free to run as often as it is pressed.
   */
  const openKept = useCallback(
    async (inHand: ReadView | null) => {
      setPhase('opening')
      setError('')
      let view = inHand
      try {
        if (!view) {
          const latest = await api.get<{ data: ReadView | null }>(`${base}/attachments/${file.id}/reads/latest`, { fresh: true })
          if (!live.current) return
          if (!latest.data) {
            setNotRead(true)
            return
          }
          view = latest.data
        }
        await planFor(view)
      } catch (e) {
        if (live.current)
          setError(
            `${view ? 'The kept read is on screen, but its list could not be built.' : 'Whether this file was read before could not be checked.'} ${apiErrorMessage(e, 'Could not reach the server.')}`
          )
      } finally {
        if (live.current) setPhase('idle')
      }
    },
    [base, file.id, planFor]
  )

  // Opening shows the newest kept read of the file; it never calls the model.
  useEffect(() => {
    void openKept(null)
  }, [openKept])

  /** Read, and Read again: one paid call. A press while one is running is dropped here. */
  const readNow = async () => {
    if (running.current) return
    running.current = true
    setPhase('reading')
    setError('')
    try {
      const res = await api.post<{ data: ReadView }>(`${base}/attachments/${file.id}/reads`, {})
      // The read is kept now. Showing it can still fail, and that must not look like a read that was lost.
      setRead(res.data)
      setPlan(null)
      try {
        await planFor(res.data)
      } catch (e) {
        if (live.current) setError(`The read is kept, but its list could not be built. ${apiErrorMessage(e, 'Close this window and open the file again.')}`)
      }
    } catch (e) {
      if (live.current)
        setError(apiErrorMessage(e, 'Could not reach the server, so the read may not have finished. Close this window and open the file again to see whether it was kept.'))
    } finally {
      running.current = false
      if (live.current) setPhase('idle')
    }
  }

  // Opened from the New sample request window: when its first opening ends with the server saying there is no kept
  // read, Read runs once, as if pressed. The ref is spent at that moment, so a re-render, a refreshed request or a
  // later Open again never reads a second time; `running` still stops a press that lands in the same moment.
  const autoRead = useRef(startNow)
  useEffect(() => {
    if (!autoRead.current || phase !== 'idle') return
    autoRead.current = false
    if (notRead && !read) void readNow()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the first opening ends
  }, [phase])

  const fillNow = async () => {
    if (running.current || !read || !plan || plan.frozen || held || filled || !ticked.size) return
    running.current = true
    setPhase('filling')
    setError('')
    try {
      const res = await api.post<{ data: { request: SampleRequest; read: ReadView } }>(`${base}/tech-pack-reads/${read.id}/fill`, {
        version: requestRef.current.version,
        ticked: [...ticked],
        techPackBase: pack.base,
        techPackStart: pack.start,
      })
      // The page takes the request Fill answered with; the window then shows what was filled.
      onFilled(res.data.request)
      if (live.current) setRead(res.data.read)
    } catch (e) {
      if (live.current) setError(apiErrorMessage(e, 'Could not reach the server, so nothing may have been filled. Close this window and check the request before pressing Fill again.'))
    } finally {
      running.current = false
      if (live.current) setPhase('idle')
    }
  }

  const toggle = (key: string) =>
    setTicked((was) => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })

  /** A checklist tick is kept on the read as soon as it is made, so the next person sees it. */
  const tickDone = async (key: string) => {
    if (!read || !plan || savingTicks) return
    const was = done
    const next = new Set(was)
    if (!next.delete(key)) next.add(key)
    setDone(next)
    setSavingTicks(true)
    setError('')
    // Only the lines the checklist has now. A line can leave it once its work is done (a Garment Type added in
    // Masters), and the server refuses a key that is no longer listed and has not been saved before.
    const listed = new Set(plan.checklist.map((c) => c.key))
    try {
      await api.put(`${base}/tech-pack-reads/${read.id}/checklist`, { done: [...next].filter((k) => listed.has(k)) })
    } catch (e) {
      if (live.current) {
        setDone(was)
        setError(apiErrorMessage(e, 'The tick could not be saved. Try again.'))
      }
    } finally {
      if (live.current) setSavingTicks(false)
    }
  }

  const idle = phase === 'idle'
  const cost = read?.costUsd != null ? ` · ${usd(read.costUsd)}` : ''
  const fillOff = !read || !plan || !!plan.frozen || !!held || !ticked.size || !idle
  return (
    <FormFrame
      icon={ScanText}
      title={`Read: ${file.fileName}`}
      subtitle={request.number}
      width="max-w-7xl"
      busy={busy}
      error={error || null}
      onClose={onClose}
      // Fill is not the Ctrl+S save: it writes to the sample once, so it is never pressed by a shortcut.
      primary={null}
      primaryInHeader={false}
      primaryInFooter={false}
      footerNote={held ? 'Save the technical draft first: Fill changes the saved specification.' : undefined}
      footer={
        <>
          <button type="button" className="btn-secondary h-9 px-4 text-sm" disabled={busy} onClick={onClose}>
            Close
          </button>
          {/* Read leads only when the server said there is no kept read; a failed look-up or list is not that. */}
          <button type="button" className={`${notRead && !read ? 'btn-primary' : 'btn-secondary'} h-9 px-4 text-sm`} disabled={!idle} onClick={() => void readNow()}>
            {phase === 'reading' && <Loader2 size={15} className="animate-spin" />} {read ? 'Read again' : 'Read'}
          </button>
          {read && !filled && (
            <button type="button" className="btn-primary h-9 px-4 text-sm" disabled={fillOff} onClick={() => void fillNow()}>
              {phase === 'filling' && <Loader2 size={15} className="animate-spin" />} Fill {ticked.size} ticked
            </button>
          )}
        </>
      }
    >
      <div className="grid gap-4 lg:h-[66vh] lg:grid-cols-2 lg:grid-rows-1">
        <FilePane file={file} />
        <div className="min-w-0 space-y-4 lg:overflow-y-auto lg:pr-1">
          {phase === 'opening' && (
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 size={15} className="animate-spin" /> Opening…
            </p>
          )}
          {phase === 'reading' && (
            <p role="status" className="flex items-center gap-2 text-sm font-medium">
              <Loader2 size={15} className="animate-spin" /> Reading… this can take up to 2 minutes
            </p>
          )}
          {phase !== 'opening' && notRead && !read && !busy && (
            <p className="text-muted-foreground text-sm">
              This file has not been read yet. Read sends it to an AI model, which lists what it finds for you to tick; nothing is filled until you press Fill.
            </p>
          )}
          {read && (
            <div>
              <p className="text-sm font-semibold">
                Read by {read.model} · {read.seconds} s{cost}
              </p>
              <p className="text-muted-foreground text-xs">
                {when(read.createdAt)} · {read.readByName}
              </p>
            </div>
          )}
          {idle && !plan && !notRead && (
            <div className="space-y-2">
              <p className="text-muted-foreground text-sm">
                {read
                  ? 'This read is kept. Opening it again costs nothing.'
                  : 'Opening a kept read costs nothing. Read, below, sends the file to a model and is charged.'}
              </p>
              <button type="button" className="btn-primary h-9 px-4 text-sm" onClick={() => void openKept(read)}>
                Open again
              </button>
            </div>
          )}
          {read && plan && (
            <>
              {plan.frozen && <p className="warn-text text-sm">{plan.frozen}</p>}
              <ReadFlags flags={plan.flags} />
              {filled ? (
                <ReadApplied applied={read.applied} at={when(read.appliedAt ?? read.createdAt)} by={read.appliedByName} />
              ) : plan.rows.length || plan.checklist.length ? (
                <ReadRows
                  plan={plan}
                  reading={read.reading}
                  specTitle={`round R${round.revision}, ${round.state === 'DRAFT' ? 'draft' : 'released'}`}
                  ticked={ticked}
                  disabled={!idle}
                  onToggle={toggle}
                />
              ) : (
                <p className="text-muted-foreground text-sm">Nothing in this file can be filled.</p>
              )}
              <ReadChecklist items={plan.checklist} reading={read.reading} done={done} disabled={!idle || savingTicks} onToggle={(key) => void tickDone(key)} />
            </>
          )}
        </div>
      </div>
    </FormFrame>
  )
}
