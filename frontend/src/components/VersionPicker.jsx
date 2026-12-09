import { testVersions, hasVersions } from '../utils/versions.js'

// Buttons A / B / C to pick a toetsversie. Renders nothing for a toets without versies.
// versions: only these (e.g. the versies ticked for a nakijkronde); value null = none chosen yet.
export default function VersionPicker({ test, value, onChange, disabled, label = 'Versie', title, versions }) {
  if (!hasVersions(test)) return null
  const current = value === null ? null : (value || 'A')
  const list = versions?.length ? versions : testVersions(test)
  return (
    <span className="version-picker" title={title || 'Versie van de toets die deze leerling heeft gemaakt'}>
      {label && <span style={{ fontSize: 12, fontWeight: 600, color: '#5b21b6', marginRight: 2 }}>{label}</span>}
      {list.map(v => (
        <button
          key={v}
          type="button"
          className={v === current ? 'active' : ''}
          onClick={() => v !== current && onChange(v)}
          disabled={disabled}
          aria-pressed={v === current}
        >{v}</button>
      ))}
    </span>
  )
}
