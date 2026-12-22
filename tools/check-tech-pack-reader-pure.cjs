// Reading a buyer's tech pack with an AI model (LD-550): the shape the model
// must return, the check of its answer, and (later) the fill plan. Pure
// logic: no database, no network, no files.
const assert = require('node:assert/strict')
require('./register-ts.cjs')
const {
  READ_LIMITS,
  ReadingUnusable,
  TECH_PACK_READING_JSON_SCHEMA,
  TECH_PACK_READING_PROMPT,
  checkReading,
  parseModelText,
} = require('../packages/shared/src/techPackReading.ts')
const { CONSTRUCTION_AREAS, ARTWORK_TECHNIQUES, TECH_PACK_MAX_ARTWORK } = require('../packages/shared/src/techPack.ts')
const { READER_MAX_PROMPT_USD_PER_M, READER_RECHECK_MS, readingModels } = require('../apps/api/src/services/techPackReader/models.ts')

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
  const r = checkReading({})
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
  const keys = Object.keys(checkReading({}))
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

console.log(`\n${passed} tech pack reader checks passed.`)
