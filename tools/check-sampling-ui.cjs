// Workflow presentation checks; no database, server or browser access.
require('./register-ts.cjs')
const assert = require('node:assert/strict')
const {
  sampleFlow,
  makingBlocker,
  SAMPLE_SECTIONS,
  STYLE_FIXED_TEXT,
  styleRules,
  withRequestStyle,
  addColours,
  fileScope,
  filesFullText,
  draftLoss,
  eventLabel,
  eventNote,
  styleChanges,
} = require('../apps/web/src/components/sampling/samplingFlow.ts')
const flow = require('../apps/web/src/components/sampling/samplingFlow.ts')
let passed = 0
const check = (name, fn) => {
  fn()
  passed++
  console.log('PASS ' + name)
}
// A route of named processes, as the editor saves it: cutting, stitching, finishing, then others.
const routeOf = (...names) =>
  names.map((name, i) => ({
    operationId: `op-${i}`,
    name,
    kind: ['CUTTING', 'STITCHING', 'FINISHING'][i] ?? 'OTHER',
    departmentId: 'dept',
    execution: 'IN_HOUSE',
    contractorId: null,
    vendorId: null,
    instructions: '',
  }))
// A purchase order line buying for a sample line (phase 3), as the request detail sends it.
const orderLine = (over = {}) => ({
  id: 'pol-1',
  poId: 'po-1',
  poNumber: 'PO/26-27/0007',
  status: 'SENT',
  supplierName: 'Example Fabric Mill',
  poDate: '2026-11-17',
  deliveryDate: '2026-11-20',
  qty: 5,
  receivedQty: 0,
  shortClosed: false,
  cancelled: false,
  ...over,
})
// A saved specification in today's shape (spec v2).
const specOf = (over = {}) => ({
  milestone: 'Proto',
  styleId: '',
  construction: '',
  techPackRef: '',
  patternRef: '',
  colours: [],
  measurements: [],
  route: routeOf('Cutting', 'Stitching', 'Finishing'),
  materials: [],
  notes: '',
  ...over,
})
const round = {
  id: 'round-1',
  revision: 1,
  state: 'DRAFT',
  // One colour in one size: two pieces, one cell.
  specification: specOf({ colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] }] }),
  stages: [],
  materials: [],
  qc: null,
  handover: null,
}
// The request has its style here; a request without one is checked further down.
const request = { styleId: 'style-1', rounds: [round], cancelledAt: null, cancelReason: null }
check('draft opens technical preparation', () =>
  assert.equal(sampleFlow(request).section, 'Technical')
)
round.state = 'RELEASED'
round.stages = round.specification.route.map((s, i) => ({
  id: String(i),
  sequence: i + 1,
  name: s.name,
  execution: 'IN_HOUSE',
  departmentId: `dept-${i}`,
  wholeStep: false,
  completedAt: null,
  doneQty: null,
  rejectedQty: null,
}))
round.works = []
round.transfers = []
round.jobWorks = []
round.materials = [
  { plannedQty: '5', issuedQty: '0', usedQty: '0', wasteQty: '0', returnedQty: '0' },
]
check('released sample opens material preparation before making', () => {
  assert.equal(sampleFlow(request).section, 'Materials')
  assert.equal(makingBlocker(round), 'Issue the materials, or mark what is not needed, before making starts.')
})
round.materials[0].issuedQty = '5'
check('issued material unlocks the first making step', () => {
  assert.equal(makingBlocker(round), '')
  assert.equal(sampleFlow(request).title, 'Record work at Cutting')
  assert.equal(sampleFlow(request).description, 'Cutting: 2 pieces here to work on.')
})
round.materials[0].returnedQty = '5'
check('returned material cannot leave cutting available', () =>
  assert.equal(sampleFlow(request).section, 'Materials')
)
// Cut, handed on to stitching (another department) and not counted in yet.
round.materials[0].returnedQty = '1'
round.works = [
  { id: 'w1', stageId: '0', cells: [{ colour: 'White', sizeId: 'm', done: 2, rejected: 0 }] },
]
round.transfers = [
  {
    id: 't1',
    fromStageId: '0',
    toStageId: '1',
    cells: [{ colour: 'White', sizeId: 'm', qty: 2 }],
    receivedCells: null,
  },
]
round.stages[0].completedAt = '2026-11-14'
round.stages[0].doneQty = 2
check('surplus return after cutting does not block stitching', () => {
  assert.equal(makingBlocker(round), '')
  // Step done counts them in as it records the work, so the Next bar names what that button does (24 Dec 2026).
  assert.equal(sampleFlow(request).title, 'Record work at Stitching')
  assert.equal(sampleFlow(request).description, 'Stitching: 2 pieces sent from Cutting to count in.')
})
round.transfers[0].receivedCells = [{ colour: 'White', sizeId: 'm', qty: 2 }]
check('pieces counted in are worked at the step', () =>
  assert.equal(sampleFlow(request).title, 'Record work at Stitching')
)
// Each step's figures say done, but stitching's records still have two pieces to work.
round.stages.slice(1).forEach((s) => {
  s.completedAt = '2026-11-14'
  s.doneQty = 2
  s.rejectedQty = 0
})
check('completion is read from the records, not from a step’s figures alone', () =>
  assert.equal(sampleFlow(request).section, 'Making')
)
round.works.push({
  id: 'w2',
  stageId: '1',
  cells: [{ colour: 'White', sizeId: 'm', done: 2, rejected: 0 }],
})
round.transfers.push({
  id: 't2',
  fromStageId: '1',
  toStageId: '2',
  cells: [{ colour: 'White', sizeId: 'm', qty: 2 }],
  receivedCells: [{ colour: 'White', sizeId: 'm', qty: 2 }],
})
round.works.push({
  id: 'w3',
  stageId: '2',
  cells: [{ colour: 'White', sizeId: 'm', done: 2, rejected: 0 }],
})
check('QC opens only after the making route is complete', () =>
  assert.equal(sampleFlow(request).section, 'Quality')
)
round.qc = { passed: false }
check('failed QC requests correction instead of buyer submission', () =>
  assert.match(sampleFlow(request).title, /QC findings/)
)
round.qc = { passed: true }
round.state = 'QC_PASSED'
check('passed QC guides sending samples to the buyer', () =>
  assert.equal(sampleFlow(request).title, 'Send the samples to the buyer')
)
{
  // Every material accounted for: the costs can be final before the samples go.
  const m0 = round.materials[0]
  const saved = m0.usedQty
  m0.usedQty = String(+m0.issuedQty - +m0.returnedQty - +m0.wasteQty)
  check('after QC the challan comes first, with its courier charge', () => {
    const f = sampleFlow(request)
    assert.deepEqual([f.section, f.title], ['Buyer review', 'Send the samples to the buyer'])
    assert.doesNotMatch(f.description, /finalise/i)
  })
  round.state = 'SUBMITTED'
  check('once the challan is made, the next step suggests finalising the costs before they leave', () => {
    const f = sampleFlow(request)
    assert.equal(f.section, 'Buyer review')
    assert.match(f.description, /finalise the costs/i)
    assert.match(f.description, /final, not provisional/)
    request.costFinalisedAt = '2026-12-01'
    assert.doesNotMatch(sampleFlow(request).description, /finalise the costs/i)
    request.costFinalisedAt = null
  })
  round.state = 'CHANGES_REQUIRED'
  check('a new round after finalised costs says to reopen them first', () => {
    request.costFinalisedAt = '2026-12-01'
    assert.match(sampleFlow(request).description, /Reopen the costs/)
    request.costFinalisedAt = null
    assert.doesNotMatch(sampleFlow(request).description, /Reopen the costs/)
  })
  round.state = 'QC_PASSED'
  m0.usedQty = saved
}
round.state = 'SUBMITTED'
check('pending buyer review has a waiting status', () =>
  assert.equal(sampleFlow(request).steps.find((s) => s.key === 'Buyer review').status, 'Waiting')
)
round.state = 'CHANGES_REQUIRED'
check('buyer changes guide a new round', () => assert.match(sampleFlow(request).title, /new round/))
round.state = 'APPROVED'
round.materials[0].usedQty = '4'
const earlier = {
  ...round,
  id: 'earlier',
  revision: 0,
  materials: [{ ...round.materials[0], usedQty: '0' }],
}
request.rounds.push(earlier)
check('handover guidance identifies unreconciled earlier rounds', () => {
  const flow = sampleFlow(request)
  assert.equal(flow.section, 'Materials')
  assert.equal(flow.targetRoundId, earlier.id)
})
earlier.materials[0].usedQty = '4'
check('reconciled approval asks for the costs to be finalised, then the handover', () => {
  assert.equal(sampleFlow(request).section, 'Costing')
  assert.equal(sampleFlow(request).title, 'Finalise what the sample cost')
  request.costFinalisedAt = '2026-11-21'
  assert.equal(sampleFlow(request).section, 'Handover')
  assert.equal(sampleFlow(request).steps.find((s) => s.key === 'Costing').status, 'Complete')
})
round.handover = { acceptedAt: null }
check('prepared handover waits for production acceptance', () =>
  assert.match(sampleFlow(request).title, /Awaiting production/)
)
round.handover.acceptedAt = '2026-11-14'
check('accepted handover marks all stages complete', () =>
  assert.ok(sampleFlow(request).steps.every((s) => s.status === 'Complete'))
)
request.cancelledAt = '2026-11-14'
request.cancelReason = 'Buyer withdrew request'
check('cancelled request has no current action stage', () => {
  const flow = sampleFlow(request)
  assert.equal(flow.section, 'History')
  assert.ok(flow.steps.every((s) => ['Complete', 'Closed'].includes(s.status)))
})
request.cancelledAt = null
round.state = 'RELEASED'
round.handover = null
round.qc = null
// Every piece rejected at the last step.
round.works.at(-1).cells = [{ colour: 'White', sizeId: 'm', done: 0, rejected: 2 }]
check('with every piece rejected, QC records that nothing finished', () => {
  assert.equal(sampleFlow(request).title, 'Nothing finished to inspect')
  assert.equal(sampleFlow(request).section, 'Quality')
})

// ── Request & tech pack (phase 1) ──────────────────────────────────────────
const draft = (styleId = '', colour = '') => ({
  id: 'draft',
  revision: 1,
  state: 'DRAFT',
  specification: specOf({
    styleId,
    colours: colour ? [{ colour, sizes: [] }] : [],
    route: routeOf('Cutting', 'Stitching'),
  }),
  stages: [],
  materials: [],
  qc: null,
  handover: null,
})
check('the first section is named Request & tech pack', () =>
  assert.equal(SAMPLE_SECTIONS[0].title, 'Request & tech pack')
)
check('a new request without a style opens Request & tech pack', () => {
  const flow = sampleFlow({ styleId: null, rounds: [draft()], cancelledAt: null })
  assert.equal(flow.section, 'Brief')
  assert.match(flow.title, /tech pack/)
  assert.equal(flow.steps.find((s) => s.key === 'Brief').status, 'Current')
  assert.equal(flow.steps.find((s) => s.key === 'Technical').status, 'Upcoming')
})
check('a draft whose request has its style goes on to the specification', () => {
  const flow = sampleFlow({ styleId: 'dev', rounds: [draft('dev')], cancelledAt: null })
  assert.equal(flow.section, 'Technical')
  assert.equal(flow.steps.find((s) => s.key === 'Brief').status, 'Complete')
})
check('a released legacy request without a style is not sent back to the brief', () => {
  const released = {
    ...draft('old'),
    state: 'RELEASED',
    specification: specOf({ styleId: 'old', colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 1 }] }] }),
    stages: [{ id: 's1', sequence: 1, name: 'Cutting', completedAt: null }],
  }
  released.materials = [{ plannedQty: '1', issuedQty: '0', returnedQty: '0' }]
  assert.equal(
    sampleFlow({ styleId: null, rounds: [released], cancelledAt: null }).section,
    'Materials'
  )
})
const devStyle = {
  id: 'dev',
  code: 'EX-SH-2701',
  name: 'Poplin shirt',
  stage: 'DEVELOPMENT',
  brandId: 'brand',
  category: 'Shirt',
  season: 'SS-27',
  sizeGroupId: 'run-a',
  colors: ['White', 'Navy'],
  isActive: true,
}
check('an open request may make, change and edit its development style', () => {
  const rules = styleRules({ style: devStyle, rounds: [draft('dev', 'White')], cancelledAt: null })
  assert.deepEqual(
    [rules.fixed, rules.editBlocked, rules.sizeRunFixed, rules.sampledColours],
    ['', '', '', []]
  )
})
check('a production style is changed in the Styles master, not from sampling', () =>
  assert.match(
    styleRules({
      style: { ...devStyle, stage: 'PRODUCTION' },
      rounds: [draft()],
      cancelledAt: null,
    }).editBlocked,
    /Masters → Styles/
  )
)
check('a released round fixes the style, its size run and the colour it was made in', () => {
  const made = { ...draft('dev', 'navy'), id: 'made', state: 'RELEASED' }
  const rules = styleRules({ style: devStyle, rounds: [draft('dev'), made], cancelledAt: null })
  assert.equal(rules.fixed, STYLE_FIXED_TEXT)
  assert.equal(rules.editBlocked, '')
  assert.match(rules.sizeRunFixed, /EX-SH-2701/)
  assert.deepEqual(rules.sampledColours, ['navy'])
})
check('a cancelled or handed-over request offers no style action', () => {
  const cancelled = styleRules({ style: devStyle, rounds: [draft()], cancelledAt: '2026-11-16' })
  assert.match(cancelled.fixed, /cancelled/)
  assert.match(cancelled.editBlocked, /cancelled/)
  const handed = styleRules({
    style: devStyle,
    rounds: [{ ...draft('dev'), state: 'APPROVED', handover: {} }],
    cancelledAt: null,
  })
  assert.match(handed.fixed, /handover/)
  assert.match(handed.editBlocked, /handover/)
})
check('lookups carry the request’s style as it is now', () => {
  const lookups = { styles: [{ ...devStyle, colors: ['White'] }], sizes: [] }
  assert.deepEqual(withRequestStyle(lookups, devStyle).styles[0].colors, ['White', 'Navy'])
  assert.equal(withRequestStyle({ styles: [], sizes: [] }, devStyle).styles[0].code, 'EX-SH-2701')
  assert.equal(withRequestStyle(lookups, null), lookups)
})
check('colours are added once each, however they are capitalised', () => {
  assert.deepEqual(addColours(['White'], ' Navy, Sky Blue ,').colours, [
    'White',
    'Navy',
    'Sky Blue',
  ])
  const twice = addColours(['White'], 'white')
  assert.deepEqual(twice.colours, ['White'])
  assert.match(twice.problem, /already listed/)
  const full = Array.from({ length: 30 }, (_, i) => `C${i}`)
  assert.match(addColours(full, 'One more').problem, /30 colours/)
})
check('a file is named by what it was filed against', () => {
  const rounds = [{ id: 'r2', revision: 2 }]
  assert.equal(fileScope({ roundId: null }, rounds), 'Whole request')
  assert.equal(fileScope({ roundId: 'r2' }, rounds), 'Round 2')
})
check('history reads file and style actions in words', () => {
  assert.equal(eventLabel('CREATE_STYLE'), 'Development style created')
  const at = (action, data) => ({ id: '1', action, createdAt: '', detail: { data } })
  const rounds = [{ id: 'r1', revision: 1 }]
  // One plain Files box (12 Dec 2026): a file is named, and a round only when it was filed against one.
  assert.equal(eventNote(at('ATTACH', { fileName: 'pack.pdf', kind: 'TECH_PACK', roundId: null }), rounds), 'pack.pdf')
  assert.equal(eventNote(at('ATTACH', { fileName: 'fit.pdf', kind: 'PHOTO', roundId: 'r1' }), rounds), 'fit.pdf · Round 1')
  assert.equal(eventNote(at('DETACH', { fileName: 'fit.pdf', kind: 'PHOTO', reason: 'Wrong file' }), rounds), 'fit.pdf · Reason: Wrong file')
  // A tech pack version (15 Dec 2026).
  assert.equal(eventLabel('MAKE_TECH_PACK'), 'Tech pack made')
  assert.equal(eventNote(at('MAKE_TECH_PACK', { version: 2, fileName: 'Tech pack SMP-1 R1 v2 15-Dec-2026.pdf', roundId: 'r1' }), rounds), 'v2 · Tech pack SMP-1 R1 v2 15-Dec-2026.pdf')
  assert.equal(
    eventNote(at('LINK_STYLE', { before: null, after: { code: 'EX-SH-2701' } }), rounds),
    'No style → EX-SH-2701'
  )
  assert.deepEqual(
    styleChanges(
      { name: 'A', colors: ['White'], sizeGroupId: 'run-a' },
      { name: 'A', colors: ['White', 'Navy'], sizeGroupId: 'run-b' },
      (id) => id.toUpperCase()
    ),
    ['Size run: RUN-A → RUN-B', 'Colours: White → White, Navy']
  )
})

// ── Phase 1 review fixes ────────────────────────────────────────────────────
check('a request released before it named its style is offered that style back', () => {
  const made = { ...draft('old', 'White'), id: 'made', revision: 1, state: 'CHANGES_REQUIRED' }
  const next = { ...draft('old', 'White'), id: 'next', revision: 2 }
  const legacy = { styleId: null, style: null, rounds: [next, made], cancelledAt: null }
  const rules = styleRules(legacy)
  assert.equal(rules.releasedStyleId, 'old')
  assert.equal(rules.fixed, STYLE_FIXED_TEXT)
  assert.equal(rules.closed, '')
  const flow = sampleFlow(legacy)
  assert.equal(flow.section, 'Brief')
  assert.match(flow.title, /Confirm the style/)
  // A request with its own style has nothing to be offered back.
  assert.equal(styleRules({ ...legacy, style: devStyle }).releasedStyleId, '')
})
check('an approved round of a style made in sampling is handed over like any other', () => {
  const approved = { ...draft('dev', 'White'), state: 'APPROVED' }
  // Costs finalised: what is left is the handover.
  const flow = sampleFlow({ styleId: 'dev', style: devStyle, rounds: [approved], cancelledAt: null, costFinalisedAt: '2026-11-21' })
  assert.equal(flow.section, 'Handover')
  assert.match(flow.title, /production package/)
  assert.match(flow.description, /BOM and routing for each approved colour/)
  // Prepared: production waits for Masters to approve the drafts.
  const waiting = sampleFlow({
    styleId: 'dev',
    style: devStyle,
    rounds: [{ ...approved, handover: { acceptedAt: null, boms: [{ colour: 'White', bomId: 'b', version: '1.0', made: true, lines: [] }] } }],
    cancelledAt: null,
    costFinalisedAt: '2026-11-21',
    handoverBoms: [{ colour: 'white', bomId: 'b', version: '1.0', made: true, status: 'DRAFT', approved: null }],
  })
  assert.equal(waiting.title, 'Waiting for Masters to approve the BOMs')
  assert.match(waiting.description, /Approve a BOM for White \(v1\.0\) in Masters/)
  const flows = require('../apps/web/src/components/sampling/samplingFlow.ts')
  // The draft removed in Masters: another BOM for the colour, no version to wait for.
  const removed = { request: { handoverBoms: [{ colour: 'White', bomId: 'b', version: '1.0', made: true, status: 'DELETED', approved: null }] } }
  const prepared = { handover: { acceptedAt: null, boms: [{ colour: 'White', bomId: 'b', version: '1.0', made: true, lines: [] }] } }
  assert.deepEqual(flows.handoverWaiting(removed.request, prepared).map(flows.waitingName), ['White'])
  // No word from Masters yet counts as waiting; an approved one does not.
  assert.deepEqual(flows.handoverWaiting({}, prepared).map(flows.waitingName), ['White (v1.0)'])
  assert.deepEqual(
    flows.handoverWaiting({ handoverBoms: [{ colour: 'White', status: 'APPROVED', approved: { id: 'b', version: '1.0', color: 'White' } }] }, prepared),
    []
  )
  const resample = sampleFlow({
    styleId: 'dev',
    style: { ...devStyle, stage: 'PRODUCTION' },
    rounds: [approved],
    cancelledAt: null,
    costFinalisedAt: '2026-11-21',
  })
  assert.match(resample.title, /production package/)
})
check('changing the style says first what the draft would lose', () => {
  const sizes = [
    { id: 'm', code: 'M', sizeGroupId: 'run-a' },
    { id: 'l', code: 'L', sizeGroupId: 'run-a' },
    { id: '40', code: '40', sizeGroupId: 'run-b' },
  ]
  const round = draft('dev')
  // Navy 1 M + 2 L, White 1 M (and L ticked), and a row whose colour is not picked yet.
  round.specification.colours = [
    {
      colour: 'Navy',
      sizes: [
        { sizeId: 'm', qty: 1 },
        { sizeId: 'l', qty: 2 },
      ],
    },
    {
      colour: 'White',
      sizes: [
        { sizeId: 'm', qty: 1 },
        { sizeId: 'l', qty: 0 },
      ],
    },
    { colour: '', sizes: [{ sizeId: '', qty: 0 }] },
  ]
  round.specification.measurements = [
    { name: 'Chest', sizeId: 'm' },
    { name: 'Chest', sizeId: 'l' },
    { name: 'Sleeve', sizeId: '' },
  ]
  // The rows decide once the round has any: one line for every colour, two Navy-only, one White.
  round.materials = [{ colour: null }, { colour: 'Navy' }, { colour: 'navy' }, { colour: 'White' }]
  round.specification.materials = [{ colour: 'White' }]
  const request = { rounds: [round] }
  assert.equal(draftLoss(request, { colors: ['navy', 'WHITE'], sizeGroupId: 'run-a' }, sizes), '')
  // A colour the style lacks goes with its pieces and its own lines; lines for every colour stay.
  assert.equal(
    draftLoss(request, { colors: ['White'], sizeGroupId: 'run-a' }, sizes),
    'Round 1’s draft will lose colour Navy (3 pieces); 2 material lines for Navy.'
  )
  // Another size run: the colours that stay lose their sizes, and the measurements on them.
  assert.equal(
    draftLoss(request, { colors: ['White', 'Navy'], sizeGroupId: 'run-b' }, sizes),
    'Round 1’s draft will lose sizes M and L; 2 measurements.'
  )
  // No style: every named colour goes, so do all their own lines.
  assert.equal(
    draftLoss(request, null, sizes),
    'Round 1’s draft will lose colours Navy and White (4 pieces); 2 measurements; 3 material lines for Navy and White.'
  )
  // Sizes without codes are counted instead.
  assert.equal(
    draftLoss(
      request,
      { colors: ['White', 'Navy'], sizeGroupId: 'run-b' },
      sizes.map(({ code, ...z }) => z)
    ),
    'Round 1’s draft will lose 2 sizes; 2 measurements.'
  )
  // A draft never saved since the rows came reads its own lines.
  const unsaved = { ...round, materials: [] }
  assert.equal(
    draftLoss({ rounds: [unsaved] }, { colors: ['Navy'], sizeGroupId: 'run-a' }, sizes),
    'Round 1’s draft will lose colour White (1 piece); 1 material line for White.'
  )
  assert.equal(draftLoss({ rounds: [{ ...round, state: 'RELEASED' }] }, null, sizes), '')
})
check('what a style change cleared is said in the history', () => {
  const at = (action, data) => ({ id: '1', action, createdAt: '', detail: { data } })
  const refit = [
    {
      revision: 2,
      coloursDropped: 1,
      sizesDropped: 2,
      measurementsDropped: 4,
      materialsDropped: 1,
    },
  ]
  assert.equal(
    flow.refitText(refit),
    'Round 2’s draft lost 1 colour, 2 size quantities, 4 measurements and 1 material line.'
  )
  // A refit that cleared nothing says nothing.
  assert.equal(
    flow.refitText([
      {
        revision: 1,
        coloursDropped: 0,
        sizesDropped: 0,
        measurementsDropped: 0,
        materialsDropped: 0,
      },
    ]),
    ''
  )
  assert.equal(flow.refitText(undefined), '')
  assert.equal(
    eventNote(at('LINK_STYLE', { before: { code: 'A' }, after: { code: 'B' }, refit }), []),
    'A → B · Round 2’s draft lost 1 colour, 2 size quantities, 4 measurements and 1 material line.'
  )
  assert.equal(
    eventNote(
      at('NEW_ROUND', { fromRevision: 1, reason: 'Buyer wants a longer body', materials: 3 }),
      []
    ),
    'From round 1 · 3 material lines carried over · Reason: Buyer wants a longer body'
  )
})
check('twenty files fit a request, any kind or round, said plainly when full (12 Dec 2026)', () => {
  assert.equal(require('@ld-erp/shared').SAMPLE_MAX_FILES, 20)
  const twenty = (removable) => Array.from({ length: 20 }, (_, i) => ({ kind: i % 2 ? 'PHOTO' : 'OTHER', roundId: i % 3 ? null : 'r2', removable }))
  assert.equal(filesFullText(twenty(true).slice(1)), '')
  assert.equal(filesFullText(twenty(false)), 'This request already has 20 files, kept as the record of what was made.')
  assert.equal(
    filesFullText([...twenty(false).slice(1), { kind: 'OTHER', roundId: null, removable: true }]),
    'This request already has 20 files. Remove one before adding another.'
  )
  // A request from before the limit may hold more: it is told how many, and how many to remove.
  const over = [...twenty(false), ...twenty(true).slice(0, 3)]
  assert.equal(filesFullText(over), 'This request already has 23 files (20 at most). Remove 4 before adding another.')
  assert.equal(
    filesFullText([...twenty(false), ...twenty(false).slice(0, 3)]),
    'This request already has 23 files (20 at most), kept as the record of what was made.'
  )
})

