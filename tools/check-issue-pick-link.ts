// The phone's issue QR link (29 Dec 2026 audit): the desk's list packed into the link and read back on the phone
// exactly — awkward reasons, old sticker codes, typed quantities — and small enough to stay readable off a screen.
// No database. Run: npx tsx tools/check-issue-pick-link.ts
import QRCode from 'qrcode'
import { codeFrom, ownNumberOf, packPickList, pickLinkFor, unpackPickList } from '../apps/web/src/components/inventory/issuePickLink'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra && !ok ? ' — ' + extra : ''}`)
}
const id = (i: number) => `cmy8g4oag${String(i).padStart(4, '0')}st1djqljke1z`

const lineB = id(1)
const lineF = id(2)
const items: Record<string, string> = { [lineB]: 'BUT-001/18L-WT', [lineF]: 'FAB-012/01' }
const codes: Record<string, string> = { p1: 'BUT-001/18L-WT-2627-00058', p2: 'FAB-012/01-2627-00560', p3: 'PK-0042', p4: 'FAB-012/01-2627-00561', p5: 'FAB-012/01-2627-00562' }
const body = {
  stickers: [
    { packageId: 'p1', lineId: lineB, qty: 144, unscanned: true },
    { packageId: 'p2', lineId: lineF, qty: 63.5, fifoReason: 'Torn_label ~ wet & 50% gone — लेबल फटा', unscanned: true, unscannedReason: 'Wet' },
    { packageId: 'p3', lineId: lineF, qty: 12.25, toContractorId: id(8) },
    { packageId: 'p4', lineId: lineF, qty: 2, fifoReason: 'Older roll (A) is at the back*', toContractorId: id(9) },
    { packageId: 'p5', lineId: lineF, qty: 3, toContractorId: id(9) },
  ],
  lines: [{ lineId: lineB, warehouseId: id(7), issueQty: 30 }],
}
const packed = packPickList(body, (p) => codes[p], (l) => items[l])
const { url, tooLong } = pickLinkFor(id(5), packed)
console.log(`   ${url.length} characters: ${url.slice(0, 160)}…`)
const back = unpackPickList(new URL(url, 'https://erp.example.com').search)
check('the link reads back', !!back)
check('…the requisition', back?.mrId === id(5))
check('…every sticker, in order, by its own number', JSON.stringify(back?.stickers.map((s) => s.code)) === JSON.stringify(['2627-00058', '2627-00560', 'PK-0042', '2627-00561', '2627-00562']), JSON.stringify(back?.stickers.map((s) => s.code)))
check('…made whole again from its item', JSON.stringify(back?.stickers.map((s) => codeFrom(s.code, items[s.lineId]))) === JSON.stringify(Object.values(codes)))
check('…quantities, decimals kept', JSON.stringify(back?.stickers.map((s) => s.qty)) === JSON.stringify([144, 63.5, 12.25, 2, 3]))
check('…its material', JSON.stringify(back?.stickers.map((s) => s.lineId)) === JSON.stringify([lineB, lineF, lineF, lineF, lineF]))
check('…a FIFO reason with awkward letters, exactly', back?.stickers[1].fifoReason === body.stickers[1].fifoReason && back?.stickers[3].fifoReason === body.stickers[3].fifoReason, String(back?.stickers[1].fifoReason))
check('…no reason where none was given', back?.stickers[0].fifoReason === null && back?.stickers[4].fifoReason === null)
check('…each roll its receiver, one named once for two rolls', back?.stickers[2].toContractorId === id(8) && back?.stickers[3].toContractorId === id(9) && back?.stickers[4].toContractorId === id(9) && back?.stickers[0].toContractorId === null && (url.match(new RegExp(id(9), 'g')) ?? []).length === 1)
check("…the desk's without-scanning mark does not travel (the phone checks each box itself)", !/Wet/.test(url) && back?.stickers.every((s) => !('unscanned' in s)) === true)
check('…the typed quantity', JSON.stringify(back?.lines) === JSON.stringify(body.lines))
check('a short list is not too long', !tooLong)
check('only characters a link keeps as they are', /^[A-Za-z0-9\-._~%/:?=&]+$/.test(url), url.replace(/[A-Za-z0-9\-._~%/:?=&]/g, ''))
check('a broken link is refused', unpackPickList('?mr=x&l=a&s=2627-00001_abc_0') === null && unpackPickList('?mr=x') === null && unpackPickList('') === null)
check('a link naming a material or receiver it does not list is refused', unpackPickList('?mr=x&l=a&s=2627-00001_5_3') === null && unpackPickList('?mr=x&l=a&s=2627-00001_5_0__2') === null)
check('own numbers: an old code keeps its whole self', ownNumberOf('PK-0042', 'FAB-012/01') === 'PK-0042' && ownNumberOf('FAB-012/01-2627-00560', 'FAB-012/01') === '2627-00560')
check("own numbers: another item's code is kept whole", ownNumberOf('FAB-012/02-2627-00560', 'FAB-012/01') === 'FAB-012/02-2627-00560')

// How big the QR is, as the desk draws it (components/packages/QrCode `forScreen`): error correction M, a border of
// four squares, each square whole pixels, as big as fits 480 px. Up to about 25 stickers fit one QR; more are too many.
for (const n of [10, 20, 25, 40]) {
  const big = {
    stickers: Array.from({ length: n }, (_, i) => ({ packageId: `q${i}`, lineId: i % 2 ? lineF : lineB, qty: i % 2 ? 63.5 : 144 })),
    lines: [],
  }
  const at = (p: string) => (Number(p.slice(1)) % 2 ? `FAB-012/01-2627-${String(600 + Number(p.slice(1))).padStart(5, '0')}` : `BUT-001/18L-WT-2627-${String(100 + Number(p.slice(1))).padStart(5, '0')}`)
  const live = `https://ld-erp.vercel.app${pickLinkFor(id(5), packPickList(big, at, (l) => items[l])).url}`
  const tooLong = live.length > 600
  const cells = QRCode.create(live, { errorCorrectionLevel: 'M' }).modules.size + 8
  const px = Math.floor(480 / cells)
  if (n <= 25) check(`${n} stickers: ${live.length} characters, one QR of ${cells} squares at ${px} px a square`, !tooLong && px >= 4, `tooLong ${tooLong}, ${px} px`)
  else check(`${n} stickers (${live.length} characters): too many for one QR, said so`, tooLong)
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
