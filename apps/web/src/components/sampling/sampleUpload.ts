import type { SampleAttachment } from '@ld-erp/shared'
import { api } from '@/lib/api'
import { sendRecordFile } from '@/components/purchase/AttachmentsBox'
import type { SampleRequest } from './types'

/**
 * A file sent to a sample request from outside the Files box (LD-559): the tech
 * pack chosen in the New sample request window, and the PDF the tech pack
 * window makes. The steps are the shared box's own, written once there
 * (`sendRecordFile`), so a fix to one is a fix to all.
 */

/**
 * Sends the file to storage, against a request that already exists (the first
 * two of a file's three steps). `body` rides with the name and size, as the
 * tech pack window's `{ forTechPack: true }` does. A failed send throws a
 * sentence that names the file.
 */
export async function sendSampleFile(
  requestId: string,
  file: File,
  body?: Record<string, unknown>
): Promise<{ fileName: string; storagePath: string }> {
  return sendRecordFile('/sampling', requestId, file, body)
}

/**
 * Sends the file and files it against the request (the third step): the
 * request's own ATTACH action, taking its version. Answers the request as the
 * server now has it, and the file's row on it, found by where it was stored.
 */
export async function attachSampleFile(
  request: Pick<SampleRequest, 'id' | 'version'>,
  file: File
): Promise<{ request: SampleRequest; attachment: SampleAttachment | undefined }> {
  const sent = await sendSampleFile(request.id, file)
  const res = await api.post<{ data: SampleRequest }>(`/sampling/${request.id}/actions`, {
    version: request.version,
    action: 'ATTACH',
    data: { fileName: sent.fileName, storagePath: sent.storagePath },
  })
  return {
    request: res.data,
    attachment: res.data.attachments?.find((a) => a.storagePath === sent.storagePath),
  }
}

/**
 * Which file the New sample request window just added, kept in this browser tab
 * for the request's page (LD-559). The address names the file (`?read=`), but an
 * address can be opened by anyone with the link, and a read is a paid call: so
 * the address alone only shows the Read window, and a read starts without a
 * press only for the tab that made the request. A blocked sessionStorage means
 * "not started", never an error.
 */
const READ_ON_OPEN_KEY = 'sampling.readOnOpen'

/** Called by the Create window just before it opens the new request on this file. */
export function markReadOnOpen(attachmentId: string): void {
  try {
    sessionStorage.setItem(READ_ON_OPEN_KEY, attachmentId)
  } catch {
    // Storage refused: the Read window opens and waits for a press.
  }
}

/** True once, and only for the file the Create window marked; the mark is spent when it matches. */
export function takeReadOnOpen(attachmentId: string): boolean {
  try {
    if (sessionStorage.getItem(READ_ON_OPEN_KEY) !== attachmentId) return false
    sessionStorage.removeItem(READ_ON_OPEN_KEY)
    return true
  } catch {
    return false
  }
}
