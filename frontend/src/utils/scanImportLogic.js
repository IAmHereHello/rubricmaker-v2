// Shared logic for Importeer scans: building the list of steps from the read pages,
// warnings, and storing one checked leerling in a nakijkronde.
import * as api from '../api.js'
import { computeGrade, withSessionRoutes } from './gradingLogic.js'
import { testForVersion } from './versions.js'
import { allCriteria, partOf, partsPresent, applies, ROUTES } from './opdracht.js'
import { criteriaOf } from './criteria.js'

// Points of a reading: a number, or for a voorwaarden-vraag the number of vakjes ticked.
export const readPoints = v => (Array.isArray(v) ? v.filter(Boolean).length : v)

// A reading that does not fit the vraag as it is now (voorwaarden changed after printing).
function readingMismatch(q, it) {
  const crit = criteriaOf(q)
  if (it.value == null) return false
  if (crit) return !Array.isArray(it.value) || it.value.length !== crit.length
  return Array.isArray(it.value)
}

export const NEW = 'new'

// Pages the rubric expects but the scan doesn't have.
export function missingOf(pages) {
  const expected = pages[0].sheet.pages
  const out = []
  for (let n = 1; n <= expected; n++) if (!pages.some(q => q.sheet.page === n)) out.push(n)
  return out
}

export const firstIndex = step => (step.kind === 'rubric' ? Math.min(...step.pages.map(p => p.index)) : step.index)
export const isDone = step => step.status === 'saved' || step.status === 'skipped'

// The rubric was changed after this sheet was printed: say what doesn't match.
export function rubricChanges(r, test, route) {
  if (!test || r.fallback === 'none') return []
  const out = []
  const onSheet = new Set(Object.keys(r.items))
  if (test.grading_method === 'opdracht') {
    const crits = allCriteria(test)
    const known = new Set(crits.map(({ criterion }) => String(criterion.id)))
    const otherRoute = route && r.route && route !== r.route
    for (const { criterion } of crits) if (!onSheet.has(String(criterion.id)) && (!route || applies(criterion, route)) && !otherRoute) out.push(`Criterium "${criterion.name}" staat niet op dit blad (toegevoegd na het printen).`)
    if ([...onSheet].some(id => !known.has(id))) out.push('Een criterium op dit blad bestaat niet meer in de rubric en wordt overgeslagen.')
    return out
  }
  const otherRoute = route && r.route && route !== r.route   // handled by routeRows
  const known = new Set(test.questions.map(q => String(q.id)))
  test.questions.forEach((q, i) => {
    const it = r.items[q.id]
    if (!it) {
      if (!otherRoute && (!route || (q.routes || []).includes(route))) out.push(`Opgave ${i + 1} staat niet op dit blad (toegevoegd na het printen).`)
    } else if (readingMismatch(q, it)) {
      out.push(`Opgave ${i + 1}: de voorwaarden zijn gewijzigd na het printen. Vul deze opgave zelf in.`)
    } else if (it.value != null && !Array.isArray(it.value) && it.value > q.max_score) {
      out.push(`Opgave ${i + 1}: ${it.value} aangekruist, het maximum is nu ${q.max_score}.`)
    }
  })
  if ([...onSheet].some(id => !known.has(id))) out.push('Een opgave op dit blad bestaat niet meer in de rubric en wordt overgeslagen.')
  return out
}

// Routes that have at least one opgave (toets) or criterium (Grote opdracht).
export function routesOf(test) {
  if (test.grading_method === 'opdracht') return ROUTES.filter(r => allCriteria(test).some(({ criterion }) => applies(criterion, r)))
  return ROUTES.filter(r => test.questions.some(q => (q.routes || []).includes(r)))
}

