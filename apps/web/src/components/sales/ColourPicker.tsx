'use client'

import { useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { ChevronDown } from 'lucide-react'
import { useEscape } from '@/lib/useEscape'
import { usePhone } from '@/lib/usePhone'
import { PickPanel, PickSheet } from '@/components/ui/PickPanel'

export interface ColourChoice {
  /** The colour's own item (a variant of the garment). */
  id: string
  colour: string
  code: string
}

/**
 * The colours of a garment on a sales order line (9 Dec 2026, the owner: the
 * garment is one item; pick its colours here, all or two or three as the
 * order needs). A box like the others in the row; its list is the one every
 * colour box opens (26 Dec 2026): search or paste, Select all, a sheet on a phone.
 */
export function ColourPicker({
  choices,
  picked,
  onChange,
  className = '',
  label,
  allLabel,
}: {
  choices: ColourChoice[]
  picked: string[]
  onChange: (ids: string[]) => void
  className?: string
  /** For screen readers: "Row 1 colours". */
  label: string
  /** Shown on the box when every colour is ticked ("All colours"), in place of the names. */
  allLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const names = choices.filter((c) => picked.includes(c.id)).map((c) => c.colour)
  const all = choices.length > 0 && choices.every((c) => picked.includes(c.id))
  const phone = usePhone()
  const setMany = (ids: string[], on: boolean) => onChange(on ? [...picked, ...ids.filter((id) => !picked.includes(id))] : picked.filter((id) => !ids.includes(id)))
  const panel = (
    <PickPanel
      word="colour"
      options={choices.map((c) => ({ id: c.id, name: c.colour, code: c.code }))}
      isTicked={(id) => picked.includes(id)}
      onSet={setMany}
      dots
      phone={phone}
      onDone={() => setOpen(false)}
    />
  )

  return (
    <Popover.Root
      open={open}
      onOpenChange={setOpen}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${names.join(', ') || 'none picked'}`}
          title={names.join(', ') || undefined}
          className={`${className} relative flex items-center pr-7 text-left ${names.length ? 'text-foreground' : 'text-muted-foreground'}`}
          data-colour-picker
        >
          <span className="truncate">
            {all && allLabel ? allLabel : names.length === 0 ? 'Pick colours' : names.length <= 2 ? names.join(', ') : `${names.slice(0, 2).join(', ')} +${names.length - 2}`}
          </span>
          <ChevronDown size={13} className="text-muted-foreground pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
        </button>
      </Popover.Trigger>
      {open && phone ? (
        <PickSheet title={label} onDone={() => setOpen(false)}>
          {panel}
        </PickSheet>
      ) : (
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onEscapeKeyDown={(e) => e.preventDefault()}
            // Escape closes the list only, never the order it sits in.
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return
              e.stopPropagation()
              setOpen(false)
            }}
            className="bg-popover border-border z-[1000] flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-[max(var(--radix-popover-trigger-width),18rem)] max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-lg border shadow-xl"
          >
            {panel}
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  )
}
