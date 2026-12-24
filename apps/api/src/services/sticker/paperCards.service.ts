import type { FloorCardKind, Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { getNumericPreference, getPreference } from '../../lib/preferences'
import { asPaperEntry } from '../../lib/requestContext'
import { openMo, receive, receiveSchema, recordWork, reworkDone, reworkDoneSchema, stepOf, syncProgress, undoEvent, workSchema } from '../floor.service'
import { balancesOf, lockMo, postEvent, reverseEvent, type BalanceRow } from '../wip.service'
import { lockPackage, recordPackageMove } from '../package.service'
import { lossReasonsFor } from '../jobWork/lossReasons'
import { fieldsAt, readTemplate, valuesField } from './captureFields'
import { reverseLinks, writeLinks } from './traceLinks.service'
import type { CardCovers } from './paperGuard'
import { floorDays, type FloorDays } from './floorDays'
import { CUT_ISSUE_REF } from './cuttingRolls.service'

/*
 * Paper cards and office entry (docs/16 §22): every floor step works without a phone.
 *
 * The transfer card that sends bundles to a step is printed a second way, for
 * filling in by hand: a row per bundle with blank boxes, a numbered reason key,
 * the process's own fields, signature boxes, and a QR with the card's version.
 * Every print is a new version and only the newest is entered, so a lost card
 * that turns up later is refused (P8). The office types the card back in the
 * paper's order; a row takes several entries over time, each new pieces, and the
 * floor ledger refuses more than is there (P1, P2). What a card says goes through the same floor
 * functions as a phone or a supervisor, run as the card's entry, so every floor
 * event names it and is put down as from paper.
 */

type Tx = Prisma.TransactionClient
type Db = Tx | PrismaClient

const pcs = z.number().int('Pieces are whole numbers').min(0, 'Pieces cannot be less than nothing').max(1_000_000)

// ─── Codes, settings, dates ─────────────────────────────────────

/** What a card's QR says: its number and version, "#V2" for a work card, "#A1" for an alteration card. */
export const cardCode = (number: string, kind: FloorCardKind, version: number) => `${number}#${kind === 'ALTERATION' ? 'A' : 'V'}${version}`

/** A scanned or typed card: "CUT/2627-0602/02#V2", or the bare number for its newest work card. */
export function parseCardCode(raw: string): { number: string; kind: FloorCardKind; version: number | null } {
  const s = raw.trim()
  const m = /^(.+?)\s*#\s*([VA])\s*(\d+)$/i.exec(s)
  if (m) return { number: m[1].trim(), kind: m[2].toUpperCase() === 'A' ? 'ALTERATION' : 'WORK', version: Number(m[3]) }
  return { number: s, kind: 'WORK', version: null }
}

/** "the first print" / "duplicate 2". */
const printWord = (version: number) => (version > 1 ? `duplicate ${version}` : 'the first print')

/** The short bundle number printed on a card row: B004. */
export const shortBundle = (code: string) => code.split('-').pop() ?? code

/** The settings the paper path reads (Settings → Preferences → Paper cards). */
export async function cardSettings() {
  return {
    secondLanguage: String((await getPreference('cardSecondLanguage', 'none')) ?? 'none'),
    showRate: Boolean(await getPreference('cardShowPieceRate', false)),
    lateDays: await getNumericPreference('cardLateEntryDays', 3),
    photoOnDifference: Boolean(await getPreference('cardPhotoOnDifference', false)),
    openAlertDays: await getNumericPreference('cardOpenAlertDays', 3),
  }
}

/**
 * The day a work date stands for: one typed without a time ("2026-12-14") is that day, wherever the
 * floor is; one with a time is its day in the company's time zone (Settings → Company).
 */
const workDayOf = (d: Date, days: FloorDays) => (d.getTime() % 86_400_000 === 0 ? d.toISOString().slice(0, 10) : days.day(d))
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)

// ─── The card ───────────────────────────────────────────────────

const transferSelect = {
  id: true,
  transferNumber: true,
  moId: true,
  status: true,
  vendorId: true,
  /** Who the bundles were given to when sent (docs/16 §22.3). */
  contractor: { select: { id: true, code: true, name: true, ratePerPiece: true } },
  dispatchDate: true,
  issuedBy: true,
  createdBy: { select: { name: true } },
  mo: { select: { moNumber: true } },
  fromStep: { select: { name: true } },
  toStep: {
    select: {
      id: true,
      name: true,
      kind: true,
      ratePerPiece: true,
      contractor: { select: { id: true, code: true, name: true, ratePerPiece: true } },
      operation: { select: { captureFields: true } },
    },
  },
  lines: {
    select: {
      id: true,
      bundleId: true,
      dispatchedQty: true,
      receivedQty: true,
      shortQty: true,
      excessQty: true,
      bundle: {
        select: {
          id: true,
          code: true,
          bundleNo: true,
          sizeId: true,
          createdAt: true,
          size: { select: { code: true, sequence: true } },
          moLine: { select: { color: true, style: { select: { code: true, name: true } } } },
        },
      },
    },
  },
} satisfies Prisma.ProcessTransferSelect

type CardTransfer = Prisma.ProcessTransferGetPayload<{ select: typeof transferSelect }>
type CardLine = CardTransfer['lines'][number]

/**
 * The contractor a card names: the one the bundles were given to when the office sent them, else —
 * on a transfer sent before that was asked — the step's planned contractor (docs/16 §22.3).
 */
const cardContractor = (t: CardTransfer) => t.contractor ?? t.toStep.contractor

/** Goods leaving our premises go on a job-work challan, never a floor card (P16, GST). */
function refuseOffPremises(t: { transferNumber: string; vendorId: string | null }) {
  if (t.vendorId) {
    throw new AppError(
      `${t.transferNumber} went to an outside unit on a job-work challan. A floor card is only for work on our premises: record what comes back on its job work order.`,
      409,
      'OFF_PREMISES',
    )
  }
}

const OFF_PREMISES_WORDS =
  'Bundles taken to a contractor’s own shop leave our premises, so they go on a job-work challan (GST), not a floor card. Send them from the stage with “Send to unit”.'

async function findTransfer(db: Db, numberOrId: string) {
  const t = await db.processTransfer.findFirst({ where: { OR: [{ transferNumber: numberOrId }, { id: numberOrId }] }, select: transferSelect })
  if (!t) throw new AppError(`No card ${numberOrId}. Scan its QR, or type the card number as printed.`, 404, 'NOT_FOUND')
  return t
}

export async function latestCard(db: Db, transferId: string, kind: FloorCardKind) {
  return db.floorCard.findFirst({ where: { transferId, kind }, orderBy: { version: 'desc' } })
}

/** Pieces of each bundle on a transfer still at its step: on the way, in hand, or back to be put right. */
function outRows(t: CardTransfer, held: BalanceRow[], kind: FloorCardKind) {
  return [...t.lines]
    .sort((a, b) => a.bundle.bundleNo - b.bundle.bundleNo)
    .map((l) => {
      const here = held.filter((r) => r.stepId === t.toStep.id && r.bundleId === l.bundleId && !r.vendorId)
      const sum = (bucket: BalanceRow['bucket']) =>
        here.filter((r) => r.bucket === bucket && (bucket !== 'REWORK' || (r.reworkStepId ?? r.stepId) === t.toStep.id)).reduce((s, r) => s + r.qty, 0)
      const pending = Math.max(0, l.dispatchedQty + l.excessQty - l.receivedQty - l.shortQty)
      const inHand = sum('WIP')
      const rework = sum('REWORK')
      return { line: l, bundleId: l.bundleId, pending, inHand, rework, done: sum('DONE'), qty: kind === 'ALTERATION' ? rework : pending + inHand }
    })
}

// ─── Printing ───────────────────────────────────────────────────

export const printCardSchema = z.object({
  kind: z.enum(['WORK', 'ALTERATION']).default('WORK'),
  /** Why it is printed again; the old version is refused from then on (P8). */
  reason: z.string().trim().max(500).nullish(),
})

/**
 * Prints a card: a new version of it, with the bundles still out at its step. A reprint says why,
 * and shows only what is still out (P2); the version before is refused from then on (P8).
 */
