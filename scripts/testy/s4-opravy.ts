// Štafeta 24. 12. 2026, kolo 4 — opravy nálezů testera (nalezy-3.md a nalezy-4.md).
//
// Každý blok hlídá jednu opravu, aby se nevrátila. Čisté funkce se volají přímo; co žije jen
// v komponentě, se hlídá ve zdroji (a v prohlížeči sondou scripts/sondy/s4-opravy.mjs).

import { readFileSync } from 'node:fs';
import type { Testy } from './_testy.ts';
import { cisloZPole, hodnotaProRodice, normalizujPsaneCislo, ocistiPsaneCislo, rozeberPsaneCislo, textDrziHodnotu, textZRodice, vadaCisla } from '../../lib/cisloZPole.ts';
import { cenaZFormulare } from '../../lib/cena.ts';
import { radyNavigace, stejneSloupce } from '../../lib/radyNavigace.ts';
import { pocetZPole } from '../../lib/inventura.ts';
import { cistiTextBodu, hodnotaBodu } from '../../lib/bodyVstup.ts';
import { vadaRadkuReceptury, kontrolaReceptury, MAX_MNOZSTVI_SUROVINY } from '../../lib/recepturyPrehled.ts';
import { vadaSurovinZTela } from '../../lib/recepturyVerze.ts';
import { emailHosta, emailUctenky } from '../../lib/terminalEmail.ts';
import { htmlNaText } from '../../lib/emailAdresa.ts';
import { uctenkaTelo, bonyTelo, stylTisku, celyStul, type UctenkaTisk, type Preklad } from '../../lib/terminalTisk.ts';
import { formatStock } from '../../lib/packaging.ts';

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

  eq('N61: body se znaménkem — desetinná část se neslepí s celou („12,5" není 125)', [cistiTextBodu('12,5'), cistiTextBodu('12.5'), cistiTextBodu('-7,9'), hodnotaBodu('45,5', -500, 500), cistiTextBodu('125'), cistiTextBodu('-')], ['12', '12', '-7', 45, '125', '-']);

  // ==== nalezy-4.md ====

  // ---- N77: neplatné množství suroviny uložení zastaví; prázdná receptura se neposílá ----
  {
    const r = (itemId: string, amount: string) => ({ itemId, amount });
    eq('N77: řádek receptury — prázdný nevadí, vybraná surovina bez platného množství je vada',
      [vadaRadkuReceptury(r('', '')), vadaRadkuReceptury(r('7', '')), vadaRadkuReceptury(r('7', 'abc')), vadaRadkuReceptury(r('7', '-5')), vadaRadkuReceptury(r('7', '0')),
        vadaRadkuReceptury(r('7', '0.02')), vadaRadkuReceptury(r('7', '1,8')), vadaRadkuReceptury(r('7', '1e3')), vadaRadkuReceptury(r('7', '99999999')), vadaRadkuReceptury(r('7', String(MAX_MNOZSTVI_SUROVINY))), vadaRadkuReceptury(r('', '5'))],
      [null, 'chybi', 'necislo', 'nula', 'nula', null, null, 'necislo', 'moc', null, 'bez-suroviny']);
    eq('N77: koncept — první vadný řádek a počet řádků k uložení',
      [kontrolaReceptury([r('1', '18'), r('2', 'abc'), r('3', '')]), kontrolaReceptury([r('', ''), r('2', '0,2')]), kontrolaReceptury([r('', '')]), kontrolaReceptury([])],
      [{ prvniVada: 1, platne: 1 }, { prvniVada: -1, platne: 1 }, { prvniVada: -1, platne: 0 }, { prvniVada: -1, platne: 0 }]);
    const z = cti('components/inventory/RecipesView.tsx');
    ok('N77: uložení i návrh jdou přes kontrolu a prázdné suroviny odejdou jen při výslovném smazání',
      /if \(!smazat && !projdeKontrolou\(draft\)\) return;/.test(z) && /if \(!projdeKontrolou\(draft\)\) return;/.test(z) && /const ingredients = smazat \? \[\] : surovinyZDraftu\(draft\);/.test(z)
      && /k\.platne === 0/.test(z) && !/filter\(ing => ing\.itemId && num\(ing\.amount\) > 0\)/.test(z));
    ok('N77, N82: množství suroviny je PoleCisla (česká čárka), vadný řádek je označený a dostane fokus', /<PoleCisla id=\{`\$\{idPolozky\}-m`\} desetinna=\{4\}/.test(z) && /data-vada-suroviny/.test(z) && /aria-invalid/.test(z) && /pole\.focus\(/.test(z));
    ok('N77: pole s vadou je označené i okem', /\.field\[aria-invalid="true"\]:not\(:focus\) \{ border-color: var\(--bad-ink\); \}/.test(cti('app/globals.css')));
    eq('N77: server neplatnou surovinu odmítne (dřív množství potichu změnil na 1 a surovinu bez položky vyhodil)',
      [vadaSurovinZTela([{ itemId: 3, amount: 0.02 }]), vadaSurovinZTela([]), vadaSurovinZTela(undefined), !!vadaSurovinZTela([{ itemId: 3, amount: 'abc' }]), !!vadaSurovinZTela([{ itemId: 3, amount: 0 }]),
        !!vadaSurovinZTela([{ itemId: 3, amount: -5 }]), !!vadaSurovinZTela([{ itemId: 'x', amount: 1 }]), !!vadaSurovinZTela('x'), !!vadaSurovinZTela(Array.from({ length: 13 }, () => ({ itemId: 1, amount: 1 }))), !!vadaSurovinZTela([{ itemId: 3, amount: '2' }])],
      [null, null, null, true, true, true, true, true, true, true]);
    ok('N77: routy receptury i návrhu kontrolu volají před zápisem', /vadaSurovinZTela\(b\.ingredients\)/.test(cti('app/api/pos/products/route.ts')) && /vadaSurovinZTela\(b\?\.ingredients\)/.test(cti('app/api/pos/recipe-proposals/route.ts')));
    const v = cti('components/inventory/ProductionRecipe.tsx');
    ok('N77: receptura výroby řádek s neplatným množstvím neposílá bez něj — uložení zastaví', /setVadnaSurovina\(vadna\.ingredientId\)/.test(v) && /Do té doby se receptura neukládá\./.test(v));
  }

  // ---- N78, N83, N84, N85: e-mail s účtenkou ----
  {
    const routa = cti('app/api/terminal/bills/[id]/email/route.ts'), posta = cti('lib/email.ts');
    ok('N78: nepovedené odeslání vrátí pokus oběma počítadlům; limit podniku vrátí pokus účtence', /if \(!r\.sent\) await Promise\.all\(\[vrat\(klicUctu\), vrat\(klicPodniku\)\]\)/.test(routa) && /if \(!naPodnik\.ok\) await vrat\(klicUctu\)/.test(routa)
      && /GREATEST\(count - 1, 0\)/.test(cti('lib/rateLimit.ts')));
    ok('N83: cizí nebo neexistující účet je 404, nezaplacený 409', /u === 'nenalezen'\) return NextResponse\.json\(\{ error: 'Účet nenalezen\.' \}, \{ status: 404 \}\)/.test(routa) && /if \(!b\) return 'nenalezen';/.test(cti('lib/terminalUctyDb.ts')));
    ok('N85: do logu serveru nejde adresa příjemce, jen doména', !/console\.error\([^\n]*\$\{to\}/.test(posta) && /komuDoLogu = bezSchranky\(to\)/.test(posta));
    ok('N84: předmět e-mailu je vždy jeden řádek', /subject = subject\.replace\(\/\[\\u0000-\\u001f/.test(posta));
    eq('N90, N85: adresa hosta — co by služba odmítla nebo co shodí audit, odmítne už formulář',
      ['a@b.c', 'a@b..cz', 'a@b.cz;c', '"a"@b.cz', '<script>@x.cz', 'a@b.cz%0abcc:x', 'a@[127.0.0.1].x', 'a\u200b@b.cz', 'a\u0000@b.cz', '.a@b.cz', 'a.@b.cz', 'a@-b.cz'].map(emailHosta),
      Array(12).fill(null));
    eq('N90: běžné adresy (i s diakritikou, plusem a velkými písmeny) projdou', ['Jana.Nova+uct@Seznam.cz', 'žofie@příklad.cz', 'a_b-c@sub.domena.co.uk', 'x@firma.xn--p1ai'].map(emailHosta),
      ['jana.nova+uct@seznam.cz', 'žofie@příklad.cz', 'a_b-c@sub.domena.co.uk', 'x@firma.xn--p1ai']);
    eq('N86: textová část e-mailu odděluje buňky tabulky', htmlNaText('<table><tr><td>Flat white</td><td>89 Kč</td></tr><tr><td><strong>Celkem</strong></td><td>189 Kč</td></tr></table>'), 'Flat white 89 Kč\nCelkem 189 Kč');
  }

  // ---- N79, N80, N87, N88: tisk účtenky ----
  {
    const t: Preklad = (k, h, ctx) => (ctx ? `${k}|${ctx}` : k).replace(/\{(\w+)\}/g, (_, n) => String(h?.[n] ?? ''));
    const U: UctenkaTisk = {
      podnik: { nazev: 'Kavárna', ico: null, dic: null, adresa: null }, cislo: 7, zaplaceno: '2026-12-24T13:05:00.000Z', mena: 'CZK', metoda: 'mixed',
      polozky: [{ nazev: 'Menu', mnozstvi: 1, cena: 2836.5, priplatky: [], celkem: 2836.5, slevaPct: null, dil: null }],
      mezisoucet: 2836.5, sleva: 425.48, zaokrouhleni: -0.02, spropitne: 89, celkem: 2411,
      dph: [{ sazba: 12, zaklad: 2152.68, dph: 258.32, celkem: 2411 }], paticka: null, vracena: false,
      platby: [{ klic: 'cash', nazev: null, castka: 911 }, { klic: 'qr', nazev: null, castka: 1500 }], prijato: 1000, vraceno: 0, stul: '6',
    };
    const telo = uctenkaTelo(U, { t, jazyk: 'cs' }).replace(/[\u00a0\u202f]/g, ' ');
    ok('N87: dýško stojí až pod Celkem a platbami a za ním je částka, kterou host zaplatil (2 500)',
      telo.indexOf('1 500 Kč') > 0 && telo.indexOf('Dýško') > telo.indexOf('class="rad celkem') && telo.indexOf('Dýško') > telo.indexOf('1 500 Kč') && /Zaplaceno s dýškem<\/span><span class="r">2 500 Kč/.test(telo)
      && !/Mezisoučet[\s\S]*Dýško[\s\S]*class="rad celkem/.test(telo));
    ok('N88: holé číslo stolu se tiskne jako „Stůl 6"; pojmenovaný stůl beze změny', /<p>Stůl 6<\/p>/.test(telo) && celyStul('Terasa 2', t) === 'Terasa 2' && celyStul(' 12 ', t) === 'Stůl 12');
    ok('N88: bon stanice má „Stůl 3", ne „3"', /bon-stul">Stůl 3</.test(bonyTelo([{ kde: '3', stanice: 'Bar', chod: null, odeslano: null, obsluha: null, polozky: [] }], { t, jazyk: 'cs' })));
    ok('N79: vrácená hotovost má vlastní klíč (ne společný s „akce vrácena zpět")', /Vráceno\|hotovost/.test(uctenkaTelo({ ...U, vraceno: 89 }, { t, jazyk: 'cs' })));
    for (const j of ['en', 'de', 'sk', 'pl']) {
      const k = JSON.parse(cti(`locales/${j}/kiosk.json`));
      ok(`N79 (${j}): „Vráceno" na účtence není „akce vrácena zpět"`, typeof k['Vráceno|hotovost'] === 'string' && typeof k['Vráceno|ucet'] === 'string' && k['Vráceno'] === undefined && !/Undone|Rückgängig|Cofnięto|späť/.test(k['Vráceno|hotovost'] + k['Vráceno|ucet']));
    }
    const velka = uctenkaTelo({ ...U, dph: [{ sazba: 21, zaklad: 114274.04, dph: 23997.55, celkem: 138271.59 }] }, { t, jazyk: 'cs' });
    ok('N80: velké částky DPH jdou na 80 mm pod sebe, malé zůstávají v tabulce', /dph-tab siroka/.test(velka) && /dph-rad siroka/.test(velka) && /class="dph-tab"/.test(telo) && /class="dph-rad"/.test(telo));
    ok('N80: styl 80 mm schová širokou tabulku a úzký rozpis; 58 mm tabulku vždy; A4 rozpis vždy',
      /\.dph-tab\.siroka, \.mgr-tisk \.dph-rad:not\(\.siroka\) \{ display: none; \}/.test(stylTisku('80')) && /\.mgr-tisk \.dph-tab \{ display: none; \}/.test(stylTisku('58')) && /\.mgr-tisk \.dph-rad \{ display: none; \}/.test(stylTisku('a4')));
    ok('N80: řádek Celkem se láme jen mezi popiskem a částkou', /class="rad celkem zalom"/.test(telo) && /\.rad\.zalom > \.l \{ flex: 0 0 auto; white-space: nowrap; \}/.test(stylTisku('58')) && /\.rad\.zalom > \.r \{ margin-left: auto; \}/.test(stylTisku('58')));
    const mail = emailUctenky(U, { odkaz: 'https://x/u/abc', t, jazyk: 'cs' }).html;
    ok('N87: i v e-mailu je dýško pod Celkem', mail.indexOf('Dýško') > mail.indexOf('Celkem') && /Zaplaceno s dýškem/.test(mail));
  }

  // ---- N81, N82 ----
  ok('N81: pole e-mailu hosta má v úzkém sloupci celou šířku a po odeslání je vidět celá adresa', /flex flex-wrap gap-2/.test(cti('components/kiosk/terminal/Tisk.tsx')) && /basis-\[15rem\]/.test(cti('components/kiosk/terminal/Tisk.tsx'))
    && /Účtenka odešla na \{adresa\}\.', \{ adresa \}\)/.test(cti('components/kiosk/terminal/Tisk.tsx')));
  eq('N82: počet ve skladu s desetinnou čárkou', [formatStock({ quantity: 12.5 } as any, null, 'ks'), formatStock({ quantity: '2.5' } as any, null, 'kg'), formatStock({ quantity: 3 } as any, null, 'ks')], ['12,5 ks', '2,5 kg', '3 ks']);
  ok('N82: seznam Skladu nevypisuje syrové množství', !/\{i\.quantity\} </.test(cti('components/employer/Inventory.tsx')) && !/`\$\{i\.quantity\} \$\{i\.unit\}`/.test(cti('components/employer/Inventory.tsx')));
}
