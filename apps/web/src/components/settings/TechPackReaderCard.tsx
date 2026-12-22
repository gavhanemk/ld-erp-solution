'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2,
  ExternalLink,
  FileSearch,
  Loader2,
  RefreshCw,
  XCircle,
  Zap,
} from 'lucide-react'
import { ApiError } from '@/lib/api'
import { settingsApi, type ReaderSettings } from '@/lib/settingsApi'
import { cn } from '@/lib/utils'
import { Notice, SettingsCard, ToggleRow, LoadingRow } from './ui'
import { SmartSelect } from '@/components/ui/SmartSelect'

/**
 * The tech pack reader's card, under the assistant's (LD-550).
 *
 * It is not part of the assistant's form: it has its own key, model and switch,
 * so it saves on its own. Each control saves the moment it is used and the card
 * then shows what the server says is saved, never what was typed, so what is on
 * screen is what the reader will do. The key is the one field that waits for a
 * button, because half a pasted key must never be saved.
 */

type Busy = 'key' | 'model' | 'switch' | 'check' | 'test' | null
type Say = { kind: 'success' | 'error' | 'info'; text: string }

/** "$0.04"; under a cent it keeps a third place so a cheap model is not shown as free. */
const usd = (n: number) => `$${n < 0.01 ? n.toFixed(3) : n.toFixed(2)}`
const aTechPack = (n: number) => `about ${usd(n)} a tech pack`
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

