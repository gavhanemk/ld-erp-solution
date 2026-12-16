import type { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'

/** Thrown out of a dry run's transaction so it rolls back, carrying what the run read. */
class Rollback {
  constructor(readonly value: unknown) {}
}

/**
 * Runs `work` — a document's own save, then the reading of its printout —
 * inside a transaction that is then rolled back, and gives back what `work`
 * returned (15 Dec 2026, the preview before save). Nothing it wrote is kept:
 * no document, no stock moved, no number taken from its series. What the
 * save refuses is thrown just as the save would throw it. It waits for a
 * free connection as long as a save does (`createOnce`, 20 s): a preview that
 * gave up sooner would refuse a save that would have gone through.
 */
export async function dryRun<T>(work: (tx: Prisma.TransactionClient) => Promise<T>, timeout = 60_000): Promise<T> {
  try {
    await prisma.$transaction(
      async (tx) => {
        throw new Rollback(await work(tx))
      },
      { timeout, maxWait: 20_000 },
    )
  } catch (err) {
    if (err instanceof Rollback) return err.value as T
    throw err
  }
  throw new Error('A dry run was not rolled back')
}
