// #248 album title include/exclude phrases for artist sync: the matching rules and the input cleaning, on their own.
// The engine, persistence, backup and HTTP side are in fixtures/artistTitleFiltersSync.probe.ts.
import { expect, test } from 'bun:test'
import { join } from 'path'
const TREE = join(import.meta.dir, '..')
const mod = () => import(TREE + '/electron/services/artistTitleFilters.ts')

// ---- matching --------------------------------------------------------------------------------------------------

test('#248 no phrases, empty lists or missing fields let every title through', async () => {
  const { titlePassesFilters: pass } = await mod()
  for (const f of [undefined, null, {}, { titleInclude: [] }, { titleExclude: [] }, { titleInclude: [], titleExclude: [] }]) {
    expect(pass('Live at Wembley', f as any)).toBe(true)
    expect(pass('', f as any)).toBe(true)
    expect(pass(undefined, f as any)).toBe(true)
  }
})

test('#248 an exclude phrase anywhere in the title leaves the album out', async () => {
  const { titlePassesFilters: pass } = await mod()
  const f = { titleExclude: ['live', 'remix', 'karaoke'] }
  expect(pass('Live at Wembley', f)).toBe(false)
  expect(pass('The Remixes', f)).toBe(false)              // substring, not whole word
  expect(pass('Songs (Karaoke Version)', f)).toBe(false)
  expect(pass('Studio Album', f)).toBe(true)
})

test('#248 with include phrases an album needs at least one of them', async () => {
  const { titlePassesFilters: pass } = await mod()
  const f = { titleInclude: ['anniversary', 'chapter'] }
  expect(pass('20th Anniversary Edition', f)).toBe(true)
  expect(pass('Chapter Two', f)).toBe(true)
  expect(pass('Studio Album', f)).toBe(false)
  expect(pass('', f)).toBe(false)
  expect(pass(undefined, f)).toBe(false)
})

test('#248 an exclusion wins over an inclusion', async () => {
  const { titlePassesFilters: pass } = await mod()
  const f = { titleInclude: ['live'], titleExclude: ['acoustic'] }
  expect(pass('Live in Paris', f)).toBe(true)
  expect(pass('Live Acoustic Sessions', f)).toBe(false)
  expect(pass('Acoustic', f)).toBe(false)
  expect(pass('Studio', f)).toBe(false)
})

test('#248 case is ignored on both sides, in Latin and other cased scripts', async () => {
  const { titlePassesFilters: pass } = await mod()
  expect(pass('LIVE AT WEMBLEY', { titleExclude: ['live'] })).toBe(false)
  expect(pass('live at wembley', { titleExclude: ['LIVE'] })).toBe(false)
  expect(pass('КОНЦЕРТ В МОСКВЕ', { titleExclude: ['концерт'] })).toBe(false)     // Cyrillic
  expect(pass('ΖΩΝΤΑΝΆ', { titleExclude: ['ζωντανά'] })).toBe(false)             // Greek
  expect(pass('ΟΔΟΣ', { titleInclude: ['οδοσ'] })).toBe(true)                   // final sigma folds to sigma
  expect(pass('Straße', { titleInclude: ['STRASSE'] })).toBe(true)              // sharp s folds to ss
  expect(pass('İSTANBUL', { titleInclude: ['istanbul'] })).toBe(true)           // dotted capital I
  expect(pass('ライブ・ベスト', { titleExclude: ['ライブ'] })).toBe(false)           // no case at all, still matched
})

test('#248 full-width, compatibility and decomposed forms match their plain composed forms (NFKC)', async () => {
  const { titlePassesFilters: pass } = await mod()
  expect(pass('ＬＩＶＥ ＡＴ ＢＵＤＯＫＡＮ', { titleExclude: ['live'] })).toBe(false)    // full-width title
  expect(pass('Live at Budokan', { titleExclude: ['ｌｉｖｅ'] })).toBe(false)          // full-width phrase
  expect(pass('Café Tacvba', { titleInclude: ['cafe\u0301'] })).toBe(true)           // composed title, decomposed phrase
  expect(pass('Cafe\u0301 Tacvba', { titleInclude: ['Café'] })).toBe(true)           // decomposed title, composed phrase
  expect(pass('ﬁnal show', { titleInclude: ['final'] })).toBe(true)                  // ligature
  expect(pass('ﾗｲﾌﾞ', { titleExclude: ['ライブ'] })).toBe(false)                      // half-width katakana
  expect(pass('Live\u3000at  Wembley', { titleExclude: ['live at wembley'] })).toBe(false) // ideographic and repeated spaces
})

test('#248 the read side ignores anything in the lists that is not a string', async () => {
  const { titlePassesFilters: pass } = await mod()
  expect(pass('Studio', { titleInclude: [42, null, {}, ''] as any })).toBe(true)     // no usable include phrase = no include rule
  expect(pass('Live', { titleExclude: [42, 'live'] as any })).toBe(false)
  expect(pass('Live', { titleExclude: 'live' as any })).toBe(true)                   // not a list: ignored, not split
})

