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

// ---- the server side: each list element is one phrase -------------------------------------------------------------

test('#248 the server keeps each list element as one phrase: commas, quotes and a lone comma are never split', async () => {
  const { normalizeTitlePhrases: norm, titlePassesFilters: pass } = await mod()
  expect(norm(['10,000 Days', 'live'])).toEqual(['10,000 Days', 'live'])
  expect(norm(['"Live"', 'a"b,c"d'])).toEqual(['"Live"', 'a"b,c"d'])            // quotes are part of a stored phrase
  expect(norm([','])).toEqual([','])                                         // kept, and matches titles with a comma
  expect(norm(['live, remix\nkaraoke'])).toEqual(['live, remix karaoke'])     // a line break inside is just a space
  expect(norm('live, remix')).toEqual(['live, remix'])                       // a lone string is a one-element list
  const f = { titleInclude: norm(['10,000 Days']) }
  expect(pass('10,000 Days', f)).toBe(true)
  expect(pass('Track 10', f)).toBe(false)
  expect(pass('Hello, World', { titleExclude: norm([',']) })).toBe(false)
  expect(pass('Hello World', { titleExclude: norm([',']) })).toBe(true)
})

test('#248 the server cleans each phrase: control characters, spaces, empties and repeats', async () => {
  const { normalizeTitlePhrases: norm } = await mod()
  expect(norm(['  live   at\twembley ', 'a\u0000b', '\u0007', ' ', '', 'x\u0085y'])).toEqual(['live at wembley', 'a b', 'x y'])
  expect(norm(['Live', 'LIVE', 'ｌｉｖｅ', 'Remix'])).toEqual(['Live', 'Remix'])   // the spelling typed first is kept
})

test('#248 the server takes strings only: other values give an empty list or are skipped', async () => {
  const { normalizeTitlePhrases: norm } = await mod()
  for (const bad of [undefined, null, 42, true, {}, { 0: 'live' }]) expect(norm(bad)).toEqual([])
  expect(norm(['live', 42, null, { a: 1 }, ['nested'], 'remix'])).toEqual(['live', 'remix'])
})

test('#248 the server caps a list at 50 phrases and a phrase at 100 characters, even for huge input', async () => {
  const { normalizeTitlePhrases: norm, MAX_TITLE_PHRASES, MAX_TITLE_PHRASE_LENGTH } = await mod()
  expect(MAX_TITLE_PHRASES).toBe(50)
  expect(MAX_TITLE_PHRASE_LENGTH).toBe(100)
  const many = Array.from({ length: 80 }, (_, i) => 'phrase' + i)
  expect(norm(many)).toEqual(many.slice(0, 50))
  expect(norm(['x'.repeat(500)])).toEqual(['x'.repeat(100)])
  expect(norm(['🎵'.repeat(150)])).toEqual(['🎵'.repeat(100)])                 // counted in characters, never split
  expect(norm(['a,'.repeat(2000000)])).toEqual([('a,'.repeat(50))])          // one element, cut, no spread anywhere
  expect(norm(Array.from({ length: 1000000 }, (_, i) => 'p' + i)).length).toBe(50)
})

test('#248 cleaning a filters object removes empty lists and leaves absent fields absent', async () => {
  const { normalizeTitleFilterFields: norm } = await mod()
  const base = { includeAlbums: true, minReleaseDate: null }
  expect(norm({ ...base })).toEqual(base)
  expect('titleInclude' in norm({ ...base })).toBe(false)
  expect(norm({ ...base, titleInclude: [], titleExclude: [''] } as any)).toEqual(base)
  expect(norm({ ...base, titleInclude: ['10,000 Days'] } as any)).toEqual({ ...base, titleInclude: ['10,000 Days'] })
  expect(norm({ ...base, titleExclude: [7, ' xmas '] } as any)).toEqual({ ...base, titleExclude: ['xmas'] })
})

// ---- the editor side: box text to a phrase list and back --------------------------------------------------------

const editor = () => import(TREE + '/src/utils/titlePhrases.ts')

test('#248 box text is split on commas and new lines, trimmed, with empties dropped', async () => {
  const { scanTitlePhrases } = await editor()
  const parse = (t: unknown) => scanTitlePhrases(t).phrases
  expect(parse('live, remix\nkaraoke\r\n, ,\n instrumental ')).toEqual(['live', 'remix', 'karaoke', 'instrumental'])
  expect(parse('live\rremix\r\rkaraoke')).toEqual(['live', 'remix', 'karaoke'])  // a carriage return on its own too
  expect(parse('ライブ，リミックス、カラオケ')).toEqual(['ライブ', 'リミックス', 'カラオケ'])   // full-width and ideographic commas
  expect(parse('مباشر، ريمكس')).toEqual(['مباشر', 'ريمكس'])                         // Arabic comma
  expect(parse('  live   at   wembley ')).toEqual(['live at wembley'])
  expect(parse('Live, LIVE, ｌｉｖｅ, Remix')).toEqual(['Live', 'Remix'])
  expect(parse('')).toEqual([])
  expect(parse(' , \n ')).toEqual([])
  for (const bad of [undefined, null, 42, {}]) expect(parse(bad)).toEqual([])
})

