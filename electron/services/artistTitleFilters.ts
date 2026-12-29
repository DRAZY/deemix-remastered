// Album title include/exclude phrases for artist sync (#248).
//
// Each list holds phrases matched as case-insensitive substrings of the album title. An album passes when there are
// no include phrases or at least one matches, and no exclude phrase matches: an exclusion always wins. Both lists
// empty (or absent, as on every entry saved before this existed) changes nothing.
//
// Phrases are stored as the user typed them (trimmed), so the editor shows them back unchanged. The comparison form
// is worked out at match time, on both the phrase and the title, by matchKey().
//
// The Sync page's editor checks what it sends with a copy of the scanner in src/utils/titlePhrases.ts (the renderer
// and main TypeScript projects cannot import from each other). tests/artistTitleFilters.test.ts runs both on the same
// inputs and fails if they ever disagree.

export const MAX_TITLE_PHRASES = 50
export const MAX_TITLE_PHRASE_LENGTH = 100 // characters (code points), not UTF-16 units

export interface TitleFilterFields {
  titleInclude?: string[]
  titleExclude?: string[]
}

// Commas (plain, full-width, Arabic and ideographic) and line breaks, CR on its own included, separate phrases.
// Text inside plain double quotes is one phrase whatever it holds, so "10,000 Days" keeps its comma. There is no
// escaping: a double quote only ever opens or closes a quoted part and is never part of a phrase.
const SEPARATOR_CHARS = new Set([',', '\uFF0C', '\u060C', '\u3001', '\r', '\n'])
const QUOTE = '"'
const WHITESPACE = /\s/

// The form both sides are compared in. NFKC first, so full-width letters, ligatures and decomposed accents meet
// their plain composed forms. Lowercasing is locale-independent (toLowerCase, not toLocaleLowerCase) so a sync
// filters the same way whatever language the computer runs in, and it covers Cyrillic, Greek, Armenian and the other
// cased scripts; scripts without case pass through untouched. Final sigma and sharp s are folded the way a full
// case fold does, and the dot that lowercasing a dotted capital I leaves behind is dropped. Lowercasing can leave a
// letter decomposed (a Greek capital with dialytika and tonos lowercases to three code points), so NFKC runs again
// after it. Runs of whitespace count as one space.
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

export interface TitlePhraseScan {
  phrases: string[]
  tooMany: boolean // a phrase beyond MAX_TITLE_PHRASES was found and left out
  tooLong: boolean // at least one kept phrase was cut to MAX_TITLE_PHRASE_LENGTH
}

// Reads what the user entered (one string, or a list of strings) one character at a time: never builds a list of
// every piece, and stops as soon as a phrase past the cap turns up, so a huge paste costs no more than reading it.
// Non-strings are skipped. Each phrase is trimmed with inner whitespace collapsed; empties and repeats (by comparison
// form) are dropped. The result says whether anything was cut, so the editor can refuse instead of saving less than
// the user typed; the server keeps the clamped result as a backstop.
export function scanTitlePhrases(input: unknown): TitlePhraseScan {
  const result: TitlePhraseScan = { phrases: [], tooMany: false, tooLong: false }
  const items: unknown[] = typeof input === 'string' ? [input] : Array.isArray(input) ? input : []
  const seen = new Set<string>()
  let chars: string[] = []
  let cut = false

  // Ends the phrase being read. Returns true when reading should stop.
  const finish = (): boolean => {
    while (chars.length > 0 && chars[chars.length - 1] === ' ') chars.pop()
    const phrase = chars.join('')
    const wasCut = cut
    chars = []
    cut = false
    if (!phrase) return false
    const key = matchKey(phrase)
    if (!key || seen.has(key)) return false
    if (result.phrases.length >= MAX_TITLE_PHRASES) { result.tooMany = true; return true }
    seen.add(key)
    result.phrases.push(phrase)
    if (wasCut) result.tooLong = true
    return false
  }

  for (const item of items) {
    if (typeof item !== 'string') continue
    let quoted = false
    let stop = false
    for (const ch of item) { // iterates code points, so a cut never splits a character
      if (ch === QUOTE) { quoted = !quoted; continue }
      if (!quoted && SEPARATOR_CHARS.has(ch)) {
        if (finish()) { stop = true; break }
        continue
      }
      if (chars.length >= MAX_TITLE_PHRASE_LENGTH) { if (!WHITESPACE.test(ch)) cut = true; continue }
      if (WHITESPACE.test(ch)) {
        if (chars.length > 0 && chars[chars.length - 1] !== ' ') chars.push(' ')
        continue
      }
      chars.push(ch)
    }
    if (stop || finish()) break
  }
  return result
}

// The clean phrase list the engine stores: at most MAX_TITLE_PHRASES phrases of at most MAX_TITLE_PHRASE_LENGTH
// characters. Anything that is not a string or a list of strings gives an empty list.
export function parseTitlePhrases(input: unknown): string[] {
  return scanTitlePhrases(input).phrases
}

// Shows a stored list back in the editor: phrases joined with ", ", a phrase holding a separator put in double quotes
// so it reads back as one. A hand-edited state file may hold a non-list or non-strings here; those show as nothing.
export function formatTitlePhrases(list: unknown): string {
  if (!Array.isArray(list)) return ''
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const phrase = item.split(QUOTE).join('').trim()
    if (!phrase) continue
    let hasSeparator = false
    for (const ch of phrase) if (SEPARATOR_CHARS.has(ch)) { hasSeparator = true; break }
    out.push(hasSeparator ? QUOTE + phrase + QUOTE : phrase)
  }
  return out.join(', ')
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
