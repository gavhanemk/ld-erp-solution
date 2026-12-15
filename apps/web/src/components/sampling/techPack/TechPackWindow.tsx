'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { FileText, Loader2, Save, Shirt } from 'lucide-react'
import {
  TECH_PACK_SECTION_LABEL,
  TECH_PACK_STAGE_ONE,
  normaliseSpec,
  type SampleAttachment,
  type TechPackContent,
  type TechPackSection,
} from '@ld-erp/shared'
import { ApiError, api, apiErrorMessage, currentUser } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { isPicture, pictureForPdf } from '@/components/ui/FilePreview'
import { useConfirm } from '../spec/parts'
import type { TechPackPicture } from '../techPack'
import { colourwayGrid, coverFacts, freshenDraft, startDraft, styleColours, techPackMaterials } from '../techPackForm'
import { buildTechPackFormPdf, techPackPages, techPackPrinted, techPackVersionFileName } from '../techPackPages'
import type { Lookups, SampleRequest } from '../types'
import { ColourwaysPart, ConstructionPart, CoverPart, MaterialsPart, MeasurementsPart, SketchesPart } from './TechPackParts'

const LINKS = '/sampling/attachments'

export interface TechPackState {
  draft: { roundId: string; content: TechPackContent; updatedAt: string; updatedByName: string } | null
  versions: Array<{ id: string; version: number; roundId: string; revision: number; attachmentId: string | null; fileName: string | null; madeAt: string | null; madeByName: string | null }>
  lastContent: TechPackContent | null
}

/** What each section's unsaved dot compares. */
const sectionSlice: Record<TechPackSection, (c: TechPackContent) => unknown> = {
  cover: (c) => [c.cover, c.include.cover],
  sketches: (c) => [c.sketches, c.include.sketches],
  construction: (c) => [c.construction, c.include.construction],
  materials: (c) => [c.materials, c.include.materials],
  colourways: (c) => [c.colourways, c.include.colourways],
  measurements: (c) => [c.include.measurements],
  artwork: () => null,
  labels: () => null,
  revisions: () => null,
  quality: () => null,
}

