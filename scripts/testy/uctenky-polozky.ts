// Účtenky s položkami: ochrana vstupu, součet proti částce, převod na sklad,
// našeptávání a hlídání zdražení (lib/uctenkyPolozky).

import type { Testy } from './_testy.ts';
import {
  castkaZPolozek, cenaZMinula, cistePolozky, coZdrazilo, hledejNavrhy, jednotkovaCena, minulaCena, mnozstviDoSkladu, mnozstviZPole,
  nabidkaJednotekUctenky, porovnejCenu, porovnejSCastkou, sestavDodavatele, sestavNavrhy, vyberPolozky, vyberZdrazilo,
  type Nakup, type PolozkaSkladuNakup,
} from '../../lib/uctenkyPolozky.ts';

const radek = (o: object = {}) => ({ key: 'radek-0001', name: 'Mléko', qty: 2, unit: 'l', price: 47.8, itemId: null, ...o });

export default function ({ eq, ok }: Testy) {
  // ---- množství a řádky ----
  eq('účtenka: množství s čárkou', mnozstviZPole('1,5'), 1.5);
  eq('účtenka: množství s mezerou tisíců', mnozstviZPole('1 200'), 1200);
  eq('účtenka: nula, záporné a text nejsou množství', [mnozstviZPole('0'), mnozstviZPole('-2'), mnozstviZPole('dva'), mnozstviZPole('')], [null, null, null, null]);
  const ciste = cistePolozky([radek({ name: '  Mléko   plnotučné ', qty: '2,5', price: '59,75', itemId: '4' })]);
  eq('účtenka: řádek se očistí', ciste.ok && ciste.polozky[0], { id: null, key: 'radek-0001', name: 'Mléko plnotučné', qty: 2.5, unit: 'l', price: 59.75, itemId: 4, stockedQty: null });
  ok('účtenka: řádek bez názvu odmítne celé uložení', !cistePolozky([radek(), radek({ key: 'radek-0002', name: ' ' })]).ok);
  ok('účtenka: dva řádky se stejným klíčem ne', !cistePolozky([radek(), radek()]).ok);
  ok('účtenka: cena je nepovinná', cistePolozky([radek({ price: '' })]).ok);
  ok('účtenka: cena slovem ne', !cistePolozky([radek({ price: 'dvacka' })]).ok);
  ok('účtenka: není seznam', !cistePolozky('x').ok);
  const podvrh = cistePolozky([radek({ stockedQty: 50, id: 9 })]);
  eq('účtenka: naskladněné množství klient poslat nesmí', podvrh.ok && [podvrh.polozky[0].stockedQty, podvrh.polozky[0].id], [null, null]);
  eq('účtenka: starší server bez položek', vyberPolozky(undefined), []);

  // ---- součet ----
  eq('součet: doplní částku na celé', castkaZPolozek([{ price: 47.8 }, { price: 95.7 }]), 144);
  eq('součet: řádek bez ceny částku nedoplní', castkaZPolozek([{ price: 47.8 }, { price: null }]), null);
  eq('součet: bez položek nic', [castkaZPolozek([]), porovnejSCastkou(100, [])], [null, { stav: 'nic' }]);
  eq('součet: haléře proti celé částce sedí', porovnejSCastkou(143, [{ price: 143.4 }]), { stav: 'sedi', soucet: 143.4 });
  eq('součet: nesedí nahoru', porovnejSCastkou(100, [{ price: 130 }]), { stav: 'nesedi', soucet: 130, rozdil: 30 });
  eq('součet: nesedí dolů', porovnejSCastkou(200, [{ price: 130 }]), { stav: 'nesedi', soucet: 130, rozdil: -70 });
  eq('součet: chybějící cena rozdíl vysvětluje', porovnejSCastkou(200, [{ price: 130 }, { price: null }]), { stav: 'neuplne', soucet: 130, bezCeny: 1 });
  eq('součet: položky přes částku i bez jedné ceny', porovnejSCastkou(100, [{ price: 130 }, { price: null }]), { stav: 'nesedi', soucet: 130, rozdil: 30 });
  eq('součet: haléřové nepřesnosti', porovnejSCastkou(null, [{ price: 0.1 }, { price: 0.2 }]), { stav: 'sedi', soucet: 0.3 });

  // ---- převod na sklad ----
  const kava = { unit: 'kg', packageSize: null, contentUnit: null };
  const lahev = { unit: 'ks', packageSize: 1000, contentUnit: 'ml' };
  const balik = { unit: 'balení', packageSize: null, contentUnit: null };
  eq('sklad: 500 g kávy po kilech', mnozstviDoSkladu(500, 'g', kava), 0.5);
  eq('sklad: 2 l do lahví po 1 000 ml', mnozstviDoSkladu(2, 'l', lahev), 2);
  eq('sklad: 3 ks lahví', mnozstviDoSkladu(3, 'ks', lahev), 3);
  eq('sklad: kusy na kila nejde', mnozstviDoSkladu(3, 'ks', kava), null);
  eq('sklad: ks a balení nejsou totéž', mnozstviDoSkladu(3, 'ks', balik), null);
  eq('sklad: jednotky u kávy jen převoditelné', nabidkaJednotekUctenky(kava), ['kg', 'g']);
  ok('sklad: volný řádek má kusy první', nabidkaJednotekUctenky(null)[0] === 'ks');

  // ---- jednotková cena a zdražení ----
  eq('cena: za litr z mililitrů', jednotkovaCena({ price: 30, qty: 500, unit: 'ml' }), { cena: 60, jednotka: 'l' });
  eq('cena: za lahev skladu', jednotkovaCena({ price: 60, qty: 2, unit: 'l' }, lahev), { cena: 30, jednotka: 'ks' });
  eq('cena: nulová cena se neporovnává', jednotkovaCena({ price: 0, qty: 2, unit: 'l' }), null);
  const c = (date: string, cena: number, receiptId: number | null = 1, jednotka = 'l') => ({ date, cena, jednotka, receiptId, supplier: 'Makro' });
  eq('zdražení: o 18 %', porovnejCenu({ cena: 23.6, jednotka: 'l' }, c('2026-12-03', 20))?.pct, 18);
  eq('zdražení: přesně 10 % už ano', porovnejCenu({ cena: 22, jednotka: 'l' }, c('2026-12-03', 20))?.pct, 10);
  eq('zdražení: 9 % ještě ne', porovnejCenu({ cena: 21.8, jednotka: 'l' }, c('2026-12-03', 20)), null);
  eq('zdražení: zlevnění ne', porovnejCenu({ cena: 10, jednotka: 'l' }, c('2026-12-03', 20)), null);
  eq('zdražení: jiná jednotka se nesrovnává', porovnejCenu({ cena: 50, jednotka: 'ks' }, c('2026-12-03', 20)), null);
  const ceny = [c('2026-12-20', 26, 9), c('2026-12-10', 24, 8), c('2026-12-03', 20, 7)];
  eq('minule: nová účtenka', minulaCena(ceny, '2026-12-24')?.receiptId, 9);
  eq('minule: starší účtenka kouká před sebe', minulaCena(ceny, '2026-12-10', 8)?.receiptId, 7);
  eq('minule: první nákup nemá s čím', minulaCena(ceny, '2026-12-03', 7), null);

  // ---- našeptávání ----
  const sklad: PolozkaSkladuNakup[] = [
    { id: 1, name: 'Espresso zrna', unit: 'kg', packageSize: null, contentUnit: null, unitCost: 390 },
    { id: 4, name: 'Mléko plnotučné', unit: 'l', packageSize: null, contentUnit: null },
    { id: 7, name: 'Kelímky 0,3 l', unit: 'ks', packageSize: null, contentUnit: null },
  ];
  const n = (o: Partial<Nakup>): Nakup => ({ name: 'Mléko plnotučné', itemId: 4, qty: 1, unit: 'l', price: 20, date: '2026-12-01', supplier: 'Makro', receiptId: 1, poradi: 1, ...o });
  const nakupy = [
    n({}), n({ date: '2026-12-20', price: 24, receiptId: 3, poradi: 3 }),
    n({ name: 'mleko  PLNOTUCNE', itemId: null, date: '2026-12-10', price: 22, receiptId: 2, poradi: 2, supplier: 'Lidl' }),
    n({ name: 'Máta', itemId: null, unit: 'ks', price: 30, date: '2026-12-22', receiptId: 4, poradi: 4 }),
    n({ name: 'Starý sirup', itemId: 99, unit: 'ks', price: 50, date: '2026-10-01', receiptId: 5, poradi: 5 }),
  ];
  const navrhy = sestavNavrhy({ sklad, nakupy, dnes: '2026-12-24' });
  eq('návrhy: nejvíc a naposledy kupované nahoře', navrhy.slice(0, 2).map(x => x.name), ['Mléko plnotučné', 'Máta']);
  eq('návrhy: nenapojený řádek stejného názvu patří ke skladu', navrhy[0].pocet, 3);
  eq('návrhy: smazaná položka skladu žije podle názvu', navrhy.find(x => x.name === 'Starý sirup')?.itemId, null);
  eq('návrhy: sklad bez nákupu je v seznamu taky', navrhy.filter(x => x.skore === 0).length, 2);
  eq('hledání: bez diakritiky a přes slova', hledejNavrhy(navrhy, 'plno mlek').map(x => x.itemId), [4]);
  eq('hledání: začátek názvu před vnitřkem', hledejNavrhy([{ name: 'Sirup máta' }, { name: 'Máta' }, { name: 'Tomáta' }], 'mat').map(x => x.name), ['Máta', 'Sirup máta', 'Tomáta']);
  eq('hledání: nic', hledejNavrhy(navrhy, 'xyz'), []);
  eq('cena z minula: krát množství', cenaZMinula(navrhy[0], 6, 'l', '2026-12-24'), 144);
  eq('cena z minula: v mililitrech', cenaZMinula(navrhy[0], 500, 'ml', '2026-12-24'), 12);
  eq('cena z minula: jednotka nesedí', cenaZMinula(navrhy[0], 2, 'ks', '2026-12-24'), null);
  eq('cena z minula: nekoupené bere cenu skladu', cenaZMinula(navrhy.find(x => x.itemId === 1)!, 500, 'g', '2026-12-24'), 195);
  eq('dodavatelé: velikost písmen je jeden, adresář taky', sestavDodavatele([{ supplier: 'MAKRO', date: '2026-12-01' }, { supplier: 'Makro', date: '2026-12-20' }, { supplier: null, date: '2026-12-20' }], ['Bidfood'], '2026-12-24').map(d => [d.name, d.pocet]), [['Makro', 2], ['Bidfood', 0]]);

  // ---- Zdražilo ----
  const z = coZdrazilo(sklad, [...nakupy, n({ date: '2026-12-23', price: 60, qty: 2, receiptId: 6, poradi: 6 })], '2026-12-01');
  eq('zdražilo: jen mléko, proti předchozímu nákupu', z.map(x => [x.name, x.pct, x.den, x.novyDen, x.stara, x.nova]), [['Mléko plnotučné', 25, '2026-12-20', '2026-12-23', 24, 30]]);
  eq('zdražilo: dva řádky téže účtenky nejsou zdražení', coZdrazilo(sklad, [n({ price: 10 }), n({ price: 30, poradi: 2 })], '2026-11-01'), []);
  eq('zdražilo: starý nákup mimo období ne', coZdrazilo(sklad, [n({ date: '2026-08-01', price: 10 }), n({ date: '2026-09-01', price: 30, receiptId: 2 })], '2026-12-01'), []);
  eq('zdražilo: skrytá cena se nepočítá', coZdrazilo(sklad, [n({ price: null }), n({ date: '2026-12-20', price: 30, receiptId: 2 })], '2026-12-01'), []);
  let spadlo = false; try { vyberZdrazilo({ nesmysl: 1 }); } catch { spadlo = true; }
  ok('zdražilo: nečekaný tvar je chyba, ne prázdno', spadlo);
}