// What the check screen shows for a step graded with `route`.
// rows: opgaven/criteria of the route ({ item, n, onSheet }); when the sheet was printed
// for another route, items of the route that are not on the sheet are added (empty).
// extra: ticked items on the sheet outside the route (shown grey, not counted).
export function routeRows(test, step, route) {
  const otherRoute = !!(route && step.route && route !== step.route)
  const list = test.grading_method === 'opdracht'
    ? allCriteria(test).map(({ criterion }, i) => ({ item: criterion, n: i + 1, inRoute: !route || applies(criterion, route) }))
    : test.questions.map((q, i) => ({ item: q, n: i + 1, inRoute: !route || (q.routes || []).includes(route) }))
  const rows = [], extra = []
  for (const x of list) {
    const read = step.items[x.item.id]
    const onSheet = !!read
    if (x.inRoute) {
      if (onSheet || otherRoute || step.fallback === 'none') rows.push({ item: x.item, n: x.n, onSheet })
    } else if (onSheet && read.value != null) {
      extra.push({ item: x.item, n: x.n, value: read.value })
    }
  }
  return { rows, extra, otherRoute }
}

// Items of the route that are not on the sheet and still empty: must be filled in.
export const missingRequired = (test, step, route) => {
  const { rows, otherRoute } = routeRows(test, step, route)
  return otherRoute ? rows.filter(r => !r.onSheet && (step.items[r.item.id]?.value ?? null) === null) : []
}

// Readings for a page that couldn't be read automatically: every item empty.
export function emptyReadings(test, student) {
  const out = {}
  const why = { status: 'empty', reason: 'Niet automatisch gelezen', value: null }
  if (test.grading_method === 'opdracht') for (const { criterion } of allCriteria(test)) out[criterion.id] = { ...why, kind: 'c' }
  else for (const q of test.questions) if ((q.routes || []).includes(student.route)) out[q.id] = { ...why, kind: criteriaOf(q) ? 'v' : 'q' }
  return out
}

// Create the nakijkronde for a toets × klas.
export async function createTargetSession(test, className) {
  const s = await api.createSession({ test_id: test.id, class_name: className, grading_mode: 'vertical' })
  if (test.grading_method === 'opdracht') {
    const parts = partsPresent(test)
    await api.setOpdrachtState(s.id, { mode: parts.length === 2 ? 'samen' : parts[0] })
  }
  return s
}

// Store one checked leerling: what is in the fields is saved (empty fields leave
// existing points alone). The beoordeling is recalculated unless it was set by hand.
// `route` is the route the leerling is graded with (may differ from the sheet's).
// Ticks outside the route are kept as n.v.t., like a route switch while grading.
export async function saveStep(sid, test, step, student, route) {
  if (test.grading_method === 'opdracht') return saveOpdracht(sid, test, step, route)
  const [session, scores, grades] = await Promise.all([api.getSession(sid), api.getSessionScores(sid), api.getSessionGrades(sid)])
  const scoreMap = {}
  for (const s of scores) scoreMap[`${s.question_id}-${s.student_id}`] = s
  const st0 = withSessionRoutes([student], session)[0]   // also gives the toetsversie
  const st = route ? { ...st0, route } : st0
  const tv = testForVersion(test, st.version)   // that versie's own vragen and normering
  for (const q of tv.questions) {
    const k = `${q.id}-${st.id}`
    const prev = scoreMap[k]
    const read = step.items[q.id]
    const crit = criteriaOf(q)
    const fits = read && (crit ? Array.isArray(read.value) && read.value.length === crit.length
      : !Array.isArray(read.value) && read.value <= q.max_score)
    const hasRead = fits && read.value !== null && read.value !== undefined
    const body = hasRead ? (crit ? { points: readPoints(read.value), checks: read.value } : { points: read.value }) : null
    const same = prev && hasRead && prev.points === body.points &&
      (!crit || JSON.stringify(prev.checks ?? null) === JSON.stringify(read.value))
    if ((q.routes || []).includes(st.route)) {
      if (!hasRead) {
        // Points hidden by an earlier route switch count again
        if (prev && prev.excluded && prev.points != null) {
          scoreMap[k] = await api.upsertScore({ session_id: sid, student_id: st.id, question_id: q.id, points: prev.points, excluded: false, comment: prev.comment ?? null })
        }
        continue
      }
      if (same && !prev.excluded) continue
      scoreMap[k] = await api.upsertScore({
        session_id: sid, student_id: st.id, question_id: q.id, ...body, excluded: false, comment: prev?.comment ?? null,
      })
    } else if (hasRead) {
      if (same && prev.excluded) continue
      scoreMap[k] = await api.upsertScore({ session_id: sid, student_id: st.id, question_id: q.id, ...body, excluded: true, comment: prev?.comment ?? null })
    } else if (prev && !prev.excluded) {
      scoreMap[k] = await api.upsertScore({ session_id: sid, student_id: st.id, question_id: q.id, points: prev.points, excluded: true, comment: prev.comment ?? null })
    } else if (!prev) {
      scoreMap[k] = await api.upsertScore({ session_id: sid, student_id: st.id, question_id: q.id, points: null, excluded: true, comment: null })
    }
  }
  const old = grades.find(g => g.student_id === st.id)
  if (tv.grading_method && !(old?.is_manual)) {
    const grade = computeGrade(st, tv.questions, scoreMap, tv.grading_method, tv.grade_config, old?.stars || 0)
    if (grade != null) {
      await api.upsertStudentGrade(sid, st.id, {
        grade, is_manual: false, review_done: true, stars: tv.grading_method === 'cijfer' ? (old?.stars || 0) : 0,
      })
    }
  }
  const order = [...(session.student_order || [])]
  if (!order.includes(st.id)) {
    order.push(st.id)
    await api.setSessionOrder(sid, { student_order: order })
  }
}

