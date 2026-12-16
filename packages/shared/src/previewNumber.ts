/**
 * What a document not yet saved shows where its number goes (and any other
 * number its save would take: a lot's, an order's). The number is given by
 * its series when Confirm & Save writes it, never before: two people
 * previewing at once would otherwise be shown the same one. Shared (16 Dec
 * 2026) so a preview the server draws says it in the window's own words.
 */
export const PREVIEW_NUMBER = 'Assigned on save'
