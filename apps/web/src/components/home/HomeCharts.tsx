'use client'

import { PolarAngleAxis, RadialBar, RadialBarChart, ResponsiveContainer } from 'recharts'
import { TONE } from '@/components/dashboard/DashKit'

/**
 * What the home dashboard still takes from the old chart set: the module
 * colours and the checks ring. The rest of the old charts (trend, ageing,
 * stock donut, partner and stage bars, gauge, fortnight bars, radar, heatmap)
 * went with the numbers-first dashboard redesign (9 Dec 2026) and were removed
 * on 11 Dec 2026 — nothing used them any more.
 *
 * Colours follow the thing, never its rank: a module keeps its colour
 * everywhere on the page.
 */

/** Nothing, nobody, or not applicable. */
export const SLATE = '#94a3b8'

/** One colour per module, everywhere on the page. */
export const MODULE: Record<string, { label: string; colour: string }> = {
  purchase: { label: 'Purchase', colour: '#3b82f6' },
  sales: { label: 'Sales', colour: '#0d9488' },
  inventory: { label: 'Stores', colour: '#8b5cf6' },
  production: { label: 'Production', colour: '#d97706' },
  accounts: { label: 'Accounts', colour: '#ec4899' },
  masters: { label: 'Masters', colour: '#64748b' },
  admin: { label: 'Settings', colour: SLATE },
  settings: { label: 'Settings', colour: SLATE },
}
export const moduleOf = (m: string) => MODULE[m] ?? { label: m.charAt(0).toUpperCase() + m.slice(1), colour: SLATE }

/** How many of the checks are clear, as a ring. */
export function HealthRing({ clear, total }: { clear: number; total: number }) {
  const share = total ? clear / total : 1
  const colour = share === 1 ? TONE.emerald : share >= 0.6 ? TONE.amber : TONE.rose
  return (
    <div className="relative h-32 w-32 shrink-0">
      <ResponsiveContainer width="100%" height="100%">
        <RadialBarChart innerRadius="78%" outerRadius="100%" startAngle={90} endAngle={-270} data={[{ v: share * 100 }]} barSize={10}>
          <PolarAngleAxis type="number" domain={[0, 100]} tick={false} axisLine={false} />
          <RadialBar dataKey="v" cornerRadius={6} fill={colour} background={{ fill: 'hsl(var(--secondary))' }} isAnimationActive={false} />
        </RadialBarChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-xl font-bold tabular-nums text-foreground">
          {clear}
          <span className="text-sm font-medium text-muted-foreground">/{total}</span>
        </span>
        <span className="text-[10px] text-muted-foreground">checks clear</span>
      </div>
    </div>
  )
}
