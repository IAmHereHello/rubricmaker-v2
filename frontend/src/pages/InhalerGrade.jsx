import { useState, useEffect, useMemo, useRef } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import * as api from '../api.js'
import ShortcutsButton, { useBindings } from '../components/ShortcutsButton.jsx'
import { comboLabel, matches } from '../utils/shortcuts.js'
import RouteBadge from '../components/RouteBadge.jsx'
import CijferInput from '../components/CijferInput.jsx'
import StarInput from '../components/StarInput.jsx'
import { pyramidLabel } from '../constants.js'
import { BASE, hasVersions, testForVersion } from '../utils/versions.js'
import VersionPicker from '../components/VersionPicker.jsx'
import VersionSwitchDialog from '../components/VersionSwitchDialog.jsx'
import { isApplicableForQuestion, displayCijfer, formatCijfer, calcCijfer, shiftCijfer, formatCijferFormula, gradeLabel, computeGrade, withSessionRoutes } from '../utils/gradingLogic.js'
import MathText from '../components/MathText.jsx'
import { questionTitle, questionLabel } from '../utils/questionTitle.js'
import CriteriaInput, { defaultChecks } from '../components/CriteriaInput.jsx'
import { CriteriaChecks } from '../components/LearningGoals.jsx'
import { criteriaOf } from '../utils/criteria.js'

const GRADE_OPTIONS = [
  { value: 'expert',          label: 'Expert' },
  { value: 'beheerst',        label: 'Beheerst' },
  { value: 'in_ontwikkeling', label: 'In Ontwikkeling' },
]
const GRADE_COLORS = { expert: '#2e7d32', beheerst: '#1a6ecc', in_ontwikkeling: '#c07000' }
const GRADE_BG    = { expert: '#e8f5e9', beheerst: '#e8f0fc', in_ontwikkeling: '#fff3e0' }


