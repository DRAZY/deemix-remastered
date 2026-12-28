// Album title include/exclude phrases for artist sync (#248).
//
// Each list holds phrases matched as case-insensitive substrings of the album title. An album passes when there are
// no include phrases or at least one matches, and no exclude phrase matches: an exclusion always wins. Both lists
// empty (or absent, as on every entry saved before this existed) changes nothing.
//
// Phrases are stored as the user typed them (trimmed), so the editor shows them back unchanged. The comparison form
// is worked out at match time, on both the phrase and the title, by matchKey().

export const MAX_TITLE_PHRASES = 50
export const MAX_TITLE_PHRASE_LENGTH = 100 // characters (code points), not UTF-16 units

export interface TitleFilterFields {
  titleInclude?: string[]
  titleExclude?: string[]
}

// Commas (plain, full-width, Arabic and ideographic) and line breaks separate phrases.
const SEPARATORS = /[,\uFF0C\u060C\u3001\r\n]+/

// The form both sides are compared in. NFKC first, so full-width letters, ligatures and decomposed accents meet
// their plain composed forms. Lowercasing is locale-independent (toLowerCase, not toLocaleLowerCase) so a sync
// filters the same way whatever language the computer runs in, and it covers Cyrillic, Greek, Armenian and the other
// cased scripts; scripts without case pass through untouched. Final sigma and sharp s are folded the way a full
// case fold does, the dot that lowercasing a dotted capital I leaves behind is dropped, and runs of whitespace count
// as one space.
export function matchKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/i\u0307/g, 'i')
    .replace(/ς/g, 'σ')
    .replace(/ß/g, 'ss')
    .replace(/\s+/g, ' ')
    .trim()
}

// Turns what the user entered (one string with separators, or a list) into a clean phrase list: strings only,
// split on the separators, trimmed, empties and repeats (by comparison form) dropped, each phrase cut to
// MAX_TITLE_PHRASE_LENGTH characters and the list to MAX_TITLE_PHRASES. Anything that is not a string or a list of
// strings gives an empty list.
export function parseTitlePhrases(input: unknown): string[] {
  const pieces: string[] = []
  if (typeof input === 'string') pieces.push(...input.split(SEPARATORS))
  else if (Array.isArray(input)) {
    for (const item of input) if (typeof item === 'string') pieces.push(...item.split(SEPARATORS))
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const piece of pieces) {
    let phrase = piece.replace(/\s+/g, ' ').trim()
    if (!phrase) continue
    const chars = Array.from(phrase)
    if (chars.length > MAX_TITLE_PHRASE_LENGTH) phrase = chars.slice(0, MAX_TITLE_PHRASE_LENGTH).join('').trim()
    const key = matchKey(phrase)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(phrase)
    if (out.length >= MAX_TITLE_PHRASES) break
  }
  return out
}

// Cleans the title phrase fields of a filters object in place. A field that ends up empty is removed rather than
// stored as [], so an entry whose lists are empty saves exactly as it did before these fields existed. Fields that
// are not present are left alone (an update that does not mention them keeps the stored lists).
export function normalizeTitleFilterFields<T extends TitleFilterFields>(filters: T): T {
  for (const field of ['titleInclude', 'titleExclude'] as const) {
    if (!(field in filters)) continue
    const phrases = parseTitlePhrases((filters as any)[field])
    if (phrases.length > 0) filters[field] = phrases
    else delete filters[field]
  }
  return filters
}

// Read-side guard: a hand-edited or older state file may hold anything in these fields. Only strings count.
function keysOf(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const keys: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const key = matchKey(item)
    if (key) keys.push(key)
  }
  return keys
}

export function titlePassesFilters(title: string | null | undefined, filters: TitleFilterFields | null | undefined): boolean {
  if (!filters) return true
  const include = keysOf(filters.titleInclude)
  const exclude = keysOf(filters.titleExclude)
  if (include.length === 0 && exclude.length === 0) return true
  const subject = matchKey(typeof title === 'string' ? title : '')
  if (exclude.some(k => subject.includes(k))) return false
  return include.length === 0 || include.some(k => subject.includes(k))
}
