// Voorwaarden per vraag ("Antwoord juist en 2 van de 3 andere voorwaarden").
// Keep in sync with backend/criteria.py.
//
// question.criteria = [{ name, required }] (verplichte first), question.criteria_thresholds = { route: n }.
// score.checks = [bool per voorwaarde] (vakjes) | { required_ok: false } (pasted "2f") | null (pasted count).
// score.points = number of voorwaarden goed.

export function criteriaOf(q) {
  return Array.isArray(q?.criteria) && q.criteria.length ? q.criteria : null
}

export function otherCount(q) {
  return (criteriaOf(q) || []).filter(c => !c.required).length
}

export function requiredCount(q) {
  return (criteriaOf(q) || []).filter(c => c.required).length
}

// Number of other voorwaarden needed for this route
export function neededFor(q, route) {
  const n = q?.criteria_thresholds?.[route]
  return n === undefined || n === null ? otherCount(q) : n
}

// Counts for a leerdoel: leerdoel with a points drempel, or a voorwaarden-vraag with a leerdoel
export function isGoalQuestion(q) {
  return !!q?.learning_goal && (q.learning_goal_threshold != null || !!criteriaOf(q))
}

export function hasRequiredFail(checks) {
  return !!checks && !Array.isArray(checks) && checks.required_ok === false
}

// Whether a score reaches the leerdoel drempel of this vraag for `route`.
export function questionPassed(q, sc, route) {
  if (!sc || sc.excluded || sc.points === null || sc.points === undefined) return false
  const crit = criteriaOf(q)
  if (!crit) return q.learning_goal_threshold != null && sc.points >= q.learning_goal_threshold
  const need = neededFor(q, route)
  const checks = sc.checks
  if (Array.isArray(checks) && checks.length === crit.length) {
    if (crit.some((c, i) => c.required && !checks[i])) return false
    return crit.filter((c, i) => !c.required && checks[i]).length >= need
  }
  if (hasRequiredFail(checks)) return false
  return sc.points - requiredCount(q) >= need
}

// Names of the voorwaarden that were not goed (only known with vakjes)
export function missingCriteria(q, sc) {
  const crit = criteriaOf(q)
  if (!crit || !sc || !Array.isArray(sc.checks) || sc.checks.length !== crit.length) return []
  return crit.filter((c, i) => sc.checks[i] === false).map(c => c.name)
}

// A score with a voorwaarde that is not graded yet (added after grading)
export function hasUnknownCheck(sc) {
  return !!sc && Array.isArray(sc.checks) && sc.checks.some(v => v === null || v === undefined)
}

// Short text of the rule for a route, e.g. "Antwoord juist en 2 van de 3 andere voorwaarden"
export function ruleText(q, route) {
  const crit = criteriaOf(q)
  if (!crit) return ''
  const req = crit.filter(c => c.required).map(c => c.name)
  const n = otherCount(q)
  const need = neededFor(q, route)
  const parts = []
  if (req.length) parts.push(req.join(' en '))
  if (n > 0 && need > 0) {
    if (need === n) parts.push(n === 1 ? (req.length ? 'de andere voorwaarde' : 'de voorwaarde') : `alle ${req.length ? 'andere ' : ''}voorwaarden`)
    else parts.push(`${need} van de ${n} ${req.length ? 'andere ' : ''}voorwaarden`)
  }
  return parts.join(' en ') || 'geen voorwaarden nodig'
}

// What a score shows as text: "3 van 4" plus missing names / verplichte fout
export function checksSummary(q, sc) {
  const crit = criteriaOf(q)
  if (!crit || !sc || sc.points === null || sc.points === undefined) return ''
  const missing = missingCriteria(q, sc)
  if (missing.length) return `ontbreekt: ${missing.join(', ')}`
  if (hasRequiredFail(sc.checks)) return 'verplichte voorwaarde fout'
  return ''
}

// Parse a pasted/typed matrix value for a voorwaarden-vraag: "3" or "2f".
// Returns { points, fail } or null when it does not fit.
export function parseCriteriaValue(q, text) {
  const m = String(text).trim().toLowerCase().match(/^(\d+)\s*(f?)$/)
  if (!m) return null
  const points = parseInt(m[1], 10)
  const fail = m[2] === 'f'
  if (points > q.max_score) return null
  if (fail && (!requiredCount(q) || points >= q.max_score)) return null
  return { points, fail }
}
