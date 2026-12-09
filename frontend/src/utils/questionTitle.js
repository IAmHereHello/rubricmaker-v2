// Vraagtitel ("1a", "3c"): set per vraag in the editor. Vragen without a title take the
// first word of the omschrijving when it looks like a vraagnummer (has a digit, at most
// 6 characters, e.g. "1a", "3c." or "12"), otherwise "V1", "V2" ... by position.
// Computed when shown, never stored.

export function derivedTitle(description) {
  const text = String(description || '')
  if (!text || /^\s/.test(text)) return ''
  const word = text.split(/\s+/)[0].replace(/[.:)]+$/, '')
  return word && word.length <= 6 && /\d/.test(word) ? word : ''
}

// idx: position of the vraag within its versie (0-based)
export function questionTitle(q, idx) {
  const own = String(q?.title || '').trim()
  if (own) return own
  return derivedTitle(q?.description) || `V${(idx ?? 0) + 1}`
}

// "Vraag 1a" (or "Vraag 3" when the vraag has no title)
export function questionLabel(q, idx) {
  const t = questionTitle(q, idx)
  return /^V\d+$/.test(t) && !String(q?.title || '').trim() ? `Vraag ${(idx ?? 0) + 1}` : `Vraag ${t}`
}

// Titles used more than once among these vragen (one versie): ["1a"]
export function duplicateTitles(questions) {
  const seen = new Map()
  ;(questions || []).forEach((q, i) => {
    const t = questionTitle(q, i).toLowerCase()
    seen.set(t, (seen.get(t) || 0) + 1)
  })
  return [...seen].filter(([, n]) => n > 1).map(([t]) => t)
}