test('#248 a phrase in double quotes keeps its commas and line breaks', async () => {
  const { scanTitlePhrases } = await editor()
  const { titlePassesFilters: pass } = await mod()
  const parse = (t: string) => scanTitlePhrases(t).phrases
  expect(parse('"10,000 Days", live')).toEqual(['10,000 Days', 'live'])
  expect(parse(' " Hello,\nGoodbye " ')).toEqual(['Hello, Goodbye'])
  expect(parse('"unclosed, still one')).toEqual(['unclosed, still one'])   // an unclosed quote runs to the end
  expect(parse('a"b,c"d, e')).toEqual(['ab,cd', 'e'])                     // typed quotes are never part of a phrase
  expect(parse('""')).toEqual([])
  expect(parse('","')).toEqual([','])
  const f = { titleExclude: parse('"10,000 Days"') }
  expect(pass('10,000 Days', f)).toBe(false)
  expect(pass('Track 10', f)).toBe(true)                                  // without quotes "10" alone would exclude this
})

test('#248 a huge paste is read without building a list of every piece, and stops once the cap is passed', async () => {
  const { scanTitlePhrases: scan } = await editor()
  expect(scan('a,'.repeat(150000)).phrases).toEqual(['a'])
  expect(scan('a,'.repeat(150000) + 'live').phrases).toEqual(['a', 'live'])
  expect(scan('a,'.repeat(2000000)).phrases).toEqual(['a'])                // past the engine's argument limit for a spread
  const s = scan(Array.from({ length: 200000 }, (_, i) => 'p' + i).join(','))
  expect(s.phrases.length).toBe(50)
  expect(s.tooMany).toBe(true)
  expect(s.phrases[49]).toBe('p49')
})

test('#248 the scan says when a phrase was cut or a phrase past the cap was left out', async () => {
  const { scanTitlePhrases: scan } = await editor()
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

test('#248 a long phrase that would be cut down to repeat an earlier one is still reported as too long', async () => {
  const { scanTitlePhrases: scan } = await editor()
  const p = 'a'.repeat(100)
  expect(scan(p + ',' + p + '\u0301')).toEqual({ phrases: [p], tooMany: false, tooLong: true })
  expect(scan(p + ',' + p + 'b').tooLong).toBe(true)
  expect(scan(p + ',' + p).tooLong).toBe(false)                           // a plain repeat is not a cut
})

test('#248 a stored list shows back as box text that reads back to the same list', async () => {
  const { formatTitlePhrases: format, scanTitlePhrases: scan } = await editor()
  const list = ['live', '10,000 Days', 'ライブ、ベスト', 'Remix']
  expect(format(list)).toBe('live, "10,000 Days", "ライブ、ベスト", Remix')
  expect(scan(format(list)).phrases).toEqual(list)
  // A hand-edited state file: a non-list or non-strings show as nothing, never throw.
  for (const bad of ['live', 42, null, undefined, { 0: 'live' }]) expect(format(bad)).toBe('')
  expect(format([42, 'live', null, { a: 1 }, '  '])).toBe('live')
})

// ---- the two sides agree ----------------------------------------------------------------------------------------

test('#248 the editor and the server agree: same limits and comparison form, and the server keeps what the editor sends', async () => {
  const server = await mod()
  const ui = await editor()
  expect(ui.MAX_TITLE_PHRASES).toBe(server.MAX_TITLE_PHRASES)
  expect(ui.MAX_TITLE_PHRASE_LENGTH).toBe(server.MAX_TITLE_PHRASE_LENGTH)
  const fixed: string[] = [
    '', 'live, remix\nkaraoke', '"10,000 Days", live', 'a\rb', 'ＬＩＶＥ, live', 'x'.repeat(150), '🎵'.repeat(120),
    Array.from({ length: 60 }, (_, i) => 'p' + i).join('\n'), 'Μαΐου, ' + 'Μαΐου'.toUpperCase(), 'İstanbul, istanbul',
    '"open, quote', 'ライブ，リミックス、カラオケ', 'مباشر، ريمكس', 'a\u0000b, c\u0007', '","', 'a'.repeat(100) + ',' + 'a'.repeat(100) + '\u0301'
  ]
  // Random text from the characters that matter: separators, quotes, spaces, controls, cased and uncased letters.
  const alphabet = [',', '\n', '\r', '"', ' ', '\t', '\u0000', '\u0085', '\u3000', '，', '、', '،', 'a', 'B', 'ß', 'ς', 'Σ', 'İ', 'ΐ', 'é', 'e\u0301', 'ｌ', 'ラ', '🎵', 'x']
  let seed = 248
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
  const random = Array.from({ length: 400 }, () => Array.from({ length: rand(400) }, () => alphabet[rand(alphabet.length)]).join(''))
  for (const text of [...fixed, ...random]) {
    for (const piece of text.split(/[,\n]/)) expect(ui.matchKey(piece)).toBe(server.matchKey(piece))
    const scan = ui.scanTitlePhrases(text)
    // What the editor would send (it refuses over-limit input) is stored exactly as sent.
    if (!scan.tooMany && !scan.tooLong) expect(server.normalizeTitlePhrases(scan.phrases)).toEqual(scan.phrases)
    // A stored list opens as box text that reads back to the same list.
    const stored = server.normalizeTitlePhrases(scan.phrases)
    if (stored.every(p => !p.includes('"'))) expect(ui.scanTitlePhrases(ui.formatTitlePhrases(stored)).phrases).toEqual(stored)
  }
})
