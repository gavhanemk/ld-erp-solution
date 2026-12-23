// Reading a buyer's tech pack with an AI model (LD-550): the shape the model
// must return, the check of its answer, the fill plan, and the reader's model
// list. Pure logic: no database, no network, no files.
const assert = require('node:assert/strict')
require('./register-ts.cjs')
const {
  READ_LIMITS,
  ReadingUnusable,
  TECH_PACK_READING_JSON_SCHEMA,
  TECH_PACK_READING_PROMPT,
  checkReading,
  emptyReading,
  parseModelText,
} = require('../packages/shared/src/techPackReading.ts')
const { planFill, applyFill } = require('../packages/shared/src/techPackFill.ts')
const { startingConstruction } = require('../packages/shared/src/sampling.ts')
const { CONSTRUCTION_AREAS, ARTWORK_TECHNIQUES, TECH_PACK_MAX_ARTWORK, emptyTechPackContent } = require('../packages/shared/src/techPack.ts')
const { AUTO_MAX_PROMPT_USD_PER_M, AUTO_TRIED_MODELS, READER_MAX_PROMPT_USD_PER_M, READER_RECHECK_MS, autoModel, readingModels } = require('../apps/api/src/services/techPackReader/models.ts')

let passed = 0
const check = (label, fn) => {
  fn()
  passed++
  console.log('PASS ' + label)
}

check('reading: a value with no page is dropped', () => {
  assert.equal(checkReading({ styleRef: { value: 'VH-FT26A' } }).styleRef, null)
  assert.deepEqual(checkReading({ styleRef: { value: 'VH-FT26A', page: 1 } }).styleRef, { value: 'VH-FT26A', page: 1 })
})

check('reading: page must be a whole number from 1', () => {
  for (const page of [0, 1.5, '2', -1, null, NaN])
    assert.equal(checkReading({ styleRef: { value: 'VH-FT26A', page } }).styleRef, null, `page ${String(page)} kept`)
  // The same rule holds in lists and rows.
  const r = checkReading({
    masters: { colours: [{ value: 'Black 4C', page: 0 }, { value: 'Blue 072C', page: 3 }] },
    construction: [{ area: 'Collar', seam: '1x1 rib', page: '2' }],
  })
  assert.deepEqual(r.masters.colours, [{ value: 'Blue 072C', page: 3 }])
  assert.deepEqual(r.construction, [])
})

check('reading: a value that says nothing is dropped', () => {
  for (const value of ['', '   ', '-', ' - ', 5, null, undefined])
    assert.equal(checkReading({ season: { value, page: 1 } }).season, null, `value ${JSON.stringify(value)} kept`)
})

check('reading: construction area outside CONSTRUCTION_AREAS is dropped', () => {
  const r = checkReading({
    construction: [
      { area: 'Neckline', seam: '1x1 rib', finish: '', notes: '', spi: null, page: 2 },
      { area: 'Collar', seam: '1x1 rib, round neck', finish: '', notes: '', spi: null, page: 2 },
    ],
  })
  assert.deepEqual(r.construction, [{ area: 'Collar', seam: '1x1 rib, round neck', finish: '', notes: '', spi: null, page: 2 }])
  for (const area of CONSTRUCTION_AREAS)
    assert.equal(checkReading({ construction: [{ area, seam: 'x', page: 1 }] }).construction.length, 1, area)
})

check('reading: construction row keeps only what is whole', () => {
  const r = checkReading({
    construction: [
      { area: 'Hem', seam: 'flat-lock', finish: 7, notes: '  straight  ', spi: 10, page: 2 },
      { area: 'Sleeve', seam: '', finish: '-', notes: '', spi: null, page: 2 },
      { area: 'Cuff', seam: 'twin needle', spi: 31, page: 2 },
      { area: 'Yoke', seam: 'taped', spi: 10.5, page: 2 },
      { area: 'Pocket', spi: 0, notes: 'patch', page: 2 },
    ],
  })
  assert.deepEqual(r.construction, [
    { area: 'Hem', seam: 'flat-lock', finish: '', notes: 'straight', spi: 10, page: 2 },
    { area: 'Cuff', seam: 'twin needle', finish: '', notes: '', spi: null, page: 2 },
    { area: 'Yoke', seam: 'taped', finish: '', notes: '', spi: null, page: 2 },
    { area: 'Pocket', seam: '', finish: '', notes: 'patch', spi: null, page: 2 },
  ])
})

check('reading: artwork technique outside ARTWORK_TECHNIQUES is dropped', () => {
  const row = (technique, i = 0) => ({ placement: `Front ${i}`, technique, colours: 'Black', widthCm: 20, heightCm: 10, notes: '', page: 3 })
  const r = checkReading({ artwork: [row('SCREEN'), row('print'), row('PRINT')] })
  assert.deepEqual(r.artwork, [row('PRINT')])
  for (const technique of ARTWORK_TECHNIQUES) assert.equal(checkReading({ artwork: [row(technique)] }).artwork.length, 1, technique)
})

check('reading: artwork is cut to TECH_PACK_MAX_ARTWORK', () => {
  assert.equal(TECH_PACK_MAX_ARTWORK, 12)
  const rows = Array.from({ length: 15 }, (_, i) => ({ placement: `Spot ${i}`, technique: 'PRINT', colours: '', widthCm: null, heightCm: null, notes: '', page: 3 }))
  const r = checkReading({ artwork: rows })
  assert.equal(r.artwork.length, 12)
  assert.equal(r.artwork[11].placement, 'Spot 11')
})

check('reading: artwork sizes are kept only when they could be typed in', () => {
  const r = checkReading({
    artwork: [
      { placement: 'Back', technique: 'PRINT', widthCm: 0, heightCm: 501, page: 3 },
      { placement: 'Chest', technique: 'EMBROIDERY', widthCm: 8.5, heightCm: '5', page: 3 },
    ],
  })
  assert.deepEqual(
    r.artwork.map((a) => [a.widthCm, a.heightCm]),
    [[null, null], [8.5, null]]
  )
})

check('reading: text is cut to the target maximum', () => {
  assert.equal(READ_LIMITS.description, 4000)
  const r = checkReading({
    description: { value: 'x'.repeat(6000), page: 1 },
    styleRef: { value: 'S'.repeat(300), page: 1 },
    season: { value: 'W'.repeat(300), page: 1 },
    construction: [{ area: 'Hem', seam: 's'.repeat(900), finish: 'f'.repeat(900), notes: 'n'.repeat(900), page: 2 }],
    artwork: [{ placement: 'p'.repeat(900), technique: 'PRINT', colours: 'c'.repeat(900), notes: 'n'.repeat(900), page: 3 }],
    qualityNotes: { value: 'q'.repeat(900), page: 5 },
    flags: [{ text: 'f'.repeat(2000), pages: [1] }],
  })
  assert.equal(r.description.value.length, 4000)
  assert.equal(r.styleRef.value.length, 100)
  assert.equal(r.season.value.length, 50)
  assert.deepEqual([r.construction[0].seam.length, r.construction[0].finish.length, r.construction[0].notes.length], [200, 200, 500])
  assert.deepEqual([r.artwork[0].placement.length, r.artwork[0].colours.length, r.artwork[0].notes.length], [120, 200, 500])
  assert.equal(r.qualityNotes.value.length, 500)
  assert.equal(r.flags[0].text.length, READ_LIMITS.flagText)
})

check('reading: a cut never leaves half a character or trailing space', () => {
  const r = checkReading({
    styleRef: { value: 'a'.repeat(99) + '\u{1F600}', page: 1 },
    season: { value: 'b'.repeat(48) + '  tail', page: 1 },
  })
  assert.equal(r.styleRef.value, 'a'.repeat(99))
  assert.equal(r.season.value, 'b'.repeat(48))
  assert.equal(checkReading({ season: { value: 'SS\u000027', page: 1 } }).season.value, 'SS27')
})

check('reading: markup is kept as plain text', () => {
  const r = checkReading({ description: { value: '<script>x</script>', page: 1 } })
  assert.equal(r.description.value, '<script>x</script>')
})

