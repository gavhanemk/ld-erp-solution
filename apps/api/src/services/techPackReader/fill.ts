import type { Prisma, SampleTechPackRead } from '@prisma/client'
import { z } from 'zod'
import {
  applyFill,
  emptyTechPackContent,
  normaliseSpec,
  normaliseTechPackContent,
  planFill,
  type FillContext,
  type FillPlan,
  type FillResult,
  type TechPackContent,
} from '@ld-erp/shared'
import { AppError } from '../../middleware/errorHandler'
import type { AuthRequest } from '../../middleware/auth'
import { techPackContentSchema, type techPackFillSchema } from '../../schemas/sampling.schemas'
import { actOnSample, sampleDetail, type SampleAfterCommit } from '../sampling.service'
import { saveTechPackDraft } from '../sampleTechPack.service'
import { viewOf, type ReadView } from './read'

/**
 * Fill, and the checklist ticks (LD-550): what a read tech pack writes into the
 * sample once the merchandiser has reviewed it. Fill runs in the caller's one
 * transaction, under the request's lock, and goes through the same code that
 * the screens use (UPDATE_REQUEST, SAVE_DRAFT, saveTechPackDraft), so each part
 * keeps its own checks and any refusal rolls all of it back.
 */

type Tx = Prisma.TransactionClient
type Actor = NonNullable<AuthRequest['user']>

/** The tech pack form's start content, from the browser, for a request that has no draft yet. */
export const techPackPlanSchema = z.object({ techPackStart: techPackContentSchema.nullable() }).strict()

/** A sample action Fill ran: what the audit trail names, as `/:id/actions` names it. */
export interface FillRan {
  action: 'UPDATE_REQUEST' | 'SAVE_DRAFT'
  version: number
  roundId: string | null
}
export interface FillDone {
  /** The sample after the last sample action, or as it is when none ran. */
  request: Awaited<ReturnType<typeof actOnSample>>
  read: ReadView
  ran: FillRan[]
}

const fileGone = () => new AppError('That file is no longer on this request.', 404, 'NOT_FOUND')
// The sentences the sample already says: UPDATE_REQUEST, saveTechPackDraft and the read.
const CANCELLED = 'This request is cancelled.'
const HANDOVER = 'This request has a production handover. Its details are now frozen.'

const sampleSelect = {
  number: true,
  version: true,
  deletedAt: true,
  cancelledAt: true,
  title: true,
  customerId: true,
  brandId: true,
  buyerRef: true,
  owner: true,
  brief: true,
  requiredAt: true,
  buyerStyleRef: true,
  season: true,
  garmentCategory: true,
  style: { select: { code: true } },
  rounds: {
    orderBy: { revision: 'desc' as const },
    select: { id: true, revision: true, state: true, specification: true, handover: true },
  },
} satisfies Prisma.SampleRequestSelect
type Sample = Prisma.SampleRequestGetPayload<{ select: typeof sampleSelect }>

async function loadSample(tx: Tx, requestId: string): Promise<Sample> {
  const row = await tx.sampleRequest.findUnique({ where: { id: requestId }, select: sampleSelect })
  if (!row) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
  if (row.deletedAt) throw new AppError(`${row.number} is in the recycle bin.`, 404, 'SAMPLE_BINNED')
  return row
}

/** The read, and the file it was made from, both still on this request. */
async function keptRead(
  tx: Tx,
  requestId: string,
  readId: string
): Promise<{ row: SampleTechPackRead; fileName: string }> {
  const row = await tx.sampleTechPackRead.findFirst({ where: { id: readId, requestId } })
  const file = row
    ? await tx.sampleAttachment.findFirst({ where: { id: row.attachmentId, requestId }, select: { fileName: true } })
    : null
  if (!row || !file) throw fileGone()
  return { row, fileName: file.fileName }
}

/** The tech pack form's draft, or null when none has been saved. */
async function draftContent(tx: Tx, requestId: string): Promise<TechPackContent | null> {
  const draft = await tx.sampleTechPack.findUnique({ where: { requestId_version: { requestId, version: 0 } } })
  return draft ? normaliseTechPackContent(draft.content) : null
}

