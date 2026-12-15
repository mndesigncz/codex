// Terminál na tabletu: lokální provedení operací, fronta, katalog, stoly, hotovost a QR bez serveru (lib/terminalKlient).
import type { Testy } from './_testy.ts';
import {
  aplikuj, aplikujVsechny, novaOperace, telaOperace, rozdelNaDavky, zpracujDavku, zaradDoFronty, novyPrazdnyUcet, prepocti,
  najdiSlucitelnyRadek, slozPolozku, chybiVeVyberu, cenaVyberu, potrebujeVyber, dlazdice, sekceKProdeji, stavyStolu, uctyBezStolu,
  rychleCastky, klavesnice, castkaZTextu, zakladZeSpayd, spaydProUcet, variabilniSymbol, minutOd, trvani, novyUuid, vyberKPresunu,
  aktivniPolozky, pocetKusu, nazevUctu, eetZnacka, chodyUctu, kOdeslani, uidDilu, sha1Hex, type TEet, type TKatalog, type TStul, type UctyPodleUid, type TPolozkaMenu,
} from '../../lib/terminalKlient.ts';
import { sestavSpayd } from '../../lib/spayd.ts';

const polozka = (id: number, name: string, price: number, extra: Partial<TPolozkaMenu> = {}): TPolozkaMenu => ({
  id, name, price, priceFrom: false, description: null, soldOut: false, onTerminal: true, onMenu: true, color: null, vatRate: null,
  productId: `m:${id}`, variants: [], modifierGroups: [], ...extra,
});
const DOPLNKY = { id: 1, name: 'Doplňky', min: 0, max: 2, modifiers: [{ id: 1, name: 'Med', price: 15 }, { id: 2, name: 'Mléko', price: 10 }] };
const POVINNA = { id: 2, name: 'Mléko', min: 1, max: 1, modifiers: [{ id: 3, name: 'Ovesné', price: 10 }, { id: 4, name: 'Kravské', price: 0 }] };
const KAT: TKatalog = {
  boardId: 1, boardName: 'Menu', currency: 'CZK',
  sections: [
    { id: 1, title: 'Čaje', position: 1, items: [
      polozka(101, 'Zelený čaj', 85, { priceFrom: true, variants: [{ id: 1, name: 'Malá', price: 85 }, { id: 2, name: 'Velká', price: 150 }], modifierGroups: [DOPLNKY] }),
      polozka(104, 'Bylinný čaj', 70),
    ] },
    { id: 2, title: 'Káva', position: 0, items: [polozka(201, 'Espresso', 55), polozka(202, 'Latte', 80, { modifierGroups: [POVINNA] }), polozka(203, 'Flat white', 80, { soldOut: true }), polozka(204, 'Skryté', 1, { onTerminal: false })] },
    { id: 3, title: 'Prázdná', position: 2, items: [] },
  ],
};
const STOLY: TStul[] = [
  { id: 1, name: 'Stůl 1', seats: 2, mapX: 10, mapY: 10, mapW: null, mapH: null, shape: null, rot: null, bills: 0, total: 0, since: null },
  { id: 2, name: 'Stůl 2', seats: 4, mapX: null, mapY: null, mapW: null, mapH: null, shape: null, rot: null, bills: 0, total: 0, since: null },
];
const K = { katalog: KAT, stoly: STOLY };
const TS = '2026-12-14T12:00:00.000Z';
const op = (type: any, telo: Record<string, any>) => novaOperace(type, telo, 7, TS);

