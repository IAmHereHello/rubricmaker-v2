// "Welke nakijkmodus kies ik?" block on the Nakijken page.
// One entry per mode: add a new mode by adding an entry here.
export const GRADING_MODES = [
  {
    name: 'Per vraag',
    text: 'Je kijkt vraag 1 bij de hele stapel na, dan vraag 2, enzovoort. Bij vraag 1 typ je per toets de naam van de leerling; zo leg je de volgorde van de stapel vast. Handig om eerlijk te vergelijken.',
  },
  {
    name: 'Per leerling',
    text: 'Je kijkt de hele toets van één leerling na voordat je de volgende pakt. Typ de naam en ga alle vragen langs. Klik later op een ingevoerde naam om punten aan te passen.',
  },
  {
    name: 'Beoordelingen invoeren',
    text: 'Voor toetsen die je al hebt nagekeken. Je krijgt een tabel met een rij per leerling en een kolom per vraag, en plakt namen en punten zo uit Excel. De rubricmaker herkent de namen, waarschuwt bij punten die niet kunnen en slaat automatisch op.',
  },
  {
    name: 'Grote opdracht',
    text: 'Voor posters, verslagen en projecten. Per onderdeel klik je een niveau aan in plaats van punten in te typen. Groepswerk en individueel werk beoordeel je samen of apart.',
  },
  {
    name: 'Importeer scans',
    text: 'Je vult geprinte rubrics op papier in en scant ze. De rubricmaker leest de punten in en jij controleert ze per leerling.',
  },
  {
    name: 'Inhalers',
    text: 'Leerlingen die de toets later maken staan onder Inhalers. Daar kijk je hun toets na zodra die binnen is.',
  },
]

export default function GradingModesInfo() {
  return (
    <div className="card grading-modes-info" data-grading-modes>
      <h2 style={{ fontSize: 15, fontWeight: 600, marginBottom: 12, color: '#1e3a5f' }}>Welke nakijkmodus kies ik?</h2>
      <dl style={{ margin: 0 }}>
        {GRADING_MODES.map(m => (
          <div key={m.name} style={{ marginBottom: 10 }}>
            <dt style={{ fontWeight: 600, fontSize: 13.5 }}>{m.name}</dt>
            <dd className="text-muted" style={{ margin: '2px 0 0', fontSize: 13, lineHeight: 1.45 }}>{m.text}</dd>
          </div>
        ))}
      </dl>
      <div className="text-muted" style={{ fontSize: 12, marginTop: 4 }}>
        Tussen per vraag, per leerling en beoordelingen invoeren kun je tijdens het nakijken nog wisselen.
      </div>
    </div>
  )
}
