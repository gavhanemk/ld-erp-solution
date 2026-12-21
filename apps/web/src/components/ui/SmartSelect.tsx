'use client'

import {
  Children,
  forwardRef,
  isValidElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Check, ChevronDown, Plus, Search } from 'lucide-react'
import { focusNext, focusNextBox } from '@/lib/keys'

/**
 * A dropdown you can type into.
 *
 * Written as a drop-in for `<select>`: the same `value`, the same `onChange`
 * receiving `e.target.value`, the same `<option>` and `<optgroup>` children.
 * Every screen swapped `<select>` for this and kept its own logic untouched.
 *
 * What it adds over the browser's list:
 *   - a search box once there are more than a handful of choices, matching
 *     every word typed anywhere in an option ("crys wash" finds
 *     "SUP-JW-003 — Crystal Washing & Finishing");
 *   - arrow keys, Enter to pick, Escape to close (the dropdown only, never
 *     the form it sits in);
 *   - typing on a closed dropdown opens it with that letter already searched;
 *     in a short list without a search box, typing jumps to the choice that
 *     starts with those letters;
 *   - a choice made with Enter or Tab moves on to the next box (Shift+Tab to
 *     the one before), so a form fills without reaching for the mouse. A
 *     click leaves focus on the dropdown, as before.
 *
 * The list opens in a layer above everything, so a dropdown inside a table
 * that scrolls sideways, or at the bottom of a dialog, is never cut off.
 */

interface Opt {
  value: string
  label: string
  /** A second, smaller line under the option, searched as well: an item code's name. */
  sub: string | null
  disabled: boolean
  hidden: boolean
  group: string | null
}

/** Text of an option's children, which arrive as strings, numbers or arrays of both. */
function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children)
  return ''
}

/** Every option in the children, flattened, with the group it sits under. */
function readOptions(children: ReactNode, group: string | null = null, out: Opt[] = []): Opt[] {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return
    const props = child.props as {
      value?: string | number
      children?: ReactNode
      disabled?: boolean
      hidden?: boolean
      label?: string
      'data-sub'?: string
    }
    if (child.type === 'option') {
      const label = textOf(props.children)
      out.push({
        value: props.value === undefined ? label : String(props.value),
        label,
        sub: props['data-sub'] ? String(props['data-sub']) : null,
        disabled: Boolean(props.disabled),
        hidden: Boolean(props.hidden),
        group,
      })
    } else if (child.type === 'optgroup') {
      readOptions(props.children, props.label ?? null, out)
    } else if (props.children !== undefined) {
      // A fragment, or a wrapper around options.
      readOptions(props.children, group, out)
    }
  })
  return out
}

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')

/** Shows a search box above this many choices; fewer are quicker to just read. */
const SEARCH_FROM = 7

type SmartSelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange' | 'multiple' | 'size'> & {
  onChange?: (e: ChangeEvent<HTMLSelectElement>) => void
  /**
   * Offers "+ Add new …" at the top of the list, for adding the missing
   * choice without leaving the form. Given whatever was typed in the search,
   * so a name searched for and not found can be added as it is.
   */
  onCreate?: (typed: string) => void
  /** What a new one is called in that row: "supplier", "item". */
  createNoun?: string
  /**
   * The add line's own words, for a box that takes what was typed as it is
   * rather than adding to a master: "Use “Cotton slub”" (a line's fabric).
   */
  createText?: (typed: string) => string
}

