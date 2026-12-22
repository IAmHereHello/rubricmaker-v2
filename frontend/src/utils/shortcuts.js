// Shortcuts of the nakijkmodi: which action keys can be changed, and per modus what works.
// A combo is a string: 'm', '?' or 'mod+/' (mod = Ctrl, or Cmd on a Mac).

export const ACTIONS = {
  comment: { label: 'Opmerking openen of sluiten', combo: 'mod+/' },
  max: { label: 'Maximale punten invullen (opslaan met Enter)', combo: 'm' },
  inhaler: { label: 'Inhaler maken (alleen zonder punten)', combo: 'i' },
  names: { label: 'Terug naar de namenlijst (punten worden bewaard)', combo: 'n' },
  help: { label: 'Deze popup openen', combo: '?' },
}

const FIXED_KEYS = new Set([
  'enter', 'tab', 'escape', 'backspace', 'delete', ' ',
  'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'home', 'end', 'pageup', 'pagedown',
])
const MODIFIERS = new Set(['control', 'meta', 'shift', 'alt', 'altgraph', 'capslock', 'dead', 'fn', 'process', 'unidentified'])
// Ctrl/Cmd combinations the browser or the computer uses itself
const BROWSER_KEYS = new Set([...'acdfghjklmnopqrstuvwxyz', '+', '-', '=', '0', ',', '.'])

export function comboOf(e) {
  const key = (e.key || '').toLowerCase()
  if (!key || MODIFIERS.has(key)) return null
  return e.ctrlKey || e.metaKey ? `mod+${key}` : key
}

export function bindingsOf(own = {}) {
  const out = {}
  for (const [action, a] of Object.entries(ACTIONS)) out[action] = own[action] || a.combo
  return out
}

export const matches = (e, bindings, action) => !e.altKey && comboOf(e) === bindings[action]

// Why this key press can't be the shortcut of `action`; null = fine
export function comboProblem(e, action, bindings) {
  const combo = comboOf(e)
  if (!combo) return 'Druk op een letter of teken.'
  const mod = combo.startsWith('mod+')
  const key = mod ? combo.slice(4) : combo
  if (FIXED_KEYS.has(key) || (!mod && /^[0-9]$/.test(key))) return `${comboLabel(combo)} heeft al een vaste functie bij het nakijken. Kies een andere toets.`
  if (e.altKey) return 'Alt of Option werkt niet als shortcut. Kies een andere toets.'
  if (key.length > 1) return `${comboLabel(combo)} is van de browser of je computer. Kies een andere toets.`
  if (mod && (BROWSER_KEYS.has(key) || /^[0-9]$/.test(key) || (e.shiftKey && /^[a-z]$/.test(key)))) {
    return `${comboLabel(combo)} gebruikt de browser zelf. Kies een andere toets.`
  }
  if (!mod && '+-.,'.includes(key)) return `${comboLabel(combo)} hoort bij het typen van een getal. Kies een andere toets.`
  const taken = Object.keys(ACTIONS).find(a => a !== action && bindings[a] === combo)
  if (taken) return `${comboLabel(combo)} is al bezet door "${ACTIONS[taken].label}". Kies een andere toets.`
  return null
}

export const isMac = () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '')

const NAMES = {
  enter: 'Enter', tab: 'Tab', escape: 'Esc', backspace: 'Backspace', delete: 'Delete', ' ': 'Spatie',
  arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
}
export function comboLabel(combo, mac = isMac()) {
  if (!combo) return ''
  const mod = combo.startsWith('mod+')
  const key = mod ? combo.slice(4) : combo
  const name = NAMES[key] || (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1))
  return mod ? `${mac ? 'Cmd' : 'Ctrl'}+${name}` : name
}