// ── Specification editor (phase 2): specRules ─────────────────────────────
const spec2 = require('../apps/web/src/components/sampling/specRules.ts')
const shared = require('@ld-erp/shared')
const run = ['s', 'm', 'l', 'xl']
const step = (operationId, name, kind, extra = {}) => ({
  operationId,
  name,
  kind,
  departmentId: `dept-${kind.toLowerCase()}`,
  execution: 'IN_HOUSE',
  contractorId: null,
  vendorId: null,
  instructions: '',
  ...extra,
})
const bom = (over) => ({
  component: '',
  itemId: '',
  colour: null,
  departmentId: null,
  qtyPerPiece: 0,
  wastagePct: 0,
  requiredQty: 0,
  requiredOverride: false,
  overrideReason: '',
  source: 'PURCHASE',
  estRate: null,
  remarks: '',
  ...over,
})
// Two colours: White 2 M + 1 L, Navy 1 M + 0 L. Four pieces, three cells.
const sample = () => ({
  milestone: 'Fit sample',
  styleId: 'dev',
  construction: 'Single-needle side seams',
  techPackRef: 'TP-27-01',
  patternRef: 'PAT v2',
  colours: [
    {
      colour: 'White',
      sizes: [
        { sizeId: 'm', qty: 2 },
        { sizeId: 'l', qty: 1 },
      ],
    },
    {
      colour: 'Navy',
      sizes: [
        { sizeId: 'm', qty: 1 },
        { sizeId: 'l', qty: 0 },
      ],
    },
  ],
  measurements: [
    { name: 'Chest', sizeId: 'm', target: 52, tolerance: 1, unit: 'cm' },
    { name: 'Chest', sizeId: 'l', target: 54, tolerance: 1, unit: 'cm' },
    { name: 'Length', sizeId: 'm', target: 74.5, tolerance: 1.5, unit: 'cm' },
  ],
  route: [
    step('op-cut', 'Cutting', 'CUTTING'),
    step('op-sti', 'Stitching', 'STITCHING'),
    step('op-emb', 'Embroidery', 'OTHER', { execution: 'OUTSOURCED', vendorId: 'sup-emb' }),
    step('op-qc', 'Checking', 'QC'),
  ],
  materials: [
    // 4 pieces × round4(1.25 × 1.04) = 4 × 1.3
    bom({
      id: 'row-1',
      component: 'Body',
      itemId: 'fab',
      departmentId: 'dept-cutting',
      qtyPerPiece: 1.25,
      wastagePct: 4,
      requiredQty: 5.2,
      estRate: 180,
    }),
    // Navy only: 1 piece × 7
    bom({
      id: 'row-2',
      component: 'Placket',
      itemId: 'btn',
      colour: 'Navy',
      qtyPerPiece: 7,
      requiredQty: 7,
    }),
    bom({
      id: 'row-3',
      component: 'Neck',
      itemId: 'lab',
      colour: 'White',
      qtyPerPiece: 1,
      requiredOverride: true,
      requiredQty: 10,
      overrideReason: 'Minimum order of labels',
      estRate: 2.5,
    }),
  ],
  notes: '',
  // The construction table and where the route came from (16 Dec 2026).
  constructionRows: [
    { area: 'Collar', seam: '301 lockstitch', spi: 12, finish: '', notes: '' },
    { area: 'Cuff', seam: '', spi: null, finish: '', notes: '' },
  ],
  routeFrom: 'routing-1',
  // The Masters BOMs it is made from (16 Dec 2026, part 2): none for typed lines.
  boms: [],
})
const ctxOf = (hasBuyer = true) => ({
  style: { colors: ['White', 'Navy', 'Sky'], sizeIds: run },
  sizes: run.map((id) => ({ id, code: id.toUpperCase() })),
  hasBuyer,
})
check('the editor keeps a saved round exactly as the server has it', () => {
  const s = sample()
  const draft = spec2.fromSpec(s, { runSizeIds: run })
  // Each construction row has a key on screen, and goes back without it.
  assert.ok(draft.constructionRows.every((r) => typeof r.key === 'string' && r.key))
  assert.equal(draft.routeFrom, 'routing-1')
  assert.deepEqual(draft.sizeIds, ['m', 'l'])
  assert.deepEqual(spec2.toSpec(draft), s)
  // Every line goes back with its own row id.
  assert.deepEqual(
    spec2.toSpec(draft).materials.map((m) => m.id),
    ['row-1', 'row-2', 'row-3']
  )
  // Opened and not touched is no change: the editor reads the saved round the same way.
  const saved = spec2.toSpec(spec2.fromSpec(s, { runSizeIds: run }))
  assert.deepEqual(spec2.changedTabs(spec2.toSpec(draft), saved), {
    style: false,
    measurements: false,
    materials: false,
    route: false,
  })
})
check('a round with no colours yet starts with the whole size run switched on', () => {
  const draft = spec2.fromSpec({ ...sample(), colours: [] }, { runSizeIds: run })
  assert.deepEqual(draft.sizeIds, run)
  assert.deepEqual(spec2.toSpec(draft).colours, [])
  // A save keeps the sizes switched on while there is still no colour.
  const kept = spec2.fromSpec(
    { ...sample(), colours: [] },
    { runSizeIds: run, previous: { ...draft, sizeIds: ['m'] } }
  )
  assert.deepEqual(kept.sizeIds, ['m'])
})
check('rows keep their keys through a save, so the cursor stays put', () => {
  const before = spec2.fromSpec(sample(), { runSizeIds: run })
  const after = spec2.fromSpec(sample(), { runSizeIds: run, previous: before })
  assert.deepEqual(
    after.lines.map((l) => l.key),
    before.lines.map((l) => l.key)
  )
  assert.deepEqual(
    after.route.map((s) => s.key),
    before.route.map((s) => s.key)
  )
  assert.deepEqual(
    after.points.map((p) => p.key),
    before.points.map((p) => p.key)
  )
})
check('grid totals are the shared count of pieces', () => {
  const draft = spec2.fromSpec(sample(), { runSizeIds: run })
  const t = spec2.gridTotals(draft)
  assert.deepEqual(t.rows, [3, 1])
  assert.deepEqual(t.cols, { m: 3, l: 1 })
  assert.equal(t.total, 4)
  assert.equal(t.total, shared.totalPieces(spec2.toSpec(draft)))
  assert.deepEqual(spec2.gridColumns(run, draft.sizeIds), [
    { sizeId: 's', on: false, inRun: true },
    { sizeId: 'm', on: true, inRun: true },
    { sizeId: 'l', on: true, inRun: true },
    { sizeId: 'xl', on: false, inRun: true },
  ])
  // A size from outside the run (an old round's) shows at the end, to take off.
  assert.deepEqual(spec2.gridColumns(run, ['m', 'old']).at(-1), {
    sizeId: 'old',
    on: true,
    inRun: false,
  })
})
check('pieces are whole numbers from 0 to 1000', () => {
  let draft = spec2.fromSpec(sample(), { runSizeIds: run })
  draft = spec2.setPieces(draft, 1, 'l', '2500')
  assert.equal(draft.colours[1].qty.l, 1000)
  draft = spec2.setPieces(draft, 1, 'l', '')
  assert.equal(draft.colours[1].qty.l, 0)
})
check(
  'a size switched on takes its place in the run; switched off it takes its pieces and targets',
  () => {
    let draft = spec2.fromSpec(sample(), { runSizeIds: run })
    draft = spec2.addSize(draft, 's', run)
    assert.deepEqual(draft.sizeIds, ['s', 'm', 'l'])
    assert.deepEqual(
      spec2.toSpec(draft).colours[0].sizes.map((z) => z.sizeId),
      ['s', 'm', 'l']
    )
    assert.deepEqual(spec2.sizeRemoval(draft, 'm'), { pieces: 3, targets: 2 })
    assert.equal(
      spec2.sizeRemovalText('M', spec2.sizeRemoval(draft, 'm')),
      'Size M has 3 pieces and 2 measurement targets. Taking the size off this round clears them.'
    )
    assert.equal(spec2.sizeRemovalText('S', spec2.sizeRemoval(draft, 's')), '')
    const off = spec2.toSpec(spec2.removeSize(draft, 'm'))
    assert.ok(off.colours.every((r) => r.sizes.every((z) => z.sizeId !== 'm')))
    assert.ok(off.measurements.every((m) => m.sizeId !== 'm'))
    assert.equal(shared.totalPieces(off), 1)
  }
)
check('taking a colour off says what goes with it and takes its own lines only', () => {
  const draft = spec2.fromSpec(sample(), { runSizeIds: run })
  const loss = spec2.colourRemoval(draft, 1)
  assert.equal(loss.colour, 'Navy')
  assert.equal(loss.pieces, 1)
  assert.deepEqual(
    loss.lines.map((l) => l.id),
    ['row-2']
  )
  const names = { btn: 'Horn button 18L', fab: 'Poplin 40s', lab: 'Woven label' }
  assert.equal(
    spec2.colourRemovalText(loss, (id) => names[id]),
    'Navy has 1 piece and 1 material line for Navy only (Placket: Horn button 18L). Taking Navy off this round removes them.'
  )
  const after = spec2.toSpec(spec2.removeColour(draft, 1))
  assert.deepEqual(
    after.colours.map((r) => r.colour),
    ['White']
  )
  // Lines for every colour, and White's own, stay.
  assert.deepEqual(
    after.materials.map((m) => m.id),
    ['row-1', 'row-3']
  )
  // Nothing typed against it: nothing to ask.
  const empty = spec2.addColour(draft, 'Sky')
  assert.equal(spec2.colourRemovalText(spec2.colourRemoval(empty, 2)), '')
  assert.deepEqual(spec2.coloursToAdd(['White', 'navy', 'Sky'], draft), ['Sky'])
})
check('measurements become a points × sizes matrix and back', () => {
  const points = spec2.pointsOf(sample().measurements)
  assert.deepEqual(
    points.map((p) => [p.name, p.tolerance, p.targets]),
    [
      ['Chest', '1', { m: '52', l: '54' }],
      ['Length', '1.5', { m: '74.5' }],
    ]
  )
  assert.deepEqual(spec2.flattenPoints(points, ['m', 'l']), sample().measurements)
  // A named point with no target yet is kept, with no size; an empty row is nothing.
  const kept = spec2.flattenPoints(
    [...points, { ...spec2.newPoint(), name: 'Sleeve' }, spec2.newPoint()],
    ['m', 'l']
  )
  assert.deepEqual(kept.at(-1), { name: 'Sleeve', tolerance: 0, unit: 'cm', sizeId: '', target: 0 })
  assert.equal(kept.length, 4)
  assert.equal(spec2.pointsOf(kept).length, 3)
  // A point measured twice for one size (an old round) stays as a second row.
  const twice = spec2.pointsOf([
    ...sample().measurements,
    { name: 'chest', sizeId: 'm', target: 53, tolerance: 1, unit: 'cm' },
  ])
  assert.equal(twice.length, 3)
})
check('the matrix shows the sizes made, and a size measured but not made, to clear', () => {
  let draft = spec2.fromSpec(sample(), { runSizeIds: run })
  draft = spec2.setPieces(spec2.setPieces(draft, 0, 'l', '0'), 1, 'l', '0')
  assert.deepEqual(spec2.measureColumns(draft), [
    { sizeId: 'm', made: true },
    { sizeId: 'l', made: false },
  ])
  const cleared = spec2.clearTargets(draft, 'l')
  assert.deepEqual(spec2.measureColumns(cleared), [{ sizeId: 'm', made: true }])
  assert.ok(spec2.toSpec(cleared).measurements.every((m) => m.sizeId === 'm'))
})
check('a line’s quantity is the shared one unless typed by hand', () => {
  const draft = spec2.fromSpec(sample(), { runSizeIds: run })
  const spec = spec2.toSpec(draft)
  for (const m of spec.materials) assert.equal(m.requiredQty, shared.lineRequiredQty(m, spec))
  // More Navy pieces: the Navy-only line follows, the hand-typed one does not.
  const more = spec2.toSpec(spec2.setPieces(draft, 1, 'm', '3'))
  assert.equal(more.materials[1].requiredQty, 21)
  assert.equal(more.materials[2].requiredQty, 10)
  assert.equal(more.materials[0].requiredQty, shared.requiredQtyFor(more.materials[0], more))
  // A reason belongs to a typed quantity only; worked out, it is White's 3 pieces × 1.
  const auto = spec2.bomLineOf({ ...draft.lines[2], requiredOverride: false }, spec)
  assert.equal(auto.overrideReason, '')
  assert.equal(auto.requiredQty, 3)
})
check('a new line left empty is not saved; a saved one is kept even when emptied', () => {
  const draft = spec2.fromSpec(sample(), { runSizeIds: run })
  const lines = [...draft.lines, spec2.newLine()]
  assert.equal(spec2.toSpec({ ...draft, lines }).materials.length, 3)
  const emptied = { ...spec2.newLine(), id: 'row-9' }
  assert.equal(spec2.toSpec({ ...draft, lines: [emptied] }).materials[0].id, 'row-9')
  assert.equal(spec2.lineHasData(spec2.newLine()), false)
  assert.equal(spec2.lineHasData({ ...spec2.newLine(), component: 'Body' }), true)
  // So is an empty new step.
  assert.equal(spec2.toSpec({ ...draft, route: [...draft.route, spec2.newStep()] }).route.length, 4)
})
check('typed figures keep only the places the server takes', () => {
  assert.equal(spec2.limitDecimals('1.234567', 4), '1.2345')
  assert.equal(spec2.limitDecimals('12.5', 2), '12.5')
  assert.equal(spec2.limitDecimals('7.', 3), '7.')
  assert.equal(spec2.limitDecimals('7.9', 0), '7')
  assert.equal(spec2.limitDecimals('42', 2), '42')
})
check('picking a material fills its department and expected rate, not over what was typed', () => {
  const fab = { id: 'fab', departmentId: 'dept-cut', standardRate: 180 }
  const thread = { id: 'thr', departmentId: 'dept-sti', standardRate: null }
  const line = spec2.lineWithItem(spec2.newLine(), fab)
  assert.deepEqual([line.itemId, line.departmentId, line.estRate], ['fab', 'dept-cut', '180'])
  // Another material: the first one's defaults go with it.
  const swapped = spec2.lineWithItem(line, thread, fab)
  assert.deepEqual([swapped.itemId, swapped.departmentId, swapped.estRate], ['thr', 'dept-sti', ''])
  // What somebody typed stays.
  const typed = spec2.lineWithItem(
    { ...line, departmentId: 'dept-fin', estRate: '175' },
    thread,
    fab
  )
  assert.deepEqual([typed.departmentId, typed.estRate], ['dept-fin', '175'])
})
check('repeated lines and the expected material cost', () => {
  const spec = sample()
  spec.materials.push(bom({ component: 'body ', itemId: 'fab', qtyPerPiece: 1 }))
  const twice = spec2.duplicateLines(spec.materials)
  assert.deepEqual([...twice.keys()], [3])
  assert.equal(twice.get(3), shared.SAMPLE_DUPLICATE_LINE)
  assert.equal(spec2.DUPLICATE_LINE_TEXT, shared.SAMPLE_DUPLICATE_LINE)
  // 5.2 × 180 + 10 × 2.5; the buttons have no rate yet.
  assert.deepEqual(spec2.materialCost(sample()), { total: 961, unrated: 1 })
  assert.equal(spec2.lineCost(sample().materials[1], sample()), null)
})
check('the route is cut first and once, and a route with no check is said', () => {
  assert.deepEqual(spec2.routeRules(sample().route), {
    problems: [],
    noCheck: false,
    steps: ['', '', '', ''],
  })
  const late = [step('op-sti', 'Stitching', 'STITCHING'), step('op-cut', 'Cutting', 'CUTTING')]
  const r = spec2.routeRules(late)
  assert.deepEqual(r.problems, [spec2.ROUTE_TEXT.cuttingFirst])
  assert.deepEqual(r.steps, [spec2.ROUTE_TEXT.firstStep, spec2.ROUTE_TEXT.laterCut])
  assert.equal(r.noCheck, true)
  const twiceCut = spec2.routeRules([
    step('a', 'Cutting', 'CUTTING'),
    step('b', 'Recut', 'CUTTING'),
  ])
  assert.deepEqual(twiceCut.problems, [spec2.ROUTE_TEXT.oneCutting])
  // A step with no process yet is no kind: a legacy "Cutting" name does not count.
  assert.deepEqual(spec2.routeRules([{ ...step('', 'Cutting', 'CUTTING') }]).problems, [
    spec2.ROUTE_TEXT.cuttingFirst,
  ])
  assert.equal(
    spec2.ROUTE_TEXT.noCheck,
    'There is no quality check on this route, so pieces go to finished goods without one.'
  )
})
check('picking a process fills the step from the Operation master', () => {
  const wash = {
    id: 'op-wsh',
    code: 'WSH',
    name: 'Washing',
    kind: 'OTHER',
    departmentId: 'dept-wsh',
    defaultExecution: 'OUTSOURCED',
    instructions: 'Enzyme wash',
    sortOrder: 50,
  }
  const emb = {
    id: 'op-emb',
    code: 'EMB',
    name: 'Embroidery',
    kind: 'OTHER',
    departmentId: 'dept-emb',
    defaultExecution: 'OUTSOURCED',
    instructions: null,
    sortOrder: 40,
  }
  const s = spec2.stepWithOperation({ ...spec2.newStep(), contractorId: 'c1' }, wash)
  assert.deepEqual(
    [s.operationId, s.name, s.kind, s.departmentId, s.execution, s.contractorId, s.instructions],
    ['op-wsh', 'Washing', 'OTHER', 'dept-wsh', 'OUTSOURCED', null, 'Enzyme wash']
  )
  // A name of its own stays when the process changes; the old process's own does not.
  const named = spec2.stepWithOperation({ ...s, name: 'Stone wash' }, emb, wash)
  assert.deepEqual([named.name, named.instructions], ['Stone wash', ''])
  assert.equal(spec2.stepWithOperation(s, emb, wash).name, 'Embroidery')
  const inHouse = spec2.stepDoneAt({ ...s, vendorId: 'sup' }, 'IN_HOUSE')
  assert.deepEqual(
    [inHouse.execution, inHouse.vendorId, inHouse.contractorId],
    ['IN_HOUSE', null, null]
  )
})
check('each gap opens the part that fixes it, on one page of four parts', () => {
  const sections = ['style', 'details', 'colours', 'measurements', 'materials', 'route']
  assert.deepEqual(
    sections.map((s) => spec2.GAP_TAB[s]),
    ['style', 'style', 'style', 'measurements', 'materials', 'route']
  )
  assert.deepEqual(
    spec2.SPEC_PARTS.map((t) => t.title),
    ['Style & colours', 'Measurements', 'Materials', 'Route']
  )
  const empty = shared.normaliseSpec({})
  const byTab = spec2.gapsByTab(spec2.releaseGaps(empty, ctxOf()))
  assert.ok(byTab.style.length && byTab.materials.length && byTab.route.length)
  assert.equal('review' in byTab, false)
  // A draft opens with the parts still to finish unfolded, the finished ones folded.
  assert.deepEqual(spec2.openParts(byTab), ['style', 'materials', 'route'])
  assert.deepEqual(spec2.openParts(spec2.gapsByTab([])), [])
  // Alt+A from outside every part adds in the first part that is open, never in a folded one.
  const button = (name, disabled, folded) => ({ name, disabled, closest: (s) => (s === '[hidden]' && folded ? {} : null) })
  const adds = [button('colour', false, true), button('measurement', true, false), button('material', false, false)]
  assert.equal(spec2.openAdd(adds)?.name, 'material')
  assert.equal(spec2.openAdd(adds.slice(0, 2)), undefined)
})
check('a complete round has nothing left; release gaps add the cutting rule', () => {
  assert.deepEqual(spec2.releaseGaps(sample(), ctxOf()), [])
  const late = { ...sample(), route: [...sample().route.slice(1), sample().route[0]] }
  const gaps = spec2.releaseGaps(late, ctxOf())
  assert.deepEqual(gaps, [{ section: 'route', message: spec2.ROUTE_TEXT.cuttingFirst }])
  // Without a buyer, material the buyer sends is a gap on the materials tab.
  const sent = sample()
  sent.materials[0].source = 'BUYER_SUPPLIED'
  assert.deepEqual(spec2.gapsByTab(spec2.releaseGaps(sent, ctxOf(false))).materials.length, 1)
})
check('the review sums the round up', () => {
  const sum = spec2.specSummary(sample())
  assert.deepEqual(sum, {
    colours: ['White', 'Navy'],
    pieces: 4,
    sizeIds: ['m', 'l'],
    lines: 3,
    cost: 961,
    unrated: 1,
    steps: ['Cutting', 'Stitching', 'Embroidery', 'Checking'],
  })
})
check('a change shows on its own tab only', () => {
  const draft = spec2.fromSpec(sample(), { runSizeIds: run })
  const s = spec2.toSpec(draft)
  const moved = spec2.toSpec({ ...draft, route: spec2.moveRow(draft.route, 1, 1) })
  assert.deepEqual(spec2.changedTabs(moved, s), {
    style: false,
    measurements: false,
    materials: false,
    route: true,
  })
  assert.deepEqual(spec2.moveRow([1, 2, 3], 0, -1), [1, 2, 3])
  assert.deepEqual(spec2.moveRow([1, 2, 3], 2, -1), [1, 3, 2])
  const typed = spec2.toSpec({ ...draft, colours: spec2.setPieces(draft, 0, 'm', '5').colours })
  assert.equal(spec2.changedTabs(typed, s).style, true)
})
check('an old round opens in the editor as one colour row and named steps', () => {
  const old = shared.normaliseSpec({
    milestone: 'Proto',
    styleId: 'dev',
    color: 'White',
    sizes: [{ sizeId: 'm', qty: 2 }],
    stages: ['Cutting', 'Stitching'],
    materials: [{ itemId: 'fab', warehouseId: 'w', qty: 3, ownership: 'OWNED' }],
    measurements: [],
  })
  const draft = spec2.fromSpec(old, { runSizeIds: run })
  assert.deepEqual(draft.colours, [{ colour: 'White', qty: { m: 2 } }])
  assert.deepEqual(
    draft.route.map((s) => [s.operationId, s.name]),
    [
      ['', 'Cutting'],
      ['', 'Stitching'],
    ]
  )
  const line = spec2.toSpec(draft).materials[0]
  assert.deepEqual(
    [line.requiredOverride, line.requiredQty, line.overrideReason],
    [true, 3, 'Planned before the material table']
  )
})

