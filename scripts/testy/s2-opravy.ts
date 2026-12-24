// Štafeta 24. 12. 2026, kolo 2 — opravy nálezů testera (nalezy-1.md).
//
// Každý blok hlídá jednu opravu, aby se nevrátila. Čisté funkce se volají
// přímo; co žije jen v komponentě nebo v API, se hlídá ve zdroji.

import { readFileSync } from 'node:fs';
import type { Testy } from './_testy.ts';
import { navrhniRozvrh, prvniDenGenerovani, type ClovekGeneratoru, type TypSmeny, type VstupGeneratoru } from '../../lib/rozvrhGenerator.ts';

import { cisloDoPole, cisloZPole, normalizujPsaneCislo, ocistiPsaneCislo, stejneCislo, vadaCisla, zaokrouhliNaMista } from '../../lib/cisloZPole.ts';
import { mzdyZaObdobi, mzdyZRadku, souhrnHodin, upravyPoLidech, obdobiDni, zaznamyVRozmezi, VYCHOZI_PRAVIDLA_PRIPLATKU } from '../../lib/dochazkaPrehled.ts';
import { obdobiZPresetu } from '../../lib/obdobi.ts';
import { kObjednani, objednanePolozky } from '../../lib/nakupSeznam.ts';
import { formatMoney } from '../../lib/money.ts';
import { delka } from '../../lib/postupyPrehled.ts';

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
  // Kolo 4 (N62, N69): oddělovače zůstávají, jak je člověk napsal (čte je rozbor), a minus se nikdy nezahazuje.
  eq('N2: písmena pryč, oddělovače a minus zůstávají (N62, N69)', [
    ocistiPsaneCislo('1,2,3'), ocistiPsaneCislo('12abc'), ocistiPsaneCislo('-5'), ocistiPsaneCislo('-5', { zaporne: true }), ocistiPsaneCislo('−5', { zaporne: true }), ocistiPsaneCislo('1.234,5'), ocistiPsaneCislo('12,,5'),
  ], ['1,2,3', '12', '-5', '-5', '-5', '1.234,5', '12,5']);
  eq('N2: číslo z pole', [cisloZPole('123,50'), cisloZPole(''), cisloZPole('abc'), cisloZPole('-3,5'), cisloZPole(7)], [123.5, null, null, -3.5, 7]);
  eq('N2: celá pole zaokrouhlí zlomek při opuštění (půlka nahoru), peníze na haléře', [zaokrouhliNaMista(123.5), zaokrouhliNaMista(123.49), zaokrouhliNaMista(1.005, 2), zaokrouhliNaMista(-2.5)], [124, 123, 1.01, -3]);
  eq('N2: pole nepřepíše rozepsaný text, dokud je to totéž číslo', [stejneCislo('1,', '1'), stejneCislo('0,50', 0.5), stejneCislo('', ''), stejneCislo('', 0), stejneCislo('12', '13'), stejneCislo('-', '')], [true, true, true, false, false, true]);
  eq('N2: do pole s čárkou, v angličtině s tečkou', [cisloDoPole(123.5), cisloDoPole('123.5', false), cisloDoPole(null), cisloDoPole(0)], ['123,5', '123.5', '', '0']);
  eq('N2: meze jako u type="number" (required, min, max, krok od min)', [
    vadaCisla('', { required: true }), vadaCisla('', {}), vadaCisla('0', { min: 1 }), vadaCisla('101', { max: 100 }), vadaCisla('1,5', { step: 5 }), vadaCisla('1,5', { desetinna: 2 }),
    vadaCisla('30', { min: 15, step: 15 }), vadaCisla('40', { min: 15, step: 15 }), vadaCisla('5', { min: 1, max: 31 }),
  ], ['chybi', null, 'pod', 'nad', 'krok', null, null, 'krok', null]);
  {
    const pole = cti('components/ui/PoleCisla.tsx');
    ok('N2: PoleCisla je textové pole (ne type="number") a rodiči posílá normalizovanou hodnotu',
      /type="text"/.test(pole) && !/type="number"\s/.test(pole.replace(/\/\/.*$/gm, '')) && /hodnotaProRodice\(novy, volby\)/.test(pole) && /setCustomValidity\(hlaska\)/.test(pole));
    const uzaverka = cti('components/employee/CashClosing.tsx');
    ok('N2: uzávěrka zaměstnance nemá jediné pole type="number" (pohyb kasy, tržby, stav kasy, výplaty, počítadlo)',
      !/<input[^>]*type="number"/.test(uzaverka) && (uzaverka.match(/<PoleCisla\b/g) ?? []).length >= 6);
    const kontrola = cti('scripts/check-decimal-inputs.mjs');
    ok('N2: kontrola zakazuje type="number" všude a výjimky jen ubývají', /const VYJIMKY = \{/.test(kontrola) && /pocty\[f\] \?\? 0\) > \(VYJIMKY\[f\] \?\? 0\)/.test(kontrola));
  }

  // ---- N3: jedna funkce pro mzdu za období, oba widgety Docházky stejné číslo ----
  {
    const ted = new Date('2026-12-24T12:00:00Z').getTime();
    const z = (id: number, kdo: number, od: string, doC: string) => ({ id, employeeId: kdo, employeeName: `Člověk ${kdo}`, clockIn: od, clockOut: doC });
    const entries = [
      z(1, 1, '2026-12-19 08:00:00', '2026-12-19 16:00:00'), // sobota 8 h × 200 → příplatek 10 % = 160
      z(2, 1, '2026-12-21 08:00:00', '2026-12-21 14:00:00'), // pondělí 6 h
      z(3, 2, '2026-12-20 10:00:00', '2026-12-20 18:00:00'), // neděle 8 h × 150 → 120
      z(4, 3, '2026-12-22 08:00:00', '2026-12-22 12:00:00'), // bez sazby
    ];
    const sazby = new Map([['1', 200], ['2', 150]]);
    const upravy = [{ id: 1, userId: 1, day: '2026-12-21', amount: 500 }, { id: 2, userId: 7, day: '2026-12-20', amount: -100 }];
    const lide = new Map([['1', { jmeno: 'A', avatar: null }], ['2', { jmeno: 'B', avatar: null }], ['3', { jmeno: 'C', avatar: null }], ['7', { jmeno: 'G', avatar: null }]]);
    const priplatky = VYCHOZI_PRAVIDLA_PRIPLATKU;
    // Widget Mzdy za období:
    const widgetMzdy = mzdyZaObdobi(entries, ted, sazby, upravy, { priplatky, lide });
    // Widget Souhrn hodin: řádky s dalšími doplňky (plán, spropitné), součet přes tutéž funkci.
    const widgetSouhrn = mzdyZRadku(souhrnHodin(entries, ted, sazby, { upravy: upravyPoLidech(upravy), lide, priplatky, plan: true, spropitne: new Map([['1', 300]]) }));
    eq('N3: Mzdy za období a Souhrn hodin dávají za stejné období stejné číslo', widgetMzdy, widgetSouhrn);
    eq('N3: v součtu jsou hodiny × sazba (2 800 + 1 200), příplatky (160 + 120) i úpravy (+500 −100); spropitné ne',
      [widgetMzdy.celkem, widgetMzdy.priplatky, widgetMzdy.upravy, widgetMzdy.bezSazby], [4680, 280, 400, 1]);
    eq('N3: bez pravidel příplatků se příplatky nepočítají (a číslo to přizná nulou)', [mzdyZaObdobi(entries, ted, sazby, upravy, { lide }).celkem, mzdyZaObdobi(entries, ted, sazby, upravy, { lide }).priplatky], [4400, 0]);
    eq('N3: „30 dní" je v obou widgetech stejný výřez dnů', obdobiDni(30, '2026-12-24'), (({ od, do: d }) => ({ od, do: d }))(obdobiZPresetu('30_dni', '2026-12-24')));
    eq('N3: záznam z 31. dne zpět do výřezu nepatří', zaznamyVRozmezi([z(9, 1, '2026-11-24 10:00:00', '2026-11-24 14:00:00'), ...entries], '2026-11-25', '2026-12-24').length, 4);
    const w = cti('components/widgety/oblasti/dochazka.tsx');
    ok('N3: oba widgety sčítají přes lib (mzdyZaObdobi / mzdyZRadku), žádný vlastní reduce přes vyplata',
      /const mzdy = useMemo\(\(\) => mzdyZRadku\(radky\), \[radky\]\)/.test(w) && !/radky\.reduce\(\(a, x\) => a \+ \(x\.vyplata \?\? 0\), 0\)/.test(w)
      && /mzdyZaObdobi\(\s*\/\/[^\n]*\n\s*zaznamyVRozmezi\(data\.data\.entries, oMezd\.od, oMezd\.do\)/.test(w));
    ok('N3: popisek pod číslem říká, co v něm je — jedno znění pro oba widgety, „hodiny × sazba" jen když nic dalšího není',
      (w.match(/poznamkaKMzdam\(t, money, mzdy\)/g) ?? []).length === 2 && /t\('vč\. příplatků \{castka\}'/.test(w));
  }

  // ---- N4: nákupní seznam neobjedná totéž dvakrát ----
  {
    const objednavky = [
      { id: 1, status: 'ordered', createdAt: '2026-12-24T09:00:00Z', items: [{ itemId: 11, qty: 5 }, { itemId: '12', qty: 2 }, { name: 'ručně psaná', qty: 1 }] },
      { id: 2, status: 'received', createdAt: '2026-12-20T09:00:00Z', items: [{ itemId: 13, qty: 4 }] },
      { id: 3, status: 'cancelled', createdAt: '2026-12-23T09:00:00Z', items: [{ itemId: 14, qty: 4 }] },
      { id: 4, status: 'ordered', createdAt: '2026-12-24T10:00:00Z', items: [{ itemId: 11, qty: 3 }] },
    ];
    const o = objednanePolozky(objednavky);
    eq('N4: objednané jsou jen položky otevřených objednávek (přijatá a zrušená položku uvolní)', [...o.keys()].sort(), [11, 12]);
    eq('N4: položka na dvou objednávkách — množství se sčítá, platí novější', o.get(11), { objednavka: 4, mnozstvi: 8, kdy: '2026-12-24T10:00:00Z' });
    const seznam = [{ id: 11 }, { id: 12 }, { id: 13 }, { id: 14 }, { id: 15 }];
    eq('N4: do nové objednávky jde jen to, co objednané není', kObjednani(seznam, o).map(x => x.id), [13, 14, 15]);
    eq('N4: podruhé (po první objednávce všeho) není co objednat', kObjednani(seznam, objednanePolozky([{ id: 9, status: 'ordered', items: seznam.map(x => ({ itemId: x.id, qty: 1 })) }])), []);
    eq('N4: bez objednávek (nenačtené, bez práva) se nic neskrývá', [objednanePolozky(null).size, kObjednani(seznam, objednanePolozky(undefined)).length], [0, 5]);
    const okno = cti('components/employer/NakupniSeznamOkno.tsx');
    ok('N4 okno: objednává se z kNove (ne z viditelne), tlačítko nese jeho počet a čeká na načtení objednávek',
      /const poDodavatelich = seskup\(kNove, 'dodavatel', ctx\)/.test(okno) && !/seskup\(viditelne, 'dodavatel', ctx\)/.test(okno)
      && /t\('Vytvořit objednávku \(\{n\}\)', \{ n: kNove\.length \}\)/.test(okno) && /if \(ordering \|\| neviOObjednavkach \|\| kNove\.length === 0\) return;/.test(okno));
    ok('N4 okno: e-mail dodavateli taky jen neobjednané a řádek říká „objednáno"', /items: kObjednani\(list, objednane\)\.map/.test(okno) && /t\('objednáno \{datum\}'/.test(okno));
  }

  // ---- N7, N16, N28, Vzhled 4: uzávěrka zaměstnance ----
  {
    eq('N28: záporná částka má typografické minus, kladná a nula žádné', [formatMoney(-3183).replace(/\s/g, ' '), formatMoney(3183).replace(/\s/g, ' '), formatMoney(0).replace(/\s/g, ' '), formatMoney(-5, 'USD', 'en-US')], ['−3 183 Kč', '3 183 Kč', '0 Kč', '−$5']);
    const cc = cti('components/employee/CashClosing.tsx');
    ok('N28: záporný očekávaný stav kasy má upozornění', /expected < 0 && \(\s*<p className="note note-wait[^>]*data-zaporny-stav/.test(cc));
    ok('N7: po odeslání se průvodce vrátí na první krok, odroluje k výsledku a potvrzení samo nezmizí',
      /setAktivniKrok\(0\);\s*setTimeout\(\(\) => vysledekRef\.current\?\.scrollIntoView/.test(cc) && !/setTimeout\(\(\) => setMsg\(''\)/.test(cc));
    ok('Vzhled 4: kroky uzávěrky nejsou plovoucí lišta', !/PlovouciLista/.test(cc) && /role="region" aria-label=\{t\('Kroky uzávěrky'\)\} data-kroky-uzaverky/.test(cc));
    ok('N16: pole počtu bankovek pojme tři číslice (šířka 64 px bez širokých vnitřních okrajů)', /className="w-16 h-9 !px-1 text-center field/.test(cc));
  }
  // ---- N6, N26: ikony ----
  {
    const ikony = cti('components/Icons.tsx');
    ok('N26: chevronDown a stamp jsou v sadě ikon', /\n  chevronDown:/.test(ikony) && /\n  stamp:/.test(ikony));
    ok('N6: Zpět v chatu má ikonu', /iconOnly icon="chevronLeft"[^>]*data-chat-zpet/.test(cti('components/chat/ChatView.tsx')));
  }

  // ---- D2–D7: ukázka ----
  {
    const dop = cti('lib/demo/routy/doplnky.ts');
    ok('D2: ukázka zná nastavení i náhled pro účetní', /cesta === '\/api\/ucetni\/nastaveni'/.test(dop) && /cesta === '\/api\/ucetni\/prehled'/.test(dop));
    ok('D7: dřív neznámé adresy mají obsluhu', ["'/api/onboarding'", "'/api/organization'", "'/api/organization/overview'", "'/api/rewards/challenges'"].every(a => dop.includes(a)) && /inventory\\\/\(\\d\+\)\\\/production/.test(dop));
    ok('D2/D7: obsluha je zapojená do falešného serveru', /vedeni, doplnky\];/.test(cti('lib/demo/mockApi.ts')));
    const roz = cti('lib/demo/routy/rozvrh.ts');
    ok('D3: publikování vrací publishedAt a GET rozvrhu publication', /telo: \{ ok: true, notified: lidi\.size, publishedAt \}/.test(roz) && /verze: verzeMesice\(s, mesic\), publication \}/.test(roz));
    const uk = cti('lib/demo/routy/ukoly.ts');
    ok('D4: „Vyžadovat fotku" se ukládá při založení i úpravě a vrací se v úkolu', /requirePhoto: b\.requirePhoto === true && smiNastavit/.test(uk) && /u\.requirePhoto = b\.requirePhoto === true/.test(uk) && /requirePhoto: u\.requirePhoto === true, completionPhoto:/.test(uk));
    ok('D5: sklad ukázky unese desetinná množství', /'\/api\/inventory\/format'\) return ok\(\{ mnozstvi: true, prahy: true \}\)/.test(cti('lib/demo/routy/sklad.ts')));
    ok('D6: Zeď díků má v ukázce vlastní tvar pro každého člena a uložené rozložení nese den uložení',
      /metoda === 'GET' && q\.get\('zed'\) === '1'/.test(cti('lib/demo/routy/ostatni.ts')) && /upraveno: new Date\(\)\.toISOString\(\) \};/.test(cti('lib/demo/routy/zaklad.ts')));
  }

  // ---- N13–N34: úzké obrazovky a drobnosti ----
  {
    eq('N20: délka průběhu je slovy s jednotkou, ne „17:00"', [delka(1020), delka(75)], ['17 min', '1 min 15 s']);
    ok('N13: dok s pěti položkami má pod 360 px užší okraje', /'px-3 max-\[359px\]:px-1\.5 max-\[359px\]:min-w-\[44px\]/.test(cti('components/ui/Dock.tsx')));
    ok('N14: nadpis stránky se pod 360 px zmenší a dlouhé slovo zalomí', /t-page text-balance \[overflow-wrap:anywhere\] max-\[359px\]:!text-\[26px\]/.test(cti('components/ui/PageHeader.tsx')));
    ok('N15: pás zaměstnance startuje do 1024 px zúžený', /if \(window\.innerWidth < 1024\) setSidebarOpen\(false\)/.test(cti('components/employee/EmployeeLayout.tsx')));
    const mn = cti('components/ui/MonthNav.tsx');
    ok('N17: MonthNav zkracuje název měsíce podle místa a rok skládá sám', /data-mesic-stupen=\{stupen\}/.test(mn) && /return `\$\{zkratka\.replace\(\/\\\.\$\/, ''\)\} \$\{y\}`;/.test(mn));
    ok('N24: toast se drží nad patičkou otevřeného okna', /\[role="dialog"\] \.okno-paticka/.test(cti('components/ui/Toast.tsx')));
    ok('N25: pás Segmented přichytává s vnitřním odsazením', / p-1 scroll-px-1 /.test(cti('components/ui/Segmented.tsx')));
    const css = cti('app/globals.css');
    ok('N23: odkaz v hlavičce widgetu a počty v pilulkách mají dost kontrastu', /\.w-ovladani \{ color: rgba\(22,24,26,0\.66\); \}/.test(css) && /\.filter-pill\.seg-off > span\.opacity-60, \.filter-pill\.seg-off > span\.opacity-70 \{ opacity: 1; \}/.test(css));
  }
}
