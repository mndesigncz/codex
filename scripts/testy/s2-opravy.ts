// Štafeta 24. 12. 2026, kolo 2 — opravy nálezů testera (nalezy-1.md).
//
// Každý blok hlídá jednu opravu, aby se nevrátila. Čisté funkce se volají
// přímo; co žije jen v komponentě nebo v API, se hlídá ve zdroji.

import { readFileSync } from 'node:fs';
import type { Testy } from './_testy.ts';
import { navrhniRozvrh, prvniDenGenerovani, type ClovekGeneratoru, type TypSmeny, type VstupGeneratoru } from '../../lib/rozvrhGenerator.ts';

import { cisloDoPole, cisloZPole, normalizujPsaneCislo, ocistiPsaneCislo, stejneCislo, vadaCisla, zaokrouhliNaMista } from '../../lib/cisloZPole.ts';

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

  // ---- N2: číselná pole rozumí čárce i tečce nezávisle na jazyku prohlížeče ----
  eq('N2: „123,50" je 123.50, ne 12350 — čárka i tečka, mezery tisíců pryč', [
    normalizujPsaneCislo('123,50'), normalizujPsaneCislo('123.50'), normalizujPsaneCislo('1 234,5'), normalizujPsaneCislo('1\u00a0234,5'), normalizujPsaneCislo('12350'),
  ], ['123.50', '123.50', '1234.5', '1234.5', '12350']);
  eq('N2: rozepsané číslo je prázdné nebo číslo před oddělovačem', [normalizujPsaneCislo(''), normalizujPsaneCislo(','), normalizujPsaneCislo('12,'), normalizujPsaneCislo(',5'), normalizujPsaneCislo('-', { zaporne: true })], ['', '', '12', '0.5', '']);
  eq('N2: jen jeden oddělovač, písmena pryč, minus jen kde se smí', [
    ocistiPsaneCislo('1,2,3'), ocistiPsaneCislo('12abc'), ocistiPsaneCislo('-5'), ocistiPsaneCislo('-5', { zaporne: true }), ocistiPsaneCislo('−5', { zaporne: true }), ocistiPsaneCislo('1.234,5'),
  ], ['1,23', '12', '5', '-5', '-5', '1.2345']);
  eq('N2: číslo z pole', [cisloZPole('123,50'), cisloZPole(''), cisloZPole('abc'), cisloZPole('-3,5'), cisloZPole(7)], [123.5, null, null, -3.5, 7]);
  eq('N2: celá pole zaokrouhlí zlomek při opuštění (půlka nahoru), peníze na haléře', [zaokrouhliNaMista(123.5), zaokrouhliNaMista(123.49), zaokrouhliNaMista(1.005, 2), zaokrouhliNaMista(-2.5)], [124, 123, 1.01, -3]);
  eq('N2: pole nepřepíše rozepsaný text, dokud je to totéž číslo', [stejneCislo('1,', '1'), stejneCislo('0,50', 0.5), stejneCislo('', ''), stejneCislo('', 0), stejneCislo('12', '13'), stejneCislo('-', '')], [true, true, true, false, false, true]);
  eq('N2: do pole s čárkou, v angličtině s tečkou', [cisloDoPole(123.5), cisloDoPole('123.5', false), cisloDoPole(null), cisloDoPole(0)], ['123,5', '123.5', '', '0']);
  eq('N2: meze jako u type="number" (required, min, max, krok od min)', [
    vadaCisla('', { required: true }), vadaCisla('', {}), vadaCisla('0', { min: 1 }), vadaCisla('101', { max: 100 }), vadaCisla('1,5', {}), vadaCisla('1,5', { desetinna: 2 }),
    vadaCisla('30', { min: 15, step: 15 }), vadaCisla('40', { min: 15, step: 15 }), vadaCisla('5', { min: 1, max: 31 }),
  ], ['chybi', null, 'pod', 'nad', 'krok', null, null, 'krok', null]);
  {
    const pole = cti('components/ui/PoleCisla.tsx');
    ok('N2: PoleCisla je textové pole (ne type="number") a rodiči posílá normalizovanou hodnotu',
      /type="text"/.test(pole) && !/type="number"\s/.test(pole.replace(/\/\/.*$/gm, '')) && /normalizujPsaneCislo\(novy, volby\)/.test(pole) && /setCustomValidity\(hlaska\)/.test(pole));
    const uzaverka = cti('components/employee/CashClosing.tsx');
    ok('N2: uzávěrka zaměstnance nemá jediné pole type="number" (pohyb kasy, tržby, stav kasy, výplaty, počítadlo)',
      !/<input[^>]*type="number"/.test(uzaverka) && (uzaverka.match(/<PoleCisla\b/g) ?? []).length >= 6);
    const kontrola = cti('scripts/check-decimal-inputs.mjs');
    ok('N2: kontrola zakazuje type="number" všude a výjimky jen ubývají', /const VYJIMKY = \{/.test(kontrola) && /pocty\[f\] \?\? 0\) > \(VYJIMKY\[f\] \?\? 0\)/.test(kontrola));
  }
}