export async function printCard(tx: Tx, transferId: string, d: z.infer<typeof printCardSchema>, userId: string) {
  const t = await findTransfer(tx, transferId)
  refuseOffPremises(t)
  if (t.status === 'CANCELLED') throw new AppError(`${t.transferNumber} was cancelled.`, 409, 'CANCELLED')
  await lockMo(tx, t.moId)
  const rows = outRows(t, await balancesOf(tx, t.moId), d.kind).filter((r) => r.qty > 0)
  if (!rows.length) {
    throw new AppError(
      d.kind === 'ALTERATION' ? `Nothing of ${t.transferNumber} is waiting to be put right at ${t.toStep.name}.` : `Every bundle on ${t.transferNumber} has moved on: there is nothing left to print.`,
      409,
      'NOTHING_OUT',
    )
  }
  const last = await latestCard(tx, t.id, d.kind)
  if (last && (d.reason ?? '').length < 5) {
    throw new AppError(`${t.transferNumber} was printed before (${printWord(last.version)}). Say why it is printed again: the one printed before is refused from then on.`, 400, 'REPRINT_REASON')
  }
  return tx.floorCard.create({
    data: { transferId: t.id, kind: d.kind, version: (last?.version ?? 0) + 1, rows: rows.map((r) => ({ bundleId: r.bundleId, qty: r.qty })), reason: last ? d.reason : null, printedById: userId },
  })
}

/** The newest version of a card, or the refusal for an older one (P8). */
async function currentCard(db: Db, t: CardTransfer, kind: FloorCardKind, version: number | null) {
  const last = await latestCard(db, t.id, kind)
  if (!last) {
    throw new AppError(
      kind === 'ALTERATION' ? `No alteration card has been printed for ${t.transferNumber}.` : `No work card has been printed for ${t.transferNumber} yet. Print it from the card, then enter it.`,
      404,
      'NOT_PRINTED',
    )
  }
  if (version != null && version !== last.version) {
    const on = version < last.version ? await floorDays(db).then((f) => ` on ${f.day(last.createdAt)}`, () => '') : ''
    throw new AppError(
      version > last.version
        ? `${t.transferNumber} has no ${printWord(version)}.`
        : `This is ${printWord(version)} of ${t.transferNumber}. It was printed again (${printWord(last.version)})${on}${last.reason ? ` — ${last.reason}` : ''}, so only that one is entered.`,
      409,
      'CARD_REPLACED',
    )
  }
  return last
}

const rowsOf = (card: { rows: Prisma.JsonValue }) => (card.rows as Array<{ bundleId: string; qty: number }>) ?? []

/** Reasons for pieces, numbered as the card's key prints them. */
async function reasonKey(db: Db) {
  return (await lossReasonsFor(db as Tx, 'PIECES')).map((r, i) => ({ no: i + 1, id: r.id, name: r.name, paidBy: r.paidBy }))
}

/** What the card print shows (docs/16 §22, "The work card"). */
export async function cardPrintData(db: Db, transferId: string, kind: FloorCardKind, version: number) {
  const t = await findTransfer(db, transferId)
  refuseOffPremises(t)
  const card = await currentCard(db, t, kind, version)
  const lineOf = new Map(t.lines.map((l) => [l.bundleId, l]))
  const settings = await cardSettings()
  const fields = fieldsAt(readTemplate(t.toStep.operation?.captureFields), 'work')
  const original = kind === 'ALTERATION' ? await latestCard(db, t.id, 'WORK') : null
  const styles = [...new Set(t.lines.map((l) => `${l.bundle.moLine.style.code} · ${l.bundle.moLine.color}`))]
  const given = cardContractor(t)
  const rate = settings.showRate ? Number(t.toStep.ratePerPiece ?? given?.ratePerPiece ?? 0) || null : null
  return {
    code: cardCode(t.transferNumber, kind, card.version),
    kind,
    version: card.version,
    duplicate: card.version > 1 ? card.version : null,
    printedAt: card.createdAt,
    reprintReason: card.reason,
    original: original ? cardCode(t.transferNumber, 'WORK', original.version) : null,
    card: {
      number: t.transferNumber,
      moNumber: t.mo.moNumber,
      fromStep: t.fromStep.name,
      step: t.toStep.name,
      contractor: given ? `${given.code} ${given.name}` : null,
      sentOn: t.dispatchDate,
      sentBy: t.issuedBy ?? t.createdBy.name,
      styles,
    },
    rows: rowsOf(card)
      .map((r) => {
        const l = lineOf.get(r.bundleId)
        return {
          bundleId: r.bundleId,
          code: l?.bundle.code ?? '',
          short: shortBundle(l?.bundle.code ?? ''),
          bundleNo: l?.bundle.bundleNo ?? 0,
          size: l?.bundle.size?.code ?? null,
          style: l ? `${l.bundle.moLine.style.code} · ${l.bundle.moLine.color}` : '',
          qty: r.qty,
        }
      })
      .sort((a, b) => a.bundleNo - b.bundleNo),
    reasons: (await reasonKey(db)).map(({ no, name }) => ({ no, name })),
    fields: fields.map((f) => ({ key: f.key, label: f.label, unit: f.unit ?? null, type: f.type, options: f.options ?? null })),
    rate,
    secondLanguage: settings.secondLanguage === 'none' ? null : settings.secondLanguage,
  }
}

// ─── Reading a card back ────────────────────────────────────────

type Who = { how: string; by: string; at: Date; waiting?: boolean }

const eventWho = {
  id: true,
  createdAt: true,
  contractorSource: true,
  scanned: true,
  cardEntryId: true,
  createdBy: { select: { name: true } },
  cardEntry: { select: { card: { select: { version: true, transfer: { select: { transferNumber: true } } } } } },
} satisfies Prisma.WipEventSelect

/** How an entry was made, as "how entries were made" counts it (docs/16 §22): phone, floor scan, paper, typed. */
export function entryMethod(e: { contractorSource: string | null; scanned: boolean; cardEntryId: string | null }) {
  if (e.cardEntryId) return 'paper' as const
  if (e.contractorSource === 'SIGNED_IN') return 'phone' as const
  if (e.scanned) return 'floor scan' as const
  return 'typed' as const
}

function whoOf(e: Prisma.WipEventGetPayload<{ select: typeof eventWho }>): Who {
  const how = entryMethod(e)
  const card = e.cardEntry?.card
  return { how: how === 'paper' && card ? `paper card ${card.transfer.transferNumber}${card.version > 1 ? ` (duplicate ${card.version})` : ''}` : how, by: e.createdBy.name, at: e.createdAt }
}

/** Something entered on a card row before: its count-in or its work, how, by whom, when, and the pieces. */
type Earlier = Who & { part: 'count-in' | 'work' | 'alteration'; received: number; done: number; alter: number; damaged: number; short: number }

/** A card row's history, and what card entries waiting for approval hold back from it. */
type RowHistory = { earlier: Earlier[]; heldIn: number; heldWork: number }

/** "60 done, 2 damaged". */
const piecesOf = (e: Earlier) =>
  [
    e.received && `${e.received} counted in`,
    e.done && `${e.done} ${e.part === 'alteration' ? 'put right' : 'done'}`,
    e.alter && `${e.alter} to alter`,
    e.damaged && `${e.damaged} damaged`,
    e.short && `${e.short} short`,
  ]
    .filter(Boolean)
    .join(', ')

/** "60 done — phone, by Ravi on 2026-12-13; 20 done — paper card …". */
const earlierWords = (es: Earlier[], days: FloorDays) => es.map((e) => `${piecesOf(e)} — ${e.how}, by ${e.by} on ${days.day(e.at)}`).join('; ')

/**
 * For each bundle on a card: what was entered on it already — its count-in, and the work entered at its
 * step since the card was printed, by phone, floor scan or card — and what card entries waiting for
 * approval hold back from it. A row takes several entries over time, each one new pieces (the owner,
 * 14 Dec 2026: 60 back today, 40 tomorrow); what is entered once is not entered again, because the floor
 * ledger's balance refuses more than is there (P1, P2).
 */
