import { criteriaOf } from '../utils/criteria.js'
import { useState, useEffect, useMemo, useRef } from 'react'
import { useParams, useNavigate, useBlocker, Link } from 'react-router-dom'
import * as api from '../api.js'
import ShortcutsButton from '../components/ShortcutsButton.jsx'
import { withSessionRoutes } from '../utils/gradingLogic.js'
import MathText from '../components/MathText.jsx'
import { hasVersions, testVersions, sessionVersions, BASE } from '../utils/versions.js'
import {
  ROUTES, parseClipboard, matchName, questionColumns, allowedText, headerMapping,
  checkMatrix, rowHasData, rowQuestion, checkCell, transposeGrid,
} from '../utils/matrix.js'

// Beoordelingen invoeren: paste names and points from Excel into a matrix (row per
// leerling, column per vraag). Changes are saved automatically about 2 s after the last edit
// (stack stays open); "Klaar" saves, handles emptied rows and closes the stack. Rows whose name
// is not linked to a leerling are kept as a draft in this browser. See utils/matrix.js.

let nextKey = 1
const newKey = () => `r${nextKey++}`
const emptyRow = () => ({ key: newKey(), pasted: '', studentId: null, sure: false, manual: false, skip: false,
  route: null, version: BASE, cells: {}, comment: '' })

const NAME_HEADERS = /^(naam|namen|leerling|leerlingen|name|student|achternaam|voornaam)$/i
const VERSION_HEADERS = /^(versie|version|vs)$/i
const COMMENT_HEADERS = /^(opmerking|opmerkingen|commentaar|feedback|notitie|notities)$/i
const FLIP_KEY = 'rubricmaker.matrixFlipped'   // leerlingen naast elkaar, remembered on this device

const DRAFT_KEY = sid => `rubricmaker.matrixDraft.${sid}`   // unlinked names, per toetsafname, this device
const AUTOSAVE_MS = 2000
const RETRY_MS = 5000

function readDraft(sid) {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY(sid)) || '[]') } catch { return [] }
}

function readFlip() {
  try { return localStorage.getItem(FLIP_KEY) === '1' } catch { return false }
}

