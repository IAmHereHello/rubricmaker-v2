import { describe, it, expect } from 'vitest'
import { vq, testVersions, differingTotals, alternate, normalizeTest, testQuestions, levelOverview, gradingOf, needsVersionChoice, sessionVersions } from '../utils/versions.js'
import { computeGrade, learningGoalResults, gradingTest, qAt, findResumePosition, getApplicableQuestionIndices, findMissingScores } from '../utils/gradingLogic.js'

// Versie A: 2 vragen; versie B: 3 vragen with own niveaulaag, routes and points
const raw = {
  id: 1, versions: ['A', 'B'], grading_method: 'cijfer', grade_config: { cijfer: { multiplier: 9, offset: 1 } },
  version_grading: { B: { grading_method: 'cijfer', grade_config: { cijfer: { multiplier: 9, offset: 0 } } } },
  questions: [
    { id: 1, version: 'A', max_score: 4, routes: ['geel'], pyramid_level: 'reproductie', learning_goal: 'LG', learning_goal_threshold: 3 },
    { id: 2, version: 'A', max_score: 2, routes: ['geel'], pyramid_level: 'verbinding' },
    { id: 11, version: 'B', max_score: 2, routes: ['geel'], pyramid_level: 'verbinding', learning_goal: 'LG', learning_goal_threshold: 1 },
    { id: 12, version: 'B', max_score: 2, routes: ['geel', 'blauw'], pyramid_level: 'reproductie' },
    { id: 13, version: 'B', max_score: 2, routes: ['blauw'], pyramid_level: 'reflectie' },
  ],
}
const test = normalizeTest(raw)

describe('toetsversies als losse toetsen', () => {
  it('normalizes: questions = versie A, allQuestions = all', () => {
    expect(test.questions.map(q => q.id)).toEqual([1, 2])
    expect(testQuestions(test, 'B').map(q => q.id)).toEqual([11, 12, 13])
    expect(testVersions({})).toEqual(['A'])
  })

  it('matches vragen by number', () => {
    expect(vq(test.allQuestions, test.questions[0], 'B').id).toBe(11)
    expect(vq(test.allQuestions, test.allQuestions[4], 'A')).toBe(null)
  })

  it('own normering per versie', () => {
    expect(gradingOf(test, 'B').grade_config.cijfer.offset).toBe(0)
    expect(gradingOf(test, 'A').grade_config.cijfer.offset).toBe(1)
    expect(gradingOf(test, 'C').grade_config.cijfer.offset).toBe(1)
  })

  it('totals and points per niveaulaag per versie', () => {
    expect(differingTotals(test)).toEqual([{ route: 'geel', totals: { A: 6, B: 4 } }, { route: 'blauw', totals: { A: 0, B: 4 } }])
    const o = levelOverview(test)
    expect(o.A.levels.reproductie).toMatchObject({ points: 4, pct: 67 })
    expect(o.B.levels.reflectie).toMatchObject({ points: 2, pct: 33, off: true })
    expect(levelOverview(test, 'blauw').B.total).toBe(4)
  })

  it('computeGrade and leerdoelen only count the student\'s versie', () => {
    const scores = { '1-7': { points: 4, excluded: false }, '11-7': { points: 1, excluded: false } }
    const cfg = { cijfer: { multiplier: 9, offset: 1 } }
    expect(computeGrade({ id: 7, route: 'geel' }, test.allQuestions, scores, 'cijfer', cfg)).toBe('10.0')
    expect(computeGrade({ id: 7, route: 'geel', version: 'B' }, test.allQuestions, scores, 'cijfer', cfg)).toBe('5.5')
    const goals = learningGoalResults(test.allQuestions, { '7|11': { points: 1 } }, 7, 'B')
    expect(goals[0].achieved).toBe(true)
  })

  it('per vraag grading walks vraag numbers over all versies', () => {
    const gt = gradingTest(test)
    expect(gt.questions.length).toBe(3)
    const anna = { id: 7, route: 'geel' }, bo = { id: 8, route: 'blauw', version: 'B' }
    expect(qAt(gt, 2, anna)).toBe(null)
    expect(qAt(gt, 2, bo).id).toBe(13)
    expect(getApplicableQuestionIndices(gt, bo)).toEqual([1, 2])
    const scores = { '1-7': { points: 1 }, '2-7': { points: 1 } }
    expect(findResumePosition(gt, [anna, bo], scores)).toEqual([1, 1])
    expect(findMissingScores(gt, [anna, bo], scores)).toEqual([{ qIdx: 1, studentId: 8 }, { qIdx: 2, studentId: 8 }])
  })

  it('versie choice is needed only with more than one ticked versie and no points', () => {
    const sess = { versions: ['A', 'B'], version_chosen: [8] }
    expect(sessionVersions({}, test)).toEqual(['A', 'B'])
    expect(needsVersionChoice(sess, test, { id: 7 }, false)).toBe(true)
    expect(needsVersionChoice(sess, test, { id: 8 }, false)).toBe(false)
    expect(needsVersionChoice(sess, test, { id: 7 }, true)).toBe(false)
    expect(needsVersionChoice({ versions: ['B'] }, test, { id: 7 }, false)).toBe(false)
  })

  it('alternates versies over students', () => {
    expect(alternate([{ id: 1 }, { id: 2 }, { id: 3 }], ['A', 'B'])).toEqual({ 1: 'A', 2: 'B', 3: 'A' })
  })
})
