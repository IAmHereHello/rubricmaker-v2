// "Je hebt al een versie gekozen, wil je wisselen?" Shown when the versie of a student who
// already has a versie (or points) is changed while grading.
// onChoose('move' | 'wipe'), onCancel() = Niet wisselen.
export default function VersionSwitchDialog({ name, from, to, pointCount = 0, busy, onChoose, onCancel }) {
  return (
    <div className="modal-backdrop" data-version-switch>
      <div className="card modal-card" style={{ maxWidth: 520 }}>
        <h2 style={{ fontSize: 16, marginBottom: 10 }}>Je hebt al een versie gekozen, wil je wisselen?</h2>
        <p style={{ marginBottom: 8 }}>
          {name} heeft nu versie <strong>{from}</strong>. Wisselen naar versie <strong>{to}</strong>?
        </p>
        <p className="text-muted" style={{ fontSize: 13, marginBottom: 16 }}>
          {pointCount > 0
            ? <>Wat moet er gebeuren met de {pointCount === 1 ? '1 ingevoerde score' : `${pointCount} ingevoerde scores`}? Bij overnemen gaan de punten naar hetzelfde vraagnummer in versie {to} (afgetopt op het maximum daar); vragen die versie {to} niet heeft vervallen, en de leerling komt op "te controleren".</>
            : <>Er zijn nog geen punten ingevoerd.</>}
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" disabled={busy} onClick={() => onChoose('move')} data-choice="move">
            Wisselen, punten overnemen
          </button>
          <button className="btn btn-danger" disabled={busy} onClick={() => onChoose('wipe')} data-choice="wipe">
            Wisselen, punten wissen
          </button>
          <button className="btn btn-secondary" disabled={busy} onClick={onCancel} data-choice="cancel">
            Niet wisselen
          </button>
        </div>
      </div>
    </div>
  )
}
