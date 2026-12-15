import MathText from './MathText.jsx'
import { criteriaOf, isGoalQuestion, ruleText, hasRequiredFail, requiredCount } from '../utils/criteria.js'
// Learning goal display shared by the on-screen student view and the PDF report.
// Inline styles only, so html2canvas renders them the same in the PDF.

const GREEN = '#15803d'
const RED = '#b91c1c'

function Mark({ passed }) {
  return <span style={{ fontWeight: 700, color: passed ? GREEN : RED }}>{passed ? '✓' : '✗'}</span>
}

// Second line under a question: which goal it counts for and the minimum score.
export function GoalRequirement({ question, route, fontSize = 11 }) {
  if (!isGoalQuestion(question)) return null
  return (
    <div style={{ fontSize, color: '#1a6ecc', marginTop: 3 }}>
      Leerdoel: <strong><MathText text={question.learning_goal} /></strong>
      {criteriaOf(question)
        ? <>{' · '}behaald bij: <RuleText question={question} route={route} /></>
        : <>{' · '}behaald bij minimaal {question.learning_goal_threshold} van {question.max_score} punten</>}
    </div>
  )
}

// The rule of a voorwaarden-vraag for one route; without a route, per route when they differ.
export function RuleText({ question, route }) {
  const routes = question.routes || []
  if (route || routes.length <= 1) return <MathText text={ruleText(question, route || routes[0])} />
  const texts = routes.map(r => ruleText(question, r))
  if (texts.every(t => t === texts[0])) return <MathText text={texts[0]} />
  return <>{routes.map((r, i) => <span key={r}>{i > 0 && '; '}{r}: <MathText text={texts[i]} /></span>)}</>
}

// The voorwaarden of a vraag with ✓/✗ per voorwaarde (or only the count when pasted).
export function CriteriaChecks({ question, score, fontSize = 11 }) {
  const crit = criteriaOf(question)
  if (!crit || !score || score.excluded || score.points === null || score.points === undefined) return null
  const checks = Array.isArray(score.checks) && score.checks.length === crit.length ? score.checks : null
  if (!checks) {
    return (
      <div style={{ fontSize, color: '#4b5563', marginTop: 3 }}>
        {score.points} van {crit.length} voorwaarden goed
        {hasRequiredFail(score.checks) && requiredCount(question) > 0 && <span style={{ color: RED }}> (verplichte voorwaarde fout)</span>}
      </div>
    )
  }
  return (
    <div style={{ fontSize, marginTop: 3, display: 'flex', flexWrap: 'wrap', gap: '2px 10px' }}>
      {crit.map((c, i) => (
        <span key={i} style={{ color: checks[i] ? GREEN : checks[i] === false ? RED : '#9ca3af' }}>
          {checks[i] ? '✓' : checks[i] === false ? '✗' : '?'} <MathText text={c.name} />{c.required ? ' (verplicht)' : ''}
        </span>
      ))}
    </div>
  )
}

// Block listing every goal, whether it is achieved and the questions it depends on.
export function GoalSummary({ goals, route, fontSize = 12, showTitle = true }) {
  if (!goals.length) return null
  return (
    <div>
      {showTitle && (
        <div style={{ fontSize: fontSize - 1, fontWeight: 600, color: '#6b7280', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>
          Leerdoelen
        </div>
      )}
      <div style={{ fontSize: fontSize - 1, color: '#6b7280', marginBottom: 8 }}>
        Een leerdoel is behaald als je bij elke opgave van dat leerdoel de minimumscore of de voorwaarden haalt.
      </div>
      {goals.map(g => (
        <div
          key={g.name}
          data-pdf-block
          style={{
            border: `1px solid ${g.achieved ? '#86efac' : '#fca5a5'}`,
            background: g.achieved ? '#f0fdf4' : '#fef2f2',
            borderRadius: 6, padding: '8px 12px', marginBottom: 8, fontSize,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <span style={{
              flexShrink: 0, fontWeight: 700, fontSize: fontSize - 1, borderRadius: 4, padding: '2px 8px',
              background: g.achieved ? '#dcfce7' : '#fee2e2', color: g.achieved ? '#166534' : '#991b1b',
            }}>
              {g.achieved ? '✓ Behaald' : '✗ Niet behaald'}
            </span>
            <strong><MathText text={g.name} /></strong>
          </div>
          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {g.items.map(({ question: q, points, passed, score }) => (
              <div key={q.id} style={{ color: '#374151' }}>
                {criteriaOf(q) ? (
                  <>
                    <MathText text={q.description} />: {points ?? '—'} van {q.max_score} voorwaarden (nodig: <MathText text={ruleText(q, route)} />) <Mark passed={passed} />
                    <CriteriaChecks question={q} score={score} fontSize={fontSize - 2} />
                  </>
                ) : (
                  <><MathText text={q.description} />: {points ?? '—'} van {q.max_score} punten (minimaal {q.learning_goal_threshold}) <Mark passed={passed} /></>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
