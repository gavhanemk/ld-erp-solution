'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'

/** A unit from Masters → Units of Measure, offered as what one package is. */
export interface PackUnit {
  id: string
  name: string
  symbol: string
}

/** A unit named Roll keeps a roll's rules, Box a box's, and so on; any other unit is "other". */
const TYPE_OF: Record<string, string> = {
  roll: 'ROLL',
  rolls: 'ROLL',
  box: 'BOX',
  boxes: 'BOX',
  carton: 'CARTON',
  cartons: 'CARTON',
  bag: 'BAG',
  bags: 'BAG',
  bundle: 'BUNDLE',
  bundles: 'BUNDLE',
  packet: 'PACKET',
  packets: 'PACKET',
}
export const packTypeOfUnit = (name: string) => TYPE_OF[name.trim().toLowerCase()] ?? 'OTHER'

let cached: { at: number; data: Promise<PackUnit[]> } | null = null
const listeners = new Set<(units: PackUnit[]) => void>()

const load = () => {
  if (!cached || Date.now() - cached.at > 60_000) {
    cached = {
      at: Date.now(),
      data: api
        .get<{ data: PackUnit[] }>('/masters/uoms?limit=200&active=true')
        .then((r) => r.data)
        .catch(() => []),
    }
  }
  return cached.data
}

/** The active units of measure, read once a minute and shared by every "Packed as" on the screen. */
export function usePackUnits() {
  const [units, setUnits] = useState<PackUnit[]>([])
  useEffect(() => {
    let live = true
    void load().then((u) => live && setUnits(u))
    listeners.add(setUnits)
    return () => {
      live = false
      listeners.delete(setUnits)
    }
  }, [])
  return units
}

/** A unit just added to the master, offered at once in every open "Packed as". */
export function addPackUnit(unit: PackUnit) {
  void load().then((list) => {
    const next = [...list.filter((u) => u.id !== unit.id), unit].sort((a, b) => a.name.localeCompare(b.name))
    cached = { at: Date.now(), data: Promise.resolve(next) }
    listeners.forEach((f) => f(next))
  })
}