async function saveOpdracht(sid, test, step, route) {
  let data = await api.getOpdrachtSession(sid)
  const crits = allCriteria(test).filter(({ criterion }) => !route || applies(criterion, route))
  const sid2 = String(step.studentId)
  for (const part of ['groep', 'individueel']) {
    const read = crits.filter(({ section, criterion }) => partOf(section) === part && step.items[criterion.id]?.value)
    if (!read.length) continue
    const status = data.summaries?.[sid2]?.parts?.[part]?.status
    if (!status || status === 'none' || status === 'missing') data = await api.setOpdrachtEntry(sid, step.studentId, part)
    for (const { criterion } of read) {
      const level = step.items[criterion.id].value
      if (data.summaries?.[sid2]?.effective?.[criterion.id]?.level === level) continue
      data = await api.setOpdrachtLevel(sid, { criterion_id: criterion.id, student_id: step.studentId, level })
    }
  }
}

// What is already stored for a leerling: { itemId: value } (points or level).
export async function existingValues(sid, test, studentId) {
  if (test.grading_method === 'opdracht') {
    const data = await api.getOpdrachtSession(sid)
    const eff = data.summaries?.[String(studentId)]?.effective || {}
    return Object.fromEntries(Object.entries(eff).filter(([, v]) => v?.level).map(([k, v]) => [k, v.level]))
  }
  const scores = await api.getSessionScores(sid)
  return Object.fromEntries(scores.filter(s => s.student_id === studentId && !s.excluded && s.points != null)
    .map(s => [s.question_id, Array.isArray(s.checks) ? s.checks : s.points]))
}

// Short text for the Lopende sessies list.
export function summarize(steps, tests, studentById) {
  const byTest = new Map()   // toets name → klassen
  for (const s of steps) {
    if (s.kind !== 'rubric') continue
    const name = tests[s.testId]?.name ?? 'Toets'
    if (!byTest.has(name)) byTest.set(name, new Set())
    const st = s.studentId ? studentById[s.studentId] : null
    if (st) byTest.get(name).add(st.class_name)
  }
  return [...byTest.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'nl', { numeric: true }))
    .map(([name, cls]) => (cls.size ? `${name} ${[...cls].sort().join(', ')}` : name))
    .join(' · ')
}

export function counts(steps) {
  return { done_count: steps.filter(isDone).length, total_count: steps.length }
}
