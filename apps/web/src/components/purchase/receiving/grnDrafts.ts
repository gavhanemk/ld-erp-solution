import { api } from '@/lib/api'
import type { Alloc, Delivery } from '@/components/purchase/receiving/receiptLines'

/*
 * Goods receipt drafts (owner, 14 Dec 2026 — docs/superpowers/specs/2026-12-12-grn-drafts-design.md):
 * what Receive goods or Book GRN had typed, kept on the server so anyone can
 * finish it later. A draft changes nothing; booking it is the ordinary save,
 * which removes it (POST /purchase/grn with `draftId`). Files are not kept on a
 * draft — they are attached when it is booked.
 */

export type GrnDraftKind = 'RECEIVE' | 'BOOK'

/** The window's state as it is saved. Both windows keep the same fields. */
export interface GrnDraftPayload {
  v: 1
  entries: Record<string, Alloc[]>
  vehicleNo: string
  grnDate: string
  grnTime: string
  notes: string
  delivery: Delivery
  packagesTyped: boolean
  supplierAddressId: string
  shippingWarehouseId: string
  overReasons: Record<string, string>
  closeRest: string[]
  closeRestReason: string
}

/** A draft as the Drafts tab lists it (GET /purchase/grn-drafts). */
export interface GrnDraftRow {
  id: string
  kind: GrnDraftKind
  supplier: { id: string; name: string }
  poIds: string[]
  orders: Array<{ id: string; poNumber: string }>
  challanNo: string | null
  createdBy: { name: string } | null
  updatedBy: { name: string } | null
  createdAt: string
  updatedAt: string
}

/** Saves a new draft, or the same one again when `id` is given. */
export async function saveGrnDraft(input: {
  id?: string
  kind: GrnDraftKind
  supplierId: string
  poIds: string[]
  challanNo: string
  payload: GrnDraftPayload
}): Promise<{ id: string }> {
  const body = { kind: input.kind, supplierId: input.supplierId, poIds: input.poIds, challanNo: input.challanNo.trim() || null, payload: input.payload }
  const res = input.id
    ? await api.patch<{ data: { id: string } }>(`/purchase/grn-drafts/${input.id}`, body)
    : await api.post<{ data: { id: string } }>('/purchase/grn-drafts', body)
  return res.data
}

/** One draft with what was typed, to reopen it. */
export async function loadGrnDraft(id: string): Promise<GrnDraftRow & { payload: GrnDraftPayload }> {
  return (await api.get<{ data: GrnDraftRow & { payload: GrnDraftPayload } }>(`/purchase/grn-drafts/${id}`, { fresh: true })).data
}

/**
 * The saved rows of the lines still on the PO(s), each with a fresh key so a
 * row added later can never share one. Rows of lines no longer on the order
 * are left out quietly.
 */
export function restoreEntries(saved: Record<string, Alloc[]> | undefined, lineIds: Set<string>, makeKey: () => string): Record<string, Alloc[]> {
  const out: Record<string, Alloc[]> = {}
  for (const [lineId, rows] of Object.entries(saved ?? {})) {
    if (!lineIds.has(lineId) || !Array.isArray(rows) || !rows.length) continue
    out[lineId] = rows.map((a) => ({ ...a, key: makeKey() }))
  }
  return out
}

/** Said on the page once a draft is saved. */
export const DRAFT_SAVED_MESSAGE = 'Draft saved — find it under Goods Receipt → Drafts. Files are not kept on a draft: attach them when you book.'

/** Said under Attachments in a window opened from a draft. */
export const DRAFT_FILE_NOTE = 'Files are not kept on a draft — attach them now.'
