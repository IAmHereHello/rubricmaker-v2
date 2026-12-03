// Versies (A, B, C ...) of one toets. See backend/versions.py.
// Every versie has the same opgaven; per versie an opgave has its own omschrijving,
// modelantwoord, max. punten and leerdoel + drempel (q.versions[v]). Versie A is the
// question itself. A student's versie per nakijkronde: session.student_versions (no entry = A).

export const BASE = 'A'
export const VERSION_FIELDS = ['description', 'answer', 'max_score', 'learning_goal', 'learning_goal_threshold']

export function testVersions(test) {
  const vs = (test?.versions || []).filter(Boolean)
  return vs.includes(BASE) ? vs : [BASE, ...vs]
}

export const hasVersions = (test) => testVersions(test).length > 1

// The question as it is in versie v.
export function vq(q, v) {
  if (!q || !v || v === BASE) return q
  const data = q.versions?.[v]
  if (!data) return q
  const out = { ...q }
  for (const f of VERSION_FIELDS) if (f in data) out[f] = data[f]
  return out
}

export const questionsFor = (questions, v) => (questions || []).map(q => vq(q, v))

export function versionOf(session, studentId) {
  return session?.student_versions?.[studentId] || session?.student_versions?.[String(studentId)] || BASE
}

// Total max. punten per route for each versie: {A: {oranje: 20, ...}, B: {...}}
export function totalsPerRoute(test, routes = ['oranje', 'geel', 'blauw']) {
  const out = {}
  for (const v of testVersions(test)) {
    out[v] = {}
    for (const r of routes) {
      out[v][r] = (test?.questions || []).filter(q => (q.routes || []).includes(r))
        .reduce((n, q) => n + (Number(vq(q, v).max_score) || 0), 0)
    }
  }
  return out
}

// Routes whose total differs between versies: [{route, totals: {A: 20, B: 21}}]
export function differingTotals(test, routes = ['oranje', 'geel', 'blauw']) {
  if (!hasVersions(test)) return []
  const t = totalsPerRoute(test, routes)
  const vs = testVersions(test)
  return routes
    .filter(r => (test.questions || []).some(q => (q.routes || []).includes(r)))
    .filter(r => new Set(vs.map(v => t[v][r])).size > 1)
    .map(r => ({ route: r, totals: Object.fromEntries(vs.map(v => [v, t[v][r]])) }))
}

// "Om en om verdelen": A, B, A, B over the given students (already in name order).
export function alternate(students, versions) {
  const vs = versions?.length ? versions : [BASE]
  return Object.fromEntries(students.map((s, i) => [s.id, vs[i % vs.length]]))
}
