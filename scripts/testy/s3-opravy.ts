// Štafeta 24. 12. 2026, kolo 3 — opravy nálezů testera (nalezy-2.md).
//
// Každý blok hlídá jednu opravu, aby se nevrátila. Čisté funkce se volají přímo; co žije jen
// v komponentě nebo v API, se hlídá ve zdroji. Souběh (N39, N40) a shodu mezd proti databázi
// ověřují skripty nad Postgresem v paměti mimo repozitář (popis v předávce opravy-3.md).

import { readFileSync } from 'node:fs';
import type { Testy } from './_testy.ts';
import {
  castkaUctenky, cistePolozky, coZdrazilo, drivejsiCeny, jednotkovaCena, minulaCena, obsahJednotky, srovnavaciCena,
  MAX_CASTKA_UCTENKY, type CenaNakupu, type Nakup, type PolozkaSkladuNakup,
} from '../../lib/uctenkyPolozky.ts';
import { cekajiciObjednavky } from '../../lib/skladPrehled.ts';
import { kObjednani, objednanePolozky } from '../../lib/nakupSeznam.ts';
import { prvniDenGenerovani } from '../../lib/rozvrhGenerator.ts';
import { nazevRoleVJazyce } from '../../lib/roleNazev.ts';

const cti = (cesta: string) => readFileSync(new URL(`../../${cesta}`, import.meta.url), 'utf8');

