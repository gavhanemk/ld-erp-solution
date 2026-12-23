'use client'
import { useEffect, useState } from 'react'
import { Layers, Pencil, Plus, X } from 'lucide-react'
import { bomColours, type SampleRequestStyle, type SampleRoundBom } from '@ld-erp/shared'
import { api, apiErrorMessage, can, type Paginated } from '@/lib/api'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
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
 *
 * The BOM list is saved on its own (LD-547, 22 Dec 2026): a BOM made here joins
 * the round however unfinished the rest of the draft is, and a BOM of the
 * style that is on no round yet (made in Masters, or left by a save that
 * failed) can be added from the list.
 */
export function SampleBoms({
  draft,
  changeBoms,
  requestStyle,
  bomsById,
  madeColours,
}: {
  draft: SpecDraft
  /** Saves the round's BOM list on its own; its rows are rebuilt from them. Throws the refusal. */
  changeBoms: (boms: SampleRoundBom[]) => Promise<void>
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

  // The style's BOMs on no round yet, offered to add: in use, not retired.
  const [spare, setSpare] = useState<Bom[]>([])
  const [picked, setPicked] = useState('')
  const onRound = draft.boms.map((b) => b.bomId).join(',')
  const styleId = requestStyle?.id ?? ''
  const [listed, setListed] = useState(0)
  useEffect(() => {
    if (!canBom || !styleId) return setSpare([])
    let live = true
    api
      .get<Paginated<Bom>>(`/masters/bom?styleId=${encodeURIComponent(styleId)}&active=true&status=DRAFT,APPROVED&limit=200`, { fresh: true })
      .then((res) => {
        if (!live) return
        const taken = new Set(onRound.split(','))
        setSpare(res.data.filter((b) => !taken.has(b.id)))
      })
      .catch(() => live && setSpare([]))
    return () => {
      live = false
    }
  }, [canBom, styleId, onRound, listed])

  const refOf = (bom: Pick<Bom, 'id' | 'version' | 'colors' | 'color'>): SampleRoundBom => ({
    bomId: bom.id,
    version: bom.version,
    colours: bomColours({ colors: bom.colors ?? [], color: bom.color }),
  })
  const change = async (boms: SampleRoundBom[], failed: string) => {
    setError('')
    try {
      await changeBoms(boms)
    } catch (e) {
      setError(apiErrorMessage(e, failed))
    } finally {
      setListed((n) => n + 1)
    }
  }
  // A BOM saved from here joins the round, in place of the one it was made from (a new version).
  const useBom = (bom: Bom, from: string | null) => {
    const kept = draft.boms.filter((b) => b.bomId !== bom.id && b.bomId !== from)
    return change([...kept, refOf(bom)], `v${bom.version} is saved in Masters, but could not join this round. Add it from the list below.`)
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
  const coloursOf = (b: Pick<Bom, 'colors' | 'color'>) => {
    const list = bomColours({ colors: b.colors ?? [], color: b.color })
    return list.length ? list.join(', ') : 'Every colour'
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
                  aria-label={`Take BOM v${b?.version ?? ref.version} off the round`}
                  onClick={() => void change(draft.boms.filter((x) => x.bomId !== ref.bomId), 'The BOM could not be taken off. Try again.')}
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
        {canBom && spare.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm" data-sample-bom-spare>
            <span className="text-muted-foreground">Already in Masters for this style:</span>
            <SmartSelect
              className="form-input h-8 w-auto min-w-[14rem] text-sm"
              value={picked}
              aria-label="A BOM of this style that is on no round yet"
              onChange={(e) => setPicked(e.target.value)}
            >
              <option value="">Pick a BOM…</option>
              {spare.map((b) => (
                <option key={b.id} value={b.id}>
                  {`v${b.version} · ${coloursOf(b)} · ${b.status === 'APPROVED' ? 'Approved' : 'Draft'}`}
                </option>
              ))}
            </SmartSelect>
            <button
              type="button"
              className="btn-secondary h-8 px-3 text-xs"
              disabled={!picked}
              onClick={() => {
                const bom = spare.find((b) => b.id === picked)
                if (!bom) return
                setPicked('')
                void change([...draft.boms, refOf(bom)], 'The BOM could not be added. Try again.')
              }}
            >
              Add to this round
            </button>
          </div>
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
          // Only the colours with no BOM yet (LD-547): with every colour covered, the colours
          // are picked, so a new BOM does not put a colour in two BOMs without anyone choosing it.
          presetColours={uncovered}
          onSavedBom={(bom) => void useBom(bom, form.from)}
          onSaved={() => undefined}
          onClose={() => {
            setForm(null)
            setListed((n) => n + 1)
          }}
        />
      )}
    </Section>
  )
}
