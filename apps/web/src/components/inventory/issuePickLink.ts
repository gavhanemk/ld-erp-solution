import type { IssueAllBody } from './issueCart'

/*
 * The issue QR (29 Dec 2026, the owner: "one consolidated Issue QR … scan it using the phone … confirm Issue / Out"):
 * the issue list itself, packed into the link the QR opens. It holds nothing and reserves nothing — the phone runs the
 * same issue, with the same rules, when the store person presses Issue, and every quantity comes off its own sticker.
 * A changed list on the desk is a new QR.
 */

/** A sticker on the list, as the phone needs it: which one, its code to match a scan, and how it goes. */
export interface PickSticker {
  packageId: string
  code: string
  lineId: string
  qty: number
  unscanned: boolean
  unscannedReason: string | null
  fifoReason: string | null
  toContractorId: string | null
}

export interface PickList {
  stickers: PickSticker[]
  /** Typed quantities from stock with no sticker. */
  lines: Array<{ lineId: string; warehouseId: string; issueQty: number }>
}

const toB64 = (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64 = (s: string) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))))

/** The list packed small: line ids once, each sticker an array. */
export function packPickList(body: IssueAllBody, codeOf: (packageId: string) => string): string {
  const lineIds = [...new Set([...body.stickers.map((s) => s.lineId), ...body.lines.map((l) => l.lineId)])]
  const at = (id: string) => lineIds.indexOf(id)
  return toB64(
    JSON.stringify({
      l: lineIds,
      s: body.stickers.map((s) => [s.packageId, codeOf(s.packageId), s.qty, at(s.lineId), s.unscanned ? 1 : 0, s.unscannedReason ?? '', s.fifoReason ?? '', s.toContractorId ?? '']),
      t: body.lines.map((l) => [at(l.lineId), l.warehouseId, l.issueQty]),
    }),
  )
}

export function unpackPickList(packed: string): PickList | null {
  try {
    const d = JSON.parse(fromB64(packed)) as { l: string[]; s: Array<[string, string, number, number, number, string, string, string]>; t: Array<[number, string, number]> }
    return {
      stickers: d.s.map(([packageId, code, qty, li, un, why, fifo, to]) => ({
        packageId,
        code,
        lineId: d.l[li],
        qty,
        unscanned: un === 1,
        unscannedReason: why || null,
        fifoReason: fifo || null,
        toContractorId: to || null,
      })),
      lines: d.t.map(([li, warehouseId, issueQty]) => ({ lineId: d.l[li], warehouseId, issueQty })),
    }
  } catch {
    return null
  }
}

/** The page the QR opens. Beyond about 1,800 characters a QR is too dense for a phone camera to read off a screen. */
export function pickLinkFor(mrId: string, packed: string) {
  const url = `${typeof window !== 'undefined' ? window.location.origin : ''}/inventory/issue-pick?mr=${encodeURIComponent(mrId)}&d=${packed}`
  return { url, tooLong: url.length > 1800 }
}