// ── Phase 2 (web, part 2): the workspace, the record and the flow on spec v2 ──
const serverText = require('node:fs').readFileSync(
  require('node:path').join(__dirname, '../apps/api/src/services/sampling.service.ts'),
  'utf8'
)
// The sizes of the run the part-1 fixtures use, as the lookups list them.
const runSizes = run.map((id) => ({ id, code: id.toUpperCase(), sizeGroupId: 'run-x' }))
const v2Request = (spec, over = {}) => ({
  styleId: 'dev',
  style: { ...devStyle, colors: ['White', 'Navy', 'Sky'], sizeGroupId: 'run-x' },
  customerId: 'buyer',
  cancelledAt: null,
  rounds: [{ ...draft('dev'), specification: spec }],
  ...over,
})
// A released round of the part-1 sample: two colours, four pieces in three cells.
const releasedSet = () => ({
  id: 'set',
  revision: 1,
  state: 'RELEASED',
  specification: sample(),
  stages: sample().route.map((s, i) => ({
    id: `st-${i}`,
    sequence: i + 1,
    name: s.name,
    execution: s.execution,
    departmentId: `dept-${i}`,
    vendorId: s.vendorId,
    completedAt: null,
    doneQty: null,
    rejectedQty: null,
  })),
  works: [],
  transfers: [],
  jobWorks: [],
  materials: [
    {
      id: 'row-1',
      itemId: 'fab',
      colour: null,
      source: 'PURCHASE',
      warehouseId: null,
      warehouse: null,
      plannedQty: '5.2',
      issuedQty: '0',
      usedQty: '0',
      wasteQty: '0',
      returnedQty: '0',
    },
  ],
  qc: null,
  handover: null,
})
check('a draft says what its saved specification still needs, tab by tab', () => {
  // Without the size list, a draft only says where to go.
  const bare = sampleFlow(v2Request(sample()))
  assert.equal(bare.section, 'Technical')
  assert.equal(bare.title, 'Prepare the sample specification')
  // Complete: release is next.
  const ready = sampleFlow(v2Request(sample()), undefined, runSizes)
  assert.equal(ready.section, 'Technical')
  assert.equal(ready.title, 'Release round 1 for sampling')
  assert.deepEqual(flow.draftGaps(v2Request(sample()), { specification: sample() }, runSizes), [])
  // Two lines short of a process: the route tab is named with its count.
  const open = { ...sample(), materials: [], route: sample().route.map((s) => ({ ...s })) }
  open.route[1].operationId = ''
  const left = sampleFlow(v2Request(open), undefined, runSizes)
  assert.equal(left.title, 'Prepare the sample specification')
  assert.equal(
    left.description,
    'Still to finish: Materials (1) and Route (1).'
  )
  // Material the buyer sends needs a buyer on the request.
  const sent = sample()
  sent.materials[0].source = 'BUYER_SUPPLIED'
  assert.match(
    sampleFlow(v2Request(sent, { customerId: null }), undefined, runSizes).description,
    /Materials \(1\)/
  )
  // A colour the style no longer has is a gap too.
  assert.match(
    sampleFlow(
      v2Request(sample(), { style: { ...devStyle, colors: ['White'], sizeGroupId: 'run-x' } }),
      undefined,
      runSizes
    ).description,
    /Style & colours/
  )
})
check('a set is made colour by colour and size by size, then inspected and sent whole', () => {
  const set = releasedSet()
  const flowOf = () => sampleFlow({ ...v2Request(sample()), rounds: [set] })
  const W = (sizeId, extra) => ({ colour: 'White', sizeId, ...extra })
  const N = (extra) => ({ colour: 'Navy', sizeId: 'm', ...extra })
  assert.equal(flow.isSampleSet(set.specification), true)
  assert.equal(
    flow.isSampleSet({ colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 3 }] }] }),
    false
  )
  // The words are the server's own.
  assert.ok(serverText.includes(flow.NO_ITEM_TEXT))
  set.materials[0].issuedQty = '5.2'
  // The first step takes every piece of the grid, cell by cell.
  let steps = flow.makingOf(set)
  assert.deepEqual(
    steps[0].cells.map((c) => [c.colour, c.sizeId, c.here]),
    [
      ['White', 'm', 2],
      ['White', 'l', 1],
      ['Navy', 'm', 1],
    ]
  )
  assert.equal(flowOf().section, 'Making')
  assert.equal(flowOf().title, 'Record work at Cutting')
  // White is cut with the L rejected; Navy waits. What is done waits to be handed on.
  set.works = [
    { id: 'w1', stageId: 'st-0', cells: [W('m', { done: 2, rejected: 0 }), W('l', { done: 0, rejected: 1 })] },
  ]
  steps = flow.makingOf(set)
  assert.deepEqual(flow.stepTodos(set, steps, 0).map((x) => x.kind), ['WORK', 'SEND'])
  assert.equal(
    flowOf().description,
    'Cutting: 1 piece here to work on. 2 pieces done here to hand on to Stitching.'
  )
  assert.equal(flow.stepStatus(steps[0]), 'In progress')
  // All cut, counted in at stitching and stitched: the embroidery unit is next.
  set.works.push({ id: 'w2', stageId: 'st-0', cells: [N({ done: 1, rejected: 0 })] })
  const both = [W('m', { qty: 2 }), N({ qty: 1 })]
  set.transfers = [
    { id: 't1', fromStageId: 'st-0', toStageId: 'st-1', cells: both, receivedCells: both },
  ]
  set.works.push({
    id: 'w3',
    stageId: 'st-1',
    cells: [W('m', { done: 2, rejected: 0 }), N({ done: 1, rejected: 0 })],
  })
  steps = flow.makingOf(set)
  // Stitching has worked all it got; its done pieces wait to go out.
  assert.deepEqual([steps[0].complete, steps[1].complete, steps[1].total.ready], [true, true, 3])
  assert.equal(flowOf().title, 'Send pieces out for Embroidery')
  assert.deepEqual(flow.stepTodos(set, steps, 2).map((x) => x.kind), ['JOB_SEND'])
  // Out with the unit: nothing to do but wait for it.
  set.jobWorks = [
    {
      id: 'j1',
      number: 'JW-1',
      stageId: 'st-2',
      vendor: { name: 'Example Embroidery' },
      cells: both,
      cancelledAt: null,
      returns: [],
    },
  ]
  steps = flow.makingOf(set)
  assert.equal(steps[1].complete, true)
  assert.equal(flowOf().title, 'Waiting for Example Embroidery')
  assert.match(flowOf().description, /3 pieces with Example Embroidery/)
  // Back with one White M spoilt: the rest go on to checking.
  set.jobWorks[0].returns = [
    { id: 'r1', cells: [W('m', { accepted: 1, rejected: 1 }), N({ accepted: 1, rejected: 0 })] },
  ]
  steps = flow.makingOf(set)
  assert.deepEqual([steps[2].complete, steps[2].total.ready, steps[2].total.rejected], [true, 2, 1])
  assert.equal(flowOf().title, 'Hand pieces on to Checking')
  // Handed on, counted in and checked: done throughout, and QC and the buyer take the whole set.
  const last = [W('m', { qty: 1 }), N({ qty: 1 })]
  set.transfers.push({ id: 't2', fromStageId: 'st-2', toStageId: 'st-3', cells: last, receivedCells: last })
  set.works.push({
    id: 'w4',
    stageId: 'st-3',
    cells: [W('m', { done: 1, rejected: 0 }), N({ done: 1, rejected: 0 })],
  })
  assert.ok(flow.makingOf(set).every((s) => s.complete))
  assert.match(flowOf().description, /Measure each colour on the points of the sizes it finished/)
  // Inspected colour by colour: White passed both pieces of M, Navy failed.
  set.qc = {
    passed: true,
    passedQty: 1,
    notes: 'Navy out on chest',
    results: [],
    colours: [
      { colour: 'White', passed: true, results: [], cells: [{ sizeId: 'm', finished: 1, passed: 1 }], notes: '' },
      { colour: 'Navy', passed: false, results: [], cells: [{ sizeId: 'm', finished: 1, passed: 1 }], notes: '' },
    ],
  }
  set.state = 'QC_PASSED'
  set.dispatches = []
  assert.equal(flowOf().title, 'Send the samples to the buyer')
  assert.equal(
    flowOf().description,
    '1 piece of White passed QC and is still to send, on a Sample Delivery Challan. Navy failed QC and is made again in the next round, unless dropped.'
  )
})
check('each colour stands on its own: QC, what went to the buyer, the buyer’s word', () => {
  const shared = require('../packages/shared/src/sampleReview.ts')
  const spec = {
    colours: [
      { colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }, { sizeId: 'l', qty: 1 }] },
      { colour: 'Navy', sizes: [{ sizeId: 'm', qty: 1 }] },
      { colour: 'Black', sizes: [{ sizeId: 'm', qty: 1 }] },
    ],
    measurements: [],
  }
  const qcColour = (colour, passed, cells) => ({ colour, passed, results: [], cells, notes: '' })
  const round = {
    state: 'SUBMITTED',
    specification: spec,
    qc: {
      passed: true,
      passedQty: 4,
      notes: '',
      results: [],
      colours: [
        qcColour('White', true, [{ sizeId: 'm', finished: 2, passed: 2 }, { sizeId: 'l', finished: 1, passed: 1 }]),
        qcColour('Navy', false, [{ sizeId: 'm', finished: 1, passed: 1 }]),
        qcColour('Black', true, [{ sizeId: 'm', finished: 1, passed: 1 }]),
      ],
    },
    decision: null,
    dispatches: [
      { cells: [{ colour: 'White', sizeId: 'm', qty: 2 }], cancelledAt: null },
      { cells: [{ colour: 'Black', sizeId: 'm', qty: 1 }], cancelledAt: '2026-11-17' },
    ],
  }
  let o = shared.colourOutcomes(round)
  assert.deepEqual(o.map((x) => x.status), ['SENT', 'QC_FAILED', 'TO_SEND'])
  // Navy dropped and Black rejected... once White is decided the round has its verdict.
  const drop = (colour) => ({ colour, result: 'DROPPED', conditions: 'Not wanted', buyerName: '', evidence: '' })
  round.decision = { colours: { navy: drop('Navy'), black: drop('Black') } }
  o = shared.colourOutcomes(round)
  assert.equal(shared.roundVerdict(o), null)
  round.decision.colours.white = { colour: 'White', result: 'APPROVED', conditions: '', buyerName: 'B', evidence: 'E' }
  o = shared.colourOutcomes(round)
  // Dropped colours count for nothing: White approved approves the round.
  assert.equal(shared.roundVerdict(o), 'APPROVED')
  assert.deepEqual(shared.coloursToCarry(o), ['White'])
  round.decision = null
  o = shared.colourOutcomes(round)
  assert.deepEqual(o[0].toSend, [{ colour: 'White', sizeId: 'l', qty: 1 }])
  assert.equal(shared.roundVerdict(o), null)
  const word = (colour, result) => ({ colour, result, conditions: '', buyerName: 'B', evidence: 'E' })
  round.decision = { colours: { white: word('White', 'APPROVED'), black: word('Black', 'REJECTED') } }
  o = shared.colourOutcomes(round)
  // Navy failed QC: it is made again, so the round needs changes.
  assert.equal(shared.roundVerdict(o), 'CHANGES_REQUIRED')
  assert.deepEqual(shared.coloursToCarry(o), ['Navy'])
  // Without Navy: an approval and a rejection approve the round, and the next milestone carries White.
  const two = { ...round, specification: { ...spec, colours: [spec.colours[0], spec.colours[2]] } }
  two.qc = { ...round.qc, colours: [round.qc.colours[0], round.qc.colours[2]] }
  o = shared.colourOutcomes(two)
  assert.equal(shared.roundVerdict(o), 'APPROVED')
  assert.deepEqual(shared.coloursToCarry(o), ['White'])
  // A colour that finished nothing is said so, apart from one that failed.
  const unfinished = { ...round, decision: null, qc: { ...round.qc, colours: [round.qc.colours[0], round.qc.colours[2]] } }
  assert.equal(shared.colourOutcomes(unfinished)[1].status, 'NOT_FINISHED')
  // A round inspected, sent and decided whole before colours were: every colour has its word.
  const old = {
    state: 'CHANGES_REQUIRED',
    specification: spec,
    qc: { passed: true, passedQty: 5, notes: 'Set inspected', results: [{ name: 'Chest', sizeId: 'm', target: 50, tolerance: 1, unit: 'cm', actual: 50, pass: true }] },
    submission: { qty: 5, recipient: 'Buyer', reference: 'R', notes: '' },
    decision: { result: 'CHANGES_REQUIRED', buyerName: 'B', evidence: 'E', conditions: 'Fit' },
  }
  o = shared.colourOutcomes(old)
  assert.deepEqual(o.map((x) => x.status), ['CHANGES_REQUIRED', 'CHANGES_REQUIRED', 'CHANGES_REQUIRED'])
  assert.deepEqual(o[0].sent, [
    { colour: 'White', sizeId: 'm', qty: 2 },
    { colour: 'White', sizeId: 'l', qty: 1 },
  ])
  assert.equal(shared.normaliseQc(old.qc, spec).colours[1].results.length, 1)
  assert.equal(shared.normaliseQc(old.qc, spec).whole, true)
  // What finished, from the making record, caps what passed: White L finished nothing.
  const finished = [
    { colour: 'White', sizeId: 'm', qty: 2 },
    { colour: 'Navy', sizeId: 'm', qty: 1 },
    { colour: 'Black', sizeId: 'm', qty: 1 },
  ]
  assert.deepEqual(shared.normaliseQc(old.qc, spec, finished).colours[0].cells, [
    { sizeId: 'm', finished: 2, passed: 2 },
    { sizeId: 'l', finished: 0, passed: 0 },
  ])
  // Across rounds, each colour as its latest round left it.
  const next = { revision: 2, state: 'RELEASED', specification: { colours: [spec.colours[1]], measurements: [] }, qc: null, decision: null }
  assert.deepEqual(
    shared.requestColours([next, { ...round, revision: 1 }]).map((c) => [c.colour, c.revision, c.status]),
    [
      ['Navy', 2, 'MAKING'],
      ['White', 1, 'APPROVED'],
      ['Black', 1, 'REJECTED'],
    ]
  )
})
check('the cost sheet: material at what the request paid, labour, outside units, charges, a piece', () => {
  const cost = require('../packages/shared/src/sampleCost.ts')
  // Two orders for the fabric: 4 m arrived at ₹90, 1 m at ₹120 (one ordered 2, half come).
  const orders = [
    { itemId: 'fab', qty: 4, receivedQty: 4, amount: 360 },
    { itemId: 'fab', qty: 2, receivedQty: 1, amount: 240 },
    // Nothing arrived yet: no rate of its own (what was used came from elsewhere).
    { itemId: 'btn', qty: 10, receivedQty: 0, amount: 25 },
  ]
  assert.equal(cost.purchaseRate(orders, 'fab'), 96)
  assert.equal(cost.purchaseRate(orders, 'btn'), null)
  assert.equal(cost.purchaseRate(orders, 'none'), null)
  const item = (code, unit = 'm') => ({ code, name: code, uom: { symbol: unit } })
  const stage = (id, sequence, extra = {}) => ({
    id,
    sequence,
    name: id,
    execution: 'IN_HOUSE',
    departmentId: null,
    wholeStep: true,
    doneQty: 3,
    rejectedQty: 0,
    completedAt: '2026-11-20',
    labourAmount: '0',
    ...extra,
  })
  const line = (id, itemId, used, waste, extra = {}) => ({
    id,
    itemId,
    component: 'Body',
    colour: null,
    source: 'PURCHASE',
    usedQty: String(used),
    wasteQty: String(waste),
    issuedQty: String(used + waste),
    issuedValue: String((used + waste) * 80),
    item: item(itemId),
    ...extra,
  })
  const sheet = cost.sampleCostSheet({
    id: 'req',
    number: 'SMP-1',
    title: 'Shirt',
    customer: { name: 'Buyer' },
    buyerStyleRef: 'B-1',
    style: null,
    rounds: [
      {
        id: 'r1',
        revision: 1,
        state: 'APPROVED',
        specification: { milestone: 'Fit', colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 3 }] }] },
        stages: [stage('Cutting', 1, { labourAmount: '150' }), stage('Embroidery', 2, { execution: 'OUTSOURCED' })],
        jobWorks: [
          {
            id: 'j',
            stageId: 'Embroidery',
            cells: [],
            vendor: { name: 'Unit' },
            cancelledAt: null,
            returns: [
              { id: 'x', cells: [], chargeAmount: '90.5' },
              { id: 'y', cells: [], chargeAmount: '1000', undoneAt: '2026-11-20' },
            ],
          },
        ],
        dispatches: [
          { id: 'd1', number: 'SDC-1', courierCharge: '120', cancelledAt: null },
          { id: 'd2', number: 'SDC-2', courierCharge: '99', cancelledAt: '2026-11-20' },
        ],
        materials: [
          line('fab-line', 'fab', 4.5, 0.5),
          // The buyer's own: free.
          line('lbl-line', 'lbl', 3, 0, { source: 'BUYER_SUPPLIED' }),
          // Issued from a store before it was bought for the sample: at the store's rate.
          line('thr-line', 'thr', 1, 0),
        ],
      },
      { id: 'r2', revision: 2, state: 'DRAFT', specification: { milestone: 'PP', colours: [] }, stages: [], materials: [] },
    ],
    charges: [
      { id: 'c1', roundId: 'r1', kind: 'TESTING', description: 'Lab', amount: '350', billRef: 'L-1' },
      { id: 'c2', roundId: null, kind: 'PATTERN', description: 'CAD', amount: '500', billRef: null },
      { id: 'c3', roundId: 'r1', kind: 'OTHER', description: 'Mistake', amount: '999', billRef: null, removedAt: '2026-11-20' },
    ],
    closeOuts: [{ roundId: 'r1', itemId: 'fab', kind: 'USED', qty: '0.5', value: '40', item: item('fab') }],
    orders,
    pool: { stores: [{ itemId: 'fab', available: 1.25 }] },
  })
  const r = sheet.rounds[0]
  assert.equal(sheet.rounds.length, 1)
  assert.deepEqual(
    r.materials.map((m) => [m.item.code, m.consumed, m.rate, m.basis, m.amount]),
    [
      ['fab', 5, 96, 'PURCHASE', 480],
      ['lbl', 3, 0, 'BUYER', 0],
      ['thr', 1, 80, 'STORE', 80],
      ['fab', 0.5, 96, 'PURCHASE', 48],
    ]
  )
  assert.deepEqual(r.labourLines.map((l) => [l.name, l.kind, l.who, l.amount]), [
    ['Cutting', 'LABOUR', '', 150],
    ['Embroidery', 'OUTSIDE', 'Unit', 90.5],
  ])
  assert.deepEqual(r.miscLines.map((l) => [l.kind, l.amount, l.fromChallan]), [
    ['TESTING', 350, false],
    ['COURIER', 120, true],
  ])
  // 608 + 240.5 + 470 = 1318.5 for 3 pieces: 439.5 a piece.
  assert.deepEqual([r.material, r.labour, r.misc, r.total, r.pieces, r.perPiece], [608, 240.5, 470, 1318.5, 3, 439.5])
  assert.deepEqual([sheet.misc, sheet.total, sheet.perPiece], [970, 1818.5, 606.17])
  assert.deepEqual(sheet.notCosted, [{ item: 'fab', qty: 1.25, unit: 'm' }])
})
check('cost events read in words, amounts only where they were sent', () => {
  const note = (action, data) => eventNote({ action, detail: { data } }, [])
  assert.equal(eventLabel('FINALISE_COST'), 'Costs finalised')
  assert.equal(
    note('ADD_CHARGE', { kind: 'TESTING', description: 'Lab', amount: 350, revision: 1 }),
    'Testing · Lab · round 1 · ₹350.00'
  )
  assert.equal(note('ADD_CHARGE', { kind: 'PATTERN', description: 'CAD', revision: null }), 'Pattern / CAD · CAD · whole request')
  assert.equal(note('FINALISE_COST', { total: 2220, perPiece: 1110, notes: 'Sent' }), 'Total ₹2,220.00 · ₹1,110.00 a piece · Sent')
  assert.equal(note('FINALISE_COST', { notes: 'Sent' }), 'Sent')
  assert.equal(note('DISPATCH_CHARGE', { number: 'SDC-1', charge: 150, was: 120, reason: 'Bill' }), 'SDC-1 · ₹120.00 → ₹150.00 · Bill')
})
check('a draft BOM is made from the round each colour was approved in, at what the sample paid', () => {
  const ho = require('../packages/shared/src/sampleHandover.ts')
  const word = (colour, result) => ({ colour, result, conditions: '', buyerName: 'B', evidence: 'E' })
  const mat = (id, extra) => ({
    id,
    itemId: id,
    component: 'Body',
    colour: null,
    departmentId: null,
    qtyPerPiece: '2.5',
    wastagePct: '5',
    plannedQty: '0',
    source: 'PURCHASE',
    item: { code: id, name: id, uom: { symbol: 'm' } },
    ...extra,
  })
  const round = (revision, decisions, materials) => ({
    id: 'r' + revision,
    revision,
    state: 'APPROVED',
    specification: {
      colours: [
        { colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] },
        { colour: 'Navy', sizes: [{ sizeId: 'm', qty: 1 }] },
      ],
      measurements: [],
    },
    qc: null,
    decision: { colours: Object.fromEntries(decisions.map(([c, r]) => [c.toLowerCase(), word(c, r)])) },
    materials,
  })
  // Round 1: Navy approved, White to change; round 2 made White again and it was approved.
  const r2 = round(2, [['White', 'APPROVED']], [mat('fab'), mat('btn', { colour: 'White', qtyPerPiece: '0', plannedQty: '12' })])
  r2.specification.colours = [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] }]
  const r1 = round(1, [['White', 'CHANGES_REQUIRED'], ['Navy', 'APPROVED']], [
    mat('fab'),
    // Navy's own, waived: not on the BOM.
    mat('tape', { colour: 'Navy', waivedAt: '2026-11-18' }),
    // The buyer's own label.
    mat('lbl', { source: 'BUYER_SUPPLIED', qtyPerPiece: '1', wastagePct: '0' }),
    mat('none', { qtyPerPiece: '0', plannedQty: '0' }),
  ])
  assert.deepEqual(
    ho.approvedFrom([r2, r1]).map((f) => [f.colour, f.round.revision]),
    [['White', 2], ['Navy', 1]]
  )
  const sheet = {
    pieces: 3,
    labour: 800,
    misc: 120,
    colours: [{ colour: 'White', pieces: 2 }, { colour: 'Navy', pieces: 1 }],
    materials: [
      { materialId: 'fab', consumed: 7.8, rate: 90, basis: 'PURCHASE' },
      { materialId: 'lbl', consumed: 3, rate: 0, basis: 'BUYER' },
    ],
  }
  const navy = ho.handoverBomLines(r1, 'Navy', sheet)
  assert.deepEqual(
    navy.lines.map((l) => [l.componentItemId, l.qtyPerUnit, l.wastagePercent, l.unitCost, l.customerSupplied, l.usedPerPiece]),
    [
      ['fab', 2.5, 5, 90, false, 2.6],
      ['lbl', 1, 0, null, true, 1],
    ]
  )
  assert.deepEqual(navy.skipped, ['none (Body)'])
  assert.match(navy.lines[0].notes, /^The sample used 2.6 m a piece, waste included$/)
  assert.match(navy.lines[1].notes, /supplied by the buyer for the sample: price it here/)
  // A fixed quantity for White's buttons is spread over White's two planned pieces; nothing paid yet.
  const whiteLines = ho.handoverBomLines(r2, 'white', null).lines
  // Spread from a fixed quantity, which already holds the waste: no wastage again.
  assert.deepEqual(whiteLines.map((l) => [l.componentItemId, l.qtyPerUnit, l.wastagePercent, l.unitCost]), [
    ['fab', 2.5, 5, null],
    ['btn', 6, 0, null],
  ])
  assert.match(whiteLines[1].notes, /no rate was paid on the sample/)
  // The round's labour and other charges, a piece.
  assert.deepEqual(ho.handoverCostLines(sheet, 1), [
    { kind: 'LABOUR', name: 'Sample labour, round 1', basis: 'PER_PIECE', value: 266.67 },
    { kind: 'OVERHEAD', name: 'Sample charges, round 1', basis: 'PER_PIECE', value: 40 },
  ])
  assert.deepEqual(ho.handoverCostLines({ ...sheet, pieces: 0 }, 1), [])
})
check('handover events read colour by colour', () => {
  const note = (action, data) => eventNote({ action, detail: { data } }, [])
  assert.equal(
    note('HANDOVER', {
      style: 'EX-SH-2701',
      promoted: true,
      boms: [{ colour: 'White', version: '1.0', made: true }, { colour: 'Navy', version: '3.0', made: false }],
      routing: { code: 'RT-EX-SH-2701', made: true },
      notes: 'Pattern v2',
    }),
    'EX-SH-2701 made a production style · White BOM v1.0 (draft from the sample) · Navy BOM v3.0 · Routing RT-EX-SH-2701 (from the sample) · Pattern v2'
  )
  assert.equal(note('HANDOVER', { bomId: 'b', notes: 'Old pilot' }), 'Old pilot')
  assert.equal(note('ACCEPT_HANDOVER', { acceptedBy: 'P', boms: [{ colour: 'White', version: '1.0' }] }), 'White BOM v1.0')
  assert.equal(note('ACCEPT_HANDOVER', { acceptedBy: 'P' }), null)
})
check('review events read colour by colour', () => {
  const note = (action, data) => eventNote({ action, detail: { data } }, [])
  assert.equal(eventLabel('DISPATCH'), 'Sent to the buyer')
  assert.equal(
    note('QC', { notes: 'Navy out', colours: [{ colour: 'White', passed: true, pieces: 3 }, { colour: 'Navy', passed: false, pieces: 1 }] }),
    'White passed (3 pieces) · Navy failed · Navy out'
  )
  assert.equal(
    note('DISPATCH', { number: 'SDC-1', pieces: 3, recipient: 'Buyer', mode: 'COURIER', courier: 'Example Courier', awb: 'A1' }),
    'SDC-1 · 3 pieces to Buyer · Courier · Example Courier A1'
  )
  assert.equal(
    note('DECIDE', {
      buyerName: 'Buyer',
      colours: [{ colour: 'White', result: 'APPROVED', conditions: '' }, { colour: 'Navy', result: 'CHANGES_REQUIRED', conditions: 'Darker' }],
      result: 'CHANGES_REQUIRED',
    }),
    'White: Approved · Navy: Changes required (Darker) · by Buyer · Round: Changes required'
  )
  // A decision recorded before colours were decided one by one says no more than its label.
  assert.equal(note('DECIDE', { result: 'APPROVED', buyerName: 'Buyer' }), null)
})
check('the making ledger sums the records, and says when they cannot add up', () => {
  const shared = require('../packages/shared/src/sampleMaking.ts')
  const spec = { colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] }] }
  const stage = (id, sequence, extra = {}) => ({
    id,
    sequence,
    name: id,
    execution: 'IN_HOUSE',
    departmentId: null,
    doneQty: null,
    rejectedQty: null,
    completedAt: null,
    ...extra,
  })
  const one = (n) => [{ colour: 'White', sizeId: 'm', qty: n }]
  // A step recorded whole before cells were: its pieces went on with it.
  let led = shared.makingLedger({
    specification: spec,
    stages: [
      stage('cut', 1, { wholeStep: true, doneQty: 2, rejectedQty: 0, completedAt: '2026-11-10' }),
      stage('sti', 2),
    ],
  })
  assert.deepEqual([led[0].complete, led[0].total.ready, led[1].total.here], [true, 0, 2])
  // An outside first step sends from the grid itself; the colour is matched as the grid spells it.
  led = shared.makingLedger({
    specification: spec,
    stages: [stage('emb', 1, { execution: 'OUTSOURCED' })],
    jobWorks: [
      { id: 'j', stageId: 'emb', cells: [{ colour: 'white', sizeId: 'm', qty: 1 }], returns: [] },
      { id: 'x', stageId: 'emb', cells: one(1), cancelledAt: '2026-11-17', returns: [] },
    ],
  })
  assert.deepEqual([led[0].total.toSend, led[0].total.atUnit, led[0].complete], [1, 1, false])
  // Fewer counted in than sent is short; an undone record counts for nothing.
  led = shared.makingLedger({
    specification: spec,
    stages: [stage('cut', 1), stage('sti', 2)],
    works: [
      { id: 'w', stageId: 'cut', cells: [{ colour: 'White', sizeId: 'm', done: 2, rejected: 0 }] },
      { id: 'u', stageId: 'sti', cells: [{ colour: 'White', sizeId: 'm', done: 1, rejected: 0 }], undoneAt: '2026-11-17' },
    ],
    transfers: [{ id: 't', fromStageId: 'cut', toStageId: 'sti', cells: one(2), receivedCells: one(1) }],
  })
  assert.deepEqual(
    [led[1].total.received, led[1].total.short, led[1].total.here, led[1].total.done],
    [1, 1, 1, 0]
  )
  // More worked than arrived is named, with the size as people know it.
  const bad = {
    specification: spec,
    stages: [stage('cut', 1)],
    works: [{ id: 'w', stageId: 'cut', cells: [{ colour: 'White', sizeId: 'm', done: 3, rejected: 0 }] }],
  }
  assert.deepEqual(shared.makingProblems(bad, (id) => id.toUpperCase()), [
    'cut: more of White · M worked than reached it.',
  ])
  assert.deepEqual(
    shared.jobOutstanding({
      cells: one(2),
      returns: [
        { id: 'r', cells: [{ colour: 'White', sizeId: 'm', accepted: 1, rejected: 0 }] },
        { id: 'r2', cells: [{ colour: 'White', sizeId: 'm', accepted: 1, rejected: 0 }], undoneAt: '2026-11-17' },
      ],
    }),
    [{ colour: 'White', sizeId: 'm', sent: 2, back: 1, out: 1 }]
  )
})
check('making events read in words, amounts only where they were sent', () => {
  const note = (action, data) => eventNote({ action, detail: { data } }, [])
  assert.equal(eventLabel('STEP_WORK'), 'Work recorded')
  assert.equal(eventLabel('MAKING_UNDO'), 'Making record taken back')
  assert.equal(
    note('STEP_WORK', { stage: 'Cutting', done: 3, rejected: 1, doneBy: 'Ramesh', notes: 'Shade band' }),
    'Cutting · 3 done, 1 rejected · by Ramesh · Shade band'
  )
  assert.equal(
    note('JOB_SEND', { number: 'JW-1', pieces: 2, vendor: 'Example Embroidery', stage: 'Embroidery' }),
    'JW-1 · 2 pieces to Example Embroidery for Embroidery'
  )
  assert.equal(
    note('JOB_RETURN', { number: 'JW-1', accepted: 1, rejected: 1, theirChallanNo: 'E-7', charge: 150.5 }),
    'JW-1 · 1 accepted, 1 rejected · their challan E-7 · charged ₹150.50'
  )
  assert.equal(note('STEP_LABOUR', { stage: 'Stitching', note: '' }), 'Stitching')
  assert.equal(
    note('STEP_LABOUR', { stage: 'Stitching', amount: 600, was: 0, note: 'Tailor' }),
    'Stitching · ₹0.00 → ₹600.00 · Tailor'
  )
  assert.equal(
    note('MAKING_UNDO', { kind: 'TRANSFER', from: 'Cutting', to: 'Stitching', reason: 'Wrong count' }),
    'Hand-on taken back · Cutting to Stitching · Reason: Wrong count'
  )
  assert.equal(
    note('MAKING_UNDO', { kind: 'JOB_SEND', number: 'JW-4', stage: 'Embroidery', reason: 'Wrong unit' }),
    'Challan cancelled · JW-4 · Embroidery · Reason: Wrong unit'
  )
  assert.equal(
    note('JOB_CHARGE', { number: 'JW-4', stage: 'Embroidery', charge: 75.25, was: 0, reason: 'Bill came' }),
    'JW-4 · Embroidery · ₹0.00 → ₹75.25 · Bill came'
  )
  assert.equal(note('JOB_CHARGE', { number: 'JW-4', stage: 'Embroidery', reason: '' }), 'JW-4 · Embroidery')
})
check('a step done with pieces still to hand on says so; a line is not waived once making starts', () => {
  const step = { wholeStep: false, complete: true, started: true, total: { ready: 2 } }
  assert.equal(flow.stepStatus(step, true), 'Done, to hand on')
  assert.equal(flow.stepStatus(step, false), 'Done')
  const short = { id: 'm', itemId: 'fab', plannedQty: '5', issuedQty: '5', usedQty: '0', wasteQty: '0', returnedQty: '1' }
  const started = {
    state: 'RELEASED',
    stages: [{ completedAt: null }],
    handover: null,
    works: [{ id: 'w', stageId: 's', cells: [] }],
    jobWorks: [],
  }
  assert.equal(flow.materialActions(started, short).waive, false)
  assert.equal(flow.materialActions({ ...started, works: [] }, short).waive, true)
  // Material given back mid-cutting is issued again: said as such.
  assert.equal(flow.materialActions(started, short).kinds[0], 'ISSUE')
})
check(
  'material still to issue says how many lines, in few words',
  () => {
    const set = releasedSet()
    // Bought and received in full (phase 3), so what is left is issuing it.
    set.materials[0].orders = [orderLine({ qty: 5.2, receivedQty: 5.2 })]
    set.materials.push({
      ...set.materials[0],
      id: 'row-2',
      plannedQty: '7',
      issuedQty: '7',
      warehouseId: 'w1',
      warehouse: { name: 'Example Store' },
    })
    const f = sampleFlow({ ...v2Request(sample()), rounds: [set] })
    assert.equal(f.section, 'Materials')
    assert.equal(
      f.description,
      'Issue the materials, or mark what is not needed, before making starts. 1 of 2 lines still to issue.'
    )
  }
)
check('what each material line can record, and why not', () => {
  const set = releasedSet()
  const line = set.materials[0]
  // The first issue names the store.
  let a = flow.materialActions(set, line)
  assert.deepEqual(a.kinds, ['ISSUE'])
  assert.deepEqual([a.remaining, a.held, a.needsStore, a.why], [5.2, 0, true, ''])
  assert.equal(flow.storeNote(line), '')
  // Issued in part: the store is fixed, the rest is issued from there, and returns go back.
  Object.assign(line, { issuedQty: '3', warehouseId: 'w1', warehouse: { name: 'Example Store' } })
  a = flow.materialActions(set, line)
  assert.deepEqual(a.kinds, ['ISSUE', 'USE', 'RETURN'])
  assert.deepEqual([a.remaining, a.held, a.needsStore], [2.2, 3, false])
  assert.equal(
    flow.storeNote(line),
    'This material was issued from Example Store. Issue the rest from there, and return it there.'
  )
  assert.equal(
    flow.storeNote({ ...line, issuedQty: '0' }),
    'This material is planned from Example Store. Issue it from there.'
  )
  // Making has started: no more issues, only what is held.
  set.stages[0].completedAt = '2026-11-16'
  assert.deepEqual(flow.materialActions(set, line).kinds, ['USE', 'RETURN'])
  assert.match(
    flow.materialActions(set, { ...line, issuedQty: '0' }).why,
    /^Issue materials before making starts/
  )
  // A line with no material picked cannot be issued, and says why.
  const none = flow.materialActions(releasedSet(), { ...line, itemId: null, issuedQty: '0' })
  assert.deepEqual([none.kinds, none.why], [[], flow.NO_ITEM_TEXT])
  // Handed over: frozen.
  assert.match(flow.materialActions({ ...set, handover: {} }, line).why, /handed over/)
  // Fully used: nothing left.
  assert.equal(
    flow.materialActions(set, { ...line, issuedQty: '5.2', usedQty: '5.2' }).why,
    'Issued in full and accounted for.'
  )
})
check('the handover is ready once every colour has ended and one is approved', () => {
  const word = (colour, result) => ({ colour, result, conditions: '', buyerName: 'B', evidence: 'E' })
  // Ready once every colour of the request has ended and one is approved, in whichever round.
  const shared = require('../packages/shared/src/sampleReview.ts')
  const decided = (revision, colour, result) => ({
    revision,
    state: result === 'APPROVED' ? 'APPROVED' : 'REJECTED',
    specification: { colours: [{ colour, sizes: [{ sizeId: 'm', qty: 1 }] }], measurements: [] },
    qc: null,
    decision: { colours: { [colour.toLowerCase()]: word(colour, result) } },
  })
  // Red approved in round 1; Blue made again and rejected in round 2.
  assert.deepEqual(shared.handoverReady([decided(2, 'Blue', 'REJECTED'), decided(1, 'Red', 'APPROVED')]), {
    ready: true,
    approved: ['Red'],
  })
  // Blue still with the buyer: not yet.
  const waiting = { ...decided(2, 'Blue', 'REJECTED'), state: 'SUBMITTED', decision: null }
  assert.equal(shared.handoverReady([waiting, decided(1, 'Red', 'APPROVED')]).ready, false)
  // Nothing approved anywhere: nothing to hand over.
  assert.equal(shared.handoverReady([decided(1, 'Blue', 'REJECTED')]).ready, false)
})
check('the record shows the colour × size grid with its totals', () => {
  const grid = flow.colourGrid(sample(), ['s', 'l', 'm'])
  // In the size run's order, only the sizes made.
  assert.deepEqual(grid.sizeIds, ['l', 'm'])
  assert.deepEqual(
    grid.rows.map((r) => [r.colour, r.qty, r.total]),
    [
      ['White', { m: 2, l: 1 }, 3],
      ['Navy', { m: 1, l: 0 }, 1],
    ]
  )
  assert.deepEqual([grid.cols, grid.total], [{ l: 1, m: 3 }, 4])
  assert.equal(flow.colourSummary(sample()), 'White, Navy · 4 pcs')
  assert.equal(flow.colourSummary({ colours: [] }), 'No colours yet')
  assert.equal(
    flow.colourSummary({ colours: [{ colour: 'Sky', sizes: [{ sizeId: 'm', qty: 1 }] }] }),
    'Sky · 1 pc'
  )
})
check('measurements print as points × sizes, a made size with no target showing empty', () => {
  const spec = sample()
  spec.colours[0].sizes.push({ sizeId: 'xl', qty: 1 })
  const m = flow.measureMatrix(spec, run)
  assert.deepEqual(m.sizeIds, ['m', 'l', 'xl'])
  assert.deepEqual(m.points, [
    { name: 'Chest', tolerance: 1, unit: 'cm', targets: { m: 52, l: 54 } },
    { name: 'Length', tolerance: 1.5, unit: 'cm', targets: { m: 74.5 } },
  ])
})
check('each step says its process, department, where it is done and who does it', () => {
  const lookups = {
    operations: [{ id: 'op-emb', name: 'Embroidery' }],
    departments: [{ id: 'dept-emb', name: 'Embroidery' }],
    contractors: [{ id: 'c1', name: 'Ramesh tailors' }],
    jobWorkers: [{ id: 'sup-emb', name: 'Example Embroidery Works' }],
  }
  const outside = flow.stepFacts(
    {
      operationId: 'op-emb',
      departmentId: 'dept-emb',
      execution: 'OUTSOURCED',
      contractorId: null,
      vendorId: 'sup-emb',
      instructions: ' Logo on the left chest ',
    },
    lookups
  )
  assert.deepEqual(outside, {
    process: 'Embroidery',
    department: 'Embroidery',
    outside: true,
    doneAt: 'Outside unit',
    who: 'Example Embroidery Works',
    instructions: 'Logo on the left chest',
  })
  const floor = flow.stepFacts(
    {
      ...outside,
      operationId: 'op-emb',
      departmentId: 'gone',
      execution: 'IN_HOUSE',
      contractorId: 'c1',
      vendorId: null,
      instructions: null,
    },
    lookups
  )
  assert.deepEqual(
    [floor.doneAt, floor.who, floor.department],
    ['Our floor', 'Ramesh tailors', 'Department no longer in use']
  )
  assert.equal(flow.stepFacts({ ...floor, contractorId: null }, lookups).who, 'Any contractor')
  // A step released before routes named a process has only its name.
  const legacy = flow.stepFacts(
    {
      operationId: null,
      departmentId: null,
      execution: 'IN_HOUSE',
      contractorId: null,
      vendorId: null,
      instructions: null,
    },
    lookups
  )
  assert.deepEqual([legacy.process, legacy.department], ['', ''])
})
check('a line’s material comes from its own row, then the item list', () => {
  const set = releasedSet()
  set.materials[0].item = { name: 'Poplin 40s', code: 'FAB-1', uom: { symbol: 'm' } }
  const items = [{ id: 'btn', code: 'TRM-1', name: 'Horn button 18L', uom: { symbol: 'pcs' } }]
  assert.deepEqual(flow.lineItem({ id: 'row-1', itemId: 'fab' }, set, items), {
    name: 'Poplin 40s',
    code: 'FAB-1',
    uom: 'm',
  })
  // A line of an old round has no id: its row is found by its material.
  assert.equal(flow.lineItem({ itemId: 'fab' }, set, items).name, 'Poplin 40s')
  assert.equal(flow.lineItem({ id: 'new', itemId: 'btn' }, set, items).uom, 'pcs')
  assert.equal(flow.lineItem({ itemId: 'gone' }, set, items).name, 'Material no longer in use')
  assert.equal(flow.lineItem({ itemId: '' }, set, items).name, 'No material picked')
  assert.deepEqual([flow.lineColour(null), flow.lineColour(' Navy ')], ['All colours', 'Navy'])
})
check('every colour of a released round stays on the style', () => {
  const made = { ...releasedSet(), specification: { ...sample(), styleId: 'dev' } }
  const rules = styleRules({ style: devStyle, rounds: [draft('dev'), made], cancelledAt: null })
  assert.deepEqual(rules.sampledColours, ['White', 'Navy'])
  // A round released before the colour grid reads as one colour row (normaliseSpec).
  const old = {
    ...made,
    specification: shared.normaliseSpec({ styleId: 'dev', color: 'Sky', sizes: [], stages: [] }),
  }
  assert.deepEqual(
    styleRules({ style: devStyle, rounds: [old], cancelledAt: null }).sampledColours,
    ['Sky']
  )
})
// ── Phase 2 review fixes ─────────────────────────────────────────────────────
check('a line for every colour and one for a single colour of the same part and material clash', () => {
  // Body / Poplin for every colour, then Body / Poplin for Navy: Navy twice.
  const both = sample()
  both.materials.push(bom({ component: 'Body', itemId: 'fab', colour: 'Navy', qtyPerPiece: 1.3 }))
  const dup = spec2.duplicateLines(both.materials)
  assert.deepEqual([...dup.keys()], [3])
  assert.match(dup.get(3), /^The line for every colour already gives Navy this material/)
  assert.ok(
    shared
      .sampleSpecGaps(both, ctxOf())
      .some((g) => g.section === 'materials' && g.message === `Line 4: ${dup.get(3)}`)
  )
  // The other way round: a colour's own line first, then one for every colour.
  const rev = [
    bom({ component: 'Body', itemId: 'fab', colour: 'White', qtyPerPiece: 1 }),
    bom({ component: 'body', itemId: 'fab', qtyPerPiece: 1 }),
  ]
  const d2 = spec2.duplicateLines(rev)
  assert.deepEqual([...d2.keys()], [1])
  assert.match(d2.get(1), /^White already has its own line of this material for this part/)
  // A colour each, another part, or another material: no clash.
  const fine = [
    bom({ component: 'Body', itemId: 'fab', colour: 'White' }),
    bom({ component: 'Body', itemId: 'fab', colour: 'Navy' }),
    bom({ component: 'Collar', itemId: 'fab' }),
    bom({ component: 'Body', itemId: 'btn' }),
  ]
  assert.equal(spec2.duplicateLines(fine).size, 0)
})
check('a quantity typed by hand still says how much one piece takes', () => {
  const s = sample()
  s.materials[2].qtyPerPiece = 0
  assert.deepEqual(
    shared.sampleSpecGaps(s, ctxOf()).map((g) => g.message),
    ['Line 3: enter how much one piece takes.']
  )
})
check('a point with no target yet asks for its targets, not for a size to pick', () => {
  const s = sample()
  s.measurements.push({ name: 'Sleeve', sizeId: '', target: 0, tolerance: 0, unit: 'cm' })
  s.measurements.push({ name: '', sizeId: 'm', target: 30, tolerance: 0, unit: 'cm' })
  const said = shared
    .sampleSpecGaps(s, ctxOf())
    .filter((g) => g.section === 'measurements')
    .map((g) => g.message)
  assert.ok(said.includes('Sleeve: type its target for each size made.'), said.join(' | '))
  assert.ok(said.includes('Name every measurement point.'))
  assert.ok(!said.some((m) => /pick its size/.test(m)))
})
check('the measurement limit counts points; targets may be every point for every size', () => {
  assert.equal(shared.SAMPLE_MEASURE_MAX_POINTS, 200)
  assert.equal(shared.SAMPLE_MEASURE_MAX_ENTRIES, 6000)
  // 26 points in 8 sizes is 208 targets: a normal chart, nothing to say.
  const sizes8 = ['xs', 's', 'm', 'l', 'xl', '2xl', '3xl', '4xl']
  const points = Array.from({ length: 26 }, (_, i) => ({
    ...spec2.newPoint(),
    name: `Point ${i + 1}`,
    targets: Object.fromEntries(sizes8.map((z) => [z, '50'])),
  }))
  assert.equal(spec2.flattenPoints(points, sizes8).length, 208)
  const chart = { ...sample(), measurements: spec2.flattenPoints(points, sizes8) }
  assert.ok(!shared.sampleSpecGaps(chart, ctxOf()).some((g) => /^Up to/.test(g.message)))
  const many = Array.from({ length: 201 }, (_, i) => ({
    name: `P${i}`,
    sizeId: 'm',
    target: 1,
    tolerance: 0,
    unit: 'cm',
  }))
  assert.ok(
    shared
      .sampleSpecGaps({ ...sample(), measurements: many }, ctxOf())
      .some((g) => g.message === 'Up to 200 measurement points in one round.')
  )
})
check('a line or step with only a pick in it is kept, so nothing goes and the numbers hold', () => {
  const draft = spec2.fromSpec(sample(), { runSizeIds: run })
  const colourOnly = { ...spec2.newLine(), colour: 'Navy' }
  const kept = spec2.toSpec({ ...draft, lines: [colourOnly, ...draft.lines] })
  assert.equal(kept.materials.length, 4)
  assert.equal(kept.materials[0].colour, 'Navy')
  // Read back after the save, it is still a line, and the gaps number it as the grid does.
  assert.equal(spec2.fromSpec(kept, { runSizeIds: run }).lines.length, 4)
  assert.ok(shared.sampleSpecGaps(kept, ctxOf()).some((g) => g.message === 'Line 1: pick the material.'))
  for (const pick of [{ departmentId: 'dept-fin' }, { source: 'BUYER_SUPPLIED' }])
    assert.equal(spec2.blankLine({ ...spec2.newLine(), ...pick }), false)
  assert.equal(spec2.blankLine(spec2.newLine()), true)
  const outside = { ...spec2.newStep(), execution: 'OUTSOURCED' }
  assert.equal(spec2.toSpec({ ...draft, route: [...draft.route, outside] }).route.length, 5)
  assert.equal(spec2.blankStep({ ...spec2.newStep(), departmentId: 'dept-fin' }), false)
  assert.equal(spec2.blankStep(spec2.newStep()), true)
})
check('material from our store is not "a line we buy with no expected rate"', () => {
  const pair = {
    colours: sample().colours,
    materials: [
      // Facing from our own stock: issued at the store's rate, never bought, so no expected rate.
      bom({ component: 'Facing', itemId: 'fab', qtyPerPiece: 0.2, source: 'STORE', estRate: null }),
      // 4 pieces × 7 buttons at 1.5.
      bom({ component: 'Placket', itemId: 'btn', qtyPerPiece: 7, estRate: 1.5 }),
    ],
  }
  assert.deepEqual(spec2.materialCost(pair), { total: 42, unrated: 0 })
})
check('an order raised for a sample opens on the expected rate, else the master rate', () => {
  assert.equal(shared.sampleNeedRate({ estRate: 180 }, ''), '180')
  assert.equal(shared.sampleNeedRate({ estRate: 2.375 }, '3'), '2.375')
  // No expected rate (or none above nothing): the Items master's rate, which may be none.
  assert.equal(shared.sampleNeedRate({ estRate: null }, '175'), '175')
  assert.equal(shared.sampleNeedRate({ estRate: 0 }, '12'), '12')
  assert.equal(shared.sampleNeedRate({ estRate: null }, ''), '')
})
check('material the buyer sends is not in the estimated cost, and takes no rate', () => {
  const pair = {
    colours: sample().colours,
    materials: [
      // 4 pieces × 1.3 m the buyer sends, rated 180 all the same: not ours to pay.
      bom({ component: 'Body', itemId: 'fab', qtyPerPiece: 1.3, source: 'BUYER_SUPPLIED', estRate: 180 }),
      // 4 pieces × 7 buttons at 1.5.
      bom({ component: 'Placket', itemId: 'btn', qtyPerPiece: 7, estRate: 1.5 }),
    ],
  }
  assert.deepEqual(spec2.materialCost(pair), { total: 42, unrated: 0 })
  assert.equal(spec2.lineCost(pair.materials[0], pair), null)
  // A buyer line with no rate is not one "with no expected rate".
  pair.materials[0].estRate = null
  assert.deepEqual(spec2.materialCost(pair), { total: 42, unrated: 0 })
  const fab = { id: 'fab', departmentId: 'dept-cut', standardRate: 180 }
  const sent = spec2.lineWithItem({ ...spec2.newLine(), source: 'BUYER_SUPPLIED' }, fab)
  assert.equal(sent.estRate, '')
  const bought = spec2.lineWithItem(spec2.newLine(), fab)
  assert.equal(bought.estRate, '180')
  // Switched to the buyer, the filled-in rate goes; a typed one stays; bought again, it comes back.
  assert.equal(spec2.lineWithSource(bought, 'BUYER_SUPPLIED', fab).estRate, '')
  assert.equal(spec2.lineWithSource({ ...bought, estRate: '175' }, 'BUYER_SUPPLIED', fab).estRate, '175')
  assert.equal(spec2.lineWithSource(sent, 'PURCHASE', fab).estRate, '180')
  assert.equal(spec2.lineWithSource(sent, 'PURCHASE', fab).source, 'PURCHASE')
  assert.equal(spec2.MATERIAL_COST_LABEL, 'Estimated cost of what we buy')
})
check('rates show in full, to 4 places, the same on screen and on paper', () => {
  assert.equal(spec2.rateFigure(0.0125), '0.0125')
  assert.equal(spec2.rateFigure(1250), '1,250.00')
  assert.equal(spec2.rateFigure(3604.5), '3,604.50')
})
const liveMasters = () => ({
  items: ['fab', 'btn', 'lab'].map((id) => ({ id })),
  operations: ['op-cut', 'op-sti', 'op-emb', 'op-qc'].map((id) => ({ id })),
  departments: ['dept-cutting', 'dept-stitching', 'dept-other', 'dept-qc'].map((id) => ({ id })),
  contractors: [{ id: 'tailor' }],
  jobWorkers: [{ id: 'sup-emb' }],
})
check('anything switched off in the masters since it was picked is a gap, by line and step', () => {
  assert.deepEqual(spec2.masterGaps(sample(), liveMasters()), [])
  assert.deepEqual(spec2.releaseGaps(sample(), ctxOf(), liveMasters()), [])
  const off = sample()
  off.materials[1].departmentId = 'dept-old'
  off.route[1].contractorId = 'tailor-gone'
  const live = liveMasters()
  live.items = live.items.filter((i) => i.id !== 'lab')
  live.operations = live.operations.filter((o) => o.id !== 'op-emb')
  live.jobWorkers = []
  assert.deepEqual(
    spec2.masterGaps(off, live).map((g) => [g.section, g.message]),
    [
      ['materials', 'Line 2: its department is no longer in use. Pick another, or leave it blank for the item’s own.'],
      ['materials', 'Line 3: Neck uses a material that is no longer in use. Pick another.'],
      ['route', 'Step 2: that contractor is no longer in use. Pick another.'],
      ['route', 'Step 3: that process is no longer in use. Pick another.'],
      ['route', 'Step 3: that outside unit is no longer in use. Pick another.'],
    ]
  )
  // The review lists them too, so it never says Ready while every save would be refused.
  assert.equal(spec2.releaseGaps(off, ctxOf(), live).length, 5)
  // A process in use whose department was switched off: pick another process.
  live.departments = live.departments.filter((d) => d.id !== 'dept-stitching')
  assert.ok(
    spec2
      .masterGaps(sample(), { ...liveMasters(), departments: live.departments })
      .some((g) => g.message === 'Step 2: its process’s department is no longer in use. Pick another process.')
  )
})
check('a step with a process is done by that process’s department, however it was saved', () => {
  const s = sample()
  // Embroidery given another department, as a round saved before the rule could be.
  s.route[2].departmentId = 'dept-fin'
  const ops = [
    { id: 'op-cut', departmentId: 'dept-cutting' },
    { id: 'op-sti', departmentId: 'dept-stitching' },
    { id: 'op-emb', departmentId: 'dept-emb' },
    { id: 'op-qc', departmentId: 'dept-qc' },
  ]
  const d = spec2.fromSpec(s, { runSizeIds: run, operations: ops })
  assert.equal(d.route[2].departmentId, 'dept-emb')
  // Opened, it is no change to save; the next save sends the process's department.
  const saved = spec2.toSpec(spec2.fromSpec(s, { runSizeIds: run, operations: ops }))
  assert.equal(spec2.changedTabs(spec2.toSpec(d), saved).route, false)
  assert.equal(spec2.toSpec(d).route[2].departmentId, 'dept-emb')
  // A step with no process keeps its own; without the list nothing changes.
  const legacy = { ...s, route: [{ ...s.route[0], operationId: '', departmentId: 'dept-x' }] }
  assert.equal(
    spec2.fromSpec(legacy, { runSizeIds: run, operations: ops }).route[0].departmentId,
    'dept-x'
  )
  assert.equal(spec2.fromSpec(s, { runSizeIds: run }).route[2].departmentId, 'dept-fin')
})
check('the picker keeps what was found or added, and a round’s own materials in use', () => {
  const a = {
    id: 'a',
    code: 'FAB-1',
    name: 'Poplin',
    type: 'RAW_MATERIAL',
    uom: null,
    departmentId: null,
    standardRate: null,
  }
  const b = { ...a, id: 'b', code: 'TRM-9', name: 'Horn button' }
  assert.deepEqual(
    spec2.mergeItems([a], [b, a]).map((i) => i.id),
    ['b', 'a']
  )
  const list = [a]
  assert.equal(spec2.mergeItems(list, [a]), list)
  assert.equal(spec2.itemNamed([a, b], ' horn BUTTON ').id, 'b')
  assert.equal(spec2.itemNamed([a, b], 'trm-9').id, 'b')
  assert.equal(spec2.itemNamed([a, b], 'Horn'), undefined)
  const set = releasedSet()
  set.materials[0].item = {
    id: 'fab',
    code: 'FAB-1',
    name: 'Poplin 40s',
    type: 'RAW_MATERIAL',
    isActive: true,
    departmentId: 'dept-cut',
    standardRate: '180.0000',
    uom: { id: 'u-m', name: 'Metre', symbol: 'm' },
  }
  // One switched off since is not offered: the line says so instead.
  set.materials.push({
    ...set.materials[0],
    id: 'row-2',
    itemId: 'old',
    item: { ...set.materials[0].item, id: 'old', isActive: false },
  })
  assert.deepEqual(flow.roundItems(set), [
    {
      id: 'fab',
      code: 'FAB-1',
      name: 'Poplin 40s',
      type: 'RAW_MATERIAL',
      uom: { id: 'u-m', code: 'm', name: 'Metre', symbol: 'm' },
      departmentId: 'dept-cut',
      standardRate: 180,
    },
  ])
})
// ── Sourcing (phase 3) ────────────────────────────────────────────────────────
check('Sourcing comes between the specification and material preparation', () => {
  assert.deepEqual(
    SAMPLE_SECTIONS.map((s) => s.key),
    ['Brief', 'Technical', 'Sourcing', 'Materials', 'Making', 'Quality', 'Buyer review', 'Costing', 'Handover']
  )
})
check('a line’s buying is read off its orders, a line closed short counting what arrived', () => {
  const bought = { source: 'PURCHASE', itemId: 'fab', plannedQty: '5', issuedQty: '0' }
  assert.deepEqual(flow.lineSourcing({ ...bought, orders: [] }), {
    required: 5,
    ordered: 0,
    received: 0,
    toBuy: 5,
    status: 'TO_ORDER',
  })
  assert.equal(flow.lineSourcing({ ...bought, orders: [orderLine({ qty: 3 })] }).status, 'TO_ORDER')
  assert.equal(flow.lineSourcing({ ...bought, orders: [orderLine({ qty: 6 })] }).status, 'ON_ORDER')
  const short = flow.lineSourcing({
    ...bought,
    orders: [orderLine({ qty: 5, receivedQty: 4, shortClosed: true })],
  })
  assert.deepEqual([short.ordered, short.received, short.toBuy, short.status], [4, 4, 1, 'TO_ORDER'])
  assert.equal(
    flow.lineSourcing({ ...bought, orders: [orderLine({ qty: 5, receivedQty: 5 })] }).status,
    'RECEIVED'
  )
  assert.equal(flow.lineSourcing({ ...bought, issuedQty: '5', orders: [] }).status, 'ISSUED')
  assert.equal(flow.lineSourcing({ ...bought, source: 'BUYER_SUPPLIED', orders: [] }).status, 'BUYER')
  assert.equal(flow.lineSourcing({ ...bought, itemId: null, orders: [] }).status, 'NO_ITEM')
  // An older reply without orders reads as nothing ordered.
  assert.equal(flow.lineSourcing(bought).toBuy, 5)
})
check('a released round with material to buy opens Sourcing, then Materials once it has arrived', () => {
  const r = {
    id: 'buy',
    revision: 1,
    state: 'RELEASED',
    specification: specOf({ colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] }] }),
    stages: [{ id: 's1', name: 'Cutting', completedAt: null, doneQty: null }],
    qc: null,
    handover: null,
    materials: [
      {
        id: 'fab',
        source: 'PURCHASE',
        itemId: 'fab',
        plannedQty: '5',
        issuedQty: '0',
        usedQty: '0',
        wasteQty: '0',
        returnedQty: '0',
        orders: [],
      },
      {
        id: 'btn',
        source: 'PURCHASE',
        itemId: 'btn',
        plannedQty: '12',
        issuedQty: '0',
        usedQty: '0',
        wasteQty: '0',
        returnedQty: '0',
        orders: [orderLine({ qty: 12 })],
      },
      {
        id: 'lbl',
        source: 'BUYER_SUPPLIED',
        itemId: 'lbl',
        plannedQty: '2',
        issuedQty: '0',
        usedQty: '0',
        wasteQty: '0',
        returnedQty: '0',
        orders: [],
      },
    ],
  }
  const req = { styleId: 'style-1', rounds: [r], cancelledAt: null }
  let f = sampleFlow(req)
  assert.equal(f.section, 'Sourcing')
  assert.equal(f.title, 'Buy the sample’s material')
  assert.equal(
    f.description,
    '1 material line still to order. 1 line on order, not all received yet. Raise a purchase order for what is still to buy; it is delivered to the sample store.'
  )
  assert.deepEqual(flow.buyingOpen(r).map((m) => m.id), ['fab', 'btn'])
  assert.equal(f.steps.find((s) => s.key === 'Sourcing').status, 'Current')
  r.materials[0].orders = [orderLine({ qty: 5 })]
  f = sampleFlow(req)
  assert.equal(f.title, 'Receive the sample’s material')
  assert.match(f.description, /^2 lines on order, not all received yet. Receive it into the sample store/)
  r.materials[0].orders = [orderLine({ qty: 5, receivedQty: 5 })]
  r.materials[1].orders = [orderLine({ qty: 12, receivedQty: 12 })]
  f = sampleFlow(req)
  // What the buyer sends is not bought: with the rest received, preparation is next.
  assert.equal(f.section, 'Materials')
  assert.equal(f.steps.find((s) => s.key === 'Sourcing').status, 'Complete')
  // A draft buys nothing yet.
  assert.deepEqual(flow.buyingOpen({ ...r, state: 'DRAFT' }), [])
})
check('an order is listed with its supplier and how much of it has come', () => {
  assert.equal(flow.orderSummary(orderLine(), 'm'), 'PO/26-27/0007 · Example Fabric Mill · 5 m on order')
  assert.equal(
    flow.orderSummary(orderLine({ receivedQty: 2 }), 'm'),
    'PO/26-27/0007 · Example Fabric Mill · 2 of 5 m received'
  )
  assert.equal(
    flow.orderSummary(orderLine({ receivedQty: 4, shortClosed: true }), 'm'),
    'PO/26-27/0007 · Example Fabric Mill · 4 m received, rest not coming'
  )
  assert.equal(
    flow.orderSummary(orderLine({ status: 'CANCELLED', receivedQty: 3, cancelled: true }), 'm'),
    'PO/26-27/0007 · Example Fabric Mill · 3 m received, order cancelled'
  )
  // An order still a draft has not reached the supplier, and says so.
  assert.equal(
    flow.orderSummary(orderLine({ status: 'DRAFT' }), 'm'),
    'PO/26-27/0007 · Example Fabric Mill · 5 m on order · draft, not sent yet'
  )
  assert.match(
    flow.sourcingText([
      { source: 'PURCHASE', itemId: 'f', plannedQty: '5', issuedQty: '0', orders: [orderLine({ status: 'DRAFT' })] },
    ]),
    /1 order still a draft: send it to the supplier from Purchase./
  )
  // Material already issued to the line is not bought again.
  assert.equal(
    flow.lineSourcing({ source: 'PURCHASE', itemId: 'f', plannedQty: '5', issuedQty: '3', orders: [] }).toBuy,
    2
  )
  // A cancelled order counts for what came before it was called off.
  assert.equal(
    flow.lineSourcing({ source: 'PURCHASE', itemId: 'f', plannedQty: '5', issuedQty: '0', orders: [orderLine({ receivedQty: 3, cancelled: true })] }).toBuy,
    2
  )
  assert.equal(flow.SOURCING_STATUS_LABEL.BUYER, 'Buyer sends it')
})
// ── The request's own material (phase 4) ─────────────────────────────────────
check('a line of the round being made is read from the request’s pool when the server sends it', () => {
  const bought = { id: 'fab', source: 'PURCHASE', itemId: 'fab', plannedQty: '5', issuedQty: '0', orders: [] }
  const r = { id: 'r2', state: 'RELEASED', materials: [bought] }
  const req = {
    rounds: [r],
    pool: {
      stores: [{ itemId: 'fab', warehouseId: 'w', received: 1, issued: 0, closed: 0, available: 1 }],
      lines: { fab: { remaining: 5, fromPool: 1, awaited: 0, toBuy: 4 } },
      buyerStock: { lbl: 3 },
      buyerStores: [{ itemId: 'lbl', warehouseId: 'w', available: 3 }],
      toBuyByItem: { fab: 4 },
    },
  }
  assert.deepEqual(flow.coverOf(req, r, bought), { remaining: 5, fromPool: 1, awaited: 0, toBuy: 4 })
  assert.equal(flow.lineSourcing(bought, flow.coverOf(req, r, bought)).toBuy, 4)
  assert.equal(flow.lineSourcing(bought, { remaining: 5, fromPool: 5, awaited: 0, toBuy: 0 }).status, 'RECEIVED')
  assert.equal(flow.lineSourcing(bought, { remaining: 5, fromPool: 2, awaited: 3, toBuy: 0 }).status, 'ON_ORDER')
  assert.equal(flow.lineSourcing(bought, { remaining: 0, fromPool: 0, awaited: 0, toBuy: 0 }).status, 'ISSUED')
  assert.equal(flow.lineSourcing({ ...bought, waivedAt: '2026-11-17' }).status, 'WAIVED')
  assert.equal(flow.SOURCING_STATUS_LABEL.RECEIVED, 'Ready to issue')
  // An older round is not covered: it is read from its own orders.
  assert.equal(flow.coverOf({ ...req, rounds: [{ id: 'r3' }, r] }, r, bought), null)
  // What may be issued: the pool in that store, or the buyer's own stock.
  assert.equal(flow.issueCap(req, bought, 'w'), 1)
  assert.equal(flow.issueCap(req, bought, 'other'), 0)
  assert.equal(flow.issueCap(req, { source: 'BUYER_SUPPLIED', itemId: 'lbl' }, 'w'), 3)
  assert.equal(flow.issueCap(req, { source: 'BUYER_SUPPLIED', itemId: 'lbl' }, 'other'), 0)
  assert.deepEqual(flow.buyingOpen(r, req).map((m) => m.id), ['fab'])
})
check('a waived line holds nothing back, and is offered to waive only before making', () => {
  const r = {
    state: 'RELEASED',
    stages: [{ completedAt: null }],
    handover: null,
    materials: [],
  }
  const short = { id: 'm', itemId: 'fab', plannedQty: '5', issuedQty: '0', usedQty: '0', wasteQty: '0', returnedQty: '0' }
  let a = flow.materialActions(r, short)
  assert.equal(a.waive, true)
  assert.equal(a.unwaive, false)
  a = flow.materialActions(r, { ...short, waivedAt: '2026-11-17', waivedReason: 'Buyer dropped it' })
  assert.deepEqual(a.kinds, [])
  assert.equal(a.why, 'Not needed: Buyer dropped it.')
  assert.equal(a.unwaive, true)
  assert.equal(flow.materialActions({ ...r, stages: [{ completedAt: '2026-11-17' }] }, short).waive, false)
  assert.equal(flow.materialActions(r, { ...short, issuedQty: '5' }).waive, false)
  // The making gate passes a waived line by.
  const released = { ...r, materials: [{ ...short, waivedAt: '2026-11-17' }] }
  assert.equal(makingBlocker(released), '')
  assert.match(makingBlocker({ ...r, materials: [short] }), /mark what is not needed/)
})
check('leftovers are closed out once the buyer has decided or the request is cancelled', () => {
  const pool = {
    stores: [
      { itemId: 'fab', warehouseId: 'w', received: 5, issued: 4, closed: 0, available: 1 },
      { itemId: 'btn', warehouseId: 'w', received: 12, issued: 0, closed: 12, available: 0 },
    ],
    lines: {},
    buyerStock: {},
    toBuyByItem: {},
  }
  assert.deepEqual(flow.leftovers({ pool }).map((s) => s.itemId), ['fab'])
  assert.match(flow.leftoverText({ pool }), /^1 material bought for this request is still in the sample store/)
  assert.equal(flow.leftoverText({ pool: null }), '')
  assert.match(flow.closeOutBlocker({ cancelledAt: null, rounds: [{ state: 'RELEASED', handover: null }] }), /buyer has decided/)
  assert.equal(flow.closeOutBlocker({ cancelledAt: null, rounds: [{ state: 'APPROVED', handover: null }] }), '')
  assert.equal(flow.closeOutBlocker({ cancelledAt: '2026-11-17', rounds: [{ state: 'RELEASED', handover: null }] }), '')
  // An approved round with leftovers says so as its next action.
  const approved = {
    id: 'a',
    revision: 1,
    state: 'APPROVED',
    specification: specOf({ colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] }] }),
    stages: [],
    materials: [],
    qc: { passed: true },
    handover: null,
  }
  // Before the handover it is said alongside the handover; once accepted, it is the next action.
  let f = sampleFlow({ styleId: 's', rounds: [approved], cancelledAt: null, pool, costFinalisedAt: '2026-11-21' })
  assert.equal(f.section, 'Handover')
  assert.match(f.description, /1 material bought for this request is still in the sample store/)
  // Costs still open: what is left is closed out first, then the costs.
  f = sampleFlow({ styleId: 's', rounds: [approved], cancelledAt: null, pool })
  assert.deepEqual([f.section, f.title], ['Materials', 'Close out what is left in the sample store'])
  assert.match(flow.finaliseBlocker({ rounds: [approved], cancelledAt: null, pool }), /^Round 1 is still being made/)
  const made = { ...approved, stages: [{ id: 'cut', sequence: 1, name: 'Cutting', execution: 'IN_HOUSE', wholeStep: true, doneQty: 2, rejectedQty: 0, completedAt: '2026-11-20' }] }
  // A leftover in the sample store does not stop the costs being finalised: it is not counted.
  assert.equal(flow.finaliseBlocker({ rounds: [made], cancelledAt: null, pool }), '')
  assert.equal(flow.finaliseBlocker({ rounds: [made], cancelledAt: null, pool: null }), '')
  assert.match(flow.finaliseBlocker({ rounds: [{ ...made, state: 'DRAFT' }], cancelledAt: null, pool: null }), /still being prepared/)
  // Cancelled: costed as it stopped, held material still accounted for first.
  const holding = { ...approved, materials: [{ id: 'h', itemId: 'fab', issuedQty: '2', usedQty: '1', wasteQty: '0', returnedQty: '0' }] }
  assert.match(flow.finaliseBlocker({ rounds: [holding], cancelledAt: '2026-11-17', pool: null }), /^Round 1 still holds material/)
  assert.equal(flow.finaliseBlocker({ rounds: [approved], cancelledAt: '2026-11-17', pool: null }), '')
  assert.equal(flow.finaliseBlocker({ rounds: [approved], cancelledAt: null, costFinalisedAt: '2026-11-21' }), 'The costs are finalised.')
  f = sampleFlow({
    styleId: 's',
    rounds: [{ ...approved, handover: { acceptedAt: '2026-11-17' } }],
    cancelledAt: null,
    pool,
  })
  assert.equal(f.section, 'Materials')
  assert.equal(f.title, 'Close out what is left in the sample store')
  const cancelled = sampleFlow({ styleId: 's', rounds: [approved], cancelledAt: '2026-11-17', cancelReason: 'Dropped', pool })
  assert.match(cancelled.description, /^Dropped. 1 material bought for this request is still in the sample store/)
  // A line returned before making is issued again; a waived one counts as prepared.
  const back = { id: 'm', itemId: 'fab', plannedQty: '5', issuedQty: '5', usedQty: '0', wasteQty: '0', returnedQty: '1' }
  const open = { state: 'RELEASED', stages: [{ completedAt: null }], handover: null, materials: [] }
  assert.deepEqual(flow.materialActions(open, back).kinds, ['ISSUE', 'USE', 'RETURN'])
  assert.equal(flow.materialActions(open, back).remaining, 1)
  // A line issued from a general store before sample stores is not issued from it again.
  const legacy = { ...back, issuedQty: '2', returnedQty: '0', warehouseId: 'g', warehouse: { name: 'Example Store', purpose: 'GENERAL' } }
  assert.deepEqual(flow.materialActions(open, legacy).kinds, ['USE', 'RETURN'])
  assert.match(flow.materialActions(open, { ...legacy, issuedQty: '2', usedQty: '2' }).why, /^Issued from Example Store/)
  // Once nothing of it is out, it is issued again, from a sample store it picks.
  const settled = flow.materialActions(open, { ...legacy, returnedQty: '2' })
  assert.deepEqual([settled.kinds[0], settled.needsStore], ['ISSUE', true])
  // The buyer's material: no more than this line still plans for, and what is in that store.
  const buyerReq = { pool: { buyerStores: [{ itemId: 'lbl', warehouseId: 'w', available: 10 }] } }
  assert.equal(flow.issueCap(buyerReq, { source: 'BUYER_SUPPLIED', itemId: 'lbl', plannedQty: '4', issuedQty: '1', returnedQty: '0' }, 'w'), 3)
  assert.equal(flow.eventLabel('WAIVE_MATERIAL', { undo: true }), 'Line needed again')
  assert.equal(flow.eventLabel('CLOSE_MATERIAL'), 'Leftover material closed out')
})
// The order form and the receipt: a sample's lines, named and stored apart (phase 3).
const lines = require('../apps/web/src/components/purchase/sampleLines.ts')
check('an order line bought for a sample is named by its request, part and colour', () => {
  assert.equal(
    lines.sampleLineLabel({ requestNumber: 'SMP-2627-0012', component: 'Body', colour: null, itemName: 'Pique' }),
    'SMP-2627-0012 · Body'
  )
  assert.equal(
    lines.sampleLineLabel({ requestNumber: 'SMP-2627-0012', component: 'Collar', colour: 'White', itemName: 'Rib' }),
    'SMP-2627-0012 · Collar (White)'
  )
  assert.equal(
    lines.sampleLineLabel({ requestNumber: 'SMP-1', component: '  ', colour: null, itemName: 'Thread' }),
    'SMP-1 · Thread'
  )
  assert.equal(
    lines.sampleLabelOf({ component: 'Cuff', colour: 'Navy', round: { request: { number: 'SMP-9' } } }, 'Rib'),
    'SMP-9 · Cuff (Navy)'
  )
})
check('the order’s reference names each sample once and fits its box', () => {
  assert.equal(lines.sampleReference([]), '')
  assert.equal(
    lines.sampleReference([{ requestNumber: 'SMP-1' }, { requestNumber: 'SMP-1' }, { requestNumber: 'SMP-2' }]),
    'Sample SMP-1, SMP-2'
  )
  const many = Array.from({ length: 12 }, (_, i) => ({ requestNumber: `SMP-2627-${String(i).padStart(4, '0')}` }))
  const ref = lines.sampleReference(many)
  assert.ok(ref.length <= 100 && /\+\d+ more$/.test(ref), ref)
})
check('a receipt offers a sample line only sample stores, and any other line only the rest', () => {
  const stores = [
    { id: 'a', name: 'Store' },
    { id: 'b', name: 'Fabric', purpose: 'GENERAL' },
    { id: 'c', name: 'Sample room', purpose: 'SAMPLING' },
  ]
  assert.deepEqual(lines.storesForLine(stores, true).map((x) => x.id), ['c'])
  assert.deepEqual(lines.storesForLine(stores, false).map((x) => x.id), ['a', 'b'])
  const fallback = (l) => (l.find((w) => w.name === 'Store') ?? l[0])?.id ?? ''
  assert.equal(lines.defaultStoreFor(stores, true, 'b', fallback), 'c')
  assert.equal(lines.defaultStoreFor(stores, true, 'c', fallback), 'c')
  assert.equal(lines.defaultStoreFor(stores, false, 'c', fallback), 'a')
  assert.equal(lines.defaultStoreFor(stores, false, 'b', fallback), 'b')
  assert.equal(lines.defaultStoreFor(stores, false, null, fallback), 'a')
  assert.equal(lines.defaultStoreFor([stores[0]], true, null, fallback), '')
})
check('a reason is asked only when more is ordered than the sample still needs', () => {
  assert.equal(lines.needsOverReason(5, null), false)
  assert.equal(lines.needsOverReason(5, undefined), false)
  assert.equal(lines.needsOverReason(5, 5), false)
  assert.equal(lines.needsOverReason(2.0004, 2), false)
  assert.equal(lines.needsOverReason(2.001, 2), true)
  assert.equal(lines.needsOverReason(6, 5), true)
})
// ── Material from our own stores (1 Dec 2026) ───────────────────────────────
check('a material can come from our store', () => {
  assert.deepEqual([...shared.SAMPLE_MATERIAL_SOURCES], ['PURCHASE', 'BUYER_SUPPLIED', 'STORE'])
  assert.equal(shared.SAMPLE_MATERIAL_SOURCE_LABEL.STORE, 'From our store')
})
check('store material is costed at what the store issued it at', () => {
  const cost = require('../packages/shared/src/sampleCost.ts')
  const sheet = cost.sampleCostSheet({
    id: 'req',
    number: 'SMP-9',
    title: 'Shirt',
    customer: { name: 'Buyer' },
    buyerStyleRef: null,
    style: null,
    rounds: [
      {
        id: 'r1',
        revision: 1,
        state: 'QC_PASSED',
        specification: { milestone: 'Proto', colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] }] },
        stages: [
          { id: 'cut', sequence: 1, name: 'Cutting', execution: 'IN_HOUSE', departmentId: null, wholeStep: true, doneQty: 2, rejectedQty: 0, completedAt: '2026-12-01', labourAmount: '0' },
        ],
        jobWorks: [],
        dispatches: [],
        materials: [
          // Taken from a main store at ₹75; the same fabric was also bought for this request at ₹100.
          { id: 'm1', itemId: 'fab', component: 'Body', colour: null, source: 'STORE', usedQty: '2', wasteQty: '0', issuedQty: '2', issuedValue: '150', item: { code: 'fab', name: 'fab', uom: { symbol: 'm' } } },
        ],
      },
    ],
    charges: [],
    orders: [{ itemId: 'fab', qty: 2, receivedQty: 2, amount: 200 }],
  })
  const line = sheet.rounds[0].materials[0]
  assert.equal(line.basis, 'STORE')
  assert.equal(line.rate, 75)
  assert.equal(line.amount, 150)
})
check('an old spec keeps its sources', () => {
  const spec = shared.normaliseSpec({
    colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 1 }] }],
    materials: [
      { itemId: 'a', source: 'PURCHASE' },
      { itemId: 'b', source: 'BUYER_SUPPLIED' },
      { itemId: 'c', source: 'STORE' },
      { itemId: 'd', source: 'SOMETHING_ELSE' },
    ],
  })
  assert.deepEqual(
    spec.materials.map((m) => m.source),
    ['PURCHASE', 'BUYER_SUPPLIED', 'STORE', 'PURCHASE']
  )
})
check('a store line is capped by its plan', () => {
  const line = { source: 'STORE', itemId: 'fab', plannedQty: '5', issuedQty: '2', returnedQty: '0.5' }
  assert.equal(flow.issueCap({ pool: null }, line, 'main-store'), 3.5)
  assert.equal(flow.issueCap({ pool: null }, { ...line, issuedQty: '5', returnedQty: '0' }, 'main-store'), 0)
})
check('a store line issues again from its main store', () => {
  const released = { state: 'RELEASED', stages: [], handover: null }
  const line = {
    id: 's1', itemId: 'fab', source: 'STORE', plannedQty: '5', issuedQty: '2', returnedQty: '0', usedQty: '0', wasteQty: '0',
    warehouseId: 'main', warehouse: { id: 'main', name: 'Main Store', purpose: 'GENERAL' }, waivedAt: null,
  }
  assert.deepEqual(flow.materialActions(released, line).kinds, ['ISSUE', 'USE', 'RETURN'])
  // An old bought line tied to a general store still returns there first.
  assert.deepEqual(flow.materialActions(released, { ...line, source: 'PURCHASE' }).kinds, ['USE', 'RETURN'])
})
check('a store line needs nothing bought', () => {
  const s = flow.lineSourcing({ source: 'STORE', itemId: 'fab', plannedQty: '2', issuedQty: '0', orders: [] })
  assert.deepEqual([s.status, s.toBuy], ['STORE', 0])
  assert.equal(flow.SOURCING_STATUS_LABEL.STORE, 'From our store')
})
// Sampling as a menu of sections with tabs (11 Dec 2026), as Inventory is.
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
check('Ctrl+K offers sampling screens only with Sampling on, and Cost Sheets only to those who see costs', () => {
  assert.deepEqual(sections.samplingScreens(false, true), [])
  const hrefs = (list) => list.map((t) => t.href)
  assert.ok(!hrefs(sections.samplingScreens(true, false)).includes(sections.COST_SHEETS_HREF))
  assert.ok(hrefs(sections.samplingScreens(true, false)).includes('/sampling/requests'))
  assert.ok(hrefs(sections.samplingScreens(true, true)).includes(sections.COST_SHEETS_HREF))
})
// The page trail names the last step of an address in words, but keeps a document number as written.
const { wordsOf } = require('../apps/web/src/components/layout/trailWords.ts')
check('the page trail keeps a sample number as written', () => {
  assert.equal(wordsOf('SMP-2627-0001'), 'SMP-2627-0001')
  assert.equal(wordsOf('PO-2627-0012'), 'PO-2627-0012')
  assert.equal(wordsOf('opening-stock'), 'Opening stock')
  assert.equal(wordsOf('in-progress'), 'In progress')
  assert.equal(wordsOf('cmxiju73e000613uc7kymdfix'), 'Details')
  assert.equal(wordsOf('42'), 'Details')
})
check('a sample has its own address, step and round optional', () => {
  assert.equal(flow.sampleHref('SMP-2627-0001'), '/sampling/requests/SMP-2627-0001')
  assert.equal(flow.sampleHref('SMP-2627-0001', { step: 'Buyer review' }), '/sampling/requests/SMP-2627-0001?step=Buyer+review')
  assert.equal(flow.sampleHref('SMP-2627-0001', { step: 'Making', round: 2 }), '/sampling/requests/SMP-2627-0001?step=Making&round=2')
  assert.equal(flow.sampleHref('A/B 1'), '/sampling/requests/A%2FB%201')
})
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
// Final review: Back from a sample keeps the register's search, page and switch.
check('the register keeps its search, page and switch in the address', () => {
  assert.deepEqual(flow.registerParams('q=shirt&page=3&cancelled=hide'), { q: 'shirt', page: 3, showCancelled: false, due: '' })
  assert.deepEqual(flow.registerParams(''), { q: '', page: 1, showCancelled: true, due: '' })
  assert.deepEqual(flow.registerParams('page=abc'), { q: '', page: 1, showCancelled: true, due: '' })
  assert.equal(flow.registerSearch({ q: 'shirt', page: 3, showCancelled: false, due: '' }), 'q=shirt&page=3&cancelled=hide')
  assert.equal(flow.registerSearch({ q: '', page: 1, showCancelled: true, due: '' }), '')
})
// The dashboard's late and due-this-week figures open All filtered (11 Dec 2026).
check('the register keeps a due filter in the address: late, or due this week', () => {
  assert.equal(flow.registerParams('due=late').due, 'late')
  assert.equal(flow.registerParams('due=week').due, 'week')
  assert.equal(flow.registerParams('due=tomorrow').due, '')
  assert.equal(flow.registerSearch({ q: '', page: 1, showCancelled: true, due: 'week' }), 'due=week')
})
check('back from a sample returns to the list it came from, never outside Sampling', () => {
  assert.equal(flow.backTarget('/sampling/in-progress?q=navy&page=2'), '/sampling/in-progress?q=navy&page=2')
  assert.equal(flow.backTarget(null), '/sampling/requests')
  assert.equal(flow.backTarget('https://example.com/x'), '/sampling/requests')
  assert.equal(flow.backTarget('//example.com/sampling/x'), '/sampling/requests')
  assert.equal(flow.backTarget('/sampling/requests/SMP-2627-0001'), '/sampling/requests')
  assert.equal(flow.backTarget('/purchase/orders'), '/sampling/requests')
})
// The register as a table, one field a column, as the purchase lists are (11 Dec 2026).
check('a request state has one badge colour, wherever it shows', () => {
  assert.equal(flow.stateBadge('APPROVED'), 'badge-success')
  assert.equal(flow.stateBadge('QC_PASSED'), 'badge-success')
  assert.equal(flow.stateBadge('DRAFT'), 'badge-neutral')
  assert.equal(flow.stateBadge('RELEASED'), 'badge-info')
  assert.equal(flow.stateBadge('CHANGES_REQUIRED'), 'badge-warning')
  assert.equal(flow.stateBadge('QC_FAILED'), 'badge-danger')
  assert.equal(flow.stateBadge('RELEASED', true), 'badge-danger')
})
check('a request is late once its required date has passed, until handed over or cancelled', () => {
  const today = new Date('2026-12-11T10:00:00')
  const row = (over) => ({ requiredAt: '2026-12-10T00:00:00.000Z', cancelledAt: null, rounds: [{ handover: null }], ...over })
  assert.equal(flow.isLate(row({}), today), true)
  assert.equal(flow.isLate(row({ requiredAt: '2026-12-11T00:00:00.000Z' }), today), false)
  assert.equal(flow.isLate(row({ requiredAt: null }), today), false)
  assert.equal(flow.isLate(row({ cancelledAt: '2026-12-01T00:00:00.000Z' }), today), false)
  assert.equal(flow.isLate(row({ rounds: [{ handover: { acceptedAt: null } }] }), today), false)
})
check('the register always shows the request, its buyer and where it stands', () => {
  const locked = flow.REGISTER_COLUMNS.filter((c) => c.locked).map((c) => c.key)
  assert.deepEqual(locked, ['number', 'title', 'buyer', 'status'])
  const keys = flow.REGISTER_COLUMNS.map((c) => c.key)
  for (const k of ['brand', 'buyerRef', 'buyerStyleRef', 'style', 'owner', 'requiredAt', 'round', 'next'])
    assert.ok(keys.includes(k), k)
  assert.deepEqual(flow.REGISTER_HIDDEN_BY_DEFAULT, ['season', 'garment', 'createdAt'])
})
check('Style No: named so, "Not made yet" until the style is made, and first in the next action (14 Dec 2026)', () => {
  assert.equal(flow.REGISTER_COLUMNS.find((c) => c.key === 'style').label, 'Style No')
  assert.equal(flow.STYLE_NOT_MADE, 'Not made yet')
  const draft = (styleId) => ({ cancelledAt: null, styleId, rounds: [{ state: 'DRAFT', handover: null }] })
  // The column cuts the words short, so the style comes first.
  assert.equal(flow.registerNextAction(draft(null)), 'Make the Style No, then add the tech pack')
  assert.equal(flow.registerNextAction(draft('s1')), 'Prepare the specification')
  assert.equal(flow.registerNextAction({ ...draft('s1'), cancelledAt: '2026-12-01' }), 'View the cancellation record')
  assert.equal(flow.registerNextAction({ cancelledAt: null, styleId: 's1', rounds: [{ state: 'RELEASED', handover: null }] }), 'Continue materials, making or QC')
  const print = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '../apps/web/src/app/(print)/print/sample/[id]/page.tsx'),
    'utf8'
  )
  assert.match(print, /\['Style No', style \? style\.code : STYLE_NOT_MADE, true\]/)
  assert.doesNotMatch(print, /Style not set|Style pending/)
})
// Phase 2 (Materials tabs), 11 Dec 2026.
check('an address naming a round but no step opens where that round stands', () => {
  // Round 2 is a draft without a style; round 1 was released and is being made.
  const older = { ...round, id: 'r1', revision: 1 }
  const twoRounds = { ...request, styleId: null, rounds: [{ ...older, id: 'r2', revision: 2, state: 'DRAFT', stages: [] }, older] }
  const latest = flow.sampleFlow(twoRounds).section
  const first = flow.sampleFlow(twoRounds, older).section
  assert.notEqual(latest, first)
  assert.equal(flow.openingStep(twoRounds, 1, null), first)
  assert.equal(flow.openingStep(twoRounds, null, null), latest)
  assert.equal(flow.openingStep(twoRounds, 9, null), latest)
  assert.equal(flow.openingStep(twoRounds, 1, 'Costing'), 'Costing')
})
check('a material need says what it waits for, and where to open it', () => {
  assert.deepEqual(flow.needStatus({ remaining: 5, fromPool: 0, awaited: 0, toBuy: 5 }), { label: 'To buy', step: 'Sourcing', badge: 'badge-danger' })
  assert.deepEqual(flow.needStatus({ remaining: 5, fromPool: 0, awaited: 5, toBuy: 0 }), { label: 'On order', step: 'Sourcing', badge: 'badge-warning' })
  assert.deepEqual(flow.needStatus({ remaining: 5, fromPool: 5, awaited: 0, toBuy: 0 }), { label: 'To issue', step: 'Materials', badge: 'badge-info' })
  // Short on several counts: the first thing to do is buy.
  assert.equal(flow.needStatus({ remaining: 5, fromPool: 2, awaited: 1, toBuy: 2 }).label, 'To buy')
  assert.equal(flow.needStatus({ remaining: 0, fromPool: 0, awaited: 0, toBuy: 0 }), null)
  assert.equal(flow.needStatus(undefined), null)
})
check('leftovers are closed out once the request is settled, the page and the lists alike', () => {
  const { closeOutSettled } = require('../packages/shared/src/sampling.ts')
  const req = (over) => ({ cancelledAt: null, rounds: [{ state: 'SUBMITTED', handover: null }], ...over })
  assert.equal(closeOutSettled(req({})), false)
  assert.equal(closeOutSettled(req({ cancelledAt: '2026-12-01' })), true)
  assert.equal(closeOutSettled(req({ rounds: [{ state: 'APPROVED', handover: null }] })), true)
  assert.equal(closeOutSettled(req({ rounds: [{ state: 'REJECTED', handover: null }] })), true)
  assert.equal(closeOutSettled(req({ rounds: [{ state: 'CHANGES_REQUIRED', handover: null }, { state: 'APPROVED', handover: {} }] })), true)
  assert.equal(flow.closeOutBlocker(req({})) !== '', true)
  assert.equal(flow.closeOutBlocker(req({ cancelledAt: '2026-12-01' })), '')
})
// Phase 3 (Making & QC tabs), 11 Dec 2026: where a round stands on the floor, one rule for page and lists.
check('a round on the floor says its step, what it waits for, and who holds its pieces', () => {
  const { floorStanding } = require('../packages/shared/src/sampleMaking.ts')
  const stage = (id, sequence, name, over = {}) => ({
    id, sequence, name, execution: 'IN_HOUSE', departmentId: null, wholeStep: true, doneQty: null, rejectedQty: null, completedAt: null, ...over,
  })
  const base = {
    specification: { colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] }] },
    stages: [stage('s1', 1, 'Cutting'), stage('s2', 2, 'Embroidery', { execution: 'OUTSOURCED' })],
    works: [],
    transfers: [],
    jobWorks: [],
    materials: [{ plannedQty: '5', issuedQty: '0', returnedQty: '0', waivedAt: null }],
  }
  const waiting = floorStanding(base)
  assert.deepEqual(
    [waiting.steps, waiting.done, waiting.current, waiting.started, waiting.complete, waiting.waitingForMaterial, waiting.pieces],
    [2, 0, 'Cutting', false, false, true, 2]
  )
  // Issued in full (or waived): ready to start, no longer waiting.
  assert.equal(floorStanding({ ...base, materials: [{ plannedQty: '5', issuedQty: '5', returnedQty: '0', waivedAt: null }] }).waitingForMaterial, false)
  assert.equal(floorStanding({ ...base, materials: [{ plannedQty: '5', issuedQty: '0', returnedQty: '0', waivedAt: '2026-12-01' }] }).waitingForMaterial, false)
  // Cut, and with the embroiderer.
  const out = floorStanding({
    ...base,
    stages: [stage('s1', 1, 'Cutting', { doneQty: 2, rejectedQty: 0, completedAt: '2026-12-01' }), base.stages[1]],
    jobWorks: [
      { id: 'j1', stageId: 's2', cells: [{ colour: 'White', sizeId: 'm', qty: 2 }], cancelledAt: null, returns: [], vendor: { name: 'Example Embroidery' } },
      { id: 'j0', stageId: 's2', cells: [{ colour: 'White', sizeId: 'm', qty: 2 }], cancelledAt: '2026-12-01', returns: [], vendor: { name: 'Cancelled Unit' } },
    ],
  })
  assert.deepEqual([out.done, out.current, out.started, out.complete], [1, 'Embroidery', true, false])
  assert.deepEqual(out.units, ['Example Embroidery'])
  // Every step done: making is complete, nothing current.
  const done = floorStanding({
    ...base,
    stages: base.stages.map((s) => ({ ...s, doneQty: 2, rejectedQty: 0, completedAt: '2026-12-01' })),
  })
  assert.deepEqual([done.done, done.current, done.complete, done.waitingForMaterial], [2, null, true, false])
})
// The sample page in four tabs, as the menu has them (owner, 11 Dec 2026).
check('the sample page groups its nine steps in the menu’s four sections', () => {
  assert.deepEqual(
    flow.SAMPLE_GROUPS.map((g) => [g.label, g.steps]),
    [
      ['Request & Spec', ['Brief', 'Technical']],
      ['Materials', ['Sourcing', 'Materials']],
      ['Making & QC', ['Making', 'Quality']],
      ['Buyer & Handover', ['Buyer review', 'Costing', 'Handover']],
    ]
  )
  assert.equal(flow.groupOf('Quality').label, 'Making & QC')
  assert.equal(flow.groupOf('History'), null)
  assert.equal(flow.STEP_SHORT.Technical, 'Specification')
  assert.equal(flow.STEP_SHORT.Sourcing, 'Buying')
})
check('a tab says in a word where the round is, and waits for release while it is a draft', () => {
  const steps = (current, complete = []) =>
    flow.SAMPLE_SECTIONS.map((s) => ({ key: s.key, status: s.key === current ? 'Current' : complete.includes(s.key) ? 'Complete' : 'Upcoming' }))
  const [request, materials, making, buyer] = flow.SAMPLE_GROUPS
  const draft = steps('Brief')
  assert.deepEqual(flow.groupStanding(request, draft, 'DRAFT', true), { note: 'You are here', state: 'current', locked: false })
  assert.deepEqual(flow.groupStanding(materials, draft, 'DRAFT', true), { note: 'After release', state: 'locked', locked: true })
  const made = steps('Quality', ['Brief', 'Technical', 'Sourcing', 'Materials', 'Making'])
  assert.deepEqual(flow.groupStanding(request, made, 'RELEASED', true), { note: 'Done', state: 'done', locked: false })
  assert.deepEqual(flow.groupStanding(making, made, 'RELEASED', true), { note: 'You are here', state: 'current', locked: false })
  assert.deepEqual(flow.groupStanding(buyer, made, 'RELEASED', true), { note: 'Not started yet', state: 'open', locked: false })
  // Waiting on the buyer counts as here; an earlier round shows where it was.
  const waiting = flow.SAMPLE_SECTIONS.map((s) => ({ key: s.key, status: s.key === 'Buyer review' ? 'Waiting' : 'Upcoming' }))
  assert.equal(flow.groupStanding(buyer, waiting, 'SUBMITTED', true).note, 'You are here')
  assert.equal(flow.groupStanding(making, made, 'RELEASED', false).note, 'Previous round')
  // The tab opens on its step the round is at, else the first not done.
  assert.equal(flow.groupEntry(making, made), 'Quality')
  assert.equal(flow.groupEntry(buyer, made), 'Buyer review')
  assert.equal(flow.groupEntry(request, made), 'Brief')
})
// Materials in one go (12 Dec 2026): every line issued, or every line's use recorded, in one save.
const bulkLine = (over = {}) => ({
  id: 'b',
  component: 'Body',
  source: 'PURCHASE',
  itemId: 'fab',
  item: { name: 'Poplin', uom: { symbol: 'm' } },
  plannedQty: '5',
  issuedQty: '0',
  usedQty: '0',
  wasteQty: '0',
  returnedQty: '0',
  warehouseId: null,
  ...over,
})
const bulkOpen = { state: 'RELEASED', stages: [{ completedAt: null }], handover: null }
check('Issue all: every line that can be issued, with its store and what it still needs', () => {
  const body = bulkLine()
  // The same fabric from the same sample store: it gets what the body leaves.
  const lining = bulkLine({ id: 'l', component: 'Lining', plannedQty: '2' })
  const label = bulkLine({ id: 'lb', component: 'Label', source: 'BUYER_SUPPLIED', itemId: 'lbl', plannedQty: '2' })
  const facing = bulkLine({ id: 'f', component: 'Facing', source: 'STORE', itemId: 'pop', plannedQty: '3' })
  // Issued in full: not offered. Part issued: its own store, nothing to pick.
  const done = bulkLine({ id: 'd', component: 'Thread', itemId: 'thr', plannedQty: '1', issuedQty: '1', warehouseId: 'ss' })
  const part = bulkLine({ id: 'p', component: 'Pocket', itemId: 'pkt', plannedQty: '2', issuedQty: '1', warehouseId: 'ss2' })
  const round = { ...bulkOpen, materials: [body, lining, label, facing, done, part] }
  const request = {
    pool: {
      stores: [
        { itemId: 'fab', warehouseId: 'ss', available: 6 },
        { itemId: 'pkt', warehouseId: 'ss2', available: 4 },
      ],
      buyerStores: [{ itemId: 'lbl', warehouseId: 'ss', available: 5 }],
    },
  }
  const stores = [{ id: 'ss' }, { id: 'ss2' }]
  const free = { pop: [{ id: 'main', free: 1.5 }, { id: 'main2', free: 10 }] }
  const rows = flow.issueAllRows(request, round, stores, free)
  assert.deepEqual(
    rows.map((r) => [r.line.id, r.storeId, r.qty, r.pickStore, r.remaining, r.room]),
    [
      // Room: what the store has for the row after the rows above (bought material has no plan cap).
      ['b', 'ss', '5', true, 5, 6],
      ['l', 'ss', '1', true, 2, 1],
      ['lb', 'ss', '2', true, 2, 2],
      // From our store: the main store with the most of it free.
      ['f', 'main2', '3', true, 3, 3],
      ['p', 'ss2', '1', false, 1, 4],
    ]
  )
  // A hint only where a row is filled in short, saying why.
  assert.deepEqual(rows.map((r) => r.hint), ['', 'Only 1 m left here after the lines above', '', '', ''])
  // What a store has for a line, when the store is changed in its row.
  assert.equal(flow.issueRoom(request, facing, 'main', free), 1.5)
  assert.equal(flow.issueRoom(request, body, 'ss2', free), 0)
  // Nothing in any store yet: no quantity filled in, and the store still offered.
  const none = flow.issueAllRows({ pool: { stores: [], buyerStores: [] } }, { ...bulkOpen, materials: [body] }, stores, {})
  assert.deepEqual(none.map((r) => [r.storeId, r.qty]), [['', '']])
})
check('Issue all: lines of one material in one store share what the store has, whatever their source', () => {
  const two = (source, itemId) => [
    bulkLine({ id: 'a', component: 'Body', source, itemId, plannedQty: '6' }),
    bulkLine({ id: 'b', component: 'Pocket', source, itemId, plannedQty: '6' }),
  ]
  const request = {
    pool: {
      stores: [{ itemId: 'fab', warehouseId: 'ss', available: 10 }],
      buyerStores: [{ itemId: 'lbl', warehouseId: 'ss', available: 10 }],
    },
  }
  const free = { pop: [{ id: 'main', free: 10 }] }
  for (const [source, itemId] of [['PURCHASE', 'fab'], ['BUYER_SUPPLIED', 'lbl'], ['STORE', 'pop']]) {
    const rows = flow.issueAllRows(request, { ...bulkOpen, materials: two(source, itemId) }, [{ id: 'ss' }], free)
    assert.deepEqual(rows.map((r) => r.qty), ['6', '4'], source)
    assert.equal(rows[1].room, 4, source)
  }
  // Moving a row to another store fills it from what that store has after the rows above.
  const rows = flow.issueAllRows(request, { ...bulkOpen, materials: two('STORE', 'pop') }, [], {
    pop: [{ id: 'main', free: 10 }, { id: 'main2', free: 3 }],
  })
  const moved = flow.issueRowAt(request, rows, 1, 'main2', { pop: [{ id: 'main', free: 10 }, { id: 'main2', free: 3 }] })
  assert.deepEqual([moved.storeId, moved.qty, moved.room, moved.max, moved.hint], ['main2', '3', 3, 3, 'Only 3 m here'])
  const back = flow.issueRowAt(request, rows, 1, 'main', { pop: [{ id: 'main', free: 10 }] })
  assert.deepEqual([back.qty, back.room], ['4', 4])
})
check('Issue all: pieces from our store are filled in whole', () => {
  const buttons = bulkLine({
    source: 'STORE',
    itemId: 'btn',
    plannedQty: '18.9',
    item: { name: 'Button', decimalPlaces: null, uom: { symbol: 'pcs', decimalPlaces: 0 } },
  })
  const [row] = flow.issueAllRows({ pool: null }, { ...bulkOpen, materials: [buttons] }, [], { btn: [{ id: 'main', free: 40 }] })
  assert.deepEqual([row.qty, row.max, row.hint], ['18', 18, 'Whole pcs only'])
})
check('Issue all: a line is named with its colour', () => {
  const navy = bulkLine({ colour: 'Navy' })
  const row = { line: navy, storeId: '', pickStore: true, qty: '2', max: 6, room: 6, remaining: 5 }
  assert.equal(flow.issueBatch([row]).problem, 'Body (Navy): pick the store.')
})
check('Issue all: what is saved, and what stops the save', () => {
  const body = bulkLine()
  const part = bulkLine({ id: 'p', component: 'Pocket', warehouseId: 'ss2', issuedQty: '1' })
  const row = (line, over) => ({ line, storeId: 'ss', pickStore: true, qty: '2', max: 6, remaining: 5, ...over })
  assert.deepEqual(flow.issueBatch([row(body), row(part, { storeId: 'ss2', pickStore: false, qty: '1' }), row(body, { qty: '' })]), {
    lines: [
      { materialId: 'b', kind: 'ISSUE', qty: 2, warehouseId: 'ss' },
      { materialId: 'p', kind: 'ISSUE', qty: 1 },
    ],
    problem: '',
  })
  assert.equal(flow.issueBatch([row(body, { storeId: '' })]).problem, 'Body: pick the store.')
  assert.equal(flow.issueBatch([row(body, { qty: '7' })]).problem, 'Body: no more than 6 m in that store.')
  assert.equal(flow.issueBatch([row(body, { qty: '' })]).problem, 'Fill in what to issue.')
})
check('Record use: every line holding material, all of it used unless typed otherwise', () => {
  const held = bulkLine({ issuedQty: '5', usedQty: '1' })
  const empty = bulkLine({ id: 'n', component: 'Lining' })
  // Not before making starts: what is held then is still to be made with, or returned.
  assert.deepEqual(flow.usageRows({ ...bulkOpen, materials: [held, empty] }), [])
  const making = { ...bulkOpen, stages: [{ completedAt: '2026-12-12' }] }
  const rows = flow.usageRows({ ...making, materials: [held, empty] })
  // LD-559: no waste box; what is not returned counts as used.
  assert.deepEqual(rows.map((r) => [r.line.id, r.held, r.used]), [['b', 4, '4']])
  assert.equal('waste' in rows[0], false)
  assert.deepEqual(flow.usageBatch([{ line: held, held: 4, used: '3.5' }]), {
    lines: [{ materialId: 'b', kind: 'USE', qty: 3.5 }],
    problem: '',
  })
  assert.equal(flow.usageBatch([{ line: held, held: 4, used: '5' }]).problem, 'Body: no more than the 4 m it holds.')
  assert.equal(flow.usageBatch([{ line: held, held: 4, used: '' }]).problem, 'Fill in what was used.')
})
// Step done (12 Dec 2026): what one click does at a step of our own floor.
check('Step done: what one click takes in, works and hands on at each step', () => {
  // Cutting → Stitching (our floor) → Embroidery (outside) → Checking.
  const set = releasedSet()
  set.materials[0].issuedQty = '5.2'
  const W = (sizeId, extra) => ({ colour: 'White', sizeId, ...extra })
  const N = (extra) => ({ colour: 'Navy', sizeId: 'm', ...extra })
  const now = (i) => flow.stepDoneNow(set, flow.makingOf(set), i)
  assert.deepEqual(now(0), { takeIn: 0, work: 4, handOn: 4, to: 'Stitching' })
  // Nothing has reached stitching; an outside step is sent out and received, not "done".
  assert.equal(now(1), null)
  assert.equal(now(2), null)
  // Part cut: the rest is worked, and everything done goes on.
  set.works = [{ id: 'w1', stageId: 'st-0', cells: [W('m', { done: 2, rejected: 0 }), W('l', { done: 0, rejected: 1 })] }]
  assert.deepEqual(now(0), { takeIn: 0, work: 1, handOn: 3, to: 'Stitching' })
  // Handed on to another department: stitching counts them in and works them; the next step is outside.
  set.works.push({ id: 'w2', stageId: 'st-0', cells: [N({ done: 1, rejected: 0 })] })
  const both = [W('m', { qty: 2 }), N({ qty: 1 })]
  set.transfers = [{ id: 't1', fromStageId: 'st-0', toStageId: 'st-1', cells: both, receivedCells: null }]
  assert.equal(now(0), null)
  assert.deepEqual(now(1), { takeIn: 3, work: 3, handOn: 0, to: '' })
  // Back from the unit: checking takes in what came back and finishes it.
  set.transfers[0].receivedCells = both
  set.works.push({ id: 'w3', stageId: 'st-1', cells: [W('m', { done: 2, rejected: 0 }), N({ done: 1, rejected: 0 })] })
  set.jobWorks = [
    { id: 'j1', number: 'JW-1', stageId: 'st-2', vendor: { name: 'Example Embroidery' }, cells: both, cancelledAt: null, returns: [
      { id: 'r1', cells: [W('m', { accepted: 1, rejected: 1 }), N({ accepted: 1, rejected: 0 })] },
    ] },
  ]
  assert.deepEqual(now(3), { takeIn: 2, work: 2, handOn: 0, to: '' })
  // A step recorded whole takes nothing more.
  assert.equal(flow.stepDoneNow({ ...set, stages: set.stages.map((s, i) => (i === 3 ? { ...s, wholeStep: true } : s)) }, flow.makingOf(set), 3), null)
})
check('Receive back says what this receipt settles, as Job Work Out does', () => {
  assert.deepEqual(flow.receiveCheck([{ out: 2, accepted: 2, rejected: 0 }, { out: 2, accepted: 1, rejected: 0 }]), {
    ok: true,
    text: 'Settled 3 = 3 received + 0 rejected ✓ · 1 still out after this',
  })
  assert.deepEqual(flow.receiveCheck([{ out: 2, accepted: 1, rejected: 1 }]), {
    ok: true,
    text: 'Settled 2 = 1 received + 1 rejected ✓ · nothing still out after this',
  })
  assert.equal(flow.receiveCheck([{ out: 1, accepted: 2, rejected: 0 }]).ok, false)
  assert.equal(flow.receiveCheck([{ out: 1, accepted: 0, rejected: 0 }]).ok, false)
})
check('a finished step folds to one line; one with pieces still to go on stays open', () => {
  assert.deepEqual(
    ['Done', 'Recorded whole', 'Done, to hand on', 'In progress', 'Not started'].map(flow.stepFolds),
    [true, true, false, false, false]
  )
})
check('Step done: its caption says what the click records', () => {
  assert.equal(
    flow.stepDoneText({ takeIn: 0, work: 4, handOn: 4, to: 'Stitching' }, 'Example Tailor'),
    '4 pieces done by Example Tailor, then on to Stitching.'
  )
  assert.equal(flow.stepDoneText({ takeIn: 3, work: 3, handOn: 0, to: '' }, ''), '3 pieces done.')
  assert.equal(flow.stepDoneText({ takeIn: 0, work: 0, handOn: 2, to: 'Press' }, ''), '2 pieces on to Press.')
  assert.equal(flow.stepDoneText({ takeIn: 0, work: 1, handOn: 1, to: 'Press' }, ''), '1 piece done, then on to Press.')
  // What the page says once it is saved, from the server's own count.
  assert.equal(flow.stepDoneMessage({ stage: 'Cutting', countedIn: 0, worked: 4, handedOnTo: 'Stitching', handedOn: 4 }), 'Cutting: 4 pieces done and handed on to Stitching.')
  assert.equal(flow.stepDoneMessage({ stage: 'Press', countedIn: 4, worked: 4, handedOnTo: null, handedOn: 0 }), 'Press: 4 pieces done.')
  assert.equal(flow.stepDoneMessage({ stage: 'Cutting', countedIn: 0, worked: 0, handedOnTo: 'Stitching', handedOn: 2 }), 'Cutting: 2 pieces handed on to Stitching.')
})
check('the link to a challan in Job Work Out is offered to whoever may open Job Work Out', () => {
  const making = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '../apps/web/src/components/sampling/SampleMaking.tsx'),
    'utf8'
  )
  assert.match(making, /can\('inventory\.job-work', 'view'\) && \(\s*<Link[^>]*\/inventory\/job-work\?view=challans/)
})
check('Send out has its date, who sends it and the note at the top, as every process window does', () => {
  const making = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '../apps/web/src/components/sampling/SampleMaking.tsx'),
    'utf8'
  )
  const send = making.slice(making.indexOf('function JobSendWindow'), making.indexOf('function JobReturnWindow'))
  const top = send.slice(send.indexOf('title="Job worker"'), send.indexOf('title="Pieces"'))
  assert.match(top, /<DateField label="Date sent"/)
  assert.match(top, /label="Sent by"/)
  assert.match(top, /label="Note"/)
  assert.match(send, /sentOn: on \|\| undefined/)
})
check('a sample’s style is made on the Masters style form: brand, code and colours swapped, size run needed (14 Dec 2026)', () => {
  const read = (p) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', p), 'utf8')
  const fields = read('apps/web/src/components/sampling/sampleStyleFields.ts')
  assert.match(fields, /styleFormFields\.filter\(\(f\) => f\.name !== 'isActive'\)\.map\(/)
  const swapped = [...fields.matchAll(/f\.name === '(\w+)'/g)].map((m) => m[1]).sort()
  assert.deepEqual(swapped, ['assignedRoutingId', 'brandId', 'codePreview', 'colors', 'sizeGroupId'])
  // A routing picked or made on it fills the sample's route, not Routing Masters (15 Dec 2026).
  assert.match(fields, /createElement\(StyleRoutingField, \{ \.\.\.p, forSample: true \}\)/)
  assert.match(fields, /\/sampling\/colours/)
  assert.match(fields, /next-style-code/)
  // A sample's style is never switched off from its form (spec saves would refuse it).
  assert.match(fields, /\.filter\(\(f\) => f\.name !== 'isActive'\)/)
  const card = read('apps/web/src/components/sampling/SampleStyleCard.tsx')
  assert.match(card, /<MasterFormDialog/)
  // Made once per request, so a redraw of the sample page never resets what was typed.
  assert.match(card, /useMemo\(\s*\(\) => sampleStyleFields\(/)
  assert.doesNotMatch(card, /function StyleWindow/)
})
// ── Sample files: our own tech pack (owner, 15 Dec 2026) ─────────────────────
const techPack = require('../apps/web/src/components/sampling/techPack.ts')
const packInput = () => ({
  request: {
    number: 'SMP-2627-0009',
    title: 'Test Shirt',
    customer: { name: 'Example Buyer' },
    brand: { name: 'Example Studio' },
    buyerRef: 'TEST-01',
    buyerStyleRef: 'BS-01',
    season: 'SS-27',
    garmentCategory: 'Shirt',
    owner: 'Priya',
    requiredAt: '2026-12-21T00:00:00.000Z',
    style: { code: 'LDCM-SH-2701', name: 'Camp shirt' },
  },
  round: { revision: 1, state: 'DRAFT', specification: sample(), materials: [] },
  lookups: {
    sizes: runSizes,
    items: [{ id: 'fab', code: 'FAB-1', name: 'Poplin', uom: { symbol: 'm' } }],
    operations: [
      { id: 'op-cut', name: 'Cutting' },
      { id: 'op-emb', name: 'Embroidery' },
    ],
    departments: [],
    contractors: [],
    jobWorkers: [{ id: 'sup-emb', name: 'Example Embroiderers' }],
  },
  pictures: [],
  madeBy: 'Priya',
  madeOn: new Date('2026-12-15T06:30:00.000Z'),
})
check('the tech pack names its sample and holds every part of the specification', () => {
  const c = techPack.techPackContent(packInput())
  assert.equal(c.title, 'TECH PACK')
  const facts = Object.fromEntries(c.facts)
  assert.equal(facts['Sample No'], 'SMP-2627-0009')
  assert.equal(facts['Style No'], 'LDCM-SH-2701 · Camp shirt')
  assert.equal(facts['Buyer'], 'Example Buyer')
  assert.equal(facts['Season'], 'SS-27')
  const notes = Object.fromEntries(c.notes)
  assert.equal(notes['Construction'], 'Single-needle side seams')
  assert.equal(notes['Tech pack ref'], 'TP-27-01')
  assert.equal(notes['Pattern'], 'PAT v2')
  assert.deepEqual(c.tables.map((t) => t.title), ['Colours and pieces', 'Measurements', 'Materials and trims', 'Making route'])
  const [colours, measures, materials, route] = c.tables
  assert.deepEqual(colours.head, ['Colour', 'M', 'L', 'Total'])
  assert.deepEqual(colours.rows, [['White', '2', '1', '3'], ['Navy', '1', '—', '1']])
  assert.deepEqual(colours.foot, ['Total', '3', '1', '4'])
  assert.deepEqual(measures.rows.map((r) => r[0]), ['Chest', 'Length'])
  assert.deepEqual(measures.rows[0].slice(2), ['52', '54'])
  assert.ok(materials.rows.some((r) => r.some((cell) => cell.includes('Poplin (FAB-1)'))))
  assert.ok(route.rows.some((r) => r.includes('Embroidery') && r.some((cell) => cell.includes('Example Embroiderers'))))
  // No style yet: said plainly.
  const none = techPack.techPackContent({ ...packInput(), request: { ...packInput().request, style: null } })
  assert.equal(Object.fromEntries(none.facts)['Style No'], 'Not made yet')
})
check('a tech pack is filed under a plain name with what it was made from, and says when that has moved on', () => {
  const print = techPack.techPackFingerprint(packInput())
  assert.match(print, /^[0-9A-F]{6}$/)
  // Who made it, when, and its pictures are not what it says.
  assert.equal(techPack.techPackFingerprint({ ...packInput(), madeBy: 'Someone else', madeOn: new Date('2027-01-01') }), print)
  const changed = packInput()
  changed.round.specification.construction = 'Twin-needle side seams'
  assert.notEqual(techPack.techPackFingerprint(changed), print)
  assert.equal(
    techPack.techPackFileName('SMP-2627-0009', 1, new Date('2026-12-15T06:30:00.000Z'), print),
    `Tech pack SMP-2627-0009 R1 15-Dec-2026 ${print}.pdf`
  )
  const file = (fileName, h) => ({ fileName, createdAt: `2026-12-15T${h}:00:00.000Z` })
  const ours = file(`Tech pack SMP-2627-0009 R1 15-Dec-2026 ${print}.pdf`, '10')
  assert.equal(techPack.techPackOutdated([ours], print), false)
  assert.equal(techPack.techPackOutdated([ours], 'ABC123'), true)
  // The newest of ours decides; a file named so by hand is not ours.
  assert.equal(techPack.techPackOutdated([file('Tech pack SMP-2627-0009 R1 14-Dec-2026 ABC123.pdf', '09'), ours], print), false)
  assert.equal(techPack.techPackOutdated([file('Tech pack from the buyer.pdf', '11')], print), false)
  assert.equal(techPack.techPackOutdated([], print), false)
})
check('the tech pack’s words are ones its font can print: no line turns to gibberish', () => {
  assert.equal(techPack.pdfText('Price ₹ 1,200 → 52″ ≤ 54′ ✓'), 'Price Rs 1,200 -> 52" <= 54\' Yes')
  assert.equal(techPack.pdfText('Chest ± 1 cm · White — “soft” × 2'), 'Chest ± 1 cm · White — “soft” × 2')
  assert.equal(techPack.pdfText('नमस्ते shirt'), '?????? shirt')
})
check('only pictures and PDFs are shown inside the ERP; any other file opens from storage as before', () => {
  const kinds = require('../apps/web/src/components/ui/fileKinds.ts')
  const k = (fileName, mimeType) => kinds.previewKind({ fileName, mimeType })
  assert.equal(k('front.png', 'image/png'), 'picture')
  assert.equal(k('front.JPG', null), 'picture')
  assert.equal(k('brief.pdf', 'application/octet-stream'), 'pdf')
  for (const [n, m] of [['logo.svg', 'image/svg+xml'], ['page.html', 'text/html'], ['scan.tif', 'image/tiff'], ['photo.heic', 'image/heic'], ['art.psd', 'image/vnd.adobe.photoshop'], ['sheet.xlsx', null], ['page.png', 'text/html']])
    assert.equal(k(n, m), n === 'page.png' ? 'picture' : null, n)
  // What is shown is always given a type that cannot run: never the type the uploader sent.
  assert.equal(kinds.safeType({ fileName: 'page.png', mimeType: 'text/html' }), 'image/png')
  assert.equal(kinds.safeType({ fileName: 'brief.pdf', mimeType: 'text/html' }), 'application/pdf')
  const read = (p) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', p), 'utf8')
  const preview = read('apps/web/src/components/ui/FilePreview.tsx')
  // The app's own dialog keys: Escape and focus.
  assert.match(preview, /useEscape\(/)
  assert.match(preview, /useDialogFocus\(/)
  assert.match(preview, /revokeObjectURL/)
  // Two blocks (owner, 15 Dec 2026): upload a tech pack, or create one (the form; the quick one went in stage 2).
  const filesBox = read('apps/web/src/components/sampling/SampleFiles.tsx')
  assert.match(filesBox, /Upload tech pack/)
  assert.match(filesBox, /Create tech pack/)
  // The tech pack's Make PDF waits for unsaved specification changes.
  assert.match(read('apps/web/src/components/sampling/techPack/TechPackWindow.tsx'), /disabled=\{!content \|\| !!busy \|\| !!held\}/)
})
// ── Masters → Measurement Parameters (owner, 15 Dec 2026) ────────────────────
check('the Measurement Parameters page lists and edits the master', () => {
  const read = (p) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', p), 'utf8')
  const page = read('apps/web/src/app/(dashboard)/masters/measurement-parameters/page.tsx')
  assert.match(page, /resource="measurement-parameters"/)
  assert.match(page, /title="Measurement Parameters"/)
  // Garment types ticked from Dropdown Lists → Garment Type, as the words.
  assert.match(page, /name: 'garmentTypes'[\s\S]*?type: 'chips'[\s\S]*?resource: 'dropdown-values'[\s\S]*?valueKey: 'label'[\s\S]*?list: 'GARMENT_TYPE'/)
  assert.match(page, /name: 'unit'[\s\S]*?value: 'cm'[\s\S]*?value: 'in'/)
  assert.match(page, /name: 'howToMeasure'[\s\S]*?type: 'textarea'/)
  assert.match(page, /name: 'tolerance'[\s\S]*?type: 'number'/)
  assert.match(page, /All garments/)
  assert.match(read('apps/web/src/components/layout/Sidebar.tsx'), /\{ label: 'Measurement Parameters', href: '\/masters\/measurement-parameters' \}/)
})
// ── The tech pack form's facts (owner, 15 Dec 2026) ─────────────────────────
const tpf = require('../apps/web/src/components/sampling/techPackForm.ts')
const tpShared = require('../packages/shared/src/techPack.ts')
const bomLine = (id, component, itemId, colour) => ({
  id, component, itemId, colour, departmentId: null, qtyPerPiece: 1.5, wastagePct: 5, requiredQty: 0,
  requiredOverride: false, overrideReason: '', source: 'PURCHASE', estRate: 0, remarks: '',
})
const decided = (result, colour) => ({ colour, result, conditions: result === 'CHANGES_REQUIRED' ? 'Shorten sleeve 1 cm' : '', buyerName: 'Buyer', evidence: 'mail' })
const tpRound1 = {
  id: 'r1', revision: 1, state: 'CHANGES_REQUIRED',
  specification: {
    ...sample(),
    colours: [
      { colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] },
      { colour: 'Navy', sizes: [{ sizeId: 'm', qty: 1 }] },
      { colour: 'Black', sizes: [{ sizeId: 'm', qty: 1 }] },
    ],
    materials: [bomLine('w1', 'Body fabric', 'fab-w', 'White'), bomLine('n1', 'Body fabric', 'fab-n', 'Navy'), bomLine('a1', 'Labels', 'lab', null)],
  },
  decision: { colours: { white: decided('APPROVED', 'White'), navy: decided('CHANGES_REQUIRED', 'Navy'), black: decided('DROPPED', 'Black') } },
}
const tpRound2 = {
  id: 'r2', revision: 2, state: 'DRAFT',
  specification: {
    ...sample(),
    colours: [{ colour: 'Navy', sizes: [{ sizeId: 'm', qty: 1 }, { sizeId: 'l', qty: 1 }] }],
    materials: [bomLine('n2', 'Body fabric', 'fab-n2', 'Navy'), bomLine('a2', 'Labels', 'lab', null)],
  },
  decision: null,
}
const tpRounds = [tpRound2, tpRound1]
const tpItems = [
  { id: 'fab-w', code: 'FAB-W', name: 'Poplin', color: 'White', designNo: null, uom: { symbol: 'm' } },
  { id: 'fab-n', code: 'FAB-N', name: 'Poplin', color: 'Navy', designNo: null, uom: { symbol: 'm' } },
  { id: 'fab-n2', code: 'FAB-N2', name: 'Oxford', color: 'Navy', designNo: 'D-12', uom: { symbol: 'm' } },
  { id: 'lab', code: 'LAB', name: 'Main label', color: null, designNo: null, uom: { symbol: 'pc' } },
]
check('a tech pack covers every colour of the style, each from the newest round that makes it', () => {
  const colours = tpf.styleColours(tpRounds)
  assert.deepEqual(colours.map((c) => [c.colour, c.revision]), [['Navy', 2], ['White', 1]])
  assert.deepEqual(colours[0].sizes, [{ sizeId: 'm', qty: 1 }, { sizeId: 'l', qty: 1 }])
})
check('the bill of materials takes each colour’s lines from its round and the all-colour lines once', () => {
  const rows = tpf.techPackMaterials(tpRounds, tpf.styleColours(tpRounds))
  assert.deepEqual(rows.map((r) => [r.line.id, r.revision, r.colour]), [['n2', 2, 'Navy'], ['w1', 1, 'White'], ['a2', 2, null]])
})
check('supplier and placement typed on a line are found again in a new round', () => {
  const rows = tpf.techPackMaterials(tpRounds, tpf.styleColours(tpRounds))
  const notes = [
    { lineId: 'a1', component: 'Labels', itemId: 'lab', colour: null, supplierRef: 'LBL-77', placement: 'Centre back neck' },
    { lineId: 'gone', component: 'Thread', itemId: 'thr', colour: null, supplierRef: 'T-1', placement: '' },
  ]
  assert.deepEqual(tpf.rematchMaterialNotes(notes, rows), [{ ...notes[0], lineId: 'a2' }])
})
check('a colourway cell comes from the materials, and only a cell with no line is typed', () => {
  const colours = tpf.styleColours(tpRounds)
  const rows = tpf.techPackMaterials(tpRounds, colours)
  const content = { ...tpShared.emptyTechPackContent(), colourways: [{ key: 'p', component: 'Print', cells: { navy: 'Pantone 19-4052' } }] }
  const grid = tpf.colourwayGrid(content, rows, colours, tpItems)
  assert.deepEqual(grid.map((g) => [g.component, g.typed]), [['Body fabric', false], ['Labels', false], ['Print', true]])
  assert.deepEqual(grid[0].cells.navy, { text: 'Oxford · Navy · D-12', fromMaterials: true })
  assert.deepEqual(grid[0].cells.white, { text: 'Poplin · White', fromMaterials: true })
  assert.deepEqual(grid[1].cells.white, { text: 'Main label', fromMaterials: true })
  assert.deepEqual(grid[2].cells.navy, { text: 'Pantone 19-4052', fromMaterials: false })
})
check('a new draft starts from the facts, or from the last version without sketches whose picture is gone', () => {
  const request = { ...packInput().request, rounds: tpRounds, attachments: [{ id: 'pic-1', kind: 'PHOTO', fileName: 'front.jpg' }] }
  const fresh = tpf.startDraft(request, 'Priya', null)
  assert.equal(fresh.cover.madeBy, 'Priya')
  // 16 Dec 2026: construction and the buyer's style ref are read from the sample, not kept here.
  assert.equal('construction' in fresh, false)
  assert.equal('buyerStyleRef' in fresh.cover, false)
  // All ten sections in, but Artwork, which waits for a row (stage 2).
  assert.deepEqual(Object.keys(fresh.include).sort(), [...tpShared.TECH_PACK_SECTIONS].sort())
  assert.deepEqual(tpShared.TECH_PACK_SECTIONS.filter((s) => !fresh.include[s]), ['artwork'])
  const last = {
    ...tpShared.emptyTechPackContent(),
    cover: { ...fresh.cover, madeBy: 'Asha', frontSketch: 'k2' },
    sketches: [
      { key: 'k1', attachmentId: 'pic-1', view: 'FRONT', title: 'Front', callouts: [] },
      { key: 'k2', attachmentId: 'pic-gone', view: 'BACK', title: 'Back', callouts: [] },
    ],
  }
  const next = tpf.startDraft(request, 'Priya', last)
  assert.equal(next.cover.madeBy, 'Asha')
  assert.deepEqual(next.sketches.map((s) => s.key), ['k1'])
  assert.equal(next.cover.frontSketch, null)
})
check('a draft carried into a new round keeps its supplier notes and drops sketches whose picture is gone', () => {
  const request = { ...packInput().request, rounds: tpRounds, attachments: [{ id: 'pic-1' }] }
  const draft = {
    ...tpShared.emptyTechPackContent(),
    materials: [{ lineId: 'a1', component: 'Labels', itemId: 'lab', colour: null, supplierRef: 'LBL-77', placement: 'Centre back neck' }],
    sketches: [
      { key: 'k1', attachmentId: 'pic-1', view: 'FRONT', title: '', callouts: [] },
      { key: 'k2', attachmentId: 'pic-gone', view: 'BACK', title: '', callouts: [] },
    ],
  }
  const fresh = tpf.freshenDraft(request, draft)
  assert.deepEqual(fresh.materials.map((m) => [m.lineId, m.supplierRef]), [['a2', 'LBL-77']])
  assert.deepEqual(fresh.sketches.map((s) => s.key), ['k1'])
})
check('a new version’s draft starts with what changed empty and keeps the log and only the sizes made', () => {
  const request = { ...packInput().request, rounds: tpRounds, attachments: [] }
  const last = {
    ...tpShared.emptyTechPackContent(),
    revision: { changed: 'Sleeve shortened 1 cm' },
    log: [{ version: 1, date: '2026-12-15', revision: 1, changed: 'First version', by: 'Priya' }],
    labels: { ...tpShared.emptyTechPackLabels(), ratio: { m: 2, l: 1, xl: 1 } },
  }
  const next = tpf.startDraft(request, 'Priya', last)
  assert.equal(next.revision.changed, '')
  assert.equal(next.log.length, 1)
  // Navy (R2) makes M and L; White (R1) makes M: XL is no size the style makes now.
  assert.deepEqual(next.labels.ratio, { m: 2, l: 1 })
})
check('the buyer’s comments of every round are there to copy from', () => {
  assert.deepEqual(tpf.buyerComments(tpRounds), [{ revision: 1, colour: 'Navy', result: 'CHANGES_REQUIRED', comments: 'Shorten sleeve 1 cm' }])
})
check('a version’s log line says what changed, and v1 is the first version', () => {
  const base = { ...tpShared.emptyTechPackContent(), revision: { changed: '  Sleeve shortened  ' } }
  const two = tpf.withLogLine(base, { version: 2, date: '2026-12-15', revision: 2, by: 'Priya' })
  assert.deepEqual(two.log, [{ version: 2, date: '2026-12-15', revision: 2, changed: 'Sleeve shortened', by: 'Priya' }])
  const one = tpf.withLogLine({ ...base, revision: { changed: '' } }, { version: 1, date: '2026-12-15', revision: 1, by: 'Priya' })
  assert.equal(one.log[0].changed, 'First version')
})
check('from v2 on, Make PDF asks what changed', () => {
  const blank = tpShared.emptyTechPackContent()
  assert.equal(tpf.makeProblem(blank, 1), null)
  assert.equal(tpf.makeProblem(blank, 2), 'Say what changed in this version, at the top of the tech pack.')
  assert.equal(tpf.makeProblem({ ...blank, revision: { changed: 'Collar changed' } }, 2), null)
})
check('the sample has changed since the last version only when what the tech pack prints has', () => {
  const printed = { colours: [{ colour: 'Navy' }], materials: [], measurements: [{ name: 'Chest' }] }
  assert.equal(tpf.techPackChangedSince(printed, null), false)
  assert.equal(tpf.techPackChangedSince({ ...printed, route: ['other'] }, printed), false)
  assert.equal(tpf.techPackChangedSince({ ...printed, measurements: [{ name: 'Length' }] }, printed), true)
  // The database keeps the printed snapshot with its keys in its own order: that is no change.
  const fromDb = { measurements: [{ unit: 'cm', name: 'Chest' }], materials: [], colours: [{ revision: 2, colour: 'Navy' }] }
  assert.equal(tpf.techPackChangedSince({ colours: [{ colour: 'Navy', revision: 2 }], materials: [], measurements: [{ name: 'Chest', unit: 'cm' }] }, fromDb), false)
})
check('the care label lists every wash care in words, and the symbols it has', () => {
  const care = tpf.careLines(['Machine wash 30°', 'Hand dry flat'], [{ label: 'Machine wash 30°', behavesAs: 'WASH_30' }])
  assert.deepEqual(care, { words: ['Machine wash 30°', 'Hand dry flat'], symbols: ['WASH_30'] })
})
check('the cover says which round and milestone the tech pack is for', () => {
  const request = { ...packInput().request, rounds: tpRounds }
  const facts = Object.fromEntries(tpf.coverFacts(request, tpRound2, tpf.styleColours(tpRounds)))
  assert.equal(facts['Round'], '2')
  assert.equal(facts['Milestone'], 'Fit sample')
  assert.equal(facts['Colours'], 'Navy, White')
  assert.equal(facts['Style No'], 'LDCM-SH-2701')
})
// ── The tech pack's PDF pages (owner, 15 Dec 2026) ───────────────────────────
const tpPages = require('../apps/web/src/components/sampling/techPackPages.ts')
const tpPagesInput = (over = {}) => {
  const colours = tpf.styleColours(tpRounds)
  const request = { ...packInput().request, rounds: tpRounds, attachments: [] }
  const content = {
    ...tpf.startDraft(request, 'Priya', null),
    sketches: [
      { key: 'k1', attachmentId: 'pic-1', view: 'FRONT', title: 'Front view', callouts: ['Patch pocket 2 cm below yoke', ''] },
      { key: 'k2', attachmentId: 'pic-gone', view: 'BACK', title: 'Back view', callouts: [] },
    ],
  }
  return {
    request,
    round: { ...tpRound2, materials: [] },
    lookups: { ...packInput().lookups, items: tpItems },
    content,
    colours,
    materials: tpf.techPackMaterials(tpRounds, colours),
    pictures: { k1: { name: 'front.jpg', dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==', width: 10, height: 20 }, k2: null },
    ...over,
  }
}
check('the tech pack has one page per section it includes, in order', () => {
  const pages = tpPages.techPackPages(tpPagesInput())
  // Artwork waits for a row (stage 2); the other nine are in.
  assert.deepEqual(pages.map((p) => p.section), ['cover', 'sketches', 'construction', 'materials', 'colourways', 'measurements', 'labels', 'revisions', 'quality'])
  const all = tpPagesInput()
  all.content = { ...all.content, include: { ...all.content.include, artwork: true } }
  assert.deepEqual(tpPages.techPackPages(all).map((p) => p.section), [...tpShared.TECH_PACK_SECTIONS])
  const input = tpPagesInput()
  input.content = { ...input.content, include: { ...input.content.include, construction: false } }
  assert.ok(!tpPages.techPackPages(input).some((p) => p.section === 'construction'))
})
check('the bill of materials says which round each line is from', () => {
  const page = tpPages.techPackPages(tpPagesInput()).find((p) => p.section === 'materials')
  assert.equal(page.tables[0].head[0], 'Round')
  assert.deepEqual(page.tables[0].rows.map((r) => r[0]), ['2', '1', '2'])
})
check('an empty part says None yet, and a sketch whose picture is gone says so', () => {
  const input = tpPagesInput()
  input.round = { ...input.round, specification: { ...input.round.specification, measurements: [] } }
  const pages = tpPages.techPackPages(input)
  assert.equal(pages.find((p) => p.section === 'measurements').tables[0].empty, 'None yet.')
  assert.deepEqual(pages.find((p) => p.section === 'measurements').tables[0].rows, [])
  const sketches = pages.find((p) => p.section === 'sketches').pictures
  assert.equal(sketches[1].picture, null)
  assert.equal(sketches[1].caption, 'Picture no longer in Files')
  assert.deepEqual(sketches[0].notes, ['1. Patch pocket 2 cm below yoke'])
})
check('the last four pages: artwork, labels and packing, revisions, quality', () => {
  const input = tpPagesInput()
  input.content = {
    ...input.content,
    include: { ...input.content.include, artwork: true },
    artwork: [{ key: 'a1', placement: 'Left chest', technique: 'EMBROIDERY', widthCm: 6, heightCm: 4.5, colours: 'Navy thread', attachmentId: null, notes: 'Logo' }],
    labels: { ...tpShared.emptyTechPackLabels(), hangtag: { placement: 'Left sleeve', notes: '' }, folding: 'Folded with board', piecesPerPolybag: 1, ratio: { m: 2, l: 1 } },
    log: [{ version: 1, date: '2026-12-15', revision: 1, changed: 'First version', by: 'Priya' }],
    quality: { shrinkagePct: 3, colourFastness: '4', aql: '2.5', otherTests: '', notes: '' },
  }
  input.style = { composition: '100% Cotton', mrp: 1499 }
  input.care = { words: ['Machine wash 30°', 'Hand dry flat'], symbols: ['WASH_30'] }
  input.rounds = tpRounds
  const pages = Object.fromEntries(tpPages.techPackPages(input).map((p) => [p.section, p]))
  assert.deepEqual(pages.artwork.tables[0].rows, [['1', 'Left chest', 'Embroidery', '6 × 4.5 cm', 'Navy thread', 'Logo']])
  const care = Object.fromEntries(pages.labels.facts)
  assert.deepEqual([care['Wash care'], care['Composition'], care['Country of origin'], care['MRP']], ['Machine wash 30°, Hand dry flat', '100% Cotton', 'India', 'Rs 1499'])
  assert.deepEqual(pages.labels.symbols, ['WASH_30'])
  assert.deepEqual(pages.labels.tables[0].rows.find((r) => r[0] === 'Hangtag'), ['Hangtag', 'Left sleeve', '—'])
  assert.deepEqual(pages.labels.tables[1].head, ['Size', 'M', 'L'])
  assert.deepEqual(pages.labels.tables[1].rows, [['Pieces per carton', '2', '1']])
  assert.deepEqual(pages.revisions.tables[0].rows, [['v1', '15 Dec 2026', '1', 'First version', 'Priya']])
  assert.deepEqual(pages.revisions.tables[1].rows, [['1', 'Navy', 'Changes required', 'Shorten sleeve 1 cm']])
  const quality = Object.fromEntries(pages.quality.facts)
  assert.deepEqual([quality['Shrinkage allowed'], quality['Colour fastness'], quality['AQL level']], ['3%', 'Grade 4', '2.5'])
  // A style with no wash care, composition or MRP still prints.
  const bare = tpPagesInput()
  const bareCare = Object.fromEntries(tpPages.techPackPages({ ...bare, style: null }).find((p) => p.section === 'labels').facts)
  assert.deepEqual([bareCare['Wash care'], bareCare['Composition'], bareCare['MRP']], ['—', '—', '—'])
})
check('a tech pack version’s file is named for its sample, round and version', () => {
  assert.equal(tpPages.techPackVersionFileName('SMP-2627-0009', 2, 3, new Date('2026-12-15T06:30:00.000Z')), 'Tech pack SMP-2627-0009 R2 v3 15-Dec-2026.pdf')
  const printed = tpPages.techPackPrinted(tpPagesInput())
  assert.deepEqual(printed.colours.map((c) => c.colour), ['Navy', 'White'])
  assert.equal(printed.materials.length, 3)
})
check('the tech pack window saves a draft, makes the PDF, and waits for unsaved specification changes', () => {
  const read = (p) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', p), 'utf8')
  const win = read('apps/web/src/components/sampling/techPack/TechPackWindow.tsx')
  assert.match(win, /<FormFrame/)
  assert.match(win, /title=\{`Tech pack — /)
  assert.match(win, /Save draft/)
  assert.match(win, /Make PDF/)
  assert.match(win, /disabled=\{[^}]*!!held/)
  assert.match(win, /forTechPack: true/)
  assert.match(win, /post\('MAKE_TECH_PACK'/)
  assert.match(win, /STALE_TECH_PACK/)
  const files = read('apps/web/src/components/sampling/SampleFiles.tsx')
  assert.match(files, /Create tech pack/)
  assert.match(files, /Continue tech pack \(draft\)/)
  assert.match(files, /versions\.map\(/)
  // Stage 2 took the quick one away; the box says when the sample has moved on since the newest version.
  assert.doesNotMatch(files, /Quick tech pack from the specification/)
  assert.match(files, /techPackChangedSince\(/)
  assert.match(files, /has changed since v/)
  // Review fixes: the latest round and the printed version go with Make PDF; a draft is freshened when opened;
  // a new tech pack is not "unsaved" before anything is typed.
  assert.match(win, /post\('MAKE_TECH_PACK', \{[\s\S]*?version,[\s\S]*?\}, round\.id\)/)
  assert.match(win, /freshenDraft\(request, res\.data\.draft\.content\)/)
  assert.match(win, /setSaved\(JSON\.stringify\(start\)\)/)
  assert.match(read('apps/web/src/components/sampling/SampleWorkspace.tsx'), /post=\{\(action, data, roundId\) => post\(action, data, roundId\)\}/)
  // A tech pack version's PDF is kept apart from the 20 files, on the screen as on the server.
  assert.match(files, /limitFilter=\{countsTowardLimit\}/)
  assert.match(files, /filesFullText\(files\.filter\(countsTowardLimit\)\)/)
})
check('the tech pack window is laid out like the other modules’ forms (owner, 15 Dec 2026)', () => {
  const read = (p) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', p), 'utf8')
  const win = read('apps/web/src/components/sampling/techPack/TechPackWindow.tsx')
  const parts = read('apps/web/src/components/sampling/techPack/TechPackParts.tsx')
  // Section cards, as the purchase order and the style form are made of.
  assert.match(win, /<Section\b[\s\S]*?foldable/)
  assert.doesNotMatch(win, /aria-label="Tech pack sections"/)
  // Who, when and what changed at the top, as every process window.
  assert.match(win, /Made by/)
  assert.match(win, /What changed in this version/)
  // From v2 on, Make PDF says what is missing; each version adds its log line.
  assert.match(win, /makeProblem\(/)
  assert.match(win, /withLogLine\(/)
  for (const part of ['ArtworkPart', 'LabelsPart', 'RevisionsPart', 'QualityPart']) assert.match(parts, new RegExp(`export function ${part}\\b`))
  // Review (stage 2): the log is the made versions', never a draft's; decimals keep the point as it is typed.
  assert.match(win, /log: res\.data\.lastContent\?\.log \?\? \[\]/)
  assert.match(parts, /function DecimalBox\b/)
  assert.doesNotMatch(parts, /onValueChange=\{\(v\) => row\(a\.key, \{ widthCm: decimal\(v, 500\) \}\)\}/)
  // The symbols' renderer loads only when a PDF is made; a logo host that hangs is given up on.
  const pics = read('apps/web/src/components/sampling/techPack/pdfPictures.ts')
  assert.doesNotMatch(pics, /^import .* from 'react-dom\/server'/m)
  assert.match(pics, /await import\('react-dom\/server'\)/)
  assert.match(pics, /AbortSignal\.timeout\(/)
})
// ── Picking measurement points on a sample (owner, 15 Dec 2026) ──────────────
const measure = require('../apps/web/src/components/sampling/measurePoints.ts')
const mp = (name, garmentTypes, sortOrder, extra = {}) => ({
  id: name,
  name,
  garmentTypes,
  tolerance: null,
  unit: 'cm',
  howToMeasure: null,
  sortOrder,
  ...extra,
})
const measureMaster = [
  mp('Chest ½', ['Shirt'], 1, { tolerance: 1, howToMeasure: '1 cm below armhole' }),
  mp('Length', [], 2),
  mp('Waist', ['Trouser'], 1),
]
const onRound = (names) => names.map((name, i) => ({ key: `r${i}`, name, tolerance: '', unit: 'cm', targets: {} }))
check('the point list offers the sample’s garment points first, then the rest', () => {
  assert.deepEqual(measure.pointChoices(measureMaster, 'shirt').map((p) => p.name), ['Chest ½', 'Length', 'Waist'])
  assert.deepEqual(measure.pointChoices(measureMaster, null).map((p) => p.name), ['Length', 'Chest ½', 'Waist'])
})
check('Add all adds the garment’s points the round does not have yet, in the master’s order', () => {
  const r = measure.pointsToAdd(onRound(['chest ½']), measureMaster, 'Shirt')
  assert.deepEqual([r.add.map((p) => p.name), r.leftOut], [['Length'], 0])
  const all = measure.pointsToAdd([], measureMaster, 'Shirt')
  assert.deepEqual(all.add.map((p) => [p.name, p.tolerance, p.unit]), [['Chest ½', '1', 'cm'], ['Length', '', 'cm']])
  // No garment type: only the points for every garment.
  assert.deepEqual(measure.pointsToAdd([], measureMaster, null).add.map((p) => p.name), ['Length'])
})
check('Add all never goes past the 200 points a round can hold, and says how many it left out', () => {
  const full = onRound(Array.from({ length: 199 }, (_, i) => `Point ${i}`))
  const r = measure.pointsToAdd(full, measureMaster, 'Shirt')
  assert.deepEqual([r.add.map((p) => p.name), r.leftOut], [['Chest ½'], 1])
})
check('picking a point fills its name, tolerance and unit; its note is found by name', () => {
  assert.deepEqual(measure.fromMaster(measureMaster[0]), { name: 'Chest ½', tolerance: '1', unit: 'cm' })
  assert.deepEqual(measure.fromMaster(measureMaster[1]), { name: 'Length', tolerance: '', unit: 'cm' })
  assert.equal(measure.howToOf('CHEST  ½', measureMaster), '1 cm below armhole')
  assert.equal(measure.howToOf('Hip', measureMaster), null)
  assert.equal(measure.inMaster('chest ½', measureMaster), true)
  assert.equal(measure.inMaster('Typed before', measureMaster), false)
})
check('picking a point never changes the unit or a typed tolerance under figures already there', () => {
  const row = (unit, tolerance, targets = {}) => ({ key: 'x', name: 'Chest', tolerance, unit, targets })
  const chestCm = measureMaster[0]
  // An empty row takes everything the master gives.
  assert.deepEqual(measure.pickInto(row('in', ''), chestCm), { name: 'Chest ½', tolerance: '1', unit: 'cm' })
  // Targets typed in inches stay inches, and the typed tolerance stays.
  assert.deepEqual(measure.pickInto(row('in', '0.5', { M: '40' }), chestCm), { name: 'Chest ½' })
  // No tolerance yet, same unit: the master's fills it.
  assert.deepEqual(measure.pickInto(row('cm', '', { M: '52' }), chestCm), { name: 'Chest ½', tolerance: '1' })
  // No tolerance yet, other unit: a cm tolerance is not put on an inch row.
  assert.deepEqual(measure.pickInto(row('in', '', { M: '40' }), chestCm), { name: 'Chest ½' })
  // A tolerance typed with no targets yet stays, in its own unit.
  assert.deepEqual(measure.pickInto(row('cm', '2'), chestCm), { name: 'Chest ½' })
  // A master point with no tolerance never blanks one typed.
  assert.deepEqual(measure.pickInto(row('cm', '2'), measureMaster[1]), { name: 'Length' })
  const tab = require('node:fs').readFileSync(require('node:path').join(__dirname, '../apps/web/src/components/sampling/spec/MeasurementsTab.tsx'), 'utf8')
  assert.match(tab, /setPoint\(p\.key, point \? pickInto\(p, point\) : \{ name \}\)/)
  // A switched-off point found by + New point is used here and said to be switched off.
  assert.match(tab, /res\.isActive === false/)
  assert.match(tab, /is switched off in Measurement Parameters/)
})
check('the Add all button names the garment, or says any garment without one', () => {
  assert.equal(measure.addAllLabel('Shirt'), 'Add all Shirt points')
  assert.equal(measure.addAllLabel(null), 'Add the points for any garment')
  assert.equal(measure.addAllLabel('  '), 'Add the points for any garment')
})
check('the tech pack prints how to measure under a point that has a note', () => {
  const input = packInput()
  const withNotes = { ...input, lookups: { ...input.lookups, measurementPoints: [mp('Chest', ['Shirt'], 1, { howToMeasure: '1 cm below armhole' })] } }
  const rows = techPack.techPackContent(withNotes).tables.find((t) => t.title === 'Measurements').rows
  assert.deepEqual(rows.map((r) => r[0]), ['Chest\n1 cm below armhole', 'Length'])
})
check('a view-only user is offered neither + New point nor Add all', () => {
  const read = (p) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', p), 'utf8')
  const tab = read('apps/web/src/components/sampling/spec/MeasurementsTab.tsx')
  assert.match(tab, /onCreate=\{canAdd \? /)
  assert.match(tab, /\{canAdd && adding\.add\.length > 0 && \(/)
  assert.match(read('apps/web/src/components/sampling/SampleSpecEditor.tsx'), /<MeasurementsTab[\s\S]*?garment=\{requestStyle\?\.category \?\? null\}/)
})
// The sampling lists, kept between samples (11 Dec 2026): read once while fresh, shown at once after.
;(async () => {
  // The tech pack form's PDF: one section a page, each page saying where it came from.
  const formPdf = Buffer.from(
    await tpPages.buildTechPackFormPdf(tpPages.techPackPages({ ...tpPagesInput(), pictures: { k1: null, k2: null } }), {
      company: 'Example Garment Workshop',
      address: 'Mumbai',
      sampleNo: 'SMP-2627-0009',
      styleNo: 'LDCM-SH-2701',
      revision: 2,
      version: 3,
      madeOn: new Date('2026-12-15T06:30:00.000Z'),
    })
  ).toString('latin1')
  // TP_DUMP=<file> keeps a copy to look at.
  if (process.env.TP_DUMP) require('node:fs').writeFileSync(process.env.TP_DUMP, formPdf, 'latin1')
  // A long note prints whole, wrapped, not cut to one line.
  const longNote = tpPagesInput()
  longNote.content = {
    ...longNote.content,
    sketches: [{ ...longNote.content.sketches[0], callouts: ['Patch pocket two centimetres below the yoke seam, bar-tacked at both top corners, edge-stitched all round ZZEND'] }],
  }
  const longPdf2 = Buffer.from(
    await tpPages.buildTechPackFormPdf(tpPages.techPackPages({ ...longNote, pictures: { k1: null, k2: null } }), {
      company: 'Example Garment Workshop', address: 'Mumbai', sampleNo: 'SMP-2627-0009', styleNo: 'LDCM-SH-2701', revision: 2, version: 3, madeOn: new Date('2026-12-15T06:30:00.000Z'),
    })
  ).toString('latin1')
  check('a long sketch note prints whole in the PDF', () => assert.match(longPdf2, /ZZEND/))
  // All ten, with no logo to draw: the PDF is still made.
  const allTen = tpPagesInput()
  allTen.content = { ...allTen.content, include: { ...allTen.content.include, artwork: true } }
  const tenPdf = Buffer.from(
    await tpPages.buildTechPackFormPdf(tpPages.techPackPages({ ...allTen, pictures: { k1: null, k2: null } }), {
      company: 'Example Garment Workshop', address: 'Mumbai', sampleNo: 'SMP-2627-0009', styleNo: 'LDCM-SH-2701', revision: 2, version: 3, madeOn: new Date('2026-12-15T06:30:00.000Z'), logo: null, washSymbols: {},
    })
  ).toString('latin1')
  check('Make PDF writes all ten sections, a page each, with no logo to draw', () => {
    assert.equal(tenPdf.split('/Type /Page\n').length - 1, 10)
    assert.match(tenPdf, /page 10 of 10/)
    assert.match(tenPdf, /Fit comments and revisions/)
  })
  check('Make PDF writes one page per section with the tech pack’s heading on each', () => {
    assert.ok(formPdf.startsWith('%PDF-'))
    assert.equal(formPdf.split('/Type /Page\n').length - 1, 9)
    assert.match(formPdf, /\(TECH PACK\)/)
    assert.match(formPdf, /Bill of materials/)
    assert.match(formPdf, /Labels and packing/)
    assert.match(formPdf, /page 9 of 9/)
  })
  // A real PDF comes out, with the tech pack's own words in it.
  const pdf = await techPack.buildTechPackPdf(packInput())
  check('Make tech pack writes a PDF with the sample in it', () => {
    const text = Buffer.from(pdf).toString('latin1')
    assert.ok(text.startsWith('%PDF-'), 'a PDF')
    assert.match(text, /\(TECH PACK\)/)
    assert.match(text, /SMP-2627-0009/)
    assert.match(text, /Single-needle side seams/)
  })
  // A measurement chart longer than a page: its headings start every page it is on, before its rows.
  const long = packInput()
  long.round.specification.measurements = Array.from({ length: 70 }, (_, i) => ({ name: `Point ${i + 1}`, sizeId: 'm', target: 50 + i, tolerance: 1, unit: 'cm' }))
  const longPdf = Buffer.from(await techPack.buildTechPackPdf(long)).toString('latin1')
  check('a long table repeats its headings at the top of each page it runs onto', () => {
    const pages = longPdf.split('/Type /Page\n').length - 1
    assert.ok(pages >= 2, `pages ${pages}`)
    const heads = longPdf.match(/\(Tolerance\) Tj/g) ?? []
    assert.ok(heads.length >= 2, `headings drawn ${heads.length} times`)
    // On the second page the headings come before that page's first row.
    const second = longPdf.indexOf('(Tolerance) Tj', longPdf.indexOf('(Tolerance) Tj') + 1)
    const nextRow = longPdf.slice(second).match(/\(Point (\d+)\) Tj/)
    const before = longPdf.slice(0, second).match(/\(Point (\d+)\) Tj/g) ?? []
    assert.ok(nextRow && Number(nextRow[1]) === before.length + 1, 'the row after the headings is the next one')
  })
  let reads = 0
  let fail = false
  const cache = flow.lookupsCache(async () => {
    reads++
    if (fail) throw Error('offline')
    return { items: [`read ${reads}`] }
  }, 30_000)
  assert.equal(cache.held(), null)
  const [a, b] = await Promise.all([cache.get(1_000), cache.get(1_000)])
  check('two screens asking at once share one read', () => {
    assert.equal(reads, 1)
    assert.equal(a, b)
    assert.deepEqual(cache.held(), { items: ['read 1'] })
  })
  const soon = await cache.get(20_000)
  check('within 30 seconds the lists are not read again', () => {
    assert.equal(reads, 1)
    assert.deepEqual(soon, { items: ['read 1'] })
  })
  cache.update((l) => ({ ...l, items: [...l.items, 'added here'] }))
  check('a material added on one sample stays in the lists the next one opens with', () =>
    assert.deepEqual(cache.held(), { items: ['read 1', 'added here'] })
  )
  fail = true
  await assert.rejects(cache.get(40_000))
  check('a failed read keeps what was held and is tried again next time', () => {
    assert.deepEqual(cache.held(), { items: ['read 1', 'added here'] })
  })
  fail = false
  const later = await cache.get(41_000)
  check('after 30 seconds the lists are read fresh', () => {
    assert.equal(reads, 3)
    assert.deepEqual(later, { items: ['read 3'] })
    assert.deepEqual(cache.held(), { items: ['read 3'] })
  })
  // Handover reuses the routing a route was filled from while the route still matches it (16 Dec 2026).
  const { routeMatchesRouting } = require('../packages/shared/src/sampleHandover.ts')
  check('a route matches its routing only with the same processes, in order, done the same way', () => {
    const a = { operationId: 'a', execution: 'IN_HOUSE' }
    const b = { operationId: 'b', execution: 'IN_HOUSE' }
    assert.equal(routeMatchesRouting([a, b], [a, b]), true)
    assert.equal(routeMatchesRouting([a, b], [a, { ...b, execution: 'OUTSOURCED' }]), false)
    assert.equal(routeMatchesRouting([a, b], [b, a]), false)
    assert.equal(routeMatchesRouting([a], [a, b]), false)
    assert.equal(routeMatchesRouting([], []), false)
  })
  // The specification shows the tech pack, never asks for it (16 Dec 2026).
  const { techPackRefFrom } = require('../packages/shared/src/sampling.ts')
  check('the tech pack shown is the newest made, else the newest uploaded, else what was typed', () => {
    const v1 = { fileName: 'Tech pack R1 v1.pdf', kind: 'TECH_PACK', createdAt: '2026-12-16T09:00:00Z', techPack: { version: 1 } }
    const v2 = { fileName: 'Tech pack R2 v2.pdf', kind: 'TECH_PACK', createdAt: '2026-12-15T09:00:00Z', techPack: { version: 2 } }
    const old = { fileName: 'buyer old.pdf', kind: 'TECH_PACK', createdAt: '2026-12-01T09:00:00Z' }
    const fresh = { fileName: 'buyer new.pdf', kind: 'TECH_PACK', createdAt: '2026-12-10T09:00:00Z' }
    const photo = { fileName: 'front.png', kind: 'PHOTO', createdAt: '2026-12-16T10:00:00Z' }
    assert.equal(techPackRefFrom([v1, v2, fresh], 'typed'), 'Tech pack R2 v2.pdf')
    assert.equal(techPackRefFrom([old, fresh, photo], 'typed'), 'buyer new.pdf')
    assert.equal(techPackRefFrom([photo], '  typed  '), 'typed')
    assert.equal(techPackRefFrom([], ''), '')
  })
  // The tech pack reads what the sample already says (16 Dec 2026).
  check('“What changed” starts from the reason of the round after the last version', () => {
    const rounds = [{ revision: 1, specification: {} }, { revision: 2, specification: { reason: 'Sleeve shortened' } }]
    assert.equal(tpf.roundReasonSince(rounds, 1), 'Sleeve shortened')
    assert.equal(tpf.roundReasonSince(rounds, 2), '')
    assert.equal(tpf.roundReasonSince(rounds, null), 'Sleeve shortened')
    assert.equal(tpf.roundReasonSince([{ revision: 3, specification: { reason: '  ' } }, ...rounds], 1), 'Sleeve shortened')
  })
  check('the cover reads season and garment from the style, with how it is made', () => {
    const request = {
      ...packInput().request,
      rounds: tpRounds,
      season: 'SS-27',
      style: { code: 'LDCM-SH-2701', name: 'Camp shirt', season: 'AW-27', category: 'Shirt', collarType: 'Cuban', sleeveType: 'Half', fit: 'Boxy', gsm: 140, fabricItem: { name: 'Poplin' } },
    }
    const facts = Object.fromEntries(tpf.coverFacts(request, tpRound2, tpf.styleColours(tpRounds)))
    assert.equal(facts['Season'], 'AW-27')
    assert.equal(facts['Garment type'], 'Shirt')
    assert.deepEqual([facts['Fabric'], facts['GSM'], facts['Collar'], facts['Sleeve'], facts['Fit']], ['Poplin', '140', 'Cuban', 'Half', 'Boxy'])
    assert.equal(facts['Buyer’s style ref'], 'BS-01')
  })
  check('a tech pack saved before keeps nothing of its own construction or buyer’s style ref', () => {
    const old = tpShared.normaliseTechPackContent({ construction: [{ area: 'Collar' }], cover: { buyerStyleRef: 'X', description: 'D' } })
    assert.equal('construction' in old, false)
    assert.equal(old.cover.buyerStyleRef, undefined)
    assert.equal(old.cover.description, 'D')
  })
  check('the construction page prints the specification’s filled rows', () => {
    const input = tpPagesInput()
    input.round = {
      ...input.round,
      specification: {
        ...input.round.specification,
        constructionRows: [
          { area: 'Collar', seam: '301 lockstitch', spi: 12, finish: '', notes: '' },
          { area: 'Cuff', seam: '', spi: null, finish: '', notes: '' },
        ],
      },
    }
    const page = tpPages.techPackPages(input).find((p) => p.section === 'construction')
    assert.deepEqual(page.tables[0].rows, [['Collar', '301 lockstitch', '12', '—', '—']])
    assert.deepEqual(tpPages.techPackPrinted(input).construction, [{ area: 'Collar', seam: '301 lockstitch', spi: 12, finish: '', notes: '' }])
  })
  check('“changed since” counts construction only once a version recorded it', () => {
    const before = { colours: [], materials: [], measurements: [] }
    const now = { ...before, construction: [{ area: 'Collar', seam: '301', spi: 12, finish: '', notes: '' }] }
    assert.equal(tpf.techPackChangedSince(now, before), false)
    assert.equal(tpf.techPackChangedSince(now, { ...before, construction: [] }), true)
    assert.equal(tpf.techPackChangedSince(now, now), false)
  })
  // Review, 16 Dec 2026.
  check('a grid of colours with no pieces yet starts with every size of the run switched on', () => {
    const d = spec2.fromSpec({ ...sample(), colours: [{ colour: 'White', sizes: [] }, { colour: 'Navy', sizes: [] }], materials: [] }, { runSizeIds: ['m', 'l'] })
    assert.deepEqual(d.sizeIds, ['m', 'l'])
    // Opened and not touched is still no change.
    const saved = spec2.toSpec(d)
    assert.equal(spec2.changedTabs(spec2.toSpec(spec2.fromSpec(saved, { runSizeIds: ['m', 'l'] })), saved).style, false)
  })
  const { constructionLines } = require('../packages/shared/src/sampling.ts')
  check('a released round says how it is made: its filled construction rows, then its notes', () => {
    const lines = constructionLines({
      construction: 'Press all seams open',
      constructionRows: [
        { area: 'Collar', seam: '301 lockstitch', spi: 12, finish: 'Top-stitch 1/16 in', notes: '' },
        { area: 'Cuff', seam: '', spi: null, finish: '', notes: '' },
        { area: 'Hem', seam: '', spi: null, finish: '', notes: 'Double turned' },
      ],
    })
    assert.deepEqual(lines, ['Collar: 301 lockstitch, 12 SPI, Top-stitch 1/16 in', 'Hem: Double turned', 'Press all seams open'])
    assert.deepEqual(constructionLines({ construction: '', constructionRows: [] }), [])
  })
  check('the tech pack leaves out a colour at 0 pieces, taking it from a round that made it', () => {
    const r1 = { id: 'a', revision: 1, state: 'APPROVED', specification: { ...sample(), colours: [{ colour: 'Navy', sizes: [{ sizeId: 'm', qty: 1 }] }] }, decision: null }
    const r2 = {
      id: 'b',
      revision: 2,
      state: 'DRAFT',
      specification: { ...sample(), colours: [{ colour: 'Navy', sizes: [] }, { colour: 'Teal', sizes: [{ sizeId: 'm', qty: 0 }] }, { colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] }] },
      decision: null,
    }
    assert.deepEqual(tpf.styleColours([r2, r1]).map((c) => [c.colour, c.revision]), [['White', 2], ['Navy', 1]])
  })
  // ── The sample BOM is the Masters BOM (16 Dec 2026, part 2) ─────────────────
  const sbom = require('../packages/shared/src/sampleBom.ts')
  const sbShared = require('../packages/shared/src/sampling.ts')
  const grid = { colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }, { sizeId: 'l', qty: 1 }] }, { colour: 'Navy', sizes: [{ sizeId: 'm', qty: 1 }] }] }
  const bomLine = (componentItemId, qtyPerUnit, over = {}) => ({ componentItemId, component: null, departmentId: null, qtyPerUnit, wastagePercent: 0, unitCost: 50, categoryName: 'Fabric', sizes: [], ...over })
  const bomOf = (id, colors, lines) => ({ id, version: '1.0', colors, color: colors[0] ?? null, lines })
  check('a BOM for every colour gives all-colour rows', () => {
    const rows = sbom.materialsFromBoms(grid, [bomOf('b1', ['White', 'Navy'], [bomLine('fab', 1.5)])], [])
    assert.deepEqual(rows.map((r) => [r.itemId, r.colour, r.qtyPerPiece, r.bomId, r.source]), [['fab', null, 1.5, 'b1', 'PURCHASE']])
  })
  check('a BOM for some colours gives a row per colour', () => {
    const rows = sbom.materialsFromBoms(grid, [bomOf('b1', ['White'], [bomLine('fab', 1.5)]), bomOf('b2', ['Navy'], [bomLine('fab2', 1.4)])], [])
    assert.deepEqual(rows.map((r) => [r.bomId, r.itemId, r.colour]), [['b1', 'fab', 'White'], ['b2', 'fab2', 'Navy']])
  })
  check('per-size quantities count each size at its own quantity', () => {
    const line = { colour: 'White', qtyPerPiece: 1.5, wastagePct: 0, sizeQty: { l: 1.8 } }
    assert.equal(sbShared.requiredQtyFor(line, grid), 4.8)
    assert.equal(sbShared.requiredQtyFor({ ...line, sizeQty: null }, grid), 4.5)
  })
  check('a row found again keeps its source, override and remarks', () => {
    const before = sbom.materialsFromBoms(grid, [bomOf('b1', ['White', 'Navy'], [bomLine('fab', 1.5)])], [])
    const kept = [{ ...before[0], id: 'row-1', source: 'STORE', requiredOverride: true, requiredQty: 9, overrideReason: 'Spare for the buyer', remarks: 'Roll 7' }]
    const after = sbom.materialsFromBoms(grid, [bomOf('b1', ['White', 'Navy'], [bomLine('fab', 1.6)])], kept)
    assert.deepEqual(
      [after[0].id, after[0].source, after[0].requiredOverride, after[0].requiredQty, after[0].overrideReason, after[0].remarks, after[0].qtyPerPiece],
      ['row-1', 'STORE', true, 9, 'Spare for the buyer', 'Roll 7', 1.6]
    )
  })
  check('a line with no part takes its category', () => {
    const rows = sbom.materialsFromBoms(grid, [bomOf('b1', [], [bomLine('fab', 1), bomLine('btn', 6, { component: 'Front', categoryName: 'Buttons' }), bomLine('x', 1, { categoryName: null })])], [])
    assert.deepEqual(rows.map((r) => r.component), ['Fabric', 'Front', 'Material'])
  })
  check('cover gaps name the colour with no BOM and the colour in two', () => {
    const spec = { ...grid, boms: [{ bomId: 'b1', version: '1.0', colours: ['White'] }, { bomId: 'b2', version: '1.1', colours: ['White'] }] }
    assert.deepEqual(sbShared.bomCoverGaps(spec), ['White is in two BOMs (v1.0, v1.1). Keep it in one.', 'Navy has no BOM yet. Make one, or add Navy to a BOM.'])
    assert.deepEqual(sbShared.bomCoverGaps({ ...grid, boms: [{ bomId: 'b1', version: '1.0', colours: [] }] }), [])
  })
  check('an old spec reads with no BOMs', () => {
    assert.deepEqual(sbShared.normaliseSpec({}).boms, [])
  })
  check('the BOM form opens preset to a sample’s style, and revises a sample’s record BOM', () => {
    const form = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'apps/web/src/components/masters/BomFormDialog.tsx'), 'utf8')
    for (const prop of ['presetStyle?:', 'lockStyle?:', 'presetColours?:', 'onSavedBom?:', 'forSample?:']) assert.ok(form.includes(prop), prop)
    assert.match(form, /const revising = current\?\.status === 'APPROVED' \|\| !!current\?\.sampleRecord/)
    assert.match(form, /disabled=\{isEdit \|\| lockStyle\}/)
  })
  check('the editor keeps the round’s BOMs, and a change to them marks Materials', () => {
    const boms = [{ bomId: 'b1', version: '1.0', colours: [] }]
    const d = spec2.fromSpec({ ...sample(), boms }, { runSizeIds: run })
    assert.deepEqual(spec2.toSpec(d).boms, boms)
    const moved = spec2.toSpec({ ...d, boms: [{ bomId: 'b2', version: '1.1', colours: [] }] })
    assert.equal(spec2.changedTabs(moved, spec2.toSpec(d)).materials, true)
  })
  check('a chip list shows a word the record has that the list does not, ticked and marked', () => {
    const { chipChoices } = require('../apps/web/src/components/masters/chipChoices.ts')
    const out = chipChoices([{ value: 'Shirt', label: 'Shirt' }], ['T-Shirt', 'shirt'])
    assert.deepEqual(out, [{ value: 'Shirt', label: 'Shirt', unlisted: false }, { value: 'T-Shirt', label: 'T-Shirt', unlisted: true }])
  })
  check('the screen works out a BOM row’s per-size quantity as the server does', () => {
    const s = { ...sample(), colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }, { sizeId: 'l', qty: 1 }] }], materials: [{ ...sample().materials[0], id: 'r1', colour: null, qtyPerPiece: 1.5, wastagePct: 0, requiredOverride: false, requiredQty: 4.8, bomId: 'b1', sizeQty: { l: 1.8 } }] }
    const out = spec2.toSpec(spec2.fromSpec(s, { runSizeIds: run })).materials[0]
    assert.deepEqual([out.requiredQty, out.bomId, out.sizeQty], [4.8, 'b1', { l: 1.8 }])
  })
  // LD-559: the merchandiser's first test (24 Dec 2026).
  const readSrc = (p) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', p), 'utf8')
  check('In-house or client: which brands, which buyer fields', () => {
    const brands = [{ id: 'own', name: 'LD', type: 'LD_COTTON_MILLS' }, { id: 'out', name: 'MILANGE', type: 'CUSTOM' }, { id: 'old', name: 'No type' }]
    assert.equal(flow.IN_HOUSE_LABEL, 'In-house')
    assert.equal(flow.sampleForOf(null), 'IN_HOUSE')
    assert.equal(flow.sampleForOf('  '), 'IN_HOUSE')
    assert.equal(flow.sampleForOf('cust-1'), 'CLIENT')
    assert.deepEqual(flow.brandsFor(brands, 'IN_HOUSE').map((b) => b.id), ['own', 'old'])
    assert.deepEqual(flow.brandsFor(brands, 'CLIENT').map((b) => b.id), ['own', 'out', 'old'])
    assert.equal(flow.keptBrand('out', brands, 'IN_HOUSE'), '')
    assert.equal(flow.keptBrand('own', brands, 'IN_HOUSE'), 'own')
    assert.equal(flow.keptBrand('out', brands, 'CLIENT'), 'out')
    assert.equal(flow.partyProblem('CLIENT', ''), 'Pick the buyer, or choose In-house.')
    assert.equal(flow.partyProblem('CLIENT', 'c'), '')
    assert.equal(flow.partyProblem('IN_HOUSE', ''), '')
    assert.deepEqual(flow.partyFields('IN_HOUSE', { customerId: 'c', buyerRef: 'PO 7', buyerStyleRef: 'BY-1', title: 't' }), { customerId: null, buyerRef: '', buyerStyleRef: '', title: 't' })
    const client = { customerId: 'c', buyerRef: 'PO 7', buyerStyleRef: 'BY-1' }
    assert.deepEqual(flow.partyFields('CLIENT', client), client)
  })
  check('In-house: the words replace "Internal development" everywhere', () => {
    const fs = require('node:fs'), path = require('node:path')
    const hits = []
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name) && fs.readFileSync(p, 'utf8').includes('Internal development')) hits.push(p) } }
    walk(path.join(__dirname, '..', 'apps/web/src'))
    walk(path.join(__dirname, '..', 'apps/api/src'))
    assert.deepEqual(hits, [])
    const register = readSrc('apps/web/src/components/sampling/SampleRegister.tsx')
    assert.match(register, /<SampleForChoice value=\{sampleFor\}/)
    assert.match(register, /partyFields\(sampleFor/)
    assert.match(register, /hideBuyerStyleRef=\{!client\}/)
    const editor = readSrc('apps/web/src/components/sampling/SampleRequestEditor.tsx')
    assert.match(editor, /Sample for/)
    assert.match(editor, /Client or party/)
    assert.match(editor, /role="radiogroup"/)
    assert.match(editor, /sampleForOf\(request\.customerId\)/)
    assert.match(editor, /Saving clears the buyer, buyer reference and buyer style reference\./)
    assert.match(editor, /hideBuyerStyleRef/)
  })
  check('New request: opens on the tech pack it was given', () => {
    // sampleHref writes step, round, read, uploadFailed in that order (URLSearchParams in insertion order).
    assert.equal(flow.sampleHref('SMP-2627-0009', { step: 'Brief', read: 'att-1' }), '/sampling/requests/SMP-2627-0009?step=Brief&read=att-1')
    assert.equal(flow.sampleHref('SMP-2627-0009', { step: 'Brief', uploadFailed: true }), '/sampling/requests/SMP-2627-0009?step=Brief&uploadFailed=1')
    assert.equal(flow.sampleHref('SMP-2627-0009', { step: 'Brief', round: 2, read: 'att-1' }), '/sampling/requests/SMP-2627-0009?step=Brief&round=2&read=att-1')
    assert.equal(flow.sampleHref('SMP-2627-0009', { read: '', uploadFailed: false }), '/sampling/requests/SMP-2627-0009')
    const files = readSrc('apps/web/src/components/sampling/SampleFiles.tsx')
    assert.match(files, /Add the buyer's tech pack when you have it, or create our own\./)
    assert.match(files, /initialReading/)
    const register = readSrc('apps/web/src/components/sampling/SampleRegister.tsx')
    assert.match(register, /'Create request'/)
    assert.doesNotMatch(register, /Create & add tech pack/)
    assert.doesNotMatch(register, /The tech pack is attached in the next step/)
    assert.match(register, /Or leave them for Read to fill from the tech pack\./)
    assert.match(register, /attachSampleFile/)
    assert.match(register, /can\('sampling', 'edit'\)/) // the upload box only for people who may attach
    assert.match(readSrc('apps/web/src/components/sampling/techPack/TechPackReadWindow.tsx'), /startNow/)
  })
  check('New request: one upload path, the failed-upload note, and a read that starts once', () => {
    // The two steps of a file's upload are written once, in the shared box, and the sampling pieces call them.
    const box = readSrc('apps/web/src/components/purchase/AttachmentsBox.tsx')
    assert.match(box, /export async function sendRecordFile\(/)
    assert.match(box, /sendRecordFile\(basePath, id, file, uploadBody\)/)
    assert.doesNotMatch(box, /sendSampleFile|attachSampleFile/) // Purchase shares this box: nothing of Sampling in it
    const upload = readSrc('apps/web/src/components/sampling/sampleUpload.ts')
    assert.match(upload, /export async function sendSampleFile\(/)
    assert.match(upload, /sendRecordFile\('\/sampling', requestId, file, body\)/)
    assert.match(upload, /export async function attachSampleFile\(/)
    assert.match(upload, /action: 'ATTACH'/)
    const win = readSrc('apps/web/src/components/sampling/techPack/TechPackWindow.tsx')
    assert.match(win, /sendSampleFile\(request\.id, new File\(\[bytes\], fileName, \{ type: 'application\/pdf' \}\), \{ forTechPack: true \}\)/)
    assert.doesNotMatch(win, /attachments\/upload-url/)
    // The register keeps Create busy through the upload, and a failed upload still opens the request.
    const register = readSrc('apps/web/src/components/sampling/SampleRegister.tsx')
    assert.match(register, /attachSampleFile\(r\.data, pack\)[\s\S]*?done\(r\.data, \{ readId, uploadError \}\)/) // done only after the upload settles
    assert.match(register, /const canAttach = can\('sampling', 'edit'\)/)
    assert.match(register, /\{canAttach && \(\s*<Section icon=\{Paperclip\} title="Tech pack">/) // no box without edit
    assert.match(register, /if \(pack && canAttach\)/) // and no upload; Create still works
    assert.match(register, /accept="\.pdf,\.jpg,\.jpeg,\.png"/)
    assert.match(register, /readId/)
    assert.match(register, /uploadError/)
    assert.match(register, /uploadFailed: !!uploadError/)
    assert.match(register, /lookups\.readerOn && readableFile\(/)
    // The address carries only the file's id and a flag; the workspace says the sentence.
    const page = readSrc('apps/web/src/app/(dashboard)/sampling/requests/[ref]/page.tsx')
    assert.match(page, /search\.get\('read'\)/)
    assert.match(page, /search\.get\('uploadFailed'\) === '1'/)
    assert.match(page, /The request was made, but the tech pack did not upload\. Upload it in Files\./)
    // Taken once, then let go of the address, so a reload neither reads again nor repeats the note.
    assert.match(page, /q\.delete\('read'\)/)
    assert.match(page, /window\.history\.replaceState\(/)
    const workspace = readSrc('apps/web/src/components/sampling/SampleWorkspace.tsx')
    assert.match(workspace, /initialRead/)
    assert.match(workspace, /initialNote/)
    assert.match(workspace, /initialReading=\{/)
    const files = readSrc('apps/web/src/components/sampling/SampleFiles.tsx')
    assert.match(files, /canEdit && lookups\.readerOn && readableFile\(/)
    assert.match(files, /startNow=\{/)
    const reader = readSrc('apps/web/src/components/sampling/techPack/TechPackReadWindow.tsx')
    assert.match(reader, /startNow\?: boolean/)
  })
  check('New request: a link alone never starts a paid read; only the request just made does', () => {
    // The address names the file, so opening a link may show its Read window but never calls the model.
    // The start is kept in this browser tab by the Create window, and taken once by Files.
    const register = readSrc('apps/web/src/components/sampling/SampleRegister.tsx')
    assert.match(register, /markReadOnOpen\(/)
    assert.match(register, /readId = attachment\.id[\s\S]*?markReadOnOpen\(readId\)[\s\S]*?done\(r\.data, \{ readId, uploadError \}\)/) // marked only when readId is set, before it navigates
    const files = readSrc('apps/web/src/components/sampling/SampleFiles.tsx')
    assert.match(files, /takeReadOnOpen\(/)
    assert.match(files, /setReadStarts\(takeReadOnOpen\(made\.id\)\)/)
    assert.doesNotMatch(files, /setReadStarts\(true\)/) // the address alone never starts a read
    const upload = readSrc('apps/web/src/components/sampling/sampleUpload.ts')
    assert.match(upload, /sessionStorage/)
    assert.match(upload, /export function markReadOnOpen\(/)
    assert.match(upload, /export function takeReadOnOpen\(/)
    // The hint points to Read, which only whoever may edit has (and only with the reader on).
    assert.match(register, /\{canAttach && lookups\.readerOn && \(\s*<p [^>]*>Or leave them for Read to fill from the tech pack\./)
  })
  check('Average per piece: what was used over the pieces made, else planned', () => {
    const spec = { colours: [{ colour: 'Navy', sizes: [{ sizeId: 'M', qty: 2 }] }, { colour: 'White', sizes: [{ sizeId: 'M', qty: 3 }] }] }
    const stitching = { id: 'st', sequence: 1, name: 'Stitching', execution: 'IN_HOUSE', departmentId: null, vendorId: null, completedAt: null, doneQty: null, rejectedQty: null }
    const fresh = { specification: spec, stages: [stitching], works: [], transfers: [], jobWorks: [] }
    // Nothing made yet: the pieces planned, the colour matched however it is spelt.
    assert.deepEqual(flow.piecesForLine(fresh, 'navy '), { pieces: 2, planned: true })
    assert.deepEqual(flow.piecesForLine(fresh, null), { pieces: 5, planned: true })
    // The last step recorded 2 Navy pieces done: those count, as the sample cost counts them.
    const made = { ...fresh, works: [{ id: 'w', stageId: 'st', cells: [{ colour: 'Navy', sizeId: 'M', done: 2, rejected: 0 }] }] }
    assert.deepEqual(flow.piecesForLine(made, 'Navy'), { pieces: 2, planned: false })
    assert.deepEqual(flow.piecesForLine(made, null), { pieces: 2, planned: false })
    // No White made yet: White still divides by its planned pieces.
    assert.deepEqual(flow.piecesForLine(made, 'White'), { pieces: 3, planned: true })
    // A round with no pieces at all.
    assert.deepEqual(flow.piecesForLine({ ...fresh, specification: { colours: [] } }, null), { pieces: 0, planned: true })
    assert.equal(flow.averagePerPiece(2.7, 2), 1.35)
    assert.equal(flow.averagePerPiece(1, 3), 0.333)
    assert.equal(flow.averagePerPiece(2, 0), null)
    assert.equal(flow.averagePerPiece(-1, 2), null)
    assert.equal(flow.averageText(1.35, 'm'), '1.35 m/pc')
    assert.equal(flow.averageText(1.35, ''), '1.35 /pc')
    assert.equal(flow.averageText(null, 'm'), '—')
    assert.equal(flow.roundHasWaste({ materials: [{ wasteQty: '0' }, { wasteQty: '0.5' }] }), true)
    assert.equal(flow.roundHasWaste({ materials: [{ wasteQty: '0' }] }), false)
    const batch = readSrc('apps/web/src/components/sampling/SampleMaterialBatch.tsx')
    assert.match(batch, /Average per piece/)
    assert.doesNotMatch(batch, /'waste'/)
    assert.match(batch, /What is not used stays on the line, to return to the store from its own Record button\./)
    const ws = readSrc('apps/web/src/components/sampling/SampleWorkspace.tsx')
    assert.match(ws, /roundHasWaste\(/)
    assert.match(ws, /<th className="text-right">Average<\/th>/)
  })
  check('Tech pack construction: editable only where it can be saved', () => {
    assert.equal(flow.constructionLock({ canEdit: false, roundState: 'DRAFT', revision: 1, specHeld: false }), 'Changing construction needs the right to edit samples.')
    assert.equal(flow.constructionLock({ canEdit: true, roundState: 'RELEASED', revision: 2, specHeld: false }), 'Fixed for round 2; start a new round to change it.')
    assert.equal(flow.constructionLock({ canEdit: true, roundState: 'DRAFT', revision: 1, specHeld: true }), 'Save or discard the specification first.')
    assert.equal(flow.constructionLock({ canEdit: true, roundState: 'DRAFT', revision: 1, specHeld: false }), null)
    assert.deepEqual(flow.SPEC_PART_OF, { construction: 'style', materials: 'materials', colourways: 'style', measurements: 'measurements' })
    const parts = readSrc('apps/web/src/components/sampling/techPack/TechPackParts.tsx')
    assert.match(parts, /Upload picture/)
    assert.match(parts, /Save construction/)
    assert.match(parts, /Open Specification → /)
    assert.match(parts, /The bill of materials is the sample’s BOM/)
    const win = readSrc('apps/web/src/components/sampling/techPack/TechPackWindow.tsx')
    assert.match(win, /canAttach/) // Upload picture only for people who may attach
    assert.match(win, /'SAVE_DRAFT'/)
    assert.match(win, /onSpecSaved/)
    assert.match(readSrc('apps/web/src/components/sampling/SampleSpecEditor.tsx'), /reveal/)
  })
  check('Tech pack construction: what counts as an unsaved change, and where each button leads', () => {
    const row = (area, seam = '') => ({ area, seam, spi: null, finish: '', notes: '' })
    const saved = { rows: [row('Collar'), row('Sleeve', '301 lockstitch')], notes: 'Top-stitch all round' }
    // Typed the same as saved: nothing to save, whatever keys the rows carry.
    assert.equal(flow.constructionEdited({ rows: saved.rows.map((r, i) => ({ ...r, key: `k${i}` })), notes: saved.notes }, saved), false)
    // A stitch, a row, a row less, the notes: each is a change.
    assert.equal(flow.constructionEdited({ rows: [row('Collar', '401 chainstitch'), saved.rows[1]], notes: saved.notes }, saved), true)
    assert.equal(flow.constructionEdited({ rows: [...saved.rows, row('Cuff')], notes: saved.notes }, saved), true)
    assert.equal(flow.constructionEdited({ rows: [saved.rows[0]], notes: saved.notes }, saved), true)
    assert.equal(flow.constructionEdited({ rows: saved.rows, notes: 'Top-stitch 1/16 in' }, saved), true)
    assert.equal(flow.constructionEdited({ rows: [{ ...saved.rows[0], spi: 12 }, saved.rows[1]], notes: saved.notes }, saved), true)
    const win = readSrc('apps/web/src/components/sampling/techPack/TechPackWindow.tsx')
    // Sent to the latest round's specification, as a draft save, and the page reopens its editor on it.
    assert.match(win, /post\(\s*'SAVE_DRAFT',\s*\{ constructionRows: .*construction: typed\.notes \},\s*round\.id\s*\)/)
    assert.match(win, /onSpecSaved\(updated\)/)
    // A refusal keeps what was typed and says the server's sentence.
    assert.match(win, /setConstructionError\(apiErrorMessage\(e,/)
    assert.match(win, /setTyped\(null\)\s*\n?\s*\/\/[^\n]*\n?\s*onSpecSaved/) // typed is let go only after the save went through
    // Unsaved construction counts as unsaved: Close and the Open Specification buttons ask first; a PDF waits for it.
    assert.match(win, /const dirty = \(!!content && JSON\.stringify\(content\) !== saved\) \|\| constructionChanged/)
    assert.match(win, /const leave = \(then: \(\) => void\) =>/)
    assert.match(win, /const close = \(\) => leave\(onClose\)/)
    assert.match(win, /leave\(\(\) => \{\s*onClose\(\)\s*onOpenSpec\(SPEC_PART_OF\[s\]\)/)
    assert.match(win, /constructionChanged \? 'Save the construction first/)
    // It can be saved only where it is not locked, and Upload picture is given only to whoever may attach.
    assert.match(win, /if \(!typed \|\| lock !== null\) return/)
    // The reason starts from the right to edit, never from "files are open": someone who may edit is never told they may not.
    assert.match(win, /constructionLock\(\{ canEdit: canChange, roundState: round\.state, revision: round\.revision, specHeld: !!held \}\)/)
    assert.doesNotMatch(win, /canEdit: canAttach/)
    assert.match(win, /\(canAttach \? null : closedReason \|\|/) // a closed request with a draft round says why it is closed
    // The order when several apply: the right, then the round, then the specification behind.
    assert.equal(flow.constructionLock({ canEdit: false, roundState: 'RELEASED', revision: 2, specHeld: true }), 'Changing construction needs the right to edit samples.')
    assert.equal(flow.constructionLock({ canEdit: true, roundState: 'RELEASED', revision: 2, specHeld: true }), 'Fixed for round 2; start a new round to change it.')
    assert.match(win, /onUpload=\{canAttach \? uploadPicture : undefined\}/)
    // A refused upload is shown at the window's error line, which is scrolled into view.
    assert.match(win, /const showError = \(message: string\) => \{\s*setError\(message\)\s*const body = top\.current\?\.closest\('\.sheet-body'\)\s*if \(body\) body\.scrollTo\(\{ top: 0, behavior: 'smooth' \}\)/)
    assert.match(win, /if \(full\) return showError\(full\)/)
    assert.match(win, /showError\(apiErrorMessage\(e, 'The picture could not be added\. Try again\.'\)\)/)
    assert.doesNotMatch(win, /setError\(apiErrorMessage\(e, 'The picture could not be added/)
    assert.match(win, /sendSampleFile\(request\.id, file\)/)
    assert.match(win, /post\('ATTACH', \{ fileName: sent\.fileName, storagePath: sent\.storagePath \}, round\.id\)/)
    // The three fed sections and construction each open their own part.
    for (const s of ['construction', 'materials', 'colourways', 'measurements']) assert.match(win, new RegExp(`onOpen=\\{openIn\\('${s}'\\)\\}`))
    const parts = readSrc('apps/web/src/components/sampling/techPack/TechPackParts.tsx')
    // Upload picture sits inside the part's `!readOnly` branch, beside Add sketch: never on a read-only part
    assert.match(parts, /\{!readOnly && \(\s*<div className="flex flex-wrap items-center gap-2">\s*<button[\s\S]*?<Plus size=\{14\} \/> Add sketch[\s\S]*?\{onUpload && \([\s\S]*?Upload picture/)
    assert.match(parts, /accept="image\/\*"/)
    assert.match(parts, /Add a picture here or in Files to use it\./)
    // With rows, the bill of materials still says it is the sample's BOM.
    assert.match(parts, /<FromSpec part="Materials" source="the sample’s BOM"/)
    assert.match(parts, /From \{source\}\. Change it in Specification → \{part\}\./)
    // The workspace goes to the latest round first (its round change asks about unsaved edits itself), switches to
    // the Technical step, and unfolds the part only where that round's specification has an editor.
    const ws = readSrc('apps/web/src/components/sampling/SampleWorkspace.tsx')
    assert.match(ws, /const changeRound = \(id: string\): boolean => \{\s*if \(dirty && !window\.confirm\('Discard the unsaved specification changes\?'\)\) return false/)
    assert.match(ws, /const openSpec = \(part: SpecTab\) => \{\s*const newest = request\.rounds\[0\]\s*if \(newest\.id !== round\.id && !changeRound\(newest\.id\)\) return\s*setTab\('Technical'\)\s*if \(newest\.state === 'DRAFT' && edit\) setReveal\(\{ key: part, n: Date\.now\(\) \}\)/)
    assert.match(ws, /onOpenSpec=\{openSpec\}/)
    assert.match(ws, /reveal=\{reveal\}/)
    assert.match(ws, /onRevealed=\{\(\) => setReveal\(null\)\}/)
    const files = readSrc('apps/web/src/components/sampling/SampleFiles.tsx')
    assert.match(files, /canAttach=\{open\}/)
    assert.match(files, /canChange=\{canEdit\}/) // the right itself, not "open"
    assert.match(files, /closedReason=\{closedReason\}/)
    assert.match(files, /onSpecSaved=\{\(updated\) => onFilled\(updated\)\}/)
    assert.match(files, /onOpenSpec=\{onOpenSpec\}/)
    // The editor shows a reveal whenever one is set, as it opens too (the round was just switched), and says it was
    // shown so the page lets it go: a reopening after a save has none to show again.
    const editor = readSrc('apps/web/src/components/sampling/SampleSpecEditor.tsx')
    assert.match(editor, /useEffect\(\(\) => \{\s*if \(!reveal\) return\s*const key = reveal\.key\s*setOpen\(\(was\) => new Set\(\[\.\.\.was, key\]\)\)/)
    assert.match(editor, /onRevealed\?\.\(\)/)
    assert.doesNotMatch(editor, /revealed = useRef/)
  })
  // Final review (24 Dec 2026): what Edit details keeps, the brand on a switch, and the average over all use.
  check('Edit details: the buyer fields are cleared only on a switch to In-house', () => {
    const refs = { customerId: null, buyerRef: 'PO 7', buyerStyleRef: 'VH-FT26A', title: 't' }
    // Already in-house, with a style ref the reader filled: kept on any other edit.
    assert.deepEqual(flow.partyEdits(null, 'IN_HOUSE', refs), refs)
    // Switched from a client: the buyer, its reference and style reference go.
    assert.deepEqual(flow.partyEdits('c', 'IN_HOUSE', { ...refs, customerId: 'c' }), { customerId: null, buyerRef: '', buyerStyleRef: '', title: 't' })
    const client = { customerId: 'c', buyerRef: 'PO 7', buyerStyleRef: 'BY-1' }
    assert.deepEqual(flow.partyEdits('c', 'CLIENT', client), client)
    assert.deepEqual(flow.partyEdits(null, 'CLIENT', client), client)
    const editor = readSrc('apps/web/src/components/sampling/SampleRequestEditor.tsx')
    assert.match(editor, /save\(partyEdits\(request\.customerId, sampleFor, draft\)\)/)
    assert.doesNotMatch(editor, /save\(partyFields\(/)
    assert.doesNotMatch(editor, /text-amber-500/)
    assert.match(editor, /warn-text/)
  })
  check('Edit details: an outside brand stays only where it cannot or need not change', () => {
    const brands = [{ id: 'own', name: 'LD', type: 'LD_COTTON_MILLS' }, { id: 'out', name: 'MILANGE', type: 'CUSTOM' }, { id: 'out2', name: 'Other', type: 'CUSTOM' }]
    // Locked, or saved in-house: the saved outside brand stays offered and kept.
    assert.deepEqual(flow.editBrands(brands, 'IN_HOUSE', { id: 'out', keep: true }).map((b) => b.id), ['own', 'out'])
    assert.equal(flow.editBrandAfter('out', brands, 'IN_HOUSE', { id: 'out', keep: true }), 'out')
    assert.equal(flow.editBrandAfter('out2', brands, 'IN_HOUSE', { id: 'out', keep: true }), 'out')
    // A free switch from a client to in-house: only our own brands, and Save asks for one.
    assert.deepEqual(flow.editBrands(brands, 'IN_HOUSE', { id: 'out', keep: false }).map((b) => b.id), ['own'])
    assert.equal(flow.editBrandAfter('out', brands, 'IN_HOUSE', { id: 'out', keep: false }), '')
    assert.equal(flow.editBrandAfter('own', brands, 'IN_HOUSE', { id: 'out', keep: false }), 'own')
    assert.deepEqual(flow.editBrands(brands, 'CLIENT', { id: 'out', keep: false }).map((b) => b.id), ['own', 'out', 'out2'])
    const editor = readSrc('apps/web/src/components/sampling/SampleRequestEditor.tsx')
    assert.match(editor, /editBrandAfter\(/)
    assert.match(editor, /Choose a brand for this request\./)
  })
  check('Average per piece: over everything the line used, earlier use included', () => {
    assert.equal(flow.averageAfterUse({ usedQty: '1' }, 4, 2), 2.5)
    assert.equal(flow.averageAfterUse({ usedQty: '0' }, 2.7, 2), 1.35)
    assert.equal(flow.averageAfterUse({ usedQty: '1' }, 0, 2), 0.5)
    assert.equal(flow.averageAfterUse({ usedQty: '1' }, 1, 0), null)
    assert.match(readSrc('apps/web/src/components/sampling/SampleMaterialBatch.tsx'), /averageAfterUse\(m, used, p\.pieces\)/)
    const ws = readSrc('apps/web/src/components/sampling/SampleWorkspace.tsx')
    // The table's average says when it is over planned pieces, as the window does.
    assert.match(ws, /on planned pieces/)
    // The "did not upload" note goes once a file is added.
    assert.match(ws, /setWarnings\(\(w\) => w\.filter\(\(x\) => x !== initialNote\)\)/)
  })
  // The merchandiser's walk through Making, QC, the buyer and handover (24 Dec 2026).
  // The page would not scroll: the BOM window locked it twice and unlocked in the
  // wrong order, so the page stayed locked after it closed, on every screen after.
  check('Windows share one page lock: the page scrolls again once the last closes, in any order', () => {
    const { lockBodyScroll } = require('../apps/web/src/lib/scrollLock.ts')
    const page = { style: { overflow: '' } }
    const outer = lockBodyScroll(page)
    const inner = lockBodyScroll(page)
    assert.equal(page.style.overflow, 'hidden')
    // The BOM window's order: the frame inside lets go first, then the window around it.
    inner()
    assert.equal(page.style.overflow, 'hidden')
    outer()
    assert.equal(page.style.overflow, '')
    const a = lockBodyScroll(page)
    const b = lockBodyScroll(page)
    a()
    b()
    assert.equal(page.style.overflow, '')
    // A release counts once, however often it is called.
    const c = lockBodyScroll(page)
    const d = lockBodyScroll(page)
    c()
    c()
    assert.equal(page.style.overflow, 'hidden')
    d()
    assert.equal(page.style.overflow, '')
    // What the page had before the first window comes back.
    const own = { style: { overflow: 'auto' } }
    const e = lockBodyScroll(own)
    e()
    assert.equal(own.style.overflow, 'auto')
  })
  check('No window locks the page on its own: every one takes the shared lock', () => {
    const fs = require('node:fs')
    const path = require('node:path')
    const root = path.join(__dirname, '..', 'apps/web/src')
    const own = path.join(root, 'lib', 'scrollLock.ts')
    const offenders = []
    const walk = (dir) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name)
        if (f.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(f.name) && p !== own && /body\.style\.overflow/.test(fs.readFileSync(p, 'utf8')))
          offenders.push(path.relative(root, p))
      }
    }
    walk(root)
    assert.deepEqual(offenders, [])
    assert.match(readSrc('apps/web/src/components/ui/FormFrame.tsx'), /lockBodyScroll\(\)/)
  })
  check('The address follows the step, so a reload opens where the merchandiser was', () => {
    assert.equal(flow.stepAddress('?step=Making', 'Quality', null), '?step=Quality')
    assert.equal(flow.stepAddress('?step=Making&round=2', 'Costing', null), '?step=Costing')
    assert.equal(flow.stepAddress('', 'Handover', 1), '?step=Handover&round=1')
    assert.equal(flow.stepAddress('?step=Making&x=1', 'History', 3), '?step=History&x=1&round=3')
    assert.equal(flow.parseStep(new URLSearchParams(flow.stepAddress('', 'Buyer review', null)).get('step')), 'Buyer review')
    assert.match(readSrc('apps/web/src/components/sampling/SampleWorkspace.tsx'), /stepAddress\(/)
  })
  check('A saved note fades without moving what is under it', () => {
    const ws = readSrc('apps/web/src/components/sampling/SampleWorkspace.tsx')
    // Floating, so the buttons below stay where the pointer is when it goes.
    assert.match(ws, /\{message && \(\s*<p role="status" className="[^"]*\bfixed\b/)
  })
  check('No word of waste where it can no longer be recorded', () => {
    for (const p of [
      'apps/web/src/components/sampling/samplingFlow.ts',
      'apps/web/src/components/sampling/SampleHandover.tsx',
      'apps/web/src/components/sampling/SampleCost.tsx',
      'apps/api/src/services/sampleCost.service.ts',
      'apps/api/src/services/sampleHandover.service.ts',
    ])
      assert.doesNotMatch(readSrc(p), /used, wasted|use, waste|Used and wasted|wasted or returned|wasted and returned/, p)
  })

  // LD-578 (owner, 25 Dec 2026): Activity reads as who did what and when.
  check('every kind of activity belongs to one of the page’s steps', () => {
    const steps = new Set(['request', 'materials', 'making', 'buyer', 'whole'])
    for (const action of Object.keys(flow.SAMPLE_EVENT_LABEL)) assert.ok(steps.has(flow.activityStep(action)), action)
    assert.equal(flow.activityStep('CREATE'), 'request')
    assert.equal(flow.activityStep('MAKE_TECH_PACK'), 'request')
    assert.equal(flow.activityStep('MATERIAL'), 'materials')
    assert.equal(flow.activityStep('CLOSE_MATERIAL'), 'materials')
    assert.equal(flow.activityStep('STEP_WORK'), 'making')
    assert.equal(flow.activityStep('QC'), 'making')
    assert.equal(flow.activityStep('DISPATCH'), 'buyer')
    assert.equal(flow.activityStep('FINALISE_COST'), 'buyer')
    assert.equal(flow.activityStep('ACCEPT_HANDOVER'), 'buyer')
    assert.equal(flow.activityStep('CANCEL'), 'whole')
    // Only the request's own actions are outside the four steps; anything unknown is too.
    const whole = Object.keys(flow.SAMPLE_EVENT_LABEL).filter((a) => flow.activityStep(a) === 'whole')
    assert.deepEqual(whole.sort(), ['BIN', 'CANCEL', 'RESTORE'])
    assert.equal(flow.activityStep('SOMETHING_NEW'), 'whole')
    // Named as the page's tabs name them.
    assert.equal(flow.ACTIVITY_STEP_LABEL.making, 'Making & QC')
    assert.equal(flow.ACTIVITY_STEP_LABEL.buyer, 'Buyer & Handover')
  })
  check('the turning points stand out from routine saves', () => {
    for (const a of ['RELEASE', 'QC', 'DISPATCH', 'DECIDE', 'FINALISE_COST', 'HANDOVER', 'ACCEPT_HANDOVER', 'CANCEL'])
      assert.equal(flow.isMilestone(a), true, a)
    for (const a of ['SAVE_DRAFT', 'STEP_WORK', 'ATTACH', 'MATERIAL']) assert.equal(flow.isMilestone(a), false, a)
  })
  check('activity is grouped by day, newest first, each entry with its time', () => {
    const at = (id, y, m, d, h, min, by = 'Sapna') => ({
      id,
      action: 'SAVE_DRAFT',
      createdAt: new Date(y, m - 1, d, h, min).toISOString(),
      detail: { by },
    })
    const now = new Date(2026, 11, 25, 18, 0)
    const days = flow.activityDays(
      [at('a', 2026, 12, 23, 9, 5), at('b', 2026, 12, 25, 16, 42), at('c', 2026, 12, 24, 0, 7), at('d', 2026, 12, 25, 12, 0)],
      now
    )
    assert.deepEqual(
      days.map((d) => d.label),
      ['Today · 25 Dec 2026', 'Yesterday · 24 Dec 2026', 'Wed 23 Dec 2026']
    )
    assert.deepEqual(days[0].entries.map((e) => [e.event.id, e.time]), [['b', '4:42 pm'], ['d', '12:00 pm']])
    assert.deepEqual(days[1].entries.map((e) => e.time), ['12:07 am'])
    assert.equal(days[2].entries[0].time, '9:05 am')
    // A new year: the year changes in the label, not just the day.
    assert.equal(flow.activityDays([at('e', 2025, 12, 31, 23, 59)], now)[0].label, 'Wed 31 Dec 2025')
    assert.deepEqual(flow.activityDays([], now), [])
    // The same clock wherever an entry's time is shown on its own.
    assert.equal(flow.activityTime(new Date(2026, 11, 25, 0, 0).toISOString()), '12:00 am')
    assert.equal(flow.activityTime(new Date(2026, 11, 25, 13, 9).toISOString()), '1:09 pm')
  })
  check('activity can be narrowed to one step or one person', () => {
    const e = (id, action, by) => ({ id, action, createdAt: '2026-12-25T10:00:00.000Z', detail: by ? { by } : {} })
    const all = [e('1', 'CREATE', 'Sapna'), e('2', 'QC', 'Mahesh Gavhane'), e('3', 'STEP_WORK', 'Sapna'), e('4', 'BIN')]
    // People as the entries name them, sorted; an entry with no name is "Someone".
    assert.deepEqual(flow.activityPeople(all), ['Mahesh Gavhane', 'Sapna', 'Someone'])
    assert.deepEqual(flow.filterActivity(all, {}).map((x) => x.id), ['1', '2', '3', '4'])
    assert.deepEqual(flow.filterActivity(all, { step: 'making' }).map((x) => x.id), ['2', '3'])
    assert.deepEqual(flow.filterActivity(all, { person: 'Sapna' }).map((x) => x.id), ['1', '3'])
    assert.deepEqual(flow.filterActivity(all, { step: 'making', person: 'Sapna' }).map((x) => x.id), ['3'])
    assert.deepEqual(flow.filterActivity(all, { person: 'Someone' }).map((x) => x.id), ['4'])
  })
  check('a request edit names its values in words', () => {
    const lookups = { customers: [{ id: 'c1', name: 'Raymond' }], brands: [{ id: 'b1', name: 'Petrol' }] }
    assert.equal(flow.requestFieldValue('requiredAt', '2026-12-01', lookups), '1 Dec 2026')
    assert.equal(flow.requestFieldValue('requiredAt', '2026-12-09T00:00:00.000Z', lookups), '9 Dec 2026')
    assert.equal(flow.requestFieldValue('requiredAt', null, lookups), '—')
    assert.equal(flow.requestFieldValue('customerId', 'c1', lookups), 'Raymond')
    assert.equal(flow.requestFieldValue('customerId', null, lookups), flow.IN_HOUSE_LABEL)
    assert.equal(flow.requestFieldValue('brandId', 'b1', lookups), 'Petrol')
    assert.equal(flow.requestFieldValue('brandId', null, lookups), '—')
    assert.equal(flow.requestFieldValue('season', 'SS27', lookups), 'SS27')
    assert.equal(flow.REQUEST_FIELD_LABEL.requiredAt, 'Required by')
  })
  check('the Activity tab is the timeline, not a box per entry', () => {
    const page = readSrc('apps/web/src/components/sampling/SampleWorkspace.tsx')
    assert.match(page, /<SampleActivity\b/)
    assert.doesNotMatch(page, /Every saved action is retained/)
    assert.doesNotMatch(page, /Activity & request actions/)
    const view = readSrc('apps/web/src/components/sampling/SampleActivity.tsx')
    assert.match(view, /activityDays\(/)
    assert.match(view, /filterActivity\(/)
    assert.match(view, /<time\b/)
  })
  console.log(`${passed} Sampling UI workflow checks passed.`)
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
