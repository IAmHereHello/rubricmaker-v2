import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import * as api from '../api.js'
import { groupSessionsByClass } from '../utils/reportGroups.js'

const NONE = '__none__'
const FILTER_KEY = 'rapporten.levelFilter'
const CLOSED_KEY = 'rapporten.closedClasses'

function readStore(key, fallback) {
  try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v) } catch { return fallback }
}
function writeStore(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* private window: not remembered */ }
}

export default function ReportHome() {
  const [sessions, setSessions] = useState([])
  const [testMap, setTestMap] = useState({})
  const [classLevels, setClassLevels] = useState({})
  const [classNames, setClassNames] = useState([])
  const [error, setError] = useState('')
  const [needsCheck, setNeedsCheck] = useState({})
  const [filter, setFilter] = useState(() => readStore(FILTER_KEY, 'all'))          // 'all' | leerjaar number
  const [closed, setClosed] = useState(() => new Set(readStore(CLOSED_KEY, [])))   // collapsed class names

  useEffect(() => {
    Promise.all([api.getSessions(), api.getTests(), api.getClassLevels().catch(() => ({})), api.getStudents().catch(() => [])])
      .then(([sess, tests, levels, students]) => {
        setSessions(sess)
        const m = {}
        tests.forEach(t => { m[t.id] = t.name })
        setTestMap(m)
        setClassLevels(levels || {})
        setClassNames([...new Set((students || []).map(s => s.class_name))])
      })
      .catch(() => setError('Fout bij laden van rapporten.'))
    api.getNeedsCheck().then(setNeedsCheck).catch(() => {})
  }, [])

  function chooseFilter(value) {
    setFilter(value)
    writeStore(FILTER_KEY, value)
  }

  function toggleClass(name) {
    setClosed(prev => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name); else next.add(name)
      writeStore(CLOSED_KEY, [...next])
      return next
    })
  }

  const { years, noLevel, withLevel } = groupSessionsByClass(sessions, classLevels, classNames)
  const activeFilter = filter !== 'all' && !years.includes(filter) ? 'all' : filter
  const shown = withLevel.filter(g => activeFilter === 'all' || g.leerjaar === activeFilter)

  function checkCount(list) {
    return list.reduce((n, s) => n + (needsCheck[String(s.id)]?.length > 0 ? 1 : 0), 0)
  }

  function renderClass(g, extraClass = '') {
    const open = !closed.has(g.className)
    const toCheck = checkCount(g.sessions)
    return (
      <div key={g.className} className={`level-group${extraClass}`}>
        <button type="button" className="level-group-head" aria-expanded={open} onClick={() => toggleClass(g.className)}>
          <span className="chev">{open ? '▼' : '▶'}</span>
          Klas {g.className}
          <span className="count">({g.sessions.length})</span>
          {g.label && g.label !== String(g.leerjaar) && <span className="count">· {g.label}</span>}
          {toCheck > 0 && <span className="check-tag">{toCheck} te controleren</span>}
        </button>
        {open && (
          <div className="card" style={{ marginBottom: 0 }}>
            <table>
              <thead>
                <tr>
                  <th style={{ width: 110 }}>Datum</th>
                  <th>Toets</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {g.sessions.map(sess => (
                  <tr key={sess.id}>
                    <td>{new Date(sess.created_at).toLocaleDateString('nl-NL')}</td>
                    <td>
                      {testMap[sess.test_id] || sess.test_name || `Toets ${sess.test_id}`}
                      {needsCheck[String(sess.id)]?.length > 0 && (
                        <span className="check-tag">{needsCheck[String(sess.id)].length} te controleren</span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <Link to={`/reports/session/${sess.id}`} className="btn btn-secondary btn-sm">
                        Rapport bekijken →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="page">
      <div className="page-header">
        <h1>Rapporten</h1>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {sessions.length === 0 ? (
        <div className="card"><p className="text-muted">Nog geen sessies beschikbaar.</p></div>
      ) : (
        <>
          {years.length > 0 && (
            <div className="level-filter" role="group" aria-label="Filter op leerjaar">
              <button type="button" className={activeFilter === 'all' ? 'active' : ''} onClick={() => chooseFilter('all')}>Alle</button>
              {years.map(y => (
                <button type="button" key={y} className={activeFilter === y ? 'active' : ''} onClick={() => chooseFilter(y)}>Leerjaar {y}</button>
              ))}
            </div>
          )}

          {activeFilter === 'all' && noLevel.length > 0 && (
            <div className="report-none-block">
              <div className="report-none-title">Geen leerjaar</div>
              {noLevel.map(g => renderClass(g, ' level-group-none'))}
            </div>
          )}

          {shown.map(g => renderClass(g))}
        </>
      )}
    </div>
  )
}