// ---- input cleaning ----------------------------------------------------------------------------------------------

test('#248 phrases are split on commas and new lines, trimmed, with empties dropped', async () => {
  const { parseTitlePhrases: parse } = await mod()
  expect(parse('live, remix\nkaraoke\r\n, ,\n instrumental ')).toEqual(['live', 'remix', 'karaoke', 'instrumental'])
  expect(parse(['live, remix', ' deluxe ', '', 'christmas\nxmas'])).toEqual(['live', 'remix', 'deluxe', 'christmas', 'xmas'])
  expect(parse('ライブ，リミックス、カラオケ')).toEqual(['ライブ', 'リミックス', 'カラオケ'])   // full-width and ideographic commas
  expect(parse('مباشر، ريمكس')).toEqual(['مباشر', 'ريمكس'])                         // Arabic comma
  expect(parse('  live   at   wembley ')).toEqual(['live at wembley'])
  expect(parse('')).toEqual([])
  expect(parse(' , \n ')).toEqual([])
})

test('#248 phrases keep the spelling the user typed; repeats that compare equal are dropped', async () => {
  const { parseTitlePhrases: parse } = await mod()
  expect(parse('Live, LIVE, ｌｉｖｅ, Remix')).toEqual(['Live', 'Remix'])
})

test('#248 only strings are accepted: other values give an empty list or are skipped', async () => {
  const { parseTitlePhrases: parse } = await mod()
  for (const bad of [undefined, null, 42, true, {}, { 0: 'live' }]) expect(parse(bad)).toEqual([])
  expect(parse(['live', 42, null, { a: 1 }, ['nested'], 'remix'])).toEqual(['live', 'remix'])
})

test('#248 a list is capped at 50 phrases and a phrase at 100 characters', async () => {
  const { parseTitlePhrases: parse, MAX_TITLE_PHRASES, MAX_TITLE_PHRASE_LENGTH } = await mod()
  expect(MAX_TITLE_PHRASES).toBe(50)
  expect(MAX_TITLE_PHRASE_LENGTH).toBe(100)
  const many = Array.from({ length: 80 }, (_, i) => 'phrase' + i)
  expect(parse(many.join(','))).toEqual(many.slice(0, 50))
  expect(parse('x'.repeat(500))).toEqual(['x'.repeat(100)])
  // Counted in characters: a phrase of emoji is not cut through the middle of one.
  const emoji = parse('🎵'.repeat(150))[0]
  expect(Array.from(emoji).length).toBe(100)
  expect(emoji).toBe('🎵'.repeat(100))
})

test('#248 cleaning a filters object removes empty lists and leaves absent fields absent', async () => {
  const { normalizeTitleFilterFields: norm } = await mod()
  const base = { includeAlbums: true, minReleaseDate: null }
  expect(norm({ ...base })).toEqual(base)
  expect('titleInclude' in norm({ ...base })).toBe(false)
  expect(norm({ ...base, titleInclude: [], titleExclude: [''] } as any)).toEqual(base)
  expect(norm({ ...base, titleInclude: 'Live, remix' } as any)).toEqual({ ...base, titleInclude: ['Live', 'remix'] })
  expect(norm({ ...base, titleExclude: [7, ' xmas '] } as any)).toEqual({ ...base, titleExclude: ['xmas'] })
})

// ---- matching and parsing, continued ----------------------------------------------------------------------------

const editor = () => import(TREE + '/src/utils/titlePhrases.ts')

test('#248 with no phrases, titles in any script get through', async () => {
  const { titlePassesFilters: pass } = await mod()
  const titles = ['ライブ・ベスト', 'Концерт', 'Ζωντανά', 'مباشر', '라이브', 'Café', 'ﬁnal', '🎵 Songs', 'İSTANBUL']
  for (const f of [undefined, null, {}, { titleInclude: [], titleExclude: [] }, { titleInclude: [''], titleExclude: [' '] }]) {
    for (const title of titles) expect([title, pass(title, f as any)]).toEqual([title, true])
  }
  for (const title of titles) expect([title, pass(title, { titleExclude: ['remix'] })]).toEqual([title, true])
})

test('#248 a Greek capital that lowercases to a decomposed letter still matches its composed form', async () => {
  const { titlePassesFilters: pass, matchKey } = await mod()
  const upper = 'Μαΐου'.toUpperCase()                    // the capital form decomposes; lowercasing it does not recompose
  expect(matchKey(upper)).toBe(matchKey('Μαΐου'))
  expect(pass(upper, { titleExclude: ['Μαΐου'] })).toBe(false)
  expect(pass('Μαΐου', { titleExclude: [upper] })).toBe(false)
})

test('#248 a carriage return on its own separates phrases too', async () => {
  const { parseTitlePhrases: parse } = await mod()
  expect(parse('live\rremix\r\rkaraoke')).toEqual(['live', 'remix', 'karaoke'])
})

