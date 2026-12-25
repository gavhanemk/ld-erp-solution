import { api, type Single } from './api'

/** Types and calls for the Settings screens. */

export interface Company {
  /** Retail labels' legal lines. (The GS1 prefix is kept on the company but no longer used: our own codes, no GS1.) */
  gs1Prefix?: string | null
  countryOfOrigin?: string | null
  customerCare?: string | null
  /** Where new QR codes point: <address>/s/<code>. Empty: they carry the bare code. */
  stickerLinkAddress?: string | null
  /** Sent with a changed sticker link address once the warning has been read. Not stored. */
  confirmStickerLinkChange?: boolean
  /** The country a phone typed without its code belongs to (+91): contractors' sign-in phones (docs/16 §5.2). */
  phoneCountryCode?: string | null
  /** The time zone the floor's days are counted in: a paper card's work date, late entries (docs/16 §22.3). */
  timeZone?: string | null
  id: string
  name: string
  legalName: string | null
  /** "Manufacturer of: Fancy Fabrics", printed under the name on the tax invoice. */
  manufacturerOf?: string | null
  address: string | null
  /** The head office (HO), when it is not the works. */
  address2?: string | null
  city: string | null
  state: string | null
  pincode: string | null
  gstin: string | null
  pan: string | null
  phone: string | null
  email: string | null
  website: string | null
  currentFY: string | null
  fyStartMonth: number
}

export interface SettingsUser {
  id: string
  name: string
  /** Empty for a contractor's own login, which signs in by phone and PIN (docs/16 §5.2). */
  email: string | null
  phone: string | null
  /** A contractor's own login: the contractor, the sign-in phone (E.164), and until when wrong PINs have locked it. */
  contractorId?: string | null
  contractor?: { id: string; code: string; name: string } | null
  pinPhone?: string | null
  pinLockedUntil?: string | null
  employeeCode: string | null
  status: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED'
  roleId: string
  lastLoginAt: string | null
  createdAt: string
  role: { id: string; name: string }
}

export interface SettingsRole {
  id: string
  name: string
  description: string | null
  isSystem: boolean
  userCount: number
  /** Super Admin bypasses the matrix entirely, so its grants are not editable. */
  unrestricted: boolean
  /** Screen by screen: "purchase.orders:create". */
  permissions: string[]
}

/** One screen of a module, with the actions that mean something on it. */
export interface PermissionScreen {
  key: string
  label: string
  hint: string | null
  /** Given only by ticking its own box: a module-wide grant and the bulk switches never include it. */
  explicit?: boolean
  actions: { action: string; label: string; key: string }[]
}

export interface PermissionModule {
  module: string
  label: string
  screens: PermissionScreen[]
}

export interface NumberSeries {
  id: string
  docType: string
  label: string
  prefix: string
  separator: string
  financialYear: string
  lastNumber: number
  padding: number
  isActive: boolean
  /** The last number this series has given out, e.g. "PO-0003"; null before the first. */
  lastUsedNumber: string | null
  nextNumber: string
  /** Sales orders, quotations and MOs: each own brand's prefix on the one count, the default brand's first. */
  brandPrefixes?: string[]
}

export interface TaxRate {
  id: string
  name: string
  rate: number
  isDefault: boolean
  isActive: boolean
}

/** One rate and its limits, from a date onwards. */
export interface TdsSectionRate {
  id: string
  effectiveFrom: string
  rate: number
  noPanRate: number | null
  singleLimit: number | null
  yearlyLimit: number | null
}

export interface TdsSection {
  id: string
  section: string
  label: string
  /** Today's rate, for a glance. Bills read `rates` for their own date. */
  rate: number
  isDefault: boolean
  isActive: boolean
  /** Oldest first. */
  rates: TdsSectionRate[]
}

export interface PreferenceDefinition {
  key: string
  label: string
  help: string
  group: string
  /** 'expenseHead': one of Masters → Expense Heads, by id. */
  type: 'boolean' | 'select' | 'number' | 'expenseHead' | 'ledger'
  default: boolean | string | number
  options?: { value: string; label: string }[]
  min?: number
  max?: number
  step?: number
  affects: string
}

export interface ActivityEntry {
  id: string
  module: string
  moduleLabel: string
  action: string
  entityType: string
  entityId: string
  /** email is empty for a contractor's own login (docs/16 §5.2). */
  user: { id: string; name: string; email: string | null } | null
  ipAddress: string | null
  createdAt: string
  changed: string[]
}

export interface DocumentBranding {
  logoUrl: string | null
  signatureUrl: string | null
  bankName: string | null
  bankBranch: string | null
  bankAccount: string | null
  bankIFSC: string | null
  upiId: string | null
}

/** Who the supplier bills on a purchase enquiry (5 Dec 2026). */
export interface PurchaseBillTo {
  name: string
  /** One line per printed line. */
  address: string
  gstin: string | null
}

