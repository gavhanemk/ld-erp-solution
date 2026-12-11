/**
 * The last step of an address in the page trail, in words: "opening-stock" →
 * "Opening stock", an id → "Details", and a document number kept as written
 * ("SMP-2627-0001", never "SMP 2627 0001").
 */
export function wordsOf(segment: string): string {
  if (/^[a-z0-9]{20,}$/i.test(segment) || /^\d+$/.test(segment)) return 'Details'
  const s = decodeURIComponent(segment)
  if (/^[A-Z][A-Z0-9]*(-[A-Z0-9]+)+$/.test(s)) return s
  const words = s.replace(/[-_]+/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}
