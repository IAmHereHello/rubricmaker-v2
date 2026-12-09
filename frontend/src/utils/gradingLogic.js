import { qVersion, BASE, testVersions, testQuestions, hasVersions } from './versions.js'

// ── Toetsversies while grading ───────────────────────────────────────────────
// Grading walks over vraag numbers. For a toets with versies, gradingTest() gives a test
// whose `questions` has one entry per vraag number (the longest versie decides how many)
// and `versionQuestions` = { A: [...], B: [...] }. qAt(t, i, student) is vraag i+1 of the
// student's own versie (null when that versie has fewer vragen).
export function gradingTest(test) {
  if (!test || !hasVersions(test)) return test
  const versionQuestions = Object.fromEntries(testVersions(test).map(v => [v, testQuestions(test, v)]))
  const n = Math.max(0, ...Object.values(versionQuestions).map(qs => qs.length))
  const slots = Array.from({ length: n }, (_, i) =>
    Object.values(versionQuestions).map(qs => qs[i]).find(Boolean))
  return { ...test, questions: slots, versionQuestions }
}

export function qAt(t, i, student) {
  if (t?.versionQuestions && student) return (t.versionQuestions[student.version || BASE] || [])[i] || null
  return t?.questions?.[i] || null
}

// The vragen of the student's versie (all vragen for a toets without versies).
export function studentQuestions(t, student) {
  if (t?.versionQuestions && student) return t.versionQuestions[student.version || BASE] || []
  return t?.questions || []
}

// Ids of the vragen at number i (all versies).
function idsAt(t, i) {
  if (t?.versionQuestions) return Object.values(t.versionQuestions).map(qs => qs[i]?.id).filter(x => x != null)
  return t?.questions?.[i] ? [t.questions[i].id] : []
}

function idsFrom(t, i) {
  const out = []
  for (let k = i; k < (t?.questions?.length || 0); k++) out.push(...idsAt(t, k))
  return out
}

export function isApplicableForQuestion(student, question) {
  return (question.routes || []).includes(student.route)
}

// Students with the route they had in this session. A session graded before a route change
// keeps the old route (session.student_routes holds those, keyed by student id).
// Also adds `version` (the toetsversie, see utils/versions.js) for students on another
// versie than A in this session.
export function withSessionRoutes(students, session) {
  const overrides = session?.student_routes || {}
  const versions = session?.student_versions || {}
  return students.map(s => {
    let out = overrides[s.id] && overrides[s.id] !== s.route ? { ...s, route: overrides[s.id] } : s
    const v = versions[s.id]
    if (v && v !== BASE) out = { ...out, version: v }
    else if (out.version) out = { ...out, version: undefined }
    return out
  })
}

// What switching a student to `newRoute` does to the scores in this session:
// - hide: scores with points on questions outside the new route (become n.v.t., points kept)
// - restore: points hidden earlier on questions of the new route (count again)
// - questionCount: how many questions of the test belong to the new route
export function routeSwitchEffect(t, student, newRoute, scoreMap) {
  const hide = [], restore = []
  let questionCount = 0
  for (const q of studentQuestions(t, student)) {
    const inNew = (q.routes || []).includes(newRoute)
    if (inNew) questionCount++
    const sc = scoreMap[`${q.id}-${student.id}`]
    if (!sc || sc.points === null || sc.points === undefined) continue
    if (!inNew && !sc.excluded) hide.push({ question: q, score: sc })
    if (inNew && sc.excluded) restore.push({ question: q, score: sc })
  }
  return { hide, restore, questionCount }
}

export function getOrderedStudents(sess, studs) {
  if (sess?.student_order?.length) {
    return sess.student_order.map(sid => studs.find(s => s.id === sid)).filter(Boolean)
  }
  return [...studs].sort((a, b) => a.name.localeCompare(b.name, 'nl'))
}

