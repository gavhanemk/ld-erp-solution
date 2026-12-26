/**
 * Sticker links follow the system they run on (owner, 24 Dec 2026: "a test label never opens live … on live, the
 * sticker link must stay exactly the same … print the word TEST on every sticker made outside live").
 *
 * No database: it sets the environment each case would have and asks services/sticker/site and resolve.
 *
 *   npx tsx ../../tools/check-sticker-site.ts        (from apps/api)
 */
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, got?: unknown) => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  — ${JSON.stringify(got)}`}`)
}

const LIVE_DB = 'postgresql://postgres.abcd:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?schema=ld_erp'
const LOCAL_DB = 'postgresql://postgres:demo@localhost:5433/lderp_restore_live?schema=ld_erp'
const LIVE_ADDRESS = 'https://ld-erp.vercel.app'

function as(env: Record<string, string | undefined>) {
  for (const k of ['DATABASE_URL', 'VERCEL_ENV', 'ERP_TEST_SITE', 'STICKER_LINK_ADDRESS', 'NODE_ENV', 'PACK_CARTONS']) delete process.env[k]
  for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v
}

async function main() {
  const site = (await import('../apps/api/src/services/sticker/site').catch(() => null)) as null | {
    isTestSite: () => boolean
    stickerAddress: (saved: string | null | undefined) => string | null
  }
  const { printedQr } = await import('../apps/api/src/services/sticker/resolve')
  if (!site) {
    check('services/sticker/site is there', false, 'not written yet')
  } else {
    // Live: the address in Settings, exactly, and no TEST.
    as({ DATABASE_URL: LIVE_DB, VERCEL_ENV: 'production', NODE_ENV: 'production' })
    check('live (Vercel production, live database): not a test system', site.isTestSite() === false)
    check('live: the sticker address is the one in Settings, exactly', site.stickerAddress(LIVE_ADDRESS) === LIVE_ADDRESS, site.stickerAddress(LIVE_ADDRESS))
    check('live: none set stays none', site.stickerAddress(null) === null, site.stickerAddress(null))
    as({ DATABASE_URL: LIVE_DB, NODE_ENV: 'production' })
    check('live without Vercel telling its environment: still live (nothing changes there)', site.isTestSite() === false)
    as({ DATABASE_URL: LIVE_DB, VERCEL_ENV: 'production', STICKER_LINK_ADDRESS: 'http://localhost:3352' })
    check('live: a stray STICKER_LINK_ADDRESS never changes its stickers', site.stickerAddress(LIVE_ADDRESS) === LIVE_ADDRESS, site.stickerAddress(LIVE_ADDRESS))

    // Test systems: never live's address.
    as({ DATABASE_URL: LOCAL_DB })
    check('a copy on this machine (localhost database): a test system', site.isTestSite() === true)
    check("a copy on this machine: live's address from the copied Settings is not used (bare code)", site.stickerAddress(LIVE_ADDRESS) === null, site.stickerAddress(LIVE_ADDRESS))
    as({ DATABASE_URL: LOCAL_DB, STICKER_LINK_ADDRESS: 'http://192.168.50.133:3352/' })
    check('a copy on this machine with its own address: that address', site.stickerAddress(LIVE_ADDRESS) === 'http://192.168.50.133:3352/', site.stickerAddress(LIVE_ADDRESS))
    as({ DATABASE_URL: LIVE_DB, VERCEL_ENV: 'preview' })
    check('a Vercel preview: a test system, even on a live-looking database', site.isTestSite() === true)
    as({ DATABASE_URL: LIVE_DB, ERP_TEST_SITE: '1' })
    check('ERP_TEST_SITE=1: a test system', site.isTestSite() === true)
  }

  // Pack cartons stays off on live until its new bundle scanning is ready (owner, 24 Dec 2026).
  const pack = site as null | { packCartonsOn?: () => boolean; assertPackCartonsOn?: () => void }
  const on = () => (pack?.packCartonsOn ? pack.packCartonsOn() : 'not written yet')
  as({ DATABASE_URL: LIVE_DB, VERCEL_ENV: 'production', NODE_ENV: 'production' })
  check('Pack cartons on live: off', on() === false, on())
  let refused = 'not refused'
  try {
    pack?.assertPackCartonsOn?.()
    if (!pack?.assertPackCartonsOn) refused = 'not written yet'
  } catch (e) {
    refused = (e as { code?: string }).code ?? 'refused'
  }
  check('Pack cartons on live: closing a carton is refused PACK_CARTONS_OFF', refused === 'PACK_CARTONS_OFF', refused)
  as({ DATABASE_URL: LIVE_DB, VERCEL_ENV: 'production', PACK_CARTONS: 'on' })
  check('Pack cartons on live with PACK_CARTONS=on (the day the new scanning is ready): on', on() === true, on())
  as({ DATABASE_URL: LOCAL_DB })
  check('Pack cartons on a test system: on, for testing', on() === true, on())
  as({ DATABASE_URL: LOCAL_DB, PACK_CARTONS: 'off' })
  check('Pack cartons with PACK_CARTONS=off: off anywhere, so a test system can show live\'s screen', on() === false, on())

  // A roll sticker printed before keeps the address it was printed with — on live; on a test system never live's.
  const pkg = { code: 'PK-0057', printedLinkAddress: LIVE_ADDRESS, printCount: 1 }
  as({ DATABASE_URL: LIVE_DB, VERCEL_ENV: 'production' })
  check('live: a roll sticker reprinted keeps the link it was first printed with', printedQr(pkg, LIVE_ADDRESS) === `${LIVE_ADDRESS}/s/PK-0057`, printedQr(pkg, LIVE_ADDRESS))
  as({ DATABASE_URL: LOCAL_DB, STICKER_LINK_ADDRESS: 'http://192.168.50.133:3352' })
  check("test system: a roll sticker copied from live, reprinted, carries this system's address, not live's", printedQr(pkg, LIVE_ADDRESS) === 'http://192.168.50.133:3352/s/PK-0057', printedQr(pkg, LIVE_ADDRESS))

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
