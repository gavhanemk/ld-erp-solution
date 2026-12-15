'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FilePlus2, FileText, Loader2, Paperclip, Shirt, UploadCloud } from 'lucide-react'
import { SAMPLE_MAX_FILES, type SampleAttachment } from '@ld-erp/shared'
import { api, can, currentUser } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { AttachmentsBox, type Attachment, type AttachmentsBoxHandle } from '@/components/purchase/AttachmentsBox'
import { FilePreview, FileThumb, isPicture, pictureForPdf, type PreviewFile } from '@/components/ui/FilePreview'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { Section } from '@/components/purchase/Section'
import { filesFullText } from './samplingFlow'
import { buildTechPackPdf, techPackFileName, techPackFingerprint, techPackOutdated } from './techPack'
import { TechPackWindow, type TechPackState } from './techPack/TechPackWindow'
import type { Lookups, SampleRequest } from './types'

const LINKS = '/sampling/attachments'
/** What the sample needs on file (owner, 15 Dec 2026: "mention what file they need to upload like techpack"). */
export const FILES_NEEDED = 'Needed: the tech pack. Add photos, patterns or anything else the sample needs.'

/**
 * A sample request's files in one plain box (owner, 12 Dec 2026): the buyer's
 * tech pack, photos and anything else, with no kind to pick and no round to
 * file against. Up to SAMPLE_MAX_FILES a request.
 *
 * Filing a file and removing one are changes to the request itself (they take
 * its version and leave a line in its activity), so the shared file box is
 * given the request's own actions in place of its plain POST and DELETE, and
 * the request's file list in place of fetching its own. A file the request had
 * when a round was released is kept; the box says why when Remove is pressed.
 */
