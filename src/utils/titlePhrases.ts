// The Sync page editor's side of the album title phrases for artist sync (#248): turns the text typed into a box
// into a phrase list, and a stored list back into box text. Separator syntax lives only here; the server
// (electron/services/artistTitleFilters.ts) takes each list element as one phrase and never splits it. The renderer
// and main TypeScript projects cannot import from each other, so matchKey and the limits are copied;
// tests/artistTitleFilters.test.ts fails if the copies disagree or if the server would change what this sends.

export const MAX_TITLE_PHRASES = 50
export const MAX_TITLE_PHRASE_LENGTH = 100 // characters (code points), not UTF-16 units

// Commas (plain, full-width, Arabic and ideographic) and line breaks, CR on its own included, separate phrases.
// Text inside plain double quotes is one phrase whatever it holds, so "10,000 Days" keeps its comma. There is no
// escaping: a double quote typed in a box only ever opens or closes a quoted part.
const SEPARATOR_CHARS = new Set([',', '\uFF0C', '\u060C', '\u3001', '\r', '\n'])
const QUOTE = '"'
// Whitespace and control characters (C0, DEL and C1) both count as a space, as on the server.
const WHITESPACE = /\s/
const isBlank = (ch: string): boolean => { const c = ch.charCodeAt(0); return WHITESPACE.test(ch) || c <= 0x1f || (c >= 0x7f && c <= 0x9f) }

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
  tooLong: boolean // a phrase was longer than MAX_TITLE_PHRASE_LENGTH (even one that then turned out a repeat)
}

// Reads box text one character at a time: never builds a list of every piece, and stops as soon as a phrase past the
// cap turns up, so a huge paste costs no more than reading it. Each phrase is trimmed with inner whitespace collapsed;
// empties and repeats (by comparison form) are dropped. The result says whether anything was cut, so the editor can
// refuse instead of saving less than the user typed.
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
    // Recorded before the repeat check: a long phrase cut down to match an earlier one must still be refused, not
    // silently merged with it.
    if (wasCut) result.tooLong = true
    const key = matchKey(phrase)
    if (!key || seen.has(key)) return false
    if (result.phrases.length >= MAX_TITLE_PHRASES) { result.tooMany = true; return true }
    seen.add(key)
    result.phrases.push(phrase)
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
      if (isBlank(ch)) {
        if (chars.length > 0 && chars.length < MAX_TITLE_PHRASE_LENGTH && chars[chars.length - 1] !== ' ') chars.push(' ')
        continue
      }
      if (chars.length >= MAX_TITLE_PHRASE_LENGTH) { cut = true; continue }
      chars.push(ch)
    }
    if (stop || finish()) break
  }
  return result
}

// A stored list as box text: phrases joined with ", ", a phrase holding a separator put in double quotes so it reads
// back as one. A hand-edited state file may hold a non-list or non-strings here; those show as nothing. A stored
// phrase with a double quote in it (possible through a backup) cannot be written in box syntax; the editor sends a
// box only when its text was changed, so such a list is kept as stored unless the user edits that box.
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
