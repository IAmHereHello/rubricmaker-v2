import { describe, it, expect } from 'vitest'
import { bindingsOf, comboLabel, comboOf, comboProblem, isTextEntry, matches } from '../utils/shortcuts.js'

const ev = (key, x = {}) => ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...x })
const std = bindingsOf()

describe('shortcuts', () => {
  it('reads Ctrl and Cmd as the same key and ignores capitals and bare modifiers', () => {
    expect(comboOf(ev('/', { ctrlKey: true }))).toBe('mod+/')
    expect(comboOf(ev('/', { metaKey: true, shiftKey: true }))).toBe('mod+/')
    expect(comboOf(ev('M', { shiftKey: true }))).toBe('m')
    expect(comboOf(ev('Shift', { shiftKey: true }))).toBe(null)
  })
  it('uses the own key instead of the standard one', () => {
    const own = bindingsOf({ max: 'x' })
    expect(matches(ev('x'), own, 'max')).toBe(true)
    expect(matches(ev('m'), own, 'max')).toBe(false)
    expect(matches(ev('m', { ctrlKey: true }), std, 'max')).toBe(false)
  })
  it('refuses fixed, browser, number and taken keys', () => {
    for (const e of [ev('Enter'), ev('5'), ev('ArrowUp'), ev('Tab')]) expect(comboProblem(e, 'max', std)).toMatch(/vaste functie/)
    for (const e of [ev('w', { ctrlKey: true }), ev('1', { metaKey: true }), ev('F5')]) expect(comboProblem(e, 'max', std)).toMatch(/browser/)
    expect(comboProblem(ev('-'), 'max', std)).toMatch(/getal/)
    expect(comboProblem(ev('i'), 'max', std)).toMatch(/al bezet door "Inhaler/)
  })
  it('accepts a free key and the current key', () => {
    expect(comboProblem(ev('x'), 'max', std)).toBe(null)
    expect(comboProblem(ev('m'), 'max', std)).toBe(null)
    expect(comboProblem(ev(';', { ctrlKey: true }), 'comment', std)).toBe(null)
  })
  it('names keys for Mac and other computers', () => {
    expect(comboLabel('mod+/', true)).toBe('Cmd+/')
    expect(comboLabel('mod+/', false)).toBe('Ctrl+/')
    expect(comboLabel('m')).toBe('M')
  })
  it('knows where letters are text', () => {
    const input = (type, x = {}) => ({ tagName: 'INPUT', type, readOnly: false, dataset: {}, ...x })
    expect(isTextEntry(input('text'))).toBe(true)
    expect(isTextEntry({ tagName: 'TEXTAREA' })).toBe(true)
    expect(isTextEntry(input('number'))).toBe(false)
    expect(isTextEntry(input('text', { readOnly: true }))).toBe(false)
    expect(isTextEntry(input('text', { dataset: { cell: 'q3' } }))).toBe(false)
    expect(isTextEntry(input('text', { dataset: { cell: 'comment' } }))).toBe(true)
  })
})
