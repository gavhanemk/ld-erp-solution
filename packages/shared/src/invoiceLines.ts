/**
 * An invoice line's description as it is saved and printed: a B-grade line
 * says so first — "B-grade · <the order line's description>". Shared (15 Dec
 * 2026) so the preview before save words a line as the saved invoice does.
 */
export function invoiceLineDescription(grade: string | null | undefined, description: string | null | undefined): string | null {
  return grade === 'B' ? ['B-grade', description].filter(Boolean).join(' · ') : (description ?? null)
}
