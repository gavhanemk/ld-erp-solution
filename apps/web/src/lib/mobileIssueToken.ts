/**
 * The /m route's own session (18 Dec 2026, "Scan using Mobile"), kept apart
 * from `tokens` in `lib/api.ts`: a sessionStorage key of its own, scoped to
 * this one tab. Opening a phone-issue link in a browser that already has a
 * desk session signed in must never touch that session — not read it, and
 * not overwrite it — so this never shares a key with the desk's own.
 */
const KEY = 'mobile_issue_token'

export const mobileToken = {
  get: (): string | null => (typeof window === 'undefined' ? null : sessionStorage.getItem(KEY)),
  set: (token: string) => sessionStorage.setItem(KEY, token),
}
