/**
 * The scan resolver's first half (services/sticker/resolve.ts), without a
 * database or an API (docs/16, Phase 1; prompt S9, E26, E27). From apps/api:
 *
 *   npx tsx ../../tools/check-sticker-resolve.ts
 */
import { resolveCode, stickerLink, stickerText } from '../apps/api/src/services/sticker/resolve'
import { normaliseCode } from '../apps/api/src/services/package.service'
import { normaliseGarmentCode } from '../apps/api/src/services/garment.service'
import { cartonCodeCandidates } from '../apps/api/src/services/fgCarton.service'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra)}` : ''}`)
}
const is = (input: string, code: string, shape: string) => {
  const r = resolveCode(input)
  check(`${JSON.stringify(input)} → ${code} (${shape})`, r.code === code && r.shape === shape, r)
}
// Any address will do here: the real one lives in Settings → Company, never in code.
const ADDRESS = 'https://stickers.example.test'

// Store stickers: the code, the bare number, typed by hand, the old six digits, a phone link.
is('PK-0123', 'PK-0123', 'PACKAGE')
is('PK-000123', 'PK-0123', 'PACKAGE')
is('123', 'PK-0123', 'PACKAGE')
is('pk 123', 'PK-0123', 'PACKAGE')
is('  pk-57 ', 'PK-0057', 'PACKAGE')
is(`${ADDRESS}/s/PK-0123`, 'PK-0123', 'PACKAGE')
is('/s/PK-0123', 'PK-0123', 'PACKAGE')
is(`${ADDRESS}/s/PK-0123?from=camera`, 'PK-0123', 'PACKAGE')
// A link printed before sticker links: its last part is the code.
is('https://old.example.test/inventory/scan/PK-0123', 'PK-0123', 'PACKAGE')

// Garments and cartons.
// The old G-00001234 form is no piece code any more (23 Dec 2026): looked up as written, like any other text.
is('G-00001234', 'G-00001234', 'ANY')
// A piece's code (23 Dec 2026): <In House Brand>-<product code>-<serial>, typed in lower case, or read off its QR link.
is('VHA-SH-2701-BL-M-000123', 'VHA-SH-2701-BL-M-000123', 'GARMENT')
is('ldcm-sh-2701-bl-2xl-000012', 'LDCM-SH-2701-BL-2XL-000012', 'GARMENT')
is(`${ADDRESS}/s/LDCM-TS-2601-WT-M-000001`, 'LDCM-TS-2601-WT-M-000001', 'GARMENT')
// Not pieces, looked up as written: a style code alone, lots, a bundle.
is('LDCM-SH-2701', 'LDCM-SH-2701', 'ANY')
is('JWLOT-2627-00001', 'JWLOT-2627-00001', 'ANY')
is('OPLOT-2627-00001-01', 'OPLOT-2627-00001-01', 'ANY')
is('LDCM-MO-2627-0001-B001', 'LDCM-MO-2627-0001-B001', 'ANY')
// Six-digit carton codes from 23 Dec 2026 (CT-000045); older CT-0045 codes still scan, read as the six-digit form.
is('CT-000045', 'CT-000045', 'CARTON')
is('ct45', 'CT-000045', 'CARTON')
is('CT 45', 'CT-000045', 'CARTON')
is('CT-0045', 'CT-000045', 'CARTON')

// Numbered by a series: looked up as written, never guessed from a prefix.
is('LDC-2627-0192-B001', 'LDC-2627-0192-B001', 'ANY')
is('ldc-2627-0192-b001', 'LDC-2627-0192-B001', 'ANY')
is('MO-2627-0001-B003', 'MO-2627-0001-B003', 'ANY')
is('CUT/2627-0001/01', 'CUT/2627-0001/01', 'ANY')
is('cut/2627-0001/01', 'CUT/2627-0001/01', 'ANY')
is('STI/2627-0001/03', 'STI/2627-0001/03', 'ANY')
is(`${ADDRESS}/s/CUT%2F2627-0001%2F01`, 'CUT/2627-0001/01', 'ANY')
is('GRN-2627-0031', 'GRN-2627-0031', 'ANY')
// Roll keys and supplier barcodes go to the package lookup's scanWhere.
is('P015-G042-L001-01-03-26-27', 'P015-G042-L001-01-03-26-27', 'ANY')
is('JWLOT-2627-00001-01-03', 'JWLOT-2627-00001-01-03', 'ANY')

// A shirt's barcode: thirteen digits, whatever its prefix.
is('2000000001234', '2000000001234', 'RETAIL')
is('8901234567890', '8901234567890', 'RETAIL')

// Nothing typed.
is('   ', '', 'ANY')

// The link a new QR carries, and the bare code when no address is set.
check('link for a package', stickerLink(ADDRESS, 'PK-0812') === `${ADDRESS}/s/PK-0812`, stickerLink(ADDRESS, 'PK-0812'))
check('link: a trailing slash on the address is dropped', stickerLink(`${ADDRESS}/`, 'PK-0812') === `${ADDRESS}/s/PK-0812`)
check('link for a lay keeps its slashes inside the code', stickerLink(ADDRESS, 'CUT/2627-0001/01') === `${ADDRESS}/s/CUT%2F2627-0001%2F01`)
check('no address set: the bare code, as today', stickerLink('', 'PK-0812') === 'PK-0812' && stickerLink(null, 'LDCM-SH-2701-BL-M-2612-000001') === 'LDCM-SH-2701-BL-M-2612-000001')
for (const code of ['PK-0812', 'LDCM-SH-2701-BL-M-2612-004501', 'CT-000042', 'LDC-2627-0192-B004', 'CUT/2627-0001/01', 'STI/2627-0001/03']) {
  check(`round trip ${code}`, resolveCode(stickerLink(ADDRESS, code)).code === code, resolveCode(stickerLink(ADDRESS, code)))
}
check('stickerText keeps a transfer card whole', stickerText('STI/2627-0001/03') === 'STI/2627-0001/03')

// The older cleaners read a slash as a link and kept its last part: CUT/2627-0001/01 became "01", which is PK-0001.
check('normaliseCode: a lay number is not a package', normaliseCode('CUT/2627-0001/01') === 'CUT/2627-0001/01', normaliseCode('CUT/2627-0001/01'))
check('normaliseCode: a transfer card is not a package', !/^PK-/.test(normaliseCode('STI/2627-0001/03')), normaliseCode('STI/2627-0001/03'))
check('normaliseCode: a phone link still reads', normaliseCode(`${ADDRESS}/s/PK-0123`) === 'PK-0123' && normaliseCode('https://old.example.test/inventory/scan/pk123') === 'PK-0123')
check('normaliseGarmentCode: a phone link reads; a challan number is not a garment', normaliseGarmentCode(`${ADDRESS}/s/LDCM-SH-2701-BL-M-000457`) === 'LDCM-SH-2701-BL-M-000457' && normaliseGarmentCode('STI/2627-0001/03') === 'STI/2627-0001/03')
check('cartonCodeCandidates: a phone link reads, old and new forms', cartonCodeCandidates(`${ADDRESS}/s/CT-0042`).includes('CT-0042') && cartonCodeCandidates(`${ADDRESS}/s/CT-0042`).includes('CT-000042'), cartonCodeCandidates(`${ADDRESS}/s/CT-0042`))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
