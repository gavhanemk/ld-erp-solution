'use client'
import { useMemo, useState } from 'react'
import { Link2, LockKeyhole, Pencil, Plus, Shirt } from 'lucide-react'
import { STYLE_STAGE_LABEL, type StyleStage } from '@ld-erp/shared'
import { api, apiErrorMessage } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { Section } from '@/components/purchase/Section'
import { Field } from './SampleSpecEditor'
import { draftLoss, refitText, styleRules } from './samplingFlow'
import { sampleStyleFields } from './sampleStyleFields'
import type { Lookups, SampleRequest } from './types'

/** In sampling reads as waiting (amber), production as done (green), as the badge colours mean. */
export function StageBadge({ stage }: { stage: StyleStage }) {
  return (
    <span className={stage === 'DEVELOPMENT' ? 'badge-warning' : 'badge-success'}>
      {STYLE_STAGE_LABEL[stage]}
    </span>
  )
}

type Opened = 'create' | 'edit' | 'colour' | 'link' | null
type Post = (action: string, data: unknown) => Promise<SampleRequest>

/**
 * The style a request samples. The buyer's style is usually new to us, so it
 * is made here as a development style, kept off orders and production until
 * its sample is handed over; a re-sample uses a style we already have.
 *
 * Every change goes through the request's own actions (CREATE_STYLE,
 * LINK_STYLE, UPDATE_STYLE), which refit the draft specification to the
 * style. That is why they wait while the specification has unsaved changes:
 * the refit would be drawn over them.
 */
