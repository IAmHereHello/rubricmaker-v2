import { describe, it, expect } from 'vitest'
import { questionPassed, ruleText, parseCriteriaValue, missingCriteria, isGoalQuestion } from '../utils/criteria.js'
import { computeGrade, isMissingScore } from '../utils/gradingLogic.js'
import { checkCell } from '../utils/matrix.js'
import { pickMany } from '../utils/scanReader.js'

const q = {
  id: 1, routes: ['oranje', 'geel'], max_score: 4, learning_goal: 'Opp. cirkel',
  criteria: [{ name: 'Antwoord juist', required: true }, { name: 'Berekening', required: false },
    { name: 'Eenheid', required: false }, { name: 'Tekening', required: false }],
  criteria_thresholds: { oranje: 2, geel: 3 },
}

describe('voorwaarden', () => {
  it('needs the verplichte voorwaarde and enough others per route', () => {
    const sc = { points: 3, checks: [true, true, true, false] }
    expect(questionPassed(q, sc, 'oranje')).toBe(true)
    expect(questionPassed(q, sc, 'geel')).toBe(false)
    expect(questionPassed(q, { points: 3, checks: [false, true, true, true] }, 'oranje')).toBe(false)
    expect(questionPassed(q, { points: 3, checks: null }, 'oranje')).toBe(true)          // pasted "3"
    expect(questionPassed(q, { points: 3, checks: { required_ok: false } }, 'oranje')).toBe(false)  // "3f"
  })

  it('describes the rule and what was missing', () => {
    expect(ruleText(q, 'oranje')).toBe('Antwoord juist en 2 van de 3 andere voorwaarden')
    expect(ruleText(q, 'geel')).toBe('Antwoord juist en alle andere voorwaarden')
    expect(missingCriteria(q, { points: 3, checks: [true, true, false, true] })).toEqual(['Eenheid'])
    expect(isGoalQuestion(q)).toBe(true)
  })

  it('parses pasted values', () => {
    expect(parseCriteriaValue(q, '2f')).toEqual({ points: 2, fail: true })
    expect(parseCriteriaValue(q, '4')).toEqual({ points: 4, fail: false })
    expect(parseCriteriaValue(q, '4f')).toBe(null)
    expect(checkCell('2f', q, true)).toMatchObject({ value: 2, fail: true, level: 'ok' })
    expect(checkCell('2f', { ...q, criteria: null }, true).level).toBe('error')
  })

  it('counts leerdoelen in computeGrade', () => {
    const p = { id: 2, routes: ['oranje'], max_score: 2, learning_goal: 'Sym', learning_goal_threshold: 2 }
    const cfg = { oranje: { beheerst: 1, expert: 2 } }
    const st = { id: 7, route: 'oranje' }
    const map = { '1-7': { points: 3, checks: [true, true, true, false] }, '2-7': { points: 2 } }
    expect(computeGrade(st, [q, p], map, 'goals', cfg)).toBe('expert')
    map['1-7'] = { points: 3, checks: [false, true, true, true] }
    expect(computeGrade(st, [q, p], map, 'goals', cfg)).toBe('beheerst')
  })

  it('treats a new, unknown voorwaarde as not graded yet', () => {
    expect(isMissingScore({ points: 2, checks: [true, true, null] })).toBe(true)
  })

  it('reads ticked vakjes from a scan', () => {
    expect(pickMany({ 0: 0.3, 1: 0.01, 2: 0.25 })).toMatchObject({ value: [true, false, true], status: 'ok' })
    expect(pickMany({ 0: 0.01, 1: 0.01 })).toMatchObject({ value: null, status: 'empty' })
  })
})
