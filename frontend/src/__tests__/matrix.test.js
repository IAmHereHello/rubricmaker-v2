import { describe, it, expect } from 'vitest'
import { parseClipboard, matchName, normalizeName, checkCell, headerMapping, questionColumns, allowedText, checkMatrix, commentOnlyNumbers, transposeGrid } from '../utils/matrix.js'
import { normalizeTest } from '../utils/versions.js'

const klas = [
  { id: 1, name: 'Piet Jansen' }, { id: 2, name: 'Anna de Vries' }, { id: 3, name: 'Bram van der Berg' },
  { id: 4, name: 'Sanne Bakker' }, { id: 5, name: 'Sanne Visser' }, { id: 6, name: 'Zoë Smit' },
]
const m = n => { const r = matchName(n, klas); return r && [r.student.id, r.sure] }

describe('plakken uit Excel', () => {
  it('splits tabs and rows, drops the last newline', () => {
    expect(parseClipboard('Piet\t2\t3\r\nAnna\t1\t\r\n')).toEqual([['Piet', '2', '3'], ['Anna', '1', '']])
  })
  it('keeps quoted cells with newlines', () => {
    expect(parseClipboard('Piet\t"goed\nwerk ""top"""\n')).toEqual([['Piet', 'goed\nwerk "top"']])
  })
})

describe('namen herkennen', () => {
  it('normalizes order, case and accents', () => {
    expect(normalizeName('Smit, Zoë')).toBe('zoe smit')
  })
  it('sure matches', () => {
    expect(m('piet jansen')).toEqual([1, true])
    expect(m('Jansen, Piet')).toEqual([1, true])
    expect(m('Vries, Anna de')).toEqual([2, true])
    expect(m('Anna Vries')).toEqual([2, true])
    expect(m('Bram Berg')).toEqual([3, true])
    expect(m('Zoe Smit')).toEqual([6, true])
    expect(m('Piet')).toEqual([1, true])
  })
  it('guesses', () => {
    expect(m('P. Jansen')).toEqual([1, false])
    expect(m('Jansen')).toEqual([1, false])
    expect(m('Piet Janssen')).toEqual([1, false])
    expect(m('Sanne Bakkr')).toEqual([4, false])
  })
  it('refuses ambiguous or unknown names', () => {
    expect(m('Sanne')).toBe(null)
    expect(m('Klaas Pietersen')).toBe(null)
    expect(m('')).toBe(null)
  })
})

const test = normalizeTest({
  versions: ['A', 'B'],
  questions: [
    { id: 11, title: '1a', description: 'x', max_score: 3, routes: ['geel', 'blauw'], version: 'A' },
    { id: 12, description: '1b los op', max_score: 2, routes: ['blauw'], version: 'A' },
    { id: 21, title: '1a', description: 'y', max_score: 4, routes: ['geel', 'blauw'], version: 'B' },
  ],
})

describe('kolommen en cellen', () => {
  const cols = questionColumns(test)
  it('one column per vraagnummer with allowed values', () => {
    expect(cols.map(c => c.title)).toEqual(['1a', '1b'])
    expect(allowedText(cols[0])).toBe('A: 0-3 · B: 0-4')
    expect(allowedText(cols[1])).toBe('0-2')
  })
  it('checks cells', () => {
    const q = { max_score: 3 }
    expect(checkCell('2', q, true)).toEqual({ value: 2, level: 'ok' })
    expect(checkCell('2,0', q, true)).toEqual({ value: 2, level: 'ok' })
    expect(checkCell('4', q, true).level).toBe('error')
    expect(checkCell('1,5', q, true).level).toBe('error')
    expect(checkCell('-1', q, true).level).toBe('error')
    expect(checkCell('abc', q, true).level).toBe('error')
    expect(checkCell('', q, true).level).toBe('empty')
    expect(checkCell('nvt', q, false).level).toBe('nvt')
    expect(checkCell('2', q, false).level).toBe('error')
    expect(checkCell('2', null, true).level).toBe('error')
  })
  it('recognizes a kopregel', () => {
    expect(headerMapping(['Naam', '1b', '1a', 'Totaal'], cols)).toEqual({ 1: 1, 2: 0 })
    expect(headerMapping(['Piet', '2', '3'], cols)).toBe(null)
  })
  it('checks the whole matrix', () => {
    const rows = [
      { key: 'a', pasted: 'Piet', studentId: 1, sure: true, route: 'geel', version: 'A', cells: { 0: '2', 1: '1' }, comment: '' },
      { key: 'b', pasted: 'P J', studentId: 1, sure: false, route: 'geel', version: 'B', cells: { 0: '4' }, comment: '12' },
      { key: 'c', pasted: 'Onbekend', studentId: null, route: null, version: 'A', cells: { 0: '1' }, comment: '' },
    ]
    const res = checkMatrix(rows, cols, klas, ['A', 'B'])
    expect(res.cells['a:1'].level).toBe('error')       // 1b n.v.t. for geel
    expect(res.cells['b:0'].level).toBe('ok')          // versie B max 4
    expect(res.problems.some(p => p.msg.includes('meer dan één keer'))).toBe(true)
    expect(res.problems.some(p => p.msg.includes('niet gevonden'))).toBe(true)
    expect(res.problems.some(p => p.msg.includes('alleen getallen'))).toBe(true)
    expect(res.missing.map(s => s.id)).toEqual([2, 3, 4, 5, 6])
  })
  it('flags a comment with only numbers', () => {
    expect(commentOnlyNumbers('3 4')).toBe(true)
    expect(commentOnlyNumbers('Goed, 3 fouten')).toBe(false)
  })
})

describe('leerlingen naast elkaar', () => {
  it('draait een plakblok om', () => {
    const grid = parseClipboard('Naam\tAnna\tBram\n1a\t2\t3\n1b\t1\n')
    expect(transposeGrid(grid)).toEqual([['Naam', '1a', '1b'], ['Anna', '2', '1'], ['Bram', '3', '']])
  })
})