export function shouldEnterQ1Mode(sess, t, scoreMap) {
  if (!t?.questions.length) return false
  const order = sess.student_order || []
  if (order.length === 0) return true
  if (t.questions.length > 1) {
    const hasPostQ1Scores = idsFrom(t, 1)
      .some(qid => Object.keys(scoreMap).some(k => k.startsWith(`${qid}-`)))
    return !hasPostQ1Scores
  }
  const q1ids = idsAt(t, 0)
  const allScored = order.every(sid => q1ids.some(qid => {
    const sc = scoreMap[`${qid}-${sid}`]
    return sc && (sc.points !== null || sc.excluded)
  }))
  return !allScored
}

// True when a stack member already has scores beyond question 1.
export function hasPostQ1Scores(t, scoreMap) {
  if (!t?.questions.length) return false
  return idsFrom(t, 1).some(qid => Object.keys(scoreMap).some(k => k.startsWith(`${qid}-`)))
}

// Per vraag, after switching from per leerling with an open stack: the students not yet
// in the stack are typed in first (stack order, with their score for vraag 1).
export function needsRestEntry(sess, t, studs, scoreMap) {
  if (!sess || sess.stack_closed || !t?.questions.length) return false
  const order = sess.student_order || []
  if (!order.length || shouldEnterQ1Mode(sess, t, scoreMap)) return false
  const inOrder = new Set(order)
  return studs.some(s => !inOrder.has(s.id))
}

export function findResumePosition(t, orderedStudents, scoreMap) {
  for (let qi = 0; qi < t.questions.length; qi++) {
    const applicable = orderedStudents.filter(s => { const q = qAt(t, qi, s); return q && isApplicableForQuestion(s, q) })
    for (let si = 0; si < applicable.length; si++) {
      const key = `${qAt(t, qi, applicable[si]).id}-${applicable[si].id}`
      const sc = scoreMap[key]
      if (!sc || (sc.points === null && !sc.excluded)) return [qi, si]
    }
  }
  return [t.questions.length, 0]
}

// ── Vertical grading (per student: A1, A2, A3, B1, ...) ──────────────────────

// Indices (into t.questions) of the questions that apply to this student, in test order.
export function getApplicableQuestionIndices(t, student) {
  if (!t || !student) return []
  return studentQuestions(t, student).reduce((acc, q, i) => {
    if (isApplicableForQuestion(student, q)) acc.push(i)
    return acc
  }, [])
}

// First (student, question) in the stack that still lacks a score, or null when everyone
// in the stack is complete. `pos` is an index into getApplicableQuestionIndices().
export function findVerticalResume(t, orderedStudents, scoreMap) {
  for (const student of orderedStudents) {
    const indices = getApplicableQuestionIndices(t, student)
    for (let pos = 0; pos < indices.length; pos++) {
      if (isMissingScore(scoreMap[`${qAt(t, indices[pos], student).id}-${student.id}`])) return { studentId: student.id, pos }
    }
  }
  return null
}

// ── Route changes during grading ─────────────────────────────────────────────
// A student's route can change while a session is being graded. Questions of the new
// route may then have been passed over or marked n.v.t. For a question that applies to
// the student's current route, a score is missing when it has no points or is n.v.t.
export function isMissingScore(sc) {
  return !sc || sc.excluded || sc.points === null || sc.points === undefined
}

// Missing { qIdx, studentId } pairs, in test order and then stack order.
export function findMissingScores(t, orderedStudents, scoreMap) {
  const missing = []
  t.questions.forEach((_, qIdx) => {
    for (const s of orderedStudents) {
      const q = qAt(t, qIdx, s)
      if (q && isApplicableForQuestion(s, q) && isMissingScore(scoreMap[`${q.id}-${s.id}`])) {
        missing.push({ qIdx, studentId: s.id })
      }
    }
  })
  return missing
}

// Scores that still count although the question no longer applies to the student's route.
export function findStaleScores(t, orderedStudents, scoreMap) {
  const stale = []
  for (const s of orderedStudents) {
    for (const q of studentQuestions(t, s)) {
      const sc = scoreMap[`${q.id}-${s.id}`]
      if (sc && !sc.excluded && !isApplicableForQuestion(s, q)) stale.push({ question: q, student: s, score: sc })
    }
  }
  return stale
}

// ── Cijfer (1-10) grading ────────────────────────────────────────────────────
// cijfer = punten / totaal * multiplier + offset  (default: * 9 + 1)
// Stored as a string in student_grades.grade, e.g. "7.4".

