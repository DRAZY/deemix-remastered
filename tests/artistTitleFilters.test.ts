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
