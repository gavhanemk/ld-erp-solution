/**
 * What a document not yet saved shows where its number goes (and any other
 * number its save would take: a lot's, an order's). The number is given by
 * its series when Confirm & Save writes it, never before: two people
 * previewing at once would otherwise be shown the same one. Shared (16 Dec
 * 2026) so a preview the server draws says it in the window's own words.
 */
export const PREVIEW_NUMBER = 'Assigned on save'

/**
 * A list of numbers as a sheet prints it: given ones joined, as always; on a
 * preview, where none is given yet, "Assigned on save" once, with how many
 * (16 Dec 2026) — not "Assigned on save, Assigned on save".
 */
export function previewNumbers(numbers: string[], what: string): string {
  if (numbers.length > 1 && numbers.every((n) => n === PREVIEW_NUMBER)) return `${PREVIEW_NUMBER} (${numbers.length} ${what})`
  return numbers.join(', ')
}
