// Versies (A, B, C ...) of one toets. See backend/versions.py.
// A toets with versies works like a map: every versie has vragen of its own (q.version),
// with own routes, niveaulaag, domein, punten and leerdoel, and its own normering
// (test.version_grading[v]; A uses test.grading_method/grade_config).
// After normalizeTest: test.questions = versie A's vragen, test.allQuestions = all vragen.
// A student's versie per nakijkronde: session.student_versions (no entry = A).
// Vragen of different versies are matched by their number (position).

export const BASE = 'A'
export const LEVELS = ['reproductie', 'verbinding', 'reflectie']
export const LEVEL_GUIDE = { reproductie: 3, verbinding: 2, reflectie: 1 }   // 3:2:1
export const ROUTES = ['oranje', 'geel', 'blauw']

export const qVersion = (q) => q?.version || BASE

export function normalizeTest(t) {
  if (!t || !Array.isArray(t.questions)) return t
  const all = t.allQuestions || t.questions
  return { ...t, allQuestions: all, questions: all.filter(q => qVersion(q) === BASE) }
}

export function testVersions(test) {
  const vs = (test?.versions || []).filter(Boolean)
  return vs.includes(BASE) ? vs : [BASE, ...vs]
}

export const hasVersions = (test) => testVersions(test).length > 1

// The vragen of versie v from a list with the vragen of all versies.
export const questionsFor = (all, v) => (all || []).filter(q => qVersion(q) === (v || BASE))

// The vragen of versie v of a (normalized) test.
export const testQuestions = (test, v) => questionsFor(test?.allQuestions || test?.questions, v)

// The vraag with the same number as q in versie v (null when v has fewer vragen).
export function vq(all, q, v) {
  if (!q) return q
  const target = v || BASE
  if (qVersion(q) === target) return q
  const idx = questionsFor(all, qVersion(q)).findIndex(x => x.id === q.id)
  return idx < 0 ? null : (questionsFor(all, target)[idx] ?? null)
}

// Number of vragen of the longest versie (per vraag grading goes this far).
export function maxQuestionCount(test) {
  return Math.max(0, ...testVersions(test).map(v => testQuestions(test, v).length))
}

export function versionOf(session, studentId) {
  return session?.student_versions?.[studentId] || session?.student_versions?.[String(studentId)] || BASE
}

// The versies ticked when the nakijkronde started (all versies when not set).
export function sessionVersions(session, test) {
  const all = testVersions(test)
  const chosen = (session?.versions || []).filter(v => all.includes(v))
  return chosen.length ? chosen : all
}

// Whether the student's versie still has to be chosen before the first score.
export function needsVersionChoice(session, test, student, hasScores) {
  if (!hasVersions(test) || sessionVersions(session, test).length < 2) return false
  if (hasScores) return false
  const chosen = (session?.version_chosen || []).map(Number)
  return !chosen.includes(Number(student?.id))
}

// The normering of versie v: {grading_method, grade_config}
export function gradingOf(test, v) {
  if (v && v !== BASE) {
    const own = test?.version_grading?.[v]
    if (own) return { grading_method: own.grading_method, grade_config: own.grade_config }
  }
  return { grading_method: test?.grading_method, grade_config: test?.grade_config }
}

// The test as it is for versie v: its own vragen and normering (for code that knows one versie).
export function testForVersion(test, v) {
  if (!test) return test
  return { ...test, ...gradingOf(test, v), questions: testQuestions(test, v) }
}

// Total max. punten per route for each versie: {A: {oranje: 20, ...}, B: {...}}
export function totalsPerRoute(test, routes = ROUTES) {
  const out = {}
  for (const v of testVersions(test)) {
    out[v] = {}
    for (const r of routes) {
      out[v][r] = testQuestions(test, v).filter(q => (q.routes || []).includes(r))
        .reduce((n, q) => n + (Number(q.max_score) || 0), 0)
    }
  }
  return out
}

// Routes whose total differs between versies: [{route, totals: {A: 20, B: 21}}]
export function differingTotals(test, routes = ROUTES) {
  if (!hasVersions(test)) return []
  const t = totalsPerRoute(test, routes)
  const vs = testVersions(test)
  return routes
    .filter(r => (test.allQuestions || test.questions || []).some(q => (q.routes || []).includes(r)))
    .filter(r => new Set(vs.map(v => t[v][r])).size > 1)
    .map(r => ({ route: r, totals: Object.fromEntries(vs.map(v => [v, t[v][r]])) }))
}

// Punten per niveaulaag for each versie, for one route (null = the whole toets):
// {A: {total, levels: {reproductie: {points, pct, off}}}}. `off` = more than `tolerance`
// percentage points away from the 3:2:1 guideline (50% / 33% / 17%).
export function levelOverview(test, route = null, tolerance = 10) {
  const guideTotal = Object.values(LEVEL_GUIDE).reduce((a, b) => a + b, 0)
  const out = {}
  for (const v of testVersions(test)) {
    const qs = testQuestions(test, v).filter(q => !route || (q.routes || []).includes(route))
    const total = qs.reduce((n, q) => n + (Number(q.max_score) || 0), 0)
    const levels = {}
    for (const lv of LEVELS) {
      const points = qs.filter(q => q.pyramid_level === lv).reduce((n, q) => n + (Number(q.max_score) || 0), 0)
      const pct = total ? Math.round(points / total * 100) : 0
      const guide = Math.round(LEVEL_GUIDE[lv] / guideTotal * 100)
      levels[lv] = { points, pct, guide, off: total > 0 && Math.abs(points / total * 100 - LEVEL_GUIDE[lv] / guideTotal * 100) > tolerance }
    }
    out[v] = { total, levels }
  }
  return out
}

// "Om en om verdelen": A, B, A, B over the given students (already in name order).
export function alternate(students, versions) {
  const vs = versions?.length ? versions : [BASE]
  return Object.fromEntries(students.map((s, i) => [s.id, vs[i % vs.length]]))
}
