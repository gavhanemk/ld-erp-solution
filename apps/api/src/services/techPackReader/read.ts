import OpenAI, { APIConnectionError, APIConnectionTimeoutError, APIError, APIUserAbortError, OpenAIError } from 'openai'
import type { Prisma, SampleTechPackRead } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import {
  checkReading,
  emptyReading,
  parseModelText,
  ReadingUnusable,
  TECH_PACK_READING_JSON_SCHEMA,
  TECH_PACK_READING_PROMPT,
  type TechPackReading,
} from '@ld-erp/shared'
import { AppError } from '../../middleware/errorHandler'
import { logger } from '../../utils/logger'
import type { AuthRequest } from '../../middleware/auth'
import { getReaderConfig } from '../../lib/aiConfig'
import { readObjectBytes } from '../../lib/storage'
import { OPENROUTER_BASE, resolveReaderModel } from './models'

/**
 * Reading a buyer's tech pack file with an AI model through OpenRouter (LD-550):
 * take the file from storage, send it, check the answer, keep it as a row in
 * sample_tech_pack_reads. Nothing here fills the sample; that is the merchandiser's
 * press of Fill, later. Every read is a new row, so Read again keeps the earlier one.
 */

type Actor = NonNullable<AuthRequest['user']>

/** Bigger files are not sent: they cost more, and most models take less. */
export const READ_MAX_BYTES = 20 * 1024 * 1024
/** The room the model has for its answer; an answer that runs out of it is not used. */
export const READ_MAX_TOKENS = 8000
/** Read once, at load; the checks shorten it. */
export const READ_TIMEOUT_MS = Number(process.env.TECH_PACK_READ_TIMEOUT_MS) || 150_000

export interface ReadView {
  id: string
  attachmentId: string
  model: string
  reading: TechPackReading
  checklistDone: string[]
  applied: unknown | null
  costUsd: number | null
  seconds: number
  readByName: string
  createdAt: string
  appliedAt: string | null
  appliedByName: string | null
}

// ── The file ────────────────────────────────────────────────────────────────

