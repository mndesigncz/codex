// 30. 12. 2026 — dodělávka odložených nálezů testera (N75, N85, N89, N91–N93, N96).
// V prohlížeči je hlídá sonda scripts/sondy/s5-opravy.mjs.

import { readFileSync } from 'node:fs';
import type { Testy } from './_testy.ts';
import { dovolenaPrilisZpet, DOVOLENA_ZPET_DNI } from '../../lib/dovolena.ts';
import { krokMnozstvi } from '../../lib/mnozstvi.ts';
import { novaPolePravidel, validujPravidla } from '../../lib/bodyPravidla.ts';
import { predUcetTelo, predUcetDokument, uctenkaTelo, type UctenkaTisk, type Preklad } from '../../lib/terminalTisk.ts';
import { emailUctenky } from '../../lib/terminalEmail.ts';

const cti = (cesta: string) => readFileSync(new URL(`../../${cesta}`, import.meta.url), 'utf8');
const t: Preklad = (k, h) => k.replace(/\{(\w+)\}/g, (_, n) => String(h?.[n] ?? ''));
const bezNbsp = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

export default function ({ eq, ok }: Testy) {
  // N93: dovolená začínající před víc než měsícem se odmítne; nemoc a jiné volno ne.
  eq('N93: dovolená zpětně jen do 31 dní', [
    dovolenaPrilisZpet('vacation', '2026-01-10', '2026-12-24'), dovolenaPrilisZpet('vacation', '2026-11-29', '2026-12-30'),
    dovolenaPrilisZpet('vacation', '2026-11-28', '2026-12-30'), dovolenaPrilisZpet('vacation', '2027-01-05', '2026-12-30'),
  ], [true, false, true, false]);
  eq('N93: nemoc a jiné volno jde nahlásit zpětně bez omezení', [dovolenaPrilisZpet('sick', '2026-01-10', '2026-12-24'), dovolenaPrilisZpet('other', '2026-01-10', '2026-12-24')], [false, false]);
  ok('N93: pravidlo hlídá server, formulář i ukázka', DOVOLENA_ZPET_DNI === 31
    && ['app/api/timeoff/route.ts', 'components/scheduling/TimeOffRequest.tsx', 'lib/demo/routy/lide.ts'].every(f => /if \(dovolenaPrilisZpet\(/.test(cti(f))));

  // N91: krokovač v prázdném poli začíná od evidence, v poli s číslem od čísla.
  eq('N91: „+“ u nespočítané položky začíná od evidence, ne od nuly', [krokMnozstvi('', 1, 0, 24), krokMnozstvi('', -1, 0, 24), krokMnozstvi('3', 1, 0, 24), krokMnozstvi('0', 1, 0, 24)], [25, 23, 4, 1]);
  eq('N91: bez výchozí hodnoty se krok chová jako dřív', [krokMnozstvi('', 1), krokMnozstvi('', -1), krokMnozstvi('1,5', 1)], [1, 0, 2.5]);

  // N92: násobič mimo rozsah se z formuláře nezmění potichu na 1, kontrola ho odmítne.
  const pole = (v: unknown) => validujPravidla({ mult_silver: novaPolePravidel({ mult_silver: v }).mult_silver }).map(c => c.pole);
  eq('N92: násobič 0,5 · 9 · text se odmítne, 1,5 a prázdné projde', ['0,5', '9', 'abc', '1,5', '1.5', undefined, ''].map(v => pole(v).length), [1, 1, 1, 0, 0, 0, 0]);
  eq('N92: platný násobič jde do požadavku s čárkou', [novaPolePravidel({ mult_gold: '1.50' }).mult_gold, novaPolePravidel({ mult_gold: 2 }).mult_gold, novaPolePravidel({}).mult_gold], ['1,5', '2', '1']);

  // N96: předúčet na papíře.
  const u: UctenkaTisk = {
    podnik: { nazev: 'U <Lípy>', ico: '123', dic: null, adresa: null }, cislo: 77, zaplaceno: '2026-12-30T17:05:00.000Z', mena: 'CZK', metoda: 'cash',
    polozky: [{ nazev: 'Flat white', mnozstvi: 2, cena: 89, priplatky: ['oves'], celkem: 178 }],
    mezisoucet: 178, sleva: 17.8, zaokrouhleni: 0, spropitne: 0, celkem: 160.2, dph: [{ sazba: 12, zaklad: 143, dph: 17.2, celkem: 160.2 }], paticka: 'Děkujeme', vracena: false,
    platby: [{ klic: 'cash', nazev: null, castka: 160.2 }], stul: '6', pasmo: 'Europe/Prague',
  };
  const pu = bezNbsp(predUcetTelo(u, { t, jazyk: 'cs' }));
  ok('N96: předúčet má podnik, stůl, čas, položky, slevu a celkem', ['U &lt;Lípy&gt;', 'Předúčet', 'Stůl 6', '30. 12. 2026 18:05', '2× Flat white', '+ oves', 'Mezisoučet', 'Celkem', '160,20 Kč'].every(x => pu.includes(x)));
  ok('N96: předúčet říká, že není doklad, a nemá číslo účtenky, platbu ani DPH', pu.includes('Není daňový doklad') && !/č\. 77|Způsob platby|DPH|IČO|Děkujeme/.test(pu));
  eq('N96: titulek výtisku', predUcetDokument(u, { t, jazyk: 'cs', sirka: '58' }).titulek, 'Předúčet Stůl 6');
  ok('N96: položky tiskne účtenka i předúčet stejně', bezNbsp(uctenkaTelo(u, { t, jazyk: 'cs' })).includes('<p class="pod">+ oves</p>') && pu.includes('<p class="pod">+ oves</p>'));

  // N85: host se dozví, že odpověď nikam nedojde.
  ok('N85: e-mail s účtenkou říká, že se na něj neodpovídá', emailUctenky(u, { odkaz: 'https://x.cz/u/a', t }).html.includes('neodpovídej'));
}
