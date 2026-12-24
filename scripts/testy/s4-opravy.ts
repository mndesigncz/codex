// Štafeta 24. 12. 2026, kolo 4 — opravy nálezů testera (nalezy-3.md).
//
// Každý blok hlídá jednu opravu, aby se nevrátila. Čisté funkce se volají přímo; co žije jen
// v komponentě, se hlídá ve zdroji (a v prohlížeči sondou scripts/sondy/s4-opravy.mjs).

import { readFileSync } from 'node:fs';
import type { Testy } from './_testy.ts';
import { cisloZPole, hodnotaProRodice, normalizujPsaneCislo, ocistiPsaneCislo, rozeberPsaneCislo, textDrziHodnotu, textZRodice, vadaCisla } from '../../lib/cisloZPole.ts';
import { cenaZFormulare } from '../../lib/cena.ts';
import { radyNavigace, stejneSloupce } from '../../lib/radyNavigace.ts';
import { pocetZPole } from '../../lib/inventura.ts';

const cti = (cesta: string) => readFileSync(new URL(`../../${cesta}`, import.meta.url), 'utf8');

export default function ({ eq, ok }: Testy) {
  // ---- N61: pole celých korun pošle rodiči zaokrouhlené číslo, ne „123.50", ze kterého šlo slepit 12350 ----
  eq('N61: „123,50" v poli celých korun jde rodiči jako 124 (ne 123.50, ne 12350)',
    [hodnotaProRodice('123,50'), hodnotaProRodice('123.50'), hodnotaProRodice('165,50'), hodnotaProRodice('45,5'), hodnotaProRodice('123,49'), hodnotaProRodice('0,4')],
    ['124', '124', '166', '46', '123', '0']);
  eq('N61: to, co rodič dostane, přežije i staré „čištění" nečíslic a parseInt beze změny řádu',
    ['123,50', '1 250,50', '45,5', '12'].map(x => [hodnotaProRodice(x).replace(/\D/g, ''), parseInt(hodnotaProRodice(x), 10)]),
    [['124', 124], ['1251', 1251], ['46', 46], ['12', 12]]);
  eq('N61: desetinné pole pošle nejvýš tolik míst, kolik bere',
    [hodnotaProRodice('12,3456', { desetinna: 2 }), hodnotaProRodice('2,5', { desetinna: 3 }), hodnotaProRodice('0,50', { desetinna: 2 }), hodnotaProRodice('0,005', { desetinna: 2 })],
    ['12.35', '2.5', '0.50', '0.01']);
  eq('N61: prázdné, rozepsané a nejasné pošle prázdno', [hodnotaProRodice(''), hodnotaProRodice('-'), hodnotaProRodice(','), hodnotaProRodice('1.250')], ['', '', '', '']);
  eq('N61: pole nechá napsaný text, dokud dává hodnotu rodiče (i zaokrouhlenou); jinou hodnotu převezme',
    [textDrziHodnotu('123,50', '124'), textDrziHodnotu('123,50', 124), textDrziHodnotu('1,', '1'), textDrziHodnotu('0,50', 0.5, { desetinna: 2 }),
      textDrziHodnotu('600', 500), textDrziHodnotu('', ''), textDrziHodnotu('', 0), textDrziHodnotu('1.250', ''), textDrziHodnotu('1.250', 0), textDrziHodnotu('-', '')],
    [true, true, true, true, false, true, false, true, false, true]);
  {
    const kontrola = cti('scripts/check-decimal-inputs.mjs');
    ok('N61: kontrola zakazuje mazání nečíslic z hodnoty pole, přepis v onChange <PoleCisla> a číselnou klávesnici mimo něj',
      /const CISTENI = /.test(kontrola) && /<PoleCisla> si v onChange přepisuje hodnotu/.test(kontrola) && /číselná klávesnice mimo <PoleCisla>/.test(kontrola));
    const CISTENI = /\.value\.replace\(\/(\\D|\[\^\\d\]|\[\^0-9\])\/g/;
    ok('N61: vzor kontroly chytí původní chybu a nechá nové pole', CISTENI.test("onChange={e => { setCastka(e.target.value.replace(/\\D/g, '')); }}") && !CISTENI.test('onChange={e => { setCastka(e.target.value); }}'));
    for (const f of ['components/tresty-vedeni/OdmenaVKc.tsx', 'components/tresty-vedeni/PenizeVOkne.tsx', 'components/tresty-vedeni/PenizeRadku.tsx', 'components/tresty-vedeni/SazebnikTrestu.tsx',
      'components/tresty-vedeni/DatTrest.tsx', 'components/navic-vedeni/UznatNavic.tsx', 'components/navic-vedeni/ZapsatZaClena.tsx', 'components/navic-vedeni/NabidkaNavicOkno.tsx',
      'components/employer/RewardsView.tsx', 'components/widgety/oblasti/tym.tsx', 'components/TeamManagement.tsx', 'components/body-rezim/Strop.tsx', 'components/body-rezim/VolbaRezimu.tsx',
      'components/employer/SkupinyPriplatku.tsx', 'components/pruvodce/kroky/Kasa.tsx']) {
      ok(`N61: ${f} z hodnoty pole nemaže nečíslice`, !/\.replace\(\/\\D\/g/.test(cti(f)));
    }
    ok('N61: hodinová sazba (úprava člena i widget Chybí sazba) je PoleCisla',
      /<PoleCisla id="clen-sazba"/.test(cti('components/TeamManagement.tsx')) && /<PoleCisla id=\{idPole\}/.test(cti('components/widgety/oblasti/tym.tsx')));
  }

  // ---- N62: oddělovače tisíců se poznají, nejasný zápis se odmítne, řád se nikdy nezmění potichu ----
  const c = (x: string, v = {}) => { const r = rozeberPsaneCislo(x, v); return r.stav === 'ok' ? r.cislo : r.stav; };
  eq('N62: čárka i tečka naráz — desetinný je poslední oddělovač, druhý dělí tisíce',
    [c('1.250,50'), c('1,250.50'), c('1.250.000,5'), c('1,250,000.5'), c('12.345,6'), c('-1.250,50')],
    [1250.5, 1250.5, 1250000.5, 1250000.5, 12345.6, -1250.5]);
  eq('N62: mezera, pevná a úzká mezera i apostrof dělí tisíce', [c('1 250,50'), c('1\u00a0250,50'), c('1\u202f250,50'), c("1'250.50"), c('1 250 000')], [1250.5, 1250.5, 1250.5, 1250.5, 1250000]);
  eq('N62: stejný oddělovač víckrát jsou tisíce, jen když sedí skupiny po třech', [c('1.250.000'), c('1,250,000'), c('1.25.000'), c('1,2,3'), c('0.250.000')], [1250000, 1250000, 'nejasne', 'nejasne', 'nejasne']);
  eq('N62: nesmyslné pořadí oddělovačů je nejasné, ne číslo', [c('1,250.50,3'), c('1.2,5.0'), c('12.5,5'), c('1.25,5'), c('1,5,')], ['nejasne', 'nejasne', 'nejasne', 'nejasne', 'nejasne']);
  eq('N62: jeden oddělovač je desetinný (čárka i tečka), když nejde o tvar tisíců',
    [c('123,50'), c('123.50'), c('0,125'), c('0.125'), c('12,5'), c('1250,5'), c('1234,567'), c(',5'), c('1,2500')],
    [123.5, 123.5, 0.125, 0.125, 12.5, 1250.5, 1234.567, 0.5, 1.25]);
  eq('N62: „1.250" a „1,250" v poli celých čísel a peněz jdou číst dvojím způsobem — odmítnout',
    [c('1.250'), c('1,250'), c('12.500'), c('999,999'), c('1.250', { desetinna: 2 }), c('1,250', { desetinna: 2 })],
    ['nejasne', 'nejasne', 'nejasne', 'nejasne', 'nejasne', 'nejasne']);
  eq('N62: v poli na tři místa je „1,250" česky 1,25 (kg), tečka zůstává nejasná; anglicky naopak',
    [c('1,250', { desetinna: 3 }), c('1.250', { desetinna: 3 }), c('1.250', { desetinna: 3, carka: false }), c('1,250', { desetinna: 3, carka: false })],
    [1.25, 'nejasne', 1.25, 'nejasne']);
  eq('N62: rozepsané číslo (poslední oddělovač ještě nic neznamená)', [c('12,'), c('1.250,'), c('1.250.000,'), c('-'), c(','), c(''), c('-,')], [12, 1250, 1250000, 'prazdne', 'prazdne', 'prazdne', 'prazdne']);
  eq('N62: normalizace pro Number() a číslo z pole', [normalizujPsaneCislo('1.250,50'), normalizujPsaneCislo('1,250.50'), normalizujPsaneCislo('1.250'), cisloZPole('1.250,50'), cisloZPole('1.250'), cisloZPole(7)],
    ['1250.50', '1250.50', '', 1250.5, null, 7]);
  eq('N62: nejasný zápis je vada pole (hláška), ne tichá hodnota', [vadaCisla('1.250', {}), vadaCisla('1.250,50', {}), vadaCisla('1.250,50', { max: 1000 }), vadaCisla('1,250', { desetinna: 3 })], ['nejasne', null, 'nad', null]);
  eq('N62: hodnota od rodiče je strojová (tečka desetinná) a pole ji ukáže jednoznačně',
    [textZRodice(1250.5), textZRodice('1.250', { desetinna: 2 }), textZRodice('1.250', { desetinna: 3 }), textZRodice('79.90', { desetinna: 2 }), textZRodice(1.25, { desetinna: 2, carka: false }), textZRodice(null), textZRodice(0)],
    ['1250,5', '1,25', '1,250', '79,90', '1.25', '', '0']);
  eq('N62: cena (menu, sklad, Terminál) — tisíce se poznají, nejasné a nesmysl se odmítnou',
    [cenaZFormulare('1.250,50'), cenaZFormulare('1,250.50'), cenaZFormulare('1 250,50'), cenaZFormulare('79,90'), cenaZFormulare('12.90'), cenaZFormulare('1.250'), cenaZFormulare('1,250'),
      cenaZFormulare('1,2,3'), cenaZFormulare('12abc'), cenaZFormulare('-5'), cenaZFormulare(','), cenaZFormulare(''), cenaZFormulare('12,'), cenaZFormulare('.5'), cenaZFormulare('4,999')],
    [{ ok: true, hodnota: 1250.5 }, { ok: true, hodnota: 1250.5 }, { ok: true, hodnota: 1250.5 }, { ok: true, hodnota: 79.9 }, { ok: true, hodnota: 12.9 }, { ok: false }, { ok: false },
      { ok: false }, { ok: false }, { ok: false }, { ok: false }, { ok: true, hodnota: null }, { ok: true, hodnota: 12 }, { ok: true, hodnota: 0.5 }, { ok: false }]);
  {
    const menu = cti('components/employer/MenuEditor.tsx');
    ok('N62: nečitelná cena v menu zůstane v poli s hláškou a uložení ji nepustí',
      /data-chyba-ceny/.test(menu) && /!cenaZFormulare\(t\[k\]\)\.ok\) return t;/.test(menu) && /Object\.values\(cenaText\)\.some\(x => !cenaZFormulare\(x\)\.ok\)/.test(menu));
    const pole = cti('components/ui/PoleCisla.tsx');
    ok('N62: PoleCisla nejasný zápis ohlásí viditelně (pod polem ve Field, jinde bublinou)', /vada === 'nejasne' \|\| zakazanyMinus \? hlaska : ''/.test(pole) && /doFieldu\?\.\(viditelna\)/.test(pole) && /<Bublina pole=\{el\}/.test(pole));
  }

  // ---- N69: minus se nikdy nezahodí potichu; záporné pole má klávesnici s minusem ----
  eq('N69: minus zůstává v textu i bez povolení záporných čísel (různé pomlčky)', [ocistiPsaneCislo('-5'), ocistiPsaneCislo('−5'), ocistiPsaneCislo('–5'), ocistiPsaneCislo('5-'), ocistiPsaneCislo('+5')], ['-5', '-5', '-5', '5', '5']);
  eq('N69: „-5" je −5 (ne 5); v poli s min 0 je to vada, ne tichá pětka', [cisloZPole('-5'), hodnotaProRodice('-5'), vadaCisla('-5', { min: 0 }), vadaCisla('-5', { min: -100 }), vadaCisla('-5', {})], [-5, '-5', 'pod', null, null]);
  {
    const pole = cti('components/ui/PoleCisla.tsx');
    ok('N69: pole se záporným minimem má plnou klávesnici (číselná iPhonu minus nemá)', /inputMode=\{min != null && min < 0 \? 'text' : desetinna > 0 \? 'decimal' : 'numeric'\}/.test(pole));
    ok('N69: minus v poli, kam nepatří, pole řekne', /Záporné číslo sem nepatří\./.test(pole));
    ok('N69: úprava bodů a kreditu hosta má tlačítko ±', /data-otocit-znamenko/.test(cti('components/client/loyalty/BodyUpravaClena.tsx')));
  }

  // ---- N66: navigace tabletu — celá slova, nejmíň řad, řady vyrovnané ----
  {
    const cs = [92, 78, 84, 70, 96, 74, 88, 80], de = [118, 132, 104, 176, 112, 98, 140, 96];
    eq('N66: česky se osm pilulek vejde do jedné řady (1024 px)', radyNavigace(cs, 8, 960).map(r => r.length), [8]);
    eq('N66: německy na 1024 px dvě vyrovnané řady po čtyřech, ne 7 + 1', radyNavigace(de, 8, 960).map(r => r.length), [4, 4]);
    eq('N66: na 768 px tři řady, pořadí zůstává a žádná pilulka nechybí', [radyNavigace(de, 8, 500).length, radyNavigace(de, 8, 500).flat()], [3, [0, 1, 2, 3, 4, 5, 6, 7]]);
    const sirkaRady = (r: number[]) => r.reduce((a, i) => a + de[i], 0) + (r.length - 1) * 8;
    ok('N66: žádná řada není širší než místo (slova se nezkracují)', [960, 700, 500, 420].every(m => radyNavigace(de, 8, m).every(r => sirkaRady(r) <= m)));
    eq('N66: pilulka širší než místo stojí sama; prázdná navigace nemá řady', [radyNavigace([300, 50], 8, 200), radyNavigace([], 8, 200)], [[[0], [1]], []]);
    eq('N66: stejné sloupce jen když se nejširší pilulka vejde do každého', [stejneSloupce(cs, 8, 960, radyNavigace(cs, 8, 960)), stejneSloupce(de, 8, 960, radyNavigace(de, 8, 960)), stejneSloupce(de, 8, 500, radyNavigace(de, 8, 500))],
      [true, true, false]);
    ok('N66: navigace tabletu řady počítá z naměřených šířek a pilulky nezkracuje', /radyNavigace\(/.test(cti('components/kiosk/KioskApp.tsx')) && /data-rady/.test(cti('components/kiosk/KioskApp.tsx')));
  }

  // ---- N67: řádek uzávěrky na telefonu má celou posádku a hosty na druhém řádku ----
  {
    const z = cti('components/employer/ClosingsOverview.tsx');
    ok('N67: telefonní řádek uzávěrky nese druhý řádek s hosty a celou směnou', /data-uzaverka-radek2/.test(z) && /line-clamp-2 break-words/.test(z));
  }

  // ---- N68, N65, N75: Sklad ----
  {
    const z = cti('components/employer/Inventory.tsx');
    ok('N68: množství v řádku skladu je skutečné pole a řádek hlásí rozbalení', /sklad-radek-q-/.test(z) && /rozbaleno=/.test(z) && /aria-expanded/.test(cti('components/ui/ListRow.tsx')));
    ok('N65: chybné číselné pole ve formuláři položky se otevře, dostane fokus a hláška ho jmenuje', /naVadnePole\(/.test(z) && /tady má být číslo, třeba 2 nebo 0,5\./.test(z));
    eq('N75: počet nad stropem se odmítne, ne potichu ořízne na 10 000 000', [pocetZPole('99999999999999999999', true), pocetZPole('10000000', true), pocetZPole('10000001', false)],
      [{ ok: false, duvod: 'cislo' }, { ok: true, hodnota: 10000000 }, { ok: false, duvod: 'cislo' }]);
  }

  // ---- Terminál: storno hned, vrácení na serveru, pohlcení jen jednoho klepnutí ----
  {
    const obr = cti('components/kiosk/terminal/UcetObrazovka.tsx'), db = cti('lib/terminalUctyDb.ts'), spol = cti('components/kiosk/terminal/spolecne.tsx');
    ok('Terminál: vrácení odebrání posílá item.update s void: false', /void: false/.test(obr) && !/bezPolozky/.test(obr));
    ok('Terminál: server vrátí storno jen do dvou minut na otevřeném účtu a zapíše to do auditu', /v\.void === false/.test(db) && /INTERVAL '2 minutes'/.test(db) && /terminal\.storno_zpet/.test(db));
    ok('Terminál: po zavření okna se nezamyká plocha na čas — pohltí se jedno klepnutí u místa zavření', /jeDruheKlepnuti\(zdroj/.test(spol) && !/pointer-events/.test(spol.slice(spol.indexOf('export function ztlumKlepnuti'), spol.indexOf('export function ztlumKlepnuti') + 900)));
  }

  // ---- N25: segment, který se nevejde jen o pár pixelů, zúží odsazení místo posouvání ----
  ok('N25: Segmented má těsný stav počítaný z šířky obsahu', /zmerTesne/.test(cti('components/ui/Segmented.tsx')) && /data-tesne/.test(cti('components/ui/Segmented.tsx')));
}
