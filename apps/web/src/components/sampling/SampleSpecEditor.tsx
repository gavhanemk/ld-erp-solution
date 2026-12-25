'use client'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { CheckCircle2, ChevronDown, Save, Send } from 'lucide-react'
import type {
  SampleItemOption,
  SampleRequestStyle,
  SampleRoundBom,
  SampleSpecContext,
  SampleSpecification,
} from '@ld-erp/shared'
import { can } from '@/lib/api'
import { keyLabel, matches } from '@/lib/keys'
import { cn } from '@/lib/utils'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import type { Lookups, SampleBomInfo } from './types'
import {
  changedTabs,
  fromSpec,
  gapsByTab,
  lineHasData,
  mergeItems,
  openAdd,
  openParts,
  releaseGaps,
  SPEC_PARTS,
  toSpec,
  type LiveMasters,
  type SpecDraft,
  type SpecTab,
} from './specRules'
import { StyleColoursTab } from './spec/StyleColoursTab'
import { MeasurementsTab } from './spec/MeasurementsTab'
import { MaterialsTab } from './spec/MaterialsTab'
import { SampleBoms } from './spec/SampleBoms'
import { RouteTab } from './spec/RouteTab'

// The labelled box the sampling screens share; it lives with the editor's parts.
export { Field } from './spec/parts'

/**
 * A draft round's specification on one page of four folding parts (owner, 12
 * Dec 2026: one layer of tabs fewer): style and colours (with the colour × size
 * grid), measurements, the sample BOM and the making route. Each part's header
 * says Done or how much is still to fill; a draft opens with the unfinished
 * parts unfolded. The draft is saved as a whole (Ctrl+S, or Save draft), a dot
 * on a part marks changes there not saved yet, and Release is at the foot.
 *
 * What is typed is held as the editor's own draft (specRules) and sent as the
 * specification the server keeps; the gaps and quantities on screen come from
 * the shared rules the server applies, so what the review lists is what a
 * release would be refused for.
 */
