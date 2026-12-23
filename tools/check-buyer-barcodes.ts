/**
 * Customers' own barcodes (23 Dec 2026, docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md §7.5):
 * built the same way on the server and on the sticker sheet, saved against our product, refused when one barcode would
 * stand for two products, and found by the scanner in any shape.
 *
 *   npx tsx tools/check-buyer-barcodes.ts --pure      the builder alone, no database
 */
import { buyerBarcode, normaliseBuyerBarcode } from '../packages/shared/src/buyerBarcode'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
const is = (label: string, got: string, want: string) => check(`${label}: ${want}`, got === want, got)

function pure() {
  const pattern = 'X{size}{article}-{colour}{yy}100'
  is('buyerBarcode: the default pattern', buyerBarcode(pattern, { position: 2, code: 'M', article: 'SH01', colour: 'BL', mfd: new Date('2026-12-10T06:00:00Z') }), 'X02SH01-BL26100')
  is('buyerBarcode: 31 Dec 20:00 UTC is 1 Jan in India', buyerBarcode(pattern, { position: 2, code: 'M', article: 'SH01', colour: 'BL', mfd: new Date('2026-12-31T20:00:00Z') }), 'X02SH01-BL27100')
  is('buyerBarcode: size code, month, full year, an unknown part left as typed', buyerBarcode('{sizecode}/{mm}/{yyyy}-{foo}', { position: 1, code: 'XL', article: '', colour: '', mfd: new Date('2026-12-10T06:00:00Z') }), 'XL/12/2026-{foo}')
  is('normaliseBuyerBarcode: small letters and spaces', normaliseBuyerBarcode(' x02sh01-bl 26100 '), 'X02SH01-BL26100')
}

async function main() {
  pure()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (!process.exitCode) process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
