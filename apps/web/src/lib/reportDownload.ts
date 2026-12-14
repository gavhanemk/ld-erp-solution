import { tokens } from '@/lib/api'

/**
 * Fetches a report file and hands it to the browser.
 *
 * Not a plain link: the export route sits behind the same bearer token as
 * everything else, and a browser navigation carries no Authorization header.
 * So the file comes back as a blob and the anchor is made here.
 *
 * The file name is taken from the response rather than guessed — the server
 * is the only thing that knows whether it had to truncate, and the name is
 * where it says so.
 */
export async function downloadReport(
  reportId: string,
  /** `xlsx` the workbook of Summary and Data, `csv` the rows. */
  format: 'xlsx' | 'csv',
  params: Record<string, string>
): Promise<{ fileName: string; bytes: number; charts: number | null; pivots: number | null }> {
  const base = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:5000/api'
  const qs = new URLSearchParams({ ...params, format })
  const res = await fetch(`${base}/reports/${reportId}/export?${qs}`, {
    headers: { Authorization: `Bearer ${tokens.access() ?? ''}` },
  })

  if (!res.ok) {
    let message = `The report could not be built (${res.status}).`
    try {
      const body = (await res.json()) as { message?: string }
      if (body.message) message = body.message
    } catch {
      // A non-JSON error body is not worth a second failure.
    }
    throw new Error(message)
  }

  const disposition = res.headers.get('Content-Disposition') ?? ''
  const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `${reportId}.${format}`

  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Freed on a delay: revoking in the same tick cancels the download in some
  // browsers before they have read the blob.
  setTimeout(() => URL.revokeObjectURL(url), 1000)

  // Counted off the finished file by the server, not predicted here — the
  // whole point of saying "4 charts" is that something measured them.
  const charts = res.headers.get('X-Report-Charts')
  const pivots = res.headers.get('X-Report-Pivots')
  return {
    fileName,
    bytes: blob.size,
    charts: charts == null ? null : Number(charts),
    pivots: pivots == null ? null : Number(pivots),
  }
}

/** Reports printed on a sheet of their own rather than as the plain register: the BOM Register (every tab on one paper), the Style Costing register (A3). */
const OWN_PRINT: Record<string, string> = { 'bom-register': '/print/bom-register', 'style-costing': '/print/style-costing' }

/**
 * Opens a register's printed page in a new tab, with the same filters, and
 * has it bring up the print box — where the browser prints it or saves it as
 * the PDF.
 *
 * A new tab so the register being read stays where it was. Opened inside the
 * click, so no pop-up blocker takes it for an advert.
 */
export function openRegisterPrint(reportId: string, params: Record<string, string>) {
  // A report with a printed sheet of its own: the BOM Register's costing summary, then each BOM's materials.
  const own = OWN_PRINT[reportId]
  if (own) {
    const mine = new URLSearchParams(params)
    mine.delete('section')
    window.open(`${own}?${mine}`, '_blank', 'noopener')
    return
  }
  const qs = new URLSearchParams({ ...params, print: '1' })
  window.open(`/print/report/${reportId}?${qs}`, '_blank', 'noopener')
}

/**
 * What the file turned out to hold, as a sentence.
 *
 * Shared by the report screen and the four purchase lists so they describe
 * the same file the same way.
 */
export function describeReport(r: {
  fileName: string
  bytes: number
  charts: number | null
  pivots: number | null
}): string {
  const parts: string[] = []
  if (r.charts) parts.push(`${r.charts} ${r.charts === 1 ? 'chart' : 'charts'}`)
  if (r.pivots) parts.push(`${r.pivots === 1 ? 'a pivot table' : `${r.pivots} pivot tables`}`)
  const size = `${(r.bytes / 1024).toFixed(0)} KB`
  if (parts.length === 0) return `${r.fileName} — ${size}.`
  const list = parts.length === 1 ? parts[0] : `${parts[0]} and ${parts[1]}`
  return `${r.fileName} — ${size}, with ${list}.`
}
