import { prisma } from '@ld-erp/database'
import { AppError } from '../../middleware/errorHandler'
import { getReaderConfig, saveReaderConfig, type ReaderModel } from '../../lib/aiConfig'

/**
 * Which OpenRouter model reads a tech pack.
 *
 * A reading model is one that can be sent a PDF and its pages as pictures, that
 * can be held to a JSON shape, and that is not a router, not free, not queued
 * to run later, not about to be withdrawn and not dearer than the ceiling.
 *
 * Auto wants a read that costs little and comes back while the merchandiser
 * waits (the owner, 23 Dec 2026: "low cost and model that's fast"). So it looks
 * only at reading models at most AUTO_MAX_PROMPT_USD_PER_M, and takes the first
 * of AUTO_TRIED_MODELS that is among them; failing that, it keeps the faster
 * half of them by OpenRouter's throughput order and takes the one OpenRouter
 * ranks highest for intelligence. The ERP picks that model itself and keeps the
 * answer for a day, so a read neither asks OpenRouter for its whole catalogue
 * every time nor changes model under the merchandiser's feet between two presses.
 * A pin can still be any reading model, for an admin who wants a stronger reader.
 */

/** Read once, at load; checks point it at a stub server. */
export const OPENROUTER_BASE = process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'

/**
 * Dearest input price a reading model may have, in US dollars per million
 * tokens: the ceiling for a pin. A model above this is never used, so a price
 * change at OpenRouter cannot quietly make every read cost more.
 */
export const READER_MAX_PROMPT_USD_PER_M = 5

/**
 * Dearest input price Auto will take, in US dollars per million tokens. At this
 * price a five-page tech pack costs about a cent or two to read.
 */
export const AUTO_MAX_PROMPT_USD_PER_M = 0.5

/**
 * Models tried on a real buyer tech pack (the five-page Vhagar T-shirt, 23 Dec
 * 2026) that read it fast, cheaply and well, in the order Auto prefers them.
 * OpenRouter's list cannot say which cheap model reads a tech pack well: the
 * best of these has no intelligence score, so the rule below would rank it
 * last, and the one the rule picked then (meta/muse-ember-1.1) spent most of its
 * 8000 tokens thinking and was cut off on one try of two. What the trial saw:
 * - google/gemini-3.1-flash-lite: 3.1 s, $0.003, style ref, colours and
 *   construction right, no thinking tokens.
 * - google/gemini-3.5-flash-lite: 3.2 s, $0.004, the colours twice over.
 * - openai/gpt-6-luna: 3.2 s, $0.003, 1,552 thinking tokens.
 * Each is still used only while OpenRouter lists it as a reading model at no
 * more than Auto's ceiling; with none of them there, the rule decides.
 */
export const AUTO_TRIED_MODELS: readonly string[] = ['google/gemini-3.1-flash-lite', 'google/gemini-3.5-flash-lite', 'openai/gpt-6-luna']

/** How long a kept Auto answer is used before OpenRouter's list is looked at again. */
export const READER_RECHECK_MS = 24 * 60 * 60 * 1000

/** The list needs no key and is only metadata; if it does not answer by now it is not going to. */
const MODELS_TIMEOUT_MS = 15_000

/** A model as OpenRouter's /models lists it, down to the fields the reader looks at. */
export interface OpenRouterModel {
  id: string
  name: string
  pricing: { prompt: string; completion: string }
  architecture: { input_modalities: string[] }
  supported_parameters: string[]
  expiration_date?: string | null
  benchmarks?: { artificial_analysis?: { intelligence_index?: number } }
}

/** OpenRouter gives prices as strings; a missing or blank one is no price, not a free model. */
function perToken(value: unknown): number {
  if (typeof value === 'number') return value
  return typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
}

/**
 * The models fit to read a tech pack, in the order given: that order is what
 * OpenRouter's `sort` decided, and a list in hand cannot say whether it was
 * ordered, so it is never re-sorted here. Entries with fields missing are
 * dropped, not thrown on: one odd entry must not stop every read.
 */
