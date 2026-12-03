/**
 * A garment type as one word to match on: "Shirts", "shirt " and "SHIRT" are
 * the same type, as the style code already reads them (SH). Letters only,
 * lower case, a plural s dropped. Empty for no type.
 */
export function garmentKey(type: string | null | undefined): string {
  let word = String(type ?? '').toLowerCase().replace(/[^a-z]/g, '')
  if (word.endsWith('s') && word.length > 3) word = word.slice(0, -1)
  return word
}

/** Whether two garment types are the same type ("Shirt" and "Shirts" are). Two empties are not a match. */
export const sameGarment = (a: string | null | undefined, b: string | null | undefined) => {
  const k = garmentKey(a)
  return k !== '' && k === garmentKey(b)
}
