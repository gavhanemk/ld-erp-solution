'use client'

import { useEffect, useState } from 'react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { itemFormFields } from '@/components/masters/itemFormFields'
import { withVariantPicker } from '@/components/masters/variantField'

/**
 * "+ Add new fabric" opens the same New Item form as Masters → Items, with its
 * Colours & sizes (7 Dec 2026): a fabric is set up for good here, colours and all.
 */
const FABRIC_FIELDS = withVariantPicker(itemFormFields)

/**
 * A style's fabric, picked from Raw Materials → Fabric (2 Dec 2026, the
 * owner's yes): a fabric item itself, never one of its colour variants — each
 * BOM picks the colour. Saved as fabricItemId; the server keeps the item's
 * name in fabricType, which everything that shows the fabric reads.
 *
 *   - "+ New fabric" opens the New Item form over the style's, filed under
 *     Raw Materials → Fabric, and picks the new item; the style form keeps
 *     what was typed in it.
 *   - A style from before, with a typed fabric and no item, shows that text
 *     "(typed — not linked)" and keeps it until an item is picked.
 */

interface FabricItem {
  id: string
  code: string
  name: string
  designNo: string | null
  color: string | null
  isActive: boolean
  variants: number
}
interface Data {
  items: FabricItem[]
  newFabric: { mainCategoryId: string | null; subCategoryId: string } | null
}

const labelOf = (i: FabricItem) =>
  [i.name, i.designNo ? `D.No ${i.designNo}` : null, i.color].filter(Boolean).join(' ') + ` · ${i.code}`

export function StyleFabricPicker({
  id,
  value,
  onChange,
  typed,
}: {
  id?: string
  value: unknown
  onChange: (v: string) => void
  /** The fabric typed on a style from before, with no item linked. */
  typed?: string | null
}) {
  const current = typeof value === 'string' ? value : ''
  const [data, setData] = useState<Data | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [adding, setAdding] = useState<string | null>(null)
  const mayAdd = can('masters', 'create')

  useEffect(() => {
    let live = true
    api
      .get<{ data: Data }>(`/masters/styles/fabric-items${current ? `?keep=${encodeURIComponent(current)}` : ''}`, { fresh: true })
      .then((r) => live && setData(r.data))
      .catch((err) => live && setProblem(apiErrorMessage(err, 'Could not load the fabric items. Is the API running?')))
    return () => {
      live = false
    }
    // Read once when the form opens; a fabric added here joins the list below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const items = data?.items ?? []
  const picked = items.find((i) => i.id === current)
  const typedOnly = !current && typed ? typed : null

  return (
    <>
      <SmartSelect
        id={id}
        className="form-input"
        value={current}
        onChange={(e) => onChange(e.target.value)}
        onCreate={mayAdd ? (q) => setAdding(q) : undefined}
        createNoun="fabric"
      >
        <option value="">{!data && !problem ? 'Loading...' : typedOnly ? `${typedOnly} (typed — not linked)` : 'None'}</option>
        {items.map((i) => (
          <option key={i.id} value={i.id}>
            {labelOf(i)}
            {i.isActive ? '' : ' (switched off)'}
          </option>
        ))}
      </SmartSelect>
      {problem ? (
        <p className="form-help !text-red-400">{problem}</p>
      ) : typedOnly ? (
        <p className="form-help warn-text">
          Typed before fabrics were linked. Kept as it is until you pick a fabric item.
        </p>
      ) : picked && picked.variants > 0 ? (
        <p className="form-help">
          Comes in {picked.variants} {picked.variants === 1 ? 'colour' : 'colours'}; each BOM takes the one in its colour.
        </p>
      ) : (
        <p className="form-help">From Raw Materials → Fabric{mayAdd ? '. Not there? “+ Add new fabric” in the list' : ''}</p>
      )}

      {adding !== null && (
        <MasterFormDialog<{ id: string } & Record<string, unknown>>
          open
          stacked
          onClose={() => setAdding(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            const made: FabricItem = {
              id: String(row.id),
              code: String(row.code ?? ''),
              name: String(row.name ?? ''),
              designNo: (row.designNo as string | null) ?? null,
              color: (row.color as string | null) ?? null,
              isActive: row.isActive !== false,
              // The colours ticked on the form are made with it.
              variants: Number((row._count as { variants?: number } | undefined)?.variants ?? 0),
            }
            setData((d) => ({
              items: [...(d?.items ?? []).filter((i) => i.id !== made.id), made].sort((a, b) => a.name.localeCompare(b.name)),
              newFabric: d?.newFabric ?? null,
            }))
            onChange(made.id)
          }}
          resource="items"
          fields={FABRIC_FIELDS}
          initialValues={{
            // Raw Materials, as on the Items page's tab: what shows its Colours & sizes.
            group: 'RAW_MATERIALS',
            ...(adding ? { name: adding } : {}),
            ...(data?.newFabric?.mainCategoryId ? { mainCategoryId: data.newFabric.mainCategoryId } : {}),
            ...(data?.newFabric ? { subCategoryId: data.newFabric.subCategoryId } : {}),
            isActive: true,
          }}
          title="Fabric"
          columns={4}
          wide
        />
      )}
    </>
  )
}
