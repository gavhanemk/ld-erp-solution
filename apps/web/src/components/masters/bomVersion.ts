import { api, type Paginated } from '@/lib/api'

/** What the next-version check needs to know of a BOM. */
export interface VersionedBom {
  styleId: string
  color?: string | null
  colors?: string[] | null
  version: string
}

/**
 * The next free version for a BOM's style and colours: 1.0 becomes 1.1, past
 * any already taken. Used when an approved BOM is revised and when an
 * obsolete one is restored as a new version.
 */
export async function nextBomVersion(b: VersionedBom): Promise<string> {
  const q = new URLSearchParams({ styleId: b.styleId, limit: '200' })
  if (b.color) q.set('color', b.color)
  const all = await api.get<Paginated<VersionedBom>>(`/masters/bom?${q.toString()}`)
  const taken = new Set(
    all.data.filter((x) => (x.color ?? null) === (b.color ?? null) || (x.colors ?? []).some((c) => b.colors?.includes(c))).map((x) => x.version),
  )
  let major = 1
  let minor = 0
  for (const v of [b.version, ...taken]) {
    const m = /^(\d+)\.(\d+)$/.exec(v)
    if (m && (Number(m[1]) > major || (Number(m[1]) === major && Number(m[2]) > minor))) {
      major = Number(m[1])
      minor = Number(m[2])
    }
  }
  let next = `${major}.${minor + 1}`
  while (taken.has(next)) {
    minor += 1
    next = `${major}.${minor + 1}`
  }
  return next
}