check('reading: placeholder text counts as empty', () => {
  for (const value of ['N/A', 'n/a', ' N/A. ', 'NA', 'N.A.', 'Not specified', 'not mentioned.', 'None', '/none/', 'nil', 'TBD', 'tba', 'Unknown', 'Not given', 'NOT APPLICABLE'])
    assert.equal(checkReading({ season: { value, page: 1 } }).season, null, `value ${JSON.stringify(value)} kept`)
  // A row left with nothing in it is dropped, by the existing rule.
  const r = checkReading({
    construction: [
      { area: 'Collar', seam: 'N/A', finish: 'Not specified', notes: 'tbd', spi: null, page: 2 },
      { area: 'Sleeve', seam: 'N/A', finish: 'flat-lock', notes: '', spi: null, page: 2 },
    ],
    artwork: [{ placement: 'n/a', technique: 'PRINT', colours: 'None', notes: 'Unknown', page: 3 }],
    labels: { mainLabel: { placement: 'N/A', notes: 'nil', page: 4 }, folding: { value: 'Not applicable', page: 4 } },
    masters: { colours: [{ value: 'N/A', page: 1 }, { value: 'Black 4C', page: 1 }] },
    flags: [{ text: 'None', pages: [1] }],
  })
  assert.deepEqual(r.construction, [{ area: 'Sleeve', seam: '', finish: 'flat-lock', notes: '', spi: null, page: 2 }])
  assert.deepEqual(r.artwork, [])
  assert.deepEqual(r.labels, {})
  assert.deepEqual(r.masters.colours, [{ value: 'Black 4C', page: 1 }])
  assert.deepEqual(r.flags, [])
  // Text that merely contains the word is kept, and so is a value that is only digits.
  assert.equal(checkReading({ qualityNotes: { value: 'None of the trims are fixed', page: 5 } }).qualityNotes.value, 'None of the trims are fixed')
  assert.equal(checkReading({ season: { value: 'N/A - see page 3', page: 1 } }).season.value, 'N/A - see page 3')
  assert.equal(checkReading({ season: { value: '27', page: 1 } }).season.value, '27')
  assert.equal(checkReading({ construction: [{ area: 'Hem', seam: 'N/A', notes: 'None of the trims are fixed', page: 2 }] }).construction[0].notes, 'None of the trims are fixed')
})

check('reading: a real value that starts with a placeholder word is kept, because digits make it a value', () => {
  // The style ref "NA-1234" is not the gap "NA": comparing without the digits would drop it and say the PDF had none.
  assert.deepEqual(checkReading({ styleRef: { value: 'NA-1234', page: 1 } }).styleRef, { value: 'NA-1234', page: 1 })
  assert.equal(checkReading({ season: { value: 'TBD 2026', page: 1 } }).season.value, 'TBD 2026')
  assert.equal(checkReading({ styleRef: { value: 'None 2', page: 1 } }).styleRef.value, 'None 2')
  assert.equal(checkReading({ styleRef: { value: 'NA1234', page: 1 } }).styleRef.value, 'NA1234')
  // The bare words are still gaps.
  assert.equal(checkReading({ styleRef: { value: 'N/A', page: 1 } }).styleRef, null)
  assert.equal(checkReading({ styleRef: { value: ' n.a. ', page: 1 } }).styleRef, null)
  assert.equal(checkReading({ styleRef: { value: 'TBD', page: 1 } }).styleRef, null)
})

check('reading: lone surrogates are made well-formed', () => {
  const r = checkReading({
    description: { value: 'ab\ud83dcd', page: 1 },
    styleRef: { value: 'x\udc00y', page: 1 },
    season: { value: 'SS27\ud83d', page: 1 },
    construction: [{ area: 'Hem', seam: '\udfffseam', finish: 'ok \u{1F600} ok', notes: 'n', page: 2 }],
    flags: [{ text: 'flag \ud83d', pages: [1] }],
  })
  assert.equal(r.description.value, 'ab\ufffdcd')
  assert.equal(r.styleRef.value, 'x\ufffdy')
  assert.equal(r.season.value, 'SS27\ufffd')
  assert.equal(r.construction[0].seam, '\ufffdseam')
  // A real pair is left alone.
  assert.equal(r.construction[0].finish, 'ok \u{1F600} ok')
  assert.equal(r.flags[0].text, 'flag \ufffd')
  assert.ok(JSON.stringify(r).length > 0 && [r.description.value, r.styleRef.value, r.season.value, r.flags[0].text].every((t) => t.isWellFormed()))
  // A cut that lands inside a pair still drops the half.
  assert.equal(checkReading({ styleRef: { value: 'a'.repeat(99) + '\u{1F600}', page: 1 } }).styleRef.value, 'a'.repeat(99))
})

check('reading: labels keep only rows that say something', () => {
  const r = checkReading({
    labels: {
      mainLabel: { placement: 'Back neck', notes: 'Woven, black', page: 4 },
      sizeLabel: { placement: '-', notes: '-', page: 4 },
      hangtag: { placement: 'Left sleeve', notes: 'Attach with loop', page: 0 },
      priceTicket: null,
      folding: { value: 'Fold in thirds', page: 4 },
      polybag: { value: '', page: 4 },
      cartonMarking: { value: 'Style, colour, size', page: 4 },
      barcode: { value: 'unknown key', page: 4 },
    },
  })
  assert.deepEqual(r.labels, {
    mainLabel: { placement: 'Back neck', notes: 'Woven, black', page: 4 },
    folding: { value: 'Fold in thirds', page: 4 },
    cartonMarking: { value: 'Style, colour, size', page: 4 },
  })
})

check('reading: masters lists keep only values with a page', () => {
  const r = checkReading({
    masters: {
      colours: [{ value: 'Black 4C', page: 1 }, { value: 'Blue 072C' }, 'Red'],
      sizes: [{ value: 'S-XL', page: 2 }],
      measurements: 'none',
      materials: [{ value: 'plain knit', page: 5 }],
      buyerName: { value: 'Vhagar Apparel', page: 1 },
      brandName: { value: 'Vhagar' },
    },
  })
  assert.deepEqual(r.masters, {
    colours: [{ value: 'Black 4C', page: 1 }],
    sizes: [{ value: 'S-XL', page: 2 }],
    measurements: [],
    materials: [{ value: 'plain knit', page: 5 }],
    buyerName: { value: 'Vhagar Apparel', page: 1 },
    brandName: null,
  })
  const many = checkReading({ masters: { colours: Array.from({ length: 500 }, (_, i) => ({ value: `C${i}`, page: 1 })) } })
  assert.equal(many.masters.colours.length, READ_LIMITS.masterItems)
})

check('reading: flags keep their words and only real page numbers', () => {
  const r = checkReading({
    flags: [
      { text: 'No measurement sheet', pages: [] },
      { text: 'Name says French Terry; fabric says plain knit', pages: [1, 5, 5, 0, 2.5, '3'] },
      { text: '  ', pages: [1] },
      { pages: [1] },
      'loose words',
    ],
  })
  assert.deepEqual(r.flags, [
    { text: 'No measurement sheet', pages: [] },
    { text: 'Name says French Terry; fabric says plain knit', pages: [1, 5] },
  ])
})

check('reading: missing lists become empty lists', () => {
  const r = checkReading({ styleRef: null })
  assert.deepEqual(r, emptyReading(), 'an answer that names one key is an answer, with the rest missing')
  assert.deepEqual(r.construction, [])
  assert.deepEqual(r.artwork, [])
  assert.deepEqual(r.flags, [])
  assert.deepEqual(r.labels, {})
  assert.deepEqual(r.masters, { colours: [], sizes: [], measurements: [], materials: [], buyerName: null, brandName: null })
  for (const k of ['styleRef', 'season', 'garmentCategory', 'description', 'washAndFinish', 'qualityNotes', 'specialInstructions'])
    assert.equal(r[k], null, k)
  // A list that is not a list is no list.
  assert.deepEqual(checkReading({ construction: 'Collar', artwork: { a: 1 }, flags: null }).construction, [])
})

check('reading: not an object is unusable', () => {
  for (const raw of ['hello', 42, null, undefined, [], [{ styleRef: null }]])
    assert.throws(() => checkReading(raw), ReadingUnusable, String(JSON.stringify(raw)))
  assert.ok(new ReadingUnusable('x') instanceof Error)
})

