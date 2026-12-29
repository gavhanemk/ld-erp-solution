import type { IssueAllBody } from './issueCart'

/*
 * The issue QR (29 Dec 2026, the owner: "one consolidated Issue QR … scan it using the phone … confirm Issue / Out"):
 * the issue list itself, packed into the link the QR opens. It holds nothing and reserves nothing — the phone runs the
 * same issue, with the same rules, when the store person presses Issue, and every quantity comes off its own sticker.
 * A changed list on the desk is a new QR.
 *
 * Packed small, as plain text a phone camera reads off a monitor (the audit of 29 Dec 2026: a QR of 17 stickers was
 * too dense to read): each sticker by its own number, the item's code left off (2627-00560 for
 * FAB-012/01-2627-00560, as the material says which item), its quantity and its material.
 *
 *   /inventory/issue-pick?mr=<id>&l=<line>.<line>&s=<number>_<qty>_<line no>~…&t=<line no>_<store>_<qty>~…&c=<to>.<to>
 *
 * A sticker let go before an older one carries the store manager's reason after its line number, and a roll handed to
 * a contractor that contractor's place in `c`. Whether the desk added it without scanning does not travel: the phone
 * checks each box itself — scanned there, it is scanned; ticked by hand, the phone asks why.
 */

/** A sticker on the list, as the phone needs it: its code to match a scan and to issue it by, and how it goes. */
export interface PickSticker {
  code: string
  lineId: string
  qty: number
  fifoReason: string | null
  toContractorId: string | null
}

export interface PickList {
  mrId: string
  stickers: PickSticker[]
  /** Typed quantities from stock with no sticker. */
  lines: Array<{ lineId: string; warehouseId: string; issueQty: number }>
}

/** Text in a field: everything a link or the separators could take for something else, escaped. */
const esc = (s: string) => encodeURIComponent(s).replace(/[_~.!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
const unesc = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** A sticker's own number: its code with the item's code left off, when the code is the item's own. */
export function ownNumberOf(code: string, itemCode: string): string {
  const rest = code.startsWith(`${itemCode}-`) ? code.slice(itemCode.length + 1) : ''
  return /^\d{4}-\d+$/.test(rest) ? rest : code
}

/** Its code again, from its own number and its item's code. */
export function codeFrom(number: string, itemCode: string): string {
  return /^\d{4}-\d+$/.test(number) ? `${itemCode}-${number}` : number
}

/** The list as the link's query, after `mr=`. */
export function packPickList(body: IssueAllBody, codeOf: (packageId: string) => string, itemCodeOf: (lineId: string) => string): string {
  const lineIds = [...new Set([...body.stickers.map((s) => s.lineId), ...body.lines.map((l) => l.lineId)])]
  const to = [...new Set(body.stickers.map((s) => s.toContractorId).filter((x): x is string => !!x))]
  const at = (id: string) => lineIds.indexOf(id)
  const stickers = body.stickers.map((s) => {
    const fields = [esc(ownNumberOf(codeOf(s.packageId), itemCodeOf(s.lineId))), String(s.qty), String(at(s.lineId))]
    const extra = [esc(s.fifoReason ?? ''), s.toContractorId ? String(to.indexOf(s.toContractorId)) : '']
    while (extra.length && !extra[extra.length - 1]) extra.pop()
    return [...fields, ...extra].join('_')
  })
  const typed = body.lines.map((l) => [String(at(l.lineId)), esc(l.warehouseId), String(l.issueQty)].join('_'))
  return [
    `l=${lineIds.map(esc).join('.')}`,
    `s=${stickers.join('~')}`,
    ...(typed.length ? [`t=${typed.join('~')}`] : []),
    ...(to.length ? [`c=${to.map(esc).join('.')}`] : []),
  ].join('&')
}

/**
 * The list back from the link's query (`window.location.search`), read as it was written — not through
 * URLSearchParams, which would undo the escaping before the fields are split. Codes come back as own numbers:
 * `codeFrom` with the material's item code makes each a code again. Null when the link is not complete.
 */
export function unpackPickList(search: string): PickList | null {
  const q = new Map(
    search
      .replace(/^\?/, '')
      .split('&')
      .filter(Boolean)
      .map((kv) => [kv.slice(0, kv.indexOf('=') < 0 ? kv.length : kv.indexOf('=')), kv.indexOf('=') < 0 ? '' : kv.slice(kv.indexOf('=') + 1)] as const),
  )
  const mrId = unesc(q.get('mr') ?? '')
  const lineIds = (q.get('l') ?? '').split('.').filter(Boolean).map(unesc)
  const to = (q.get('c') ?? '').split('.').filter(Boolean).map(unesc)
  if (!mrId || !lineIds.length) return null
  const split = (v: string | undefined) => (v ?? '').split('~').filter(Boolean).map((x) => x.split('_'))
  try {
    const stickers = split(q.get('s')).map(([number, qty, li, fifo, ci]) => {
      const lineId = lineIds[Number(li)]
      const toContractorId = ci ? to[Number(ci)] : null
      if (!number || !lineId || !(Number(qty) > 0) || (ci && !toContractorId)) throw new Error('incomplete')
      return { code: unesc(number), lineId, qty: Number(qty), fifoReason: fifo ? unesc(fifo) : null, toContractorId: toContractorId ?? null }
    })
    const lines = split(q.get('t')).map(([li, warehouseId, qty]) => {
      const lineId = lineIds[Number(li)]
      if (!lineId || !warehouseId || !(Number(qty) > 0)) throw new Error('incomplete')
      return { lineId, warehouseId: unesc(warehouseId), issueQty: Number(qty) }
    })
    if (!stickers.length && !lines.length) return null
    return { mrId, stickers, lines }
  } catch {
    return null
  }
}

/** The page the QR opens. Beyond about 600 characters (some 25 stickers) a phone reads the QR off a screen less surely (the audit of 29 Dec 2026). */
export function pickLinkFor(mrId: string, packed: string) {
  const url = `${typeof window !== 'undefined' ? window.location.origin : ''}/inventory/issue-pick?mr=${esc(mrId)}&${packed}`
  return { url, tooLong: url.length > 600 }
}
