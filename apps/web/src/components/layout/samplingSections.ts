import { onPage } from './inventorySections'

/**
 * Sampling, as a handful of sections instead of one crowded screen (owner,
 * 11 Dec 2026), the way Inventory is laid out.
 *
 * Each section is one entry in the sidebar; its screens sit inside it as tabs.
 * Every tab is one list across all samples, and each row opens its sample at
 * the step the row is about. Sections not built yet are `planned`: shown in
 * the menu, greyed, until their phase lands.
 */
export interface SamplingSection {
  label: string
  /** The tabs, in order; the first is where the sidebar entry goes. */
  tabs: Array<{ label: string; href: string }>
  planned?: boolean
}

export const SAMPLING_SECTIONS: SamplingSection[] = [
  { label: 'Dashboard', tabs: [{ label: 'Dashboard', href: '/sampling/dashboard' }] },
  {
    label: 'Sample Requests',
    tabs: [
      // A sample's own page, /sampling/requests/<number>, sits under All.
      { label: 'All', href: '/sampling/requests' },
      { label: 'In Progress', href: '/sampling/in-progress' },
      { label: 'With Buyer', href: '/sampling/with-buyer' },
      { label: 'Approved', href: '/sampling/approved' },
    ],
  },
  {
    label: 'Materials',
    tabs: [
      { label: 'Material Needs', href: '/sampling/materials' },
      { label: 'Sample Store', href: '/sampling/sample-store' },
      { label: 'Leftovers', href: '/sampling/leftovers' },
    ],
  },
  {
    label: 'Making & QC',
    tabs: [
      { label: 'On the Floor', href: '/sampling/floor' },
      { label: 'Job Work Challans', href: '/sampling/job-work' },
      { label: 'QC Due', href: '/sampling/qc' },
    ],
  },
  {
    label: 'Buyer & Handover',
    tabs: [
      // Delivery Challans first: the menu opens a section's first tab, and Cost
      // Sheets is only for those who see costs (COST_SHEETS_HREF below).
      { label: 'Delivery Challans', href: '/sampling/dispatches' },
      { label: 'Buyer Decisions', href: '/sampling/decisions' },
      { label: 'Cost Sheets', href: '/sampling/costs' },
      { label: 'Handover', href: '/sampling/handover' },
    ],
  },
]

/** The tab shown only to those who see what samples cost (sampling approve, or accounts view). */
export const COST_SHEETS_HREF = '/sampling/costs'

/** Every sampling tab a person may be offered elsewhere (Ctrl+K): none while Sampling is switched off. */
export const samplingScreens = (enabled: boolean, seesCosts: boolean) =>
  enabled ? SAMPLING_SECTIONS.flatMap((s) => s.tabs.filter((t) => t.href !== COST_SHEETS_HREF || seesCosts)) : []

/** The section a page belongs to, if any. */
export const samplingSectionOf = (pathname: string) =>
  SAMPLING_SECTIONS.find((s) => s.tabs.some((t) => onPage(pathname, t.href)))

/** The tab a page is on: the longest tab address the page falls under. */
export const activeSamplingTab = (pathname: string, section: SamplingSection) =>
  section.tabs
    .filter((t) => onPage(pathname, t.href))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href

/** One sample's own page, which has its own steps bar and no section tabs over it. */
export const isSamplePage = (pathname: string) => /^\/sampling\/requests\/[^/]+/.test(pathname)
