import { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import * as api from '../api.js'
import RubricLevels from '../components/RubricLevels.jsx'
import BackButton from '../components/BackButton.jsx'
import { PYRAMID_LEVELS, pyramidLabel, DOMAINS } from '../constants.js'
import { getCijferConfig } from '../utils/gradingLogic.js'
import OpdrachtEdit from './OpdrachtEdit.jsx'
import ShareLeaveGuard, { markUnshared } from '../components/ShareUpdatePrompt.jsx'
import MathText, { MathPreview, MathHint } from '../components/MathText.jsx'
import GraphTools from '../components/GraphTools.jsx'
import RegradeDialog from '../components/RegradeDialog.jsx'
import { testVersions, hasVersions, testQuestions, gradingOf, differingTotals, levelOverview, LEVELS, BASE } from '../utils/versions.js'
import { questionTitle, duplicateTitles } from '../utils/questionTitle.js'
import { criteriaOf, ruleText } from '../utils/criteria.js'
import { RuleText } from '../components/LearningGoals.jsx'

const ROUTES_ALL = ['oranje', 'geel', 'blauw']
const EMPTY_Q = { title: '', description: '', answer: '', max_score: 1, routes: ['oranje', 'geel', 'blauw'], domain: DOMAINS[0], pyramid_level: PYRAMID_LEVELS[0].value, learning_goal: '', learning_goal_threshold: '', mode: 'points', criteria: [], criteria_thresholds: {} }
const EMPTY_CONFIG = { oranje: { beheerst: '', expert: '' }, geel: { beheerst: '', expert: '' }, blauw: { beheerst: '', expert: '' } }

// The vraag form holds the same content as the stored vraag (routes in any order, empty = null)
function sameQuestion(payload, q) {
  const norm = v => (v === '' || v === undefined ? null : v)
  return Object.keys(payload).every(k => k === 'routes'
    ? JSON.stringify([...(payload.routes || [])].sort()) === JSON.stringify([...(q.routes || [])].sort())
    : JSON.stringify(norm(payload[k])) === JSON.stringify(norm(q[k])))
}

export default function TestEdit() {
  const { id } = useParams()
  const [test, setTest] = useState(null)
  const [editingQ, setEditingQ] = useState(null)   // null | 'new' | question obj
  const [qForm, setQForm] = useState(EMPTY_Q)
  const [nameEdit, setNameEdit] = useState(false)
  const [testName, setTestName] = useState('')
  const [error, setError] = useState('')
  const [version, setVersion] = useState(BASE)   // versie being shown/edited
  const [versionBusy, setVersionBusy] = useState(false)

  // Grading config state
  const [gradingMethod, setGradingMethod] = useState(null)   // null | 'points' | 'goals'
  const [gradeConfig, setGradeConfig] = useState(EMPTY_CONFIG)
  const [cijferForm, setCijferForm] = useState({ multiplier: '9', offset: '1' })
  const [gradingError, setGradingError] = useState('')
  const [gradingSaved, setGradingSaved] = useState(false)   // false | message shown after saving
  const [regrade, setRegrade] = useState(null)   // { payload, preview } while the popup asks
  const [regradeBusy, setRegradeBusy] = useState(false)
  const [qFormBase, setQFormBase] = useState(null)   // qForm as it was when the form opened
  const [gradingBase, setGradingBase] = useState(null) // grading settings as last loaded/saved
  const [saveCount, setSaveCount] = useState(0)   // saved changes this visit
  const [askCount, setAskCount] = useState(0)     // Opslaan clicks that saved: ask to share right away
  const gradingKey = JSON.stringify(gradingMethod === 'cijfer' ? [gradingMethod, cijferForm] : gradingMethod ? [gradingMethod, gradeConfig] : null)

  useEffect(() => { if (test && gradingBase === null) setGradingBase(gradingKey) }, [test])  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (editingQ !== null && qFormBase === null) setQFormBase(JSON.stringify(qForm)) }, [editingQ])  // eslint-disable-line react-hooks/exhaustive-deps

  const unsaved = !!test && (
    (editingQ !== null && qFormBase !== null && JSON.stringify(qForm) !== qFormBase) ||
    (nameEdit && testName.trim() !== test.name) ||
    (gradingBase !== null && gradingKey !== gradingBase)
  )

  function changed({ ask = false } = {}) {
    setSaveCount(n => n + 1)
    if (ask) setAskCount(n => n + 1)
    markUnshared(test)
  }

  // The normering form shows the normering of the versie being edited
  function loadGrading(t, v) {
    const { grading_method: method, grade_config: cfg } = gradingOf(t, v)
    setGradingMethod(method || null)
    setGradingError('')
    let cf = { multiplier: '9', offset: '1' }
    let gc = EMPTY_CONFIG
    if (method === 'cijfer') {
      const c = getCijferConfig(cfg)
      cf = { multiplier: String(c.multiplier), offset: String(c.offset) }
    } else if (method && cfg) {
      gc = {
        oranje: { beheerst: cfg.oranje?.beheerst ?? '', expert: cfg.oranje?.expert ?? '' },
        geel:   { beheerst: cfg.geel?.beheerst   ?? '', expert: cfg.geel?.expert   ?? '' },
        blauw:  { beheerst: cfg.blauw?.beheerst  ?? '', expert: cfg.blauw?.expert  ?? '' },
      }
    }
    setCijferForm(cf)
    setGradeConfig(gc)
    setGradingBase(JSON.stringify(method === 'cijfer' ? [method, cf] : method ? [method, gc] : null))
  }

  useEffect(() => {
    api.getTest(id)
      .then(t => {
        setTest(t)
        setTestName(t.name)
        loadGrading(t, BASE)
      })
      .catch(() => setError('Fout bij laden van toets.'))
  }, [id])

  // The vragen of the versie being shown (every versie has vragen of its own)
  const vQuestions = test ? testQuestions(test, version) : []

  function selectVersion(v) {
    if (v === version) return
    if (gradingBase !== null && gradingKey !== gradingBase &&
        !confirm(`De beoordeling van versie ${version} is gewijzigd maar niet opgeslagen. Toch naar versie ${v}?`)) return
    setVersion(v)
    loadGrading(test, v)
  }

  async function saveName() {
    if (!testName.trim()) { setError('Naam mag niet leeg zijn.'); return }
    if (testName.trim() === test.name) { setTestName(test.name); setNameEdit(false); return }   // nothing changed
    try {
      const updated = await api.updateTest(id, { name: testName.trim() })
      setTest(t => ({ ...t, name: updated.name }))
      setTestName(updated.name)
      setNameEdit(false)
      changed()
    } catch { setError('Opslaan mislukt.') }
  }

  function startNewQ() {
    const nextOrder = vQuestions.length
    setQForm({ ...EMPTY_Q, order: nextOrder })
    setEditingQ('new')
    setError('')
  }

  function startEditQ(q) {
    setQForm({
      title: q.title || '',
      description: q.description,
      answer: q.answer,
      max_score: q.max_score,
      routes: q.routes || [],
      domain: q.domain || '',
      pyramid_level: q.pyramid_level,
      learning_goal: q.learning_goal || '',
      learning_goal_threshold: q.learning_goal_threshold ?? '',
      mode: criteriaOf(q) ? 'criteria' : 'points',
      criteria: (criteriaOf(q) || []).map(c => ({ ...c })),
      criteria_thresholds: Object.fromEntries(Object.entries(q.criteria_thresholds || {}).map(([r, n]) => [r, String(n)])),
    })
    setEditingQ(q)
    setError('')
  }

  function cancelQ() { setEditingQ(null); setQFormBase(null); setError('') }

  function toggleRoute(r) {
    setQForm(f => {
      const has = f.routes.includes(r)
      return { ...f, routes: has ? f.routes.filter(x => x !== r) : [...f.routes, r] }
    })
  }

  async function saveQ() {
    if (!qForm.description.trim()) { setError('Omschrijving is verplicht.'); return }
    if (!qForm.domain) { setError('Domein is verplicht.'); return }
    if (qForm.routes.length === 0) { setError('Selecteer minimaal één route.'); return }
    const useCriteria = qForm.mode === 'criteria'
    const crit = useCriteria ? sortCriteria(qForm.criteria.map(c => ({ name: c.name.trim(), required: !!c.required })).filter(c => c.name)) : null
    if (useCriteria && !crit.length) { setError('Voeg minimaal één voorwaarde toe.'); return }
    const nOther = useCriteria ? crit.filter(c => !c.required).length : 0
    let critThresholds = null
    if (useCriteria) {
      critThresholds = {}
      for (const r of qForm.routes) {
        const raw = qForm.criteria_thresholds[r]
        const n = raw === undefined || raw === '' ? nOther : parseInt(raw)
        if (isNaN(n) || n < 0 || n > nOther) { setError(`Aantal voorwaarden voor ${r} moet tussen 0 en ${nOther} liggen.`); return }
        critThresholds[r] = n
      }
    }
    const maxScore = useCriteria ? crit.length : parseInt(qForm.max_score)
    const goalName = qForm.learning_goal.trim() || null
    const threshold = !useCriteria && qForm.learning_goal_threshold !== '' ? parseInt(qForm.learning_goal_threshold) : null
    if (!useCriteria && ((goalName && threshold === null) || (!goalName && threshold !== null))) {
      setError('Vul zowel een leerdoelnaam als een drempelwaarde in, of laat beide leeg.')
      return
    }
    if (threshold !== null && (isNaN(threshold) || threshold < 1 || threshold > maxScore)) {
      setError(`Drempelwaarde moet tussen 1 en ${maxScore} liggen.`)
      return
    }
    const { mode: _mode, ...rest } = qForm
    const payload = { ...rest, title: (qForm.title || '').trim() || null, max_score: maxScore, learning_goal: goalName,
      learning_goal_threshold: threshold, criteria: crit, criteria_thresholds: critThresholds }
    // Opslaan without any change: just close the form (no save, no share question)
    if (editingQ !== 'new' && sameQuestion(payload, editingQ)) { cancelQ(); return }
    try {
      if (editingQ === 'new') {
        await api.createQuestion({ ...payload, test_id: parseInt(id), order: vQuestions.length, version })
      } else {
        await api.updateQuestion(editingQ.id, payload)
      }
      const t = await api.getTest(id)
      setTest(t)
      setEditingQ(null)
      setQFormBase(null)
      changed({ ask: true })
      await askRegradeAfterQuestion(t)
    } catch (e) { setError(api.errorText(e, 'Opslaan mislukt.')) }
  }

  // A changed vraag (voorwaarden, drempel) can change stored results: same popup as the normering
  async function askRegradeAfterQuestion(t) {
    const { grading_method: method, grade_config: config } = gradingOf(t, version)
    if (!method || !config || method === 'cijfer') return
    try {
      const payload = { grading_method: method, grade_config: config }
      const preview = await api.regradePreview(id, { ...payload, version })
      if (preview.changes.length) setRegrade({ payload, preview })
    } catch { /* no preview: nothing to ask */ }
  }

  function setCriterion(i, patch) {
    setQForm(f => ({ ...f, criteria: f.criteria.map((c, j) => (j === i ? { ...c, ...patch } : c)) }))
  }

  async function removeQ(qid) {
    if (!confirm(hasVersions(test) ? `Vraag verwijderen uit versie ${version}? De andere versies houden hun vragen.` : 'Vraag verwijderen?')) return
    try {
      await api.deleteQuestion(qid)
      setTest(await api.getTest(id))
      changed()
    } catch { setError('Verwijderen mislukt.') }
  }

  async function saveGrading() {
    setGradingError('')
    if (gradingBase !== null && gradingKey === gradingBase) {   // nothing changed: no save, no share question
      setGradingSaved('Geen wijzigingen.')
      setTimeout(() => setGradingSaved(false), 2000)
      return
    }
    if (gradingMethod === 'cijfer') {
      const m = parseFloat(String(cijferForm.multiplier).replace(',', '.'))
      const o = parseFloat(String(cijferForm.offset).replace(',', '.'))
      if (isNaN(m) || isNaN(o)) { setGradingError('Vul beide waarden van de formule in.'); return }
      if (m <= 0) { setGradingError('De vermenigvuldiger moet groter zijn dan 0.'); return }
    } else if (gradingMethod) {
      for (const route of ROUTES_ALL) {
        const b = parseInt(gradeConfig[route].beheerst)
        const e = parseInt(gradeConfig[route].expert)
        if (isNaN(b) || isNaN(e)) { setGradingError('Vul alle drempelwaarden in.'); return }
        if (b >= e) { setGradingError(`Beheerst-drempel moet lager zijn dan Expert-drempel (${route}).`); return }
        if (gradingMethod === 'points' && (b < 0 || b > 100 || e < 0 || e > 100)) {
          setGradingError('Percentages moeten tussen 0 en 100 liggen.'); return
        }
        if (gradingMethod === 'goals' && (b < 1 || e < 1)) {
          setGradingError('Aantal leerdoelen moet minimaal 1 zijn.'); return
        }
      }
    }

    const payload = gradingMethod === 'cijfer'
      ? {
          grading_method: 'cijfer',
          grade_config: {
            cijfer: {
              multiplier: parseFloat(String(cijferForm.multiplier).replace(',', '.')),
              offset: parseFloat(String(cijferForm.offset).replace(',', '.')),
            },
          },
        }
      : gradingMethod
      ? {
          grading_method: gradingMethod,
          grade_config: {
            oranje: { beheerst: parseInt(gradeConfig.oranje.beheerst), expert: parseInt(gradeConfig.oranje.expert) },
            geel:   { beheerst: parseInt(gradeConfig.geel.beheerst),   expert: parseInt(gradeConfig.geel.expert) },
            blauw:  { beheerst: parseInt(gradeConfig.blauw.beheerst),  expert: parseInt(gradeConfig.blauw.expert) },
          },
        }
      : { grading_method: null, grade_config: null }

    // Stored results that would change: ask first (normering switched off: no popup)
    if (payload.grading_method) {
      try {
        const preview = await api.regradePreview(id, { ...payload, version })
        if (preview.changes.length) { setRegrade({ payload, preview }); return }
      } catch { /* no preview: just save */ }
    }
    await storeGrading(payload)
  }

  async function storeGrading(payload, includeManual = null) {
    try {
      const updated = await api.updateTest(id, { ...payload, version })
      let message = hasVersions(test) ? `Beoordeling van versie ${version} opgeslagen.` : 'Beoordelingsinstelling opgeslagen.'
      if (includeManual !== null) {
        const { changed: n } = await api.regradeTest(id, includeManual, version)
        message = `${message} ${n} ${n === 1 ? 'resultaat' : 'resultaten'} omgezet.`
      }
      setTest(t => ({ ...t, grading_method: updated.grading_method, grade_config: updated.grade_config, version_grading: updated.version_grading }))
      setGradingSaved(message)
      setGradingBase(gradingKey)
      setTimeout(() => setGradingSaved(false), includeManual !== null ? 4000 : 2000)
      changed({ ask: true })
    } catch { setGradingError('Opslaan mislukt.') }
  }

  async function answerRegrade(includeManual) {
    setRegradeBusy(true)
    try { await storeGrading(regrade.payload, includeManual) } finally {
      setRegradeBusy(false)
      setRegrade(null)
    }
  }

  async function moveQ(idx, dir) {
    const qs = [...vQuestions]
    const targetIdx = idx + dir
    if (targetIdx < 0 || targetIdx >= qs.length) return
    ;[qs[idx], qs[targetIdx]] = [qs[targetIdx], qs[idx]]
    const reorderItems = qs.map((q, i) => ({ question_id: q.id, order: i }))
    try {
      await api.reorderQuestions(reorderItems)
      setTest(await api.getTest(id))
      changed()
    } catch { setError('Volgorde opslaan mislukt.') }
  }

  async function addVersion() {
    setVersionBusy(true)
    try {
      const t = await api.addTestVersion(id, version)
      setTest(t)
      const nv = t.versions[t.versions.length - 1]
      setVersion(nv)
      loadGrading(t, nv)
      changed({ ask: true })
    } catch (e) { setError(api.errorText(e, 'Versie toevoegen mislukt.')) } finally { setVersionBusy(false) }
  }

  async function removeVersion(v) {
    setVersionBusy(true)
    try {
      const usage = await api.getTestVersionUsage(id, v)
      const msg = usage.count
        ? `Versie ${v} verwijderen?\n\n${usage.count} ${usage.count === 1 ? 'leerling heeft' : 'leerlingen hebben'} deze versie gemaakt (${usage.students.join(', ')}). ` +
          `Hun punten en resultaat voor deze toets worden verwijderd.`
        : `Versie ${v} verwijderen? De vragen en de beoordeling van deze versie gaan verloren.`
      if (!confirm(msg)) return
      const res = await api.deleteTestVersion(id, v)
      setTest(res.test)
      setVersion(BASE)
      loadGrading(res.test, BASE)
      changed({ ask: true })
    } catch (e) { setError(api.errorText(e, 'Versie verwijderen mislukt.')) } finally { setVersionBusy(false) }
  }

  if (!test) return <div className="page"><p>Laden...</p></div>
  if (test.grading_method === 'opdracht') return <OpdrachtEdit initialTest={test} />

  const levelClass = (l) => `level-pill level-${l}`

  return (
    <div className="page">
      <ShareLeaveGuard test={test} unsaved={unsaved} saveCount={saveCount} askCount={askCount} />
      <div className="page-header">
        <div>
          {nameEdit ? (
            <div className="gap-8">
              <input
                type="text" value={testName}
                onChange={e => setTestName(e.target.value)}
                style={{ fontSize: 20, fontWeight: 700, width: 320 }}
              />
              <button className="btn btn-primary btn-sm" onClick={saveName}>OK</button>
              <button className="btn btn-secondary btn-sm" onClick={() => { setTestName(test.name); setNameEdit(false) }}>Annuleer</button>
            </div>
          ) : (
            <h1 style={{ cursor: 'default' }}>
              {test.name}
              <button className="btn btn-secondary btn-sm" style={{ marginLeft: 12 }} onClick={() => setNameEdit(true)}>✏️</button>
            </h1>
          )}
        </div>
        <BackButton fallback="/tests" />
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      <RubricLevels test={test} onChange={levels => setTest(t => ({ ...t, levels }))} />

      {/* Question form */}
      {editingQ && (
        <div className="card">
          <h2 style={{ fontSize: 16, marginBottom: hasVersions(test) ? 6 : 16 }}>
            {editingQ === 'new' ? 'Nieuwe vraag' : 'Vraag bewerken'}
            {hasVersions(test) && <span className="version-badge" style={{ marginLeft: 10 }}>Versie {version}</span>}
          </h2>
          {hasVersions(test) && (
            <p className="text-muted" style={{ fontSize: 12.5, marginBottom: 14 }}>
              {editingQ === 'new'
                ? `De nieuwe vraag komt alleen in versie ${version}.`
                : `Alles van deze vraag (ook niveaulaag, domein en routes) geldt alleen voor versie ${version}. De andere versies veranderen niet.`}
            </p>
          )}

          <div className="field" style={{ marginBottom: 12, maxWidth: 260 }}>
            <label>Vraagtitel <span className="text-muted" style={{ fontWeight: 400 }}>(optioneel, bijv. 1a of 3c)</span></label>
            <input
              type="text" value={qForm.title} maxLength={20} data-question-title
              onChange={e => setQForm(f => ({ ...f, title: e.target.value }))}
              placeholder={questionTitle({ description: qForm.description }, editingQ === 'new' ? vQuestions.length : Math.max(0, vQuestions.findIndex(x => x.id === editingQ?.id)))}
            />
            {(() => {
              const t = (qForm.title || '').trim().toLowerCase()
              const clash = t && vQuestions.some((x, i) => x.id !== editingQ?.id && questionTitle(x, i).toLowerCase() === t)
              return clash ? <div style={{ fontSize: 12, color: '#b45309', marginTop: 4 }}>Deze titel bestaat al in deze {hasVersions(test) ? 'versie' : 'toets'}.</div> : null
            })()}
          </div>

          <div className="field" style={{ marginBottom: 12 }}>
            <label>Omschrijving</label>
            <textarea
              value={qForm.description}
              onChange={e => setQForm(f => ({ ...f, description: e.target.value }))}
              rows={3}
            />
            <MathPreview text={qForm.description} />
            <MathHint />
            <GraphTools text={qForm.description} onChange={v => setQForm(f => ({ ...f, description: v }))} />
          </div>

          <div className="field" style={{ marginBottom: 12 }}>
            <label>Modelantwoord</label>
            <textarea
              value={qForm.answer}
              onChange={e => setQForm(f => ({ ...f, answer: e.target.value }))}
              rows={2}
            />
            <MathPreview text={qForm.answer} />
            <GraphTools text={qForm.answer} onChange={v => setQForm(f => ({ ...f, answer: v }))} />
          </div>

          <div className="field" style={{ marginBottom: 12 }} data-grade-mode>
            <label>Nakijken met</label>
            <div className="checkbox-row" style={{ marginTop: 6 }}>
              <label>
                <input type="radio" name="qmode" checked={qForm.mode !== 'criteria'}
                  onChange={() => setQForm(f => ({ ...f, mode: 'points' }))} /> Punten
              </label>
              <label>
                <input type="radio" name="qmode" checked={qForm.mode === 'criteria'}
                  onChange={() => setQForm(f => ({ ...f, mode: 'criteria', criteria: f.criteria.length ? f.criteria : [{ name: 'Antwoord juist', required: true }, { name: '', required: false }] }))} /> Voorwaarden
              </label>
            </div>
            {qForm.mode === 'criteria' && (
              <CriteriaForm form={qForm} setForm={setQForm} setCriterion={setCriterion} />
            )}
          </div>

          <div className="form-row">
            <div className="field">
              <label>Max. punten</label>
              {qForm.mode === 'criteria' ? (
                <div style={{ padding: '6px 0', fontSize: 13 }} data-criteria-max>
                  {qForm.criteria.filter(c => c.name.trim()).length} <span className="text-muted">(1 per voorwaarde)</span>
                </div>
              ) : (
                <input
                  type="number" min={1} max={100} value={qForm.max_score}
                  onChange={e => setQForm(f => ({ ...f, max_score: e.target.value }))}
                  style={{ width: 80 }}
                />
              )}
            </div>

            <div className="field">
              <label>Niveaulaag (De Lange)</label>
              <select value={qForm.pyramid_level} onChange={e => setQForm(f => ({ ...f, pyramid_level: e.target.value }))}>
                {PYRAMID_LEVELS.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </div>

            <div className="field">
              <label>Domein</label>
              <select
                value={qForm.domain}
                onChange={e => setQForm(f => ({ ...f, domain: e.target.value }))}
                style={{ width: 180 }}
              >
                {DOMAINS.map(d => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>

          </div>

          <div className="form-row" style={{ marginTop: 12 }}>
            <div className="field" style={{ flex: 1 }}>
              <label>Leerdoel <span className="text-muted" style={{ fontWeight: 400 }}>(optioneel)</span></label>
              <input
                type="text"
                value={qForm.learning_goal}
                onChange={e => setQForm(f => ({ ...f, learning_goal: e.target.value }))}
                placeholder="bijv. Kwadratische vergelijkingen"
                list="goal-names-list"
                style={{ width: '100%' }}
              />
              <MathPreview text={qForm.learning_goal} />
              <datalist id="goal-names-list">
                {[...new Set(
                  (test.allQuestions || test.questions)
                    .filter(q => q.learning_goal)
                    .map(q => q.learning_goal)
                )].filter(name => name !== qForm.learning_goal).map(name => <option key={name} value={name} />)}
              </datalist>
            </div>

            {qForm.mode !== 'criteria' && (
              <div className="field">
                <label>Drempel (min. punten)</label>
                <input
                  type="number" min={1} max={qForm.max_score || 100}
                  value={qForm.learning_goal_threshold}
                  onChange={e => setQForm(f => ({ ...f, learning_goal_threshold: e.target.value }))}
                  placeholder="—"
                  style={{ width: 80 }}
                />
              </div>
            )}
          </div>

          <div className="field" style={{ marginBottom: 16 }}>
            <label>Routes</label>
            <div className="checkbox-row" style={{ marginTop: 6 }}>
              {ROUTES_ALL.map(r => (
                <label key={r}>
                  <input
                    type="checkbox"
                    checked={qForm.routes.includes(r)}
                    onChange={() => toggleRoute(r)}
                  />
                  <span className={`badge badge-${r}`}>{r}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="gap-8">
            <button className="btn btn-primary" onClick={saveQ}>Opslaan</button>
            <button className="btn btn-secondary" onClick={cancelQ}>Annuleren</button>
          </div>
        </div>
      )}

      <VersionBar
        test={test} version={version} onSelect={selectVersion} onAdd={addVersion} onRemove={removeVersion}
        disabled={!!editingQ || versionBusy}
      />

      {/* Questions list */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <strong>{vQuestions.length} {vQuestions.length === 1 ? 'vraag' : 'vragen'}{hasVersions(test) ? ` in versie ${version}` : ''}</strong>
          <button className="btn btn-primary btn-sm" onClick={startNewQ} disabled={!!editingQ}>+ Vraag toevoegen</button>
        </div>

        {vQuestions.length === 0 && (
          <p className="text-muted">Nog geen vragen. Voeg de eerste vraag toe.</p>
        )}

        {duplicateTitles(vQuestions).length > 0 && (
          <div className="alert alert-warning" style={{ fontSize: 13 }} data-duplicate-titles>
            Vraagtitel komt dubbel voor: {duplicateTitles(vQuestions).join(', ')}. Bij Beoordelingen invoeren kan een kopregel dan niet goed gekoppeld worden.
          </div>
        )}
        {vQuestions.map((q, idx) => (
          <div key={q.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '12px 0', borderBottom: idx < vQuestions.length - 1 ? '1px solid #eef0f4' : 'none' }}>
            {/* Order buttons */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 2 }}>
              <button className="btn btn-secondary btn-sm" onClick={() => moveQ(idx, -1)} disabled={idx === 0} style={{ padding: '2px 8px' }}>▲</button>
              <button className="btn btn-secondary btn-sm" onClick={() => moveQ(idx, 1)} disabled={idx === vQuestions.length - 1} style={{ padding: '2px 8px' }}>▼</button>
            </div>

            {/* Content */}
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
                <span style={{ fontWeight: 700, color: '#888', fontSize: 13 }}>{questionTitle(q, idx)}</span>
                <span className={levelClass(q.pyramid_level)}>{pyramidLabel(q.pyramid_level)}</span>
                <span style={{ fontSize: 12, background: '#f0f3f8', borderRadius: 4, padding: '2px 7px', color: '#555' }}>{q.domain || '—'}</span>
                {q.learning_goal && (
                  <span style={{ fontSize: 12, background: '#e8f0fc', borderRadius: 4, padding: '2px 7px', color: '#1a6ecc' }}>
                    <MathText text={q.learning_goal} />{q.learning_goal_threshold != null ? ` ≥${q.learning_goal_threshold}` : ''}
                  </span>
                )}
                {criteriaOf(q) && (
                  <span style={{ fontSize: 12, background: '#f3eefc', borderRadius: 4, padding: '2px 7px', color: '#6b3fa0' }} data-criteria-badge>
                    {q.criteria.length} voorwaarden
                  </span>
                )}
                <span style={{ marginLeft: 'auto', fontSize: 13, color: '#555' }}>{q.max_score} pt</span>
              </div>
              <div style={{ fontSize: 14, marginBottom: 4 }}><MathText text={q.description} /></div>
              {criteriaOf(q) && (
                <div style={{ fontSize: 12, color: '#6b3fa0', marginBottom: 4 }}>
                  Gehaald bij: <RuleText question={q} />
                </div>
              )}
              <div style={{ display: 'flex', gap: 4 }}>
                {(q.routes || []).map(r => <span key={r} className={`badge badge-${r}`}>{r}</span>)}
              </div>
            </div>

            {/* Actions */}
            <div className="gap-8">
              <button className="btn btn-secondary btn-sm" onClick={() => startEditQ(q)} disabled={!!editingQ}>Bewerken</button>
              <button className="btn btn-danger btn-sm" onClick={() => removeQ(q.id)} disabled={!!editingQ}>Verwijder</button>
            </div>
          </div>
        ))}
      </div>

      {/* Grading configuration */}
      <div className="card">
        <h2 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, color: '#1e3a5f' }}>
          Beoordeling{hasVersions(test) && <span className="version-badge" style={{ marginLeft: 10 }}>Versie {version}</span>}
        </h2>
        {hasVersions(test) && (
          <p className="text-muted" style={{ fontSize: 12.5, marginTop: -8, marginBottom: 14 }}>Elke versie heeft een eigen normering. Kies bovenaan een andere versie om die in te stellen.</p>
        )}

        <div className="field" style={{ marginBottom: 16 }}>
          <label style={{ fontWeight: 600 }}>Beoordelingsmethode</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
            {[
              { value: null, label: 'Geen beoordeling' },
              { value: 'points', label: 'Op basis van punten (%)' },
              { value: 'goals', label: 'Op basis van leerdoelen (aantal behaald)' },
              { value: 'cijfer', label: 'Cijfer (1 - 10)' },
            ].map(opt => (
              <label key={String(opt.value)} style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 400, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="grading_method"
                  checked={gradingMethod === opt.value}
                  onChange={() => { setGradingMethod(opt.value); setGradingError('') }}
                />
                {opt.label}
              </label>
            ))}
          </div>
        </div>

        {gradingMethod === 'cijfer' && (
          <div style={{ marginBottom: 16, fontSize: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>Cijfer = punten / totaal ×</span>
              <input
                type="text" inputMode="decimal" value={cijferForm.multiplier}
                onChange={e => setCijferForm(f => ({ ...f, multiplier: e.target.value }))}
                style={{ width: 64 }}
              />
              <span>+</span>
              <input
                type="text" inputMode="decimal" value={cijferForm.offset}
                onChange={e => setCijferForm(f => ({ ...f, offset: e.target.value }))}
                style={{ width: 64 }}
              />
            </div>
            <div className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>
              Standaard: × 9 + 1. Het cijfer wordt afgerond op 1 decimaal en kan per leerling handmatig worden aangepast.
            </div>
          </div>
        )}

        {gradingMethod && gradingMethod !== 'cijfer' && (
          <div style={{ marginBottom: 16 }}>
            <table style={{ borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '4px 12px 4px 0', color: '#555' }}>Route</th>
                  <th style={{ padding: '4px 12px', color: '#555' }}>
                    Beheerst {gradingMethod === 'points' ? '(% ≥)' : '(doelen ≥)'}
                  </th>
                  <th style={{ padding: '4px 12px', color: '#555' }}>
                    Expert {gradingMethod === 'points' ? '(% ≥)' : '(doelen ≥)'}
                  </th>
                </tr>
              </thead>
              <tbody>
                {ROUTES_ALL.map(route => (
                  <tr key={route}>
                    <td style={{ padding: '6px 12px 6px 0' }}>
                      <span className={`badge badge-${route}`}>{route}</span>
                    </td>
                    <td style={{ padding: '6px 12px' }}>
                      <input
                        type="number" min={0} max={gradingMethod === 'points' ? 100 : undefined}
                        value={gradeConfig[route].beheerst}
                        onChange={e => setGradeConfig(c => ({ ...c, [route]: { ...c[route], beheerst: e.target.value } }))}
                        style={{ width: 72 }}
                      />
                    </td>
                    <td style={{ padding: '6px 12px' }}>
                      <input
                        type="number" min={0} max={gradingMethod === 'points' ? 100 : undefined}
                        value={gradeConfig[route].expert}
                        onChange={e => setGradeConfig(c => ({ ...c, [route]: { ...c[route], expert: e.target.value } }))}
                        style={{ width: 72 }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {gradingError && <div className="alert alert-error" style={{ marginBottom: 12 }}>{gradingError}</div>}
        {gradingSaved && <div className="alert" style={{ background: '#e8f5e9', border: '1px solid #81c784', borderRadius: 6, padding: '8px 12px', marginBottom: 12, color: '#2e7d32' }}>{gradingSaved}</div>}

        <button className="btn btn-primary btn-sm" onClick={saveGrading}>Opslaan</button>
        {regrade && (
          <RegradeDialog preview={regrade.preview} busy={regradeBusy}
            onYes={withManual => answerRegrade(withManual)} onNo={() => answerRegrade(null)}
            onCancel={() => setRegrade(null)} />
        )}
      </div>
    </div>
  )
}


// Tabs for the versies of a toets, "+ Versie", removing the selected versie, and the
// punten per niveaulaag per versie next to the 3:2:1 guideline.
function VersionBar({ test, version, onSelect, onAdd, onRemove, disabled }) {
  const versions = testVersions(test)
  const differ = differingTotals(test)
  const many = versions.length > 1
  const [route, setRoute] = useState('')
  return (
    <div className="card" style={{ padding: '12px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 14, marginRight: 4 }}>Versies</strong>
        {versions.map(v => (
          <button
            key={v}
            className={`btn btn-sm ${v === version ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => onSelect(v)}
            disabled={disabled && v !== version}
            style={{ minWidth: 86 }}
          >Versie {v}</button>
        ))}
        {versions.length < 26 && (
          <button className="btn btn-secondary btn-sm" onClick={onAdd} disabled={disabled}
                  title={`Nieuwe versie, gekopieerd van versie ${version}`}>+ Versie</button>
        )}
        {many && version !== BASE && (
          <button className="btn btn-danger btn-sm" style={{ marginLeft: 'auto' }} onClick={() => onRemove(version)} disabled={disabled}>
            Versie {version} verwijderen
          </button>
        )}
      </div>
      {!many && (
        <p className="text-muted" style={{ fontSize: 12.5, margin: '8px 0 0' }}>
          Meerdere versies van deze toets? Voeg een versie toe: hij begint als kopie van deze versie en is daarna een losse toets met eigen vragen, routes, niveaulagen en normering.
        </p>
      )}
      {many && (
        <p className="text-muted" style={{ fontSize: 12.5, margin: '8px 0 0' }}>
          Je ziet nu versie {version}. Elke versie is een eigen toets: wat je hier wijzigt, verandert niets in de andere versies.
        </p>
      )}
      {differ.length > 0 && (
        <div className="alert alert-warning" style={{ margin: '10px 0 0', fontSize: 13 }}>
          Let op: de versies hebben niet evenveel punten.{' '}
          {new Set(differ.map(d => JSON.stringify(d.totals))).size === 1
            ? `${Object.entries(differ[0].totals).map(([v, n]) => `versie ${v} ${n}`).join(', ')} punten${differ.length > 1 ? ' (alle routes)' : ` (route ${differ[0].route})`}`
            : differ.map(d => `${d.route}: ${Object.entries(d.totals).map(([v, n]) => `${v} ${n}`).join(', ')}`).join(' · ')}.
          {' '}De normering werkt met percentages, dus dit mag, maar controleer of het klopt.
        </div>
      )}
      <LevelOverview test={test} route={route} setRoute={setRoute} current={version} />
    </div>
  )
}

const LEVEL_NAMES = { reproductie: 'Reproductie', verbinding: 'Verbinding', reflectie: 'Reflectie' }

// Punten per niveaulaag per versie, with the 3:2:1 guideline. Orange = more than 10
// percentage points away from the guideline.
function LevelOverview({ test, route, setRoute, current }) {
  const data = levelOverview(test, route || null)
  const versions = testVersions(test)
  if (!versions.some(v => data[v].total > 0)) return null
  const routes = ROUTES_ALL.filter(r => (test.allQuestions || test.questions).some(q => (q.routes || []).includes(r)))
  const offAny = versions.some(v => LEVELS.some(lv => data[v].levels[lv].off))
  const cell = { padding: '4px 10px', textAlign: 'right' }
  return (
    <div style={{ marginTop: 12 }} data-level-overview>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 13 }}>Punten per niveaulaag</strong>
        <select value={route} onChange={e => setRoute(e.target.value)} style={{ width: 'auto', fontSize: 12.5, padding: '2px 6px' }}>
          <option value="">Hele toets</option>
          {routes.map(r => <option key={r} value={r}>Route {r}</option>)}
        </select>
        <span className="text-muted" style={{ fontSize: 12 }}>Richtlijn 3 : 2 : 1 (50% / 33% / 17%)</span>
      </div>
      <table style={{ borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr style={{ color: '#555' }}>
            {versions.length > 1 && <th style={{ ...cell, textAlign: 'left' }}>Versie</th>}
            {LEVELS.map(lv => <th key={lv} style={cell}>{LEVEL_NAMES[lv]}</th>)}
            <th style={cell}>Totaal</th>
          </tr>
        </thead>
        <tbody>
          {versions.map(v => (
            <tr key={v} style={{ fontWeight: v === current && versions.length > 1 ? 600 : 400 }}>
              {versions.length > 1 && <td style={{ ...cell, textAlign: 'left' }}>{v}</td>}
              {LEVELS.map(lv => {
                const x = data[v].levels[lv]
                return (
                  <td key={lv} style={{ ...cell, background: x.off ? '#fff3e0' : undefined, color: x.off ? '#b45309' : undefined }}
                      title={x.off ? `Wijkt meer dan 10 procentpunt af van de richtlijn (${x.guide}%)` : undefined}>
                    {x.points} pt ({x.pct}%)
                  </td>
                )
              })}
              <td style={cell}>{data[v].total} pt</td>
            </tr>
          ))}
        </tbody>
      </table>
      {offAny && (
        <div className="text-muted" style={{ fontSize: 12, marginTop: 4, color: '#b45309' }}>
          Oranje: meer dan 10 procentpunt afwijking van de 3 : 2 : 1 richtlijn.
        </div>
      )}
    </div>
  )
}

// Verplichte voorwaarden first (same order as the server keeps them)
function sortCriteria(list) {
  return [...list.filter(c => c.required), ...list.filter(c => !c.required)]
}

// Voorwaarden of a vraag: name + verplicht per voorwaarde, and per route how many others are needed.
function CriteriaForm({ form, setForm, setCriterion }) {
  const named = form.criteria.filter(c => c.name.trim())
  const nOther = named.filter(c => !c.required).length
  const preview = { criteria: sortCriteria(named), criteria_thresholds: {}, routes: form.routes }
  for (const r of form.routes) {
    const raw = form.criteria_thresholds[r]
    preview.criteria_thresholds[r] = raw === undefined || raw === '' ? nOther : Math.min(nOther, Math.max(0, parseInt(raw) || 0))
  }
  return (
    <div data-criteria-form style={{ marginTop: 10, background: '#f8f6fc', border: '1px solid #e4dcf3', borderRadius: 6, padding: '10px 12px' }}>
      <div className="text-muted" style={{ fontSize: 12.5, marginBottom: 8 }}>
        Elke voorwaarde is 1 punt. Een verplichte voorwaarde moet goed zijn om het leerdoel te halen (bijv. Antwoord juist).
        Bij nakijken staan alle vakjes aan: Enter = alles goed, toets 1, 2, 3 ... zet een vakje uit.
      </div>
      {form.criteria.map((c, i) => (
        <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
          <span className="text-muted" style={{ width: 18, fontSize: 12 }}>{i + 1}.</span>
          <input type="text" value={c.name} placeholder="bijv. Eenheid genoteerd" data-criterion-name
            onChange={e => setCriterion(i, { name: e.target.value })} style={{ flex: 1 }} />
          <label style={{ fontSize: 13, display: 'flex', gap: 4, alignItems: 'center', whiteSpace: 'nowrap' }}>
            <input type="checkbox" checked={!!c.required} onChange={e => setCriterion(i, { required: e.target.checked })} /> Verplicht
          </label>
          <button type="button" className="btn btn-secondary btn-sm" title="Voorwaarde verwijderen"
            onClick={() => setForm(f => ({ ...f, criteria: f.criteria.filter((_, j) => j !== i) }))}>×</button>
        </div>
      ))}
      <button type="button" className="btn btn-secondary btn-sm" data-add-criterion
        onClick={() => setForm(f => ({ ...f, criteria: [...f.criteria, { name: '', required: false }] }))}>+ Voorwaarde</button>

      {named.length > 0 && form.routes.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Leerdoel gehaald bij</div>
          {form.routes.map(r => (
            <div key={r} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4, fontSize: 13 }}>
              <span className={`badge badge-${r}`} style={{ width: 56, textAlign: 'center' }}>{r}</span>
              <input type="number" min={0} max={nOther} style={{ width: 56 }} data-criteria-threshold={r}
                value={form.criteria_thresholds[r] ?? String(nOther)}
                onChange={e => setForm(f => ({ ...f, criteria_thresholds: { ...f.criteria_thresholds, [r]: e.target.value } }))} />
              <span>van de {nOther} {named.some(c => c.required) ? 'andere ' : ''}voorwaarden</span>
              <span className="text-muted" style={{ fontSize: 12 }}>(<MathText text={ruleText(preview, r)} />)</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
