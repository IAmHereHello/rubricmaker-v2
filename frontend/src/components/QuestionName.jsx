import MathText from './MathText.jsx'
import { splitMath } from '../utils/mathText.js'

// Vraag label in score tables: its number plus its name (the Omschrijving), formulas
// rendered, graphs left out, at most two lines (full text on hover).
export default function QuestionName({ nr, q }) {
  const text = splitMath(q?.description || '')
    .map(p => p.type === 'graph' ? ' ' : p.type === 'display' ? `$${p.value}$` : p.type === 'inline' ? `$${p.value}$` : p.value)
    .join('').replace(/\s+/g, ' ').trim()
  return (
    <span style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
      <span style={{ color: '#888', fontSize: 12, flexShrink: 0 }}>{nr}.</span>
      <span className="question-name" title={q?.description || ''}><MathText text={text} /></span>
    </span>
  )
}