check('reading: an object with none of the schema keys is a model that ignored the schema, and is unusable', () => {
  // Wrapped, renamed or empty: not unwrapped, because a guess at where the answer went could read the wrong thing.
  const inner = { styleRef: { value: 'VH-FT26A', page: 1 }, flags: [] }
  for (const raw of [{ tech_pack: inner }, { result: inner }, { style_ref: 'VH-FT26A', pages: 5 }, {}, { __proto__: inner }])
    assert.throws(() => checkReading(raw), ReadingUnusable, String(JSON.stringify(raw)))
  // The text of such an answer is no better: it parses, and then is refused.
  assert.throws(() => checkReading(parseModelText('```json\n{"tech_pack": {"styleRef": {"value": "A", "page": 1}}}\n```')), ReadingUnusable)
  // One key of the schema is enough to be an answer, even when it holds nothing.
  assert.doesNotThrow(() => checkReading({ flags: [] }))
  assert.doesNotThrow(() => checkReading({ styleRef: null }))
  // A read kept without any answer in it is shown empty, never thrown on.
  assert.deepEqual(Object.keys(emptyReading()).sort(), [...TECH_PACK_READING_JSON_SCHEMA.required].sort())
  assert.equal(emptyReading().styleRef, null)
  assert.deepEqual(emptyReading().construction, [])
})

check('reading: the answer is not changed and nothing extra comes through', () => {
  const raw = { styleRef: { value: 'A', page: 1, extra: 'x' }, surprise: true, flags: [{ text: 'T', pages: [1], extra: 1 }] }
  const copy = JSON.parse(JSON.stringify(raw))
  const r = checkReading(raw)
  assert.deepEqual(raw, copy)
  assert.deepEqual(r.styleRef, { value: 'A', page: 1 })
  assert.equal('surprise' in r, false)
  assert.deepEqual(r.flags, [{ text: 'T', pages: [1] }])
  assert.equal(checkReading(JSON.parse('{"__proto__":{"polluted":1},"styleRef":null}')).polluted, undefined)
  assert.equal({}.polluted, undefined)
})

check('model text: fences and prose are stripped', () => {
  assert.deepEqual(parseModelText('Here it is:\n```json\n{"flags":[]}\n```'), { flags: [] })
  assert.throws(() => parseModelText('no json here'), ReadingUnusable)
})

check('model text: plain, fenced, and wrapped JSON all parse', () => {
  const want = { styleRef: { value: 'VH-FT26A', page: 1 }, flags: [] }
  const json = JSON.stringify(want)
  assert.deepEqual(parseModelText(json), want)
  assert.deepEqual(parseModelText('\uFEFF  ' + json + '\n'), want)
  assert.deepEqual(parseModelText('```\n' + json + '\n```'), want)
  assert.deepEqual(parseModelText('```JSON\n' + json + '\n```\nLet me know if you need more.'), want)
  assert.deepEqual(parseModelText('Sure. ' + json + ' That is all I could read.'), want)
  assert.deepEqual(parseModelText('Sure {as asked}.\n```json\n' + json + '\n```'), want)
})

check('model text: anything that is not one JSON object is unusable', () => {
  for (const text of ['', '   ', 'null', '[1,2]', '42', '```json\n```', '{"flags": [', '{"flags": [] ', 'prose } with { braces', undefined, 7])
    assert.throws(() => parseModelText(text), ReadingUnusable, JSON.stringify(text))
})

check('schema: strict and complete', () => {
  const s = TECH_PACK_READING_JSON_SCHEMA
  assert.equal(s.additionalProperties, false)
  const keys = Object.keys(emptyReading())
  assert.deepEqual([...s.required].sort(), [...keys].sort())
  assert.deepEqual(Object.keys(s.properties).sort(), [...keys].sort())
})

check('schema: every object is strict, with every property required', () => {
  const walk = (node, where) => {
    if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${where}[${i}]`))
    if (!node || typeof node !== 'object') return
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false, `${where} is not closed`)
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${where} leaves a property optional`)
    }
    for (const [k, v] of Object.entries(node)) walk(v, `${where}.${k}`)
  }
  walk(TECH_PACK_READING_JSON_SCHEMA, 'schema')
  // It must survive being sent as JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(TECH_PACK_READING_JSON_SCHEMA)), TECH_PACK_READING_JSON_SCHEMA)
})

check('schema: areas and techniques are the allowed lists', () => {
  const s = TECH_PACK_READING_JSON_SCHEMA.properties
  assert.deepEqual(s.construction.items.properties.area.enum, [...CONSTRUCTION_AREAS])
  assert.deepEqual(s.artwork.items.properties.technique.enum, [...ARTWORK_TECHNIQUES])
})

check('schema: a reading that fills every field passes through the check whole', () => {
  const value = (v, page = 1) => ({ value: v, page })
  const note = (placement, notes, page = 4) => ({ placement, notes, page })
  const reading = {
    styleRef: value('VH-FT26A'),
    season: value('SS27'),
    garmentCategory: value('Oversized T-shirt'),
    description: value('Oversized drop-shoulder tee'),
    construction: [{ area: 'Collar', seam: '1x1 rib', finish: 'flat-lock', notes: 'round neck', spi: 12, page: 2 }],
    washAndFinish: value('Silicon / softener wash', 5),
    artwork: [{ placement: 'Front', technique: 'PRINT', colours: 'Black 4C', widthCm: 20, heightCm: 12.5, notes: 'glow effect', page: 3 }],
    labels: {
      mainLabel: note('Back neck', 'Woven'),
      sizeLabel: note('Side seam', 'Printed'),
      hangtag: note('Left sleeve', 'Loop'),
      priceTicket: note('Hangtag', 'Barcode'),
      folding: value('Thirds', 4),
      polybag: value('Resealable', 4),
      cartonMarking: value('Style and size', 4),
    },
    qualityNotes: value('Paper print approval', 5),
    specialInstructions: value('Refer to the PSD file', 5),
    masters: {
      colours: [value('Black 4C')],
      sizes: [value('S-XL', 2)],
      measurements: [value('Chest 52', 2)],
      materials: [value('plain knit', 5)],
      buyerName: value('Vhagar Apparel'),
      brandName: value('Vhagar'),
    },
    flags: [{ text: 'No measurement sheet', pages: [] }],
  }
  assert.deepEqual(checkReading(reading), reading)
  assert.deepEqual(checkReading(parseModelText('```json\n' + JSON.stringify(reading) + '\n```')), reading)
})

check('prompt: says what the reader must and must not do', () => {
  const p = TECH_PACK_READING_PROMPT.toLowerCase()
  for (const phrase of ['guess', 'quote', 'page', 'flags', 'contradict', 'masters', 'colours', 'sizes', 'measurements', 'materials', 'buyer', 'brand', '"-"'])
    assert.ok(p.includes(phrase), `the prompt never says "${phrase}"`)
  for (const area of CONSTRUCTION_AREAS) assert.ok(TECH_PACK_READING_PROMPT.includes(area), area)
  for (const technique of ARTWORK_TECHNIQUES) assert.ok(TECH_PACK_READING_PROMPT.includes(technique), technique)
})

check('prompt: says to leave unprinted row text empty', () => {
  const p = TECH_PACK_READING_PROMPT.toLowerCase()
  assert.ok(p.includes('empty string'), 'the prompt never asks for an empty string')
  for (const placeholder of ['n/a', 'not specified'])
    assert.ok(p.includes(placeholder), `the prompt never names "${placeholder}"`)
  assert.ok(/never write[^.]*"n\/a"/i.test(TECH_PACK_READING_PROMPT), 'the prompt does not forbid writing "N/A"')
})

