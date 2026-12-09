import { describe, it, expect } from 'vitest'
import { derivedTitle, questionTitle, questionLabel, duplicateTitles } from '../utils/questionTitle.js'

describe('vraagtitel', () => {
  it('takes the first word when it looks like a vraagnummer', () => {
    expect(derivedTitle('1a Los op')).toBe('1a')
    expect(derivedTitle('3c. Bereken')).toBe('3c')
    expect(derivedTitle('12: teken')).toBe('12')
    expect(derivedTitle('Kwadratische vergelijking')).toBe('')
    expect(derivedTitle(' 1a begint met spatie')).toBe('')
    expect(derivedTitle('1234567 te lang')).toBe('')
  })
  it('own title wins, else derived, else V + number', () => {
    expect(questionTitle({ title: '4b', description: '1a x' }, 0)).toBe('4b')
    expect(questionTitle({ description: '2a x' }, 0)).toBe('2a')
    expect(questionTitle({ description: 'Breuken' }, 2)).toBe('V3')
    expect(questionLabel({ description: 'Breuken' }, 2)).toBe('Vraag 3')
    expect(questionLabel({ description: '2a x' }, 2)).toBe('Vraag 2a')
  })
  it('finds duplicate titles', () => {
    expect(duplicateTitles([{ title: '1a' }, { description: '1A tekst' }, { description: 'x' }])).toEqual(['1a'])
  })
})
