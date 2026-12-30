// #243: Spotify matching compares titles and artists in every script, not only ASCII.
import { expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const SERVICES = '../electron/services'
const converter = async () => (await import(`${SERVICES}/spotifyConverter`)).spotifyConverter as any
const sim = async (a: string, b: string) => (await converter()).calculateSimilarity(a, b)

const spotify = (name: string, artist: string, seconds: number) =>
  ({ id: 's', name, artists: [{ id: 'a', name: artist }], album: { name: 'X', images: [] }, duration_ms: seconds * 1000, external_ids: {} })
const deezer = (id: number, title: string, artist: string, seconds: number) =>
  ({ id, title, duration: seconds, artist: { id: 1, name: artist }, album: { id: 1, title: 'X', cover: '' } })

test('a Cyrillic title is matched to the same song, not to another song by the artist', async () => {
  const c = await converter()
  const own = c.deezerRequest
  c.deezerRequest = async () => ({ data: [deezer(1, 'Группа крови', 'Кино', 287), deezer(2, 'Звезда по имени Солнце', 'Кино', 225)] })
  try {
    const hit = await c.matchBySearch(spotify('Звезда по имени Солнце', 'Кино', 225))
    expect(hit.track.id).toBe(2)
  } finally { c.deezerRequest = own }
})

test('different titles in Cyrillic, Japanese, Greek and Arabic do not score as equal', async () => {
  expect(await sim('Группа крови', 'Звезда по имени Солнце')).toBeLessThan(50)
  expect(await sim('夜に駆ける', '群青')).toBeLessThan(50)
  expect(await sim('Σ\'αγαπώ', 'Καλημέρα')).toBeLessThan(50)
  expect(await sim('حبيبي', 'يا ليل')).toBeLessThan(50)
})

test('the same non-Latin title scores 100, ignoring case and punctuation', async () => {
  expect(await sim('Звезда по имени Солнце!', 'звезда по имени солнце')).toBe(100)
  expect(await sim('夜に駆ける', '「夜に駆ける」')).toBe(100)
  expect(await sim('ГРУППА КРОВИ', 'Группа крови')).toBe(100)
  expect(await sim('Звезда по имени Солнце (Live)', 'Звезда по имени Солнце')).toBe(0) // one side has a Latin part: 2.6.11's 0
  expect(await sim('보고 싶다', '보고싶다')).toBe(100) // spacing ignored
  expect(await sim('ｶﾞﾗｽ', 'ガラス')).toBe(100) // width ignored, voicing kept
  expect(await sim('ｶﾞﾗｽ', 'カラス')).toBeLessThan(100)
  expect(await sim('カ\u3099ラス', 'カラス')).toBeLessThan(100) // a decomposed voicing mark counts too
  expect(await sim('ア\u3099ー', 'アー')).toBeLessThan(100) // a mark with no precomposed form is kept as well
  expect(await sim('حَبِيبِي', 'حبيبي')).toBe(100)
  expect(await sim('שָׁלוֹם', 'שלום')).toBe(100)
  expect(await sim('أحبك', 'احبك')).toBe(100) // hamza on the first alif
  expect(await sim('ا\u0654حبك', 'احبك')).toBe(100) // the same, decomposed
  expect(await sim('إنت عمري', 'انت عمري')).toBe(100) // hamza below, on the first alif of a word
  expect(await sim('حبيـبي', 'حبيبي')).toBe(100) // tatweel
  expect(await sim('سأل', 'سال')).toBeLessThan(100) // a hamza inside a word still counts
  expect(await sim('爱你', '愛你')).toBeLessThan(100) // known limit: no simplified/traditional table
  expect(await sim('ガラス', 'カラス')).toBeLessThan(100) // glass vs crow: the voicing mark counts
})

test('a non-Latin artist is compared too', async () => {
  expect(await sim('Кино', 'Кино')).toBe(100)
  expect(await sim('Кино', 'Аквариум')).toBe(0)
})

test('a title of only punctuation or emoji never matches a different one', async () => {
  expect(await sim('!!!', '???')).toBe(0)
  expect(await sim('🔥', '💧')).toBe(0)
  expect(await sim('', '')).toBe(0)
  expect(await sim('🔥', '🔥')).toBe(100)
})

// Guards: Latin behaviour is unchanged.
test('Latin: accents are still removed and punctuation still ignored', async () => {
  expect(await sim('Café del Mar', 'Cafe Del Mar')).toBe(100)
  expect(await sim('Beyoncé', 'Beyonce')).toBe(100)
  expect(await sim("Don't Stop Me Now", 'Dont Stop Me Now')).toBe(100)
  expect(await sim('Hello!', 'hello')).toBe(100)
  expect(await sim('Señorita', 'Senorita')).toBe(100)
})

test('Latin: containment and word-overlap scores are the same as before', async () => {
  expect(await sim('Hello', 'Hello - Remastered 2011')).toBe(Math.round((5 / 21) * 90))
  expect(await sim('Bohemian Rhapsody', 'Bohemian Rhapsody (Live)')).toBe(Math.round((17 / 22) * 90))
  expect(await sim('Yellow Submarine', 'Yellow Brick Road')).toBe(Math.round((1 / 4) * 80))
  expect(await sim('Hello', 'Goodbye')).toBe(0)
  expect(await sim('under_score', 'underscore')).toBe(0)
})

test('Latin: the best match is still the right song', async () => {
  const c = await converter()
  const own = c.deezerRequest
  c.deezerRequest = async () => ({ data: [deezer(1, 'Someone Like You', 'Adele', 285), deezer(2, 'Hello', 'Adele', 295)] })
  try {
    const hit = await c.matchBySearch(spotify('Hello', 'Adele', 295))
    expect(hit.track.id).toBe(2)
    expect(hit.confidence).toBe(100)
  } finally { c.deezerRequest = own }
})

// Wherever 2.6.11's normalization leaves both names non-empty
// (Latin, or mixed with a Latin part), the pick and its confidence are exactly 2.6.11's.
const U = '宇多田ヒカル'
const SAME_AS_2611: [string, [string, number][], [number, number] | null][] = [
  [`Hello (feat. ${U})`, [[`Stay (feat. ${U})`, 200], ['Hello', 200]], [2, 77]],
  [`Hello feat. ${U}`, [[`Stay feat. ${U}`, 200], ['Hello', 200]], [2, 77]],
  [`Hello (feat. ${U}) (Live)`, [[`Stay (feat. ${U}) (Live)`, 200], ['Hello (Live)', 200]], [2, 82]],
  [`Hello (feat. ${U}) - Radio Edit`, [[`Stay (feat. ${U}) - Radio Edit`, 200], ['Hello - Radio Edit', 200]], [2, 86]],
  ['You', [['Young (feat. Ann Smith)', 200]], null],
  ['You', [['You (Radio Edit)', 200]], [1, 61]],
  ['Hello (feat. Ann Smith)', [['Hello (feat. Bob Jones)', 230]], null],
  ['Hello (feat. Ann Smith)', [['Hello ft. Ann Smith', 200]], [1, 79]],
  ['Hello (feat. Ann)', [['Hello (feat. Bob)', 200], ['Hello (feat. Ann)', 200]], [2, 100]],
  ['Mø', [['MO', 200]], [1, 77]],
  // A version suffix in ASCII on one side keeps 2.6.11's result
  ['Звезда по имени Солнце (Live)', [['Звезда по имени Солнце (Live 1990)', 200], ['Звезда по имени Солнце', 230]], [1, 74]],
  ['Звезда по имени Солнце (Live)', [['Звезда по имени Солнце', 230]], null],
  ['夜に駆ける', [['夜に駆ける (Instrumental)', 200]], null],
  ['보고 싶다', [['보고 싶다 (Live)', 230], ['보고싶다', 200]], [2, 100]],
  // Width and Arabic/Hebrew vowel marks fold, so the studio spelling wins
  ['ガラス', [['ガラス (Live)', 230], ['ｶﾞﾗｽ', 200]], [2, 100]],
  ['حَبِيبِي', [['حبيبي (Live)', 230], ['حبيبي', 200]], [2, 100]],
  ['שָׁלוֹם', [['שלום (Live)', 230], ['שלום', 200]], [2, 100]],
  // A hamza on a word's first alif and tatweel fold, so the studio spelling wins
  ['أحبك', [['احبك (Live)', 230], ['احبك', 200]], [2, 100]],
  ['إنت عمري', [['انت عمري (Live)', 230], ['انت عمري', 200]], [2, 100]],
  ['حبيبي', [['حبيبي (Live)', 230], ['حبيـبي', 200]], [2, 100]],
]

for (const [name, cands, want] of SAME_AS_2611) {
  test(`same as 2.6.11 on Deezer and Qobuz: "${name}" against ${cands.map(c => `"${c[0]}"`).join(', ')}`, async () => {
    const c = await converter()
    const own = [c.deezerRequest, c.qobuzSearchTracks]
    c.deezerRequest = async () => ({ data: cands.map(([t, s], i) => deezer(i + 1, t, 'Artist', s)) })
    c.qobuzSearchTracks = async () => cands.map(([t, s], i) => ({ id: i + 1, title: t, duration: s, performer: { name: 'Artist' }, album: { title: 'X', image: {}, artist: { name: 'Artist' } } }))
    try {
      for (const hit of [await c.matchBySearch(spotify(name, 'Artist', 200)), await c.matchQobuzBySearch(spotify(name, 'Artist', 200))]) {
        expect(hit ? [hit.track.id, hit.confidence] : null).toEqual(want)
      }
    } finally { [c.deezerRequest, c.qobuzSearchTracks] = own }
  })
}

test('a non-Latin title with a non-Latin artist is matched on Qobuz too', async () => {
  const c = await converter()
  const own = c.qobuzSearchTracks
  c.qobuzSearchTracks = async () => [
    { id: 1, title: 'Группа крови', duration: 287, performer: { name: 'Кино' }, album: { title: 'X', image: {}, artist: { name: 'Кино' } } },
    { id: 2, title: 'Звезда по имени Солнце', duration: 225, performer: { name: 'Кино' }, album: { title: 'X', image: {}, artist: { name: 'Кино' } } }]
  try {
    expect((await c.matchQobuzBySearch(spotify('Звезда по имени Солнце', 'Кино', 225))).track.id).toBe(2)
  } finally { c.qobuzSearchTracks = own }
})

// 2.6.11's scorer, copied verbatim, as the reference for the differential check below.
function score2611(str1: string, str2: string): number {
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim()
  const s1 = norm(str1), s2 = norm(str2)
  if (s1 === s2) return 100
  if (s1.includes(s2) || s2.includes(s1)) return Math.round((Math.min(s1.length, s2.length) / Math.max(s1.length, s2.length)) * 90)
  const words1 = new Set(s1.split(' ')), words2 = new Set(s2.split(' '))
  return Math.round(([...words1].filter(w => words2.has(w)).length / new Set([...words1, ...words2]).size) * 80)
}

test('differential: unless both names were empty under 2.6.11, the score is exactly 2.6.11\'s (2,000+ distinct pairs)', async () => {
  const parts = ['hello', 'Hello', 'stay', 'café', 'ø', ' ', ' ', '(feat. ', ')', ' - ', 'Live', '!', '_', '2', 'Кино', 'звезда', '宇多田', 'ガラス', '보고', '🔥', "'", 'ß', 'É']
  let seed = 243 // mulberry32: an even spread, so pairs do not repeat
  const rnd = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return (((t ^ (t >>> 14)) >>> 0) % n)
  }
  const make = () => Array.from({ length: 1 + rnd(5) }, () => parts[rnd(parts.length)]).join('')
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\s]/g, '').trim()
  const seen = new Set<string>()
  let oneSideEmpty = 0
  for (let i = 0; i < 20000 && seen.size < 3000; i++) {
    const a = make(), b = i % 9 === 0 ? a : make()
    if (!norm(a) && !norm(b)) continue // the only case the fix changes
    if (seen.has(a + '\u0000' + b)) continue
    seen.add(a + '\u0000' + b)
    if (!norm(a) || !norm(b)) oneSideEmpty++
    expect([a, b, await sim(a, b)]).toEqual([a, b, score2611(a, b)])
  }
  expect(seen.size).toBeGreaterThanOrEqual(2000)
  expect(oneSideEmpty).toBeGreaterThanOrEqual(200)
})