/** Each season used in Styles once, however it is capitalised, A to Z: what the request form suggests. */
async function usedSeasons(tx: Tx): Promise<string[]> {
  const styles = await tx.style.findMany({ where: { isActive: true }, select: { season: true } })
  const seen = new Map<string, string>()
  for (const { season } of styles) {
    const text = season?.trim()
    if (text && !seen.has(text.toLowerCase())) seen.set(text.toLowerCase(), text)
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b))
}

/** What Fill works from, in the state the sample is in now. */
async function contextOf(tx: Tx, sample: Sample, techPack: TechPackContent): Promise<FillContext> {
  const latest = sample.rounds[0]
  const spec = normaliseSpec(latest.specification)
  const garmentTypes = await tx.dropdownValue.findMany({
    where: { list: 'GARMENT_TYPE', isActive: true },
    select: { label: true },
    orderBy: { label: 'asc' },
  })
  return {
    request: {
      buyerStyleRef: sample.buyerStyleRef,
      season: sample.season,
      garmentCategory: sample.garmentCategory,
      brief: sample.brief,
      styleCode: sample.style?.code ?? null,
    },
    frozen: sample.cancelledAt ? CANCELLED : sample.rounds.some((r) => r.handover) ? HANDOVER : null,
    round: {
      revision: latest.revision,
      state: latest.state,
      constructionRows: spec.constructionRows,
      construction: spec.construction,
    },
    techPack,
    garmentTypes: garmentTypes.map((g) => g.label),
    seasons: await usedSeasons(tx),
  }
}

/**
 * The context for a request as it is in the database: the existing tech pack
 * draft, or `techPackStart` when there is none (the empty form when that is null too).
 * A binned request is refused here, before anything is planned.
 */
export async function fillContext(tx: Tx, requestId: string, techPackStart: TechPackContent | null): Promise<FillContext> {
  const sample = await loadSample(tx, requestId)
  const draft = await draftContent(tx, requestId)
  return contextOf(tx, sample, draft ?? (techPackStart ? normaliseTechPackContent(techPackStart) : emptyTechPackContent()))
}

/** The review list for a kept read, built from the database, so the screen and Fill always agree. */
export async function planOfRead(
  tx: Tx,
  requestId: string,
  readId: string,
  techPackStart: TechPackContent | null
): Promise<FillPlan> {
  const ctx = await fillContext(tx, requestId, techPackStart)
  const { row } = await keptRead(tx, requestId, readId)
  return planFill(viewOf(row).reading, ctx)
}

/**
 * Writes the ticked values of a kept read into the request, the latest round's
 * specification draft and the tech pack form's draft, all in the caller's
 * transaction. Any refusal throws, and the caller's rollback takes everything.
 */
