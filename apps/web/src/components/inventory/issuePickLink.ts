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

/** A Job Work Out's send list (One QR for all, 31 Dec 2026): the same phone page, for an order's send to the job worker. */
export function sendLinkFor(moId: string, listId: string) {
  return `${typeof window !== 'undefined' ? window.location.origin : ''}/inventory/issue-pick?mo=${encodeURIComponent(moId)}&p=${encodeURIComponent(listId)}`
}

/** What the phone's Send of a list made: the job work order and its challans. */
export interface SendListResult {
  order: { id: string; orderNumber: string; vendor: { name: string } }
  challans: Array<{ id: string; challanNumber: string; status: string; from: string | null; lines: number }>
}

/** A Job Work Out's send list, as the phone reads it. */
export interface SendList {
  id: string
  ref: string
  moId: string
  moNumber: string
  customer: string | null
  process: string | null
  target: string
  jobWorker: { id: string; name: string }
  createdAt: string
  createdBy: string | null
  issuedAt: string | null
  issuedBy: string | null
  result: SendListResult | null
  stickers: Array<{ packageId: string; lineId: string; qty: number; fifoReason: string | null; code: string; rack: string | null; store: string | null }>
  lines: Array<{ lineId: string; warehouseId: string; issueQty: number; unscannedReason: string | null; store: string | null }>
  /** Each material by its line: code, name, unit, and whether it is the customer's. */
  items: Record<string, { code: string; name: string; unit: string; theirs: boolean }>
  byQuantity: string[]
  dispatch: {
    challanDate?: string | null
    expectedBackOn?: string | null
    vehicleNo?: string | null
    transporter?: string | null
    lrNumber?: string | null
    lrDate?: string | null
    eWayBillNo?: string | null
    eWayBillDate?: string | null
    eWayBills: Array<{ warehouseId: string; eWayBillNo?: string | null; eWayBillDate?: string | null }>
    notes?: string | null
  }
}