export interface DocumentTemplate {
  docType: string
  label: string
  title: string
  termsText: string | null
  declaration: string | null
  footerNote: string | null
  showHsn: boolean
  showAmountInWords: boolean
  showBankDetails: boolean
  showSignature: boolean
  copies: string[]
  isActive: boolean
  configured: boolean
}

export type AiProvider = 'openai' | 'gemini'

export interface AiSettings {
  provider: AiProvider
  providerLabel: string
  configured: boolean
  keyHint: string | null
  source: 'settings' | 'environment' | 'none'
  model: string
  enabled: boolean
  dailySummary: boolean
  models: { value: string; label: string; provider: AiProvider }[]
  /** Providers that already have a usable key somewhere. */
  available: AiProvider[]
  permissionScoped: boolean
}

/**
 * The tech pack reader's card: its own OpenRouter key, model and switch, apart
 * from the assistant's. The key never comes back, only its last four characters.
 */
export interface ReaderSettings {
  configured: boolean
  keyHint: string | null
  source: 'settings' | 'environment' | 'none'
  enabled: boolean
  /** A model id pinned by hand; null means Auto. */
  pinned: string | null
  /** What Auto last picked, or null before its first pick. perTechPackUsd is an estimate for one 5-page tech pack. */
  auto: { id: string; name: string; perTechPackUsd: number; checkedAt: string } | null
  /** Set when the pinned model has left OpenRouter's list, so Auto is what reads. */
  pinNote: string | null
  /** The models a tech pack can be read with; empty when OpenRouter could not be reached. */
  models: { id: string; name: string; perTechPackUsd: number }[]
}

/** Where attachments are kept. The key itself never comes back, only its last four characters. */
export interface StorageSettings {
  configured: boolean
  source: 'settings' | 'environment' | 'none'
  url: string | null
  keyHint: string | null
  /** Super Admin only, and only while the server's own settings do not set it. */
  canChange: boolean
}

export interface SystemStatus {
  company: string | null
  financialYear: string | null
  database: { connected: boolean; latencyMs: number | null; error?: string }
  counts: { activeUsers: number; roles: number; auditEntries: number }
  connections: { key: string; name: string; connected: boolean; detail: string }[]
  server: { environment: string; node: string; uptimeSeconds: number }
}

interface ListResponse<T> {
  success: boolean
  data: T[]
}

