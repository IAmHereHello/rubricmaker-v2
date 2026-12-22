import ShortcutsButton, { useBindings } from '../components/ShortcutsButton.jsx'
import { comboLabel, matches } from '../utils/shortcuts.js'
import CriteriaInput, { defaultChecks } from '../components/CriteriaInput.jsx'
import { criteriaOf } from '../utils/criteria.js'
import { useState, useEffect, useMemo, useRef } from 'react'
import { useParams, Link, useNavigate } from 'react-router-dom'
import * as api from '../api.js'
import RoutePicker from '../components/RoutePicker.jsx'
import VersionPicker from '../components/VersionPicker.jsx'
import { hasVersions, sessionVersions, gradingOf, BASE } from '../utils/versions.js'
import VersionSwitchDialog from '../components/VersionSwitchDialog.jsx'
import { pyramidLabel } from '../constants.js'
import MathText from '../components/MathText.jsx'
import {
  isApplicableForQuestion,
  getOrderedStudents,
  shouldEnterQ1Mode,
  findResumePosition,
  formatCijferFormula,
  getApplicableQuestionIndices,
  findVerticalResume,
  findMissingScores,
  findStaleScores,
  hasPostQ1Scores,
  needsRestEntry,
  isMissingScore,
  withSessionRoutes,
  routeSwitchEffect,
  gradeLabel,
  gradingTest,
  qAt,
  studentQuestions,
} from '../utils/gradingLogic.js'
import { questionTitle, questionLabel } from '../utils/questionTitle.js'