export const DEFAULT_CIJFER_CONFIG = { multiplier: 9, offset: 1 }

export function getCijferConfig(gradeConfig) {
  const c = gradeConfig?.cijfer
  const multiplier = Number(c?.multiplier)
  const offset = Number(c?.offset)
  return {
    multiplier: Number.isFinite(multiplier) && c?.multiplier !== undefined ? multiplier : DEFAULT_CIJFER_CONFIG.multiplier,
    offset: Number.isFinite(offset) && c?.offset !== undefined ? offset : DEFAULT_CIJFER_CONFIG.offset,
  }
}

// Each "sterretje" (star) is a deduction for a mathematical inaccuracy.
export const STAR_VALUE = 0.5
export const MIN_CIJFER = 1

export function calcCijfer(scored, max, gradeConfig, stars = 0) {
  if (!max) return null
  const { multiplier, offset } = getCijferConfig(gradeConfig)
  const value = Math.max(MIN_CIJFER, (scored / max) * multiplier + offset - STAR_VALUE * (stars || 0))
  return (Math.round(value * 10) / 10).toFixed(1)
}

// Shift an already-set cijfer when the star count changes (keeps manual overrides in sync)
export function shiftCijfer(grade, starDelta) {
  const v = Math.min(10, Math.max(MIN_CIJFER, Number(grade) - STAR_VALUE * starDelta))
  return (Math.round(v * 10) / 10).toFixed(1)
}

export function isCijferGrade(grade) {
  return grade != null && grade !== '' && !isNaN(Number(grade))
}

// Dutch notation with a decimal comma
export function formatCijfer(grade) {
  return Number(grade).toFixed(1).replace('.', ',')
}

export function formatCijferFormula(gradeConfig) {
  const { multiplier, offset } = getCijferConfig(gradeConfig)
  return `punten / totaal × ${String(multiplier).replace('.', ',')} + ${String(offset).replace('.', ',')}`
}

const GRADE_LABELS = { expert: 'Expert', beheerst: 'Beheerst', in_ontwikkeling: 'In Ontwikkeling' }

// Label for any stored grade: category name or cijfer ("7,4")
export function gradeLabel(grade) {
  if (grade == null) return ''
  if (GRADE_LABELS[grade]) return GRADE_LABELS[grade]
  return isCijferGrade(grade) ? formatCijfer(grade) : String(grade)
}

// Cijfer for display on any toets. A cijfer toets uses its own formula (and the
// stored grade, which may be a manual override); other toetsen use the default 9 + 1.
export function displayCijfer(test, scored, max, storedGrade, stars = 0) {
  const isCijferTest = test?.grading_method === 'cijfer'
  if (isCijferTest && isCijferGrade(storedGrade)) return Number(storedGrade).toFixed(1)
  return calcCijfer(scored, max, isCijferTest ? test.grade_config : null, isCijferTest ? stars : 0)
}

