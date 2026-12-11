import { api } from '@/lib/api'
import { lookupsCache } from './samplingFlow'
import type { Lookups } from './types'

/**
 * The sampling lists for this browser tab, shared by the register and every
 * sample opened from it (see lookupsCache). They are the same for everyone, so
 * one copy serves whoever is signed in.
 */
export const sampleLookups = lookupsCache(() => api.get<{ data: Lookups }>('/sampling/lookups').then((r) => r.data))
