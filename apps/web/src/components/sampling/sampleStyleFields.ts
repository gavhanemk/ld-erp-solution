import { createElement } from 'react'
import type { FormField } from '@/components/masters/MasterFormDialog'
import { NextStyleCode } from '@/components/masters/NextStyleCode'
import { StyleColourPicker } from '@/components/masters/StyleColourPicker'
import { StyleRoutingField } from '@/components/masters/StyleRoutingField'
import { styleFormFields } from '@/components/masters/styleFormFields'
import type { Value } from '@/components/masters/variantCombos'
import { api, can } from '@/lib/api'

/**
 * A sample's style is made on the Masters style form itself (owner, 14 Dec
 * 2026: "keep same form for style"): the same fields, sections and order,
 * with four swapped for the sample —
 *   - the brand is the request's, shown, never picked;
 *   - the code shown before saving is asked of the sample, on Sampling rights;
 *   - "+ New colour" adds the buyer's colour through the sample, for whoever
 *     may make the sample's style;
 *   - a routing picked or made fills the sample's route in its specification.
 * A size run is needed, as the sample's grid is cut in it; and there is no
 * Active tick: a style in sampling is never switched off from its sample.
 */
export function sampleStyleFields(opts: { brandName: string; requestId: string }): FormField[] {
  const mayAdd = can('sampling', 'create') || can('sampling', 'edit')
  const addColour = async (name: string) => (await api.post<{ data: Value }>('/sampling/colours', { name })).data
  return styleFormFields.filter((f) => f.name !== 'isActive').map((f): FormField => {
    if (f.name === 'sizeGroupId') return { ...f, required: true, mustFill: true }
    if (f.name === 'brandId')
      return {
        name: f.name,
        label: f.label,
        section: f.section,
        type: 'readout',
        readout: () => opts.brandName,
        help: 'The request’s brand',
      }
    if (f.name === 'codePreview')
      return {
        ...f,
        readout: (v) =>
          createElement(NextStyleCode, {
            brandId: v.brandId,
            category: v.category,
            season: v.season,
            endpoint: `/sampling/${opts.requestId}/next-style-code`,
          }),
      }
    if (f.name === 'colors')
      return {
        ...f,
        render: ({ value, onChange, record }) =>
          createElement(StyleColourPicker, {
            value,
            onChange,
            styleId: typeof record?.id === 'string' ? record.id : undefined,
            mayAdd,
            addColour,
          }),
      }
    // A routing picked or made here fills the sample's route (15 Dec 2026), on Create and Edit.
    if (f.name === 'assignedRoutingId') return { ...f, render: (p) => createElement(StyleRoutingField, { ...p, forSample: true }) }
    return f
  })
}
