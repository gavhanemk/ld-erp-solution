/**
 * A phone number as typed, in E.164 (+919876543210): how a contractor's
 * sign-in phone is stored and looked up (docs/16 §5.2). Pure.
 *
 * Only the digits are kept. A leading `+` or `00` means the number already
 * carries its country code. Otherwise one leading trunk `0` is dropped and the
 * default country code goes in front. The result must be `+` and 8 to 15
 * digits (E.164's limit), or it is refused.
 */
export function toE164(raw: string, defaultCode: string | null | undefined): { ok: true; phone: string } | { ok: false; message: string } {
  const typed = String(raw ?? '').trim()
  if (!typed) return { ok: false, message: 'Enter the phone number.' }
  const digits = typed.replace(/\D/g, '')
  let full: string
  if (typed.startsWith('+')) full = digits
  else if (digits.startsWith('00')) full = digits.slice(2)
  else {
    const code = String(defaultCode ?? '').replace(/\D/g, '')
    if (!code) return { ok: false, message: 'The default country code is not set: an administrator sets it in Settings → Company.' }
    full = code + digits.replace(/^0/, '')
  }
  if (full.length < 8 || full.length > 15 || full.startsWith('0')) return { ok: false, message: 'That phone number is not complete.' }
  return { ok: true, phone: `+${full}` }
}

/** A country code as an administrator types it: "+91", "91" or "0091" all read +91. */
export function countryCode(raw: string | null | undefined): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '').replace(/^00/, '')
  return digits && digits.length <= 4 && !digits.startsWith('0') ? `+${digits}` : null
}
