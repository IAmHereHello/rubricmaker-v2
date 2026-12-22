// Inhalers search: matches leerlingnaam, toetsnaam and klas, case-insensitive.
// If the term matches the toets or the klas, the whole block is shown; otherwise only
// the matching students. Blocks without any match are left out.
function norm(v) {
  return String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

export function filterInhalers(sessions, query) {
  const q = norm(query).trim()
  if (!q) return sessions
  const out = []
  for (const sess of sessions) {
    const blockHit = norm(sess.test_name).includes(q) || norm(sess.class_name).includes(q)
      || norm(`klas ${sess.class_name}`).includes(q)
    if (blockHit) { out.push(sess); continue }
    const students = sess.absentStudents.filter(s => norm(s.name).includes(q))
    if (students.length) out.push({ ...sess, absentStudents: students })
  }
  return out
}