export async function fillFromRead(
  tx: Tx,
  requestId: string,
  readId: string,
  d: z.infer<typeof techPackFillSchema>,
  actor: Actor,
  after: SampleAfterCommit
): Promise<FillDone> {
  await tx.$queryRaw`SELECT id FROM ld_erp.sample_requests WHERE id = ${requestId} FOR UPDATE`
  const sample = await loadSample(tx, requestId)
  const { row: kept, fileName } = await keptRead(tx, requestId, readId)
  if (kept.appliedAt)
    throw new AppError('This read was already filled. Read again to fill once more.', 409, 'READ_ALREADY_FILLED')
  // Checked here as well as by the sample actions: a Fill that writes only the tech pack form runs none.
  if (sample.version !== d.version)
    throw new AppError('This sample changed in another window. Refresh it before saving.', 409, 'STALE_SAMPLE')
  const draft = await draftContent(tx, requestId)
  if (!draft && !d.techPackStart)
    throw new AppError('Open the tech pack once, then Fill again.', 400, 'TECH_PACK_START_NEEDED')
  const ctx = await contextOf(tx, sample, draft ?? normaliseTechPackContent(d.techPackStart))

  let result: FillResult
  try {
    result = applyFill(viewOf(kept).reading, ctx, d.ticked)
  } catch (e) {
    throw new AppError(e instanceof Error ? e.message : 'Fill was refused.', 409, 'FILL_REFUSED')
  }
  // A Fill that writes nothing would use the read up for no reason.
  if (!result.applied.length) throw new AppError('Nothing is ticked to fill.', 400, 'NOTHING_TO_FILL')

  const latest = sample.rounds[0]
  const ran: FillRan[] = []
  let request: Awaited<ReturnType<typeof actOnSample>> | null = null
  if (result.request) {
    // The fields Fill does not change are left out: what is left out is unchanged, and a request that has
    // its style would otherwise be refused for a season or garment type that Fill never touched.
    const r = result.request
    request = await actOnSample(
      tx,
      requestId,
      {
        version: d.version,
        action: 'UPDATE_REQUEST',
        data: {
          title: sample.title,
          customerId: sample.customerId,
          brandId: sample.brandId,
          buyerRef: sample.buyerRef ?? '',
          owner: sample.owner,
          brief: r.brief ?? sample.brief,
          requiredAt: sample.requiredAt?.toISOString().slice(0, 10) ?? null,
          ...(r.buyerStyleRef !== undefined ? { buyerStyleRef: r.buyerStyleRef } : {}),
          ...(r.season !== undefined ? { season: r.season } : {}),
          ...(r.garmentCategory !== undefined ? { garmentCategory: r.garmentCategory } : {}),
          reason: `Filled from the buyer’s tech pack ${fileName}`,
        },
      },
      actor,
      after
    )
    ran.push({ action: 'UPDATE_REQUEST', version: request.version, roundId: after.eventRoundId ?? null })
  }
  if (result.spec) {
    request = await actOnSample(
      tx,
      requestId,
      {
        version: request?.version ?? d.version,
        roundId: latest.id,
        action: 'SAVE_DRAFT',
        data: { constructionRows: result.spec.constructionRows, construction: result.spec.construction },
      },
      actor,
      after
    )
    ran.push({ action: 'SAVE_DRAFT', version: request.version, roundId: after.eventRoundId ?? null })
  }
  if (result.techPack)
    await saveTechPackDraft(
      tx,
      requestId,
      { roundId: latest.id, content: techPackContentSchema.parse(result.techPack), base: d.techPackBase },
      actor
    )

  const read = await tx.sampleTechPackRead.update({
    where: { id: kept.id },
    data: {
      applied: result.applied as unknown as Prisma.InputJsonValue,
      appliedAt: new Date(),
      appliedByName: actor.name,
    },
  })
  return { request: request ?? (await sampleDetail(tx, requestId, { pool: true })), read: viewOf(read), ran }
}

/**
 * Keeps the checklist's ticks on the read, so the next person sees them. Only
 * the lines the read's checklist has can be ticked. It works whether or not the
 * read was filled; a cancelled or binned request is left alone.
 *
 * The checklist is worked out again from what the system holds now, so a line
 * can leave it once its work is done (a Garment Type added to Dropdown Lists).
 * A key that was saved on this read and has left the checklist is dropped from
 * the list, not refused: the person did what it said, and must still be able to
 * tick the next line. Only a key that is new and not listed is refused.
 */
export async function saveChecklist(tx: Tx, requestId: string, readId: string, done: string[]): Promise<ReadView> {
  await tx.$queryRaw`SELECT id FROM ld_erp.sample_requests WHERE id = ${requestId} FOR UPDATE`
  const sample = await loadSample(tx, requestId)
  if (sample.cancelledAt) throw new AppError(CANCELLED, 409, 'SAMPLE_RULE')
  const { row } = await keptRead(tx, requestId, readId)
  // The checklist does not depend on the tech pack form, so no start content is needed.
  const ctx = await contextOf(tx, sample, (await draftContent(tx, requestId)) ?? emptyTechPackContent())
  const view = viewOf(row)
  const lines = new Set(planFill(view.reading, ctx).checklist.map((c) => c.key))
  const before = new Set(view.checklistDone)
  // The sentence never names the key: it is an internal id, and says nothing to the person.
  if (done.some((key) => !lines.has(key) && !before.has(key)))
    throw new AppError("That line is no longer on this read's checklist. Open the read again.", 400, 'UNKNOWN_CHECKLIST_KEY')
  const saved = await tx.sampleTechPackRead.update({
    where: { id: row.id },
    data: { checklistDone: [...new Set(done.filter((key) => lines.has(key)))] },
  })
  return viewOf(saved)
}
