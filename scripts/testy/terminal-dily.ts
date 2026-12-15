// Terminál kolo 3 (F1): rozdělení položky na N dílů — množství 1/N, peníze v haléřích, zbytek na prvním dílu.
import type { Testy } from './_testy.ts';
import { spocitejPlatby, normalizujMetody, spropitneZPrijate, spocitejUhradu, vratit, rozdelRadekNaDily, radekHalere, radekCelkem, souhrnUctu, hrubaHalere, naHalere } from '../../lib/terminalUcet.ts';
import { slozReport } from '../../lib/terminalReport.ts';
import { rozpisMetod } from '../../lib/uzaverkaTerminal.ts';
import { normalizujStul, formaStolu, mapShapeZFormy, slouceneStoly } from '../../lib/terminalPlan.ts';
import { cistaObrazek, overChod, chodyKOdeslani, vychoziDruhStanice, ucinnaStanice, cenaOd, zkontrolujPriplatky } from '../../lib/terminalPravidla.ts';
import { uidDiluRadku } from '../../lib/terminalUidy.ts';

export default function ({ eq, ok }: Testy) {
  const r3 = rozdelRadekNaDily(1, 12000, 3);
  eq('díly: čaj za 120 Kč na 3 = 40 + 40 + 40', r3.ok && r3.dily.map(d => d.castkaH), [4000, 4000, 4000]);
  eq('díly: množství 1/3 se zbytkem na prvním dílu', r3.ok && r3.dily.map(d => d.qty), [0.334, 0.333, 0.333]);
  const r4 = rozdelRadekNaDily(1, 10000, 3);
  eq('díly: 100 Kč na 3 = 33,34 + 33,33 + 33,33 (zbytek na prvním)', r4.ok && r4.dily.map(d => d.castkaH), [3334, 3333, 3333]);
  const r5 = rozdelRadekNaDily(2, 17000, 4);
  ok('díly: součet peněz a množství je přesně původní', r5.ok && r5.dily.reduce((a, d) => a + d.castkaH, 0) === 17000 && Math.abs(r5.dily.reduce((a, d) => a + d.qty, 0) - 2) < 1e-9);
  eq('díly: 1 díl nejde', rozdelRadekNaDily(1, 1000, 1).ok, false);
  eq('díly: víc než 20 nejde', rozdelRadekNaDily(1, 100000, 21).ok, false);
  eq('díly: haléř se na 3 nerozdělí', rozdelRadekNaDily(1, 2, 3).ok, false);
  eq('díly: nulová částka nejde', rozdelRadekNaDily(1, 0, 2).ok, false);
  // Opakované dělení dílu drží součet.
  const druhe = r4.ok ? rozdelRadekNaDily(r4.dily[0].qty, r4.dily[0].castkaH, 2) : null;
  eq('díly: díl jde dělit dál (33,34 → 16,67 + 16,67)', druhe?.ok && druhe.dily.map(d => d.castkaH), [1667, 1667]);
  // Řádek s pevnou částkou ignoruje cena × množství.
  eq('řádek: pevná částka dílu', radekCelkem({ unitPrice: 100, qty: 0.334, lineAmount: 33.34 }), 33.34);
  eq('řádek: sleva se počítá z pevné částky', radekHalere({ unitPrice: 100, qty: 0.334, lineAmount: 33.34, discountPct: 10 }), 3001);
  eq('řádek: hrubá částka bez slevy', hrubaHalere({ unitPrice: 100, qty: 0.5, discountPct: 50 }), 5000);
  const dily = r4.ok ? r4.dily.map(d => ({ unitPrice: 100, qty: d.qty, lineAmount: d.castkaH / 100 })) : [];
  eq('souhrn: díly dají přesně původních 100 Kč', souhrnUctu({ radky: dily }).total, 100);
  eq('souhrn: bez pevné částky se nic nemění', souhrnUctu({ radky: [{ unitPrice: 85, qty: 2 }] }).total, 170);
  const u1 = uidDiluRadku(1, 'a', 'b', 1), u2 = uidDiluRadku(1, 'a', 'b', 2);
  ok('uid dílů: stabilní a různé podle pořadí i podniku', u1 === uidDiluRadku(1, 'a', 'b', 1) && u1 !== u2 && u1 !== uidDiluRadku(2, 'a', 'b', 1));
  eq('naHalere zůstává', naHalere(33.34), 3334);

  // Sleva na dělené položce: součet zaokrouhlených cen dílů = zaokrouhlená cena původního řádku.
  const soucetDilu = (qty: number, hrubaH: number, n: number, sleva: number) => {
    const r = rozdelRadekNaDily(qty, hrubaH, n, sleva);
    return r.ok ? r.dily.reduce((a, d) => a + radekHalere({ unitPrice: 0, qty: d.qty, lineAmount: d.castkaH / 100, discountPct: sleva }), 0) : -1;
  };
  eq('díly se slevou: 10 Kč, 10 % na 3 = 9,00 (ne 9,01)', soucetDilu(1, 1000, 3, 10), 900);
  let sleviOk = true;
  for (const sl of [5, 10, 15, 33, 50, 99]) for (const h of [101, 999, 1000, 1999, 12345]) for (const n of [2, 3, 4, 7]) {
    if (soucetDilu(1, h, n, sl) !== radekHalere({ unitPrice: h / 100, qty: 1, discountPct: sl })) sleviOk = false;
  }
  ok('díly se slevou: součet dílů sedí s původním řádkem na mřížce kombinací', sleviOk);
  eq('díly bez slevy se nemění', rozdelRadekNaDily(1, 10000, 3, 0).ok && (rozdelRadekNaDily(1, 10000, 3, 0) as any).dily.map((d: any) => d.castkaH), [3334, 3333, 3333]);

  // F2: cena „od“ včetně povinných výběrů, povinná volba min 1 / max 1.
  eq('od: bez variant a výběrů je to základní cena', cenaOd(85, [], []), 85);
  eq('od: nejlevnější varianta', cenaOd(150, [{ price: 110 }, { price: 140 }], []), 110);
  const mleko = { min: 1, modifiers: [{ price: 10 }, { price: 0 }, { price: 10 }] };
  eq('od: povinná volba přičte nejlevnější možnost', cenaOd(110, [{ price: 110 }], [mleko]), 110);
  eq('od: povinná volba s příplatkem u všech možností', cenaOd(95, [], [{ min: 1, modifiers: [{ price: 10 }, { price: 35 }] }]), 105);
  eq('od: min 2 přičte dvě nejlevnější', cenaOd(50, [], [{ min: 2, modifiers: [{ price: 5 }, { price: 1 }, { price: 3 }] }]), 54);
  eq('od: nepovinná skupina cenu nemění', cenaOd(50, [], [{ min: 0, modifiers: [{ price: 15 }] }]), 50);
  eq('od: haléře bez plovoucí čárky', cenaOd(0.1, [], [{ min: 1, modifiers: [{ price: 0.2 }] }]), 0.3);
  const volba = [{ id: 1, min: 1, max: 1 }];
  eq('povinná volba: bez výběru chyba', zkontrolujPriplatky(volba, new Map(), false) != null, true);
  eq('povinná volba: jedna možnost projde', zkontrolujPriplatky(volba, new Map([[1, 1]]), false), null);
  eq('povinná volba: dvě možnosti jsou moc', zkontrolujPriplatky(volba, new Map([[1, 2]]), false) != null, true);
  eq('povinná volba: host ji nevybírá', zkontrolujPriplatky(volba, new Map(), true), null);

  // F3: dýško přepsáním částky.
  eq('dýško: přijato 200 za účet 187 = dýško 13', spropitneZPrijate(187, 200), { ok: true, tip: 13 });
  eq('dýško: přesně k úhradě = žádné dýško', spropitneZPrijate(187, 187), { ok: true, tip: 0 });
  eq('dýško: málo je chyba', spropitneZPrijate(187, 150).ok, false);
  eq('dýško: haléře bez plovoucí čárky', spropitneZPrijate(0.1, 0.3), { ok: true, tip: 0.2 });
  const u = spocitejUhradu({ total: 187.4, method: 'cash', rezim: 'nearest' });
  const tipHot = spropitneZPrijate(u.hotove, 200);
  eq('dýško hotově: částka po zaokrouhlení 187, přijato 200 → dýško 13, vrátit nic', [u.hotove, tipHot.ok && tipHot.tip], [187, 13]);
  const s = spocitejUhradu({ total: 187.4, method: 'cash', tip: tipHot.ok ? tipHot.tip : 0, rezim: 'nearest' });
  eq('dýško hotově: hotovost celkem = přijato, vrátit 0', [s.hotoveCelkem, vratit(200, s.hotoveCelkem).zmena], [200, 0]);
  const q = spocitejUhradu({ total: 187.4, method: 'qr', tip: 12.6, rezim: 'nearest' });
  eq('dýško QR: v QR je účet + dýško, účtovaná částka bez dýška', [q.qrCelkem, q.uctovano, q.spropitne], [200, 187.4, 12.6]);

  // F4: chody a stanice.
  eq('chod: prázdný = bez chodu', overChod(''), { ok: true, chod: null });
  eq('chod: číslo 2', overChod(2), { ok: true, chod: '2' });
  eq('chod: s sebou', overChod('s sebou'), { ok: true, chod: 'takeaway' });
  eq('chod: 4 není chod', overChod(4).ok, false);
  eq('odeslání: bez volby 1. chod a s sebou', chodyKOdeslani(undefined), { ok: true, chody: ['1', 'takeaway'] });
  eq('odeslání: čekající 2. chod', chodyKOdeslani(2), { ok: true, chody: ['2'] });
  eq('odeslání: all', chodyKOdeslani('all'), { ok: true, chody: ['1', '2', '3', 'takeaway'] });
  eq('odeslání: nesmysl', chodyKOdeslani('x').ok, false);
  eq('stanice: Jídlo → kuchyň', vychoziDruhStanice('Jídlo'), 'kitchen');
  eq('stanice: Hlavní chody (s diakritikou) → kuchyň', vychoziDruhStanice('Hlavní chody'), 'kitchen');
  eq('stanice: Dezerty → kuchyň', vychoziDruhStanice('Dezerty'), 'kitchen');
  eq('stanice: Čaje → bar', vychoziDruhStanice('Čaje'), 'bar');
  eq('stanice: Káva → bar', vychoziDruhStanice('Káva'), 'bar');
  eq('stanice: Nealko → bar', vychoziDruhStanice('Nealko'), 'bar');
  const st = [{ id: 1, kind: 'bar', active: true }, { id: 2, kind: 'kitchen', active: true }];
  eq('účinná stanice: nastavená vyhrává', ucinnaStanice({ title: 'Jídlo', stationId: 1 }, st), 1);
  eq('účinná stanice: výchozí podle názvu', ucinnaStanice({ title: 'Jídlo', stationId: null }, st), 2);
  eq('účinná stanice: vypnutá nastavená padá na výchozí', ucinnaStanice({ title: 'Čaje', stationId: 9 }, st), 1);
  eq('účinná stanice: bez kuchyně první aktivní', ucinnaStanice({ title: 'Jídlo', stationId: null }, [{ id: 5, kind: 'bar', active: true }]), 5);
  eq('účinná stanice: žádná aktivní', ucinnaStanice({ title: 'Jídlo', stationId: null }, [{ id: 5, kind: 'bar', active: false }]), null);

  // F5: plán stolů.
  eq('tvar: nový form vyhrává', formaStolu('square', 'circle', 4), 'square');
  eq('tvar: starý circle = kulatý', formaStolu(null, 'circle', 4), 'round');
  eq('tvar: starý rect = obdélník', formaStolu(null, 'rect', 2), 'rect');
  eq('tvar: bez údaje podle kapacity', [formaStolu(null, null, 2), formaStolu(null, null, 6)], ['round', 'rect']);
  eq('tvar: pro veřejný půdorys kulatý = circle, jinak rect', [mapShapeZFormy('round'), mapShapeZFormy('square'), mapShapeZFormy('rect')], ['circle', 'rect', 'rect']);
  const stul1 = normalizujStul({ name: '  Stůl   7 ', seats: 99, roomId: '3', form: 'square', x: 150, y: -5, w: 1, h: 99, rot: -90 });
  eq('stůl: jméno, kapacita a rozsahy se ořežou', stul1.ok && [stul1.stul.name, stul1.stul.seats, stul1.stul.roomId, stul1.stul.x, stul1.stul.y, stul1.stul.w, stul1.stul.h, stul1.stul.rot], ['Stůl 7', 40, 3, 98, 2, 4, 60, 270]);
  eq('stůl: nový bez jména nejde', normalizujStul({ seats: 2 }).ok, false);
  eq('stůl: existující bez jména projde', normalizujStul({ id: 4, seats: 2 }).ok, true);
  eq('stůl: nesmysl v souřadnicích je null', normalizujStul({ name: 'A', x: 'abc' }).ok && (normalizujStul({ name: 'A', x: 'abc' }) as any).stul.x, null);
  eq('spojení: duplicity a nesmysly pryč', slouceneStoly([3, '3', 5, 'x', -1, 7]), [3, 5, 7]);
  eq('spojení: není seznam', slouceneStoly('3'), null);

  // F6: obrázek položky.
  eq('obrázek: nahraný soubor aplikace', cistaObrazek('/api/upload/123'), '/api/upload/123');
  eq('obrázek: obrázek podniku pro hosty', cistaObrazek('/api/client/img/9'), '/api/client/img/9');
  eq('obrázek: https adresa', cistaObrazek('https://cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg');
  eq('obrázek: javascript: ani data: neprojde', [cistaObrazek('javascript:alert(1)'), cistaObrazek('data:image/png;base64,AAA')], [null, null]);
  eq('obrázek: http bez šifrování a cizí cesta ne', [cistaObrazek('http://x.cz/a.jpg'), cistaObrazek('/api/admin/x'), cistaObrazek('//evil.cz/a.png')], [null, null, null]);
  eq('obrázek: prázdné = bez obrázku', cistaObrazek(''), null);

  // F7: způsoby platby a kombinace.
  eq('metody: výchozí je hotově a QR zapnuté, ostatní vypnuté', normalizujMetody(null).map(m => [m.key, m.enabled]), [['cash', true], ['qr', true], ['voucher', false], ['transfer', false], ['other', false]]);
  eq('metody: hotově nejde vypnout', normalizujMetody([{ key: 'cash', enabled: false }])[0].enabled, true);
  eq('metody: vlastní název a pořadí', normalizujMetody([{ key: 'voucher', label: '  Ticket  Restaurant ', enabled: true }])[0], { key: 'voucher', label: 'Ticket Restaurant', enabled: true });
  eq('metody: neznámý klíč a duplicita pryč', normalizujMetody([{ key: 'bitcoin' }, { key: 'qr', label: 'A' }, { key: 'qr', label: 'B' }]).filter(m => m.key === 'qr').length, 1);
  const p1 = spocitejPlatby({ total: 187, payments: [{ method: 'cash', amount: 100 }, { method: 'voucher', amount: 87 }] });
  eq('platba: hotově + stravenky přesně', [p1.ok, p1.hotove, p1.casti, p1.spropitne, p1.uctovano, p1.zpusob], [true, 100, { voucher: 87 }, 0, 187, 'mixed']);
  const p2 = spocitejPlatby({ total: 187.4, payments: [{ method: 'cash', amount: 200 }] });
  eq('platba: hotově s dýškem přepsáním (zaokrouhleno na 187, dýško 13)', [p2.hotove, p2.zaokrouhleni, p2.spropitne, p2.hotoveCelkem, p2.zpusob], [187, -0.4, 13, 200, 'cash']);
  const p3 = spocitejPlatby({ total: 187, payments: [{ method: 'qr', amount: 200 }] });
  eq('platba: QR s dýškem, účet bez dýška', [p3.casti, p3.spropitne, p3.nehotove, p3.zpusob], [{ qr: 187 }, 13, 187, 'qr']);
  const p4 = spocitejPlatby({ total: 150, payments: [{ method: 'voucher', amount: 200 }] });
  eq('platba: stravenky nad účet = dýško', [p4.casti, p4.spropitne], [{ voucher: 150 }, 50]);
  const p5 = spocitejPlatby({ total: 187.4, payments: [{ method: 'qr', amount: 87.4 }, { method: 'cash', amount: 100 }] });
  eq('platba: zaokrouhlení jen zbytku hotově', [p5.hotove, p5.casti, p5.zaokrouhleni, p5.uctovano], [100, { qr: 87.4 }, 0, 187.4]);
  eq('platba: málo je chyba', spocitejPlatby({ total: 187, payments: [{ method: 'cash', amount: 100 }, { method: 'qr', amount: 50 }] }).ok, false);
  eq('platba: hotovost, když účet pokryly nehotové částky, nejde', spocitejPlatby({ total: 100, payments: [{ method: 'qr', amount: 100 }, { method: 'cash', amount: 20 }] }).ok, false);
  eq('platba: neznámý způsob', spocitejPlatby({ total: 100, payments: [{ method: 'karta', amount: 100 }] }).ok, false);
  eq('platba: nulová a záporná částka', [spocitejPlatby({ total: 100, payments: [{ method: 'cash', amount: 0 }] }).ok, spocitejPlatby({ total: 100, payments: [{ method: 'cash', amount: -5 }] }).ok], [false, false]);
  eq('platba: stejný způsob dvakrát se sečte', spocitejPlatby({ total: 100, payments: [{ method: 'cash', amount: 60 }, { method: 'cash', amount: 40 }] }).hotove, 100);
  eq('platba: účet za nulu bez plateb', spocitejPlatby({ total: 0, payments: [] }).ok, true);
  eq('platba: bez plateb za nenulový účet nejde', spocitejPlatby({ total: 50, payments: [] }).ok, false);
  eq('rozpis metod: starší účty mají jen QR', rozpisMetod(500, { qr: 500 }), { qr: 500, voucher: 0, transfer: 0, other: 0 });
  eq('rozpis metod: zbytek jde do jiné', rozpisMetod(700, { qr: 500, voucher: 150 }), { qr: 500, voucher: 150, transfer: 0, other: 50 });
  eq('rozpis metod: bez rozpisu je vše jiné', rozpisMetod(300, null), { qr: 0, voucher: 0, transfer: 0, other: 300 });
  // X / Z report
  const rep = slozReport({
    day: '2026-12-15', from: null, to: '2026-12-15T20:00:00.000Z',
    bills: [
      { finalPrice: 187, cash: 100, other: 87, otherMethods: { voucher: 87 }, tips: 13, discount: 0, rounding: 0, refundedBillId: null },
      { finalPrice: 250, cash: 0, other: 250, otherMethods: { qr: 250 }, tips: 20, discount: 25, rounding: 0, refundedBillId: null },
      { finalPrice: 90.4, cash: 90, other: 0, otherMethods: {}, tips: 0, discount: 0, rounding: -0.4, refundedBillId: null },
      { finalPrice: -250, cash: 0, other: -250, otherMethods: { qr: -250 }, tips: 0, discount: 0, rounding: 0, refundedBillId: 'mgr-2' },
    ],
    voidedItems: [{ unitPrice: 85, qty: 2, modifiers: [{ price: 15 }], lineAmount: null, discountPct: null }], voidedBills: 1,
    cashIn: 2000, cashOut: 250, open: { count: 2, total: 340 },
  });
  eq('report: počet účtů bez vratek, čistá tržba', [rep.bills, rep.total, rep.average], [3, 277.4, 92.47]);
  eq('report: hotově a nehotově podle způsobu', [rep.cash, rep.nonCash, rep.methods], [190, 87, { qr: 0, voucher: 87, transfer: 0, other: 0 }]);
  eq('report: dýško podle převažujícího způsobu, slevy, zaokrouhlení', [rep.tips, rep.tipsCash, rep.tipsNonCash, rep.discounts, rep.rounding], [33, 13, 20, 25, -0.4]);
  eq('report: vratky a storna', [rep.refunds, rep.voids], [{ count: 1, total: 250 }, { items: { count: 1, total: 200 }, bills: 1 }]);
  eq('report: hotovost v zásuvce a otevřené účty', [rep.expectedCash, rep.moves, rep.open], [1940, { in: 2000, out: 250 }, { count: 2, total: 340 }]);
}