export function readingModels(list: OpenRouterModel[]): ReaderModel[] {
  // Compared as a price per token, so the ceiling is exact: 5 / 1e6 is the very
  // number "0.000005" parses to, while 5 dollars as 5e-6 * 1e6 would not be.
  const ceiling = READER_MAX_PROMPT_USD_PER_M / 1_000_000
  const kept: ReaderModel[] = []

  for (const m of list ?? []) {
    if (!m || typeof m.id !== 'string' || !m.id) continue
    const modalities = m.architecture?.input_modalities
    const parameters = m.supported_parameters
    if (!Array.isArray(modalities) || !modalities.includes('file') || !modalities.includes('image')) continue
    if (!Array.isArray(parameters) || !(parameters.includes('structured_outputs') || parameters.includes('response_format'))) continue
    if (m.id.endsWith(':free')) continue
    // A :batch variant is half price because the call waits in a queue: nobody stands at a screen for that.
    if (m.id.endsWith(':batch')) continue
    // "~vendor/model-latest" moves to a new model under its name; the model kept must be the model used.
    if (m.id.startsWith('~')) continue
    if (m.expiration_date != null) continue

    // Routers price themselves "-1": the price depends on where the request lands.
    const promptPrice = perToken(m.pricing?.prompt)
    const completionPrice = perToken(m.pricing?.completion)
    if (!Number.isFinite(promptPrice) || promptPrice < 0 || promptPrice > ceiling) continue
    if (!Number.isFinite(completionPrice) || completionPrice < 0) continue

    kept.push({ id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id, promptPrice, completionPrice })
  }
  return kept
}

/**
 * Auto's pick from the reading models, best reader first. Of those at most
 * AUTO_MAX_PROMPT_USD_PER_M: the first of AUTO_TRIED_MODELS that is there;
 * else the faster half by `fastestFirst` (OpenRouter's ids by throughput,
 * fastest first), and of those the best reader. With no speed order to go on,
 * or one that names none of them, the best cheap reader. Undefined when no
 * reading model is that cheap.
 */
export function autoModel(list: ReaderModel[], fastestFirst: string[] | null): ReaderModel | undefined {
  const ceiling = AUTO_MAX_PROMPT_USD_PER_M / 1_000_000
  const cheap = list.filter((m) => m.promptPrice <= ceiling)
  for (const id of AUTO_TRIED_MODELS) {
    const tried = cheap.find((m) => m.id === id)
    if (tried) return tried
  }
  if (!fastestFirst) return cheap[0]

  const place = new Map<string, number>()
  fastestFirst.forEach((id, i) => {
    if (!place.has(id)) place.set(id, i)
  })
  const bySpeed = cheap.filter((m) => place.has(m.id)).sort((a, b) => place.get(a.id)! - place.get(b.id)!)
  if (bySpeed.length === 0) return cheap[0]
  const fast = new Set(bySpeed.slice(0, Math.ceil(bySpeed.length / 2)).map((m) => m.id))
  return cheap.find((m) => fast.has(m.id))
}

/** A kept Auto answer still counts only while Auto would take it; one kept under older rules is picked again. */
function autoWouldTake(m: Pick<ReaderModel, 'id' | 'promptPrice'>): boolean {
  return m.promptPrice <= AUTO_MAX_PROMPT_USD_PER_M / 1_000_000 && !m.id.endsWith(':batch') && !m.id.startsWith('~')
}

/** Highest intelligence score first; models with no score last, in the order they came. */
function byIntelligence(list: OpenRouterModel[]): OpenRouterModel[] {
  const score = (m: OpenRouterModel) => {
    const index = m?.benchmarks?.artificial_analysis?.intelligence_index
    return typeof index === 'number' && Number.isFinite(index) ? index : null
  }
  // Array.prototype.sort is stable, so equal scores and unscored models keep their order.
  return [...list].sort((a, b) => {
    const sa = score(a)
    const sb = score(b)
    if (sa === null && sb === null) return 0
    if (sa === null) return 1
    if (sb === null) return -1
    return sb - sa
  })
}

