'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FilePlus2, Paperclip, ScanText, Shirt, UploadCloud } from 'lucide-react'
import { SAMPLE_MAX_FILES, emptyTechPackContent, type SampleAttachment } from '@ld-erp/shared'
import { api, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { AttachmentsBox, type Attachment, type AttachmentsBoxHandle } from '@/components/purchase/AttachmentsBox'
import { FilePreview, FileThumb, isPicture, type PreviewFile } from '@/components/ui/FilePreview'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { Section } from '@/components/purchase/Section'
import { filesFullText } from './samplingFlow'
import { styleColours, techPackChangedSince, techPackMaterials } from './techPackForm'
import { techPackPrinted } from './techPackPages'
import { takeReadOnOpen } from './sampleUpload'
import type { SpecTab } from './specRules'
import { TechPackWindow, type TechPackState } from './techPack/TechPackWindow'
import { TechPackReadWindow, readableFile } from './techPack/TechPackReadWindow'
import type { Lookups, SampleRequest } from './types'

const LINKS = '/sampling/attachments'
/** What the sample needs on file (owner, 15 Dec 2026: "mention what file they need to upload like techpack"). */
export const FILES_NEEDED =
  "Add the buyer's tech pack when you have it, or create our own. Add photos, patterns or anything else the sample needs."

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
  onFilled,
  held = '',
  initialReading,
  onInitialReadingOpened,
  onOpenSpec,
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
  /** The request a Fill from a read tech pack answered with: the page shows it in place of its own. */
  onFilled: (request: SampleRequest) => void
  /** Why Make PDF waits: unsaved specification changes, which it would leave out. */
  held?: string
  /**
   * The file a new request was made with (LD-559): when it is on the request and
   * can be read, its Read window opens on it once. The read itself starts only
   * if this tab's Create window marked the file (takeReadOnOpen); from a link
   * the window waits for Read to be pressed. Nothing opens for someone who may
   * not edit, or while the reader is off.
   */
  initialReading?: string
  /** Said once that file has been dealt with, so the page does not offer it again on a later visit to this step. */
  onInitialReadingOpened?: () => void
  /** Opens that part of the specification (LD-559), for the tech pack's sections that are fed from it. */
  onOpenSpec?: (part: SpecTab) => void
}) {
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<SampleAttachment | null>(null)
  const [busy, setBusy] = useState(false)
  const [previewing, setPreviewing] = useState<PreviewFile | null>(null)
  const box = useRef<AttachmentsBoxHandle>(null)
  const files = request.attachments ?? []
  const open = canEdit && !closedReason
  // Our tech pack, made in its own window (15 Dec 2026): after a handover too, never once cancelled.
  const techPackEdit = (canEdit || can('sampling', 'create')) && !request.cancelledAt
  const [techPacks, setTechPacks] = useState<TechPackState | null>(null)
  const [techPackOpen, setTechPackOpen] = useState(false)
  const [reloadPacks, setReloadPacks] = useState(0)
  const [madeNote, setMadeNote] = useState('')
  // The file whose read is open (a tech pack read by an AI model, 22 Dec 2026).
  const [reading, setReading] = useState<SampleAttachment | null>(null)
  // True only for the file a new request was made with: its read starts without a press (LD-559).
  const [readStarts, setReadStarts] = useState(false)
  const offered = useRef(false)
  useEffect(() => {
    // Once, on the first look at the request: later renders and refreshes of it never open the window again.
    if (!initialReading || offered.current) return
    offered.current = true
    const made = files.find((f) => f.id === initialReading)
    if (made && canEdit && lookups.readerOn && readableFile(made)) {
      // The address alone only shows the Read window (a link must never start a paid read): a read starts
      // without a press only when the Create window of this tab marked this very file.
      setReadStarts(takeReadOnOpen(made.id))
      setReading(made)
    }
    onInitialReadingOpened?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- offered makes this run once
  }, [initialReading])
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
  // What the sample would print in a tech pack now, against what the newest version printed (stage 2).
  const changedSince = useMemo(() => {
    if (!versions.length || !techPacks?.lastPrinted) return false
    const colours = styleColours(request.rounds)
    const now = techPackPrinted({
      request,
      round: request.rounds[0],
      lookups,
      content: emptyTechPackContent(),
      colours,
      materials: techPackMaterials(request.rounds, colours),
      pictures: {},
    })
    return techPackChangedSince(now, techPacks.lastPrinted)
  }, [request, lookups, techPacks, versions.length])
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
        'Our own tech pack, section by section: cover, sketches, construction, materials, colourways, measurements, artwork, labels and packing, revisions and quality. Save a draft to finish later; Make PDF files each version here.'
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
      {held && <p className="text-muted-foreground text-xs">{held}</p>}
      {madeNote && <p className="text-primary text-xs">{madeNote}</p>}
      {changedSince && (
        <p className="warn-text text-xs">
          The sample has changed since v{versions[0].version}: its colours, materials or measurements are not what that PDF shows. Make the PDF again to bring it up to date.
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
          // Read: only for a PDF, JPG or PNG, to whoever may edit, once the reader has a key. Opening it costs nothing.
          actions={(f) =>
            canEdit && lookups.readerOn && readableFile(f) ? (
              <button
                type="button"
                className="btn-secondary h-7 gap-1 px-2 text-xs"
                onClick={() => {
                  setReadStarts(false)
                  setReading(f as SampleAttachment)
                }}
              >
                <ScanText size={13} /> Read
              </button>
            ) : null
          }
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
          emptyText={open ? 'No files yet. Add the buyer’s tech pack, or make our own with Create tech pack.' : 'No files on this request.'}
        />
        {previewing && <FilePreview linkBasePath={LINKS} file={previewing} onClose={() => setPreviewing(null)} />}
        {techPackOpen && (
          <TechPackWindow
            request={request}
            lookups={lookups}
            canEdit={techPackEdit}
            // Whoever may add files here (the right, and the request open): a picture to upload.
            canAttach={open}
            // The right to edit alone, and why the request is closed: they give the reason construction is fixed.
            canChange={canEdit}
            closedReason={closedReason}
            held={held}
            post={post}
            onSpecSaved={(updated) => onFilled(updated)}
            onOpenSpec={onOpenSpec}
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
        {reading && (
          <TechPackReadWindow
            request={request}
            file={reading}
            held={held}
            startNow={readStarts}
            onFilled={(updated) => {
              // A Fill may start the tech pack's draft, which Create tech pack then offers to continue.
              setReloadPacks((n) => n + 1)
              onFilled(updated)
            }}
            onClose={() => {
              setReading(null)
              setReadStarts(false)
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
