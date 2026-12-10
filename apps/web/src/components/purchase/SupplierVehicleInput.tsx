'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { SuggestInput } from '@/components/ui/SuggestInput'

/**
 * The Vehicle number box on Receive goods (owner, 10 Dec 2026).
 *
 * Offers the vehicles this supplier's goods have come in on before, the most
 * recently used first — and only this supplier's, fetched again whenever the
 * supplier changes. A number not in the list is simply typed: the receipt's
 * save keeps it against the supplier (supplierVehicles.service on the API), so
 * it is offered next time. Plates are written in capitals as they are typed.
 */
interface SupplierVehicle {
  id: string
  vehicleNo: string
  useCount: number
  lastUsedAt: string
}

export function SupplierVehicleInput({
  supplierId,
  value,
  onChange,
  className,
}: {
  supplierId: string | null | undefined
  value: string
  onChange: (value: string) => void
  className?: string
}) {
  const [vehicles, setVehicles] = useState<SupplierVehicle[]>([])

  useEffect(() => {
    if (!supplierId) {
      setVehicles([])
      return
    }
    let live = true
    api
      .get<{ data: SupplierVehicle[] }>(`/purchase/supplier-vehicles/${supplierId}`)
      .then((res) => live && setVehicles(res.data))
      // Suggestions only: without them the box is a plain text box, as it was.
      .catch(() => live && setVehicles([]))
    return () => {
      live = false
    }
  }, [supplierId])

  return (
    <SuggestInput
      className={className}
      value={value}
      onValueChange={(v) => onChange(v.toUpperCase())}
      suggestions={vehicles.map((v) => ({
        value: v.vehicleNo,
        label: `${v.useCount} ${v.useCount === 1 ? 'receipt' : 'receipts'} · last ${formatDate(v.lastUsedAt)}`,
      }))}
      maxLength={20}
      aria-label="Vehicle number"
      title={supplierId ? "This supplier's vehicles are listed; type a new one if it is not there" : undefined}
    />
  )
}
