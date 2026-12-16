'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Brush,
  FileText,
  History,
  Loader2,
  Package,
  Palette,
  PenTool,
  Ruler,
  Save,
  Scissors,
  ShieldCheck,
  Shirt,
  Tag,
  type LucideIcon,
} from 'lucide-react'
import {
  TECH_PACK_SECTIONS,
  constructionFilled,
  TECH_PACK_SECTION_LABEL,
  normaliseSpec,
  type SampleAttachment,
  type TechPackContent,
  type TechPackSection,
} from '@ld-erp/shared'
import { ApiError, api, apiErrorMessage, currentUser } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { isPicture, pictureForPdf } from '@/components/ui/FilePreview'
import { useConfirm } from '../spec/parts'
import { longDay, type TechPackPicture } from '../techPack'
import {
  buyerComments,
  roundReasonSince,
  careLines,
  colourwayGrid,
  coverFacts,
  freshenDraft,
  makeProblem,
  startDraft,
  styleColours,
  techPackMaterials,
  withLogLine,
} from '../techPackForm'
import { buildTechPackFormPdf, techPackPages, techPackPrinted, techPackVersionFileName, type TechPackPagesInput } from '../techPackPages'
import type { Lookups, SampleRequest } from '../types'
import { logoPicture, washSymbolPictures } from './pdfPictures'
import {
  ArtworkPart,
  ColourwaysPart,
  ConstructionPart,
  CoverPart,
  LabelsPart,
  MaterialsPart,
  MeasurementsPart,
  QualityPart,
  RevisionsPart,
  SketchesPart,
} from './TechPackParts'

const LINKS = '/sampling/attachments'

export interface TechPackState {
  draft: { roundId: string; content: TechPackContent; updatedAt: string; updatedByName: string } | null
  versions: Array<{ id: string; version: number; roundId: string; revision: number; attachmentId: string | null; fileName: string | null; madeAt: string | null; madeByName: string | null }>
  lastContent: TechPackContent | null
  /** What the newest version printed from the specification, for "changed since". */
  lastPrinted?: Record<string, unknown> | null
}
type StyleFacts = { washCare?: string[]; composition?: string | null; mrp?: number | string | null }

const ICON: Record<TechPackSection, LucideIcon> = {
  cover: FileText,
  sketches: PenTool,
  construction: Scissors,
  materials: Package,
  colourways: Palette,
  measurements: Ruler,
  artwork: Brush,
  labels: Tag,
  revisions: History,
  quality: ShieldCheck,
}

/** What each section's unsaved dot compares. */
const sectionSlice: Record<TechPackSection, (c: TechPackContent) => unknown> = {
  cover: (c) => [c.cover.description, c.cover.frontSketch, c.cover.backSketch, c.include.cover],
  sketches: (c) => [c.sketches, c.include.sketches],
  // Its rows are the specification's (16 Dec 2026): only whether it is printed is the tech pack's.
  construction: (c) => [c.include.construction],
  materials: (c) => [c.materials, c.include.materials],
  colourways: (c) => [c.colourways, c.include.colourways],
  measurements: (c) => [c.include.measurements],
  artwork: (c) => [c.artwork, c.include.artwork],
  labels: (c) => [c.labels, c.include.labels],
  revisions: (c) => [c.include.revisions],
  quality: (c) => [c.quality, c.include.quality],
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
/** Today as it is in India, yyyy-mm-dd, for the version's log line. */
const indianDate = (d: Date) => new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)

/**
 * The tech pack window (owner, 15 Dec 2026), laid out as the other modules'
 * forms are (owner, 15 Dec 2026: "keep ui of form similar to other modules
 * structured and professional"): who, when and what changed at the top, as
 * every process window; a bar of the ten sections to jump between; then a
 * card for each, numbered, with its icon, an "In the PDF" tick and a dot
 * while it has unsaved changes, folding away to a line that says what it
 * holds. Save draft (Ctrl+S) keeps it to finish later, apart from the sample;
 * Make PDF saves it, draws the PDF one section a page, files it in Files and
 * makes it the next version. Materials, measurements and colours are the
 * sample's, changed in its specification.
 */