/**
 * The tech pack window (owner, 15 Dec 2026): the industry's sections down the
 * left, each ticked in or left out of the PDF and dotted while it has unsaved
 * changes; the chosen section on the right. Save draft (Ctrl+S) keeps it to
 * finish later, apart from the sample; Make PDF saves it, draws the PDF one
 * section a page, files it in Files and makes it the next version. Materials,
 * measurements and colours are the sample's, changed in its specification.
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
  const [saved, setSaved] = useState('')
  const [base, setBase] = useState<string | null>(null)
  const [section, setSection] = useState<TechPackSection>('cover')
  const [busy, setBusy] = useState<'' | 'saving' | 'making'>('')
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const [note, setNote] = useState('')
  const { ask, dialog } = useConfirm()

  const load = useCallback(async () => {
    setError('')
    setStale(false)
    try {
      const res = await api.get<{ data: TechPackState }>(`/sampling/${request.id}/tech-packs`, { fresh: true })
      const userName = (currentUser() as { name?: string } | null)?.name ?? ''
      // A draft as the sample stands now: its notes found again on a new round's lines.
      const start = res.data.draft
        ? freshenDraft(request, res.data.draft.content)
        : startDraft(request, userName, res.data.lastContent)
      setState(res.data)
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
  const readOnly = !canEdit || !!busy
  const set = (change: (c: TechPackContent) => TechPackContent) => setContent((c) => (c ? change(c) : c))
  const dirty = !!content && JSON.stringify(content) !== saved
  const changedIn = (s: TechPackSection) => {
    if (!content) return false
    if (!saved) return true
    return JSON.stringify(sectionSlice[s](content)) !== JSON.stringify(sectionSlice[s](JSON.parse(saved) as TechPackContent))
  }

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

  const pagesInput = (pics: Record<string, TechPackPicture | null>) => ({
    request,
    round,
    lookups,
    content: content!,
    colours,
    materials,
    pictures: pics,
  })
  const make = async () => {
    if (!content) return
    setBusy('making')
    setNote('')
    try {
      if (!(await saveDraft())) return
      const pics: Record<string, TechPackPicture | null> = {}
      for (const s of content.sketches) {
        const file = files.find((f) => f.id === s.attachmentId)
        pics[s.key] = file ? await pictureForPdf(LINKS, file).catch(() => null) : null
      }
      const header = await api
        .get<{ data: { company: { name: string; address?: string | null; city?: string | null; state?: string | null; pincode?: string | null } } }>('/sampling/print-header')
        .catch(() => null)
      const company = header?.data.company
      const version = (state?.versions[0]?.version ?? 0) + 1
      const madeOn = new Date()
      const input = pagesInput(pics)
      const bytes = await buildTechPackFormPdf(techPackPages(input), {
        company: company?.name ?? '',
        address: [company?.address, company?.city, company?.state, company?.pincode].filter(Boolean).join(', '),
        sampleNo: request.number,
        styleNo: request.style?.code ?? '—',
        revision: round.revision,
        version,
        madeOn,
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
        content,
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

  const pages = useMemo(() => (content ? techPackPages({ ...pagesInput({}), content: { ...content, include: {} } }) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [content, colours, materials, lookups, round])
  const table = (s: TechPackSection, i = 0) => pages.find((p) => p.section === s)?.tables[i] ?? { title: '', head: [], widths: [], rows: [], empty: 'None yet.' }
  const spec = normaliseSpec(round.specification)
  const label = (s: TechPackSection) => `${TECH_PACK_STAGE_ONE.indexOf(s) + 1}. ${TECH_PACK_SECTION_LABEL[s]}`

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
              title={held || 'Save the draft, make the PDF, and file it in Files as the next version'}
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
        <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
          {/* On a phone the sections are a list to pick from above the part. */}
          <div className="md:hidden">
            <SmartSelect className="form-input w-full" value={section} onChange={(e) => setSection(e.target.value as TechPackSection)} aria-label="Section">
              {TECH_PACK_STAGE_ONE.map((s) => (
                <option key={s} value={s}>
                  {label(s)}
                </option>
              ))}
            </SmartSelect>
          </div>
          <nav className="hidden space-y-1 md:block" aria-label="Tech pack sections">
            {TECH_PACK_STAGE_ONE.map((s) => (
              <div key={s} className={cn('flex items-center gap-2 rounded-lg px-2 py-1.5', section === s ? 'bg-primary/10' : 'hover:bg-secondary/60')}>
                <input
                  type="checkbox"
                  className="accent-primary h-4 w-4"
                  checked={content.include[s] !== false}
                  disabled={readOnly}
                  title="In the PDF"
                  aria-label={`${TECH_PACK_SECTION_LABEL[s]} in the PDF`}
                  onChange={(e) => set((c) => ({ ...c, include: { ...c.include, [s]: e.target.checked } }))}
                />
                <button type="button" className={cn('min-w-0 flex-1 truncate text-left text-sm', section === s ? 'text-primary font-semibold' : 'text-foreground')} onClick={() => setSection(s)}>
                  {label(s)}
                </button>
                {changedIn(s) && <span className="bg-primary h-1.5 w-1.5 shrink-0 rounded-full" role="img" aria-label="changes not saved yet" />}
              </div>
            ))}
            <p className="text-muted-foreground px-2 pt-2 text-xs">Artwork, Labels and packing, Revisions and Quality come next.</p>
          </nav>
          <section className="min-w-0 space-y-3" aria-label={TECH_PACK_SECTION_LABEL[section]}>
            <h3 className="text-base font-semibold">
              {label(section)}
              {content.include[section] === false && <span className="text-muted-foreground ml-2 text-xs font-normal">· left out of the PDF</span>}
            </h3>
            {section === 'cover' && <CoverPart facts={coverFacts(request, round, colours)} content={content} set={set} readOnly={readOnly} />}
            {section === 'sketches' && <SketchesPart content={content} set={set} pictures={pictures} readOnly={readOnly} />}
            {section === 'construction' && <ConstructionPart instructions={spec.construction} content={content} set={set} readOnly={readOnly} />}
            {section === 'materials' && <MaterialsPart rows={materials} table={table('materials')} content={content} set={set} readOnly={readOnly} />}
            {section === 'colourways' && (
              <ColourwaysPart grid={colourwayGrid(content, materials, colours, lookups.items)} colours={colours} pieces={table('colourways', 1)} content={content} set={set} readOnly={readOnly} />
            )}
            {section === 'measurements' && <MeasurementsPart table={table('measurements')} />}
          </section>
        </div>
      )}
      {dialog}
    </FormFrame>
  )
}