// True while someone types normal text: then letters and ? are just text.
// Punten fields (number, voorwaarden and the punten cells of the matrix) don't count.
export function isTextEntry(el) {
  if (!el) return false
  if (el.isContentEditable) return true
  const tag = (el.tagName || '').toUpperCase()
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT' || el.readOnly) return false
  if (['number', 'checkbox', 'radio', 'button', 'submit'].includes(el.type)) return false
  return !/^q\d+$/.test(el.dataset?.cell || '')
}

const CRITERIA = [
  ['1-9', 'Voorwaarde aan of uit (vraag met voorwaarden)'],
  ['0', 'Alle voorwaarden uit'],
  ['Backspace', 'Alle voorwaarden goed'],
]

// Per modus: the changeable actions and the fixed keys. criteria = the toets has voorwaarden-vragen.
export const MODES = {
  names: { title: 'Per leerling: namenlijst', actions: [], fixed: [['Enter', 'Leerling openen'], ['Esc', 'Naam wissen']] },
  first: {
    title: 'Per vraag: vraag 1', actions: ['max'], criteria: CRITERIA,
    fixed: [['Enter', 'Opslaan, of toevoegen bij n.v.t.'], ['Esc', 'In het naamveld: naam wissen']],
  },
  horizontal: {
    title: 'Per vraag', actions: ['comment', 'max', 'inhaler'], criteria: CRITERIA,
    fixed: [['Enter of →', 'Opslaan en volgende leerling'], ['←', 'Vorige leerling'], ['Esc', 'In de opmerking: terug naar de punten']],
  },
  vertical: {
    title: 'Per leerling', actions: ['comment', 'max', 'inhaler', 'names'], criteria: CRITERIA,
    fixed: [['Enter of →', 'Opslaan en volgende vraag'], ['←', 'Vorige vraag'], ['Esc', 'In de opmerking: terug naar de punten']],
  },
  inhaler: {
    title: 'Inhalers', actions: ['comment', 'max'], criteria: CRITERIA,
    fixed: [['Enter of →', 'Opslaan en volgende vraag'], ['←', 'Vorige vraag'], ['Esc', 'In de opmerking: terug naar de punten']],
  },
  matrix: {
    title: 'Beoordelingen invoeren', actions: [],
    fixed: [['Enter of ↓', 'Rij omlaag'], ['Shift+Enter of ↑', 'Rij omhoog'], ['Tab', 'Volgende kolom'], ['Shift+Tab', 'Vorige kolom']],
  },
  matrixFlipped: {
    title: 'Beoordelingen invoeren: leerlingen naast elkaar', actions: [],
    fixed: [['Enter of ↓', 'Volgende vraag'], ['Shift+Enter of ↑', 'Vorige vraag'], ['Tab', 'Volgende leerling'], ['Shift+Tab', 'Vorige leerling']],
  },
  opdrachtNames: { title: 'Grote opdracht: namen', actions: [], fixed: [['Enter', 'Naam kiezen'], ['Esc', 'Naam wissen']] },
  opdracht: {
    title: 'Grote opdracht', actions: ['comment'],
    fixed: [
      ['1 / 2 / 3', 'Niet / Voldoende / Goed laten zien'], ['Backspace', 'Gekozen niveau wissen'],
      ['↑ ↓', 'Vorig of volgend onderdeel'], ['Enter', 'Volgend onderdeel; na het laatste naar Klaar'],
      ['Esc', 'In de opmerking: terug naar het onderdeel'],
    ],
  },
  scan: {
    title: 'Scans controleren', actions: [], criteria: [['1-9', 'Voorwaarde aan of uit (vraag met voorwaarden)']],
    fixed: [['Enter of Tab', 'Volgende vraag'], ['Enter op de laatste', 'Opslaan en verder']],
  },
  scanOpdracht: {
    title: 'Scans controleren: Grote opdracht', actions: [],
    fixed: [['↑ ↓', 'Niveau hoger of lager'], ['Enter', 'Volgend onderdeel; op het laatste opslaan en verder']],
  },
}