export function TechPackWindow({
  request,
  lookups,
  canEdit,
  held,
  post,
  onClose,
  onMade,
}: {
  request: SampleRequest
  lookups: Lookups
  /** Whoever may make or edit a sample, on a request that is not cancelled. */
  canEdit: boolean
  /** Why Make PDF waits: unsaved specification changes it would leave out. */
  held: string
  post: (action: string, data: unknown, roundId?: string) => Promise<SampleRequest>
  onClose: () => void
  onMade: (message: string) => void
}) {
  const round = request.rounds[0]
  const files = useMemo(() => (request.attachments ?? []) as SampleAttachment[], [request.attachments])
  const pictures = useMemo(() => files.filter((f) => isPicture(f)), [files])
  const [state, setState] = useState<TechPackState | null>(null)
  const [content, setContent] = useState<TechPackContent | null>(null)
  const [style, setStyle] = useState<StyleFacts | null>(null)
  const [washOptions, setWashOptions] = useState<Array<{ label: string; behavesAs: string | null }>>([])
  const [saved, setSaved] = useState('')
  const [base, setBase] = useState<string | null>(null)
  const [busy, setBusy] = useState<'' | 'saving' | 'making'>('')
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const [note, setNote] = useState('')
  const top = useRef<HTMLDivElement>(null)
  const { ask, dialog } = useConfirm()
  const userName = (currentUser() as { name?: string } | null)?.name ?? ''

  const load = useCallback(async () => {
    setError('')
    setStale(false)
    try {
      const [res, styleRes, washRes] = await Promise.all([
        api.get<{ data: TechPackState }>(`/sampling/${request.id}/tech-packs`, { fresh: true }),
        // The care label and the price ticket read the style; none yet is no care label yet.
        api.get<{ data: StyleFacts }>(`/sampling/${request.id}/style`, { fresh: true }).catch(() => null),
        api.get<{ data: Array<{ label: string; behavesAs: string | null }> }>('/masters/dropdown-values?list=WASH_CARE&limit=200').catch(() => null),
      ])
      // A draft as the sample stands now: its notes found again on a new round's lines.
      const opened = res.data.draft
        ? freshenDraft(request, res.data.draft.content)
        : startDraft(
            request,
            userName,
            res.data.lastContent,
            // A new version's "what changed" starts from why the round after the last version was started.
            roundReasonSince(request.rounds, res.data.versions[0]?.revision ?? null)
          )
      // The log is the made versions' (review, 15 Dec 2026): never a draft's, which may be older.
      const start = { ...opened, log: res.data.lastContent?.log ?? [] }
      setState(res.data)
      setStyle(styleRes?.data ?? null)
      setWashOptions(washRes?.data ?? [])
      setContent(start)
      // Nothing typed yet is nothing unsaved, even before the first save.
      setSaved(JSON.stringify(start))
      setBase(res.data.draft?.updatedAt ?? null)
    } catch (e) {
      setError(apiErrorMessage(e, 'The tech pack could not be read. Try again.'))
    }
    // The request read once when the window opens; its later changes come with a reopen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.id])
  useEffect(() => {
    void load()
  }, [load])

  const colours = useMemo(() => styleColours(request.rounds), [request.rounds])
  const materials = useMemo(() => techPackMaterials(request.rounds, colours), [request.rounds, colours])
  const care = useMemo(() => careLines(style?.washCare ?? [], washOptions), [style, washOptions])
  const comments = useMemo(() => buyerComments(request.rounds), [request.rounds])
  // Why the round after the last version was started (16 Dec 2026), to copy into "what changed".
  const roundReason = useMemo(
    () => (state?.versions.length ? roundReasonSince(request.rounds, state.versions[0].revision) : ''),
    [request.rounds, state]
  )
  const sizesMade = useMemo(() => {
    const made = new Set(colours.flatMap((c) => c.sizes.filter((z) => z.qty > 0).map((z) => z.sizeId)))
    return lookups.sizes.filter((z) => made.has(z.id)).map((z) => ({ id: z.id, code: z.code }))
  }, [colours, lookups.sizes])
  const nextVersion = (state?.versions[0]?.version ?? 0) + 1
  const readOnly = !canEdit || !!busy
  const set = (change: (c: TechPackContent) => TechPackContent) => setContent((c) => (c ? change(c) : c))
  const dirty = !!content && JSON.stringify(content) !== saved
  const changedIn = (s: TechPackSection) =>
    !!content && !!saved && JSON.stringify(sectionSlice[s](content)) !== JSON.stringify(sectionSlice[s](JSON.parse(saved) as TechPackContent))

  /** Saves the draft; false when it could not be (said in the window). */
  const saveDraft = async (): Promise<boolean> => {
    if (!content) return false
    setError('')
    try {
      const res = await api.put<{ data: { draft: NonNullable<TechPackState['draft']> } }>(`/sampling/${request.id}/tech-packs/draft`, {
        roundId: round.id,
        content,
        base,
      })
      setBase(res.data.draft.updatedAt)
      setSaved(JSON.stringify(content))
      return true
    } catch (e) {
      if (e instanceof ApiError && e.code === 'STALE_TECH_PACK') setStale(true)
      setError(apiErrorMessage(e, 'The tech pack could not be saved. Try again.'))
      return false
    }
  }
  const save = async () => {
    setBusy('saving')
    setNote('')
    if (await saveDraft()) setNote('Draft saved. Open it again from Files to carry on.')
    setBusy('')
  }

  const pagesInput = (c: TechPackContent, pics: Record<string, TechPackPicture | null>): TechPackPagesInput => ({
    request,
    round,
    lookups,
    content: c,
    colours,
    materials,
    pictures: pics,
    style,
    care,
    rounds: request.rounds,
  })
  const make = async () => {
    if (!content) return
    // Save stays pressable; what is missing is said where it is typed.
    const problem = makeProblem(content, nextVersion)
    if (problem) {
      setError(problem)
      top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    setBusy('making')
    setNote('')
    try {
      if (!(await saveDraft())) return
      const pics: Record<string, TechPackPicture | null> = {}
      const read = async (attachmentId: string | null) => {
        const file = attachmentId ? files.find((f) => f.id === attachmentId) : undefined
        return file ? await pictureForPdf(LINKS, file).catch(() => null) : null
      }
      for (const s of content.sketches) pics[s.key] = await read(s.attachmentId)
      for (const a of content.artwork) if (a.attachmentId) pics[`art:${a.key}`] = await read(a.attachmentId)
      const header = await api
        .get<{ data: { company: { name: string; address?: string | null; city?: string | null; state?: string | null; pincode?: string | null; logoUrl?: string | null } } }>('/sampling/print-header')
        .catch(() => null)
      const company = header?.data.company
      const version = nextVersion
      const madeOn = new Date()
      // This version's line in the log, printed on its own revisions page.
      const made = withLogLine(content, { version, date: indianDate(madeOn), revision: round.revision, by: content.cover.madeBy.trim() || userName })
      const input = pagesInput(made, pics)
      const [logo, washSymbols] = await Promise.all([logoPicture(company?.logoUrl), washSymbolPictures(care.symbols)])
      const bytes = await buildTechPackFormPdf(techPackPages(input), {
        company: company?.name ?? '',
        address: [company?.address, company?.city, company?.state, company?.pincode].filter(Boolean).join(', '),
        sampleNo: request.number,
        styleNo: request.style?.code ?? '—',
        revision: round.revision,
        version,
        madeOn,
        logo,
        washSymbols,
      })
      const fileName = techPackVersionFileName(request.number, round.revision, version, madeOn)
      const signed = await api.post<{ data: { uploadUrl: string; storagePath: string } }>(`/sampling/${request.id}/attachments/upload-url`, {
        fileName,
        sizeBytes: bytes.byteLength,
        forTechPack: true,
      })
      // The token is in the link itself: no header of ours goes with it.
      const sent = await fetch(signed.data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: new Blob([bytes], { type: 'application/pdf' }) })
      if (!sent.ok) throw new Error('The tech pack could not be sent. Check your connection and try again.')
      // On the latest round, whichever round the page shows; with the number printed on every page.
      await post('MAKE_TECH_PACK', {
        storagePath: signed.data.storagePath,
        fileName,
        version,
        content: made,
        printed: techPackPrinted(input),
      }, round.id)
      onMade(`Tech pack v${version} made and filed in Files.`)
    } catch (e) {
      setError(apiErrorMessage(e, 'The tech pack could not be made. Try again.'))
    } finally {
      setBusy('')
    }
  }
  const close = () => {
    if (!dirty || !canEdit) return onClose()
    ask({
      title: 'Close without saving?',
      description: 'The changes made since the draft was last saved are not kept.',
      confirmLabel: 'Close without saving',
      run: onClose,
    })
  }

  // Every page as the PDF would print it, for the parts that only show what the sample says.
  const pages = useMemo(
    () => (content ? techPackPages({ ...pagesInput(content, {}), content: { ...content, include: {} } }) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [content, colours, materials, lookups, round, style, care]
  )
  const table = (s: TechPackSection, i = 0) => pages.find((p) => p.section === s)?.tables[i] ?? { title: '', head: [], widths: [], rows: [], empty: 'None yet.' }
  const spec = normaliseSpec(round.specification)
  const label = (s: TechPackSection) => `${TECH_PACK_SECTIONS.indexOf(s) + 1}. ${TECH_PACK_SECTION_LABEL[s]}`
  const jump = (s: TechPackSection) => document.getElementById(`tech-pack-${s}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  /** What a folded card still says. */
  const summary = (s: TechPackSection): string => {
    if (!content) return ''
    const out = content.include[s] === false ? 'Left out of the PDF · ' : ''
    const what: Record<TechPackSection, string> = {
      cover: content.cover.description.trim() || 'Style and sample details',
      sketches: plural(content.sketches.length, 'sketch', 'sketches'),
      construction: plural(spec.constructionRows.filter(constructionFilled).length, 'row'),
      materials: plural(materials.length, 'line'),
      colourways: plural(colours.length, 'colour'),
      measurements: plural(spec.measurements.length ? new Set(spec.measurements.map((m) => m.name)).size : 0, 'point'),
      artwork: plural(content.artwork.length, 'row'),
      labels: content.labels.countryOfOrigin ? `Made in ${content.labels.countryOfOrigin}` : 'Care label and packing',
      revisions: plural(content.log.length, 'version'),
      quality: content.quality.aql ? `AQL ${content.quality.aql}` : 'Tests',
    }
    return out + what[s]
  }
  const part = (s: TechPackSection) => {
    if (!content) return null
    switch (s) {
      case 'cover':
        return <CoverPart facts={coverFacts(request, round, colours)} content={content} set={set} readOnly={readOnly} />
      case 'sketches':
        return <SketchesPart content={content} set={set} pictures={pictures} readOnly={readOnly} />
      case 'construction':
        return <ConstructionPart rows={spec.constructionRows.filter(constructionFilled)} notes={spec.construction} />
      case 'materials':
        return <MaterialsPart rows={materials} table={table('materials')} content={content} set={set} readOnly={readOnly} />
      case 'colourways':
        return <ColourwaysPart grid={colourwayGrid(content, materials, colours, lookups.items)} colours={colours} pieces={table('colourways', 1)} content={content} set={set} readOnly={readOnly} />
      case 'measurements':
        return <MeasurementsPart table={table('measurements')} />
      case 'artwork':
        return <ArtworkPart content={content} set={set} pictures={pictures} readOnly={readOnly} />
      case 'labels':
        return <LabelsPart content={content} set={set} readOnly={readOnly} care={care} style={style} sizes={sizesMade} />
      case 'revisions':
        return <RevisionsPart content={content} comments={comments} nextVersion={nextVersion} />
      case 'quality':
        return <QualityPart content={content} set={set} readOnly={readOnly} />
    }
  }

  return (
    <FormFrame
      icon={Shirt}
      title={`Tech pack — ${request.number} · Round ${round.revision}`}
      subtitle={
        state?.draft
          ? `Draft saved by ${state.draft.updatedByName}. ${state.versions.length ? `Last made: v${state.versions[0].version}.` : 'No version made yet.'}`
          : state?.versions.length
            ? `Starting from v${state.versions[0].version}.`
            : 'A new tech pack, filled from the sample and its style.'
      }
      width="max-w-6xl"
      busy={!!busy}
      error={error || null}
      onClose={close}
      primary={
        canEdit ? (
          <button type="button" className="btn-primary h-9 px-4 text-sm" disabled={!content || !!busy} onClick={() => void save()}>
            {busy === 'saving' ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save draft
          </button>
        ) : (
          <button type="button" className="btn-secondary h-9 px-4 text-sm" onClick={onClose}>
            Close
          </button>
        )
      }
      footer={
        canEdit ? (
          <>
            <button type="button" className="btn-secondary h-9 px-4 text-sm" onClick={close}>
              Close
            </button>
            <button
              type="button"
              className="btn-secondary h-9 px-4 text-sm"
              disabled={!content || !!busy || !!held}
              title={held || `Save the draft, make the PDF, and file it in Files as v${nextVersion}`}
              onClick={() => void make()}
            >
              {busy === 'making' ? <Loader2 size={15} className="animate-spin" /> : <FileText size={15} />} Make PDF
            </button>
          </>
        ) : undefined
      }
      footerNote={held ? <span className="warn-text">{held}</span> : note ? <span className="text-primary">{note}</span> : dirty ? 'Changes not saved yet' : undefined}
    >
      {stale && (
        <div className="warn-text mb-3 flex flex-wrap items-center gap-2 text-sm">
          Another window saved this tech pack since it was opened here.
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => void load()}>
            Open it again
          </button>
        </div>
      )}
      {!content ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 size={15} className="animate-spin" /> Reading the tech pack…
        </p>
      ) : (
        <div className="space-y-4">
          {/* Who, when and what changed, at the top as on every process window. */}
          <div ref={top} className="border-border bg-card scroll-mt-4 space-y-3 rounded-xl border p-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="form-label">Made by</span>
                <input
                  className="form-input w-full"
                  value={content.cover.madeBy}
                  disabled={readOnly}
                  maxLength={120}
                  onChange={(e) => set((c) => ({ ...c, cover: { ...c.cover, madeBy: e.target.value } }))}
                />
              </label>
              <div>
                <span className="form-label">Date</span>
                <p className="form-readout">{longDay(new Date())}</p>
                <span className="text-muted-foreground mt-1 block text-xs">Set when the PDF is made</span>
              </div>
              <div>
                <span className="form-label">Version</span>
                <p className="form-readout">
                  v{nextVersion} · Round {round.revision}
                </p>
              </div>
            </div>
            <label className="block">
              <span className="form-label">
                What changed in this version
                {nextVersion > 1 && <span className="ml-0.5 text-red-400">*</span>}
              </span>
              <textarea
                className={cn('form-input w-full', error && makeProblem(content, nextVersion) && 'border-red-400')}
                rows={2}
                maxLength={1000}
                disabled={readOnly}
                placeholder={nextVersion === 1 ? 'First version' : 'e.g. Sleeve shortened 1 cm; collar band changed to 3 cm'}
                value={content.revision.changed}
                onChange={(e) => set((c) => ({ ...c, revision: { changed: e.target.value } }))}
              />
            </label>
            {roundReason && !content.revision.changed.includes(roundReason) && !readOnly && (
              <p className="flex flex-wrap items-baseline gap-2 text-sm">
                <span className="text-muted-foreground text-xs">Why the new round was started:</span>
                <span>{roundReason}</span>
                <button
                  type="button"
                  className="text-primary text-xs font-medium hover:underline"
                  onClick={() =>
                    set((x) => ({ ...x, revision: { changed: [x.revision.changed.trim(), roundReason].filter(Boolean).join('; ') } }))
                  }
                >
                  Copy
                </button>
              </p>
            )}
            {comments.length > 0 && (
              <div className="space-y-1">
                <span className="text-muted-foreground text-xs">The buyer’s comments, to copy from:</span>
                <ul className="space-y-1 text-sm">
                  {comments.map((c, i) => (
                    <li key={i} className="flex flex-wrap items-baseline gap-2">
                      <span className="text-muted-foreground text-xs">
                        Round {c.revision} · {c.colour}
                      </span>
                      <span>{c.comments}</span>
                      {!readOnly && (
                        <button
                          type="button"
                          className="text-primary text-xs font-medium hover:underline"
                          onClick={() =>
                            set((x) => ({ ...x, revision: { changed: [x.revision.changed.trim(), c.comments].filter(Boolean).join('; ') } }))
                          }
                        >
                          Copy
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* The ten sections, to jump between. */}
          <nav className="flex flex-wrap gap-1.5" aria-label="Jump to a section">
            {TECH_PACK_SECTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => jump(s)}
                className={cn(
                  'border-border flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors hover:border-primary hover:text-primary',
                  content.include[s] === false ? 'text-muted-foreground' : 'text-foreground'
                )}
              >
                {label(s)}
                {changedIn(s) && <span className="bg-primary h-1.5 w-1.5 rounded-full" role="img" aria-label="changes not saved yet" />}
              </button>
            ))}
          </nav>

          {TECH_PACK_SECTIONS.map((s) => (
            <Section
              key={s}
              id={`tech-pack-${s}`}
              icon={ICON[s]}
              title={label(s)}
              foldable
              summary={summary(s)}
              actions={
                <>
                  {changedIn(s) && <span className="text-primary text-xs">Not saved</span>}
                  <label className="text-muted-foreground flex cursor-pointer items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      className="accent-primary h-4 w-4"
                      checked={content.include[s] !== false}
                      disabled={readOnly}
                      onChange={(e) => set((c) => ({ ...c, include: { ...c.include, [s]: e.target.checked } }))}
                    />
                    In the PDF
                  </label>
                </>
              }
            >
              {part(s)}
            </Section>
          ))}
        </div>
      )}
      {dialog}
    </FormFrame>
  )
}
