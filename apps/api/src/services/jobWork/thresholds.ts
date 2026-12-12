import { getNumericPreference, getPreference } from '../../lib/preferences'

/**
 * The job work settings the reports, alerts and the hub dashboard share
 * (docs/15 §17, D13): the three ageing bands, how long before the GST
 * return-by date to warn, the alert waits, and whether ITC-04 is half-yearly.
 * Settings → Preferences → Job work.
 */
export async function jobWorkThresholds() {
  const [a1, a2, a3, gstWarnDays, inspectWaitDays, unbilledDays, above5Cr] = await Promise.all([
    getNumericPreference('jobWorkAgeingDays1', 30),
    getNumericPreference('jobWorkAgeingDays2', 60),
    getNumericPreference('jobWorkAgeingDays3', 90),
    getNumericPreference('jobWorkGstWarnDays', 60),
    getNumericPreference('jobWorkInspectWaitDays', 3),
    getNumericPreference('jobWorkUnbilledDays', 30),
    getPreference<unknown>('itc04TurnoverAbove5Cr', false),
  ])
  const ageing = [a1, a2, a3].map((n) => Math.max(1, Math.round(n))).sort((x, y) => x - y) as [number, number, number]
  return {
    ageing,
    gstWarnDays: Math.max(1, Math.round(gstWarnDays)),
    inspectWaitDays: Math.max(1, Math.round(inspectWaitDays)),
    unbilledDays: Math.max(1, Math.round(unbilledDays)),
    /** ITC-04 half-yearly (above ₹5 crore last year), else yearly. */
    itc04HalfYearly: above5Cr === true || above5Cr === 'true',
  }
}

export type JobWorkThresholds = Awaited<ReturnType<typeof jobWorkThresholds>>

/** The four ageing bands as words and limits: up to the first, to the second, to the third, over the third. */
export function ageingBands(t: Pick<JobWorkThresholds, 'ageing'>) {
  const [a, b, c] = t.ageing
  return [
    { key: 'A', label: `Up to ${a} days`, max: a },
    { key: 'B', label: `${a + 1}–${b} days`, max: b },
    { key: 'C', label: `${b + 1}–${c} days`, max: c },
    { key: 'D', label: `Over ${c} days`, max: Infinity },
  ]
}
