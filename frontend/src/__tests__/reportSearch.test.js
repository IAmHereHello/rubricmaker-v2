import { describe, it, expect } from 'vitest'
import { filterInhalers } from '../utils/inhalerSearch.js'
import { groupSessionsByClass } from '../utils/reportGroups.js'

const sessions = [
  { id: 1, test_name: 'H3 Algebra', class_name: '2k', absentStudents: [{ id: 1, name: 'Anna Jansen' }, { id: 2, name: 'Bram de Vries' }] },
  { id: 2, test_name: 'H4 Meetkunde', class_name: '3a', absentStudents: [{ id: 3, name: 'Chloë Bakker' }] },
]

describe('filterInhalers', () => {
  it('returns everything for an empty term', () => {
    expect(filterInhalers(sessions, '  ')).toBe(sessions)
  })
  it('keeps only matching students when the term matches a name', () => {
    const r = filterInhalers(sessions, 'anna')
    expect(r).toHaveLength(1)
    expect(r[0].absentStudents.map(s => s.id)).toEqual([1])
  })
  it('shows the whole block when the term matches toets or klas', () => {
    expect(filterInhalers(sessions, 'algebra')[0].absentStudents).toHaveLength(2)
    expect(filterInhalers(sessions, '3A').map(s => s.id)).toEqual([2])
  })
  it('ignores accents and gives nothing for no match', () => {
    expect(filterInhalers(sessions, 'chloe')).toHaveLength(1)
    expect(filterInhalers(sessions, 'xyz')).toEqual([])
  })
})

describe('groupSessionsByClass', () => {
  const list = [
    { id: 1, class_name: '3a', created_at: '2026-10-01' },
    { id: 2, class_name: '2k', created_at: '2026-09-01' },
    { id: 3, class_name: '2k', created_at: '2026-11-01' },
    { id: 4, class_name: '1b', created_at: '2026-11-01' },
    { id: 5, class_name: 'oud', created_at: '2025-11-01' },
    { id: 6, class_name: '10c', created_at: '2026-11-01' },
  ]
  const levels = { '3a': { leerjaar: 3, niveaus: 'hv' }, '2k': { leerjaar: 2, niveaus: '' }, oud: { leerjaar: 4, niveaus: '' }, '10c': { leerjaar: 2, niveaus: '' } }
  const names = ['3a', '2k', '1b', '10c']

  it('sorts on leerjaar then name, newest toets first', () => {
    const { years, withLevel } = groupSessionsByClass(list, levels, names)
    expect(withLevel.map(g => g.className)).toEqual(['2k', '10c', '3a'])
    expect(withLevel[0].sessions.map(s => s.id)).toEqual([3, 2])
    expect(years).toEqual([2, 3])
  })
  it('puts classes without leerjaar or deleted classes under Geen leerjaar', () => {
    const { noLevel } = groupSessionsByClass(list, levels, names)
    expect(noLevel.map(g => g.className)).toEqual(['1b', 'oud'])
  })
})