async function getModelList(query: string): Promise<Response> {
  return fetch(`${OPENROUTER_BASE}/models${query}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
  })
}

/**
 * OpenRouter's models that can read a tech pack, best first.
 *
 * OpenRouter orders the list when asked to. If it refuses that request (a 400,
 * say because the `sort` name changed), the plain list is asked for and put in
 * order here by the intelligence score it carries. Any other failure is an
 * error: guessing an order from a broken answer would pick a model blind.
 */
export async function fetchReadingModels(): Promise<ReaderModel[]> {
  const unreachable = () => new AppError('Could not reach OpenRouter to list the reading models', 502, 'OPENROUTER_UNREACHABLE')
  try {
    let res = await getModelList('?sort=intelligence-high-to-low')
    let ordered = true
    if (res.status === 400) {
      res = await getModelList('')
      ordered = false
    }
    if (!res.ok) throw unreachable()
    const body = (await res.json()) as { data?: unknown }
    if (!Array.isArray(body?.data)) throw unreachable()
    const list = body.data as OpenRouterModel[]
    return readingModels(ordered ? list : byIntelligence(list))
  } catch (e) {
    throw e instanceof AppError ? e : unreachable()
  }
}

/**
 * OpenRouter's model ids, fastest first. Only an order, used to keep Auto on
 * the quicker models; if it cannot be had, Auto goes without it (null) rather
 * than fail a read.
 */
export async function fetchFastestFirst(): Promise<string[] | null> {
  try {
    const res = await getModelList('?sort=throughput-high-to-low')
    if (!res.ok) return null
    const body = (await res.json()) as { data?: unknown }
    if (!Array.isArray(body?.data)) return null
    return (body.data as Array<{ id?: unknown } | null>).flatMap((m) => (m && typeof m.id === 'string' && m.id ? [m.id] : []))
  } catch {
    return null
  }
}

/** A pin that could not be checked (the list was down) is known by its id alone: the prices are not needed to read. */
type ResolvedModel = { model: ReaderModel | Pick<ReaderModel, 'id' | 'name'>; how: 'pinned' | 'auto' | 'kept'; note: string | null }

function withoutStamp({ id, name, promptPrice, completionPrice }: ReaderModel): ReaderModel {
  return { id, name, promptPrice, completionPrice }
}

/** There is exactly one company row per install, so nothing should ask which. */
async function companyId(): Promise<string> {
  const company = await prisma.company.findFirst({ select: { id: true } })
  if (!company) throw new AppError('Company profile is not set up yet. Seed the database first.', 409, 'NO_COMPANY')
  return company.id
}

/**
 * The model to read with, and why.
 *
 * - A pinned model that is still on the reading list is used (`pinned`). If the
 *   list cannot be reached, the pin is used as it is, because it was checked
 *   when it was saved: the kept Auto model is not quietly put in its place.
 * - Otherwise Auto: the kept answer if it is under 24 hours old and Auto would
 *   still take it, else Auto's pick from the list now (see autoModel), kept
 *   again (`auto`). `recheck` skips the shortcut, which is what Check again in
 *   Settings does.
 * - If the list cannot be reached, the last kept answer is used (`kept`); with
 *   none kept the reader cannot choose, and says so.
 *
 * `note` is set when a pin could not be honoured (and names it), or was used
 * without being checked again, so the screen never says "pinned" about a model
 * that was not used.
 */
export async function resolveReaderModel(opts: { recheck?: boolean } = {}): Promise<ResolvedModel> {
  // Fresh, not the 20-second copy: a read is rare and must see the pin just saved.
  const config = await getReaderConfig(true)
  const kept = config.auto
  let note: string | null = null
  let list: ReaderModel[] | null = null

  if (config.pinned) {
    list = await fetchReadingModels().catch(() => null)
    const pinned = list?.find((m) => m.id === config.pinned)
    if (pinned) return { model: pinned, how: 'pinned', note: null }
    // With the list down, nothing says the pin is gone, and it was validated when it was saved.
    if (!list)
      return {
        model: { id: config.pinned, name: config.pinned },
        how: 'pinned',
        note: "OpenRouter's model list could not be reached, so the pinned model was used without checking it again.",
      }
    note = `The pinned model ${config.pinned} is no longer on OpenRouter's list of models that can read a tech pack, so Auto was used.`
  } else {
    const age = kept ? Date.now() - Date.parse(kept.checkedAt) : NaN
    // A stamp in the future is as good as none: it would keep an answer for ever.
    const fresh = Number.isFinite(age) && age >= 0 && age < READER_RECHECK_MS && kept !== null && autoWouldTake(kept)
    if (kept && fresh && !opts.recheck) return { model: withoutStamp(kept), how: 'auto', note: null }
    list = await fetchReadingModels().catch(() => null)
  }

  if (list) {
    const best = autoModel(list, await fetchFastestFirst())
    if (!best) {
      throw new AppError(
        `OpenRouter lists no model that can read a tech pack for $${AUTO_MAX_PROMPT_USD_PER_M.toFixed(2)} or less per million tokens`,
        502,
        'READER_NO_MODEL',
      )
    }
    await saveReaderConfig(await companyId(), { auto: { ...best, checkedAt: new Date().toISOString() } })
    return { model: best, how: 'auto', note }
  }

  if (kept) return { model: withoutStamp(kept), how: 'kept', note }
  throw new AppError('Could not reach OpenRouter to choose a model', 502, 'OPENROUTER_UNREACHABLE')
}
