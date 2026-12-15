import MathText from './MathText.jsx'
import { criteriaOf, questionPassed, ruleText } from '../utils/criteria.js'

// Score entry for a voorwaarden-vraag. All vakjes start on ("alles goed"):
// Enter saves, 1-9 toggles a voorwaarde, 0 = all off, Backspace = all on again.
// `checks` null means "not touched" (an existing score that was pasted as a count): Enter keeps it.
export function defaultChecks(question, score) {
  const crit = criteriaOf(question)
  if (!crit) return null
  if (score && !score.excluded && score.points !== null && score.points !== undefined) {
    if (Array.isArray(score.checks) && score.checks.length === crit.length) return score.checks.map(v => v ?? null)
    return null   // only a count is known: keep it unless the teacher changes something
  }
  return crit.map(() => true)
}

export default function CriteriaInput({ inputRef, question, route, checks, score, onChange, onKey, compact = false, autoFocus = false }) {
  const crit = criteriaOf(question)
  const base = checks ?? crit.map(() => true)
  const unknown = base.some(v => v === null || v === undefined)
  const count = base.filter(Boolean).length
  const passed = !unknown && questionPassed(question, { points: count, checks: base }, route)

  function toggle(i) {
    onChange(base.map((v, j) => (j === i ? !v : !!v)))
  }

  function handleKey(e) {
    if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      const i = Number(e.key) - 1
      if (i < crit.length) toggle(i)
      return
    }
    if (e.key === '0') { e.preventDefault(); onChange(crit.map(() => false)); return }
    if (e.key === 'Backspace') { e.preventDefault(); onChange(crit.map(() => true)); return }
    onKey?.(e)
  }

  const kept = checks === null && score && score.points !== null && score.points !== undefined
  return (
    <div className="criteria-input" data-criteria-input style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
      <input
        ref={inputRef}
        autoFocus={autoFocus}
        readOnly
        className="grade-score-input"
        value={kept ? `${score.points}` : unknown ? '?' : String(count)}
        onKeyDown={handleKey}
        title="Enter = opslaan · 1-9 = voorwaarde aan/uit · 0 = alles uit · Backspace = alles goed"
        style={{ width: compact ? 48 : undefined, caretColor: 'transparent', cursor: 'default' }}
      />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: compact ? 12 : 14 }}>
        {crit.map((c, i) => {
          const v = kept ? null : base[i]
          return (
            <label key={i} style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer', color: v === false ? '#b91c1c' : v ? '#166534' : '#888' }}
              onMouseDown={e => e.preventDefault()}>
              <input type="checkbox" tabIndex={-1} checked={!!v}
                onChange={() => { toggle(i); inputRef?.current?.focus() }} />
              <kbd style={{ fontSize: 11, border: '1px solid #ccc', borderRadius: 3, padding: '0 4px', color: '#555' }}>{i + 1}</kbd>
              <span style={{ textDecoration: v === false ? 'line-through' : 'none' }}><MathText text={c.name} /></span>
              {c.required && <span style={{ fontSize: 11, color: '#6b3fa0' }}>verplicht</span>}
              {v === null && !kept && <span style={{ fontSize: 11, color: '#c07000' }}>nog nakijken</span>}
            </label>
          )
        })}
        {kept ? (
          <div style={{ fontSize: 12, color: '#888' }}>Geplakt als aantal ({score.points} van {crit.length}). Druk op een cijfer om per voorwaarde na te kijken.</div>
        ) : question.learning_goal ? (
          <div style={{ fontSize: 12, color: passed ? '#166534' : '#b91c1c', fontWeight: 600 }} data-criteria-goal>
            {unknown ? 'Nog niet alles nagekeken' : passed ? '✓ Leerdoel gehaald' : '✗ Leerdoel niet gehaald'}
            <span style={{ fontWeight: 400, color: '#888' }}> (nodig: <MathText text={ruleText(question, route)} />)</span>
          </div>
        ) : null}
      </div>
    </div>
  )
}
