/**
 * Whether the system the print pages run on is a test system (24 Dec 2026, owner: "print the word TEST on every
 * sticker made outside live"). The API decides (GET /site, services/sticker/site.ts); the print pages ask once,
 * before they draw (components/print/PrintSiteGate), and every sticker then reads it here. Until asked, and on
 * live, it is false: live prints exactly as it always has.
 */
let testSite = false

export const isTestSite = () => testSite

export function setTestSite(value: boolean) {
  testSite = value
}
