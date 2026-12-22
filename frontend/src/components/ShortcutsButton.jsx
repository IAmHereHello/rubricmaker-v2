import { useState, useEffect, useRef } from 'react'
import { ACTIONS, MODES, bindingsOf, comboLabel, comboOf, comboProblem, isTextEntry, matches } from '../utils/shortcuts.js'
import { saveUiSettings, useUiSettings } from '../utils/uiSettings.js'

export function useBindings() {
  return bindingsOf(useUiSettings().shortcuts)
}

// "Shortcuts" button of a nakijkmodus. `mode` is a key of MODES; `criteria` = there are voorwaarden-vragen.
// Focus goes back to where the teacher was, so nothing that was typed is lost.
export default function ShortcutsButton({ mode, criteria = false, style }) {
  const bindings = useBindings()
  const [open, setOpen] = useState(false)
  const backRef = useRef(null)
  const stateRef = useRef({})
  stateRef.current = { bindings, open }

  function show() {
    backRef.current = document.activeElement
    setOpen(true)
  }
  function hide() {
    setOpen(false)
    const el = backRef.current
    setTimeout(() => { if (el?.isConnected) el.focus?.() }, 0)
  }

  useEffect(() => {
    function onKey(e) {
      const { bindings: b, open: isOpen } = stateRef.current
      if (isOpen || !matches(e, b, 'help') || document.querySelector('.modal-backdrop')) return
      if (!b.help.startsWith('mod+') && isTextEntry(e.target)) return
      e.preventDefault()
      show()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm" data-shortcuts style={style}
        onMouseDown={e => e.preventDefault()} onClick={show} title={`Shortcuts bekijken en aanpassen (${comboLabel(bindings.help)})`}>
        ⌨ Shortcuts
      </button>
      {open && <ShortcutsDialog mode={MODES[mode]} criteria={criteria} bindings={bindings} onClose={hide} />}
    </>
  )
}

function ShortcutsDialog({ mode, criteria, bindings, onClose }) {
  const { shortcuts } = useUiSettings()
  const [editing, setEditing] = useState(null)   // action waiting for a key press
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const cardRef = useRef(null)
  const actions = [...mode.actions, 'help']
  const fixed = [...mode.fixed, ...(criteria ? mode.criteria || [] : [])]

  // Also after saving: a clicked button is disabled for a moment and then loses the keyboard
  useEffect(() => { if (!busy) cardRef.current?.focus() }, [editing, busy])

  async function save(next) {
    setBusy(true)
    setError('')
    try {
      await saveUiSettings({ shortcuts: next })
      setEditing(null)
    } catch {
      setError('Opslaan mislukt. Probeer het opnieuw.')
    } finally {
      setBusy(false)
    }
  }

  function onKeyDown(e) {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      if (editing) { setEditing(null); setError('') } else onClose()
      return
    }
    if (!editing || busy || e.target.closest('button')) return
    const combo = comboOf(e)
    if (!combo) return   // only Ctrl, Shift, ... so far
    e.preventDefault()
    const problem = comboProblem(e, editing, bindings)
    if (problem) { setError(problem); return }
    save({ ...shortcuts, [editing]: combo })
  }

  return (
    <div className="modal-backdrop" data-shortcuts-dialog onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="card modal-card" role="dialog" aria-label="Shortcuts" ref={cardRef} tabIndex={-1} onKeyDown={onKeyDown}
        style={{ maxWidth: 560, outline: 'none' }}>
        <h2 style={{ fontSize: 16, marginBottom: 2 }}>Shortcuts</h2>
        <div className="text-muted" style={{ fontSize: 13, marginBottom: 14 }}>{mode.title}</div>

        <div className="shortcut-head">Aanpasbaar (geldt in alle nakijkmodi)</div>
        {actions.map(a => (
          <div key={a} className="shortcut-row" data-action={a}>
            <span className="shortcut-keys"><kbd>{editing === a ? '…' : comboLabel(bindings[a])}</kbd></span>
            <span style={{ flex: 1 }}>{editing === a ? <strong>Druk op de nieuwe toets (Esc = annuleren)</strong> : ACTIONS[a].label}</span>
            {editing !== a && (
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setError(''); setEditing(a) }}>Wijzigen</button>
            )}
          </div>
        ))}
        {error && <div className="alert alert-error" style={{ fontSize: 13, margin: '8px 0 0' }}>{error}</div>}

        <div className="shortcut-head" style={{ marginTop: 16 }}>Vast</div>
        {fixed.map(([keys, text]) => (
          <div key={keys} className="shortcut-row shortcut-fixed">
            <span className="shortcut-keys"><kbd>{keys}</kbd></span>
            <span>{text}</span>
          </div>
        ))}

        <p className="text-muted" style={{ fontSize: 12, margin: '12px 0' }}>
          In een naam- of opmerkingveld typen letters en tekens gewoon tekst.
        </p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-secondary" disabled={busy || !Object.keys(shortcuts).length} onClick={() => save({})}>Standaard herstellen</button>
          <button type="button" className="btn btn-primary" onClick={onClose}>Sluiten</button>
        </div>
      </div>
    </div>
  )
}
