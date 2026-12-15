'use client'

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Loader2, Plus, Truck } from 'lucide-react'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/utils'

/**
 * The Vehicle number box on Receive goods (owner, 10 Dec 2026).
 *
 * A text box with this supplier's vehicles under it: every vehicle their goods
 * have come in on before, the most recently used first, each as a number
 * plate with how many receipts it came on and when it last did. The list opens
 * on every click — with no vehicles saved yet it says so, rather than showing
 * nothing and looking broken — and is fetched again whenever the supplier
 * changes. A number not in the list is simply typed: the list says it is new,
 * and the receipt's save keeps it against the supplier (supplierVehicles on
 * the API), so it is offered next time. Plates are written in capitals.
 *
 * Keys as the other pickers: the arrows move through the list, Enter takes the
 * highlighted vehicle (or, with none highlighted, moves on like any box),
 * Escape shuts the list only.
 */
interface SupplierVehicle {
  id: string
  vehicleNo: string
  useCount: number
  lastUsedAt: string
}

/** Letters and digits only: "MH 04 AB 1234" and "mh04ab1234" are one vehicle. */
const keyOf = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '')

export function SupplierVehicleInput({
  supplierId,
  supplierName,
  value,
  onChange,
  className,
  emptyHint = 'Pick the order first',
  listUrl = (id: string) => `/purchase/supplier-vehicles/${id}`,
}: {
  supplierId: string | null | undefined
  supplierName?: string | null
  value: string
  onChange: (value: string) => void
  className?: string
  /** What the box says before there is a supplier to list vehicles for. */
  emptyHint?: string
  /**
   * Where the vehicles are read from: Purchase's list by default; Job Work Out's
   * Send out reads the same list under its own right (inventory), for the job worker.
   */
  listUrl?: (supplierId: string) => string
}) {
  const [vehicles, setVehicles] = useState<SupplierVehicle[]>([])
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!supplierId) {
      setVehicles([])
      return
    }
    let live = true
    setLoading(true)
    api
      .get<{ data: SupplierVehicle[] }>(listUrl(supplierId))
      .then((res) => live && setVehicles(res.data))
      // Without the list the box is a plain text box, as it always was.
      .catch(() => live && setVehicles([]))
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [supplierId])

  const typedKey = keyOf(value)
  // While the box holds a saved vehicle exactly, the whole list stays on offer to change it.
  const exact = vehicles.find((v) => keyOf(v.vehicleNo) === typedKey)
  const shown = useMemo(
    () => (typedKey && !exact ? vehicles.filter((v) => keyOf(v.vehicleNo).includes(typedKey)) : vehicles),
    [vehicles, typedKey, exact]
  )
  const isNew = typedKey.length > 0 && !exact

  const pick = (v: SupplierVehicle) => {
    onChange(v.vehicleNo)
    setOpen(false)
    setActive(-1)
    inputRef.current?.focus()
  }

  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) setOpen(true)
      else if (shown.length) setActive((a) => (a + 1) % shown.length)
    } else if (open && e.key === 'ArrowUp' && shown.length) {
      e.preventDefault()
      setActive((a) => (a <= 0 ? shown.length - 1 : a - 1))
    } else if (open && e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      // The highlighted vehicle, if one is; then on to the next box like any other.
      if (active >= 0 && shown[active]) pick(shown[active])
      else setOpen(false)
      setActive(-1)
      e.currentTarget.setAttribute('aria-expanded', 'false')
    } else if (open && e.key === 'Escape') {
      // Shuts the list only; the form around it stays open.
      e.preventDefault()
      e.stopPropagation()
      e.nativeEvent.stopImmediatePropagation()
      setOpen(false)
    }
  }

  const count = vehicles.length
  const placeholder = !supplierId ? emptyHint : loading ? 'Loading vehicles…' : count ? `Pick or type · ${count} saved` : 'Type the vehicle no.'

  return (
    <Popover.Root open={open} onOpenChange={(next) => !next && setOpen(false)}>
      <Popover.Anchor asChild>
        <input
          ref={inputRef}
          className={className}
          value={value}
          placeholder={placeholder}
          maxLength={20}
          autoComplete="off"
          aria-label="Vehicle number"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          onChange={(e) => {
            onChange(e.target.value.toUpperCase())
            setOpen(true)
            setActive(-1)
          }}
          onFocus={() => supplierId && setOpen(true)}
          onClick={() => supplierId && setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={keys}
        />
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          // Typing stays in the box; the list never takes focus.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (e.target === inputRef.current) e.preventDefault()
          }}
          className="border-border bg-card text-foreground z-[1000] w-[var(--radix-popover-trigger-width)] min-w-[min(22rem,92vw)] max-w-[min(26rem,92vw)] overflow-hidden rounded-xl border shadow-xl"
        >
          {/* Whose vehicles these are, and how many. */}
          <div className="border-border bg-secondary/60 flex items-center gap-2 border-b px-3 py-2">
            <Truck size={14} className="text-primary shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-xs font-semibold">
              {supplierName ? `Vehicles of ${supplierName}` : 'This supplier’s vehicles'}
            </span>
            {loading ? (
              <Loader2 size={13} className="text-muted-foreground shrink-0 animate-spin" aria-label="Loading" />
            ) : (
              <span className="bg-primary/10 text-primary shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums">
                {count} saved
              </span>
            )}
          </div>

          {/* A number typed that is not saved yet: said plainly, so nobody wonders whether it counts. */}
          {isNew && (
            <div className="border-border text-primary flex items-start gap-2 border-b px-3 py-2 text-xs">
              <Plus size={14} className="mt-px shrink-0" aria-hidden />
              <span className="min-w-0">
                <span className="font-semibold">{value.trim()}</span> is a new vehicle — it is saved for this supplier with this receipt.
              </span>
            </div>
          )}

          {shown.length > 0 ? (
            <div role="listbox" aria-label="Saved vehicles" className="max-h-64 overflow-y-auto py-1">
              {shown.map((v, i) => {
                const chosen = exact?.id === v.id
                return (
                  <div
                    key={v.id}
                    role="option"
                    aria-selected={i === active || chosen}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(v)}
                    className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 ${
                      i === active ? 'bg-primary/10' : chosen ? 'bg-secondary/70' : 'hover:bg-secondary/50'
                    }`}
                  >
                    {/* As a number plate: the one thing on the row a store keeper reads off the lorry. */}
                    <span className="border-foreground/25 bg-background rounded-md border px-2 py-0.5 font-mono text-[13px] font-semibold tracking-wider">
                      {v.vehicleNo}
                    </span>
                    <span className="text-muted-foreground shrink-0 text-right text-[11px] leading-tight">
                      <span className="text-foreground block font-medium tabular-nums">
                        {v.useCount} {v.useCount === 1 ? 'receipt' : 'receipts'}
                      </span>
                      last {formatDate(v.lastUsedAt)}
                    </span>
                  </div>
                )
              })}
            </div>
          ) : (
            !isNew && (
              <p className="text-muted-foreground px-3 py-3 text-xs leading-relaxed">
                {loading
                  ? 'Loading this supplier’s vehicles…'
                  : count
                    ? 'No saved vehicle matches what is typed.'
                    : 'No vehicles saved for this supplier yet. Type the number — it is saved with this receipt and offered next time.'}
              </p>
            )
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
