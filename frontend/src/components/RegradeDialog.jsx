import { useState } from 'react'
import { gradeLabel } from '../utils/gradingLogic.js'

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

function shortDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return isNaN(d) ? '' : d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' })
}

// Normering saved on a toets with results: "Bestaande resultaten wijzigen naar nieuwe normering?"
// preview: { changes: [{ name, class_name, date, old, new, manual }], unchanged }
export default function RegradeDialog({ preview, busy, onYes, onNo, onCancel }) {
  const [show, setShow] = useState(false)
  const [withManual, setWithManual] = useState(false)
  const auto = preview.changes.filter(c => !c.manual)
  const manual = preview.changes.filter(c => c.manual)
  const total = auto.length + (withManual ? manual.length : 0)
  // Several nakijkrondes of one klas: show the date so they can be told apart
  const perClass = {}
  for (const c of preview.changes) (perClass[c.class_name] ||= new Set()).add(c.date)

  return (
    <div className="modal-backdrop" data-regrade>
      <div className="card modal-card" style={{ maxWidth: 560 }}>
        <h2 style={{ fontSize: 16, marginBottom: 10 }}>Bestaande resultaten wijzigen naar nieuwe normering?</h2>
        <p style={{ marginBottom: 10 }}>
          {plural(auto.length, 'resultaat verandert', 'resultaten veranderen')}, {plural(preview.unchanged, 'blijft', 'blijven')} gelijk.
        </p>
        {manual.length > 0 && (
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, cursor: 'pointer' }}>
            <input type="checkbox" checked={withManual} onChange={e => setWithManual(e.target.checked)} />
            Ook {plural(manual.length, 'handmatig aangepast resultaat', 'handmatig aangepaste resultaten')} omzetten
          </label>
        )}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShow(s => !s)} style={{ marginBottom: 10 }}>
          {show ? 'Verberg' : 'Bekijk'}
        </button>
        {show && (
          <div style={{ maxHeight: 300, overflowY: 'auto', border: '1px solid #e5e7eb', borderRadius: 6, marginBottom: 12 }}>
            <table style={{ width: '100%', fontSize: 13 }}>
              <thead>
                <tr><th style={{ textAlign: 'left' }}>Leerling</th><th style={{ textAlign: 'left' }}>Klas</th><th style={{ textAlign: 'center' }}>Oud</th><th style={{ textAlign: 'center' }}>Nieuw</th></tr>
              </thead>
              <tbody>
                {preview.changes.map(c => {
                  const skipped = c.manual && !withManual
                  return (
                    <tr key={`${c.session_id}-${c.student_id}`} style={skipped ? { color: '#9ca3af' } : undefined}>
                      <td>
                        {c.name}
                        {c.manual && <span className="text-muted" style={{ fontSize: 11, marginLeft: 6 }}>handmatig</span>}
                      </td>
                      <td>{c.class_name}{perClass[c.class_name].size > 1 && <span className="text-muted" style={{ fontSize: 11 }}> · {shortDate(c.date)}</span>}</td>
                      <td style={{ textAlign: 'center' }}>{gradeLabel(c.old)}</td>
                      <td style={{ textAlign: 'center', fontWeight: skipped ? 400 : 600 }}>{skipped ? gradeLabel(c.old) : gradeLabel(c.new)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end', marginTop: 6 }}>
          <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>Annuleren</button>
          <button type="button" className="btn btn-secondary" onClick={onNo} disabled={busy}>Nee, oude resultaten laten staan</button>
          <button type="button" className="btn btn-primary" onClick={() => onYes(withManual)} disabled={busy || total === 0}>Ja, omzetten</button>
        </div>
      </div>
    </div>
  )
}
