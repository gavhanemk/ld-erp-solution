/**
 * Checks that a database transaction that runs out of time (Prisma P2028) reaches the screen as a
 * plain sentence saying nothing was saved, not "Internal server error" (Book Payment review, 10 Dec 2026).
 * No database, no API: calls the error handler directly. From apps/api:
 *
 *   npx tsx ../../tools/check-error-timeout.ts
 */
import { errorHandler } from '../apps/api/src/middleware/errorHandler'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra)}` : ''}`)
}

async function main() {
  const err = Object.assign(new Error('Transaction API error: Transaction already closed: the timeout for this transaction was 60000 ms'), {
    name: 'PrismaClientKnownRequestError',
    code: 'P2028',
  })
  let status = 0
  let body: any = null
  const res: any = {
    headersSent: false,
    status(s: number) { status = s; return res },
    json(b: unknown) { body = b; return res },
  }
  const req: any = { method: 'POST', originalUrl: '/api/purchase/payments/bulk', headers: {}, user: { id: 'check' } }
  await Promise.resolve(errorHandler(err as any, req, res, () => {}))

  check('P2028: 503, not 500', status === 503, status)
  check('P2028: says it took too long and nothing was saved', /took too long/i.test(body?.message ?? '') && /nothing was saved/i.test(body?.message ?? ''), body?.message)
  check('P2028: code TIMEOUT', body?.code === 'TIMEOUT', body?.code)

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

void main()
