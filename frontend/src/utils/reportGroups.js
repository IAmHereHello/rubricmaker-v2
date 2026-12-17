// Rapporten page: toetsafnames grouped per klas.
// A class counts as having a leerjaar only if it still has students and a leerjaar is set;
// classes without one (or deleted classes with results left) go under "Geen leerjaar".
import { levelLabel } from './levels.js'

function byName(a, b) {
  return a.className.localeCompare(b.className, 'nl', { numeric: true, sensitivity: 'base' })
}

export function groupSessionsByClass(sessions, classLevels, classNames) {
  const existing = new Set(classNames || [])
  const map = new Map()
  for (const s of sessions || []) {
    const name = s.class_name || ''
    if (!map.has(name)) map.set(name, [])
    map.get(name).push(s)
  }
  const noLevel = []
  const withLevel = []
  for (const [className, list] of map) {
    const sorted = [...list].sort((a, b) => (new Date(b.created_at) - new Date(a.created_at)) || (b.id - a.id))
    const level = existing.has(className) ? (classLevels || {})[className] : null
    if (level && level.leerjaar) {
      withLevel.push({ className, sessions: sorted, leerjaar: level.leerjaar, label: levelLabel(level) })
    } else {
      noLevel.push({ className, sessions: sorted, leerjaar: null, label: null })
    }
  }
  withLevel.sort((a, b) => (a.leerjaar - b.leerjaar) || byName(a, b))
  noLevel.sort(byName)
  const years = [...new Set(withLevel.map(g => g.leerjaar))].sort((a, b) => a - b)
  return { years, noLevel, withLevel }
}
