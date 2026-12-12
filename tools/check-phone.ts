/**
 * The sign-in phone normaliser (apps/api/src/lib/phone.ts), without a
 * database (docs/16 §5.2, Phase 3). From apps/api:
 *
 *   npx tsx ../../tools/check-phone.ts
 */
import { countryCode, toE164 } from '../apps/api/src/lib/phone'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra)}` : ''}`)
}
const is = (raw: string, code: string | null, want: string) => {
  const r = toE164(raw, code)
  check(`${JSON.stringify(raw)} with ${code ?? 'no code'} → ${want}`, r.ok && r.phone === want, r)
}
const refused = (raw: string, code: string | null, words: string) => {
  const r = toE164(raw, code)
  check(`${JSON.stringify(raw)} with ${code ?? 'no code'} is refused: ${words}`, !r.ok && r.message.includes(words), r)
}

is('98765 43210', '+91', '+919876543210')
is('098765-43210', '+91', '+919876543210')
is('+91 98765 43210', '+44', '+919876543210')
is('0091 9876543210', '+91', '+919876543210')
is('(022) 2345 6789', '+91', '+912223456789')
is('+44 20 7946 0958', null, '+442079460958')
is('9876543210', '91', '+919876543210')
refused('9876543210', null, 'Settings → Company')
refused('12345', '+91', 'not complete')
refused('+1234567890123456', '+91', 'not complete')
refused('', '+91', 'Enter the phone number')
refused('+0123456789', '+91', 'not complete')

check('country code "+91" reads +91', countryCode('+91') === '+91')
check('country code "0091" reads +91', countryCode('0091') === '+91')
check('country code "91" reads +91', countryCode('91') === '+91')
check('country code "" is none', countryCode('') === null)
check('country code "+12345" is refused (too long)', countryCode('+12345') === null)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