async function rowHistory(db: Db, t: CardTransfer, card: { id: string; createdAt: Date }, kind: FloorCardKind, bundleIds: string[]) {
  const [counts, works, waiting] = await Promise.all([
    db.wipEntry.findMany({
      where: { bundleId: { in: bundleIds }, qty: { gt: 0 }, event: { transferId: t.id, type: { in: ['RECEIVE', 'SHORT'] }, reversedAt: null } },
      orderBy: { createdAt: 'asc' },
      select: { bundleId: true, bucket: true, qty: true, event: { select: eventWho } },
    }),
    db.wipEntry.findMany({
      where: { bundleId: { in: bundleIds }, stepId: t.toStep.id, qty: { gt: 0 }, eventType: kind === 'ALTERATION' ? 'REWORK_DONE' : 'PROCESS', createdAt: { gt: card.createdAt }, event: { reversedAt: null } },
      orderBy: { createdAt: 'asc' },
      select: { bundleId: true, bucket: true, qty: true, event: { select: eventWho } },
    }),
    db.cardEntry.findMany({ where: { cardId: card.id, status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true, enteredById: true, figures: true } }),
  ])
  const typists = new Map((await db.user.findMany({ where: { id: { in: waiting.map((w) => w.enteredById) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
  const out = new Map<string, RowHistory>(bundleIds.map((id) => [id, { earlier: [], heldIn: 0, heldWork: 0 }]))
  const byEvent = new Map<string, Earlier>()
  const note = (bundleId: string, eventId: string, part: Earlier['part'], who: Who) => {
    const k = `${bundleId}|${eventId}`
    let e = byEvent.get(k)
    if (!e) {
      e = { ...who, part, received: 0, done: 0, alter: 0, damaged: 0, short: 0 }
      byEvent.set(k, e)
      out.get(bundleId)?.earlier.push(e)
    }
    return e
  }
  for (const c of counts) {
    const e = note(c.bundleId, c.event.id, 'count-in', whoOf(c.event))
    if (c.bucket === 'WIP') e.received += c.qty
    else e.short += c.qty
  }
  for (const w of works) {
    const e = note(w.bundleId, w.event.id, kind === 'ALTERATION' ? 'alteration' : 'work', whoOf(w.event))
    if (w.bucket === 'DONE') e.done += w.qty
    else if (w.bucket === 'REWORK') e.alter += w.qty
    else if (w.bucket === 'SHORT') e.short += w.qty
    else e.damaged += w.qty
  }
  // An entry waiting for approval holds back what it would count in and work, so it still goes in when approved.
  for (const p of waiting) {
    const who: Who = { how: 'this card, waiting for approval', by: typists.get(p.enteredById) ?? 'the office', at: p.createdAt, waiting: true }
    for (const l of ((p.figures as { lines?: PlanLine[] } | null)?.lines ?? []) as PlanLine[]) {
      const h = out.get(l.bundleId)
      if (!h) continue
      const w = worked(l)
      if (l.inQty) h.earlier.push({ ...who, part: 'count-in', received: l.inQty, done: 0, alter: 0, damaged: 0, short: 0 })
      if (w) h.earlier.push({ ...who, part: kind === 'ALTERATION' ? 'alteration' : 'work', received: 0, done: l.done, alter: l.alter, damaged: l.damaged, short: l.short + l.diffShort })
      h.heldIn += l.inQty
      h.heldWork += Math.max(0, w - l.inQty)
    }
  }
  return out
}

const NO_HISTORY: RowHistory = { earlier: [], heldIn: 0, heldWork: 0 }

/** What a card row can still take: count-in over what is on its way, work over what is in hand (or back to be put right). */
function rowRoom(r: { pending: number; inHand: number; rework: number }, h: RowHistory) {
  return { pending: Math.max(0, r.pending - h.heldIn), inHand: Math.max(0, r.inHand - h.heldWork), rework: Math.max(0, r.rework - h.heldWork) }
}

/** A card as the "Enter from card" screen shows it: the paper's rows in the paper's order, with what is locked. */
export async function cardView(db: Db, raw: string) {
  const code = parseCardCode(raw)
  const t = await findTransfer(db, code.number)
  refuseOffPremises(t)
  if (t.status === 'CANCELLED') throw new AppError(`${t.transferNumber} was cancelled.`, 409, 'CANCELLED')
  const card = await currentCard(db, t, code.kind, code.version)
  const ids = rowsOf(card).map((r) => r.bundleId)
  const days = await floorDays(db)
  const [held, history, reasons, settings, entries] = await Promise.all([
    balancesOf(db, t.moId),
    rowHistory(db, t, card, code.kind, ids),
    reasonKey(db),
    cardSettings(),
    db.cardEntry.findMany({
      where: { card: { transferId: t.id } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, status: true, workDate: true, createdAt: true, enteredById: true, bySize: true, signed: true, undoReason: true, card: { select: { version: true, kind: true } }, _count: { select: { events: true } } },
    }),
  ])
  const typists = new Map((await db.user.findMany({ where: { id: { in: entries.map((e) => e.enteredById) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
  const out = new Map(outRows(t, held, code.kind).map((r) => [r.bundleId, r]))
  const printed = new Map(rowsOf(card).map((r) => [r.bundleId, r.qty]))
  return {
    code: cardCode(t.transferNumber, code.kind, card.version),
    kind: code.kind,
    version: card.version,
    duplicate: card.version > 1 ? card.version : null,
    printedAt: card.createdAt,
    transfer: { id: t.id, number: t.transferNumber, moId: t.moId, moNumber: t.mo.moNumber, fromStep: t.fromStep.name, sentOn: t.dispatchDate },
    step: { id: t.toStep.id, name: t.toStep.name },
    contractor: cardContractor(t) ? { id: cardContractor(t)!.id, code: cardContractor(t)!.code, name: cardContractor(t)!.name } : null,
    rows: ids
      .map((id) => {
        const r = out.get(id)!
        const l = r.line
        const h = history.get(id) ?? NO_HISTORY
        const room = rowRoom(r, h)
        return {
          bundleId: id,
          code: l.bundle.code,
          short: shortBundle(l.bundle.code),
          bundleNo: l.bundle.bundleNo,
          sizeId: l.bundle.sizeId,
          size: l.bundle.size?.code ?? null,
          sizeSeq: l.bundle.size?.sequence ?? 0,
          printed: printed.get(id) ?? 0,
          sent: l.dispatchedQty,
          // What the row can still take, less what entries waiting for approval hold back.
          pending: room.pending,
          inHand: room.inHand,
          rework: room.rework,
          /** What was entered on the row before (P1, P2): it takes more entries, never the same pieces twice. */
          earlier: h.earlier.map((e) => ({ ...e, day: days.day(e.at), pieces: piecesOf(e) })),
        }
      })
      .sort((a, b) => a.bundleNo - b.bundleNo),
    reasons: reasons.map(({ no, id, name }) => ({ no, id, name })),
    fields: fieldsAt(readTemplate(t.toStep.operation?.captureFields), 'work'),
    settings: { lateDays: settings.lateDays, photoOnDifference: settings.photoOnDifference },
    entries: entries.map((e) => ({
      id: e.id,
      status: e.status,
      workDate: e.workDate,
      createdAt: e.createdAt,
      by: typists.get(e.enteredById) ?? '—',
      bySize: e.bySize,
      signed: e.signed,
      version: e.card.version,
      kind: e.card.kind,
      events: e._count.events,
      undoReason: e.undoReason,
    })),
  }
}

// ─── Entering a card ────────────────────────────────────────────

const cardRowSchema = z.object({
  bundleId: z.string().min(1),
  /** Counted in at the step: the "received" box. Blank when it was counted in already. */
  received: pcs.nullish(),
  done: pcs.default(0),
  /** Alteration: back to the same contractor to put right (P11). */
  alter: pcs.default(0),
  damaged: pcs.default(0),
  short: pcs.default(0),
  /** The reason number on the card, as the reason's id: for the row's damaged and short pieces. */
  reasonId: z.string().min(1).nullish(),
  /** What the contractor wrote as done, when the office counted differently (P5). */
  contractorDone: pcs.nullish(),
})

const cardSizeSchema = z.object({
  sizeId: z.string().min(1),
  received: pcs.nullish(),
  done: pcs.default(0),
  alter: pcs.default(0),
  damaged: pcs.default(0),
  short: pcs.default(0),
  reasonId: z.string().min(1).nullish(),
})

export const cardEntrySchema = z.object({
  card: z.string().trim().min(1, 'Scan the card or type its number'),
  workDate: z.coerce.date({ required_error: 'Enter the date written on the card', invalid_type_error: 'Enter the date written on the card' }),
  /** Who did the work: the card's contractor unless changed, with a reason (P9). */
  contractorId: z.string().min(1).nullish(),
  contractorChangeReason: z.string().trim().max(500).nullish(),
  /** The contractor signed or thumbed the card: confirmed in reports. */
  signed: z.boolean().default(false),
  rows: z.array(cardRowSchema).max(500).default([]),
  /** Totals per size, when the bundle tickets were lost (P3). */
  sizes: z.array(cardSizeSchema).max(100).default([]),
  /** Totals per size shared over all the contractor's open cards for the step (P4). */
  acrossCards: z.boolean().default(false),
  data: valuesField,
  /** A helper's name and the like (P10). */
  notes: z.string().trim().max(1000).nullish(),
  photoPath: z.string().trim().max(500).nullish(),
  /** The bundles left our premises: refused, they go on a job-work challan (P16). */
  offPremises: z.boolean().default(false),
  clientKey: z.string().trim().min(8).max(80).nullish(),
})
export type CardEntryInput = z.infer<typeof cardEntrySchema>

interface PlanLine {
  transferId: string
  transferNumber: string
  lineId: string
  bundleId: string
  code: string
  size: string | null
  inQty: number
  /** Counted in over what was sent: held as excess, not added (P6). */
  excess: number
  done: number
  alter: number
  damaged: number
  short: number
  /** The contractor wrote more done than the office counted: short against them until settled (P5). */
  diffShort: number
  contractorDone: number | null
  reasonId: string | null
}

const worked = (l: Pick<PlanLine, 'done' | 'alter' | 'damaged' | 'short' | 'diffShort'>) => l.done + l.alter + l.damaged + l.short + l.diffShort

/**
 * Works out what a card entry would record, bundle by bundle, and refuses what may not be:
 * an old version, goods off the premises, a work date out of bounds, a part entered already,
 * more worked than in hand. By size (P3, P4), totals are shared over the bundles of that size,
 * oldest first, and the split is shown before it is saved.
 */
export async function planEntry(tx: Tx, d: CardEntryInput, opts: { approving?: boolean } = {}) {
  const code = parseCardCode(d.card)
  const t = await findTransfer(tx, code.number)
  refuseOffPremises(t)
  if (d.offPremises) throw new AppError(OFF_PREMISES_WORDS, 409, 'OFF_PREMISES')
  if (t.status === 'CANCELLED') throw new AppError(`${t.transferNumber} was cancelled.`, 409, 'CANCELLED')
  await lockMo(tx, t.moId)
  const card = await currentCard(tx, t, code.kind, code.version)
  const kind = code.kind
  if (kind === 'ALTERATION' && d.sizes.length) throw new AppError('An alteration card is entered bundle by bundle.', 400, 'BY_SIZE_WORK_ONLY')
  if (d.rows.length && d.sizes.length) throw new AppError('Enter the card row by row, or as totals by size — not both.', 400, 'ROWS_AND_SIZES')

  // Who did it: the contractor the card names, the one the bundles were given to; another only with a reason (P9).
  const printed = cardContractor(t)
  const printedOn = printed?.id ?? null
  const contractorId = d.contractorId === undefined ? printedOn : (d.contractorId ?? null)
  if (contractorId !== printedOn && (d.contractorChangeReason ?? '').length < 5) {
    throw new AppError(
      `The card names ${printed ? `${printed.code} ${printed.name}` : 'no contractor'}. Say why the work is put down to ${contractorId ? 'another contractor' : 'nobody'}.`,
      400,
      'CONTRACTOR_REASON',
    )
  }
  if (contractorId && contractorId !== printedOn) {
    const c = await tx.contractor.findUnique({ where: { id: contractorId }, select: { isActive: true } })
    if (!c?.isActive) throw new AppError('That contractor is not in use.', 400, 'BAD_CONTRACTOR')
  }

  // The work date (P7): from the card; never after today. Days are the company's (Settings → Company).
  const settings = await cardSettings()
  const days = await floorDays(tx)
  const today = days.day(new Date())
  const workDay = workDayOf(d.workDate, days)
  if (workDay > today) throw new AppError(`The work date ${workDay} is after today. Enter the date written on the card.`, 400, 'WORK_DATE_AHEAD')

  // The cards whose bundles this entry may touch: this one, or — totals by size across cards (P4) —
  // every open work card at the same step.
  const pool: Array<{ t: CardTransfer; card: { id: string; createdAt: Date; rows: Prisma.JsonValue } }> = [{ t, card }]
  if (d.sizes.length && d.acrossCards) {
    const others = await tx.processTransfer.findMany({ where: { toStepId: t.toStep.id, status: { not: 'CANCELLED' }, vendorId: null, id: { not: t.id } }, select: transferSelect })
    for (const o of others) {
      const c = await latestCard(tx, o.id, 'WORK')
      if (c) pool.push({ t: o, card: c })
    }
  }
  const held = await balancesOf(tx, t.moId)
  // Each row: what it can still take, and what was entered on it before — its count-ins, its work.
  type Slot = { t: CardTransfer; line: CardLine; pending: number; inHand: number; rework: number; counted: Earlier[]; worked: Earlier[] }
  const slots: Slot[] = []
  for (const p of pool) {
    const ids = rowsOf(p.card).map((r) => r.bundleId)
    const history = await rowHistory(tx, p.t, p.card, kind, ids)
    const out = new Map(outRows(p.t, held, kind).map((r) => [r.bundleId, r]))
    for (const id of ids) {
      const r = out.get(id)
      if (!r) continue
      const h = history.get(id) ?? NO_HISTORY
      slots.push({ t: p.t, line: r.line, ...rowRoom(r, h), counted: h.earlier.filter((e) => e.part === 'count-in'), worked: h.earlier.filter((e) => e.part !== 'count-in') })
    }
  }
  const before = (es: Earlier[]) => earlierWords(es.slice(-3), days)
  const lineFor = (s: Slot): PlanLine => ({
    transferId: s.t.id,
    transferNumber: s.t.transferNumber,
    lineId: s.line.id,
    bundleId: s.line.bundleId,
    code: s.line.bundle.code,
    size: s.line.bundle.size?.code ?? null,
    inQty: 0,
    excess: 0,
    done: 0,
    alter: 0,
    damaged: 0,
    short: 0,
    diffShort: 0,
    contractorDone: null,
    reasonId: null,
  })

  const lines: PlanLine[] = []
  if (d.sizes.length) {
    // By size (P3): oldest bundles first; the count-in over what is still on its way, then the work
    // over what is in hand, done first.
    const sizes = await tx.size.findMany({ where: { id: { in: d.sizes.map((z) => z.sizeId) } }, select: { id: true, code: true } })
    const sizeCode = new Map(sizes.map((z) => [z.id, z.code]))
    for (const z of d.sizes) {
      const mine = slots.filter((s) => s.line.bundle.sizeId === z.sizeId).sort((a, b) => +a.line.bundle.createdAt - +b.line.bundle.createdAt || a.line.bundle.bundleNo - b.line.bundle.bundleNo)
      const name = `Size ${sizeCode.get(z.sizeId) ?? '?'}`
      if (!mine.length) throw new AppError(`${name}: no bundle of that size on ${d.acrossCards ? `the open cards at ${t.toStep.name}` : t.transferNumber}.`, 400, 'NO_SUCH_SIZE')
      const got = mine.map(lineFor)
      let toCount = z.received ?? 0
      if (toCount > 0) {
        for (const [i, s] of mine.entries()) {
          if (!toCount) break
          const n = Math.min(toCount, s.pending)
          got[i].inQty = n
          toCount -= n
        }
        if (toCount > 0) {
          const counted = mine.flatMap((s) => s.counted)
          if (counted.length) {
            // Pieces counted in before are not counted in again (P1, P2).
            throw new AppError(
              `${name}: ${z.received} entered as received, but only ${z.received! - toCount} ${z.received! - toCount === 1 ? 'is' : 'are'} still on the way. Counted in before: ${before(counted)}. Enter only the pieces counted in this time.`,
              409,
              'ALREADY_ENTERED',
            )
          }
          // More counted in than these cards sent: held as excess, not added (P6).
          got[got.length - 1].excess = toCount
        }
      }
      const parts: Array<'done' | 'alter' | 'damaged' | 'short'> = ['done', 'alter', 'damaged', 'short']
      for (const part of parts) {
        let left = z[part]
        for (const [i, s] of mine.entries()) {
          if (!left) break
          const room = s.inHand + got[i].inQty - worked(got[i])
          const n = Math.min(left, Math.max(0, room))
          got[i][part] += n
          left -= n
        }
        if (left > 0) {
          const inHand = mine.reduce((a, s, i) => a + s.inHand + got[i].inQty, 0)
          const workedBefore = mine.flatMap((s) => s.worked)
          const words = `${name}: ${z.done + z.alter + z.damaged + z.short} entered as worked, but only ${inHand} ${inHand === 1 ? 'is' : 'are'} in hand on ${d.acrossCards ? `the open cards at ${t.toStep.name}` : t.transferNumber}.`
          if (workedBefore.length) throw new AppError(`${words} Entered before: ${before(workedBefore)}. Enter only the pieces back this time: the same pieces are not entered twice.`, 409, 'ALREADY_ENTERED')
          throw new AppError(words, 400, 'MORE_THAN_IN_HAND')
        }
      }
      for (const g of got) g.reasonId = g.damaged + g.short > 0 ? (z.reasonId ?? null) : null
      lines.push(...got.filter((g) => g.inQty + g.excess + worked(g) > 0))
    }
  } else {
    const bySlot = new Map(slots.map((s) => [s.line.bundleId, s]))
    for (const r of d.rows) {
      const s = bySlot.get(r.bundleId)
      if (!s) {
        const b = await tx.productionBundle.findUnique({ where: { id: r.bundleId }, select: { code: true } })
        throw new AppError(`${b?.code ?? 'That bundle'} is not on ${cardCode(t.transferNumber, kind, card.version)}.`, 400, 'NOT_ON_CARD')
      }
      const l = lineFor(s)
      const code = s.line.bundle.code
      if (kind === 'ALTERATION') {
        if (r.received || r.alter || r.short) throw new AppError(`${code}: an alteration card records the pieces put right and those damaged.`, 400, 'ALTERATION_PARTS')
        if (r.done + r.damaged > s.rework) {
          const words = `${code}: ${r.done + r.damaged} entered, but ${s.rework} ${s.rework === 1 ? 'is' : 'are'} waiting to be put right at ${t.toStep.name}.`
          if (s.worked.length) throw new AppError(`${words} Entered before: ${before(s.worked)}. Enter only the pieces back this time: the same pieces are not entered twice.`, 409, 'ALREADY_ENTERED')
          throw new AppError(words, 400, 'MORE_THAN_IN_HAND')
        }
        l.done = r.done
        l.damaged = r.damaged
        l.reasonId = r.damaged ? (r.reasonId ?? null) : null
      } else {
        if (r.received != null && r.received > 0) {
          // A row is counted in over several entries, never the same pieces twice (P1, P2).
          if (s.counted.length && r.received > s.pending) {
            throw new AppError(
              s.pending
                ? `${code}: ${r.received} entered as received, but only ${s.pending} ${s.pending === 1 ? 'is' : 'are'} still on the way. Counted in before: ${before(s.counted)}. Enter only the pieces counted in this time.`
                : `${code}: everything sent was counted in already — ${before(s.counted)}. Nothing more is on its way, and the same pieces are not counted in twice.`,
              409,
              'ALREADY_ENTERED',
            )
          }
          l.inQty = Math.min(r.received, s.pending)
          l.excess = r.received - l.inQty
        }
        l.done = r.done
        l.alter = r.alter
        l.damaged = r.damaged
        l.short = r.short
        // The contractor's own figure beside the office count (P5): more written than counted is short against them.
        l.contractorDone = r.contractorDone ?? null
        l.diffShort = r.contractorDone != null && r.contractorDone > r.done ? r.contractorDone - r.done : 0
        l.reasonId = l.damaged + l.short + l.diffShort > 0 ? (r.reasonId ?? null) : null
        const inHand = s.inHand + l.inQty
        if (worked(l) > inHand && s.worked.length) {
          // More than is in hand, on a row with work entered before: the same pieces again (P1).
          throw new AppError(
            `${code}: ${worked(l)} entered as worked, but ${inHand} ${inHand === 1 ? 'is' : 'are'} in hand at ${t.toStep.name}. Entered before on this row: ${before(s.worked)}. Enter only the pieces back this time: the same pieces are not entered twice.`,
            409,
            'ALREADY_ENTERED',
          )
        }
        if (worked(l) > inHand) {
          throw new AppError(
            `${code}: ${worked(l)} entered as worked${l.diffShort ? ` (with ${l.diffShort} short against the contractor's figure)` : ''}, but ${inHand} ${inHand === 1 ? 'is' : 'are'} in hand at ${t.toStep.name}${s.pending - l.inQty > 0 ? `, ${s.pending - l.inQty} not counted in` : ''}.`,
            400,
            'MORE_THAN_IN_HAND',
          )
        }
      }
      if (l.inQty + l.excess + worked(l) > 0 || l.contractorDone != null) lines.push(l)
    }
  }
  if (!lines.some((l) => l.inQty + l.excess + worked(l) > 0)) throw new AppError('Nothing to enter: every box is blank or nought.', 400, 'NOTHING_ENTERED')

  // The work date is never before what the bundles last went through (P7).
  const touched = [...new Set(lines.map((l) => l.bundleId))]
  const last = await tx.wipEvent.findFirst({
    where: { reversedAt: null, type: { not: 'REVERSAL' }, entries: { some: { bundleId: { in: touched } } } },
    orderBy: { eventDate: 'desc' },
    select: { eventDate: true, type: true },
  })
  if (last && workDay < workDayOf(last.eventDate, days)) {
    throw new AppError(`The work date ${workDay} is before these bundles' last entry, on ${workDayOf(last.eventDate, days)}. Check the date on the card.`, 400, 'WORK_DATE_BEFORE')
  }
  const late = daysBetween(workDay, today) > settings.lateDays && !opts.approving
  const excess = lines.filter((l) => l.excess > 0).map((l) => ({ code: l.code, qty: l.excess }))
  // A difference on the card: the contractor's figure is not the office's, or pieces are damaged, short or over.
  const difference = lines.some((l) => (l.contractorDone != null && l.contractorDone !== l.done) || l.damaged + l.short + l.diffShort + l.excess > 0)
  const covers: CardCovers = { in: lines.filter((l) => l.inQty > 0).map((l) => l.bundleId), work: lines.filter((l) => worked(l) > 0).map((l) => l.bundleId) }
  return { t, card, kind, contractorId, lines, excess, difference, late, lateDays: settings.lateDays, photoOnDifference: settings.photoOnDifference, workDay, covers }
}

export type EntryPlan = Awaited<ReturnType<typeof planEntry>>

/** The split a card entry would make, for the screen to show before it is saved (P3). */
export function planSummary(p: EntryPlan) {
  return {
    code: cardCode(p.t.transferNumber, p.kind, p.card.version),
    late: p.late,
    lateDays: p.lateDays,
    difference: p.difference,
    excess: p.excess,
    lines: p.lines.map((l) => ({
      bundleId: l.bundleId,
      code: l.code,
      card: l.transferNumber,
      size: l.size,
      received: l.inQty,
      excess: l.excess,
      done: l.done,
      alter: l.alter,
      damaged: l.damaged,
      short: l.short + l.diffShort,
      contractorDone: l.contractorDone,
    })),
  }
}

/** Posts a planned entry through the floor's own functions, as the card's entry (docs/16 §22). */
async function postPlan(tx: Tx, entryId: string, p: EntryPlan, d: CardEntryInput, userId: string) {
  const note = [d.notes, `From card ${cardCode(p.t.transferNumber, p.kind, p.card.version)}`].filter(Boolean).join(' · ')
  await asPaperEntry({ cardEntryId: entryId, signed: d.signed }, async () => {
    // The count-in, card by card.
    const byTransfer = new Map<string, PlanLine[]>()
    for (const l of p.lines.filter((x) => x.inQty > 0)) byTransfer.set(l.transferId, [...(byTransfer.get(l.transferId) ?? []), l])
    for (const [transferId, ls] of byTransfer) {
      await receive(tx, transferId, receiveSchema.parse({ lines: ls.map((l) => ({ lineId: l.lineId, qty: l.inQty })), receivedAt: d.workDate, contractorId: p.contractorId, notes: note }), userId)
    }
    const work = p.lines.filter((l) => worked(l) > 0)
    if (!work.length) return
    if (p.kind === 'ALTERATION') {
      const putRight = work.filter((l) => l.done > 0)
      if (putRight.length) {
        await reworkDone(tx, p.t.moId, p.t.toStep.id, reworkDoneSchema.parse({ lines: putRight.map((l) => ({ bundleId: l.bundleId, qty: l.done, reworkStepId: p.t.toStep.id })), eventDate: d.workDate, contractorId: p.contractorId, notes: note }), userId)
      }
      const spoilt = work.filter((l) => l.damaged > 0)
      if (spoilt.length) {
        // Spoilt while being put right: out of the rework and among the damaged, waiting for a decision.
        const mo = await openMo(tx, p.t.moId)
        const step = stepOf(mo, p.t.toStep.id)
        await postEvent(tx, {
          moId: p.t.moId,
          type: 'DECIDE',
          stepId: step.id,
          eventDate: d.workDate,
          contractorId: p.contractorId,
          reason: `Spoilt while being put right · ${note}`,
          notes: d.notes ?? null,
          createdById: userId,
          moves: spoilt.flatMap((l) => [
            { stepId: step.id, bundleId: l.bundleId, bucket: 'REWORK' as const, qty: -l.damaged, reworkStepId: step.id },
            { stepId: step.id, bundleId: l.bundleId, bucket: 'DAMAGED' as const, qty: l.damaged, lossReasonId: l.reasonId },
          ]),
        })
      }
      return
    }
    await recordWork(
      tx,
      p.t.moId,
      p.t.toStep.id,
      workSchema.parse({
        lines: work.map((l) => ({
          bundleId: l.bundleId,
          done: l.done,
          damaged: l.damaged,
          rework: l.alter,
          short: l.short + l.diffShort,
          damagedReasonId: l.damaged ? l.reasonId : null,
          shortReasonId: l.short + l.diffShort ? l.reasonId : null,
        })),
        reworkStepId: work.some((l) => l.alter > 0) ? p.t.toStep.id : null,
        // Until the master has reasons, the card stands for the words.
        reason: work.some((l) => l.damaged + l.short + l.diffShort > 0) ? `As written on the card${work.some((l) => l.diffShort) ? '; the contractor wrote more done than was counted' : ''}` : null,
        eventDate: d.workDate,
        contractorId: p.contractorId,
        data: d.data ?? null,
        notes: note,
      }),
      userId,
    )
  })
}

/**
 * Enters a paper card (docs/16 §22). Late beyond the set days it waits for a supervisor (P7),
 * unless the one entering it may approve; otherwise it goes straight into the floor ledger.
 */
export async function enterCard(tx: Tx, d: CardEntryInput, by: { userId: string; mayApprove: boolean }) {
  if (d.clientKey) {
    const same = await tx.cardEntry.findUnique({ where: { clientKey: d.clientKey } })
    if (same) return { entry: same, duplicate: true, plan: null }
  }
  const p = await planEntry(tx, d)
  if (d.photoPath && !d.photoPath.startsWith(`floor-cards/${p.t.id}/`)) throw new AppError('That photo does not belong to this card.', 400, 'WRONG_DOCUMENT')
  if (p.photoOnDifference && p.difference && !d.photoPath) throw new AppError('This card shows a difference: attach a photo of it before saving.', 400, 'PHOTO_REQUIRED')
  const pending = p.late && !by.mayApprove
  const entry = await tx.cardEntry.create({
    data: {
      cardId: p.card.id,
      moId: p.t.moId,
      stepId: p.t.toStep.id,
      workDate: d.workDate,
      contractorId: p.contractorId,
      contractorChangeReason: p.contractorId !== (cardContractor(p.t)?.id ?? null) ? (d.contractorChangeReason ?? null) : null,
      signed: d.signed,
      bySize: d.sizes.length > 0,
      figures: { lines: p.lines, excess: p.excess, covers: p.covers, input: { ...d, workDate: d.workDate.toISOString() } } as unknown as Prisma.InputJsonValue,
      notes: d.notes ?? null,
      photoPath: d.photoPath ?? null,
      status: pending ? 'PENDING' : 'POSTED',
      enteredById: by.userId,
      approvedById: p.late && !pending ? by.userId : null,
      approvedAt: p.late && !pending ? new Date() : null,
      clientKey: d.clientKey ?? null,
    },
  })
  if (!pending) await postPlan(tx, entry.id, p, d, by.userId)
  return { entry, duplicate: false, plan: p }
}

/** A late entry approved by a supervisor (P7): checked again against the floor as it is now, then posted. */
export async function approveEntry(tx: Tx, entryId: string, by: { userId: string; mayApprove: boolean }) {
  if (!by.mayApprove) throw new AppError('A late card entry is approved by a production manager.', 403, 'NEEDS_APPROVAL')
  const e = await tx.cardEntry.findUnique({ where: { id: entryId } })
  if (!e) throw new AppError('That card entry was not found.', 404, 'NOT_FOUND')
  if (e.status !== 'PENDING') throw new AppError(e.status === 'POSTED' ? 'That card entry is already in.' : 'That card entry was withdrawn.', 409, 'NOT_PENDING')
  const d = cardEntrySchema.parse((e.figures as { input?: unknown })?.input)
  // Its own lock is lifted while it is checked again.
  await tx.cardEntry.update({ where: { id: e.id }, data: { status: 'UNDONE' } })
  const p = await planEntry(tx, d, { approving: true })
  await postPlan(tx, e.id, p, d, e.enteredById)
  return tx.cardEntry.update({
    where: { id: e.id },
    data: { status: 'POSTED', approvedById: by.userId, approvedAt: new Date(), figures: { lines: p.lines, excess: p.excess, covers: p.covers, input: (e.figures as { input?: unknown })?.input } as unknown as Prisma.InputJsonValue },
  })
}

/**
 * A card entered by mistake taken back (P19), while nothing it recorded has moved on: its work
 * undone, then its count-in. A waiting entry is simply withdrawn.
 */
export async function undoEntry(tx: Tx, entryId: string, reason: string, userId: string) {
  const e = await tx.cardEntry.findUnique({ where: { id: entryId }, select: { id: true, status: true, moId: true } })
  if (!e) throw new AppError('That card entry was not found.', 404, 'NOT_FOUND')
  if (e.status === 'UNDONE') throw new AppError('That card entry was already taken back.', 409, 'ALREADY_UNDONE')
  if (e.status === 'POSTED') {
    await lockMo(tx, e.moId)
    const events = await tx.wipEvent.findMany({ where: { cardEntryId: e.id, reversedAt: null, type: { not: 'REVERSAL' } }, orderBy: { createdAt: 'desc' }, select: { id: true, type: true, transferId: true } })
    const why = `Card entry taken back: ${reason}`
    for (const ev of events.filter((x) => x.type !== 'RECEIVE')) {
      try {
        await undoEvent(tx, ev.id, why, userId)
      } catch (err) {
        if (err instanceof AppError && err.code === 'NOT_ENOUGH_PIECES') throw new AppError('Some of what this card recorded has moved on since, so it stands. Undo the later entries first.', 409, 'MOVED_ON')
        throw err
      }
    }
    for (const ev of events.filter((x) => x.type === 'RECEIVE' && x.transferId)) {
      let out
      try {
        out = await reverseEvent(tx, ev.id, why, userId)
      } catch (err) {
        if (err instanceof AppError && err.code === 'NOT_ENOUGH_PIECES') throw new AppError('Some of what this card counted in has been worked on since, so it stands. Undo that work first.', 409, 'MOVED_ON')
        throw err
      }
      const back = new Map<string, number>()
      // The count-in as it was made: what it put in hand is what comes off the line's count.
      for (const x of out.event.entries) if (x.bucket === 'WIP' && x.qty > 0) back.set(x.bundleId, (back.get(x.bundleId) ?? 0) + x.qty)
      for (const [bundleId, n] of back) await tx.processTransferLine.updateMany({ where: { transferId: ev.transferId!, bundleId }, data: { receivedQty: { decrement: n } } })
      const after = await tx.processTransferLine.findMany({ where: { transferId: ev.transferId! } })
      const none = after.every((l) => l.receivedQty === 0 && l.shortQty === 0)
      const allIn = after.every((l) => l.dispatchedQty + l.excessQty - l.receivedQty - l.shortQty <= 0)
      await tx.processTransfer.update({
        where: { id: ev.transferId! },
        data: none ? { status: 'DISPATCHED', receivedAt: null, receivedBy: null } : { status: allIn ? (after.some((l) => l.shortQty > l.settledQty) ? 'DISCREPANCY' : 'RECEIVED') : 'PARTLY_RECEIVED' },
      })
    }
    await syncProgress(tx, e.moId)
  }
  return tx.cardEntry.update({ where: { id: e.id }, data: { status: 'UNDONE', undoneAt: new Date(), undoneById: userId, undoReason: reason } })
}

/** Card entries waiting for a supervisor, and the latest entered, for the screen's lists. */
export async function cardEntries(db: Db, opts: { status?: 'PENDING' | 'POSTED' | 'UNDONE' | null; take?: number }) {
  const rows = await db.cardEntry.findMany({
    where: opts.status ? { status: opts.status } : {},
    orderBy: { createdAt: 'desc' },
    take: Math.min(opts.take ?? 50, 200),
    select: {
      id: true,
      status: true,
      workDate: true,
      createdAt: true,
      enteredById: true,
      bySize: true,
      signed: true,
      undoReason: true,
      contractor: { select: { code: true, name: true } },
      card: { select: { version: true, kind: true, transfer: { select: { transferNumber: true, toStep: { select: { name: true } }, mo: { select: { moNumber: true } } } } } },
      figures: true,
    },
  })
  const users = new Map((await db.user.findMany({ where: { id: { in: rows.map((r) => r.enteredById) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
  return rows.map((r) => {
    const lines = ((r.figures as { lines?: PlanLine[] } | null)?.lines ?? []) as PlanLine[]
    return {
      id: r.id,
      status: r.status,
      workDate: r.workDate,
      createdAt: r.createdAt,
      by: users.get(r.enteredById) ?? '—',
      bySize: r.bySize,
      signed: r.signed,
      undoReason: r.undoReason,
      contractor: r.contractor ? `${r.contractor.code} ${r.contractor.name}` : null,
      code: cardCode(r.card.transfer.transferNumber, r.card.kind, r.card.version),
      step: r.card.transfer.toStep.name,
      moNumber: r.card.transfer.mo.moNumber,
      received: lines.reduce((s, l) => s + (l.inQty ?? 0), 0),
      done: lines.reduce((s, l) => s + (l.done ?? 0), 0),
      bundles: lines.length,
    }
  })
}

// ─── Recut (P12) ────────────────────────────────────────────────

export const recutSchema = z.object({
  bundleId: z.string().min(1),
  stepId: z.string().min(1),
  pieces: pcs.min(1, 'At least one piece'),
  /** The end-bit's sticker, scanned. */
  endBit: z.string().trim().min(1, 'Scan the end-bit the panel is cut from'),
  /** Fabric used from it. */
  metres: z.number().positive('Enter the fabric used').max(100),
  notes: z.string().trim().max(500).nullish(),
  clientKey: z.string().trim().min(8).max(80).nullish(),
})

const r3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * A panel damaged at a step cut again (P12): the cutter scans a same-shade end-bit — the bundle's
 * own roll where possible — and cuts a replacement. The piece goes back into its bundle, in hand at
 * the step; the fabric is used from that end-bit; and the trace records the recut. With no fabric of
 * the same shade the piece is rejected for shade instead.
 */
export async function recut(tx: Tx, d: z.infer<typeof recutSchema>, userId: string) {
  const bundle = await tx.productionBundle.findUnique({ where: { id: d.bundleId }, select: { id: true, code: true, moId: true, cuttingOrder: { select: { cutOrderNumber: true } } } })
  if (!bundle) throw new AppError('That bundle was not found.', 404, 'NOT_FOUND')
  const mo = await openMo(tx, bundle.moId)
  if (d.clientKey && (await tx.wipEvent.findUnique({ where: { clientKey: d.clientKey }, select: { id: true } }))) return { duplicate: true as const }
  const step = stepOf(mo, d.stepId)
  const held = await balancesOf(tx, mo.id)
  const damaged = held.filter((r) => r.stepId === step.id && r.bundleId === bundle.id && r.bucket === 'DAMAGED' && !r.vendorId).reduce((s, r) => s + r.qty, 0)
  if (d.pieces > damaged) throw new AppError(`${bundle.code}: ${damaged} damaged at ${step.name}, so ${d.pieces} cannot be recut.`, 409, 'NOT_ENOUGH_PIECES')

  const found = await tx.stockPackage.findFirst({ where: { OR: [{ code: d.endBit }, { barcode: d.endBit }] }, select: { id: true } })
  if (!found) throw new AppError(`No sticker ${d.endBit}.`, 404, 'NOT_FOUND')
  const pkg = await lockPackage(tx, found.id)
  if (pkg.status !== 'ON_FLOOR') throw new AppError(`${pkg.code} is not on the floor (${pkg.status.toLowerCase().replace('_', ' ')}). Issue it to cutting first.`, 409, 'NOT_ON_FLOOR')
  // The rolls the bundle was cut from: by its plies, else by its lay.
  const plies = await tx.traceLink.findMany({ where: { childKind: 'BUNDLE', childCode: bundle.code, parentKind: 'PACKAGE', reversedAt: null }, select: { parentCode: true } })
  const lay = bundle.cuttingOrder
    ? await tx.traceLink.findMany({ where: { childKind: 'LAY', childCode: bundle.cuttingOrder.cutOrderNumber, parentKind: 'PACKAGE', reversedAt: null }, select: { parentCode: true } })
    : []
  const rollCodes = [...new Set([...plies, ...lay].map((l) => l.parentCode))]
  const sameRoll = rollCodes.includes(pkg.code)
  if (!sameRoll) {
    const rolls = rollCodes.length ? await tx.stockPackage.findMany({ where: { code: { in: rollCodes } }, select: { code: true, itemId: true, lotNo: true } }) : []
    const sameShade = rolls.some((r) => r.itemId === pkg.itemId && (r.lotNo ?? '') === (pkg.lotNo ?? ''))
    if (!sameShade) {
      throw new AppError(
        `${pkg.code} is not the same shade as ${bundle.code}${rolls.length ? `, cut from ${rolls.map((r) => r.code).join(', ')}` : ''}. With no fabric of the same shade, reject the piece for shade (Decide → Rejected, reason Shade variation).`,
        409,
        'NOT_SAME_SHADE',
      )
    }
  }
  if (Number(pkg.qty) + 0.0005 < d.metres) throw new AppError(`${pkg.code} has ${Number(pkg.qty)} ${pkg.item.uom?.symbol ?? ''} left, less than ${d.metres}.`, 409, 'NOT_ENOUGH_FABRIC')

  // A stage done outside (embroidery): the new panel still needs that unit's work, so it waits with the
  // failed pieces, and "Back to the unit" sends it on a challan (owner, 23 Dec 2026). On our floor it is in hand.
  const outside = step.execution === 'OUTSOURCED'
  const event = await postEvent(tx, {
    moId: mo.id,
    type: 'RECUT',
    stepId: step.id,
    reason: `Recut from ${pkg.code}${sameRoll ? ' (its own roll)' : ' (same shade)'}: ${d.metres} ${pkg.item.uom?.symbol ?? 'm'}`,
    notes: d.notes ?? null,
    clientKey: d.clientKey ?? null,
    createdById: userId,
    moves: [
      { stepId: step.id, bundleId: bundle.id, bucket: 'DAMAGED', qty: -d.pieces },
      { stepId: step.id, bundleId: bundle.id, bucket: outside ? 'REJECTED' : 'WIP', qty: d.pieces },
    ],
  })
  const left = r3(Number(pkg.qty) - d.metres)
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: 'CONSUMED',
    qty: -d.metres,
    balanceAfter: left,
    warehouseId: pkg.warehouseId,
    referenceType: 'RECUT',
    referenceId: event.id,
    referenceNumber: bundle.code,
    notes: `${d.pieces} ${d.pieces === 1 ? 'panel' : 'panels'} recut for ${bundle.code} at ${step.name}`,
    userId,
    holderKind: pkg.holderKind,
    holderId: pkg.holderId,
    link: false,
  })
  await tx.stockPackage.update({ where: { id: pkg.id }, data: left > 0.0005 ? { qty: left } : { qty: 0, status: 'EMPTY', holderKind: null, holderId: null, heldSince: null } })
  await writeLinks(tx, [{ parentKind: 'PACKAGE', parentCode: pkg.code, childKind: 'BUNDLE', childCode: bundle.code, qty: d.metres, uom: pkg.item.uom?.symbol ?? 'm', eventType: 'RECUT', eventId: event.id }])
  await syncProgress(tx, mo.id)
  return { duplicate: false as const, event, sameRoll, left, code: bundle.code, endBit: pkg.code, step: step.name, outside }
}

export const undoRecutSchema = z.object({ reason: z.string().trim().min(5, 'Say why the recut is taken back').max(500) })

/**
 * A recut taken back (the owner, 14 Dec 2026), allowed while nothing has moved on: the recut piece is
 * not worked on since, and the end-bit not used since. The piece goes back among the damaged at its
 * step, the fabric back on the end-bit (on the floor with whoever held it), and the trace link is undone.
 */
export async function undoRecut(tx: Tx, eventId: string, reason: string, userId: string) {
  const ev = await tx.wipEvent.findUnique({ where: { id: eventId }, select: { id: true, type: true, moId: true, reversedAt: true, step: { select: { name: true } } } })
  if (!ev || ev.type !== 'RECUT') throw new AppError('That recut was not found.', 404, 'NOT_FOUND')
  if (ev.reversedAt) throw new AppError('That recut was already taken back.', 409, 'ALREADY_UNDONE')
  await lockMo(tx, ev.moId)
  const used = await tx.stockPackageMove.findFirst({ where: { referenceType: 'RECUT', referenceId: ev.id, type: 'CONSUMED' } })
  if (!used) throw new AppError('The end-bit of that recut was not found.', 404, 'NOT_FOUND')
  const pkg = await lockPackage(tx, used.packageId)
  // The end-bit is as the recut left it: what was left on it, where it was. A later use taken back since is no move.
  const leftOn = Number(used.balanceAfter)
  const asLeft =
    Math.abs(Number(pkg.qty) - leftOn) < 0.0005 &&
    (leftOn > 0.0005 ? pkg.status === 'ON_FLOOR' && pkg.holderKind === used.holderKind && pkg.holderId === used.holderId : pkg.status === 'EMPTY')
  if (!asLeft) {
    // A reprint or a corrected note is not a move of the cloth.
    const last = await tx.stockPackageMove.findFirst({ where: { packageId: pkg.id, type: { notIn: ['PRINTED', 'EDITED'] } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
    throw new AppError(`${pkg.code} has been used since the recut${last?.referenceNumber ? ` (${last.referenceNumber})` : ''}, so the recut stands. Take that back first.`, 409, 'ROLL_MOVED_ON')
  }
  // The piece first: refused once it has been worked on.
  try {
    await reverseEvent(tx, ev.id, `Recut taken back: ${reason}`, userId)
  } catch (err) {
    if (err instanceof AppError && err.code === 'NOT_ENOUGH_PIECES') throw new AppError(`The recut piece of ${used.referenceNumber ?? 'that bundle'} has been worked on since, so the recut stands. Undo that work first.`, 409, 'MOVED_ON')
    throw err
  }
  const metres = r3(-Number(used.qty))
  const back = r3(Number(pkg.qty) + metres)
  const holder = { kind: used.holderKind, id: used.holderId }
  await tx.stockPackage.update({
    where: { id: pkg.id },
    data: pkg.status === 'EMPTY' ? { qty: back, status: 'ON_FLOOR', holderKind: holder.kind, holderId: holder.id, heldSince: new Date() } : { qty: back },
  })
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: 'CORRECTED',
    qty: metres,
    balanceAfter: back,
    warehouseId: pkg.warehouseId,
    referenceType: 'RECUT_UNDO',
    referenceId: ev.id,
    referenceNumber: used.referenceNumber,
    notes: `Recut for ${used.referenceNumber ?? 'a bundle'} taken back (${reason}): ${metres} ${pkg.item.uom?.symbol ?? 'm'} back on the end-bit`,
    userId,
    holderKind: holder.kind,
    holderId: holder.id,
    link: false,
  })
  const at = (await tx.wipEvent.findUniqueOrThrow({ where: { id: ev.id }, select: { reversedAt: true } })).reversedAt ?? new Date()
  await reverseLinks(tx, 'RECUT', [ev.id], { at })
  await syncProgress(tx, ev.moId)
  return { code: used.referenceNumber ?? '', endBit: pkg.code, metres, unit: pkg.item.uom?.symbol ?? 'm', step: ev.step?.name ?? '' }
}

// ─── The lay sheet (docs/16 §22, cutting) ───────────────────────

/** A size's share of the lay as planned: { sizeId or code → pieces }, as the cutting issue keeps it. */
const plannedSizes = (raw: Prisma.JsonValue | null) => {
  if (!raw || typeof raw !== 'object') return new Map<string, number>()
  const out = new Map<string, number>()
  const rows = Array.isArray(raw) ? raw : Object.entries(raw).map(([k, v]) => ({ sizeId: k, qty: v }))
  for (const r of rows as Array<Record<string, unknown>>) {
    const id = String(r.sizeId ?? r.size ?? r.code ?? '')
    const n = Number(r.qty ?? r.pieces ?? r.planned ?? 0)
    if (id && Number.isFinite(n)) out.set(id, (out.get(id) ?? 0) + n)
  }
  return out
}

/**
 * What the lay sheet prints for a cutting issue: the rolls the cutter may lay — this order's fabric on
 * the floor, held by the cutter or the cutting department — with blank boxes for plies, end-bit and
 * damage on each, and the order's sizes with blank boxes for the pieces cut. The office enters the
 * lay from it; a roll laid that is not on the sheet is added by scanning its sticker (P21).
 */
export async function laySheetData(db: Db, cuttingOrderId: string) {
  const cut = await db.cuttingOrder.findUnique({
    where: { id: cuttingOrderId },
    select: {
      id: true,
      cutOrderNumber: true,
      cutDate: true,
      status: true,
      moId: true,
      cutterName: true,
      ratio: true,
      markerLength: true,
      lotNo: true,
      plannedPieces: true,
      plannedBreakup: true,
      fabricItemId: true,
      fabricItem: { select: { code: true, name: true, uom: { select: { symbol: true } } } },
      mo: { select: { moNumber: true, steps: { where: { kind: 'CUTTING' }, select: { departmentId: true }, take: 1 } } },
      moLine: { select: { color: true, style: { select: { code: true, name: true } }, sizes: { select: { sizeId: true, qty: true, size: { select: { code: true, sequence: true } } } } } },
    },
  })
  if (!cut) throw new AppError('That cutting issue was not found.', 404, 'NOT_FOUND')
  if (cut.status === 'COMPLETED' || cut.status === 'CANCELLED') throw new AppError(`${cut.cutOrderNumber} is ${cut.status.toLowerCase()}: nothing is left with the cutter to receive.`, 409, 'NOT_OPEN')
  const cutter = cut.cutterName ? await db.contractor.findFirst({ where: { name: { equals: cut.cutterName, mode: 'insensitive' }, isActive: true }, select: { id: true, code: true, name: true } }) : null
  const dept = cut.mo.steps[0]?.departmentId ?? null
  const holders: Prisma.StockPackageWhereInput[] = []
  if (cutter) holders.push({ holderKind: 'CONTRACTOR', holderId: cutter.id })
  if (dept) holders.push({ holderKind: 'DEPARTMENT', holderId: dept })
  // The rolls handed over with this issue, when it had any (24 Dec 2026: the Cutting Sheet is the issue's own); else, as
  // before, every roll of the fabric with the cutter or with cutting for the order.
  const handed = [
    ...new Set(
      (await db.stockPackageMove.findMany({ where: { referenceType: CUT_ISSUE_REF, referenceId: cut.id, type: 'HANDED_OVER' }, select: { packageId: true } })).map((m) => m.packageId),
    ),
  ]
  const rolls = holders.length || handed.length
    ? await db.stockPackage.findMany({
        where: handed.length
          ? { id: { in: handed }, status: 'ON_FLOOR', openHandoverId: null }
          : { status: 'ON_FLOOR', heldForMoId: cut.moId, openHandoverId: null, ...(cut.fabricItemId ? { itemId: cut.fabricItemId } : {}), OR: holders },
        orderBy: { code: 'asc' },
        select: { code: true, qty: true, lotNo: true, holderKind: true, item: { select: { uom: { select: { symbol: true } } } } },
      })
    : []
  const planned = plannedSizes(cut.plannedBreakup)
  const sizes = [...(cut.moLine?.sizes ?? [])]
    .sort((a, b) => (a.size?.sequence ?? 0) - (b.size?.sequence ?? 0))
    .map((s) => ({ sizeId: s.sizeId, size: s.size?.code ?? '—', ordered: s.qty, planned: planned.get(s.sizeId ?? '') ?? planned.get(s.size?.code ?? '') ?? null }))
  const settings = await cardSettings()
  return {
    code: cut.cutOrderNumber,
    cut: {
      number: cut.cutOrderNumber,
      moNumber: cut.mo.moNumber,
      date: cut.cutDate,
      style: cut.moLine ? `${cut.moLine.style.code} · ${cut.moLine.color}` : null,
      styleName: cut.moLine?.style.name ?? null,
      fabric: cut.fabricItem ? `${cut.fabricItem.code} ${cut.fabricItem.name}` : null,
      cutter: cutter ? `${cutter.code} ${cutter.name}` : (cut.cutterName ?? null),
      ratio: cut.ratio,
      markerLength: cut.markerLength == null ? null : Number(cut.markerLength),
      lotNo: cut.lotNo,
      plannedPieces: cut.plannedPieces,
    },
    rolls: rolls.map((r) => ({ code: r.code, qty: Number(r.qty), unit: r.item.uom?.symbol ?? '', lotNo: r.lotNo, with: r.holderKind === 'CONTRACTOR' ? 'cutter' : 'cutting' })),
    sizes,
    reasons: (await lossReasonsFor(db as Tx, 'FABRIC')).map((r, i) => ({ no: i + 1, name: r.name })),
    secondLanguage: settings.secondLanguage === 'none' ? null : settings.secondLanguage,
  }
}

/** For the recut screen (P12): a bundle by its code, and the steps where it has damaged pieces. */
export async function recutOptions(db: Db, code: string) {
  const bundle = await db.productionBundle.findFirst({ where: { code: code.trim() }, select: { id: true, code: true, moId: true, mo: { select: { moNumber: true } } } })
  if (!bundle) throw new AppError(`No bundle ${code.trim()}.`, 404, 'NOT_FOUND')
  const held = await balancesOf(db, bundle.moId)
  const steps = await db.mOStep.findMany({ where: { moId: bundle.moId }, orderBy: { sequence: 'asc' }, select: { id: true, name: true } })
  const recuts = await db.wipEvent.findMany({
    where: { type: 'RECUT', reversedAt: null, entries: { some: { bundleId: bundle.id } } },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: { id: true, createdAt: true, reason: true, step: { select: { name: true } }, createdBy: { select: { name: true } }, entries: { where: { bundleId: bundle.id, bucket: 'WIP' }, select: { qty: true } } },
  })
  return {
    bundleId: bundle.id,
    code: bundle.code,
    moNumber: bundle.mo.moNumber,
    /** Recuts of the bundle that stand, each with Take back (the owner, 14 Dec 2026). */
    recuts: recuts.map((r) => ({ id: r.id, at: r.createdAt, step: r.step?.name ?? '', pieces: r.entries.reduce((s, e) => s + e.qty, 0), what: r.reason, by: r.createdBy.name })),
    steps: steps
      .map((s) => ({ stepId: s.id, name: s.name, damaged: held.filter((r) => r.stepId === s.id && r.bundleId === bundle.id && r.bucket === 'DAMAGED' && !r.vendorId).reduce((a, r) => a + r.qty, 0) }))
      .filter((s) => s.damaged > 0),
  }
}
