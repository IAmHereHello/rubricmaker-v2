// "Wat is er nieuw": the update log every user of the app can read.
// Every change a teacher can see gets an entry here, newest on top (see CLAUDE.md).
// - id: unique and never changed afterwards; the app remembers which ids were read
// - date: the day it goes live, JJJJ-MM-DD
// - title and text: plain Dutch for a teacher, no technical terms, no student data
// Leave out technical repairs and things colleagues can't use (like the Claude-connector).
export const UPDATES = [
  {
    id: 'rapporten-per-klas', date: '2026-12-22', title: 'Rapporten per klas en zoeken bij Inhalers',
    text: 'Op de pagina Rapporten staan de toetsen nu per klas, met bovenaan knoppen om op leerjaar te filteren. Een klas kun je inklappen; de app onthoudt dat. Bij Inhalers staat een zoekbalk: zoek op naam van een leerling, toets of klas.',
  },
  {
    id: 'matrix-automatisch-opslaan', date: '2026-12-22', title: 'Beoordelingen invoeren slaat automatisch op',
    text: 'Wat je typt of plakt wordt na een paar seconden vanzelf opgeslagen. Naast de knop zie je wanneer het voor het laatst is opgeslagen. De knop Opslaan heet nu Klaar: die rondt de invoer af en brengt je naar de controleronde. Lukt opslaan even niet, dan zie je Niet opgeslagen en probeert de app het opnieuw.',
  },
  {
    id: 'shortcuts-en-updatelog', date: '2026-12-22', title: 'Shortcuts en Wat is er nieuw',
    text: 'Elke nakijkmodus heeft rechtsboven een knop Shortcuts. Daar zie je welke toetsen werken en kun je een deel aanpassen. Nieuw zijn M voor de maximale punten, I voor inhaler, N voor de namenlijst en ? voor het overzicht. Een Grote opdracht kijk je nu na met 1, 2, 3 en Enter. Bij Inhalers kun je een opmerking per vraag typen. Wat er in de app verandert lees je voortaan hier.',
  },
  {
    id: 'matrix-omdraaien', date: '2026-12-16', title: 'Beoordelingen invoeren: tabel omdraaien',
    text: 'Met de knop Leerlingen naast elkaar komen de vragen onder elkaar te staan. Handig als je Excelbestand ook zo is opgebouwd. De app onthoudt je keuze.',
  },
  {
    id: 'voorwaarden', date: '2026-12-15', title: 'Voorwaarden per vraag',
    text: 'Je kunt een vraag opdelen in voorwaarden, bijvoorbeeld: het antwoord is juist en minstens 2 van de 3 stappen kloppen. Tijdens het nakijken vink je de voorwaarden af. Op het rapport staat welke gehaald zijn.',
  },
  {
    id: 'nieuwe-klas-popup', date: '2026-12-09', title: 'Leerjaar en niveau bij een nieuwe klas',
    text: 'Voeg je een klas toe, dan vraagt de app meteen naar leerjaar en niveau. Lijkt de naam op een klas die al bestaat, dan krijg je daar een melding van.',
  },
  {
    id: 'beoordelingen-invoeren', date: '2026-12-09', title: 'Nieuwe nakijkmodus: Beoordelingen invoeren',
    text: 'Heb je een toets al nagekeken, dan plak je namen en punten in één keer uit Excel. De app herkent de leerlingen en waarschuwt bij punten die niet kunnen. Vragen kunnen een eigen titel krijgen, zoals 3c, en je kunt per leerling een opmerking bij de toets zetten.',
  },
  {
    id: 'nakijken-verbeteringen', date: '2026-12-09', title: 'Nakijken: uitleg en aanpassen',
    text: 'Op de pagina Nakijken staat uitleg over elke nakijkmodus. Bij Per leerling klik je op een ingevoerde naam om de punten aan te passen.',
  },
  {
    id: 'toetsversies', date: '2026-12-09', title: 'Toetsversies',
    text: 'Een toets kan meerdere versies hebben, elk met eigen vragen, routes en normering. Tijdens het nakijken kies je per leerling de versie. In het rapport bekijk je de versies los of samen.',
  },
  {
    id: 'inhaler-knop', date: '2026-12-01', title: 'Leerling inhaler maken tijdens het nakijken',
    text: 'Heeft een leerling in je stapel de toets niet gemaakt, dan zet je die met de knop Inhaler op de pagina Inhalers.',
  },
  {
    id: 'normering-aanpassen', date: '2026-12-01', title: 'Normering achteraf aanpassen',
    text: 'Verander je de normering van een toets met resultaten, dan vraagt de app of de bestaande resultaten mee moeten veranderen. Je ziet vooraf wie een ander resultaat krijgt.',
  },
  {
    id: 'scans', date: '2026-11-25', title: 'Rubrics printen en scans importeren',
    text: 'Print een rubric, vul die op papier in en scan de stapel. De app leest de punten in en jij controleert ze per leerling. Je kunt halverwege stoppen en later verdergaan. Is een blad voor een andere route, dan kies je bij het controleren de juiste route.',
  },
  {
    id: 'grafieken', date: '2026-11-25', title: 'Grafieken in een rubric',
    text: 'In de tekst van een vraag of antwoord kun je een grafiek van een functie zetten, met je eigen assen en stapgrootte.',
  },
  {
    id: 'toetsen-per-leerjaar', date: '2026-11-19', title: 'Toetsen per leerjaar',
    text: 'Klassen hebben een leerjaar en niveau. De pagina Toetsen is daarop ingedeeld en je kunt erop filteren.',
  },
  {
    id: 'vergelijken-per-klas', date: '2026-11-19', title: 'Resultaten van meerdere toetsen vergelijken',
    text: 'Je exporteert resultaten van meerdere toetsen in één keer, per klas. Bij Vergelijken zie je elke klas apart, met een verdeling van de cijfers.',
  },
  {
    id: 'deel-updates', date: '2026-11-18', title: 'Wijzigingen in gedeelde rubrics doorgeven',
    text: 'Pas je een rubric aan die je hebt gedeeld, dan vraagt de app of je de nieuwe versie wilt delen. Ga je weg zonder op te slaan, dan krijg je een waarschuwing.',
  },
  {
    id: 'klasovername', date: '2026-11-18', title: 'Klas overdragen aan een collega',
    text: 'Je geeft een klas met alle resultaten als bestand door aan een collega. Namen en routes van een hele klas pas je aan bij Klas bewerken.',
  },
  {
    id: 'delen-en-vergelijken', date: '2026-11-18', title: 'Rubrics delen en resultaten vergelijken',
    text: 'Deel een rubric met collega\'s en leg jullie resultaten naast elkaar bij Vergelijken, bijvoorbeeld in een sectievergadering.',
  },
  {
    id: 'mac-installatie', date: '2026-11-17', title: 'Rubricmaker op je eigen Mac',
    text: 'Rubricmaker werkt als eigen app op je Mac. Je gegevens blijven op je computer en de app werkt zichzelf bij als je hem start.',
  },
  {
    id: 'leerlingrapport', date: '2026-11-17', title: 'Leerlingrapport voor het oudergesprek',
    text: 'Eén overzicht per leerling met alle toetsen en de ontwikkeling, om te laten zien of te printen.',
  },
]
