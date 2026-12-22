import { describe, it, expect } from 'vitest'
import { UPDATES } from '../updates.js'
import { unreadUpdates, updateDate } from '../utils/updates.js'

describe('Wat is er nieuw', () => {
  it('has unique ids, valid dates, full texts and the newest on top', () => {
    expect(new Set(UPDATES.map(u => u.id)).size).toBe(UPDATES.length)
    for (const u of UPDATES) {
      expect(u.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(u.title && u.text).toBeTruthy()
    }
    const dates = UPDATES.map(u => u.date)
    expect(dates).toEqual([...dates].sort().reverse())
  })
  it('lists what was not read, also when it is not the newest', () => {
    const list = [{ id: 'c' }, { id: 'b' }, { id: 'a' }]
    expect(unreadUpdates(list, ['c', 'a']).map(u => u.id)).toEqual(['b'])
    expect(unreadUpdates(list, []).length).toBe(3)
  })
  it('writes the date in Dutch', () => expect(updateDate('2026-12-01')).toBe('1 december 2026'))
})
