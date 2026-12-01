import { prisma } from '@ld-erp/database'

/**
 * Where file storage is: the Supabase project's address and its service key.
 *
 * Both used to come only from the API server's environment, so only somebody
 * with the hosting account could switch attachments on. They can be saved from
 * Settings → System now, as the assistant's key can. The server's environment
 * still wins when it has both, so a deployment that sets them there behaves
 * exactly as before.
 *
 * The key is never read back out: Settings is told whether storage is set up,
 * which project it points at and the key's last four characters, never the key.
 *
 * These live outside the preference catalogue on purpose, as the assistant's
 * do: `withDefaults` only returns keys it knows about and
 * `preferencesPatchSchema` rejects the rest, so nothing stored here can leak
 * through the preferences endpoints.
 */

const KEYS = {
  url: 'storage.supabaseUrl',
  key: 'storage.serviceKey',
} as const

export interface StorageConfig {
  url: string | null
  key: string | null
  /** Where the pair came from, so Settings can explain itself. */
  source: 'environment' | 'settings' | 'none'
}

/** The .env template ships placeholders like "your-supabase-url"; those are not values. */
function real(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed && !trimmed.startsWith('your-') ? trimmed : null
}

/**
 * Reads what Settings saved. Kept on an object so the storage checks, which
 * open no database, can answer it themselves.
 */
export const storageSettingsSource = {
  read: async (): Promise<Map<string, unknown>> => {
    const rows = await prisma.appSetting.findMany({ where: { key: { in: Object.values(KEYS) } } })
    return new Map(rows.map((r) => [r.key, r.value]))
  },
}

const TTL_MS = 20_000
let cache: { value: StorageConfig; expiresAt: number } | null = null

export async function getStorageConfig(force = false): Promise<StorageConfig> {
  // The environment is read every time: it is cheap, and a server that sets it
  // must never be answered from a copy of Settings kept from before.
  const envUrl = real(process.env.SUPABASE_URL)
  const envKey = real(process.env.SUPABASE_SERVICE_ROLE_KEY)
  if (envUrl && envKey) return { url: envUrl, key: envKey, source: 'environment' }

  if (!force && cache && cache.expiresAt > Date.now()) return cache.value
  let saved: Map<string, unknown>
  try {
    saved = await storageSettingsSource.read()
  } catch {
    // No database to ask is the same as nothing saved; not kept, so the next
    // request asks again.
    return { url: null, key: null, source: 'none' }
  }
  const url = real(saved.get(KEYS.url))
  const key = real(saved.get(KEYS.key))
  const value: StorageConfig =
    url && key ? { url, key, source: 'settings' } : { url: null, key: null, source: 'none' }
  cache = { value, expiresAt: Date.now() + TTL_MS }
  return value
}

export function invalidateStorageConfig(): void {
  cache = null
}

export async function saveStorageConfig(companyId: string, pair: { url: string; key: string }): Promise<void> {
  for (const [key, value] of [
    [KEYS.url, pair.url],
    [KEYS.key, pair.key],
  ] as const) {
    await prisma.appSetting.upsert({
      where: { companyId_key: { companyId, key } },
      update: { value },
      create: { companyId, key, value },
    })
  }
  invalidateStorageConfig()
}