export function SampleFiles({
  request,
  lookups,
  canEdit,
  closedReason,
  post,
  onBusyChange,
  held = '',
}: {
  request: SampleRequest
  /** The page's lists: the tech pack names sizes, materials and processes from them. */
  lookups: Lookups
  /** Sampling edit permission on an open request. */
  canEdit: boolean
  /** Why files can no longer be added or removed, when they cannot. */
  closedReason: string
  post: (action: string, data: unknown, roundId?: string) => Promise<SampleRequest>
  onBusyChange: (busy: boolean) => void
  /** Why Make tech pack waits: unsaved specification changes, which it would leave out. */
  held?: string
}) {
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<SampleAttachment | null>(null)
  const [busy, setBusy] = useState(false)
  const [previewing, setPreviewing] = useState<PreviewFile | null>(null)
  const [making, setMaking] = useState(false)
  const [note, setNote] = useState('')
  const box = useRef<AttachmentsBoxHandle>(null)
  const files = request.attachments ?? []
  const open = canEdit && !closedReason
  // Our tech pack, made in its own window (15 Dec 2026): after a handover too, never once cancelled.
  const techPackEdit = (canEdit || can('sampling', 'create')) && !request.cancelledAt
  const [techPacks, setTechPacks] = useState<TechPackState | null>(null)
  const [techPackOpen, setTechPackOpen] = useState(false)
  const [reloadPacks, setReloadPacks] = useState(0)
  const [madeNote, setMadeNote] = useState('')
  useEffect(() => {
    let alive = true
    api
      .get<{ data: TechPackState }>(`/sampling/${request.id}/tech-packs`, { fresh: true })
      .then((r) => alive && setTechPacks(r.data))
      .catch(() => alive && setTechPacks(null))
    return () => {
      alive = false
    }
  }, [request.id, files.length, reloadPacks])
  const versions = techPacks?.versions ?? []
  // A tech pack version's PDF is kept apart from the limit (15 Dec 2026), as the server counts.
  const countsTowardLimit = (f: object) => !(f as Pick<SampleAttachment, "techPack">).techPack
  const full = filesFullText(files.filter(countsTowardLimit))
  // What a tech pack made now would say; the box compares it with the newest one filed.
  const fingerprint = useMemo(
    () => techPackFingerprint({ request, round: request.rounds[0], lookups }),
    [request, lookups]
  )
  const outdated = open && techPackOutdated(files, fingerprint)
  /**
   * Our own tech pack, from the latest round's specification and up to four
   * pictures from the Files, filed here like an upload (owner, 15 Dec 2026).
   */
  const makeTechPack = async () => {
    setMaking(true)
    setError('')
    setNote('')
    try {
      const round = request.rounds[0]
      // The first four pictures that can be read; one that cannot is left out and said so.
      const pictures: Awaited<ReturnType<typeof pictureForPdf>>[] = []
      const unread: string[] = []
      for (const f of files.filter((x) => isPicture(x))) {
        if (pictures.length === 4) break
        const p = await pictureForPdf(LINKS, f).catch(() => null)
        if (p) pictures.push(p)
        else unread.push(f.fileName)
      }
      const madeOn = new Date()
      const bytes = await buildTechPackPdf({
        request,
        round,
        lookups,
        pictures,
        madeBy: (currentUser() as { name?: string } | null)?.name ?? 'Sampling',
        madeOn,
      })
      const name = techPackFileName(request.number, round.revision, madeOn, fingerprint)
      await box.current?.upload([new File([bytes], name, { type: 'application/pdf' })])
      if (unread.length)
        setNote(`${unread.join(', ')} could not be read as ${unread.length === 1 ? 'a picture' : 'pictures'}, so the tech pack was made without ${unread.length === 1 ? 'it' : 'them'}.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make the tech pack. Try again.')
    } finally {
      setMaking(false)
    }
  }
  const detach = async (reason: string) => {
    if (!removing) return
    setBusy(true)
    setError('')
    try {
      await post('DETACH', { attachmentId: removing.id, reason })
      setRemoving(null)
    } catch (e) {
      // Shown in the panel, where the file is, rather than behind the question.
      setRemoving(null)
      setError(e instanceof Error ? e.message : 'Could not remove that file.')
    } finally {
      setBusy(false)
    }
  }
  // Two blocks (owner, 15 Dec 2026: "one is upload and one is to create techpack").
  const blockTitle = (icon: React.ReactNode, title: string, text: string) => (
    <div>
      <p className="flex items-center gap-1.5 text-sm font-semibold">
        {icon} {title}
      </p>
      <p className="text-muted-foreground mt-0.5 text-xs">{text}</p>
    </div>
  )
  const createBlock = (
    <div className="border-border flex flex-col gap-2 rounded-lg border p-3">
      {blockTitle(
        <FilePlus2 size={15} className="text-primary" />,
        'Create tech pack',
        'Our own tech pack, section by section: cover, sketches, construction, materials, colourways and measurements. Save a draft to finish later; Make PDF files each version here.'
      )}
      {techPackEdit && (
        <button type="button" className="btn-primary mt-auto h-9 w-fit px-3 text-xs" onClick={() => setTechPackOpen(true)}>
          <Shirt size={14} /> {techPacks?.draft ? 'Continue tech pack (draft)' : 'Create tech pack'}
        </button>
      )}
      {versions.length > 0 && (
        <ul className="space-y-1 text-xs" aria-label="Tech pack versions">
          {versions.map((v) => {
            const file = files.find((x) => x.id === v.attachmentId)
            return (
              <li key={v.id} className="flex flex-wrap items-center gap-x-2">
                <span className="font-semibold">v{v.version}</span>
                <span className="text-muted-foreground">
                  Round {v.revision}
                  {v.madeAt ? ` · ${formatDate(v.madeAt)}` : ''}
                  {v.madeByName ? ` · ${v.madeByName}` : ''}
                </span>
                {file && (
                  <button type="button" className="text-primary font-medium hover:underline" onClick={() => setPreviewing(file)}>
                    Open
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {open && (
        <button
          type="button"
          className="btn-ghost h-8 w-fit px-2 text-xs"
          disabled={making || !!full || !!held}
          title={held || full || 'Make a tech pack PDF straight from this sample’s specification and file it below'}
          onClick={() => void makeTechPack()}
        >
          {making ? <Loader2 size={14} className="animate-spin" /> : <FileText size={14} />}
          {making ? 'Making…' : 'Quick tech pack from the specification'}
        </button>
      )}
      {held && <p className="text-muted-foreground text-xs">{held}</p>}
      {madeNote && <p className="text-primary text-xs">{madeNote}</p>}
      {note && <p className="warn-text text-xs">{note}</p>}
      {outdated && (
        <p className="warn-text text-xs">
          The specification has changed since the tech pack was made. Make it again to bring it up to date.
        </p>
      )}
    </div>
  )
  return (
    <Section icon={Paperclip} title="Files">
      <div className="space-y-3">
        {error && (
          <p role="alert" className="warn-text text-sm">
            {error}
          </p>
        )}
        <p className="text-muted-foreground text-xs">{FILES_NEEDED}</p>
        {open && full && <p className="text-muted-foreground text-xs">{full}</p>}
        {/* Files are closed after a handover, but the tech pack is still made and its versions shown. */}
        {!open && (techPackEdit || versions.length > 0) && createBlock}
        <AttachmentsBox
          ref={box}
          zoneTitle={blockTitle(
            <UploadCloud size={15} className="text-primary" />,
            'Upload tech pack',
            'The buyer’s tech pack, photos, patterns or anything else the sample needs.'
          )}
          besideZone={open ? createBlock : undefined}
          onOpen={(f) => setPreviewing(f)}
          leading={(f) => (isPicture(f) ? <FileThumb linkBasePath={LINKS} file={f} /> : null)}
          basePath="/sampling"
          linkBasePath={LINKS}
          recordId={request.id}
          files={files}
          maxFiles={SAMPLE_MAX_FILES}
          limitFilter={countsTowardLimit}
          // Why a file is kept shows on its lock: one sentence a file was too many.
          keptReasonLine={false}
          uploadBody={{}}
          register={async (_, file) => {
            setError('')
            const updated = await post('ATTACH', file)
            return updated.attachments?.find((a) => a.storagePath === file.storagePath)
          }}
          remove={(file: Attachment) => {
            setError('')
            setRemoving(file as SampleAttachment)
          }}
          readOnly={!open}
          describe={(f) => {
            const a = f as SampleAttachment
            return `${formatDate(a.createdAt)}${a.uploadedBy ? ` · ${a.uploadedBy.name}` : ''}`
          }}
          onBusyChange={onBusyChange}
          onError={setError}
          emptyText={open ? 'No files yet. Add the buyer’s tech pack, or make our own with Make tech pack.' : 'No files on this request.'}
        />
        {previewing && <FilePreview linkBasePath={LINKS} file={previewing} onClose={() => setPreviewing(null)} />}
        {techPackOpen && (
          <TechPackWindow
            request={request}
            lookups={lookups}
            canEdit={techPackEdit}
            held={held}
            post={post}
            onClose={() => {
              setTechPackOpen(false)
              setReloadPacks((n) => n + 1)
            }}
            onMade={(message) => {
              setTechPackOpen(false)
              setReloadPacks((n) => n + 1)
              setMadeNote(message)
            }}
          />
        )}
        {removing && (
          <ReasonDialog
            title={`Remove ${removing.fileName}?`}
            description="The file is taken off this request. The removal and your reason stay in its activity."
            confirmLabel="Remove file"
            danger
            busy={busy}
            placeholder="e.g. Wrong file"
            onCancel={() => setRemoving(null)}
            onConfirm={(reason) => void detach(reason)}
          />
        )}
      </div>
    </Section>
  )
}
