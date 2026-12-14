import { Router } from 'express'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { userCan, type AuthRequest } from '../middleware/auth'
import { FOLDED_LINKS, REPORTS, openReport } from '../reports/registry'
import { fileStem, resolveSection, type ResolvedReport } from '../reports/sections'
import { ROW_CAP, type ReportDefinition, type ReportParams, type ReportResult } from '../reports/types'
import { periodLabel } from '../reports/definitions/shared'
import { buildCsv } from '../reports/workbook'
import { describeFilters, type AppliedFilter } from '../reports/filters'
import { countsInWords } from '../reports/wording'
import {
  COMPANY_SELECT,
  letterhead,
  registerTotals,
  resolveColumns,
  resolveRegister,
  type RegisterCompany,
} from '../reports/register'
import { buildRegisterWorkbook } from '../reports/workbook/register'
import { summaryGrids } from '../reports/summary'

const router = Router()

/**
 * The picker.
 *
 * Only the reports whose module this person may view. A report inherits its
 * module's permission rather than carrying one of its own — a purchase clerk
 * who can see purchase orders can see a report about them, and nobody has to
 * remember to grant a second thing.
 */
/** Whether this user may open a report: its own rights where it names them, else its module's view. */
const mayOpen = (user: AuthRequest['user'], r: ReportDefinition) =>
  r.rights ? r.rights.every(([m, a]) => userCan(user, m, a)) : userCan(user, r.module, 'view')

router.get('/', async (req: AuthRequest, res) => {
  const allowed = REPORTS.filter((r) => mayOpen(req.user, r))
  const shape = (r: ReportDefinition) => ({
    filters: r.filters,
    columns: r.columns.map((c) => ({ key: c.key, label: c.label, type: c.type, unit: c.unit })),
    /** Read by the on-screen pivot table for which fields to default to. */
    pivot: r.pivot ? { rows: r.pivot.rows, values: r.pivot.values } : undefined,
  })

  res.json({
    success: true,
    data: allowed.map((r) => ({
      id: r.id,
      module: r.module,
      title: r.title,
      description: r.description,
      ...shape(r),
      /** A report made of tabs: each with its own filters and columns. */
      sections: r.sections?.map((s) => ({ key: s.key, label: s.label, description: s.report.description, ...shape(s.report) })),
    })),
    /** Old reports' names, and the report and tab each now opens on. */
    folded: FOLDED_LINKS,
  })
})

/**
 * Runs one report inside a single transaction.
 *
 * The transaction is the point. A report assembled from many reads of a live
 * table is true of no single moment — a row inserted halfway through can be
 * counted twice and one deleted can vanish from a total it was part of, and
 * nothing in the finished file would say so.
 */
async function runReport(
  def: ReportDefinition,
  params: ReportParams
): Promise<{ result: ReportResult; applied: AppliedFilter[]; company: RegisterCompany | null }> {
  for (const f of def.filters) {
    if (f.required && !params[f.key]) {
      throw new AppError(`${f.label} is required for this report`, 400, 'FILTER_REQUIRED')
    }
  }

  // The filter names are resolved inside the same transaction as the rows, so
  // the caption cannot describe a supplier who was renamed halfway through.
  const out = await prisma.$transaction(
    async (tx) => ({
      result: await def.run({ prisma, tx, params, rowCap: ROW_CAP }),
      applied: await describeFilters(def, params, tx),
      // Every report prints under the letterhead, as the old ERP's registers did.
      company: await tx.company.findFirst({ select: COMPANY_SELECT }),
    }),
    { timeout: 120_000, maxWait: 15_000 }
  )
  // "across 1 bills" reads as "across 1 bill", on screen and in the workbook alike.
  out.result.analysis = countsInWords(out.result.analysis)
  return out
}

/** The report and tab a link asks for, if this person may see its module. */
function guard(id: string, req: AuthRequest): ResolvedReport {
  const opened = openReport(id, req.query as ReportParams)
  if (!opened) throw new AppError('No such report', 404, 'NOT_FOUND')
  if (!mayOpen(req.user, opened.top)) {
    throw new AppError(
      opened.top.rights
        ? `Your role does not allow the ${opened.top.title}. It needs ${opened.top.rights.some(([m]) => m === 'masters.costing') ? '"See costs & margins" in Role access' : 'more access'}.`
        : `Your role does not allow viewing ${opened.top.module} reports.`,
      403,
      'FORBIDDEN',
    )
  }
  return opened
}