export function SampleStyleCard({
  request,
  lookups,
  canEdit,
  held,
  post,
  notify,
}: {
  request: SampleRequest
  lookups: Lookups
  /** Sampling edit permission on a request that is neither cancelled nor handed over. */
  canEdit: boolean
  /** Why style changes wait, while the specification has unsaved changes. */
  held: string
  post: Post
  notify: (message: string) => void
}) {
  const [opened, setOpened] = useState<Opened>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const style = request.style
  const rules = styleRules(request)
  const changeBlocked = rules.fixed || held
  const editBlocked = rules.editBlocked || held
  // A draft saved before requests had a style of their own may already name
  // one; a request released before then was made in one, and may still take
  // that one (and only that one) as its style.
  const latest = request.rounds[0]
  const namedId =
    rules.releasedStyleId || (latest.state === 'DRAFT' ? latest.specification.styleId : '')
  const draftStyle =
    !style && namedId
      ? lookups.styles.find((s) => s.id === namedId && s.brandId === request.brandId)
      : undefined
  const draftLinkBlocked = rules.releasedStyleId ? rules.closed || held : changeBlocked
  const run = async (action: string, data: unknown, said: (r: SampleRequest) => string) => {
    setBusy(true)
    setError('')
    try {
      const updated = await post(action, data)
      setOpened(null)
      // What the refit cleared from the draft, as the server counted it in the new event.
      const latestEvent = updated.events.find((e) => e.action === action)
      const cleared = refitText(latestEvent?.detail.data?.refit)
      notify(cleared ? `${said(updated)} ${cleared}` : said(updated))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the style. Try again.')
    } finally {
      setBusy(false)
    }
  }
  // The style whole, for Edit style and Add colour: the request holds only a few of its fields.
  const [whole, setWhole] = useState<Record<string, unknown> | null>(null)
  const open = (next: Opened) => {
    setError('')
    setWhole(null)
    setOpened(next)
    if (next === 'edit' || next === 'colour')
      api
        .get<{ data: Record<string, unknown> }>(`/sampling/${request.id}/style`, { fresh: true })
        .then((r) => setWhole(r.data))
        .catch((e) => {
          setOpened(null)
          setError(apiErrorMessage(e, 'Could not open the style. Try again.'))
        })
  }
  const close = () => {
    if (busy) return
    setError('')
    setOpened(null)
  }
  // Made once for the request: a new list on every redraw of the sample page
  // (its "saved" note fading) would reset whatever had been typed in the form.
  const styleFields = useMemo(
    () => sampleStyleFields({ brandName: request.brand.name, requestId: request.id }),
    [request.brand.name, request.id]
  )
  // The draft is refitted to the style as saved: what that would clear is said first, and waits for a yes.
  const [clearing, setClearing] = useState<{ loss: string; answer: (yes: boolean) => void } | null>(null)
  const askToClear = (loss: string) =>
    new Promise<boolean>((answer) =>
      setClearing({
        loss,
        answer: (yes) => {
          setClearing(null)
          answer(yes)
        },
      })
    )
  const notes =[...new Set([style ? rules.editBlocked : '', rules.fixed, held].filter(Boolean))]
  return (
    <Section
      icon={Shirt}
      title="Style for this sample"
      actions={
        canEdit &&
        style && (
          <>
            <button
              type="button"
              className="btn-secondary h-8 px-3 text-xs"
              disabled={!!editBlocked}
              onClick={() => open('colour')}
            >
              <Plus size={14} /> Add colour
            </button>
            <button
              type="button"
              className="btn-secondary h-8 px-3 text-xs"
              disabled={!!editBlocked}
              onClick={() => open('edit')}
            >
              <Pencil size={14} /> Edit style
            </button>
            <button
              type="button"
              className="btn-ghost h-8 px-3 text-xs"
              disabled={!!changeBlocked}
              onClick={() => open('link')}
            >
              <Link2 size={14} /> Change style
            </button>
          </>
        )
      }
    >
      <div className="space-y-4">
        {style ? (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <div className="min-w-0">
                <p className="text-muted-foreground text-xs">Style</p>
                <p className="mt-1 font-medium">
                  <span className="font-mono">{style.code}</span> · {style.name}
                </p>
                <div className="mt-1.5">
                  <StageBadge stage={style.stage} />
                </div>
              </div>
              <div className="min-w-0">
                <p className="text-muted-foreground text-xs">Size run</p>
                <p className="mt-1 font-medium">{runName(lookups, style.sizeGroupId)}</p>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  {runSizes(lookups, style.sizeGroupId).join(', ')}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-muted-foreground text-xs">Garment category</p>
                <p className="mt-1 font-medium">{style.category || 'Not set'}</p>
              </div>
              <div className="min-w-0">
                <p className="text-muted-foreground text-xs">Season</p>
                <p className="mt-1 font-medium">{style.season || 'Not set'}</p>
              </div>
            </div>
            <div>
              <p className="text-muted-foreground text-xs">Colours</p>
              {style.colors.length ? (
                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                  {style.colors.map((c) => (
                    <li key={c} className="badge-neutral">
                      {c}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-sm">
                  No colours yet. Add the colours the buyer wants sampled.
                </p>
              )}
            </div>
            {!style.isActive && (
              <p className="warn-text text-sm">
                This style has been switched off in Masters → Styles.
              </p>
            )}
          </div>
        ) : (
          <div className="border-border rounded-lg border border-dashed p-4">
            <p className="font-medium">No style yet</p>
            {canEdit && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!!changeBlocked}
                  onClick={() => open('create')}
                >
                  <Plus size={15} /> Create development style
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!!changeBlocked}
                  onClick={() => open('link')}
                >
                  <Link2 size={15} /> Use an existing style
                </button>
              </div>
            )}
            {canEdit && draftStyle && !draftLinkBlocked && (
              <p className="mt-3 text-sm">
                {rules.releasedStyleId
                  ? 'Earlier rounds were made in'
                  : 'The draft specification already names'}{' '}
                <span className="font-mono">{draftStyle.code}</span> · {draftStyle.name}.{' '}
                <button
                  type="button"
                  className="text-primary font-medium hover:underline"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      'LINK_STYLE',
                      { styleId: draftStyle.id },
                      () => `${draftStyle.code} is now this request’s style.`
                    )
                  }
                >
                  Use {draftStyle.code} for this request
                </button>
              </p>
            )}
          </div>
        )}
        {canEdit &&
          notes.map((note) => (
            <p key={note} className="text-muted-foreground flex items-start gap-2 text-xs">
              <LockKeyhole size={13} className="mt-0.5 shrink-0" /> {note}
            </p>
          ))}
        {error && !opened && (
          <p role="alert" className="warn-text text-sm">
            {error}
          </p>
        )}
        {(opened === 'create' || ((opened === 'edit' || opened === 'colour') && whole)) && (
          // The Masters style form itself (owner, 14 Dec 2026), saved through the
          // request: linked to it, in development, the draft refitted, all at once.
          <MasterFormDialog<{ id: string }>
            open
            onClose={close}
            onSaved={() => {}}
            resource="styles"
            fields={styleFields}
            record={opened === 'create' ? null : (whole as { id: string })}
            title="Style"
            columns={4}
            wide
            heading={opened === 'create' ? 'Create development style' : opened === 'colour' ? 'Add colour' : 'Edit style'}
            subheading={`${request.brand.name} · for ${request.number} ${request.title}`}
            submitLabel={opened === 'create' ? 'Create development style' : 'Save style'}
            initialValues={{
              brandId: request.brandId,
              name: request.buyerStyleRef || request.title,
              category: request.garmentCategory ?? '',
              season: request.season ?? '',
              isActive: true,
            }}
            save={async (payload) => {
              // The code is the server's and the brand the request's: neither is sent.
              const { code: _code, codePreview: _preview, brandId: _brand, ...data } = payload
              const loss = draftLoss(
                request,
                {
                  colors: Array.isArray(data.colors) ? (data.colors as string[]) : [],
                  sizeGroupId: typeof data.sizeGroupId === 'string' ? data.sizeGroupId : null,
                },
                lookups.sizes
              )
              if (loss && !(await askToClear(loss))) return { keepOpen: true }
              const action = opened === 'create' ? 'CREATE_STYLE' : 'UPDATE_STYLE'
              const updated = await post(action, data)
              const saved = updated.events.find((e) => e.action === action)?.detail.data
              const cleared = refitText(saved?.refit)
              const said =
                opened === 'create'
                  ? `${updated.style?.code ?? 'The style'} was created in sampling. The specification now follows it.`
                  : `${updated.style?.code ?? 'The style'} was updated. The draft specification keeps what still fits.`
              // A routing picked on the form fills the specification's route (15 Dec 2026).
              const routed = saved?.route === 'filled' ? ' Its route in the specification is filled from the routing; change it there if needed.' : ''
              notify(`${said}${routed}${cleared ? ` ${cleared}` : ''}`)
            }}
          />
        )}
        {clearing && (
          <ReasonDialog
            title="Clear part of the draft specification?"
            description={`${clearing.loss} The style as saved does not have those colours or sizes.`}
            confirmLabel={opened === 'create' ? 'Create and clear them' : 'Save and clear them'}
            cancelLabel="Go back"
            danger
            requireReason={false}
            onCancel={() => clearing.answer(false)}
            onConfirm={() => clearing.answer(true)}
          />
        )}
        {opened === 'link' && (
          <LinkWindow
            request={request}
            lookups={lookups}
            initialId={draftStyle?.id ?? ''}
            busy={busy}
            error={error}
            onClose={close}
            onLink={(styleId) =>
              void run('LINK_STYLE', { styleId }, (r) =>
                r.style
                  ? `${r.style.code} is now this request’s style. The draft specification keeps what fits it.`
                  : 'The style was taken off this request. Create or choose another before preparing the specification.'
              )
            }
          />
        )}
      </div>
    </Section>
  )
}

