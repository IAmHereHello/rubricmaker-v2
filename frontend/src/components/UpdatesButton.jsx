import { useState, useEffect, useRef } from 'react'
import { UPDATES } from '../updates.js'
import { unreadUpdates, updateDate } from '../utils/updates.js'
import { saveUiSettings, useUiSettings } from '../utils/uiSettings.js'

// "Wat is er nieuw" in the menubalk, with a dot while there are unread updates
export default function UpdatesButton() {
  const { loaded, updates_read: read, updates_muted: muted } = useUiSettings()
  const [open, setOpen] = useState(false)
  const unread = unreadUpdates(UPDATES, read)
  const dot = loaded && !muted && unread.length > 0
  return (
    <>
      <button type="button" className="nav-updates" onClick={() => setOpen(true)} data-updates>
        Wat is er nieuw
        {dot && <span className="nav-updates-dot" data-updates-dot role="img" aria-label="Er is iets nieuws" title="Er is iets nieuws" />}
      </button>
      {open && <UpdatesDialog unread={unread} read={read} muted={muted} onClose={() => setOpen(false)} />}
    </>
  )
}

function UpdatesDialog({ unread, read, muted, onClose }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const listRef = useRef(null)
  const isNew = new Set(unread.map(u => u.id))
  // The very first time everything is unread: then the label says nothing
  const showNew = read.length > 0

  useEffect(() => {
    const before = document.activeElement
    listRef.current?.focus()
    return () => { if (before?.isConnected) before.focus?.() }
  }, [])

  async function save(patch, close) {
    setBusy(true)
    setError('')
    try {
      await saveUiSettings(patch)
      if (close) onClose()
    } catch {
      setError('Opslaan mislukt. Probeer het opnieuw.')
    } finally {
      setBusy(false)
      listRef.current?.focus()   // a disabled button loses the keyboard, then Esc would not work
    }
  }

  return (
    <div className="modal-backdrop" data-updates-dialog style={{ color: '#222' }}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}
      onKeyDown={e => { if (e.key === 'Escape') onClose() }}>
      <div className="card modal-card" role="dialog" aria-label="Wat is er nieuw" style={{ maxWidth: 620 }}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12 }}>
          <h2 style={{ fontSize: 17, margin: 0, flex: 1 }}>Wat is er nieuw</h2>
          <button type="button" onClick={onClose} aria-label="Sluiten" title="Sluiten (blijft ongelezen)"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#888', fontSize: 20, lineHeight: 1 }}>×</button>
        </div>
        <div className="updates-list" ref={listRef} tabIndex={0}>
          {UPDATES.map(u => (
            <div key={u.id} className="updates-item">
              <div className="text-muted" style={{ fontSize: 12 }}>{updateDate(u.date)}</div>
              <div style={{ fontWeight: 700, margin: '2px 0 3px' }}>
                {u.title}{showNew && isNew.has(u.id) && <span className="updates-new">Nieuw</span>}
              </div>
              <div style={{ fontSize: 14, lineHeight: 1.5 }}>{u.text}</div>
            </div>
          ))}
        </div>
        {error && <div className="alert alert-error" style={{ fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="btn btn-secondary" disabled={busy} style={{ marginRight: 'auto' }}
            title={muted ? 'Weer een stip bij nieuwe updates' : 'Nooit meer een stip; dit overzicht blijft in het menu staan'}
            onClick={() => save({ updates_muted: !muted }, !muted)}>
            {muted ? 'Meldingen weer aanzetten' : 'Geen updatelogs meer'}
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose} title="Sluiten; de stip blijft staan">Laten staan</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => save({ updates_read: UPDATES.map(u => u.id) }, true)}>Gelezen</button>
        </div>
      </div>
    </div>
  )
}