const TYPE_OF_MIME = new Map([
  ['application/pdf', 'application/pdf'],
  ['image/jpeg', 'image/jpeg'],
  ['image/jpg', 'image/jpeg'],
  ['image/png', 'image/png'],
])
const TYPE_OF_EXTENSION = new Map([
  ['pdf', 'application/pdf'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
])
/** Types that say nothing about the file: the name is then all there is to go by. */
const GENERIC_MIME = new Set(['', 'application/octet-stream', 'binary/octet-stream'])

/** PDF, JPG or PNG as the type the model is sent, or null for any other file. */
function readableType(mimeType: string | null, fileName: string): string | null {
  const mime = (mimeType ?? '').split(';')[0].trim().toLowerCase()
  if (!GENERIC_MIME.has(mime)) return TYPE_OF_MIME.get(mime) ?? null
  const extension = /\.([a-z0-9]+)\s*$/i.exec(fileName)?.[1].toLowerCase()
  return (extension && TYPE_OF_EXTENSION.get(extension)) || null
}

// ── What is said when it does not work ──────────────────────────────────────

const SAYS = {
  credit: 'The OpenRouter key is out of credit.',
  limited: 'OpenRouter is limiting requests. Try again in a minute.',
  timeout: 'The model took longer than 2 minutes and was stopped.',
  unusable: "The model's answer could not be used. Try Read again, or pin another model.",
  cutOff: "The model's answer was cut off. Try Read again, or pin another model.",
  server: 'The read failed on the server. It has been logged; tell the admin if it happens again.',
}

const fileGone = () => new AppError('That file is no longer on this request.', 404, 'NOT_FOUND')
const tooBig = () => new AppError('Files over 20 MB cannot be read.', 400, 'FILE_TOO_BIG')
/** Our own sentence and the model it was about; never what OpenRouter said, which can echo the key. */
const aboutModel = (sentence: string, modelId: string, code: string, status = 502) =>
  new AppError(`${sentence} (model: ${modelId})`, status, code)

/** OpenRouter refused because no provider that keeps no data is left. Only its own words about the data policy say so. */
const DATA_POLICY = /data policy|data collection|privacy/i
/** OpenRouter had no provider for the request: for example none that takes strict JSON or a PDF as it is sent. */
const NO_PROVIDER = /no endpoints|no available provider|no provider/i

/**
 * What went wrong at OpenRouter, in a sentence of ours. Only the SDK's own
 * errors come here; anything else is a bug in this server and is not turned
 * into advice to try again.
 */
function providerError(e: OpenAIError, modelId: string): AppError {
  if (e instanceof APIConnectionTimeoutError || e instanceof APIUserAbortError)
    return aboutModel(SAYS.timeout, modelId, 'READ_TIMEOUT', 504)
  if (e instanceof APIError && typeof e.status === 'number') {
    const status = e.status
    // Never tried again with data collection allowed. Said only when OpenRouter says it was the data policy:
    // a claim that the file was not sent because of privacy must not be made about any other refusal.
    if (DATA_POLICY.test(e.message))
      return new AppError(
        `No provider of ${modelId} promises not to keep the file, so it was not sent. Pin another model in Settings → Assistant.`,
        502,
        'READ_NO_PROVIDER',
      )
    if (status === 402) return aboutModel(SAYS.credit, modelId, 'READ_NO_CREDIT')
    if (status === 403 || status === 429) return aboutModel(SAYS.limited, modelId, 'READ_RATE_LIMITED')
    if (status === 401)
      return aboutModel('OpenRouter did not accept the key. An admin can replace it in Settings → Assistant.', modelId, 'READ_KEY_REFUSED')
    if ((status === 404 || status === 400 || status === 503) && NO_PROVIDER.test(e.message))
      return new AppError(
        `No provider of ${modelId} can read this file with the settings the reader needs. Pin another model in Settings → Assistant.`,
        502,
        'READ_NO_CAPABLE_PROVIDER',
      )
    if (status === 404)
      return new AppError(`OpenRouter does not know ${modelId}. Pin another model in Settings → Assistant.`, 502, 'READ_NO_MODEL')
    if (status >= 500)
      return aboutModel(`OpenRouter answered with an error (${status}). Try Read again in a minute.`, modelId, 'READ_PROVIDER_ERROR')
    return aboutModel(`OpenRouter refused the request (error ${status}). Try Read again, or pin another model.`, modelId, 'READ_REFUSED')
  }
  if (e instanceof APIConnectionError)
    return aboutModel('Could not reach OpenRouter. Try Read again in a minute.', modelId, 'READ_UNREACHABLE')
  return aboutModel('The read failed. Try Read again in a minute.', modelId, 'READ_FAILED')
}

/**
 * One line in the server's log for a read that failed at the call: the sentence
 * on the screen says what to do, this says what happened. Anything that went
 * wrong while talking to OpenRouter can quote the key (an invalid-header error
 * repeats the Authorization value, a body that would not parse repeats the
 * start of it), so the key is taken out of every part, and of its pieces, before
 * any part is cut short. The request and the file are never written.
 */
export function logFailedRead(e: unknown, modelId: string, key: string): void {
  // A SyntaxError is the parser rejecting a body that came from upstream, and V8 quotes about ten characters of that
  // body in its message. If a proxy echoed the key, that is a piece of it, too short to be matched and taken out
  // below. So nothing of it is logged but its class.
  if (e instanceof SyntaxError) {
    logger.error(`Tech pack read failed: model=${modelId} status=none error=${e.constructor.name}`)
    return
  }
  // Longest first, so a piece is never replaced inside the whole key and leaves the rest of it behind.
  const secrets = [key, ...key.split(/\s+/).filter((piece) => piece.length >= 6)].filter(Boolean).sort((a, b) => b.length - a.length)
  const plain = (text: unknown, max: number) =>
    secrets.reduce((t, secret) => t.split(secret).join('[key]'), String(text ?? '')).replace(/\s+/g, ' ').trim().slice(0, max)
  const status = e instanceof APIError && e.status !== undefined ? e.status : 'none'
  const code = e instanceof APIError && e.code != null ? ` code=${plain(e.code, 100)}` : ''
  const message = e instanceof Error ? e.message : e
  const cause =
    e instanceof Error && e.cause instanceof Error
      ? ` cause=${e.cause instanceof SyntaxError ? e.cause.constructor.name : plain(e.cause.message, 500)}`
      : ''
  // What OpenRouter answered needs no stack; something that broke on this server does, to be found and fixed.
  const stack = !(e instanceof OpenAIError) && e instanceof Error && e.stack ? ` stack=${plain(e.stack, 2000)}` : ''
  const name = e instanceof Error ? e.constructor.name : typeof e
  logger.error(
    `Tech pack read failed: model=${modelId} status=${status} error=${name}${code} message=${plain(message, 500)}${cause}${stack}`,
  )
}

// ── The request to OpenRouter ───────────────────────────────────────────────

/**
 * One chat request: the instructions and the file. A PDF goes as a file part
 * that OpenRouter hands to the model whole, so it sees the pages as pictures;
 * a picture goes as an image. `provider`, `plugins` and `usage` are OpenRouter's
 * own, which the SDK's types do not know; the SDK sends the body as it is given.
 */
function chatBody(modelId: string, file: { name: string; type: string; bytes: Buffer }) {
  const data = `data:${file.type};base64,${file.bytes.toString('base64')}`
  const pdf = file.type === 'application/pdf'
  return {
    model: modelId,
    max_tokens: READ_MAX_TOKENS,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: TECH_PACK_READING_PROMPT },
          pdf ? { type: 'file', file: { filename: file.name, file_data: data } } : { type: 'image_url', image_url: { url: data } },
        ],
      },
    ],
    response_format: { type: 'json_schema', json_schema: { name: 'tech_pack', strict: true, schema: TECH_PACK_READING_JSON_SCHEMA } },
    // Providers that keep or train on what they are sent are never used, even if that leaves none.
    provider: { require_parameters: true, data_collection: 'deny' },
    ...(pdf ? { plugins: [{ id: 'file-parser', pdf: { engine: 'native' } }] } : {}),
    // So the cost comes back with the answer.
    usage: { include: true },
  }
}

