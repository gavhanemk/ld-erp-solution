'use client'

import { useCallback, useEffect, useState } from 'react'
import { Printer, Tags } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { itemShade, type ShadeFields } from '@/lib/items'
import { openPrintTab, printLabels, qtyText } from './packageTypes'
import type { InwardRef } from './InwardStickers'
import { ChangeStickers } from './ChangeStickers'

interface Ready {
  count: number
  groups: Array<
    {
      key: string
      sourceRef: string | null
      /** The PO its receipt line was on (a Book GRN receipt holds several). */
      poNumber?: string | null
      itemCode?: string
      item: string
      store: string
      unit: string
      qty: number
      each?: number | null
      packType?: string
      lots?: string[]
      ids: string[]
    } & ShadeFields
  >
}

/**
 * The window in the middle of the screen after stock comes in: its stickers
 * were made by themselves, here they are to print. Nothing to fill in —
 * "Later" leaves them on Stickers → Ready to print. The ERP's own window
 * (FormFrame), with the stickers in a table, like every other (owner, 11 Dec
 * 2026).
 */
export function StickersReady({ source, onClose, onDone }: { source: InwardRef; onClose: () => void; onDone?: (message: string) => void }) {
  const [ready, setReady] = useState<Ready | null>(null)

  const load = useCallback(
    () =>
      api
        .get<{ data: Ready }>(`/packages/ready?${new URLSearchParams({ sourceType: source.type, sourceId: source.id })}`)
        .then((r) => r.data),
    [source.type, source.id],
  )

  useEffect(() => {
    let live = true
    load()
      .then((r) => {
        if (!live) return
        if (!r.count) return onClose()
        setReady(r)
      })
      .catch(() => live && onClose())
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load])

  if (!ready) return null
  return <ReadyWindow ready={ready} part={source.type !== 'OPENING'} onClose={onClose} onDone={onDone} reload={() => load().then(setReady)} />
}

/** "1 sticker of 500 mtr", "5 stickers of 100 mtr", or "3 stickers, 250 mtr in all" when they differ. */
function stickerLine(g: Ready['groups'][number]) {
  const n = g.ids.length
  if (n === 1) return `1 sticker of ${qtyText(g.qty)} ${g.unit}`
  if (g.each != null) return `${n} stickers of ${qtyText(g.each)} ${g.unit} each`
  return `${n} stickers, ${qtyText(g.qty)} ${g.unit} in all`
}

function ReadyWindow({
  ready,
  part,
  onClose,
  onDone,
  reload,
}: {
  ready: Ready
  /** Changed stickers may leave part loose; opening stock is all or nothing. */
  part: boolean
  onClose: () => void
  onDone?: (message: string) => void
  reload: () => Promise<void>
}) {
  const ids = ready.groups.flatMap((g) => g.ids)
  const ref = ready.groups[0]?.sourceRef
  // One item's stickers being changed: how many, and how much on each.
  const [changing, setChanging] = useState<Ready['groups'][number] | null>(null)

  return (
    <>
      <FormFrame
        icon={Tags}
        title={`${ready.count} ${ready.count === 1 ? 'sticker' : 'stickers'} ready`}
        subtitle={`${ref ? `${ref} · ` : ''}Made automatically from what came in. Print them and stick them on.`}
        // Escape closes this window only — not while the Change window is open over it.
        onClose={() => {
          if (!changing) onClose()
        }}
        width="max-w-4xl"
        primaryInHeader={false}
        footerNote="Later: they wait in Inventory → Stickers → Ready to print."
        footer={
          <button type="button" className="btn-secondary" onClick={onClose}>
            Later
          </button>
        }
        primary={
          <button
            type="button"
            className="btn-primary"
            autoFocus
            onClick={() => {
              printLabels(ids)
              onDone?.(`The stickers for ${ref ?? 'it'} have opened in a new tab: press Print there.`)
              onClose()
            }}
          >
            <Printer size={15} /> Print now
          </button>
        }
      >
        {/* In a white titled panel, as the receipt windows hold their tables (owner, 12 Dec 2026). */}
        <Section icon={Tags} title="Stickers to print">
          <div className="border-border overflow-x-auto rounded-lg border">
            <table className="data-table table-compact w-full min-w-[36rem]">
              <thead>
                <tr className="divide-border/60 divide-x">
                  <th>Item</th>
                  <th>Stickers</th>
                  <th>Location</th>
                  <th>Lot No</th>
                  <th className="w-px">
                    <span className="sr-only">Change</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {ready.groups.map((g) => (
                  <tr key={g.key}>
                    <td className="min-w-[12rem]">
                      <span className="text-foreground block text-sm font-medium">{g.item}</span>
                      {itemShade(g) && <span className="text-muted-foreground block text-xs">{itemShade(g)}</span>}
                      {(g.itemCode || g.poNumber) && (
                        <span className="text-muted-foreground block text-[11px]">
                          {g.itemCode && <span className="font-mono">{g.itemCode}</span>}
                          {g.itemCode && g.poNumber && ' · '}
                          {g.poNumber && (
                            <>
                              PO <span className="font-mono">{g.poNumber}</span>
                            </>
                          )}
                        </span>
                      )}
                    </td>
                    <td className="text-sm">{stickerLine(g)}</td>
                    <td className="whitespace-nowrap text-sm">{g.store}</td>
                    <td className="whitespace-nowrap font-mono text-xs">{g.lots?.length ? g.lots.join(', ') : <span className="text-muted-foreground">—</span>}</td>
                    <td className="w-px whitespace-nowrap pr-3 text-right">
                      <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setChanging(g)} aria-label={`Change the stickers of ${g.item}`}>
                        Change
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      </FormFrame>
      {changing && (
        <ChangeStickers
          line={changing}
          part={part}
          onClose={() => setChanging(null)}
          onDone={() => {
            setChanging(null)
            void reload()
          }}
        />
      )}
    </>
  )
}

/**
 * "Print stickers" on a document: makes any stickers it has not had yet, by
 * the item rules, and opens all of its stickers to print. Call it from the
 * click itself, so the print tab is not blocked as a pop-up.
 */
export async function printDocStickers(source: { type: InwardRef['type']; id: string }): Promise<string> {
  const tab = openPrintTab()
  try {
    const res = await api.post<{ data: { made: number; ids: string[] } }>('/packages/auto', { sourceType: source.type, sourceId: source.id })
    if (!res.data.ids.length) {
      tab?.close()
      return 'Nothing to print: none of it is in stock with a sticker any more.'
    }
    printLabels(res.data.ids, tab)
    return `${res.data.ids.length} ${res.data.ids.length === 1 ? 'sticker has' : 'stickers have'} opened in a new tab: press Print there.`
  } catch (err) {
    tab?.close()
    return err instanceof ApiError ? err.message : 'Could not open the stickers.'
  }
}
