/**
 * The chips a chip field offers (16 Dec 2026): the list's own, then any word
 * the record already has that the list does not (a garment type from before,
 * or one not added to Dropdown Lists yet), so it shows ticked and can be
 * taken off rather than being kept out of sight.
 */
export function chipChoices(
  options: Array<{ value: string; label: string }>,
  value: string[]
): Array<{ value: string; label: string; unlisted: boolean }> {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const listed = options.map((o) => ({ ...o, unlisted: false }))
  const extra = value
    .filter((v) => v.trim() && !options.some((o) => same(o.value, v)))
    .map((v) => ({ value: v, label: v, unlisted: true }))
  return [...listed, ...extra]
}