// Result for one student from their scores. scoreMap is keyed `${question.id}-${student.id}`.
// student.version: the toetsversie (see withSessionRoutes); only the vragen of that versie count
// (pass the vragen of all versies, or of that versie). gradingMethod/gradeConfig: that versie's normering.
export function computeGrade(student, questions, scoreMap, gradingMethod, gradeConfig, stars = 0) {
  if (!gradingMethod || !gradeConfig) return null
  const v = student.version || BASE
  const applicable = questions.filter(q => (q.routes || []).includes(student.route) && qVersion(q) === v)

  if (gradingMethod === 'cijfer') {
    let scored = 0, maxPts = 0
    for (const q of applicable) {
      const sc = scoreMap[`${q.id}-${student.id}`]
      if (sc && !sc.excluded && sc.points !== null) { scored += sc.points; maxPts += q.max_score }
    }
    return calcCijfer(scored, maxPts, gradeConfig, stars)
  }

  const routeCfg = gradeConfig[student.route]
  if (!routeCfg) return null

  if (gradingMethod === 'points') {
    let scored = 0, maxPts = 0
    for (const q of applicable) {
      const sc = scoreMap[`${q.id}-${student.id}`]
      if (sc && !sc.excluded && sc.points !== null) {
        scored += sc.points
        maxPts += q.max_score
      }
    }
    if (maxPts === 0) return null
    const pct = (scored / maxPts) * 100
    if (pct >= routeCfg.expert)   return 'expert'
    if (pct >= routeCfg.beheerst) return 'beheerst'
    return 'in_ontwikkeling'
  }

  if (gradingMethod === 'goals') {
    const goalGroups = {}
    for (const q of applicable) {
      if (!q.learning_goal || q.learning_goal_threshold == null) continue
      if (!goalGroups[q.learning_goal]) goalGroups[q.learning_goal] = []
      goalGroups[q.learning_goal].push(q)
    }
    let achieved = 0
    for (const goalQs of Object.values(goalGroups)) {
      const allMet = goalQs.every(q => {
        const sc = scoreMap[`${q.id}-${student.id}`]
        return sc && !sc.excluded && sc.points !== null && sc.points >= q.learning_goal_threshold
      })
      if (allMet) achieved++
    }
    if (achieved >= routeCfg.expert)   return 'expert'
    if (achieved >= routeCfg.beheerst) return 'beheerst'
    return 'in_ontwikkeling'
  }

  return null
}

// Per learning goal: the applicable questions with their score and whether the
// threshold is met. A goal is achieved only when every one of its questions is.
// `scores` is keyed `${studentId}|${questionId}` (report payload format).
export function learningGoalResults(questions, scores, studentId, version) {
  const goals = []
  const byName = {}
  questions.filter(q => qVersion(q) === (version || BASE)).forEach(q => {
    if (!q.learning_goal || q.learning_goal_threshold == null) return
    const sc = scores[`${studentId}|${q.id}`]
    if (sc?.excluded) return
    const points = sc && sc.points !== null && sc.points !== undefined ? sc.points : null
    if (!byName[q.learning_goal]) {
      byName[q.learning_goal] = { name: q.learning_goal, items: [] }
      goals.push(byName[q.learning_goal])
    }
    byName[q.learning_goal].items.push({ question: q, points, passed: points !== null && points >= q.learning_goal_threshold })
  })
  goals.forEach(g => { g.achieved = g.items.every(it => it.passed) })
  return goals
}

const GRADE_CONCLUSIONS = {
  in_ontwikkeling: 'is nog in ontwikkeling',
  beheerst: 'beheerst de stof',
  expert: 'is een expert',
}

// Student-facing explanation of the In ontwikkeling / Beheerst / Expert label.
// `routeConfig` is the test's grade_config for the student's route. Returns null
// for cijfer tests or when the test has no usable grading config.
export function gradeExplanation({ gradingMethod, routeConfig, name, goalsAchieved, goalsTotal, scored, max, grade }) {
  if (!routeConfig) return null
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
  let result, thresholds
  if (gradingMethod === 'goals') {
    if (!goalsTotal) return null
    result = `${name} heeft in deze toets ${goalsAchieved} van de ${plural(goalsTotal, 'leerdoel', 'leerdoelen')} aangetoond.`
    thresholds = `Vanaf ${plural(routeConfig.beheerst, 'leerdoel', 'leerdoelen')} beheers je de stof, vanaf ${plural(routeConfig.expert, 'leerdoel', 'leerdoelen')} ben je een expert.`
  } else if (gradingMethod === 'points') {
    if (!max) return null
    const points = pct => Math.ceil(pct / 100 * max - 1e-9)
    result = `${name} heeft in deze toets ${scored} van de ${max} punten gehaald (${Math.round(scored / max * 100)}%).`
    thresholds = `Vanaf ${plural(points(routeConfig.beheerst), 'punt', 'punten')} (${routeConfig.beheerst}%) beheers je de stof, vanaf ${plural(points(routeConfig.expert), 'punt', 'punten')} (${routeConfig.expert}%) ben je een expert.`
  } else {
    return null
  }
  const conclusion = GRADE_CONCLUSIONS[grade] ? ` ${name} ${GRADE_CONCLUSIONS[grade]}.` : ''
  return `${result} ${thresholds}${conclusion}`
}
