// Terminál — opravy po nezávislé revizi: idempotence přesunu, množství, čas platby, oprávnění jednajícího,
// záporná účtenka při vrácení, rozpočet dávky, přepnutí zdroje tržeb. Čisté funkce z lib/terminalPravidla.ts.
import type { Testy } from './_testy.ts';
import { idProduktu, overVolnou, overMnozstvi, druhZmenyMnozstvi, MAX_MNOZSTVI, casPlatby, pravaPodleJednajiciho, vyberVariantu, zkontrolujPriplatky, zapornaUctenka, variantyMeniCeny, jeVraceniTerminalu, pricistVraceniTerminalu, rozpocetDavky, smiPrepnoutZdroj, ucetPartneraMimoOknoTerminalu } from '../../lib/terminalPravidla.ts';
import { uidZTextu, uidHosta, uidRozdelenehoRadku, uidNovehoUctuZOperace } from '../../lib/terminalUidy.ts';
import { ibanZCeskehoUctu, ibanZVstupu, jeCeskeCisloUctuOk } from '../../lib/spayd.ts';
import { presunPolozky } from '../../lib/terminalUcet.ts';
import { systemovaRole } from '../../lib/opravneni.ts';
import { podepisSchvaleni, overSchvaleni, chybaSchvaleni, KLIC_SCHVALENI } from '../../lib/terminalSchvaleni.ts';
import { efektivniSystemova, TERMINAL_ZAVEDEN } from '../../lib/roleUpravy.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const mnozina = (...k: string[]) => new Set(k);