// ── The fill plan ───────────────────────────────────────────────────────────
// Which review rows exist, what starts ticked, what is blocked and why, and
// exactly what Fill writes. The Vhagar tech pack is the example in the design's sketch.
const pv = (value, page = 1) => ({ value, page })
const vhagarRaw = {
  styleRef: pv('VH-FT26A'),
  season: null,
  garmentCategory: pv('Oversized T-shirt'),
  description: pv('Oversized drop-shoulder crew neck T-shirt in plain knit, with a front slogan and a back clock graphic.'),
  construction: [
    { area: 'Collar', seam: '1x1 rib', finish: '', notes: 'round neck', spi: null, page: 2 },
    { area: 'Sleeve', seam: '', finish: 'flat-lock end finish', notes: '', spi: null, page: 2 },
    { area: 'Hem', seam: '', finish: 'flat-lock', notes: 'straight', spi: null, page: 2 },
    { area: 'Other', seam: '', finish: '', notes: 'drop shoulder, oversized', spi: null, page: 2 },
  ],
  washAndFinish: pv('Silicon / softener wash', 5),
  artwork: [
    { placement: 'Front', technique: 'PRINT', colours: 'Black 4C', widthCm: 20, heightCm: 12, notes: 'slogan', page: 3 },
    { placement: 'Back', technique: 'PRINT', colours: 'Blue 072C', widthCm: null, heightCm: null, notes: 'clock graphic, glow effect', page: 3 },
  ],
  labels: {},
  qualityNotes: pv('Take paper print approval.', 5),
  specialInstructions: pv('Refer to the PSD file.', 5),
  masters: {
    colours: [pv('Black 4C'), pv('Blue 072C', 3)],
    sizes: [],
    measurements: [],
    materials: [pv('plain knit', 5), pv('DTM black and blue thread', 5)],
    buyerName: null,
    brandName: pv('Vhagar'),
  },
  flags: [
    { text: 'Name says French Terry; fabric says plain knit', pages: [1, 5] },
    { text: 'No measurement sheet', pages: [] },
    { text: 'Designer and technician left blank', pages: [1] },
  ],
}
const vhagar = (over = {}) => checkReading({ ...vhagarRaw, ...over })
const emptyRow = (area) => ({ area, seam: '', spi: null, finish: '', notes: '' })
const baseCtx = (over = {}) => ({
  request: { buyerStyleRef: null, season: null, garmentCategory: null, brief: '', styleCode: null, ...over.request },
  frozen: over.frozen ?? null,
  round: { revision: 1, state: 'DRAFT', constructionRows: startingConstruction(), construction: '', ...over.round },
  techPack: over.techPack ?? emptyTechPackContent(),
  garmentTypes: over.garmentTypes ?? ['T-Shirt', 'Polo'],
  seasons: over.seasons ?? [],
})
const rowOf = (plan, key) => plan.rows.find((r) => r.key === key)
const packWith = (edit) => {
  const t = emptyTechPackContent()
  edit(t)
  return t
}
const ART = (placement, over = {}) => ({ key: 'k-' + placement, placement, technique: 'PRINT', widthCm: null, heightCm: null, colours: '', attachmentId: null, notes: '', ...over })
const BRIEF_PREFIX = 'From the buyer’s tech pack: '

check('fill: the Vhagar sketch gives its rows, sections and 11 ticks', () => {
  const plan = planFill(vhagar(), baseCtx())
  assert.deepEqual(
    plan.rows.map((r) => [r.section, r.key]),
    [
      ['REQUEST', 'request.buyerStyleRef'],
      ['REQUEST', 'request.brief'],
      ['SPECIFICATION', 'spec.row.0'],
      ['SPECIFICATION', 'spec.row.1'],
      ['SPECIFICATION', 'spec.row.2'],
      ['SPECIFICATION', 'spec.row.3'],
      ['SPECIFICATION', 'spec.notes'],
      ['TECH_PACK', 'pack.cover.description'],
      ['TECH_PACK', 'pack.artwork.0'],
      ['TECH_PACK', 'pack.artwork.1'],
      ['TECH_PACK', 'pack.quality.notes'],
    ]
  )
  assert.equal(plan.rows.filter((r) => r.ticked).length, 11)
  assert.equal(plan.frozen, null)
  // No season in the PDF, no garment row (not an exact match): neither has a row.
  assert.equal(rowOf(plan, 'request.season'), undefined)
  assert.equal(rowOf(plan, 'request.garmentCategory'), undefined)
  const collar = rowOf(plan, 'spec.row.0')
  assert.deepEqual(collar, { key: 'spec.row.0', section: 'SPECIFICATION', label: 'Collar', now: null, read: '1x1 rib, round neck', page: 2, ticked: true, same: false, blocked: null })
  const style = rowOf(plan, 'request.buyerStyleRef')
  assert.deepEqual([style.label, style.read, style.page], ['Buyer style ref', 'VH-FT26A', 1])
  assert.equal(rowOf(plan, 'pack.quality.notes').page, 5)
  assert.equal(rowOf(plan, 'spec.notes').read, 'Silicon / softener wash')
})

check('fill: keys come from the reading only, so the plan is the same every time', () => {
  const a = planFill(vhagar(), baseCtx())
  const b = planFill(vhagar(), baseCtx())
  assert.deepEqual(a, b)
  // The ids of new artwork rows belong to the write, never to a key.
  const keys = ['pack.artwork.0', 'pack.artwork.1']
  const first = applyFill(vhagar(), baseCtx(), keys).techPack.artwork
  const second = applyFill(vhagar(), baseCtx(), keys).techPack.artwork
  assert.deepEqual(a.rows.map((r) => r.key).filter((k) => k.startsWith('pack.artwork')), keys)
  assert.equal(first.length, 2)
  assert.ok(first.every((row) => typeof row.key === 'string' && row.key.length > 0 && row.attachmentId === null))
  assert.notEqual(first[0].key, first[1].key)
  assert.notEqual(first[0].key, second[0].key)
})

check('fill: empty fields start ticked, same values are greyed, different values start unticked', () => {
  const key = 'request.buyerStyleRef'
  const empty = rowOf(planFill(vhagar(), baseCtx({ request: { buyerStyleRef: null } })), key)
  assert.deepEqual([empty.ticked, empty.same, empty.now, empty.blocked], [true, false, null, null])
  const blank = rowOf(planFill(vhagar(), baseCtx({ request: { buyerStyleRef: '   ' } })), key)
  assert.deepEqual([blank.ticked, blank.same, blank.now], [true, false, null])
  const same = rowOf(planFill(vhagar(), baseCtx({ request: { buyerStyleRef: 'VH-FT26A' } })), key)
  assert.deepEqual([same.ticked, same.same, same.now], [false, true, 'VH-FT26A'])
  const spaced = rowOf(planFill(vhagar(), baseCtx({ request: { buyerStyleRef: '  VH-FT26A ' } })), key)
  assert.deepEqual([spaced.ticked, spaced.same], [false, true])
  const other = rowOf(planFill(vhagar(), baseCtx({ request: { buyerStyleRef: 'VH-OLD' } })), key)
  assert.deepEqual([other.ticked, other.same, other.now, other.read], [false, false, 'VH-OLD', 'VH-FT26A'])
  // Ticking the different one replaces it.
  assert.deepEqual(applyFill(vhagar(), baseCtx({ request: { buyerStyleRef: 'VH-OLD' } }), [key]).request, { buyerStyleRef: 'VH-FT26A' })
})

check('fill: brief is added to, never replaced', () => {
  const desc = vhagarRaw.description.value
  const ctx = baseCtx({ request: { brief: 'Buyer wants it soft.' } })
  const row = rowOf(planFill(vhagar(), ctx), 'request.brief')
  assert.deepEqual([row.ticked, row.same, row.now, row.blocked, row.read], [true, false, 'Buyer wants it soft.', null, desc])
  assert.deepEqual(applyFill(vhagar(), ctx, ['request.brief']).request, { brief: 'Buyer wants it soft.\n\n' + BRIEF_PREFIX + desc })
  // An empty brief gets the added text alone.
  assert.equal(applyFill(vhagar(), baseCtx(), ['request.brief']).request.brief, BRIEF_PREFIX + desc)
  // A long description is cut so the whole brief is 4,000 characters, and what was typed is kept whole.
  const long = checkReading({ description: pv('D'.repeat(4000)) })
  const cut = applyFill(long, ctx, ['request.brief']).request.brief
  assert.equal(cut.length, 4000)
  assert.ok(cut.startsWith('Buyer wants it soft.\n\n' + BRIEF_PREFIX + 'DDD'))
  assert.equal(rowOf(planFill(long, ctx), 'request.brief').read.length, 4000 - 'Buyer wants it soft.'.length - 2 - BRIEF_PREFIX.length)
})

check('fill: a brief that already holds the description is the same, and a full brief is blocked', () => {
  const desc = vhagarRaw.description.value
  const had = baseCtx({ request: { brief: 'Soft.\n\nFrom the buyer’s tech pack:  ' + desc.toUpperCase().replace(/ /g, '   ') } })
  const row = rowOf(planFill(vhagar(), had), 'request.brief')
  assert.deepEqual([row.same, row.ticked, row.blocked], [true, false, null])
  const full = baseCtx({ request: { brief: 'b'.repeat(3980) } })
  const blocked = rowOf(planFill(vhagar(), full), 'request.brief')
  assert.deepEqual([blocked.ticked, blocked.same], [false, false])
  assert.match(blocked.blocked, /brief is full/i)
  assert.throws(() => applyFill(vhagar(), full, ['request.brief']), /request\.brief/)
})