export default function ({ eq, ok }: Testy) {
  // ---- N52: částka účtenky a cena řádku mají strop a srozumitelnou hlášku ----
  eq('N52: prázdná částka je null, česká čárka a mezery se čtou, zaokrouhlí se na celé',
    [castkaUctenky(''), castkaUctenky(null), castkaUctenky('1 250,4'), castkaUctenky(12.5)],
    [{ ok: true, hodnota: null }, { ok: true, hodnota: null }, { ok: true, hodnota: 1250 }, { ok: true, hodnota: 13 }]);
  ok('N52: text, záporná částka a částka přes strop se odmítnou s důvodem',
    [castkaUctenky('abc'), castkaUctenky(-5), castkaUctenky(MAX_CASTKA_UCTENKY + 1)].every(v => v.ok === false && v.chyba.length > 10));
  ok('N52: strop sám projde', castkaUctenky(MAX_CASTKA_UCTENKY).ok === true);
  {
    const radek = (price: unknown) => cistePolozky([{ key: 'radek-0001-abcdef', name: 'Mléko', qty: 1, unit: 'l', price }]);
    ok('N52: řádek s cenou přes strop se odmítne, běžná cena projde', radek(1e12).ok === false && radek(24).ok === true);
  }

  // ---- N46: zdražení se měří proti vyšší ze dvou posledních cen ----
  {
    const c = (date: string, cena: number, receiptId: number): CenaNakupu => ({ date, cena, jednotka: 'kg', receiptId, supplier: 'Makro' });
    const akce = [c('2026-12-10', 20, 2), c('2026-12-01', 30, 1)];
    eq('N46: po jednorázové akci (30 → 20) je srovnávací cena 30, ne 20', srovnavaciCena(akce)?.cena, 30);
    eq('N46: dvakrát po sobě levněji (30 → 20 → 20) už se měří proti 20', srovnavaciCena([c('2026-12-15', 20, 3), ...akce])?.cena, 20);
    eq('N46: předvyplnění ceny dál bere poslední nákup', minulaCena(akce, '2026-12-20')?.cena, 20);
    eq('N46: jediný dřívější nákup je srovnávací sám; žádný = null', [srovnavaciCena([akce[0]])?.cena, srovnavaciCena([])], [20, null]);
    eq('N46: vlastní účtenka se mezi dřívější ceny nepočítá', drivejsiCeny(akce, '2026-12-10', 2).map(x => x.receiptId), [1]);
    const sklad: PolozkaSkladuNakup[] = [{ id: 1, name: 'Cukr', unit: 'kg', packageSize: null, contentUnit: null }];
    const n = (id: number, date: string, price: number): Nakup => ({ receiptId: id, date, supplier: 'Makro', itemId: 1, name: 'Cukr', qty: 1, unit: 'kg', price } as Nakup);
    eq('N46: Zdražilo po akci 30 → 20 → 30 nic nehlásí', coZdrazilo(sklad, [n(1, '2026-12-01', 30), n(2, '2026-12-10', 20), n(3, '2026-12-20', 30)], '2026-11-01').length, 0);
    eq('N46: skutečné zdražení 30 → 30 → 36 hlásí +20 %', coZdrazilo(sklad, [n(1, '2026-12-01', 30), n(2, '2026-12-10', 30), n(3, '2026-12-20', 36)], '2026-11-01').map(r => r.pct), [20]);
  }

  // ---- N38: cena za jednotku se počítá z balení platného v den nákupu ----
  {
    const lahev = { unit: 'ks', packageSize: 700, contentUnit: 'ml' };
    eq('N38: obsah jedné lahve je 700 ml; bez balení null', [obsahJednotky('ks', lahev), obsahJednotky('ks', { unit: 'ks', packageSize: null, contentUnit: null })], [700, null]);
    const dnes = { unit: 'ks', packageSize: 1000, contentUnit: 'ml' };
    const sObsahem = jednotkovaCena({ price: 350, qty: 1, unit: 'ks', obsah: 700 }, dnes);
    const bezObsahu = jednotkovaCena({ price: 350, qty: 1, unit: 'ks' }, dnes);
    ok('N38: lahev 700 ml za 350 Kč stojí po změně balení na 1000 ml 500 Kč za dnešní balení; bez uloženého obsahu by vyšlo 350',
      !!sObsahem && !!bezObsahu && Math.abs(sObsahem.cena - 500) < 1e-9 && Math.abs(bezObsahu.cena - 350) < 1e-9);
  }

  // ---- N40: přijatá objednávka, které se část nepřičetla, zůstává nahoře k doplnění ----
  {
    const raw = { orders: [
      { id: 1, status: 'ordered', createdAt: '2026-12-20T10:00:00Z', items: [] },
      { id: 2, status: 'received', createdAt: '2026-12-18T10:00:00Z', items: [], restockPending: ['Mléko'] },
      { id: 3, status: 'received', createdAt: '2026-12-19T10:00:00Z', items: [] },
    ] };
    const c = cekajiciObjednavky(raw);
    eq('N40: nedoplněná přijatá objednávka je mezi čekajícími první, úplně přijatá tam není', c.map(o => o.id), [2, 1]);
    eq('N40: nese názvy položek k doplnění', c[0].nedoplneno, ['Mléko']);
    const routa = cti('app/api/orders/route.ts');
    ok('N40: routa si nedoplněné položky pamatuje a doplnění je bere atomicky', /restock_pending/.test(routa) && /'restock'/.test(routa) && /FOR UPDATE/.test(routa));
    ok('N40: sloupec restock_pending je v /api/init', /ADD COLUMN IF NOT EXISTS restock_pending JSONB/.test(cti('app/api/init/route.ts')));
  }

  // ---- N39, N45: účtenka se mění pod zámkem a schéma si routa zajistí sama ----
  {
    const routa = cti('app/api/receipts/route.ts');
    const db = cti('lib/uctenkyPolozkyDb.ts');
    ok('N39: POST, PATCH i DELETE účtenky běží pod zámkem a vždy ho uvolní', (routa.match(/zamkniUctenku\(/g) ?? []).length >= 3 && /finally/.test(routa) && /odemkniUctenku\(/.test(routa));
    ok('N39: zámek je nájem s vypršením (pád procesu účtenku nezamkne navždy)', /lock_until/.test(db) && /lock_token/.test(db));
    ok('N39: po uložení položek se ověří, že účtenka ještě existuje', /status: 409/.test(db));
    ok('N45: routa si sloupce a tabulku položek zajistí před prací', /zajistiUctenky\(\)/.test(routa) && /CREATE TABLE IF NOT EXISTS receipt_items/.test(cti('lib/uctenkySchema.ts')));
    const init = cti('app/api/init/route.ts');
    ok('N39/N38/N36: nové sloupce jsou i v /api/init', ['lock_token', 'lock_until', 'cost_set', 'cost_prev', 'content_per_unit'].every(s => init.includes(s)));
    ok('N36: nákupní cena se při odebrání řádku vrací (vratCenu) a pamatuje si předchozí', /vratCenu\(/.test(db) && /cost_prev/.test(db));
  }

  // ---- Rozhodnutí koordinátora: mzdy ve Financích jednou funkcí s Docházkou, mazání měsíce jen od zítřka ----
  {
    const fin = cti('app/api/finance/route.ts');
    ok('Mzdy: /api/finance i přehled organizace počítají sdílenou funkcí včetně příplatků', /mzdyPodnikuZaObdobi\(/.test(fin) && !/wagesTotal\(/.test(fin)
      && /mzdyPodnikuZaObdobi\(/.test(cti('app/api/organization/overview/route.ts')));
    const mzdy = cti('lib/mzdyObdobiDb.ts');
    ok('Mzdy: sdílená funkce staví na mzdyZaObdobi z Docházky a bere pravidla příplatků podniku', /mzdyZaObdobi\(/.test(mzdy) && /priplatk/i.test(mzdy));
    const rozvrh = cti('app/api/schedule/route.ts');
    ok('Vymazat měsíc: server maže jen od prvního dne generování (zítřek), ne minulost a dnešek', /prvniDenGenerovani\(month, pragueToday\(\)\)/.test(rozvrh) && /date >= \$\{od\}/.test(rozvrh));
    eq('Vymazat měsíc: hranice 24. 12. je 25. 12.; příští měsíc celý; minulý měsíc nic', [
      prvniDenGenerovani('2026-12', '2026-12-24'), prvniDenGenerovani('2027-01', '2026-12-24'), prvniDenGenerovani('2026-11', '2026-12-24') > '2026-11-30',
    ], ['2026-12-25', '2027-01-01', true]);
    const ui = cti('components/scheduling/ScheduleBuilder.tsx');
    ok('Vymazat měsíc: nabídka i potvrzení říkají „od zítřka“ a co zůstane', /Vymazat směny od zítřka…/.test(ui) && /do dneška zůstane/.test(ui));
  }

  // ---- Ovládání ----
  ok('N35: okno nepřebírá fokus poli s autoFocus', /panel\.contains\(aktivni\)\) return/.test(cti('lib/useModal.ts')));
  {
    const pol = cti('components/employer/uctenka/PolozkyUctenky.tsx');
    ok('N36: množství se po fokusu označí celé, ručně psaná cena ne', /oznacVse/.test(pol) && /cenaRucne/.test(pol));
    ok('N37: neplatný řádek se po Uložit dosune do obrazu a dostane fokus', /export function naPrvniChybu/.test(pol)
      && /naPrvniChybu\(\)/.test(cti('components/employer/ReceiptsPanel.tsx')) && /naPrvniChybu\(\)/.test(cti('components/employer/uctenka/DetailUctenky.tsx')));
    ok('N44: přepínač kategorie účtenky není zmenšený', !/Segmented size="sm"[^>]*Kategorie účtenky/.test(cti('components/employer/ReceiptsPanel.tsx') + cti('components/employer/uctenka/DetailUctenky.tsx')));
  }
  ok('N43: tlačítka lišty výběru mají na telefonu 44 px a mazání je oddělené', /max-sm:min-h-11/.test(cti('components/ui/BulkBar.tsx')) && /w-px/.test(cti('components/ui/BulkBar.tsx')));
  ok('N44: „···“ v řádku má cíl 44 px', /tap-target tap-target-vpravo \$\{open/.test(cti('components/ui/Menu.tsx')));
  ok('N47: účtenka bez dodavatele se v knize jmenuje přeloženě', /nazevRadku\(/.test(cti('components/employer/FinanceView.tsx')));

  // ---- N59: přednastavená role v jazyce rozhraní, vlastní role beze změny ----
  {
    const t = (k: string) => `[${k}]`;
    eq('N59: přednastavená role se přeloží, vlastní role a neznámý název ne', [
      nazevRoleVJazyce(t, 'Kuchař', { klic: 'kuchar', id: null }), nazevRoleVJazyce(t, 'Kuchař', { klic: null, id: 7 }),
      nazevRoleVJazyce(t, 'Barista / Obsluha', { klic: 'obsluha' }), nazevRoleVJazyce(t, 'Noční hlídač', { klic: 'x' }),
    ], ['[Kuchař]', 'Kuchař', '[Barista / Obsluha]', 'Noční hlídač']);
  }

  // ---- Zbytky z kola 2 ----
  {
    const inv = cti('components/employer/Inventory.tsx');
    ok('Sklad: v souboru nezbylo žádné pole type="number"', !/<input[^>]*type="number"/.test(inv));
    ok('Sklad: „Nakoupit (n)“ počítá jen to, co ještě není objednané', /zbyvaKoupit = kObjednani\(toBuy, objednanePolozky\(/.test(inv));
    ok('N27: počet nových hlášení se skloňuje', /one \{# nové\} few \{# nová\} other \{# nových\}/.test(inv));
    const pod = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const obj = objednanePolozky([{ id: 9, status: 'ordered', items: [{ itemId: 2, qty: 1 }] }, { id: 8, status: 'received', items: [{ itemId: 3, qty: 1 }] }]);
    eq('Sklad: ze tří položek pod limitem je jedna objednaná, na tlačítku budou dvě', kObjednani(pod, obj).length, 2);
    ok('N22: seznam uzávěrek má na telefonu krátkou nápovědu hledání', /telefon \? t\('Hledat…'\)/.test(cti('components/employer/ClosingsOverview.tsx')));
  }

  // ---- Ukázka ----
  {
    const sklad = cti('lib/demo/routy/sklad.ts');
    ok('D10: inventura v ukázce jde zahájit, počítat i dokončit', /INVENTURY\.push/.test(sklad) && /b\.complete !== true/.test(sklad) && !/open: null, history: \[\] \}\);/.test(sklad));
    const rozvrh = cti('lib/demo/routy/rozvrh.ts');
    ok('D11: burza v ukázce nabídku uloží, převezme i schválí', /s\.nabidky\.push/.test(rozvrh) && /'claim'/.test(rozvrh) && /sm\.employeeId = n\.claimedBy/.test(rozvrh));
    ok('D12: Rozvrh v ukázce má widgety žádostí o volno a výměn', /rozvrh\.zadosti_volno/.test(cti('lib/demo/data/rozlozeni.ts')) && /rozvrh\.vymeny/.test(cti('lib/demo/data/rozlozeni.ts')));
    ok('D9: X report v ukázce vratku neodečítá podruhé', /total: d\.total,/.test(cti('lib/demo/routy/terminal.ts')));
    ok('D7: výroba z receptury má v ukázce seznam k výrobě i „Vyrobeno“', /\/api\/production/.test(cti('lib/demo/routy/doplnky.ts')) && /produce\$/.test(cti('lib/demo/routy/doplnky.ts')));
  }
}
