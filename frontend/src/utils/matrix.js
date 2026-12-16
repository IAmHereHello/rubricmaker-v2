// Beoordelingen invoeren: a matrix with a row per leerling and a column per vraag, filled by
// pasting from Excel. Pure logic (parsing, name detection, checks) lives here; see
// pages/MatrixGrade.jsx for the screen.
import { questionTitle } from './questionTitle.js'
import { testVersions, testQuestions, BASE } from './versions.js'
import { criteriaOf, requiredCount } from './criteria.js'

export const ROUTES = ['oranje', 'geel', 'blauw']
export const NVT_VALUES = ['-', 'x', 'nvt', 'n.v.t.', 'n.v.t', 'nvt.']

// ── Clipboard ────────────────────────────────────────────────────────────────

// Excel puts cells on the clipboard as tab separated text, rows ending in a newline. A cell
// with a newline or tab in it is wrapped in double quotes ("" = a quote inside).
export function parseClipboard(text) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n')
  const rows = []
  let row = []
  let cell = ''
  let i = 0
  let quoted = false
  let cellStart = true
  while (i < src.length) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 2; continue }
      if (ch === '"') { quoted = false; i++; continue }
      cell += ch; i++; continue
    }
    if (ch === '"' && cellStart) { quoted = true; cellStart = false; i++; continue }
    if (ch === '\t') { row.push(cell); cell = ''; cellStart = true; i++; continue }
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; cellStart = true; i++; continue }
    cell += ch; cellStart = false; i++
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  // Excel adds one newline at the end; drop fully empty rows at the end
  while (rows.length && rows[rows.length - 1].every(c => c.trim() === '')) rows.pop()
  return rows
}

// ── Names ────────────────────────────────────────────────────────────────────

const TUSSENVOEGSELS = new Set(['van', 'de', 'der', 'den', 'het', 'ten', 'ter', 'te', 't', 'in', "'t", 'op', 'la', 'le', 'du', 'da', 'di', 'del', 'el', 'von', 'vd', 'v'])