check('fill: garment category only on an exact Garment Type match', () => {
  const ctx = baseCtx({ garmentTypes: ['T-Shirt'] })
  const exact = checkReading({ garmentCategory: pv('t-shirt') })
  const plan = planFill(exact, ctx)
  assert.equal(rowOf(plan, 'request.garmentCategory').read, 'T-Shirt')
  assert.equal(plan.checklist.some((c) => c.key === 'masters.garmentType'), false)
  assert.deepEqual(applyFill(exact, ctx, ['request.garmentCategory']).request, { garmentCategory: 'T-Shirt' })
  assert.equal(rowOf(planFill(checkReading({ garmentCategory: pv('T Shirt') }), ctx), 'request.garmentCategory').read, 'T-Shirt')
  const near = planFill(checkReading({ garmentCategory: pv('Oversized T-shirt', 1) }), ctx)
  assert.equal(rowOf(near, 'request.garmentCategory'), undefined)
  const item = near.checklist.find((c) => c.key === 'masters.garmentType')
  assert.ok(item.text.includes('Oversized T-shirt'))
  assert.deepEqual(item.pages, [1])
  // Already the same value: greyed.
  const same = rowOf(planFill(exact, baseCtx({ garmentTypes: ['T-Shirt'], request: { garmentCategory: 'T-Shirt' } })), 'request.garmentCategory')
  assert.deepEqual([same.same, same.ticked], [true, false])
})

check('fill: season takes the existing spelling', () => {
  const ctx = baseCtx({ seasons: ['SS-27', 'AW-27'] })
  const row = (text, c = ctx) => rowOf(planFill(checkReading({ season: pv(text) }), c), 'request.season')
  assert.equal(row('ss27').read, 'SS-27')
  assert.equal(row('SS 27').read, 'SS-27')
  assert.equal(row('aw-27').read, 'AW-27')
  assert.equal(row('AW28').read, 'AW28')
  assert.equal(row('ss27', baseCtx()).read, 'ss27')
  assert.deepEqual(applyFill(checkReading({ season: pv('ss27') }), ctx, ['request.season']).request, { season: 'SS-27' })
  assert.equal(row('ss27', baseCtx({ seasons: ['SS-27'], request: { season: 'SS-27' } })).same, true)
})

check('fill: season and garment category blocked by the style', () => {
  const reading = checkReading({ season: pv('SS27'), garmentCategory: pv('T-Shirt') })
  const ctx = baseCtx({ request: { styleCode: 'ST-0042' }, garmentTypes: ['T-Shirt'] })
  const plan = planFill(reading, ctx)
  for (const key of ['request.season', 'request.garmentCategory']) {
    const r = rowOf(plan, key)
    assert.equal(r.blocked, 'From style ST-0042. Change them with Edit style.', key)
    assert.equal(r.ticked, false, key)
    assert.throws(() => applyFill(reading, ctx, [key]), new RegExp(key.replace('.', '\\.')))
  }
  // The other request fields are not the style's.
  assert.equal(rowOf(planFill(vhagar(), ctx), 'request.buyerStyleRef').blocked, null)
})

check('fill: construction rows merge by area', () => {
  const hem = { area: 'Hem', seam: '', spi: null, finish: 'Double needle', notes: '' }
  const ctx = baseCtx({ round: { constructionRows: [...startingConstruction(), hem] } })
  const reading = vhagar({
    construction: [
      { area: 'Collar', seam: '1x1 rib', finish: '', notes: '', spi: null, page: 2 },
      { area: 'Sleeve', seam: '', finish: 'flat-lock', notes: '', spi: null, page: 2 },
      { area: 'Hem', seam: '', finish: 'flat-lock', notes: 'straight', spi: null, page: 2 },
      { area: 'Other', seam: '', finish: '', notes: 'drop shoulder', spi: null, page: 2 },
      { area: 'Other', seam: '', finish: '', notes: 'oversized', spi: null, page: 2 },
    ],
  })
  const plan = planFill(reading, ctx)
  const spec = plan.rows.filter((r) => r.section === 'SPECIFICATION' && r.key.startsWith('spec.row'))
  assert.deepEqual(spec.map((r) => [r.label, r.now, r.ticked, r.same, r.blocked]), [
    ['Collar', null, true, false, null],
    ['Sleeve', null, true, false, null],
    ['Hem', 'Double needle', false, false, null],
    ['Other', null, true, false, null],
    ['Other', null, true, false, null],
  ])
  assert.equal(spec[2].read, 'flat-lock, straight')
  const done = applyFill(reading, ctx, spec.map((r) => r.key))
  const rows = done.spec.constructionRows
  assert.equal(rows.length, 5 + 1 + 2)
  assert.deepEqual(rows[0], { area: 'Collar', seam: '1x1 rib', spi: null, finish: '', notes: '' })
  assert.deepEqual(rows[1], { area: 'Sleeve', seam: '', spi: null, finish: 'flat-lock', notes: '' })
  assert.deepEqual(rows.slice(2, 5), [emptyRow('Cuff'), emptyRow('Placket'), emptyRow('Pocket')])
  assert.deepEqual(rows[5], { area: 'Hem', seam: '', spi: null, finish: 'flat-lock', notes: 'straight' })
  assert.deepEqual(rows.slice(6), [
    { area: 'Other', seam: '', spi: null, finish: '', notes: 'drop shoulder' },
    { area: 'Other', seam: '', spi: null, finish: '', notes: 'oversized' },
  ])
  assert.equal(done.spec.construction, '')
  // Without the tick the filled Hem stays as it is, and the rest still fills.
  const kept = applyFill(reading, ctx, ['spec.row.0', 'spec.row.3']).spec.constructionRows
  assert.deepEqual(kept[5], hem)
  assert.equal(kept.length, 7)
  // The context is not touched.
  assert.deepEqual(ctx.round.constructionRows, [...startingConstruction(), hem])
})

check('fill: a second detail for an area goes to a new row, and a same row has no tick', () => {
  const have = { area: 'Collar', seam: '1x1 rib', spi: null, finish: '', notes: 'round neck' }
  const ctx = baseCtx({ round: { constructionRows: [have, emptyRow('Sleeve')] } })
  const reading = checkReading({
    construction: [
      { area: 'Collar', seam: ' 1x1 rib', notes: 'round neck', page: 2 },
      { area: 'Collar', seam: 'flat-lock', page: 2 },
      { area: 'Collar', seam: 'twin needle', page: 2 },
    ],
  })
  const plan = planFill(reading, ctx)
  assert.deepEqual(plan.rows.map((r) => [r.key, r.same, r.ticked, r.now]), [
    ['spec.row.0', true, false, '1x1 rib, round neck'],
    ['spec.row.1', false, true, null],
    ['spec.row.2', false, true, null],
  ])
  assert.equal(applyFill(reading, ctx, ['spec.row.0']).spec, null)
  const written = applyFill(reading, ctx, ['spec.row.1', 'spec.row.2']).spec.constructionRows
  assert.deepEqual(written.map((r) => [r.area, r.seam]), [['Collar', '1x1 rib'], ['Sleeve', ''], ['Collar', 'flat-lock'], ['Collar', 'twin needle']])
  // An empty row of the area is used before a filled one.
  const twoCollars = baseCtx({ round: { constructionRows: [have, emptyRow('Collar')] } })
  const filled = applyFill(checkReading({ construction: [{ area: 'Collar', seam: 'flat-lock', page: 2 }] }), twoCollars, ['spec.row.0'])
  assert.deepEqual(filled.spec.constructionRows, [have, { area: 'Collar', seam: 'flat-lock', spi: null, finish: '', notes: '' }])
})

check('fill: stitches per inch only when printed as a whole number above 0, and a read row keeps the typed one when it has none', () => {
  const ctx = baseCtx()
  const raw = (spi) => ({ ...emptyReading(), construction: [{ area: 'Collar', seam: 'lockstitch', finish: '', notes: '', spi, page: 2 }] })
  const spiOf = (spi) => applyFill(raw(spi), ctx, ['spec.row.0']).spec.constructionRows[0].spi
  assert.equal(spiOf(12), 12)
  for (const spi of [null, 0, -3, 2.5, '12', NaN]) assert.equal(spiOf(spi), null, String(spi))
  const typed = baseCtx({ round: { constructionRows: [{ area: 'Collar', seam: 'plain', spi: 10, finish: '', notes: 'old' }] } })
  const row = rowOf(planFill(raw(null), typed), 'spec.row.0')
  assert.deepEqual([row.now, row.read, row.ticked], ['plain, 10 SPI, old', 'lockstitch', false])
  const replaced = applyFill(raw(null), typed, ['spec.row.0']).spec.constructionRows[0]
  assert.deepEqual(replaced, { area: 'Collar', seam: 'lockstitch', spi: 10, finish: '', notes: '' })
  assert.equal(applyFill(raw(14), typed, ['spec.row.0']).spec.constructionRows[0].spi, 14)
  // A typed row that says the same as the read, with stitches per inch the PDF does not print, is the same.
  const alike = baseCtx({ round: { constructionRows: [{ area: 'Collar', seam: 'lockstitch', spi: 10, finish: '', notes: '' }] } })
  assert.deepEqual([rowOf(planFill(raw(null), alike), 'spec.row.0').same, rowOf(planFill(raw(12), alike), 'spec.row.0').same], [true, false])
})

