/**
 * Inventory, as a handful of screens instead of a dozen menu lines.
 *
 * Each section is one entry in the sidebar; the screens that do the same kind
 * of work sit inside it as tabs. The pages keep their own addresses — a link
 * to Stock Documents still opens Stock Documents — they are only gathered
 * under one heading, with tabs to move between them.
 */
export interface InventorySection {
  label: string
  /** A small label above this entry in the menu, starting a group of entries under it. */
  heading?: string
  /** The full name where the short label alone would not do — the breadcrumb ("Job Work In"). */
  title?: string
  /** The tabs, in order; the first is where the sidebar entry goes. */
  tabs: Array<{ label: string; href: string }>
}

export const INVENTORY_SECTIONS: InventorySection[] = [
  { label: 'Dashboard', tabs: [{ label: 'Dashboard', href: '/inventory/dashboard' }] },
  {
    label: 'Stock',
    tabs: [
      { label: 'Stock', href: '/inventory/stock' },
      // Where every order's pieces are on the production floor now, stage by stage and size by size
      // (read-only). A tab beside Stock, not its own menu entry (owner, 16 Dec 2026: a separate entry confused users).
      { label: 'Process Stock', href: '/inventory/process-stock' },
      { label: 'Stock Documents', href: '/inventory/documents' },
      { label: 'Brand Stock', href: '/inventory/brand-stock' },
      { label: 'Stock Count', href: '/inventory/count' },
      { label: 'Opening Stock', href: '/inventory/opening-stock' },
    ],
  },
  // Every movement in and out, with its document and party: its own line, so
  // "where did it go" is one click from anywhere.
  { label: 'Inward & Outward', tabs: [{ label: 'Inward & Outward', href: '/inventory/ledger' }] },
  { label: 'Material Requisitions', tabs: [{ label: 'Material Requisitions', href: '/inventory/requisitions' }] },
  {
    label: 'Stickers & Scan',
    tabs: [
      { label: 'Stickers', href: '/inventory/packages' },
      { label: 'Scan', href: '/inventory/scan' },
    ],
  },
  {
    label: 'Finished Goods',
    tabs: [
      { label: 'Finished Goods In', href: '/inventory/finished-goods' },
      { label: 'Garment Tags', href: '/inventory/garment-tags' },
      { label: 'Garment In / Out', href: '/inventory/garment-moves' },
      { label: 'Cartons', href: '/inventory/cartons' },
      { label: 'Track & Trace', href: '/inventory/trace' },
    ],
  },
  // Job Work (owner, 12 Dec 2026): In and Out are two menu entries under one heading, not
  // two tabs on one screen, which users found confusing. "In": customers' goods that come
  // to us for work. "Out": our goods sent to job workers, on a Job Work Challan — never the
  // Sales delivery challan, which sends goods to a customer (28 Nov 2026).
  { label: 'In', heading: 'Job Work', title: 'Job Work In', tabs: [{ label: 'Job Work In', href: '/inventory/customer-material' }] },
  { label: 'Out', title: 'Job Work Out', tabs: [{ label: 'Job Work Out', href: '/inventory/job-work' }] },
]

/** The page and anything under it: /inventory/stock covers /inventory/stock/abc. */
export const onPage = (pathname: string, href: string) => pathname === href || pathname.startsWith(href + '/')

/** The section a page belongs to, if any. */
export const sectionOf = (pathname: string) => INVENTORY_SECTIONS.find((s) => s.tabs.some((t) => onPage(pathname, t.href)))