export const settingsApi = {
  company: {
    get: () => api.get<Single<Company>>('/settings/company'),
    update: (data: Partial<Company>) => api.patch<Single<Company>>('/settings/company', data),
  },

  users: {
    list: (q?: string) =>
      api.get<ListResponse<SettingsUser>>(`/settings/users${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    create: (data: Record<string, unknown>) => api.post<Single<SettingsUser>>('/settings/users', data),
    update: (id: string, data: Record<string, unknown>) =>
      api.patch<Single<SettingsUser>>(`/settings/users/${id}`, data),
    resetPassword: (id: string, password: string) =>
      api.post<{ success: boolean; message: string }>(`/settings/users/${id}/reset-password`, { password }),
    deactivate: (id: string) => api.delete<{ success: boolean; message: string }>(`/settings/users/${id}`),
    /** What the ERP holds with this person's name on, and whether they can be deleted. */
    records: (id: string) =>
      api.get<{
        data: { total: number; records: Array<{ what: string; count: number }>; canDelete: boolean; reason: string | null }
      }>(`/settings/users/${id}/records`),
    /** Deletes outright; refused for anyone the ERP has a record of. */
    remove: (id: string) => api.delete<{ success: boolean; message: string }>(`/settings/users/${id}/permanent`),
  },

  roles: {
    list: () => api.get<ListResponse<SettingsRole>>('/settings/roles'),
    create: (data: Record<string, unknown>) => api.post<Single<SettingsRole>>('/settings/roles', data),
    update: (id: string, data: Record<string, unknown>) =>
      api.patch<Single<SettingsRole> & { message?: string }>(`/settings/roles/${id}`, data),
    remove: (id: string) => api.delete<{ success: boolean; message: string }>(`/settings/roles/${id}`),
  },

  permissions: () =>
    api.get<ListResponse<PermissionModule> & { actions: { action: string; label: string }[] }>(
      '/settings/permissions',
    ),

  numberSeries: {
    list: () => api.get<ListResponse<NumberSeries>>('/settings/number-series'),
    create: (data: Record<string, unknown>) => api.post<Single<NumberSeries>>('/settings/number-series', data),
    update: (id: string, data: Record<string, unknown>) =>
      api.patch<Single<NumberSeries> & { message?: string }>(`/settings/number-series/${id}`, data),
    /** Where the series carries on from; the server refuses a number already on a document. */
    setNext: (id: string, nextNumber: number) =>
      api.patch<Single<NumberSeries> & { message?: string }>(`/settings/number-series/${id}/next`, { nextNumber }),
  },

  taxRates: {
    list: () => api.get<ListResponse<TaxRate>>('/settings/tax-rates'),
    create: (data: Record<string, unknown>) => api.post<Single<TaxRate>>('/settings/tax-rates', data),
    update: (id: string, data: Record<string, unknown>) =>
      api.patch<Single<TaxRate>>(`/settings/tax-rates/${id}`, data),
    remove: (id: string) => api.delete<{ success: boolean; message: string }>(`/settings/tax-rates/${id}`),
  },

  tdsSections: {
    list: () => api.get<ListResponse<TdsSection>>('/settings/tds-sections'),
    create: (data: Record<string, unknown>) => api.post<Single<TdsSection>>('/settings/tds-sections', data),
    update: (id: string, data: Record<string, unknown>) =>
      api.patch<Single<TdsSection>>(`/settings/tds-sections/${id}`, data),
    remove: (id: string) => api.delete<{ success: boolean; message: string }>(`/settings/tds-sections/${id}`),
    /** A new rate from a date; the old one stays for earlier bills. */
    addRate: (id: string, data: Record<string, unknown>) =>
      api.post<Single<TdsSection>>(`/settings/tds-sections/${id}/rates`, data),
    removeRate: (id: string, rateId: string) =>
      api.delete<Single<TdsSection>>(`/settings/tds-sections/${id}/rates/${rateId}`),
  },

  preferences: {
    get: () =>
      api.get<{ success: boolean; data: Record<string, unknown>; definitions: PreferenceDefinition[] }>(
        '/settings/preferences',
      ),
    update: (patch: Record<string, unknown>) =>
      api.patch<{ success: boolean; data: Record<string, unknown> }>('/settings/preferences', patch),
  },

  activity: (params: { page?: number; module?: string; action?: string } = {}) => {
    const search = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v) search.set(k, String(v))
    const qs = search.toString()
    return api.get<
      ListResponse<ActivityEntry> & {
        pagination: { page: number; limit: number; total: number; pages: number }
      }
    >(`/settings/activity${qs ? `?${qs}` : ''}`)
  },

  system: () => api.get<Single<SystemStatus>>('/settings/system'),

  documents: {
    get: () =>
      api.get<
        Single<{ branding: DocumentBranding; documents: DocumentTemplate[]; purchaseBillTo: PurchaseBillTo }>
      >('/settings/documents'),
    saveBranding: (patch: Record<string, unknown>) =>
      api.patch<{ success: boolean; message: string }>('/settings/documents/branding', patch),
    savePurchaseBillTo: (value: PurchaseBillTo) =>
      api.patch<Single<PurchaseBillTo> & { message: string }>('/settings/documents/purchase-bill-to', value),
    saveTemplate: (docType: string, patch: Record<string, unknown>) =>
      api.patch<Single<DocumentTemplate>>(`/settings/documents/${docType}`, patch),
  },

  ai: {
    get: () => api.get<Single<AiSettings>>('/settings/ai'),
    update: (patch: Record<string, unknown>) => api.patch<Single<AiSettings>>('/settings/ai', patch),
    /** Actually calls the model, rather than checking a string is present. */
    // Tests whatever is actually saved. Testing a key sitting unsaved in the
    // box would report on a configuration the server is not using.
    test: () =>
      api.post<{ success: boolean; message: string; model?: string }>('/settings/ai/test', {}),

    /** The tech pack reader's card. Every save answers with the whole card again. */
    reader: {
      get: () => api.get<Single<ReaderSettings>>('/settings/ai/reader'),
      update: (patch: { apiKey?: string; pinned?: string | null; enabled?: boolean }) =>
        api.patch<Single<ReaderSettings>>('/settings/ai/reader', patch),
      /** Picks Auto again now instead of waiting out the day. */
      check: () => api.post<Single<ReaderSettings>>('/settings/ai/reader/check', {}),
      /** Asks OpenRouter about the saved key; creditUsd is null when the key has no spending limit. */
      test: () =>
        api.post<{ success: boolean; message: string; creditUsd: number | null }>('/settings/ai/reader/test', {}),
    },
  },

  storage: {
    get: () => api.get<Single<StorageSettings>>('/settings/storage'),
    // The server asks the bucket before saving, so a wrong key is refused here.
    save: (url: string, serviceKey: string) =>
      api.patch<Single<StorageSettings> & { message: string }>('/settings/storage', { url, serviceKey }),
  },

  changeOwnPassword: (currentPassword: string, newPassword: string) =>
    api.post<{ success: boolean; message: string }>('/settings/change-password', {
      currentPassword,
      newPassword,
    }),
}
