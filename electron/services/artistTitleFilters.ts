// Album title include/exclude phrases for artist sync (#248).
//
// Each list holds phrases matched as case-insensitive substrings of the album title. An album passes when there are
// no include phrases or at least one matches, and no exclude phrase matches: an exclusion always wins. Both lists
// empty (or absent, as on every entry saved before this existed) changes nothing.
//
// Phrases are stored as the user typed them (trimmed), so the editor shows them back unchanged. The comparison form
// is worked out at match time, on both the phrase and the title, by matchKey().
//
// Separator syntax (commas, line breaks, double quotes) belongs to the editor only: src/utils/titlePhrases.ts turns
// the text typed into a box into a phrase list. Here, every list element that arrives (from the editor, a backup
// restore, an add or bulk add, or an update) or is already stored is one phrase as it stands. It is cleaned but never
// split, so "10,000 Days" stays one phrase through a backup and back, and a phrase that is only "," is kept as a
// phrase matching titles with a comma in them.

export const MAX_TITLE_PHRASES = 50
export const MAX_TITLE_PHRASE_LENGTH = 100 // characters (code points), not UTF-16 units

export interface TitleFilterFields {
  titleInclude?: string[]
  titleExclude?: string[]
}

const WHITESPACE = /\s/
// Control characters (C0, DEL and C1). A code check, as the main process compiles with an older regex target.
const isControl = (ch: string): boolean => { const c = ch.charCodeAt(0); return c <= 0x1f || (c >= 0x7f && c <= 0x9f) }

// The form both sides are compared in. NFKC first, so full-width letters, ligatures and decomposed accents meet
// their plain composed forms. Lowercasing is locale-independent (toLowerCase, not toLocaleLowerCase) so a sync
// filters the same way whatever language the computer runs in, and it covers Cyrillic, Greek, Armenian and the other
// cased scripts; scripts without case pass through untouched. Final sigma and sharp s are folded the way a full
// case fold does, and the dot that lowercasing a dotted capital I leaves behind is dropped. Lowercasing can leave a
// letter decomposed (a Greek capital with dialytika and tonos lowercases to three code points), so NFKC runs again
// after it. Runs of whitespace count as one space. The editor's copy in src/utils/titlePhrases.ts must match.
export function matchKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/i\u0307/g, 'i')
    .replace(/ς/g, 'σ')
    .replace(/ß/g, 'ss')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
}

// One phrase, cleaned: control characters become spaces, whitespace runs collapse to one space, the ends are
// trimmed, and the result is cut to MAX_TITLE_PHRASE_LENGTH characters. Read one code point at a time and stopped at
// the cap, so a huge element costs no more than its first hundred characters.
function cleanPhrase(text: string): string {
  const chars: string[] = []
  for (const ch of text) {
    if (WHITESPACE.test(ch) || isControl(ch)) {
      if (chars.length > 0 && chars[chars.length - 1] !== ' ') chars.push(' ')
      continue
    }
    if (chars.length >= MAX_TITLE_PHRASE_LENGTH) break
    chars.push(ch)
  }
  while (chars.length > 0 && chars[chars.length - 1] === ' ') chars.pop()
  return chars.join('')
}

// The clean phrase list the engine stores. Each list element is one phrase (never split); a lone string counts as a
// one-element list. Non-strings and empties are dropped, repeats (by comparison form) are dropped, and the list stops
// at MAX_TITLE_PHRASES. These caps are a backstop: the editor refuses over-limit input before it is sent.
export function normalizeTitlePhrases(input: unknown): string[] {
  const items: unknown[] = typeof input === 'string' ? [input] : Array.isArray(input) ? input : []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (typeof item !== 'string') continue
    const phrase = cleanPhrase(item)
    if (!phrase) continue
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
    const phrases = normalizeTitlePhrases((filters as any)[field])
    if (phrases.length > 0) filters[field] = phrases
    else delete filters[field]
  }
  return filters
}

// Read-side guard: a hand-edited or older state file may hold anything in these fields. A non-list counts as empty
// and non-string members are skipped; the saved state is not rewritten.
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