const SOURCE: Record<'settings' | 'environment', string> = {
  settings: 'Set here in Settings',
  environment: "From the server's settings (.env)",
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-2 py-4 first:pt-0 last:pb-0 md:grid-cols-[6.5rem_minmax(0,1fr)] md:gap-5">
      <p className="text-foreground pt-0.5 text-sm font-medium">{label}</p>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

export function TechPackReaderCard() {
  const [view, setView] = useState<ReaderSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [message, setMessage] = useState<Say | null>(null)
  const [keyDraft, setKeyDraft] = useState('')
  // Pin was chosen but no model is picked yet, so there is nothing to save.
  const [pinning, setPinning] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      setView((await settingsApi.ai.reader.get()).data)
    } catch (err) {
      setLoadError(
        err instanceof ApiError ? err.message : 'Could not load the tech pack reader settings.'
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const save = async (
    what: Exclude<Busy, null>,
    patch: Parameters<typeof settingsApi.ai.reader.update>[0]
  ) => {
    setBusy(what)
    setMessage(null)
    try {
      setView((await settingsApi.ai.reader.update(patch)).data)
      return true
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not save.' })
      return false
    } finally {
      setBusy(null)
    }
  }

  if (loading || !view) {
    return (
      <SettingsCard icon={FileSearch} title="Tech pack reader (OpenRouter)">
        {loading ? (
          <LoadingRow />
        ) : (
          <Notice
            kind="error"
            action={
              <button type="button" className="btn-ghost text-xs" onClick={() => void load()}>
                Try again
              </button>
            }
          >
            {loadError}
          </Notice>
        )}
      </SettingsCard>
    )
  }

  const saveKey = async (e: React.FormEvent) => {
    e.preventDefault()
    const key = keyDraft.trim()
    if (!key) return
    if (await save('key', { apiKey: key })) {
      setKeyDraft('')
      setTestResult(null)
      setMessage({ kind: 'success', text: 'Key saved. Press Test to check it.' })
    }
  }

  const removeKey = async () => {
    if (!confirm('Remove the saved key? The reader will stop working until a key is saved again.'))
      return
    if (await save('key', { apiKey: '' })) {
      setTestResult(null)
      setMessage({ kind: 'info', text: 'Key removed.' })
    }
  }

  const chooseAuto = async () => {
    setPinning(false)
    if (view.pinned) await save('model', { pinned: null })
  }

  const checkAgain = async () => {
    setBusy('check')
    setMessage(null)
    try {
      setView((await settingsApi.ai.reader.check()).data)
    } catch (err) {
      setMessage({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Could not check OpenRouter.',
      })
    } finally {
      setBusy(null)
    }
  }

  const test = async () => {
    setBusy('test')
    setTestResult(null)
    try {
      const res = await settingsApi.ai.reader.test()
      setTestResult({ ok: res.success, text: res.message })
    } catch (err) {
      setTestResult({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Could not reach the server.',
      })
    } finally {
      setBusy(null)
    }
  }

  const pinMode = pinning || view.pinned !== null
  const idle = busy === null

  return (
    <SettingsCard
      icon={FileSearch}
      title="Tech pack reader (OpenRouter)"
      description="Reads a buyer's tech pack on a sample request and fills in what it finds. It has its own key, model and switch, apart from the assistant above. OpenRouter bills your own account."
    >
      <div className="space-y-4">
        {message && <Notice kind={message.kind}>{message.text}</Notice>}

        <div className="divide-border/70 divide-y">
          <Row label="API key">
            <div className="space-y-3">
              <div className="border-border bg-secondary/30 flex items-center gap-3 rounded-lg border p-3">
                {view.configured ? (
                  <CheckCircle2 size={18} className="shrink-0 text-emerald-400" />
                ) : (
                  <XCircle size={18} className="text-muted-foreground shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-foreground text-sm font-medium">
                    {view.configured ? 'A key is saved' : 'No key yet, so the reader cannot read'}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {view.source === 'none'
                      ? 'Paste one below and save it.'
                      : `${view.keyHint} · ${SOURCE[view.source]}`}
                  </p>
                </div>
                {view.source === 'settings' && (
                  <button
                    type="button"
                    className="btn-ghost text-muted-foreground text-xs hover:text-red-400"
                    onClick={() => void removeKey()}
                    disabled={!idle}
                  >
                    Remove
                  </button>
                )}
              </div>
              <form onSubmit={saveKey} className="flex gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  className="form-input flex-1 font-mono"
                  placeholder="sk-or-..."
                  aria-label={view.configured ? 'Replace the key' : 'API key'}
                  value={keyDraft}
                  onChange={(e) => setKeyDraft(e.target.value)}
                />
                <button
                  type="submit"
                  className="btn-secondary whitespace-nowrap"
                  disabled={!idle || !keyDraft.trim()}
                >
                  {busy === 'key' && <Loader2 size={15} className="animate-spin" />}
                  {view.configured ? 'Replace the key' : 'Save the key'}
                </button>
              </form>
              <p className="text-muted-foreground text-xs">
                <a
                  href="https://openrouter.ai/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1"
                >
                  Open OpenRouter to get a key <ExternalLink size={11} />
                </a>
                . A key saved here is used before the server&rsquo;s own.
              </p>
            </div>
          </Row>

          <Row label="Model">
            <div className="space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <label className="flex min-w-0 cursor-pointer items-start gap-2.5">
                  <input
                    type="radio"
                    name="reader-model"
                    className="mt-1"
                    checked={!pinMode}
                    disabled={!idle}
                    onChange={() => void chooseAuto()}
                  />
                  <span className="min-w-0 text-sm">
                    <span className="text-foreground font-medium">Auto</span>
                    {view.auto ? (
                      <>
                        : {view.auto.name} · {aTechPack(view.auto.perTechPackUsd)}
                        <span className="text-muted-foreground block text-xs">
                          checked {when(view.auto.checkedAt)}
                        </span>
                      </>
                    ) : (
                      <span className="text-muted-foreground block text-xs">
                        The best reading model OpenRouter lists, chosen on the first read or when
                        you press Check again.
                      </span>
                    )}
                  </span>
                </label>
                {view.pinned === null && (
                  <button
                    type="button"
                    className="btn-secondary whitespace-nowrap"
                    onClick={() => void checkAgain()}
                    disabled={!idle}
                  >
                    {busy === 'check' ? (
                      <Loader2 size={15} className="animate-spin" />
                    ) : (
                      <RefreshCw size={15} />
                    )}
                    Check again
                  </button>
                )}
              </div>

              <div className="flex items-start gap-2.5">
                <input
                  type="radio"
                  name="reader-model"
                  id="reader-pin"
                  className="mt-2.5"
                  checked={pinMode}
                  disabled={!idle}
                  onChange={() => setPinning(true)}
                />
                <label htmlFor="reader-pin" className="text-foreground pt-1.5 text-sm font-medium">
                  Pin
                </label>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <SmartSelect
                    id="reader-model"
                    className="form-input"
                    aria-label="Pinned model"
                    value={view.pinned ?? ''}
                    disabled={!idle || view.models.length === 0}
                    onChange={(e) => {
                      if (e.target.value) void save('model', { pinned: e.target.value })
                    }}
                  >
                    <option value="">Pick from the reading models</option>
                    {/* A pin that has left OpenRouter's list is still the saved choice, so it is still shown. */}
                    {view.pinned !== null && !view.models.some((m) => m.id === view.pinned) && (
                      <option value={view.pinned}>{view.pinned}</option>
                    )}
                    {view.models.map((m) => (
                      <option key={m.id} value={m.id} data-sub={m.id}>
                        {m.name} · {aTechPack(m.perTechPackUsd)}
                      </option>
                    ))}
                  </SmartSelect>
                  {view.models.length === 0 && (
                    <p className="text-muted-foreground text-xs">
                      The list of models could not be loaded from OpenRouter, so none can be pinned
                      now. Auto still works.
                    </p>
                  )}
                  {view.pinNote && <p className="text-xs text-amber-500">{view.pinNote}</p>}
                </div>
              </div>
            </div>
          </Row>

          <Row label="Credit">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p
                className={cn(
                  'text-sm',
                  testResult
                    ? testResult.ok
                      ? 'text-emerald-500'
                      : 'text-red-500'
                    : 'text-muted-foreground'
                )}
              >
                {testResult
                  ? testResult.text
                  : view.configured
                    ? 'Not checked yet. Press Test to see what is left on the key.'
                    : 'Save a key first, then test it.'}
              </p>
              <button
                type="button"
                className="btn-secondary whitespace-nowrap"
                onClick={() => void test()}
                disabled={!idle || !view.configured}
              >
                {busy === 'test' ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <Zap size={15} />
                )}
                Test
              </button>
            </div>
          </Row>

          <Row label="Switch">
            <ToggleRow
              label="Reader switched on"
              description="Turn off to stop reading tech packs without removing the key."
              checked={view.enabled}
              onChange={(on) => void save('switch', { enabled: on })}
              disabled={!idle}
            />
          </Row>
        </div>
      </div>
    </SettingsCard>
  )
}
