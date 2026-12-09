import { useState, useEffect } from 'react'
import * as api from '../api.js'

// Opmerking for one leerling in one nakijkronde (also filled from Beoordelingen invoeren).
// Saved when the field loses focus. Shown on the toetsrapport per leerling.
export default function StudentComment({ sessionId, studentId, value = '', onSaved }) {
  const [text, setText] = useState(value)
  const [state, setState] = useState('')   // '' | 'saving' | 'saved' | 'error'
  useEffect(() => { setText(value); setState('') }, [studentId, value])

  async function save() {
    if (text.trim() === (value || '').trim()) return
    setState('saving')
    try {
      const res = await api.setStudentComment(sessionId, studentId, text)
      setState('saved')
      onSaved?.(res.student_comments || {})
    } catch {
      setState('error')
    }
  }

  return (
    <div className="card" style={{ marginTop: 12, padding: '12px 16px' }} data-student-comment-box>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: '.5px' }}>Opmerking</span>
        <span className="text-muted" style={{ fontSize: 11 }}>
          {state === 'saving' ? 'Opslaan…' : state === 'saved' ? 'Opgeslagen' : state === 'error' ? 'Opslaan mislukt' : 'komt op het toetsrapport'}
        </span>
      </div>
      <textarea value={text} rows={2} onChange={e => setText(e.target.value)} onBlur={save}
        placeholder="Opmerking voor deze leerling bij deze toets…" style={{ width: '100%', fontFamily: 'inherit', fontSize: 14, resize: 'vertical' }} />
    </div>
  )
}
