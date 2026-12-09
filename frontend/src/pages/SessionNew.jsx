import { useState, useEffect } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import * as api from '../api.js'
import GradingModesInfo from '../components/GradingModesInfo.jsx'

export default function SessionNew() {
  const [tests, setTests] = useState([])
  const [students, setStudents] = useState([])
  const [sessions, setSessions] = useState([])
  const [imports, setImports] = useState([])   // lopende scan-imports
  const [testId, setTestId] = useState('')
  const [className, setClassName] = useState('')
  const [gradingMode, setGradingMode] = useState('horizontal')
  const [ticked, setTicked] = useState(['A'])   // versies that occur in this nakijkronde
  const [error, setError] = useState('')
  const navigate = useNavigate()

  useEffect(() => {
    Promise.all([api.getTests(), api.getStudents(), api.getSessions()])
      .then(([t, s, sess]) => {
        setTests(t)
        setStudents(s)
        setSessions(sess)
        if (t.length) setTestId(String(t[0].id))
      })
      .catch(() => setError('Fout bij laden van gegevens.'))
    api.getScanImports().then(setImports).catch(() => {})
  }, [])

  const classes = [...new Set(students.map(s => s.class_name))].sort()
  const chosenTest = tests.find(t => String(t.id) === testId)
  const testVersionList = (chosenTest?.versions || []).length > 1 ? chosenTest.versions : null
  useEffect(() => { setTicked(['A']) }, [testId])
  const toggleVersion = v => setTicked(t => t.includes(v) ? t.filter(x => x !== v) : [...t, v].sort())

  useEffect(() => {
    if (classes.length && !className) setClassName(classes[0])
  }, [classes.join(',')])

  function sessionState(s) {
    if (s.is_opdracht) return s.opdracht_done ? 'complete' : 'grading'
    if (s.total_count === 0 || s.graded_count < s.total_count) return 'grading'
    if (s.has_grading && s.review_count < s.student_count) return 'review'
    return 'complete'
  }

  const inProgress = sessions.filter(s => sessionState(s) !== 'complete')

  async function handleDelete(sess) {
    if (!window.confirm(`Sessie "${sess.test_name} – ${sess.class_name}" verwijderen? Dit kan niet ongedaan worden gemaakt.`)) return
    try {
      await api.deleteSession(sess.id)
      setSessions(prev => prev.filter(s => s.id !== sess.id))
    } catch { setError('Sessie verwijderen mislukt.') }
  }

  async function handleDeleteImport(imp) {
    if (!window.confirm('Deze scan-import verwijderen? De scans gaan weg; punten die je al hebt opgeslagen blijven staan.')) return
    try {
      await api.deleteScanImport(imp.id)
      setImports(prev => prev.filter(i => i.id !== imp.id))
    } catch { setError('Import verwijderen mislukt.') }
  }

  async function start() {
    if (!testId || !className) { setError('Selecteer een toets en een klas.'); return }
    try {
      if (testVersionList && ticked.length === 0) { setError('Vink minimaal één versie aan.'); return }
      const session = await api.createSession({
        test_id: parseInt(testId), class_name: className, grading_mode: gradingMode,
        ...(testVersionList ? { versions: ticked } : {}),
      })
      navigate(gradingMode === 'matrix' ? `/sessions/${session.id}/matrix` : `/sessions/${session.id}/grade`)
    } catch { setError('Sessie starten mislukt.') }
  }

  return (
    <div className="page">
      <div className="page-header">
        <h1>Nakijksessie starten</h1>
        <button className="btn btn-secondary" onClick={() => navigate('/scans/import')} title="Lees ingevulde rubrics van Print rubric in vanuit een scan">Importeer scans</button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {(inProgress.length > 0 || imports.length > 0) && (
        <div className="card" style={{ marginBottom: 24 }}>
          <h2 style={{ fontSize: 15, fontWeight: 600, marginBottom: 14, color: '#1e3a5f' }}>
            Lopende sessies
          </h2>
          <table>
            <thead>
              <tr>
                <th>Datum</th>
                <th>Toets</th>
                <th>Klas</th>
                <th>Voortgang</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {imports.map(imp => (
                <tr key={`scan-${imp.id}`} data-scan-import={imp.id}>
                  <td>{new Date(imp.created_at).toLocaleDateString('nl-NL')}</td>
                  <td>
                    Scan-import
                    <span className="text-muted" style={{ fontSize: 12 }}> · {imp.summary || 'nog geen leerlingen gekoppeld'}</span>
                  </td>
                  <td></td>
                  <td><span style={{ color: '#c07000', fontSize: 13 }}>{imp.done_count} / {imp.total_count} gecontroleerd</span></td>
                  <td style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <Link to={`/scans/import/${imp.id}`} className="btn btn-primary btn-sm">Hervat →</Link>
                    <button className="btn btn-sm" style={{ color: '#b00', background: 'none', border: '1px solid #ddd' }}
                      onClick={() => handleDeleteImport(imp)} title="Import en scans verwijderen">
                      Verwijderen
                    </button>
                  </td>
                </tr>
              ))}
              {inProgress.map(sess => {
                const state = sessionState(sess)
                const notStarted = sess.student_count === 0
                const progressLabel = sess.is_opdracht
                  ? (notStarted ? 'Nog niet gestart' : `${sess.opdracht_complete_count} met eindresultaat`)
                  : state === 'review'
                  ? `Nakijken klaar – beoordelingsronde (${sess.review_count}/${sess.student_count})`
                  : notStarted
                    ? 'Nog niet gestart'
                    : `${sess.graded_count} / ${sess.total_count} beoordeeld`
                const progressColor = state === 'review' ? '#1a6ecc' : '#c07000'
                const resumeUrl = state === 'review'
                  ? `/sessions/${sess.id}/review`
                  : `/sessions/${sess.id}/grade`
                return (
                  <tr key={sess.id}>
                    <td>{new Date(sess.created_at).toLocaleDateString('nl-NL')}</td>
                    <td>
                      {sess.test_name}
                      {sess.is_opdracht && <span className="text-muted" style={{ fontSize: 12 }}> · Grote opdracht</span>}
                      {!sess.is_opdracht && sess.grading_mode === 'vertical' && <span className="text-muted" style={{ fontSize: 12 }}> · per leerling</span>}
                      {!sess.is_opdracht && sess.grading_mode === 'matrix' && <span className="text-muted" style={{ fontSize: 12 }}> · beoordelingen invoeren</span>}
                    </td>
                    <td>{sess.class_name}</td>
                    <td>
                      <span style={{ color: progressColor, fontSize: 13 }}>
                        {progressLabel}
                      </span>
                    </td>
                    <td style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <Link to={resumeUrl} className="btn btn-primary btn-sm">
                        {notStarted ? 'Starten →' : 'Hervat →'}
                      </Link>
                      <button
                        className="btn btn-sm"
                        style={{ color: '#b00', background: 'none', border: '1px solid #ddd' }}
                        onClick={() => handleDelete(sess)}
                        title="Sessie verwijderen"
                      >
                        Verwijderen
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ display: 'flex', gap: 20, alignItems: 'flex-start', flexWrap: 'wrap' }}>
      <div className="card" style={{ maxWidth: 480, flex: '1 1 380px', marginBottom: 0 }}>
        <h2 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, color: '#1e3a5f' }}>
          Nieuwe sessie
        </h2>
        <div className="field" style={{ marginBottom: 16 }}>
          <label>Toets</label>
          <select value={testId} onChange={e => setTestId(e.target.value)}>
            {tests.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        <div className="field" style={{ marginBottom: 16 }}>
          <label>Klas</label>
          <select value={className} onChange={e => setClassName(e.target.value)}>
            {classes.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        {tests.find(t => String(t.id) === testId)?.grading_method === 'opdracht' ? (
          <div className="text-muted" style={{ fontSize: 13, marginBottom: 24 }}>
            Grote opdracht: je kiest de manier van nakijken in het volgende scherm.
          </div>
        ) : (
        <div className="field" style={{ marginBottom: 24 }}>
          <label>Nakijkvolgorde</label>
          <select value={gradingMode} onChange={e => setGradingMode(e.target.value)}>
            <option value="horizontal">Per vraag (A1, B1, C1, A2, B2, …)</option>
            <option value="vertical">Per leerling (A1, A2, A3, B1, B2, …)</option>
            <option value="matrix">Beoordelingen invoeren (al nagekeken, plakken uit Excel)</option>
          </select>
        </div>
        )}
        {testVersionList && chosenTest.grading_method !== 'opdracht' && (
          <div className="field" style={{ marginBottom: 24 }} data-session-versions>
            <label>Welke versies zijn gemaakt?</label>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 4 }}>
              {testVersionList.map(v => (
                <label key={v} style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 400, cursor: 'pointer' }}>
                  <input type="checkbox" checked={ticked.includes(v)} onChange={() => toggleVersion(v)} /> Versie {v}
                </label>
              ))}
            </div>
            <div className="text-muted" style={{ fontSize: 12, marginTop: 4 }}>
              {ticked.length > 1
                ? 'Bij elke leerling kies je de versie voordat je de eerste score invoert.'
                : 'Eén versie: je hoeft per leerling niets te kiezen.'} Inhalers kunnen later elke versie krijgen.
            </div>
          </div>
        )}
        <button className="btn btn-primary" onClick={start} disabled={!testId || !className}>
          Nakijksessie starten →
        </button>
      </div>
      <GradingModesInfo />
      </div>
    </div>
  )
}
