# Sampling menu with tabs — Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sampling becomes a sidebar group with sections and a tab bar; Sample Requests gets its four tabs; each sample opens at its own address (`/sampling/requests/<number>?step=&round=`).

**Architecture:** A `samplingSections.ts` list (Inventory's pattern) drives the sidebar group, the command palette and a `sampling/layout.tsx` tab bar. The register is lifted out of `sampling/page.tsx` into a `SampleRegister` component rendered by four tab pages. The sample page becomes its own route that loads its data and hands `initialStep` / `initialRound` to the existing `SampleWorkspace`. The API's `GET /sampling/:id` also accepts a request number. No database change.

**Tech Stack:** Next.js app router (apps/web), Express + Prisma (apps/api), checks as `tools/check-*.cjs` loaded through `tools/register-ts.cjs` (no `@/` alias: use relative imports in files the checks load).

**Spec:** `docs/superpowers/specs/2026-12-11-sampling-menu-tabs-design.md` (Phase 1 only)

## Global Constraints

- Sampling stays behind `NEXT_PUBLIC_SAMPLING_ENABLED === 'true'` on the web; when off, the whole Sampling group is hidden and its pages say "Sampling is not switched on here."
- One access screen: key `sampling`, path `/sampling` (prefix-matched). New pages live under `/sampling/…`.
- Requests in the recycle bin never appear in any list (`deletedAt: null`).
- No database change. No prettier / prisma format on any file.
- Branch `feat/sample-page-layout`, worktree `C:\Users\Admin\Desktop\LD ERP Sampling Live`; nothing pushed.
- DB checks run on a local `lderp_sampling` only (scratch 55440 preferred so the owner's test register stays clean).
- Plain words on screen; Section / ActionMenu / FormFrame look as the rest of the ERP.

## Review Focus

1. A sample address for an unknown, binned or mistyped number shows the server's message and a way back, never a blank page or a spinner forever. (Task 4: API test + page error state.)
2. `&round=` naming a revision the request does not have opens the latest round rather than failing. (Task 4: `roundIdFor` test.)
3. Old links to `/sampling` (bookmarks, Purchase's SampleNeedsDialog) land on Sample Requests. (Task 3: redirect + link.)
4. On a sample's own page the section tab bar is not drawn above the sample's own steps bar (two tab rows stacked is the confusion this work removes). (Task 1: `isSamplePage` test; Task 2 layout.)
5. A number in the address is encoded, so an odd character cannot break the route. (Task 3: `sampleHref` test.)

---

### Task 1: Sampling sections list and lookups

**Files:**
- Create: `apps/web/src/components/layout/samplingSections.ts`
- Test: `tools/check-sampling-ui.cjs` (append checks)

**Interfaces:**
- Consumes: `onPage(pathname, href)` from `./inventorySections` (relative import).
- Produces:
  - `interface SamplingSection { label: string; tabs: Array<{ label: string; href: string }>; planned?: boolean }`
  - `SAMPLING_SECTIONS: SamplingSection[]`
  - `samplingSectionOf(pathname: string): SamplingSection | undefined`
  - `activeSamplingTab(pathname: string, section: SamplingSection): string | undefined` — the href of the tab the page is on: the **longest** tab href that `onPage` matches.
  - `isSamplePage(pathname: string): boolean` — true for `/sampling/requests/<anything>`, false for `/sampling/requests`.

Sections, in this order (hrefs verbatim from the spec):

| Section | planned | Tabs (label → href) |
|---|---|---|
| Dashboard | yes | Dashboard → `/sampling/dashboard` |
| Sample Requests | no | All → `/sampling/requests`; In Progress → `/sampling/in-progress`; With Buyer → `/sampling/with-buyer`; Approved → `/sampling/approved` |
| Materials | yes | Material Needs → `/sampling/materials`; Sample Store → `/sampling/sample-store`; Leftovers → `/sampling/leftovers` |
| Making & QC | yes | On the Floor → `/sampling/floor`; Job Work Challans → `/sampling/job-work`; QC Due → `/sampling/qc` |
| Buyer & Handover | yes | Cost Sheets → `/sampling/costs`; Delivery Challans → `/sampling/dispatches`; Buyer Decisions → `/sampling/decisions`; Handover → `/sampling/handover` |

- [ ] **Step 1: Write the failing checks** (append to `tools/check-sampling-ui.cjs`, its `check(label, fn)` style)

```js
const sections = require('../apps/web/src/components/layout/samplingSections.ts')
check('the sample requests section holds its four tabs', () => {
  const s = sections.samplingSectionOf('/sampling/requests')
  assert.equal(s.label, 'Sample Requests')
  assert.deepEqual(s.tabs.map((t) => t.label), ['All', 'In Progress', 'With Buyer', 'Approved'])
})
check('a sample page sits under All', () => {
  const p = '/sampling/requests/SMP-2627-0001'
  const s = sections.samplingSectionOf(p)
  assert.equal(s.label, 'Sample Requests')
  assert.equal(sections.activeSamplingTab(p, s), '/sampling/requests')
  assert.equal(sections.isSamplePage(p), true)
  assert.equal(sections.isSamplePage('/sampling/requests'), false)
})
check('a filtered tab is its own tab', () => {
  const s = sections.samplingSectionOf('/sampling/in-progress')
  assert.equal(sections.activeSamplingTab('/sampling/in-progress', s), '/sampling/in-progress')
})
check('sampling hrefs are unique and under /sampling/', () => {
  const all = sections.SAMPLING_SECTIONS.flatMap((s) => s.tabs.map((t) => t.href))
  assert.equal(new Set(all).size, all.length)
  assert.ok(all.every((h) => h.startsWith('/sampling/')))
  assert.equal(sections.samplingSectionOf('/samplingx'), undefined)
})
```

- [ ] **Step 2: Run, expect failure** — `node tools/check-sampling-ui.cjs` → FAIL: cannot find module `samplingSections.ts`.
- [ ] **Step 3: Implement `samplingSections.ts`** with the table above and the three functions.
- [ ] **Step 4: Run, expect pass** — `node tools/check-sampling-ui.cjs` → "109 Sampling UI workflow checks passed."
- [ ] **Step 5: Commit** — `git add apps/web/src/components/layout/samplingSections.ts tools/check-sampling-ui.cjs && git commit -m "Sampling: sections and tabs list"`

---

### Task 2: Sidebar group, tab bar, command palette

**Files:**
- Modify: `apps/web/src/components/layout/Sidebar.tsx` (Sampling entry at ~164; flag filter at ~253)
- Create: `apps/web/src/app/(dashboard)/sampling/layout.tsx`
- Modify: `apps/web/src/components/keyboard/CommandPalette.tsx` (`screens()`, ~119-128)

**Interfaces:**
- Consumes: Task 1's `SAMPLING_SECTIONS`, `samplingSectionOf`, `activeSamplingTab`, `isSamplePage`.
- Produces: the layout renders the flag-off message, so pages under `/sampling` no longer check the flag themselves.

- [ ] **Step 1: Sidebar** — Sampling becomes `{ label: 'Sampling', icon: Layers, children: SAMPLING_SECTIONS.map((s) => ({ label: s.label, href: s.tabs[0].href, also: s.tabs.slice(1).map((t) => t.href), planned: s.planned })) }`. The flag filter matches `i.label !== 'Sampling'` instead of `i.href !== '/sampling'`.
- [ ] **Step 2: Layout** — `SamplingLayout({ children })`: when `process.env.NEXT_PUBLIC_SAMPLING_ENABLED !== 'true'` render `<div className="glass-card p-5">Sampling is not switched on here.</div>`; otherwise draw Inventory's tab `<nav>` (same classes, `aria-label={section.label}`) for `samplingSectionOf(pathname)` when it has more than one tab and `!isSamplePage(pathname)`, the active tab from `activeSamplingTab`, then `children`.
- [ ] **Step 3: Palette** — skip `item.label === 'Sampling'` children in the navItems loop, and add `Sampling › <tab label>` for every tab of every non-planned section.
- [ ] **Step 4: Verify** — `cd apps/web && node ../../node_modules/typescript/bin/tsc --noEmit` → exit 0. On localhost:3302 the sidebar shows Sampling ▸ Dashboard (soon) · Sample Requests · Materials (soon) · Making & QC (soon) · Buyer & Handover (soon).
- [ ] **Step 5: Commit** — `git commit -m "Sampling: menu group and section tabs"`

---

### Task 3: Sample Requests as four tabs

**Files:**
- Create: `apps/web/src/components/sampling/SampleRegister.tsx` (the register, lifted from `app/(dashboard)/sampling/page.tsx`)
- Modify: `apps/web/src/app/(dashboard)/sampling/page.tsx` → server redirect
- Create: `apps/web/src/app/(dashboard)/sampling/requests/page.tsx`, `…/in-progress/page.tsx`, `…/with-buyer/page.tsx`, `…/approved/page.tsx`
- Modify: `apps/web/src/components/sampling/samplingFlow.ts` (add `sampleHref`)
- Modify: `apps/web/src/components/purchase/SampleNeedsDialog.tsx:447` (`/sampling` → `/sampling/requests`)
- Modify: `apps/api/src/routes/sampling.routes.ts` (`GET /` query: `cancelled`)
- Create: `tools/check-sample-lists.cjs` (same harness as `tools/check-sample-bin.cjs`; later phases extend it)
- Test: `tools/check-sampling-ui.cjs`, `tools/check-sample-lists.cjs`

**Interfaces:**
- Produces:
  - `SampleRegister({ view }: { view: RegisterView })`, `type RegisterView = 'Requests' | 'Sampling floor' | 'Reviews' | 'Handover'` (the API's existing view names). Tab → view: All → `Requests`, In Progress → `Sampling floor`, With Buyer → `Reviews`, Approved → `Handover`.
  - `sampleHref(number: string, opts?: { step?: SampleSection; round?: number }): string` in `samplingFlow.ts`.
  - API `GET /sampling?cancelled=hide` leaves out cancelled requests; without it, as today.

- [ ] **Step 1: Write the failing checks**

`tools/check-sampling-ui.cjs`:
```js
check('a sample has its own address, step and round optional', () => {
  assert.equal(flow.sampleHref('SMP-2627-0001'), '/sampling/requests/SMP-2627-0001')
  assert.equal(flow.sampleHref('SMP-2627-0001', { step: 'Buyer review' }), '/sampling/requests/SMP-2627-0001?step=Buyer+review')
  assert.equal(flow.sampleHref('SMP-2627-0001', { step: 'Making', round: 2 }), '/sampling/requests/SMP-2627-0001?step=Making&round=2')
  assert.equal(flow.sampleHref('A/B 1'), '/sampling/requests/A%2FB%201')
})
```

`tools/check-sample-lists.cjs` (creates two requests through `POST /sampling`, cancels one through `CANCEL`, bins a third through `DELETE`):
```js
check('All shows cancelled requests unless asked to hide them', () => {
  assert.ok(all.some((r) => r.id === cancelled.id))
  assert.ok(!hidden.some((r) => r.id === cancelled.id))
  assert.ok(hidden.some((r) => r.id === live.id))
})
check('a binned request is in no list', () => {
  assert.ok(![...all, ...hidden].some((r) => r.id === binned.id))
})
```
- [ ] **Step 2: Run, expect failure** — `node tools/check-sampling-ui.cjs` → FAIL `flow.sampleHref is not a function`; `DATABASE_URL=…55440… node tools/check-sample-lists.cjs` → FAIL on the hide check.
- [ ] **Step 3: Implement `sampleHref`** with `encodeURIComponent` on the number and `URLSearchParams` for `step` then `round`.
- [ ] **Step 4: Implement `cancelled`** on `GET /sampling`: `z.enum(['hide']).optional()`; when `hide`, add `cancelledAt: null` to `where`.
- [ ] **Step 5: Lift the register into `SampleRegister`.** Keep its search, CSV export, Actions menu, edit/cancel/delete windows and New sample request. Drop the four view cards and the flow strip (the tabs replace them). Title "Sample Requests". "Open sample" becomes a `Link` to `sampleHref(r.number)`; a new request opens with `router.push(sampleHref(r.number))`. On `view === 'Requests'` only, a "Show cancelled" switch (on by default) sends `cancelled=hide` when off. It loads the lookups itself for the create and edit windows.
- [ ] **Step 6: Tab pages** each render `<SampleRegister view="…" />`; `sampling/page.tsx` becomes a server component calling `redirect('/sampling/requests')`. SampleNeedsDialog's link goes to `/sampling/requests`.
- [ ] **Step 7: Run checks, expect pass** — both commands above pass; web and api `tsc --noEmit` exit 0.
- [ ] **Step 8: Commit** — `git commit -m "Sampling: Sample Requests as four tabs"`

---

### Task 4: The sample at its own address

**Files:**
- Modify: `apps/api/src/services/sampling.service.ts` (add `sampleIdOf`)
- Modify: `apps/api/src/routes/sampling.routes.ts` (`GET /:id`)
- Modify: `apps/web/src/components/sampling/samplingFlow.ts` (add `parseStep`, `roundIdFor`)
- Modify: `apps/web/src/components/sampling/SampleWorkspace.tsx` (props `initialStep`, `initialRound`; initial `selected` and `tab`)
- Create: `apps/web/src/app/(dashboard)/sampling/requests/[ref]/page.tsx`
- Test: `tools/check-sample-lists.cjs`, `tools/check-sampling-ui.cjs`

**Interfaces:**
- Consumes: Task 3's `sampleHref`.
- Produces:
  - `sampleIdOf(tx: Tx, ref: string): Promise<string>` — the id of the request whose id **or** number is `ref`; `AppError('Sample request not found', 404, 'NOT_FOUND')` when none. `GET /:id` passes its result to `sampleDetail` (which already refuses a binned one with `SAMPLE_BINNED`). Other routes keep taking ids.
  - `parseStep(raw: string | null | undefined): SampleSection | null` — a key of `SAMPLE_SECTIONS` or `'History'`, else null.
  - `roundIdFor(request: Pick<SampleRequest, 'rounds'>, revision: number | null | undefined): string` — the round with that revision, else `rounds[0].id` (the latest).
  - `SampleWorkspace` new optional props: `initialStep?: SampleSection | null`, `initialRound?: number | null`.

- [ ] **Step 1: Write the failing checks**

`tools/check-sample-lists.cjs`:
```js
check('a sample opens by its number as well as its id', () => {
  assert.equal(byNumber.status, 200)
  assert.equal(byNumber.body.data.id, live.id)
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.code, 'NOT_FOUND')
  assert.equal(binnedByNumber.status, 404)
  assert.equal(binnedByNumber.body.code, 'SAMPLE_BINNED')
})
```
`tools/check-sampling-ui.cjs`:
```js
check('the step in an address is one the sample page has', () => {
  assert.equal(flow.parseStep('Materials'), 'Materials')
  assert.equal(flow.parseStep('Buyer review'), 'Buyer review')
  assert.equal(flow.parseStep('History'), 'History')
  assert.equal(flow.parseStep('nope'), null)
  assert.equal(flow.parseStep(null), null)
})
check('a round in an address opens that round, else the latest', () => {
  const request = { rounds: [{ id: 'r2', revision: 2 }, { id: 'r1', revision: 1 }] }
  assert.equal(flow.roundIdFor(request, 1), 'r1')
  assert.equal(flow.roundIdFor(request, 9), 'r2')
  assert.equal(flow.roundIdFor(request, null), 'r2')
})
```
- [ ] **Step 2: Run, expect failure** — both check files fail on the new checks.
- [ ] **Step 3: Implement `sampleIdOf`** (one `findFirst` on `OR: [{ id: ref }, { number: ref }]`, `select: { id: true }`) and use it in `GET /:id`.
- [ ] **Step 4: Implement `parseStep` and `roundIdFor`** in `samplingFlow.ts`.
- [ ] **Step 5: `SampleWorkspace`** — `selected` starts at `roundIdFor(initial, initialRound)`; `tab` starts at `initialStep ?? sampleFlow(initial).section`. Nothing else in the file changes.
- [ ] **Step 6: Sample page** `sampling/requests/[ref]/page.tsx` (client): reads `ref`, `step`, `round` from the address; loads `GET /sampling/<encoded ref>` and `GET /sampling/lookups`; renders `SampleWorkspace` with `initialStep={parseStep(step)}`, `initialRound={Number(round) || null}`, `back` = `router.back()` when there is history, else `router.push('/sampling/requests')`, and `onItemsFound` merging into its own lookups (`mergeItems`). While loading: "Loading SMP-…"; on error: the server's message in `warn-text` and a link "Back to Sample Requests".
- [ ] **Step 7: Run checks, expect pass** — check files pass; web and api `tsc --noEmit` exit 0.
- [ ] **Step 8: Commit** — `git commit -m "Sampling: each sample at its own address"`

---

### Task 5: Whole-phase verification and hand-over

- [ ] **Step 1:** Restart the test copy (API reads new code): stop the node on 5102 (command line under `LD ERP Sampling Live`), relaunch `.local-sampling/start-test-copy.ps1` through WMI.
- [ ] **Step 2:** Full suite on scratch DB 55440 (initdb + `prisma db execute "CREATE DATABASE lderp_sampling"`, `migrate deploy`, `tools/sampling-fixtures.cjs`): every `tools/check-sampl*.cjs`, `check-local-storage`, `check-storage-settings`, `check-sample-bin`, `check-sample-lists` pass; stop the scratch server after.
- [ ] **Step 3:** Screenshots on localhost:3302, light, dark and 390px: the sidebar group, Sample Requests on each tab, a sample opened from a row, `/sampling/requests/SMP-9999-9999` (not found), `/sampling` (redirects).
- [ ] **Step 4:** Update `docs/10-sampling-handover.md` (screens and addresses) and the sampling memory file; commit.
- [ ] **Step 5:** Show the owner; wait for OK before Phase 2 (Materials).
