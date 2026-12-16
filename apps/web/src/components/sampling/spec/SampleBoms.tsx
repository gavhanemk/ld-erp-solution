'use client'
import { useState } from 'react'
import { Layers, Pencil, Plus, X } from 'lucide-react'
import { bomColours, type SampleRequestStyle, type SampleRoundBom } from '@ld-erp/shared'
import { api, apiErrorMessage, can } from '@/lib/api'
import { Section } from '@/components/purchase/Section'
import { BomFormDialog, type Bom } from '@/components/masters/BomFormDialog'
import type { SampleBomInfo } from '../types'
import type { SpecDraft } from '../specRules'

/**
 * The sample's BOMs (owner, 16 Dec 2026, part 2): its materials are typed
 * once, in the Masters BOM form, as DRAFT BOMs of its development style. The
 * round lists the BOMs it is made from — every colour it makes in one — and
 * its rows ("For this sample", below) are built from their lines by the
 * server. Making or changing a BOM needs Masters → BOM rights; anyone else
 * sees them read only.
 */
export function SampleBoms({
  draft,
  saveWith,
  requestStyle,
  bomsById,
  madeColours,
}: {
  draft: SpecDraft
  /** Saves the draft with these BOMs, so the rows are rebuilt from them. */
  saveWith: (d: SpecDraft) => Promise<void>
  requestStyle: SampleRequestStyle | null
  bomsById: Record<string, SampleBomInfo>
  /** The colours this round makes: with pieces. */
  madeColours: string[]
}) {
  const canBom = can('masters.bom', 'create') || can('masters.bom', 'edit')
  const [form, setForm] = useState<{ record: Bom | null; from: string | null } | null>(null)
  const [error, setError] = useState('')
  const covered = (c: string) =>
    draft.boms.some((b) => !b.colours.length || b.colours.some((x) => x.toLowerCase() === c.toLowerCase()))
  const uncovered = madeColours.filter((c) => !covered(c))

  const refOf = (bom: Bom): SampleRoundBom => ({
    bomId: bom.id,
    version: bom.version,
    colours: bomColours({ colors: bom.colors ?? [], color: bom.color }),
  })
  // A BOM saved from here joins the round, in place of the one it was made from (a new version).
  const useBom = async (bom: Bom, from: string | null) => {
    const kept = draft.boms.filter((b) => b.bomId !== bom.id && b.bomId !== from)
    await saveWith({ ...draft, boms: [...kept, refOf(bom)] })
  }
  const edit = async (bomId: string) => {
    setError('')
    try {
      const res = await api.get<{ data: Bom }>(`/masters/bom/${bomId}`, { fresh: true })
      setForm({ record: res.data, from: bomId })
    } catch (e) {
      setError(apiErrorMessage(e, 'The BOM could not be opened. Try again.'))
    }
  }

  return (
    <Section
      icon={Layers}
      title={draft.boms.length ? `BOM (${draft.boms.length})` : 'BOM'}
      actions={
        canBom && requestStyle ? (
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setForm({ record: null, from: null })}>
            <Plus size={14} /> Make a BOM
          </button>
        ) : undefined
      }
    >
      <div className="space-y-3">
        <p className="text-muted-foreground text-xs">
          The sample’s materials are its style’s BOM in Masters: the same form, a piece at a time. What this round needs is
          worked out below.
        </p>
        {!requestStyle && <p className="text-sm">Make or link the style first: the BOM is the style’s.</p>}
        {draft.boms.map((ref) => {
          const b = bomsById[ref.bomId]
          return (
            <div key={ref.bomId} className="border-border flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-3 py-2.5 text-sm" data-sample-bom>
              <span className="font-mono font-semibold">v{b?.version ?? ref.version}</span>
              <span>{ref.colours.length ? ref.colours.join(', ') : 'Every colour'}</span>
              <span className="text-muted-foreground">{b ? `${b.lines.length} line${b.lines.length === 1 ? '' : 's'}` : 'Saved, reading…'}</span>
              <span className={b?.sampleRecord ? 'badge-info' : 'badge-neutral'}>
                {b?.sampleRecord ? 'Kept as a released round’s record' : 'Draft'}
              </span>
              <span className="flex-1" />
              {canBom && (
                <button type="button" className="btn-ghost h-8 px-2 text-xs" onClick={() => void edit(ref.bomId)}>
                  <Pencil size={13} /> {b?.sampleRecord ? 'Change (new version)' : 'Edit'}
                </button>
              )}
              {canBom && (
                <button
                  type="button"
                  className="btn-ghost h-8 px-2 text-xs"
                  title="Take this BOM off the round"
                  onClick={() => void saveWith({ ...draft, boms: draft.boms.filter((x) => x.bomId !== ref.bomId) })}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          )
        })}
        {uncovered.length > 0 && (
          <p className="text-accent text-sm">
            {uncovered.join(', ')} {uncovered.length === 1 ? 'has' : 'have'} no BOM yet.
            {canBom ? ' Make a BOM for them, or add them to one.' : ''}
          </p>
        )}
        {!canBom && <p className="text-muted-foreground text-xs">Making or changing the BOM needs Masters → BOM rights.</p>}
        {error && <p className="text-sm text-red-500">{error}</p>}
      </div>
      {form && requestStyle && (
        <BomFormDialog
          open
          record={form.record}
          presetStyle={{ id: requestStyle.id, code: requestStyle.code, name: requestStyle.name, colors: requestStyle.colors, sizeGroupId: requestStyle.sizeGroupId }}
          lockStyle
          forSample
          presetColours={uncovered.length ? uncovered : madeColours}
          onSavedBom={(bom) => void useBom(bom, form.from)}
          onSaved={() => undefined}
          onClose={() => setForm(null)}
        />
      )}
    </Section>
  )
}