const runName = (lookups: Lookups, id: string | null) =>
  lookups.sizeGroups.find((g) => g.id === id)?.name ?? (id ? 'Size run' : 'Not set')
const runSizes = (lookups: Lookups, id: string | null) =>
  id ? lookups.sizes.filter((s) => s.sizeGroupId === id).map((s) => s.code) : []

/** A style we already have: a re-sample, or one no open request is developing. */
function LinkWindow({
  request,
  lookups,
  initialId,
  busy,
  error,
  onClose,
  onLink,
}: {
  request: SampleRequest
  lookups: Lookups
  initialId: string
  busy: boolean
  error: string
  onClose: () => void
  onLink: (styleId: string | null) => void
}) {
  // A style in sampling belongs to the open request developing it; the server
  // refuses it to any other, so it is not offered.
  const developedElsewhere = (s: Lookups['styles'][number]) =>
    s.stage === 'DEVELOPMENT' && (s.sampleRequests ?? []).some((r) => r.id !== request.id)
  const options = lookups.styles
    .filter(
      (s) => s.brandId === request.brandId && s.id !== request.styleId && !developedElsewhere(s)
    )
    .sort((a, b) => a.code.localeCompare(b.code))
  const [styleId, setStyleId] = useState(initialId)
  const [problem, setProblem] = useState('')
  // A change that would clear part of the draft, waiting for a yes.
  const [pending, setPending] = useState<{ styleId: string | null; loss: string } | null>(null)
  const picked = options.find((s) => s.id === styleId)
  const current = request.style
  const link = (next: string | null) => {
    const to = next ? lookups.styles.find((s) => s.id === next) : null
    const loss = draftLoss(request, to ?? null, lookups.sizes)
    if (loss) setPending({ styleId: next, loss })
    else onLink(next)
  }
  return (
    <FormFrame
      icon={Link2}
      title={current ? 'Change the style' : 'Use an existing style'}
      subtitle={`${request.brand.name} styles, in sampling or in production`}
      width="max-w-2xl"
      busy={busy}
      error={problem || error}
      onClose={onClose}
      primary={
        <button
          type="submit"
          form="sample-link-style"
          className="btn-primary"
          disabled={busy || !options.length}
        >
          {busy ? 'Saving…' : 'Use this style'}
        </button>
      }
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          {current && (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => link(null)}
            >
              Take {current.code} off
            </button>
          )}
        </>
      }
      footerNote="The draft keeps its colours, sizes, measurements and material lines where the style has them; anything else is cleared, after you confirm."
    >
      <form
        id="sample-link-style"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!styleId) {
            setProblem('Pick the style to sample.')
            return
          }
          link(styleId)
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <Section icon={Link2} title="Style">
          <div className="space-y-3">
          {current && (
            <p className="text-muted-foreground text-xs">
              Now sampling <span className="font-mono">{current.code}</span> · {current.name}. Take
              it off to move this request to another brand.
            </p>
          )}
          {options.length ? (
            <Field
              label="Style"
              required
              hint="Active styles of this brand."
            >
              <SmartSelect
                className="form-input"
                value={styleId}
                onChange={(e) => {
                  setStyleId(e.target.value)
                  setProblem('')
                }}
              >
                <option value="">Pick a style</option>
                {options.map((s) => (
                  <option
                    key={s.id}
                    value={s.id}
                    data-sub={`${STYLE_STAGE_LABEL[s.stage]} · ${runName(lookups, s.sizeGroupId)} · ${s.colors.length} colour${s.colors.length === 1 ? '' : 's'}`}
                  >
                    {s.code} · {s.name}
                  </option>
                ))}
              </SmartSelect>
            </Field>
          ) : (
            <p className="border-border text-muted-foreground rounded-lg border border-dashed p-4 text-sm">
              No other active styles for {request.brand.name}. Create a development style from the
              tech pack instead.
            </p>
          )}
          {picked && (
            <div className="border-border space-y-2 rounded-lg border p-3 text-sm">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-mono">{picked.code}</span> · {picked.name}
                <StageBadge stage={picked.stage} />
              </p>
              <p className="text-muted-foreground">
                Size run: {runName(lookups, picked.sizeGroupId)}
                {picked.sizeGroupId ? ` · ${runSizes(lookups, picked.sizeGroupId).join(', ')}` : ''}
              </p>
              <p className="text-muted-foreground">
                Colours: {picked.colors.length ? picked.colors.join(', ') : 'none yet'}
              </p>
              {(!picked.sizeGroupId || !picked.colors.length) && (
                <p className="warn-text">
                  This style has no {!picked.sizeGroupId ? 'size run' : 'colours'} yet, so the
                  specification cannot be completed on it until it has.
                </p>
              )}
              {draftLoss(request, picked, lookups.sizes) && (
                <p className="warn-text">{draftLoss(request, picked, lookups.sizes)}</p>
              )}
            </div>
          )}
          </div>
          </Section>
        </fieldset>
      </form>
      {pending && (
        <ReasonDialog
          title="Clear part of the draft specification?"
          description={`${pending.loss} ${pending.styleId ? 'The style chosen does not have those colours or sizes.' : 'Without a style the draft cannot keep its colours, sizes, measurements or the material lines for one colour.'}`}
          confirmLabel={pending.styleId ? 'Use this style and clear them' : 'Take the style off'}
          cancelLabel="Go back"
          danger
          requireReason={false}
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => {
            const next = pending.styleId
            setPending(null)
            onLink(next)
          }}
        />
      )}
    </FormFrame>
  )
}
