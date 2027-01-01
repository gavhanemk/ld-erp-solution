'use client'

import { NO_SCAN_OTHER, NO_SCAN_REASONS } from '@/lib/noScanReasons'

/*
 * Why something goes without being scanned (31 Dec 2026, the owner: "manual issue only as an emergency alternative,
 * with mandatory reason selection … no material should be issued without valid scanning or authorised manual issue
 * with a selected reason"). One reason list everywhere: picked from the list, or Other with a few words.
 */

export interface Why {
  pick: string
  other: string
}

export const noWhy: Why = { pick: '', other: '' }

/** The reason in words: the one picked, or what was typed for Other. */
export const whyOf = (w: Why | undefined) => (!w ? '' : w.pick === NO_SCAN_OTHER ? w.other.trim() : w.pick)

/** What is still missing, in words; null when the reason will do. */
export const whyProblem = (w: Why | undefined) => (!w?.pick ? 'Pick a reason.' : whyOf(w).length < 3 ? 'Say why, in a few words.' : null)

export function NoScanWhy({
  value,
  onChange,
  label = 'Why without scanning',
  name,
  compact = false,
}: {
  value: Why
  onChange: (w: Why) => void
  label?: string
  /** Names the boxes for the browser checks: data-why-pick, data-why-other. */
  name: string
  compact?: boolean
}) {
  const h = compact ? 'h-9' : 'h-10'
  return (
    <>
      <label className="block min-w-[12rem]">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{label}</span>
        <select className={`form-input ${h} w-full text-sm`} value={value.pick} onChange={(ev) => onChange({ ...value, pick: ev.target.value })} data-why-pick={name}>
          <option value="">Pick a reason</option>
          {[...NO_SCAN_REASONS, NO_SCAN_OTHER].map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>
      </label>
      {value.pick === NO_SCAN_OTHER && (
        <label className="block min-w-[14rem] flex-1">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">Say why</span>
          <input
            className={`form-input ${h} w-full text-sm`}
            value={value.other}
            maxLength={200}
            autoFocus
            onChange={(ev) => onChange({ ...value, other: ev.target.value })}
            placeholder="In a few words"
            data-why-other={name}
          />
        </label>
      )}
    </>
  )
}
