// The Sync page editor's copy of the album title phrase scanner for artist sync (#248). The server's own copy, which
// decides what is stored and matched, is electron/services/artistTitleFilters.ts; the renderer and main TypeScript
// projects cannot import from each other. tests/artistTitleFilters.test.ts runs both on the same inputs and fails if
// they ever disagree, so change them together.

export const MAX_TITLE_PHRASES = 50
export const MAX_TITLE_PHRASE_LENGTH = 100 // characters (code points), not UTF-16 units

// Commas (plain, full-width, Arabic and ideographic) and line breaks separate phrases; plain double quotes keep a
// phrase together, with no escaping.
const SEPARATOR_CHARS = new Set([',', '\uFF0C', '\u060C', '\u3001', '\r', '\n'])
const QUOTE = '"'
const WHITESPACE = /\s/

function matchKey(text: string): string {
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
  tooMany: boolean
  tooLong: boolean
}

export function scanTitlePhrases(input: unknown): TitlePhraseScan {
  const result: TitlePhraseScan = { phrases: [], tooMany: false, tooLong: false }
  const items: unknown[] = typeof input === 'string' ? [input] : Array.isArray(input) ? input : []
  const seen = new Set<string>()
  let chars: string[] = []
  let cut = false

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
    for (const ch of item) {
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

// A stored list as editor text. A hand-edited state file may hold a non-list or non-strings; those show as nothing.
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
