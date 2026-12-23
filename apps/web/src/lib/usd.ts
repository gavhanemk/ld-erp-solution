/** US dollars as a person reads them: "$0.04"; under a cent it keeps a third place, so a cheap model or read is not shown as free. */
export const usd = (n: number) => `$${n < 0.01 ? n.toFixed(3) : n.toFixed(2)}`