type ChatParams = Parameters<OpenAI['chat']['completions']['create']>[0]

/** What the model answered, as a checked reading. Throws our sentence when it cannot be used. */
function readingOf(completion: OpenAI.Chat.ChatCompletion | undefined, modelId: string): TechPackReading {
  const choice = completion?.choices?.[0]
  // A cut-off answer is never trusted, even when what came is a whole object.
  if (choice?.finish_reason === 'length') throw aboutModel(SAYS.cutOff, modelId, 'READ_CUT_OFF')
  try {
    const text = choice?.message?.content
    return checkReading(parseModelText(typeof text === 'string' ? text : ''))
  } catch (e) {
    if (e instanceof ReadingUnusable) throw aboutModel(SAYS.unusable, modelId, 'READ_UNUSABLE')
    throw e
  }
}

/** OpenRouter adds the price of the call to `usage` when asked to; absent or odd means unknown, not free. */
function costOf(completion: OpenAI.Chat.ChatCompletion): number | null {
  const cost = (completion.usage as { cost?: unknown } | undefined)?.cost
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 && cost < 10_000 ? cost : null
}

// ── Reading, and the reads kept ─────────────────────────────────────────────

/** The stored answer, checked again; one that is no longer a usable answer shows as a read with nothing in it, not an error. */
function keptReading(result: unknown): TechPackReading {
  try {
    return checkReading(result)
  } catch (e) {
    if (e instanceof ReadingUnusable) return emptyReading()
    throw e
  }
}

