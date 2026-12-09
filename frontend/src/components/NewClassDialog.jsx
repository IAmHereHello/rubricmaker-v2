import { useState } from 'react'
import LevelPicker from './LevelPicker.jsx'
import { guessLevel, levelLabel } from '../utils/levels.js'

// Which popup a typed class name needs before students are added to it:
// null (existing class with leerjaar), or { name, caseMatch } where caseMatch is an existing
// class that differs only in capitals ("2a" typed, "2A" exists).
export function classPopupNeeded(typed, classes, classLevels) {
  const name = typed.trim()
  if (classes.includes(name)) return levelLabel(classLevels[name]) ? null : { name, caseMatch: null }
  const caseMatch = classes.find(c => c.toLowerCase() === name.toLowerCase()) || null
  return { name, caseMatch }
}

// Popup asking leerjaar + niveau for a new class (or an existing class without leerjaar).
// onConfirm(className, level|null): level is null when nothing needs saving.
export default function NewClassDialog({ need, classes, classLevels, confirmLabel, onConfirm, onCancel }) {
  const [step, setStep] = useState(need.caseMatch ? 'case' : 'level')
  const [target, setTarget] = useState(need.name)
  const [level, setLevel] = useState(() => classLevels[need.name] || guessLevel(need.name))
  const isNew = !classes.includes(target)
  const valid = !!(level?.leerjaar && level?.niveaus)

  function pickExisting() {
    const existing = need.caseMatch
    if (levelLabel(classLevels[existing])) { onConfirm(existing, null); return }
    setTarget(existing); setLevel(guessLevel(existing)); setStep('level')
  }

  return (
    <div className="modal-backdrop" data-new-class>
      <div className="card modal-card" style={{ maxWidth: 460 }}>
        {step === 'case' ? (
          <>
            <h2 style={{ fontSize: 16, marginBottom: 10 }}>Bedoel je {need.caseMatch}?</h2>
            <p style={{ marginBottom: 14 }}>
              Je typte <strong>{need.name}</strong>, maar er bestaat al een klas <strong>{need.caseMatch}</strong>.
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-primary" onClick={pickExisting}>Ja, toevoegen aan {need.caseMatch}</button>
              <button className="btn btn-secondary" onClick={() => setStep('level')}>Nee, nieuwe klas {need.name}</button>
              <button className="btn btn-secondary" onClick={onCancel}>Annuleren</button>
            </div>
          </>
        ) : (
          <>
            <h2 style={{ fontSize: 16, marginBottom: 10 }}>{isNew ? `Nieuwe klas: ${target}` : `Leerjaar van ${target}`}</h2>
            <p style={{ marginBottom: 12, fontSize: 14 }}>
              {isNew ? 'In welk leerjaar en op welk niveau zit deze klas?' : 'Deze klas heeft nog geen leerjaar en niveau. Vul ze nu in.'}
            </p>
            <LevelPicker value={level} onChange={setLevel} />
            {!valid && (
              <div className="text-muted" style={{ fontSize: 12, marginTop: 8 }}>
                Kies een leerjaar en minstens één niveau.
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button className="btn btn-primary" disabled={!valid} onClick={() => onConfirm(target, level)}>{confirmLabel}</button>
              <button className="btn btn-secondary" onClick={onCancel}>Annuleren</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