test('#248 a phrase in double quotes keeps its commas and line breaks', async () => {
  const { parseTitlePhrases: parse, titlePassesFilters: pass } = await mod()
  expect(parse('"10,000 Days", live')).toEqual(['10,000 Days', 'live'])
  expect(parse(' " Hello,\nGoodbye " ')).toEqual(['Hello, Goodbye'])
  expect(parse('"unclosed, still one')).toEqual(['unclosed, still one'])   // an unclosed quote runs to the end
  expect(parse('a"b,c"d, e')).toEqual(['ab,cd', 'e'])                     // quotes are never part of a phrase
  expect(parse('""')).toEqual([])
  const f = { titleExclude: parse('"10,000 Days"') }
  expect(pass('10,000 Days', f)).toBe(false)
  expect(pass('Track 10', f)).toBe(true)                                  // without quotes "10" alone would exclude this
})

test('#248 a huge paste is read without building a list of every piece, and stops once the cap is passed', async () => {
  const { parseTitlePhrases: parse, scanTitlePhrases: scan } = await mod()
  expect(parse(['a,'.repeat(150000)])).toEqual(['a'])
  expect(parse('a,'.repeat(150000) + 'live')).toEqual(['a', 'live'])
  expect(parse(['a,'.repeat(2000000)])).toEqual(['a'])                    // past the engine's argument limit for a spread
  const distinct = Array.from({ length: 200000 }, (_, i) => 'p' + i).join(',')
  const s = scan(distinct)
  expect(s.phrases.length).toBe(50)
  expect(s.tooMany).toBe(true)
  expect(s.phrases[49]).toBe('p49')
})

test('#248 the scan says when a phrase was cut or a phrase past the cap was left out', async () => {
  const { scanTitlePhrases: scan } = await mod()
  expect(scan('live, remix')).toEqual({ phrases: ['live', 'remix'], tooMany: false, tooLong: false })
  const fifty = Array.from({ length: 50 }, (_, i) => 'p' + i)
  expect(scan(fifty.join(',')).tooMany).toBe(false)
  expect(scan(fifty.join(',') + ',p0, P1').tooMany).toBe(false)           // repeats are not counted
  expect(scan(fifty.join(',') + ',live').tooMany).toBe(true)
  expect(scan('x'.repeat(100)).tooLong).toBe(false)
  expect(scan('x'.repeat(100) + '   ').tooLong).toBe(false)               // trailing spaces are not content
  expect(scan('x'.repeat(101))).toEqual({ phrases: ['x'.repeat(100)], tooMany: false, tooLong: true })
  expect(scan('a' + ' '.repeat(500) + 'b')).toEqual({ phrases: ['a b'], tooMany: false, tooLong: false })
})

test('#248 a stored list shows back as editor text that reads back to the same list', async () => {
  const { formatTitlePhrases: format, parseTitlePhrases: parse } = await mod()
  const list = ['live', '10,000 Days', 'ライブ、ベスト', 'Remix']
  expect(format(list)).toBe('live, "10,000 Days", "ライブ、ベスト", Remix')
  expect(parse(format(list))).toEqual(list)
  // A hand-edited state file: a non-list or non-strings show as nothing, never throw.
  for (const bad of ['live', 42, null, undefined, { 0: 'live' }]) expect(format(bad)).toBe('')
  expect(format([42, 'live', null, { a: 1 }, '  '])).toBe('live')
})

test('#248 the editor copy of the scanner agrees with the server copy on every input', async () => {
  const server = await mod()
  const ui = await editor()
  expect(ui.MAX_TITLE_PHRASES).toBe(server.MAX_TITLE_PHRASES)
  expect(ui.MAX_TITLE_PHRASE_LENGTH).toBe(server.MAX_TITLE_PHRASE_LENGTH)
  const fixed: unknown[] = [
    '', 'live, remix\nkaraoke', '"10,000 Days", live', 'a\rb', 'ＬＩＶＥ, live', 'x'.repeat(150), '🎵'.repeat(120),
    Array.from({ length: 60 }, (_, i) => 'p' + i).join('\n'), 'Μαΐου, ' + 'Μαΐου'.toUpperCase(), 'İstanbul, istanbul',
    ['a, b', 7, null, 'c'], 42, null, { a: 1 }, '"open, quote', 'ライブ，リミックス、カラオケ', 'مباشر، ريمكس'
  ]
  // Random text from the characters that matter: separators, quotes, spaces, cased and uncased letters.
  const alphabet = [',', '\n', '\r', '"', ' ', '\u3000', '，', '、', '،', 'a', 'B', 'ß', 'ς', 'Σ', 'İ', 'ΐ', 'é', 'e\u0301', 'ｌ', 'ラ', '🎵', 'x']
  let seed = 248
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
  const random = Array.from({ length: 400 }, () => Array.from({ length: rand(400) }, () => alphabet[rand(alphabet.length)]).join(''))
  for (const input of [...fixed, ...random]) {
    expect(ui.scanTitlePhrases(input)).toEqual(server.scanTitlePhrases(input))
    expect(ui.formatTitlePhrases(server.parseTitlePhrases(input))).toBe(server.formatTitlePhrases(server.parseTitlePhrases(input)))
  }
})
