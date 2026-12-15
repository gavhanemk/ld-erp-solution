'use client'

import { api, ApiError, currentUser } from './api'

/*
 * Saves kept on the phone while there is no signal (docs/16 Phase 7). A save
 * that cannot reach the server waits here, in the browser's own database
 * (IndexedDB), with its client key, and is sent when the signal returns. The
 * server checks every save again — the pieces, the holder, the order — and
 * stores it once by its key, so one sent twice is saved once. A save the
 * server refuses is kept in a "Could not save" list, with the reason, until
 * the person has read it.
 *
 * Without a browser database (a private window, a locked-down phone) nothing
 * is kept: the save fails as it always did.
 *
 * Each save keeps who made it. Only that person's saves are shown and sent,
 * so another person signing in on the same phone never sends them as theirs;
 * they wait for the one who made them.
 */

export interface KeptSave {
  /** The save's client key: also its key here, so the same save kept twice is kept once. */
  id: string
  url: string
  body: unknown
  /** What it was, in words: "Work on B004: 12 done". */
  label: string
  savedAt: string
  status: 'waiting' | 'refused'
  /** Why the server refused it. */
  message?: string
  /** Who saved it: sent only while they are signed in. */
  userId: string | null
}

const DB = 'ld-erp-offline'
const STORE = 'saves'
const CHANGED = 'ld-erp-kept-saves'

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null)
      const req = indexedDB.open(DB, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function withStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | null> {
  const db = await open()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode)
      const req = run(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req ? (req.result as T) : null)
      tx.onerror = () => resolve(null)
      tx.onabort = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

const changed = () => typeof window !== 'undefined' && window.dispatchEvent(new Event(CHANGED))

const me = (): string | null => (currentUser() as { id?: string } | null)?.id ?? null

/** The saves the person signed in kept on this phone, oldest first. */
export async function keptSaves(): Promise<KeptSave[]> {
  const all = (await withStore<KeptSave[]>('readonly', (s) => s.getAll())) ?? []
  return all.filter((x) => (x.userId ?? null) === me()).sort((a, b) => a.savedAt.localeCompare(b.savedAt))
}

async function keep(save: KeptSave): Promise<boolean> {
  const db = await open()
  if (!db) return false
  await withStore('readwrite', (s) => s.put(save))
  changed()
  return true
}

/** Forgets a save: sent, or a refusal read. */
export async function forget(id: string) {
  await withStore('readwrite', (s) => s.delete(id))
  changed()
}

/** The server was not reached: no signal, or it is not answering yet (waking up). A refusal is an answer. */
export const unreachable = (err: unknown) => !(err instanceof ApiError) || [502, 503, 504].includes(err.status)

/**
 * Sends a save now, or, with no signal, keeps it on the phone to send later.
 * A refusal from the server is thrown as before.
 */
export async function sendOrKeep<T>(save: { id: string; url: string; body: unknown; label: string }): Promise<{ kept: true } | { kept: false; res: T }> {
  try {
    return { kept: false, res: await api.post<T>(save.url, save.body) }
  } catch (err) {
    if (unreachable(err) && (await keep({ ...save, savedAt: new Date().toISOString(), status: 'waiting', userId: me() }))) return { kept: true }
    throw err
  }
}

let sending: Promise<{ sent: number; refused: number }> | null = null

/**
 * Sends the saves waiting on the phone, oldest first, while the server
 * answers. One the server refuses goes to the "Could not save" list; when the
 * server is not reached, the rest wait for the next try.
 */
export function sendWaiting(): Promise<{ sent: number; refused: number }> {
  if (sending) return sending
  sending = (async () => {
    let sent = 0
    let refused = 0
    for (const s of (await keptSaves()).filter((x) => x.status === 'waiting')) {
      try {
        await api.post(s.url, s.body)
        await forget(s.id)
        sent++
      } catch (err) {
        if (unreachable(err)) break
        await keep({ ...s, status: 'refused', message: err instanceof ApiError ? err.message : 'Refused.' })
        refused++
      }
    }
    return { sent, refused }
  })().finally(() => {
    sending = null
  })
  return sending
}

/** Calls `fn` whenever the kept saves change. Returns the way to stop. */
export function onKeptSavesChange(fn: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(CHANGED, fn)
  return () => window.removeEventListener(CHANGED, fn)
}
