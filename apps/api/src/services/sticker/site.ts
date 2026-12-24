/**
 * Which system this is, for what its stickers carry (owner, 24 Dec 2026: "a test label never opens live … on live,
 * the sticker link must stay exactly the same … print the word TEST on every sticker made outside live").
 *
 * A test system only on plain evidence: its database is on this machine (a local copy or a test copy, which bring
 * live's Settings with them), a Vercel preview or development build, or ERP_TEST_SITE=1. Anything else is live and
 * keeps exactly what it does today. Read on every call, so a check can change the environment and watch it.
 */
export function isTestSite(): boolean {
  if (process.env.ERP_TEST_SITE === '1') return true
  const env = process.env.VERCEL_ENV
  if (env === 'preview' || env === 'development') return true
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(process.env.DATABASE_URL ?? '').hostname)
  } catch {
    return false
  }
}

/**
 * The address a sticker's QR carries on this system: on live the one in Settings → Company, exactly; on a test
 * system its own (STICKER_LINK_ADDRESS, e.g. the office network address of a localhost) or none, so its QR carries
 * the bare code — never live's address, which a copy of live's data brings along.
 */
export function stickerAddress(saved: string | null | undefined): string | null {
  if (!isTestSite()) return saved ?? null
  return (process.env.STICKER_LINK_ADDRESS ?? '').trim() || null
}
