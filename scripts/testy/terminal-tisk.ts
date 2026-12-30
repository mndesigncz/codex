// Terminál — tisk účtenky a bonu, účtenka e-mailem (kolo štafety 3): čistá logika bez prohlížeče a bez sítě.
import type { Testy } from './_testy.ts';
import {
  sirkaTisku, jePaska, PAPIR, strankaTisku, stylTisku, casNaPapir, mnozstviNaPapir, nazevPlatby, radkyPlateb,
  uctenkaTelo, uctenkaDokument, bonyTelo, bonyDokument, tiskHtml, uctenkaZUctu, bonZeStanice, type UctenkaTisk, type Preklad,
} from '../../lib/terminalTisk.ts';
import { emailHosta, maskujEmail, emailUctenky, LIMIT_NA_UCET, LIMIT_NA_PODNIK } from '../../lib/terminalEmail.ts';
import { bezPolozky, prepocti, novyPrazdnyUcet, type TUcet } from '../../lib/terminalKlient.ts';
import { radekCelkem } from '../../lib/terminalUcet.ts';

const t: Preklad = (k, h) => k.replace(/\{(\w+)\}/g, (_, n) => String(h?.[n] ?? ''));
// Nedělitelné mezery z formátu měny sjednotíme na obyčejné, ať testy nezávisí na verzi ICU.
const bezNbsp = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