check('fill: no more than 60 construction rows', () => {
  const rows = Array.from({ length: 59 }, (_, i) => ({ area: `Part ${i}`, seam: 'x', spi: null, finish: '', notes: '' }))
  const ctx = baseCtx({ round: { constructionRows: rows } })
  const reading = checkReading({ construction: [{ area: 'Hem', seam: 'a', page: 2 }, { area: 'Yoke', seam: 'b', page: 2 }] })
  const plan = planFill(reading, ctx)
  assert.equal(plan.rows[0].blocked, null)
  assert.equal(plan.rows[1].blocked, 'Only 60 construction rows fit.')
  assert.equal(applyFill(reading, ctx, ['spec.row.0']).spec.constructionRows.length, 60)
  assert.throws(() => applyFill(reading, ctx, ['spec.row.1']), /spec\.row\.1/)
})

check('fill: spec notes follow the tick rule and replace when ticked', () => {
  const at = (construction) => rowOf(planFill(vhagar(), baseCtx({ round: { construction } })), 'spec.notes')
  assert.deepEqual([at('').ticked, at('').now], [true, null])
  const same = at(' Silicon / softener wash ')
  assert.deepEqual([same.same, same.ticked], [true, false])
  const other = at('Garment wash only')
  assert.deepEqual([other.same, other.ticked, other.now, other.read], [false, false, 'Garment wash only', 'Silicon / softener wash'])
  const done = applyFill(vhagar(), baseCtx({ round: { construction: 'Garment wash only' } }), ['spec.notes'])
  assert.deepEqual(done.spec, { constructionRows: startingConstruction(), construction: 'Silicon / softener wash' })
})

check('fill: released round blocks specification rows', () => {
  const ctx = baseCtx({ round: { state: 'RELEASED', revision: 2 } })
  const plan = planFill(vhagar(), ctx)
  const spec = plan.rows.filter((r) => r.section === 'SPECIFICATION')
  assert.equal(spec.length, 5)
  for (const r of spec) {
    assert.equal(r.blocked, 'Round R2 is released. Make a new round to change it.', r.key)
    assert.equal(r.ticked, false, r.key)
  }
  for (const r of plan.rows.filter((r) => r.section !== 'SPECIFICATION')) assert.equal(r.blocked, null, r.key)
  assert.throws(() => applyFill(vhagar(), ctx, ['spec.row.0']), /spec\.row\.0/)
  assert.ok(applyFill(vhagar(), ctx, ['request.buyerStyleRef', 'pack.cover.description']).request)
  // Any round past its draft is frozen the same way.
  assert.match(rowOf(planFill(vhagar(), baseCtx({ round: { state: 'SUBMITTED', revision: 3 } })), 'spec.row.0').blocked, /^Round R3 is released/)
})

check('fill: frozen blocks everything', () => {
  const frozen = 'This request has a production handover. Its details are now frozen.'
  const ctx = baseCtx({ frozen, request: { styleCode: 'ST-0042' }, round: { state: 'RELEASED' } })
  const plan = planFill(vhagar(), ctx)
  assert.equal(plan.frozen, frozen)
  assert.ok(plan.rows.length > 0)
  for (const r of plan.rows) assert.deepEqual([r.blocked, r.ticked], [frozen, false], r.key)
  assert.throws(() => applyFill(vhagar(), ctx, [plan.rows[0].key]), (e) => e.message.includes(plan.rows[0].key) && e.message.includes('frozen'))
  assert.throws(() => applyFill(vhagar(), ctx, []), /production handover/)
  // The checklist and the flags are still there to read.
  assert.ok(plan.checklist.length > 0)
  assert.equal(plan.flags.length, 3)
})

check('fill: artwork added after existing rows, up to 12', () => {
  const existing = Array.from({ length: 11 }, (_, i) => ART(`Spot ${i}`))
  const ctx = baseCtx({ techPack: packWith((t) => (t.artwork = existing)) })
  const plan = planFill(vhagar(), ctx)
  assert.equal(TECH_PACK_MAX_ARTWORK, 12)
  assert.equal(rowOf(plan, 'pack.artwork.0').blocked, null)
  assert.equal(rowOf(plan, 'pack.artwork.0').ticked, true)
  assert.equal(rowOf(plan, 'pack.artwork.1').blocked, 'Only 12 artwork rows fit.')
  assert.equal(rowOf(plan, 'pack.artwork.1').ticked, false)
  const done = applyFill(vhagar(), ctx, ['pack.artwork.0']).techPack.artwork
  assert.equal(done.length, 12)
  assert.deepEqual(done.slice(0, 11), existing)
  assert.deepEqual(
    { ...done[11], key: 'K' },
    { key: 'K', placement: 'Front', technique: 'PRINT', widthCm: 20, heightCm: 12, colours: 'Black 4C', attachmentId: null, notes: 'slogan' }
  )
  assert.throws(() => applyFill(vhagar(), ctx, ['pack.artwork.0', 'pack.artwork.1']), /pack\.artwork\.1/)
  assert.equal(ctx.techPack.artwork.length, 11)
})

check('fill: an artwork row already on the form is the same, and takes no room', () => {
  const have = ART('front', { colours: 'black 4c', widthCm: 20, heightCm: 12, notes: 'Slogan ' })
  const existing = [...Array.from({ length: 10 }, (_, i) => ART(`Spot ${i}`)), have]
  const ctx = baseCtx({ techPack: packWith((t) => (t.artwork = existing)) })
  const plan = planFill(vhagar(), ctx)
  assert.deepEqual([rowOf(plan, 'pack.artwork.0').same, rowOf(plan, 'pack.artwork.0').ticked], [true, false])
  assert.deepEqual([rowOf(plan, 'pack.artwork.1').same, rowOf(plan, 'pack.artwork.1').blocked, rowOf(plan, 'pack.artwork.1').ticked], [false, null, true])
  assert.equal(applyFill(vhagar(), ctx, ['pack.artwork.0', 'pack.artwork.1']).techPack.artwork.length, 12)
  assert.equal(applyFill(vhagar(), ctx, ['pack.artwork.0']).techPack, null)
})

check('fill: labels and packing follow the tick rule', () => {
  const reading = checkReading({
    labels: {
      mainLabel: { placement: 'Back neck', notes: 'Woven, black', page: 4 },
      hangtag: { placement: 'Left sleeve', notes: 'Loop', page: 4 },
      priceTicket: { placement: 'Hangtag', notes: 'Barcode', page: 4 },
      folding: pv('Fold in thirds', 4),
      polybag: pv('Resealable', 4),
      cartonMarking: pv('Style, colour, size', 4),
    },
  })
  const ctx = baseCtx({
    techPack: packWith((t) => {
      t.labels.hangtag = { placement: 'Collar', notes: '' }
      t.labels.priceTicket = { placement: ' Hangtag', notes: 'Barcode ' }
      t.labels.polybag = 'Old bag'
      t.labels.cartonMarking = 'Style, colour, size'
    }),
  })
  const plan = planFill(reading, ctx)
  assert.deepEqual(
    plan.rows.map((r) => [r.key, r.label, r.now, r.ticked, r.same]),
    [
      ['pack.labels.mainLabel', 'Main label', null, true, false],
      ['pack.labels.hangtag', 'Hangtag', 'Collar', false, false],
      ['pack.labels.priceTicket', 'Price ticket', 'Hangtag · Barcode', false, true],
      ['pack.labels.folding', 'Folding', null, true, false],
      ['pack.labels.polybag', 'Polybag', 'Old bag', false, false],
      ['pack.labels.cartonMarking', 'Carton marking', 'Style, colour, size', false, true],
    ]
  )
  assert.equal(rowOf(plan, 'pack.labels.mainLabel').read, 'Back neck · Woven, black')
  assert.ok(plan.rows.every((r) => r.page === 4 && r.section === 'TECH_PACK'))
  const done = applyFill(reading, ctx, plan.rows.map((r) => r.key)).techPack
  assert.deepEqual(done.labels.mainLabel, { placement: 'Back neck', notes: 'Woven, black' })
  assert.deepEqual(done.labels.hangtag, { placement: 'Left sleeve', notes: 'Loop' })
  assert.equal(done.labels.polybag, 'Resealable')
  assert.equal(done.labels.folding, 'Fold in thirds')
  // The parts of the form the PDF does not mention are not touched.
  assert.equal(done.labels.countryOfOrigin, 'India')
  assert.deepEqual(done.labels.sizeLabel, { placement: '', notes: '' })
})