export default function InhalerGrade() {
  const { id, studentId } = useParams()
  const navigate = useNavigate()

  const [session, setSession]   = useState(null)
  const [fullTest, setFullTest] = useState(null)   // all versies
  const [student, setStudent]   = useState(null)
  // The student's versie: its own vragen and normering
  const test = useMemo(() => (fullTest ? testForVersion(fullTest, student?.version) : null), [fullTest, student?.version])
  const [scoreMap, setScoreMap] = useState({})
  const [qIdx, setQIdx]         = useState(0)
  const [inputVal, setInputVal] = useState('')
  const [saving, setSaving]     = useState(false)
  const [error, setError]       = useState('')
  const [phase, setPhase]       = useState('loading')  // 'loading' | 'version' | 'grading' | 'review'

  // Review state
  const [manualGrade, setManualGrade] = useState(null)
  const [isManual, setIsManual]       = useState(false)
  const [stars, setStars]             = useState(0)
  const [reviewSaving, setReviewSaving] = useState(false)
  const [editKey, setEditKey] = useState(null)
  const [editVal, setEditVal] = useState('')

  // Opmerking bij de open vraag
  const [commentVal, setCommentVal] = useState('')
  const [showComment, setShowComment] = useState(false)
  const commentInputRef = useRef(null)
  const bindings = useBindings()

  const scoreInputRef = useRef(null)
  const editRef       = useRef(null)

  // ── Load ──────────────────────────────────────────────────────────────────────
  useEffect(() => {
    async function load() {
      try {
        const [sess, sc] = await Promise.all([api.getSession(id), api.getSessionScores(id)])
        const [t, studs] = await Promise.all([
          api.getTest(sess.test_id),
          api.getStudents(sess.class_name),
        ])

        const sm = {}
        for (const s of sc) sm[`${s.question_id}-${s.student_id}`] = s

        const stud = withSessionRoutes(studs, sess).find(s => s.id === parseInt(studentId))
        if (!stud) { setError('Leerling niet gevonden.'); return }

        setSession(sess)
        setFullTest(t)
        setStudent(stud)

        // Already completed → back to inhalers
        if ((sess.student_order || []).includes(stud.id)) {
          navigate('/inhalers', { replace: true })
          return
        }

        // A toets with versies: first choose which versie this inhaler made (any versie of the map)
        const hasPoints = sc.some(x => x.student_id === stud.id && x.points !== null && !x.excluded)
        const chosen = (sess.version_chosen || []).includes(stud.id)
        if (hasVersions(t) && !hasPoints && !chosen) {
          setScoreMap(sm)
          setPhase('version')
          return
        }
        await begin(testForVersion(t, stud.version), stud, sm, sess)
      } catch {
        setError('Fout bij laden.')
      }
    }
    load()
  }, [id, studentId])

  // Start (or resume) grading `stud` on test `t` (one versie).
  async function begin(t, stud, sm, sess) {
        // Find first applicable question without a non-null score (resume point)
        let resumeQ = -1
        for (let i = 0; i < t.questions.length; i++) {
          if (!isApplicableForQuestion(stud, t.questions[i])) continue
          const existing = sm[`${t.questions[i].id}-${stud.id}`]
          if (!existing || existing.points === null) { resumeQ = i; break }
        }

        if (resumeQ === -1) {
          // All applicable questions already graded.
          // Ensure excluded records exist for non-applicable questions so report
          // data is complete for this student.
          for (const q of t.questions) {
            if (isApplicableForQuestion(stud, q)) continue
            const key = `${q.id}-${stud.id}`
            if (!sm[key]) {
              const saved = await api.upsertScore({
                session_id: sess.id,
                student_id: stud.id,
                question_id: q.id,
                points: null,
                excluded: true,
              })
              sm[key] = saved
            }
          }
        }

        setScoreMap(sm)

        if (resumeQ === -1) {
          if (t.grading_method) {
            setPhase('review')
          } else {
            const newOrder = [...(sess.student_order || []), stud.id]
            await api.setSessionOrder(id, { student_order: newOrder })
            navigate('/inhalers', { replace: true })
          }
        } else {
          setQIdx(resumeQ)
          setPhase('grading')
          const existing = sm[`${t.questions[resumeQ].id}-${stud.id}`]
          setInputVal(existing?.points !== null && existing?.points !== undefined ? String(existing.points) : '')
        }
  }

  // Auto-focus score input
  useEffect(() => {
    if (phase === 'grading') {
      scoreInputRef.current?.focus()
      scoreInputRef.current?.select()
    }
  }, [phase, qIdx])

  // Auto-focus inline score edit
  useEffect(() => {
    if (editKey) editRef.current?.focus()
  }, [editKey])

  // ── Derived ───────────────────────────────────────────────────────────────────
  const currentQuestion = test?.questions[qIdx]
  const [checksVal, setChecksVal] = useState(null)   // vakjes of a voorwaarden-vraag
  const checksTouchedRef = useRef(false)
  useEffect(() => {
    if (!currentQuestion || !student) return
    const existing = scoreMap[`${currentQuestion.id}-${student.id}`]
    setChecksVal(defaultChecks(currentQuestion, existing))
    checksTouchedRef.current = false
    setCommentVal(existing?.comment || '')
    setShowComment(false)
  }, [currentQuestion?.id, student?.id])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (showComment) commentInputRef.current?.focus()
  }, [showComment])
  const [versionBusy, setVersionBusy] = useState(false)
  const [versionNotice, setVersionNotice] = useState('')
  const [pendingVersion, setPendingVersion] = useState(null)   // asks "wil je wisselen?"

  // First choice of the versie: no points yet, nothing to ask
  async function chooseVersion(v) {
    if (versionBusy) return
    setVersionBusy(true)
    setError('')
    try {
      await api.switchStudentVersion(id, student.id, v, 'wipe')
      const stud = { ...student, version: v === BASE ? undefined : v }
      setStudent(stud)
      setSession(s => ({ ...s, version_chosen: [...(s.version_chosen || []), stud.id] }))
      await begin(testForVersion(fullTest, v), stud, scoreMap, session)
    } catch {
      setError('Versie opslaan mislukt.')
    } finally {
      setVersionBusy(false)
    }
  }

  const ownPointCount = Object.values(scoreMap).filter(x => x.student_id === student?.id && x.points !== null && !x.excluded).length

  // Switching after the versie was chosen: the popup asks what happens with the points
  async function switchVersion(v, points) {
    if (versionBusy || (student.version || BASE) === v) return
    setVersionBusy(true)
    setError('')
    try {
      if (phase !== 'review') await persistCurrentScore()
      const from = student.version || BASE
      const res = await api.switchStudentVersion(id, student.id, v, points)
      const stud = { ...student, version: v === BASE ? undefined : v }
      setStudent(stud)
      const sc = await api.getSessionScores(id)
      const sm = {}
      for (const x of sc) sm[`${x.question_id}-${x.student_id}`] = x
      setScoreMap(sm)
      const tv = testForVersion(fullTest, v)
      const nr = qid => tv.questions.findIndex(q => q.id === qid) + 1
      const parts = [`${student.name} heeft nu versie ${v} (was ${from}).`]
      if (points === 'wipe') parts.push('De punten zijn gewist.')
      if (res.capped?.length) parts.push(`Afgekapt op de max. punten van versie ${v}: ${res.capped.map(c => `vraag ${nr(c.question_id)} (${c.old} → ${c.new})`).join(', ')}.`)
      if (res.dropped) parts.push(`${res.dropped === 1 ? '1 score viel' : `${res.dropped} scores vielen`} weg (vraag bestaat niet in versie ${v}).`)
      setVersionNotice(parts.join(' '))
      setPhase('loading')
      await begin(tv, stud, sm, session)
    } catch {
      setError('Versie wijzigen mislukt.')
    } finally {
      setVersionBusy(false)
      setPendingVersion(null)
    }
  }

  const prevApplicableIdx = useMemo(() => {
    if (!test || !student) return -1
    for (let i = qIdx - 1; i >= 0; i--) {
      if (isApplicableForQuestion(student, test.questions[i])) return i
    }
    return -1
  }, [test, student, qIdx])

  const isLastApplicable = useMemo(() => {
    if (!test || !student) return true
    for (let i = qIdx + 1; i < test.questions.length; i++) {
      if (isApplicableForQuestion(student, test.questions[i])) return false
    }
    return true
  }, [test, student, qIdx])

  // ── Grading helpers ───────────────────────────────────────────────────────────
  async function persistCurrentScore(advance = false) {
    if (currentQuestion && criteriaOf(currentQuestion)) {
      const key = `${currentQuestion.id}-${student.id}`
      const existing = scoreMap[key]
      const graded = existing && !existing.excluded && existing.points !== null && existing.points !== undefined
      if (!advance && !graded && !checksTouchedRef.current) return
      const comment = commentVal.trim() || null
      let body
      if (checksVal === null) {
        // A pasted count that was not touched only saves a new opmerking
        if (!graded || (existing.comment || null) === comment) return
        body = { points: existing.points, comment }
      } else {
        if (checksVal.some(v => v === null || v === undefined)) return
        body = { points: checksVal.filter(Boolean).length, checks: checksVal, comment }
      }
      setSaving(true)
      try {
        const saved = await api.upsertScore({
          session_id: parseInt(id), student_id: student.id, question_id: currentQuestion.id, excluded: false, ...body,
        })
        setScoreMap(prev => ({ ...prev, [key]: saved }))
      } finally {
        setSaving(false)
      }
      return
    }
    if (!currentQuestion || inputVal === '') return
    const points = parseInt(inputVal, 10)
    if (isNaN(points) || points < 0 || points > currentQuestion.max_score) return
    setSaving(true)
    try {
      const key = `${currentQuestion.id}-${student.id}`
      const saved = await api.upsertScore({
        session_id: parseInt(id),
        student_id: student.id,
        question_id: currentQuestion.id,
        points,
        excluded: false,
        comment: commentVal.trim() || null,
      })
      setScoreMap(prev => ({ ...prev, [key]: saved }))
    } finally {
      setSaving(false)
    }
  }

  // Keys in the punten field (also of a voorwaarden-vraag)
  function handleScoreKey(e) {
    if (e.key === 'Enter' || e.key === 'ArrowRight') handleAdvance()
    else if (e.key === 'ArrowLeft') handleBack()
    else if (matches(e, bindings, 'comment')) { e.preventDefault(); setShowComment(v => !v) }
    else if (matches(e, bindings, 'max')) {
      e.preventDefault()
      const crit = criteriaOf(currentQuestion)
      if (crit) { checksTouchedRef.current = true; setChecksVal(crit.map(() => true)) }
      else setInputVal(String(currentQuestion.max_score))
    }
  }

  async function saveExcludedScore(q) {
    const key = `${q.id}-${student.id}`
    if (scoreMap[key]) return
    const saved = await api.upsertScore({
      session_id: parseInt(id),
      student_id: student.id,
      question_id: q.id,
      points: null,
      excluded: true,
    })
    setScoreMap(prev => ({ ...prev, [key]: saved }))
  }

  async function handleAdvance() {
    await persistCurrentScore(true)

    // Walk forward, auto-saving excluded scores for non-applicable questions
    let nextIdx = qIdx + 1
    while (nextIdx < test.questions.length) {
      const q = test.questions[nextIdx]
      if (isApplicableForQuestion(student, q)) break
      await saveExcludedScore(q)
      nextIdx++
    }

    if (nextIdx >= test.questions.length) {
      if (test.grading_method) {
        setPhase('review')
      } else {
        const newOrder = [...(session.student_order || []), student.id]
        await api.setSessionOrder(id, { student_order: newOrder })
        navigate('/inhalers', { replace: true })
      }
    } else {
      setQIdx(nextIdx)
      const existing = scoreMap[`${test.questions[nextIdx].id}-${student.id}`]
      setInputVal(existing?.points !== null && existing?.points !== undefined ? String(existing.points) : '')
    }
  }

  async function handleBack() {
    await persistCurrentScore()
    if (prevApplicableIdx < 0) return
    setQIdx(prevApplicableIdx)
    const existing = scoreMap[`${test.questions[prevApplicableIdx].id}-${student.id}`]
    setInputVal(existing?.points !== null && existing?.points !== undefined ? String(existing.points) : '')
  }

  // ── Review helpers ────────────────────────────────────────────────────────────
  const computedGrade = useMemo(() => {
    if (!student || !test || phase !== 'review') return null
    return computeGrade(student, test.questions, scoreMap, test.grading_method, test.grade_config, stars)
  }, [student?.id, student?.version, scoreMap, test, phase, stars])

  const displayGrade = isManual ? manualGrade : computedGrade

  function handleSetGrade(grade) {
    setManualGrade(grade)
    setIsManual(grade !== computedGrade)
  }

  function handleSetStars(n) {
    if (isManual && manualGrade) setManualGrade(shiftCijfer(manualGrade, n - stars))
    setStars(n)
  }

  async function startEditScore(q) {
    const key = `${q.id}-${student.id}`
    const sc = scoreMap[key]
    if (sc?.excluded) return
    setEditKey(key)
    setEditVal(sc?.points !== null && sc?.points !== undefined ? String(sc.points) : '')
  }

  async function commitEditScore(q) {
    if (editKey !== `${q.id}-${student.id}`) return
    const pts = parseInt(editVal, 10)
    if (!isNaN(pts) && pts >= 0 && pts <= q.max_score) {
      try {
        const key = `${q.id}-${student.id}`
        const saved = await api.upsertScore({
          session_id: parseInt(id),
          student_id: student.id,
          question_id: q.id,
          points: pts,
          excluded: false,
          comment: scoreMap[key]?.comment ?? null,
        })
        setScoreMap(m => ({ ...m, [key]: saved }))
        if (!isManual) setManualGrade(null)
      } catch {}
    }
    setEditKey(null)
    setEditVal('')
  }

  async function handleReviewConfirm() {
    if (!displayGrade) { setError('Kies een beoordeling.'); return }
    setReviewSaving(true)
    try {
      await api.upsertStudentGrade(parseInt(id), student.id, {
        grade: displayGrade,
        is_manual: isManual,
        review_done: true,
        stars: test.grading_method === 'cijfer' ? stars : 0,
      })
      const newOrder = [...(session.student_order || []), student.id]
      await api.setSessionOrder(id, { student_order: newOrder })
      navigate('/inhalers', { replace: true })
    } catch {
      setError('Opslaan mislukt.')
    } finally {
      setReviewSaving(false)
    }
  }

  // Score rows for review table
  const scoreRows = useMemo(() => {
    if (!student || !test) return []
    return test.questions.map((q, i) => {
      const sc = scoreMap[`${q.id}-${student.id}`]
      return { q, nr: i + 1, excluded: sc?.excluded ?? false, points: sc?.excluded ? null : (sc?.points ?? null) }
    })
  }, [student?.id, student?.version, scoreMap, test])

  const totals = useMemo(() => {
    let scored = 0, max = 0
    for (const row of scoreRows) {
      if (!row.excluded && row.points !== null) scored += row.points
      if (!row.excluded) max += row.q.max_score
    }
    return { scored, max }
  }, [scoreRows])

  // ── Render guards ─────────────────────────────────────────────────────────────
  if (error) return (
    <div className="page">
      <div className="alert alert-error">{error}</div>
      <button className="btn btn-secondary" onClick={() => navigate('/inhalers')}>← Terug</button>
    </div>
  )
  if (!test || !student || phase === 'loading') return <div className="page"><p>Laden...</p></div>

  if (phase === 'version') return (
    <div className="page" style={{ maxWidth: 640, marginLeft: 'auto', marginRight: 'auto' }}>
      {error && <div className="alert alert-error">{error}</div>}
      <div style={{ fontSize: 12, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: 4 }}>
        Inhaler · {session.class_name} · {fullTest.name}
      </div>
      <h1 style={{ marginBottom: 12 }}>{student.name}</h1>
      <div className="card">
        <p style={{ marginBottom: 12 }}>Welke versie heeft {student.name} gemaakt?</p>
        <VersionPicker test={fullTest} value={null} label="" onChange={chooseVersion} disabled={versionBusy} />
      </div>
    </div>
  )

  const progressPct = phase === 'review' ? 100 : Math.round((qIdx / test.questions.length) * 100)
  const switchDialog = pendingVersion && (
    <VersionSwitchDialog name={student.name} from={student.version || BASE} to={pendingVersion} pointCount={ownPointCount}
      busy={versionBusy} onChoose={mode => switchVersion(pendingVersion, mode)} onCancel={() => setPendingVersion(null)} />
  )

  // ── Review render ─────────────────────────────────────────────────────────────
  if (phase === 'review') {
    return (
      <div className="page" style={{ maxWidth: 860, marginLeft: 'auto', marginRight: 'auto' }}>
        {error && <div className="alert alert-error">{error}</div>}
        {switchDialog}
        {versionNotice && <div className="alert alert-warning" style={{ fontSize: 13 }}>{versionNotice}</div>}

        <div style={{ background: '#e0e3ea', borderRadius: 6, height: 6, marginBottom: 20 }}>
          <div style={{ background: '#1e3a5f', borderRadius: 6, height: 6, width: '100%' }} />
        </div>

        <div style={{ fontSize: 12, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: 4 }}>
          Beoordelingsronde · {test.name} · Inhaler
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 20 }}>
          <h1 style={{ margin: 0 }}>{student.name}</h1>
          <RouteBadge route={student.route} />
          <VersionPicker test={fullTest} value={student.version} onChange={v => setPendingVersion(v)} disabled={versionBusy} />
        </div>

        <div className="grade-main" style={{ maxWidth: 640 }}>
          <div className="card" style={{ padding: 0 }}>
            <table style={{ width: '100%', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#f5f7fb' }}>
                  <th style={{ padding: '8px 12px', textAlign: 'left' }}>Vraag</th>
                  <th style={{ padding: '8px 12px', textAlign: 'left' }}>Domein</th>
                  <th style={{ padding: '8px 12px', textAlign: 'left' }}>Niveaulaag</th>
                  <th style={{ padding: '8px 12px', textAlign: 'right' }}>Max</th>
                  <th style={{ padding: '8px 12px', textAlign: 'right' }}>Score</th>
                </tr>
              </thead>
              <tbody>
                {scoreRows.map(row => {
                  const key = `${row.q.id}-${student.id}`
                  const isEditing = editKey === key
                  return (
                    <tr key={row.q.id} style={{ borderTop: '1px solid #eef0f4' }}>
                      <td style={{ padding: '7px 12px', color: '#888' }}>{questionTitle(row.q, row.nr - 1)}</td>
                      <td style={{ padding: '7px 12px' }}>{row.q.domain || '—'}</td>
                      <td style={{ padding: '7px 12px' }}>{pyramidLabel(row.q.pyramid_level)}</td>
                      <td style={{ padding: '7px 12px', textAlign: 'right', color: '#888' }}>{row.q.max_score}</td>
                      <td style={{ padding: '7px 12px', textAlign: 'right' }}>
                        {row.excluded ? (
                          <span className="text-muted">n.v.t.</span>
                        ) : criteriaOf(row.q) ? (
                          <span style={{ fontWeight: 700, color: '#1e3a5f' }}>
                            {row.points !== null ? row.points : '—'}
                            <CriteriaChecks question={row.q} score={scoreMap[key]} />
                          </span>
                        ) : isEditing ? (
                          <input
                            ref={editRef}
                            type="number" min={0} max={row.q.max_score}
                            value={editVal}
                            onChange={e => setEditVal(e.target.value)}
                            onBlur={() => commitEditScore(row.q)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') commitEditScore(row.q)
                              if (e.key === 'Escape') { setEditKey(null); setEditVal('') }
                            }}
                            style={{ width: 60, textAlign: 'right' }}
                          />
                        ) : (
                          <span
                            onClick={() => startEditScore(row.q)}
                            style={{ cursor: 'pointer', fontWeight: 700, color: '#1e3a5f', borderBottom: '1px dashed #aaa', paddingBottom: 1 }}
                            title="Klik om score te bewerken"
                          >
                            {row.points !== null ? row.points : <span className="text-muted">—</span>}
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: '2px solid #dde', background: '#f5f7fb' }}>
                  <td colSpan={3} style={{ padding: '8px 12px', fontWeight: 700 }}>Totaal</td>
                  <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700 }}>{totals.max}</td>
                  <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700 }}>
                    {totals.scored}
                    {totals.max > 0 && (
                      <span className="text-muted" style={{ fontWeight: 400, marginLeft: 6 }}>
                        ({Math.round(totals.scored / totals.max * 100)}%)
                      </span>
                    )}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="card" style={{ marginTop: 12 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: 12 }}>
              Beoordeling
            </div>
            {test.grading_method !== 'cijfer' && totals.max > 0 && (
              <div style={{ fontSize: 13, marginBottom: 12 }}>
                Cijfer: <strong>{formatCijfer(displayCijfer(test, totals.scored, totals.max, null))}</strong>
                <span className="text-muted" style={{ marginLeft: 6, fontSize: 12 }}>(punten / totaal × 9 + 1)</span>
              </div>
            )}

            {test.grading_method === 'cijfer' ? (
              <>
                <StarInput value={stars} onChange={handleSetStars} />
                <CijferInput value={displayGrade} onChange={handleSetGrade} />
              </>
            ) : (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              {GRADE_OPTIONS.map(opt => {
                const active = displayGrade === opt.value
                return (
                  <button
                    key={opt.value}
                    onClick={() => handleSetGrade(opt.value)}
                    style={{
                      padding: '8px 18px', borderRadius: 6, fontWeight: 600, fontSize: 14, cursor: 'pointer',
                      border: active ? `2px solid ${GRADE_COLORS[opt.value]}` : '2px solid #dde',
                      background: active ? GRADE_BG[opt.value] : '#fff',
                      color: active ? GRADE_COLORS[opt.value] : '#555',
                      transition: 'all .15s',
                    }}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            )}
            {isManual && computedGrade && displayGrade !== computedGrade && (
              <div style={{ fontSize: 12, color: '#888', marginBottom: 8 }}>
                Automatisch: <strong>{gradeLabel(computedGrade)}</strong>
                {' · '}
                <button
                  onClick={() => { setManualGrade(null); setIsManual(false) }}
                  style={{ background: 'none', border: 'none', color: '#1a6ecc', cursor: 'pointer', padding: 0, fontSize: 12 }}
                >
                  Herstel automatische beoordeling
                </button>
              </div>
            )}
            {!computedGrade && !displayGrade && (
              <p className="text-muted" style={{ fontSize: 13 }}>Geen automatische beoordeling mogelijk. Kies handmatig.</p>
            )}
          </div>

          <div className="grade-nav-buttons" style={{ marginTop: 16 }}>
            <button className="btn btn-primary" onClick={handleReviewConfirm} disabled={reviewSaving || !displayGrade}>
              {reviewSaving ? 'Opslaan…' : 'Bevestigen ✓'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ── Grading render ────────────────────────────────────────────────────────────
  return (
    <div className="page" style={{ maxWidth: 1040, marginLeft: 'auto', marginRight: 'auto' }}>
      <div className="shortcut-bar"><ShortcutsButton mode="inhaler" criteria={test.questions.some(q => criteriaOf(q))} /></div>
      {error && <div className="alert alert-error">{error}</div>}
      {switchDialog}

      <div style={{ background: '#e0e3ea', borderRadius: 6, height: 6, marginBottom: 20 }}>
        <div style={{
          background: '#1e3a5f', borderRadius: 6, height: 6,
          width: `${progressPct}%`, transition: 'width .3s',
        }} />
      </div>

      <div className="grade-wrap">
        <div className="grade-main">
          <div style={{ fontSize: 12, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: 4 }}>
            Inhaler · {session.class_name}
          </div>
          <div className="grade-student-name">{student.name}</div>
          <div style={{ marginBottom: 16, display: 'flex', gap: 8, alignItems: 'center' }}>
            <RouteBadge route={student.route} />
          <VersionPicker test={fullTest} value={student.version} onChange={v => setPendingVersion(v)} disabled={versionBusy} />
            <span className="grade-progress">
              {questionLabel(currentQuestion, qIdx)} ({qIdx + 1} van {test.questions.length})
            </span>
          </div>

          {versionNotice && <div className="alert alert-warning" style={{ fontSize: 13 }}>{versionNotice}</div>}
          <div className="grade-question-box">
            <div className="grade-question-label">
              {questionLabel(currentQuestion, qIdx)} · {currentQuestion.domain} · {pyramidLabel(currentQuestion.pyramid_level)} · max {currentQuestion.max_score} pt
            </div>
            <div className="grade-question-desc"><MathText text={currentQuestion.description} /></div>
            {currentQuestion.answer && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#888', marginBottom: 4 }}>Modelantwoord</div>
                <div className="grade-answer"><MathText text={currentQuestion.answer} /></div>
              </div>
            )}
          </div>

          <div className="grade-score-row" style={{ marginBottom: showComment ? 8 : undefined }}>
            {criteriaOf(currentQuestion) ? (
              <CriteriaInput inputRef={scoreInputRef} question={currentQuestion} route={student.route}
                checks={checksVal} score={scoreMap[`${currentQuestion.id}-${student.id}`]}
                onChange={c => { checksTouchedRef.current = true; setChecksVal(c) }}
                onKey={handleScoreKey} />
            ) : (<>
            <input
              ref={scoreInputRef}
              type="number"
              className="grade-score-input"
              min={0}
              max={currentQuestion.max_score}
              value={inputVal}
              onChange={e => setInputVal(e.target.value)}
              onKeyDown={handleScoreKey}
            />
            <span className="grade-score-max">/ {currentQuestion.max_score}</span>
            </>)}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowComment(v => !v)} data-comment
              title={`Opmerking toevoegen (${comboLabel(bindings.comment)})`}>
              {commentVal ? '💬 opmerking' : '+ opmerking'}
            </button>
            {saving && <span className="text-muted">Opslaan...</span>}
          </div>

          {showComment && (
            <div style={{ marginBottom: 24 }}>
              <input ref={commentInputRef} type="text" value={commentVal} onChange={e => setCommentVal(e.target.value)}
                placeholder="Opmerking voor deze leerling (optioneel)…" style={{ width: '100%' }}
                onKeyDown={e => {
                  if (e.key === 'Enter') handleAdvance()
                  if (e.key === 'Escape' || (bindings.comment.startsWith('mod+') && matches(e, bindings, 'comment'))) {
                    e.preventDefault()
                    setShowComment(false)
                    scoreInputRef.current?.focus()
                  }
                }} />
            </div>
          )}

          <div className="grade-nav-buttons">
            <button className="btn btn-secondary" onClick={handleBack} disabled={prevApplicableIdx < 0}>
              ← Vorige vraag
            </button>
            <button className="btn btn-primary" onClick={handleAdvance}>
              {isLastApplicable ? 'Afronden ✓' : 'Volgende vraag →'}
            </button>
          </div>
        </div>

        <div className="grade-sidebar">
          <div className="card" style={{ fontSize: 13 }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>{test.name}</div>
            <div className="text-muted">Klas {session.class_name} · Inhaler</div>
            <hr className="divider" />
            {test.questions.map((q, i) => {
              const applicable = isApplicableForQuestion(student, q)
              const sc = scoreMap[`${q.id}-${student.id}`]
              const done = applicable && sc?.points !== null && sc?.points !== undefined
              const isCurrent = i === qIdx
              return (
                <div key={q.id} style={{
                  padding: '3px 0',
                  color: !applicable ? '#ccc' : done ? '#4caf50' : isCurrent ? '#1e3a5f' : '#aaa',
                  fontWeight: isCurrent ? 700 : 400,
                  fontSize: 13,
                  display: 'flex', alignItems: 'center', gap: 4,
                }}>
                  <span style={{ width: 16 }}>
                    {!applicable ? '' : done ? '✓' : isCurrent ? '▶' : ''}
                  </span>
                  <span>{questionTitle(q, i)} {q.domain}</span>
                  {!applicable && <span style={{ fontSize: 11, color: '#bbb' }}>n.v.t.</span>}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
