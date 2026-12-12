'use client'
import { useState } from 'react'
import { Paperclip } from 'lucide-react'
import { SAMPLE_MAX_FILES, type SampleAttachment } from '@ld-erp/shared'
import { formatDate } from '@/lib/utils'
import { AttachmentsBox, type Attachment } from '@/components/purchase/AttachmentsBox'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { Section } from '@/components/purchase/Section'
import { filesFullText } from './samplingFlow'
import type { SampleRequest } from './types'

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
  canEdit,
  closedReason,
  post,
  onBusyChange,
}: {
  request: SampleRequest
  /** Sampling edit permission on an open request. */
  canEdit: boolean
  /** Why files can no longer be added or removed, when they cannot. */
  closedReason: string
  post: (action: string, data: unknown) => Promise<SampleRequest>
  onBusyChange: (busy: boolean) => void
}) {
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<SampleAttachment | null>(null)
  const [busy, setBusy] = useState(false)
  const files = request.attachments ?? []
  const open = canEdit && !closedReason
  const full = filesFullText(files)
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
  return (
    <Section icon={Paperclip} title="Files">
      <div className="space-y-3">
        {error && (
          <p role="alert" className="warn-text text-sm">
            {error}
          </p>
        )}
        {open && full && <p className="text-muted-foreground text-xs">{full}</p>}
        <AttachmentsBox
          basePath="/sampling"
          linkBasePath="/sampling/attachments"
          recordId={request.id}
          files={files}
          maxFiles={SAMPLE_MAX_FILES}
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
          emptyText={open ? 'No files yet. Add the buyer’s tech pack, photos or anything else for this sample.' : 'No files on this request.'}
        />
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