check('fill: quality notes join the quality notes and special instructions', () => {
  const at = (notes, reading = vhagar()) => rowOf(planFill(reading, baseCtx({ techPack: packWith((t) => (t.quality.notes = notes)) })), 'pack.quality.notes')
  const joined = 'Take paper print approval.\n\nRefer to the PSD file.'
  assert.deepEqual([at('').read, at('').ticked, at('').now, at('').page], [joined, true, null, 5])
  assert.deepEqual([at(joined).same, at(joined).ticked], [true, false])
  const other = at('Check shade')
  assert.deepEqual([other.ticked, other.now, other.same], [false, 'Check shade', false])
  assert.equal(at('', checkReading({ specialInstructions: pv('Refer to the PSD file.', 6) })).read, 'Refer to the PSD file.')
  assert.equal(at('', checkReading({ qualityNotes: pv('Only quality.', 6) })).read, 'Only quality.')
  assert.equal(at('', emptyReading()), undefined)
  const done = applyFill(vhagar(), baseCtx(), ['pack.quality.notes']).techPack
  assert.equal(done.quality.notes, joined)
  assert.equal(done.quality.aql, '2.5')
})

check('fill: every written text is cut to its own target', () => {
  // A reading built by hand, as if checkReading had let the larger limits through.
  const reading = {
    ...emptyReading(),
    description: pv('d'.repeat(4000)),
    washAndFinish: pv('w'.repeat(4000), 5),
    qualityNotes: pv('q'.repeat(500), 5),
    specialInstructions: pv('s'.repeat(500), 5),
    construction: [{ area: 'Hem', seam: 's'.repeat(300), finish: 'f'.repeat(300), notes: 'n'.repeat(900), spi: null, page: 2 }],
    artwork: [{ placement: 'p'.repeat(300), technique: 'PRINT', colours: 'c'.repeat(300), widthCm: null, heightCm: null, notes: 'n'.repeat(900), page: 3 }],
    labels: {
      mainLabel: { placement: 'p'.repeat(300), notes: 'n'.repeat(900), page: 4 },
      folding: pv('f'.repeat(400), 4),
      polybag: pv('b'.repeat(400), 4),
      cartonMarking: pv('c'.repeat(900), 4),
    },
    styleRef: pv('S'.repeat(300)),
    season: pv('W'.repeat(300)),
  }
  const ctx = baseCtx()
  const keys = planFill(reading, ctx).rows.map((r) => r.key)
  const done = applyFill(reading, ctx, keys)
  assert.equal(done.request.brief.length, 4000)
  assert.equal(done.request.buyerStyleRef.length, 100)
  assert.equal(done.request.season.length, 50)
  assert.equal(done.spec.construction.length, 4000)
  const hem = done.spec.constructionRows.at(-1)
  assert.deepEqual([hem.seam.length, hem.finish.length, hem.notes.length], [200, 200, 500])
  const p = done.techPack
  assert.equal(p.cover.description.length, 1000)
  assert.equal(p.quality.notes.length, 500)
  assert.deepEqual([p.artwork[0].placement.length, p.artwork[0].colours.length, p.artwork[0].notes.length], [120, 200, 500])
  assert.deepEqual([p.labels.mainLabel.placement.length, p.labels.mainLabel.notes.length], [200, 500])
  assert.deepEqual([p.labels.folding.length, p.labels.polybag.length, p.labels.cartonMarking.length], [200, 200, 500])
  // What the review rows show is what is written.
  assert.equal(rowOf(planFill(reading, ctx), 'pack.cover.description').read.length, 1000)
  assert.equal(done.applied.find((a) => a.key === 'pack.cover.description').now.length, 1000)
})

check('fill: the checklist lists Masters work and the garment type, and flags pass through', () => {
  const plan = planFill(vhagar(), baseCtx({ garmentTypes: ['T-Shirt'] }))
  assert.deepEqual(plan.checklist, [
    { key: 'masters.garmentType', text: 'PDF says "Oversized T-shirt"; not in Dropdown Lists', pages: [1] },
    { key: 'masters.brandName', text: 'Vhagar', pages: [1] },
    { key: 'masters.colours.0', text: 'Black 4C', pages: [1] },
    { key: 'masters.colours.1', text: 'Blue 072C', pages: [3] },
    { key: 'masters.materials.0', text: 'plain knit', pages: [5] },
    { key: 'masters.materials.1', text: 'DTM black and blue thread', pages: [5] },
  ])
  assert.deepEqual(plan.flags, vhagar().flags)
  // Sizes and measurements that are not in the PDF give no item; a buyer name does.
  const all = checkReading({
    masters: { sizes: [pv('S-XL', 2)], measurements: [pv('Chest 52', 2)], buyerName: pv('Vhagar Apparel') },
  })
  assert.deepEqual(planFill(all, baseCtx()).checklist.map((c) => c.key), ['masters.buyerName', 'masters.sizes.0', 'masters.measurements.0'])
  assert.deepEqual(planFill(emptyReading(), baseCtx()), { rows: [], checklist: [], flags: [], frozen: null })
  // Checklist keys are ticked on the checklist, never in Fill.
  assert.throws(() => applyFill(vhagar(), baseCtx(), ['masters.colours.0']), /masters\.colours\.0/)
})

check('fill: applied lists exactly what was written', () => {
  const ctx = baseCtx({ request: { buyerStyleRef: 'VH-OLD', brief: 'Soft.' } })
  const ticked = ['request.buyerStyleRef', 'request.brief', 'spec.row.0', 'spec.notes', 'pack.cover.description', 'pack.artwork.1']
  const done = applyFill(vhagar(), ctx, [...ticked].reverse())
  assert.deepEqual(done.applied.map((a) => a.key), ticked)
  const at = (key) => done.applied.find((a) => a.key === key)
  assert.deepEqual(at('request.buyerStyleRef'), { key: 'request.buyerStyleRef', target: 'Request · Buyer style ref', was: 'VH-OLD', now: 'VH-FT26A' })
  assert.deepEqual([at('request.brief').was, at('request.brief').now], ['Soft.', done.request.brief])
  assert.deepEqual(at('spec.row.0'), { key: 'spec.row.0', target: 'Specification · Collar', was: null, now: '1x1 rib, round neck' })
  assert.deepEqual([at('spec.notes').was, at('spec.notes').now], [null, 'Silicon / softener wash'])
  assert.deepEqual([at('pack.cover.description').was, at('pack.cover.description').now.slice(0, 9)], [null, 'Oversized'])
  assert.deepEqual([at('pack.artwork.1').target, at('pack.artwork.1').was], ['Tech pack · Artwork', null])
  // Only the parts that were ticked come back.
  assert.deepEqual(Object.keys(done.request).sort(), ['brief', 'buyerStyleRef'])
  assert.ok(done.spec && done.techPack)
  const onlyRequest = applyFill(vhagar(), ctx, ['request.buyerStyleRef'])
  assert.deepEqual([onlyRequest.spec, onlyRequest.techPack, onlyRequest.applied.length], [null, null, 1])
  const none = applyFill(vhagar(), ctx, [])
  assert.deepEqual(none, { request: null, spec: null, techPack: null, applied: [] })
  // A key ticked twice is written once, and a same row is not written at all.
  const twice = applyFill(vhagar(), baseCtx({ request: { buyerStyleRef: 'VH-FT26A' } }), ['request.brief', 'request.brief', 'request.buyerStyleRef'])
  assert.deepEqual(twice.applied.map((a) => a.key), ['request.brief'])
  assert.deepEqual(Object.keys(twice.request), ['brief'])
})

