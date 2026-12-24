// Štafeta 24. 12. 2026, kolo 2 — opravy nálezů testera (nalezy-1.md).
//
// Každý blok hlídá jednu opravu, aby se nevrátila. Čisté funkce se volají
// přímo; co žije jen v komponentě nebo v API, se hlídá ve zdroji.

import { readFileSync } from 'node:fs';
import type { Testy } from './_testy.ts';
import { navrhniRozvrh, prvniDenGenerovani, type ClovekGeneratoru, type TypSmeny, type VstupGeneratoru } from '../../lib/rozvrhGenerator.ts';

const cti = (cesta: string) => readFileSync(new URL(`../../${cesta}`, import.meta.url), 'utf8');

export default function ({ eq, ok }: Testy) {
  // ---- N1: generátor rozvrhu nesahá na dnešek a minulost ----
  eq('N1: první den generování je zítřek, nejdřív první den měsíce; minulý měsíc vyjde za svůj konec', [
    prvniDenGenerovani('2026-12', '2026-12-24'), prvniDenGenerovani('2027-01', '2026-12-24'),
    prvniDenGenerovani('2027-01', '2026-12-31'), prvniDenGenerovani('2026-12', '2026-12-31'), prvniDenGenerovani('2026-11', '2026-12-24'),
  ], ['2026-12-25', '2027-01-01', '2027-01-01', '2027-01-01', '2026-12-25']);
  {
    const oh: VstupGeneratoru['openingHours'] = {};
    for (let i = 0; i <= 6; i++) oh[String(i)] = { open: '08:00', close: '20:00', closed: false };
    const typy: TypSmeny[] = [
      { id: 1, name: 'Ranní', start_time: '08:00', end_time: '14:00', starts_at_open: true },
      { id: 2, name: 'Odpolední', start_time: '14:00', end_time: '20:00', ends_at_close: true },
    ];
    const clovek = (id: number, name: string, extra: Partial<ClovekGeneratoru> = {}): ClovekGeneratoru => ({ id, name, unavailable: [], dayPrefs: {}, preferredShift: null, maxShifts: null, maxConsecutive: null, maxHours: null, ...extra });
    const lide = [clovek(1, 'Eva'), clovek(2, 'Filip'), clovek(3, 'Gita')];
    const cely = navrhniRozvrh({ month: '2026-12', lide, typy, openingHours: oh });
    const odZitrka = navrhniRozvrh({ month: '2026-12', lide, typy, openingHours: oh, od: '2026-12-25' });
    ok('N1: bez `od` generátor navrhuje od 1. dne (staré chování zůstává pro budoucí měsíc)', cely.proposed.some(p => p.date === '2026-12-01'));
    eq('N1: s `od` není v návrhu jediná směna před zítřkem a první navržený den je zítřek',
      [odZitrka.proposed.filter(p => p.date < '2026-12-25').length, odZitrka.proposed.map(p => p.date).sort()[0]], [0, '2026-12-25']);
    eq('N1: 7 zbylých dnů × 2 směny', odZitrka.proposed.length, 14);
    ok('N1: díry a varování se za minulé dny nehlásí', odZitrka.gaps.every(g => g.date >= '2026-12-25') && odZitrka.understaffed.every(g => g.date >= '2026-12-25'));
    // Odpracované směny se lidem počítají: Eva má strop 3 směny a 2 už odpracovala → od zítřka nejvýš 1.
    const sMinulosti = navrhniRozvrh({
      month: '2026-12', lide: [clovek(1, 'Eva', { maxShifts: 3 }), clovek(2, 'Filip'), clovek(3, 'Gita')], typy, openingHours: oh, od: '2026-12-25',
      ulozene: [{ employeeId: 1, date: '2026-12-02', startTime: '08:00', endTime: '14:00', type: 'Ranní' }, { employeeId: 1, date: '2026-12-24', startTime: '08:00', endTime: '14:00', type: 'Ranní' }],
    });
    eq('N1: uložené směny z minulosti se počítají do stropu směn', sMinulosti.proposed.filter(p => p.employeeId === 1).length, 1);
    const minuly = navrhniRozvrh({ month: '2026-11', lide, typy, openingHours: oh, od: prvniDenGenerovani('2026-11', '2026-12-24') });
    eq('N1: proběhlý měsíc — nic se nenavrhne a řekne se proč', [minuly.proposed.length, minuly.warnings.length, /proběhl/.test(minuly.warnings[0] ?? '')], [0, 1, true]);
  }
  {
    const api = cti('app/api/schedule/generate/route.ts');
    ok('N1 server: uložení návrhu maže jen od zítřka (DELETE … date >= od), ne od 1. dne',
      /DELETE FROM shifts\s+WHERE \$\{nahradit\}::boolean AND \(SELECT ok FROM kontrola\)\s+AND team_id = \$\{ctx\.teamId\} AND date >= \$\{od\} AND date <= \$\{month \+ '-31'\}/.test(api)
      && !/DELETE FROM shifts[^`]*date >= \$\{month \+ '-01'\}/.test(api));
    ok('N1 server: vkládají se jen směny od zítřka a `od` počítá server z pražského dneška',
      /const od = prvniDenGenerovani\(month, pragueToday\(\)\);\s+const platne = list/.test(api) && /s\.date >= od && s\.startTime/.test(api));
    ok('N1 server: náhled dostane minulé směny jako uložené i při přepisu měsíce a navrhuje od `od`',
      /const ulozeneDo = nahradit \? od : `\$\{month\}-32`/.test(api) && /ulozene,\s+od,\s+limity/.test(api));
    const mock = cti('lib/demo/routy/rozvrh.ts');
    ok('N1 ukázka: mock maže a vkládá stejně jako server (jen od zítřka)',
      /s\.smeny = s\.smeny\.filter\(x => !x\.date\.startsWith\(mesic \+ '-'\) \|\| x\.date < od\)/.test(mock) && /String\(x\.date\) < od/.test(mock)
      && /\(!nahradit \|\| x\.date < od\)/.test(mock));
    const okno = cti('components/scheduling/ScheduleBuilder.tsx');
    ok('N1 okno: věta „zmizí N směn“ počítá jen směny, které uložení opravdu smaže',
      /ulozeneOdZitrka\(t, mizejici\.length\)/.test(okno) && !/ulozeneVMesici\(t, shifts\.length\)/.test(okno)
      && /const mizejici = useMemo\(\(\) => \(nahraditOd \? shifts\.filter\(s => s\.date >= nahraditOd\) : \[\]\)/.test(okno));
    ok('N1 okno: směna přidaná v otevřeném návrhu na dnešek nebo minulost jde rovnou do rozvrhu (server by ji z návrhu zahodil)',
      /preview && navrhOd && x\.date >= navrhOd \? pridejDoNavrhu\(x\) : await addShift\(x\)/.test(okno));
  }
}
