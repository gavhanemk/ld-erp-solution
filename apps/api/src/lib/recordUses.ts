import { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'

/**
 * What points at a record, read from the database's own foreign keys (3 Dec
 * 2026, the owner: "delete option in the entire masters module"): every
 * master can be deleted for good once nothing uses it, without a list of its
 * links kept by hand that a new table would silently miss.
 */

type Db = Prisma.TransactionClient | typeof prisma

/** The table a Prisma model is kept in (its @@map): 'item' → 'items', 'uOM' → 'uoms'. */
export function tableOf(model: string): string | null {
  const m = Prisma.dmmf.datamodel.models.find((x) => x.name.toLowerCase() === model.toLowerCase())
  return m ? (m.dbName ?? m.name) : null
}

/** "purchase_order_lines" → "purchase order lines"; "stock_ledger" → "stock ledger entries" */
export function tableWords(table: string) {
  const w = table.replace(/_/g, ' ')
  return /s$/.test(w) ? w : `${w} entries`
}

/** "purchase order lines" → "purchase order line", "stock ledger entries" → "stock ledger entry" */
function singular(words: string) {
  if (/ies$/.test(words)) return words.replace(/ies$/, 'y')
  if (/(sses|ches|shes|xes)$/.test(words)) return words.replace(/es$/, '')
  if (/ss$/.test(words)) return words
  return words.replace(/s$/, '')
}

/**
 * Every row anywhere pointing at this record, counted by table. Rows that go
 * with it when it is deleted (ON DELETE CASCADE: an item's buy units, a
 * customer's addresses) are part of the record and left out; everything else
 * — a link kept or one the database would quietly blank — means it is used.
 */
export async function usesOfRecord(db: Db, table: string, id: string, opts: { alsoSkip?: string[] } = {}) {
  const links = await db.$queryRaw<Array<{ tbl: string; col: string }>>`
    SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.contype = 'f' AND c.confdeltype <> 'c' AND c.confrelid = ${`ld_erp."${table}"`}::regclass`
  const out: Array<{ table: string; count: number; label: string }> = []
  for (const l of links) {
    const t = l.tbl.replace(/^ld_erp\./, '').replace(/"/g, '')
    if (opts.alsoSkip?.includes(t)) continue
    // Names from the database's own catalogue, quoted: never from the request.
    const [row] = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM ld_erp."${t}" WHERE "${l.col.replace(/"/g, '')}" = $1`, id)
    const n = Number(row?.n ?? 0)
    if (!n) continue
    const had = out.find((o) => o.table === t)
    if (had) had.count += n
    else out.push({ table: t, count: n, label: '' })
  }
  for (const o of out) {
    const words = tableWords(o.table)
    o.label = `${o.count} ${o.count === 1 ? singular(words) : words}`
  }
  return out
}