/** A kept read as the screen gets it. The answer is checked again on the way out, so an old row is safe. */
export function viewOf(row: SampleTechPackRead): ReadView {
  return {
    id: row.id,
    attachmentId: row.attachmentId,
    model: row.model,
    reading: keptReading(row.result),
    checklistDone: Array.isArray(row.checklistDone) ? row.checklistDone.filter((x): x is string => typeof x === 'string') : [],
    applied: row.applied ?? null,
    costUsd: row.costUsd == null ? null : Number(row.costUsd),
    seconds: row.seconds,
    readByName: row.readByName,
    createdAt: row.createdAt.toISOString(),
    appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
    appliedByName: row.appliedByName,
  }
}

/**
 * Reads one file of a request and keeps the answer. Each press is one paid call
 * and one new row; nothing is kept when the call or the answer fails.
 *
 * The call to the model takes up to two minutes, so it is made outside any
 * database transaction: the request and the file are looked at first, and the
 * row is written after.
 */
export async function readTechPack(requestId: string, attachmentId: string, actor: Actor): Promise<ReadView> {
  const request = await prisma.sampleRequest.findUnique({
    where: { id: requestId },
    select: { number: true, deletedAt: true, cancelledAt: true },
  })
  if (!request) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
  if (request.deletedAt) throw new AppError(`${request.number} is in the recycle bin.`, 404, 'SAMPLE_BINNED')
  if (request.cancelledAt) throw new AppError('This request is cancelled.', 409, 'SAMPLE_RULE')
  const file = await prisma.sampleAttachment.findFirst({ where: { id: attachmentId, requestId } })
  if (!file) throw fileGone()

  const config = await getReaderConfig(true)
  if (!config.enabled || !config.apiKey)
    throw new AppError(
      'The tech pack reader is not set up. An admin adds an OpenRouter key in Settings → Assistant.',
      409,
      'READER_OFF',
    )

  const type = readableType(file.mimeType, file.fileName)
  if (!type) throw new AppError('Only a PDF, JPG or PNG can be read.', 400, 'NOT_READABLE')
  if (file.sizeBytes > READ_MAX_BYTES) throw tooBig()

  const { model } = await resolveReaderModel()
  const { bytes } = await readObjectBytes(file.storagePath)
  if (bytes.length > READ_MAX_BYTES) throw tooBig()

  // No retries: one press is never charged twice.
  const client = new OpenAI({
    baseURL: OPENROUTER_BASE,
    apiKey: config.apiKey,
    maxRetries: 0,
    timeout: READ_TIMEOUT_MS,
    defaultHeaders: { 'HTTP-Referer': process.env.FRONTEND_URL ?? '', 'X-OpenRouter-Title': 'LD ERP' },
  })
  const started = Date.now()
  let completion: OpenAI.Chat.ChatCompletion
  try {
    completion = await client.chat.completions.create(chatBody(model.id, { name: file.fileName, type, bytes }) as unknown as ChatParams) as OpenAI.Chat.ChatCompletion
  } catch (e) {
    logFailedRead(e, model.id, config.apiKey)
    // What OpenRouter did is told in a sentence of ours. Anything else came from this server or the library,
    // and can quote the key, so it is only logged (without it) and never reaches the answer.
    if (e instanceof OpenAIError) throw providerError(e, model.id)
    throw aboutModel(SAYS.server, model.id, 'READ_SERVER_ERROR', 500)
  }
  const seconds = Math.round((Date.now() - started) / 1000)

  const reading = readingOf(completion, model.id)
  try {
    const row = await prisma.sampleTechPackRead.create({
      data: {
        requestId,
        attachmentId,
        model: model.id,
        result: reading as unknown as Prisma.InputJsonValue,
        costUsd: costOf(completion),
        seconds,
        readById: actor.id,
        readByName: actor.name,
      },
    })
    return viewOf(row)
  } catch (e) {
    // The file was removed while the model was reading it, and its reads went with it.
    if ((e as { code?: string }).code === 'P2003') throw fileGone()
    throw e
  }
}

/** The newest read of a file, or null when it has not been read. */
export async function latestRead(requestId: string, attachmentId: string): Promise<ReadView | null> {
  const row = await prisma.sampleTechPackRead.findFirst({
    where: { requestId, attachmentId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  })
  return row ? viewOf(row) : null
}