function stripAccents(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

// "Jansen, Piet" -> "piet jansen"; accents, case and punctuation removed
export function normalizeName(name) {
  let s = stripAccents(String(name ?? '')).toLowerCase().trim()
  if (s.includes(',')) {
    const [last, ...rest] = s.split(',')
    s = `${rest.join(' ')} ${last}`
  }
  return s.replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function tokens(name) {
  return normalizeName(name).split(' ').filter(Boolean)
}

function coreTokens(name) {
  return tokens(name).filter(t => !TUSSENVOEGSELS.has(t))
}

function sameSet(a, b) {
  if (a.length !== b.length) return false
  const sa = [...a].sort().join(' ')
  const sb = [...b].sort().join(' ')
  return sa === sb
}

export function levenshtein(a, b) {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

// Finds the leerling a pasted name means. Returns { student, sure } or null.
// sure = true (green): same name apart from case, accents, order ("Jansen, Piet"),
// tussenvoegsels, or a voornaam that only one leerling in the klas has.
// sure = false (orange): initials ("P. Jansen"), only the achternaam, or a small typo.
export function matchName(pasted, students) {
  const raw = String(pasted ?? '').trim()
  if (!raw || !students?.length) return null
  const norm = normalizeName(raw)
  const core = coreTokens(raw)
  if (!norm) return null
  const unique = list => (list.length === 1 ? list[0] : null)

  // 1. Exactly the same (also "Achternaam, Voornaam")
  let hit = unique(students.filter(s => normalizeName(s.name) === norm))
  if (hit) return { student: hit, sure: true }
  // 2. Same words in another order, or without tussenvoegsels
  hit = unique(students.filter(s => sameSet(tokens(s.name), tokens(raw)) || (core.length && sameSet(coreTokens(s.name), core))))
  if (hit) return { student: hit, sure: true }
  // 3. Only a voornaam (or another single word) that one leerling has as first word
  if (core.length === 1) {
    const w = core[0]
    hit = unique(students.filter(s => coreTokens(s.name)[0] === w))
    if (hit) return { student: hit, sure: true }
    hit = unique(students.filter(s => coreTokens(s.name).slice(1).includes(w)))   // achternaam only
    if (hit) return { student: hit, sure: false }
  }
  // 4. Initials: "P. Jansen", "Jansen, P", "PJ Jansen"
  const initials = core.filter(t => t.length <= 2)
  const words = core.filter(t => t.length > 2)
  if (initials.length && words.length) {
    hit = unique(students.filter(s => {
      const st = coreTokens(s.name)
      return words.every(w => st.includes(w)) && initials.every(ini => ini.split('').some(ch => st[0]?.startsWith(ch)))
    }))
    if (hit) return { student: hit, sure: false }
  }
  // 5. Pasted words all in the name (or the other way round), e.g. a missing second voornaam
  if (core.length >= 2) {
    hit = unique(students.filter(s => {
      const st = coreTokens(s.name)
      return core.every(w => st.includes(w)) || (st.length >= 2 && st.every(w => core.includes(w)))
    }))
    if (hit) return { student: hit, sure: false }
  }
  // 6. Small typo: closest name, clearly closer than the next one
  const joined = core.join(' ')
  const scored = students.map(s => ({ s, d: levenshtein(coreTokens(s.name).join(' '), joined) })).sort((a, b) => a.d - b.d)
  const best = scored[0]
  const limit = Math.max(1, Math.floor(joined.length / 6))
  if (best && best.d <= limit && (scored.length === 1 || scored[1].d > best.d)) return { student: best.s, sure: false }
  return null
}

// ── Columns ──────────────────────────────────────────────────────────────────

// One column per vraagnummer over all versies: { idx, title, description, perVersion: {A: q, B: q} }
export function questionColumns(test) {
  const versions = testVersions(test)
  const per = Object.fromEntries(versions.map(v => [v, testQuestions(test, v)]))
  const n = Math.max(0, ...Object.values(per).map(qs => qs.length))
  return Array.from({ length: n }, (_, i) => {
    const perVersion = {}
    for (const v of versions) if (per[v][i]) perVersion[v] = per[v][i]
    const first = perVersion[BASE] || Object.values(perVersion)[0]
    const titles = [...new Set(Object.entries(perVersion).map(([, q]) => questionTitle(q, i)))]
    return { idx: i, title: titles.join(' / '), titles, description: first?.description || '', perVersion }
  })
}

// "0-3", or "A: 0-3 · B: 0-2" when versies differ
export function allowedText(col, versions) {
  const shown = (versions || Object.keys(col.perVersion)).filter(v => col.perVersion[v])
  const one = q => `0-${q.max_score}${criteriaOf(q) && requiredCount(q) ? ' (+f)' : ''}`
  const texts = shown.map(v => one(col.perVersion[v]))
  if (new Set(texts).size <= 1) return texts.length ? texts[0] : '—'
  return shown.map((v, i) => `${v}: ${texts[i]}`).join(' · ')
}

// Does a pasted row look like a kopregel with vraagtitels? Returns a map
// {pastedColumnIndex: questionColumnIndex} or null.
export function headerMapping(row, columns) {
  const byTitle = new Map()
  columns.forEach(c => c.titles.forEach(t => byTitle.set(t.toLowerCase().replace(/[.:]$/, ''), c.idx)))
  const map = {}
  let hits = 0
  let filled = 0
  row.forEach((cell, j) => {
    const t = String(cell || '').trim().toLowerCase().replace(/[.:]$/, '')
    if (!t) return
    filled++
    const v = t.replace(/^(vraag|opgave|v)\s*/, '')
    const target = byTitle.has(t) ? byTitle.get(t) : byTitle.has(v) ? byTitle.get(v) : undefined
    if (target !== undefined && !Object.values(map).includes(target)) { map[j] = target; hits++ }
  })
  // A kopregel: at least two vraagtitels, most of the filled cells (apart from a name
  // column and a total) are titles, and not every cell is a plain number (a row of scores).
  const numbersOnly = row.every(c => /^\s*\d*\s*$/.test(String(c || '')))
  if (hits >= 2 && !numbersOnly && hits >= (filled - 2) / 2) return map
  return null
}

// ── Cells ────────────────────────────────────────────────────────────────────

// Check one cell. q = the vraag of the row's versie in this column (null = versie has none);
// applicable = in the leerling's route. Returns { value, level: 'ok'|'empty'|'nvt'|'error', msg }
export function checkCell(raw, q, applicable) {
  const t = String(raw ?? '').trim()
  if (!q) {
    return t === '' ? { value: null, level: 'nvt' } : { value: null, level: 'error', msg: 'Deze versie heeft deze vraag niet' }
  }
  if (!applicable) {
    if (t === '' || NVT_VALUES.includes(t.toLowerCase())) return { value: null, level: 'nvt' }
    return { value: null, level: 'error', msg: 'n.v.t. voor deze route' }
  }
  if (t === '') return { value: null, level: 'empty', msg: 'Nog niet ingevuld' }
  // Voorwaarden-vraag: number of voorwaarden goed, "f" after it = a verplichte voorwaarde fout
  if (criteriaOf(q) && /^\d+\s*f$/i.test(t)) {
    const n = parseInt(t, 10)
    if (!requiredCount(q)) return { value: null, level: 'error', msg: 'Deze vraag heeft geen verplichte voorwaarde' }
    if (n >= q.max_score) return { value: null, level: 'error', msg: `Met f hoogstens ${q.max_score - 1}` }
    return { value: n, fail: true, level: 'ok' }
  }
  if (/^-\d/.test(t)) return { value: null, level: 'error', msg: 'Negatief getal' }
  if (/^\d+[.,]0*$/.test(t)) return checkCell(t.replace(/[.,]0*$/, ''), q, applicable)
  if (/^\d+[.,]\d+$/.test(t)) return { value: null, level: 'error', msg: 'Geen hele punten' }
  if (!/^\d+$/.test(t)) return { value: null, level: 'error', msg: 'Geen getal' }
  const n = parseInt(t, 10)
  if (n > q.max_score) return { value: null, level: 'error', msg: `Hoger dan max. ${q.max_score}` }
  return { value: n, level: 'ok' }
}

export const commentOnlyNumbers = c => /^[\d\s.,;:+-]+$/.test(String(c || '').trim()) && /\d/.test(String(c || ''))

export const rowHasData = row => Object.values(row.cells || {}).some(v => String(v ?? '').trim() !== '') ||
  String(row.comment || '').trim() !== ''

// The vraag of a row in a column (by the row's versie)
export const rowQuestion = (col, row) => col.perVersion[row.version || BASE] || null

// All checks for the whole matrix.
// rows: [{ key, pasted, studentId, sure, manual, skip, route, version, cells: {colIdx: raw}, comment }]
// Returns { cells: {`${key}:${idx}`: check}, rowIssues: {key: [{level, msg}]}, errors, warnings,
//           missing: [students not in the list], problems: [{level, rowKey, col, msg}] }
export function checkMatrix(rows, columns, students, versions) {
  const out = { cells: {}, rowIssues: {}, problems: [], missing: [] }
  const counts = {}
  for (const r of rows) if (r.studentId && !r.skip) counts[r.studentId] = (counts[r.studentId] || 0) + 1
  const byId = Object.fromEntries((students || []).map(s => [s.id, s]))
  const add = (r, level, msg, col = null) => {
    ;(out.rowIssues[r.key] ||= []).push({ level, msg })
    out.problems.push({ level, rowKey: r.key, col, msg })
  }
  for (const r of rows) {
    if (r.skip) continue
    const data = rowHasData(r)
    const named = String(r.pasted || '').trim() !== '' || r.studentId
    if (!named && !data) continue
    const who = byId[r.studentId]?.name || String(r.pasted || '').trim() || 'Rij zonder naam'
    if (!r.studentId) add(r, 'error', `${who}: leerling niet gevonden, kies een leerling of Overslaan`)
    else if (counts[r.studentId] > 1) add(r, 'error', `${who} staat meer dan één keer in de lijst`)
    else if (!r.sure && !r.manual && r.pasted) add(r, 'warning', `"${r.pasted}" gekoppeld aan ${who}: klopt dat?`)
    if (versions && versions.length > 1 && !versions.includes(r.version || BASE)) add(r, 'error', `${who}: onbekende versie "${r.version}"`)
    if (r.studentId && !ROUTES.includes(r.route)) add(r, 'error', `${who}: kies een route`)
    if (!data || !r.studentId) continue
    let empty = 0
    for (const col of columns) {
      const q = rowQuestion(col, r)
      const check = checkCell(r.cells?.[col.idx], q, !!q && (q.routes || []).includes(r.route))
      out.cells[`${r.key}:${col.idx}`] = check
      if (check.level === 'error') out.problems.push({ level: 'error', rowKey: r.key, col: col.idx, msg: `${who}, ${col.title}: ${check.msg}` })
      if (check.level === 'empty') empty++
    }
    if (empty) out.problems.push({ level: 'warning', rowKey: r.key, col: columns.find(c => out.cells[`${r.key}:${c.idx}`]?.level === 'empty')?.idx ?? null,
      msg: `${who}: ${empty} lege cel${empty === 1 ? '' : 'len'} (nog niet ingevuld)` })
    if (commentOnlyNumbers(r.comment)) add(r, 'warning', `${who}: opmerking bevat alleen getallen, staan je kolommen goed?`)
  }
  const listed = new Set(rows.filter(r => r.studentId && !r.skip).map(r => r.studentId))
  out.missing = (students || []).filter(s => !listed.has(s.id))
  out.errors = out.problems.filter(p => p.level === 'error').length
  out.warnings = out.problems.filter(p => p.level === 'warning').length
  return out
}

// Leerlingen naast elkaar: an Excel block with a leerling per column becomes a block
// with a leerling per row (missing cells become empty).
export function transposeGrid(grid) {
  const w = Math.max(0, ...grid.map(r => r.length))
  return Array.from({ length: w }, (_, j) => grid.map(r => r[j] ?? ''))
}