export default function ({ eq, ok }: Testy) {
  // --- UUID a katalog ---
  ok('uuid: tvar v4', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(novyUuid()));
  eq('katalog: prázdná sekce není k prodeji, řadí se podle pozice', sekceKProdeji(KAT).map(s => s.title), ['Káva', 'Čaje']);
  eq('katalog: skryté z Terminálu se nekreslí', dlazdice(KAT, 2, '').flatMap(g => g.polozky.map(p => p.name)), ['Espresso', 'Latte', 'Flat white']);
  eq('katalog: hledání jde přes všechny sekce a bez diakritiky', dlazdice(KAT, 2, 'cAj').flatMap(g => g.polozky.map(p => p.name)), ['Zelený čaj', 'Bylinný čaj']);
  eq('katalog: hledání bez shody je prázdné', dlazdice(KAT, null, 'zzz'), []);
  ok('výběr: položka s velikostmi chce okno', potrebujeVyber(KAT.sections[0].items[0]));
  ok('výběr: povinný příplatek chce okno', potrebujeVyber(KAT.sections[1].items[1]));
  ok('výběr: volitelný příplatek okno nechce', !potrebujeVyber(polozka(9, 'X', 1, { modifierGroups: [DOPLNKY] })));
  eq('výběr: chybí velikost', chybiVeVyberu(KAT.sections[0].items[0], null, []), 'Vyber velikost.');
  eq('výběr: chybí povinný příplatek', chybiVeVyberu(KAT.sections[1].items[1], null, []), 'Vyber povinný příplatek.');
  eq('výběr: moc příplatků ve skupině', chybiVeVyberu(KAT.sections[1].items[1], null, [3, 4]), 'Příplatků je moc.');
  eq('výběr: volitelné příplatky v mezích', chybiVeVyberu(KAT.sections[0].items[0], 1, [1, 2]), null);
  eq('výběr: cena = velikost + příplatky', cenaVyberu(KAT.sections[0].items[0], 2, [1, 2]), 175);
  eq('složení: název s velikostí a cena velikosti', (({ name, unitPrice }) => [name, unitPrice])(slozPolozku(KAT.sections[0].items[0], { uid: 'u', variantId: 2 })!), ['Zelený čaj – Velká', 150]);
  eq('složení: bez povinného výběru nic nevznikne', slozPolozku(KAT.sections[1].items[1], { uid: 'u' }), null);

  // --- Otevření účtu a položky ---
  const B = 'b0000000-0000-4000-8000-000000000001';
  let u: UctyPodleUid = {};
  u = aplikuj(u, op('bill.open', { uid: B, tableId: 1 }), K);
  eq('otevření: účet u stolu se jménem stolu', [u[B].tableId, u[B].tableName, u[B].status, u[B].cekaNaOdeslani], [1, 'Stůl 1', 'open', true]);
  eq('otevření: stejné uid podruhé nic nezdvojí', Object.keys(aplikuj(u, op('bill.open', { uid: B }), K)).length, 1);
  const I1 = 'a0000000-0000-4000-8000-000000000001';
  u = aplikuj(u, op('item.add', { uid: I1, billUid: B, menuItemId: 201 }), K);
  u = aplikuj(u, op('item.add', { uid: 'a0000000-0000-4000-8000-000000000002', billUid: B, menuItemId: 101, variantId: 2, modifierIds: [1] }), K);
  eq('položky: součet (55 + 150 + příplatek 15)', u[B].summary.total, 220);
  eq('položky: počet aktivních řádků', aktivniPolozky(u[B]).length, 2);
  eq('položky: stejné uid se nepřidá dvakrát', Object.keys(aplikuj(u, op('item.add', { uid: I1, billUid: B, menuItemId: 201 }), K)[B].items).length, 2);
  eq('položky: chybějící velikost se lokálně nepřidá', aktivniPolozky(aplikuj(u, op('item.add', { uid: 'a0000000-0000-4000-8000-000000000009', billUid: B, menuItemId: 101 }), K)[B]).length, 2);
  eq('položky: neznámý účet nic nezmění', aplikuj(u, op('item.add', { uid: 'x', billUid: 'neni', menuItemId: 201 }), K), u);
  eq('slučování: stejná dlaždice najde řádek', najdiSlucitelnyRadek(u[B], KAT.sections[1].items[0], null, [])?.uid, I1);
  eq('slučování: jiná velikost ne', najdiSlucitelnyRadek(u[B], KAT.sections[0].items[0], 1, []), null);
  u = aplikuj(u, op('item.update', { billUid: B, itemUid: I1, qty: 3 }), K);
  eq('množství: 3 × 55 + 165', u[B].summary.total, 330);
  eq('množství: počet kusů', pocetKusu(u[B]), 4);
  u = aplikuj(u, op('item.update', { billUid: B, itemUid: I1, discountPct: 10 }), K);
  eq('sleva na položku: 10 % z 165', u[B].items.find(i => i.uid === I1)!.lineTotal, 148.5);
  u = aplikuj(u, op('item.update', { billUid: B, itemUid: I1, note: ' bez cukru ' }), K);
  eq('poznámka: ořezaná', u[B].items.find(i => i.uid === I1)!.note, 'bez cukru');
  u = aplikuj(u, op('item.update', { billUid: B, itemUid: I1, void: true, reason: 'Překlep' }), K);
  eq('storno: řádek mimo součet, důvod uložen', [u[B].summary.total, u[B].items.find(i => i.uid === I1)!.voidReason, aktivniPolozky(u[B]).length], [165, 'Překlep', 1]);
  u = aplikuj(u, op('bill.update', { billUid: B, discountAmount: 65 }), K);
  eq('sleva účtu: částka', [u[B].summary.sleva, u[B].summary.total], [65, 100]);
  u = aplikuj(u, op('bill.update', { billUid: B, name: '  Pavel  ' }), K);
  eq('přejmenování: ořezané', nazevUctu(u[B], 'Rychlý účet'), 'Pavel');
  u = aplikuj(u, op('bill.update', { billUid: B, tableId: 2 }), K);
  eq('přesun účtu na jiný stůl', [u[B].tableId, u[B].tableName], [2, 'Stůl 2']);
  eq('název: bez jména a stolu je výchozí', nazevUctu(novyPrazdnyUcet('x'), 'Rychlý účet'), 'Rychlý účet');

  // --- Přesun a rozdělení ---
  let v: UctyPodleUid = {};
  v = aplikujVsechny(v, [
    op('bill.open', { uid: B, tableId: 1 }),
    op('item.add', { uid: 'a0000000-0000-4000-8000-00000000000a', billUid: B, menuItemId: 201, qty: 3 }),
    op('item.add', { uid: 'a0000000-0000-4000-8000-00000000000b', billUid: B, menuItemId: 104 }),
  ], K);
  const NOVY = 'c0000000-0000-4000-8000-000000000001';
  const rozdel = aplikuj(v, op('bill.split', { billUid: B, items: [{ uid: 'a0000000-0000-4000-8000-00000000000a', qty: 1 }, { uid: 'a0000000-0000-4000-8000-00000000000b' }], newBillUid: NOVY }), K);
  eq('rozdělení: nový účet u téhož stolu', [rozdel[NOVY].tableId, rozdel[NOVY].summary.total, rozdel[B].summary.total], [1, 125, 110]);
  const presun = aplikuj(v, op('bill.move', { billUid: B, items: [{ uid: 'a0000000-0000-4000-8000-00000000000a' }, { uid: 'a0000000-0000-4000-8000-00000000000b' }], toTableId: 2, newBillUid: NOVY }), K);
  eq('přesun všeho: zdrojový účet zaniká, cíl má vše', [Object.keys(presun).includes(B), presun[NOVY].tableId, presun[NOVY].summary.total], [false, 2, 235]);
  const doStavajiciho = aplikuj(presun, op('bill.move', { billUid: NOVY, items: [{ uid: 'a0000000-0000-4000-8000-00000000000b' }], toTableId: 1, newBillUid: B }), K);
  eq('přesun na stůl s otevřeným účtem a bez něj', Object.values(doStavajiciho).map(b => b.tableId).sort(), [1, 2]);
  eq('přesun: nic nevybráno se nestane', aplikuj(v, op('bill.move', { billUid: B, items: [], newBillUid: NOVY }), K), v);
  eq('přesun: nadměrné množství se odmítne', vyberKPresunu(v[B], [{ uid: 'a0000000-0000-4000-8000-00000000000a', qty: 9 }]).ok, false);
  eq('přesun: položka dvakrát se odmítne', vyberKPresunu(v[B], [{ uid: 'a0000000-0000-4000-8000-00000000000a' }, { uid: 'a0000000-0000-4000-8000-00000000000a' }]).ok, false);

  // --- Zaplacení ---
  const zaplaceno = aplikuj(v, op('bill.pay', { billUid: B, method: 'cash', tendered: 500, hotovoLokalne: { hotove: 235, qr: 0, zaokrouhleni: 0, uctovano: 235, spropitne: 0, zmena: 265 } }), K);
  eq('zaplacení: účet je zaplacený, vrácení 265', [zaplaceno[B].status, zaplaceno[B].change, zaplaceno[B].total], ['paid', 265, 235]);
  eq('zaplacení: zaplacený účet není mezi otevřenými', stavyStolu(STOLY, zaplaceno)[0].ucty.length, 0);
  eq('zaplacený účet už nejde měnit', aplikuj(zaplaceno, op('item.update', { billUid: B, itemUid: 'a0000000-0000-4000-8000-00000000000a', qty: 9 }), K), zaplaceno);

  // --- Stoly ---
  const stav = stavyStolu(STOLY, v);
  eq('stůl: účet, součet a od kdy', [stav[0].ucty.length, stav[0].total, stav[0].od], [1, 235, TS]);
  eq('stůl: volný stůl nemá účty', [stav[1].ucty.length, stav[1].total], [0, 0]);
  const host = aplikuj(v, op('item.add', { uid: 'a0000000-0000-4000-8000-00000000000c', billUid: B, menuItemId: 201 }), K);
  host[B] = { ...host[B], items: host[B].items.map((i, ix) => (ix === 0 ? { ...i, source: 'guest' } : i)) };
  eq('stůl: objednávka hosta se počítá', stavyStolu(STOLY, host)[0].hosteObjednali, 1);
  eq('rychlý účet: bez stolu', uctyBezStolu(aplikuj({}, op('bill.open', { uid: B, name: 'Pavel' }), K)).map(b => b.name), ['Pavel']);
  eq('minuty od otevření', minutOd('2026-12-14T11:08:00Z', Date.parse(TS)), 52);
  eq('minuty: nečitelné datum je nula', minutOd('x', Date.parse(TS)), 0);
  eq('trvání: 125 min', trvani(125), { h: 2, m: 5 });

  // --- Fronta ---
  const o1 = op('item.update', { billUid: B, itemUid: I1, qty: 2 });
  const o2 = op('item.update', { billUid: B, itemUid: I1, qty: 3 });
  eq('fronta: opakované klepnutí na stejný řádek se slije', zaradDoFronty([o1], o2).map(o => o.qty), [3]);
  eq('fronta: odeslanou operaci nepřepisuje', zaradDoFronty([o1], o2, new Set([o1.opId])).map(o => o.qty), [2, 3]);
  eq('fronta: jiný řádek se neslévá', zaradDoFronty([o1], op('item.update', { billUid: B, itemUid: 'jiny', qty: 3 })).length, 2);
  eq('fronta: jiný jednající se neslévá', zaradDoFronty([o1], novaOperace('item.update', { billUid: B, itemUid: I1, qty: 3 }, 8, TS)).length, 2);
  eq('fronta: poznámka se neslévá s množstvím', zaradDoFronty([o1], op('item.update', { billUid: B, itemUid: I1, qty: 3, note: 'x' })).length, 2);
  eq('tělo operace pro server nenese vnitřní pole', Object.keys(telaOperace(o1)).sort(), ['billUid', 'itemUid', 'qty', 'type']);
  const a = novaOperace('item.add', { uid: '1', billUid: B }, 1, TS), b = novaOperace('item.add', { uid: '2', billUid: B }, 1, TS), c = novaOperace('item.add', { uid: '3', billUid: B }, 2, TS);
  eq('dávky: souvislé úseky podle jednajícího', rozdelNaDavky([a, b, c, a]).map(d => [d.by, d.ops.length]), [[1, 2], [2, 1], [1, 1]]);
  eq('dávky: strop na počet operací', rozdelNaDavky([a, b, a], 2).map(d => d.ops.length), [2, 1]);
  const z = zpracujDavku([a, b, c, o1], [{ index: 0, ok: true }, { index: 1, ok: false, status: 409, error: 'Položka je vyprodaná.' }, { index: 2, ok: false, status: 500 }]);
  eq('výsledky: hotové', z.hotove, [a.opId]);
  eq('výsledky: 4xx je definitivní odmítnutí', z.odmitnute.map(x => [x.op.opId, x.error]), [[b.opId, 'Položka je vyprodaná.']]);
  eq('výsledky: 5xx a chybějící výsledek se zkusí znovu', z.znovu, [c.opId, o1.opId]);
  eq('výsledky: bez odpovědi se zkusí znovu vše', zpracujDavku([a, b], null).znovu.length, 2);

  // --- Hotovost ---
  eq('bankovky: přesně + nejbližší nad částkou', rychleCastky(235), [235, 500, 1000, 2000, 5000]);
  eq('bankovky: pod stovkou', rychleCastky(45), [45, 100, 200, 500, 1000]);
  eq('bankovky: přesná stovka nabídne stovku jen jednou', rychleCastky(100), [100, 200, 500, 1000, 2000]);
  eq('bankovky: nad pět tisíc po tisících', rychleCastky(5200), [5200, 6000, 7000]);
  eq('klávesnice: číslice', ['1', '2', '5'].reduce(klavesnice, ''), '125');
  eq('klávesnice: čárka a dvě desetinná místa', ['1', ',', '5', '0', '9'].reduce(klavesnice, ''), '1,50');
  eq('klávesnice: začínající čárka je 0,', klavesnice('', ','), '0,');
  eq('klávesnice: druhá čárka nic', klavesnice('1,', ','), '1,');
  eq('klávesnice: úvodní nuly', ['0', '0', '7'].reduce(klavesnice, ''), '7');
  eq('klávesnice: smazání a vymazání', [klavesnice('125', '<'), klavesnice('125', 'C')], ['12', '']);
  eq('klávesnice: strop sedm číslic', '12345678'.split('').reduce(klavesnice, ''), '1234567');
  eq('částka z textu', [castkaZTextu('1,50'), castkaZTextu('')], [1.5, null]);

  // --- QR Platba bez serveru ---
  const IBAN = 'CZ6508000000192000145399';
  const server = sestavSpayd({ iban: IBAN, castka: 235, vs: 12, zprava: 'UCET 12', prijemce: 'Kavárna U Lípy' });
  const zaklad = zakladZeSpayd(server)!;
  eq('SPAYD: příjemce ze serverového řetězce', [zaklad.iban, zaklad.prijemce, zaklad.mena], [IBAN, 'KAVARNA U LIPY', 'CZK']);
  eq('SPAYD: offline řetězec je stejný jako ze serveru', spaydProUcet(zaklad, 235, { id: 12, uid: B }), server);
  ok('SPAYD: offline účet nese dočasný VS (9 číslic)', /^\d{9}$/.test(variabilniSymbol({ id: null, uid: B })));
  ok('SPAYD: offline řetězec jde sestavit', spaydProUcet(zaklad, 99.5, { id: null, uid: B }).startsWith('SPD*1.0*ACC:' + IBAN));
  eq('SPAYD: cizí text není SPAYD', zakladZeSpayd('https://example.com'), null);
  eq('prepočet: prázdný účet', prepocti(novyPrazdnyUcet('x')).summary.total, 0);

  // EET 2.0: značka v hlavičce jen při poplachu nebo tržbě starší než hodina; při vypnutém EET nic.
  const eet = (e: Partial<TEet>): TEet => ({ aktivni: true, pending: 0, oldestHours: null, alarm: 'ok', hoursLeft: null, lastError: null, failing: 0, certificate: 'ok', environment: 'production', ...e });
  eq('EET: vypnuté = žádná značka', eetZnacka(null), null);
  eq('EET: zapnuté, ale nedokončené = žádná značka ani při poplachu', eetZnacka(eet({ aktivni: false, pending: 3, oldestHours: 50, alarm: 'poplach' })), null);
  eq('EET: prázdná fronta = žádná značka', eetZnacka(eet({})), null);
  eq('EET: čekání do hodiny = žádná značka', eetZnacka(eet({ pending: 2, oldestHours: 0.5 })), null);
  eq('EET: čeká déle než hodinu = upozornění', eetZnacka(eet({ pending: 2, oldestHours: 1.5 })), { tone: 'wait', pending: 2 });
  eq('EET: poplach fronty = červená', eetZnacka(eet({ pending: 1, oldestHours: 41, alarm: 'poplach' })), { tone: 'bad', pending: 1 });

  // Kolo 2: volná položka, odebrání bez důvodu, schválení vedoucím v odpovědi dávky.
  {
    const uid = '00000000-0000-4000-8000-0000000000f1';
    let u: UctyPodleUid = aplikuj({}, op('bill.open', { uid }), K);
    u = aplikuj(u, op('item.add', { uid: '00000000-0000-4000-8000-0000000000f2', billUid: uid, custom: { name: ' Cola   0,33 ', price: 49 }, qty: 2 }), K);
    eq('volná položka: řádek bez dlaždice, product x:volna, 2 × 49 Kč', [aktivniPolozky(u[uid])[0]?.name, aktivniPolozky(u[uid])[0]?.productId, aktivniPolozky(u[uid])[0]?.menuItemId, u[uid].summary.total], ['Cola   0,33', 'x:volna', null, 98]);
    const znovu = aplikuj(u, op('item.add', { uid: '00000000-0000-4000-8000-0000000000f2', billUid: uid, custom: { name: 'Cola', price: 49 } }), K);
    eq('volná položka: stejné uid se nepřidá podruhé (opakování po výpadku)', aktivniPolozky(znovu[uid]).length, 1);
    const bez = aplikuj(u, op('item.update', { billUid: uid, itemUid: '00000000-0000-4000-8000-0000000000f2', void: true }), K);
    eq('odebrání nezaplacené položky: bez důvodu, účet je prázdný', [aktivniPolozky(bez[uid]).length, bez[uid].summary.total], [0, 0]);
    const poslane = [op('item.update', { billUid: uid, itemUid: 'a', discountPct: 100 })];
    const z = zpracujDavku(poslane, [{ index: 0, ok: false, status: 403, error: 'Tohle smí jen vedoucí.', code: 'needs_approval', akce: 'sleva' }]);
    eq('schválení: odmítnutí needs_approval nese akci a kód, fronta ho nezahodí potichu', [z.odmitnute.length, z.odmitnute[0]?.code, z.odmitnute[0]?.akce, z.znovu.length], [1, 'needs_approval', 'sleva', 0]);
    eq('schválení: token jde s operací jako pole `schvaleni`', telaOperace({ ...poslane[0], schvaleni: 'tok' }).schvaleni, 'tok');
  }

  // Kolo 3 (tablet): chody, odeslání, rozdělení položky na díly, uid dílu jako na serveru.
  {
    const uid = '00000000-0000-4000-8000-0000000000e1';
    const Kt = { ...K, teamId: 7 };
    let u: UctyPodleUid = aplikuj({}, op('bill.open', { uid, guests: 3 }), Kt);
    u = aplikuj(u, op('item.add', { uid: '00000000-0000-4000-8000-0000000000e2', billUid: uid, menuItemId: 104 }), Kt);
    u = aplikuj(u, op('item.add', { uid: '00000000-0000-4000-8000-0000000000e3', billUid: uid, menuItemId: 201, course: '2' }), Kt);
    eq('chody: položka bez chodu je v 1., druhá ve 2.', chodyUctu(u[uid]).map(c => [c.chod, c.polozky.length, c.kOdeslani]), [['1', 1, 1], ['2', 1, 1]]);
    eq('hosté: bill.open nese počet hostů', u[uid].guests, 3);
    const poslano = aplikuj(u, op('bill.send', { billUid: uid }), Kt);
    eq('odeslání bez chodu pošle 1. chod, 2. čeká', chodyUctu(poslano[uid]).map(c => c.odeslano), [true, false]);
    eq('odeslání: k odeslání zbývá 1', kOdeslani(poslano[uid]), 1);
    const dily = aplikuj(u, op('item.divide', { uid: '00000000-0000-4000-8000-0000000000e4', billUid: uid, itemUid: '00000000-0000-4000-8000-0000000000e2', parts: 3 }), Kt);
    const radky = aktivniPolozky(dily[uid]).filter(i => i.menuItemId === 104);
    eq('rozdělení 70 Kč na 3: haléře, zbytek na prvním dílu', radky.map(r => r.lineTotal), [23.34, 23.33, 23.33]);
    eq('rozdělení: součet účtu se nemění', dily[uid].summary.total, u[uid].summary.total);
    eq('rozdělení: uid dílu jako na serveru (SHA-1, tvar UUID v5)', radky[1].uid, uidDilu(7, '00000000-0000-4000-8000-0000000000e4', '00000000-0000-4000-8000-0000000000e2', 1));
    ok('rozdělení: uid dílu je UUID v5', /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/.test(radky[1].uid));
    eq('SHA-1 sedí s known-answer („abc“)', sha1Hex('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  }
}