export default function ({ eq, ok }: Testy) {
  // --- H1: uid řádku vzniklého rozdělením je odvozené, ne náhodné → opakování stejné operace nezdvojí
  const op = '11111111-1111-4111-8111-111111111111', radek = '22222222-2222-4222-8222-222222222222';
  eq('H1: uid rozděleného řádku je stabilní', uidRozdelenehoRadku(7, op, radek), uidRozdelenehoRadku(7, op, radek));
  ok('H1: uid rozděleného řádku je UUID', UUID.test(uidRozdelenehoRadku(7, op, radek)));
  ok('H1: jiná operace → jiné uid', uidRozdelenehoRadku(7, op, radek) !== uidRozdelenehoRadku(7, '33333333-3333-4333-8333-333333333333', radek));
  ok('H1: jiný zdrojový řádek → jiné uid', uidRozdelenehoRadku(7, op, radek) !== uidRozdelenehoRadku(7, op, '44444444-4444-4444-8444-444444444444'));
  ok('H1: jiný podnik → jiné uid', uidRozdelenehoRadku(7, op, radek) !== uidRozdelenehoRadku(8, op, radek));
  eq('H1: uid nového účtu z operace je stabilní', uidNovehoUctuZOperace(7, op), uidNovehoUctuZOperace(7, op));
  ok('H1: uid nového účtu se liší od uid řádku', uidNovehoUctuZOperace(7, op) !== uidRozdelenehoRadku(7, op, radek));
  // Replay split: stejný vstup dvakrát na stejný stav dá stejný plán; po provedení by řádek s uid už existoval (ON CONFLICT DO NOTHING).
  const plan1 = presunPolozky([{ id: 5, qty: 4 }], [{ id: 5, qty: 2 }]);
  eq('H1: split 2 ze 4 nechá 2', plan1.zustava.map(r => r.qty), [2]);
  eq('H1: split vybere 2', plan1.presunuto.map(r => r.qty), [2]);
  // Bez ochrany by opakování (zdroj už má qty 2) přesunulo celý zbytek; ochrana je v tom, že uid operace už je zapsané.
  const plan2 = presunPolozky([{ id: 5, qty: 2 }], [{ id: 5, qty: 2 }]);
  eq('H1: kdyby se replay provedl naslepo, přesune se celý řádek (proto terminal_ops)', plan2.zustava.length, 0);

  // --- M1: uid hostů nejsou předvídatelné a jsou per podnik
  const t = 'tajne';
  eq('M1: uid hosta je stabilní', uidHosta(1, 'mgr-ord-5', t), uidHosta(1, 'mgr-ord-5', t));
  ok('M1: jiný podnik, jiné uid', uidHosta(1, 'mgr-ord-5', t) !== uidHosta(2, 'mgr-ord-5', t));
  ok('M1: jiné tajemství, jiné uid (nejde předpočítat)', uidHosta(1, 'mgr-ord-5', t) !== uidHosta(1, 'mgr-ord-5', 'jine'));
  ok('M1: neodpovídá holému hashi textu', uidHosta(1, 'mgr-ord-5', t) !== uidZTextu('mgr-ord-5'));
  ok('M1: je to UUID', UUID.test(uidHosta(1, 'mgr-ord-5', t)));

  // --- H2: množství
  eq('H2: celé číslo projde', overMnozstvi(3), { ok: true, qty: 3 });
  eq('H2: číslo jako text projde', overMnozstvi('4'), { ok: true, qty: 4 });
  ok('H2: 0,01 se odmítne (99% sleva bokem)', !overMnozstvi(0.01).ok);
  ok('H2: 1,5 se odmítne', !overMnozstvi(1.5).ok);
  ok('H2: nula a záporné se odmítnou', !overMnozstvi(0).ok && !overMnozstvi(-2).ok);
  ok('H2: strop', overMnozstvi(MAX_MNOZSTVI).ok && !overMnozstvi(MAX_MNOZSTVI + 1).ok);
  ok('H2: nesmysl se odmítne', !overMnozstvi('abc').ok && !overMnozstvi(NaN).ok && !overMnozstvi('1e2').ok && !overMnozstvi(null).ok);
  eq('H2: snížení je storno', [druhZmenyMnozstvi(5, 1), druhZmenyMnozstvi(1, 2), druhZmenyMnozstvi(2, 2)], ['snizeni', 'zvyseni', 'beze-zmeny']);

  // --- M3: čas platby z tabletu
  const ted = new Date('2026-12-15T07:10:00Z');
  eq('M3: čas z tabletu (offline 23:40) platí', casPlatby('2026-12-14T22:40:00Z', ted).kdy.toISOString(), '2026-12-14T22:40:00.000Z');
  eq('M3: ...a značí se jako z klienta', casPlatby('2026-12-14T22:40:00Z', ted).zKlienta, true);
  eq('M3: starší než 24 h se ignoruje', casPlatby('2026-12-13T06:00:00Z', ted).kdy.toISOString(), ted.toISOString());
  eq('M3: budoucnost nad 5 min se ignoruje', casPlatby('2026-12-15T07:30:00Z', ted).zKlienta, false);
  eq('M3: do 5 min v budoucnosti se ořízne na teď', casPlatby('2026-12-15T07:13:00Z', ted).kdy.toISOString(), ted.toISOString());
  eq('M3: nesmysl = čas serveru', casPlatby('včera', ted).kdy.toISOString(), ted.toISOString());
  eq('M3: bez času = čas serveru', casPlatby(undefined, ted).zKlienta, false);
  eq('M3: nikdy před otevřením účtu', casPlatby('2026-12-14T20:00:00Z', ted, new Date('2026-12-14T21:00:00Z')).kdy.toISOString(), '2026-12-14T21:00:00.000Z');

  // --- H3: oprávnění jednajícího
  const tablet = mnozina('terminal.prodavat', 'terminal.presun', 'terminal.pokladna');
  const manazer = mnozina('terminal.prodavat', 'terminal.storno', 'terminal.sleva', 'terminal.presun');
  const casnik = mnozina('terminal.prodavat');
  eq('Bez PINu: tablet, který smí prodávat, smí i storno, slevu a přesun', pravaPodleJednajiciho(tablet, true, null), { storno: true, sleva: true, presun: true, pokladna: true });
  eq('H3: za tabletem jedná manažer → storno a sleva podle něj', pravaPodleJednajiciho(tablet, true, manazer).storno && pravaPodleJednajiciho(tablet, true, manazer).sleva, true);
  eq('Bez PINu: číšník za tabletem smí storno, slevu i přesun', pravaPodleJednajiciho(tablet, true, casnik), { storno: true, sleva: true, presun: true, pokladna: true });
  eq('Bez PINu: kdo neprodává, nic citlivého', pravaPodleJednajiciho(mnozina('terminal.pokladna'), true, null), { storno: false, sleva: false, presun: false, pokladna: true });
  eq('H3: telefon (bez tabletu) = vlastní role', pravaPodleJednajiciho(manazer, false, null), { storno: true, sleva: true, presun: true, pokladna: false });

  // --- M8: záporná účtenka
  const z = zapornaUctenka({ final_price: '250.00', without_tax: '206.61', tips: '10', rounding: '-0.4', cash: '100', card: 0, other: '150', other_methods: { qr: 150 }, tax_summaries: { '21': 43.39 }, payment_method: 'mixed', currency: 'CZK' });
  eq('M8: záporná částka', [z.finalPrice, z.cash, z.other, z.tips, z.rounding, z.withoutTax], [-250, -100, -150, -10, 0.4, -206.61]);
  eq('M8: záporné DPH a platby po metodách', [z.taxSummaries, z.otherMethods], [{ '21': -43.39 }, { qr: -150 }]);
  eq('M8: nula zůstane nulou (ne -0)', Object.is(zapornaUctenka({ final_price: 0, cash: 0 }).cash, 0), true);
  eq('M8: neplátce nemá DPH', zapornaUctenka({ final_price: 10, tax_summaries: null }).taxSummaries, null);
  ok('M8: poznáme vrácení z Terminálu', jeVraceniTerminalu({ orderProvider: 'managero', refundedBillId: 'mgr-5', finalPrice: -10 }));
  ok('M8: obyčejná účtenka není vrácení', !jeVraceniTerminalu({ orderProvider: 'managero', refundedBillId: null, finalPrice: 10 }) && !jeVraceniTerminalu({ orderProvider: 'storyous', refundedBillId: 'x', finalPrice: -10 }));

  const den = { refundCount: 0, refundTotal: 0, total: 1000, cash: 600, card: 0, other: 400, methods: { qr: 400 } as Record<string, number>, tips: 50, tipsCash: 50, tipsCard: 0, tipsOther: 0, withoutTax: null as number | null };
  pricistVraceniTerminalu(den, { finalPrice: -250, tips: -10, withoutTax: null, buckets: { cash: -100, card: 0, other: -150, methods: { qr: -150 } } });
  eq('M8: vrácení sníží tržbu dne vrácení a hotovost/QR', [den.total, den.cash, den.other, den.methods.qr, den.tips], [750, 500, 250, 250, 40]);
  eq('M8: vrácení se vykáže (počet, částka), počet účtů se nemění', [den.refundCount, den.refundTotal], [1, 250]);

  // --- M4: rozpočet času dávky
  let hodiny = 1000;
  const r = rozpocetDavky(1000, 40_000, () => hodiny);
  ok('M4: na začátku se pokračuje', r.smiPokracovat());
  hodiny = 1000 + 39_999; ok('M4: těsně před limitem se ještě pokračuje', r.smiPokracovat());
  hodiny = 1000 + 40_000; ok('M4: po limitu se přestane', !r.smiPokracovat());
  eq('M4: zbývá 0, ne záporné', r.zbyva(), 0);

  // --- M9: přepnutí zdroje
  eq('M9: z Terminálu pryč s otevřenými účty se zakáže', smiPrepnoutZdroj('terminal', 'partner', 2).ok, false);
  eq('M9: z Terminálu pryč bez otevřených účtů jde', smiPrepnoutZdroj('terminal', 'partner', 0).ok, true);
  eq('M9: na Terminál jde vždy', smiPrepnoutZdroj('partner', 'terminal', 3).ok, true);
  eq('M9: Terminál → Terminál (jiné nastavení) jde', smiPrepnoutZdroj('terminal', 'terminal', 3).ok, true);
  const od = new Date('2026-12-14T10:00:00Z'), doK = new Date('2026-12-14T15:00:00Z');
  ok('M9: účtenka partnera před přepnutím se počítá', ucetPartneraMimoOknoTerminalu(new Date('2026-12-14T09:59:00Z'), od, null));
  ok('M9: účtenka partnera za provozu Terminálu se nepočítá', !ucetPartneraMimoOknoTerminalu(new Date('2026-12-14T12:00:00Z'), od, doK));
  ok('M9: účtenka partnera po návratu k partnerovi se počítá', ucetPartneraMimoOknoTerminalu(new Date('2026-12-14T15:00:00Z'), od, doK));
  ok('M9: bez okna se počítá vše', ucetPartneraMimoOknoTerminalu(new Date('2026-12-14T12:00:00Z'), null, null));

  // --- M6: objednávka hosta
  eq('M6: host bez volby velikosti platí cenu z menu (bez varianty)', vyberVariantu(true, null, [10, 11]), { ok: true, variantaId: null });
  eq('M6: obsluha musí velikost vybrat', vyberVariantu(false, null, [10, 11]).ok, false);
  eq('M6: vybraná velikost sedí', vyberVariantu(false, 11, [10, 11]), { ok: true, variantaId: 11 });
  eq('M6: cizí velikost se odmítne i hostovi', vyberVariantu(true, 99, [10, 11]).ok, false);
  eq('M6: položka bez velikostí', vyberVariantu(true, null, []), { ok: true, variantaId: null });
  const mleko = [{ id: 1, min: 1, max: 1 }];
  eq('M6: host povinné mléko nevybral → projde', zkontrolujPriplatky(mleko, new Map(), true), null);
  eq('M6: obsluha povinné mléko nevybrala → chyba', zkontrolujPriplatky(mleko, new Map(), false), { error: 'Chybí povinný výběr (příplatek).' });
  eq('M6: víc příplatků než max se odmítne i hostovi', zkontrolujPriplatky(mleko, new Map([[1, 2]]), true), { error: 'Vybráno víc příplatků, než je dovoleno.' });

  // --- M7: kontrolní součet českého čísla účtu
  eq('M7: platné číslo s předčíslím', ibanZCeskehoUctu('19-2000145399/0800'), 'CZ6508000000192000145399');
  eq('M7: překlep v čísle se odmítne', ibanZCeskehoUctu('19-2000145389/0800'), null);
  eq('M7: překlep v předčíslí se odmítne', ibanZCeskehoUctu('18-2000145399/0800'), null);
  eq('M7: ibanZVstupu to přebírá', ibanZVstupu('19-2000145389/0800'), null);
  ok('M7: součet mod 11 (číslo)', jeCeskeCisloUctuOk('', '2000145399') && !jeCeskeCisloUctuOk('', '2000145398'));
  ok('M7: prázdné předčíslí je v pořádku', jeCeskeCisloUctuOk('', '2000145399'));

  // --- L14: editor menu posílá varianty vždy; beze změny nechce menu.ceny
  const ulozene = [{ id: 1, price: 60 }, { id: 2, price: 80 }];
  eq('L14: stejná sada a ceny není změna cen', variantyMeniCeny(ulozene, [{ id: 2, price: 80 }, { id: 1, price: 60 }]), false);
  eq('L14: jiná cena je změna cen', variantyMeniCeny(ulozene, [{ id: 1, price: 60 }, { id: 2, price: 85 }]), true);
  eq('L14: nová varianta je změna cen', variantyMeniCeny(ulozene, [{ id: 1, price: 60 }, { id: 2, price: 80 }, { price: 99 }]), true);
  eq('L14: odebraná varianta je změna', variantyMeniCeny(ulozene, [{ id: 1, price: 60 }]), true);

  // --- S1/S2/S3: Barista smí slevu; stará úprava role dostane terminal.* z presetu, pozdější platí doslova
  ok('S2: Barista má terminal.sleva', systemovaRole('barista')!.opravneni.includes('terminal.sleva'));
  const bar = systemovaRole('barista')!;
  const stara = efektivniSystemova(bar, { klic: 'barista', opravneni: ['sklad.zobrazit'], nazev: null, popis: null, verze: 1, upravenoAt: '2026-12-01T10:00:00Z' });
  ok('S3: stará úprava dostane terminal.prodavat i sleva', stara.opravneni.includes('terminal.prodavat') && stara.opravneni.includes('terminal.sleva') && stara.opravneni.includes('sklad.zobrazit'));
  const nova = efektivniSystemova(bar, { klic: 'barista', opravneni: ['sklad.zobrazit'], nazev: null, popis: null, verze: 2, upravenoAt: new Date(Date.parse(TERMINAL_ZAVEDEN) + 1000) });
  ok('S3: pozdější úprava platí doslova (bez terminal.*)', !nova.opravneni.some(k => k.startsWith('terminal.')));
  const nula = efektivniSystemova(bar, { klic: 'barista', opravneni: ['sklad.zobrazit'], nazev: null, popis: null, verze: 1, upravenoAt: null });
  ok('S3: úprava bez času je stará', nula.opravneni.includes('terminal.prodavat'));

  // --- S4: token schválení vedoucím
  const TAJ = 'tajemstvi-pro-test-1234567890', T0 = 1_800_000_000_000;
  const tk = podepisSchvaleni(7, 42, 'sleva', TAJ, T0);
  const ov = overSchvaleni(tk.token, TAJ, T0 + 30_000);
  ok('S4: platný token nese podnik, osobu a akci', ov.ok && ov.obsah.teamId === 7 && ov.obsah.kdo === 42 && ov.obsah.akce === 'sleva');
  eq('S4: po 60 s vyprší', overSchvaleni(tk.token, TAJ, T0 + 61_000), { ok: false, duvod: 'vyprsel' });
  eq('S4: jiné tajemství = neplatný', overSchvaleni(tk.token, 'jine-tajemstvi-1234567890', T0), { ok: false, duvod: 'neplatny' });
  const cizi = tk.token.replace('.sleva.', '.storno.');
  eq('S4: podvržená akce = neplatný', overSchvaleni(cizi, TAJ, T0), { ok: false, duvod: 'neplatny' });
  eq('S4: smetí = neplatný', overSchvaleni('abc', TAJ, T0), { ok: false, duvod: 'neplatny' });
  ok('S4: dva tokeny mají různý nonce', podepisSchvaleni(7, 42, 'sleva', TAJ, T0).nonce !== tk.nonce);
  eq('S4: vrácení vyžaduje terminal.storno', KLIC_SCHVALENI.vraceni, 'terminal.storno');
  eq('S4: odpověď needs_approval', [chybaSchvaleni('presun', 'x').status, chybaSchvaleni('presun', 'x').code, chybaSchvaleni('presun', 'x').akce], [403, 'needs_approval', 'presun']);

  // --- S5: product_id prodeje = Storyous id, jinak m:…
  eq('S5: položka se Storyous id', idProduktu('abc-123', 'm:5'), 'abc-123');
  eq('S5: bez Storyous id fallback m:', [idProduktu(null, 'm:5'), idProduktu('  ', 'm:5:v2'), idProduktu(undefined, 'm:5')], ['m:5', 'm:5:v2', 'm:5']);

  // --- S6: volná položka
  eq('S6: platná volná položka', overVolnou({ name: '  Cola ', price: '45,5' }), { ok: true, name: 'Cola', price: 45.5 });
  eq('S6: cena 0 je v pořádku', overVolnou({ name: 'Dárek', price: 0 }).ok, true);
  eq('S6: záporná cena ne', overVolnou({ name: 'X', price: -1 }).ok, false);
  eq('S6: cena nad 100 000 ne', overVolnou({ name: 'X', price: 100001 }).ok, false);
  eq('S6: prázdný název ne', overVolnou({ name: '  ', price: 5 }).ok, false);
  eq('S6: název nad 80 znaků ne', overVolnou({ name: 'a'.repeat(81), price: 5 }).ok, false);
  eq('S6: chybějící cena ne', overVolnou({ name: 'X' }).ok, false);
}