export const SmartSelect = forwardRef<HTMLButtonElement, SmartSelectProps>(function SmartSelect(
  {
    value,
    defaultValue,
    onChange,
    children,
    className,
    disabled,
    id,
    name,
    title,
    style,
    autoFocus,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': ariaDescribedBy,
    'aria-invalid': ariaInvalid,
    onCreate,
    createNoun = 'one',
    createText,
  },
  ref
) {
  const options = useMemo(() => readOptions(children), [children])
  const [inner, setInner] = useState(String(defaultValue ?? ''))
  const current = value !== undefined && value !== null ? String(value) : inner

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  // Where focus goes once the list shuts: on to the next box (1), back (-1), or stay (0).
  /** How focus goes on once the list closes: Enter to the next box, Tab to the next field either way. */
  const advance = useRef<0 | 1 | -1 | 'enter'>(0)
  // Letters typed in a short list, to jump to the choice they start.
  const typed = useRef({ text: '', at: 0 })
  const jumpOnOpen = useRef<string | null>(null)

  const selected = options.find((o) => o.value === current)
  // The empty choice ("Select...", "All suppliers") reads as a hint, not a value.
  const placeholder = options.find((o) => o.value === '')
  const shown = selected ?? placeholder
  // A list that can add a new entry always has the box: the name is typed there (9 Dec 2026).
  const showSearch = !!onCreate || options.filter((o) => !o.hidden).length > SEARCH_FROM

  const visible = useMemo(() => {
    const words = fold(query).split(/\s+/).filter(Boolean)
    return options.filter((o) => {
      if (o.hidden) return false
      if (!words.length) return true
      const hay = fold(`${o.label} ${o.sub ?? ''} ${o.group ?? ''}`)
      return words.every((w) => hay.includes(w))
    })
  }, [options, query])

  // On opening, start at what is chosen now so Enter keeps it — or, opened by
  // typing a letter, at the first choice that starts with it.
  useEffect(() => {
    if (!open) return
    const letter = jumpOnOpen.current
    jumpOnOpen.current = null
    const jumped = letter ? visible.findIndex((o) => !o.disabled && fold(o.label).startsWith(letter)) : -1
    if (jumped >= 0) return setActive(jumped)
    // Searching: the first choice that starts with what was typed, then one
    // with a word that does ("k" is Kaj Button before Job Work), else the first.
    const typedWords = fold(query).split(/\s+/).filter(Boolean)
    if (typedWords.length) {
      const usable = (o: Opt) => !o.disabled && o.value !== ''
      const head = fold(query.trim())
      const starts = visible.findIndex((o) => usable(o) && fold(o.label).startsWith(head))
      const word = visible.findIndex((o) => usable(o) && fold(o.label).split(/[\s\-—·/(]+/).some((w) => w.startsWith(typedWords[0])))
      const any = visible.findIndex(usable)
      return setActive(starts >= 0 ? starts : word >= 0 ? word : Math.max(0, any))
    }
    const at = visible.findIndex((o) => o.value === current)
    setActive(at >= 0 ? at : Math.max(0, visible.findIndex((o) => !o.disabled)))
    // Only on open and when the list narrows, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query])

  // Keep the highlighted row in view as the arrows move it.
  useEffect(() => {
    if (!open) return
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  const choose = useCallback(
    (opt: Opt | undefined) => {
      if (!opt || opt.disabled) return
      setOpen(false)
      setQuery('')
      if (opt.value === current) return
      if (value === undefined) setInner(opt.value)
      if (onChange) {
        // Shaped like the change event a <select> sends, which is all the
        // screens read from it.
        const target = { value: opt.value, name: name ?? '', id: id ?? '' } as unknown as HTMLSelectElement
        onChange({
          target,
          currentTarget: target,
          type: 'change',
          preventDefault() {},
          stopPropagation() {},
          persist() {},
        } as unknown as ChangeEvent<HTMLSelectElement>)
      }
    },
    [current, value, onChange, name, id]
  )

  /** Typing in a list with no search box: to the next choice starting with what was typed. */
  const jump = (ch: string) => {
    const now = Date.now()
    const t = typed.current
    t.text = now - t.at < 800 ? t.text + fold(ch) : fold(ch)
    t.at = now
    // A second press of the same letter goes on to the next choice with it.
    const from = t.text.length === 1 ? active + 1 : active
    for (let n = 0; n < visible.length; n++) {
      const i = (from + n) % visible.length
      if (!visible[i].disabled && fold(visible[i].label).startsWith(t.text)) return setActive(i)
    }
    // Nothing starts with it: what the second line says — a fabric's design
    // number or colour ("1165") tells two fabrics of one name apart.
    for (let n = 0; n < visible.length; n++) {
      const i = (from + n) % visible.length
      if (!visible[i].disabled && fold(visible[i].sub ?? '').includes(t.text)) return setActive(i)
    }
  }

  const move = (step: number) => {
    if (!visible.length) return
    let i = active
    for (let n = 0; n < visible.length; n++) {
      i = (i + step + visible.length) % visible.length
      if (!visible[i].disabled) break
    }
    setActive(i)
  }

  // Escape closes the list and stops there, so the dialog around it stays open.
  const stopEscape = (e: KeyboardEvent) => {
    e.preventDefault()
    e.stopPropagation()
    e.nativeEvent.stopImmediatePropagation()
    setOpen(false)
    setQuery('')
  }

  const onListKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      setActive(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      setActive(visible.length - 1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      // Nothing matches what was typed: Enter adds it, if adding is offered.
      if (!visible.length && onCreate && query.trim()) create()
      else if (visible[active] && !visible[active].disabled) {
        advance.current = 'enter'
        choose(visible[active])
      }
    } else if (e.key === 'Escape') {
      stopEscape(e)
    } else if (e.key === 'Tab') {
      // Tab keeps the highlighted choice — what is chosen now, unless the
      // arrows or typing moved it — and goes on, as it would from a <select>.
      e.preventDefault()
      advance.current = e.shiftKey ? -1 : 1
      const opt = visible[active]
      if (opt && !opt.disabled) choose(opt)
      else {
        setOpen(false)
        setQuery('')
      }
    } else if (!showSearch && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      jump(e.key)
    }
  }

  // On the closed box: arrows, Space and Enter open it, and a letter opens it
  // already searching for that letter. Enter on a box already filled goes on
  // to the next box instead, as from any other box; to change it, type or ↓.
  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    // Alt, Ctrl or ⌘ with a key is a shortcut (Alt+↓ to the next line, Ctrl+S): not for the list.
    if (open || e.altKey || e.ctrlKey || e.metaKey) return
    // In a grid that moves like a spreadsheet (data-grid-arrows): ↑ ↓ go to the line above or below, and
    // Enter on a filled box down the column — the grid's own keys. Space, a letter, or Enter on an empty
    // box open the list.
    const sheet = e.currentTarget.closest('[data-grid-arrows]')
    if (sheet && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (e.key === 'Enter' && !e.shiftKey && current !== '' && sheet.getAttribute('data-grid-enter') !== 'next'))) return
    if (e.key === 'Enter' && !e.shiftKey && current !== '') {
      e.preventDefault()
      focusNextBox(e.currentTarget)
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      setOpen(true)
    } else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      if (showSearch) setQuery(e.key)
      else {
        // A short list: open it at the first choice with that letter.
        jumpOnOpen.current = fold(e.key)
        typed.current = { text: fold(e.key), at: Date.now() }
      }
      setOpen(true)
    }
  }

  const create = () => {
    const typed = query.trim()
    setOpen(false)
    setQuery('')
    onCreate?.(typed)
  }

  let lastGroup: string | null = null

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery('')
      }}
    >
      <Popover.Trigger asChild disabled={disabled}>
        <button
          ref={(el) => {
            triggerRef.current = el
            if (typeof ref === 'function') ref(el)
            else if (ref) ref.current = el
          }}
          type="button"
          id={id}
          name={name}
          title={title ?? shown?.label}
          style={style}
          autoFocus={autoFocus}
          disabled={disabled}
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          onKeyDown={onTriggerKey}
          className={`smart-select-trigger inline-flex items-center justify-between gap-1.5 text-left ${className ?? ''}`}
        >
          <span className={`min-w-0 flex-1 truncate ${selected && selected.value !== '' ? '' : 'text-muted-foreground'}`}>
            {shown?.label || 'Select...'}
          </span>
          <ChevronDown size={14} className="text-muted-foreground shrink-0" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            if (showSearch) searchRef.current?.focus()
            else listRef.current?.focus()
          }}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => {
            const dir = advance.current
            advance.current = 0
            const trigger = triggerRef.current
            if (!dir || !trigger) return
            // Chosen from the keyboard: back to the box, then on once the
            // screen has caught up with the choice (a box it enables, a box
            // it fills).
            e.preventDefault()
            trigger.focus()
            setTimeout(() => {
              if (document.activeElement !== trigger) return
              if (dir === 'enter') focusNextBox(trigger)
              else focusNext(trigger, dir)
            }, 30)
          }}
          className="border-border bg-card text-foreground z-[1000] flex max-h-[min(22rem,var(--radix-popover-content-available-height))] w-max max-w-[min(30rem,92vw)] min-w-[var(--radix-popover-trigger-width)] flex-col overflow-hidden rounded-xl border shadow-xl"
        >
          {showSearch && (
            <div className="border-border flex items-center gap-2 border-b px-2.5 py-2">
              <Search size={14} className="text-muted-foreground shrink-0" aria-hidden />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onListKey}
                placeholder="Type to search…"
                aria-label="Search the list"
                aria-activedescendant={visible[active] ? `${id ?? name ?? 'smart'}-opt-${active}` : undefined}
                className="text-foreground placeholder:text-muted-foreground w-full bg-transparent text-sm outline-none"
              />
            </div>
          )}
          {/* First in the list, under the search, so it is found straight away
            when the search turns up nothing. */}
          {onCreate && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={create}
              className="border-border text-primary hover:bg-primary/10 flex shrink-0 items-center gap-2 border-b px-3 py-2 text-left text-sm font-medium"
            >
              <Plus size={14} className="shrink-0" aria-hidden />
              <span className="min-w-0 truncate">
                {createText ? createText(query.trim()) : query.trim() ? `Add “${query.trim()}” as a new ${createNoun}` : `Add new ${createNoun}`}
              </span>
            </button>
          )}
          <div
            ref={listRef}
            role="listbox"
            tabIndex={-1}
            onKeyDown={showSearch ? undefined : onListKey}
            className="min-h-0 flex-1 overflow-y-auto py-1 outline-none"
          >
            {visible.length === 0 && (
              <p className="text-muted-foreground px-3 py-2.5 text-sm">No match for “{query}”</p>
            )}
            {visible.map((o, i) => {
              const header = o.group !== lastGroup && o.group ? o.group : null
              lastGroup = o.group
              const isActive = i === active
              const isChosen = o.value === current
              return (
                <div key={`${o.group ?? ''}|${o.value}|${i}`}>
                  {header && (
                    <p className="text-muted-foreground px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider">
                      {header}
                    </p>
                  )}
                  <div
                    id={`${id ?? name ?? 'smart'}-opt-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={isChosen}
                    aria-disabled={o.disabled}
                    onMouseEnter={() => !o.disabled && setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(o)}
                    className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm ${
                      o.group ? 'pl-5' : ''
                    } ${o.disabled ? 'cursor-not-allowed opacity-45' : ''} ${
                      isActive && !o.disabled ? 'bg-primary/15' : ''
                    } ${o.value === '' ? 'text-muted-foreground' : ''}`}
                  >
                    <span className="min-w-0 flex-1 whitespace-normal break-words">
                      {o.label || ' '}
                      {o.sub && <span className="text-muted-foreground block text-xs font-normal">{o.sub}</span>}
                    </span>
                    {isChosen && o.value !== '' && <Check size={14} className="text-primary shrink-0" aria-hidden />}
                  </div>
                </div>
              )
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
})
