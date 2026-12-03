import { describe, it, expect } from 'vitest'
import { vq, testVersions, differingTotals, alternate } from '../utils/versions.js'
import { computeGrade, withSessionRoutes, learningGoalResults } from '../utils/gradingLogic.js'

const q = { id: 1, description: 'A-tekst', answer: 'x=2', max_score: 4, routes: ['geel'], learning_goal: 'LG', learning_goal_threshold: 3,
  versions: { B: { description: 'B-tekst', answer: 'x=5', max_score: 2, learning_goal: 'LG', learning_goal_threshold: 1 } } }

describe('toetsversies', () => {
  it('takes per-version fields', () => {
    expect(vq(q, 'A').answer).toBe('x=2')
    expect(vq(q, 'B')).toMatchObject({ id: 1, answer: 'x=5', max_score: 2, routes: ['geel'] })
    expect(vq(q, 'C').answer).toBe('x=2')
  })

  it('lists versions, A first', () => {
    expect(testVersions({})).toEqual(['A'])
    expect(testVersions({ versions: ['A', 'B'] })).toEqual(['A', 'B'])
  })

  it('warns about differing totals per route', () => {
    expect(differingTotals({ versions: ['A', 'B'], questions: [q] })).toEqual([{ route: 'geel', totals: { A: 4, B: 2 } }])
    expect(differingTotals({ versions: ['A'], questions: [q] })).toEqual([])
  })

  it('alternates A, B over students', () => {
    expect(alternate([{ id: 1 }, { id: 2 }, { id: 3 }], ['A', 'B'])).toEqual({ 1: 'A', 2: 'B', 3: 'A' })
  })

  it('grades with the student version', () => {
    const session = { student_versions: { 7: 'B' } }
    const [st] = withSessionRoutes([{ id: 7, route: 'geel' }], session)
    expect(st.version).toBe('B')
    const scores = { '1-7': { points: 2, excluded: false } }
    const cfg = { cijfer: { multiplier: 9, offset: 1 } }
    expect(computeGrade(st, [q], scores, 'cijfer', cfg)).toBe('10.0')
    expect(computeGrade({ id: 7, route: 'geel' }, [q], scores, 'cijfer', cfg)).toBe('5.5')
    const goals = learningGoalResults([q], { '7|1': { points: 2 } }, 7, 'B')
    expect(goals[0].achieved).toBe(true)
  })
})