/** The analysis on its own, for the screen. Same `run`, so no second total. */
router.get('/:id/run', async (req: AuthRequest, res) => {
  const opened = guard(req.params.id, req)
  const { def, top, section, params } = opened
  const { result, applied, company } = await runReport(def, params)
  const columns = resolveColumns(def)
  const spec = resolveRegister(def, columns)
  const totals = registerTotals(def, result.rows, columns, spec)

  res.json({
    success: true,
    data: {
      // `title` is what prints — "Stock Audit & Reconciliation — Count variance";
      // the screen heads the page with the report's own name and shows the tabs.
      report: {
        id: top.id,
        title: def.title,
        reportTitle: top.title,
        description: top.description,
        section: section ? { key: section.key, label: section.label, description: section.report.description } : null,
        sections: top.sections?.map((s) => ({ key: s.key, label: s.label })) ?? [],
      },
      periodLabel: periodLabel(params),
      appliedFilters: applied,
      /** The Summary tab: KPIs, charts and the rest of the dashboard. */
      analysis: result.analysis,
      rowCount: result.rows.length,
      totalRows: result.totalRows ?? result.rows.length,
      truncated: Boolean(result.totalRows && result.totalRows > result.rows.length),
      columns,
      /**
       * The Report tab: how the register prints, and its totals — worked out
       * here, once, so the screen, the PDF and the workbook all print the
       * same figures.
       */
      register: {
        spec,
        totals,
        /** The Summary tab's tables — the same ones the workbook's Summary sheet holds. */
        summary: summaryGrids(def, result.rows, columns, spec, totals.grand),
        letterhead: letterhead(company),
        generatedAt: new Date().toISOString(),
        generatedBy: req.user?.name ?? null,
      },
      /**
       * Every row the query returned, capped the same way the export is.
       *
       * The register prints all of them, and the Summary tab's totals by
       * group regroup over the same rows — a cross-tab built from the first
       * hundred of a register sorted by date would silently answer for a
       * fortnight while claiming to answer for the quarter that was asked for.
       */
      rows: result.rows,
    },
  })
})

/**
 * The files.
 *
 * `xlsx` is the workbook of two sheets — Summary, the report screen's
 * Summary tab in figures, and Data, the detailed report — and nothing else.
 * `csv` is the rows for another system.
 */
router.get('/:id/export', async (req: AuthRequest, res) => {
  const opened = guard(req.params.id, req)
  const { def, params } = opened
  const format = req.query.format === 'csv' ? 'csv' : 'xlsx'
  const { result, applied, company } = await runReport(def, params)

  const stamp = new Date().toISOString().slice(0, 10)
  const partial = Boolean(result.totalRows && result.totalRows > result.rows.length)
  const name = `${fileStem(opened)}${partial ? '_PARTIAL' : ''}-${stamp}.${format}`

  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
    res.send(buildCsv(def, result.rows))
    return
  }

  // A report with a workbook of its own design.
  if (def.workbook) {
    const { buffer, stem } = await def.workbook({ rows: result.rows, params, company, runBy: req.user?.name ?? 'Unknown' })
    const own = stem ? `${stem}${partial ? '_PARTIAL' : ''}-${stamp}.xlsx` : name
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="${own}"`)
    res.setHeader('Content-Length', String(buffer.length))
    res.setHeader('X-Report-Rows', String(result.rows.length))
    res.send(buffer)
    return
  }

  const columns = resolveColumns(def)
  const spec = resolveRegister(def, columns)
  const totals = registerTotals(def, result.rows, columns, spec)
  // A report whose tabs are one subject (the BOM Register): every tab's rows in the one workbook.
  const others = opened.top.workbookAllTabs ? (opened.top.sections ?? []).filter((s) => s.key !== opened.section?.key) : []
  const more = []
  for (const s of others) {
    const tab = resolveSection(opened.top, { ...params, section: s.key })
    const run = await runReport(tab.def, tab.params)
    more.push({ name: s.label, columns: resolveColumns(tab.def), rows: run.result.rows })
  }
  const buffer = await buildRegisterWorkbook({
    def,
    columns,
    spec,
    rows: result.rows,
    totals,
    analysis: result.analysis,
    grids: summaryGrids(def, result.rows, columns, spec, totals.grand),
    company,
    periodLabel: periodLabel(params),
    appliedFilters: applied,
    runBy: req.user?.name ?? 'Unknown',
    truncatedFrom: partial ? result.totalRows : undefined,
    dataName: more.length ? opened.section?.label : undefined,
    more,
    noSummary: opened.top.workbookSummary === false,
  })
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  // Measured off the finished file, not predicted from the row count.
  res.setHeader('Content-Length', String(buffer.length))
  res.setHeader('X-Report-Charts', '0')
  res.setHeader('X-Report-Pivots', '0')
  res.setHeader('X-Report-Rows', String(result.rows.length))
  res.send(buffer)
})

export default router
