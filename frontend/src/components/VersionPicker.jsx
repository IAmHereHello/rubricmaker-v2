import { testVersions, hasVersions } from '../utils/versions.js'

// Buttons A / B / C to pick a toetsversie. Renders nothing for a toets without versies.
export default function VersionPicker({ test, value, onChange, disabled, label = 'Versie', title }) {
  if (!hasVersions(test)) return null
  return (
    <span className="version-picker" title={title || 'Versie van de toets die deze leerling heeft gemaakt'}>
      {label && <span style={{ fontSize: 12, fontWeight: 600, color: '#5b21b6', marginRight: 2 }}>{label}</span>}
      {testVersions(test).map(v => (
        <button
          key={v}
          type="button"
          className={v === (value || 'A') ? 'active' : ''}
          onClick={() => v !== (value || 'A') && onChange(v)}
          disabled={disabled}
          aria-pressed={v === (value || 'A')}
        >{v}</button>
      ))}
    </span>
  )
}
