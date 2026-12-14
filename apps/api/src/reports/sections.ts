import type { ReportDefinition, ReportModule, ReportParams, ReportSection } from './types'

/**
 * A report made of tabs (30 Nov 2026: eighteen inventory reports became
 * nine). Each tab is a report as it always was; the one made of them takes
 * its first tab's columns, filters and query, so anything that runs it
 * without asking for a tab gets that one.
 */
export function withSections(
  head: { id: string; module: ReportModule; title: string; description: string; rights?: Array<[string, string]>; workbookAllTabs?: boolean; workbookSummary?: false },
  sections: ReportSection[],
): ReportDefinition {
  if (!sections.length) throw new Error(`${head.id} has no tabs`)
  return { ...sections[0].report, ...head, sections }
}

/** A report as it runs: the tab asked for, under its report's own name. */
export interface ResolvedReport {
  /** What the engine runs, prints and exports. */
  def: ReportDefinition
  /** The report it belongs to — what the picker lists and permission is read from. */
  top: ReportDefinition
  /** The tab, for a report that has them. */
  section: ReportSection | null
  /** What was asked, with anything an old link meant added in. */
  params: ReportParams
}

/**
 * The tab a report runs as: the one asked for, else its first. It runs under
 * its report's id and module, and prints as "Report — Tab", so a PDF or a
 * workbook says which side of the subject it holds.
 */
export function resolveSection(top: ReportDefinition, params: ReportParams): ResolvedReport {
  const section = top.sections?.find((s) => s.key === params.section) ?? top.sections?.[0] ?? null
  if (!section) return { def: top, top, section: null, params }
  return {
    def: { ...section.report, id: top.id, module: top.module, title: `${top.title} — ${section.label}`, sections: undefined },
    top,
    section,
    params: { ...params, section: section.key },
  }
}

/** Every report and every tab, each as it runs: for checks that run them all. */
export function everyTab(reports: ReportDefinition[]): ReportDefinition[] {
  return reports.flatMap((r) => (r.sections?.length ? r.sections.map((s) => resolveSection(r, { section: s.key }).def) : [r]))
}

/** The file a tab exports to: the report's id, then the tab's. */
export function fileStem(resolved: ResolvedReport): string {
  return resolved.section ? `${resolved.top.id}-${resolved.section.key}` : resolved.top.id
}
