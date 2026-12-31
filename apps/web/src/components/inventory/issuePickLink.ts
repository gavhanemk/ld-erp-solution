/*
 * The issue QR (29 Dec 2026, the owner: "one consolidated Issue QR … it should only act as a link to the selected
 * issue transaction"): the desk keeps its list on the server (POST /inventory/requisitions/:id/pick-lists) and the QR
 * opens it by its id. The link is short, so the QR stays easy for a phone to read off the screen whatever the number
 * of stickers. It holds nothing and reserves nothing: the phone runs the same issue, with the same rules, when the
 * store person presses Issue, and every quantity comes off its own sticker. A changed list on the desk is a new QR.
 */

/** A sticker on the list, as the phone reads it. */
export interface PickSticker {
  packageId: string
  code: string
  lineId: string
  qty: number
  fifoReason: string | null
  toContractorId: string | null
}

export interface PickList {
  id: string
  /** Its short reference, named on each sticker's history: "#HMXFVK". */
  ref: string
  mrId: string
  createdAt: string
  createdBy: string | null
  /** When the phone issued it; issued once. */
  issuedAt: string | null
  issuedBy?: string | null
  /** What each sticker did, once issued. */
  result?: Array<{ code: string; item: string; unit: string; qty: number; left: number; issuedAs: string | null }> | null
  stickers: PickSticker[]
  /** Typed quantities from stock with no sticker, and the desk's reason where the item is kept on stickers. */
  lines: Array<{ lineId: string; warehouseId: string | null; issueQty: number; unscannedReason?: string | null }>
}

/** The page the QR opens. */
export function pickLinkFor(mrId: string, listId: string) {
  return `${typeof window !== 'undefined' ? window.location.origin : ''}/inventory/issue-pick?mr=${encodeURIComponent(mrId)}&p=${encodeURIComponent(listId)}`
}
