export function unreadUpdates(updates, read) {
  const seen = new Set(read || [])
  return updates.filter(u => !seen.has(u.id))
}

export function updateDate(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })
}