export default function Grade() {
  const { id } = useParams()
  const navigate = useNavigate()

  const [session, setSession] = useState(null)
  const [test, setTest] = useState(null)
  const [students, setStudents] = useState([])
  const [scores, setScores] = useState({})
  const [qIdx, setQIdx] = useState(0)
  const [sIdx, setSIdx] = useState(0)
  const [inputVal, setInputVal] = useState('')
  const [checksVal, setChecksVal] = useState(null)   // vakjes of a voorwaarden-vraag (see CriteriaInput)
  const checksTouchedRef = useRef(false)
  const [commentVal, setCommentVal] = useState('')
  const [showComment, setShowComment] = useState(false)
  const [showPrev, setShowPrev] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [skipNotice, setSkipNotice] = useState('')
  // Up-to-date copy of `scores` for async handlers that read right after saving
  const scoresRef = useRef({})
  // Horizontal mode: missed { qIdx, studentId } pairs to catch up on at the end
  const [fixQueue, setFixQueue] = useState(null)
  const [fixPos, setFixPos] = useState(0)
  // Set while catching up on a switched student's earlier questions (per vraag):
  // { qIdx, studentId, name, qIdxs } = where to continue afterwards
  const [fixReturn, setFixReturn] = useState(null)
  // Route switch in the grading screen
  const [routeBusy, setRouteBusy] = useState(false)
  // Toetsversie of the next student typed in. With more than one versie ticked for this
  // nakijkronde it must be chosen for every student before the first score (null = not yet).
  const [pickVersion, setPickVersion] = useState(null)
  const [pendingSwitch, setPendingSwitch] = useState(null)   // { student, version }: "wil je wisselen?" 
  const versionsRef = useRef({})
  const [routeNotice, setRouteNotice] = useState('')
  // Routes this session keeps from before a route change ({ studentId: route })
  const routeOverridesRef = useRef({})
  // Vertical mode: missed questions already sent back to once (not again if left empty)
  const revisitedRef = useRef(new Set())
  const scoreInputRef = useRef(null)
  const commentInputRef = useRef(null)
  const bindings = useBindings()
  const [askInhaler, setAskInhaler] = useState(false)   // "wordt inhaler?" is showing

  // Q1 type-select state
  const [q1Mode, setQ1Mode] = useState(false)
  const [q1Name, setQ1Name] = useState('')
  const [q1ScoreVal, setQ1ScoreVal] = useState('')
  const [q1Checks, setQ1Checks] = useState(null)       // vakjes when vraag 1 has voorwaarden
  const [q1EditChecks, setQ1EditChecks] = useState(null)
  const [q1Saving, setQ1Saving] = useState(false)
  const q1NameRef = useRef(null)
  const q1ScoreRef = useRef(null)
  const q1AddRef = useRef(null)
  const prevQ1SelectedId = useRef(null)
  const [q1EditingItemId, setQ1EditingItemId] = useState(null)
  const [q1EditScoreVal, setQ1EditScoreVal] = useState('')

  // Vertical mode (per student): which student is open and which of their applicable questions
  const [vStudentId, setVStudentId] = useState(null)
  const [vPos, setVPos] = useState(0)
  const [vName, setVName] = useState('')
  const [vBusy, setVBusy] = useState(false)
  const vNameRef = useRef(null)
  const [switching, setSwitching] = useState(false)

  // ── Initial load ────────────────────────────────────────────────────────────
  useEffect(() => {
    async function load() {
      try {
        const [sess, sc] = await Promise.all([api.getSession(id), api.getSessionScores(id)])
        if (sess.grading_mode === 'matrix') { navigate(`/sessions/${id}/matrix`, { replace: true }); return }
        const [t, studs] = await Promise.all([
          api.getTest(sess.test_id),
          api.getStudents(sess.class_name),
        ])

        const scoreMap = {}
        for (const s of sc) scoreMap[`${s.question_id}-${s.student_id}`] = s

        routeOverridesRef.current = sess.student_routes || {}
        versionsRef.current = sess.student_versions || {}
        const sortedStuds = withSessionRoutes(studs, sess).sort((a, b) => a.name.localeCompare(b.name, 'nl'))

        setSession(sess)
        setTest(gradingTest(t))   // per vraag walks vraag numbers over all versies
        setStudents(sortedStuds)
        scoresRef.current = scoreMap
        setScores(scoreMap)
        enterMode(sess, t, sortedStuds, scoreMap)
      } catch {
        setError('Fout bij laden van sessie.')
      }
    }
    load()
  }, [id])

  // Open the right place in the session for its grading mode (on load and after switching).
  function enterMode(sess, t, studs, scoreMap) {
    setQ1Mode(false)
    setQ1Name('')
    setQ1ScoreVal('')
    setQ1EditingItemId(null)
    setVStudentId(null)
    setVPos(0)
    setVName('')
    setFixQueue(null)
    setFixPos(0)
    setFixReturn(null)
    setQIdx(0)
    setSIdx(0)
    setDone(false)
    revisitedRef.current = new Set()

    if (sess.grading_mode === 'vertical') {
      const orderedStuds = (sess.student_order || []).length ? getOrderedStudents(sess, studs) : []
      const resume = findVerticalResume(t, orderedStuds, scoreMap)
      if (resume) {
        setVStudentId(resume.studentId)
        setVPos(resume.pos)
      } else if (sess.stack_closed) {
        setDone(true)
      }
    } else if (shouldEnterQ1Mode(sess, t, scoreMap) || needsRestEntry(sess, t, studs, scoreMap)) {
      setQ1Mode(true)
    } else {
      const orderedStuds = getOrderedStudents(sess, studs)
      const [rqIdx, rsIdx] = findResumePosition(t, orderedStuds, scoreMap)
      if (rqIdx >= t.questions.length) {
        const missing = findMissingScores(t, orderedStuds, scoreMap)
        if (missing.length) setFixQueue(missing)
        else setDone(true)
      } else {
        setQIdx(rqIdx)
        setSIdx(rsIdx)
      }
    }
  }

  // A student without any points in this nakijkronde: take them out of the stack, they
  // become an inhaler (Inhalers page). Then continue where grading is open.
  const hasPoints = st => !!st && Object.values(scores).some(sc => sc.student_id === st.id && !sc.excluded && sc.points !== null && sc.points !== undefined)

  async function handleMakeInhaler(student) {
    if (routeBusy || saving) return
    setError('')
    try {
      const res = await api.makeInhaler(id, student.id)
      const updated = { ...session, student_order: res.student_order, dismissed_inhalers: res.dismissed_inhalers }
      const scoreMap = Object.fromEntries(Object.entries(scoresRef.current).filter(([, sc]) => sc.student_id !== student.id))
      scoresRef.current = scoreMap
      setScores(scoreMap)
      setSession(updated)
      setInputVal('')
      enterMode(updated, test, students, scoreMap)
      setSkipNotice(`${student.name} is inhaler voor deze toets en staat nu bij Inhalers.`)
    } catch (e) {
      setError(api.errorText(e, 'Inhaler maken mislukt.'))
    }
  }

  // Switch between per vraag and per leerling. All scores stay; a typed score is saved first.
  async function switchMode(mode) {
    if (switching || !session || session.grading_mode === mode) return
    setSwitching(true)
    try {
      if (!q1Mode) await persistScore()
      if (mode === 'matrix') {
        await api.setSessionMode(id, mode)
        navigate(`/sessions/${id}/matrix`)
        return
      }
      const updated = await api.setSessionMode(id, mode)
      const fresh = await refreshStudents()
      setSession(updated)
      setSkipNotice('')
      enterMode(updated, test, fresh, scoresRef.current)
    } catch {
      setError('Wisselen mislukt.')
    } finally {
      setSwitching(false)
    }
  }

  // ── Derived state (regular mode) ─────────────────────────────────────────────
  const orderedStudents = useMemo(
    () => getOrderedStudents(session, students),
    [session?.student_order, students]
  )

  const isVertical = session?.grading_mode === 'vertical'
  const vStudent = useMemo(() => students.find(s => s.id === vStudentId) ?? null, [students, vStudentId])
  const vQIndices = useMemo(() => getApplicableQuestionIndices(test, vStudent), [test, vStudent])

  const fixItem = fixQueue ? fixQueue[fixPos] : null
  // Index of the open vraag number (qIdx in horizontal mode)
  const curQIdx = fixItem ? fixItem.qIdx : isVertical ? (vQIndices[vPos] ?? 0) : qIdx
  // Vraag number i applies to student s: their versie has it and it is in their route
  const appl = (s, i) => { const q = qAt(test, i, s); return !!q && isApplicableForQuestion(s, q) }

  const applicableStudents = useMemo(() => {
    if (!test || curQIdx >= (test.questions?.length || 0)) return []
    return orderedStudents.filter(s => appl(s, curQIdx))
  }, [orderedStudents, test, curQIdx])  // eslint-disable-line react-hooks/exhaustive-deps

  const currentStudent = fixItem
    ? students.find(s => s.id === fixItem.studentId)
    : isVertical ? vStudent : applicableStudents[sIdx]
  // The vraag of the current student's own versie
  const currentQuestion = qAt(test, curQIdx, currentStudent)
  // Versies ticked for this nakijkronde; the versie to give the next student typed in
  const ticked = test && session ? sessionVersions(session, test) : [BASE]
  const mustPick = !!test && hasVersions(test) && ticked.length > 1
  const effPick = mustPick ? pickVersion : ticked[0]

  const scoreKey = (qid, sid) => `${qid}-${sid}`

  // Auto-clear skip notice after 5 seconds
  useEffect(() => {
    if (!skipNotice) return
    const t = setTimeout(() => setSkipNotice(''), 5000)
    return () => clearTimeout(t)
  }, [skipNotice])

  // ── Derived state (Q1 mode) ──────────────────────────────────────────────────
  const q1AvailableStudents = useMemo(() => {
    if (!q1Mode || !students.length) return []
    const addedIds = new Set(session?.student_order || [])
    return students.filter(s => !addedIds.has(s.id))
  }, [q1Mode, students, session?.student_order])

  const q1SelectedStudent = useMemo(() => {
    if (!q1Name.trim()) return null
    const needle = q1Name.trim().toLowerCase()
    return q1AvailableStudents.find(s => s.name.toLowerCase() === needle) ?? null
  }, [q1Name, q1AvailableStudents])

  const q1EnteredList = useMemo(() => {
    if (!q1Mode || !test) return []
    return (session?.student_order || [])
      .map(sid => {
        const stud = students.find(s => s.id === sid)
        const q1 = qAt(test, 0, stud)
        const sc = q1 ? scores[scoreKey(q1.id, sid)] : null
        return stud ? { id: sid, name: stud.name, points: sc?.points ?? null, excluded: sc?.excluded ?? false } : null
      })
      .filter(Boolean)
  }, [q1Mode, session?.student_order, students, scores, test])

  // ── Derived state (vertical name-pick) ───────────────────────────────────────
  const vAvailableStudents = useMemo(() => {
    if (!isVertical) return []
    const addedIds = new Set(session?.student_order || [])
    return students.filter(s => !addedIds.has(s.id))
  }, [isVertical, students, session?.student_order])

  const vSelectedStudent = useMemo(() => {
    if (!vName.trim()) return null
    const needle = vName.trim().toLowerCase()
    return vAvailableStudents.find(s => s.name.toLowerCase() === needle) ?? null
  }, [vName, vAvailableStudents])
  // Typed name of a student already in the stack: offer to open them again
  const vEnteredMatch = useMemo(() => {
    if (!vName.trim() || vSelectedStudent) return null
    const needle = vName.trim().toLowerCase()
    const inStack = new Set(session?.student_order || [])
    return students.find(s => inStack.has(s.id) && s.name.toLowerCase() === needle) ?? null
  }, [vName, vSelectedStudent, students, session?.student_order])

  const vEnteredList = useMemo(() => {
    if (!isVertical || !test) return []
    return (session?.student_order || [])
      .map(sid => {
        const stud = students.find(s => s.id === sid)
        if (!stud) return null
        const idxs = getApplicableQuestionIndices(test, stud)
        const complete = idxs.every(i => {
          const sc = scores[scoreKey(qAt(test, i, stud).id, sid)]
          return sc && (sc.points !== null && sc.points !== undefined)
        })
        return { id: sid, name: stud.name, complete }
      })
      .filter(Boolean)
  }, [isVertical, session?.student_order, students, scores, test])

  // ── Effects ──
  // Vertical: focus the name input whenever we are (back) in the name-pick phase
  useEffect(() => {
    if (isVertical && test && !vStudentId && !done) vNameRef.current?.focus()
  }, [isVertical, test, vStudentId, done])

  // Vertical: auto-select the last remaining student
  useEffect(() => {
    if (isVertical && !vStudentId && vAvailableStudents.length === 1) {
      setVName(vAvailableStudents[0].name)
    }
  }, [isVertical, vStudentId, vAvailableStudents])
  // ── Effects (continued) ──────────────────────────────────────────
  // Sync input value when student/question changes (regular mode)
  useEffect(() => {
    if (!currentQuestion || !currentStudent) return
    const existing = scores[scoreKey(currentQuestion.id, currentStudent.id)]
    setInputVal(
      existing && existing.points !== null && existing.points !== undefined
        ? String(existing.points)
        : ''
    )
    setChecksVal(defaultChecks(currentQuestion, existing))
    checksTouchedRef.current = false
    setCommentVal(existing?.comment || '')
    setShowComment(false)
    setAskInhaler(false)
  }, [qIdx, sIdx, currentQuestion?.id, currentStudent?.id, currentStudent?.version])

  // Focus the comment input when it's opened
  useEffect(() => {
    if (showComment) commentInputRef.current?.focus()
  }, [showComment])

  // Auto-focus score input when student/question changes (regular mode)
  useEffect(() => {
    if (!q1Mode && currentQuestion && currentStudent) {
      scoreInputRef.current?.focus()
      scoreInputRef.current?.select()
    }
  }, [q1Mode, qIdx, sIdx, currentQuestion?.id, currentStudent?.id])

  // Auto-focus name input when Q1 mode activates
  useEffect(() => {
    if (q1Mode) q1NameRef.current?.focus()
  }, [q1Mode])

  // Auto-focus the relevant input when a valid student is selected in Q1 mode
  useEffect(() => {
    const newId = q1SelectedStudent?.id ?? null
    if (newId !== null && newId !== prevQ1SelectedId.current) {
      setQ1Checks(null)
      const applicable = (test?.questions[0]?.routes || []).includes(q1SelectedStudent?.route)
      if (applicable) {
        q1ScoreRef.current?.focus()
        q1ScoreRef.current?.select()
      } else {
        q1AddRef.current?.focus()
      }
    }
    prevQ1SelectedId.current = newId
  }, [q1SelectedStudent?.id])

  // Auto-select the last remaining student in Q1 mode
  useEffect(() => {
    if (q1Mode && q1AvailableStudents.length === 1) {
      setQ1Name(q1AvailableStudents[0].name)
    }
  }, [q1Mode, q1AvailableStudents])

  // ── Helpers ──────────────────────────────────────────────────────────────────
  function putScore(key, saved) {
    scoresRef.current = { ...scoresRef.current, [key]: saved }
    setScores(scoresRef.current)
  }

  // Routes can be changed on the Leerlingen page while grading; reload them at each checkpoint.
  async function refreshStudents() {
    try {
      const fresh = withSessionRoutes(
        await api.getStudents(session.class_name),
        { student_routes: routeOverridesRef.current, student_versions: versionsRef.current },
      ).sort((a, b) => a.name.localeCompare(b.name, 'nl'))
      setStudents(fresh)
      return fresh
    } catch {
      return students
    }
  }

  // After a route change: mark scores of questions outside the new route as n.v.t. (the
  // points are kept) and return the questions of the new route that still need a score.
  async function checkRouteChanges(stack) {
    for (const { question, student, score } of findStaleScores(test, stack, scoresRef.current)) {
      const saved = await api.upsertScore({
        session_id: parseInt(id),
        student_id: student.id,
        question_id: question.id,
        points: score.points,
        excluded: true,
        comment: score.comment ?? null,
      })
      putScore(scoreKey(question.id, student.id), saved)
    }
    return findMissingScores(test, stack, scoresRef.current)
  }

  // Horizontal mode reached the last question: catch up on missed questions before finishing.
  async function finishHorizontal(order) {
    const fresh = await refreshStudents()
    const missing = await checkRouteChanges(getOrderedStudents({ student_order: order }, fresh))
    if (missing.length) {
      setFixPos(0)
      setFixQueue(missing)
    } else {
      setDone(true)
    }
  }

  function questionList(qIdxs) {
    const nrs = [...new Set(qIdxs)].sort((a, b) => a - b).map(i => i + 1)
    return nrs.length === 1 ? `vraag ${nrs[0]}` : `vragen ${nrs.slice(0, -1).join(', ')} en ${nrs[nrs.length - 1]}`
  }
  // advance: Enter / Volgende. Untouched vakjes of an ungraded voorwaarden-vraag are only saved then.
  async function persistScore(advance = false) {
    if (currentQuestion && currentStudent && criteriaOf(currentQuestion)) return persistChecks(advance)
    if (!currentQuestion || !currentStudent || inputVal === '') return
    const points = parseInt(inputVal, 10)
    if (isNaN(points) || points < 0 || points > currentQuestion.max_score) return

    setSaving(true)
    try {
      const saved = await api.upsertScore({
        session_id: parseInt(id),
        student_id: currentStudent.id,
        question_id: currentQuestion.id,
        points,
        excluded: false,
        comment: commentVal.trim() || null,
      })
      putScore(scoreKey(currentQuestion.id, currentStudent.id), saved)
    } finally {
      setSaving(false)
    }
  }

  // Voorwaarden-vraag: save the vakjes (a pasted count that was not touched only saves a new opmerking)
  async function persistChecks(advance) {
    const key = scoreKey(currentQuestion.id, currentStudent.id)
    const existing = scoresRef.current[key]
    const graded = existing && !existing.excluded && existing.points !== null && existing.points !== undefined
    if (!advance && !graded && !checksTouchedRef.current) return
    const comment = commentVal.trim() || null
    let body
    if (checksVal === null) {
      if (!existing || existing.points === null || existing.points === undefined) return
      if ((existing.comment || null) === comment) return
      body = { points: existing.points, comment }
    } else {
      if (checksVal.some(v => v === null || v === undefined)) return
      body = { checks: checksVal, points: checksVal.filter(Boolean).length, comment }
    }
    setSaving(true)
    try {
      const saved = await api.upsertScore({
        session_id: parseInt(id), student_id: currentStudent.id, question_id: currentQuestion.id, excluded: false, ...body,
      })
      putScore(key, saved)
    } finally {
      setSaving(false)
    }
  }

  function toggleComment() {
    setShowComment(v => !v)
  }

  // Keys in the punten field (also of a voorwaarden-vraag)
  function handleScoreKey(e) {
    if (e.key === 'Enter' || e.key === 'ArrowRight') { isLastStudent ? handleNextQuestion() : handleNext(); return }
    if (e.key === 'ArrowLeft') { handlePrev(); return }
    if (matches(e, bindings, 'comment')) { e.preventDefault(); toggleComment() }
    else if (matches(e, bindings, 'max')) {
      e.preventDefault()
      const crit = criteriaOf(currentQuestion)
      if (crit) { checksTouchedRef.current = true; setChecksVal(crit.map(() => true)) }
      else setInputVal(String(currentQuestion.max_score))
    }
    else if (matches(e, bindings, 'inhaler')) { e.preventDefault(); if (canBeInhaler) setAskInhaler(true) }
    else if (matches(e, bindings, 'names')) { e.preventDefault(); if (canGoToNames && !saving) backToVNames() }
  }

  // Keys in the punten field of vraag 1 (typing in the stack)
  function handleQ1ScoreKey(e, q1) {
    if (e.key === 'Enter') handleQ1Submit()
    else if (matches(e, bindings, 'max')) {
      e.preventDefault()
      const crit = criteriaOf(q1)
      if (crit) setQ1Checks(crit.map(() => true))
      else setQ1ScoreVal(String(q1.max_score))
    }
  }

  // Vraag number qi: n.v.t. rows for students whose versie has it outside their route
  async function createExcludedScores(qi, allStudents) {
    for (const s of allStudents) {
      const question = qAt(test, qi, s)
      if (!question || isApplicableForQuestion(s, question)) continue
      const key = scoreKey(question.id, s.id)
      if (!scoresRef.current[key]) {
        const saved = await api.upsertScore({
          session_id: parseInt(id),
          student_id: s.id,
          question_id: question.id,
          points: null,
          excluded: true,
        })
        putScore(key, saved)
      }
    }
  }

  async function createExcludedForStudent(student) {
    for (const q of studentQuestions(test, student)) {
      if (isApplicableForQuestion(student, q)) continue
      const key = scoreKey(q.id, student.id)
      if (!scoresRef.current[key]) {
        const saved = await api.upsertScore({
          session_id: parseInt(id),
          student_id: student.id,
          question_id: q.id,
          points: null,
          excluded: true,
        })
        putScore(key, saved)
      }
    }
  }

  // ── Vertical handlers ────────────────────────────────────────────────────────
  async function closeStack(order) {
    const updated = await api.setSessionOrder(id, { student_order: order, stack_closed: true })
    setSession(updated)
    setDone(true)
  }

  async function finishVStudent(student, order) {
    const fresh = await refreshStudents()
    const stack = order.map(sid => fresh.find(s => s.id === sid)).filter(Boolean)
    await createExcludedForStudent(fresh.find(s => s.id === student.id) ?? student)
    const allMissing = await checkRouteChanges(stack)
    const curPos = order.indexOf(student.id)
    const missing = allMissing
      .filter(m => order.indexOf(m.studentId) <= curPos)
      .filter(m => !revisitedRef.current.has(`${m.qIdx}-${m.studentId}`))
    // Students later in the stack with open questions (after switching from per vraag):
    // simply continue with the next one, after any route-change catch-up below
    const nextResume = findVerticalResume(test, stack.filter(s => order.indexOf(s.id) > curPos), scoresRef.current)
    if (!missing.length && nextResume) {
      setVStudentId(nextResume.studentId)
      setVPos(nextResume.pos)
      return
    }
    if (missing.length) {
      // Go back to the missed questions (this student's first) before the next student
      const targetId = missing.some(m => m.studentId === student.id) ? student.id : missing[0].studentId
      const target = fresh.find(s => s.id === targetId)
      const targetMissing = missing.filter(m => m.studentId === targetId)
      targetMissing.forEach(m => revisitedRef.current.add(`${m.qIdx}-${m.studentId}`))
      setSkipNotice(`${target.name} heeft nog ${questionList(targetMissing.map(m => m.qIdx))} open. ${targetMissing.length === 1 ? 'Die komt' : 'Die komen'} nu eerst.`)
      setVStudentId(targetId)
      setVPos(getApplicableQuestionIndices(test, target).indexOf(targetMissing[0].qIdx))
      return
    }
    // A stack closed earlier (e.g. per vraag before switching) gets no new students
    const closing = order.length >= students.length || session?.stack_closed
    // Before closing: an earlier student left half-way (Naar namenlijst) comes first
    const earlier = closing
      ? findVerticalResume(test, stack.filter(s => s.id !== student.id && !revisitedRef.current.has(`v-${s.id}`)), scoresRef.current)
      : null
    if (earlier) {
      revisitedRef.current.add(`v-${earlier.studentId}`)
      const st = stack.find(s => s.id === earlier.studentId)
      setSkipNotice(`${st?.name || 'Een leerling'} is nog niet af. Die komt nu eerst.`)
      setVStudentId(earlier.studentId)
      setVPos(earlier.pos)
      return
    }
    setVStudentId(null)
    setVPos(0)
    if (closing) await closeStack(order)
  }

  async function handleVPick() {
    if (vBusy || !vSelectedStudent) return
    setVBusy(true)
    try {
      const fresh = await refreshStudents()
      let student = fresh.find(s => s.id === vSelectedStudent.id) ?? vSelectedStudent
      if (hasVersions(test) && !effPick) { setError(`Kies eerst de versie van ${student.name}.`); return }
      if (!(await applyPickedVersion(student))) return
      if (hasVersions(test)) student = { ...student, version: effPick === BASE ? undefined : effPick }
      if (mustPick) setPickVersion(null)
      const newOrder = [...(session.student_order || []), student.id]
      const updated = await api.setSessionOrder(id, { student_order: newOrder })
      setSession(updated)
      setVName('')
      if (getApplicableQuestionIndices(test, student).length === 0) {
        setSkipNotice(`${student.name} heeft geen vragen voor deze route en is overgeslagen.`)
        await finishVStudent(student, newOrder)
      } else {
        setVPos(0)
        setVStudentId(student.id)
      }
    } catch {
      setError('Opslaan mislukt.')
    } finally {
      setVBusy(false)
    }
  }

  // Open a student already in the stack again (to change scores): at their first open
  // vraag, or at the first vraag when they are complete. Scores are saved as you go.
  function openVStudent(studentId) {
    if (vBusy) return
    const student = students.find(s => s.id === studentId)
    if (!student) return
    const idxs = getApplicableQuestionIndices(test, student)
    if (!idxs.length) { setSkipNotice(`${student.name} heeft geen vragen voor deze route.`); return }
    const open = idxs.findIndex(i => {
      const sc = scores[scoreKey(qAt(test, i, student).id, student.id)]
      return !sc || sc.points === null || sc.points === undefined
    })
    setVName('')
    setVPos(open === -1 ? 0 : open)
    setVStudentId(student.id)
  }

  // Per leerling: back to the name list (this vraag's score is saved first)
  async function backToVNames() {
    await persistScore()
    setVStudentId(null)
    setVPos(0)
  }

  async function handleEndVStack() {
    if (!(session?.student_order?.length)) return
    await closeStack(session.student_order)
  }

  // ── Q1 handlers ──────────────────────────────────────────────────────────────
  async function handleQ1Submit() {
    if (q1Saving || !q1SelectedStudent || !test?.questions[0]) return
    if (hasVersions(test) && !effPick) { setError(`Kies eerst de versie van ${q1SelectedStudent.name}.`); return }
    const q1 = qAt(test, 0, { ...q1SelectedStudent, version: effPick || undefined })
    if (!q1) return
    const q1Crit = criteriaOf(q1)
    const checks = q1Crit ? (q1Checks && q1Checks.length === q1Crit.length ? q1Checks : q1Crit.map(() => true)) : null
    const points = checks ? checks.filter(Boolean).length : parseInt(q1ScoreVal, 10)
    if (isNaN(points) || points < 0 || points > q1.max_score) return

    setQ1Saving(true)
    if (!(await applyPickedVersion(q1SelectedStudent))) { setQ1Saving(false); return }

    const saved = await api.upsertScore({
      session_id: parseInt(id),
      student_id: q1SelectedStudent.id,
      question_id: q1.id,
      points,
      excluded: false,
      ...(checks ? { checks } : {}),
    })
    putScore(scoreKey(q1.id, q1SelectedStudent.id), saved)
    setQ1Checks(null)
    if (mustPick) setPickVersion(null)

    const newOrder = [...(session.student_order || []), q1SelectedStudent.id]
    const updated = await api.setSessionOrder(id, { student_order: newOrder })
    setSession(updated)

    setQ1Saving(false)
    setQ1Name('')
    setQ1ScoreVal('')

    if (newOrder.length >= students.length) {
      await finishQ1(newOrder)
    } else {
      q1NameRef.current?.focus()
    }
  }

  async function handleQ1AddToStack() {
    if (q1Saving || !q1SelectedStudent || !test?.questions[0]) return
    if (hasVersions(test) && !effPick) { setError(`Kies eerst de versie van ${q1SelectedStudent.name}.`); return }
    const q1 = qAt(test, 0, { ...q1SelectedStudent, version: effPick || undefined })

    setQ1Saving(true)
    if (!(await applyPickedVersion(q1SelectedStudent))) { setQ1Saving(false); return }

    if (q1) {
      const saved = await api.upsertScore({
        session_id: parseInt(id),
        student_id: q1SelectedStudent.id,
        question_id: q1.id,
        points: null,
        excluded: true,
      })
      putScore(scoreKey(q1.id, q1SelectedStudent.id), saved)
    }
    if (mustPick) setPickVersion(null)

    const newOrder = [...(session.student_order || []), q1SelectedStudent.id]
    const updated = await api.setSessionOrder(id, { student_order: newOrder })
    setSession(updated)

    setQ1Saving(false)
    setQ1Name('')
    setQ1ScoreVal('')

    if (newOrder.length >= students.length) {
      await finishQ1(newOrder)
    } else {
      q1NameRef.current?.focus()
    }
  }

  async function finishQ1(newStudentOrder) {
    const ordered = newStudentOrder
      .map(sid => students.find(s => s.id === sid))
      .filter(Boolean)

    // Ensure excluded Q1 scores exist for any non-applicable students in the stack
    await createExcludedScores(0, ordered)

    // The stack is complete: students not entered now are inhalers (also after switching modes)
    const updated = await api.setSessionOrder(id, { student_order: newStudentOrder, stack_closed: true })
    setSession(updated)

    setQ1Mode(false)

    // Coming from per leerling: part of the stack already has later questions graded
    if (hasPostQ1Scores(test, scoresRef.current)) {
      const fresh = await refreshStudents()
      const stack = getOrderedStudents(updated, fresh)
      const [rqIdx, rsIdx] = findResumePosition(test, stack, scoresRef.current)
      if (rqIdx >= test.questions.length) {
        await finishHorizontal(newStudentOrder)
      } else {
        setQIdx(rqIdx)
        setSIdx(rsIdx)
      }
      return
    }

    if (test.questions.length <= 1) {
      await finishHorizontal(newStudentOrder)
      return
    }

    let startQIdx = 1
    const skippedIndices = []

    while (startQIdx < test.questions.length) {
      const applicable = ordered.filter(s => appl(s, startQIdx))
      if (applicable.length > 0) break
      skippedIndices.push(startQIdx)
      await createExcludedScores(startQIdx, ordered)
      startQIdx++
    }

    if (skippedIndices.length > 0) {
      const routeNames = [...new Set(
        skippedIndices.flatMap(qi => test.questions[qi]?.routes || [])
      )].join('/')
      setSkipNotice(
        skippedIndices.length === 1
          ? `${questionLabel(test.questions[skippedIndices[0]], skippedIndices[0])} overgeslagen: geen leerlingen met route ${routeNames} in de stapel.`
          : `Vragen ${skippedIndices.map(qi => questionTitle(test.questions[qi], qi)).join(', ')} overgeslagen: geen leerlingen met de betreffende routes in de stapel.`
      )
    }

    if (startQIdx >= test.questions.length) {
      await finishHorizontal(newStudentOrder)
      return
    }

    setQIdx(startQIdx)
    setSIdx(0)
  }

  async function handleEndQ1() {
    if (!(session?.student_order?.length)) return
    await finishQ1(session.student_order)
  }

  function startQ1EditItem(item) {
    const q1 = qAt(test, 0, students.find(s => s.id === item.id))
    setQ1EditChecks(criteriaOf(q1) ? defaultChecks(q1, scoresRef.current[scoreKey(q1.id, item.id)]) : null)
    setQ1EditingItemId(item.id)
    setQ1EditScoreVal(item.points !== null ? String(item.points) : '')
  }

  async function saveQ1EditItem(item) {
    if (!test?.questions[0]) return
    const stud = students.find(s => s.id === item.id)
    const q1 = qAt(test, 0, stud)
    if (!q1) { setQ1EditingItemId(null); return }
    if (criteriaOf(q1)) {
      if (q1EditChecks && !q1EditChecks.some(v => v === null || v === undefined)) {
        const saved = await api.upsertScore({
          session_id: parseInt(id), student_id: item.id, question_id: q1.id,
          points: q1EditChecks.filter(Boolean).length, excluded: false, checks: q1EditChecks,
        })
        putScore(scoreKey(q1.id, item.id), saved)
      }
      setQ1EditingItemId(null)
      return
    }
    const pts = parseInt(q1EditScoreVal, 10)
    if (!isNaN(pts) && pts >= 0 && pts <= q1.max_score) {
      const saved = await api.upsertScore({
        session_id: parseInt(id),
        student_id: item.id,
        question_id: q1.id,
        points: pts,
        excluded: false,
      })
      putScore(scoreKey(q1.id, item.id), saved)
    }
    setQ1EditingItemId(null)
  }

  // ── Regular navigation ───────────────────────────────────────────────────────
  async function handlePrev() {
    await persistScore()
    if (fixQueue) {
      if (fixPos > 0) setFixPos(p => p - 1)
      return
    }
    if (isVertical) {
      if (vPos > 0) setVPos(p => p - 1)
      return
    }
    if (sIdx > 0) {
      setSIdx(s => s - 1)
    } else if (qIdx > 0) {
      let prevQIdx = qIdx - 1
      while (prevQIdx > 0) {
        const applicable = orderedStudents.filter(s => appl(s, prevQIdx))
        if (applicable.length > 0) break
        prevQIdx--
      }
      const prevApplicable = orderedStudents.filter(s => appl(s, prevQIdx))
      setQIdx(prevQIdx)
      setSIdx(Math.max(0, prevApplicable.length - 1))
    }
  }

  async function handleNext() {
    await persistScore(true)
    if (fixQueue) {
      if (fixPos < fixQueue.length - 1) setFixPos(p => p + 1)
      return
    }
    if (isVertical) {
      if (vPos < vQIndices.length - 1) setVPos(p => p + 1)
      return
    }
    if (sIdx < applicableStudents.length - 1) setSIdx(s => s + 1)
  }

  async function handleNextQuestion() {
    await persistScore(true)
    if (fixQueue) {
      setFixQueue(null)
      if (fixReturn) {
        // Done with the switched student's earlier questions: continue where we were
        const ret = fixReturn
        setFixReturn(null)
        await resumeAt(ret, await refreshStudents())
      } else {
        setDone(true)
      }
      return
    }
    if (isVertical) {
      await finishVStudent(vStudent, session.student_order || [])
      return
    }
    const fresh = await refreshStudents()
    await advanceFrom(qIdx, getOrderedStudents(session, fresh))
  }

  // Per vraag: leave question `fromIdx` and open the next question that has students.
  async function advanceFrom(fromIdx, orderedStudents) {
    await createExcludedScores(fromIdx, orderedStudents)

    let nextQIdx = fromIdx + 1
    const skippedIndices = []

    // Skip any questions whose routes exclude every student in the current stack.
    // Create excluded-score rows for those questions (same pattern as non-applicable
    // students on regular questions) and collect their indices for the notice.
    while (nextQIdx < test.questions.length) {
      const applicable = orderedStudents.filter(s => appl(s, nextQIdx))
      if (applicable.length > 0) break
      skippedIndices.push(nextQIdx)
      await createExcludedScores(nextQIdx, orderedStudents)
      nextQIdx++
    }

    if (skippedIndices.length > 0) {
      const routeNames = [...new Set(
        skippedIndices.flatMap(qi => test.questions[qi]?.routes || [])
      )].join('/')
      setSkipNotice(
        skippedIndices.length === 1
          ? `${questionLabel(test.questions[skippedIndices[0]], skippedIndices[0])} overgeslagen: geen leerlingen met route ${routeNames} in de stapel.`
          : `Vragen ${skippedIndices.map(qi => questionTitle(test.questions[qi], qi)).join(', ')} overgeslagen: geen leerlingen met de betreffende routes in de stapel.`
      )
    }

    if (nextQIdx >= test.questions.length) {
      await finishHorizontal(session.student_order || [])
      return
    }
    setQIdx(nextQIdx)
    setSIdx(0)
  }

  // ── Versie switch ────────────────────────────────────────────────────────────
  // Store a student's toetsversie. points: 'move' (punten overnemen per vraagnummer, capped)
  // or 'wipe' (punten wissen). A stored result is calculated again. Throws when it failed.
  async function setStudentVersion(student, version, { notice = true, points = 'move' } = {}) {
    const res = await api.switchStudentVersion(id, student.id, version, points)
    versionsRef.current = res.student_versions || {}
    setSession(s => ({ ...s, student_versions: res.student_versions || {}, version_chosen: res.version_chosen || s.version_chosen }))
    const nextVersion = version === BASE ? undefined : version
    const switched = { ...student, version: nextVersion }
    const studs = students.map(s => (s.id === student.id ? switched : s))
    // Scores first: the score input fills itself when the student's versie changes
    if (res.moved || res.dropped || res.wiped || res.capped?.length) {
      const sc = await api.getSessionScores(id)
      const map = {}
      for (const x of sc) map[`${x.question_id}-${x.student_id}`] = x
      scoresRef.current = map
      setScores(map)
    }
    setStudents(studs)
    if (notice) {
      const parts = []
      const from = student.version || BASE
      if (points === 'wipe' && res.wiped) parts.push(`De punten van versie ${from} zijn gewist.`)
      if (res.capped?.length) {
        const nr = qid => studentQuestions(test, switched).findIndex(q => q.id === qid) + 1
        parts.push(`Afgekapt op de max. punten van versie ${version}: ${res.capped.map(c => `vraag ${nr(c.question_id)} (${c.old} → ${c.new})`).join(', ')}.`)
      }
      if (res.dropped) parts.push(`${res.dropped === 1 ? '1 score viel' : `${res.dropped} scores vielen`} weg: die vraag bestaat niet in versie ${version}.`)
      const g = res.grade_change
      if (g) {
        parts.push(g.removed
          ? `De beoordeling (${gradeLabel(g.old)}) is verwijderd en wordt opnieuw bepaald.`
          : g.old !== g.new
          ? `De beoordeling is opnieuw berekend: ${gradeLabel(g.old)} → ${gradeLabel(g.new)}.`
          : g.is_manual && g.auto && g.auto !== g.old
          ? `De handmatige beoordeling (${gradeLabel(g.old)}) is bewaard; met versie ${version} zou het ${gradeLabel(g.auto)} zijn.`
          : `De beoordeling is opnieuw berekend en blijft ${gradeLabel(g.new)}.`)
        if (!g.removed) parts.push(`${student.name} staat op "te controleren".`)
      }
      setRouteNotice(`${student.name} heeft nu versie ${version} (was ${from}). ${parts.join(' ')}`.trim())
    }
    return { res, switched, studs }
  }

  // Q1 / per leerling: give the student the versie picked before entering them.
  async function applyPickedVersion(student) {
    if (!hasVersions(test)) return true
    const v = effPick || BASE
    const chosen = (session?.version_chosen || []).includes(student.id)
    if ((student.version || BASE) === v && chosen) return true
    try {
      await setStudentVersion(student, v, { notice: false, points: 'wipe' })
      return true
    } catch {
      setError('Versie opslaan mislukt.')
      return false
    }
  }

  // Versie buttons in the grading screen: the versie was chosen already, so ask first.
  function handleVersionSwitch(student, version) {
    if (routeBusy || (student.version || BASE) === version) return
    setPendingSwitch({ student, version })
  }

  async function confirmVersionSwitch(points) {
    const { student, version } = pendingSwitch
    setRouteBusy(true)
    setError('')
    try {
      const inStack = !q1Mode && (session.student_order || []).includes(student.id)
      if (inStack) await persistScore()
      const { switched, studs } = await setStudentVersion(student, version, { points })
      if (inStack) {
        await createExcludedForStudent(switched)
        await repositionAfterSwitch(switched, studs)
      }
    } catch {
      setError('Versie wijzigen mislukt.')
    } finally {
      setRouteBusy(false)
      setPendingSwitch(null)
    }
  }

  // ── Route switch ─────────────────────────────────────────────────────────────
  // Texts for the confirmation in the route picker.
  function describeRouteSwitch(student, newRoute) {
    const { hide, questionCount } = routeSwitchEffect(test, student, newRoute, scoresRef.current)
    const info = {}
    if (questionCount === 0) {
      info.block = `Deze toets heeft geen vragen voor route ${newRoute}. Als je toch wisselt, wordt ${student.name} bij deze toets overgeslagen.`
    }
    if (hide.length) {
      info.confirm = `${hide.length === 1 ? '1 ingevulde score wordt' : `${hide.length} ingevulde scores worden`} n.v.t. De punten blijven bewaard en komen terug als je later terugwisselt.`
    }
    return info
  }

  // Switch a student's route from the grading screen: permanent from this test on.
  async function handleRouteSwitch(student, newRoute) {
    if (routeBusy || student.route === newRoute) return
    setRouteBusy(true)
    setError('')
    try {
      const inStack = !q1Mode && (session.student_order || []).includes(student.id)
      if (inStack) await persistScore()

      const res = await api.switchStudentRoute(id, student.id, newRoute)
      routeOverridesRef.current = res.student_routes || {}
      const switched = { ...student, route: newRoute }

      if (res.grade_reset) {
        const g = res.grade_reset
        const stars = g.stars ? ` De ${g.stars === 1 ? '1 sterretje' : `${g.stars} sterretjes`} moet je opnieuw geven.` : ''
        setRouteNotice(
          `Let op: ${student.name} had al een ${g.is_manual ? 'handmatig gekozen ' : ''}beoordeling (${gradeLabel(g.grade)}) voor deze toets. ` +
          `Die wordt opnieuw berekend met route ${newRoute}; controleer hem bij het beoordelen.${stars}`
        )
      }

      if (inStack) {
        // Hidden points of the new route count again; points outside it become n.v.t.
        const { hide, restore } = routeSwitchEffect(test, student, newRoute, scoresRef.current)
        for (const { question, score } of restore) await saveExcluded(question, student, score, false)
        for (const { question, score } of hide) await saveExcluded(question, student, score, true)
        await createExcludedForStudent(switched)
      }

      const studs = students.map(s => (s.id === student.id ? switched : s))
      setStudents(studs)
      setSession(s => ({ ...s, student_routes: res.student_routes || {} }))

      if (inStack) await repositionAfterSwitch(switched, studs)
    } catch {
      setError('Route wijzigen mislukt.')
    } finally {
      setRouteBusy(false)
    }
  }

  async function saveExcluded(question, student, score, excluded) {
    const saved = await api.upsertScore({
      session_id: parseInt(id),
      student_id: student.id,
      question_id: question.id,
      points: score.points,
      excluded,
      comment: score.comment ?? null,
    })
    putScore(scoreKey(question.id, student.id), saved)
  }

  // After a switch: go to the questions of the new route that the student still needs.
  async function repositionAfterSwitch(student, studs) {
    const order = session.student_order || []
    const stack = getOrderedStudents(session, studs)
    const missingFor = qi => isMissingScore(scoresRef.current[scoreKey(qAt(test, qi, student).id, student.id)])
    const indices = getApplicableQuestionIndices(test, student)

    if (isVertical && !fixQueue) {
      if (!indices.length) {
        setSkipNotice(`${student.name} heeft geen vragen voor route ${student.route} en is overgeslagen.`)
        await finishVStudent(student, order)
        return
      }
      const firstMissing = indices.findIndex(missingFor)
      if (firstMissing >= 0) {
        setVPos(firstMissing)
        if (indices[firstMissing] < curQIdx) setSkipNotice(`Route gewijzigd: eerst vraag ${indices[firstMissing] + 1}, die hoort bij route ${student.route}.`)
      } else {
        const here = indices.indexOf(curQIdx)
        setVPos(here >= 0 ? here : indices.length - 1)
      }
      return
    }

    // Per vraag. Where to continue after catching up: this question, with this student if
    // the question is in the new route, otherwise with the next student in the stack.
    const baseQIdx = fixReturn ? fixReturn.qIdx : fixQueue ? null : qIdx
    if (baseQIdx === null) {
      // Catching up at the end of the stack: rebuild the list of open questions
      const missing = findMissingScores(test, stack, scoresRef.current)
      if (!missing.length) {
        setFixQueue(null)
        setDone(true)
      } else {
        setFixQueue(missing)
        setFixPos(Math.max(0, missing.findIndex(m => m.studentId === student.id)))
      }
      return
    }

    let ret
    if (fixReturn) {
      ret = fixReturn
    } else {
      let studentId = null
      if (appl(student, baseQIdx)) {
        studentId = student.id
      } else {
        const after = order.slice(order.indexOf(student.id) + 1)
        const next = after.map(sid => studs.find(s => s.id === sid)).find(s => s && appl(s, baseQIdx))
        studentId = next ? next.id : null
      }
      ret = { qIdx: baseQIdx, studentId }
    }

    const earlier = indices.filter(qi => qi < baseQIdx && missingFor(qi))
    if (earlier.length) {
      setFixReturn({ ...ret, name: student.name, qIdxs: earlier })
      setFixQueue(earlier.map(qi => ({ qIdx: qi, studentId: student.id })))
      setFixPos(0)
      return
    }
    setFixQueue(null)
    setFixReturn(null)
    await resumeAt(ret, studs)
  }

  // Per vraag: continue at question ret.qIdx with student ret.studentId (or the next question).
  async function resumeAt(ret, studs) {
    const stack = getOrderedStudents(session, studs)
    const applicable = stack.filter(s => appl(s, ret.qIdx))
    const pos = ret.studentId != null ? applicable.findIndex(s => s.id === ret.studentId) : -1
    if (pos >= 0) {
      setQIdx(ret.qIdx)
      setSIdx(pos)
      return
    }
    await advanceFrom(ret.qIdx, stack)
  }

  // ── Previous scores for sidebar ──────────────────────────────────────────────
  const prevScores = useMemo(() => {
    if (!currentStudent || !test) return []
    return studentQuestions(test, currentStudent).slice(0, curQIdx).map((q, i) => {
      const sc = scores[scoreKey(q.id, currentStudent.id)]
      return {
        nr: questionTitle(q, i),
        domain: q.domain,
        max_score: q.max_score,
        points: sc?.excluded
          ? 'n.v.t.'
          : sc?.points !== null && sc?.points !== undefined
          ? sc.points
          : '—',
        comment: sc?.comment || '',
      }
    })
  }, [currentStudent?.id, currentStudent?.version, curQIdx, scores, test])

  // ── Render ───────────────────────────────────────────────────────────────────
  // Vertical: "last" means the student's last applicable question
  const isLastStudent = fixQueue
    ? fixPos === fixQueue.length - 1
    : isVertical ? vPos === vQIndices.length - 1 : sIdx === applicableStudents.length - 1
  const isLastQuestion = fixQueue ? true : isVertical ? false : qIdx === test?.questions.length - 1

  const canBeInhaler = !fixQueue && !!currentStudent && !hasPoints(currentStudent) && inputVal === ''
  const canGoToNames = isVertical && !fixQueue && !session?.stack_closed

  if (!test || !session) return <div className="page"><p>Laden...</p></div>
  const anyCriteria = (test.allQuestions || test.questions).some(q => criteriaOf(q))

  if (done) {
    if (test.grading_method) {
      navigate(`/sessions/${id}/review`, { replace: true })
      return null
    }
    return (
      <div className="page">
        <div className="card session-done">
          <h2>Nakijken afgerond</h2>
          <p className="text-muted" style={{ marginBottom: 20 }}>
            Alle vragen van <strong>{test.name}</strong> zijn nagekeken voor klas <strong>{session.class_name}</strong>.
          </p>
          <div className="gap-8" style={{ justifyContent: 'center' }}>
            <Link to="/sessions/new" className="btn btn-primary">Nieuwe sessie</Link>
            <Link to={`/classes/${session.class_name}/overview`} className="btn btn-secondary">Klasoverzicht bekijken</Link>
          </div>
        </div>
      </div>
    )
  }

  // ── Vertical name-pick render ────────────────────────────────────────────────
  if (isVertical && !vStudent) {
    const enteredCount = session.student_order?.length || 0
    return (
      <div className="page" style={{ maxWidth: 1040, marginLeft: 'auto', marginRight: 'auto' }}>
        <div className="shortcut-bar"><ShortcutsButton mode="names" /></div>
        {error && <div className="alert alert-error">{error}</div>}
        {skipNotice && (
          <div className="alert" style={{ background: '#fff3cd', border: '1px solid #ffc107', borderRadius: 6, padding: '10px 14px', marginBottom: 12, color: '#856404' }}>
            {skipNotice}
          </div>
        )}
        <RouteNotice text={routeNotice} onClose={() => setRouteNotice('')} />

        <div style={{ background: '#e0e3ea', borderRadius: 6, height: 6, marginBottom: 20 }}>
          <div style={{
            background: '#1e3a5f',
            borderRadius: 6,
            height: 6,
            width: `${(vEnteredList.filter(e => e.complete).length / Math.max(students.length, 1)) * 100}%`,
            transition: 'width .3s',
          }} />
        </div>

        <div className="grade-wrap">
          <div className="grade-main">
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: '#555', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>
                  Naam leerling
                  <span className="text-muted" style={{ fontWeight: 400, marginLeft: 8 }}>
                    ({enteredCount} van {students.length} ingevoerd)
                  </span>
                </span>
                {mustPick && (
                  <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
                    {!pickVersion && <span style={{ fontSize: 12, color: '#5b21b6', fontWeight: 400 }}>Kies de versie</span>}
                    <VersionPicker test={test} versions={ticked} value={pickVersion} onChange={setPickVersion} disabled={vBusy}
                                   title="Versie van de leerling die je intypt" />
                  </span>
                )}
              </div>
              <input
                ref={vNameRef}
                type="text"
                list="v-student-list"
                value={vName}
                onChange={e => setVName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') setVName('')
                  if (e.key === 'Enter') { if (vEnteredMatch) openVStudent(vEnteredMatch.id); else handleVPick() }
                }}
                placeholder="Begin met typen om een leerling te zoeken…"
                style={{ width: '100%', fontSize: 15, padding: '9px 12px' }}
                autoComplete="off"
              />
              <datalist id="v-student-list">
                {vAvailableStudents.map(s => <option key={s.id} value={s.name} />)}
              </datalist>
            </div>

            <div style={{ minHeight: 56, marginBottom: 28 }}>
              {vEnteredMatch && (
                <div className="grade-score-row">
                  <span style={{ fontSize: 16, fontWeight: 700, color: '#1e3a5f' }}>{vEnteredMatch.name}</span>
                  <span className="text-muted" style={{ fontSize: 13 }}>is al ingevoerd</span>
                  <button className="btn btn-primary" onClick={() => openVStudent(vEnteredMatch.id)}>Bewerken →</button>
                </div>
              )}
              {vSelectedStudent && (
                <div className="grade-score-row">
                  <span style={{ fontSize: 16, fontWeight: 700, color: '#1e3a5f' }}>{vSelectedStudent.name}</span>
                  <RoutePicker
                    route={vSelectedStudent.route}
                    studentName={vSelectedStudent.name}
                    describe={r => describeRouteSwitch(vSelectedStudent, r)}
                    onSwitch={r => handleRouteSwitch(vSelectedStudent, r)}
                    busy={routeBusy}
                  />
                  <button className="btn btn-primary" onClick={handleVPick} disabled={vBusy}>
                    {vBusy ? 'Laden…' : 'Start nakijken →'}
                  </button>
                </div>
              )}
            </div>

            {vEnteredList.length > 0 && (
              <div style={{ marginBottom: 24 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: 8 }}>
                  Ingevoerd
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {vEnteredList.map(item => (
                    <button key={item.id} type="button" className="entered-chip" onClick={() => openVStudent(item.id)}
                            title={item.complete ? `Punten van ${item.name} bekijken of aanpassen` : `Verder met ${item.name}`}>
                      {item.name}{' '}
                      <span style={{ fontWeight: 700, color: item.complete ? '#4caf50' : '#c07000' }}>
                        {item.complete ? '✓' : 'bezig'}
                      </span>
                      <span className="entered-chip-edit">✏️</span>
                    </button>
                  ))}
                </div>
                <div className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>
                  Klik op een naam om de punten te bekijken of aan te passen.
                </div>
              </div>
            )}

            <div style={{ borderTop: '1px solid #e0e3ea', paddingTop: 20, display: 'flex', alignItems: 'center', gap: 12 }}>
              <button
                className="btn btn-secondary"
                onClick={handleEndVStack}
                disabled={enteredCount === 0}
                title="Stop met invoeren en rond de sessie af"
              >
                Einde van de stapel
              </button>
              <span className="text-muted" style={{ fontSize: 12 }}>
                Niet-ingevoerde leerlingen worden overgeslagen in deze sessie.
              </span>
            </div>
          </div>

          <div className="grade-sidebar">
            <div className="card" style={{ fontSize: 13 }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>{test.name}</div>
              <div className="text-muted">Klas {session.class_name}</div>
              <ModeSwitch mode={session.grading_mode} onSwitch={switchMode} busy={switching} />
              <hr className="divider" />
              {test.questions.map((q, i) => (
                <div key={q.id} style={{ padding: '3px 0', color: '#aaa', fontSize: 13 }}>
                  {questionTitle(q, i)} {q.domain}
                </div>
              ))}
            </div>
            {test.grading_method && test.grade_config && (
              <NormeringCard {...normeringOf(test, currentStudent)} />
            )}
          </div>
        </div>
      </div>
    )
  }

  // ── Q1 type-select render ────────────────────────────────────────────────────
  if (q1Mode) {
    const q1 = qAt(test, 0, { version: effPick || undefined }) || test.questions[0]
    const enteredCount = session?.student_order?.length || 0
    const q1ApplicableStudents = students.filter(s => (q1.routes || []).includes(s.route))
    const q1TotalApplicable = q1ApplicableStudents.length
    const q1EnteredApplicable = (session?.student_order || []).filter(sid => {
      const s = students.find(st => st.id === sid)
      return s && (q1.routes || []).includes(s.route)
    }).length
    const q1IsApplicable = !q1SelectedStudent || isApplicableForQuestion(q1SelectedStudent, q1)
    const isRestEntry = hasPostQ1Scores(test, scores)

    return (
      <div className="page" style={{ maxWidth: 1040, marginLeft: 'auto', marginRight: 'auto' }}>
        <div className="shortcut-bar"><ShortcutsButton mode="first" criteria={anyCriteria} /></div>
        {error && <div className="alert alert-error">{error}</div>}
        <RouteNotice text={routeNotice} onClose={() => setRouteNotice('')} />

        {isRestEntry && (
          <div className="alert" style={{ background: '#e8f0fc', border: '1px solid #b6cdf2', borderRadius: 6, padding: '10px 14px', marginBottom: 12, color: '#1e3a5f' }}>
            Typ eerst de overige leerlingen in, in de volgorde van je stapel. Daarna ga je per vraag verder waar je was.
          </div>
        )}

        <div style={{ background: '#e0e3ea', borderRadius: 6, height: 6, marginBottom: 20 }}>
          <div style={{
            background: '#1e3a5f',
            borderRadius: 6,
            height: 6,
            width: `${(q1EnteredApplicable / Math.max(q1TotalApplicable, 1) / test.questions.length) * 100}%`,
            transition: 'width .3s',
          }} />
        </div>

        <div className="grade-wrap">
          <div className="grade-main">
            <div className="grade-question-box">
              <div className="grade-question-label">
                {questionLabel(q1, 0)} · {q1.domain} · {pyramidLabel(q1.pyramid_level)} · max {q1.max_score} pt
                {hasVersions(test) && <span className="version-badge" style={{ marginLeft: 8 }}>Versie {effPick || "?"}</span>}
              </div>
              <div className="grade-question-desc"><MathText text={q1.description} /></div>
              {q1.answer && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#888', marginBottom: 4 }}>Modelantwoord</div>
                  <div className="grade-answer"><MathText text={q1.answer} /></div>
                </div>
              )}
            </div>

            {/* Name input */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: '#555', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>
                  Naam leerling
                  <span className="text-muted" style={{ fontWeight: 400, marginLeft: 8 }}>
                    ({q1EnteredApplicable} van {q1TotalApplicable} ingevoerd)
                  </span>
                </span>

              </div>
              <input
                ref={q1NameRef}
                type="text"
                list="q1-student-list"
                value={q1Name}
                onChange={e => setQ1Name(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') { setQ1Name(''); setQ1ScoreVal('') }
                  if (e.key === 'Enter' && q1SelectedStudent && !q1IsApplicable) handleQ1AddToStack()
                }}
                placeholder="Begin met typen om een leerling te zoeken…"
                style={{ width: '100%', fontSize: 15, padding: '9px 12px' }}
                autoComplete="off"
              />
              <datalist id="q1-student-list">
                {q1AvailableStudents.map(s => <option key={s.id} value={s.name} />)}
              </datalist>
            </div>

            {/* Score entry — only shown when a valid student name is matched */}
            <div style={{ minHeight: 56, marginBottom: 28 }}>
              {q1SelectedStudent && (
                <div className="grade-score-row">
                  <span style={{ fontSize: 16, fontWeight: 700, color: '#1e3a5f' }}>
                    {q1SelectedStudent.name}
                  </span>
                  <RoutePicker
                    route={q1SelectedStudent.route}
                    studentName={q1SelectedStudent.name}
                    describe={r => describeRouteSwitch(q1SelectedStudent, r)}
                    onSwitch={r => handleRouteSwitch(q1SelectedStudent, r)}
                    busy={routeBusy}
                  />
                  {mustPick && (
                    <VersionPicker test={test} versions={ticked} value={pickVersion} onChange={v => { setPickVersion(v); setTimeout(() => q1ScoreRef.current?.focus(), 0) }}
                                   disabled={q1Saving} title={`Welke versie heeft ${q1SelectedStudent.name} gemaakt?`} />
                  )}
                  {mustPick && !pickVersion ? (
                    <>
                      <span style={{ color: '#5b21b6', fontSize: 14 }} data-pick-version-hint>Kies eerst de versie.</span>
                      <button className="btn btn-secondary btn-sm" title="Niet in de stapel: wordt inhaler, geen versie nodig"
                              onClick={() => { setSkipNotice(`${q1SelectedStudent.name} is niet ingevoerd en wordt inhaler (geen versie nodig).`); setQ1Name(''); setQ1ScoreVal('') }}>
                        Inhaler
                      </button>
                    </>
                  ) : q1IsApplicable && criteriaOf(q1) ? (
                    <>
                      <CriteriaInput inputRef={q1ScoreRef} question={q1} route={q1SelectedStudent.route}
                        checks={q1Checks} onChange={setQ1Checks}
                        onKey={e => handleQ1ScoreKey(e, q1)} />
                      <button className="btn btn-primary" onClick={handleQ1Submit} disabled={q1Saving}>
                        {q1Saving ? 'Opslaan…' : 'Opslaan →'}
                      </button>
                    </>
                  ) : q1IsApplicable ? (
                    <>
                      <input
                        ref={q1ScoreRef}
                        type="number"
                        className="grade-score-input"
                        min={0}
                        max={q1.max_score}
                        value={q1ScoreVal}
                        onChange={e => setQ1ScoreVal(e.target.value)}
                        onKeyDown={e => handleQ1ScoreKey(e, q1)}
                      />
                      <span className="grade-score-max">/ {q1.max_score}</span>
                      <button
                        className="btn btn-primary"
                        onClick={handleQ1Submit}
                        disabled={q1Saving || q1ScoreVal === ''}
                      >
                        {q1Saving ? 'Opslaan…' : 'Opslaan →'}
                      </button>
                    </>
                  ) : (
                    <>
                      <span style={{ color: '#888', fontStyle: 'italic', fontSize: 14 }}>n.v.t.</span>
                      <button
                        ref={q1AddRef}
                        className="btn btn-primary"
                        onClick={handleQ1AddToStack}
                        disabled={q1Saving}
                      >
                        {q1Saving ? 'Toevoegen…' : 'Toevoegen →'}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Already-entered students */}
            {q1EnteredList.length > 0 && (
              <div style={{ marginBottom: 24 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: 8 }}>
                  Ingevoerd
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {q1EnteredList.map(item => (
                    <div key={item.id} style={{
                      display: 'flex', alignItems: 'center', gap: 6,
                      padding: '4px 10px', background: '#f0f3f8', borderRadius: 6, fontSize: 13,
                    }}>
                      <span>{item.name}</span>
                      {hasVersions(test) && <span className="version-badge" style={{ fontSize: 10, padding: '2px 5px' }}>{students.find(s => s.id === item.id)?.version || 'A'}</span>}
                      {q1EditingItemId === item.id && q1EditChecks !== undefined && criteriaOf(qAt(test, 0, students.find(s => s.id === item.id))) ? (
                        <>
                          <CriteriaInput compact autoFocus question={qAt(test, 0, students.find(s => s.id === item.id))}
                            route={students.find(s => s.id === item.id)?.route}
                            checks={q1EditChecks} score={scores[scoreKey(qAt(test, 0, students.find(s => s.id === item.id)).id, item.id)]}
                            onChange={setQ1EditChecks}
                            onKey={e => { if (e.key === 'Enter') saveQ1EditItem(item); if (e.key === 'Escape') setQ1EditingItemId(null) }} />
                          <button className="btn btn-primary btn-sm" onClick={() => saveQ1EditItem(item)} style={{ padding: '1px 6px', fontSize: 11 }}>✓</button>
                          <button className="btn btn-secondary btn-sm" onClick={() => setQ1EditingItemId(null)} style={{ padding: '1px 6px', fontSize: 11 }}>✗</button>
                        </>
                      ) : q1EditingItemId === item.id ? (
                        <>
                          <input
                            type="number"
                            min={0}
                            max={qAt(test, 0, students.find(s => s.id === item.id))?.max_score}
                            value={q1EditScoreVal}
                            onChange={e => setQ1EditScoreVal(e.target.value)}
                            style={{ width: 50, fontSize: 12, padding: '1px 4px' }}
                            autoFocus
                            onKeyDown={e => {
                              if (e.key === 'Enter') saveQ1EditItem(item)
                              if (e.key === 'Escape') setQ1EditingItemId(null)
                            }}
                          />
                          <button
                            className="btn btn-primary btn-sm"
                            onClick={() => saveQ1EditItem(item)}
                            style={{ padding: '1px 6px', fontSize: 11 }}
                          >✓</button>
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => setQ1EditingItemId(null)}
                            style={{ padding: '1px 6px', fontSize: 11 }}
                          >✗</button>
                        </>
                      ) : (
                        <>
                          <span style={{ fontWeight: 700, color: item.excluded ? '#888' : '#1e3a5f' }}>
                            {item.excluded ? 'n.v.t.' : (item.points !== null ? item.points : '—')}
                          </span>
                          {!item.excluded && (
                            <button
                              className="btn btn-secondary btn-sm"
                              onClick={() => startQ1EditItem(item)}
                              style={{ padding: '1px 5px', fontSize: 11, lineHeight: 1 }}
                            >✏</button>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* End-of-stack button */}
            <div style={{ borderTop: '1px solid #e0e3ea', paddingTop: 20, display: 'flex', alignItems: 'center', gap: 12 }}>
              <button
                className="btn btn-secondary"
                onClick={handleEndQ1}
                disabled={enteredCount === 0}
                title="Stop met invoeren en ga verder met de volgende vraag"
              >
                Einde van de stapel
              </button>
              <span className="text-muted" style={{ fontSize: 12 }}>
                Niet-ingevoerde leerlingen worden overgeslagen in deze sessie.
              </span>
            </div>
          </div>

          {/* Sidebar */}
          <div className="grade-sidebar">
            <div className="card" style={{ fontSize: 13 }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>{test.name}</div>
              <div className="text-muted">Klas {session.class_name}</div>
              <ModeSwitch mode={session.grading_mode} onSwitch={switchMode} busy={switching} />
              <hr className="divider" />
              {test.questions.map((q, i) => (
                <div key={q.id} style={{
                  padding: '3px 0',
                  color: i === 0 ? '#1e3a5f' : '#aaa',
                  fontWeight: i === 0 ? 700 : 400,
                  fontSize: 13,
                }}>
                  {i === 0 ? '▶ ' : '  '}{questionTitle(q, i)} {q.domain}
                </div>
              ))}
            </div>
            {test.grading_method && test.grade_config && (
              <NormeringCard {...normeringOf(test, currentStudent)} />
            )}
          </div>
        </div>
      </div>
    )
  }

  // ── Regular grading render (Q2+) ─────────────────────────────────────────────
  if (!currentQuestion || !currentStudent) {
    return <div className="page"><p>Laden...</p></div>
  }

  return (
    <div className="page" style={{ maxWidth: 1040, marginLeft: 'auto', marginRight: 'auto' }}>
      <div className="shortcut-bar"><ShortcutsButton mode={isVertical ? 'vertical' : 'horizontal'} criteria={anyCriteria} /></div>
      {error && <div className="alert alert-error">{error}</div>}
      {skipNotice && (
        <div className="alert" style={{ background: '#fff3cd', border: '1px solid #ffc107', borderRadius: 6, padding: '10px 14px', marginBottom: 12, color: '#856404' }}>
          {skipNotice}
        </div>
      )}
      <RouteNotice text={routeNotice} onClose={() => setRouteNotice('')} />

      {fixQueue && (
        <div className="alert" style={{ background: '#fff3cd', border: '1px solid #ffc107', borderRadius: 6, padding: '10px 14px', marginBottom: 12, color: '#856404' }}>
          {fixReturn
            ? `Route van ${fixReturn.name} gewijzigd: eerst ${questionList(fixReturn.qIdxs)} van de nieuwe route, daarna ga je verder waar je was.`
            : `Nog ${fixQueue.length === 1 ? '1 vraag' : `${fixQueue.length} vragen`} open, bijvoorbeeld omdat een route is gewijzigd. Kijk deze eerst na.`}
        </div>
      )}

      <div style={{ background: '#e0e3ea', borderRadius: 6, height: 6, marginBottom: 20 }}>
        <div style={{
          background: '#1e3a5f',
          borderRadius: 6,
          height: 6,
          width: fixQueue
            ? `${((fixPos + 1) / fixQueue.length) * 100}%`
            : isVertical
            ? `${(((session.student_order?.length || 1) - 1 + (vPos + 1) / Math.max(vQIndices.length, 1)) / Math.max(students.length, 1)) * 100}%`
            : `${((qIdx * applicableStudents.length + sIdx + 1) / (test.questions.length * Math.max(applicableStudents.length, 1))) * 100}%`,
          transition: 'width .3s',
        }} />
      </div>

      <div className="grade-wrap">
        <div className="grade-main">
          <div className="grade-student-name">{currentStudent.name}</div>
          <div style={{ marginBottom: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
            <RoutePicker
              route={currentStudent.route}
              studentName={currentStudent.name}
              describe={r => describeRouteSwitch(currentStudent, r)}
              onSwitch={r => handleRouteSwitch(currentStudent, r)}
              busy={routeBusy || saving}
            />
            <VersionPicker test={test} value={currentStudent.version} onChange={v => handleVersionSwitch(currentStudent, v)}
                           disabled={routeBusy || saving} />
            {pendingSwitch && (
              <VersionSwitchDialog name={pendingSwitch.student.name} from={pendingSwitch.student.version || BASE} to={pendingSwitch.version}
                pointCount={Object.values(scores).filter(x => x.student_id === pendingSwitch.student.id && x.points !== null && x.points !== undefined && !x.excluded).length}
                busy={routeBusy} onChoose={confirmVersionSwitch} onCancel={() => setPendingSwitch(null)} />
            )}
            {canBeInhaler && (
              <InhalerButton name={currentStudent.name} ask={askInhaler} hint={comboLabel(bindings.inhaler)}
                setAsk={v => { setAskInhaler(v); if (!v) scoreInputRef.current?.focus() }} onConfirm={() => handleMakeInhaler(currentStudent)} />
            )}
            <span className="grade-progress">
              {fixQueue
                ? `${fixReturn ? 'Nieuwe route' : 'Inhalen'}: ${fixPos + 1} van ${fixQueue.length} — ${questionLabel(currentQuestion, curQIdx)}`
                : isVertical
                ? `${questionLabel(currentQuestion, curQIdx)} (${curQIdx + 1} van ${test.questions.length}) — Leerling ${(session.student_order || []).indexOf(currentStudent.id) + 1} van ${session.stack_closed ? (session.student_order || []).length : students.length}`
                : `${questionLabel(currentQuestion, qIdx)} (${qIdx + 1} van ${test.questions.length}) — Leerling ${sIdx + 1} van ${applicableStudents.length}`}
            </span>
          </div>

          <div className="grade-question-box">
            <div className="grade-question-label">
              {questionLabel(currentQuestion, curQIdx)} · {currentQuestion.domain} · {pyramidLabel(currentQuestion.pyramid_level)} · max {currentQuestion.max_score} pt
              {hasVersions(test) && <span className="version-badge" style={{ marginLeft: 8 }}>Versie {currentStudent.version || 'A'}</span>}
            </div>
            <div className="grade-question-desc"><MathText text={currentQuestion.description} /></div>
            {currentQuestion.answer && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#888', marginBottom: 4 }}>Modelantwoord</div>
                <div className="grade-answer"><MathText text={currentQuestion.answer} /></div>
              </div>
            )}
          </div>

          <div className="grade-score-row" style={{ marginBottom: showComment ? 8 : 24 }}>
            {criteriaOf(currentQuestion) ? (
              <CriteriaInput inputRef={scoreInputRef} question={currentQuestion} route={currentStudent.route}
                checks={checksVal} score={scores[scoreKey(currentQuestion.id, currentStudent.id)]} onChange={c => { checksTouchedRef.current = true; setChecksVal(c) }}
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
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={toggleComment}
              title={`Opmerking toevoegen (${comboLabel(bindings.comment)})`}
            >
              {commentVal ? '💬 opmerking' : '+ opmerking'}
            </button>
            {saving && <span className="text-muted">Opslaan...</span>}
          </div>

          {showComment && (
            <div style={{ marginBottom: 24 }}>
              <input
                ref={commentInputRef}
                type="text"
                value={commentVal}
                onChange={e => setCommentVal(e.target.value)}
                placeholder="Opmerking voor deze leerling (optioneel)…"
                style={{ width: '100%' }}
                onKeyDown={e => {
                  if (e.key === 'Enter') isLastStudent ? handleNextQuestion() : handleNext()
                  if (e.key === 'Escape' || (bindings.comment.startsWith('mod+') && matches(e, bindings, 'comment'))) {
                    e.preventDefault()
                    setShowComment(false)
                    scoreInputRef.current?.focus()
                  }
                }}
              />
            </div>
          )}

          <div className="grade-nav-buttons">
            <button
              className="btn btn-secondary"
              onClick={handlePrev}
              disabled={fixQueue ? fixPos === 0 : isVertical ? vPos === 0 : sIdx === 0 && qIdx === 0}
            >
              {fixQueue ? '← Vorige' : isVertical ? '← Vorige vraag' : '← Vorige leerling'}
            </button>

            {!isLastStudent && (
              <button className="btn btn-primary" onClick={handleNext}>
                {fixQueue ? 'Volgende →' : isVertical ? 'Volgende vraag →' : 'Volgende leerling →'}
              </button>
            )}

            {isVertical && isLastStudent && (
              <button className="btn btn-primary" onClick={handleNextQuestion}>
                Volgende leerling ↓
              </button>
            )}

            {!isVertical && isLastStudent && !isLastQuestion && (
              <button className="btn btn-primary" onClick={handleNextQuestion}>
                Volgende vraag ↓
              </button>
            )}

            {!isVertical && isLastStudent && isLastQuestion && (
              <button className="btn btn-primary" onClick={handleNextQuestion}>
                {fixReturn ? 'Verder waar je was →' : 'Afronden ✓'}
              </button>
            )}

            {canGoToNames && (
              <button className="btn btn-secondary" style={{ marginLeft: 'auto' }} onClick={backToVNames}
                      title={`Punten worden bewaard; je kunt deze leerling later weer openen (${comboLabel(bindings.names)})`}>
                Naar namenlijst
              </button>
            )}
          </div>
        </div>

        <div className="grade-sidebar">
          <div>
            <div className="collapsible-header" onClick={() => setShowPrev(v => !v)}>
              <span>Vorige scores {currentStudent.name}</span>
              <span>{showPrev ? '▲' : '▼'}</span>
            </div>
            {showPrev && (
              <div className="collapsible-body">
                {prevScores.length === 0 ? (
                  <p className="text-muted">Nog geen eerdere vragen.</p>
                ) : (
                  <table style={{ fontSize: 13 }}>
                    <thead>
                      <tr>
                        <th style={{ padding: '4px 6px' }}>Vraag</th>
                        <th style={{ padding: '4px 6px' }}>Domein</th>
                        <th style={{ padding: '4px 6px' }}>Max</th>
                        <th style={{ padding: '4px 6px' }}>Score</th>
                      </tr>
                    </thead>
                    <tbody>
                      {prevScores.map(ps => (
                        <tr key={ps.nr}>
                          <td style={{ padding: '4px 6px' }}>{ps.nr}</td>
                          <td style={{ padding: '4px 6px' }}>{ps.domain || '—'}</td>
                          <td style={{ padding: '4px 6px' }}>{ps.max_score}</td>
                          <td style={{ padding: '4px 6px', fontWeight: 700 }}>
                            {ps.points}
                            {ps.comment && <span title={ps.comment} style={{ marginLeft: 4, fontWeight: 400 }}>💬</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>

          <div className="card" style={{ fontSize: 13 }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>{test.name}</div>
            <div className="text-muted">Klas {session.class_name}</div>
            <ModeSwitch mode={session.grading_mode} onSwitch={switchMode} busy={switching} />
            <hr className="divider" />
            {test.questions.map((q, i) => {
              const isPast = i < curQIdx
              const isCurrent = i === curQIdx
              return (
                <div key={q.id} style={{
                  padding: '3px 0',
                  color: isPast ? '#4caf50' : isCurrent ? '#1e3a5f' : '#aaa',
                  fontWeight: isCurrent ? 700 : 400,
                  fontSize: 13,
                }}>
                  {isPast ? '✓ ' : isCurrent ? '▶ ' : '  '}{questionTitle(q, i)} {q.domain}
                </div>
              )
            })}
          </div>
          {test.grading_method && test.grade_config && (
            <NormeringCard {...normeringOf(test, currentStudent)} />
          )}
        </div>
      </div>
    </div>
  )
}

// ── Warning after a route switch (stays until closed) ───────────────────────────

// Small grey button with an inline confirmation.
function InhalerButton({ name, ask, setAsk, hint, onConfirm }) {
  const [busy, setBusy] = useState(false)
  if (!ask) {
    return (
      <button type="button" className="btn btn-secondary btn-sm" data-inhaler onClick={() => setAsk(true)}
        title={`Deze leerling heeft nog geen punten: zet hem bij Inhalers (${hint})`}>
        Inhaler
      </button>
    )
  }
  return (
    <span className="route-picker-pop" onKeyDown={e => { if (e.key === 'Escape' && !busy) setAsk(false) }} style={{ position: 'static', display: 'inline-flex', gap: 8, alignItems: 'center', padding: '6px 10px' }}>
      <span style={{ fontSize: 13 }}>{name} wordt inhaler voor deze toets.</span>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy} data-inhaler-ok autoFocus
        onClick={async () => { setBusy(true); try { await onConfirm() } finally { setBusy(false); setAsk(false) } }}>
        Inhaler maken
      </button>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAsk(false)}>Annuleren</button>
    </span>
  )
}

function RouteNotice({ text, onClose }) {
  if (!text) return null
  return (
    <div className="alert" style={{ background: '#fff3cd', border: '1px solid #ffc107', borderRadius: 6, padding: '10px 14px', marginBottom: 12, color: '#856404', display: 'flex', gap: 12, alignItems: 'flex-start' }}>
      <span style={{ flex: 1 }}>{text}</span>
      <button type="button" onClick={onClose} aria-label="Sluiten" style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#856404', fontSize: 16, lineHeight: 1 }}>×</button>
    </div>
  )
}

// ── Per vraag / per leerling switch ─────────────────────────────────────────────

function ModeSwitch({ mode, onSwitch, busy }) {
  const current = mode === 'vertical' ? 'vertical' : 'horizontal'
  const opts = [['horizontal', 'Per vraag'], ['vertical', 'Per leerling'], ['matrix', 'Invoeren']]
  return (
    <div className="mode-switch" role="group" aria-label="Nakijkvolgorde">
      {opts.map(([value, label]) => (
        <button
          key={value}
          type="button"
          className={current === value ? 'active' : ''}
          aria-pressed={current === value}
          title={value === 'matrix' ? 'Beoordelingen invoeren: alle punten in één tabel, plakken uit Excel' : undefined}
          disabled={busy}
          onClick={() => onSwitch(value)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

// ── Normering sidebar card ─────────────────────────────────────────────────────

const ROUTE_ORDER = ['oranje', 'geel', 'blauw']
const GRADE_COLORS = { expert: '#2e7d32', beheerst: '#1a6ecc', in_ontwikkeling: '#c07000' }

// Normering of a student's versie (versie A when no student is open)
function normeringOf(test, student) {
  const g = gradingOf(test, student?.version)
  return { gradeConfig: g.grade_config, gradingMethod: g.grading_method }
}

function NormeringCard({ gradeConfig, gradingMethod }) {
  if (gradingMethod === 'cijfer') {
    return (
      <div className="card" style={{ fontSize: 12, marginTop: 0 }}>
        <div style={{ fontWeight: 700, color: '#555', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: 8 }}>
          Normering
        </div>
        Cijfer = {formatCijferFormula(gradeConfig)}
      </div>
    )
  }
  const unit = gradingMethod === 'points' ? '%' : ' LD'
  const routes = ROUTE_ORDER.filter(r => gradeConfig[r])
  return (
    <div className="card" style={{ fontSize: 12, marginTop: 0 }}>
      <div style={{ fontWeight: 700, color: '#555', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: 8 }}>
        Normering
      </div>
      {routes.map(route => {
        const cfg = gradeConfig[route]
        return (
          <div key={route} style={{ marginBottom: 6 }}>
            <div style={{ fontWeight: 600, textTransform: 'capitalize', color: '#444', marginBottom: 2 }}>{route}</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ padding: '1px 6px', borderRadius: 3, background: '#e8f5e9', color: GRADE_COLORS.expert, fontWeight: 600 }}>
                Expert ≥ {cfg.expert}{unit}
              </span>
              <span style={{ padding: '1px 6px', borderRadius: 3, background: '#e8f0fc', color: GRADE_COLORS.beheerst, fontWeight: 600 }}>
                Beheerst ≥ {cfg.beheerst}{unit}
              </span>
            </div>
          </div>
        )
      })}
    </div>
  )
}