export default function MatrixGrade() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [session, setSession] = useState(null)
  const [test, setTest] = useState(null)
  const [students, setStudents] = useState([])   // klas, with route/versie of this session
  const [rows, setRows] = useState([])
  const [status, setStatus] = useState({ state: 'saved', time: null, msg: '' })   // saved | pending | saving | error
  const [leaveAsk, setLeaveAsk] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(null)   // [{id, name}] before saving
  const [showAll, setShowAll] = useState(false)
  const [flipped, setFlipped] = useState(readFlip)   // true: leerling per kolom, vraag per rij
  const inputs = useRef({})   // `${rowKey}:${colKey}` -> input element
  const rowsRef = useRef([])
  rowsRef.current = rows
  const changes = useRef(0)     // edits since the page opened
  const savedUpTo = useRef(0)   // edits covered by the last save
  const timer = useRef(null)
  const busy = useRef(null)     // promise of the running automatic save
  const ctx = useRef({})        // latest render values for the automatic save

  async function load() {
    try {
      const sess = await api.getSession(id)
      const [t, studs, sc] = await Promise.all([api.getTest(sess.test_id), api.getStudents(sess.class_name), api.getSessionScores(id)])
      if (t.grading_method === 'opdracht') { navigate(`/sessions/${id}/grade`, { replace: true }); return }
      const klas = withSessionRoutes(studs, sess).sort((a, b) => a.name.localeCompare(b.name, 'nl'))
      setSession(sess)
      setTest(t)
      setStudents(klas)
      setRows(initialRows(sess, t, klas, sc, readDraft(id)))
      savedUpTo.current = changes.current
      setStatus(st => ({ ...st, state: 'saved', msg: '' }))
    } catch {
      setError('Fout bij laden van de nakijkronde.')
    }
  }
  useEffect(() => { load() }, [id])  // eslint-disable-line react-hooks/exhaustive-deps

  const columns = useMemo(() => (test ? questionColumns(test) : []), [test])
  const versions = test && hasVersions(test) ? testVersions(test) : null
  const byId = useMemo(() => Object.fromEntries(students.map(s => [s.id, s])), [students])
  const check = useMemo(() => checkMatrix(rows, columns, students, versions), [rows, columns, students, versions])
  const notSaved = rows.filter(r => r.studentId && !r.skip && !rowHasData(r))

  // Keyboard/paste columns, left to right
  const colKeys = useMemo(() => ['pasted', ...columns.map(c => `q${c.idx}`), 'comment'], [columns])
  ctx.current = { columns, versions, byId, check }
  const unsaved = status.state !== 'saved'

  // Draft of rows with a name that is not linked to a leerling: they cannot go to the Pi yet
  useEffect(() => {
    if (!session) return
    const draft = rows.filter(r => !r.studentId && !r.skip && (String(r.pasted || '').trim() || rowHasData(r)))
      .map(r => ({ pasted: r.pasted, route: r.route, version: r.version, cells: r.cells, comment: r.comment }))
    try {
      if (draft.length) localStorage.setItem(DRAFT_KEY(id), JSON.stringify(draft))
      else localStorage.removeItem(DRAFT_KEY(id))
    } catch { /* private mode: no draft */ }
  }, [rows, session, id])

  // Leaving: closing/reloading the tab warns; leaving inside the app first saves what is pending
  useEffect(() => {
    if (!unsaved) return
    const warn = e => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    changes.current > savedUpTo.current || !!busy.current ? currentLocation.pathname !== nextLocation.pathname : false)
  useEffect(() => {
    if (blocker.state !== 'blocked') return
    flushNow().then(ok => (ok ? blocker.proceed() : setLeaveAsk(true)))
  }, [blocker.state])  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(timer.current), [])

  function markChanged() {
    changes.current++
    setStatus(st => ({ ...st, state: st.state === 'error' ? 'error' : 'pending' }))
    schedule(AUTOSAVE_MS)
  }
  function schedule(ms) {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { timer.current = null; autoSave() }, ms)
  }

  // Automatic save: rows with a linked leerling and no row error; red cells keep their stored value.
  async function autoSave() {
    if (busy.current) { await busy.current; if (changes.current <= savedUpTo.current) return }
    const upTo = changes.current
    const { payload } = buildPayload(rowsRef.current, true)
    if (!payload.length) {
      savedUpTo.current = Math.max(savedUpTo.current, upTo)
      setStatus(st => ({ ...st, state: changes.current > upTo ? 'pending' : 'saved', msg: '' }))
      return
    }
    setStatus(st => ({ ...st, state: 'saving' }))
    let done
    busy.current = new Promise(res => { done = res })
    try {
      const sess = await api.saveMatrix(id, { rows: payload, remove: [], close: false })
      savedUpTo.current = Math.max(savedUpTo.current, upTo)
      setSession(sess)
      const sent = Object.fromEntries(payload.map(p => [p.student_id, p]))
      setStudents(list => list.map(s => (sent[s.id]
        ? { ...s, route: sent[s.id].route || s.route, version: sent[s.id].version || s.version } : s)))
      setStatus({ state: changes.current > upTo ? 'pending' : 'saved', time: new Date(), msg: '' })
    } catch (e) {
      // Pi not reachable: keep trying. A refusal (bad data) waits for the next change.
      const refused = e?.response && e.response.status < 500
      setStatus(st => ({ ...st, state: 'error', msg: api.errorText(e, 'De Pi is niet bereikbaar.') }))
      if (!refused) schedule(RETRY_MS)
    } finally {
      busy.current = null
      done()
    }
    if (changes.current > savedUpTo.current && !timer.current) schedule(AUTOSAVE_MS)
  }

  // Save what is pending now; true when everything is on the Pi
  async function flushNow() {
    clearTimeout(timer.current)
    timer.current = null
    if (busy.current) await busy.current
    if (changes.current > savedUpTo.current) await autoSave()
    return changes.current <= savedUpTo.current
  }

  // Rows for POST /matrix. auto: skip rows with a row error, leave red cells as stored (keep).
  function buildPayload(list, auto) {
    const { columns, versions, byId, check } = ctx.current
    let empty = 0
    const send = list.filter(r => r.studentId && !r.skip && rowHasData(r) &&
      !(auto && (check.rowIssues[r.key] || []).some(i => i.level === 'error')))
    const payload = send.map(r => {
      const scores = {}
      const requiredFail = []
      const keep = []
      for (const col of columns) {
        const q = rowQuestion(col, r)
        if (!q || !(q.routes || []).includes(r.route)) continue
        const c = checkCell(r.cells[col.idx], q, true)
        if (auto && c.level === 'error') { keep.push(q.id); continue }
        scores[q.id] = c.level === 'ok' ? c.value : null
        if (c.level === 'ok' && c.fail) requiredFail.push(String(q.id))
        if (c.level === 'empty') empty++
      }
      const st = byId[r.studentId]
      return { student_id: r.studentId, route: r.route !== st?.route ? r.route : null,
        version: versions ? (r.version || BASE) : null, scores, required_fail: requiredFail, keep, comment: r.comment || '' }
    })
    return { payload, empty }
  }

  function toggleFlip() {
    const next = !flipped
    setFlipped(next)
    try { localStorage.setItem(FLIP_KEY, next ? '1' : '0') } catch { /* private mode: not remembered */ }
  }

  function updateRow(key, fn) {
    setRows(rs => rs.map(r => (r.key === key ? fn(r) : r)))
    markChanged()
  }

  // A pasted name: find the leerling (route and versie of this round come with them)
  function withName(r, pasted) {
    const hit = matchName(pasted, students)
    const st = hit?.student
    return {
      ...r, pasted, studentId: st?.id ?? null, sure: !!hit?.sure, manual: false, skip: false,
      route: st ? st.route : r.route, version: st ? versionFor(st, r) : r.version,
    }
  }
  function versionFor(st, r) {
    if (!versions) return BASE
    if ((session?.student_order || []).includes(st.id)) return st.version || BASE
    return r.version || BASE
  }

  function chooseStudent(r, value) {
    if (value === 'skip') return { ...r, skip: true, studentId: null, manual: true }
    const st = byId[Number(value)]
    if (!st) return { ...r, studentId: null, manual: false, skip: false }
    return { ...r, studentId: st.id, manual: true, skip: false, sure: true, route: st.route, version: versionFor(st, r) }
  }

  function ensureRows(rs, n) {
    const out = [...rs]
    while (out.length < n) out.push(emptyRow())
    return out
  }

  // ── Paste ──────────────────────────────────────────────────────────────────
  function handlePaste(e, rowIdx, colKey) {
    const text = e.clipboardData?.getData('text/plain') ?? ''
    let grid = parseClipboard(text)
    if (!grid.length || (grid.length === 1 && grid[0].length === 1)) return   // one value: normal paste
    e.preventDefault()
    // Leerlingen naast elkaar: the Excel block has a leerling per column, so turn it
    // around and handle it like a normal block (kopregel = first column with vraagtitels).
    if (flipped) grid = transposeGrid(grid)
    let data = grid
    let targetOf   // pasted column index -> colKey (or 'version')
    const ignored = []
    const header = headerMapping(grid[0], columns)
    if (header) {
      data = grid.slice(1)
      targetOf = j => {
        if (header[j] !== undefined) return `q${header[j]}`
        const h = String(grid[0][j] || '').trim()
        if (NAME_HEADERS.test(h)) return 'pasted'
        if (versions && VERSION_HEADERS.test(h)) return 'version'
        if (COMMENT_HEADERS.test(h)) return 'comment'
        if (h) ignored.push(h)
        return null
      }
      // No name column in the kopregel ("Naam"): a first column that is no vraag holds the names
      if (!grid[0].some(h => NAME_HEADERS.test(String(h).trim())) && header[0] === undefined) {
        const base = targetOf
        targetOf = j => (j === 0 ? 'pasted' : base(j))
      }
    } else {
      let seq = colKeys
      // A versie column right after the names (only letters of versies in it)
      if (colKey === 'pasted' && versions && grid.every(r => (r[1] ?? '').trim() === '' || versions.includes((r[1] || '').trim().toUpperCase())) &&
          grid.some(r => (r[1] ?? '').trim() !== '')) {
        seq = ['pasted', 'version', ...colKeys.slice(1)]
      }
      const start = seq.indexOf(colKey)
      const w = Math.max(...grid.map(r => r.length))
      const extra = start + w - seq.length
      if (extra > 0) ignored.push(flipped ? `${extra} rij${extra === 1 ? '' : 'en'} onder` : `${extra} kolom${extra === 1 ? '' : 'men'} rechts`)
      targetOf = j => seq[start + j] ?? null
    }
    const width = Math.max(...grid.map(r => r.length))
    const targets = Array.from({ length: width }, (_, j) => targetOf(j))
    setRows(rs => {
      const out = ensureRows(rs, rowIdx + data.length + 1)
      data.forEach((cells, i) => {
        let r = { ...out[rowIdx + i], cells: { ...out[rowIdx + i].cells } }
        cells.forEach((value, j) => {
          const target = targets[j]
          if (!target) return
          const v = String(value ?? '').trim()
          if (target === 'pasted') r = withName(r, v)
          else if (target === 'version') r.version = v ? v.toUpperCase() : BASE
          else if (target === 'comment') r.comment = String(value ?? '').trim()
          else r.cells[Number(target.slice(1))] = v
        })
        out[rowIdx + i] = r
      })
      return out
    })
    markChanged()
    setNotice(ignored.length
      ? `Geplakt. Genegeerd: ${ignored.join(', ')}.`
      : header ? `Geplakt; ${flipped ? 'rijen' : 'kolommen'} gekoppeld op vraagtitel.` : '')
  }

  // ── Keyboard ───────────────────────────────────────────────────────────────
  function focusCell(rowIdx, colIdx) {
    if (rowIdx >= rowsRef.current.length) setRows(rs => ensureRows(rs, rowIdx + 1))
    setTimeout(() => {
      const r = rowsRef.current[rowIdx]
      const el = r && inputs.current[`${r.key}:${colKeys[colIdx]}`]
      if (el) { el.focus(); el.select?.() }
    }, 0)
  }
  function handleKey(e, rowIdx, colKey) {
    const c = colKeys.indexOf(colKey)
    if (flipped) {
      // Leerling per kolom: Enter = omlaag (volgende vraag), Tab = volgende leerling
      if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const up = e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey)
        if (up) c > 0 ? focusCell(rowIdx, c - 1) : e.key === 'Enter' && rowIdx > 0 && focusCell(rowIdx - 1, colKeys.length - 1)
        else c < colKeys.length - 1 ? focusCell(rowIdx, c + 1) : e.key === 'Enter' && focusCell(rowIdx + 1, 0)
      } else if (e.key === 'Tab') {
        e.preventDefault()
        focusCell(e.shiftKey ? Math.max(0, rowIdx - 1) : rowIdx + 1, c)
      }
      return
    }
    if (e.key === 'Enter') { e.preventDefault(); focusCell(e.shiftKey ? Math.max(0, rowIdx - 1) : rowIdx + 1, c) }
    else if (e.key === 'Tab') {
      e.preventDefault()
      if (e.shiftKey) c > 0 ? focusCell(rowIdx, c - 1) : rowIdx > 0 && focusCell(rowIdx - 1, colKeys.length - 1)
      else c < colKeys.length - 1 ? focusCell(rowIdx, c + 1) : focusCell(rowIdx + 1, 0)
    }
    else if (e.key === 'ArrowDown') { e.preventDefault(); focusCell(rowIdx + 1, c) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusCell(Math.max(0, rowIdx - 1), c) }
  }

  function jumpTo(p) {
    const idx = rows.findIndex(r => r.key === p.rowKey)
    if (idx < 0) return
    const ck = p.col !== null && p.col !== undefined ? `q${p.col}` : 'pasted'
    const el = inputs.current[`${p.rowKey}:${ck}`]
    if (el) { el.scrollIntoView({ block: 'center', inline: 'center' }); el.focus(); el.select?.() }
  }

  // ── Save ───────────────────────────────────────────────────────────────────
  function startSave() {
    if (check.errors > 0) return
    const keep = new Set(rows.filter(r => r.studentId && !r.skip && rowHasData(r)).map(r => r.studentId))
    const removed = (session.student_order || []).filter(sid => !keep.has(sid))
      .map(sid => ({ id: sid, name: byId[sid]?.name || `Leerling ${sid}` }))
    if (removed.length) setConfirmRemove(removed)
    else save([])
  }

  async function save(remove) {
    setConfirmRemove(null)
    setSaving(true)
    setError('')
    clearTimeout(timer.current)
    timer.current = null
    try {
      if (busy.current) await busy.current
      const upTo = changes.current
      const { payload, empty } = buildPayload(rowsRef.current, false)
      await api.saveMatrix(id, { rows: payload, remove: remove.map(x => x.id), close: true })
      savedUpTo.current = Math.max(savedUpTo.current, upTo)
      setStatus({ state: 'saved', time: new Date(), msg: '' })
      if (empty === 0 && payload.length > 0) {
        navigate(test.grading_method ? `/sessions/${id}/review` : `/reports/session/${id}`)
        return
      }
      await load()
      setNotice(payload.length === 0 ? 'Opgeslagen.' : `Opgeslagen. Nog ${empty} lege cel${empty === 1 ? '' : 'len'}: vul ze hier aan of in Per leerling / Per vraag.`)
    } catch (e) {
      setError(api.errorText(e, 'Opslaan mislukt.'))
    } finally {
      setSaving(false)
    }
  }

  async function switchMode(mode) {
    if (mode === 'matrix') return
    if (!(await flushNow())) { setError('Nog niet opgeslagen: wisselen kan zodra alles is opgeslagen.'); return }
    try {
      await api.setSessionMode(id, mode)
      navigate(`/sessions/${id}/grade`)
    } catch { setError('Wisselen mislukt.') }
  }

  if (error && !session) return <div className="page"><div className="alert alert-error">{error}</div></div>
  if (!session || !test) return <div className="page">Laden...</div>

  const errors = check.problems.filter(p => p.level === 'error')
  const warnings = check.problems.filter(p => p.level === 'warning')
  const listShown = showAll ? check.problems : [...errors, ...warnings].slice(0, 6)
  const ticked = sessionVersions(session, test)

  // One cell of a leerling (r) for a field: 'pasted', 'student', 'route', 'version',
  // 'comment' or a vraag column. Shared by both layouts; flipped puts a leerling per column.
  function cellFor(field, r, rowIdx) {
    const issues = check.rowIssues[r.key] || []
    const reg = ck => el => { if (el) inputs.current[`${r.key}:${ck}`] = el; else delete inputs.current[`${r.key}:${ck}`] }
    const data = rowHasData(r)
    const skip = flipped && r.skip ? ' mx-skipped' : ''
    const key = `${typeof field === 'string' ? field : `q${field.idx}`}:${r.key}`
    const at = flipped ? { 'data-row': rowIdx } : {}
    if (field === 'pasted') {
      return (
        <td key={key} {...at} className={(flipped ? 'mx-rec' : 'mx-sticky mx-name') + skip}>
          <input ref={reg('pasted')} value={r.pasted} data-cell="pasted"
            onChange={e => updateRow(r.key, x => withName(x, e.target.value))}
            onPaste={e => handlePaste(e, rowIdx, 'pasted')} onKeyDown={e => handleKey(e, rowIdx, 'pasted')}
            onFocus={e => e.target.select()} />
        </td>
      )
    }
    if (field === 'student') {
      const nameLevel = r.skip ? 'skip' : !r.studentId ? (r.pasted || data ? 'error' : '') : issues.some(i => i.level === 'error') ? 'error' : (!r.sure && !r.manual && r.pasted) ? 'warning' : 'ok'
      return (
        <td key={key} {...at} className={`mx-student mx-${nameLevel}${skip}`} title={issues.map(i => i.msg).join('\n')}>
          <select value={r.skip ? 'skip' : r.studentId ?? ''} data-cell="student"
            onChange={e => updateRow(r.key, x => chooseStudent(x, e.target.value))}>
            <option value="">{r.pasted || data ? 'Kies leerling…' : ''}</option>
            <option value="skip">Overslaan</option>
            {students.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </td>
      )
    }
    if (field === 'route') {
      return (
        <td key={key} {...at} className={(r.studentId && !r.route ? 'mx-error' : '') + skip}>
          {r.studentId ? (
            <select value={r.route || ''} className={`mx-route mx-route-${r.route}`} data-cell="route"
              onChange={e => updateRow(r.key, x => ({ ...x, route: e.target.value }))}>
              {!r.route && <option value="">kies</option>}
              {ROUTES.map(x => <option key={x} value={x}>{x}</option>)}
            </select>
          ) : null}
        </td>
      )
    }
    if (field === 'version') {
      return (
        <td key={key} {...at} className={(versions.includes(r.version || BASE) ? '' : 'mx-error') + skip}>
          {(r.studentId || data) && (
            <select value={r.version || BASE} data-cell="version"
              onChange={e => updateRow(r.key, x => ({ ...x, version: e.target.value }))}>
              {!versions.includes(r.version || BASE) && <option value={r.version}>{r.version}?</option>}
              {versions.map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          )}
        </td>
      )
    }
    if (field === 'comment') {
      return (
        <td key={key} {...at} className={`mx-comment ${issues.some(i => i.msg.includes('alleen getallen')) ? 'mx-empty' : ''}${skip}`}
          title={flipped ? r.comment : undefined}>
          <input ref={reg('comment')} value={r.comment} data-cell="comment"
            onChange={e => updateRow(r.key, x => ({ ...x, comment: e.target.value }))}
            onPaste={e => handlePaste(e, rowIdx, 'comment')} onKeyDown={e => handleKey(e, rowIdx, 'comment')}
            onFocus={e => e.target.select()} />
        </td>
      )
    }
    const col = field
    const q = rowQuestion(col, r)
    const c = check.cells[`${r.key}:${col.idx}`]
    const nvt = r.studentId && (!q || !(q.routes || []).includes(r.route))
    const cls = c?.level === 'error' ? 'mx-error' : c?.level === 'empty' ? 'mx-empty' : nvt ? 'mx-nvt' : ''
    return (
      <td key={key} {...at} className={`mx-cell ${cls}${skip}`} title={c?.msg || (nvt ? 'n.v.t.' : '')}>
        <input ref={reg(`q${col.idx}`)} value={r.cells[col.idx] ?? ''} data-cell={`q${col.idx}`}
          inputMode="numeric" placeholder={nvt ? 'n.v.t.' : ''}
          onChange={e => updateRow(r.key, x => ({ ...x, cells: { ...x.cells, [col.idx]: e.target.value } }))}
          onPaste={e => handlePaste(e, rowIdx, `q${col.idx}`)} onKeyDown={e => handleKey(e, rowIdx, `q${col.idx}`)}
          onFocus={e => e.target.select()} />
      </td>
    )
  }

  return (
    <div className="page matrix-page" data-matrix-page>
      <div className="page-header" style={{ alignItems: 'flex-start' }}>
        <div>
          <h1 style={{ marginBottom: 4 }}>Beoordelingen invoeren</h1>
          <div className="text-muted">{test.name} · klas {session.class_name}</div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
          <div className="mode-switch" role="group" aria-label="Nakijkvolgorde" style={{ marginTop: 0, minWidth: 380 }}>
            {[['horizontal', 'Per vraag'], ['vertical', 'Per leerling'], ['matrix', 'Beoordelingen invoeren']].map(([v, label]) => (
              <button key={v} type="button" className={v === 'matrix' ? 'active' : ''} aria-pressed={v === 'matrix'}
                onClick={() => switchMode(v)}>{label}</button>
            ))}
          </div>
          <div className="gap-8">
            <ShortcutsButton mode={flipped ? 'matrixFlipped' : 'matrix'} />
            <SaveStatus status={status} />
            <button className="btn btn-primary" onClick={startSave} disabled={saving || check.errors > 0} data-matrix-save
              title={check.errors > 0 ? 'Los eerst de rode fouten op' : 'Opslaan en naar de controleronde'}>
              {saving ? 'Opslaan...' : 'Klaar'}
            </button>
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', marginTop: -6, marginBottom: 12 }}>
        <p className="text-muted" style={{ fontSize: 13, margin: 0, flex: 1 }} data-matrix-help>
          {flipped ? (
            <>
              Kopieer in Excel de namen met de punten eronder (een leerling per kolom) en plak ze in de eerste cel van <em>Geplakte naam</em>.
              Plak je de kolom met vraagtitels mee, dan worden de rijen op titel gekoppeld. Enter = volgende vraag, Shift+Enter = vorige,
              Tab = volgende leerling, Shift+Tab = vorige.
            </>
          ) : (
            <>
              Kopieer in Excel de namen met de punten erachter en plak ze in de eerste cel van <em>Geplakte naam</em>. Plak je de kopregel met vraagtitels mee,
              dan worden de kolommen op titel gekoppeld. Enter = rij omlaag, Shift+Enter = omhoog, Tab = volgende kolom, Shift+Tab = vorige.
            </>
          )}
        </p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={toggleFlip} data-matrix-flip style={{ whiteSpace: 'nowrap' }}
          title="Kolommen en rijen omdraaien">
          ⇄ {flipped ? 'Leerlingen onder elkaar' : 'Leerlingen naast elkaar'}
        </button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-warning" style={{ fontSize: 13 }} data-matrix-notice>{notice}</div>}

      {(check.problems.length > 0 || check.missing.length > 0 || notSaved.length > 0) && (
        <div className="card matrix-problems" data-matrix-problems>
          {check.problems.length > 0 && (
            <>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>
                {errors.length > 0 && <span style={{ color: '#b91c1c' }}>{errors.length} {errors.length === 1 ? 'fout' : 'fouten'} (eerst oplossen)</span>}
                {errors.length > 0 && warnings.length > 0 && ' · '}
                {warnings.length > 0 && <span style={{ color: '#b45309' }}>{warnings.length} {warnings.length === 1 ? 'waarschuwing' : 'waarschuwingen'}</span>}
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                {listShown.map((p, i) => (
                  <li key={i} style={{ color: p.level === 'error' ? '#b91c1c' : '#92400e' }}>
                    <button type="button" className="link-button" onClick={() => jumpTo(p)}>{p.msg}</button>
                  </li>
                ))}
              </ul>
              {check.problems.length > listShown.length && (
                <button type="button" className="link-button" style={{ fontSize: 12, marginTop: 4 }} onClick={() => setShowAll(true)}>
                  Toon alle {check.problems.length}
                </button>
              )}
            </>
          )}
          {check.missing.length > 0 && (
            <div style={{ fontSize: 13, marginTop: check.problems.length ? 8 : 0 }} data-matrix-missing>
              <strong>Niet in je lijst ({check.missing.length}):</strong> {check.missing.map(s => s.name).join(', ')}. Zij komen niet in de stapel (inhaler).
            </div>
          )}
          {notSaved.length > 0 && (
            <div style={{ fontSize: 13, marginTop: 6, color: '#92400e' }}>
              Zonder punten, wordt niet opgeslagen: {notSaved.map(r => byId[r.studentId]?.name).join(', ')}.
            </div>
          )}
        </div>
      )}

      {columns.some(c => Object.values(c.perVersion).some(q => criteriaOf(q))) && (
        <div className="text-muted" style={{ fontSize: 12.5, margin: '6px 0' }} data-matrix-criteria-hint>
          Vragen met voorwaarden: vul het aantal goede voorwaarden in. Was een verplichte voorwaarde fout, zet er een f achter (bijv. 2f).
          Welke voorwaarde ontbrak zie je dan niet op het rapport; kijk de vraag daarvoor met vakjes na.
        </div>
      )}
      <div className="matrix-scroll">
        {flipped ? (
          <table className="matrix-table matrix-flipped" data-matrix-flipped>
            <thead>
              <tr>
                <th className="mx-label">Geplakte naam</th>
                <th className="mx-allow">Toegestaan</th>
                {rows.map((r, rowIdx) => cellFor('pasted', r, rowIdx))}
              </tr>
              <tr className="mx-row2">
                <th className="mx-label">Leerling</th>
                <th className="mx-allow"></th>
                {rows.map((r, rowIdx) => cellFor('student', r, rowIdx))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th className="mx-label">Route</th>
                <th className="mx-allow"></th>
                {rows.map((r, rowIdx) => cellFor('route', r, rowIdx))}
              </tr>
              {versions && (
                <tr>
                  <th className="mx-label">Versie</th>
                  <th className="mx-allow">{ticked.join(', ')}</th>
                  {rows.map((r, rowIdx) => cellFor('version', r, rowIdx))}
                </tr>
              )}
              {columns.map(c => (
                <tr key={c.idx}>
                  <th className="mx-label mx-q" title={c.description.replace(/\$/g, '')}>
                    <span className="mx-qtitle">{c.title}</span>
                    <span className="mx-qdesc"><MathText text={c.description} /></span>
                  </th>
                  <th className="mx-allow">{allowedText(c, versions)}</th>
                  {rows.map((r, rowIdx) => cellFor(c, r, rowIdx))}
                </tr>
              ))}
              <tr>
                <th className="mx-label">Opmerking</th>
                <th className="mx-allow">tekst</th>
                {rows.map((r, rowIdx) => cellFor('comment', r, rowIdx))}
              </tr>
            </tbody>
          </table>
        ) : (
          <table className="matrix-table">
            <thead>
              <tr>
                <th className="mx-sticky mx-name">Geplakte naam</th>
                <th className="mx-student">Leerling</th>
                <th>Route</th>
                {versions && <th>Versie</th>}
                {columns.map(c => (
                  <th key={c.idx} className="mx-q" title={c.description.replace(/\$/g, '')}>
                    <div className="mx-qtitle">{c.title}</div>
                    <div className="mx-qdesc"><MathText text={c.description} /></div>
                  </th>
                ))}
                <th className="mx-comment">Opmerking</th>
              </tr>
              <tr className="mx-allowed">
                <th className="mx-sticky mx-name">Toegestaan</th>
                <th></th>
                <th></th>
                {versions && <th>{ticked.join(', ')}</th>}
                {columns.map(c => <th key={c.idx}>{allowedText(c, versions)}</th>)}
                <th>tekst</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, rowIdx) => (
                <tr key={r.key} data-row={rowIdx} className={r.skip ? 'mx-skipped' : ''}>
                  {cellFor('pasted', r, rowIdx)}
                  {cellFor('student', r, rowIdx)}
                  {cellFor('route', r, rowIdx)}
                  {versions && cellFor('version', r, rowIdx)}
                  {columns.map(col => cellFor(col, r, rowIdx))}
                  {cellFor('comment', r, rowIdx)}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <button className="btn btn-secondary btn-sm" onClick={() => setRows(rs => ensureRows(rs, rs.length + 5))} data-matrix-more>
          {flipped ? '+ 5 kolommen' : '+ 5 rijen'}
        </button>
        <Link to="/sessions/new" className="btn btn-secondary btn-sm">Terug naar Nakijken</Link>
      </div>

      {leaveAsk && (
        <div className="modal-backdrop" data-matrix-leave>
          <div className="card modal-card" style={{ maxWidth: 440 }}>
            <h2 style={{ fontSize: 16, marginBottom: 10 }}>Niet opgeslagen</h2>
            <p style={{ marginBottom: 16 }}>
              Je laatste wijzigingen staan nog niet op de Pi.{status.msg ? ` ${status.msg}` : ''} Als je nu weggaat, ben je ze kwijt.
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" data-choice="stay" onClick={() => { setLeaveAsk(false); blocker.reset?.(); schedule(0) }}>Blijven</button>
              <button className="btn btn-secondary" data-choice="leave" onClick={() => { setLeaveAsk(false); clearTimeout(timer.current); blocker.proceed?.() }}>Toch weggaan</button>
            </div>
          </div>
        </div>
      )}

      {confirmRemove && (
        <div className="modal-backdrop" data-matrix-confirm>
          <div className="card modal-card" style={{ maxWidth: 480 }}>
            <h2 style={{ fontSize: 16, marginBottom: 10 }}>
              {confirmRemove.length === 1 ? '1 leerling wordt gewist' : `${confirmRemove.length} leerlingen worden gewist`}
            </h2>
            <p style={{ marginBottom: 8 }}>{confirmRemove.map(x => x.name).join(', ')}</p>
            <p className="text-muted" style={{ fontSize: 13, marginBottom: 16 }}>
              Hun punten, beoordeling en opmerking in deze nakijkronde verdwijnen en ze komen bij Inhalers. Doorgaan?
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-danger" onClick={() => save(confirmRemove)} data-choice="remove">Doorgaan en opslaan</button>
              <button className="btn btn-secondary" onClick={() => setConfirmRemove(null)} data-choice="cancel">Annuleren</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// "Opslaan...", "Opgeslagen 14:05" or "Niet opgeslagen", next to Klaar
function SaveStatus({ status }) {
  const time = status.time ? status.time.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }) : ''
  if (status.state === 'error') {
    return <span style={{ fontSize: 13, color: '#b91c1c', fontWeight: 600 }} title={status.msg} data-matrix-status="error">Niet opgeslagen</span>
  }
  const text = status.state === 'saved' ? (time ? `Opgeslagen ${time}` : 'Wordt automatisch opgeslagen') : 'Opslaan...'
  return <span className="text-muted" style={{ fontSize: 13 }} data-matrix-status={status.state}>{text}</span>
}

// Rows for the leerlingen already in the stack (with their points), then the draft rows of
// unlinked names from this browser, plus empty rows.
function initialRows(sess, test, klas, scoreList, draft = []) {
  const byId = Object.fromEntries(klas.map(s => [s.id, s]))
  const scores = {}
  for (const sc of scoreList) scores[`${sc.question_id}-${sc.student_id}`] = sc
  const cols = questionColumns(test)
  const rows = []
  for (const sid of sess.student_order || []) {
    const st = byId[sid]
    if (!st) continue
    const version = st.version || BASE
    const cells = {}
    for (const col of cols) {
      const q = col.perVersion[version]
      const sc = q && scores[`${q.id}-${sid}`]
      if (sc && !sc.excluded && sc.points !== null && sc.points !== undefined) {
        cells[col.idx] = String(sc.points) + (questionFailed(q, sc) ? 'f' : '')
      }
    }
    rows.push({ key: newKey(), pasted: st.name, studentId: sid, sure: true, manual: true, skip: false,
      route: st.route, version, cells, comment: (sess.student_comments || {})[sid] || '' })
  }
  for (const d of draft) {
    rows.push({ ...emptyRow(), pasted: d.pasted || '', route: d.route || null, version: d.version || BASE,
      cells: d.cells || {}, comment: d.comment || '' })
  }
  const total = Math.max(klas.length + 2, rows.length + 3)
  while (rows.length < total) rows.push(emptyRow())
  return rows
}

// A voorwaarden-vraag whose verplichte voorwaarde was fout: shown as "2f" in the matrix
function questionFailed(q, sc) {
  const crit = criteriaOf(q)
  if (!crit) return false
  if (Array.isArray(sc.checks) && sc.checks.length === crit.length) return crit.some((c, i) => c.required && sc.checks[i] === false)
  return !!sc.checks && sc.checks.required_ok === false
}