const U: UctenkaTisk = {
  podnik: { nazev: 'Kavárna <U Lípy> & spol.', ico: '12345678', dic: 'CZ12345678', adresa: 'Lipová 12, Olomouc' },
  cislo: 1042, zaplaceno: '2026-12-24T13:05:00.000Z', mena: 'CZK', metoda: 'mixed',
  polozky: [
    { nazev: 'Flat white', mnozstvi: 2, cena: 89, priplatky: ['ovesné mléko', 'extra shot'], celkem: 178, slevaPct: null, dil: null },
    { nazev: 'Domácí limonáda s bezinkovým sirupem a čerstvou mátou velká', mnozstvi: 1, cena: 95, priplatky: [], celkem: 85.5, slevaPct: 10, dil: null },
    { nazev: 'Čaj Pu-erh', mnozstvi: 0.334, cena: 120, priplatky: [], celkem: 40, slevaPct: null, dil: '1/3' },
  ],
  mezisoucet: 303.5, sleva: 30.35, zaokrouhleni: -0.15, spropitne: 27, celkem: 300,
  dph: [{ sazba: 12, zaklad: 243.75, dph: 29.25, celkem: 273 }], paticka: 'Děkujeme za návštěvu\nWi-Fi: lipa2026', vracena: false,
  platby: [{ klic: 'cash', nazev: null, castka: 173 }, { klic: 'voucher', nazev: 'Stravenky Sodexo', castka: 100 }],
  prijato: 200, vraceno: 0, stul: 'Stůl 4',
  eet: { pok: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890-ff', test: true, provozovna: '11', pokladna: 'BAR-1' },
  pasmo: 'Europe/Prague', tisk: { sirka: '80' },
};

export default function ({ eq, ok }: Testy) {
  // Šířka papíru
  eq('šířka: neznámá a prázdná hodnota = 80 mm', [sirkaTisku(null), sirkaTisku('xx'), sirkaTisku('58'), sirkaTisku('A4'), sirkaTisku(' a5 ')], ['80', '80', '58', 'a4', 'a5']);
  eq('páska × list', [jePaska('80'), jePaska('58'), jePaska('a5'), jePaska('a4')], [true, true, false, false]);
  ok('papír: tisknutelná šířka pásky 72 a 48 mm', PAPIR['80'].sirka - 2 * PAPIR['80'].okraj === 72 && PAPIR['58'].sirka - 2 * PAPIR['58'].okraj === 48);
  eq('@page pásky má výšku obsahu a nulový okraj', strankaTisku('80', 131.2), '@page { size: 80mm 132mm; margin: 0; }');
  eq('@page pásky 58 mm, krátký obsah má aspoň 40 mm', strankaTisku('58', 12), '@page { size: 58mm 40mm; margin: 0; }');
  eq('@page listu je formát papíru s okrajem', [strankaTisku('a4'), strankaTisku('a5', 500)], [['A4', 15], ['A5', 12]].map(([f, o]) => `@page { size: ${f}; margin: ${o}mm; @bottom-right { content: counter(page) " / " counter(pages); font: 8pt Arial, sans-serif; } }`));
  const styl = stylTisku('80');
  ok('styl: černá na bílé, žádné barevné pozadí ani šedá', /color: #000/.test(styl) && !/background: (?!#fff)/.test(styl) && !/#[0-9a-f]{3,6}/i.test(styl.replace(/#000|#fff/g, '')));
  ok('styl: název se láme, částka ne', /\.rad > \.l \{[^}]*overflow-wrap: anywhere/.test(styl) && /\.rad > \.r \{[^}]*white-space: nowrap/.test(styl));
  ok('styl: vše je pod .mgr-tisk (nesmí obarvit aplikaci)', styl.split('}').map(x => x.trim()).filter(x => x && !x.startsWith('/*')).every(x => x.replace(/^\/\*[^*]*\*\/\s*/, '').startsWith('.mgr-tisk')));

  // Čas v pásmu podniku
  eq('čas platby v pásmu podniku (zima, Praha)', casNaPapir('2026-12-24T13:05:00.000Z', 'cs', 'Europe/Prague'), { datum: '24. 12. 2026', cas: '14:05' });
  eq('čas platby v jiném pásmu', casNaPapir('2026-12-24T13:05:00.000Z', 'cs', 'Europe/London').cas, '13:05');
  eq('půlnoc se nepíše jako 24:05', casNaPapir('2026-06-30T22:05:00.000Z', 'cs', 'Europe/Prague'), { datum: '1. 7. 2026', cas: '00:05' });
  eq('neplatné pásmo spadne na pražské, neplatný čas je prázdný', [casNaPapir('2026-12-24T13:05:00.000Z', 'cs', 'Nic/Nikde').cas, casNaPapir('nesmysl', 'cs').cas, casNaPapir(null, 'cs').datum], ['14:05', '', '']);
  eq('množství: celé bez desetin, díl s čárkou', [mnozstviNaPapir(2, 'cs'), mnozstviNaPapir(0.334, 'cs'), mnozstviNaPapir(1.5, 'en')], ['2', '0,334', '1.5']);

  // Platby
  eq('název platby: vlastní název podniku vyhrává', [nazevPlatby('voucher', 'Stravenky Sodexo', t), nazevPlatby('voucher', '  ', t), nazevPlatby('qr', null, t), nazevPlatby('cokoli', null, t)], ['Stravenky Sodexo', 'Stravenka', 'QR Platba', 'Jiné']);
  eq('název platby: výchozí český název se překládá, vlastní ne', [nazevPlatby('cash', 'Hotově', k => (k === 'Hotově' ? 'Bar' : k)), nazevPlatby('cash', 'Hotovost u baru', k => (k === 'Hotově' ? 'Bar' : k))], ['Bar', 'Hotovost u baru']);
  eq('řádky plateb z rozpisu', radkyPlateb(U, t), [{ nazev: 'Hotově', castka: 173 }, { nazev: 'Stravenky Sodexo', castka: 100 }]);
  eq('bez rozpisu jeden řádek podle metody, bez dýška', radkyPlateb({ platby: [], metoda: 'cash', celkem: 300, spropitne: 27, vracena: false }, t), [{ nazev: 'Hotově', castka: 273 }]);
  eq('vrácený účet způsob platby netiskne', radkyPlateb({ metoda: 'cash', celkem: 300, spropitne: 0, vracena: true }, t), []);

  // Účtenka
  const telo = bezNbsp(uctenkaTelo(U, { t, jazyk: 'cs' }));
  ok('účtenka: název podniku je escapovaný', telo.includes('Kavárna &lt;U Lípy&gt; &amp; spol.') && !telo.includes('<U Lípy>'));
  ok('účtenka: údaje podniku, číslo, datum a čas, stůl', ['Lipová 12, Olomouc', 'IČO 12345678 · DIČ CZ12345678', 'Účtenka č. 1042', '24. 12. 2026 14:05', 'Stůl 4'].every(x => telo.includes(x)));
  ok('účtenka: množství, příplatky, cena za kus, sleva na položku, díl', ['2× Flat white', '+ ovesné mléko, extra shot', '2 × 89 Kč', 'Sleva 10 %', '1/3 Čaj Pu-erh'].every(x => telo.includes(x)));
  ok('účtenka: díl netiskne násobení kusů', !telo.includes('0,334 ×'));
  ok('účtenka: součty, sleva se znaménkem, dýško, celkem', ['Mezisoučet', '−30,35 Kč', 'Zaokrouhlení', '−0,15 Kč', 'Dýško', '27 Kč', '300 Kč'].every(x => telo.includes(x)));
  ok('účtenka: kombinace plateb po řádcích, přijato', ['Hotově', '173 Kč', 'Stravenky Sodexo', '100 Kč', 'Přijato', '200 Kč'].every(x => telo.includes(x)) && !telo.includes('Způsob platby'));
  ok('účtenka: vráceno 0 se netiskne', !telo.includes('Vráceno'));
  ok('účtenka: rozpis DPH u plátce', ['Sazba DPH', '12 %', '243,75 Kč', '29,25 Kč'].every(x => telo.includes(x)) && !telo.includes('Neplátce DPH'));
  ok('účtenka: EET zkušební režim, provozovna, pokladna a potvrzení', ['EET: zkušební režim', 'Provozovna 11 · Pokladna BAR-1', 'a1b2c3d4-e5f6-7890-abcd-ef1234567890-ff'].every(x => telo.includes(x)));
  ok('účtenka: patička', telo.includes('Děkujeme za návštěvu\nWi-Fi: lipa2026'));
  const neplatce = bezNbsp(uctenkaTelo({ ...U, dph: null, eet: null, platby: [{ klic: 'qr', nazev: null, castka: 273 }], prijato: null, vracena: true, cislo: null, stul: null }, { t, jazyk: 'cs' }));
  ok('neplátce: věta místo tabulky, bez EET', neplatce.includes('Neplátce DPH') && !neplatce.includes('<table') && !neplatce.includes('EET'));
  ok('jediný způsob platby: název bez částky', neplatce.includes('Způsob platby') && neplatce.includes('QR Platba'));
  ok('vrácená účtenka to říká slovem, účtenka bez čísla taky', neplatce.includes('Účet byl vrácen') && neplatce.includes('Číslo účtenky přidělí server'));
  ok('ostré EET', uctenkaTelo({ ...U, eet: { pok: 'abc', test: false, provozovna: null, pokladna: null } }, { t }).includes('EET: tržba je evidovaná'));
  const en = bezNbsp(uctenkaTelo(U, { t, jazyk: 'en' }));
  ok('jazyk: anglický formát částky', en.includes('CZK 300') && en.includes('CZK 85.50'));

  const dok = uctenkaDokument(U, { sirka: '58', t, jazyk: 'cs' });
  eq('dokument: titulek, šířka, jazyk', [dok.titulek, dok.sirka, dok.jazyk], ['Účtenka č. 1042', '58', 'cs']);
  const html = tiskHtml(dok, 180);
  ok('samostatný dokument: @page 58 mm, obal .mgr-tisk, lang', html.includes('@page { size: 58mm 180mm; margin: 0; }') && html.includes('<div class="mgr-tisk" data-sirka="58">') && html.includes('<html lang="cs">'));

  // Bon
  const bon = bonZeStanice({ billId: 7, billName: null, tableName: 'Stůl 4', waiter: 'Eliška', course: '2', sentAt: '2026-12-24T13:05:00.000Z',
    items: [{ name: 'Svíčková <velká>', qty: 2, modifiers: [{ name: 'bez brusinek' }], note: 'alergie: ořechy', voided: false }, { name: 'Polévka', qty: 1, modifiers: [], note: null, voided: true }] },
  { stanice: 'Kuchyň', chod: '2. chod', pasmo: 'Europe/Prague' });
  eq('bon ze stanice: kde, stanice, chod, obsluha', [bon.kde, bon.stanice, bon.chod, bon.obsluha, bon.polozky.length], ['Stůl 4', 'Kuchyň', '2. chod', 'Eliška', 2]);
  eq('bon bez stolu: jméno účtu, jinak číslo', [bonZeStanice({ billId: 7, billName: 'Novák', tableName: null, waiter: null, course: null, sentAt: null, items: [] }, { stanice: null, chod: null }).kde,
    bonZeStanice({ billId: 7, billName: null, tableName: null, waiter: null, course: null, sentAt: null, items: [] }, { stanice: null, chod: null }).kde], ['Novák', '#7']);
  const bt = bonyTelo([bon, { ...bon, kde: 'Stůl 9', stanice: 'Bar' }], { t, jazyk: 'cs' });
  ok('bon: stůl, čas, stanice a chod, obsluha', ['bon-stul">Stůl 4', 'bon-cas">14:05', 'Kuchyň · 2. chod', 'Eliška · 24. 12. 2026'].every(x => bt.includes(x)));
  ok('bon: položka, příplatek, poznámka v rámečku, storno slovem', ['2×', 'Svíčková &lt;velká&gt;', '+ bez brusinek', 'bon-pozn">alergie: ořechy', 'STORNO'].every(x => bt.includes(x)));
  eq('dva bony = dvě sekce na jednom pásu', (bt.match(/<section class="bon">/g) ?? []).length, 2);
  eq('dokument bonu', [bonyDokument([bon], { sirka: '80', t }).titulek, bonyDokument([bon], { sirka: '80', t }).sirka], ['Bon Stůl 4', '80']);

  // Účtenka z účtu na tabletu (offline)
  const ucet = {
    number: null, paidAt: '2026-12-24T13:05:00.000Z', method: 'cash', status: 'paid', tableName: 'Stůl 2', tip: 0, rounding: 0, total: 178, tendered: 200, change: 22,
    payments: { cash: 178, qr: 0 },
    items: [{ name: 'Flat white', qty: 2, unitPrice: 89, modifiers: [{ name: 'oves' }], status: 'active', lineTotal: 178 }, { name: 'Storno', qty: 1, unitPrice: 50, modifiers: [], status: 'void', lineTotal: 0 }],
    summary: { mezisoucet: 178, sleva: 0, total: 178, dph: null },
  };
  const zUctu = uctenkaZUctu(ucet, { teamName: 'U Lípy', currency: 'CZK', receiptFooter: 'Díky', payMethods: [{ key: 'cash', label: 'Hotově' }], timeZone: 'Europe/Prague' }, radekCelkem);
  eq('z účtu: jen aktivní položky, platby bez nul, přijato a vráceno', [zUctu.polozky.length, zUctu.platby, zUctu.prijato, zUctu.vraceno, zUctu.cislo, zUctu.podnik.nazev, zUctu.eet],
    [1, [{ klic: 'cash', nazev: 'Hotově', castka: 178 }], 200, 22, null, 'U Lípy', null]);
  ok('z účtu: vráceno se tiskne, když se vracelo', bezNbsp(uctenkaTelo(zUctu, { t, jazyk: 'cs' })).includes('Vráceno') && bezNbsp(uctenkaTelo(zUctu, { t, jazyk: 'cs' })).includes('22 Kč'));

  // E-mail
  eq('e-mail hosta: normalizace a tvar', [emailHosta(' Jan.Novak@Seznam.CZ '), emailHosta('bez-zavinace'), emailHosta('a@b'), emailHosta(''), emailHosta(`${'x'.repeat(120)}@a.cz`)], ['jan.novak@seznam.cz', null, null, null, null]);
  eq('maska adresy do auditu', [maskujEmail('jan.novak@seznam.cz'), maskujEmail('jan@posta.novak.co.uk'), maskujEmail('@x.cz'), maskujEmail('nic')], ['j•••@s•••.cz', 'j•••@p•••.uk', '•••', '•••']);
  ok('limity: 3 na účtenku za den, 60 na podnik za hodinu', LIMIT_NA_UCET.max === 3 && LIMIT_NA_UCET.oknoSec === 86400 && LIMIT_NA_PODNIK.max === 60 && LIMIT_NA_PODNIK.oknoSec === 3600);
  const mail = emailUctenky(U, { odkaz: 'https://www.managero.app/u/abc"><script>', t, jazyk: 'cs' });
  const mh = bezNbsp(mail.html);
  eq('e-mail: předmět s číslem a podnikem', mail.subject, 'Účtenka č. 1042 — Kavárna <U Lípy> & spol.');
  ok('e-mail: odkaz i název jsou escapované', mh.includes('href="https://www.managero.app/u/abc&quot;&gt;&lt;script&gt;"') && mh.includes('Kavárna &lt;U Lípy&gt; &amp; spol.') && !mh.includes('<script>'));
  ok('e-mail: shrnutí položek, celkem a platby', ['2× Flat white', '+ ovesné mléko, extra shot', '300 Kč', 'Stravenky Sodexo', 'Zobrazit celou účtenku', 'Účtenka č. 1042 · 24. 12. 2026 14:05'].every(x => mh.includes(x)));
  ok('e-mail: říká, co se děje s adresou', mh.includes('Adresu si podnik neukládá'));
  eq('e-mail bez čísla účtenky', emailUctenky({ ...U, cislo: null }, { odkaz: 'x', t }).subject, 'Účtenka — Kavárna <U Lípy> & spol.');

  // N54: účet bez položky, která se odebírá (má ještě lhůtu „Vrátit zpět“)
  const b0: TUcet = prepocti({ ...novyPrazdnyUcet('u1'), items: [
    { id: 1, uid: 'a', menuItemId: 1, variantId: null, productId: null, name: 'Baklava', unitPrice: 89, qty: 2, modifiers: [], note: null, vatRate: null, discountPct: null, status: 'active', voidReason: null, source: 'terminal', addedAt: null, sentAt: '2026-12-24T13:00:00.000Z', lineTotal: 0 },
    { id: 2, uid: 'b', menuItemId: 2, variantId: null, productId: null, name: 'Čaj', unitPrice: 60, qty: 1, modifiers: [], note: null, vatRate: null, discountPct: null, status: 'active', voidReason: null, source: 'terminal', addedAt: null, sentAt: null, lineTotal: 0 },
  ] } as unknown as TUcet);
  const b1 = bezPolozky(b0, 'a');
  eq('odebíraná položka zmizí z účtu i ze součtu', [b0.summary.total, b1.summary.total, b1.items.find(i => i.uid === 'a')?.status, b0.items.find(i => i.uid === 'a')?.status], [238, 60, 'void', 'active']);
  ok('neznámé nebo prázdné uid = tentýž účet', bezPolozky(b0, 'zzz') === b0 && bezPolozky(b0, null) === b0 && bezPolozky(b1, 'a') === b1);
}
