/**
 * Department and process are optional on a BOM (26 Dec 2026, the owner: "Remove hard validations for Department
 * and Process. Both should remain optional."). A BOM with a component that has no department approves.
 *
 * On the production test copy lderp_restore_production only, through its API on localhost:5160: a throwaway
 * draft BOM for one style, in a colour no other BOM has (so no other BOM changes), with one line that has a rate
 * and no department, is approved; then only the rows this run made are removed.
 */
const API = 'http://localhost:5160/api'
let failed = 0
const check = (what: string, ok: boolean, got?: unknown) => {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  — got ${JSON.stringify(got)}`}`)
}

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_production') {
    console.error(`Refusing to run: ${db} is not the production test copy.`)
    process.exitCode = 2
    return
  }
  const login = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'test.admin@ldcm.test', password: 'Test@12345' }),
  }).then((r) => r.json() as Promise<{ accessToken?: string }>)
  if (!login.accessToken) throw new Error('Could not log in to the test API on 5160.')

  const style = await prisma.style.findFirstOrThrow({ where: { isActive: true, stage: { not: 'DEVELOPMENT' } }, select: { id: true, code: true } })
  const item = await prisma.item.findFirstOrThrow({ where: { isActive: true, type: 'RAW_MATERIAL' }, select: { id: true, code: true } })
  const colour = `ZZCHECK-${Date.now()}`
  const bom = await prisma.bOM.create({
    data: {
      styleId: style.id,
      version: '1.0',
      color: colour,
      colors: [colour],
      notes: 'check-bom-optional-department: throwaway, removed by the check',
      lines: { create: [{ componentItemId: item.id, qtyPerUnit: 1, effectiveQty: 1, unitCost: 10, departmentId: null }] },
    },
    select: { id: true },
  })
  try {
    const res = await fetch(`${API}/masters/bom/${bom.id}/approve`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.accessToken}` },
      body: '{}',
    })
    const body = (await res.json()) as { code?: string; error?: { code?: string; message?: string }; message?: string }
    const code = body.code ?? body.error?.code
    check('approving a BOM whose component has no department is not refused for it', code !== 'BOM_NO_DEPARTMENT', body)
    check('… and it is approved', res.status === 200, { status: res.status, body })
    const now = await prisma.bOM.findUniqueOrThrow({ where: { id: bom.id }, select: { status: true, lines: { select: { departmentId: true } } } })
    check('… the BOM reads APPROVED, its line still with no department', now.status === 'APPROVED' && now.lines.every((l) => l.departmentId === null), now)
  } finally {
    // Only what this run made: the throwaway BOM, its line and its own audit rows.
    await prisma.auditLog.deleteMany({ where: { entityType: 'BOM', entityId: bom.id } })
    await prisma.bOMLine.deleteMany({ where: { bomId: bom.id } })
    await prisma.bOM.delete({ where: { id: bom.id } })
    await prisma.$disconnect()
  }
  console.log(`${failed ? 'FAILED' : 'DONE'}: ${3 - failed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