export function SampleSpecEditor({
  initial,
  lookups,
  save,
  release,
  busy,
  onDirtyChange,
  requestStyle,
  onChooseStyle,
  requestId,
  hasBuyer,
  roundItems,
  onItemsFound,
  techPackShown = '',
  bomsById = {},
  makeBom,
  saveBoms,
  reveal = null,
  onRevealed,
}: {
  /** A round of typed lines made into Masters BOMs (MAKE_SAMPLE_BOM); the saved specification back. */
  makeBom?: () => Promise<SampleSpecification | null>
  /**
   * Saves the round's BOM list on its own (LD-547), so a BOM made or picked joins
   * the round however unfinished the rest of the draft is; the saved
   * specification back. Throws the server's refusal.
   */
  saveBoms: (boms: SampleRoundBom[]) => Promise<SampleSpecification | null>
  /** The Masters BOMs the request's rounds are made from (16 Dec 2026, part 2). */
  bomsById?: Record<string, SampleBomInfo>
  /** The newest tech pack made or uploaded (techPackRefFrom), shown in Round details. */
  techPackShown?: string
  initial: SampleSpecification
  lookups: Lookups
  save: (value: SampleSpecification) => Promise<SampleSpecification | null>
  release?: (value: SampleSpecification) => void
  busy: boolean
  onDirtyChange: (dirty: boolean) => void
  /** Every round samples the request's own style, set in Request & tech pack. */
  requestStyle: SampleRequestStyle | null
  /** Opens Request & tech pack, where the style is made or chosen. */
  onChooseStyle: () => void
  /** The request the round is on: its style's routings are offered for the route. */
  requestId: string
  /** Whether the request names a buyer, who can send material for the sample. */
  hasBuyer: boolean
  /** The materials the round's own lines name that are still in use (roundItems). */
  roundItems: SampleItemOption[]
  /**
   * A part to open from outside (LD-559: the tech pack's Open Specification buttons): whenever one is
   * set, including as the editor opens (it may be opened for the round just switched to), that part
   * unfolds and scrolls into view, and `onRevealed` says it was shown so the page lets it go. A reveal
   * is never kept, so an editor reopened after a save cannot show an old one again.
   */
  reveal?: { key: SpecTab; n: number } | null
  onRevealed?: () => void
  /**
   * Materials found or added from a line, kept with the page's lists so they
   * stay offered when the editor opens again (a style change, another round,
   * the request reopened).
   */
  onItemsFound: (items: SampleItemOption[]) => void
}) {
  // The style's size run, in its own order: the grid's columns.
  const sizeGroupId = requestStyle?.sizeGroupId ?? null
  const runSizeIds = useMemo(
    () =>
      sizeGroupId
        ? lookups.sizes.filter((z) => z.sizeGroupId === sizeGroupId).map((z) => z.id)
        : [],
    [lookups.sizes, sizeGroupId]
  )
  // A step's department is its process's (fitRoute), however it was saved.
  const operations = lookups.operations
  const [draft, setDraft] = useState<SpecDraft>(() => {
    const d = fromSpec(initial, { runSizeIds, operations })
    // The server refits a draft whenever the request's style changes, so this
    // catches only a draft saved before requests had a style of their own: it
    // takes the request's style, and the gaps say what no longer fits it.
    return requestStyle && d.styleId !== requestStyle.id ? { ...d, styleId: requestStyle.id } : d
  })
  const update = useCallback((change: (d: SpecDraft) => SpecDraft) => setDraft(change), [])
  const spec = useMemo(() => toSpec(draft), [draft])
  // The specification as saved, read the same way, so opening a draft is no change.
  const saved = useMemo(
    () => toSpec(fromSpec(initial, { runSizeIds, operations })),
    [initial, runSizeIds, operations]
  )
  const changed = useMemo(() => changedTabs(spec, saved), [spec, saved])
  const dirty = useMemo(() => JSON.stringify(spec) !== JSON.stringify(saved), [spec, saved])
  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])

  const ctx = useMemo<SampleSpecContext>(
    () => ({
      style: requestStyle ? { colors: requestStyle.colors, sizeIds: runSizeIds } : null,
      sizes: lookups.sizes,
      hasBuyer,
    }),
    [requestStyle, runSizeIds, lookups.sizes, hasBuyer]
  )
  // The materials offered: the page's list (with any found or added from a
  // line), and the round's own, so a line never shows an item in use as gone.
  const items = useMemo(() => mergeItems(lookups.items, roundItems), [lookups.items, roundItems])
  const itemName = (id: string) => items.find((i) => i.id === id)?.name ?? ''
  const live = useMemo<LiveMasters>(
    () => ({
      items,
      operations: lookups.operations,
      departments: lookups.departments,
      contractors: lookups.contractors,
      jobWorkers: lookups.jobWorkers,
    }),
    [items, lookups.operations, lookups.departments, lookups.contractors, lookups.jobWorkers]
  )
  const gaps = useMemo(() => releaseGaps(spec, ctx, live), [spec, ctx, live])
  const byTab = gapsByTab(gaps)
  // A draft opens with the parts still to finish unfolded.
  const [open, setOpen] = useState<Set<SpecTab>>(() => new Set(openParts(byTab)))
  const toggle = (key: SpecTab) =>
    setOpen((was) => {
      const next = new Set(was)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const partRefs = useRef<Partial<Record<SpecTab, HTMLElement | null>>>({})
  // Release stays a button to press: with something missing it opens what to finish.
  const [releaseNote, setReleaseNote] = useState('')
  useEffect(() => {
    if (!gaps.length) setReleaseNote('')
  }, [gaps.length])

  useEffect(() => {
    if (!reveal) return
    const key = reveal.key
    setOpen((was) => new Set([...was, key]))
    // After the part has unfolded, as tryRelease does below; not cancelled when the page lets the reveal go.
    setTimeout(() => partRefs.current[key]?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
    onRevealed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onRevealed is the page's own inline closure
  }, [reveal])

  const [confirming, setConfirming] = useState(false)
  const tryRelease = () => {
    if (!gaps.length) return setConfirming(true)
    const left = SPEC_PARTS.filter((p) => byTab[p.key].length)
    setOpen((was) => new Set([...was, ...left.map((p) => p.key)]))
    setReleaseNote(`Still to finish: ${left.map((p) => `${p.title} (${byTab[p.key].length})`).join(', ')}.`)
    setTimeout(() => partRefs.current[left[0].key]?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }
  const saveDraft = async () => {
    const result = await save(spec)
    if (result) setDraft((d) => fromSpec(result, { runSizeIds, previous: d, operations }))
  }
  // The round's BOMs saved on their own (LD-547): its rows come back built from them,
  // and everything else typed and not saved yet stays as it is.
  const changeBoms = async (boms: SampleRoundBom[]) => {
    const result = await saveBoms(boms)
    if (!result) return
    setDraft((d) => {
      const fresh = fromSpec(result, { runSizeIds, previous: d, operations })
      return { ...d, boms: fresh.boms, lines: fresh.lines }
    })
  }

  /*
   * Alt+A on a tab with lines, from a box outside the lines (the keyboard
   * layer handles it inside them): the tab's own add, then its new line's
   * first box.
   */
  const panelRef = useRef<HTMLDivElement>(null)
  const onFormKey = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.defaultPrevented || !matches(e, 'alt+a')) return
    // The part the cursor is in adds its own line.
    const panel = (e.target as HTMLElement).closest<HTMLElement>('[data-spec-part]') ?? panelRef.current
    if (!panel || (e.target as HTMLElement).closest('[data-grid]')) return
    const add = openAdd([...panel.querySelectorAll<HTMLButtonElement>('[data-grid-add]')])
    if (!add) return
    e.preventDefault()
    const rows = () => [...panel.querySelectorAll<HTMLElement>('[data-grid] [data-grid-row]')]
    const before = rows().length
    add.click()
    setTimeout(() => {
      const now = rows()
      if (now.length <= before) return
      now
        .at(-1)
        ?.querySelector<HTMLElement>('input:not([disabled]), [role="combobox"]:not([disabled])')
        ?.focus()
    }, 60)
  }

  const partBody = (key: SpecTab) => {
    switch (key) {
      case 'style':
        return (
          <StyleColoursTab
            draft={draft}
            update={update}
            lookups={lookups}
            requestStyle={requestStyle}
            runSizeIds={runSizeIds}
            gaps={byTab.style}
            itemName={itemName}
            onChooseStyle={onChooseStyle}
            techPackShown={techPackShown}
          />
        )
      case 'measurements':
        return (
          <MeasurementsTab
            draft={draft}
            update={update}
            lookups={lookups}
            gaps={byTab.measurements}
            garment={requestStyle?.category ?? null}
          />
        )
      case 'materials':
        return (
          <div className="space-y-4">
            {/* A round with typed lines and no BOM keeps its table; any other is made from BOMs (16 Dec 2026). */}
            {(draft.boms.length > 0 || !draft.lines.some(lineHasData)) && (
              <SampleBoms
                draft={draft}
                changeBoms={changeBoms}
                requestStyle={requestStyle}
                bomsById={bomsById}
                madeColours={draft.colours.filter((r) => Object.values(r.qty).some((q) => Number(q) > 0)).map((r) => r.colour)}
              />
            )}
            {draft.boms.length === 0 && draft.lines.some(lineHasData) && makeBom && can('masters.bom', 'create') && (
              <div className="border-border bg-secondary/40 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5 text-sm">
                <span className="min-w-0 flex-1">
                  These lines were typed before the sample BOM became the style’s Masters BOM. Make them its BOM, then
                  change them in the BOM form.
                </span>
                <button
                  type="button"
                  className="btn-secondary h-8 px-3 text-xs"
                  disabled={busy}
                  onClick={async () => {
                    const result = await makeBom()
                    if (result) setDraft((d) => fromSpec(result, { runSizeIds, previous: d, operations }))
                  }}
                >
                  Make the BOM from these lines
                </button>
              </div>
            )}
            {(draft.boms.length > 0 || draft.lines.some(lineHasData)) && (
              <MaterialsTab
                draft={draft}
                update={update}
                spec={spec}
                lookups={lookups}
                items={items}
                onItemsFound={onItemsFound}
                hasBuyer={hasBuyer}
                gaps={byTab.materials}
                fromBom={draft.boms.length > 0}
                bomsById={bomsById}
              />
            )}
          </div>
        )
      case 'route':
        return (
          <RouteTab
            draft={draft}
            update={update}
            lookups={lookups}
            requestId={requestId}
            styleCode={requestStyle?.code ?? null}
            gaps={byTab.route}
          />
        )
    }
  }
  return (
    <fieldset disabled={busy} className="glass-card min-w-0 overflow-hidden">
      <form
        noValidate
        onSubmit={(e) => e.preventDefault()}
        onKeyDown={onFormKey}
        className="min-w-0"
      >
        <div ref={panelRef} className="min-w-0 space-y-3 p-4 sm:p-5">
          {SPEC_PARTS.map((p, i) => {
            const left = byTab[p.key].length
            const unfolded = open.has(p.key)
            return (
              <section
                key={p.key}
                data-spec-part
                ref={(el) => {
                  partRefs.current[p.key] = el
                }}
                className="border-border min-w-0 scroll-mt-24 rounded-xl border"
              >
                <button
                  type="button"
                  aria-expanded={unfolded}
                  aria-controls={`spec-part-${p.key}`}
                  onClick={() => toggle(p.key)}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left"
                >
                  {left ? (
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-current text-xs">
                      {i + 1}
                    </span>
                  ) : (
                    <CheckCircle2 size={24} className="text-primary shrink-0" aria-label="Done" />
                  )}
                  <span className="font-semibold">{p.title}</span>
                  {changed[p.key] && (
                    <span
                      className="bg-primary h-1.5 w-1.5 shrink-0 rounded-full"
                      role="img"
                      aria-label="changes not saved yet"
                      title="Changes not saved yet"
                    />
                  )}
                  <span className="ml-auto flex shrink-0 items-center gap-2">
                    {left ? (
                      <span className="badge-warning">{left} to fill</span>
                    ) : (
                      <span className="badge-success">Done</span>
                    )}
                    <ChevronDown
                      size={16}
                      className={cn('text-muted-foreground transition-transform', unfolded && 'rotate-180')}
                    />
                  </span>
                </button>
                {/* A folded part stays on the page, hidden, so nothing typed in it is lost. */}
                <div
                  id={`spec-part-${p.key}`}
                  hidden={!unfolded}
                  className="border-border min-w-0 space-y-4 border-t p-4"
                >
                  {partBody(p.key)}
                </div>
              </section>
            )
          })}
        </div>

        <div className="border-border bg-muted/20 flex flex-wrap items-center justify-between gap-3 border-t p-4">
          <p className={cn('min-w-0 text-sm', releaseNote ? 'warn-text' : 'text-muted-foreground')}>
            {releaseNote ||
              (!gaps.length && !release
                ? 'Ready. Releasing needs sampling approval: save the draft, and someone who can approve releases it.'
                : '')}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {dirty && <span className="text-muted-foreground mr-2 text-xs">Unsaved changes</span>}
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || !dirty}
              data-hotkey="save"
              title={`Save the draft (${keyLabel('mod+s')})`}
              onClick={() => void saveDraft()}
            >
              <Save size={15} /> {busy ? 'Saving…' : 'Save draft'}
            </button>
            {release && (
              <button type="button" className="btn-primary" onClick={tryRelease}>
                <Send size={15} /> Release for sampling
              </button>
            )}
          </div>
        </div>
      </form>
      {confirming && release && (
        <ReasonDialog
          title="Release this round for sampling?"
          description="Release freezes this round’s colours and pieces, measurements, materials and making route, and sets up the making steps from the route. Any change after this needs a new round."
          confirmLabel="Release for sampling"
          cancelLabel="Go back"
          requireReason={false}
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            release(spec)
          }}
        />
      )}
    </fieldset>
  )
}