check('fill: an unknown or blocked ticked key is refused', () => {
  const ctx = baseCtx({ request: { styleCode: 'ST-0042' } })
  assert.throws(() => applyFill(vhagar(), ctx, ['spec.row.99']), (e) => e instanceof Error && e.message.includes('spec.row.99'))
  assert.throws(() => applyFill(vhagar(), ctx, ['request.buyerStyleRef', 'nonsense', 'spec.row.98']), (e) => e.message.includes('nonsense') && !e.message.includes('spec.row.98'))
  const blocked = checkReading({ season: pv('SS27') })
  assert.throws(() => applyFill(blocked, ctx, ['request.season']), (e) => e.message.includes('request.season') && e.message.includes('From style ST-0042'))
  assert.throws(() => applyFill(vhagar(), ctx, ['request.garmentCategory']), /request\.garmentCategory/)
  // Nothing is half done: the refusal comes before anything is written.
  const before = JSON.stringify(ctx)
  assert.throws(() => applyFill(vhagar(), ctx, ['request.buyerStyleRef', 'spec.row.99']))
  assert.equal(JSON.stringify(ctx), before)
})

check('fill: the context given is never changed', () => {
  const ctx = baseCtx({ request: { brief: 'Soft.' }, techPack: packWith((t) => (t.artwork = [ART('Chest')])) })
  const before = JSON.stringify(ctx)
  const reading = vhagar()
  const readingBefore = JSON.stringify(reading)
  planFill(reading, ctx)
  applyFill(reading, ctx, planFill(reading, ctx).rows.filter((r) => r.ticked).map((r) => r.key))
  assert.equal(JSON.stringify(ctx), before)
  assert.equal(JSON.stringify(reading), readingBefore)
})

// The reader's model list: which OpenRouter models can read a tech pack at all.
// A model as OpenRouter's /models lists it; each check changes only what it tests.
const openRouterModel = (id, over = {}) => ({
  id,
  name: id.split('/')[1],
  pricing: { prompt: '0.000002', completion: '0.00001' },
  architecture: { input_modalities: ['text', 'image', 'file'] },
  supported_parameters: ['max_tokens', 'structured_outputs'],
  expiration_date: null,
  ...over,
})

check('models: kept only with file and image input and structured outputs', () => {
  const list = [
    openRouterModel('a/structured'),
    openRouterModel('b/response-format', { supported_parameters: ['response_format'] }),
    openRouterModel('c/no-file', { architecture: { input_modalities: ['text', 'image'] } }),
    openRouterModel('d/no-image', { architecture: { input_modalities: ['text', 'file'] } }),
    openRouterModel('e/no-structure', { supported_parameters: ['max_tokens', 'tools'] }),
    openRouterModel('f/everything', {
      architecture: { input_modalities: ['audio', 'file', 'image', 'text'] },
      supported_parameters: ['tools', 'response_format', 'structured_outputs'],
    }),
  ]
  assert.deepEqual(readingModels(list).map((m) => m.id), ['a/structured', 'b/response-format', 'f/everything'])
  assert.deepEqual(readingModels(list)[0], { id: 'a/structured', name: 'structured', promptPrice: 0.000002, completionPrice: 0.00001 })
})

check('models: routers, :free, expiring and over-ceiling models are dropped', () => {
  assert.equal(READER_MAX_PROMPT_USD_PER_M, 5)
  assert.equal(READER_RECHECK_MS, 24 * 60 * 60 * 1000)
  const list = [
    openRouterModel('x/router', { pricing: { prompt: '-1', completion: '-1' } }),
    openRouterModel('x/model:free', { pricing: { prompt: '0', completion: '0' } }),
    openRouterModel('x/expiring', { expiration_date: '2027-01-31' }),
    openRouterModel('x/six-dollars', { pricing: { prompt: '0.000006', completion: '0.00001' } }),
    openRouterModel('x/five-dollars', { pricing: { prompt: '0.000005', completion: '0.00001' } }),
    openRouterModel('x/plain'),
  ]
  assert.deepEqual(readingModels(list).map((m) => m.id), ['x/five-dollars', 'x/plain'])
})

check("models: keeps the list's order, whatever the scores say", () => {
  const withIndex = (id, intelligence_index) => openRouterModel(id, { benchmarks: { artificial_analysis: { intelligence_index } } })
  const a = openRouterModel('o/a')
  const b = withIndex('o/b', 80)
  const c = withIndex('o/c', 60)
  assert.deepEqual(readingModels([a, b, c]).map((m) => m.id), ['o/a', 'o/b', 'o/c'])
  assert.deepEqual(readingModels([c, a, b]).map((m) => m.id), ['o/c', 'o/a', 'o/b'])
})

check('models: an entry with fields missing is dropped, not thrown on', () => {
  const list = [{ id: 'm/bare' }, { id: 'm/no-price', architecture: { input_modalities: ['file', 'image'] }, supported_parameters: ['structured_outputs'] }, null, openRouterModel('m/fine')]
  assert.deepEqual(readingModels(list).map((m) => m.id), ['m/fine'])
})

check('models: queued :batch variants and moving ~latest names are dropped', () => {
  const list = [
    openRouterModel('g/neon:batch'),
    openRouterModel('~a/haiku-latest'),
    openRouterModel('g/neon'),
  ]
  assert.deepEqual(readingModels(list).map((m) => m.id), ['g/neon'])
})

// Auto: low cost and fast first, then the best reader of those.
const readerModel = (id, promptUsdPerM) => ({ id, name: id, promptPrice: promptUsdPerM / 1e6, completionPrice: (promptUsdPerM * 5) / 1e6 })

check('auto: only models at most $0.50 per million input tokens', () => {
  assert.equal(AUTO_MAX_PROMPT_USD_PER_M, 0.5)
  const list = [readerModel('a/clever-dear', 4), readerModel('b/edge', 0.5), readerModel('c/cheap', 0.1)]
  assert.equal(autoModel(list, null).id, 'b/edge')
  assert.equal(autoModel([readerModel('a/clever-dear', 4), readerModel('d/just-over', 0.51)], null), undefined)
  assert.equal(autoModel([], null), undefined)
})

check('auto: the best reader of the faster half of the cheap ones', () => {
  // Best reader first, as the list comes.
  const list = [readerModel('a/dear', 3), readerModel('b/clever-slow', 0.3), readerModel('c/good-fast', 0.1), readerModel('d/fastest', 0.05), readerModel('e/slow', 0.2)]
  // Fastest first, as OpenRouter's throughput order comes; ids it lists that are not reading models are ignored.
  const fastestFirst = ['x/not-a-reader', 'd/fastest', 'a/dear', 'c/good-fast', 'e/slow', 'b/clever-slow']
  assert.equal(autoModel(list, fastestFirst).id, 'c/good-fast')
  // With no speed order to go on, the best cheap reader.
  assert.equal(autoModel(list, null).id, 'b/clever-slow')
  // A speed order that names none of the cheap ones is no speed order.
  assert.equal(autoModel(list, ['x/other']).id, 'b/clever-slow')
  // One cheap model is its own faster half.
  assert.equal(autoModel([readerModel('a/dear', 3), readerModel('e/only', 0.2)], ['a/dear', 'e/only']).id, 'e/only')
})

check('auto: a model tried on a real tech pack comes first, in the order tried', () => {
  assert.deepEqual(AUTO_TRIED_MODELS, ['google/gemini-3.1-flash-lite', 'google/gemini-3.5-flash-lite', 'openai/gpt-6-luna'])
  const others = [readerModel('a/clever', 0.3), readerModel('d/fastest', 0.05)]
  const fastestFirst = ['d/fastest', 'openai/gpt-6-luna', 'google/gemini-3.5-flash-lite', 'google/gemini-3.1-flash-lite', 'a/clever']
  const all = [...others, readerModel('openai/gpt-6-luna', 0.1), readerModel('google/gemini-3.5-flash-lite', 0.3), readerModel('google/gemini-3.1-flash-lite', 0.25)]
  // Whatever the speed order or the ranking says.
  assert.equal(autoModel(all, fastestFirst).id, 'google/gemini-3.1-flash-lite')
  assert.equal(autoModel(all, null).id, 'google/gemini-3.1-flash-lite')
  // Gone from the list, the next one tried.
  assert.equal(autoModel(all.filter((m) => m.id !== 'google/gemini-3.1-flash-lite'), fastestFirst).id, 'google/gemini-3.5-flash-lite')
  // A tried model that has become dearer than Auto takes is passed over like any other.
  assert.equal(autoModel([...others, readerModel('google/gemini-3.1-flash-lite', 0.6), readerModel('openai/gpt-6-luna', 0.1)], fastestFirst).id, 'openai/gpt-6-luna')
  // None of them listed: the rule.
  assert.equal(autoModel(others, fastestFirst).id, 'd/fastest')
})

console.log(`\n${passed} tech pack reader checks passed.`)
